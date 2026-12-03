import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminProfile,
  makeProfile,
  makeUser,
  mdaSubmitterProfile,
  mdaViewerProfile,
  renderWithAuth,
} from "@/test/helpers/ui";

const state = vi.hoisted(() => ({
  configured: true,
  client: {} as Record<string, unknown> | null,
  queue: [] as unknown[],
}));

const mocks = vi.hoisted(() => ({
  listExpenditureEntries: vi.fn(),
  listFundingEntries: vi.fn(),
  listMdas: vi.fn(),
  listBirPublications: vi.fn(),
  insertEntryComment: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  get hasSupabaseConfig() {
    return state.configured;
  },
  get supabase() {
    return state.client;
  },
}));

vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

vi.mock("@/lib/db/expenditure-entries", () => ({
  listExpenditureEntries: mocks.listExpenditureEntries,
}));
vi.mock("@/lib/db/funding-entries", () => ({
  listFundingEntries: mocks.listFundingEntries,
}));
vi.mock("@/lib/db/reference-data", () => ({ listMdas: mocks.listMdas }));
vi.mock("@/lib/db/bir-publications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/bir-publications")>()),
  listBirPublications: mocks.listBirPublications,
}));
vi.mock("@/lib/db/entries", () => ({ insertEntryComment: mocks.insertEntryComment }));
vi.mock("@/lib/offline/data-cache", () => ({
  readThroughCache: async (_key: string, fetcher: () => Promise<unknown>) => ({
    data: await fetcher(),
    fromCache: false,
    cachedAt: null,
  }),
}));
vi.mock("@/lib/offline/use-sync-queue", () => ({
  useSyncQueue: () => ({ operations: state.queue, pending: 0, failed: 0, loaded: true }),
}));

import { ExpenditureEntriesRoute } from "@/routes/expenditure";
import { FundingEntriesRoute } from "@/routes/funding";
import { LedgerEntryFilters } from "@/components/ledger/ledger-entry-filters";
import { LedgerEntryTableFooter } from "@/components/ledger/ledger-entry-table-footer";
import { EntryDetail } from "@/components/entries/entry-detail";
import { ReasonedEditBanner } from "@/components/entries/reasoned-edit-banner";
import { DEFAULT_LEDGER_ENTRY_FILTERS } from "@/lib/ledger/entry-list-filters";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const MDAS = [
  { id: "mda-a", name: "MDA Alpha", abbreviation: "ALP" },
  { id: "mda-b", name: "MDA Beta", abbreviation: null },
];

function expenditureRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "exp-00000001",
    public_id: "EXP-001",
    transaction_date: "2026-05-02",
    fiscal_year: 2026,
    quarter: 2,
    mda_id: "mda-a",
    entered_by: "user-1",
    amount: 1500,
    is_phc: false,
    voucher_ref_no: "PV/001",
    remarks: null,
    mdas: { id: "mda-a", name: "MDA Alpha", abbreviation: "ALP" },
    programme_areas: { id: "p1", name: "Malaria" },
    expenditure_categories: { id: "c1", name: "Drugs" },
    expenditure_items: { id: "i1", name: "ACTs" },
    facilities: null,
    expenditure_funding_allocations: [],
    ...overrides,
  };
}

function fundingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "fnd-00000001",
    public_id: "FND-001",
    transaction_date: "2026-05-02",
    fiscal_year: 2026,
    quarter: 2,
    mda_id: "mda-a",
    entered_by: "user-1",
    amount: 2500,
    reference_no: "REF-9",
    remarks: null,
    mdas: { id: "mda-a", name: "MDA Alpha", abbreviation: "ALP" },
    programme_areas: { id: "p1", name: "Malaria" },
    funding_sources: { id: "s1", name: "State" },
    ...overrides,
  };
}

beforeEach(() => {
  state.configured = true;
  state.client = {};
  state.queue = [];
  mocks.listMdas.mockResolvedValue(MDAS);
  mocks.listBirPublications.mockResolvedValue([]);
  mocks.listExpenditureEntries.mockResolvedValue([]);
  mocks.listFundingEntries.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExpenditureEntriesRoute", () => {
  it("lists entries with editable and locked rows for an admin", async () => {
    mocks.listExpenditureEntries.mockResolvedValue([
      expenditureRow(),
      expenditureRow({
        id: "exp-00000002",
        public_id: null,
        quarter: 1,
        is_phc: true,
        facilities: { id: "f1", name: "Gwale PHC" },
        expenditure_items: null,
        mdas: null,
      }),
    ]);
    mocks.listBirPublications.mockResolvedValue([{ fiscal_year: 2026, quarter: 1 }]);

    renderWithAuth(<ExpenditureEntriesRoute />, { profile: adminProfile() });

    expect(await screen.findByText("EXP-001")).toBeInTheDocument();
    expect(screen.getByText("exp-0000")).toBeInTheDocument();
    expect(screen.getByText("Gwale PHC")).toBeInTheDocument();
    expect(screen.getByText("Locked")).toBeInTheDocument();
    expect(screen.getByText("Open")).toBeInTheDocument();
    expect(screen.getByText("All submitted expenditure entries across the state.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /new expenditure entry/i })).toHaveAttribute(
      "href",
      "/expenditure/new",
    );
    // Open-quarter row is editable by an admin; the locked one links to details.
    expect(screen.getByRole("link", { name: /^edit$/i })).toHaveAttribute(
      "href",
      "/expenditure/exp-00000001/edit",
    );
    expect(screen.getByRole("link", { name: /details/i })).toHaveAttribute(
      "href",
      "/entries/expenditure/exp-00000002",
    );
    expect(screen.getByText("Showing 1–2 of 2 entries")).toBeInTheDocument();
    expect(mocks.listExpenditureEntries).toHaveBeenCalled();
  });

  it("filters by search text and shows the empty state", async () => {
    mocks.listExpenditureEntries.mockResolvedValue([expenditureRow()]);
    renderWithAuth(<ExpenditureEntriesRoute />, { profile: mdaSubmitterProfile() });
    expect(await screen.findByText("EXP-001")).toBeInTheDocument();

    fireEvent.change(
      screen.getByPlaceholderText("Public ID, voucher, remarks, category, facility"),
      { target: { value: "zzz-nothing" } },
    );
    expect(await screen.findByText("No expenditure entries yet")).toBeInTheDocument();
  });

  it("refetches when the quarter filter changes", async () => {
    renderWithAuth(<ExpenditureEntriesRoute />, { profile: adminProfile() });
    await waitFor(() => expect(mocks.listExpenditureEntries).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Q3" }));
    await waitFor(() => expect(mocks.listExpenditureEntries).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "Q3" })).toHaveAttribute("aria-pressed", "true");
  });

  it("paginates more than one page of entries", async () => {
    mocks.listExpenditureEntries.mockResolvedValue(
      Array.from({ length: 25 }, (_, i) =>
        expenditureRow({ id: `exp-${String(i).padStart(8, "0")}`, public_id: `EXP-${i}` }),
      ),
    );
    renderWithAuth(<ExpenditureEntriesRoute />, { profile: adminProfile() });
    expect(await screen.findByText("Showing 1–20 of 25 entries")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    expect(screen.getByText("Showing 21–25 of 25 entries")).toBeInTheDocument();
  });

  it("shows the load error", async () => {
    mocks.listExpenditureEntries.mockRejectedValue(new Error("boom"));
    renderWithAuth(<ExpenditureEntriesRoute />, { profile: adminProfile() });
    expect(await screen.findByText("We couldn’t load expenditure entries")).toBeInTheDocument();
    expect(screen.getByText("boom")).toBeInTheDocument();
  });

  it("falls back to a generic message for non-Error failures", async () => {
    mocks.listExpenditureEntries.mockRejectedValue("nope");
    renderWithAuth(<ExpenditureEntriesRoute />, { profile: adminProfile() });
    expect(await screen.findByText("Failed to load entries.")).toBeInTheDocument();
  });

  it("disables creation and explains when an MDA user has no scope", async () => {
    renderWithAuth(<ExpenditureEntriesRoute />, { profile: mdaViewerProfile() });
    expect(await screen.findByText("No assigned MDAs yet")).toBeInTheDocument();
    expect(
      screen.getByText("Ask an admin to add expenditure-entry access for the MDA you report on."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /new expenditure entry/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(
      screen.getByText("There are no expenditure entries to display for your assigned MDAs."),
    ).toBeInTheDocument();
    expect(mocks.listExpenditureEntries).not.toHaveBeenCalled();
  });

  it("tells unlinked facility users to ask for a facility link", async () => {
    renderWithAuth(<ExpenditureEntriesRoute />, { profile: makeProfile("facility_user") });
    expect(
      await screen.findByText(
        "Ask an admin to link your facility to an MDA before recording expenditure.",
      ),
    ).toBeInTheDocument();
  });

  it("warns when Supabase is not configured", async () => {
    state.configured = false;
    state.client = null;
    renderWithAuth(<ExpenditureEntriesRoute />, { profile: adminProfile() });
    expect(await screen.findByText("Supabase is not configured")).toBeInTheDocument();
  });

  it("shows only details links for another user's entries", async () => {
    mocks.listExpenditureEntries.mockResolvedValue([
      expenditureRow({ entered_by: "someone-else", mda_id: "mda-z" }),
    ]);
    renderWithAuth(<ExpenditureEntriesRoute />, {
      profile: mdaSubmitterProfile(),
      user: makeUser("user-1"),
    });
    expect(await screen.findByText("EXP-001")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^edit$/i })).toBeNull();
    expect(screen.getByRole("link", { name: /details/i })).toBeInTheDocument();
  });

  it("lists queued offline entries waiting to sync", async () => {
    state.queue = [
      {
        id: "op1",
        seq: 2,
        kind: "expenditure_create",
        status: "failed",
        lastError: "Network down",
        label: "PV/9",
        payload: { transaction_date: "2026-05-01", amount: 10 },
      },
    ];
    renderWithAuth(<ExpenditureEntriesRoute />, { profile: adminProfile() });
    expect(await screen.findByText("Waiting to sync")).toBeInTheDocument();
    expect(screen.getByText("Network down")).toBeInTheDocument();
  });
});

describe("FundingEntriesRoute", () => {
  it("lists funding entries", async () => {
    mocks.listFundingEntries.mockResolvedValue([
      fundingRow(),
      fundingRow({ id: "fnd-00000002", public_id: null, quarter: 1, mdas: null, funding_sources: null }),
    ]);
    mocks.listBirPublications.mockResolvedValue([{ fiscal_year: 2026, quarter: 1 }]);
    renderWithAuth(<FundingEntriesRoute />, { profile: adminProfile() });

    expect(await screen.findByText("FND-001")).toBeInTheDocument();
    expect(screen.getAllByText("REF-9").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: /^edit$/i })).toHaveAttribute(
      "href",
      "/funding/fnd-00000001/edit",
    );
    expect(screen.getByRole("link", { name: /details/i })).toHaveAttribute(
      "href",
      "/entries/funding/fnd-00000002",
    );
    expect(screen.getByRole("link", { name: /new funding entry/i })).toHaveAttribute(
      "href",
      "/funding/new",
    );
  });

  it("filters and shows empty state for an MDA user", async () => {
    mocks.listFundingEntries.mockResolvedValue([fundingRow()]);
    renderWithAuth(<FundingEntriesRoute />, { profile: mdaSubmitterProfile() });
    expect(await screen.findByText("FND-001")).toBeInTheDocument();
    fireEvent.change(
      screen.getByPlaceholderText("Public ID, reference, remarks, programme area"),
      { target: { value: "not-there" } },
    );
    expect(await screen.findByText("No funding entries yet")).toBeInTheDocument();
  });

  it("shows errors and the no-scope state", async () => {
    mocks.listFundingEntries.mockRejectedValue(new Error("down"));
    renderWithAuth(<FundingEntriesRoute />, { profile: adminProfile() });
    expect(await screen.findByText("down")).toBeInTheDocument();
    cleanup();

    renderWithAuth(<FundingEntriesRoute />, { profile: mdaViewerProfile() });
    expect(await screen.findByText("No assigned MDAs yet")).toBeInTheDocument();
    expect(
      screen.getByText("Ask an admin to add funding-entry access for the MDA you report on."),
    ).toBeInTheDocument();
  });

  it("paginates funding entries", async () => {
    mocks.listFundingEntries.mockResolvedValue(
      Array.from({ length: 21 }, (_, i) =>
        fundingRow({ id: `fnd-${String(i).padStart(8, "0")}`, public_id: `FND-${i}` }),
      ),
    );
    renderWithAuth(<FundingEntriesRoute />, { profile: adminProfile() });
    expect(await screen.findByText("Showing 1–20 of 21 entries")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    expect(screen.getByText("Showing 21–21 of 21 entries")).toBeInTheDocument();
  });

  it("warns when Supabase is not configured", async () => {
    state.configured = false;
    state.client = null;
    renderWithAuth(<FundingEntriesRoute />, { profile: adminProfile() });
    expect(await screen.findByText("Supabase is not configured")).toBeInTheDocument();
  });
});

describe("LedgerEntryFilters", () => {
  it("emits updated filters for each control", () => {
    const onChange = vi.fn();
    render(
      <LedgerEntryFilters
        filters={DEFAULT_LEDGER_ENTRY_FILTERS}
        mdas={MDAS}
        searchPlaceholder="Search…"
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText("Search…"), { target: { value: "abc" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_LEDGER_ENTRY_FILTERS, search: "abc" });

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "mda-b" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_LEDGER_ENTRY_FILTERS, mdaId: "mda-b" });
    // MDA without abbreviation falls back to its name
    expect(screen.getByRole("option", { name: "MDA Beta" })).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("2026"), { target: { value: "20a25" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_LEDGER_ENTRY_FILTERS, fiscalYear: "2025" });

    const quarters = screen.getByRole("group", { name: "Quarter" });
    fireEvent.click(within(quarters).getByRole("button", { name: "Q4" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_LEDGER_ENTRY_FILTERS, quarter: "4" });
  });
});

describe("LedgerEntryTableFooter", () => {
  it("shows the range and pages", () => {
    const onPageChange = vi.fn();
    render(
      <LedgerEntryTableFooter
        page={1}
        pageCount={2}
        rangeStart={1}
        rangeEnd={20}
        total={30}
        onPageChange={onPageChange}
      />,
    );
    expect(screen.getByText("Showing 1–20 of 30 entries")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /next page/i }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it("handles singular and empty totals", () => {
    const { rerender } = render(
      <LedgerEntryTableFooter page={1} pageCount={1} rangeStart={1} rangeEnd={1} total={1} onPageChange={vi.fn()} />,
    );
    expect(screen.getByText("Showing 1–1 of 1 entry")).toBeInTheDocument();
    rerender(
      <LedgerEntryTableFooter page={1} pageCount={1} rangeStart={0} rangeEnd={0} total={0} onPageChange={vi.fn()} />,
    );
    expect(screen.getByText("No entries")).toBeInTheDocument();
  });
});

describe("EntryDetail", () => {
  const baseProps = {
    entryType: "expenditure_entry" as const,
    entry: {
      id: "entry-123456789",
      publicId: null,
      transactionDate: "2026-05-01",
      fiscalYear: 2026,
      quarter: 2,
      mdaLabel: "ALP",
      amount: 1000,
    },
    sections: [
      { label: "Category", value: "Drugs" },
      { label: "Empty", value: null, full: true },
    ],
    remarks: "Paid in full",
    canAmend: false,
    editHref: "/expenditure/entry-1/edit",
    attachments: [],
    auditEvents: [],
    amendments: [],
    publishedVersion: null,
    loadError: null,
  };

  it("renders empty lists, remarks and the open-quarter badge", () => {
    render(
      <EntryDetail {...baseProps} currentUserId={null} comments={[]} onRefresh={vi.fn()} />,
    );
    expect(screen.getByText("entry-12")).toBeInTheDocument();
    expect(screen.getByText("Open quarter")).toBeInTheDocument();
    expect(screen.getByText("Paid in full")).toBeInTheDocument();
    expect(screen.getByText("No comments yet.")).toBeInTheDocument();
    expect(screen.getByText("No attachments.")).toBeInTheDocument();
    expect(screen.getByText("No audit events available.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /post comment/i })).toBeNull();
  });

  it("renders comments, attachments, audit events, amendments and load warning", () => {
    render(
      <EntryDetail
        {...baseProps}
        publishedVersion={3}
        loadError="Attachments unavailable"
        currentUserId="user-1"
        comments={[
          {
            id: "c1",
            body: "Please attach the voucher",
            author_name: "Ada",
            author_role: "reviewer",
            created_at: "2026-05-02T10:00:00Z",
          } as never,
        ]}
        attachments={[{ id: "a1", file_name: "voucher.pdf" } as never]}
        auditEvents={[
          { id: "e1", event_type: "entry_created", actor: { full_name: "Bello" }, created_at: "2026-05-02T10:00:00Z", reason: "fix" } as never,
          { id: "e2", event_type: "entry_updated", actor: null, created_at: "2026-05-02T10:00:00Z", reason: null } as never,
        ]}
        amendments={[{ id: "am1", reason: "Wrong amount", amended_at: "2026-06-01T00:00:00Z" } as never]}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("Published · v3")).toBeInTheDocument();
    expect(screen.getByText("Attachments unavailable")).toBeInTheDocument();
    expect(screen.getByText("Please attach the voucher")).toBeInTheDocument();
    expect(screen.getByText("voucher.pdf")).toBeInTheDocument();
    expect(screen.getByText("entry created")).toBeInTheDocument();
    expect(screen.getByText(/System/)).toBeInTheDocument();
    expect(screen.getByText("Wrong amount")).toBeInTheDocument();
  });

  it("posts a trimmed comment and refreshes", async () => {
    mocks.insertEntryComment.mockResolvedValue(undefined);
    const onRefresh = vi.fn();
    render(<EntryDetail {...baseProps} currentUserId="user-1" comments={[]} onRefresh={onRefresh} />);
    const button = screen.getByRole("button", { name: /post comment/i });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByPlaceholderText(/add a comment/i), {
      target: { value: "  Looks good  " },
    });
    fireEvent.click(button);
    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    expect(mocks.insertEntryComment).toHaveBeenCalledWith(state.client, {
      entryType: "expenditure_entry",
      entryId: "entry-123456789",
      body: "Looks good",
      authorId: "user-1",
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Comment posted.");
    expect(screen.getByPlaceholderText(/add a comment/i)).toHaveValue("");
  });

  it("surfaces a comment failure", async () => {
    mocks.insertEntryComment.mockRejectedValue(new Error("RLS denied"));
    render(<EntryDetail {...baseProps} currentUserId="user-1" comments={[]} onRefresh={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText(/add a comment/i), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: /post comment/i }));
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith("RLS denied"));
  });
});

describe("ReasonedEditBanner", () => {
  it("labels published amendments and reports reason changes", () => {
    const onReasonChange = vi.fn();
    const { rerender } = render(
      <ReasonedEditBanner published reason="" onReasonChange={onReasonChange} />,
    );
    expect(screen.getByText("Published BIR amendment")).toBeInTheDocument();
    expect(screen.getByText("Amendment reason")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "typo" } });
    expect(onReasonChange).toHaveBeenCalledWith("typo");

    rerender(<ReasonedEditBanner published={false} reason="" onReasonChange={onReasonChange} />);
    expect(screen.getByText("Admin correction")).toBeInTheDocument();
    expect(screen.getByText("Audit reason")).toBeInTheDocument();
  });
});
