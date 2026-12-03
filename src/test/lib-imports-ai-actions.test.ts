// @vitest-environment node
import ExcelJS from "exceljs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppProfile } from "@/lib/auth-types";
import type { ImportBatchRow, ImportRowRecord } from "@/lib/imports/server";
import { createFakeSupabase, type FakeQuery, type FakeResponse } from "@/test/supabase-fake";

const assist = vi.hoisted(() => ({
  aiConfigured: vi.fn(() => true),
  classifySheets: vi.fn(),
  suggestColumnMapping: vi.fn(),
  suggestValueMatches: vi.fn(),
}));

vi.mock("@/lib/imports/ai/assist", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/imports/ai/assist")>();
  return { ...actual, ...assist };
});

import {
  MAX_AI_CALLS_PER_BATCH,
  analyzeWorkbook,
  answerValueQuestions,
  batchAiView,
  collectQuestions,
  questionsForBatch,
  suggestMappingWithAi,
  suggestValuesWithAi,
} from "@/lib/imports/ai/actions";

const MDA = "00000000-0000-0000-0000-00000000000a";
const OTHER_MDA = "00000000-0000-0000-0000-00000000000b";
const USER = "user-1";

const profile: AppProfile = {
  id: USER,
  full_name: "T",
  role: "mda_user",
  memberships: [
    { id: "m1", mda_id: MDA, membership_role: "funding_submitter" },
    { id: "m2", mda_id: MDA, membership_role: "expenditure_submitter" },
  ],
  facilityAssignments: [],
};

const REFERENCE: Record<string, unknown[]> = {
  mdas: [
    { id: MDA, name: "Ministry of Health", code: "052100100100", abbreviation: "MoH", active: true },
    { id: OTHER_MDA, name: "Hospitals Board", code: "052100300100", abbreviation: null, active: true },
    { id: "old", name: "Old", code: "0", abbreviation: null, active: false },
  ],
  programme_areas: [{ id: "p1", name: "Malaria", slug: "malaria", active: true }],
  funding_sources: [
    { id: "s1", name: "State Budget Release", slug: "state-budget-release", active: true },
    { id: "s-un", name: "Unspecified", slug: "unspecified", active: true },
  ],
  expenditure_categories: [{ id: "c1", name: "Drugs", slug: "drugs", active: true }],
  expenditure_items: [],
  payment_methods: [{ id: "pm1", name: "Transfer", slug: "transfer", active: true }],
  lgas: [{ id: "lga1", name: "Bebeji", active: true }],
};

const HEADERS = ["Date", "MDA", "Programme", "Amount", "Source", "Ref"];
const MAPPING = { transaction_date: "Date", mda: "MDA", programme_area: "Programme", amount: "Amount", funding_source: "Source", reference_no: "Ref" };

function makeBatch(overrides: Partial<ImportBatchRow> = {}): ImportBatchRow {
  return {
    id: "b1",
    created_by: USER,
    ledger_type: "funding",
    status: "needs_mapping",
    source_file_name: "f.csv",
    source_format: "csv",
    source_storage_path: "user-1/b1/f.csv",
    source_sha256: "x",
    source_size_bytes: 1,
    sheets: [],
    sheet_name: "CSV",
    header_row_number: 1,
    headers: HEADERS,
    mapping: MAPPING,
    options: {},
    extraction: { data_rows: 2 },
    revision: 1,
    plan_hash: null,
    summary: {},
    receipt: null,
    last_error: null,
    created_at: "",
    updated_at: "",
    committed_at: null,
    ...overrides,
  };
}

function row(n: number, raw: Record<string, string>, extra: Partial<ImportRowRecord> = {}): ImportRowRecord {
  return {
    id: `r${n}`,
    batch_id: "b1",
    source_row_number: n,
    raw,
    source_meta: {},
    overrides: {},
    proposed: null,
    disposition: "blocked",
    issues: [],
    user_excluded: false,
    committed_entry_id: null,
    committed_public_id: null,
    ...extra,
  };
}

const unknownIssue = (field: string) => ({ severity: "blocker" as const, code: "reference_unknown", field: field as never, message: "?" });

function setup(batch: ImportBatchRow, rows: ImportRowRecord[] = [], overrides?: (q: FakeQuery) => FakeResponse | undefined) {
  const state = { batch };
  const fake = createFakeSupabase({
    respond: (q) => {
      const custom = overrides?.(q);
      if (custom) return custom;
      if (q.op === "rpc") return { data: "hash" };
      if (q.table === "import_batches") {
        if (q.op === "update") {
          state.batch = { ...state.batch, ...(q.payload as Partial<ImportBatchRow>) };
          return { data: null };
        }
        return { data: { ...state.batch } };
      }
      if (q.table === "import_rows") return { data: q.op === "select" ? rows : null };
      if (q.table in REFERENCE) return { data: REFERENCE[q.table] };
      return { data: [] };
    },
  });
  const download = vi.fn(async () => ({ data: null as Blob | null, error: null as { message: string } | null }));
  fake.client.storage = { from: vi.fn(() => ({ download })) };
  return { fake, state, download };
}

const aiOf = (batch: ImportBatchRow) => (batch.extraction as { ai: Record<string, unknown> }).ai;

beforeEach(() => {
  assist.aiConfigured.mockReturnValue(true);
  assist.classifySheets.mockReset();
  assist.suggestColumnMapping.mockReset();
  assist.suggestValueMatches.mockReset();
});

describe("analyzeWorkbook", () => {
  const csv = `${HEADERS.join(",")}\n2026-07-01,MoH,Malaria,100,State,R1\n`;

  it("stores only the keyword classification when AI isn't configured", async () => {
    assist.aiConfigured.mockReturnValue(false);
    const { fake, state, download } = setup(makeBatch());
    download.mockResolvedValueOnce({ data: new Blob([csv]), error: null });
    await analyzeWorkbook(fake.client, profile, "b1");
    const ai = aiOf(state.batch);
    expect(ai.heuristics).toEqual([expect.objectContaining({ sheet_name: "CSV", kind: expect.any(String) })]);
    expect(ai.classification_error).toMatch(/isn't configured/);
    expect(assist.classifySheets).not.toHaveBeenCalled();
    // Existing extraction keys are preserved.
    expect(state.batch.extraction.data_rows).toBe(2);
  });

  it("classifies workbook sheets and logs the call", async () => {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Receipts").addRow(HEADERS);
    workbook.getWorksheet("Receipts")!.addRow(["2026-07-01", "MoH", "Malaria", 100, "State", "R1"]);
    workbook.addWorksheet("Hidden", { state: "hidden" }).addRow(["x"]);
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
    const { fake, state, download } = setup(makeBatch({ source_format: "xlsx" }));
    download.mockResolvedValueOnce({ data: new Blob([new Uint8Array(buffer)]), error: null });
    assist.classifySheets.mockResolvedValueOnce({ sheets: [{ sheet_name: "Receipts", kind: "funding_ledger" }], workbook_notes: ["n"] });
    await analyzeWorkbook(fake.client, profile, "b1");
    const profiles = assist.classifySheets.mock.calls[0][0] as Array<{ name: string; state: string }>;
    expect(profiles.map((p) => [p.name, p.state])).toEqual([["Receipts", "visible"], ["Hidden", "hidden"]]);
    const ai = aiOf(state.batch) as { classification: { sheets: unknown[]; model: string }; calls: Array<{ action: string; by: string }>; classification_error: null };
    expect(ai.classification.sheets).toHaveLength(1);
    expect(ai.classification.model).toBeTruthy();
    expect(ai.classification_error).toBeNull();
    expect(ai.calls).toEqual([expect.objectContaining({ action: "classify_sheets", by: USER })]);
  });

  it("records a failed classification and raises ai_failed", async () => {
    const { fake, state, download } = setup(makeBatch());
    download.mockResolvedValueOnce({ data: new Blob([csv]), error: null });
    assist.classifySheets.mockRejectedValueOnce(new Error("timeout"));
    await expect(analyzeWorkbook(fake.client, profile, "b1")).rejects.toMatchObject({ status: 502, code: "ai_failed" });
    expect(aiOf(state.batch).classification_error).toBe("AI classification failed: timeout");
    expect(aiOf(state.batch).calls).toHaveLength(1);
  });

  it("enforces the per-batch AI call limit", async () => {
    const calls = Array.from({ length: MAX_AI_CALLS_PER_BATCH }, () => ({ action: "x" }));
    const { fake, download } = setup(makeBatch({ extraction: { ai: { calls } } }));
    download.mockResolvedValueOnce({ data: new Blob([csv]), error: null });
    await expect(analyzeWorkbook(fake.client, profile, "b1")).rejects.toMatchObject({ status: 429, code: "ai_limit" });
  });

  it("surfaces download and save errors", async () => {
    const { fake, download } = setup(makeBatch());
    download.mockResolvedValueOnce({ data: null, error: { message: "missing" } });
    await expect(analyzeWorkbook(fake.client, profile, "b1")).rejects.toThrow("Reading the source file: missing");

    assist.aiConfigured.mockReturnValue(false);
    const failing = setup(makeBatch(), [], (q) => (q.op === "update" ? { error: { message: "rls" } } : undefined));
    failing.download.mockResolvedValueOnce({ data: new Blob([csv]), error: null });
    await expect(analyzeWorkbook(failing.fake.client, profile, "b1")).rejects.toThrow("Saving AI results: rls");
  });

  it("refuses closed batches", async () => {
    const { fake } = setup(makeBatch({ status: "completed" }));
    await expect(analyzeWorkbook(fake.client, profile, "b1")).rejects.toMatchObject({ code: "batch_closed" });
  });
});

describe("suggestMappingWithAi", () => {
  it("needs a chosen sheet and configured AI", async () => {
    const { fake } = setup(makeBatch({ headers: [] }));
    await expect(suggestMappingWithAi(fake.client, profile, "b1")).rejects.toThrow("Choose a sheet first.");
    assist.aiConfigured.mockReturnValue(false);
    const other = setup(makeBatch());
    await expect(suggestMappingWithAi(other.fake.client, profile, "b1")).rejects.toMatchObject({ status: 503, code: "ai_unavailable" });
  });

  it("sends a staged-row profile and stores suggestions", async () => {
    const rows = [row(2, { Date: "2026-07-01", MDA: "MoH", Programme: "Malaria", Amount: "100", Source: "S", Ref: "R1" })];
    const { fake, state } = setup(makeBatch({ sheet_name: null, header_row_number: null }), rows);
    assist.suggestColumnMapping.mockResolvedValueOnce([{ field: "amount", header: "Amount", confidence: 0.9 }]);
    await suggestMappingWithAi(fake.client, profile, "b1");
    const [ledger, sheetProfile, mapping] = assist.suggestColumnMapping.mock.calls[0];
    expect(ledger).toBe("funding");
    expect(sheetProfile).toMatchObject({ name: "CSV", headers: HEADERS });
    expect(mapping).toEqual(MAPPING);
    const ai = aiOf(state.batch) as { mapping_suggestions: { suggestions: unknown[]; sheet: string | null }; calls: unknown[] };
    expect(ai.mapping_suggestions.suggestions).toHaveLength(1);
    expect(ai.mapping_suggestions.sheet).toBeNull();
    expect(ai.calls).toHaveLength(1);
  });

  it("logs the call and raises when the model fails", async () => {
    const { fake, state } = setup(makeBatch());
    assist.suggestColumnMapping.mockRejectedValueOnce(new Error("bad json"));
    await expect(suggestMappingWithAi(fake.client, profile, "b1")).rejects.toThrow(/AI mapping request failed \(bad json\)/);
    expect(aiOf(state.batch).calls).toHaveLength(1);
  });
});

describe("collectQuestions", () => {
  it("groups unmatched values by field and normalised text, most rows first", () => {
    const batch = makeBatch();
    const rows = [
      row(2, { Programme: "Malria", Source: "Donor" }, { issues: [unknownIssue("programme_area"), unknownIssue("funding_source")] }),
      row(3, { Programme: " malria " }, { issues: [unknownIssue("programme_area")] }),
      row(4, { Programme: "Excluded" }, { issues: [unknownIssue("programme_area")], user_excluded: true }),
      row(5, { Programme: "" }, { issues: [unknownIssue("programme_area")] }),
      row(6, { Amount: "x" }, { issues: [{ severity: "blocker", code: "amount_invalid", field: "amount", message: "" }] }),
      row(7, { Programme: "Raw" }, { overrides: { Programme: "Overridden" }, issues: [{ ...unknownIssue("programme_area"), code: "reference_ambiguous" }] }),
      row(8, {}, { issues: [{ severity: "blocker", code: "reference_unknown", message: "no field" }] }),
    ];
    const questions = collectQuestions(batch, rows);
    expect(questions).toEqual([
      { field: "programme_area", source_text: "Malria", rows: 2 },
      { field: "funding_source", source_text: "Donor", rows: 1 },
      { field: "programme_area", source_text: "Overridden", rows: 1 },
    ]);
  });

  it("skips fields that aren't mapped", () => {
    const batch = makeBatch({ mapping: {} });
    expect(collectQuestions(batch, [row(2, { Programme: "x" }, { issues: [unknownIssue("programme_area")] })])).toEqual([]);
  });
});

describe("questionsForBatch", () => {
  it("returns nothing (and loads nothing) without questions", async () => {
    const { fake } = setup(makeBatch());
    await expect(questionsForBatch(fake.client, profile, makeBatch(), [])).resolves.toEqual([]);
    expect(fake.queries).toHaveLength(0);
  });

  it("attaches answer options, existing answers and AI suggestions", async () => {
    const batch = makeBatch({
      ledger_type: "expenditure",
      mapping: { ...MAPPING },
      options: { value_aliases: { mda: { hmb: OTHER_MDA } } },
      extraction: { ai: { value_matches: { matches: [{ field: "funding_source", source_text: "DONOR", ref_id: "s1", confidence: 0.7 }] } } },
    });
    const rows = [row(2, { MDA: "HMB", Source: "Donor" }, { issues: [unknownIssue("mda"), unknownIssue("funding_source")] })];
    const { fake } = setup(batch);
    const views = await questionsForBatch(fake.client, profile, batch, rows);
    const mda = views.find((v) => v.field === "mda")!;
    expect(mda.key).toBe("mda:hmb");
    expect(mda.answer).toBe(OTHER_MDA);
    expect(mda.suggestion).toBeNull();
    expect(mda.options).toEqual([
      { id: MDA, name: "Ministry of Health", aliases: ["052100100100", "MoH"] },
      { id: OTHER_MDA, name: "Hospitals Board", aliases: ["052100300100"], note: "not your MDA — rows will stay blocked" },
    ]);
    const source = views.find((v) => v.field === "funding_source")!;
    // Expenditure answers never offer the Unspecified source.
    expect(source.options).toEqual([{ id: "s1", name: "State Budget Release" }]);
    expect(source.answer).toBeUndefined();
    expect(source.suggestion).toMatchObject({ ref_id: "s1" });
  });

  it("offers the Unspecified source for funding batches", async () => {
    const batch = makeBatch();
    const rows = [row(2, { Source: "Donor" }, { issues: [unknownIssue("funding_source")] })];
    const { fake } = setup(batch);
    const [view] = await questionsForBatch(fake.client, profile, batch, rows);
    expect(view.options.map((o) => o.id)).toEqual(["s1", "s-un"]);
  });
});

describe("suggestValuesWithAi", () => {
  it("requires unanswered questions", async () => {
    const rows = [row(2, { Programme: "Malria" }, { issues: [unknownIssue("programme_area")] })];
    const { fake } = setup(makeBatch({ options: { value_aliases: { programme_area: { malria: null } } } }), rows);
    await expect(suggestValuesWithAi(fake.client, profile, "b1")).rejects.toThrow("There are no unanswered value questions.");
  });

  it("asks the model about open questions and stores matches", async () => {
    const rows = [row(2, { Programme: "Malria" }, { issues: [unknownIssue("programme_area")] })];
    const { fake, state } = setup(makeBatch(), rows);
    assist.suggestValueMatches.mockResolvedValueOnce([{ field: "programme_area", source_text: "Malria", ref_id: "p1", confidence: 0.9 }]);
    await suggestValuesWithAi(fake.client, profile, "b1");
    const [questions, options] = assist.suggestValueMatches.mock.calls[0];
    expect(questions).toEqual([{ field: "programme_area", source_text: "Malria", rows: 1 }]);
    expect(options.programme_area).toEqual([{ id: "p1", name: "Malaria" }]);
    expect((aiOf(state.batch) as { value_matches: { matches: unknown[] } }).value_matches.matches).toHaveLength(1);
  });

  it("logs the call and raises on model failure", async () => {
    const rows = [row(2, { Programme: "Malria" }, { issues: [unknownIssue("programme_area")] })];
    const { fake, state } = setup(makeBatch(), rows);
    assist.suggestValueMatches.mockRejectedValueOnce(new Error("rate"));
    await expect(suggestValuesWithAi(fake.client, profile, "b1")).rejects.toMatchObject({ code: "ai_failed" });
    expect(aiOf(state.batch).calls).toHaveLength(1);
  });
});

describe("answerValueQuestions", () => {
  it("rejects fields that can't be aliased and inactive answers", async () => {
    const { fake } = setup(makeBatch());
    await expect(
      answerValueQuestions(fake.client, profile, "b1", [{ field: "amount", source_text: "x", ref_id: null }]),
    ).rejects.toThrow(/can't be answered here/);
    await expect(
      answerValueQuestions(fake.client, profile, "b1", [{ field: "mda", source_text: "Old", ref_id: "old" }]),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("merges answers into value aliases, clears the plan and revalidates", async () => {
    const batch = makeBatch({ options: { default_mda_id: MDA, value_aliases: { mda: { moh: MDA } } } });
    const { fake, state } = setup(batch, [row(2, { Programme: "Malria" })]);
    await answerValueQuestions(fake.client, profile, "b1", [
      { field: "programme_area", source_text: "  Malria ", ref_id: "p1" },
      { field: "funding_source", source_text: "Donor", ref_id: null },
    ]);
    const update = fake.on("import_batches").find((q) => q.op === "update")!;
    expect(update.payload).toEqual({
      options: {
        default_mda_id: MDA,
        value_aliases: { mda: { moh: MDA }, programme_area: { malria: "p1" }, funding_source: { donor: null } },
      },
      plan_hash: null,
    });
    // revalidateBatch ran and wrote the summary.
    expect(state.batch.summary).toMatchObject({ counts: { total: 1 } });
  });

  it("surfaces save errors", async () => {
    const { fake } = setup(makeBatch(), [], (q) => (q.op === "update" ? { error: { message: "x" } } : undefined));
    await expect(answerValueQuestions(fake.client, profile, "b1", [])).rejects.toThrow("Saving your answers: x");
  });
});

describe("batchAiView", () => {
  it("summarises the stored AI state with defaults", () => {
    expect(batchAiView(makeBatch())).toMatchObject({
      configured: true,
      calls_used: 0,
      calls_limit: MAX_AI_CALLS_PER_BATCH,
      heuristics: null,
      classification: null,
      classification_error: null,
      mapping_suggestions: null,
    });
    const view = batchAiView(makeBatch({ extraction: { ai: { calls: [{}, {}], heuristics: [], classification_error: "e" } } }));
    expect(view).toMatchObject({ calls_used: 2, heuristics: [], classification_error: "e" });
  });
});
