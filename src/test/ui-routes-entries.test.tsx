import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EntriesRoute } from "@/routes/entries";
import { EntryDetailRoute } from "@/routes/entry-detail";
import { EntryFoundationRoute } from "@/routes/entry-foundation";
import { SimplePageRoute } from "@/routes/simple-page";
import { ReferenceRequestsRoute } from "@/routes/reference-requests-page";
import {
  adminProfile,
  mdaViewerProfile,
  renderWithAuth,
} from "@/test/helpers/ui";
import { supabaseState } from "@/test/helpers/supabase-e";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

vi.mock("@/lib/supabase", async () => (await import("@/test/helpers/supabase-e")).supabaseModuleMock);
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/entries",
  useSearchParams: () => new URLSearchParams(),
}));

const fundingDb = vi.hoisted(() => ({ listFundingEntries: vi.fn(), getFundingEntry: vi.fn() }));
const expDb = vi.hoisted(() => ({ listExpenditureEntries: vi.fn(), getExpenditureEntry: vi.fn() }));
const birDb = vi.hoisted(() => ({ listBirPublications: vi.fn(), getLatestBirPublication: vi.fn(), listBirAmendments: vi.fn() }));
const entriesDb = vi.hoisted(() => ({
  listEntryComments: vi.fn(),
  listEntryAttachments: vi.fn(),
  listEntryAuditEvents: vi.fn(),
  insertEntryComment: vi.fn(),
}));
const dqDb = vi.hoisted(() => ({ listEntryDataQualityWarnings: vi.fn() }));
vi.mock("@/lib/db/funding-entries", () => fundingDb);
vi.mock("@/lib/db/expenditure-entries", () => expDb);
vi.mock("@/lib/db/bir-publications", () => birDb);
vi.mock("@/lib/db/entries", () => entriesDb);
vi.mock("@/lib/db/data-quality-warnings", () => dqDb);
vi.mock("@/lib/db/reference-requests", () => ({
  insertReferenceRequest: vi.fn(),
  listReferenceRequests: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/db/reference-data", () => ({
  listMdas: vi.fn().mockResolvedValue([]),
  listLgas: vi.fn().mockResolvedValue([]),
  listExpenditureCategories: vi.fn().mockResolvedValue([]),
}));

const fundingRow = {
  id: "f1",
  public_id: "FND-001",
  reference_no: "REF-9",
  transaction_date: "2026-05-01",
  fiscal_year: 2026,
  quarter: 2,
  amount: "1000",
  mda_id: "mda-a",
  mdas: { name: "Ministry of Health", abbreviation: "SMOH" },
  programme_areas: { name: "PHC" },
  funding_sources: { name: "BHCPF" },
  remarks: "Released",
  origin: "import",
};
const expenditureRow = {
  id: "e1234567890",
  public_id: null,
  voucher_ref_no: "PV-77",
  transaction_date: "2026-08-01",
  fiscal_year: 2026,
  quarter: 3,
  amount: "250",
  mda_id: "mda-a",
  mdas: null,
  programme_areas: { name: "PHC" },
  expenditure_categories: { name: "Drugs" },
  expenditure_items: { name: "ORS" },
  payment_methods: { name: "Cash" },
  is_phc: true,
  facilities: null,
  lgas: { name: "Bebeji" },
  expenditure_funding_allocations: [{ amount: "250", funding_sources: { name: "BHCPF" } }],
  remarks: null,
  origin: "bpr",
};

beforeEach(() => {
  vi.clearAllMocks();
  supabaseState.configured = true;
  fundingDb.listFundingEntries.mockResolvedValue([fundingRow]);
  expDb.listExpenditureEntries.mockResolvedValue([expenditureRow]);
  birDb.listBirPublications.mockResolvedValue([{ fiscal_year: 2026, quarter: 2 }]);
  entriesDb.listEntryComments.mockResolvedValue([]);
  entriesDb.listEntryAttachments.mockResolvedValue([]);
  entriesDb.listEntryAuditEvents.mockResolvedValue([]);
  dqDb.listEntryDataQualityWarnings.mockResolvedValue([]);
  birDb.listBirAmendments.mockResolvedValue([]);
  birDb.getLatestBirPublication.mockResolvedValue(null);
});
afterEach(() => cleanup());

describe("static foundation routes", () => {
  it("renders simple page and both entry foundations", () => {
    renderWithAuth(<SimplePageRoute title="Settings" description="Coming soon" />, { profile: null });
    expect(screen.getByText("Settings foundation")).toBeInTheDocument();
    cleanup();
    render(<EntryFoundationRoute type="funding" />);
    expect(screen.getByText("Funding Entry")).toBeInTheDocument();
    expect(screen.getByLabelText("Reference Number")).toHaveAttribute("placeholder", "REF-2026-001");
    cleanup();
    render(<EntryFoundationRoute type="expenditure" />);
    expect(screen.getByText("Expenditure Entry")).toBeInTheDocument();
    expect(screen.getByLabelText("Voucher Reference Number")).toBeInTheDocument();
  });
});

describe("EntriesRoute", () => {
  it("loads statewide entries for admins with totals and locks", async () => {
    renderWithAuth(<EntriesRoute />, { profile: adminProfile() });
    expect(await screen.findByText("FND-001")).toBeInTheDocument();
    expect(fundingDb.listFundingEntries).toHaveBeenCalledWith(expect.anything(), { mdaIds: undefined, fiscalYear: undefined, quarter: undefined, limit: 250 });
    expect(screen.getByText("Imported")).toBeInTheDocument();
    expect(screen.getByText("Locked")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Details/ })).toHaveAttribute("href", "/entries/funding/f1");
    expect(screen.getByText("Funding (1)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /Expenditure/ }));
    expect(screen.getByText("e1234567")).toBeInTheDocument();
    expect(screen.getByText("From BPR")).toBeInTheDocument();
    expect(screen.getByText("Open")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("ID, reference, MDA…"), { target: { value: "zzz-no-match" } });
    expect(screen.getByText("No entries match these filters.")).toBeInTheDocument();
  });

  it("scopes MDA viewers and refetches when year/quarter change", async () => {
    renderWithAuth(<EntriesRoute />, { profile: mdaViewerProfile("mda-a") });
    await screen.findByText("FND-001");
    expect(fundingDb.listFundingEntries).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mdaIds: ["mda-a"] }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "2026" } });
    fireEvent.click(screen.getByRole("button", { name: "Q3" }));
    await waitFor(() =>
      expect(expDb.listExpenditureEntries).toHaveBeenLastCalledWith(expect.anything(), { mdaIds: ["mda-a"], fiscalYear: 2026, quarter: 3, limit: 250 }),
    );
    expect(birDb.listBirPublications).toHaveBeenLastCalledWith(expect.anything(), 2026);
  });

  it("shows load errors and the unconfigured warning", async () => {
    fundingDb.listFundingEntries.mockRejectedValue({ message: "permission denied" });
    renderWithAuth(<EntriesRoute />);
    expect(await screen.findByText("permission denied")).toBeInTheDocument();
    cleanup();
    fundingDb.listFundingEntries.mockRejectedValue({});
    renderWithAuth(<EntriesRoute />);
    expect(await screen.findByText("Could not load the entry register.")).toBeInTheDocument();
    cleanup();
    supabaseState.configured = false;
    renderWithAuth(<EntriesRoute />);
    expect(screen.getByText("Supabase is not configured")).toBeInTheDocument();
  });
});

describe("EntryDetailRoute", () => {
  it("renders a funding entry with sections and warnings", async () => {
    fundingDb.getFundingEntry.mockResolvedValue(fundingRow);
    dqDb.listEntryDataQualityWarnings.mockResolvedValue([{ message: "Amount looks high" }]);
    birDb.getLatestBirPublication.mockResolvedValue({ version: 2 });
    renderWithAuth(<EntryDetailRoute mode={{ kind: "funding", entryId: "f1" }} />);
    expect(await screen.findByText("Amount looks high")).toBeInTheDocument();
    expect(screen.getByText("BHCPF")).toBeInTheDocument();
    expect(screen.getByText("REF-9")).toBeInTheDocument();
    expect(screen.getByText(/Imported from a spreadsheet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /amend published/i })).toHaveAttribute("href", "/funding/f1/edit?amend=1");
    expect(entriesDb.listEntryComments).toHaveBeenCalledWith(expect.anything(), "funding_entry", "f1");
  });

  it("renders an expenditure entry and flags sidecar failures", async () => {
    expDb.getExpenditureEntry.mockResolvedValue(expenditureRow);
    entriesDb.listEntryComments.mockRejectedValue(new Error("x"));
    renderWithAuth(<EntryDetailRoute mode={{ kind: "expenditure", entryId: "e1" }} />, { profile: mdaViewerProfile() });
    expect(await screen.findByText("Some related details could not load.")).toBeInTheDocument();
    expect(screen.getByText("Facility · Bebeji")).toBeInTheDocument();
    expect(screen.getByText(/BHCPF · /)).toBeInTheDocument();
    expect(screen.getByText(/official Budget Performance Report/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /amend published/i })).toBeNull();
  });

  it("shows not-found and generic errors, and non-PHC labelling", async () => {
    fundingDb.getFundingEntry.mockResolvedValue(null);
    renderWithAuth(<EntryDetailRoute mode={{ kind: "funding", entryId: "nope" }} />);
    expect(await screen.findByText("Entry not found or not visible in your scope.")).toBeInTheDocument();
    cleanup();
    expDb.getExpenditureEntry.mockRejectedValue("bad");
    renderWithAuth(<EntryDetailRoute mode={{ kind: "expenditure", entryId: "e1" }} />);
    expect(await screen.findByText("Could not load entry.")).toBeInTheDocument();
    cleanup();
    expDb.getExpenditureEntry.mockResolvedValue({ ...expenditureRow, is_phc: false, expenditure_funding_allocations: [], origin: null });
    renderWithAuth(<EntryDetailRoute mode={{ kind: "expenditure", entryId: "e1" }} />);
    expect(await screen.findByText("Non-PHC")).toBeInTheDocument();
    expect(screen.getByText("Entered through the entry form")).toBeInTheDocument();
    cleanup();
    supabaseState.configured = false;
    renderWithAuth(<EntryDetailRoute mode={{ kind: "funding", entryId: "f1" }} />);
    expect(screen.getByText("Supabase is not configured")).toBeInTheDocument();
  });
});

describe("ReferenceRequestsRoute", () => {
  it("renders form and own requests once the profile has loaded", async () => {
    renderWithAuth(<ReferenceRequestsRoute />, { profile: mdaViewerProfile() });
    expect(screen.getByText("Request a reference value", { selector: "h1, h2, div" })).toBeInTheDocument();
    expect(screen.getByText("Your requests")).toBeInTheDocument();
    expect(await screen.findByText("No requests here")).toBeInTheDocument();
  });

  it("shows loading and unconfigured states", () => {
    renderWithAuth(<ReferenceRequestsRoute />, { profile: null, loading: true });
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    cleanup();
    supabaseState.configured = false;
    renderWithAuth(<ReferenceRequestsRoute />);
    expect(screen.getByText("Supabase is not configured")).toBeInTheDocument();
  });
});
