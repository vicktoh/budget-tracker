import { describe, expect, it } from "vitest";
import { createFakeSupabase } from "./supabase-fake";
import { dbError } from "./lib-db-fixtures";
import {
  createAopActivity,
  createApprovedBudget,
  createApprovedBudgetLine,
  listAdminAopActivities,
  listApprovedBudgetLines,
  listApprovedBudgetLinesPage,
  listApprovedBudgets,
  sanitizeBudgetLineSearch,
  setAopActivityActive,
  setApprovedBudgetLineActive,
  updateAopActivity,
  updateApprovedBudget,
  updateApprovedBudgetLine,
} from "@/lib/db/planning";
import type {
  ValidatedAopActivity,
  ValidatedApprovedBudget,
  ValidatedApprovedBudgetLine,
} from "@/lib/planning/validation";

const budget: ValidatedApprovedBudget = {
  fiscal_year: 2026,
  mda_id: "m1",
  personnel_amount: 10,
  other_recurrent_amount: 5,
  total_recurrent_amount: 15,
  capital_amount: 20,
  total_budget_amount: 35,
  source_label: "Approved 2026",
};

const activity: ValidatedAopActivity = {
  fiscal_year: 2026,
  mda_id: "m1",
  activity_code: "A-1",
  description: "Immunisation",
  budgeted_cost: 99,
  source_row_number: 7,
};

const line: ValidatedApprovedBudgetLine = {
  fiscal_year: 2026,
  mda_id: "m1",
  budget_class: "capital",
  economic_code: "23010101",
  economic_description: "Purchase of vehicles",
  project_description: null,
  function_code: "70411",
  location_code: null,
  fund_code: "02101",
  programme_code: null,
  approved_amount: 500,
  source_label: null,
  source_row_number: 3,
};

describe("approved budgets", () => {
  it("lists with ordering and optional filters", async () => {
    const fake = createFakeSupabase();
    fake.queue("approved_budgets", { data: [{ id: "b1" }] });
    await expect(listApprovedBudgets(fake.client, { fiscalYear: 2026, mdaId: "m1" })).resolves.toEqual([{ id: "b1" }]);
    const q = fake.last("approved_budgets");
    expect(q.arg("select")).toEqual(["*, mdas(id, name, abbreviation)"]);
    expect(q.all("order")).toEqual([
      ["fiscal_year", { ascending: false }],
      ["mda_id", { ascending: true }],
    ]);
    expect(q.all("eq")).toEqual([
      ["fiscal_year", 2026],
      ["mda_id", "m1"],
    ]);

    const none = createFakeSupabase();
    none.queue("approved_budgets", { data: null });
    await expect(listApprovedBudgets(none.client)).resolves.toEqual([]);
    expect(none.last("approved_budgets").all("eq")).toEqual([]);
  });

  it("wraps list errors as Error instances", async () => {
    const bad = createFakeSupabase();
    bad.queue("approved_budgets", { error: dbError });
    await expect(listApprovedBudgets(bad.client)).rejects.toThrow(new Error("boom"));
  });

  it("creates and updates with the full payload", async () => {
    const fake = createFakeSupabase();
    fake.queue("approved_budgets", { data: { id: "b1" } });
    await expect(createApprovedBudget(fake.client, budget)).resolves.toEqual({ id: "b1" });
    expect(fake.last("approved_budgets").payload).toEqual(budget);
    expect(fake.last("approved_budgets").op).toBe("insert");

    await updateApprovedBudget(fake.client, "b1", budget);
    const q = fake.last("approved_budgets");
    expect(q.op).toBe("update");
    expect(q.payload).toEqual(budget);
    expect(q.arg("eq")).toEqual(["id", "b1"]);
  });

  it("throwOnError carries the db code, or a generic message for empty rows", async () => {
    const bad = createFakeSupabase();
    bad.queue("approved_budgets", { error: dbError });
    await expect(createApprovedBudget(bad.client, budget)).rejects.toMatchObject({ message: "boom", code: "42501" });
    await expect(updateApprovedBudget(createFakeSupabase().client, "b1", budget)).rejects.toThrow(
      "Unexpected database error.",
    );
  });
});

describe("AOP activities", () => {
  it("lists active rows by default with stable ordering", async () => {
    const fake = createFakeSupabase();
    fake.queue("aop_activities", { data: null });
    await expect(listAdminAopActivities(fake.client)).resolves.toEqual([]);
    const q = fake.last("aop_activities");
    expect(q.all("order")).toEqual([
      ["fiscal_year", { ascending: false }],
      ["activity_code", { ascending: true }],
      ["source_row_number", { ascending: true, nullsFirst: false }],
    ]);
    expect(q.all("eq")).toEqual([["active", true]]);
  });

  it("filters by year/MDA and can include inactive rows", async () => {
    const fake = createFakeSupabase();
    await listAdminAopActivities(fake.client, { fiscalYear: 2025, mdaId: "m2", includeInactive: true });
    expect(fake.last("aop_activities").all("eq")).toEqual([
      ["fiscal_year", 2025],
      ["mda_id", "m2"],
    ]);
    const bad = createFakeSupabase();
    bad.queue("aop_activities", { error: dbError });
    await expect(listAdminAopActivities(bad.client)).rejects.toThrow("boom");
  });

  it("creates, updates and toggles active", async () => {
    const fake = createFakeSupabase();
    fake.queue("aop_activities", { data: { id: "a1" } });
    await createAopActivity(fake.client, activity);
    expect(fake.last("aop_activities").payload).toEqual(activity);
    await updateAopActivity(fake.client, "a1", activity);
    expect(fake.last("aop_activities").arg("eq")).toEqual(["id", "a1"]);
    await setAopActivityActive(fake.client, "a1", false);
    const q = fake.last("aop_activities");
    expect(q.payload).toEqual({ active: false });
    expect(q.arg("eq")).toEqual(["id", "a1"]);
  });

  it("propagates write errors with code", async () => {
    const bad = createFakeSupabase();
    bad.queue("aop_activities", { error: dbError });
    await expect(createAopActivity(bad.client, activity)).rejects.toMatchObject({ code: "42501" });
    await expect(updateAopActivity(bad.client, "a", activity)).rejects.toThrow("boom");
    await expect(setAopActivityActive(bad.client, "a", true)).rejects.toMatchObject({ message: "boom", code: "42501" });
  });
});

describe("approved budget lines", () => {
  it("sanitises PostgREST filter syntax out of search terms", () => {
    expect(sanitizeBudgetLineSearch("  a,b%(c)  d  ")).toBe("a b c d");
    expect(sanitizeBudgetLineSearch("%%%")).toBe("");
  });

  it("lists lines for MDAs, active only by default", async () => {
    const fake = createFakeSupabase();
    fake.queue("approved_budget_lines", { data: [{ id: "l1" }] });
    await expect(listApprovedBudgetLines(fake.client, { fiscalYear: 2026, mdaIds: ["m1"] })).resolves.toEqual([
      { id: "l1" },
    ]);
    const q = fake.last("approved_budget_lines");
    expect(q.all("order").map((o) => o[0])).toEqual(["budget_class", "economic_code", "source_row_number"]);
    expect(q.all("eq")).toEqual([
      ["fiscal_year", 2026],
      ["active", true],
    ]);
    expect(q.arg("in")).toEqual(["mda_id", ["m1"]]);

    const all = createFakeSupabase();
    all.queue("approved_budget_lines", { data: null });
    await expect(listApprovedBudgetLines(all.client, { mdaIds: [], includeInactive: true })).resolves.toEqual([]);
    expect(all.last("approved_budget_lines").calls.some((c) => c.method === "eq" || c.method === "in")).toBe(false);

    const bad = createFakeSupabase();
    bad.queue("approved_budget_lines", { error: dbError });
    await expect(listApprovedBudgetLines(bad.client)).rejects.toThrow("boom");
  });

  it("paginates with exact count, clamped page size and every filter", async () => {
    const fake = createFakeSupabase();
    fake.queue("approved_budget_lines", { data: [{ id: "l1" }], count: 321 });
    const page = await listApprovedBudgetLinesPage(fake.client, {
      page: 3,
      pageSize: 500,
      fiscalYear: 2026,
      mdaId: "m1",
      budgetClass: "overhead",
      status: "inactive",
      search: "drug, (supply)",
    });
    expect(page).toEqual({ rows: [{ id: "l1" }], count: 321 });
    const q = fake.last("approved_budget_lines");
    expect(q.arg("select")).toEqual(["*, mdas(id, name, abbreviation)", { count: "exact" }]);
    expect(q.all("eq")).toEqual([
      ["fiscal_year", 2026],
      ["mda_id", "m1"],
      ["budget_class", "overhead"],
      ["active", false],
    ]);
    const or = q.arg("or")?.[0] as string;
    expect(or.split(",")).toEqual([
      "economic_code.ilike.%drug supply%",
      "economic_description.ilike.%drug supply%",
      "project_description.ilike.%drug supply%",
      "function_code.ilike.%drug supply%",
      "programme_code.ilike.%drug supply%",
    ]);
    expect(q.arg("range")).toEqual([200, 299]);
  });

  it("clamps bad page inputs and defaults count to 0", async () => {
    const fake = createFakeSupabase();
    fake.queue("approved_budget_lines", { data: null });
    const page = await listApprovedBudgetLinesPage(fake.client, { page: -4, pageSize: 0.5, status: "active", search: "  " });
    expect(page).toEqual({ rows: [], count: 0 });
    const q = fake.last("approved_budget_lines");
    expect(q.arg("range")).toEqual([0, 0]);
    expect(q.all("eq")).toEqual([["active", true]]);
    expect(q.arg("or")).toBeUndefined();

    const allStatus = createFakeSupabase();
    await listApprovedBudgetLinesPage(allStatus.client, { page: 1, pageSize: 25, status: "all" });
    expect(allStatus.last("approved_budget_lines").all("eq")).toEqual([]);
    expect(allStatus.last("approved_budget_lines").arg("range")).toEqual([0, 24]);

    const bad = createFakeSupabase();
    bad.queue("approved_budget_lines", { error: dbError });
    await expect(listApprovedBudgetLinesPage(bad.client, { page: 1, pageSize: 10 })).rejects.toThrow("boom");
  });

  it("creates, updates and toggles budget lines", async () => {
    const fake = createFakeSupabase();
    fake.queue("approved_budget_lines", { data: { id: "l1" } });
    await expect(createApprovedBudgetLine(fake.client, line)).resolves.toEqual({ id: "l1" });
    expect(fake.last("approved_budget_lines").payload).toEqual(line);
    await updateApprovedBudgetLine(fake.client, "l1", line);
    expect(fake.last("approved_budget_lines").arg("eq")).toEqual(["id", "l1"]);
    await setApprovedBudgetLineActive(fake.client, "l1", true);
    expect(fake.last("approved_budget_lines").payload).toEqual({ active: true });

    const bad = createFakeSupabase();
    bad.queue("approved_budget_lines", { error: dbError });
    await expect(createApprovedBudgetLine(bad.client, line)).rejects.toThrow("boom");
    await expect(updateApprovedBudgetLine(bad.client, "l1", line)).rejects.toThrow("boom");
    await expect(setApprovedBudgetLineActive(bad.client, "l1", false)).rejects.toMatchObject({ code: "42501" });
  });
});
