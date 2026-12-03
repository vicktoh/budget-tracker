import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReferenceDataManager } from "@/components/admin/reference-data-manager";
import { fakeClient } from "@/test/helpers/supabase-b";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

const refData = vi.hoisted(() => ({
  listMdas: vi.fn(),
  listProgrammeAreas: vi.fn(),
  listFundingSources: vi.fn(),
  listExpenditureCategories: vi.fn(),
  listExpenditureItems: vi.fn(),
  listPaymentMethods: vi.fn(),
  listLgas: vi.fn(),
  listFacilities: vi.fn(),
}));
vi.mock("@/lib/db/reference-data", () => refData);

const mgmt = vi.hoisted(() => ({
  createReferenceValue: vi.fn(),
  setReferenceActive: vi.fn(),
  updateReferenceValue: vi.fn(),
}));
vi.mock("@/lib/db/reference-management", () => mgmt);

const mdaRows = [
  {
    id: "mda-1",
    name: "Ministry of Health",
    code: "MOH",
    abbreviation: "SMOH",
    mda_type_id: "t1",
    mda_types: { id: "t1", name: "Ministry" },
    active: true,
  },
  { id: "mda-2", name: "Old Agency", code: null, abbreviation: null, active: false },
];

function setup() {
  refData.listMdas.mockResolvedValue(mdaRows);
  refData.listProgrammeAreas.mockResolvedValue([]);
  refData.listFundingSources.mockResolvedValue([]);
  refData.listExpenditureCategories.mockResolvedValue([
    { id: "cat-1", name: "Drugs", active: true },
  ]);
  refData.listExpenditureItems.mockResolvedValue([
    {
      id: "item-1",
      name: "Paracetamol",
      expenditure_category_id: "cat-1",
      expenditure_categories: { id: "cat-1", name: "Drugs" },
      active: true,
    },
  ]);
  refData.listPaymentMethods.mockResolvedValue([]);
  refData.listLgas.mockResolvedValue([{ id: "lga-1", name: "Dala", active: true }]);
  refData.listFacilities.mockResolvedValue([
    {
      id: "fac-1",
      name: "Dala PHC",
      lga_id: "lga-1",
      lgas: { id: "lga-1", name: "Dala" },
      facility_type: "primary_health_centre",
      active: true,
    },
  ]);
  const { client } = fakeClient({
    mda_types: { data: [{ id: "t1", name: "Ministry", active: true }] },
  });
  return render(<ReferenceDataManager client={client} />);
}

beforeEach(() => {
  vi.clearAllMocks();
});
afterEach(cleanup);

describe("ReferenceDataManager", () => {
  it("lists active MDAs and reveals inactive ones on demand", async () => {
    setup();
    expect(await screen.findByText("Ministry of Health")).toBeInTheDocument();
    expect(screen.getByText("MOH")).toBeInTheDocument();
    expect(screen.getByText("Ministry")).toBeInTheDocument();
    expect(screen.queryByText("Old Agency")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /show inactive/i }));
    expect(screen.getByText("Old Agency")).toBeInTheDocument();
    expect(screen.getByText("Inactive")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /hide inactive/i }));
    expect(screen.queryByText("Old Agency")).toBeNull();
  });

  it("shows an empty state for a kind with no rows", async () => {
    setup();
    await screen.findByText("Ministry of Health");
    fireEvent.click(screen.getByRole("tab", { name: "funding sources" }));
    expect(await screen.findByText("No funding sources yet")).toBeInTheDocument();
  });

  it("renders the expenditure item and facility columns", async () => {
    setup();
    await screen.findByText("Ministry of Health");
    fireEvent.click(screen.getByRole("tab", { name: "expenditure items" }));
    expect(await screen.findByText("Paracetamol")).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Category" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "PHC facilities" }));
    expect(await screen.findByText("Dala PHC")).toBeInTheDocument();
    expect(screen.getByText("primary_health_centre")).toBeInTheDocument();
  });

  it("toasts when a loader fails", async () => {
    setup();
    refData.listPaymentMethods.mockRejectedValueOnce(new Error("boom"));
    await screen.findByText("Ministry of Health");
    fireEvent.click(screen.getByRole("tab", { name: "payment methods" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("boom"));
  });

  it("validates a new MDA and creates it with trimmed values", async () => {
    mgmt.createReferenceValue.mockResolvedValue({});
    setup();
    await screen.findByText("Ministry of Health");
    fireEvent.click(screen.getByRole("button", { name: "Add MDA" }));
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Add MDA" })).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Add MDA" }));
    expect(within(dialog).getByText("Name is required.")).toBeInTheDocument();
    expect(within(dialog).getByText("Code is required.")).toBeInTheDocument();
    expect(mgmt.createReferenceValue).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText("Name"), {
      target: { value: "  Hospitals Board " },
    });
    fireEvent.change(within(dialog).getByLabelText("Code"), {
      target: { value: "HMB" },
    });
    fireEvent.change(within(dialog).getByLabelText("Abbreviation"), {
      target: { value: "HSMB" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "MDA type" }));
    fireEvent.click(within(dialog).getByRole("option", { name: "Ministry" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add MDA" }));

    await waitFor(() =>
      expect(mgmt.createReferenceValue).toHaveBeenCalledWith(
        expect.anything(),
        "mda",
        expect.objectContaining({
          name: "Hospitals Board",
          code: "HMB",
          abbreviation: "HSMB",
          mda_type_id: "t1",
        }),
      ),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Added MDA.");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("edits an existing row and maps unique violations to a field", async () => {
    mgmt.updateReferenceValue.mockRejectedValueOnce({
      code: "23505",
      message: "duplicate key value violates mdas_code_key",
    });
    setup();
    await screen.findByText("Ministry of Health");
    fireEvent.click(screen.getAllByRole("button", { name: /edit/i })[0]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Ministry of Health");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(
      await within(dialog).findByText("A mda with this code already exists."),
    ).toBeInTheDocument();
    expect(mgmt.updateReferenceValue).toHaveBeenCalledWith(
      expect.anything(),
      "mda",
      "mda-1",
      expect.objectContaining({ name: "Ministry of Health", code: "MOH" }),
    );
  });

  it("shows a form-level error for unexpected write failures and can cancel", async () => {
    mgmt.updateReferenceValue.mockRejectedValueOnce({ message: "network down" });
    setup();
    await screen.findByText("Ministry of Health");
    fireEvent.click(screen.getAllByRole("button", { name: /edit/i })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("network down")).toBeInTheDocument();
    expect(screen.getByText("Couldn’t save")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("requires a category for expenditure items and LGA/type for facilities", async () => {
    setup();
    await screen.findByText("Ministry of Health");
    fireEvent.click(screen.getByRole("tab", { name: "expenditure items" }));
    await screen.findByText("Paracetamol");
    fireEvent.click(screen.getByRole("button", { name: "Add expenditure item" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Gloves" } });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Add expenditure item" }),
    );
    expect(
      screen.getByText("Pick the expenditure category this item belongs to."),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "PHC facilities" }));
    await screen.findByText("Dala PHC");
    fireEvent.click(screen.getByRole("button", { name: "Add PHC facility" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "New PHC" } });
    fireEvent.change(screen.getByLabelText("Facility type"), { target: { value: " " } });
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: "Add PHC facility" }),
    );
    expect(screen.getByText("LGA is required.")).toBeInTheDocument();
    expect(screen.getByText("Facility type is required.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "LGA" }));
    fireEvent.click(screen.getByRole("option", { name: "Dala" }));
    expect(screen.queryByText("LGA is required.")).toBeNull();
  });

  it("optimistically toggles active state and rolls back on failure", async () => {
    mgmt.setReferenceActive.mockResolvedValueOnce(undefined);
    setup();
    await screen.findByText("Ministry of Health");
    fireEvent.click(screen.getByRole("button", { name: "Deactivate" }));
    await waitFor(() =>
      expect(mgmt.setReferenceActive).toHaveBeenCalledWith(
        expect.anything(),
        "mda",
        "mda-1",
        false,
      ),
    );
    expect(toastMock.success).toHaveBeenCalledWith("Deactivated MDA.");
    // Row now inactive → hidden until "Show inactive".
    expect(screen.queryByText("Ministry of Health")).toBeNull();

    mgmt.setReferenceActive.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: /show inactive/i }));
    fireEvent.click(screen.getAllByRole("button", { name: "Reactivate" })[0]);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("denied"));
    expect(screen.getAllByRole("button", { name: "Reactivate" })).toHaveLength(2);
  });
});
