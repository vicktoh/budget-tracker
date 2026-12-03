import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExpenditureEntryForm } from "@/components/expenditure/expenditure-entry-form";
import { installDomPolyfills } from "@/test/helpers/ui";
import {
  EXP_AOP,
  EXP_BUDGET_LINES,
  EXP_CATEGORIES,
  EXP_FACILITIES,
  EXP_FUNDING_SOURCES,
  EXP_ITEMS,
  EXP_LGAS,
  EXP_MDAS,
  EXP_PAYMENT_METHODS,
  EXP_PROGRAMMES,
} from "@/test/helpers/expenditure-fixtures-a";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

installDomPolyfills();
// Combobox-heavy form flows are slow under coverage on a loaded machine.
vi.setConfig({ testTimeout: 30000 });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

type Props = React.ComponentProps<typeof ExpenditureEntryForm>;

function renderForm(props: Partial<Props> = {}) {
  const onSubmit = vi.fn();
  const utils = render(
    <ExpenditureEntryForm
      mdas={EXP_MDAS}
      programmeAreas={EXP_PROGRAMMES}
      expenditureCategories={EXP_CATEGORIES}
      expenditureItems={EXP_ITEMS}
      paymentMethods={EXP_PAYMENT_METHODS}
      fundingSources={EXP_FUNDING_SOURCES}
      unspecifiedFundingSourceId="src-unspec"
      lgas={EXP_LGAS}
      facilities={EXP_FACILITIES}
      aopActivities={EXP_AOP}
      approvedBudgetLines={EXP_BUDGET_LINES}
      stateBudgetFundingSourceId="src-state"
      onSubmit={onSubmit}
      {...props}
    />,
  );
  return { onSubmit, ...utils };
}

function pick(triggerId: string, option: string | RegExp) {
  fireEvent.click(document.getElementById(triggerId)!);
  fireEvent.click(screen.getByRole("option", { name: option }));
}

function pickFundingSource(rowIndex: number, option: string | RegExp) {
  const triggers = screen.getAllByText(/select funding source|kano state govt|^donor$/i, {
    selector: "button, button *",
  });
  const button = triggers[rowIndex]!.closest("button")!;
  fireEvent.click(button);
  fireEvent.click(screen.getByRole("option", { name: option }));
}

function setValue(id: string, value: string) {
  fireEvent.change(document.getElementById(id)!, { target: { value } });
}

function fillBasics() {
  setValue("transaction-date", "2026-05-02");
  pick("mda", "ALP — MDA Alpha");
  setValue("amount", "600");
  setValue("voucher-ref-no", "PV-1");
  pick("payment-method", "Bank transfer");
  pick("programme-area", "Malaria");
}

function submit(name: RegExp = /submit expenditure entry/i) {
  fireEvent.click(screen.getByRole("button", { name }));
}

describe("ExpenditureEntryForm validation", () => {
  it("lists every required-field message on an empty submit", () => {
    const { onSubmit } = renderForm({ initial: { transaction_date: "" } });
    expect(screen.getByText("Pick a transaction date.")).toBeInTheDocument();
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    for (const message of [
      "Pick the date the expenditure was paid.",
      "Select an assigned MDA.",
      "Pick the relevant programme area.",
      "Pick the expenditure category.",
      "Select the payment method used.",
      "Enter the expenditure amount in naira.",
      "Voucher reference number is required.",
      "Select a funding source.",
    ]) {
      expect(screen.getByText(message)).toBeInTheDocument();
    }
  });

  it("re-validates touched fields while editing", () => {
    renderForm();
    fireEvent.blur(document.getElementById("amount")!);
    setValue("amount", "0");
    expect(screen.getByText("Amount must be greater than zero.")).toBeInTheDocument();
    setValue("amount", "10");
    expect(screen.queryByText("Amount must be greater than zero.")).toBeNull();
  });
});

describe("ExpenditureEntryForm submit", () => {
  it("submits a single-source, non-state entry with item and AOP activity", () => {
    const { onSubmit } = renderForm();
    fillBasics();
    expect(screen.getByText("FY 2026")).toBeInTheDocument();

    // Item is disabled until a category is chosen.
    expect(document.getElementById("expenditure-item")).toBeDisabled();
    pick("expenditure-category", "Drugs");
    fireEvent.click(document.getElementById("expenditure-item")!);
    expect(screen.queryByRole("option", { name: "Building" })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "ACTs" }));

    // AOP list is narrowed to MDA Alpha + FY 2026.
    fireEvent.click(document.getElementById("aop-activity")!);
    expect(screen.queryByRole("option", { name: /AOP-02/ })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "AOP-01 — Bed nets" }));

    pickFundingSource(0, "Donor");
    // The unspecified source is never offered.
    expect(screen.getByText("Fully allocated")).toBeInTheDocument();

    submit();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const [values, attachment] = onSubmit.mock.calls[0]!;
    expect(values).toMatchObject({
      mda_id: "mda-a",
      programme_area_id: "prog-1",
      expenditure_category_id: "cat-drugs",
      expenditure_item_id: "item-acts",
      aop_activity_id: "aop-1",
      payment_method_id: "pay-bank",
      amount: 600,
      voucher_ref_no: "PV-1",
      is_phc: false,
      funding_allocations: [{ funding_source_id: "src-donor", amount: 600 }],
    });
    expect(attachment).toBeUndefined();
  });

  it("clears an expenditure item that doesn't match a newly chosen category", () => {
    renderForm();
    pick("expenditure-category", "Drugs");
    pick("expenditure-item", "ACTs");
    expect(document.getElementById("expenditure-item")).toHaveTextContent("ACTs");
    pick("expenditure-category", "Capital expenditure");
    expect(document.getElementById("expenditure-item")).toHaveTextContent(
      "Select expenditure item",
    );
  });

  it("splits across funding sources and enforces the total", () => {
    const { onSubmit } = renderForm();
    fillBasics();
    pick("expenditure-category", "Drugs");
    pickFundingSource(0, "Donor");
    fireEvent.click(screen.getByRole("button", { name: /add funding source/i }));

    const amounts = screen.getAllByPlaceholderText("0.00").filter((el) => el.id !== "amount");
    expect(amounts).toHaveLength(2);
    fireEvent.change(amounts[0]!, { target: { value: "100" } });
    expect(screen.getByText("₦500.00 remaining to allocate")).toBeInTheDocument();

    pickFundingSource(1, "Kano State Govt Budget Release");
    fireEvent.change(amounts[1]!, { target: { value: "600" } });
    expect(screen.getByText("₦100.00 over-allocated")).toBeInTheDocument();

    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      screen.getByText("Funding allocations must sum exactly to the expenditure amount."),
    ).toBeInTheDocument();

    // Removing the second row puts the single remaining row back in sync.
    fireEvent.click(screen.getAllByRole("button", { name: /remove/i })[1]!);
    expect(screen.getByText("Fully allocated")).toBeInTheDocument();
  });

  it("shows allocation row errors", () => {
    renderForm();
    fillBasics();
    fireEvent.click(screen.getByRole("button", { name: /add funding source/i }));
    const amounts = screen.getAllByPlaceholderText("0.00").filter((el) => el.id !== "amount");
    fireEvent.change(amounts[1]!, { target: { value: "-1" } });
    expect(screen.getAllByText("Select a funding source.").length).toBeGreaterThan(0);
    expect(screen.getByText("Allocation amount must be greater than zero.")).toBeInTheDocument();
  });

  it("requires remarks for Other payment methods", () => {
    const { onSubmit } = renderForm();
    fillBasics();
    pick("expenditure-category", "Drugs");
    pickFundingSource(0, "Donor");
    pick("payment-method", "Other");
    expect(screen.getByText("Other selected.")).toBeInTheDocument();
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      screen.getByText("Add remarks to explain the Other selection before submitting."),
    ).toBeInTheDocument();
    setValue("remarks", "Petty cash");
    submit();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ remarks: "Petty cash" }),
      undefined,
    );
  });
});

describe("ExpenditureEntryForm state budget lines", () => {
  it("switches to the budget-line picker and auto-fills the category", async () => {
    const evaluateBudgetLineBalance = vi
      .fn()
      .mockResolvedValue({ approved_amount: 1000, spent_amount: 700 });
    const { onSubmit } = renderForm({ evaluateBudgetLineBalance });
    fillBasics();
    pick("expenditure-category", "Drugs");
    pick("expenditure-item", "ACTs");
    pickFundingSource(0, "Kano State Govt Budget Release");

    // Item picker is replaced by the approved budget line picker.
    expect(document.getElementById("expenditure-item")).toBeNull();
    expect(screen.getByText("State budget")).toBeInTheDocument();
    // Drugs maps to no budget class, so every line for the MDA/FY is offered.
    pick("approved-budget-line", "Build Gwale PHC");

    expect(document.getElementById("expenditure-category")).toHaveTextContent(
      "Capital expenditure",
    );
    expect(document.getElementById("expenditure-category")).toBeDisabled();
    expect(
      await screen.findByText(/Remaining: ₦300\.00 — this entry exceeds the remaining balance\./),
    ).toBeInTheDocument();
    expect(evaluateBudgetLineBalance).toHaveBeenCalledWith("line-1");

    submit();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        approved_budget_line_id: "line-1",
        expenditure_category_id: "cat-capital",
        expenditure_item_id: null,
      }),
      undefined,
    );
  });

  it("explains when there are no lines or MDA/date is missing", () => {
    renderForm({ approvedBudgetLines: [] });
    pickFundingSource(0, "Kano State Govt Budget Release");
    expect(document.getElementById("approved-budget-line")).toHaveTextContent(
      "Pick MDA and date first",
    );
    pick("mda", "ALP — MDA Alpha");
    expect(document.getElementById("approved-budget-line")).toHaveTextContent(
      "No approved budget lines for this MDA / FY",
    );
  });

  it("drops a selected line when the MDA changes", () => {
    renderForm();
    fillBasics();
    pickFundingSource(0, "Kano State Govt Budget Release");
    pick("approved-budget-line", "22020101 — Fuel");
    expect(screen.getByText(/Approved: ₦5,000\.00/)).toBeInTheDocument();
    pick("mda", "MDA Beta");
    expect(document.getElementById("approved-budget-line")).toHaveTextContent(
      "No approved budget lines for this MDA / FY",
    );
  });
});

describe("ExpenditureEntryForm PHC location", () => {
  it("requires LGA and facility for PHC and filters facilities by LGA", () => {
    const { onSubmit } = renderForm({ showPhcLocation: true });
    fillBasics();
    pick("expenditure-category", "Drugs");
    pickFundingSource(0, "Donor");
    fireEvent.click(screen.getByRole("switch", { name: "PHC expenditure" }));
    expect(document.getElementById("facility")).toBeDisabled();
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("PHC expenditure requires an LGA.")).toBeInTheDocument();
    expect(screen.getByText("PHC expenditure requires a PHC facility.")).toBeInTheDocument();

    pick("lga", "Gwale");
    fireEvent.click(document.getElementById("facility")!);
    expect(screen.queryByRole("option", { name: /Nassarawa PHC/ })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Gwale PHC · PHC" }));
    // Changing LGA clears an incompatible facility.
    pick("lga", "Nassarawa");
    expect(document.getElementById("facility")).toHaveTextContent("Select PHC facility");
    pick("facility", "Nassarawa PHC · PHC");
    submit();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ is_phc: true, lga_id: "lga-2", facility_id: "fac-2" }),
      undefined,
    );
  });

  it("clears PHC location when toggled off", () => {
    const { onSubmit } = renderForm({ showPhcLocation: true });
    fillBasics();
    pick("expenditure-category", "Drugs");
    pickFundingSource(0, "Donor");
    const toggle = screen.getByRole("switch", { name: "PHC expenditure" });
    fireEvent.click(toggle);
    pick("lga", "Gwale");
    fireEvent.click(toggle);
    expect(document.getElementById("lga")).toBeNull();
    submit();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ is_phc: false, lga_id: null, facility_id: null }),
      undefined,
    );
  });

  it("locks MDA, facility and LGA for a single-facility user", () => {
    const { onSubmit } = renderForm({
      showPhcLocation: true,
      facilityScope: { mdaId: "mda-a" },
      facilities: [EXP_FACILITIES[0]!],
    });
    expect(screen.getByText("PHC expenditure — locked on for facility users.")).toBeInTheDocument();
    expect(screen.getByText("Locked to the MDA your facility reports under.")).toBeInTheDocument();
    expect(screen.getByText("Locked to your assigned facility.")).toBeInTheDocument();
    expect(screen.getByText("Gwale")).toBeInTheDocument();
    expect(document.getElementById("mda")).toBeNull();

    setValue("transaction-date", "2026-05-02");
    setValue("amount", "50");
    setValue("voucher-ref-no", "PV-F");
    pick("payment-method", "Bank transfer");
    pick("programme-area", "Malaria");
    pick("expenditure-category", "Drugs");
    pickFundingSource(0, "Donor");
    submit();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        mda_id: "mda-a",
        is_phc: true,
        facility_id: "fac-1",
        lga_id: "lga-1",
      }),
      undefined,
    );
  });

  it("lets a multi-facility user pick a facility and derives its LGA", () => {
    renderForm({
      showPhcLocation: true,
      facilityScope: { mdaId: "mda-a" },
    });
    expect(screen.getByText("Choose from the facilities assigned to you.")).toBeInTheDocument();
    expect(screen.getByText("Derived from facility")).toBeInTheDocument();
    pick("facility", "Nassarawa PHC · PHC");
    expect(screen.getByText("Nassarawa")).toBeInTheDocument();
  });
});

describe("ExpenditureEntryForm voucher upload", () => {
  function upload(file: File) {
    fireEvent.change(document.getElementById("voucher-upload")!, {
      target: { files: { 0: file, length: 1, item: (i: number) => (i === 0 ? file : null) } },
    });
  }

  it("rejects unsupported files and blocks submit", () => {
    const { onSubmit } = renderForm();
    upload(new File(["x"], "notes.txt", { type: "text/plain" }));
    expect(screen.getByText("Upload an image or PDF voucher only.")).toBeInTheDocument();
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /remove file/i }));
    expect(screen.queryByText("Upload an image or PDF voucher only.")).toBeNull();
  });

  it("rejects files over 10 MB", () => {
    renderForm();
    const big = new File(["x"], "big.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: 11 * 1024 * 1024 });
    upload(big);
    expect(screen.getByText("Voucher file must be 10 MB or smaller.")).toBeInTheDocument();
  });

  it("passes a valid voucher to onSubmit", () => {
    const { onSubmit } = renderForm();
    fillBasics();
    pick("expenditure-category", "Drugs");
    pickFundingSource(0, "Donor");
    const file = new File(["%PDF"], "voucher.pdf", { type: "application/pdf" });
    upload(file);
    expect(screen.getByText("voucher.pdf")).toBeInTheDocument();
    submit();
    expect(onSubmit).toHaveBeenCalledWith(expect.any(Object), { file });
  });

  it("explains when uploads are disabled", () => {
    renderForm({ enableVoucherUpload: false });
    expect(screen.getByText(/Voucher uploads are available while creating/)).toBeInTheDocument();
  });
});

describe("ExpenditureEntryForm funding warnings and server state", () => {
  it("evaluates funding warnings for a valid draft after a debounce", async () => {
    vi.useFakeTimers();
    const evaluateFundingWarnings = vi.fn().mockResolvedValue([]);
    const onFundingWarningsChange = vi.fn();
    renderForm({ evaluateFundingWarnings, onFundingWarningsChange });
    fillBasics();
    pick("expenditure-category", "Drugs");
    pickFundingSource(0, "Donor");
    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(evaluateFundingWarnings).toHaveBeenCalledWith({
      mda_id: "mda-a",
      fiscal_year: 2026,
      programme_area_id: "prog-1",
      funding_allocations: [{ funding_source_id: "src-donor", amount: 600 }],
    });
    vi.useRealTimers();
    await waitFor(() => expect(onFundingWarningsChange).toHaveBeenCalledWith([]));
  });

  it("clears stale warnings when the draft becomes incomplete", () => {
    const onFundingWarningsChange = vi.fn();
    renderForm({
      evaluateFundingWarnings: vi.fn(),
      onFundingWarningsChange,
      fundingWarnings: [
        {
          funding_source_id: "src-donor",
          funding_source_name: "Donor",
          overflow_amount: 10,
          received_amount: 0,
          allocated_amount: 10,
          available_amount: 0,
          message: "Donor receipts are exceeded by ₦10.",
        },
      ],
    });
    expect(screen.getByText("Funding exceeds recorded receipts")).toBeInTheDocument();
    expect(screen.getByText("Donor receipts are exceeded by ₦10.")).toBeInTheDocument();
    expect(onFundingWarningsChange).toHaveBeenCalledWith([]);
  });

  it("renders server errors, cancel and the saving state", () => {
    const onCancel = vi.fn();
    const { rerender } = render(
      <ExpenditureEntryForm
        mdas={[]}
        programmeAreas={EXP_PROGRAMMES}
        expenditureCategories={EXP_CATEGORIES}
        expenditureItems={EXP_ITEMS}
        paymentMethods={EXP_PAYMENT_METHODS}
        fundingSources={EXP_FUNDING_SOURCES}
        lgas={EXP_LGAS}
        facilities={EXP_FACILITIES}
        aopActivities={EXP_AOP}
        serverError="Server exploded"
        serverErrors={{ voucher_ref_no: "Duplicate voucher" }}
        onCancel={onCancel}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByText("Server exploded")).toBeInTheDocument();
    expect(screen.getByText("Duplicate voucher")).toBeInTheDocument();
    expect(document.getElementById("mda")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
    rerender(
      <ExpenditureEntryForm
        mdas={[]}
        programmeAreas={EXP_PROGRAMMES}
        expenditureCategories={EXP_CATEGORIES}
        expenditureItems={EXP_ITEMS}
        paymentMethods={EXP_PAYMENT_METHODS}
        fundingSources={EXP_FUNDING_SOURCES}
        lgas={EXP_LGAS}
        facilities={EXP_FACILITIES}
        aopActivities={EXP_AOP}
        submitting
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();
  });
});
