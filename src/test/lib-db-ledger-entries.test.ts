import { describe, expect, it } from "vitest";
import { createFakeSupabase, type FakeQuery } from "./supabase-fake";
import { dbError, expenditureValues, fundingValues } from "./lib-db-fixtures";
import {
  getApprovedBudgetLineBalance,
  getExpenditureEntry,
  insertExpenditureEntry,
  listExpenditureAllocationBalances,
  listExpenditureEntries,
  replaceExpenditureFundingAllocations,
  updateExpenditureEntry,
} from "@/lib/db/expenditure-entries";
import {
  getFundingEntry,
  insertFundingEntry,
  listFundingEntries,
  updateFundingEntry,
} from "@/lib/db/funding-entries";

const listers = [
  ["funding_entries", listFundingEntries],
  ["expenditure_entries", listExpenditureEntries],
] as const;

describe.each(listers)("list %s", (table, list) => {
  it("applies no filters by default and orders newest first", async () => {
    const fake = createFakeSupabase();
    fake.queue(table, { data: [{ id: "1" }] });
    await expect(list(fake.client)).resolves.toEqual([{ id: "1" }]);
    const q = fake.last(table);
    expect(q.arg("select")?.[0]).toContain("mdas(id, name, abbreviation)");
    expect(q.arg("order")).toEqual(["created_at", { ascending: false }]);
    expect(q.calls.map((c) => c.method)).toEqual(["select", "order"]);
  });

  it("applies every filter option", async () => {
    const fake = createFakeSupabase();
    await list(fake.client, {
      mdaIds: ["a", "b"],
      fiscalYear: 2026,
      quarter: 2,
      dateFrom: "2026-04-01",
      dateTo: "2026-06-30",
      limit: 10,
    });
    const q = fake.last(table);
    expect(q.arg("in")).toEqual(["mda_id", ["a", "b"]]);
    expect(q.all("eq")).toEqual([
      ["fiscal_year", 2026],
      ["quarter", 2],
    ]);
    expect(q.arg("gte")).toEqual(["transaction_date", "2026-04-01"]);
    expect(q.arg("lte")).toEqual(["transaction_date", "2026-06-30"]);
    expect(q.arg("limit")).toEqual([10]);
  });

  it("skips an empty mdaIds list, maps null to [] and throws errors", async () => {
    const fake = createFakeSupabase();
    fake.queue(table, { data: null });
    await expect(list(fake.client, { mdaIds: [] })).resolves.toEqual([]);
    expect(fake.last(table).arg("in")).toBeUndefined();
    const bad = createFakeSupabase();
    bad.queue(table, { error: dbError });
    await expect(list(bad.client)).rejects.toEqual(dbError);
  });
});

describe("db/funding-entries single-row operations", () => {
  it("gets one entry by id", async () => {
    const fake = createFakeSupabase();
    fake.queue("funding_entries", { data: { id: "f1" } });
    await expect(getFundingEntry(fake.client, "f1")).resolves.toEqual({ id: "f1" });
    expect(fake.last("funding_entries").arg("eq")).toEqual(["id", "f1"]);
    await expect(getFundingEntry(createFakeSupabase().client, "x")).resolves.toBeNull();
    const bad = createFakeSupabase();
    bad.queue("funding_entries", { error: dbError });
    await expect(getFundingEntry(bad.client, "f1")).rejects.toEqual(dbError);
  });

  it("inserts with entered_by and without fiscal fields", async () => {
    const fake = createFakeSupabase();
    fake.queue("funding_entries", { data: { id: "new" } });
    await expect(insertFundingEntry(fake.client, fundingValues, "u1")).resolves.toEqual({ id: "new" });
    const q = fake.last("funding_entries");
    expect(q.op).toBe("insert");
    expect(q.payload).toEqual({
      transaction_date: "2026-08-15",
      mda_id: "mda-1",
      programme_area_id: "pa-1",
      funding_source_id: "fs-1",
      amount: 1500,
      reference_no: "REF-1",
      remarks: "note",
      entered_by: "u1",
    });
    expect(q.terminal).toBe("single");
  });

  it("insert surfaces errors and missing rows", async () => {
    const bad = createFakeSupabase();
    bad.queue("funding_entries", { error: dbError });
    await expect(insertFundingEntry(bad.client, fundingValues, "u1")).rejects.toEqual(dbError);
    await expect(insertFundingEntry(createFakeSupabase().client, fundingValues, "u1")).rejects.toThrow(
      "Insert returned no row.",
    );
  });

  it("updates by id without changing entered_by", async () => {
    const fake = createFakeSupabase();
    fake.queue("funding_entries", { data: { id: "f1" } });
    await updateFundingEntry(fake.client, "f1", fundingValues);
    const q = fake.last("funding_entries");
    expect(q.op).toBe("update");
    expect(q.payload).not.toHaveProperty("entered_by");
    expect(q.arg("eq")).toEqual(["id", "f1"]);

    const bad = createFakeSupabase();
    bad.queue("funding_entries", { error: dbError });
    await expect(updateFundingEntry(bad.client, "f1", fundingValues)).rejects.toEqual(dbError);
    await expect(updateFundingEntry(createFakeSupabase().client, "f1", fundingValues)).rejects.toThrow(
      "Update returned no row.",
    );
  });
});

function expenditureResponder(opts: {
  write?: { data?: unknown; error?: typeof dbError };
  rpcError?: typeof dbError;
  reread?: unknown;
}) {
  return (q: FakeQuery) => {
    if (q.op === "rpc") return { data: null, error: opts.rpcError ?? null };
    if (q.table !== "expenditure_entries") return undefined;
    if (q.op === "insert" || q.op === "update") return opts.write ?? { data: { id: "e1" } };
    if (q.op === "delete") return { data: null };
    if (q.terminal === "maybeSingle") return { data: opts.reread === undefined ? { id: "e1", full: true } : opts.reread };
    return undefined;
  };
}

describe("db/expenditure-entries", () => {
  it("replaces allocations via rpc", async () => {
    const fake = createFakeSupabase();
    await replaceExpenditureFundingAllocations(fake.client, "e1", expenditureValues);
    expect(fake.raw.rpc).toHaveBeenCalledWith("replace_expenditure_funding_allocations", {
      p_expenditure_entry_id: "e1",
      p_allocations: [
        { funding_source_id: "fs-1", amount: 600 },
        { funding_source_id: "fs-2", amount: 300 },
      ],
    });
    const bad = createFakeSupabase();
    bad.queue("rpc:replace_expenditure_funding_allocations", { error: dbError });
    await expect(replaceExpenditureFundingAllocations(bad.client, "e1", expenditureValues)).rejects.toEqual(dbError);
  });

  it("gets one entry with allocation relations", async () => {
    const fake = createFakeSupabase();
    fake.queue("expenditure_entries", { data: { id: "e1" } });
    await expect(getExpenditureEntry(fake.client, "e1")).resolves.toEqual({ id: "e1" });
    expect(fake.last("expenditure_entries").arg("select")?.[0]).toContain(
      "expenditure_funding_allocations(id, funding_source_id, amount, funding_sources(id, name))",
    );
    const bad = createFakeSupabase();
    bad.queue("expenditure_entries", { error: dbError });
    await expect(getExpenditureEntry(bad.client, "e1")).rejects.toEqual(dbError);
  });

  it("inserts, writes allocations, then re-reads the saved row", async () => {
    const fake = createFakeSupabase({ respond: expenditureResponder({}) });
    const saved = await insertExpenditureEntry(fake.client, expenditureValues, "u1");
    expect(saved).toEqual({ id: "e1", full: true });
    const ops = fake.queries.map((q) => `${q.table}:${q.op}`);
    expect(ops).toEqual([
      "expenditure_entries:insert",
      "replace_expenditure_funding_allocations:rpc",
      "expenditure_entries:select",
    ]);
    const payload = fake.queries[0].payload as Record<string, unknown>;
    expect(payload).toMatchObject({ entered_by: "u1", approved_budget_line_id: "line-1", is_phc: true });
    expect(payload).not.toHaveProperty("funding_allocations");
  });

  it("rolls back the inserted row when allocations fail", async () => {
    const fake = createFakeSupabase({ respond: expenditureResponder({ rpcError: dbError }) });
    await expect(insertExpenditureEntry(fake.client, expenditureValues, "u1")).rejects.toEqual(dbError);
    const del = fake.queries.find((q) => q.op === "delete");
    expect(del?.table).toBe("expenditure_entries");
    expect(del?.arg("eq")).toEqual(["id", "e1"]);
  });

  it("insert reports write errors, missing rows and failed re-reads", async () => {
    const err = createFakeSupabase({ respond: expenditureResponder({ write: { error: dbError } }) });
    await expect(insertExpenditureEntry(err.client, expenditureValues, "u1")).rejects.toEqual(dbError);
    const empty = createFakeSupabase({ respond: expenditureResponder({ write: { data: null } }) });
    await expect(insertExpenditureEntry(empty.client, expenditureValues, "u1")).rejects.toThrow("Insert returned no row.");
    const gone = createFakeSupabase({ respond: expenditureResponder({ reread: null }) });
    await expect(insertExpenditureEntry(gone.client, expenditureValues, "u1")).rejects.toThrow("Insert returned no row.");
  });

  it("updates, replaces allocations and re-reads", async () => {
    const fake = createFakeSupabase({ respond: expenditureResponder({}) });
    await expect(updateExpenditureEntry(fake.client, "e1", expenditureValues)).resolves.toEqual({ id: "e1", full: true });
    expect(fake.queries[0].op).toBe("update");
    expect(fake.queries[0].arg("eq")).toEqual(["id", "e1"]);
    expect(fake.queries[0].payload).not.toHaveProperty("entered_by");
    expect(fake.queries[1].payload).toMatchObject({ p_expenditure_entry_id: "e1" });
  });

  it("update reports write errors, missing rows, rpc errors and failed re-reads", async () => {
    const err = createFakeSupabase({ respond: expenditureResponder({ write: { error: dbError } }) });
    await expect(updateExpenditureEntry(err.client, "e1", expenditureValues)).rejects.toEqual(dbError);
    const empty = createFakeSupabase({ respond: expenditureResponder({ write: { data: null } }) });
    await expect(updateExpenditureEntry(empty.client, "e1", expenditureValues)).rejects.toThrow("Update returned no row.");
    const rpcErr = createFakeSupabase({ respond: expenditureResponder({ rpcError: dbError }) });
    await expect(updateExpenditureEntry(rpcErr.client, "e1", expenditureValues)).rejects.toEqual(dbError);
    expect(rpcErr.queries.some((q) => q.op === "delete")).toBe(false);
    const gone = createFakeSupabase({ respond: expenditureResponder({ reread: null }) });
    await expect(updateExpenditureEntry(gone.client, "e1", expenditureValues)).rejects.toThrow("Update returned no row.");
  });

  it("computes approved budget line balance, excluding the edited entry", async () => {
    const fake = createFakeSupabase();
    fake.queue("approved_budget_lines", { data: { approved_amount: "1000" } });
    fake.queue("expenditure_entries", { data: [{ amount: 100 }, { amount: "250.5" }] });
    await expect(getApprovedBudgetLineBalance(fake.client, "line-1", "e9")).resolves.toEqual({
      approved_amount: 1000,
      spent_amount: 350.5,
    });
    expect(fake.last("approved_budget_lines").arg("eq")).toEqual(["id", "line-1"]);
    const entries = fake.last("expenditure_entries");
    expect(entries.arg("eq")).toEqual(["approved_budget_line_id", "line-1"]);
    expect(entries.arg("neq")).toEqual(["id", "e9"]);
  });

  it("defaults balance to zero when nothing is found", async () => {
    const fake = createFakeSupabase();
    fake.queue("expenditure_entries", { data: null });
    await expect(getApprovedBudgetLineBalance(fake.client, "line-1")).resolves.toEqual({
      approved_amount: 0,
      spent_amount: 0,
    });
    expect(fake.last("expenditure_entries").arg("neq")).toBeUndefined();
  });

  it("throws line or entry errors from the balance query", async () => {
    const a = createFakeSupabase();
    a.queue("approved_budget_lines", { error: dbError });
    await expect(getApprovedBudgetLineBalance(a.client, "l")).rejects.toEqual(dbError);
    const b = createFakeSupabase();
    b.queue("expenditure_entries", { error: { message: "entries" } });
    await expect(getApprovedBudgetLineBalance(b.client, "l")).rejects.toEqual({ message: "entries" });
  });

  it("flattens allocation balances with the inner-joined entry", async () => {
    const fake = createFakeSupabase();
    fake.queue("expenditure_funding_allocations", {
      data: [
        {
          funding_source_id: "fs-1",
          amount: "42",
          expenditure_entries: { id: "e1", mda_id: "m1", fiscal_year: 2026, programme_area_id: "pa" },
        },
      ],
    });
    await expect(listExpenditureAllocationBalances(fake.client, ["m1"])).resolves.toEqual([
      {
        expenditure_entry_id: "e1",
        funding_source_id: "fs-1",
        amount: 42,
        mda_id: "m1",
        fiscal_year: 2026,
        programme_area_id: "pa",
      },
    ]);
    const q = fake.last("expenditure_funding_allocations");
    expect(q.arg("select")?.[0]).toContain("expenditure_entries!inner");
    expect(q.arg("in")).toEqual(["expenditure_entries.mda_id", ["m1"]]);

    const all = createFakeSupabase();
    all.queue("expenditure_funding_allocations", { data: null });
    await expect(listExpenditureAllocationBalances(all.client, [])).resolves.toEqual([]);
    expect(all.last("expenditure_funding_allocations").arg("in")).toBeUndefined();

    const bad = createFakeSupabase();
    bad.queue("expenditure_funding_allocations", { error: dbError });
    await expect(listExpenditureAllocationBalances(bad.client)).rejects.toEqual(dbError);
  });
});
