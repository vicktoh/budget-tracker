import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminProfile,
  installDomPolyfills,
  makeUser,
  mdaSubmitterProfile,
  mdaViewerProfile,
  renderWithAuth,
} from "@/test/helpers/ui";

installDomPolyfills();
// Combobox-heavy form flows are slow under coverage on a loaded machine.
vi.setConfig({ testTimeout: 30000 });

const state = vi.hoisted(() => ({
  configured: true,
  client: {} as Record<string, unknown> | null,
  search: new URLSearchParams(),
}));

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  listMdas: vi.fn(),
  listProgrammeAreas: vi.fn(),
  listFundingSources: vi.fn(),
  getFundingEntry: vi.fn(),
  insertFundingEntry: vi.fn(),
  updateFundingEntry: vi.fn(),
  listBirPublications: vi.fn(),
  amendPublishedFundingEntry: vi.fn(),
  correctUnpublishedFundingEntry: vi.fn(),
  getReference: vi.fn(),
  putReference: vi.fn(),
  enqueueOperation: vi.fn(),
  processQueue: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  useSearchParams: () => state.search,
  usePathname: () => "/funding/new",
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));
vi.mock("@/lib/supabase", () => ({
  get hasSupabaseConfig() {
    return state.configured;
  },
  get supabase() {
    return state.client;
  },
}));
vi.mock("@/lib/db/reference-data", () => ({
  listMdas: mocks.listMdas,
  listProgrammeAreas: mocks.listProgrammeAreas,
  listFundingSources: mocks.listFundingSources,
}));
vi.mock("@/lib/db/funding-entries", () => ({
  getFundingEntry: mocks.getFundingEntry,
  insertFundingEntry: mocks.insertFundingEntry,
  updateFundingEntry: mocks.updateFundingEntry,
}));
vi.mock("@/lib/db/bir-publications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/bir-publications")>()),
  listBirPublications: mocks.listBirPublications,
  amendPublishedFundingEntry: mocks.amendPublishedFundingEntry,
  correctUnpublishedFundingEntry: mocks.correctUnpublishedFundingEntry,
}));
vi.mock("@/lib/offline/idb", () => ({
  getReference: mocks.getReference,
  putReference: mocks.putReference,
}));
vi.mock("@/lib/offline/sync-engine", () => ({
  enqueueOperation: mocks.enqueueOperation,
  processQueue: mocks.processQueue,
}));

import { FundingEntryForm } from "@/components/funding/funding-entry-form";
import { FundingEntryPage } from "@/routes/funding-entry-page";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const MDAS = [
  { id: "mda-a", name: "MDA Alpha", abbreviation: "ALP" },
  { id: "mda-b", name: "MDA Beta", abbreviation: null },
];
const PROGRAMMES = [
  { id: "prog-1", name: "Malaria" },
  { id: "prog-other", name: "Other" },
];
const SOURCES = [
  { id: "src-1", name: "BHCPF" },
  { id: "src-other", name: "Other" },
];

function pick(triggerId: string, optionName: string | RegExp) {
  fireEvent.click(document.getElementById(triggerId)!);
  fireEvent.click(screen.getByRole("option", { name: optionName }));
}

function fillValidForm({ mda = "ALP — MDA Alpha" }: { mda?: string } = {}) {
  fireEvent.change(document.getElementById("transaction-date")!, {
    target: { value: "2026-05-02" },
  });
  pick("mda", mda);
  pick("programme-area", "Malaria");
  pick("funding-source", "BHCPF");
  fireEvent.change(document.getElementById("amount")!, { target: { value: "1500" } });
  fireEvent.change(document.getElementById("reference-no")!, {
    target: { value: "REF-1" },
  });
}

function submit(name: RegExp = /submit funding entry/i) {
  fireEvent.click(screen.getByRole("button", { name }));
}

beforeEach(() => {
  state.configured = true;
  state.client = {};
  state.search = new URLSearchParams();
  mocks.listMdas.mockResolvedValue(MDAS);
  mocks.listProgrammeAreas.mockResolvedValue(PROGRAMMES);
  mocks.listFundingSources.mockResolvedValue(SOURCES);
  mocks.listBirPublications.mockResolvedValue([]);
  mocks.getFundingEntry.mockResolvedValue(null);
  mocks.putReference.mockResolvedValue(undefined);
  mocks.getReference.mockResolvedValue(null);
  mocks.enqueueOperation.mockResolvedValue(undefined);
  mocks.processQueue.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FundingEntryForm", () => {
  function renderForm(props: Partial<React.ComponentProps<typeof FundingEntryForm>> = {}) {
    const onSubmit = vi.fn();
    render(
      <FundingEntryForm
        mdas={MDAS}
        programmeAreas={PROGRAMMES}
        fundingSources={SOURCES}
        onSubmit={onSubmit}
        {...props}
      />,
    );
    return onSubmit;
  }

  it("shows validation messages and does not submit an empty form", () => {
    const onSubmit = renderForm({ initial: { transaction_date: "" } });
    expect(screen.getByText("Pick a transaction date.")).toBeInTheDocument();
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Pick the date the funds were received.")).toBeInTheDocument();
    expect(screen.getByText("Select an assigned MDA.")).toBeInTheDocument();
    expect(screen.getByText("Pick the relevant programme area.")).toBeInTheDocument();
    expect(screen.getByText("Pick the funding source.")).toBeInTheDocument();
    expect(screen.getByText("Enter the funding amount in naira.")).toBeInTheDocument();
    expect(screen.getByText("Reference number is required.")).toBeInTheDocument();
  });

  it("re-validates touched fields as the user corrects them", () => {
    renderForm();
    const amount = document.getElementById("amount")!;
    fireEvent.blur(amount);
    fireEvent.change(amount, { target: { value: "-5" } });
    expect(screen.getByText("Amount must be greater than zero.")).toBeInTheDocument();
    fireEvent.change(amount, { target: { value: "5" } });
    expect(screen.queryByText("Amount must be greater than zero.")).toBeNull();
  });

  it("derives the fiscal period and submits validated values", () => {
    const onSubmit = renderForm();
    fillValidForm();
    expect(screen.getByText("FY 2026")).toBeInTheDocument();
    expect(screen.getByText("Q2")).toBeInTheDocument();
    submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      transaction_date: "2026-05-02",
      mda_id: "mda-a",
      programme_area_id: "prog-1",
      funding_source_id: "src-1",
      amount: 1500,
      reference_no: "REF-1",
    });
  });

  it("requires remarks when Other is selected", () => {
    const onSubmit = renderForm();
    fillValidForm();
    pick("funding-source", "Other");
    expect(screen.getByText("Required for Other")).toBeInTheDocument();
    expect(screen.getByText("Other selected.")).toBeInTheDocument();
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      screen.getByText("Add remarks to explain the Other selection before submitting."),
    ).toBeInTheDocument();
    fireEvent.change(document.getElementById("remarks")!, {
      target: { value: "Partner top-up" },
    });
    submit();
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ remarks: "Partner top-up" }));
  });

  it("shows server errors, cancel and the saving state", () => {
    const onCancel = vi.fn();
    const { rerender } = render(
      <FundingEntryForm
        mdas={[]}
        programmeAreas={PROGRAMMES}
        fundingSources={SOURCES}
        serverError="Database offline"
        serverErrors={{ reference_no: "Duplicate reference" }}
        onCancel={onCancel}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("Database offline")).toBeInTheDocument();
    expect(screen.getByText("Duplicate reference")).toBeInTheDocument();
    expect(document.getElementById("mda")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();

    rerender(
      <FundingEntryForm
        mdas={[]}
        programmeAreas={PROGRAMMES}
        fundingSources={SOURCES}
        submitting
        onCancel={onCancel}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();
  });
});

const EXISTING = {
  id: "fnd-1234567890",
  public_id: "FND-77",
  transaction_date: "2026-05-02",
  fiscal_year: 2026,
  quarter: 2,
  mda_id: "mda-a",
  entered_by: "user-1",
  programme_area_id: "prog-1",
  funding_source_id: "src-1",
  amount: 900,
  reference_no: "REF-OLD",
  remarks: null,
};

describe("FundingEntryPage (new)", () => {
  it("loads reference data and records a new entry", async () => {
    mocks.insertFundingEntry.mockResolvedValue({ id: "new-12345678", public_id: "FND-100" });
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    expect(await screen.findByRole("heading", { name: "New funding entry" })).toBeInTheDocument();
    await screen.findByLabelText("Transaction date");
    expect(mocks.putReference).toHaveBeenCalledWith("funding-reference", expect.any(Object));

    fillValidForm();
    submit();
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/funding"));
    expect(mocks.insertFundingEntry).toHaveBeenCalledWith(
      state.client,
      expect.objectContaining({ reference_no: "REF-1", amount: 1500 }),
      "user-1",
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Recorded funding entry FND-100.");
  });

  it("only offers the submitter's assigned MDAs", async () => {
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, {
      profile: mdaSubmitterProfile("mda-b"),
    });
    await screen.findByLabelText("Transaction date");
    fireEvent.click(document.getElementById("mda")!);
    expect(screen.getByRole("option", { name: "MDA Beta" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /MDA Alpha/ })).toBeNull();
  });

  it("explains when an MDA user has no funding access", async () => {
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, { profile: mdaViewerProfile() });
    expect(await screen.findByText("No assigned MDAs yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to entries" }));
    expect(mocks.push).toHaveBeenCalledWith("/funding");
  });

  it("blocks submissions into a published quarter", async () => {
    mocks.listBirPublications.mockResolvedValue([{ fiscal_year: 2026, quarter: 2 }]);
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    fillValidForm();
    submit();
    expect(
      await screen.findByText(/Budget Implementation Report has been published/),
    ).toBeInTheDocument();
    expect(mocks.insertFundingEntry).not.toHaveBeenCalled();
  });

  it("maps a duplicate reference error onto the field", async () => {
    mocks.insertFundingEntry.mockRejectedValue({
      code: "23505",
      message: "duplicate key reference_no",
    });
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    fillValidForm();
    submit();
    expect(
      await screen.findByText(/This reference number is already used/),
    ).toBeInTheDocument();
  });

  it("shows unmapped save errors in the banner", async () => {
    mocks.insertFundingEntry.mockRejectedValue({ code: "XX", message: "weird failure" });
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    fillValidForm();
    submit();
    expect(await screen.findByText("We couldn’t save this entry")).toBeInTheDocument();
  });

  it("queues the entry offline when the network drops mid-submit", async () => {
    mocks.insertFundingEntry.mockRejectedValue(new TypeError("Failed to fetch"));
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    fillValidForm();
    submit();
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/funding"));
    expect(mocks.enqueueOperation).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "funding.create", enteredBy: "user-1" }),
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      "Connection dropped — saved offline. It will sync automatically.",
    );
  });

  it("falls back to cached reference data when offline", async () => {
    mocks.listMdas.mockRejectedValue(new TypeError("Failed to fetch"));
    mocks.getReference.mockResolvedValue({
      data: { mdas: MDAS, programmeAreas: PROGRAMMES, fundingSources: SOURCES },
      cachedAt: "2026-05-01T10:00:00Z",
    });
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    expect(await screen.findByText("Working from cached reference data")).toBeInTheDocument();
  });

  it("shows a load error when nothing is cached", async () => {
    mocks.listMdas.mockRejectedValue(new Error("RLS said no"));
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    expect(await screen.findByText("We couldn’t load the form")).toBeInTheDocument();
    expect(screen.getByText("RLS said no")).toBeInTheDocument();
  });

  it("warns and saves offline when Supabase is not configured", async () => {
    state.configured = false;
    state.client = null;
    renderWithAuth(<FundingEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    expect(await screen.findByText("Supabase is not configured")).toBeInTheDocument();
  });
});

describe("FundingEntryPage (edit)", () => {
  it("lets the original submitter save changes", async () => {
    mocks.getFundingEntry.mockResolvedValue(EXISTING);
    mocks.updateFundingEntry.mockResolvedValue({ id: EXISTING.id, public_id: null });
    renderWithAuth(<FundingEntryPage mode={{ kind: "edit", entryId: EXISTING.id }} />, {
      profile: mdaSubmitterProfile("mda-a"),
      user: makeUser("user-1"),
    });
    expect(await screen.findByRole("heading", { name: "Edit funding entry" })).toBeInTheDocument();
    expect(screen.getByText("FND-77")).toBeInTheDocument();
    expect(screen.getByText("Open quarter")).toBeInTheDocument();
    expect(document.getElementById("reference-no")).toHaveValue("REF-OLD");
    fireEvent.change(document.getElementById("amount")!, { target: { value: "1200" } });
    submit(/save changes/i);
    await waitFor(() => expect(mocks.updateFundingEntry).toHaveBeenCalled());
    expect(mocks.updateFundingEntry.mock.calls[0][1]).toBe(EXISTING.id);
    expect(mocks.updateFundingEntry.mock.calls[0][2]).toMatchObject({ amount: 1200 });
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Updated funding entry fnd-1234.");
  });

  it("shows not-found when the entry is missing", async () => {
    renderWithAuth(<FundingEntryPage mode={{ kind: "edit", entryId: "missing" }} />, {
      profile: adminProfile(),
    });
    expect(await screen.findByText("Entry not found")).toBeInTheDocument();
  });

  it("locks another user's entry for a submitter", async () => {
    mocks.getFundingEntry.mockResolvedValue({ ...EXISTING, entered_by: "someone-else" });
    renderWithAuth(<FundingEntryPage mode={{ kind: "edit", entryId: EXISTING.id }} />, {
      profile: mdaSubmitterProfile("mda-a"),
    });
    expect(await screen.findByText("Locked from editing")).toBeInTheDocument();
    expect(screen.getByText(/Only the original submitter/)).toBeInTheDocument();
  });

  it("locks a published quarter unless the admin opens an amendment", async () => {
    mocks.getFundingEntry.mockResolvedValue(EXISTING);
    mocks.listBirPublications.mockResolvedValue([{ fiscal_year: 2026, quarter: 2 }]);
    renderWithAuth(<FundingEntryPage mode={{ kind: "edit", entryId: EXISTING.id }} />, {
      profile: adminProfile(),
    });
    expect(await screen.findByText("Locked from editing")).toBeInTheDocument();
    expect(screen.getByText("Published quarter")).toBeInTheDocument();
    expect(screen.getByText(/Only an Admin can open an amendment/)).toBeInTheDocument();
  });

  it("requires an amendment reason, then creates a BIR amendment", async () => {
    state.search = new URLSearchParams("amend=1");
    mocks.getFundingEntry.mockResolvedValue(EXISTING);
    mocks.listBirPublications.mockResolvedValue([{ fiscal_year: 2026, quarter: 2 }]);
    mocks.amendPublishedFundingEntry.mockResolvedValue(undefined);
    renderWithAuth(<FundingEntryPage mode={{ kind: "edit", entryId: EXISTING.id }} />, {
      profile: adminProfile(),
    });
    expect(await screen.findByText("Published BIR amendment")).toBeInTheDocument();
    submit(/create bir amendment/i);
    expect(await screen.findByText("An amendment reason is required.")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText(/explain why this correction/i), {
      target: { value: "Wrong amount" },
    });
    submit(/create bir amendment/i);
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/funding"));
    expect(mocks.amendPublishedFundingEntry).toHaveBeenCalledWith(
      state.client,
      EXISTING.id,
      "Wrong amount",
      expect.objectContaining({ reference_no: "REF-OLD" }),
    );
  });

  it("records an admin correction with an audit reason", async () => {
    mocks.getFundingEntry.mockResolvedValue({ ...EXISTING, entered_by: "someone-else" });
    mocks.correctUnpublishedFundingEntry.mockResolvedValue(undefined);
    renderWithAuth(<FundingEntryPage mode={{ kind: "edit", entryId: EXISTING.id }} />, {
      profile: adminProfile(),
    });
    expect(await screen.findByText("Admin correction")).toBeInTheDocument();
    submit(/save with audit reason/i);
    expect(
      await screen.findByText("An audit reason is required for Admin corrections."),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/explain why this correction/i), {
      target: { value: "Typo" },
    });
    submit(/save with audit reason/i);
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith("Corrected funding entry FND-77."),
    );
  });

  it("asks admins to reconnect when a correction fails on the network", async () => {
    mocks.getFundingEntry.mockResolvedValue(EXISTING);
    mocks.correctUnpublishedFundingEntry.mockRejectedValue(new TypeError("Failed to fetch"));
    renderWithAuth(<FundingEntryPage mode={{ kind: "edit", entryId: EXISTING.id }} />, {
      profile: adminProfile(),
    });
    await screen.findByText("Admin correction");
    fireEvent.change(screen.getByPlaceholderText(/explain why this correction/i), {
      target: { value: "Typo" },
    });
    submit(/save with audit reason/i);
    expect(await screen.findByText(/need an internet connection/)).toBeInTheDocument();
  });

  it("maps correction errors", async () => {
    mocks.getFundingEntry.mockResolvedValue(EXISTING);
    mocks.correctUnpublishedFundingEntry.mockRejectedValue({ code: "23514", message: "amount check" });
    renderWithAuth(<FundingEntryPage mode={{ kind: "edit", entryId: EXISTING.id }} />, {
      profile: adminProfile(),
    });
    await screen.findByText("Admin correction");
    fireEvent.change(screen.getByPlaceholderText(/explain why this correction/i), {
      target: { value: "Typo" },
    });
    submit(/save with audit reason/i);
    expect(await screen.findByText("Amount must be greater than zero.")).toBeInTheDocument();
  });
});
