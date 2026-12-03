import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { ReferenceRequestForm } from "@/components/reference/reference-request-form";
import { ReferenceRequestsList } from "@/components/reference/reference-requests-list";
import { pickCombobox } from "@/test/helpers/combobox-e";
import type { TypedSupabaseClient } from "@/lib/supabase/client";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const db = vi.hoisted(() => ({
  insertReferenceRequest: vi.fn(),
  listReferenceRequests: vi.fn(),
  approveReferenceRequest: vi.fn(),
  rejectReferenceRequest: vi.fn(),
}));
vi.mock("@/lib/db/reference-requests", () => db);

const ref = vi.hoisted(() => ({
  listMdas: vi.fn(),
  listLgas: vi.fn(),
  listExpenditureCategories: vi.fn(),
  listExpenditureItems: vi.fn(),
  listFacilities: vi.fn(),
  listFundingSources: vi.fn(),
  listPaymentMethods: vi.fn(),
  listProgrammeAreas: vi.fn(),
}));
vi.mock("@/lib/db/reference-data", () => ref);

const client = {
  from: () => ({
    select: () => ({ order: () => Promise.resolve({ data: [{ id: "t1", name: "Agency" }] }) }),
  }),
} as unknown as TypedSupabaseClient;

beforeEach(() => {
  vi.clearAllMocks();
  ref.listMdas.mockResolvedValue([
    { id: "mda-a", name: "Ministry of Health", abbreviation: "SMOH" },
    { id: "mda-b", name: "Hospitals Board", abbreviation: null },
  ]);
  ref.listLgas.mockResolvedValue([{ id: "lga-1", name: "Bebeji" }]);
  ref.listExpenditureCategories.mockResolvedValue([{ id: "cat-1", name: "Drugs" }]);
  ref.listExpenditureItems.mockResolvedValue([{ id: "item-1", name: "Paracetamol" }]);
  ref.listFacilities.mockResolvedValue([{ id: "fac-1", name: "PHC Bebeji" }]);
  ref.listFundingSources.mockResolvedValue([{ id: "fs-1", name: "BHCPF" }]);
  ref.listPaymentMethods.mockResolvedValue([{ id: "pm-1", name: "Cash" }]);
  ref.listProgrammeAreas.mockResolvedValue([{ id: "pa-1", name: "PHC" }]);
});
afterEach(() => cleanup());

describe("ReferenceRequestForm", () => {
  it("shows validation messages when submitted empty", async () => {
    render(<ReferenceRequestForm client={client} requesterId="u1" />);
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
    expect(await screen.findByText("Pick what you want added.")).toBeInTheDocument();
    expect(screen.getByText("Describe the value you need.")).toBeInTheDocument();
    expect(db.insertReferenceRequest).not.toHaveBeenCalled();
  });

  it("requires a category for expenditure items and an LGA for facilities", async () => {
    render(<ReferenceRequestForm client={client} requesterId="u1" />);
    pickCombobox("ref-req-type", /expenditure item/);
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "Gloves" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
    expect(await screen.findByText(/category/i, { selector: "p" })).toBeInTheDocument();
    await waitFor(() => expect(ref.listExpenditureCategories).toHaveBeenCalled());
    pickCombobox("ref-req-category", "Drugs");

    pickCombobox("ref-req-type", /PHC facility/);
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
    expect(await screen.findByText("Pick the LGA this facility belongs to.")).toBeInTheDocument();
    pickCombobox("ref-req-lga", "Bebeji");
    pickCombobox("ref-req-mda", "SMOH — Ministry of Health");
    fireEvent.change(screen.getByLabelText("Why is it needed?"), { target: { value: "New clinic" } });
    db.insertReferenceRequest.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
    await waitFor(() => expect(db.insertReferenceRequest).toHaveBeenCalled());
    const call = db.insertReferenceRequest.mock.calls[0][1];
    expect(call.requestedBy).toBe("u1");
    expect(call.values).toMatchObject({
      reference_type: "facility",
      requested_label: "Gloves",
      related_lga_id: "lga-1",
      related_mda_id: "mda-a",
    });
  });

  it("submits, toasts, resets and calls onCreated", async () => {
    const onCreated = vi.fn();
    db.insertReferenceRequest.mockResolvedValue(undefined);
    render(<ReferenceRequestForm client={client} requesterId="u1" onCreated={onCreated} />);
    pickCombobox("ref-req-type", /^payment method/);
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "Mobile Money" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalled();
    expect(screen.getByLabelText("Value")).toHaveValue("");
  });

  it("shows server errors and tolerates reference load failure", async () => {
    ref.listMdas.mockRejectedValue(new Error("down"));
    db.insertReferenceRequest.mockRejectedValueOnce(new Error("RLS denied"));
    render(<ReferenceRequestForm client={client} requesterId="u1" />);
    pickCombobox("ref-req-type", /^LGA/);
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "Ungogo" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
    expect(await screen.findByText("RLS denied")).toBeInTheDocument();
    db.insertReferenceRequest.mockRejectedValueOnce("weird");
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
    expect(await screen.findByText("Failed to submit request.")).toBeInTheDocument();
  });
});

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "r1",
    reference_type: "programme_area",
    requested_label: "Malaria",
    description: "Needed for Q3",
    status: "pending",
    created_at: "2026-11-01T00:00:00Z",
    review_comment: null,
    related_category_id: null,
    related_lga_id: null,
    related_mda: { id: "mda-a", name: "Ministry of Health", abbreviation: "SMOH" },
    related_lga: { id: "lga-1", name: "Bebeji" },
    related_category: { id: "cat-1", name: "Drugs" },
    requester: { id: "u2", full_name: "Amina", role: "mda_user" },
    reviewer: null,
    ...overrides,
  };
}

describe("ReferenceRequestsList", () => {
  it("lists the requester's own requests without actions", async () => {
    db.listReferenceRequests.mockResolvedValue([
      row({ status: "rejected", review_comment: "Duplicate", related_mda: { id: "x", name: "Board", abbreviation: null }, related_lga: null, related_category: null }),
      row({ id: "r2", status: "approved", description: null, reference_type: "mystery", related_mda: null, related_lga: null, related_category: null }),
    ]);
    render(<ReferenceRequestsList client={client} mode="mine" currentUserId="u1" />);
    expect(await screen.findByText("Duplicate")).toBeInTheDocument();
    expect(screen.getByText("Board")).toBeInTheDocument();
    expect(screen.getByText("mystery")).toBeInTheDocument();
    expect(screen.queryByText("Amina")).toBeNull();
    expect(screen.queryByRole("button", { name: /Approve/ })).toBeNull();
    expect(db.listReferenceRequests).toHaveBeenCalledWith(client, { status: "all", mineOnly: true, userId: "u1" });
  });

  it("shows empty and error states and reloads on tab change", async () => {
    db.listReferenceRequests.mockResolvedValueOnce([]);
    render(<ReferenceRequestsList client={client} mode="admin" currentUserId="admin" />);
    expect(await screen.findByText("No requests here")).toBeInTheDocument();
    db.listReferenceRequests.mockRejectedValueOnce(new Error("boom"));
    fireEvent.click(screen.getByRole("tab", { name: "Approved" }));
    expect(await screen.findByText("boom")).toBeInTheDocument();
    expect(db.listReferenceRequests).toHaveBeenLastCalledWith(client, { status: "approved", mineOnly: false, userId: "admin" });
    db.listReferenceRequests.mockRejectedValueOnce("x");
    fireEvent.click(screen.getByRole("tab", { name: "All" }));
    expect(await screen.findByText("Failed to load requests.")).toBeInTheDocument();
  });

  it("approves by creating a new value", async () => {
    db.listReferenceRequests.mockResolvedValue([row()]);
    db.approveReferenceRequest.mockResolvedValue(undefined);
    render(<ReferenceRequestsList client={client} mode="admin" currentUserId="admin" />);
    expect(await screen.findByText("Amina")).toBeInTheDocument();
    expect(screen.getByText("SMOH — Ministry of Health · LGA: Bebeji · Category: Drugs")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(screen.getByText("Approve programme area request")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Note to requester (optional)"), { target: { value: "Added" } });
    fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    await waitFor(() => expect(db.approveReferenceRequest).toHaveBeenCalled());
    expect(db.approveReferenceRequest).toHaveBeenCalledWith(client, "r1", {
      kind: "create_new",
      reviewerId: "admin",
      referenceKind: "programme_area",
      label: "Malaria",
      relatedCategoryId: null,
      relatedLgaId: null,
      reviewComment: "Added",
    });
    expect(toast.success).toHaveBeenCalledWith("Approved programme area request.");
    await waitFor(() => expect(screen.queryByText("Approve programme area request")).toBeNull());
  });

  it("approves by linking an existing value, validating the picker first", async () => {
    db.listReferenceRequests.mockResolvedValue([row()]);
    db.approveReferenceRequest.mockRejectedValueOnce(new Error("conflict")).mockResolvedValue(undefined);
    render(<ReferenceRequestsList client={client} mode="admin" currentUserId="admin" />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    expect(await screen.findByText(/Pick an existing value/)).toBeInTheDocument();
    await waitFor(() => expect(ref.listProgrammeAreas).toHaveBeenCalled());
    pickCombobox("review-existing", "PHC");
    fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    expect(await screen.findByText("conflict")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve request" }));
    await waitFor(() =>
      expect(db.approveReferenceRequest).toHaveBeenLastCalledWith(client, "r1", {
        kind: "use_existing",
        reviewerId: "admin",
        resolvedReferenceId: "pa-1",
        reviewComment: undefined,
      }),
    );
  });

  it("rejects only with a comment, and cancel closes the dialog", async () => {
    db.listReferenceRequests.mockResolvedValue([row()]);
    db.rejectReferenceRequest.mockRejectedValueOnce(new Error("nope")).mockResolvedValue(undefined);
    render(<ReferenceRequestsList client={client} mode="admin" currentUserId="admin" />);
    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: "Reject request" }));
    expect(await screen.findByText(/Rejection needs a short comment/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Why is this being rejected?"), { target: { value: "Exists already" } });
    fireEvent.click(screen.getByRole("button", { name: "Reject request" }));
    expect(await screen.findByText("nope")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reject request" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Request rejected."));
    expect(db.rejectReferenceRequest).toHaveBeenLastCalledWith(client, "r1", { reviewerId: "admin", reviewComment: "Exists already" });

    fireEvent.click(await screen.findByRole("button", { name: "Reject" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Reject programme area request")).toBeNull();
  });

  it.each([
    ["mda", "SMOH — Ministry of Health"],
    ["mda_type", "Agency"],
    ["funding_source", "BHCPF"],
    ["expenditure_category", "Drugs"],
    ["expenditure_item", "Paracetamol"],
    ["payment_method", "Cash"],
    ["lga", "Bebeji"],
    ["facility", "PHC Bebeji"],
  ])("loads existing %s options for linking", async (kind, label) => {
    db.listReferenceRequests.mockResolvedValue([row({ reference_type: kind })]);
    render(<ReferenceRequestsList client={client} mode="admin" currentUserId="admin" />);
    fireEvent.click(await screen.findByRole("button", { name: "Approve" }));
    fireEvent.click(screen.getByRole("switch"));
    await waitFor(() => {
      fireEvent.click(document.getElementById("review-existing")!);
      expect(screen.getByRole("option", { name: label })).toBeInTheDocument();
    });
  });
});
