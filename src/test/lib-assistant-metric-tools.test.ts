import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReportingDataset } from "@/lib/reporting/types";
import {
  aopFixtures,
  budgetFixtures,
  expenditureFixtures,
  fundingFixtures,
  MDA_HEALTH,
  MDA_PHCMB,
  monthlyFixtures,
  revenueFixtures,
} from "@/test/reporting-fixtures";

const loadReportingDataset = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reporting/queries", () => ({ loadReportingDataset }));

import { createMetricTools } from "@/lib/assistant/metric-tools";
import {
  computeExecutiveOverview,
  computeProgrammePerformance,
} from "@/lib/reporting/executive";

function dataset(): ReportingDataset {
  return {
    funding: fundingFixtures(),
    expenditure: expenditureFixtures(),
    budgets: budgetFixtures(),
    approvedBudgetLines: [],
    revenues: revenueFixtures(),
    monthly: monthlyFixtures(),
    aopActivities: aopFixtures(),
    publications: [],
  } as ReportingDataset;
}

const opts = { toolCallId: "t", messages: [] } as never;
const client = { marker: "supabase" } as never;

type AnyTool = { execute?: (input: never, o: never) => unknown; inputSchema: unknown };
async function call(tool: AnyTool, input: unknown = {}) {
  const parsed = (tool.inputSchema as { parse: (v: unknown) => unknown }).parse(input);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await tool.execute!(parsed as never, opts)) as any;
}

let ds: ReportingDataset;
beforeEach(() => {
  ds = dataset();
  loadReportingDataset.mockReset();
  loadReportingDataset.mockImplementation(async () => ds);
});

describe("createMetricTools", () => {
  it("loads the dataset once per tool set under the caller's client", async () => {
    const tools = createMetricTools(client);
    expect(loadReportingDataset).not.toHaveBeenCalled();
    await call(tools.getOverview);
    await call(tools.compareComponents);
    await call(tools.listExceptions);
    expect(loadReportingDataset).toHaveBeenCalledTimes(1);
    expect(loadReportingDataset).toHaveBeenCalledWith(client);
  });

  it("getOverview matches the dashboard computation, rounded", async () => {
    const tools = createMetricTools(client);
    const result = await call(tools.getOverview);
    const overview = computeExecutiveOverview(ds);
    expect(result.fiscal_year).toBe(overview.fiscal_year);
    expect(result.totals.budget).toBe(Math.round(overview.totals.budget));
    expect(result.totals.spent).toBe(Math.round(overview.totals.spent));
    expect(result.totals.utilisation_pct).toBe(
      overview.totals.utilisation === null ? null : Math.round(overview.totals.utilisation * 1000) / 10,
    );
    expect(result.by_economic_class.map((c: { class: string }) => c.class)).toEqual(
      overview.components.map((c) => c.label),
    );
    expect(result.mdas).toHaveLength(overview.mdas.length);
    for (const m of result.mdas) {
      expect(m.link).toMatch(/^\/admin\/mdas\//);
      expect(typeof m.reporting).toBe("string");
    }
    expect(result.link).toBe("/admin");
    // PHCMB has monthly returns; Ministry of Health never submitted.
    const moh = result.mdas.find((m: { mda: string }) => m.mda === "Ministry of Health");
    expect(moh.reporting).toBe("never submitted monthly returns");
  });

  it("getMdaPerformance resolves by abbreviation-ish names and lists line items", async () => {
    const tools = createMetricTools(client);
    const result = await call(tools.getMdaPerformance, { mda: "phcmb" });
    expect(result.mda).toBe("PHCMB");
    expect(result.link).toBe(`/admin/mdas/${MDA_PHCMB}`);
    expect(result.by_economic_class.length).toBeGreaterThan(0);
    for (const c of result.by_economic_class) {
      expect(c).toHaveProperty("tracking_vs_bpr");
      expect(c).toHaveProperty("monthly_tracking_total");
    }
    const amounts = result.largest_line_items.map((i: { amount: number }) => i.amount);
    expect(amounts).toEqual([...amounts].sort((a, b) => b - a));
    expect(result.largest_line_items.length).toBeLessThanOrEqual(8);
  });

  it("getMdaPerformance matches by bracketed abbreviation and partial words", async () => {
    ds.budgets[0] = { ...ds.budgets[0], mda_name: "Kano State Ministry of Health (SMOH)" };
    ds.expenditure = ds.expenditure.map((e) =>
      e.mda_id === MDA_HEALTH ? { ...e, mda_name: "Kano State Ministry of Health (SMOH)" } : e,
    );
    const tools = createMetricTools(client);
    expect((await call(tools.getMdaPerformance, { mda: "SMOH" })).link).toBe(`/admin/mdas/${MDA_HEALTH}`);
    expect((await call(tools.getMdaPerformance, { mda: "the smoh board" })).link).toBe(
      `/admin/mdas/${MDA_HEALTH}`,
    );
    expect((await call(tools.getMdaPerformance, { mda: "ministry" })).link).toBe(`/admin/mdas/${MDA_HEALTH}`);
    expect(
      (await call(tools.getMdaPerformance, { mda: "Kano State Ministry of Health (SMOH) office" })).link,
    ).toBe(`/admin/mdas/${MDA_HEALTH}`);
    expect((await call(tools.getMdaPerformance, { mda: "health ministry" })).link).toBe(
      `/admin/mdas/${MDA_HEALTH}`,
    );
  });

  it("getMdaPerformance returns an error and the available MDAs when nothing matches", async () => {
    const tools = createMetricTools(client);
    const result = await call(tools.getMdaPerformance, { mda: "zzz" });
    expect(result.error).toBe('No MDA matches "zzz".');
    expect(result.available).toEqual(expect.arrayContaining(["PHCMB", "Ministry of Health"]));
    expect((await call(tools.getMdaPerformance, { mda: "  !! " })).error).toMatch(/No MDA matches/);
  });

  it("getProgrammePerformance lists all programmes with a caveat", async () => {
    const tools = createMetricTools(client);
    const result = await call(tools.getProgrammePerformance, {});
    const programmes = computeProgrammePerformance(ds, computeExecutiveOverview(ds).fiscal_year);
    expect(result.caveat).toMatch(/AOP planned cost/);
    expect(result.programmes.map((p: { programme: string }) => p.programme)).toEqual(
      programmes.map((p) => p.name),
    );
    for (const p of result.programmes) expect(p.link).toMatch(/^\/admin\/programmes\//);
  });

  it("getProgrammePerformance resolves aliases and returns detail", async () => {
    const tools = createMetricTools(client);
    const result = await call(tools.getProgrammePerformance, { programme: "immunization coverage" });
    expect(result.programme).toBe("Immunisation & Vaccines");
    expect(result.aop_planned).toBeGreaterThan(0);
    expect(Array.isArray(result.by_mda)).toBe(true);
    expect(Array.isArray(result.spending_items)).toBe(true);
    expect(result.largest_planned_activities[0]).toMatchObject({ mda: "Ministry of Health" });

    const maternal = await call(tools.getProgrammePerformance, { programme: "maternal" });
    expect(maternal.programme).toBe("Reproductive, Maternal, Newborn & Child Health");
  });

  it("getProgrammePerformance falls back to fuzzy name matching, or errors", async () => {
    const tools = createMetricTools(client);
    const programmes = computeProgrammePerformance(ds, computeExecutiveOverview(ds).fiscal_year);
    const target = programmes[programmes.length - 1];
    const fuzzy = await call(tools.getProgrammePerformance, { programme: target.name });
    expect(fuzzy.programme).toBe(target.name);

    const miss = await call(tools.getProgrammePerformance, { programme: "qqqq" });
    expect(miss.error).toBe('No programme matches "qqqq".');
    expect(miss.available).toEqual(programmes.map((p) => p.name));
  });

  it("listExceptions returns every section for 'all' and only the asked one otherwise", async () => {
    const tools = createMetricTools(client);
    const all = await call(tools.listExceptions, {});
    expect(all.link).toBe("/admin/exceptions");
    for (const key of [
      "not_reporting",
      "mdas_no_funding",
      "mdas_underfunded",
      "programmes_no_funding",
      "mdas_low_utilisation",
      "programmes_low_utilisation",
      "overspend",
      "lopsided",
      "source_disagreement",
    ]) {
      expect(all).toHaveProperty(key);
    }
    expect(all.latest_tracking_month).toBe("Mar");

    const only = await call(tools.listExceptions, { type: "not_reporting" });
    expect(only).toHaveProperty("not_reporting");
    expect(only).not.toHaveProperty("overspend");
    expect(only).not.toHaveProperty("mdas_no_funding");
    expect(only.not_reporting.map((m: { mda: string }) => m.mda)).toContain("Ministry of Health");

    const variances = await call(tools.listExceptions, { type: "variances" });
    expect(variances).toHaveProperty("source_disagreement");
    expect(variances).not.toHaveProperty("not_reporting");
  });

  it("listExceptions reports no tracking month when there are no returns", async () => {
    ds.monthly = [];
    const tools = createMetricTools(client);
    const result = await call(tools.listExceptions, { type: "low_utilisation" });
    expect(result.latest_tracking_month).toBeNull();
    expect(result).toHaveProperty("mdas_low_utilisation");
  });

  it("compareComponents sums quarters across MDAs per class", async () => {
    const tools = createMetricTools(client);
    const result = await call(tools.compareComponents);
    const overview = computeExecutiveOverview(ds);
    for (const row of result.statewide) {
      const q1 = overview.mdas
        .flatMap((m) => m.components)
        .filter((c) => c.label === row.class)
        .reduce((s, c) => s + c.spent_q1, 0);
      expect(row.spent_q1).toBe(Math.round(q1));
    }
    const moh = result.by_mda.find((m: { mda: string }) => m.mda === "Ministry of Health");
    expect(moh).toHaveProperty("personnel_budget");
    expect(moh).toHaveProperty("capital_spent");
  });

  it("generateReport: quarter report with links and missing quarters", async () => {
    const tools = createMetricTools(client);
    const q1 = await call(tools.generateReport, { period: "quarter", quarter: 1 });
    expect(q1.title).toBe("Budget-performance report — Q1 2026");
    expect(q1.links.budget_and_planning_report).toBe("/admin/reports/mbp?fy=2026&q=1");
    expect(q1.links.official_bir).toBe("/admin/reports/bir?fy=2026&q=1");
    const spentQ1 = ds.expenditure
      .filter((e) => e.fiscal_year === 2026 && e.quarter === 1)
      .reduce((s, e) => s + e.amount, 0);
    expect(q1.spent_in_period).toBe(Math.round(spentQ1));
    const shares = q1.by_mda.map((m: { spent: number }) => m.spent);
    expect(shares).toEqual([...shares].sort((a, b) => b - a));

    const q4 = await call(tools.generateReport, { period: "quarter", quarter: 4 });
    expect(q4.missing_quarters).toEqual(["Q4"]);
    expect(q4.note).toMatch(/Q4 have not been received/);
    expect(q4.spent_in_period).toBe(0);
  });

  it("generateReport: half-year and full-year without quarter params", async () => {
    const tools = createMetricTools(client);
    const h1 = await call(tools.generateReport, { period: "half_year" });
    expect(h1.title).toBe("Budget-performance report — H1 2026");
    expect(h1.links.official_bir).toBe("/admin/reports/bir?fy=2026");
    const fy = await call(tools.generateReport, { period: "full_year" });
    expect(fy.title).toBe("Budget-performance report — FY 2026");
    expect(fy.missing_quarters).toEqual(expect.arrayContaining(["Q3", "Q4"]));
    // default quarter = latest with actuals
    const latest = await call(tools.generateReport, { period: "quarter" });
    expect(latest.title).toMatch(/^Budget-performance report — Q\d 2026$/);
  });

  it("generateReport: monthly report from tracking returns", async () => {
    const tools = createMetricTools(client);
    const jan = await call(tools.generateReport, { period: "month", month: 1 });
    expect(jan.title).toBe("Monthly budget-performance report — Jan 2026");
    expect(jan.total_reported).toBe(120_000);
    expect(jan.by_mda).toEqual([{ mda: "PHCMB", amount: 120_000 }]);
    expect(jan.mdas_not_submitted).toContain("Ministry of Health");
    expect(jan.mdas_not_submitted).not.toContain("PHCMB");

    // Defaults to the tracking horizon (March: an explicit ₦0 return still counts).
    const latest = await call(tools.generateReport, { period: "month" });
    expect(latest.title).toMatch(/Mar 2026/);
    expect(latest.total_reported).toBe(0);
    expect(latest.mdas_not_submitted).not.toContain("PHCMB");
  });

  it("generateReport: month defaults to January when there are no returns", async () => {
    ds.monthly = [];
    const tools = createMetricTools(client);
    const r = await call(tools.generateReport, { period: "month" });
    expect(r.title).toMatch(/Jan 2026/);
    expect(r.by_mda).toEqual([]);
  });

  it("generateReport: quarter defaults to Q1 when nothing has actuals", async () => {
    ds.expenditure = [];
    ds.funding = [];
    const tools = createMetricTools(client);
    const r = await call(tools.generateReport, { period: "quarter" });
    expect(r.title).toMatch(/Q1/);
    expect(r.missing_quarters).toEqual(["Q1"]);
  });

  it("propagates dataset load failures", async () => {
    loadReportingDataset.mockRejectedValueOnce(new Error("rls denied"));
    const tools = createMetricTools(client);
    await expect(call(tools.getOverview)).rejects.toThrow("rls denied");
  });
});
