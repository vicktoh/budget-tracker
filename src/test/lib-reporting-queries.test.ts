import { describe, expect, it } from "vitest";
import { loadReportingDataset } from "@/lib/reporting/queries";
import { createFakeSupabase, type FakeQuery } from "@/test/supabase-fake";

const ALL_TABLES = [
  "funding_entries",
  "expenditure_entries",
  "approved_budgets",
  "approved_budget_lines",
  "budget_line_revenues",
  "monthly_expenditure_tracking",
  "aop_activities",
  "budget_implementation_report_publications",
];

describe("loadReportingDataset", () => {
  it("queries every source, maps relations and coerces numerics", async () => {
    const fake = createFakeSupabase();
    fake.queue("funding_entries", {
      data: [
        {
          id: "f1",
          public_id: null,
          reference_no: "R1",
          mda_id: "m1",
          fiscal_year: 2026,
          quarter: 1,
          amount: "1500.50",
          transaction_date: "2026-01-02",
          programme_area_id: "pa1",
          funding_source_id: "fs1",
          mdas: [{ id: "m1", name: "Ministry of Health" }],
          programme_areas: { id: "pa1", name: "Primary" },
          funding_sources: null,
        },
      ],
    });
    fake.queue("expenditure_entries", {
      data: [
        {
          id: "e1",
          public_id: "EX-1",
          voucher_ref_no: "V1",
          remarks: undefined,
          mda_id: "m1",
          fiscal_year: 2026,
          quarter: 2,
          amount: "200",
          transaction_date: "2026-04-01",
          programme_area_id: "pa1",
          expenditure_category_id: "c1",
          aop_activity_id: null,
          is_phc: true,
          lga_id: "l1",
          facility_id: null,
          mdas: { id: "m1", name: "Ministry of Health" },
          programme_areas: [],
          expenditure_categories: { id: "c1", name: "Personnel" },
          approved_budget_lines: [{ budget_class: "personnel", programme_code: "07010101" }],
          lgas: [{ id: "l1", name: "Dala" }],
          facilities: null,
          expenditure_funding_allocations: [
            { funding_source_id: "fs1", amount: "150", funding_sources: { id: "fs1", name: "Fed" } },
          ],
        },
        {
          id: "e2",
          public_id: "EX-2",
          voucher_ref_no: "V2",
          remarks: "note",
          mda_id: "m1",
          fiscal_year: 2026,
          quarter: 2,
          amount: 5,
          transaction_date: "2026-04-01",
          programme_area_id: "pa1",
          expenditure_category_id: "c1",
          aop_activity_id: "a1",
          is_phc: false,
          lga_id: null,
          facility_id: "fa1",
          mdas: null,
          programme_areas: null,
          expenditure_categories: null,
          approved_budget_lines: { budget_class: "capital", programme_code: null },
          lgas: null,
          facilities: { id: "fa1", name: "Clinic" },
          expenditure_funding_allocations: null,
        },
      ],
    });
    fake.queue("approved_budgets", {
      data: [
        {
          fiscal_year: 2026,
          mda_id: "m1",
          personnel_amount: "1",
          other_recurrent_amount: "2",
          total_recurrent_amount: "3",
          capital_amount: "4",
          total_budget_amount: "7",
          mdas: { id: "m1", name: "Ministry of Health" },
        },
      ],
    });
    fake.queue("approved_budget_lines", {
      data: [
        { id: "b1", fiscal_year: 2026, mda_id: "m1", budget_class: "overhead", programme_code: "x", approved_amount: "9" },
      ],
    });
    fake.queue("budget_line_revenues", {
      data: [
        {
          id: "r1",
          fiscal_year: 2026,
          mda_id: "m1",
          stream: "capital_receipt",
          economic_code: "1",
          economic_description: "Grant",
          approved_amount: "10",
          mdas: { id: "m1", name: "MoH" },
          budget_line_revenue_actuals: [{ quarter: "1", amount: "3" }],
        },
        {
          id: "r2",
          fiscal_year: 2026,
          mda_id: "m1",
          stream: "weird",
          economic_code: "2",
          economic_description: "IGR",
          approved_amount: 1,
          mdas: null,
          budget_line_revenue_actuals: null,
        },
      ],
    });
    fake.queue("monthly_expenditure_tracking", {
      data: [
        {
          id: "t1",
          mda_id: "m1",
          fiscal_year: 2026,
          budget_class: "capital",
          economic_code: "e",
          description: null,
          approved_budget_line_id: null,
          month: "3",
          amount: "0",
          mdas: { id: "m1", name: "MoH" },
        },
        {
          id: "t2",
          mda_id: "m1",
          fiscal_year: 2026,
          budget_class: "unknown",
          economic_code: "e",
          description: "d",
          approved_budget_line_id: "b1",
          month: 4,
          amount: 12,
          mdas: null,
        },
      ],
    });
    fake.queue("aop_activities", {
      data: [
        {
          id: "a1",
          fiscal_year: 2026,
          mda_id: "m1",
          activity_code: "A1",
          description: "Immunise",
          budgeted_cost: "99",
          active: true,
          mdas: { id: "m1", name: "MoH" },
        },
      ],
    });
    fake.queue("budget_implementation_report_publications", {
      data: [{ id: "p1", fiscal_year: 2026, quarter: 1, version: 2, published_at: "x" }],
    });

    const ds = await loadReportingDataset(fake.client);

    expect(fake.queries.map((q) => q.table).sort()).toEqual([...ALL_TABLES].sort());
    // No scope → no mda filter anywhere.
    for (const q of fake.queries) expect(q.arg("in")).toBeUndefined();

    expect(ds.funding).toEqual([
      {
        id: "f1",
        public_id: "",
        reference_no: "R1",
        mda_id: "m1",
        mda_name: "Ministry of Health",
        programme_area_id: "pa1",
        programme_area_name: "Primary",
        funding_source_id: "fs1",
        funding_source_name: "",
        fiscal_year: 2026,
        quarter: 1,
        amount: 1500.5,
        transaction_date: "2026-01-02",
      },
    ]);

    const [e1, e2] = ds.expenditure;
    expect(e1).toMatchObject({
      remarks: null,
      mda_name: "Ministry of Health",
      programme_area_name: "",
      expenditure_category_name: "Personnel",
      budget_class: "personnel",
      programme_code: "07010101",
      lga_name: "Dala",
      facility_name: null,
      amount: 200,
      funding_allocations: [{ funding_source_id: "fs1", funding_source_name: "Fed", amount: 150 }],
    });
    expect(e2).toMatchObject({
      remarks: "note",
      mda_name: "",
      budget_class: "capital",
      programme_code: null,
      lga_name: null,
      facility_name: "Clinic",
      funding_allocations: [],
    });

    expect(ds.budgets[0]).toEqual({
      mda_id: "m1",
      mda_name: "Ministry of Health",
      fiscal_year: 2026,
      personnel_amount: 1,
      other_recurrent_amount: 2,
      total_recurrent_amount: 3,
      capital_amount: 4,
      total_budget_amount: 7,
    });
    expect(ds.approvedBudgetLines[0]).toEqual({
      id: "b1",
      fiscal_year: 2026,
      mda_id: "m1",
      budget_class: "overhead",
      programme_code: "x",
      approved_amount: 9,
    });
    expect(ds.revenues.map((r) => r.stream)).toEqual(["capital_receipt", "recurrent"]);
    expect(ds.revenues[0].actuals).toEqual([{ quarter: 1, amount: 3 }]);
    expect(ds.revenues[1].actuals).toEqual([]);
    expect(ds.revenues[1].mda_name).toBe("");
    expect(ds.monthly.map((m) => [m.budget_class, m.month, m.amount])).toEqual([
      ["capital", 3, 0],
      ["overhead", 4, 12],
    ]);
    expect(ds.aopActivities[0]).toMatchObject({ mda_name: "MoH", budgeted_cost: 99, active: true });
    expect(ds.publications).toHaveLength(1);

    // Paged sources are ordered for stable pagination; budget lines only active.
    const lines = fake.on("approved_budget_lines")[0];
    expect(lines.arg("eq")).toEqual(["active", true]);
    expect(lines.arg("order")).toEqual(["id"]);
    expect(lines.arg("range")).toEqual([0, 999]);
    expect(fake.on("budget_implementation_report_publications")[0].arg("order")).toEqual([
      "version",
      { ascending: false },
    ]);
  });

  it("applies the MDA scope to every scoped source", async () => {
    const fake = createFakeSupabase();
    await loadReportingDataset(fake.client, { mdaIds: ["m1", "m2"] });
    const scoped = fake.queries.filter((q) => q.table !== "budget_implementation_report_publications");
    expect(scoped).toHaveLength(7);
    for (const q of scoped) expect(q.arg("in")).toEqual(["mda_id", ["m1", "m2"]]);
  });

  it("ignores an empty MDA scope", async () => {
    const fake = createFakeSupabase();
    const ds = await loadReportingDataset(fake.client, { mdaIds: [] });
    for (const q of fake.queries) expect(q.arg("in")).toBeUndefined();
    expect(ds.funding).toEqual([]);
    expect(ds.publications).toEqual([]);
  });

  it("pages through large tables until a short page", async () => {
    const page = (n: number, offset: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `t${offset + i}`,
        mda_id: "m1",
        fiscal_year: 2026,
        budget_class: "personnel",
        economic_code: "e",
        description: null,
        approved_budget_line_id: null,
        month: 1,
        amount: 1,
        mdas: null,
      }));
    const fake = createFakeSupabase({
      respond: (q: FakeQuery) => {
        if (q.table !== "monthly_expenditure_tracking") return undefined;
        const [from] = q.arg("range") as [number, number];
        return { data: from === 0 ? page(1000, 0) : from === 1000 ? page(1000, 1000) : page(3, 2000) };
      },
    });
    const ds = await loadReportingDataset(fake.client);
    const ranges = fake.on("monthly_expenditure_tracking").map((q) => q.arg("range"));
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
    expect(ds.monthly).toHaveLength(2003);
  });

  it.each(ALL_TABLES)("propagates an error from %s", async (table) => {
    const fake = createFakeSupabase();
    fake.queue(table, { error: { message: `boom ${table}` } });
    await expect(loadReportingDataset(fake.client)).rejects.toMatchObject({
      message: `boom ${table}`,
    });
  });
});
