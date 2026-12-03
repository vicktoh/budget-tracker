/**
 * useReportScope / useReportingData: scope by role, dataset + option loading,
 * offline-cache normalisation and error messages.
 */
import * as React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/components/auth/auth-provider";
import type { AppProfile } from "@/lib/auth-types";
import {
  adminProfile,

  makeUser,
  mdaSubmitterProfile,
  reviewerProfile,
} from "@/test/helpers/ui";
import { fullDataset } from "@/test/helpers/reporting-c";

vi.mock("@/lib/supabase", () => ({ hasSupabaseConfig: true, supabase: null }));

vi.mock("@/lib/db/reference-data", () => ({
  listMdas: vi.fn(),
  listProgrammeAreas: vi.fn(),
  listFundingSources: vi.fn(),
  listExpenditureCategories: vi.fn(),
  listLgas: vi.fn(),
  listFacilities: vi.fn(),
}));

vi.mock("@/lib/reporting/queries", () => ({ loadReportingDataset: vi.fn() }));

vi.mock("@/lib/offline/data-cache", () => ({ readThroughCache: vi.fn() }));

import {
  listExpenditureCategories,
  listFacilities,
  listFundingSources,
  listLgas,
  listMdas,
  listProgrammeAreas,
} from "@/lib/db/reference-data";
import { loadReportingDataset } from "@/lib/reporting/queries";
import { readThroughCache } from "@/lib/offline/data-cache";
import { useReportingData, useReportScope } from "@/components/reporting/use-reporting-data";
import type { TypedSupabaseClient } from "@/lib/supabase/client";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const client = {} as TypedSupabaseClient;

function wrapperFor(profile: AppProfile | null) {
  return ({ children }: { children: React.ReactNode }) => (
    <AuthProvider initialState={{ user: profile ? makeUser() : null, profile, loading: false }}>
      {children}
    </AuthProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readThroughCache).mockImplementation(async (_key, fetcher) => ({
    data: await fetcher(),
    fromCache: false,
    cachedAt: null,
  }));
  vi.mocked(loadReportingDataset).mockResolvedValue(fullDataset());
  vi.mocked(listMdas).mockResolvedValue([
    { id: "mda-a", name: "Ministry of Health", abbreviation: "MOH" },
    { id: "mda-b", name: "Hospitals Board", abbreviation: null },
  ] as never);
  vi.mocked(listProgrammeAreas).mockResolvedValue([{ id: "pa", name: "Primary" }] as never);
  vi.mocked(listFundingSources).mockResolvedValue([{ id: "fs", name: "Federal" }] as never);
  vi.mocked(listExpenditureCategories).mockResolvedValue([{ id: "ec", name: "Drugs" }] as never);
  vi.mocked(listLgas).mockResolvedValue([{ id: "lga", name: "Kano" }] as never);
  vi.mocked(listFacilities).mockResolvedValue([
    { id: "fac", name: "PHC Gwale", lga_id: "lga" },
  ] as never);
});

afterEach(() => cleanup());

describe("useReportScope", () => {
  it("is statewide for admins and reviewers", () => {
    expect(renderHook(() => useReportScope(), { wrapper: wrapperFor(adminProfile()) }).result.current).toEqual({});
    expect(renderHook(() => useReportScope(), { wrapper: wrapperFor(reviewerProfile()) }).result.current).toEqual({});
  });

  it("is limited to the user's MDAs otherwise, and empty when signed out", () => {
    expect(
      renderHook(() => useReportScope(), { wrapper: wrapperFor(mdaSubmitterProfile("mda-a")) }).result.current,
    ).toEqual({ mdaIds: ["mda-a"] });
    expect(renderHook(() => useReportScope(), { wrapper: wrapperFor(null) }).result.current).toEqual({
      mdaIds: [],
    });
  });
});

describe("useReportingData", () => {
  it("returns empty options and no loading without a client", () => {
    const { result } = renderHook(() => useReportingData(null, {}));
    expect(result.current.loading).toBe(false);
    expect(result.current.options?.mdas).toEqual([]);
    expect(readThroughCache).not.toHaveBeenCalled();
  });

  it("loads the statewide dataset and builds labelled filter options", async () => {
    const { result } = renderHook(() => useReportingData(client, {}));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(readThroughCache).toHaveBeenCalledWith("reporting:all", expect.any(Function));
    expect(loadReportingDataset).toHaveBeenCalledWith(client, {});
    expect(result.current.options?.mdas).toEqual([
      { value: "mda-a", label: "MOH — Ministry of Health" },
      { value: "mda-b", label: "Hospitals Board" },
    ]);
    expect(result.current.options?.facilities).toEqual([
      { value: "fac", label: "PHC Gwale", description: "lga" },
    ]);
    expect(result.current.options?.fiscalYears).toEqual([2026, 2025, 2024]);
    expect(result.current.dataset?.funding.length).toBeGreaterThan(0);
    expect(result.current.cachedAt).toBeNull();
  });

  it("scopes the cache key and MDA options to the user's MDAs", async () => {
    const { result } = renderHook(() => useReportingData(client, { mdaIds: ["mda-b", "mda-a"] }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(readThroughCache).toHaveBeenCalledWith("reporting:mda-a,mda-b", expect.any(Function));
    expect(loadReportingDataset).toHaveBeenCalledWith(client, { mdaIds: ["mda-a", "mda-b"] });
    const scoped = renderHook(() => useReportingData(client, { mdaIds: ["mda-a"] }));
    await waitFor(() => expect(scoped.result.current.loading).toBe(false));
    expect(scoped.result.current.options?.mdas.map((m) => m.value)).toEqual(["mda-a"]);
  });

  it("returns an empty dataset without fetching when the scope has no MDAs", async () => {
    const { result } = renderHook(() => useReportingData(client, { mdaIds: [] }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(readThroughCache).not.toHaveBeenCalled();
    expect(result.current.dataset?.funding).toEqual([]);
  });

  it("normalises an old cached snapshot and reports when it was cached", async () => {
    const legacy = { ...fullDataset() } as Record<string, unknown>;
    delete legacy.revenues;
    delete legacy.monthly;
    delete legacy.publications;
    delete legacy.approvedBudgetLines;
    vi.mocked(readThroughCache).mockResolvedValue({
      data: { dataset: legacy, options: { mdas: [], fiscalYears: [2026] } },
      fromCache: true,
      cachedAt: "2026-11-30T08:00:00Z",
    } as never);
    const { result } = renderHook(() => useReportingData(client, {}));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.cachedAt).toBe("2026-11-30T08:00:00Z");
    expect(result.current.dataset?.revenues).toEqual([]);
    expect(result.current.dataset?.monthly).toEqual([]);
    expect(result.current.dataset?.publications).toEqual([]);
    expect(result.current.dataset?.approvedBudgetLines).toEqual([]);
  });

  it("falls back to the current year when the dataset has no rows", async () => {
    vi.mocked(loadReportingDataset).mockResolvedValue({
      funding: [], expenditure: [], budgets: [], approvedBudgetLines: [],
      revenues: [], monthly: [], aopActivities: [], publications: [],
    });
    const { result } = renderHook(() => useReportingData(client, {}));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.options?.fiscalYears).toEqual([new Date().getUTCFullYear()]);
  });

  it.each([
    [new Error("permission denied"), "permission denied"],
    [{ message: "PostgREST said no" }, "PostgREST said no"],
    [{ message: "" }, "Could not load reporting data"],
    ["weird", "Could not load reporting data"],
  ])("surfaces load errors (%o)", async (error, message) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(readThroughCache).mockRejectedValue(error);
    const { result } = renderHook(() => useReportingData(client, {}));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBe(message);
    expect(result.current.dataset).toBeNull();
  });

  it("refetches when the browser reconnects", async () => {
    const { result } = renderHook(() => useReportingData(client, {}));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(readThroughCache).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(readThroughCache).toHaveBeenCalledTimes(2));
  });

  it("ignores a result that resolves after unmount", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    vi.mocked(readThroughCache).mockReturnValue(new Promise((r) => { resolve = r; }) as never);
    const { result, unmount } = renderHook(() => useReportingData(client, {}));
    unmount();
    resolve({ data: { dataset: fullDataset(), options: {} }, fromCache: false, cachedAt: null });
    await Promise.resolve();
    expect(result.current.loading).toBe(true);
  });
});

