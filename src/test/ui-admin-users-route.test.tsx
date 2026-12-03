import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminUsersRoute } from "@/routes/admin-users";
import { MDA_GRANT_REQUIRED_MESSAGE } from "@/lib/admin/user-access";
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

vi.mock("@/lib/db/reference-data", () => ({
  listMdas: vi.fn().mockResolvedValue([
    { id: "mda-a", name: "MDA Alpha", abbreviation: "ALP" },
    { id: "mda-b", name: "MDA Beta", abbreviation: null },
  ]),
  listLgas: vi.fn().mockResolvedValue([{ id: "lga-1", name: "Dala" }]),
  listFacilities: vi.fn().mockResolvedValue([
    { id: "fac-1", name: "Dala PHC", lga_id: "lga-1" },
  ]),
}));

type Reply = { status?: number; body: unknown } | Error;
let postReply: Reply;
const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
  if (init?.method === "POST") {
    if (postReply instanceof Error) throw postReply;
    const { status = 200, body } = postReply;
    return { ok: status < 300, status, json: async () => body } as Response;
  }
  return { ok: true, status: 200, json: async () => ({ users: [] }) } as Response;
});

function postBody() {
  const call = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
  return call ? JSON.parse(String(call[1]!.body)) : null;
}

async function openCreate() {
  render(<AdminUsersRoute />);
  // Wait for reference data so the submit button is enabled.
  await screen.findByText("Provision the first account from the Create user tab.");
  fireEvent.click(screen.getByRole("button", { name: /add user/i }));
  await screen.findByRole("heading", { name: /create a user/i });
}

function pickRole(label: string) {
  fireEvent.click(document.getElementById("role")!);
  fireEvent.click(screen.getByRole("option", { name: label }));
}

function fillIdentity() {
  fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "New Person" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "new@example.gov.ng" } });
}

function submit() {
  fireEvent.click(screen.getByRole("button", { name: "Create user" }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  getSession.mockResolvedValue({ data: { session: { access_token: "tok" } } });
  postReply = { body: { invite: { email_sent: true } } };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AdminUsersRoute create user", () => {
  it("requires a reporting MDA and facility for facility users, then creates via invite", async () => {
    await openCreate();
    fillIdentity();
    submit();
    expect(
      await screen.findByText("Facility users need a reporting MDA and at least one facility."),
    ).toBeInTheDocument();
    expect(postBody()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Reporting MDA" }));
    fireEvent.click(screen.getByRole("option", { name: "ALP — MDA Alpha" }));
    fireEvent.click(screen.getByLabelText("Dala PHC"));
    submit();

    expect(await screen.findByText("Invite sent")).toBeInTheDocument();
    expect(postBody()).toEqual({
      full_name: "New Person",
      email: "new@example.gov.ng",
      role: "facility_user",
      mda_id: "mda-a",
      facility_ids: ["fac-1"],
      funding_mda_ids: [],
      expenditure_mda_ids: [],
      view_mda_ids: [],
    });
    expect(toastMock.success).toHaveBeenCalledWith(
      expect.stringContaining("account for new@example.gov.ng."),
    );
    // Form resets after success.
    expect(screen.getByLabelText("Email")).toHaveValue("");
  });

  it("requires at least one grant for MDA users and sends the selected grants", async () => {
    await openCreate();
    fillIdentity();
    pickRole("MDA User");
    submit();
    expect(await screen.findByText(MDA_GRANT_REQUIRED_MESSAGE)).toBeInTheDocument();

    const viewPicker = screen.getByText("View-only access").closest("div.rounded-md") as HTMLElement;
    fireEvent.click(within(viewPicker).getByLabelText("MDA Beta"));
    postReply = {
      body: {
        invite: { email_sent: false, email_error: "Bounced", action_link: "https://example.test/i" },
      },
    };
    submit();
    expect(
      await screen.findByText("Account created, but the invite email failed"),
    ).toBeInTheDocument();
    expect(screen.getByText(/could not be emailed: Bounced/)).toBeInTheDocument();
    expect(postBody()).toMatchObject({ role: "mda_user", view_mda_ids: ["mda-b"], funding_mda_ids: [] });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
    expect(writeText).toHaveBeenCalledWith("https://example.test/i");
  });

  it("creates with a temporary password and validates its length", async () => {
    await openCreate();
    fillIdentity();
    pickRole("Admin");
    fireEvent.click(document.getElementById("provisioning")!);
    fireEvent.click(screen.getByRole("option", { name: "Set a temporary password" }));
    expect(screen.getByText(/No email is sent/)).toBeInTheDocument();

    const input = screen.getByLabelText("Temporary password") as HTMLInputElement;
    const generated = input.value;
    fireEvent.click(screen.getByRole("button", { name: /regenerate/i }));
    expect(input.value).not.toBe(generated);

    fireEvent.change(input, { target: { value: "short" } });
    submit();
    expect(
      await screen.findByText("Temporary password must be at least 8 characters."),
    ).toBeInTheDocument();

    fireEvent.change(input, { target: { value: "Temp-Pass-99" } });
    postReply = { body: {} };
    submit();
    expect(await screen.findByText("Account created")).toBeInTheDocument();
    expect(screen.getByText(/new@example.gov.ng · Temp-Pass-99/)).toBeInTheDocument();
    expect(postBody()).toMatchObject({ role: "admin", password: "Temp-Pass-99" });
  });

  it("shows the resend hint when the invite fails without a link", async () => {
    await openCreate();
    fillIdentity();
    pickRole("Viewer");
    postReply = { body: { invite: { email_sent: false } } };
    submit();
    expect(await screen.findByText(/Use “Manage” in the directory/)).toBeInTheDocument();
  });

  it("surfaces session, API and network failures", async () => {
    await openCreate();
    fillIdentity();
    pickRole("Viewer");

    getSession.mockResolvedValueOnce({ data: { session: null } });
    submit();
    expect(await screen.findByText("Your session expired. Sign in again.")).toBeInTheDocument();

    postReply = { status: 409, body: { error: "Email already registered" } };
    submit();
    expect(await screen.findByText("Email already registered")).toBeInTheDocument();

    postReply = new Error("Network unreachable");
    submit();
    expect(await screen.findByText("Network unreachable")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Create user" })).toBeEnabled());
  });

  it("switches back to the directory tab", async () => {
    await openCreate();
    fireEvent.click(screen.getByRole("tab", { name: "Directory" }));
    expect(screen.getByLabelText("Search directory")).toBeInTheDocument();
  });
});
