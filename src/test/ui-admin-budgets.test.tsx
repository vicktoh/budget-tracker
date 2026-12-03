import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovedBudgetsManager } from "@/components/admin/approved-budgets-manager";
import { ApprovedBudgetLinesManager } from "@/components/admin/approved-budget-lines-manager";
import { fakeClient } from "@/test/helpers/supabase-b";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

const refData = vi.hoisted(() => ({ listMdas: vi.fn() }));
vi.mock("@/lib/db/reference-data", () => refData);

const planning = vi.hoisted(() => ({
  createApprovedBudget: vi.fn(),
  listApprovedBudgets: vi.fn(),
  updateApprovedBudget: vi.fn(),
  createApprovedBudgetLine: vi.fn(),
  listApprovedBudgetLinesPage: vi.fn(),
  setApprovedBudgetLineActive: vi.fn(),
  updateApprovedBudgetLine: vi.fn(),
}));
vi.mock("@/lib/db/planning", () => planning);

const mdas = [
  { id: "mda-1", name: "Ministry of Health", code: "MOH", abbreviation: "SMOH", active: true },
  { id: "mda-2", name: "Primary Health Board", code: "PHB", abbreviation: null, active: true },
  { id: "mda-3", name: "Dormant Agency", code: "DA", abbreviation: null, active: false },
];

function budget(i: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `b-${i}`,
    fiscal_year: 2026,
    mda_id: "mda-1",
    mdas: { id: "mda-1", name: "Ministry of Health", abbreviation: "SMOH" },
    personnel_amount: 100,
    other_recurrent_amount: 50,
    total_recurrent_amount: 150,
    capital_amount: 25,
    total_budget_amount: 175,
    source_label: `Workbook ${i}`,
    ...overrides,
  };
}

function line(i: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `l-${i}`,
    fiscal_year: 2026,
    mda_id: "mda-1",
    mdas: { id: "mda-1", name: "Ministry of Health", abbreviation: "SMOH" },
    budget_class: "capital",
    economic_code: `2301${i}`,
    economic_description: `Construction ${i}`,
    project_description: i === 1 ? "Build PHC" : null,
    function_code: "70740",
    location_code: null,
    fund_code: null,
    programme_code: null,
    approved_amount: 1000,
    source_label: null,
    source_row_number: i === 1 ? 12 : null,
    active: i !== 2,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  refData.listMdas.mockResolvedValue(mdas);
  planning.listApprovedBudgetLinesPage.mockResolvedValue({ rows: [], count: 0 });
});
afterEach(cleanup);

describe("ApprovedBudgetsManager", () => {
  function renderManager() {
    const { client } = fakeClient();
    return render(<ApprovedBudgetsManager client={client} />);
  }

  it("shows an empty state when there are no budgets", async () => {
    planning.listApprovedBudgets.mockResolvedValue([]);
    renderManager();
    expect(await screen.findByText("No approved budgets yet")).toBeInTheDocument();
  });

  it("toasts when loading fails", async () => {
    planning.listApprovedBudgets.mockRejectedValue(new Error("load failed"));
    renderManager();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("load failed"));
  });

  it("lists, searches, filters and paginates budgets", async () => {
    planning.listApprovedBudgets.mockResolvedValue([
      ...Array.from({ length: 11 }, (_, i) => budget(i)),
      budget(99, {
        fiscal_year: 2025,
        mda_id: "mda-2",
        mdas: { id: "mda-2", name: "Primary Health Board", abbreviation: null },
        source_label: null,
      }),
    ]);
    renderManager();
    expect(await screen.findByText("Showing 1–10 of 12 budgets")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText("Showing 11–12 of 12 budgets")).toBeInTheDocument();
    expect(screen.getByText("Primary Health Board")).toBeInTheDocument();

    // Search by MDA code resets pagination.
    fireEvent.change(screen.getByLabelText("Search approved budgets"), {
      target: { value: "phb" },
    });
    expect(screen.getByText("Showing 1–1 of 1 budgets")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByText("Showing 1–10 of 12 budgets")).toBeInTheDocument();

    // Fiscal year filter.
    fireEvent.click(screen.getByRole("button", { name: "Fiscal year" }));
    fireEvent.click(screen.getByRole("option", { name: "FY 2025" }));
    expect(screen.getByText("Showing 1–1 of 1 budgets")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fiscal year" }));
    fireEvent.click(screen.getByRole("option", { name: "All fiscal years" }));

    // MDA filter.
    fireEvent.click(screen.getByRole("button", { name: "MDA" }));
    fireEvent.click(screen.getByRole("option", { name: /Ministry of Health/ }));
    expect(screen.getByText("Showing 1–10 of 11 budgets")).toBeInTheDocument();
  });

  it("validates, previews totals and creates a budget", async () => {
    planning.listApprovedBudgets.mockResolvedValue([]);
    planning.createApprovedBudget.mockResolvedValue({});
    renderManager();
    await screen.findByText("No approved budgets yet");
    fireEvent.click(screen.getByRole("button", { name: "Add approved budget" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Add budget" }));
    expect(within(dialog).getByText("Pick the MDA this budget belongs to.")).toBeInTheDocument();
    expect(within(dialog).getByText("Enter the personnel allocation in naira.")).toBeInTheDocument();
    expect(planning.createApprovedBudget).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "MDA" }));
    // Inactive MDAs are not offered.
    expect(within(dialog).queryByRole("option", { name: /Dormant Agency/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("option", { name: /Primary Health Board/ }));
    fireEvent.change(within(dialog).getByLabelText("Personnel"), { target: { value: "1,000" } });
    fireEvent.change(within(dialog).getByLabelText("Other recurrent"), { target: { value: "500" } });
    fireEvent.change(within(dialog).getByLabelText("Capital"), { target: { value: "250" } });
    fireEvent.change(within(dialog).getByLabelText("Source label"), { target: { value: "WB" } });
    expect(within(dialog).getByText(/1,750/)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Add budget" }));
    await waitFor(() =>
      expect(planning.createApprovedBudget).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          mda_id: "mda-2",
          personnel_amount: 1000,
          other_recurrent_amount: 500,
          capital_amount: 250,
        }),
      ),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Approved budget added.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(planning.listApprovedBudgets).toHaveBeenCalledTimes(2);
  });

  it("edits a budget and surfaces duplicate and arithmetic errors", async () => {
    planning.listApprovedBudgets.mockResolvedValue([budget(1)]);
    planning.updateApprovedBudget
      .mockRejectedValueOnce({ code: "23505", message: "dup" })
      .mockRejectedValueOnce({ code: "23514", message: "check" })
      .mockResolvedValueOnce({});
    renderManager();
    fireEvent.click(await screen.findByRole("button", { name: /edit/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Edit approved budget" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Personnel")).toHaveValue("100");

    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(
      await within(dialog).findByText(/already exists for this MDA and fiscal year/),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(
      await within(dialog).findByText(/do not satisfy the budget arithmetic/),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Approved budget updated."));
    expect(planning.updateApprovedBudget).toHaveBeenLastCalledWith(
      expect.anything(),
      "b-1",
      expect.objectContaining({ fiscal_year: 2026, mda_id: "mda-1" }),
    );
  });

  it("switches to the budget lines tab", async () => {
    planning.listApprovedBudgets.mockResolvedValue([]);
    renderManager();
    await screen.findByText("No approved budgets yet");
    fireEvent.click(screen.getByRole("tab", { name: "Budget lines" }));
    expect(await screen.findByText("No budget lines match these filters")).toBeInTheDocument();
  });
});

describe("ApprovedBudgetLinesManager", () => {
  function renderLines() {
    const { client } = fakeClient();
    return render(
      <ApprovedBudgetLinesManager
        client={client}
        mdas={mdas as never}
        fiscalYears={[2026, 2025]}
      />,
    );
  }

  it("renders rows with class, codes and active switches", async () => {
    planning.listApprovedBudgetLinesPage.mockResolvedValue({
      rows: [line(1), line(2, { mdas: { id: "mda-2", name: "PHB", abbreviation: null } })],
      count: 30,
    });
    renderLines();
    expect(await screen.findByText("Build PHC")).toBeInTheDocument();
    expect(screen.getByText("Construction 1")).toBeInTheDocument();
    expect(screen.getByText("Showing 1–25 of 30 lines")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Deactivate 23011" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("switch", { name: "Activate 23012" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() =>
      expect(planning.listApprovedBudgetLinesPage).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ page: 2, pageSize: 25 }),
      ),
    );
  });

  it("passes filters and debounced search to the loader", async () => {
    renderLines();
    await screen.findByText("No budget lines match these filters");
    fireEvent.click(screen.getByRole("button", { name: "Fiscal year" }));
    fireEvent.click(screen.getByRole("option", { name: "FY 2025" }));
    fireEvent.click(screen.getByRole("button", { name: "MDA" }));
    fireEvent.click(screen.getByRole("option", { name: /Ministry of Health/ }));
    fireEvent.click(screen.getByRole("button", { name: "Budget class" }));
    fireEvent.click(screen.getByRole("option", { name: "Overhead" }));
    fireEvent.click(screen.getByRole("button", { name: "Status" }));
    fireEvent.click(screen.getByRole("option", { name: "Inactive" }));
    fireEvent.change(screen.getByLabelText("Search budget lines"), {
      target: { value: "2301" },
    });
    await waitFor(() =>
      expect(planning.listApprovedBudgetLinesPage).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({
          page: 1,
          fiscalYear: 2025,
          mdaId: "mda-1",
          budgetClass: "overhead",
          status: "inactive",
          search: "2301",
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByLabelText("Search budget lines")).toHaveValue("");
  });

  it("toasts when loading fails", async () => {
    planning.listApprovedBudgetLinesPage.mockRejectedValue(new Error("nope"));
    renderLines();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("nope"));
  });

  it("toggles a line's active state and reports failures", async () => {
    planning.listApprovedBudgetLinesPage.mockResolvedValue({ rows: [line(1)], count: 1 });
    planning.setApprovedBudgetLineActive
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("locked"));
    renderLines();
    const toggle = await screen.findByRole("switch", { name: "Deactivate 23011" });
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Budget line deactivated."),
    );
    expect(planning.setApprovedBudgetLineActive).toHaveBeenCalledWith(
      expect.anything(),
      "l-1",
      false,
    );
    fireEvent.click(screen.getByRole("switch", { name: "Deactivate 23011" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("locked"));
  });

  it("validates and creates a budget line", async () => {
    planning.createApprovedBudgetLine.mockResolvedValue({});
    renderLines();
    await screen.findByText("No budget lines match these filters");
    fireEvent.click(screen.getByRole("button", { name: "Add budget line" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Add budget line" }));
    expect(within(dialog).getByText("Pick the MDA this line belongs to.")).toBeInTheDocument();
    expect(within(dialog).getByText("Budget code is required.")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "MDA" }));
    fireEvent.click(within(dialog).getByRole("option", { name: /Primary Health Board/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Budget class" }));
    fireEvent.click(within(dialog).getByRole("option", { name: "Personnel" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Fiscal year" }));
    fireEvent.click(within(dialog).getByRole("option", { name: "FY 2025" }));
    fireEvent.change(within(dialog).getByLabelText("Budget code"), { target: { value: "21010101" } });
    fireEvent.change(within(dialog).getByLabelText("Budget-line title"), { target: { value: "Salaries" } });
    fireEvent.change(within(dialog).getByLabelText("Project title / description"), { target: { value: "Staff" } });
    fireEvent.change(within(dialog).getByLabelText("Function code"), { target: { value: "707" } });
    fireEvent.change(within(dialog).getByLabelText("Programme code"), { target: { value: "P1" } });
    fireEvent.change(within(dialog).getByLabelText("Location code"), { target: { value: "L1" } });
    fireEvent.change(within(dialog).getByLabelText("Fund code"), { target: { value: "F1" } });
    fireEvent.change(within(dialog).getByLabelText("Approved amount (₦)"), { target: { value: "5000" } });
    fireEvent.change(within(dialog).getByLabelText("Source row"), { target: { value: "4" } });
    fireEvent.change(within(dialog).getByLabelText("Source label"), { target: { value: "BIR" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add budget line" }));

    await waitFor(() =>
      expect(planning.createApprovedBudgetLine).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          fiscal_year: 2025,
          mda_id: "mda-2",
          budget_class: "personnel",
          economic_code: "21010101",
          economic_description: "Salaries",
          approved_amount: 5000,
          source_row_number: 4,
          fund_code: "F1",
        }),
      ),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Approved budget line added.");
  });

  it("edits a line and maps write errors", async () => {
    planning.listApprovedBudgetLinesPage.mockResolvedValue({ rows: [line(1)], count: 1 });
    planning.updateApprovedBudgetLine
      .mockRejectedValueOnce({ code: "23505" })
      .mockRejectedValueOnce({ code: "23514" })
      .mockResolvedValueOnce({});
    renderLines();
    fireEvent.click(await screen.findByRole("button", { name: /edit/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Source row")).toHaveValue("12");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByText(/coded budget line already exists/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(
      await within(dialog).findByText("The budget class or approved amount is invalid."),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Approved budget line updated."),
    );
    expect(planning.updateApprovedBudgetLine).toHaveBeenLastCalledWith(
      expect.anything(),
      "l-1",
      expect.objectContaining({ economic_code: "23011", project_description: "Build PHC" }),
    );
  });

  it("closes the dialog on cancel", async () => {
    renderLines();
    await screen.findByText("No budget lines match these filters");
    fireEvent.click(screen.getByRole("button", { name: "Add budget line" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
