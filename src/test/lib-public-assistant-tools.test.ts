/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from "vitest";

vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  class ToolLoopAgent {
    options: unknown;
    constructor(options: unknown) {
      this.options = options;
    }
  }
  return { ...actual, ToolLoopAgent };
});
vi.mock("@ai-sdk/openai", () => ({ openai: (id: string) => ({ modelId: id }) }));

import { createPublicAssistantAgent, createPublicAssistantTools, stepGuard } from "@/lib/public/assistant";
import { buildExplorerData } from "@/lib/public/model";
import type { PublicDataset, PublicFigure, PublicReport } from "@/lib/public/types";

const SECTOR = "052100000000";
const PHCMB = "052100500100";
const HMB = "052100300100";

function report(slug: string, year: number, quarter: number, status: PublicReport["data_status"] = "published"): PublicReport {
  return {
    id: slug,
    slug,
    fiscal_year: year,
    quarter,
    full_year_only: false,
    title: `Kano State ${year} Q${quarter} Budget Performance Report`,
    source_url: `https://example.test/${slug}.pdf`,
    source_note: null,
    storage_path: `${slug}.pdf`,
    sha256: null,
    file_bytes: null,
    page_count: null,
    data_status: status,
    data_note: status === "published" ? null : "Image-only PDF",
    published_at: null,
  };
}

function fig(
  report_id: string,
  code: string | null,
  cls: PublicFigure["econ_class"],
  b: number | null,
  q: number | null,
  y: number | null,
  lens: PublicFigure["lens"] = "mda",
  extra: Partial<PublicFigure> = {},
): PublicFigure {
  return {
    report_id,
    lens,
    econ_class: cls,
    code,
    row_key: code ? null : "table_total",
    name: code ?? "Total Expenditure",
    mda_code: null,
    original_budget: b,
    revised_budget: null,
    quarter_actual: q,
    ytd_actual: y,
    table_number: 4,
    page: 14,
    note: null,
    ...extra,
  };
}

const ds: PublicDataset = {
  reports: [report("2025-Q2", 2025, 2), report("2026-Q2", 2026, 2), report("2026-Q1", 2026, 1, "download_only")],
  figures: [
    fig("2025-Q2", SECTOR, "total", 100, 20, 30),
    fig("2025-Q2", PHCMB, "total", 60, 10, 15),
    fig("2026-Q2", SECTOR, "total", 200, 50, 80),
    fig("2026-Q2", PHCMB, "total", 150, 40, 70, "mda", { note: "Includes arrears" }),
    fig("2026-Q2", HMB, "total", 50, 10, 10),
    fig("2026-Q2", SECTOR, "capital", 120, 30, 30),
    fig("2026-Q2", SECTOR, "personnel", 80, 20, 50),
    fig("2026-Q2", SECTOR, "total", 40, 5, 12, "revenue"),
    fig("2026-Q2", "0401", "total", 90, 10, 20, "programme", { name: "DELIVERY OF ESSENTIAL HEALTH SERVICES" }),
    fig("2026-Q2", null, "total", 1000, 200, 400, "state", { row_key: "total_expenditure", table_number: 1, page: 3 }),
    // PHC Board section
    fig("2026-Q2", "052100500100", "total", 150, 40, 70, "phc_mda"),
    fig("2026-Q2", "0401", "total", 90, 10, 20, "phc_programme"),
    fig("2026-Q2", "23", "capital", 60, 5, 15, "phc_economic"),
    fig("2026-Q2", null, "capital", 30, 0, 3, "phc_project", { name: "Construction of PHC Clinic", row_key: "p1" }),
    fig("2026-Q2", null, "capital", 10, 0, 0, "phc_project", { name: "Supply of Drugs", row_key: "p2" }),
  ],
  entities: [{ lens: "mda", code: PHCMB, name: "Primary Health Care Management Board", short_name: "PHCMB", sort_order: 4 }],
};

const data = buildExplorerData(ds, (r) => `https://cdn.test/${r.slug}.pdf`);
const tools = createPublicAssistantTools(ds, data);
const call = (t: { execute?: (input: any, options: never) => unknown }, input: any) =>
  t.execute!(input, {} as never) as Promise<any>;

describe("stepGuard", () => {
  it("lets early steps use every tool", () => {
    expect(stepGuard(0)).toEqual({});
  });
  it("limits the second-to-last step to rendering tools", () => {
    expect(stepGuard(6)).toEqual({ activeTools: ["renderTable", "renderChart"] });
  });
  it("forbids tools on the last step so the reply is written", () => {
    expect(stepGuard(7)).toEqual({ toolChoice: "none" });
    expect(stepGuard(3, 4)).toEqual({ toolChoice: "none" });
  });
});

describe("public assistant tools", () => {
  it("listPeriods returns the latest report and download-only reports", async () => {
    const out = await call(tools.listPeriods, {});
    expect(out.latest).toMatchObject({ year: 2026, quarter: 2, label: "January–June 2026" });
    expect(out.periods).toEqual([
      { year: 2026, quarters: [1, 2] },
      { year: 2025, quarters: [1, 2] },
    ]);
    expect(out.downloadOnlyReports).toEqual([{ title: expect.stringContaining("2026 Q1"), reason: "Image-only PDF" }]);
  });

  it("getHealthSummary combines sector, class, state and revenue figures", async () => {
    const out = await call(tools.getHealthSummary, { year: 2026, quarter: 2 });
    expect(out.period).toBe("January–June 2026");
    expect(out.health).toMatchObject({ budget: 200, spentYearToDate: 80, spentInQuarterOnly: 50, shareOfBudgetSpent: 40 });
    expect(out.health.source).toBe("2026 Q2 BIR, Table 4, p. 14");
    expect(out.byTypeOfSpending["Capital projects"]).toMatchObject({ budget: 120, shareOfBudgetSpent: 25 });
    expect(out.byTypeOfSpending["Running costs"]).toBeNull();
    expect(out.state).toMatchObject({
      totalBudget: 1000,
      totalSpentYearToDate: 400,
      healthShareOfStateBudget: 20,
      healthShareOfStateSpending: 20,
      abujaDeclarationTargetPercent: 15,
      source: "2026 Q2 BIR, Table 1, p. 3",
    });
    expect(out.revenue).toMatchObject({ budget: 40, spentYearToDate: 12 });
  });

  it("getHealthSummary reports missing periods as unavailable", async () => {
    const out = await call(tools.getHealthSummary, { year: 2019, quarter: 4 });
    expect(out).toEqual({ available: false, message: "Full year 2019 is not in the published figures." });
  });

  it("getHealthSummary uses null state shares when no state row exists", async () => {
    const out = await call(tools.getHealthSummary, { year: 2025, quarter: 2 });
    expect(out.state).toMatchObject({ totalBudget: null, healthShareOfStateBudget: null, source: null });
  });

  it("getBreakdown lists child rows largest first, with notes", async () => {
    const out = await call(tools.getBreakdown, { year: 2026, quarter: 2, lens: "mda", econClass: "total" });
    expect(out.typeOfSpending).toBe("All spending");
    expect(out.rows.map((r: any) => r.code)).toEqual([PHCMB, HMB]);
    expect(out.rows[0]).toMatchObject({ shortName: "PHCMB", note: "Includes arrears" });
    expect(out.sector.budget).toBe(200);
  });

  it("getBreakdown reports an empty lens as unavailable", async () => {
    const out = await call(tools.getBreakdown, { year: 2025, quarter: 2, lens: "function", econClass: "total" });
    expect(out.available).toBe(false);
    expect(out.message).toContain("function breakdown");
  });

  it("compareYears returns the same point in every year, flagging gaps", async () => {
    const out = await call(tools.compareYears, { lens: "mda", code: "sector", econClass: "total", quarter: 2 });
    expect(out.name).toBe("Health sector");
    expect(out.pointInYear).toBe("January–June");
    expect(out.years).toEqual([
      expect.objectContaining({ year: 2025, budget: 100, spentYearToDate: 30 }),
      expect.objectContaining({ year: 2026, budget: 200, spentYearToDate: 80 }),
    ]);

    const capital = await call(tools.compareYears, { lens: "mda", code: PHCMB, econClass: "capital", quarter: 2 });
    expect(capital.name).toBe("Primary Health Care Management Board");
    expect(capital.years[0]).toEqual({ year: 2025, available: false });

    const unknown = await call(tools.compareYears, { lens: "mda", code: "999", econClass: "total", quarter: 2 });
    expect(unknown.name).toBe("999");
  });

  it("findEntity matches entities by every word, and health programmes", async () => {
    const out = await call(tools.findEntity, { query: "primary care" });
    expect(out.matches).toEqual([{ lens: "mda", code: PHCMB, name: "Primary Health Care Management Board", shortName: "PHCMB" }]);

    const prog = await call(tools.findEntity, { query: "malaria" });
    expect(prog.matches[0]).toMatchObject({ lens: "healthProgramme", useTool: "getHealthProgrammes" });

    const none = await call(tools.findEntity, { query: "zz" });
    expect(none.matches).toEqual([]);
  });

  it("getValue returns one row, the sector alias, or unavailable", async () => {
    expect(await call(tools.getValue, { year: 2026, quarter: 2, lens: "mda", code: HMB, econClass: "total" })).toMatchObject({
      budget: 50,
      shareOfBudgetSpent: 20,
    });
    // 2026 Q1 has no published report: derived from Q2 (YTD − Q2 spend).
    const derived = await call(tools.getValue, { year: 2026, quarter: 1, lens: "mda", code: "sector", econClass: "total" });
    expect(derived).toMatchObject({ budget: 200, spentYearToDate: 30, spentInQuarterOnly: 30 });
    expect(derived.derived).toContain("Worked out from");
    expect(await call(tools.getValue, { year: 2020, quarter: 2, lens: "mda", code: HMB, econClass: "total" })).toMatchObject({
      available: false,
    });
  });

  it("getPrimaryHealthCare returns the PHC Board section and filters projects", async () => {
    const out = await call(tools.getPrimaryHealthCare, { year: 2026, quarter: 2 });
    expect(out.board).toEqual([expect.objectContaining({ budget: 150, spentYearToDate: 70, shareOfBudgetSpent: 46.7 })]);
    expect(out.programmes).toHaveLength(1);
    expect(out.spendingTypes).toHaveLength(1);
    expect(out.projectCount).toBe(2);
    expect(out.projects.map((p: any) => p.name)).toEqual(["Construction of PHC Clinic", "Supply of Drugs"]);
    expect(out.projects[1].shareOfBudgetSpent).toBe(0);

    const filtered = await call(tools.getPrimaryHealthCare, { year: 2026, quarter: 2, projectSearch: "DRUGS" });
    expect(filtered.projects.map((p: any) => p.name)).toEqual(["Supply of Drugs"]);
    expect(filtered.projectCount).toBe(2);
  });

  it("getPrimaryHealthCare is unavailable without a published report or PHC rows", async () => {
    expect((await call(tools.getPrimaryHealthCare, { year: 2026, quarter: 1 })).available).toBe(false);
    expect((await call(tools.getPrimaryHealthCare, { year: 2025, quarter: 2 })).available).toBe(false);
  });

  it("getHealthProgrammes reports when no period has programme figures", async () => {
    const out = await call(tools.getHealthProgrammes, { year: 2019 });
    expect(out.available).toBe(false);
    expect(Array.isArray(out.periodsWithProgrammes)).toBe(true);
  });

  it("render tools echo what was drawn", async () => {
    expect(await call(tools.renderChart, { type: "bar", data: [{ a: 1 }, { a: 2 }], series: [{}] })).toEqual({
      rendered: true,
      type: "bar",
      points: 2,
      seriesCount: 1,
    });
    expect(await call(tools.renderTable, { rows: [{}], columns: [{}, {}] })).toEqual({ rendered: true, rows: 1, columns: 2 });
  });
});

describe("createPublicAssistantAgent", () => {
  it("builds an agent with the public model, instructions and a step guard", () => {
    const agent = createPublicAssistantAgent(ds, () => null) as unknown as { options: any };
    expect(agent.options.model).toEqual({ modelId: "gpt-5-mini" });
    expect(agent.options.instructions).toContain("January–June 2026");
    expect(Object.keys(agent.options.tools)).toContain("getHealthProgrammes");
    expect(agent.options.prepareStep({ stepNumber: 7 })).toEqual({ toolChoice: "none" });
  });

  it("says when nothing is published yet", () => {
    const agent = createPublicAssistantAgent({ reports: [], figures: [], entities: [] }, () => null) as unknown as {
      options: any;
    };
    expect(agent.options.instructions).toContain("none yet");
  });
});
