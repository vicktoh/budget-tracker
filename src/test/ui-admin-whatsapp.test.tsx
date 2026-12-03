import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminWhatsAppRoute } from "@/routes/admin-whatsapp";
import { adminProfile, renderWithAuth } from "@/test/helpers/ui";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

const getSession = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase", () => ({
  hasSupabaseConfig: true,
  supabase: { auth: { getSession } },
}));

const db = vi.hoisted(() => ({
  createListContact: vi.fn(),
  deleteListContact: vi.fn(),
  listListContacts: vi.fn(),
  listRecentWhatsAppDeliveries: vi.fn(),
  listUserContacts: vi.fn(),
  updateListContact: vi.fn(),
}));
vi.mock("@/lib/db/whatsapp-contacts", () => db);

const commissioner = {
  id: "c-1",
  list_role: "commissioner",
  name: "Dr Commissioner",
  title: "Commissioner for Health",
  phone_e164: "+2348031234567",
  consent_at: "2026-11-01T11:00:00Z",
  consent_note: "Agreed by phone",
  executive_summary: true,
  quarter_published: false,
  active: true,
  opted_out_at: null,
};
const deactivated = {
  ...commissioner,
  id: "c-2",
  list_role: "system_admin",
  name: "Sys Admin",
  title: null,
  consent_note: null,
  executive_summary: false,
  quarter_published: false,
  active: false,
};
const optedOut = { ...commissioner, id: "c-3", name: "Stopped Person", title: null, consent_note: null, opted_out_at: "2026-11-20T10:00:00Z" };

type FetchReply = { status?: number; body: unknown };
let fetchRoutes: Record<string, FetchReply | Error>;
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
  const reply = fetchRoutes[url];
  if (!reply) throw new Error(`unexpected ${url}`);
  if (reply instanceof Error) throw reply;
  const { status = 200, body } = reply;
  return { ok: status < 300, status, json: async () => body } as Response;
});

function renderRoute() {
  return renderWithAuth(<AdminWhatsAppRoute />, { profile: adminProfile() });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  getSession.mockResolvedValue({ data: { session: { access_token: "tok" } } });
  db.listListContacts.mockResolvedValue([commissioner, deactivated, optedOut]);
  db.listUserContacts.mockResolvedValue([
    {
      id: "uc-1",
      phone_e164: "+2348099999999",
      consent_at: "2026-10-01T00:00:00Z",
      active: true,
      opted_out_at: null,
      profile: { full_name: "Musa Desk", role: "mda_user" },
    },
    {
      id: "uc-2",
      phone_e164: "+2348011111111",
      consent_at: "2026-10-01T00:00:00Z",
      active: true,
      opted_out_at: null,
      profile: null,
    },
  ]);
  db.listRecentWhatsAppDeliveries.mockResolvedValue([
    {
      id: "d-1",
      created_at: "2026-11-07T08:00:00Z",
      recipient_name: "Dr Commissioner",
      phone_e164: "+2348031234567",
      template_key: "executive_summary",
      status: "dry_run",
      error_message: null,
    },
    {
      id: "d-2",
      created_at: "2026-11-07T08:00:00Z",
      recipient_name: "Sys Admin",
      phone_e164: "+2348031234567",
      template_key: "quarter_published",
      status: "failed",
      error_message: "Template not approved",
    },
  ]);
  fetchRoutes = {
    "/api/admin/whatsapp/status": { body: { mode: "dry_run", credentials: true, webhook: false } },
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AdminWhatsAppRoute", () => {
  it("renders channel status, the list, user contacts and recent deliveries", async () => {
    renderRoute();
    expect(await screen.findByText("Commissioner for Health")).toBeInTheDocument();
    expect(screen.getByText(/Scheduled jobs record each message/)).toBeInTheDocument();
    expect(screen.getAllByText("Dry run")).toHaveLength(2);
    expect(screen.getByText(/Meta credentials: set\. Webhook .*: not set\./)).toBeInTheDocument();
    expect(screen.getByText("Commissioner for Health")).toBeInTheDocument();
    expect(screen.getAllByText("+234 803 123 4567").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Executive summary")).toHaveLength(2);
    expect(screen.getByText("None")).toBeInTheDocument();
    expect(screen.getByText("Deactivated")).toBeInTheDocument();
    expect(screen.getByText(/Replied STOP/)).toBeInTheDocument();
    expect(screen.getByText("Musa Desk")).toBeInTheDocument();
    expect(screen.getByText("Template not approved")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/whatsapp/status", {
      headers: { Authorization: "Bearer tok" },
    });
  });

  it("shows empty states, unknown status and load errors", async () => {
    db.listListContacts.mockResolvedValue([]);
    db.listUserContacts.mockResolvedValue([]);
    db.listRecentWhatsAppDeliveries.mockResolvedValue([]);
    fetchRoutes = { "/api/admin/whatsapp/status": { status: 500, body: {} } };
    renderRoute();
    expect(await screen.findByText("No one is on the list yet.")).toBeInTheDocument();
    expect(screen.getByText("No platform user has added a WhatsApp number yet.")).toBeInTheDocument();
    expect(screen.getByText("No WhatsApp messages recorded yet.")).toBeInTheDocument();
    expect(screen.getByText("Status unknown.")).toBeInTheDocument();
    cleanup();

    db.listListContacts.mockRejectedValue(new Error("permission denied"));
    renderRoute();
    expect(await screen.findByText("permission denied")).toBeInTheDocument();
    expect(screen.getByText("WhatsApp recipients could not be loaded")).toBeInTheDocument();
  });

  it("adds a recipient only once name and a valid phone are given", async () => {
    db.createListContact.mockResolvedValue({});
    renderRoute();
    await screen.findByText("Commissioner for Health");
    fireEvent.click(screen.getByRole("button", { name: /add recipient/i }));
    const dialog = screen.getByRole("dialog");
    const save = within(dialog).getByRole("button", { name: "Add recipient" });
    expect(save).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: " New Commissioner " } });
    fireEvent.change(within(dialog).getByLabelText("WhatsApp number"), { target: { value: "abc" } });
    expect(within(dialog).getByText("This is not a valid phone number.")).toBeInTheDocument();
    expect(save).toBeDisabled();

    fireEvent.change(within(dialog).getByLabelText("WhatsApp number"), { target: { value: "0803 765 4321" } });
    expect(within(dialog).getByText("+234 803 765 4321")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Role"), { target: { value: "system_admin" } });
    fireEvent.change(within(dialog).getByLabelText("Title (optional)"), { target: { value: "ICT" } });
    fireEvent.change(within(dialog).getByLabelText("Date they agreed"), { target: { value: "2026-11-15" } });
    fireEvent.change(within(dialog).getByLabelText("How they agreed (optional)"), { target: { value: "Email" } });
    fireEvent.click(within(dialog).getByLabelText(/Quarter published/));
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Recipient added."));
    expect(db.createListContact).toHaveBeenCalledWith(
      expect.anything(),
      {
        list_role: "system_admin",
        name: "New Commissioner",
        title: "ICT",
        phone_e164: "+2348037654321",
        consent_at: new Date("2026-11-15T12:00:00+01:00").toISOString(),
        consent_note: "Email",
        executive_summary: true,
        quarter_published: false,
      },
      "user-1",
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("edits a recipient and reports save errors", async () => {
    db.updateListContact.mockRejectedValueOnce(new Error("duplicate phone")).mockResolvedValueOnce({});
    renderRoute();
    await screen.findByText("Commissioner for Health");
    fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Edit recipient" })).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Name")).toHaveValue("Dr Commissioner");
    expect(within(dialog).getByLabelText("WhatsApp number")).toHaveValue("+234 803 123 4567");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("duplicate phone"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Recipient updated."));
    expect(db.updateListContact).toHaveBeenLastCalledWith(
      expect.anything(),
      "c-1",
      expect.objectContaining({ name: "Dr Commissioner", phone_e164: "+2348031234567" }),
    );
  });

  it("cancels the dialog", async () => {
    renderRoute();
    await screen.findByText("Commissioner for Health");
    fireEvent.click(screen.getByRole("button", { name: /add recipient/i }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("deactivates, reactivates and removes recipients", async () => {
    db.updateListContact.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("rls"));
    db.deleteListContact.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("in use"));
    const confirmSpy = vi.spyOn(window, "confirm");
    renderRoute();
    await screen.findByText("Commissioner for Health");

    fireEvent.click(screen.getAllByRole("button", { name: "Deactivate" })[0]);
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith(
        "Recipient deactivated. Nothing will be sent to them.",
      ),
    );
    expect(db.updateListContact).toHaveBeenCalledWith(expect.anything(), "c-1", { active: false });

    fireEvent.click(screen.getByRole("button", { name: "Reactivate" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("rls"));

    confirmSpy.mockReturnValueOnce(false);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    expect(db.deleteListContact).not.toHaveBeenCalled();

    confirmSpy.mockReturnValueOnce(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[0]);
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Recipient removed."));
    expect(db.deleteListContact).toHaveBeenCalledWith(expect.anything(), "c-1");

    confirmSpy.mockReturnValueOnce(true);
    fireEvent.click(screen.getAllByRole("button", { name: "Remove" })[1]);
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("in use"));
    confirmSpy.mockRestore();
  });

  it("runs dry-run previews and groups identical messages", async () => {
    fetchRoutes["/api/notifications/executive-summary"] = {
      body: {
        whatsapp: {
          messages: [
            { to: "Dr Commissioner", label: "Commissioner", phone: "+234 803 *** 4567", text: "Summary text" },
            { to: "Sys Admin", label: "System admin", phone: "+234 803 *** 1111", text: "Summary text" },
          ],
          notReached: [{ name: "Stopped Person", label: "Commissioner", reason: "Replied STOP" }],
          error: "Template missing",
        },
      },
    };
    fetchRoutes["/api/notifications/quarter-published"] = {
      body: { report: null, whatsapp: { messages: [], notReached: [] } },
    };
    fetchRoutes["/api/notifications/monthly-reminders"] = {
      body: { quarterPublished: true, whatsapp: { messages: [{ to: "A", label: "MDA", phone: "x", text: "Remind" }], notReached: [] } },
    };
    renderRoute();
    await screen.findByText("Commissioner for Health");

    fireEvent.change(screen.getByLabelText("Run date"), { target: { value: "2026-12-07" } });
    fireEvent.click(screen.getByRole("button", { name: "Monthly executive summary" }));
    expect(await screen.findByText("Monthly executive summary: 2 messages")).toBeInTheDocument();
    expect(screen.getAllByText("Summary text")).toHaveLength(1);
    expect(screen.getByText("Template missing")).toBeInTheDocument();
    expect(screen.getByText("Not reached on WhatsApp (1)")).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([url]) => url === "/api/notifications/executive-summary")!;
    expect(JSON.parse(String(call[1]?.body))).toEqual({ dryRun: true, runDate: "2026-12-07" });

    fireEvent.click(screen.getByRole("button", { name: "Quarter published" }));
    expect(await screen.findByText(/No newly published quarter to announce/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Monthly reminder" }));
    expect(await screen.findByText("This quarter is published, so no reminders are sent.")).toBeInTheDocument();
    expect(screen.getByText("Monthly reminder: 1 message")).toBeInTheDocument();
  });

  it("toasts preview failures and expired sessions", async () => {
    fetchRoutes["/api/notifications/executive-summary"] = { status: 403, body: { error: "Forbidden" } };
    fetchRoutes["/api/notifications/quarter-published"] = { status: 500, body: {} };
    renderRoute();
    await screen.findByText("Commissioner for Health");
    fireEvent.click(screen.getByRole("button", { name: "Monthly executive summary" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Forbidden"));
    fireEvent.click(screen.getByRole("button", { name: "Quarter published" }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Preview failed (500)"));
    getSession.mockResolvedValueOnce({ data: { session: null } });
    fireEvent.click(screen.getByRole("button", { name: "Monthly reminder" }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith("Your session has expired. Sign in again."),
    );
  });
});
