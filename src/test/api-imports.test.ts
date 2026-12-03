// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppProfile } from "@/lib/auth-types";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  loadProfileForUser: vi.fn(),
  server: {
    createBatch: vi.fn(),
    listBatches: vi.fn(),
    cancelBatch: vi.fn(),
    commitBatch: vi.fn(),
    defaultValueOptions: vi.fn(),
    loadBatch: vi.fn(),
    loadRows: vi.fn(),
    permittedMdaOptions: vi.fn(),
    referenceLabels: vi.fn(),
    selectSheet: vi.fn(),
    updateMapping: vi.fn(),
    updateRow: vi.fn(),
  },
  ai: {
    analyzeWorkbook: vi.fn(),
    answerValueQuestions: vi.fn(),
    batchAiView: vi.fn(),
    questionsForBatch: vi.fn(),
    suggestMappingWithAi: vi.fn(),
    suggestValuesWithAi: vi.fn(),
  },
}));

const supabase = { auth: { getUser: mocks.getUser } };

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => supabase }));
vi.mock("@/lib/db/memberships", () => ({ loadProfileForUser: mocks.loadProfileForUser }));
vi.mock("@/lib/imports/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/imports/server")>()),
  ...mocks.server,
}));
vi.mock("@/lib/imports/ai/actions", () => mocks.ai);

import { ImportError, MAX_FILE_BYTES } from "@/lib/imports/server";
import { GET as listImports, POST as uploadImport } from "../../app/api/imports/route";
import { GET as getBatch, POST as batchAction } from "../../app/api/imports/[id]/route";
import { GET as getReport } from "../../app/api/imports/[id]/report/route";

const BATCH_ID = "3f1c9a52-8a0e-4b8e-9d55-2f4f1d0c7a11";
const ROW_ID = "7b2d4c1e-1111-4a2b-8c3d-4e5f6a7b8c9d";
const MDA_ID = "9a8b7c6d-2222-4e3f-8a1b-0c9d8e7f6a5b";

const admin: AppProfile = { id: "admin-1", full_name: "Admin", role: "admin", memberships: [], facilityAssignments: [] };
const fundingSubmitter: AppProfile = {
  id: "mda-1",
  full_name: "Funding",
  role: "mda_user",
  memberships: [{ id: "x", mda_id: MDA_ID, membership_role: "funding_submitter" }],
  facilityAssignments: [],
};
const viewer: AppProfile = { id: "v-1", full_name: "Viewer", role: "reviewer", memberships: [], facilityAssignments: [] };

function batch(overrides: Record<string, unknown> = {}) {
  return {
    id: BATCH_ID,
    status: "mapped",
    ledger_type: "funding",
    created_by: admin.id,
    headers: ["Date", "Amount"],
    source_file_name: "Q3 returns (final).xlsx",
    ...overrides,
  };
}

const rows = [
  {
    source_row_number: 2,
    disposition: "valid",
    issues: [],
    raw: { Date: "01/07/2026", Amount: "1,000" },
    overrides: { Amount: "1000" },
    committed_public_id: "FND-1",
  },
];

function params(id: string) {
  return { params: Promise.resolve({ id }) };
}

function post(body: unknown, id = BATCH_ID) {
  return batchAction(
    new Request(`http://localhost/api/imports/${id}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    params(id),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUser.mockResolvedValue({ data: { user: { id: admin.id } } });
  mocks.loadProfileForUser.mockResolvedValue(admin);
  mocks.server.loadBatch.mockResolvedValue(batch());
  mocks.server.loadRows.mockResolvedValue(rows);
  mocks.server.referenceLabels.mockResolvedValue({ mdas: {} });
  mocks.server.permittedMdaOptions.mockImplementation(async (_c, _p, ledger: string) => [{ id: `${ledger}-mda` }]);
  mocks.server.defaultValueOptions.mockImplementation(async (_c, ledger: string) => ({ ledger }));
  mocks.ai.batchAiView.mockReturnValue({ calls: 0 });
  mocks.ai.questionsForBatch.mockResolvedValue([{ field: "mda", source_text: "MOH" }]);
});

describe("import route context (auth)", () => {
  it("returns 401 when there is no signed-in user", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    const res = await listImports();
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Not authenticated.", code: "unauthenticated" });
  });

  it("returns 403 for profiles without a submit grant", async () => {
    mocks.loadProfileForUser.mockResolvedValue(viewer);
    const res = await getBatch(new Request("http://localhost"), params(BATCH_ID));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Imports need a funding or expenditure submit grant.", code: "forbidden" });
  });

  it("hides unexpected errors behind a generic 500", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.server.listBatches.mockRejectedValue(new Error("connection reset"));
    const res = await listImports();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "The import request failed unexpectedly. Nothing was inserted." });
    consoleError.mockRestore();
  });
});

describe("GET /api/imports", () => {
  it("lists batches with the caller's importable ledgers and the size limit", async () => {
    mocks.loadProfileForUser.mockResolvedValue(fundingSubmitter);
    mocks.server.listBatches.mockResolvedValue([{ id: BATCH_ID }]);
    const res = await listImports();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ batches: [{ id: BATCH_ID }], ledgers: ["funding"], max_file_bytes: MAX_FILE_BYTES });
    expect(mocks.server.listBatches).toHaveBeenCalledWith(supabase, fundingSubmitter);
  });
});

describe("POST /api/imports", () => {
  function upload(form: FormData | string) {
    return uploadImport(
      typeof form === "string"
        ? new Request("http://localhost/api/imports", { method: "POST", body: form, headers: { "Content-Type": "text/plain" } })
        : new Request("http://localhost/api/imports", { method: "POST", body: form }),
    );
  }

  it("requires a file", async () => {
    const form = new FormData();
    form.set("ledger_type", "funding");
    const res = await upload(form);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Attach a .csv or .xlsx file." });
  });

  it("treats a non-form body as a missing file", async () => {
    const res = await upload("not a form");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Attach a .csv or .xlsx file." });
  });

  it("requires a valid ledger type", async () => {
    const form = new FormData();
    form.set("file", new File(["a,b"], "data.csv", { type: "text/csv" }));
    form.set("ledger_type", "payroll");
    const res = await upload(form);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Choose funding or expenditure entries." });
  });

  it("rejects files over the size limit with 413", async () => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(MAX_FILE_BYTES + 1)], "big.csv", { type: "text/csv" }));
    form.set("ledger_type", "expenditure");
    const res = await upload(form);
    expect(res.status).toBe(413);
    expect(mocks.server.createBatch).not.toHaveBeenCalled();
  });

  it("creates a draft batch and returns 201 with its id", async () => {
    mocks.server.createBatch.mockResolvedValue("new-batch");
    const form = new FormData();
    form.set("file", new File(["Date,Amount\n01/07/2026,5"], "returns.csv", { type: "text/csv" }));
    form.set("ledger_type", "expenditure");
    const res = await upload(form);
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "new-batch" });
    const args = mocks.server.createBatch.mock.calls[0][0];
    expect(args).toMatchObject({ client: supabase, profile: admin, ledger: "expenditure", fileName: "returns.csv", contentType: "text/csv" });
    expect(Buffer.isBuffer(args.buffer)).toBe(true);
    expect(args.buffer.toString()).toBe("Date,Amount\n01/07/2026,5");
  });

  it("maps an ImportError from createBatch to its status and code", async () => {
    mocks.server.createBatch.mockRejectedValue(new ImportError("The workbook has no sheets.", 422, "empty_workbook"));
    const form = new FormData();
    form.set("file", new File(["x"], "empty.xlsx"));
    form.set("ledger_type", "funding");
    const res = await upload(form);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ error: "The workbook has no sheets.", code: "empty_workbook" });
  });
});

describe("GET /api/imports/[id]", () => {
  it("returns 404 for a non-UUID id without touching the database", async () => {
    const res = await getBatch(new Request("http://localhost"), params("not-a-uuid"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Import batch not found." });
    expect(mocks.server.loadBatch).not.toHaveBeenCalled();
  });

  it("returns the batch detail with ledger-specific options and open questions", async () => {
    const res = await getBatch(new Request("http://localhost"), params(BATCH_ID));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      batch: batch(),
      rows,
      labels: { mdas: {} },
      permitted_mdas: [{ id: "funding-mda" }],
      default_choices: { ledger: "funding" },
      is_owner: true,
      ai: { calls: 0 },
      questions: [{ field: "mda", source_text: "MOH" }],
    });
  });

  it("uses the expenditure options and skips questions for closed batches", async () => {
    mocks.server.loadBatch.mockResolvedValue(batch({ ledger_type: "expenditure", status: "completed", created_by: "someone-else" }));
    const body = await (await getBatch(new Request("http://localhost"), params(BATCH_ID))).json();
    expect(body.permitted_mdas).toEqual([{ id: "expenditure-mda" }]);
    expect(body.default_choices).toEqual({ ledger: "expenditure" });
    expect(body.is_owner).toBe(false);
    expect(body.questions).toEqual([]);
    expect(mocks.ai.questionsForBatch).not.toHaveBeenCalled();
  });

  it("passes through a not-found ImportError", async () => {
    mocks.server.loadBatch.mockRejectedValue(new ImportError("Import batch not found.", 404, "not_found"));
    const res = await getBatch(new Request("http://localhost"), params(BATCH_ID));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Import batch not found.", code: "not_found" });
  });
});

describe("POST /api/imports/[id]", () => {
  it("returns 404 for a non-UUID id", async () => {
    const res = await post({ action: "cancel" }, "abc");
    expect(res.status).toBe(404);
  });

  it.each([
    ["invalid JSON", "{"],
    ["unknown action", { action: "explode" }],
    ["empty sheet name", { action: "select_sheet", sheet_name: "" }],
    ["bad plan hash", { action: "commit", plan_hash: "xyz" }],
    ["non-uuid row id", { action: "update_row", row_id: "row-1" }],
    ["empty answers", { action: "answer_values", answers: [] }],
    ["bad date convention", { action: "set_mapping", mapping: {}, options: { date_convention: "ymd", default_mda_id: null } }],
  ])("rejects %s with 400 and validation issues", async (_label, body) => {
    const res = await post(body);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.error).toBe("Invalid import request.");
    expect(Array.isArray(json.issues)).toBe(true);
    expect(json.issues.length).toBeGreaterThan(0);
  });

  it("validates before authenticating", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    expect((await post({ action: "nope" })).status).toBe(400);
    expect((await post({ action: "cancel" })).status).toBe(401);
  });

  const options = { date_convention: "dmy", default_mda_id: MDA_ID, field_defaults: { funding_source: MDA_ID } };
  const answers = [{ field: "mda", source_text: "MOH", ref_id: MDA_ID }];

  it.each([
    ["select_sheet", { action: "select_sheet", sheet_name: "Q3" }, () => mocks.server.selectSheet, [BATCH_ID, "Q3"]],
    ["set_mapping", { action: "set_mapping", mapping: { Date: "date" }, options }, () => mocks.server.updateMapping, [BATCH_ID, { Date: "date" }, options]],
    [
      "update_row",
      { action: "update_row", row_id: ROW_ID, overrides: { Amount: "5" }, user_excluded: true },
      () => mocks.server.updateRow,
      [BATCH_ID, ROW_ID, { overrides: { Amount: "5" }, user_excluded: true }],
    ],
    ["cancel", { action: "cancel" }, () => mocks.server.cancelBatch, [BATCH_ID]],
    ["analyze_workbook", { action: "analyze_workbook" }, () => mocks.ai.analyzeWorkbook, [BATCH_ID]],
    ["suggest_mapping", { action: "suggest_mapping" }, () => mocks.ai.suggestMappingWithAi, [BATCH_ID]],
    ["suggest_values", { action: "suggest_values" }, () => mocks.ai.suggestValuesWithAi, [BATCH_ID]],
    ["answer_values", { action: "answer_values", answers }, () => mocks.ai.answerValueQuestions, [BATCH_ID, answers]],
  ])("dispatches %s and returns the refreshed detail", async (_label, body, handler, args) => {
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(handler()).toHaveBeenCalledWith(supabase, admin, ...args);
    const json = await res.json();
    expect(json.batch.id).toBe(BATCH_ID);
    expect(json).not.toHaveProperty("receipt");
  });

  it("commits with the plan hash and returns the receipt alongside the detail", async () => {
    const hash = "a".repeat(64);
    mocks.server.commitBatch.mockResolvedValue({ inserted: 12 });
    const res = await post({ action: "commit", plan_hash: hash });
    expect(res.status).toBe(200);
    expect(mocks.server.commitBatch).toHaveBeenCalledWith(supabase, admin, BATCH_ID, hash);
    const json = await res.json();
    expect(json.receipt).toEqual({ inserted: 12 });
    expect(json.rows).toEqual(rows);
  });

  it("surfaces a stale-plan ImportError from commit", async () => {
    mocks.server.commitBatch.mockRejectedValue(new ImportError("The batch changed since review.", 409, "stale_plan"));
    const res = await post({ action: "commit", plan_hash: "b".repeat(64) });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "The batch changed since review.", code: "stale_plan" });
  });
});

describe("GET /api/imports/[id]/report", () => {
  it("returns 404 for a non-UUID id", async () => {
    const res = await getReport(new Request("http://localhost"), params("123"));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Import batch not found." });
  });

  it("returns 401 when not signed in", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null } });
    expect((await getReport(new Request("http://localhost"), params(BATCH_ID))).status).toBe(401);
  });

  it("downloads a CSV issue report with a sanitised file name", async () => {
    const res = await getReport(new Request("http://localhost"), params(BATCH_ID));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="Q3_returns_final_-issues.csv"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const csv = await res.text();
    const lines = csv.replace(/^﻿/, "").split("\r\n");
    expect(lines[0]).toBe("Source row,Disposition,Entry ID,Severity,Issue code,Issue,Corrections,Date,Amount");
    expect(lines[1]).toContain("2,valid,FND-1");
    expect(lines[1]).toContain("01/07/2026");
  });

  it("falls back to 'import' when the file name has no safe characters", async () => {
    mocks.server.loadBatch.mockResolvedValue(batch({ source_file_name: ".csv" }));
    const res = await getReport(new Request("http://localhost"), params(BATCH_ID));
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="import-issues.csv"');
  });
});
