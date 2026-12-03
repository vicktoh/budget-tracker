/**
 * Reports hub (AdminReportsRoute), MDA / Oversight dashboard, the filter bar
 * and period selector, plus the thin route re-exports.
 */
import * as React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyReportFilters, type ReportFilters } from "@/lib/reporting/types";
import {
  adminProfile,
  installDomPolyfills,
  makeProfile,
  mdaSubmitterProfile,
  mdaViewerProfile,
  membership,
  renderWithAuth,
  reviewerProfile,
} from "@/test/helpers/ui";
import { emptyDataset, filterOptions, fullDataset } from "@/test/helpers/reporting-c";
import { MDA_HEALTH } from "@/test/reporting-fixtures";

const state = vi.hoisted(() => ({
  configured: true,
  search: "",
  reporting: null as unknown as {
    dataset: unknown;
    options: unknown;
    loading: boolean;
    error: string | null;
    cachedAt: string | null;
  },
  filters: null as unknown as ReportFilters,
  setFilter: null as unknown as ReturnType<typeof vi.fn>,
  setFilters: null as unknown as ReturnType<typeof vi.fn>,
  clearFilters: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/reports",
  useSearchParams: () => new URLSearchParams(state.search),
}));

vi.mock("@/lib/supabase", () => ({
  get hasSupabaseConfig() {
    return state.configured;
  },
  get supabase() {
    return state.configured ? {} : null;
  },
}));

vi.mock("@/components/reporting/use-reporting-data", () => ({
  useReportScope: () => ({}),
  useReportingData: () => state.reporting,
}));

vi.mock("@/hooks/use-report-filters", () => ({
  useReportFilters: () => ({
    filters: state.filters,
    setFilter: state.setFilter,
    setFilters: state.setFilters,
    clearFilters: state.clearFilters,
    toggleFilter: vi.fn(),
  }),
}));

import { AdminReportsRoute } from "@/routes/admin-reports";
import { MdaDashboardRoute } from "@/routes/dashboard";
import { ReportFiltersBar } from "@/components/reporting/report-filters-bar";
import { PeriodSelector } from "@/components/reporting/period-selector";
import * as adminRoute from "@/routes/admin";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

beforeAll(() => installDomPolyfills());

beforeEach(() => {
  state.configured = true;
  state.search = "";
  state.reporting = {
    dataset: fullDataset(),
    options: filterOptions(),
    loading: false,
    error: null,
    cachedAt: null,
  };
  state.filters = { ...emptyReportFilters(), fiscalYear: 2026, quarter: 1 };
  state.setFilter = vi.fn();
  state.setFilters = vi.fn();
  state.clearFilters = vi.fn();
});

afterEach(() => cleanup());

describe("AdminReportsRoute (reports hub)", () => {
  it("shows the snapshot metrics and one card per report template", () => {
    renderWithAuth(<AdminReportsRoute />);
    expect(screen.getByRole("heading", { name: "Reports" })).toBeInTheDocument();
    const snapshot = screen.getByRole("heading", { name: "What the selected period says" })
      .closest("section")!;
    expect(within(snapshot).getByText("Approved budget")).toBeInTheDocument();
    expect(within(snapshot).getAllByRole("progressbar")).toHaveLength(2);
    expect(screen.getAllByRole("link", { name: /open report/i })).toHaveLength(4);
  });

  it("carries the current query string into each report link", () => {
    state.search = "fy=2026&q=1";
    renderWithAuth(<AdminReportsRoute />);
    for (const link of screen.getAllByRole("link", { name: /open report/i })) {
      expect(link.getAttribute("href")).toMatch(/\?fy=2026&q=1$/);
    }
  });

  it("shows placeholders and a loading note while data loads", () => {
    state.reporting = { ...state.reporting, dataset: null, loading: true };
    renderWithAuth(<AdminReportsRoute />);
    expect(screen.getAllByText("—").length).toBe(4);
    expect(screen.getAllByText("Computing signals…")).toHaveLength(4);
    expect(screen.getByRole("button", { name: "Q2" })).toBeDisabled();
  });

  it("shows the load error", () => {
    state.reporting = { ...state.reporting, error: "network down" };
    renderWithAuth(<AdminReportsRoute />);
    expect(screen.getByText("Could not load reports")).toBeInTheDocument();
    expect(screen.getByText("network down")).toBeInTheDocument();
  });

  it("warns when Supabase is not configured", () => {
    state.configured = false;
    renderWithAuth(<AdminReportsRoute />);
    expect(screen.getByText("Supabase is not configured")).toBeInTheDocument();
  });

  it("writes period, PHC focus and quarter choices to the filters", () => {
    renderWithAuth(<AdminReportsRoute />);
    fireEvent.click(screen.getByRole("button", { name: "PHC only" }));
    expect(state.setFilter).toHaveBeenCalledWith("phc", "yes");
    fireEvent.click(screen.getByRole("button", { name: "Q3" }));
    expect(state.setFilter).toHaveBeenCalledWith("quarter", 3);
  });

  it("is re-exported as the admin reports route", async () => {
    const mod = await import("@/routes/admin-reports");
    expect(mod.AdminReportsRoute).toBe(AdminReportsRoute);
    expect(adminRoute.AdminRoute).toBeTypeOf("function");
  });
});

describe("MdaDashboardRoute", () => {
  it("gives an MDA submitter the MDA dashboard with a New entry button", () => {
    renderWithAuth(<MdaDashboardRoute />, { profile: mdaSubmitterProfile(MDA_HEALTH) });
    expect(screen.getByRole("heading", { name: "MDA Dashboard" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /new entry/i })).toHaveAttribute(
      "href",
      "/funding/new",
    );
    expect(screen.getByText("Funding entries")).toBeInTheDocument();
    expect(screen.getAllByText("Expenditure recorded").length).toBeGreaterThan(0);
    // MDA mode hides the MDA filter.
    expect(screen.queryByLabelText("MDA")).toBeNull();
  });

  it("links an expenditure-only submitter to the expenditure form", () => {
    const profile = makeProfile("mda_user", {
      memberships: [membership(MDA_HEALTH, "expenditure_submitter")],
    });
    renderWithAuth(<MdaDashboardRoute />, { profile });
    expect(screen.getByRole("link", { name: /new entry/i })).toHaveAttribute(
      "href",
      "/expenditure/new",
    );
  });

  it("explains view-only access to MDA Viewers", () => {
    renderWithAuth(<MdaDashboardRoute />, { profile: mdaViewerProfile(MDA_HEALTH) });
    expect(screen.getByText(/View only: your MDA's desk officer enters the data/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /new entry/i })).toBeNull();
  });

  it("gives reviewers the statewide oversight dashboard", () => {
    renderWithAuth(<MdaDashboardRoute />, { profile: reviewerProfile() });
    expect(screen.getByRole("heading", { name: "Oversight Dashboard" })).toBeInTheDocument();
    expect(screen.getByText("MDAs reporting")).toBeInTheDocument();
    expect(screen.getByText("MDA reporting gaps")).toBeInTheDocument();
    expect(screen.getByLabelText("MDA")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /new entry/i })).toBeNull();
  });

  it("renders oversight placeholders while loading and an empty dataset", () => {
    state.reporting = { ...state.reporting, dataset: emptyDataset(), loading: true };
    renderWithAuth(<MdaDashboardRoute />, { profile: reviewerProfile() });
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("shows the load error and handles a missing dataset", () => {
    state.reporting = { dataset: null, options: null, loading: false, error: "boom", cachedAt: null };
    renderWithAuth(<MdaDashboardRoute />, { profile: mdaSubmitterProfile(MDA_HEALTH) });
    expect(screen.getByText("Could not load dashboard")).toBeInTheDocument();
  });

  it("warns when Supabase is not configured (both audiences)", () => {
    state.configured = false;
    renderWithAuth(<MdaDashboardRoute />, { profile: reviewerProfile() });
    expect(screen.getByText(/Monitor statewide reporting coverage/)).toBeInTheDocument();
    cleanup();
    renderWithAuth(<MdaDashboardRoute />, { profile: mdaSubmitterProfile() });
    expect(screen.getByText("Track assigned MDA entries and budget movement.")).toBeInTheDocument();
  });

  it("passes filter changes up through the filter bar", () => {
    renderWithAuth(<MdaDashboardRoute />, { profile: adminProfile() });
    fireEvent.change(screen.getByLabelText("Quarter"), { target: { value: "2" } });
    expect(state.setFilters).toHaveBeenCalledWith(expect.objectContaining({ quarter: 2 }));
  });
});

describe("ReportFiltersBar", () => {
  function renderBar(filters: Partial<ReportFilters> = {}, mode: "admin" | "mda" = "admin") {
    const onChange = vi.fn();
    const onClear = vi.fn();
    render(
      <ReportFiltersBar
        filters={{ ...emptyReportFilters(), ...filters }}
        options={filterOptions()}
        mode={mode}
        onChange={onChange}
        onClear={onClear}
      />,
    );
    return { onChange, onClear };
  }

  function pick(id: string, optionName: RegExp) {
    fireEvent.click(document.getElementById(id)!);
    fireEvent.click(screen.getByRole("option", { name: optionName }));
  }

  it("emits quarter, date and PHC changes", () => {
    const { onChange } = renderBar();
    fireEvent.change(screen.getByLabelText("Quarter"), { target: { value: "3" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ quarter: 3 }));
    fireEvent.change(screen.getByLabelText("Quarter"), { target: { value: "all" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ quarter: null }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-01-01" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ dateFrom: "2026-01-01" }));
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-03-31" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ dateTo: "2026-03-31" }));
    fireEvent.change(screen.getByLabelText("PHC"), { target: { value: "no" } });
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ phc: "no" }));
  });

  it("emits combobox selections, mapping 'all' back to null", () => {
    const { onChange } = renderBar();
    pick("reporting-fy", /FY 2025/);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ fiscalYear: 2025 }));
    pick("reporting-mda", /Ministry of Health/);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ mdaId: MDA_HEALTH }));
    pick("reporting-pa", /^Primary Health$/);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ programmeAreaId: "pa-primary" }));
    pick("reporting-fs", /Federal Allocation/);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ fundingSourceId: "fs-fed" }));
    pick("reporting-ec", /Drugs/);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ expenditureCategoryId: "ec-drugs" }),
    );
    pick("reporting-lga", /Kano Municipal/);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ lgaId: "lga-kano" }));
    pick("reporting-facility", /Facility A/);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ facilityId: "facility-a" }));
  });

  it("maps 'all' selections back to null", () => {
    const { onChange } = renderBar({
      fiscalYear: 2026,
      mdaId: MDA_HEALTH,
      programmeAreaId: "pa-primary",
      fundingSourceId: "fs-fed",
      expenditureCategoryId: "ec-drugs",
      lgaId: "lga-kano",
      facilityId: "facility-a",
    });
    pick("reporting-fy", /All fiscal years/);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ fiscalYear: null }));
    pick("reporting-mda", /All MDAs/);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ mdaId: null }));
    pick("reporting-pa", /All programme areas/);
    pick("reporting-fs", /All funding sources/);
    pick("reporting-ec", /All expenditure categories/);
    pick("reporting-lga", /All LGAs/);
    pick("reporting-facility", /All facilities/);
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ facilityId: null }));
  });

  it("offers Reset filters only when something is filtered", () => {
    const { onClear } = renderBar({ quarter: 2 }, "mda");
    expect(screen.queryByLabelText("MDA")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /reset filters/i }));
    expect(onClear).toHaveBeenCalled();
    cleanup();
    renderBar();
    expect(screen.queryByRole("button", { name: /reset filters/i })).toBeNull();
  });
});

describe("PeriodSelector", () => {
  it("emits fiscal year and LGA selections", () => {
    const onFiscalYearChange = vi.fn();
    const onLgaChange = vi.fn();
    render(
      <PeriodSelector
        fiscalYears={[2026, 2025]}
        fiscalYear={2026}
        quarter={2}
        phc="any"
        lgaId="lga-kano"
        lgaOptions={[{ value: "lga-kano", label: "Kano Municipal" }]}
        loading={false}
        onFiscalYearChange={onFiscalYearChange}
        onQuarterChange={vi.fn()}
        onPhcChange={vi.fn()}
        onLgaChange={onLgaChange}
      />,
    );
    expect(screen.getByRole("button", { name: "Q2" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(document.getElementById("report-period-fy")!);
    fireEvent.click(screen.getByRole("option", { name: /FY 2025/ }));
    expect(onFiscalYearChange).toHaveBeenCalledWith(2025);
    fireEvent.click(document.getElementById("report-period-lga")!);
    fireEvent.click(screen.getByRole("option", { name: /Kano Municipal/ }));
    // Re-selecting the current value clears it (combobox toggles off).
    expect(onLgaChange).toHaveBeenCalled();
  });

  it("hides PHC and LGA controls in compact mode", () => {
    render(
      <PeriodSelector
        fiscalYears={[]}
        fiscalYear={null}
        quarter={null}
        phc="any"
        lgaId={null}
        lgaOptions={[]}
        loading
        compact
        onFiscalYearChange={vi.fn()}
        onQuarterChange={vi.fn()}
        onPhcChange={vi.fn()}
        onLgaChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole("group", { name: "PHC focus" })).toBeNull();
    expect(screen.getByRole("button", { name: "Full year" })).toBeDisabled();
  });
});
