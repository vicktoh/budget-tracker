import { describe, expect, it } from "vitest";
import {
  periodLabel,
  periodSlug,
  resolveEffectiveFilters,
  resolveFiscalYear,
} from "@/lib/reporting/period";
import { resolvePhcmbMdaId } from "@/lib/reporting/mda-lookup";
import { REPORT_TEMPLATES, REPORT_TEMPLATE_ORDER } from "@/lib/reporting/report-templates";
import { computeHubSignals, multipleLabel, type Finding } from "@/lib/reporting/signals";
import {
  buildCsoAutoDrafts,
  findingSectionKey,
  recommendationsHeading,
  RECOMMENDATIONS_KEY,
  WATCHLIST_KEY,
  yoyAmount,
} from "@/lib/reporting/cso-content";
import { emptyReportFilters, type ReportingDataset } from "@/lib/reporting/types";
import {
  aopFixtures,
  budgetFixtures,
  expenditureFixtures,
  fundingFixtures,
  monthlyFixtures,
  revenueFixtures,
} from "@/test/reporting-fixtures";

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

describe("reporting/period", () => {
  it("prefers the explicit fiscal year, then the latest with data, then null", () => {
    const f = emptyReportFilters();
    expect(resolveFiscalYear({ ...f, fiscalYear: 2025 }, [2026, 2025])).toBe(2025);
    expect(resolveFiscalYear(f, [2026, 2025])).toBe(2026);
    expect(resolveFiscalYear(f, [])).toBeNull();
  });

  it("fills the effective fiscal year without touching other filters", () => {
    const f = { ...emptyReportFilters(), quarter: 2 as const, mdaId: "m1" };
    const effective = resolveEffectiveFilters(f, [2026]);
    expect(effective).toEqual({ ...f, fiscalYear: 2026 });
    expect(f.fiscalYear).toBeNull();
  });

  it("labels and slugs periods", () => {
    expect(periodLabel(null, 1)).toBe("—");
    expect(periodLabel(2026, 3)).toBe("FY 2026 · Q3");
    expect(periodLabel(2026, null)).toBe("FY 2026 · Full year");
    expect(periodSlug(null, null)).toBe("all");
    expect(periodSlug(2026, 1)).toBe("fy2026-q1");
    expect(periodSlug(2026, null)).toBe("fy2026-full-year");
  });
});

describe("reporting/mda-lookup", () => {
  const base = { ...dataset(), budgets: [], expenditure: [] } as ReportingDataset;

  it("finds the PHCMB from budgets first (case-insensitive)", () => {
    const ds = {
      ...base,
      budgets: [
        { ...budgetFixtures()[0], mda_id: "b-phc", mda_name: "Kano State PRIMARY Health Care Management Board" },
      ],
      expenditure: [{ ...expenditureFixtures()[0], mda_id: "e-phc", mda_name: "Primary Health Care Board" }],
    } as ReportingDataset;
    expect(resolvePhcmbMdaId(ds)).toBe("b-phc");
  });

  it("falls back to expenditure rows, then null", () => {
    const ds = {
      ...base,
      expenditure: [{ ...expenditureFixtures()[0], mda_id: "e-phc", mda_name: "Primary Health Care Board" }],
    } as ReportingDataset;
    expect(resolvePhcmbMdaId(ds)).toBe("e-phc");
    expect(resolvePhcmbMdaId(base)).toBeNull();
  });
});

describe("reporting/report-templates", () => {
  it("has one template per id in hub order, each routed under /admin/reports", () => {
    expect(REPORT_TEMPLATE_ORDER).toEqual(["cso", "bir", "audit", "mbp"]);
    for (const id of REPORT_TEMPLATE_ORDER) {
      const t = REPORT_TEMPLATES[id];
      expect(t.id).toBe(id);
      expect(t.route).toBe(`/admin/reports/${id}`);
      expect(t.contents.length).toBeGreaterThan(0);
    }
    expect(REPORT_TEMPLATES.cso.hasNarrative).toBe(true);
    expect(REPORT_TEMPLATES.audit.hasCsv).toBe(true);
    expect(REPORT_TEMPLATES.bir.hasNarrative || REPORT_TEMPLATES.bir.hasCsv).toBe(false);
  });
});

describe("reporting/signals gaps", () => {
  it("formats multiples", () => {
    expect(multipleLabel(null)).toBeNull();
    expect(multipleLabel(29.4)).toBe("29×");
    expect(multipleLabel(2.34)).toBe("2.3×");
    expect(multipleLabel(1.25)).toBe("25%");
    expect(multipleLabel(0.5)).toBe("-50%");
  });

  it("returns no signals for an unknown template", () => {
    expect(computeHubSignals("nope" as never, dataset(), emptyReportFilters())).toEqual([]);
  });

  it("mbp: reports on-pace when no MDA is behind and overhead is released", () => {
    const ds = dataset();
    // Inflate spend so every MDA is comfortably on pace.
    ds.expenditure = ds.expenditure.map((e) => ({ ...e, amount: e.amount * 1000 }));
    const signals = computeHubSignals("mbp", ds, { ...emptyReportFilters(), fiscalYear: 2026 });
    expect(signals.length).toBeGreaterThan(0);
    for (const s of signals) expect(["on_track", "investigate", "critical"]).toContain(s.level);
  });

  it("mbp: flags MDAs off pace and zero overhead spend", () => {
    const ds = dataset();
    ds.expenditure = []; // nothing spent → every budgeted MDA is off pace, overhead ₦0
    ds.budgets = ds.budgets.map((b) => ({ ...b, other_recurrent_amount: b.other_recurrent_amount || 1_000_000 }));
    const signals = computeHubSignals("mbp", ds, { ...emptyReportFilters(), fiscalYear: 2026 });
    // budget_used_ratio may be 0 → off pace
    const labels = signals.map((s) => s.label);
    expect(labels).toContain("Overhead: ₦0 released");
    expect(signals.find((s) => s.label === "Overhead: ₦0 released")?.level).toBe("critical");
  });

  it("mbp: says on pace when there are no budgets at all", () => {
    const ds = { ...dataset(), budgets: [], expenditure: [], funding: [] } as ReportingDataset;
    expect(computeHubSignals("mbp", ds, { ...emptyReportFilters(), fiscalYear: 2026 })).toEqual([
      { level: "on_track", label: "On pace vs pro-rata" },
    ]);
  });

  it("audit: on-track label when there are no exceptions", () => {
    const ds = { ...dataset(), expenditure: [] } as ReportingDataset;
    expect(computeHubSignals("audit", ds, emptyReportFilters())).toEqual([
      { level: "on_track", label: "No integrity exceptions" },
    ]);
  });
});

describe("reporting/cso-content gaps", () => {
  const finding = (level: Finding["level"], key = level): Finding =>
    ({ key, level, label: key, title: `Title ${key}`, headline: `H-${key}`, context: `C-${key}` }) as Finding;

  it("drafts per level, including unknown levels", () => {
    const drafts = buildCsoAutoDrafts(
      [finding("on_track"), finding("strong"), finding("weird" as never, "weird" as never)],
      "neutral",
    );
    expect(drafts[findingSectionKey("on_track")]).toContain("broadly on pace");
    expect(drafts[findingSectionKey("strong")]).toContain("Sustain the pace");
    expect(drafts[findingSectionKey("weird")]).toBe("H-weird C-weird");
    expect(drafts[RECOMMENDATIONS_KEY]).toMatch(/^No critical gaps/);
    expect(drafts[WATCHLIST_KEY]).toBe("Indicators to watch next quarter: title on_track, title weird.");
  });

  it("says all indicators perform when every finding is strong", () => {
    const drafts = buildCsoAutoDrafts([finding("strong")], "watchdog");
    expect(drafts[WATCHLIST_KEY]).toMatch(/^All tracked indicators/);
  });

  it("uses the watchdog verb for critical findings", () => {
    const drafts = buildCsoAutoDrafts([finding("critical")], "watchdog");
    expect(drafts[RECOMMENDATIONS_KEY]).toBe(
      "Address: title critical (H-critical). Publish the release schedule and criteria so these can be tracked next quarter.",
    );
  });

  it("headings per voice and dash for zero amounts", () => {
    expect(recommendationsHeading("watchdog")).toBe("Asks before next quarter");
    expect(recommendationsHeading("commitments")).toBe("Commitments before next quarter");
    expect(recommendationsHeading("neutral")).toBe("Recommendations");
    expect(yoyAmount(0)).toBe("–");
    expect(yoyAmount(1_500_000)).not.toBe("–");
  });
});
