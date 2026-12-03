/* eslint-disable @typescript-eslint/no-explicit-any */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabase } from "@/test/supabase-fake";

const hoisted = vi.hoisted(() => ({
  fake: null as FakeSupabase | null,
  createClient: vi.fn(),
  readFile: vi.fn(),
}));

vi.mock("next/cache", () => ({
  // Run the wrapped function directly; caching is Next's concern.
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
}));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => {
    hoisted.createClient(...args);
    return hoisted.fake!.client;
  },
}));
vi.mock("node:fs/promises", () => ({
  default: { readFile: hoisted.readFile },
  readFile: hoisted.readFile,
}));

import {
  briefPdfUrl,
  loadPublicBriefs,
  loadPublicDataset,
  reportPdfUrl,
} from "@/lib/public/dataset";
import { yearByYear } from "@/lib/public/history";
import history from "@/lib/public/full-year-history.json";
import { KANO_LGAS, KANO_VIEWBOX } from "@/lib/public/kano-map";
import {
  barLabel,
  buildExplorerData,
  buildFacts,
  formatNairaFull,
  formatNairaShort,
  formatShare,
  isChildCode,
  lensAvailable,
  periodEnd,
  periodLabel,
  quarterOnlyLabel,
  stateHeadline,
  titleCase,
  yearsAvailable,
} from "@/lib/public/model";
import type { PublicDataset, PublicFigure, PublicReport } from "@/lib/public/types";

const ENV = { ...process.env };

beforeEach(() => {
  hoisted.fake = createFakeSupabase();
  hoisted.createClient.mockClear();
  hoisted.readFile.mockReset();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://proj.supabase.test";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "anon-key";
  delete process.env.PUBLIC_DATASET_FIXTURE;
});

afterEach(() => {
  process.env = { ...ENV };
});

function figureRow(i: number) {
  return { report_id: "r1", lens: "mda", code: `c${i}`, original_budget: "100.5", revised_budget: null, quarter_actual: "x", ytd_actual: 7 };
}

describe("loadPublicDataset (Supabase)", () => {
  it("uses an anon client without a session and normalises numeric strings", async () => {
    const fake = hoisted.fake!;
    fake.queue("bir_reports", { data: [{ id: "r1", slug: "2026-Q2" }] });
    fake.queue("bir_figures", { data: [figureRow(1)] });
    fake.queue("bir_entities", { data: [{ lens: "mda", code: "c1", name: "X" }] });

    const out = await loadPublicDataset();
    expect(hoisted.createClient).toHaveBeenCalledWith("https://proj.supabase.test", "anon-key", {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    expect(out.reports).toEqual([{ id: "r1", slug: "2026-Q2" }]);
    expect(out.figures[0]).toMatchObject({ original_budget: 100.5, revised_budget: null, quarter_actual: null, ytd_actual: 7 });
    expect(out.entities).toHaveLength(1);

    const reportsQuery = fake.on("bir_reports")[0];
    expect(reportsQuery.all("order")).toEqual([["fiscal_year"], ["quarter"]]);
    expect(fake.on("bir_figures")[0].arg("range")).toEqual([0, 999]);
  });

  it("pages through bir_figures 1000 rows at a time until a short page", async () => {
    const fake = hoisted.fake!;
    const full = Array.from({ length: 1000 }, (_, i) => figureRow(i));
    fake.queue("bir_figures", { data: full }, { data: [figureRow(1001)] });

    const out = await loadPublicDataset();
    expect(out.figures).toHaveLength(1001);
    expect(fake.on("bir_figures").map((q) => q.arg("range"))).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
    expect(out.reports).toEqual([]);
  });

  it("throws the Supabase error from any of the three reads", async () => {
    hoisted.fake!.queue("bir_reports", { error: { message: "reports down" } });
    await expect(loadPublicDataset()).rejects.toMatchObject({ message: "reports down" });

    hoisted.fake = createFakeSupabase();
    hoisted.fake.queue("bir_figures", { error: { message: "figures down" } });
    await expect(loadPublicDataset()).rejects.toMatchObject({ message: "figures down" });

    hoisted.fake = createFakeSupabase();
    hoisted.fake.queue("bir_entities", { error: { message: "entities down" } });
    await expect(loadPublicDataset()).rejects.toMatchObject({ message: "entities down" });
  });

  it("requires the Supabase URL and publishable key", async () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    await expect(loadPublicDataset()).rejects.toThrow(/publishable key are required/);
  });
});

describe("loadPublicDataset (fixture)", () => {
  it("reads PUBLIC_DATASET_FIXTURE outside production and normalises figures", async () => {
    process.env.PUBLIC_DATASET_FIXTURE = "/tmp/fixture.json";
    hoisted.readFile.mockResolvedValue(JSON.stringify({ reports: [], figures: [figureRow(1)], entities: [] }));
    const out = await loadPublicDataset();
    expect(hoisted.readFile).toHaveBeenCalledWith("/tmp/fixture.json", "utf8");
    expect(out.figures[0].original_budget).toBe(100.5);
    expect(hoisted.createClient).not.toHaveBeenCalled();
  });

  it("ignores the fixture in production", async () => {
    process.env.PUBLIC_DATASET_FIXTURE = "/tmp/fixture.json";
    vi.stubEnv("NODE_ENV", "production");
    await loadPublicDataset();
    vi.unstubAllEnvs();
    expect(hoisted.readFile).not.toHaveBeenCalled();
    expect(hoisted.createClient).toHaveBeenCalled();
  });
});

describe("public briefs", () => {
  it("loads briefs newest first", async () => {
    const fake = hoisted.fake!;
    fake.queue("public_briefs", { data: [{ id: "b1" }] });
    expect(await loadPublicBriefs()).toEqual([{ id: "b1" }]);
    expect(fake.on("public_briefs")[0].all("order")).toEqual([
      ["fiscal_year", { ascending: false }],
      ["quarter", { ascending: false, nullsFirst: true }],
    ]);
  });

  it("returns an empty list (and logs) when briefs cannot load", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    hoisted.fake!.queue("public_briefs", { error: { message: "nope" } });
    expect(await loadPublicBriefs()).toEqual([]);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("PDF URLs", () => {
  it("builds encoded storage URLs, optionally at a page", () => {
    expect(reportPdfUrl({ storage_path: "2026 Q2.pdf" })).toBe(
      "https://proj.supabase.test/storage/v1/object/public/bir-reports/2026%20Q2.pdf",
    );
    expect(reportPdfUrl({ storage_path: "a.pdf" }, 12)).toMatch(/a\.pdf#page=12$/);
    expect(reportPdfUrl({ storage_path: null })).toBeNull();
    expect(briefPdfUrl({ storage_path: "brief/x.pdf" })).toBe(
      "https://proj.supabase.test/storage/v1/object/public/public-briefs/brief%2Fx.pdf",
    );
  });

  it("returns null without a Supabase URL", () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    expect(reportPdfUrl({ storage_path: "a.pdf" })).toBeNull();
    expect(briefPdfUrl({ storage_path: "a.pdf" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// history + model helpers

function report(slug: string, year: number, quarter: number): PublicReport {
  return {
    id: slug,
    slug,
    fiscal_year: year,
    quarter,
    full_year_only: false,
    title: `Kano State ${year} Q${quarter} Budget Performance Report`,
    source_url: "",
    source_note: null,
    storage_path: null,
    sha256: null,
    file_bytes: null,
    page_count: null,
    data_status: "published",
    data_note: null,
    published_at: null,
  };
}

function fig(report_id: string, code: string | null, cls: PublicFigure["econ_class"], b: number, q: number, y: number, lens: PublicFigure["lens"] = "mda"): PublicFigure {
  return {
    report_id,
    lens,
    econ_class: cls,
    code,
    row_key: null,
    name: code ?? "Total",
    mda_code: null,
    original_budget: b,
    revised_budget: null,
    quarter_actual: q,
    ytd_actual: y,
    table_number: 4,
    page: 9,
    note: null,
  };
}

const SECTOR = "052100000000";

describe("yearByYear", () => {
  const firstHistory = history.years[0];
  const ds: PublicDataset = {
    reports: [report("2025-Q4", 2025, 4), report("2026-Q2", 2026, 2)],
    figures: [fig("2025-Q4", SECTOR, "total", 1000, 100, 800), fig("2026-Q2", SECTOR, "total", 2000, 300, 500)],
    entities: [],
  };
  const data = buildExplorerData(ds, () => null);

  it("uses published Q4 figures, history rows, and a partial current year", () => {
    const points = yearByYear(data, 2026, 2, (slug) => `pdf:${slug}`);
    const hist = points.find((p) => p.year === firstHistory.year)!;
    expect(hist).toMatchObject({
      budget: firstHistory.originalBudget,
      spent: firstHistory.spent,
      share: firstHistory.spent / firstHistory.originalBudget,
    });
    expect(hist.source?.pdf).toBe(`pdf:${firstHistory.slug}`);

    const y2025 = points.find((p) => p.year === 2025)!;
    expect(y2025).toMatchObject({ budget: 1000, spent: 800, share: 0.8 });

    const current = points[points.length - 1];
    expect(current).toMatchObject({ year: 2026, budget: 2000, spent: 500, partial: "Jan–Jun so far" });
    expect(points.map((p) => p.year)).toEqual([...points.map((p) => p.year)].sort((a, b) => a - b));
  });

  it("skips years after the latest one and adds no partial year at Q4", () => {
    const points = yearByYear(data, 2025, 4, () => null);
    expect(points.some((p) => p.year === 2026)).toBe(false);
    expect(points.some((p) => p.partial)).toBe(false);
  });
});

describe("kano map", () => {
  it("exposes a viewbox and the 44 LGAs with paths and centroids", () => {
    expect(KANO_VIEWBOX).toBe("0 0 560 699");
    expect(KANO_LGAS).toHaveLength(44);
    for (const lga of KANO_LGAS) {
      expect(lga.d.startsWith("M")).toBe(true);
      expect(Number.isFinite(lga.cx) && Number.isFinite(lga.cy)).toBe(true);
    }
  });
});

describe("model helpers", () => {
  it("isChildCode distinguishes rows from the sector total per lens", () => {
    expect(isChildCode("mda", null)).toBe(false);
    expect(isChildCode("mda", SECTOR)).toBe(false);
    expect(isChildCode("mda", "052100500100")).toBe(true);
    expect(isChildCode("function", "7071")).toBe(true);
    expect(isChildCode("programme", "04")).toBe(false);
  });

  it("titleCase fixes shouty and letter-spaced names but leaves mixed case", () => {
    expect(titleCase("HOSPITALS  MANAGEMENT BOARD")).toBe("Hospitals Management Board");
    expect(titleCase("Primary health care")).toBe("Primary health care");
    expect(titleCase("H M B")).toBe("Hmb");
  });

  it("formats periods and labels", () => {
    expect(periodLabel(2026, 4)).toBe("Full year 2026");
    expect(periodLabel(2026, 4, true)).toBe("FY 2026");
    expect(periodLabel(2026, 3, true)).toBe("Jan–Sep 2026");
    expect(quarterOnlyLabel(2026, 3)).toBe("Q3 2026");
    expect(periodEnd(4)).toBe("the end of the year");
    expect(periodEnd(1)).toBe("the end of March");
  });

  it("formats naira amounts across magnitudes", () => {
    expect(formatNairaShort(null)).toBe("n/a");
    expect(formatNairaShort(Number.NaN)).toBe("n/a");
    expect(formatNairaShort(2.5e12)).toBe("₦2.5tn");
    expect(formatNairaShort(-3.25e9, 2)).toBe("−₦3.25bn");
    expect(formatNairaShort(4.4e6)).toBe("₦4.4m");
    expect(formatNairaShort(12_345)).toBe("₦12k");
    expect(formatNairaShort(12)).toBe("₦12");
    expect(formatNairaFull(null)).toBe("n/a");
    expect(formatNairaFull(1234.5)).toBe("₦1,234.50");
    expect(formatShare(null)).toBe("n/a");
    expect(formatShare(0.1234)).toBe("12.3%");
    expect(barLabel("PHC", 100e6, 25e6, 0.25)).toBe("PHC: ₦25.0m spent of a ₦100.0m budget (25.0%)");
  });

  const ds: PublicDataset = {
    reports: [report("2025-Q2", 2025, 2), report("2026-Q2", 2026, 2)],
    figures: [
      fig("2025-Q2", SECTOR, "total", 100, 20, 0),
      fig("2026-Q2", SECTOR, "total", 5e9, 1e9, 1e9),
      fig("2026-Q2", SECTOR, "capital", 2e9, 1e8, 2e8),
      fig("2026-Q2", SECTOR, "personnel", 3e9, 5e8, 8e8),
      fig("2026-Q2", "052100500100", "total", 3e9, 1e8, 2e8),
      fig("2026-Q2", "052100300100", "total", 2e9, 6e8, 8e8),
      fig("2026-Q2", "7071", "total", 1e9, 1e8, 2e8, "function"),
    ],
    entities: [{ lens: "mda", code: "052100500100", name: "PHC Board", short_name: null, sort_order: 1 }],
  };
  const data = buildExplorerData(ds, () => null);

  it("lensAvailable / yearsAvailable report which lenses have figures", () => {
    expect(lensAvailable(data, 2026, 2, "function")).toBe(true);
    expect(lensAvailable(data, 2025, 2, "function")).toBe(false);
    expect(yearsAvailable(data, 2, "mda")).toEqual([2025, 2026]);
    expect(yearsAvailable(data, 2, "function")).toEqual([2026]);
  });

  it("entities fall back to the name when no short name is set", () => {
    expect(data.entities.mda.find((e) => e.code === "052100500100")).toMatchObject({ name: "PHC Board", short: "PHC Board" });
  });

  it("stateHeadline is empty when the report has no state total row", () => {
    expect(stateHeadline(ds, data.reports[1], null)).toEqual({ totalBudget: null, totalSpent: null, source: null });
  });

  it("buildFacts compares years, classes and low-spend MDAs", () => {
    const facts = buildFacts(data, 2026, 2);
    expect(facts).toHaveLength(3);
    // last year's YTD was 0: no percentage change can be shown
    expect(facts[0].title).toBe("₦1.0bn spent by the end of June");
    expect(facts[0].body).not.toContain("nominal naira)");
    expect(facts[1].title).toBe("10.0% of the capital budget spent");
    expect(facts[2].title).toBe("1 of 2 MDAs below 25% spent");
    expect(facts[2].body).toContain("PHC Board (6.7%)");
  });

  it("buildFacts shows the percentage change when last year's spending is known", () => {
    const ds2: PublicDataset = {
      ...ds,
      figures: ds.figures.map((f) => (f.report_id === "2025-Q2" ? { ...f, ytd_actual: 5e8 } : f)),
    };
    const facts = buildFacts(buildExplorerData(ds2, () => null), 2026, 2);
    expect(facts[0].body).toContain("(+100% in nominal naira)");
  });
});
