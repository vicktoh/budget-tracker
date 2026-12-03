import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AopActivitiesManager } from "@/components/admin/aop-activities-manager";
import { fakeClient } from "@/test/helpers/supabase-b";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

const refData = vi.hoisted(() => ({ listMdas: vi.fn() }));
vi.mock("@/lib/db/reference-data", () => refData);

const planning = vi.hoisted(() => ({
  createAopActivity: vi.fn(),
  listAdminAopActivities: vi.fn(),
  setAopActivityActive: vi.fn(),
  updateAopActivity: vi.fn(),
}));
vi.mock("@/lib/db/planning", () => planning);

const mdas = [
  { id: "mda-1", name: "Ministry of Health", code: "MOH", abbreviation: "SMOH", active: true },
  { id: "mda-2", name: "Primary Health Board", code: "PHB", abbreviation: null, active: true },
];

const activities = [
  {
    id: "a-1",
    fiscal_year: 2026,
    mda_id: "mda-1",
    mdas: { id: "mda-1", name: "Ministry of Health", abbreviation: "SMOH" },
    activity_code: "AOP-001",
    description: "Immunisation outreach",
    budgeted_cost: 250000,
    source_row_number: 7,
    active: true,
  },
  {
    id: "a-2",
    fiscal_year: 2025,
    mda_id: "mda-2",
    mdas: { id: "mda-2", name: "Primary Health Board", abbreviation: null },
    activity_code: "AOP-002",
    description: "Retired activity",
    budgeted_cost: 1000,
    source_row_number: null,
    active: false,
  },
];

function renderManager() {
  const { client } = fakeClient();
  return render(<AopActivitiesManager client={client} />);
}

beforeEach(() => {
  vi.clearAllMocks();
  refData.listMdas.mockResolvedValue(mdas);
  planning.listAdminAopActivities.mockResolvedValue(activities);
});
afterEach(cleanup);

describe("AopActivitiesManager", () => {
  it("lists active activities and toggles inactive visibility", async () => {
    renderManager();
    expect(await screen.findByText("Immunisation outreach")).toBeInTheDocument();
    expect(screen.getByText("SMOH")).toBeInTheDocument();
    expect(screen.queryByText("Retired activity")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show inactive" }));
    expect(screen.getByText("Retired activity")).toBeInTheDocument();
    expect(screen.getByText("Primary Health Board")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide inactive" }));
    expect(screen.queryByText("Retired activity")).toBeNull();
  });

  it("filters by fiscal year and MDA", async () => {
    renderManager();
    await screen.findByText("Immunisation outreach");
    fireEvent.click(screen.getByRole("button", { name: "Show inactive" }));
    fireEvent.click(screen.getByRole("button", { name: "Fiscal year" }));
    fireEvent.click(screen.getByRole("option", { name: "FY 2025" }));
    expect(screen.queryByText("Immunisation outreach")).toBeNull();
    expect(screen.getByText("Retired activity")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fiscal year" }));
    fireEvent.click(screen.getByRole("option", { name: "All fiscal years" }));
    fireEvent.click(screen.getByRole("button", { name: "MDA" }));
    fireEvent.click(screen.getByRole("option", { name: /Ministry of Health/ }));
    expect(screen.getByText("Immunisation outreach")).toBeInTheDocument();
    expect(screen.queryByText("Retired activity")).toBeNull();
  });

  it("shows the empty state and load failures", async () => {
    planning.listAdminAopActivities.mockResolvedValueOnce([]);
    renderManager();
    expect(await screen.findByText("No AOP activities yet")).toBeInTheDocument();
    cleanup();
    planning.listAdminAopActivities.mockRejectedValueOnce(new Error("rls"));
    renderManager();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("rls"));
  });

  it("validates and creates an activity", async () => {
    planning.createAopActivity.mockResolvedValue({});
    renderManager();
    await screen.findByText("Immunisation outreach");
    fireEvent.click(screen.getByRole("button", { name: "Add AOP activity" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/Source row/), { target: { value: "0" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add activity" }));
    expect(within(dialog).getByText("Pick the responsible MDA.")).toBeInTheDocument();
    expect(within(dialog).getByText("Activity code is required.")).toBeInTheDocument();
    expect(within(dialog).getByText("Add a short description of the activity.")).toBeInTheDocument();
    expect(within(dialog).getByText("Enter the budgeted cost in naira.")).toBeInTheDocument();
    expect(
      within(dialog).getByText("Source row number must be a positive whole number."),
    ).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "MDA" }));
    fireEvent.click(within(dialog).getByRole("option", { name: /Primary Health Board/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Fiscal year" }));
    fireEvent.click(within(dialog).getByRole("option", { name: "FY 2025" }));
    fireEvent.change(within(dialog).getByLabelText("Activity code"), { target: { value: " AOP-9 " } });
    fireEvent.change(within(dialog).getByLabelText("Description"), { target: { value: "Supervision" } });
    fireEvent.change(within(dialog).getByLabelText("Budgeted cost"), { target: { value: "₦12,500" } });
    fireEvent.change(within(dialog).getByLabelText(/Source row/), { target: { value: "3" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add activity" }));

    await waitFor(() =>
      expect(planning.createAopActivity).toHaveBeenCalledWith(expect.anything(), {
        fiscal_year: 2025,
        mda_id: "mda-2",
        activity_code: "AOP-9",
        description: "Supervision",
        budgeted_cost: 12500,
        source_row_number: 3,
      }),
    );
    expect(toastMock.success).toHaveBeenCalledWith("AOP activity added.");
  });

  it("edits an activity and maps duplicate/other errors", async () => {
    planning.updateAopActivity
      .mockRejectedValueOnce({ code: "23505", message: "dup" })
      .mockRejectedValueOnce({ message: "server exploded" })
      .mockResolvedValueOnce({});
    renderManager();
    await screen.findByText("Immunisation outreach");
    fireEvent.click(screen.getByRole("button", { name: /edit/i }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Activity code")).toHaveValue("AOP-001");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(
      await within(dialog).findByText(/Another AOP activity already uses this code/),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByText("server exploded")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("AOP activity updated."));
    expect(planning.updateAopActivity).toHaveBeenLastCalledWith(
      expect.anything(),
      "a-1",
      expect.objectContaining({ activity_code: "AOP-001", source_row_number: 7 }),
    );
  });

  it("cancels the dialog", async () => {
    renderManager();
    await screen.findByText("Immunisation outreach");
    fireEvent.click(screen.getByRole("button", { name: "Add AOP activity" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("toggles active state optimistically and rolls back on error", async () => {
    planning.setAopActivityActive
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("forbidden"));
    renderManager();
    await screen.findByText("Immunisation outreach");
    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Activity deactivated."));
    expect(screen.queryByText("Immunisation outreach")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show inactive" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Reactivate" })[0]);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("forbidden"));
    expect(screen.getAllByRole("button", { name: "Reactivate" })).toHaveLength(2);
  });
});
