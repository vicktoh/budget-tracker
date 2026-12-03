/** Small published BIR dataset for public-site UI tests. */
import { buildExplorerData } from "@/lib/public/model";
import type { EconClass, FigureLens, PublicDataset, PublicFigure, PublicReport } from "@/lib/public/types";

export const SECTOR = "052100000000";
export const PHCMB = "052100500100";
export const HMB = "052100300100";
export const PROG_SECTOR = "04";
export const PROG_A = "0401";
export const FN_SECTOR = "707";
export const FN_A = "7071";

function report(slug: string, year: number, quarter: number): PublicReport {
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
    data_status: "published",
    data_note: null,
    published_at: null,
  };
}

function fig(
  report_id: string,
  lens: FigureLens,
  code: string,
  cls: EconClass,
  b: number,
  q: number | null,
  y: number,
  note: string | null = null,
): PublicFigure {
  return {
    report_id,
    lens,
    econ_class: cls,
    code,
    row_key: null,
    name: code,
    mda_code: null,
    original_budget: b,
    revised_budget: null,
    quarter_actual: q,
    ytd_actual: y,
    table_number: 4,
    page: 12,
    note,
  };
}

export function publicDataset(): PublicDataset {
  const figs: PublicFigure[] = [];
  // 2024 full year: MDA lens only (no programme tables before 2025).
  for (const [r, mult] of [
    ["2024-Q4", 1],
    ["2025-Q2", 1.5],
    ["2026-Q2", 2],
  ] as const) {
    figs.push(fig(r, "mda", SECTOR, "total", 1000e6 * mult, 200e6 * mult, 400e6 * mult));
    figs.push(fig(r, "mda", PHCMB, "total", 600e6 * mult, 150e6 * mult, 360e6 * mult, r === "2026-Q2" ? "Includes donor funds" : null));
    figs.push(fig(r, "mda", HMB, "total", 400e6 * mult, null, 40e6 * mult));
    figs.push(fig(r, "mda", SECTOR, "capital", 500e6 * mult, 50e6 * mult, 100e6 * mult));
    figs.push(fig(r, "mda", PHCMB, "capital", 300e6 * mult, 40e6 * mult, 80e6 * mult));
    figs.push(fig(r, "mda", SECTOR, "personnel", 500e6 * mult, 150e6 * mult, 300e6 * mult));
    figs.push(fig(r, "mda", PHCMB, "personnel", 300e6 * mult, 110e6 * mult, 280e6 * mult));
    figs.push(fig(r, "function", FN_SECTOR, "total", 1000e6 * mult, 200e6 * mult, 400e6 * mult));
    figs.push(fig(r, "function", FN_A, "total", 1000e6 * mult, 200e6 * mult, 400e6 * mult));
  }
  for (const r of ["2025-Q2", "2026-Q2"]) {
    figs.push(fig(r, "programme", PROG_SECTOR, "total", 900e6, 100e6, 300e6));
    figs.push(fig(r, "programme", PROG_A, "total", 900e6, 100e6, 300e6));
  }
  return {
    reports: [report("2024-Q4", 2024, 4), report("2025-Q2", 2025, 2), report("2026-Q2", 2026, 2)],
    figures: figs,
    entities: [
      { lens: "mda", code: PHCMB, name: "Primary Health Care Management Board", short_name: "PHCMB", sort_order: 1 },
      { lens: "mda", code: HMB, name: "Hospitals Management Board", short_name: "HMB", sort_order: 2 },
      { lens: "programme", code: PROG_A, name: "Immunisation programme", short_name: null, sort_order: 1 },
      { lens: "function", code: FN_A, name: "Hospital services", short_name: null, sort_order: 1 },
    ],
  };
}

export function explorerData() {
  return buildExplorerData(publicDataset(), (r) => `https://cdn.test/${r.slug}.pdf`);
}
