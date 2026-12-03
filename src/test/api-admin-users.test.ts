// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, jsonRequest, type FakeSupabase } from "./api-fake-supabase";

const mocks = vi.hoisted(() => ({
  requireAuthenticatedUser: vi.fn(),
  sendAccountActionEmail: vi.fn(),
}));

vi.mock("@/lib/server/auth", () => ({
  requireAuthenticatedUser: mocks.requireAuthenticatedUser,
  createServiceClient: vi.fn(),
}));

vi.mock("@/lib/server/email", () => ({
  sendAccountActionEmail: mocks.sendAccountActionEmail,
}));

import { GET as listUsers, POST as createUser } from "../../app/api/admin/users/route";
import { PATCH as updateUser } from "../../app/api/admin/users/[userId]/route";
import { POST as sendInvite } from "../../app/api/admin/users/[userId]/invite/route";
import { POST as resetPassword } from "../../app/api/admin/users/[userId]/reset-password/route";
import { GET as whatsappStatus } from "../../app/api/admin/whatsapp/status/route";

const ACTOR_ID = "actor-1";
const BASE = "http://localhost:3000";
const AUTH = { Authorization: "Bearer token" };

let fake: FakeSupabase;

/** The admin check reads profiles.select first; queue the actor's role before route reads. */
function actorIs(role: string | null, ...routeProfileSelects: Array<{ data?: unknown; error?: { message: string } | null }>) {
  fake.respond("profiles", "select", { data: role ? { role } : null }, ...routeProfileSelects);
}

function params(userId: string) {
  return { params: Promise.resolve({ userId }) };
}

beforeEach(() => {
  fake = createFakeSupabase();
  mocks.requireAuthenticatedUser.mockReset();
  mocks.requireAuthenticatedUser.mockResolvedValue({
    serviceClient: fake.client,
    user: { id: ACTOR_ID },
  });
  mocks.sendAccountActionEmail.mockReset();
  mocks.sendAccountActionEmail.mockResolvedValue({ sent: true });
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test/");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("admin auth gate (shared by every admin route)", () => {
  it("returns 401 with the auth error message when the session is missing", async () => {
    mocks.requireAuthenticatedUser.mockRejectedValue(new Error("Missing Authorization header"));
    const res = await listUsers(new Request(`${BASE}/api/admin/users`));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Missing Authorization header" });
  });

  it("returns 401 'Unauthorized' when the auth helper throws a non-Error", async () => {
    mocks.requireAuthenticatedUser.mockRejectedValue("nope");
    const res = await whatsappStatus(new Request(`${BASE}/api/admin/whatsapp/status`));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Unauthorized" });
  });

  it("returns 403 when the caller is not an admin", async () => {
    actorIs("reviewer");
    const res = await createUser(jsonRequest(`${BASE}/api/admin/users`, {}, { headers: AUTH }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Only admins can manage users." });
  });

  it("returns 403 when the caller has no profile", async () => {
    actorIs(null);
    const res = await updateUser(jsonRequest(`${BASE}/api/admin/users/u1`, {}, { method: "PATCH" }), params("u1"));
    expect(res.status).toBe(403);
  });

  it("returns 500 when the actor profile lookup fails", async () => {
    fake.respond("profiles", "select", { error: { message: "db down" } });
    const res = await sendInvite(jsonRequest(`${BASE}/x`, {}), params("u1"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "db down" });
  });

  it("rejects reset-password for non-admins", async () => {
    actorIs("mda_user");
    const res = await resetPassword(jsonRequest(`${BASE}/x`, { password: "longenough" }), params("u1"));
    expect(res.status).toBe(403);
    expect(fake.client.auth.admin.updateUserById).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/whatsapp/status", () => {
  it("reports mode and which settings are present, never their values", async () => {
    actorIs("admin");
    vi.stubEnv("WHATSAPP_MODE", "dry_run");
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "secret-token");
    vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "12345");
    vi.stubEnv("WHATSAPP_APP_SECRET", "");
    vi.stubEnv("WHATSAPP_WEBHOOK_VERIFY_TOKEN", "");
    const res = await whatsappStatus(new Request(`${BASE}/api/admin/whatsapp/status`, { headers: AUTH }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ mode: "dry_run", credentials: true, webhook: false });
    expect(JSON.stringify(body)).not.toContain("secret-token");
  });
});

describe("GET /api/admin/users", () => {
  it("lists profiles joined with auth emails and flattens relations", async () => {
    actorIs("admin", {
      data: [
        {
          id: "u1",
          full_name: "Ada",
          role: "mda_user",
          user_mda_memberships: [
            { mda_id: "m1", membership_role: "funding_submitter", mdas: { name: "Ministry of Health", abbreviation: "MOH" } },
            { mda_id: "m2", membership_role: "viewer", mdas: [{ name: "Hospitals Board", abbreviation: null }] },
            { mda_id: "m3", membership_role: "viewer", mdas: null },
          ],
          user_facility_assignments: null,
        },
        {
          id: "u2",
          full_name: "Bala",
          role: "facility_user",
          user_mda_memberships: null,
          user_facility_assignments: [
            { facility_id: "f1", mda_id: "m1", facilities: [{ name: "PHC Ungogo" }], mdas: { name: "Ministry of Health", abbreviation: "MOH" } },
            { facility_id: "f2", mda_id: "m9", facilities: null, mdas: [] },
          ],
        },
      ],
    });
    fake.client.auth.admin.listUsers.mockResolvedValueOnce({
      data: { users: [{ id: "u1", email: "ada@example.test" }, { id: "u3", email: null }] },
      error: null,
    } as never);

    const res = await listUsers(new Request(`${BASE}/api/admin/users`, { headers: AUTH }));
    expect(res.status).toBe(200);
    const { users } = await res.json();
    expect(users).toHaveLength(2);
    expect(users[0]).toEqual({
      id: "u1",
      email: "ada@example.test",
      full_name: "Ada",
      role: "mda_user",
      memberships: [
        { mda_id: "m1", membership_role: "funding_submitter", mda_name: "Ministry of Health", mda_abbreviation: "MOH" },
        { mda_id: "m2", membership_role: "viewer", mda_name: "Hospitals Board", mda_abbreviation: null },
        { mda_id: "m3", membership_role: "viewer", mda_name: "m3", mda_abbreviation: null },
      ],
      facility_assignments: [],
    });
    expect(users[1].email).toBe("unknown@user.local");
    expect(users[1].memberships).toEqual([]);
    expect(users[1].facility_assignments).toEqual([
      { facility_id: "f1", facility_name: "PHC Ungogo", mda_id: "m1", mda_name: "Ministry of Health", mda_abbreviation: "MOH" },
      { facility_id: "f2", facility_name: "f2", mda_id: "m9", mda_name: "m9", mda_abbreviation: null },
    ]);
  });

  it("pages through auth users 200 at a time", async () => {
    actorIs("admin", { data: [{ id: "u250", full_name: "Last", role: "reviewer", user_mda_memberships: [], user_facility_assignments: [] }] });
    const firstPage = Array.from({ length: 200 }, (_, i) => ({ id: `u${i}`, email: `u${i}@example.test` }));
    fake.client.auth.admin.listUsers
      .mockResolvedValueOnce({ data: { users: firstPage }, error: null } as never)
      .mockResolvedValueOnce({ data: { users: [{ id: "u250", email: "last@example.test" }] }, error: null } as never);

    const res = await listUsers(new Request(`${BASE}/api/admin/users`, { headers: AUTH }));
    const { users } = await res.json();
    expect(users[0].email).toBe("last@example.test");
    expect(fake.client.auth.admin.listUsers).toHaveBeenCalledTimes(2);
    expect(fake.client.auth.admin.listUsers).toHaveBeenLastCalledWith({ page: 2, perPage: 200 });
  });

  it("returns 500 when the profiles query fails", async () => {
    actorIs("admin", { error: { message: "profiles exploded" } });
    const res = await listUsers(new Request(`${BASE}/api/admin/users`, { headers: AUTH }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "profiles exploded" });
  });

  it("returns 500 when listing auth users fails", async () => {
    actorIs("admin", { data: [] });
    fake.client.auth.admin.listUsers.mockResolvedValueOnce({ data: null, error: new Error("auth list failed") } as never);
    const res = await listUsers(new Request(`${BASE}/api/admin/users`, { headers: AUTH }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "auth list failed" });
  });

  it("returns a generic 500 message for non-Error failures", async () => {
    actorIs("admin", { data: [] });
    fake.client.auth.admin.listUsers.mockRejectedValueOnce("boom");
    const res = await listUsers(new Request(`${BASE}/api/admin/users`, { headers: AUTH }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Failed to list users." });
  });
});

describe("POST /api/admin/users", () => {
  const valid = {
    full_name: "  New Person ",
    email: " new@example.test ",
    role: "mda_user",
    funding_mda_ids: ["m1"],
    view_mda_ids: ["m1", "m2"],
  };

  function post(body: unknown) {
    return createUser(jsonRequest(`${BASE}/api/admin/users`, body, { headers: AUTH }));
  }

  it.each([
    ["invalid JSON", "{not json", "Request body must be valid JSON."],
    ["missing name", { ...valid, full_name: "  " }, "Full name is required."],
    ["bad email", { ...valid, email: "not-an-email" }, "A valid email is required."],
    ["non-string email", { ...valid, email: 42 }, "A valid email is required."],
    ["short password", { ...valid, password: "short" }, "Temporary password must be at least 8 characters."],
    ["unknown role", { ...valid, role: "superuser" }, "Role must be admin, reviewer, mda_user, or facility_user."],
    ["mda_user without grants", { ...valid, funding_mda_ids: [], view_mda_ids: [] }, "MDA users need funding-entry access, expenditure-entry access, or view-only access to at least one MDA."],
    ["facility user without MDA", { ...valid, role: "facility_user", facility_ids: ["f1"] }, "Facility users require a reporting MDA."],
    ["facility user without facilities", { ...valid, role: "facility_user", mda_id: "m1" }, "Facility users require at least one facility."],
  ])("rejects %s with 400", async (_label, body, message) => {
    actorIs("admin");
    const res = await post(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: message });
    expect(fake.client.auth.admin.createUser).not.toHaveBeenCalled();
  });

  it("creates the user, writes scope and audit, and sends an invite when no password is given", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-1" } }, error: null } as never);
    fake.client.auth.admin.generateLink.mockResolvedValueOnce({
      data: { properties: { hashed_token: "hash/123" } },
      error: null,
    } as never);

    const res = await post(valid);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "created",
      user_id: "new-1",
      email: "new@example.test",
      role: "mda_user",
      invite: { email_sent: true },
    });

    const createArgs = (fake.client.auth.admin.createUser.mock.calls as unknown[][])[0][0] as unknown as Record<string, unknown>;
    expect(createArgs).toMatchObject({ email: "new@example.test", email_confirm: true, user_metadata: { full_name: "New Person" } });
    expect(String(createArgs.password).length).toBeGreaterThanOrEqual(64);

    expect(fake.opsFor("profiles", "insert")[0].payload).toEqual({ id: "new-1", full_name: "New Person", role: "mda_user" });
    expect(fake.opsFor("user_mda_memberships", "delete")).toHaveLength(1);
    expect(fake.opsFor("user_mda_memberships", "insert")[0].payload).toEqual([
      { user_id: "new-1", mda_id: "m1", membership_role: "funding_submitter" },
      { user_id: "new-1", mda_id: "m2", membership_role: "viewer" },
    ]);
    const audit = fake.opsFor("entry_audit_events", "insert")[0].payload as Record<string, unknown>;
    expect(audit).toMatchObject({ event_type: "user_created", entity_id: "new-1", actor_id: ACTOR_ID });
    expect((audit.new_values as Record<string, unknown>).view_mda_ids).toEqual(["m2"]);

    expect(mocks.sendAccountActionEmail).toHaveBeenCalledWith({
      to: "new@example.test",
      fullName: "New Person",
      actionLink: "https://app.example.test/auth/accept-invite?token_hash=hash%2F123&kind=invite",
      kind: "invite",
    });
  });

  it("assigns facilities for a facility user and skips the invite when a password is given", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "fac-1" } }, error: null } as never);

    const res = await post({
      full_name: "Facility",
      email: "fac@example.test",
      password: "manualpass1",
      role: "facility_user",
      mda_id: "m1",
      facility_ids: ["f1", "f2", "f1"],
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.invite).toBeNull();
    expect(((fake.client.auth.admin.createUser.mock.calls as unknown[][])[0][0] as unknown as { password: string }).password).toBe("manualpass1");
    expect(fake.opsFor("user_facility_assignments", "insert")[0].payload).toEqual([
      { user_id: "fac-1", facility_id: "f1", mda_id: "m1" },
      { user_id: "fac-1", facility_id: "f2", mda_id: "m1" },
    ]);
    expect(fake.client.auth.admin.generateLink).not.toHaveBeenCalled();
  });

  it("reports the invite link when the email could not be sent", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-2" } }, error: null } as never);
    fake.client.auth.admin.generateLink.mockResolvedValueOnce({ data: { properties: { hashed_token: "tok" } }, error: null } as never);
    mocks.sendAccountActionEmail.mockResolvedValueOnce({ sent: false, error: "Resend not configured" });

    const body = await (await post({ ...valid, role: "reviewer" })).json();
    expect(body.invite).toEqual({
      email_sent: false,
      action_link: "https://app.example.test/auth/accept-invite?token_hash=tok&kind=invite",
      email_error: "Resend not configured",
    });
  });

  it("reports a failed link generation without failing the create", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-3" } }, error: null } as never);
    fake.client.auth.admin.generateLink.mockResolvedValueOnce({ data: null, error: { message: "rate limited" } } as never);

    const body = await (await post({ ...valid, role: "admin" })).json();
    expect(body.status).toBe("created");
    expect(body.invite).toEqual({ email_sent: false, email_error: "rate limited" });
  });

  it("turns an exception while sending the invite into an invite error", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-4" } }, error: null } as never);
    fake.client.auth.admin.generateLink.mockRejectedValueOnce(new Error("network"));
    const body = await (await post({ ...valid, role: "reviewer" })).json();
    expect(body.invite).toEqual({ email_sent: false, email_error: "network" });

    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-5" } }, error: null } as never);
    fake.client.auth.admin.generateLink.mockRejectedValueOnce("weird");
    actorIs("admin");
    const body2 = await (await post({ ...valid, role: "reviewer" })).json();
    expect(body2.invite).toEqual({ email_sent: false, email_error: "Failed to send the invite email." });
  });

  it("returns 400 when the auth user cannot be created", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: null }, error: { message: "Email already registered" } } as never);
    const res = await post(valid);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Email already registered" });

    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: null }, error: null } as never);
    const res2 = await post(valid);
    expect(await res2.json()).toEqual({ error: "Failed to create auth user." });
  });

  it("rolls back the auth user when the profile insert fails", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-6" } }, error: null } as never);
    fake.client.auth.admin.deleteUser.mockRejectedValueOnce(new Error("ignored"));
    fake.respond("profiles", "insert", { error: { message: "duplicate profile" } });

    const res = await post(valid);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "duplicate profile" });
    expect(fake.client.auth.admin.deleteUser).toHaveBeenCalledWith("new-6");
  });

  it("rolls back the auth user when scope assignment fails", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-7" } }, error: null } as never);
    fake.respond("user_mda_memberships", "insert", { error: { message: "fk violation" } });

    const res = await post(valid);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "fk violation" });
    expect(fake.client.auth.admin.deleteUser).toHaveBeenCalledWith("new-7");
    expect(fake.opsFor("entry_audit_events")).toHaveLength(0);
  });

  it("rolls back when facility assignment fails", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-8" } }, error: null } as never);
    fake.respond("user_facility_assignments", "insert", { error: { message: "bad facility" } });
    const res = await post({ ...valid, role: "facility_user", mda_id: "m1", facility_ids: ["f1"] });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "bad facility" });
    expect(fake.client.auth.admin.deleteUser).toHaveBeenCalledWith("new-8");
  });

  it("still succeeds when the audit insert rejects", async () => {
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-9" } }, error: null } as never);
    fake.respond("entry_audit_events", "insert", () => {
      throw new Error("audit offline");
    });
    const res = await post({ ...valid, password: "manualpass1" });
    expect(res.status).toBe(200);
  });

  it("uses forwarded host headers for the invite link when no app URL is configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    actorIs("admin");
    fake.client.auth.admin.createUser.mockResolvedValueOnce({ data: { user: { id: "new-10" } }, error: null } as never);
    fake.client.auth.admin.generateLink.mockResolvedValueOnce({ data: { properties: { hashed_token: "t" } }, error: null } as never);
    await createUser(
      jsonRequest(`http://0.0.0.0:8080/api/admin/users`, { ...valid, role: "reviewer" }, {
        headers: { ...AUTH, "x-forwarded-host": "kano.example.test, proxy", "x-forwarded-proto": "https" },
      }),
    );
    expect(mocks.sendAccountActionEmail.mock.calls[0][0].actionLink).toMatch(/^https:\/\/kano\.example\.test\/auth\/accept-invite/);
  });
});

describe("PATCH /api/admin/users/[userId]", () => {
  const valid = { full_name: " Updated ", role: "mda_user", expenditure_mda_ids: ["m1"] };

  function patch(userId: string, body: unknown) {
    return updateUser(jsonRequest(`${BASE}/api/admin/users/${userId}`, body, { method: "PATCH", headers: AUTH }), params(userId));
  }

  it.each([
    ["invalid JSON", "{", "Request body must be valid JSON."],
    ["missing name", { ...valid, full_name: "" }, "Full name is required."],
    ["unknown role", { ...valid, role: "owner" }, "Role must be admin, reviewer, mda_user, or facility_user."],
    ["missing grants", { ...valid, expenditure_mda_ids: [] }, "MDA users need funding-entry access, expenditure-entry access, or view-only access to at least one MDA."],
  ])("rejects %s with 400", async (_label, body, message) => {
    actorIs("admin");
    const res = await patch("u1", body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: message });
  });

  it("returns 500 when the existing profile lookup fails", async () => {
    actorIs("admin", { error: { message: "lookup failed" } });
    const res = await patch("u1", valid);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "lookup failed" });
  });

  it("returns 404 for an unknown user", async () => {
    actorIs("admin", { data: null });
    const res = await patch("ghost", valid);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "User not found." });
  });

  it("stops an admin removing their own admin access", async () => {
    actorIs("admin", { data: { id: ACTOR_ID, role: "admin", full_name: "Me" } });
    const res = await patch(ACTOR_ID, valid);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "You cannot remove your own admin access." });
    expect(fake.opsFor("profiles", "update")).toHaveLength(0);
  });

  it("returns 400 when the profile update fails", async () => {
    actorIs("admin", { data: { id: "u1", role: "reviewer", full_name: "Old" } });
    fake.respond("profiles", "update", { error: { message: "update failed" } });
    const res = await patch("u1", valid);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "update failed" });
  });

  it("returns 400 when the scope replacement fails", async () => {
    actorIs("admin", { data: { id: "u1", role: "reviewer", full_name: "Old" } });
    fake.respond("user_mda_memberships", "insert", { error: { message: "scope failed" } });
    const res = await patch("u1", valid);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "scope failed" });
  });

  it("returns 500 when the updated user cannot be reloaded", async () => {
    actorIs("admin", { data: { id: "u1", role: "reviewer", full_name: "Old" } }, { data: null });
    const res = await patch("u1", valid);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "User updated but could not be reloaded." });

    actorIs("admin", { data: { id: "u1", role: "reviewer", full_name: "Old" } }, { error: { message: "reload failed" } });
    const res2 = await patch("u1", valid);
    expect(await res2.json()).toEqual({ error: "reload failed" });
  });

  it("updates the profile and scope, audits old/new values and returns the reloaded user", async () => {
    actorIs(
      "admin",
      { data: { id: "u1", role: "reviewer", full_name: "Old" } },
      {
        data: {
          id: "u1",
          full_name: "Updated",
          role: "mda_user",
          user_mda_memberships: [
            { mda_id: "m1", membership_role: "expenditure_submitter", mdas: [{ name: "MOH", abbreviation: "MOH" }] },
            { mda_id: "m4", membership_role: "viewer", mdas: null },
          ],
          user_facility_assignments: [
            { facility_id: "f1", mda_id: "m1", facilities: { name: "PHC" }, mdas: { name: "MOH", abbreviation: null } },
            { facility_id: "f2", mda_id: "m2", facilities: [], mdas: null },
          ],
        },
      },
    );
    fake.client.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: { email: "u1@example.test" } }, error: null } as never);

    const res = await patch("u1", { ...valid, view_mda_ids: ["m1", "m4"] });
    expect(res.status).toBe(200);
    const { user } = await res.json();
    expect(user).toEqual({
      id: "u1",
      email: "u1@example.test",
      full_name: "Updated",
      role: "mda_user",
      memberships: [
        { mda_id: "m1", membership_role: "expenditure_submitter", mda_name: "MOH", mda_abbreviation: "MOH" },
        { mda_id: "m4", membership_role: "viewer", mda_name: "m4", mda_abbreviation: null },
      ],
      facility_assignments: [
        { facility_id: "f1", facility_name: "PHC", mda_id: "m1", mda_name: "MOH", mda_abbreviation: null },
        { facility_id: "f2", facility_name: "f2", mda_id: "m2", mda_name: "m2", mda_abbreviation: null },
      ],
    });
    expect(fake.opsFor("profiles", "update")[0]).toMatchObject({
      payload: { full_name: "Updated", role: "mda_user" },
      filters: [["eq", "id", "u1"]],
    });
    expect(fake.opsFor("user_mda_memberships", "insert")[0].payload).toEqual([
      { user_id: "u1", mda_id: "m1", membership_role: "expenditure_submitter" },
      { user_id: "u1", mda_id: "m4", membership_role: "viewer" },
    ]);
    expect(fake.opsFor("entry_audit_events", "insert")[0].payload).toMatchObject({
      event_type: "user_access_updated",
      entity_key: "u1@example.test",
      old_values: { role: "reviewer", full_name: "Old" },
      new_values: { role: "mda_user", view_mda_ids: ["m4"] },
      actor_id: ACTOR_ID,
    });
  });

  it("lets an admin edit themselves while staying admin, with an unknown email fallback", async () => {
    actorIs(
      "admin",
      { data: { id: ACTOR_ID, role: "admin", full_name: "Me" } },
      { data: { id: ACTOR_ID, full_name: "Me", role: "admin", user_mda_memberships: null, user_facility_assignments: null } },
    );
    const res = await patch(ACTOR_ID, { full_name: "Me", role: "admin" });
    expect(res.status).toBe(200);
    const { user } = await res.json();
    expect(user).toMatchObject({ email: "unknown@user.local", memberships: [], facility_assignments: [] });
    expect(fake.opsFor("user_mda_memberships", "insert")).toHaveLength(0);
  });
});

describe("POST /api/admin/users/[userId]/invite", () => {
  function invite(body?: unknown) {
    return sendInvite(
      new Request(`${BASE}/api/admin/users/u1/invite`, {
        method: "POST",
        headers: AUTH,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      params("u1"),
    );
  }

  it("returns 500 when the profile lookup fails", async () => {
    actorIs("admin", { error: { message: "profile read failed" } });
    const res = await invite({});
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "profile read failed" });
  });

  it("returns 404 when the profile or auth user is missing", async () => {
    actorIs("admin", { data: null });
    expect((await invite({})).status).toBe(404);

    actorIs("admin", { data: { id: "u1", full_name: "A" } });
    fake.client.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: null }, error: { message: "gone" } } as never);
    const res = await invite({});
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "User not found." });
  });

  it("returns 502 when the invite link cannot be created", async () => {
    actorIs("admin", { data: { id: "u1", full_name: "Ada" } });
    fake.client.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: { email: "ada@example.test" } }, error: null } as never);
    fake.client.auth.admin.generateLink.mockRejectedValueOnce(new Error("network down"));
    const res = await invite({});
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "network down" });
    expect(fake.opsFor("entry_audit_events", "insert")).toHaveLength(0);
  });

  it("sends an invite by default (no body) and audits it", async () => {
    actorIs("admin", { data: { id: "u1", full_name: "Ada" } });
    fake.client.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: { email: "ada@example.test" } }, error: null } as never);
    fake.client.auth.admin.generateLink.mockResolvedValueOnce({ data: { properties: { hashed_token: "h" } }, error: null } as never);

    const res = await invite();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "sent", email: "ada@example.test", invite: { email_sent: true } });
    expect(mocks.sendAccountActionEmail.mock.calls[0][0]).toMatchObject({ kind: "invite", fullName: "Ada" });
    expect(fake.opsFor("entry_audit_events", "insert")[0].payload).toMatchObject({
      event_type: "user_invite_sent",
      new_values: { email_sent: true },
    });
  });

  it("sends a reset link when kind=reset", async () => {
    actorIs("admin", { data: { id: "u1", full_name: null } });
    fake.client.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: { email: "ada@example.test" } }, error: null } as never);
    fake.client.auth.admin.generateLink.mockResolvedValueOnce({ data: { properties: { hashed_token: "h" } }, error: null } as never);
    mocks.sendAccountActionEmail.mockResolvedValueOnce({ sent: false, error: "bounced" });

    const body = await (await invite({ kind: "reset" })).json();
    expect(body.invite).toMatchObject({ email_sent: false, email_error: "bounced" });
    expect(body.invite.action_link).toContain("kind=reset");
    expect(fake.opsFor("entry_audit_events", "insert")[0].payload).toMatchObject({
      event_type: "user_reset_link_sent",
      new_values: { email_sent: false },
    });
  });
});

describe("POST /api/admin/users/[userId]/reset-password", () => {
  function reset(body: unknown) {
    return resetPassword(jsonRequest(`${BASE}/api/admin/users/u1/reset-password`, body, { headers: AUTH }), params("u1"));
  }

  it.each([
    ["invalid JSON", "{", "Request body must be valid JSON."],
    ["short password", { password: "short" }, "Temporary password must be at least 8 characters."],
    ["missing password", {}, "Temporary password must be at least 8 characters."],
  ])("rejects %s with 400", async (_label, body, message) => {
    actorIs("admin");
    const res = await reset(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: message });
  });

  it("returns 500 when the profile lookup fails and 404 when the user is unknown", async () => {
    actorIs("admin", { error: { message: "read failed" } });
    expect((await reset({ password: "longenough" })).status).toBe(500);

    actorIs("admin", { data: null });
    const res = await reset({ password: "longenough" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "User not found." });
  });

  it("returns 404 when the auth user is missing", async () => {
    actorIs("admin", { data: { id: "u1" } });
    const res = await reset({ password: "longenough" });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Auth user not found." });

    actorIs("admin", { data: { id: "u1" } });
    fake.client.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: null }, error: { message: "auth lookup failed" } } as never);
    expect(await (await reset({ password: "longenough" })).json()).toEqual({ error: "auth lookup failed" });
  });

  it("returns 400 when the password update fails", async () => {
    actorIs("admin", { data: { id: "u1" } });
    fake.client.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: { id: "u1", email: "a@example.test" } }, error: null } as never);
    fake.client.auth.admin.updateUserById.mockResolvedValueOnce({ data: null, error: { message: "weak password" } } as never);
    const res = await reset({ password: "longenough" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "weak password" });
  });

  it("resets the password, confirms the email and audits the reset", async () => {
    actorIs("admin", { data: { id: "u1" } });
    fake.client.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: { id: "u1", email: "a@example.test" } }, error: null } as never);
    const res = await reset({ password: "longenough" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "reset", email: "a@example.test" });
    expect(fake.client.auth.admin.updateUserById).toHaveBeenCalledWith("u1", { password: "longenough", email_confirm: true });
    expect(fake.opsFor("entry_audit_events", "insert")[0].payload).toMatchObject({
      event_type: "user_password_reset",
      entity_key: "a@example.test",
      actor_id: ACTOR_ID,
    });
  });

  it("falls back to a placeholder email when the auth user has none", async () => {
    actorIs("admin", { data: { id: "u1" } });
    fake.client.auth.admin.getUserById.mockResolvedValueOnce({ data: { user: { id: "u1" } }, error: null } as never);
    expect(await (await reset({ password: "longenough" })).json()).toEqual({ status: "reset", email: "unknown@user.local" });
  });
});
