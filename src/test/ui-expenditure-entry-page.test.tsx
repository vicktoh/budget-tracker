import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminProfile,
  installDomPolyfills,
  makeProfile,
  makeUser,
  mdaSubmitterProfile,
  mdaViewerProfile,
  renderWithAuth,
} from "@/test/helpers/ui";
import {
  EXP_AOP,
  EXP_BUDGET_LINES,
  EXP_CATEGORIES,
  EXP_FACILITIES,
  EXP_ITEMS,
  EXP_LGAS,
  EXP_MDAS,
  EXP_PAYMENT_METHODS,
  EXP_PROGRAMMES,
} from "@/test/helpers/expenditure-fixtures-a";

installDomPolyfills();
// Combobox-heavy form flows are slow under coverage on a loaded machine.
vi.setConfig({ testTimeout: 30000 });

const SOURCES = [
  { id: "src-state", name: "Kano State Govt Budget Release", slug: "kano-state-govt-budget-release" },
  { id: "src-donor", name: "Donor", slug: "donor" },
  { id: "src-unspec", name: "Unspecified", slug: "unspecified" },
];

const state = vi.hoisted(() => ({
  configured: true,
  client: null as Record<string, unknown> | null,
  search: new URLSearchParams(),
  aopRows: [] as unknown[],
}));

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  ref: {
    listMdas: vi.fn(),
    listProgrammeAreas: vi.fn(),
    listExpenditureCategories: vi.fn(),
    listExpenditureItems: vi.fn(),
    listPaymentMethods: vi.fn(),
    listFundingSources: vi.fn(),
    listLgas: vi.fn(),
    listFacilities: vi.fn(),
  },
  getExpenditureEntry: vi.fn(),
  insertExpenditureEntry: vi.fn(),
  updateExpenditureEntry: vi.fn(),
  getApprovedBudgetLineBalance: vi.fn(),
  listApprovedBudgetLines: vi.fn(),
  listBirPublications: vi.fn(),
  amend: vi.fn(),
  correct: vi.fn(),
  getReference: vi.fn(),
  putReference: vi.fn(),
  enqueueOperation: vi.fn(),
  processQueue: vi.fn(),
  from: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn() }),
  useSearchParams: () => state.search,
  usePathname: () => "/expenditure/new",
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
vi.mock("@/lib/db/reference-data", () => mocks.ref);
vi.mock("@/lib/db/expenditure-entries", () => ({
  getExpenditureEntry: mocks.getExpenditureEntry,
  insertExpenditureEntry: mocks.insertExpenditureEntry,
  updateExpenditureEntry: mocks.updateExpenditureEntry,
  getApprovedBudgetLineBalance: mocks.getApprovedBudgetLineBalance,
}));
vi.mock("@/lib/db/planning", () => ({
  listApprovedBudgetLines: mocks.listApprovedBudgetLines,
}));
vi.mock("@/lib/db/bir-publications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/bir-publications")>()),
  listBirPublications: mocks.listBirPublications,
  amendPublishedExpenditureEntry: mocks.amend,
  correctUnpublishedExpenditureEntry: mocks.correct,
}));
vi.mock("@/lib/offline/idb", () => ({
  getReference: mocks.getReference,
  putReference: mocks.putReference,
}));
vi.mock("@/lib/offline/sync-engine", () => ({
  enqueueOperation: mocks.enqueueOperation,
  processQueue: mocks.processQueue,
}));

import { ExpenditureEntryPage } from "@/routes/expenditure-entry-page";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

function aopQuery() {
  const chain: Record<string, unknown> = {};
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.in = () => chain;
  chain.order = () => Promise.resolve({ data: state.aopRows, error: null });
  return chain;
}

const EXISTING = {
  id: "exp-1234567890",
  public_id: "EXP-55",
  transaction_date: "2026-05-02",
  fiscal_year: 2026,
  quarter: 2,
  mda_id: "mda-a",
  entered_by: "user-1",
  programme_area_id: "prog-1",
  expenditure_category_id: "cat-drugs",
  expenditure_item_id: null,
  approved_budget_line_id: null,
  aop_activity_id: null,
  is_phc: false,
  lga_id: null,
  facility_id: null,
  amount: 400,
  expenditure_funding_allocations: [{ funding_source_id: "src-donor", amount: 400 }],
  voucher_ref_no: "PV-OLD",
  payment_method_id: "pay-bank",
  remarks: null,
};

function pick(triggerId: string, option: string | RegExp) {
  fireEvent.click(document.getElementById(triggerId)!);
  fireEvent.click(screen.getByRole("option", { name: option }));
}

function setValue(id: string, value: string) {
  fireEvent.change(document.getElementById(id)!, { target: { value } });
}

function fillValid() {
  setValue("transaction-date", "2026-05-02");
  pick("mda", "ALP — MDA Alpha");
  setValue("amount", "600");
  setValue("voucher-ref-no", "PV-1");
  pick("payment-method", "Bank transfer");
  pick("programme-area", "Malaria");
  pick("expenditure-category", "Drugs");
  fireEvent.click(screen.getByRole("button", { name: /select funding source/i }));
  fireEvent.click(screen.getByRole("option", { name: "Donor" }));
}

function submit(name: RegExp = /submit expenditure entry/i) {
  fireEvent.click(screen.getByRole("button", { name }));
}

beforeEach(() => {
  state.configured = true;
  state.client = { from: mocks.from };
  state.search = new URLSearchParams();
  state.aopRows = EXP_AOP;
  mocks.from.mockImplementation(() => aopQuery());
  mocks.ref.listMdas.mockResolvedValue(EXP_MDAS);
  mocks.ref.listProgrammeAreas.mockResolvedValue(EXP_PROGRAMMES);
  mocks.ref.listExpenditureCategories.mockResolvedValue(EXP_CATEGORIES);
  mocks.ref.listExpenditureItems.mockResolvedValue(EXP_ITEMS);
  mocks.ref.listPaymentMethods.mockResolvedValue(EXP_PAYMENT_METHODS);
  mocks.ref.listFundingSources.mockResolvedValue(SOURCES);
  mocks.ref.listLgas.mockResolvedValue(EXP_LGAS);
  mocks.ref.listFacilities.mockResolvedValue(EXP_FACILITIES);
  mocks.listApprovedBudgetLines.mockResolvedValue(EXP_BUDGET_LINES);
  mocks.listBirPublications.mockResolvedValue([]);
  mocks.getExpenditureEntry.mockResolvedValue(null);
  mocks.getApprovedBudgetLineBalance.mockResolvedValue({ approved_amount: 1000, spent_amount: 0 });
  mocks.putReference.mockResolvedValue(undefined);
  mocks.getReference.mockResolvedValue(null);
  mocks.enqueueOperation.mockResolvedValue(undefined);
  mocks.processQueue.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ExpenditureEntryPage (new)", () => {
  it("records a new entry and returns to the list", async () => {
    mocks.insertExpenditureEntry.mockResolvedValue({ id: "new-12345678", public_id: null });
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    expect(
      await screen.findByRole("heading", { name: "New expenditure entry" }),
    ).toBeInTheDocument();
    await screen.findByLabelText("Transaction date");
    expect(mocks.from).toHaveBeenCalledWith("aop_activities");
    expect(mocks.putReference).toHaveBeenCalledWith(
      "expenditure-reference",
      expect.objectContaining({
        unspecifiedFundingSourceId: "src-unspec",
        stateBudgetFundingSourceId: "src-state",
      }),
    );

    fillValid();
    submit();
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/expenditure"));
    expect(mocks.insertExpenditureEntry).toHaveBeenCalledWith(
      state.client,
      expect.objectContaining({ voucher_ref_no: "PV-1", amount: 600 }),
      "user-1",
    );
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Recorded expenditure entry new-1234.");
  });

  it("loads the state-budget line balance through the page callback", async () => {
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    setValue("transaction-date", "2026-05-02");
    pick("mda", "ALP — MDA Alpha");
    fireEvent.click(screen.getByRole("button", { name: /select funding source/i }));
    fireEvent.click(screen.getByRole("option", { name: "Kano State Govt Budget Release" }));
    pick("approved-budget-line", "Build Gwale PHC");
    await waitFor(() =>
      expect(mocks.getApprovedBudgetLineBalance).toHaveBeenCalledWith(state.client, "line-1", null),
    );
  });

  it("still loads the form when approved budget lines are unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.listApprovedBudgetLines.mockRejectedValue(new Error("relation missing"));
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    expect(await screen.findByLabelText("Transaction date")).toBeInTheDocument();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("restricts MDAs for a submitter and explains missing access for viewers", async () => {
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, {
      profile: mdaSubmitterProfile("mda-b"),
    });
    await screen.findByLabelText("Transaction date");
    fireEvent.click(document.getElementById("mda")!);
    expect(screen.getByRole("option", { name: "MDA Beta" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /MDA Alpha/ })).toBeNull();
    cleanup();
    mocks.from.mockClear();

    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, {
      profile: mdaViewerProfile(),
    });
    expect(await screen.findByText("No assigned MDAs yet")).toBeInTheDocument();
    // Viewers have no submit grants so no AOP lookup happens.
    expect(mocks.from).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Back to entries" }));
    expect(mocks.push).toHaveBeenCalledWith("/expenditure");
  });

  it("asks unassigned facility users to get a facility", async () => {
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, {
      profile: makeProfile("facility_user"),
    });
    expect(await screen.findByText("No facilities assigned yet")).toBeInTheDocument();
  });

  it("locks a facility user to their facility and MDA", async () => {
    const profile = makeProfile("facility_user", {
      facilityAssignments: [
        {
          id: "fa-1",
          facility_id: "fac-2",
          mda_id: "mda-a",
          facilities: { id: "fac-2", name: "Nassarawa PHC", lga_id: "lga-2", facility_type: "PHC" },
          mdas: { id: "mda-a", name: "MDA Alpha", abbreviation: "ALP" },
        },
      ],
    });
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile });
    expect(
      await screen.findByText("PHC expenditure — locked on for facility users."),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Nassarawa PHC").length).toBeGreaterThan(0);
    expect(screen.getByText("Nassarawa")).toBeInTheDocument();
  });

  it("blocks new entries in a published quarter", async () => {
    mocks.listBirPublications.mockResolvedValue([{ fiscal_year: 2026, quarter: 2 }]);
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    fillValid();
    submit();
    expect(
      await screen.findByText(/Budget Implementation Report has been published, so new submissions/),
    ).toBeInTheDocument();
    expect(mocks.insertExpenditureEntry).not.toHaveBeenCalled();
  });

  it("maps a duplicate voucher error to the field", async () => {
    mocks.insertExpenditureEntry.mockRejectedValue({
      code: "23505",
      message: "duplicate voucher_ref_no",
    });
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    fillValid();
    submit();
    expect(
      await screen.findByText(/This voucher reference is already used/),
    ).toBeInTheDocument();
  });

  it("shows other save errors in the banner", async () => {
    mocks.insertExpenditureEntry.mockRejectedValue({ code: "P0001", message: "mystery" });
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    fillValid();
    submit();
    expect(await screen.findByText("We couldn’t save this entry")).toBeInTheDocument();
  });

  it("queues offline on a network failure", async () => {
    mocks.insertExpenditureEntry.mockRejectedValue(new TypeError("Failed to fetch"));
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    fillValid();
    submit();
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/expenditure"));
    expect(mocks.enqueueOperation).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "expenditure.create", enteredBy: "user-1" }),
    );
  });

  it("surfaces the mapped error when offline queueing also fails", async () => {
    mocks.insertExpenditureEntry.mockRejectedValue(new TypeError("Failed to fetch"));
    mocks.enqueueOperation.mockRejectedValue(new Error("idb broken"));
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    await screen.findByLabelText("Transaction date");
    fillValid();
    submit();
    expect(await screen.findByText("We couldn’t save this entry")).toBeInTheDocument();
    expect(mocks.push).not.toHaveBeenCalled();
  });

  it("uses cached reference data when the live load fails", async () => {
    mocks.ref.listMdas.mockRejectedValue(new TypeError("Failed to fetch"));
    mocks.getReference.mockResolvedValue({
      cachedAt: "2026-05-01T09:00:00Z",
      data: {
        mdas: EXP_MDAS,
        programmeAreas: EXP_PROGRAMMES,
        expenditureCategories: EXP_CATEGORIES,
        expenditureItems: EXP_ITEMS,
        paymentMethods: EXP_PAYMENT_METHODS,
        fundingSources: SOURCES,
        unspecifiedFundingSourceId: "src-unspec",
        stateBudgetFundingSourceId: "src-state",
        approvedBudgetLines: [],
        lgas: EXP_LGAS,
        facilities: EXP_FACILITIES,
        aopActivities: [],
      },
    });
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    expect(await screen.findByText("Working from cached reference data")).toBeInTheDocument();
  });

  it("shows a load error with nothing cached", async () => {
    mocks.ref.listLgas.mockRejectedValue("bad");
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    expect(await screen.findByText("Failed to load form data.")).toBeInTheDocument();
  });

  it("warns when Supabase is not configured", async () => {
    state.configured = false;
    state.client = null;
    renderWithAuth(<ExpenditureEntryPage mode={{ kind: "new" }} />, { profile: adminProfile() });
    expect(await screen.findByText("Supabase is not configured")).toBeInTheDocument();
  });
});

describe("ExpenditureEntryPage (edit)", () => {
  const edit = { kind: "edit" as const, entryId: EXISTING.id };

  it("prefills and saves a submitter's own entry", async () => {
    mocks.getExpenditureEntry.mockResolvedValue(EXISTING);
    mocks.updateExpenditureEntry.mockResolvedValue({ id: EXISTING.id, public_id: "EXP-55" });
    renderWithAuth(<ExpenditureEntryPage mode={edit} />, {
      profile: mdaSubmitterProfile("mda-a"),
      user: makeUser("user-1"),
    });
    expect(
      await screen.findByRole("heading", { name: "Edit expenditure entry" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Open quarter")).toBeInTheDocument();
    expect(document.getElementById("voucher-ref-no")).toHaveValue("PV-OLD");
    setValue("amount", "450");
    submit(/save changes/i);
    await waitFor(() => expect(mocks.updateExpenditureEntry).toHaveBeenCalled());
    expect(mocks.updateExpenditureEntry.mock.calls[0][2]).toMatchObject({
      amount: 450,
      funding_allocations: [{ funding_source_id: "src-donor", amount: 450 }],
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Updated expenditure entry EXP-55.");
  });

  it("shows not-found and locked states", async () => {
    renderWithAuth(<ExpenditureEntryPage mode={edit} />, { profile: adminProfile() });
    expect(await screen.findByText("Entry not found")).toBeInTheDocument();
    cleanup();

    mocks.getExpenditureEntry.mockResolvedValue({ ...EXISTING, entered_by: "other" });
    renderWithAuth(<ExpenditureEntryPage mode={edit} />, {
      profile: mdaSubmitterProfile("mda-a"),
    });
    expect(await screen.findByText("Locked from editing")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to entries" }));
    expect(mocks.push).toHaveBeenCalledWith("/expenditure");
  });

  it("locks a published quarter without amend=1", async () => {
    mocks.getExpenditureEntry.mockResolvedValue(EXISTING);
    mocks.listBirPublications.mockResolvedValue([{ fiscal_year: 2026, quarter: 2 }]);
    renderWithAuth(<ExpenditureEntryPage mode={edit} />, { profile: adminProfile() });
    expect(await screen.findByText(/Only an Admin can open an amendment/)).toBeInTheDocument();
    expect(screen.getByText("Published quarter")).toBeInTheDocument();
  });

  it("creates a BIR amendment with a reason", async () => {
    state.search = new URLSearchParams("amend=1");
    mocks.getExpenditureEntry.mockResolvedValue(EXISTING);
    mocks.listBirPublications.mockResolvedValue([{ fiscal_year: 2026, quarter: 2 }]);
    mocks.amend.mockResolvedValue(undefined);
    renderWithAuth(<ExpenditureEntryPage mode={edit} />, { profile: adminProfile() });
    await screen.findByText("Published BIR amendment");
    submit(/create bir amendment/i);
    expect(await screen.findByText("An amendment reason is required.")).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/explain why this correction/i), {
      target: { value: "Wrong voucher" },
    });
    submit(/create bir amendment/i);
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith(
        "Amended expenditure entry and created the next BIR version.",
      ),
    );
    expect(mocks.amend).toHaveBeenCalledWith(
      state.client,
      EXISTING.id,
      "Wrong voucher",
      expect.objectContaining({ voucher_ref_no: "PV-OLD" }),
    );
  });

  it("records an admin correction and handles failures", async () => {
    mocks.getExpenditureEntry.mockResolvedValue({ ...EXISTING, public_id: null });
    mocks.correct
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce({ code: "23514", message: "amount" })
      .mockResolvedValueOnce(undefined);
    renderWithAuth(<ExpenditureEntryPage mode={edit} />, { profile: adminProfile() });
    await screen.findByText("Admin correction");
    submit(/save with audit reason/i);
    expect(
      await screen.findByText("An audit reason is required for Admin corrections."),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText(/explain why this correction/i), {
      target: { value: "Fix" },
    });
    submit(/save with audit reason/i);
    expect(await screen.findByText(/need an internet connection/)).toBeInTheDocument();
    submit(/save with audit reason/i);
    expect(await screen.findByText("Amount must be greater than zero.")).toBeInTheDocument();
    submit(/save with audit reason/i);
    await waitFor(() =>
      expect(mocks.toastSuccess).toHaveBeenCalledWith("Corrected expenditure entry exp-1234."),
    );
  });
});
