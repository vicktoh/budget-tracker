/**
 * Reporting-test helpers: a full fixture dataset (with the PHCMB renamed so
 * name-based lookups resolve it), filter options, and a chainable fake
 * Supabase query builder.
 */
import { vi } from "vitest";
import type { ReportingDataset } from "@/lib/reporting/types";
import type { ReportFilterOptions } from "@/components/reporting/report-filters-bar";
import {
  aopFixtures,
  budgetFixtures,
  expenditureFixtures,
  fundingFixtures,
  LGA_KANO,
  FACILITY_A,
  MDA_HEALTH,
  MDA_PHCMB,
  monthlyFixtures,
  revenueFixtures,
} from "@/test/reporting-fixtures";

const PHC_NAME = "Primary Health Care Management Board";

function renamePhc<T extends { mda_id: string; mda_name: string }>(rows: T[]): T[] {
  return rows.map((row) =>
    row.mda_id === MDA_PHCMB ? { ...row, mda_name: PHC_NAME } : row,
  );
}

export function fullDataset(): ReportingDataset {
  return {
    funding: renamePhc(fundingFixtures()),
    expenditure: renamePhc(expenditureFixtures()),
    budgets: renamePhc(budgetFixtures()),
    approvedBudgetLines: [
      {
        id: "abl-1",
        fiscal_year: 2026,
        mda_id: MDA_PHCMB,
        budget_class: "capital",
        programme_code: "04060100000004",
        approved_amount: 300_000,
      },
      {
        id: "abl-2",
        fiscal_year: 2026,
        mda_id: MDA_PHCMB,
        budget_class: "overhead",
        programme_code: "04010110010001",
        approved_amount: 200_000,
      },
    ],
    revenues: renamePhc(revenueFixtures()),
    monthly: renamePhc(monthlyFixtures()),
    aopActivities: aopFixtures(),
    publications: [
      { id: "pub-1", fiscal_year: 2026, quarter: 1, version: 1, published_at: "2026-04-10T00:00:00Z" },
    ],
  };
}

export function emptyDataset(): ReportingDataset {
  return {
    funding: [],
    expenditure: [],
    budgets: [],
    approvedBudgetLines: [],
    revenues: [],
    monthly: [],
    aopActivities: [],
    publications: [],
  };
}

export function filterOptions(): ReportFilterOptions {
  return {
    mdas: [
      { value: MDA_HEALTH, label: "MOH — Ministry of Health" },
      { value: MDA_PHCMB, label: PHC_NAME },
    ],
    programmeAreas: [{ value: "pa-primary", label: "Primary Health" }],
    fundingSources: [{ value: "fs-fed", label: "Federal Allocation" }],
    expenditureCategories: [{ value: "ec-drugs", label: "Drugs & Supplies" }],
    lgas: [{ value: LGA_KANO, label: "Kano Municipal" }],
    facilities: [{ value: FACILITY_A, label: "Facility A", description: LGA_KANO }],
    fiscalYears: [2026, 2025],
  };
}

type Result = { data: unknown; error: unknown };

/**
 * A fake Supabase client. `tables[name]` is either a result or a function of
 * the recorded call chain returning one. Every builder method is chainable
 * and the builder is thenable.
 */
export function makeFakeSupabase(
  tables: Record<string, Result | ((calls: Array<[string, unknown[]]>) => Result)> = {},
) {
  const log: Array<{ table: string; calls: Array<[string, unknown[]]> }> = [];
  const storageUpload = vi.fn().mockResolvedValue({ error: null });
  const storageRemove = vi.fn().mockResolvedValue({ error: null });
  const client = {
    log,
    storageUpload,
    storageRemove,
    from(table: string) {
      const calls: Array<[string, unknown[]]> = [];
      log.push({ table, calls });
      const resolve = () => {
        const entry = tables[table] ?? { data: [], error: null };
        return typeof entry === "function" ? entry(calls) : entry;
      };
      const builder: Record<string, unknown> = {};
      for (const method of [
        "select", "eq", "neq", "in", "order", "limit", "insert", "update",
        "delete", "upsert", "is", "gte", "lte", "match", "maybeSingle", "single",
      ]) {
        builder[method] = (...args: unknown[]) => {
          calls.push([method, args]);
          return builder;
        };
      }
      builder.then = (onFulfilled: (value: Result) => unknown, onRejected?: (e: unknown) => unknown) =>
        Promise.resolve(resolve()).then(onFulfilled, onRejected);
      return builder;
    },
    storage: {
      from: () => ({ upload: storageUpload, remove: storageRemove }),
    },
    auth: {
      getSession: vi.fn().mockResolvedValue({
        data: { session: { access_token: "test-token" } },
      }),
    },
    rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
  };
  return client;
}
