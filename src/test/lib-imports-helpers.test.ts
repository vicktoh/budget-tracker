// @vitest-environment node
import ExcelJS from "exceljs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  loadProfileForUser: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/db/memberships", () => ({ loadProfileForUser: mocks.loadProfileForUser }));

import { aiConfigured, defaultImportModel, importModelId } from "@/lib/imports/ai/assist";
import { SHEET_KIND_DESTINATIONS, kindMatchesLedger } from "@/lib/imports/ai/kinds";
import { buildSheetProfile, classifyByHeuristics, type SheetProfile } from "@/lib/imports/ai/profile";
import { detectDelimiter, parseCsv } from "@/lib/imports/csv";
import { fieldDefinition, suggestMapping } from "@/lib/imports/fields";
import { decimalToKobo, formatKobo, koboToDecimal, normalizeKey, parseNairaAmount, parseTransactionDate } from "@/lib/imports/normalize";
import { importErrorResponse, importRouteContext } from "@/lib/imports/route-context";
import { ImportError } from "@/lib/imports/server";
import { summarizeRows } from "@/lib/imports/summary";
import { buildTable } from "@/lib/imports/table";
import { inspectZipArchive, loadWorkbook, readSheetGrid } from "@/lib/imports/xlsx";

describe("importRouteContext", () => {
  beforeEach(() => {
    mocks.createClient.mockReset();
    mocks.loadProfileForUser.mockReset();
  });

  const clientWith = (user: unknown) => ({ auth: { getUser: vi.fn(async () => ({ data: { user } })) } });

  it("rejects anonymous callers with 401", async () => {
    mocks.createClient.mockResolvedValue(clientWith(null));
    await expect(importRouteContext()).rejects.toMatchObject({ status: 401, code: "unauthenticated" });
    expect(mocks.loadProfileForUser).not.toHaveBeenCalled();
  });

  it("rejects users without an import grant with 403", async () => {
    const client = clientWith({ id: "u1" });
    mocks.createClient.mockResolvedValue(client);
    mocks.loadProfileForUser.mockResolvedValue({ id: "u1", role: "reviewer", memberships: [], facilityAssignments: [], full_name: null });
    await expect(importRouteContext()).rejects.toMatchObject({ status: 403, code: "forbidden" });
    expect(mocks.loadProfileForUser).toHaveBeenCalledWith(client, { id: "u1" });
  });

  it("returns the client and profile for importers", async () => {
    const client = clientWith({ id: "u1" });
    const profile = { id: "u1", role: "admin", memberships: [], facilityAssignments: [], full_name: null };
    mocks.createClient.mockResolvedValue(client);
    mocks.loadProfileForUser.mockResolvedValue(profile);
    await expect(importRouteContext()).resolves.toEqual({ client, profile });
  });
});

describe("importErrorResponse", () => {
  it("maps ImportError to its status and code", async () => {
    const response = importErrorResponse(new ImportError("Nope", 409, "plan_stale"));
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({ error: "Nope", code: "plan_stale" });
  });

  it("hides unexpected errors behind a 500", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const response = importErrorResponse(new Error("secret detail"));
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error).toMatch(/Nothing was inserted/);
    expect(JSON.stringify(body)).not.toContain("secret detail");
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("normalize helpers", () => {
  it("handles empty, signed and decimal amounts", () => {
    expect(parseNairaAmount("  ")).toMatchObject({ ok: false, code: "amount_missing" });
    expect(parseNairaAmount("-5")).toMatchObject({ ok: false, code: "amount_negative" });
    expect(parseNairaAmount("NGN +1,000.5")).toMatchObject({ ok: true, value: "1000.50", kobo: BigInt(100050) });
    expect(parseNairaAmount("N 12")).toMatchObject({ ok: true, value: "12.00" });
  });

  it("converts between decimal text and kobo exactly", () => {
    expect(koboToDecimal(BigInt(-2005))).toBe("-20.05");
    expect(decimalToKobo("-20.5")).toBe(BigInt(-2050));
    expect(decimalToKobo("7")).toBe(BigInt(700));
    expect(decimalToKobo(".25")).toBe(BigInt(25));
    expect(formatKobo(BigInt(850000000))).toBe("NGN 8,500,000.00");
  });

  it("parses textual date forms and rejects others", () => {
    expect(parseTransactionDate("", null)).toMatchObject({ ok: false, code: "date_missing" });
    expect(parseTransactionDate("2026-05-04T10:00:00Z", null)).toMatchObject({ ok: true, value: "2026-05-04" });
    expect(parseTransactionDate("4th May, 2026", null)).toMatchObject({ ok: true, value: "2026-05-04" });
    expect(parseTransactionDate("May 4, 2026", null)).toMatchObject({ ok: true, value: "2026-05-04" });
    expect(parseTransactionDate("Sept. 30 2026", null)).toMatchObject({ ok: true, value: "2026-09-30" });
    expect(parseTransactionDate("4 Foo 2026", null)).toMatchObject({ ok: false, code: "date_unrecognised" });
    expect(parseTransactionDate("yesterday", null)).toMatchObject({ ok: false, code: "date_unrecognised" });
  });

  it("normalises keys", () => {
    expect(normalizeKey("  Health & Nutrition—Programme ")).toBe("health and nutrition programme");
  });
});

describe("csv", () => {
  it("detects delimiters outside quotes on the first line only", () => {
    expect(detectDelimiter('"a,b";c;d\n1,2,3,4,5')).toBe(";");
    expect(detectDelimiter("a\tb\tc")).toBe("\t");
    expect(detectDelimiter("single")).toBe(",");
  });

  it("keeps escaped quotes and CRLF line endings", () => {
    expect(parseCsv('a,b\r\n"say ""hi""",2\r\n3,4')).toEqual([["a", "b"], ['say "hi"', "2"], ["3", "4"]]);
  });

  it("throws on an unclosed quote", () => {
    expect(() => parseCsv('a,b\n"open,1')).toThrow(/unclosed quote/);
  });
});

describe("fields", () => {
  it("looks up field definitions by ledger", () => {
    expect(fieldDefinition("expenditure", "voucher_ref_no")?.label).toBe("Voucher reference");
    expect(fieldDefinition("funding", "voucher_ref_no")).toBeUndefined();
  });

  it("suggests mappings ignoring parenthetical units and using each header once", () => {
    expect(suggestMapping("funding", ["Date", "Amount (NGN)", "Ref No", "Source", "Amount"])).toEqual({
      transaction_date: "Date",
      amount: "Amount (NGN)",
      funding_source: "Source",
      reference_no: "Ref No",
    });
  });
});

describe("kinds", () => {
  it("matches only the transaction ledger for the batch", () => {
    expect(kindMatchesLedger("funding_ledger", "funding")).toBe(true);
    expect(kindMatchesLedger("expenditure_ledger", "expenditure")).toBe(true);
    expect(kindMatchesLedger("funding_ledger", "expenditure")).toBe(false);
    expect(kindMatchesLedger("monthly_return", "funding")).toBe(false);
    expect(SHEET_KIND_DESTINATIONS.funding_ledger).toBe("Funding entries");
  });
});

describe("assist configuration", () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it("reads the model id and key from the environment", () => {
    delete process.env.IMPORT_AI_MODEL;
    expect(importModelId()).toBe("gpt-5.1");
    process.env.IMPORT_AI_MODEL = "gpt-test";
    expect(importModelId()).toBe("gpt-test");
    delete process.env.OPENAI_API_KEY;
    expect(aiConfigured()).toBe(false);
    process.env.OPENAI_API_KEY = "test-key";
    expect(aiConfigured()).toBe(true);
    expect(defaultImportModel()).toBeTruthy();
  });
});

describe("heuristic sheet classification", () => {
  const profile = (name: string, headers: string[], extra: Partial<SheetProfile> = {}): SheetProfile => ({
    name,
    state: "visible",
    headerRowNumber: 1,
    headers,
    sampleRows: [],
    dataRows: 3,
    hiddenRows: 0,
    formulaRows: 0,
    missingCacheRows: 0,
    totalLikeRows: 0,
    monthColumns: 0,
    ...extra,
  });

  it.each([
    [profile("Sheet", [], { dataRows: 0 }), "other"],
    [profile("Dashboard", ["A", "B"]), "summary_dashboard"],
    [profile("MDA codes", ["A", "B"]), "reference_lookup"],
    [profile("S", ["Activity code", "Budgeted cost"]), "aop_plan"],
    [profile("S", ["Line", "Balance", "Actual expenditure"]), "summary_dashboard"],
    [profile("S", ["Approved budget", "Economic code"]), "annual_budget"],
    [profile("S", ["MDA", "Q3 total"]), "quarterly_aggregate"],
    [profile("S", ["MDA", "Performance %"]), "quarterly_aggregate"],
    [profile("S", ["Appropriation", "Name"]), "annual_budget"],
    [profile("2026 Budget", ["Line", "Name"]), "annual_budget"],
    [profile("S", ["Foo", "Bar"]), "other"],
  ])("classifies %o", (p, kind) => {
    expect(classifyByHeuristics(p).kind).toBe(kind);
  });

  it("profiles a grid with no table as empty", () => {
    expect(buildSheetProfile("Empty", "hidden", [])).toMatchObject({ headers: [], dataRows: 0, headerRowNumber: null, state: "hidden" });
  });

  it("truncates long cells and counts total-like rows and month columns", () => {
    const long = "x".repeat(100);
    const p = buildSheetProfile("S", "visible", [
      { rowNumber: 1, cells: [{ text: "Line" }, { text: "January" }, { text: "Feb" }, { text: "March" }] },
      { rowNumber: 2, cells: [{ text: long }, { text: "1" }, { text: "2" }, { text: "3" }] },
      { rowNumber: 3, cells: [{ text: "Grand Total" }, { text: "1", formula: true }, { text: "2" }, { text: "3" }] },
    ]);
    expect(p.sampleRows[0][0]).toHaveLength(60);
    expect(p.sampleRows[0][0].endsWith("…")).toBe(true);
    expect(p.totalLikeRows).toBe(1);
    expect(p.monthColumns).toBe(3);
    expect(p.formulaRows).toBe(1);
    expect(classifyByHeuristics(p).kind).toBe("monthly_return");
  });
});

describe("summarizeRows", () => {
  it("sorts periods and totals per MDA in exact kobo", () => {
    const summary = summarizeRows([
      { disposition: "eligible", issues: [], proposed: { mda_id: "a", transaction_date: "2026-08-01", amount: "0.10" } },
      { disposition: "eligible", issues: [{ code: "w", severity: "warning", message: "" }], proposed: { mda_id: "a", transaction_date: "2026-02-01", amount: "0.20" } },
      { disposition: "blocked", issues: [{ code: "b", severity: "blocker", message: "" }, { code: "b", severity: "blocker", message: "" }], proposed: null },
      { disposition: "eligible", issues: [], proposed: null },
    ]);
    expect(summary.eligible_total).toBe("0.30");
    expect(summary.by_period.map((p) => p.period)).toEqual(["2026-Q1", "2026-Q3"]);
    expect(summary.by_mda).toEqual([{ mda_id: "a", count: 2, total: "0.30" }]);
    expect(summary.blocker_codes).toEqual({ b: 2 });
    expect(summary.eligible_with_warnings).toBe(1);
    expect(summary.counts).toMatchObject({ total: 4, eligible: 3, blocked: 1 });
  });
});

describe("table", () => {
  it("names blank headers by column letter beyond Z", () => {
    const headers = Array.from({ length: 28 }, (_, i) => (i === 27 ? "" : `H${i}`));
    const table = buildTable([
      { rowNumber: 1, cells: headers.map((text) => ({ text })) },
      { rowNumber: 2, cells: headers.map((_, i) => ({ text: String(i) })) },
    ])!;
    expect(table.headers[27]).toMatch(/AB/);
  });

  it("skips formula-only template rows and blank rows", () => {
    const table = buildTable([
      { rowNumber: 1, cells: [{ text: "A" }, { text: "B" }] },
      { rowNumber: 2, cells: [{ text: "", formula: true, missingCachedValue: true }, { text: "" }] },
      { rowNumber: 3, cells: [{ text: "" }, { text: " " }] },
      { rowNumber: 4, cells: [{ text: "1" }, { text: "2" }] },
    ])!;
    expect(table.formulaOnlyRowsSkipped).toBe(1);
    expect(table.blankRowsSkipped).toBe(1);
    expect(table.rows).toHaveLength(1);
  });
});

describe("xlsx", () => {
  it("rejects archives without a central directory, with bad entries, or encrypted entries", async () => {
    const noEocd = Buffer.alloc(64);
    noEocd.writeUInt32LE(0x04034b50, 0);
    expect(inspectZipArchive(noEocd)).toMatchObject({ ok: false, message: expect.stringMatching(/no central directory/) });

    const eocd = (entries: number, dirOffset: number, size: number) => {
      const buf = Buffer.alloc(size);
      buf.writeUInt32LE(0x04034b50, 0);
      const at = size - 22;
      buf.writeUInt32LE(0x06054b50, at);
      buf.writeUInt16LE(entries, at + 10);
      buf.writeUInt32LE(dirOffset, at + 16);
      return buf;
    };
    expect(inspectZipArchive(eocd(6000, 0, 64))).toMatchObject({ ok: false, message: expect.stringMatching(/6000 internal parts/) });
    expect(inspectZipArchive(eocd(1, 4, 64))).toMatchObject({ ok: false, message: expect.stringMatching(/bad directory entry/) });

    const encrypted = eocd(1, 4, 128);
    encrypted.writeUInt32LE(0x02014b50, 4);
    encrypted.writeUInt16LE(0x1, 12);
    expect(inspectZipArchive(encrypted)).toMatchObject({ ok: false, message: expect.stringMatching(/password-protected/) });

    const huge = eocd(1, 4, 128);
    huge.writeUInt32LE(0x02014b50, 4);
    huge.writeUInt32LE(200 * 1024 * 1024, 28);
    expect(inspectZipArchive(huge)).toMatchObject({ ok: false, message: expect.stringMatching(/100 MB/) });
  });

  it("reads typed, rich-text, hyperlink, error and formula cells as text", async () => {
    const workbook = new ExcelJS.Workbook();
    const ws = workbook.addWorksheet("S");
    ws.addRow(["Date", "Bool", "Rich", "Link", "Err", "Formula", "NoCache", "Inf"]);
    ws.addRow([
      new Date(Date.UTC(2026, 6, 2)),
      true,
      { richText: [{ text: "Ma" }, { text: "laria" }] },
      { text: "PV-1", hyperlink: "https://example.test" },
      { error: "#N/A" },
      { formula: "1+1", result: 2 },
      { formula: "1+2" },
      false,
    ]);
    const loaded = await loadWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
    expect(readSheetGrid(loaded, "Missing")).toBeNull();
    const grid = readSheetGrid(loaded, "S")!;
    expect(grid[1].cells.map((c) => c.text)).toEqual(["2026-07-02", "TRUE", "Malaria", "PV-1", "#N/A", "2", "", "FALSE"]);
    expect(grid[1].cells[5]).toMatchObject({ formula: true });
    expect(grid[1].cells[6]).toMatchObject({ formula: true, missingCachedValue: true });
  });
});
