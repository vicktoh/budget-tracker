// @vitest-environment node
import ExcelJS from "exceljs";
import { describe, expect, it, vi } from "vitest";
import type { AppProfile } from "@/lib/auth-types";
import {
  ImportError,
  MAX_DATA_ROWS,
  SOURCE_BUCKET,
  assertOpen,
  cancelBatch,
  commitBatch,
  createBatch,
  defaultValueOptions,
  importableLedgers,
  inspectSource,
  listBatches,
  loadBatch,
  loadReference,
  loadRows,
  permittedMdaOptions,
  referenceLabels,
  revalidateBatch,
  selectSheet,
  throwIf,
  updateMapping,
  updateRow,
  type ImportBatchRow,
  type ImportRowRecord,
} from "@/lib/imports/server";
import { createFakeSupabase, type FakeQuery, type FakeResponse } from "@/test/supabase-fake";

const MDA = "00000000-0000-0000-0000-00000000000a";
const OTHER_MDA = "00000000-0000-0000-0000-00000000000b";
const USER = "user-1";

function profile(
  role: AppProfile["role"] = "mda_user",
  grants: Array<[string, "funding_submitter" | "expenditure_submitter" | "viewer"]> = [[MDA, "funding_submitter"]],
): AppProfile {
  return {
    id: USER,
    full_name: "Test User",
    role,
    memberships: grants.map(([mda_id, membership_role], i) => ({ id: `m${i}`, mda_id, membership_role })),
    facilityAssignments: [],
  };
}

const REFERENCE: Record<string, unknown[]> = {
  mdas: [
    { id: MDA, name: "Ministry of Health", code: "052100100100", abbreviation: "MoH", active: true },
    { id: OTHER_MDA, name: "Hospitals Board", code: "052100300100", abbreviation: null, active: true },
    { id: "mda-old", name: "Old Agency", code: "000", abbreviation: null, active: false },
  ],
  programme_areas: [
    { id: "p1", name: "Malaria", slug: "malaria", active: true },
    { id: "p-off", name: "Retired", slug: "retired", active: false },
  ],
  funding_sources: [{ id: "s1", name: "State Budget Release", slug: "state-budget-release", active: true }],
  expenditure_categories: [{ id: "c1", name: "Drugs", slug: "drugs", active: true }],
  expenditure_items: [{ id: "i1", name: "ACTs", slug: "acts", active: true, expenditure_category_id: "c1" }],
  payment_methods: [{ id: "pm1", name: "Transfer", slug: "transfer", active: true }],
  lgas: [{ id: "lga1", name: "Bebeji", active: true }],
  facilities: [{ id: "f1", name: "PHC Bebeji", lga_id: "lga1", facility_type: "phc", active: true }],
  aop_activities: [{ id: "a1", activity_code: "AOP-1", mda_id: MDA, fiscal_year: 2026, active: true }],
};

const FUNDING_HEADERS = ["Date", "MDA", "Programme", "Amount", "Source", "Ref"];
const FUNDING_MAPPING = {
  transaction_date: "Date",
  mda: "MDA",
  programme_area: "Programme",
  amount: "Amount",
  funding_source: "Source",
  reference_no: "Ref",
};

function makeBatch(overrides: Partial<ImportBatchRow> = {}): ImportBatchRow {
  return {
    id: "b1",
    created_by: USER,
    ledger_type: "funding",
    status: "needs_mapping",
    source_file_name: "file.csv",
    source_format: "csv",
    source_storage_path: `${USER}/b1/file.csv`,
    source_sha256: "x",
    source_size_bytes: 10,
    sheets: [{ name: "CSV", state: "visible", rowCount: 3 }],
    sheet_name: "CSV",
    header_row_number: 1,
    headers: FUNDING_HEADERS,
    mapping: FUNDING_MAPPING,
    options: {},
    extraction: {},
    revision: 1,
    plan_hash: null,
    summary: {},
    receipt: null,
    last_error: null,
    created_at: "2026-10-01",
    updated_at: "2026-10-01",
    committed_at: null,
    ...overrides,
  };
}

function makeRow(n: number, raw: Record<string, string>, overrides: Partial<ImportRowRecord> = {}): ImportRowRecord {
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
    ...overrides,
  };
}

const GOOD_ROW = { Date: "2026-07-02", MDA: "MoH", Programme: "Malaria", Amount: "1000", Source: "State Budget Release", Ref: "R-1" };

type Setup = {
  batch?: ImportBatchRow | null;
  rows?: ImportRowRecord[];
  existing?: unknown[];
  publications?: unknown[];
  planHash?: string;
  overrides?: (q: FakeQuery) => FakeResponse | undefined;
};

/** Stateful fake: batch updates are applied so later loads see them. */
function setup(opts: Setup = {}) {
  const state = { batch: opts.batch === undefined ? makeBatch() : opts.batch, rows: opts.rows ?? [] };
  const fake = createFakeSupabase({
    respond: (q) => {
      const custom = opts.overrides?.(q);
      if (custom) return custom;
      if (q.op === "rpc") {
        if (q.table === "import_batch_plan_hash") return { data: opts.planHash ?? "hash-1" };
        return undefined;
      }
      if (q.table === "import_batches") {
        if (q.op === "update") {
          if (state.batch) state.batch = { ...state.batch, ...(q.payload as Partial<ImportBatchRow>) };
          return { data: null };
        }
        if (q.op === "select" && q.terminal === "maybeSingle") return { data: state.batch ? { ...state.batch } : null };
        return { data: state.batch ? [state.batch] : [] };
      }
      if (q.table === "import_rows") {
        if (q.op === "update") return { data: null, count: 1 };
        if (q.op === "select") return { data: state.rows };
        return { data: null };
      }
      if (q.table in REFERENCE) return { data: REFERENCE[q.table] };
      if (q.table === "budget_implementation_report_publications") return { data: opts.publications ?? [] };
      if (q.table === "funding_entries" || q.table === "expenditure_entries") return { data: opts.existing ?? [] };
      return undefined;
    },
  });
  const upload = vi.fn(async () => ({ data: {}, error: null as null | { message: string } }));
  const download = vi.fn(async () => ({ data: null as null | Blob, error: null as null | { message: string } }));
  const storageFrom = vi.fn(() => ({ upload, download }));
  fake.client.storage = { from: storageFrom };
  return { fake, state, upload, download, storageFrom };
}

async function xlsxBuffer(sheets: Array<{ name: string; rows: unknown[][]; hidden?: boolean }>): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  for (const sheet of sheets) {
    const ws = workbook.addWorksheet(sheet.name, sheet.hidden ? { state: "hidden" } : undefined);
    for (const row of sheet.rows) ws.addRow(row);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

const csvBuffer = (text: string) => Buffer.from(text, "utf-8");

describe("throwIf / ImportError", () => {
  it("wraps database errors with context and code", () => {
    expect(() => throwIf(null, "x")).not.toThrow();
    try {
      throwIf({ message: "boom", code: "42P01" }, "Loading");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ImportError);
      expect((error as ImportError).message).toBe("Loading: boom");
      expect((error as ImportError).status).toBe(500);
      expect((error as ImportError).code).toBe("42P01");
    }
    try {
      throwIf({ message: "no code" }, "Ctx");
    } catch (error) {
      expect((error as ImportError).code).toBe("db_error");
    }
  });

  it("defaults status 400 and code import_error", () => {
    const error = new ImportError("x");
    expect(error.status).toBe(400);
    expect(error.code).toBe("import_error");
  });
});

describe("importableLedgers", () => {
  it("gives admins both ledgers and other non-MDA roles none", () => {
    expect(importableLedgers(profile("admin", []))).toEqual(["funding", "expenditure"]);
    expect(importableLedgers(profile("reviewer", []))).toEqual([]);
    expect(importableLedgers(profile("facility_user", []))).toEqual([]);
  });

  it("lists ledgers by MDA user grant", () => {
    expect(importableLedgers(profile("mda_user", [[MDA, "funding_submitter"]]))).toEqual(["funding"]);
    expect(importableLedgers(profile("mda_user", [[MDA, "expenditure_submitter"]]))).toEqual(["expenditure"]);
    expect(importableLedgers(profile("mda_user", [[MDA, "viewer"]]))).toEqual([]);
  });
});

describe("inspectSource", () => {
  it("rejects unsupported extensions", async () => {
    await expect(inspectSource("a.xls", Buffer.from("x"))).rejects.toThrow(/legacy \.xls/);
    await expect(inspectSource("a.xlsm", Buffer.from("x"))).rejects.toThrow(/Macro-enabled/);
    await expect(inspectSource("a.pdf", Buffer.from("x"))).rejects.toThrow(/Upload a \.csv/);
  });

  it("rejects binary and non-UTF-8 CSVs", async () => {
    await expect(inspectSource("a.csv", Buffer.from([0x41, 0x00, 0x42]))).rejects.toThrow(/binary data/);
    await expect(inspectSource("a.CSV", Buffer.from([0xff, 0xfe, 0x41]))).rejects.toThrow(/not UTF-8/);
  });

  it("surfaces CSV parse errors as ImportError", async () => {
    await expect(inspectSource("a.csv", csvBuffer('a,b\n"unterminated,1'))).rejects.toBeInstanceOf(ImportError);
  });

  it("parses CSV into a grid with one CSV sheet", async () => {
    const source = await inspectSource("a.csv", csvBuffer("A,B\n1,2\n"));
    expect(source.format).toBe("csv");
    expect(source.sheets).toEqual([{ name: "CSV", state: "visible", rowCount: 2 }]);
  });

  it("inventories xlsx sheets and rejects non-zip / corrupt workbooks", async () => {
    const buffer = await xlsxBuffer([{ name: "Data", rows: [["A", "B"], [1, 2]] }]);
    const source = await inspectSource("Book.XLSX", buffer);
    expect(source.format).toBe("xlsx");
    expect(source.sheets.map((s) => s.name)).toEqual(["Data"]);
    await expect(inspectSource("a.xlsx", Buffer.from("not a zip at all"))).rejects.toBeInstanceOf(ImportError);
  });
});

describe("createBatch", () => {
  const csv = csvBuffer(`${FUNDING_HEADERS.join(",")}\n2026-07-02,MoH,Malaria,1000,State Budget Release,R-1\n`);

  it("refuses users without a grant for the ledger", async () => {
    const { fake } = setup();
    await expect(
      createBatch({ client: fake.client, profile: profile(), ledger: "expenditure", fileName: "a.csv", contentType: "text/csv", buffer: csv }),
    ).rejects.toMatchObject({ status: 403, code: "forbidden" });
  });

  it("rejects empty and oversized files", async () => {
    const { fake } = setup();
    const base = { client: fake.client, profile: profile(), ledger: "funding" as const, fileName: "a.csv", contentType: "" };
    await expect(createBatch({ ...base, buffer: Buffer.alloc(0) })).rejects.toThrow("The file is empty.");
    await expect(createBatch({ ...base, buffer: Buffer.alloc(10 * 1024 * 1024 + 1, 0x41) })).rejects.toThrow(/10 MB/);
  });

  it("stores the source, creates the batch and stages CSV rows", async () => {
    const { fake, upload, storageFrom, state } = setup({ rows: [makeRow(2, GOOD_ROW)] });
    const id = await createBatch({
      client: fake.client,
      profile: profile(),
      ledger: "funding",
      fileName: "../My Funding (Q3).csv",
      contentType: "",
      buffer: csv,
    });
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(storageFrom).toHaveBeenCalledWith(SOURCE_BUCKET);
    const [path, , uploadOpts] = upload.mock.calls[0] as unknown as [string, Buffer, { contentType: string; upsert: boolean }];
    expect(path).toBe(`${USER}/${id}/.._My_Funding_Q3_.csv`);
    expect(uploadOpts).toEqual({ contentType: "application/octet-stream", upsert: false });

    const insert = fake.on("import_batches").find((q) => q.op === "insert")!;
    expect(insert.payload).toMatchObject({
      id,
      created_by: USER,
      ledger_type: "funding",
      status: "needs_sheet",
      source_format: "csv",
      source_size_bytes: csv.length,
    });
    expect((insert.payload as { source_sha256: string }).source_sha256).toMatch(/^[0-9a-f]{64}$/);

    const rowQueries = fake.on("import_rows");
    const del = rowQueries.find((q) => q.op === "delete")!;
    expect(del.arg("eq")).toEqual(["batch_id", id]);
    const staged = rowQueries.find((q) => q.op === "insert")!;
    expect(staged.payload).toEqual([
      expect.objectContaining({ batch_id: id, source_row_number: 2, raw: expect.objectContaining({ Ref: "R-1" }) }),
    ]);
    // The layout update suggests a mapping and defaults the single MDA.
    expect(state.batch).toMatchObject({ options: { default_mda_id: MDA }, mapping: FUNDING_MAPPING });
  });

  it("fails when the upload fails", async () => {
    const { fake, upload } = setup();
    upload.mockResolvedValueOnce({ data: {}, error: { message: "quota" } });
    await expect(
      createBatch({ client: fake.client, profile: profile(), ledger: "funding", fileName: "a.csv", contentType: "text/csv", buffer: csv }),
    ).rejects.toThrow("Storing the source file: quota");
  });

  it("auto-selects the only usable sheet of a workbook", async () => {
    const buffer = await xlsxBuffer([
      { name: "Data", rows: [FUNDING_HEADERS, ["2026-07-02", "MoH", "Malaria", 1000, "State Budget Release", "R-1"]] },
      { name: "Notes", rows: [["only a title"]] },
      { name: "Hidden", rows: [["A", "B"], [1, 2]], hidden: true },
    ]);
    const { fake, state } = setup({ batch: makeBatch({ source_format: "xlsx", sheets: [] }) });
    // createBatch inserts; the fake returns the pre-set batch for loads, so give it the real sheets.
    state.batch = makeBatch({
      source_format: "xlsx",
      sheets: [
        { name: "Data", state: "visible", rowCount: 2 },
        { name: "Notes", state: "visible", rowCount: 1 },
        { name: "Hidden", state: "hidden", rowCount: 2 },
      ],
    });
    await createBatch({ client: fake.client, profile: profile(), ledger: "funding", fileName: "a.xlsx", contentType: "x", buffer });
    expect(state.batch!.sheet_name).toBe("Data");
    expect(fake.on("import_rows").some((q) => q.op === "insert")).toBe(true);
  });

  it("leaves the sheet choice to the user when several sheets qualify", async () => {
    const buffer = await xlsxBuffer([
      { name: "One", rows: [["A", "B"], [1, 2]] },
      { name: "Two", rows: [["A", "B"], [1, 2]] },
    ]);
    const { fake } = setup();
    await createBatch({ client: fake.client, profile: profile(), ledger: "funding", fileName: "a.xlsx", contentType: "x", buffer });
    expect(fake.on("import_rows")).toHaveLength(0);
  });
});

describe("loadBatch / loadRows / listBatches", () => {
  it("loads a batch by id and 404s when missing", async () => {
    const { fake } = setup();
    await expect(loadBatch(fake.client, "b1")).resolves.toMatchObject({ id: "b1" });
    expect(fake.last("import_batches").arg("eq")).toEqual(["id", "b1"]);
    const missing = setup({ batch: null });
    await expect(loadBatch(missing.fake.client, "b1")).rejects.toMatchObject({ status: 404, code: "not_found" });
  });

  it("propagates load errors", async () => {
    const { fake } = setup({ overrides: (q) => (q.table === "import_batches" ? { error: { message: "down" } } : undefined) });
    await expect(loadBatch(fake.client, "b1")).rejects.toThrow("Loading the import batch: down");
  });

  it("pages through rows 1000 at a time", async () => {
    const page = Array.from({ length: 1000 }, (_, i) => makeRow(i + 2, {}));
    let call = 0;
    const { fake } = setup({
      overrides: (q) => (q.table === "import_rows" ? { data: call++ === 0 ? page : [makeRow(9999, {})] } : undefined),
    });
    const rows = await loadRows(fake.client, "b1");
    expect(rows).toHaveLength(1001);
    const queries = fake.on("import_rows");
    expect(queries.map((q) => q.arg("range"))).toEqual([[0, 999], [1000, 1999]]);
    expect(queries[0].arg("order")).toEqual(["source_row_number", { ascending: true }]);
  });

  it("throws on paging errors", async () => {
    const { fake } = setup({ overrides: (q) => (q.table === "import_rows" ? { error: { message: "rls" } } : undefined) });
    await expect(loadRows(fake.client, "b1")).rejects.toThrow("Loading data: rls");
  });

  it("lists the user's 20 latest batches", async () => {
    const { fake } = setup();
    await expect(listBatches(fake.client, profile())).resolves.toHaveLength(1);
    const q = fake.last("import_batches");
    expect(q.arg("eq")).toEqual(["created_by", USER]);
    expect(q.arg("order")).toEqual(["created_at", { ascending: false }]);
    expect(q.arg("limit")).toEqual([20]);
    const failing = setup({ overrides: (qq) => (qq.table === "import_batches" ? { error: { message: "x" } } : undefined) });
    await expect(listBatches(failing.fake.client, profile())).rejects.toThrow("Loading your imports: x");
    const empty = setup({ overrides: (qq) => (qq.table === "import_batches" ? { data: null } : undefined) });
    await expect(listBatches(empty.fake.client, profile())).resolves.toEqual([]);
  });
});

describe("assertOpen", () => {
  it("rejects other users and closed batches", () => {
    expect(() => assertOpen(makeBatch({ created_by: "someone" }), profile())).toThrow(/Only the user/);
    expect(() => assertOpen(makeBatch({ status: "completed" }), profile())).toThrow(/completed/);
    expect(() => assertOpen(makeBatch({ status: "cancelled" }), profile())).toThrow(/cancelled/);
    expect(() => assertOpen(makeBatch(), profile())).not.toThrow();
  });
});

describe("selectSheet", () => {
  it("only applies to workbooks with that sheet", async () => {
    const { fake } = setup();
    await expect(selectSheet(fake.client, profile(), "b1", "CSV")).rejects.toThrow(/Only workbooks/);
    const xl = setup({ batch: makeBatch({ source_format: "xlsx", sheets: [{ name: "A", state: "visible", rowCount: 2 }] }) });
    await expect(selectSheet(xl.fake.client, profile(), "b1", "Missing")).rejects.toThrow(/not in the workbook/);
  });

  it("downloads the source when no buffer is given and stages the sheet", async () => {
    const buffer = await xlsxBuffer([{ name: "Data", rows: [FUNDING_HEADERS, ["2026-07-02", "MoH", "Malaria", 1000, "State Budget Release", "R-1"]] }]);
    const { fake, download, state } = setup({
      batch: makeBatch({ source_format: "xlsx", sheets: [{ name: "Data", state: "visible", rowCount: 2 }], extraction: { ai: { heuristics: [1], mapping_suggestions: { x: 1 } } } }),
    });
    download.mockResolvedValueOnce({ data: new Blob([new Uint8Array(buffer)]), error: null });
    await selectSheet(fake.client, profile(), "b1", "Data");
    expect(download).toHaveBeenCalledWith(`${USER}/b1/file.csv`);
    expect(state.batch!.sheet_name).toBe("Data");
    // AI classification survives but per-sheet suggestions are dropped.
    expect((state.batch!.extraction as { ai: Record<string, unknown> }).ai).toEqual({
      heuristics: [1],
      mapping_suggestions: undefined,
      value_matches: undefined,
    });
  });

  it("reports download errors", async () => {
    const { fake, download } = setup({ batch: makeBatch({ source_format: "xlsx", sheets: [{ name: "Data", state: "visible", rowCount: 2 }] }) });
    download.mockResolvedValueOnce({ data: null, error: { message: "gone" } });
    await expect(selectSheet(fake.client, profile(), "b1", "Data")).rejects.toThrow("Reading the source file: gone");
  });

  it("rejects sheets with no table, no data rows, or too many rows", async () => {
    const cases: Array<[unknown[][], RegExp]> = [
      [[["just one cell"]], /No table was found in sheet "S"/],
      [[["A", "B"]], /no data rows/],
    ];
    for (const [rows, message] of cases) {
      const buffer = await xlsxBuffer([{ name: "S", rows }]);
      const { fake } = setup({ batch: makeBatch({ source_format: "xlsx", sheets: [{ name: "S", state: "visible", rowCount: 2 }] }) });
      await expect(selectSheet(fake.client, profile(), "b1", "S", buffer)).rejects.toThrow(message);
    }
    const big = await xlsxBuffer([{ name: "S", rows: [["A", "B"], ...Array.from({ length: MAX_DATA_ROWS + 1 }, (_, i) => [i + 1, "x"])] }]);
    const { fake } = setup({ batch: makeBatch({ source_format: "xlsx", sheets: [{ name: "S", state: "visible", rowCount: 2 }] }) });
    await expect(selectSheet(fake.client, profile(), "b1", "S", big)).rejects.toThrow(/Split it into files of 5000/);
  });
});

describe("CSV staging errors", () => {
  it("reports a CSV with no header row as 'the file'", async () => {
    const { fake } = setup();
    await expect(
      createBatch({ client: fake.client, profile: profile(), ledger: "funding", fileName: "a.csv", contentType: "", buffer: csvBuffer("only\n") }),
    ).rejects.toThrow(/No table was found in the file/);
  });

  it("surfaces row clearing and staging failures", async () => {
    const csv = csvBuffer("A,B\n1,2\n");
    const del = setup({ overrides: (q) => (q.table === "import_rows" && q.op === "delete" ? { error: { message: "nope" } } : undefined) });
    await expect(
      createBatch({ client: del.fake.client, profile: profile(), ledger: "funding", fileName: "a.csv", contentType: "", buffer: csv }),
    ).rejects.toThrow("Clearing previous rows: nope");
    const ins = setup({ overrides: (q) => (q.table === "import_rows" && q.op === "insert" ? { error: { message: "bad" } } : undefined) });
    await expect(
      createBatch({ client: ins.fake.client, profile: profile(), ledger: "funding", fileName: "a.csv", contentType: "", buffer: csv }),
    ).rejects.toThrow("Staging rows: bad");
    const batchInsert = setup({ overrides: (q) => (q.table === "import_batches" && q.op === "insert" ? { error: { message: "dup" } } : undefined) });
    await expect(
      createBatch({ client: batchInsert.fake.client, profile: profile(), ledger: "funding", fileName: "a.csv", contentType: "", buffer: csv }),
    ).rejects.toThrow("Creating the import batch: dup");
  });
});

describe("updateMapping", () => {
  const options = { date_convention: null, default_mda_id: null };

  it("validates fields, headers and duplicates", async () => {
    const { fake } = setup();
    await expect(updateMapping(fake.client, profile(), "b1", { bogus: "Date" } as never, options)).rejects.toThrow('Unknown field "bogus".');
    await expect(updateMapping(fake.client, profile(), "b1", { amount: "Nope" }, options)).rejects.toThrow('Column "Nope" is not in this file.');
    await expect(updateMapping(fake.client, profile(), "b1", { amount: "Amount", remarks: "Amount" }, options)).rejects.toThrow(/more than one field/);
  });

  it("refuses an MDA the user can't submit for", async () => {
    const { fake } = setup();
    await expect(
      updateMapping(fake.client, profile(), "b1", {}, { ...options, default_mda_id: OTHER_MDA }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("validates per-field defaults against active options", async () => {
    const { fake } = setup();
    await expect(
      updateMapping(fake.client, profile(), "b1", {}, { ...options, field_defaults: { payment_method: "pm1" } }),
    ).rejects.toThrow(/can't take one value/);
    await expect(
      updateMapping(fake.client, profile(), "b1", {}, { ...options, field_defaults: { programme_area: "p-off" } }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("saves the cleaned mapping and options then revalidates", async () => {
    const { fake, state } = setup({ rows: [makeRow(2, GOOD_ROW)] });
    await updateMapping(
      fake.client,
      profile(),
      "b1",
      { ...FUNDING_MAPPING, remarks: "" },
      { ...options, default_mda_id: MDA, field_defaults: { programme_area: "p1", funding_source: "" } as never },
    );
    const update = fake.on("import_batches").find((q) => q.op === "update")!;
    expect(update.payload).toMatchObject({
      mapping: FUNDING_MAPPING,
      plan_hash: null,
      options: { default_mda_id: MDA, field_defaults: { programme_area: "p1" } },
    });
    expect(update.arg("eq")).toEqual(["id", "b1"]);
    expect(state.batch!.status).toBe("ready_for_review");
    expect(state.batch!.plan_hash).toBe("hash-1");
  });

  it("keeps existing field defaults when none are sent", async () => {
    const { fake } = setup({ batch: makeBatch({ options: { field_defaults: { programme_area: "p1" } } }) });
    await updateMapping(fake.client, profile("admin", []), "b1", FUNDING_MAPPING, options);
    const update = fake.on("import_batches").find((q) => q.op === "update")!;
    expect((update.payload as { options: { field_defaults: unknown } }).options.field_defaults).toEqual({ programme_area: "p1" });
  });

  it("surfaces save errors", async () => {
    const { fake } = setup({ overrides: (q) => (q.table === "import_batches" && q.op === "update" ? { error: { message: "rls" } } : undefined) });
    await expect(updateMapping(fake.client, profile(), "b1", {}, options)).rejects.toThrow("Saving the mapping: rls");
  });
});

describe("updateRow", () => {
  it("validates override headers and value length", async () => {
    const { fake } = setup();
    await expect(updateRow(fake.client, profile(), "b1", "r2", { overrides: { Nope: "x" } })).rejects.toThrow(/not in this file/);
    await expect(updateRow(fake.client, profile(), "b1", "r2", { overrides: { Amount: "9".repeat(501) } })).rejects.toThrow(/500 characters/);
  });

  it("does nothing when there is no change", async () => {
    const { fake } = setup();
    await updateRow(fake.client, profile(), "b1", "r2", {});
    expect(fake.on("import_rows")).toHaveLength(0);
  });

  it("patches overrides and exclusion scoped to the batch", async () => {
    const { fake } = setup({ rows: [makeRow(2, GOOD_ROW)] });
    await updateRow(fake.client, profile(), "b1", "r2", { overrides: { Amount: "2000" }, user_excluded: true });
    const update = fake.on("import_rows").find((q) => q.op === "update")!;
    expect(update.payload).toEqual({ overrides: { Amount: "2000" }, user_excluded: true });
    expect(update.all("eq")).toEqual([["id", "r2"], ["batch_id", "b1"]]);
    expect(update.arg("update")![1]).toEqual({ count: "exact" });
  });

  it("404s when no row matched and surfaces errors", async () => {
    const none = setup({ overrides: (q) => (q.table === "import_rows" && q.op === "update" ? { data: null, count: 0 } : undefined) });
    await expect(updateRow(none.fake.client, profile(), "b1", "rX", { user_excluded: false })).rejects.toMatchObject({ status: 404 });
    const err = setup({ overrides: (q) => (q.table === "import_rows" && q.op === "update" ? { error: { message: "x" } } : undefined) });
    await expect(updateRow(err.fake.client, profile(), "b1", "rX", { user_excluded: false })).rejects.toThrow("Updating the row: x");
  });
});

describe("cancelBatch", () => {
  it("marks the batch cancelled and clears the plan", async () => {
    const { fake, state } = setup();
    await cancelBatch(fake.client, profile(), "b1");
    expect(state.batch).toMatchObject({ status: "cancelled", plan_hash: null });
    const closed = setup({ batch: makeBatch({ status: "completed" }) });
    await expect(cancelBatch(closed.fake.client, profile(), "b1")).rejects.toMatchObject({ code: "batch_closed" });
  });

  it("surfaces update errors", async () => {
    const { fake } = setup({ overrides: (q) => (q.op === "update" ? { error: { message: "x" } } : undefined) });
    await expect(cancelBatch(fake.client, profile(), "b1")).rejects.toThrow("Cancelling the batch: x");
  });
});

describe("reference data", () => {
  it("caches reference data per client and retries after a failure", async () => {
    let fail = true;
    const { fake } = setup({ overrides: (q) => (q.table === "mdas" && fail ? { error: { message: "down" } } : undefined) });
    await expect(loadReference(fake.client)).rejects.toThrow("Loading data: down");
    fail = false;
    await Promise.resolve();
    const first = await loadReference(fake.client);
    const second = await loadReference(fake.client);
    expect(second).toBe(first);
    expect(first.mdas).toHaveLength(3);
    expect(fake.on("mdas")[1].arg("select")).toEqual(["id, name, code, abbreviation, active"]);
    expect(fake.on("expenditure_items")[0].arg("select")).toEqual(["id, name, slug, active, expenditure_category_id"]);
  });

  it("labels every reference id, MDAs with abbreviations", async () => {
    const { fake } = setup();
    const labels = await referenceLabels(fake.client);
    expect(labels[MDA]).toBe("Ministry of Health (MoH)");
    expect(labels[OTHER_MDA]).toBe("Hospitals Board");
    expect(labels.p1).toBe("Malaria");
    expect(labels.pm1).toBe("Transfer");
    expect(labels.lga1).toBe("Bebeji");
  });

  it("offers only active, permitted MDAs", async () => {
    const { fake } = setup();
    await expect(permittedMdaOptions(fake.client, profile(), "funding")).resolves.toEqual([{ id: MDA, name: "Ministry of Health (MoH)" }]);
    await expect(permittedMdaOptions(fake.client, profile("admin", []), "funding")).resolves.toEqual([
      { id: MDA, name: "Ministry of Health (MoH)" },
      { id: OTHER_MDA, name: "Hospitals Board" },
    ]);
  });

  it("lists active default options for each defaultable field", async () => {
    const { fake } = setup();
    await expect(defaultValueOptions(fake.client, "funding")).resolves.toEqual({ programme_area: [{ id: "p1", name: "Malaria" }] });
    await expect(defaultValueOptions(fake.client, "expenditure")).resolves.toEqual({
      programme_area: [{ id: "p1", name: "Malaria" }],
      expenditure_category: [{ id: "c1", name: "Drugs" }],
      payment_method: [{ id: "pm1", name: "Transfer" }],
    });
  });
});

describe("revalidateBatch", () => {
  it("persists changed rows, computes the summary and the plan hash", async () => {
    const rows = [makeRow(2, GOOD_ROW), makeRow(3, { ...GOOD_ROW, Ref: "R-2", MDA: "HMB" })];
    const { fake, state } = setup({ rows, publications: [{ fiscal_year: 2026, quarter: 1 }] });
    const result = await revalidateBatch(fake.client, profile(), "b1");
    expect(result).toEqual({ planHash: "hash-1", changed: true });
    const upsert = fake.on("import_rows").find((q) => q.op === "upsert")!;
    expect(upsert.arg("upsert")![1]).toEqual({ onConflict: "id" });
    const payload = upsert.payload as Array<{ id: string; disposition: string }>;
    expect(payload.map((r) => [r.id, r.disposition])).toEqual([["r2", "eligible"], ["r3", "blocked"]]);
    expect(fake.on("import_batch_plan_hash")[0].payload).toEqual({ p_batch_id: "b1" });
    expect(state.batch).toMatchObject({ status: "ready_for_review", plan_hash: "hash-1", revision: 2, last_error: null });
    expect(state.batch!.summary).toMatchObject({ counts: { total: 2, eligible: 1, blocked: 1 }, eligible_total: "1000.00" });
    // Existing-entry lookups are scoped to the batch's references.
    const existing = fake.on("funding_entries")[0];
    expect(existing.arg("in")).toEqual(["reference_no", ["R-1", "R-2"]]);
    expect(existing.arg("select")![0]).toContain("ref:reference_no");
  });

  it("skips unchanged rows and does not bump the revision", async () => {
    const first = setup({ rows: [makeRow(2, GOOD_ROW)] });
    await revalidateBatch(first.fake.client, profile(), "b1");
    const upserted = (first.fake.on("import_rows").find((q) => q.op === "upsert")!.payload as Array<Record<string, unknown>>)[0];
    const row = makeRow(2, GOOD_ROW, {
      disposition: upserted.disposition as ImportRowRecord["disposition"],
      proposed: upserted.proposed as Record<string, unknown>,
      issues: upserted.issues as ImportRowRecord["issues"],
    });
    const { fake, state } = setup({ rows: [row], batch: makeBatch({ plan_hash: "hash-1" }) });
    const result = await revalidateBatch(fake.client, profile(), "b1");
    expect(result).toEqual({ planHash: "hash-1", changed: false });
    expect(fake.on("import_rows").some((q) => q.op === "upsert")).toBe(false);
    expect(state.batch!.revision).toBe(1);
  });

  it("stays in needs_mapping without a plan hash when required fields are unmapped", async () => {
    const { fake, state } = setup({ rows: [makeRow(2, GOOD_ROW)], batch: makeBatch({ mapping: { amount: "Amount" } }) });
    const result = await revalidateBatch(fake.client, profile(), "b1", { bumpRevision: false });
    expect(result.planHash).toBeNull();
    expect(fake.on("import_batch_plan_hash")).toHaveLength(0);
    expect(state.batch).toMatchObject({ status: "needs_mapping", revision: 1 });
  });

  it("treats a default MDA and defaulted fields as mapped", async () => {
    const mapping: Record<string, string> = { ...FUNDING_MAPPING };
    delete mapping.mda;
    delete mapping.programme_area;
    const { fake, state } = setup({
      rows: [makeRow(2, GOOD_ROW)],
      batch: makeBatch({ mapping, options: { default_mda_id: MDA, field_defaults: { programme_area: "p1" } } }),
    });
    await revalidateBatch(fake.client, profile(), "b1");
    expect(state.batch!.status).toBe("ready_for_review");
  });

  it("loads facilities and AOP activities only for expenditure batches that reference them", async () => {
    const headers = ["Date", "MDA", "Programme", "Amount", "Category", "Method", "Voucher", "Source", "AOP", "LGA", "Facility"];
    const mapping = {
      transaction_date: "Date",
      mda: "MDA",
      programme_area: "Programme",
      amount: "Amount",
      expenditure_category: "Category",
      payment_method: "Method",
      voucher_ref_no: "Voucher",
      funding_source: "Source",
      aop_activity_code: "AOP",
      lga: "LGA",
      facility: "Facility",
    };
    const raw = {
      Date: "2026-07-02",
      MDA: "052100100100",
      Programme: "Malaria",
      Amount: "500",
      Category: "Drugs",
      Method: "Transfer",
      Voucher: "PV-1",
      Source: "State Budget Release",
      AOP: "AOP-1",
      LGA: "bebeji",
      Facility: "PHC Bebeji",
    };
    const { fake } = setup({
      batch: makeBatch({ ledger_type: "expenditure", headers, mapping, options: { value_aliases: { mda: { x: OTHER_MDA }, lga: { y: "lga2" } } } }),
      rows: [makeRow(2, raw)],
      existing: [{ public_id: "EXP-1", amount: "500.00", transaction_date: "2026-07-02", fiscal_year: 2026, mda_id: MDA, ref: "PV-1" }],
    });
    await revalidateBatch(fake.client, profile("mda_user", [[MDA, "expenditure_submitter"]]), "b1");
    expect(fake.on("facilities")[0].arg("in")).toEqual(["lga_id", ["lga1", "lga2"]]);
    const aop = fake.on("aop_activities")[0];
    expect(aop.all("in")).toEqual([["mda_id", [MDA, OTHER_MDA]], ["fiscal_year", [2026]]]);
    expect(fake.on("expenditure_entries")[0].arg("in")).toEqual(["voucher_ref_no", ["PV-1"]]);
    const upsert = fake.on("import_rows").find((q) => q.op === "upsert")!;
    expect((upsert.payload as Array<{ disposition: string }>)[0].disposition).toBe("duplicate");
  });

  it("surfaces publication, upsert, plan-hash and summary save errors", async () => {
    const rows = [makeRow(2, GOOD_ROW)];
    const pub = setup({ rows, overrides: (q) => (q.table === "budget_implementation_report_publications" ? { error: { message: "p" } } : undefined) });
    await expect(revalidateBatch(pub.fake.client, profile(), "b1")).rejects.toThrow("Loading BIR publications: p");
    const ups = setup({ rows, overrides: (q) => (q.op === "upsert" ? { error: { message: "u" } } : undefined) });
    await expect(revalidateBatch(ups.fake.client, profile(), "b1")).rejects.toThrow("Saving validation results: u");
    const hash = setup({ rows, overrides: (q) => (q.op === "rpc" ? { error: { message: "h" } } : undefined) });
    await expect(revalidateBatch(hash.fake.client, profile(), "b1")).rejects.toThrow("Computing the plan fingerprint: h");
    const save = setup({ rows, overrides: (q) => (q.table === "import_batches" && q.op === "update" ? { error: { message: "s" } } : undefined) });
    await expect(revalidateBatch(save.fake.client, profile(), "b1")).rejects.toThrow("Saving the batch summary: s");
  });
});

describe("commitBatch", () => {
  const receipt = {
    ledger_type: "funding" as const,
    inserted_count: 1,
    inserted_total: "1000.00",
    committed_at: "2026-10-02",
    plan_hash: "hash-1",
    entries: [],
    not_inserted: { blocked: 0, duplicate: 0, excluded: 0 },
  };

  it("only lets the uploader confirm", async () => {
    const { fake } = setup({ batch: makeBatch({ created_by: "other" }) });
    await expect(commitBatch(fake.client, profile(), "b1", "hash-1")).rejects.toMatchObject({ status: 403 });
  });

  it("replays the receipt of a completed batch", async () => {
    const { fake } = setup({ batch: makeBatch({ status: "completed", receipt }) });
    await expect(commitBatch(fake.client, profile(), "b1", "hash-1")).resolves.toEqual({ ...receipt, replayed: true });
    expect(fake.on("commit_import_batch")).toHaveLength(0);
  });

  it("returns the receipt when a concurrent confirm closed the batch", async () => {
    let loads = 0;
    const { fake } = setup({
      rows: [makeRow(2, GOOD_ROW)],
      overrides: (q) => {
        if (q.table === "import_batches" && q.terminal === "maybeSingle") {
          loads++;
          return { data: makeBatch(loads === 1 ? {} : { status: "completed", receipt }) };
        }
        return undefined;
      },
    });
    await expect(commitBatch(fake.client, profile(), "b1", "hash-1")).resolves.toEqual({ ...receipt, replayed: true });
  });

  it("rethrows a closed batch without a receipt", async () => {
    let loads = 0;
    const { fake } = setup({
      overrides: (q) =>
        q.table === "import_batches" && q.terminal === "maybeSingle"
          ? { data: makeBatch(loads++ === 0 ? {} : { status: "cancelled" }) }
          : undefined,
    });
    await expect(commitBatch(fake.client, profile(), "b1", "hash-1")).rejects.toMatchObject({ code: "batch_closed" });
  });

  it("rejects a stale plan", async () => {
    const { fake } = setup({ rows: [makeRow(2, GOOD_ROW)], planHash: "hash-2" });
    await expect(commitBatch(fake.client, profile(), "b1", "hash-1")).rejects.toMatchObject({ status: 409, code: "plan_stale" });
  });

  it("commits through the RPC and returns its receipt", async () => {
    const { fake } = setup({
      rows: [makeRow(2, GOOD_ROW)],
      overrides: (q) => (q.op === "rpc" && q.table === "commit_import_batch" ? { data: receipt } : undefined),
    });
    await expect(commitBatch(fake.client, profile(), "b1", "hash-1")).resolves.toEqual(receipt);
    expect(fake.on("commit_import_batch")[0].payload).toEqual({ p_batch_id: "b1", p_plan_hash: "hash-1" });
  });

  it.each([
    [{ message: "x", hint: "import_plan_stale" }, 409, "plan_stale", /changed after you reviewed/],
    [{ message: "Q3 has been published.", hint: "" }, 409, "quarter_published", /Nothing was inserted/],
    [{ message: "dup", code: "23505" }, 409, "duplicate_reference", /recorded by someone else/],
    [{ message: "new row violates row-level security" }, 403, "forbidden", /access changed/],
    [{ message: "denied", code: "42501" }, 403, "forbidden", /access changed/],
    [{ message: "weird", code: "P0001", hint: "custom_hint" }, 400, "custom_hint", /Nothing was inserted: weird/],
    [{ message: "weird", code: "P0001" }, 400, "P0001", /Nothing was inserted: weird/],
    [{ message: "weird" }, 400, "commit_failed", /Nothing was inserted: weird/],
  ])("maps commit error %o to a friendly error and records it", async (rpcError, status, code, message) => {
    const { fake, state } = setup({
      rows: [makeRow(2, GOOD_ROW)],
      overrides: (q) => (q.op === "rpc" && q.table === "commit_import_batch" ? { error: rpcError as never } : undefined),
    });
    const error = await commitBatch(fake.client, profile(), "b1", "hash-1").catch((e) => e);
    expect(error).toMatchObject({ status, code });
    expect(error.message).toMatch(message);
    expect(state.batch!.last_error).toBe(error.message);
  });
});
