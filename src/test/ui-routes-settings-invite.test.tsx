import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { NotificationSettingsRoute, whatsAppOptionsFor } from "@/routes/notification-settings";
import { AcceptInviteRoute } from "@/routes/accept-invite";
import {
  adminProfile,
  makeProfile,
  mdaSubmitterProfile,
  mdaViewerProfile,
  renderWithAuth,
} from "@/test/helpers/ui";
import { supabaseState } from "@/test/helpers/supabase-e";
import { configure as configureRtl } from "@testing-library/react";

// Under a fully parallel suite run, async UI updates can exceed RTL's 1s default.
configureRtl({ asyncUtilTimeout: 5000 });

vi.mock("@/lib/supabase", async () => (await import("@/test/helpers/supabase-e")).supabaseModuleMock);
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: vi.fn() }),
  usePathname: () => "/auth/accept-invite",
  useSearchParams: () => nav.params,
}));

const prefsDb = vi.hoisted(() => ({
  getNotificationPreferences: vi.fn(),
  saveNotificationPreferences: vi.fn(),
}));
vi.mock("@/lib/db/notification-preferences", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...prefsDb,
}));
const waDb = vi.hoisted(() => ({
  getOwnWhatsAppContact: vi.fn(),
  removeOwnWhatsAppNumber: vi.fn(),
  saveOwnWhatsAppNumber: vi.fn(),
}));
vi.mock("@/lib/db/whatsapp-contacts", () => waDb);

const prefs = {
  entry_comment_emails: true,
  monthly_reminder_emails: false,
  executive_summary_emails: true,
  whatsapp_executive_summary: true,
  whatsapp_monthly_reminder: true,
  whatsapp_quarter_published: false,
};
const activeContact = {
  phone_e164: "+2348031234567",
  active: true,
  opted_out_at: null,
  consent_at: "2026-11-06T10:00:00Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  supabaseState.configured = true;
  prefsDb.getNotificationPreferences.mockResolvedValue(prefs);
  prefsDb.saveNotificationPreferences.mockResolvedValue(undefined);
  waDb.getOwnWhatsAppContact.mockResolvedValue(null);
  waDb.saveOwnWhatsAppNumber.mockResolvedValue(undefined);
  waDb.removeOwnWhatsAppNumber.mockResolvedValue(undefined);
});
afterEach(() => cleanup());

describe("NotificationSettingsRoute", () => {
  it("shows admin options, toggles an email preference and saves", async () => {
    renderWithAuth(<NotificationSettingsRoute />, { profile: adminProfile() });
    const summary = await screen.findAllByRole("switch", { name: "Monthly executive summary" });
    expect(screen.getByText(/When an MDA user replies on an entry you commented on\./)).toBeInTheDocument();
    // WhatsApp switches are disabled until a number is active.
    expect(summary[1]).toBeDisabled();
    fireEvent.click(summary[0]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Email turned off."));
    expect(prefsDb.saveNotificationPreferences).toHaveBeenCalledWith(expect.anything(), "user-1", { ...prefs, executive_summary_emails: false });
  });

  it("reverts a toggle when saving fails", async () => {
    prefsDb.saveNotificationPreferences.mockRejectedValueOnce(new Error("RLS")).mockRejectedValueOnce("x");
    waDb.getOwnWhatsAppContact.mockResolvedValue(activeContact);
    renderWithAuth(<NotificationSettingsRoute />, { profile: mdaSubmitterProfile() });
    const reminder = (await screen.findAllByRole("switch", { name: "Monthly reminder" }))[0];
    expect(reminder).toHaveAttribute("aria-checked", "false");
    fireEvent.click(reminder);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("RLS"));
    expect(reminder).toHaveAttribute("aria-checked", "false");
    const published = screen.getByRole("switch", { name: "Quarter published" });
    fireEvent.click(published);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Could not save your notification settings."));
    prefsDb.saveNotificationPreferences.mockResolvedValue(undefined);
    fireEvent.click(screen.getAllByRole("switch", { name: "Monthly reminder" })[1]);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("WhatsApp message turned off."));
  });

  it("validates and saves a WhatsApp number with consent", async () => {
    waDb.getOwnWhatsAppContact.mockResolvedValueOnce(null).mockResolvedValue(activeContact);
    renderWithAuth(<NotificationSettingsRoute />, { profile: mdaViewerProfile() });
    const input = await screen.findByLabelText("WhatsApp number");
    // MDA viewers get only the remarks email and quarter-published WhatsApp.
    expect(screen.queryByRole("switch", { name: "Monthly reminder" })).toBeNull();
    expect(screen.getByText("When a Viewer or Admin comments on an entry from your MDA.")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "12345678abc" } });
    expect(screen.getByText(/This is not a valid phone number/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "0803 123 4567" } });
    expect(screen.getByText("Messages will go to +234 803 123 4567.")).toBeInTheDocument();
    const save = screen.getByRole("button", { name: "Save number" });
    expect(save).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(save);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("WhatsApp number saved."));
    expect(waDb.saveOwnWhatsAppNumber).toHaveBeenCalledWith(expect.anything(), "user-1", "+2348031234567");
    expect(await screen.findByText("+234 803 123 4567")).toBeInTheDocument();
  });

  it("changes, cancels and removes an active number", async () => {
    waDb.getOwnWhatsAppContact.mockResolvedValue(activeContact);
    waDb.removeOwnWhatsAppNumber.mockRejectedValueOnce(new Error("locked"));
    renderWithAuth(<NotificationSettingsRoute />, { profile: makeProfile("reviewer") });
    fireEvent.click(await screen.findByRole("button", { name: "Change number" }));
    expect(screen.getByLabelText("WhatsApp number")).toHaveValue("+234 803 123 4567");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Change number" }));
    waDb.saveOwnWhatsAppNumber.mockRejectedValueOnce(new Error("dup"));
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Save new number" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("dup"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove number" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("locked"));
    fireEvent.click(screen.getByRole("button", { name: "Remove number" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(expect.stringMatching(/WhatsApp number removed/)));
    expect(await screen.findByLabelText("WhatsApp number")).toHaveValue("");
  });

  it("re-consents after a STOP reply", async () => {
    waDb.getOwnWhatsAppContact.mockResolvedValue({ ...activeContact, opted_out_at: "2026-11-20T10:00:00Z" });
    renderWithAuth(<NotificationSettingsRoute />, { profile: adminProfile() });
    expect(await screen.findByText("WhatsApp messages are off")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Turn WhatsApp messages back on" });
    expect(button).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(button);
    await waitFor(() => expect(waDb.saveOwnWhatsAppNumber).toHaveBeenCalledWith(expect.anything(), "user-1", "+2348031234567"));
  });

  it("falls back to defaults when loading fails", async () => {
    prefsDb.getNotificationPreferences.mockRejectedValue(new Error("prefs down"));
    waDb.getOwnWhatsAppContact.mockRejectedValue("x");
    renderWithAuth(<NotificationSettingsRoute />, { profile: makeProfile("facility_user") });
    expect(await screen.findByText(/prefs down|Could not load your WhatsApp number/)).toBeInTheDocument();
    expect(await screen.findByLabelText("WhatsApp number")).toBeInTheDocument();
  });

  it("maps WhatsApp options by role", () => {
    expect(whatsAppOptionsFor("admin", false).map((o) => o.key)).toEqual(["whatsapp_executive_summary", "whatsapp_quarter_published"]);
    expect(whatsAppOptionsFor("mda_user", false).map((o) => o.key)).toEqual(["whatsapp_monthly_reminder", "whatsapp_quarter_published"]);
    expect(whatsAppOptionsFor("mda_user", true).map((o) => o.key)).toEqual(["whatsapp_quarter_published"]);
  });
});

function authMock(overrides: Record<string, unknown> = {}) {
  return {
    auth: {
      verifyOtp: vi.fn().mockResolvedValue({ data: { session: { user: { email: "new@example.gov.ng" } } }, error: null }),
      getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      updateUser: vi.fn().mockResolvedValue({ error: null }),
      ...overrides,
    },
  };
}

describe("AcceptInviteRoute", () => {
  it("verifies the token, validates passwords and activates", async () => {
    const client = authMock();
    supabaseState.client = client;
    nav.params = new URLSearchParams("token_hash=tok");
    render(<AcceptInviteRoute />);
    expect(screen.getByText("Verifying your link…")).toBeInTheDocument();
    expect(await screen.findByText("new@example.gov.ng")).toBeInTheDocument();
    expect(client.auth.verifyOtp).toHaveBeenCalledWith({ type: "recovery", token_hash: "tok" });
    const pw = screen.getByLabelText("New password");
    const confirm = screen.getByLabelText("Confirm password");
    fireEvent.change(pw, { target: { value: "short" } });
    fireEvent.change(confirm, { target: { value: "short" } });
    fireEvent.click(screen.getByRole("button", { name: "Activate account" }));
    expect(await screen.findByText("Password must be at least 8 characters.")).toBeInTheDocument();
    fireEvent.change(pw, { target: { value: "longenough1" } });
    fireEvent.click(screen.getByRole("button", { name: "Activate account" }));
    expect(await screen.findByText("Passwords do not match.")).toBeInTheDocument();
    fireEvent.change(confirm, { target: { value: "longenough1" } });
    client.auth.updateUser.mockResolvedValueOnce({ error: { message: "Weak password" } });
    fireEvent.click(screen.getByRole("button", { name: "Activate account" }));
    expect(await screen.findByText("Weak password")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Activate account" }));
    await waitFor(() => expect(nav.replace).toHaveBeenCalledWith("/"));
    expect(client.auth.updateUser).toHaveBeenLastCalledWith({ password: "longenough1" });
    expect(toast.success).toHaveBeenCalled();
  });

  it("reuses an existing session for reset links when the token was consumed", async () => {
    supabaseState.client = authMock({
      verifyOtp: vi.fn().mockResolvedValue({ data: { session: null }, error: { message: "used" } }),
      getSession: vi.fn().mockResolvedValue({ data: { session: { user: {} } } }),
    });
    nav.params = new URLSearchParams("token_hash=tok&kind=reset");
    render(<AcceptInviteRoute />);
    expect(screen.getByText("Reset your password")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Save new password" })).toBeInTheDocument();
  });

  it("reports invalid, missing and unconfigured links", async () => {
    supabaseState.client = authMock({
      verifyOtp: vi.fn().mockResolvedValue({ data: { session: null }, error: { message: "Token expired" } }),
    });
    nav.params = new URLSearchParams("token_hash=tok");
    render(<AcceptInviteRoute />);
    expect(await screen.findByText("Token expired")).toBeInTheDocument();
    cleanup();
    supabaseState.client = authMock({ verifyOtp: vi.fn().mockResolvedValue({ data: { session: null }, error: null }) });
    render(<AcceptInviteRoute />);
    expect(await screen.findByText(/invalid or has expired/)).toBeInTheDocument();
    cleanup();
    nav.params = new URLSearchParams();
    render(<AcceptInviteRoute />);
    expect(await screen.findByText(/missing its security token/)).toBeInTheDocument();
    cleanup();
    supabaseState.configured = false;
    render(<AcceptInviteRoute />);
    expect(await screen.findAllByText("Supabase environment is not configured.")).toHaveLength(1);
    expect(screen.getByText("Supabase environment is not configured")).toBeInTheDocument();
  });
});
