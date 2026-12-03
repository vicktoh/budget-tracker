import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserDirectory } from "@/components/admin/user-directory";
import type { AdminUserRecord } from "@/lib/admin/users";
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

const mdas = [
  { id: "mda-a", name: "MDA Alpha", abbreviation: "ALP" },
  { id: "mda-b", name: "MDA Beta", abbreviation: null },
];
const lgas = [
  { id: "lga-1", name: "Dala" },
  { id: "lga-2", name: "Fagge" },
];
const facilities = [
  { id: "fac-1", name: "Dala PHC", lga_id: "lga-1" },
  { id: "fac-2", name: "Fagge PHC", lga_id: "lga-2" },
];

const users: AdminUserRecord[] = [
  {
    id: "u-admin",
    email: "admin@example.gov.ng",
    full_name: "Ada Admin",
    role: "admin",
    memberships: [],
    facility_assignments: [],
  },
  {
    id: "u-rev",
    email: "rev@example.gov.ng",
    full_name: "Rita Reviewer",
    role: "reviewer",
    memberships: [],
    facility_assignments: [],
  },
  {
    id: "u-mda",
    email: "mda@example.gov.ng",
    full_name: "Musa Desk",
    role: "mda_user",
    memberships: [
      { mda_id: "mda-a", membership_role: "funding_submitter", mda_name: "MDA Alpha", mda_abbreviation: "ALP" },
      { mda_id: "mda-a", membership_role: "expenditure_submitter", mda_name: "MDA Alpha", mda_abbreviation: "ALP" },
      { mda_id: "mda-b", membership_role: "viewer", mda_name: "MDA Beta", mda_abbreviation: null },
    ],
    facility_assignments: [],
  },
  {
    id: "u-none",
    email: "none@example.gov.ng",
    full_name: null,
    role: "mda_user",
    memberships: [],
    facility_assignments: [],
  },
  {
    id: "u-fac",
    email: "fac@example.gov.ng",
    full_name: "Fati Facility",
    role: "facility_user",
    memberships: [],
    facility_assignments: [
      { facility_id: "fac-1", facility_name: "Dala PHC", mda_id: "mda-a", mda_name: "MDA Alpha", mda_abbreviation: "ALP" },
    ],
  },
];

type Route = (url: string, init?: RequestInit) => { status?: number; body: unknown };
let routes: Route;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  const { status = 200, body } = routes(url, init);
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
});

function lastCall(match: string) {
  const call = [...fetchMock.mock.calls].reverse().find(([url]) => String(url).includes(match));
  return call ? { url: call[0], init: call[1], body: JSON.parse(String(call[1]?.body ?? "null")) } : null;
}

function renderDirectory(props: Partial<React.ComponentProps<typeof UserDirectory>> = {}) {
  const onCreateClick = vi.fn();
  render(
    <UserDirectory
      facilities={facilities}
      lgas={lgas}
      loadingReference={false}
      mdas={mdas}
      onCreateClick={onCreateClick}
      {...props}
    />,
  );
  return { onCreateClick };
}

async function openManage(name: string) {
  const row = (await screen.findByText(name)).closest("tr")!;
  fireEvent.click(within(row).getByRole("button", { name: /manage/i }));
  return screen.getByRole("dialog");
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  getSession.mockResolvedValue({ data: { session: { access_token: "tok" } } });
  routes = () => ({ body: { users } });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("UserDirectory listing", () => {
  it("loads users with the bearer token and summarises each role", async () => {
    const { onCreateClick } = renderDirectory();
    expect(await screen.findByText("Ada Admin")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/users", {
      headers: { Authorization: "Bearer tok" },
    });
    expect(screen.getByText("Global access")).toBeInTheDocument();
    expect(screen.getByText("Reviews all MDAs")).toBeInTheDocument();
    expect(screen.getByText("Funding · 1")).toBeInTheDocument();
    expect(screen.getByText("Expenditure · 1")).toBeInTheDocument();
    expect(screen.getByText("View only · 1")).toBeInTheDocument();
    expect(screen.getByText("No grants")).toBeInTheDocument();
    expect(screen.getByText("Unnamed user")).toBeInTheDocument();
    expect(screen.getByText("1 facility · ALP")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /add user/i }));
    expect(onCreateClick).toHaveBeenCalled();
  });

  it("filters by search text and role", async () => {
    renderDirectory();
    await screen.findByText("Ada Admin");
    fireEvent.change(screen.getByLabelText("Search directory"), {
      target: { value: "rita" },
    });
    expect(screen.getByText("Rita Reviewer")).toBeInTheDocument();
    expect(screen.queryByText("Ada Admin")).toBeNull();
    fireEvent.change(screen.getByLabelText("Search directory"), {
      target: { value: "zzz" },
    });
    expect(screen.getByText("No users match")).toBeInTheDocument();
    expect(screen.getByText("Try a different search or role filter.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Search directory"), { target: { value: "" } });

    fireEvent.click(screen.getByRole("button", { name: "Role" }));
    fireEvent.click(screen.getByRole("option", { name: "Facility User" }));
    expect(screen.getByText("Fati Facility")).toBeInTheDocument();
    expect(screen.queryByText("Musa Desk")).toBeNull();
  });

  it("shows an empty-directory hint", async () => {
    routes = () => ({ body: { users: [] } });
    renderDirectory();
    expect(
      await screen.findByText("Provision the first account from the Create user tab."),
    ).toBeInTheDocument();
  });

  it("reports an expired session, API errors and thrown errors", async () => {
    getSession.mockResolvedValueOnce({ data: { session: null } });
    renderDirectory();
    expect(await screen.findByText("Your session expired. Sign in again.")).toBeInTheDocument();

    routes = () => ({ status: 403, body: { error: "Admins only" } });
    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(await screen.findByText("Admins only")).toBeInTheDocument();

    routes = () => {
      throw new Error("offline");
    };
    fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(await screen.findByText("offline")).toBeInTheDocument();
  });
});

describe("ManageUserAccessSheet", () => {
  it("saves role and grant changes for an MDA user", async () => {
    renderDirectory();
    const sheet = await openManage("Musa Desk");
    expect(within(sheet).getByRole("heading", { name: "Musa Desk" })).toBeInTheDocument();
    expect(within(sheet).getByText("Funding-entry access")).toBeInTheDocument();

    fireEvent.change(within(sheet).getByLabelText("Full name"), {
      target: { value: "Musa Desk Officer" },
    });
    // Toggle Beta into funding grants via its checkbox in the first picker.
    const fundingPicker = within(sheet).getByText("Funding-entry access").closest("div.rounded-md")!;
    fireEvent.click(within(fundingPicker as HTMLElement).getByLabelText("MDA Beta"));
    // Clear expenditure grants.
    const expPicker = within(sheet).getByText("Expenditure-entry access").closest("div.rounded-md")!;
    fireEvent.click(within(expPicker as HTMLElement).getByRole("button", { name: "Clear" }));
    // Select all view grants.
    const viewPicker = within(sheet).getByText("View-only access").closest("div.rounded-md")!;
    fireEvent.click(within(viewPicker as HTMLElement).getByRole("button", { name: "Select all" }));

    const updated = { ...users[2], full_name: "Musa Desk Officer" };
    routes = (_url, init) =>
      init?.method === "PATCH" ? { body: { user: updated } } : { body: { users } };
    fireEvent.click(within(sheet).getByRole("button", { name: "Save access" }));

    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Updated access for mda@example.gov.ng."),
    );
    const call = lastCall("/api/admin/users/u-mda")!;
    expect(call.init?.method).toBe("PATCH");
    expect(call.body).toEqual({
      full_name: "Musa Desk Officer",
      role: "mda_user",
      mda_id: null,
      facility_ids: [],
      funding_mda_ids: ["mda-a", "mda-b"],
      expenditure_mda_ids: [],
      view_mda_ids: ["mda-a", "mda-b"],
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByText("Musa Desk Officer")).toBeInTheDocument();
  });

  it("switching to admin clears grants and shows the global note", async () => {
    renderDirectory();
    const sheet = await openManage("Musa Desk");
    fireEvent.click(within(sheet).getByRole("button", { name: "Role" }));
    fireEvent.click(within(sheet).getByRole("option", { name: "Admin" }));
    expect(within(sheet).getByText("Admin accounts are global")).toBeInTheDocument();
    expect(within(sheet).queryByText("Funding-entry access")).toBeNull();

    routes = () => ({ status: 400, body: { error: "Cannot demote yourself" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save access" }));
    expect(await within(sheet).findByText("Cannot demote yourself")).toBeInTheDocument();
    expect(lastCall("/api/admin/users/u-mda")!.body).toMatchObject({
      role: "admin",
      funding_mda_ids: [],
      view_mda_ids: [],
    });
  });

  it("shows the viewer note and reports save failures", async () => {
    renderDirectory();
    const sheet = await openManage("Rita Reviewer");
    expect(within(sheet).getByText(/no per-MDA selection needed/)).toBeInTheDocument();

    getSession.mockResolvedValueOnce({ data: { session: null } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Save access" }));
    expect(await within(sheet).findByText("Your session expired. Sign in again.")).toBeInTheDocument();

    routes = () => {
      throw new Error("socket hang up");
    };
    fireEvent.click(within(sheet).getByRole("button", { name: "Save access" }));
    expect(await within(sheet).findByText("socket hang up")).toBeInTheDocument();

    fireEvent.click(within(sheet).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("edits facility assignments for a facility user", async () => {
    renderDirectory();
    const sheet = await openManage("Fati Facility");
    expect(within(sheet).getByText("Assigned facilities")).toBeInTheDocument();
    expect(within(sheet).getByText("Fagge PHC")).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole("button", { name: "Filter by LGA" }));
    fireEvent.click(within(sheet).getByRole("option", { name: "Fagge" }));
    expect(within(sheet).queryByText("Dala PHC")).toBeNull();
    fireEvent.click(within(sheet).getByLabelText("Fagge PHC"));

    fireEvent.click(within(sheet).getByRole("button", { name: "Reporting MDA" }));
    fireEvent.click(within(sheet).getByRole("option", { name: "MDA Beta" }));

    routes = (_url, init) =>
      init?.method === "PATCH" ? { body: { user: users[4] } } : { body: { users } };
    fireEvent.click(within(sheet).getByRole("button", { name: "Save access" }));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalled());
    expect(lastCall("/api/admin/users/u-fac")!.body).toMatchObject({
      role: "facility_user",
      mda_id: "mda-b",
      facility_ids: ["fac-1", "fac-2"],
      funding_mda_ids: [],
    });
  });

  it("sends invite and reset emails and handles delivery failures", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderDirectory();
    const sheet = await openManage("Musa Desk");

    routes = () => ({ body: { invite: { email_sent: true } } });
    fireEvent.click(within(sheet).getByRole("button", { name: /resend invite email/i }));
    await waitFor(() =>
      expect(toastMock.success).toHaveBeenCalledWith("Invite email sent to mda@example.gov.ng."),
    );
    expect(lastCall("/invite")!.body).toEqual({ kind: "invite" });

    routes = () => ({
      body: {
        invite: {
          email_sent: false,
          email_error: "Mailbox full",
          action_link: "https://example.test/link",
        },
      },
    });
    fireEvent.click(within(sheet).getByRole("button", { name: /email password reset link/i }));
    expect(await within(sheet).findByText("Mailbox full")).toBeInTheDocument();
    expect(lastCall("/invite")!.body).toEqual({ kind: "reset" });
    fireEvent.click(within(sheet).getByRole("button", { name: /copy link/i }));
    expect(writeText).toHaveBeenCalledWith("https://example.test/link");
    expect(toastMock.success).toHaveBeenCalledWith("Link copied.");

    routes = () => ({ status: 500, body: { error: "SMTP down" } });
    fireEvent.click(within(sheet).getByRole("button", { name: /resend invite email/i }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("SMTP down"));

    getSession.mockResolvedValueOnce({ data: { session: null } });
    fireEvent.click(within(sheet).getByRole("button", { name: /resend invite email/i }));
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith("Your session expired. Sign in again."),
    );

    routes = () => {
      throw new Error("dns");
    };
    fireEvent.click(within(sheet).getByRole("button", { name: /resend invite email/i }));
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("dns"));
  });

  it("resets a password manually and validates its length", async () => {
    renderDirectory();
    const sheet = await openManage("Musa Desk");
    const input = within(sheet).getByLabelText("Temporary password") as HTMLInputElement;
    expect(input.value.length).toBeGreaterThanOrEqual(8);
    const before = input.value;
    fireEvent.click(within(sheet).getByRole("button", { name: /regenerate/i }));
    expect(input.value).not.toBe(before);

    fireEvent.change(input, { target: { value: "short" } });
    expect(within(sheet).getByRole("button", { name: "Reset password" })).toBeDisabled();

    fireEvent.change(input, { target: { value: "  Temp-Pass-123  " } });
    routes = () => ({ status: 400, body: { error: "Weak password" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Reset password" }));
    expect(await within(sheet).findByText("Weak password")).toBeInTheDocument();

    routes = () => ({ body: { email: "mda@example.gov.ng" } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Reset password" }));
    expect(await within(sheet).findByText("Password: Temp-Pass-123")).toBeInTheDocument();
    expect(lastCall("/reset-password")!.body).toEqual({ password: "Temp-Pass-123" });
    expect(toastMock.success).toHaveBeenCalledWith("Reset password for mda@example.gov.ng.");

    fireEvent.click(within(sheet).getByRole("button", { name: "Set another password" }));
    expect(within(sheet).getByLabelText("Temporary password")).toBeInTheDocument();

    getSession.mockResolvedValueOnce({ data: { session: null } });
    fireEvent.click(within(sheet).getByRole("button", { name: "Reset password" }));
    expect(await within(sheet).findByText("Your session expired. Sign in again.")).toBeInTheDocument();

    routes = () => {
      throw new Error("timeout");
    };
    fireEvent.click(within(sheet).getByRole("button", { name: "Reset password" }));
    expect(await within(sheet).findByText("timeout")).toBeInTheDocument();
  });
});
