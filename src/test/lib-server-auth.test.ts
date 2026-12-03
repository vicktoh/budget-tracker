import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabase } from "@/test/supabase-fake";

const createClientMock = vi.fn();
vi.mock("@supabase/supabase-js", () => ({
  createClient: (...args: unknown[]) => createClientMock(...args),
}));

import { requireEnv } from "@/lib/server/env";
import { createServiceClient, requireAuthenticatedUser } from "@/lib/server/auth";
import { replaceUserScope, requireAdminActor } from "@/lib/server/admin-users";
import { parseJobRequest } from "@/lib/server/notification-job-request";

let fake: FakeSupabase;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  fake = createFakeSupabase();
  createClientMock.mockReset();
  createClientMock.mockImplementation(() => fake.client);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function authedRequest(token = "tok-1") {
  return new Request("http://localhost/api/x", { headers: { Authorization: `Bearer ${token}` } });
}

describe("requireEnv", () => {
  it("returns the value when set", () => {
    vi.stubEnv("SOME_VAR", "abc");
    expect(requireEnv("SOME_VAR")).toBe("abc");
  });

  it("throws a named error when missing or empty", () => {
    vi.stubEnv("SOME_VAR", "");
    expect(() => requireEnv("SOME_VAR")).toThrow("Missing required environment variable: SOME_VAR");
    expect(() => requireEnv("DEFINITELY_NOT_SET_123")).toThrow(/DEFINITELY_NOT_SET_123/);
  });
});

describe("createServiceClient", () => {
  it("creates a non-persisting client with the service role key", () => {
    createServiceClient();
    expect(createClientMock).toHaveBeenCalledWith("http://localhost:54321", "service-key", {
      auth: { persistSession: false },
    });
  });

  it("throws when the service key is missing", () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(() => createServiceClient()).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
  });
});

describe("requireAuthenticatedUser", () => {
  it("rejects a request with no Authorization header", async () => {
    await expect(requireAuthenticatedUser(new Request("http://localhost/"))).rejects.toThrow(
      "Missing Authorization header",
    );
    expect(createClientMock).not.toHaveBeenCalled();
  });

  it("strips the Bearer prefix and returns the user", async () => {
    fake.raw.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "u1" } }, error: null } as never);
    const result = await requireAuthenticatedUser(authedRequest("abc"));
    expect(fake.raw.auth.getUser).toHaveBeenCalledWith("abc");
    expect(result.user).toEqual({ id: "u1" });
    expect(result.serviceClient).toBe(fake.client);
  });

  it("rejects an invalid session (error or no user)", async () => {
    fake.raw.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: "bad" } } as never);
    await expect(requireAuthenticatedUser(authedRequest())).rejects.toThrow("Invalid Supabase session");
    fake.raw.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: null } as never);
    await expect(requireAuthenticatedUser(authedRequest())).rejects.toThrow("Invalid Supabase session");
  });
});

describe("requireAdminActor", () => {
  it("returns 401 when authentication fails", async () => {
    const result = await requireAdminActor(new Request("http://localhost/"));
    expect("error" in result && result.error?.status).toBe(401);
    const body = await (result as { error: Response }).error.json();
    expect(body).toEqual({ error: "Missing Authorization header" });
  });

  it("returns 500 when the profile lookup errors", async () => {
    fake.raw.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "u1" } }, error: null } as never);
    fake.queue("profiles", { data: null, error: { message: "db down" } });
    const result = await requireAdminActor(authedRequest());
    const response = (result as { error: Response }).error;
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "db down" });
    const query = fake.last("profiles");
    expect(query.arg("select")).toEqual(["role"]);
    expect(query.arg("eq")).toEqual(["id", "u1"]);
    expect(query.terminal).toBe("maybeSingle");
  });

  it("returns 403 for a non-admin or missing profile", async () => {
    fake.raw.auth.getUser.mockResolvedValue({ data: { user: { id: "u1" } }, error: null } as never);
    fake.queue("profiles", { data: { role: "mda_user" } }, { data: null });
    const first = await requireAdminActor(authedRequest());
    expect((first as { error: Response }).error.status).toBe(403);
    const second = await requireAdminActor(authedRequest());
    expect((second as { error: Response }).error.status).toBe(403);
  });

  it("returns the service client and actor id for an admin", async () => {
    fake.raw.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "admin-1" } }, error: null } as never);
    fake.queue("profiles", { data: { role: "admin" } });
    const result = await requireAdminActor(authedRequest());
    expect(result).toEqual({ serviceClient: fake.client, actorId: "admin-1" });
  });
});

describe("replaceUserScope", () => {
  const base = { mda_id: null, facility_ids: [], membershipRows: [] };

  it("clears both scope tables for the user first", async () => {
    const result = await replaceUserScope(fake.client, "u1", "reviewer", base);
    expect(result).toBeNull();
    const deletes = fake.queries.filter((q) => q.op === "delete");
    expect(deletes.map((q) => q.table)).toEqual(["user_mda_memberships", "user_facility_assignments"]);
    for (const q of deletes) expect(q.arg("eq")).toEqual(["user_id", "u1"]);
    expect(fake.queries.some((q) => q.op === "insert")).toBe(false);
  });

  it("inserts facility assignments for facility users with an MDA", async () => {
    const result = await replaceUserScope(fake.client, "u1", "facility_user", {
      ...base,
      mda_id: "m1",
      facility_ids: ["f1", "f2"],
    });
    expect(result).toBeNull();
    const insert = fake.queries.find((q) => q.op === "insert")!;
    expect(insert.table).toBe("user_facility_assignments");
    expect(insert.payload).toEqual([
      { user_id: "u1", facility_id: "f1", mda_id: "m1" },
      { user_id: "u1", facility_id: "f2", mda_id: "m1" },
    ]);
  });

  it("returns the insert error for facility assignments", async () => {
    const failing = createFakeSupabase({
      respond: (q) => (q.op === "insert" ? { error: { message: "fk violation" } } : undefined),
    });
    const result = await replaceUserScope(failing.client, "u1", "facility_user", {
      ...base,
      mda_id: "m1",
      facility_ids: ["f1"],
    });
    expect(result).toEqual({ message: "fk violation" });
  });

  it("inserts membership rows for other roles and returns errors", async () => {
    const rows = [{ user_id: "u1", mda_id: "m1", membership_role: "viewer" }];
    await replaceUserScope(fake.client, "u1", "mda_user", { ...base, membershipRows: rows });
    const insert = fake.queries.find((q) => q.op === "insert")!;
    expect(insert.table).toBe("user_mda_memberships");
    expect(insert.payload).toBe(rows);

    const failing = createFakeSupabase({
      respond: (q) => (q.op === "insert" ? { error: { message: "dup" } } : undefined),
    });
    expect(await replaceUserScope(failing.client, "u1", "mda_user", { ...base, membershipRows: rows })).toEqual({
      message: "dup",
    });
  });

  it("falls through to memberships for facility users with no MDA", async () => {
    const rows = [{ user_id: "u1", mda_id: "m2", membership_role: "viewer" }];
    await replaceUserScope(fake.client, "u1", "facility_user", { mda_id: null, facility_ids: ["f1"], membershipRows: rows });
    const insert = fake.queries.find((q) => q.op === "insert")!;
    expect(insert.table).toBe("user_mda_memberships");
  });
});

describe("parseJobRequest", () => {
  const post = (body: string) => new Request("http://localhost/job", { method: "POST", body });

  it("defaults to now, no dry run, no html for an empty body", async () => {
    const before = Date.now();
    const result = await parseJobRequest(post("   "));
    expect(result.dryRun).toBe(false);
    expect(result.includeHtml).toBe(false);
    expect(result.runDate.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("anchors a plain date at 09:00 Lagos time", async () => {
    const result = await parseJobRequest(post(JSON.stringify({ runDate: "2026-11-05", dryRun: true, includeHtml: true })));
    expect(result.runDate.toISOString()).toBe("2026-11-05T08:00:00.000Z");
    expect(result.dryRun).toBe(true);
    expect(result.includeHtml).toBe(true);
  });

  it("accepts a full ISO datetime with offset", async () => {
    const result = await parseJobRequest(post(JSON.stringify({ runDate: "2026-11-07T10:30:00+01:00" })));
    expect(result.runDate.toISOString()).toBe("2026-11-07T09:30:00.000Z");
  });

  it("rejects invalid input", async () => {
    await expect(parseJobRequest(post(JSON.stringify({ runDate: "yesterday" })))).rejects.toThrow();
    await expect(parseJobRequest(post(JSON.stringify({ dryRun: "yes" })))).rejects.toThrow();
    await expect(parseJobRequest(post("{not json"))).rejects.toThrow();
  });
});
