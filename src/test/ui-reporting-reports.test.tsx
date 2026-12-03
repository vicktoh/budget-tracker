/**
 * Report previews: the shared scaffold (data loading, period selector, PDF
 * download), and the BIR, Audit, CSO and MBP document bodies.
 */
import * as React from "react";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyReportFilters, type ReportFilters } from "@/lib/reporting/types";
import {
  adminProfile,
  installDomPolyfills,
  mdaSubmitterProfile,
  renderWithAuth,
} from "@/test/helpers/ui";
import {
  emptyDataset,
  filterOptions,
  fullDataset,
  makeFakeSupabase,
} from "@/test/helpers/reporting-c";

const state = vi.hoisted(() => ({
  configured: true,
  client: null as unknown,
  reporting: null as unknown as {
    dataset: unknown;
    options: unknown;
    loading: boolean;
    error: string | null;
    cachedAt: string | null;
  },
  filters: null as unknown as ReportFilters,
  setFilter: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/admin/reports",
  useSearchParams: () => new URLSearchParams("fy=2026"),
}));

vi.mock("next/image", () => ({
  default: (props: Record<string, unknown>) => {
    const { src, alt } = props as { src: unknown; alt: string };
    return <img alt={alt} src={typeof src === "string" ? src : ""} />;
  },
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/supabase", () => ({
  get hasSupabaseConfig() {
    return state.configured;
  },
  get supabase() {
    return state.configured ? state.client : null;
  },
  createClient: () => state.client,
}));

vi.mock("@/components/reporting/use-reporting-data", () => ({
  useReportScope: () => ({}),
  useReportingData: () => state.reporting,
}));

vi.mock("@/hooks/use-report-filters", () => ({
  useReportFilters: () => ({
    filters: state.filters,
    setFilter: state.setFilter,
    setFilters: vi.fn(),
    clearFilters: vi.fn(),
    toggleFilter: vi.fn(),
  }),
}));

vi.mock("@/lib/db/bir-publications", () => ({
  getLatestBirPublication: vi.fn(),
  publishBirQuarter: vi.fn(),
}));

vi.mock("@/lib/db/report-publishers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/report-publishers")>();
  return { ...actual, loadReportPublishers: vi.fn() };
});

vi.mock("@/lib/db/report-narratives", () => ({
  loadReportNarratives: vi.fn(),
  upsertReportNarrative: vi.fn(),
}));

vi.mock("@/lib/reporting/export-pdf", () => ({
  exportElementToPdf: vi.fn(),
  exportElementToPdfBlob: vi.fn(),
}));

vi.mock("@/lib/reporting/export-audit-pdf", () => ({
  exportAuditPdf: vi.fn(),
}));

vi.mock("@/lib/reporting/export-csv", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/reporting/export-csv")>();
  return { ...actual, downloadCsv: vi.fn() };
});

import { toast } from "sonner";
import { getLatestBirPublication, publishBirQuarter } from "@/lib/db/bir-publications";
import { DEFAULT_PUBLISHER, loadReportPublishers } from "@/lib/db/report-publishers";
import { loadReportNarratives, upsertReportNarrative } from "@/lib/db/report-narratives";
import { exportElementToPdf, exportElementToPdfBlob } from "@/lib/reporting/export-pdf";
import { exportAuditPdf } from "@/lib/reporting/export-audit-pdf";
import { downloadCsv } from "@/lib/reporting/export-csv";
import { BirReportRoute } from "@/routes/admin-report-bir";
import { AuditReportRoute } from "@/routes/admin-report-audit";
import { CsoReportRoute } from "@/routes/admin-report-cso";
import { MbpReportRoute } from "@/routes/admin-report-mbp";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

beforeAll(() => installDomPolyfills());

beforeEach(() => {
  vi.clearAllMocks();
  state.configured = true;
  state.client = makeFakeSupabase();
  state.reporting = {
    dataset: fullDataset(),
    options: filterOptions(),
    loading: false,
    error: null,
    cachedAt: null,
  };
  state.filters = { ...emptyReportFilters(), fiscalYear: 2026, quarter: 1 };
  state.setFilter = vi.fn();
  vi.mocked(getLatestBirPublication).mockResolvedValue(null);
  vi.mocked(publishBirQuarter).mockResolvedValue(undefined as never);
  vi.mocked(loadReportPublishers).mockResolvedValue([]);
  vi.mocked(loadReportNarratives).mockResolvedValue({});
  vi.mocked(upsertReportNarrative).mockResolvedValue(undefined as never);
  vi.mocked(exportElementToPdf).mockResolvedValue(undefined as never);
  vi.mocked(exportElementToPdfBlob).mockResolvedValue(new Blob(["pdf"]));
  vi.mocked(exportAuditPdf).mockResolvedValue(undefined as never);
});

afterEach(() => cleanup());

describe("ReportPreviewScaffold (via MBP report)", () => {
  it("warns when Supabase is not configured", () => {
    state.configured = false;
    renderWithAuth(<MbpReportRoute />);
    expect(screen.getByText("Supabase is not configured")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /download pdf/i })).toBeNull();
  });

  it("renders toolbar, back link and period label", () => {
    renderWithAuth(<MbpReportRoute />);
    expect(screen.getByRole("link", { name: /all reports/i })).toHaveAttribute(
      "href",
      "/admin/reports",
    );
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /download pdf/i })).toBeEnabled();
  });

  it("forwards quarter and fiscal-year changes to the URL filters", () => {
    renderWithAuth(<MbpReportRoute />);
    fireEvent.click(screen.getByRole("button", { name: "Q2" }));
    expect(state.setFilter).toHaveBeenCalledWith("quarter", 2);
    fireEvent.click(screen.getByRole("button", { name: "Q1" }));
    expect(state.setFilter).toHaveBeenCalledWith("quarter", null);
    fireEvent.click(screen.getByRole("button", { name: "Full year" }));
    expect(state.setFilter).toHaveBeenLastCalledWith("quarter", null);
  });

  it("shows the load error and disables download while there is no dataset", () => {
    state.reporting = {
      dataset: null,
      options: filterOptions(),
      loading: false,
      error: "RLS said no",
      cachedAt: null,
    };
    renderWithAuth(<MbpReportRoute />);
    expect(screen.getByText("Could not load report")).toBeInTheDocument();
    expect(screen.getByText("RLS said no")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /download pdf/i })).toBeDisabled();
  });

  it("exports the captured document to a period-named PDF", async () => {
    renderWithAuth(<MbpReportRoute />);
    fireEvent.click(screen.getByRole("button", { name: /download pdf/i }));
    await waitFor(() => expect(exportElementToPdf).toHaveBeenCalled());
    const [element, filename] = vi.mocked(exportElementToPdf).mock.calls[0];
    expect(element).toBeInstanceOf(HTMLElement);
    expect(filename).toMatch(/^mbp-health-.*\.pdf$/);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /download pdf/i })).toBeEnabled(),
    );
  });

  it("toasts when the PDF export fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(exportElementToPdf).mockRejectedValueOnce(new Error("canvas"));
    renderWithAuth(<MbpReportRoute />);
    fireEvent.click(screen.getByRole("button", { name: /download pdf/i }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Could not generate the PDF. Please try again."),
    );
  });
});

describe("MbpReportRoute body", () => {
  it("renders MDA performance from the dataset", () => {
    renderWithAuth(<MbpReportRoute />);
    expect(screen.getAllByText(/Ministry of Health/).length).toBeGreaterThan(0);
  });

  it("renders an empty dataset without crashing", () => {
    state.reporting = { ...state.reporting, dataset: emptyDataset() };
    renderWithAuth(<MbpReportRoute />);
    expect(screen.getByRole("button", { name: /download pdf/i })).toBeEnabled();
  });

  it("renders the full-year view", () => {
    state.filters = { ...emptyReportFilters(), fiscalYear: 2026, quarter: null };
    renderWithAuth(<MbpReportRoute />);
    expect(screen.getByRole("button", { name: "Full year" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
});

describe("BirReportRoute", () => {
  it("renders the numbered BIR sections with fixture data", () => {
    renderWithAuth(<BirReportRoute />, { profile: adminProfile() });
    expect(screen.getByText("Budget Implementation Summary")).toBeInTheDocument();
    expect(
      screen.getByText("Table 1: Budget Implementation Summary by Economic Classification"),
    ).toBeInTheDocument();
    expect(screen.getByText("Expenditure by Administrative Classification")).toBeInTheDocument();
    expect(screen.getAllByText(/Primary Health Care Management Board/).length).toBeGreaterThan(0);
  });

  it("renders with an empty dataset (no PHCMB, no ledger data)", () => {
    state.reporting = { ...state.reporting, dataset: emptyDataset() };
    renderWithAuth(<BirReportRoute />, { profile: adminProfile() });
    expect(screen.getByText("Budget Implementation Summary")).toBeInTheDocument();
  });

  it("lets an admin publish the selected quarter after confirming", async () => {
    vi.mocked(getLatestBirPublication)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: "p1",
        version: 1,
        published_at: "2026-04-10T10:00:00Z",
        published_by: "abcdef1234567890",
        publisher: { full_name: "Ada Admin" },
      } as never);
    renderWithAuth(<BirReportRoute />, { profile: adminProfile() });
    const publish = await screen.findByRole("button", { name: "Publish Q1 BIR" });
    fireEvent.click(publish);
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(/Publish Q1 FY 2026 Budget Implementation Report/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Publish and lock quarter" }));
    await waitFor(() => expect(publishBirQuarter).toHaveBeenCalledWith(state.client, 2026, 1));
    expect(await screen.findByText(/Published v1 · Ada Admin/)).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith("Q1 FY 2026 BIR published.");
  });

  it("toasts the error when publishing fails", async () => {
    vi.mocked(publishBirQuarter).mockRejectedValueOnce(new Error("Quarter already locked"));
    renderWithAuth(<BirReportRoute />, { profile: adminProfile() });
    fireEvent.click(await screen.findByRole("button", { name: "Publish Q1 BIR" }));
    fireEvent.click(screen.getByRole("button", { name: "Publish and lock quarter" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Quarter already locked"));
  });

  it("asks for an exact quarter when the full year is selected", () => {
    state.filters = { ...emptyReportFilters(), fiscalYear: 2026, quarter: null };
    renderWithAuth(<BirReportRoute />, { profile: adminProfile() });
    expect(screen.getByRole("button", { name: "Select quarter to publish" })).toBeDisabled();
  });

  it("hides the publish control from non-admins", async () => {
    renderWithAuth(<BirReportRoute />, { profile: mdaSubmitterProfile() });
    await act(async () => undefined);
    expect(screen.queryByRole("button", { name: /publish q1 bir/i })).toBeNull();
  });

  it("shows the published badge (falling back to the publisher id) to everyone", async () => {
    vi.mocked(getLatestBirPublication).mockResolvedValue({
      id: "p1",
      version: 2,
      published_at: "2026-04-10T10:00:00Z",
      published_by: "abcdef1234567890",
      publisher: null,
    } as never);
    renderWithAuth(<BirReportRoute />, { profile: mdaSubmitterProfile() });
    expect(await screen.findByText(/Published v2 · abcdef12/)).toBeInTheDocument();
  });
});

describe("AuditReportRoute", () => {
  it("renders the audit header, snapshot and registers", () => {
    renderWithAuth(<AuditReportRoute />);
    expect(
      screen.getAllByText(/Audit Report & Registers — Health Sector/).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Section A.1 — Expenditure register")).toBeInTheDocument();
    expect(screen.getAllByText("EL-2026-0001").length).toBeGreaterThan(0);
    // The scaffold's own download is hidden; the audit body supplies its own.
    expect(screen.getAllByRole("button", { name: /download pdf/i })).toHaveLength(1);
  });

  it("downloads each register as CSV", () => {
    renderWithAuth(<AuditReportRoute />);
    for (const name of ["Expenditure CSV", "Funding CSV", "Exceptions CSV", "Reconciliation CSV"]) {
      fireEvent.click(screen.getByRole("button", { name }));
    }
    const filenames = vi.mocked(downloadCsv).mock.calls.map((call) => call[0]);
    expect(filenames).toEqual([
      expect.stringMatching(/^expenditure-register-/),
      expect.stringMatching(/^funding-register-/),
      expect.stringMatching(/^exceptions-/),
      expect.stringMatching(/^reconciliation-/),
    ]);
    expect(vi.mocked(downloadCsv).mock.calls[0][1]).toContain("EL-2026-0001");
  });

  it("builds the vector PDF with four sections", async () => {
    renderWithAuth(<AuditReportRoute />);
    fireEvent.click(screen.getByRole("button", { name: /download pdf/i }));
    await waitFor(() => expect(exportAuditPdf).toHaveBeenCalled());
    const [sections, filename, meta] = vi.mocked(exportAuditPdf).mock.calls[0];
    expect(sections.map((section) => section.title)).toEqual([
      "Section A.1 — Expenditure register",
      "Section A.2 — Funding register",
      "Section B — Exceptions",
      "Section C — Funding reconciliation",
    ]);
    expect(filename).toMatch(/^audit-health-.*\.pdf$/);
    expect(meta.summary).toHaveLength(4);
  });

  it("toasts when the audit PDF fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(exportAuditPdf).mockRejectedValueOnce(new Error("boom"));
    renderWithAuth(<AuditReportRoute />);
    fireEvent.click(screen.getByRole("button", { name: /download pdf/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
  });

  it("renders an empty period with clear controls", () => {
    state.reporting = { ...state.reporting, dataset: emptyDataset() };
    renderWithAuth(<AuditReportRoute />);
    expect(screen.getByText("Controls clear")).toBeInTheDocument();
  });
});

describe("CsoReportRoute", () => {
  it("renders the brief with findings and the default publisher", async () => {
    renderWithAuth(<CsoReportRoute />, { profile: mdaSubmitterProfile() });
    await act(async () => undefined);
    expect(screen.getByText(/Findings —/)).toBeInTheDocument();
    expect(screen.getAllByText(new RegExp(DEFAULT_PUBLISHER.name)).length).toBeGreaterThan(0);
    // Non-admins get no publish-to-public control.
    expect(screen.queryByRole("button", { name: /publish to public site/i })).toBeNull();
  });

  it("switches publisher when more than one is loaded", async () => {
    vi.mocked(loadReportPublishers).mockResolvedValue([
      DEFAULT_PUBLISHER,
      { ...DEFAULT_PUBLISHER, slug: "watch", name: "Budget Watch Kano", voicePreset: "watchdog" },
    ]);
    renderWithAuth(<CsoReportRoute />);
    const watch = await screen.findByRole("button", { name: /Budget Watch Kano/ });
    fireEvent.click(watch);
    expect(screen.getAllByText(/Budget Watch Kano/).length).toBeGreaterThan(1);
  });

  it("edits, reverts and saves a narrative section", async () => {
    renderWithAuth(<CsoReportRoute />);
    fireEvent.click(screen.getByRole("button", { name: /edit narrative/i }));
    expect(screen.getByRole("button", { name: /editing/i })).toBeInTheDocument();
    await waitFor(() => expect(loadReportNarratives).toHaveBeenCalledWith(state.client, "cso", 2026, 1));
    const editor = screen.getByText(/Edit narrative —/).closest("aside")!;
    const textareas = within(editor).getAllByRole("textbox");
    expect(textareas.length).toBeGreaterThan(2);
    const saveButtons = within(editor).getAllByRole("button", { name: "Save" });
    expect(saveButtons[0]).toBeDisabled();

    fireEvent.change(textareas[0], { target: { value: "First draft" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Revert" }));
    expect(within(editor).queryByRole("button", { name: "Revert" })).toBeNull();

    fireEvent.change(textareas[0], { target: { value: "Our own words." } });
    fireEvent.click(within(editor).getAllByRole("button", { name: "Save" })[0]);
    await waitFor(() =>
      expect(upsertReportNarrative).toHaveBeenCalledWith(
        state.client,
        expect.objectContaining({ template: "cso", fiscalYear: 2026, quarter: 1, body: "Our own words." }),
      ),
    );
    expect(toast.success).toHaveBeenCalledWith("Narrative saved");
    expect(await within(editor).findByText("Edited")).toBeInTheDocument();
    // The saved body flows into the document.
    expect(screen.getAllByText("Our own words.").length).toBeGreaterThan(1);
  });

  it("toasts when saving a narrative fails and uses saved overrides", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(loadReportNarratives).mockResolvedValue({
      watchlist: { sectionKey: "watchlist", body: "Saved watchlist text", editedBy: null, updatedAt: "" },
    } as never);
    vi.mocked(upsertReportNarrative).mockRejectedValueOnce(new Error("nope"));
    renderWithAuth(<CsoReportRoute />);
    fireEvent.click(screen.getByRole("button", { name: /edit narrative/i }));
    const editor = (await screen.findByText(/Edit narrative —/)).closest("aside")!;
    const textareas = within(editor).getAllByRole("textbox");
    fireEvent.change(textareas[0], { target: { value: "x" } });
    fireEvent.click(within(editor).getAllByRole("button", { name: "Save" })[0]);
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Could not save the narrative. Please try again."),
    );
  });

  it("logs when narratives fail to load", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(loadReportNarratives).mockRejectedValue(new Error("offline"));
    vi.mocked(loadReportPublishers).mockRejectedValue(new Error("offline"));
    renderWithAuth(<CsoReportRoute />);
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith("Failed to load narratives", expect.any(Error)),
    );
    expect(spy).toHaveBeenCalledWith("Failed to load publishers", expect.any(Error));
  });

  it("renders an empty dataset", () => {
    state.reporting = { ...state.reporting, dataset: emptyDataset() };
    renderWithAuth(<CsoReportRoute />);
    expect(screen.getByText(/Findings —/)).toBeInTheDocument();
  });
});

describe("report variants", () => {
  function withPriorYearAndExceptions() {
    const dataset = fullDataset();
    const [firstSpend] = dataset.expenditure;
    dataset.expenditure.push(
      { ...firstSpend, id: "e-unlinked", public_id: "EL-2026-0999", aop_activity_id: null, amount: 999_000 },
      { ...firstSpend, id: "e-prior", public_id: "EL-2025-0001", fiscal_year: 2025, transaction_date: "2025-02-01" },
    );
    dataset.budgets.push(
      ...dataset.budgets.map((row) => ({ ...row, fiscal_year: 2025, total_budget_amount: row.total_budget_amount / 2 })),
    );
    dataset.funding.push({ ...dataset.funding[0], id: "f-prior", fiscal_year: 2025, transaction_date: "2025-01-05" });
    return dataset;
  }

  it("CSO compares against the prior fiscal year when one exists", () => {
    state.reporting = { ...state.reporting, dataset: withPriorYearAndExceptions() };
    renderWithAuth(<CsoReportRoute />);
    expect(screen.getByText("Year over year")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Prior year" })).toBeInTheDocument();
  });

  it("Audit flags expenditure that lacks AOP linkage", () => {
    state.reporting = { ...state.reporting, dataset: withPriorYearAndExceptions() };
    renderWithAuth(<AuditReportRoute />);
    expect(screen.getByText("Action required")).toBeInTheDocument();
    expect(screen.getByText(/additional entries need AOP linkage/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Exceptions CSV" }));
    expect(vi.mocked(downloadCsv).mock.calls[0][1]).toContain("EL-2026-0999");
  });

  it("BIR exposes the PHC focus and LGA controls", () => {
    renderWithAuth(<BirReportRoute />);
    fireEvent.click(screen.getByRole("button", { name: "Non-PHC" }));
    expect(state.setFilter).toHaveBeenCalledWith("phc", "no");
    fireEvent.click(document.getElementById("report-period-lga")!);
    fireEvent.click(screen.getByRole("option", { name: /Kano Municipal/ }));
    expect(state.setFilter).toHaveBeenCalledWith("lgaId", "lga-kano");
    fireEvent.click(document.getElementById("report-period-fy")!);
    fireEvent.click(screen.getByRole("option", { name: /FY 2025/ }));
    expect(state.setFilter).toHaveBeenCalledWith("fiscalYear", 2025);
  });
});
