// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabase } from "./api-fake-supabase";

const mocks = vi.hoisted(() => ({
  createServiceClient: vi.fn(),
  drainOutbox: vi.fn(),
  runExecutiveSummary: vi.fn(),
  runMonthlyReminders: vi.fn(),
  runQuarterPublishedAlert: vi.fn(),
  drainWhatsAppSafely: vi.fn(),
}));

vi.mock("@/lib/server/auth", () => ({
  createServiceClient: mocks.createServiceClient,
  requireAuthenticatedUser: vi.fn(),
}));

// Keep the real authorizeNotificationJob (cron secret / admin session); stub the jobs.
vi.mock("@/lib/server/notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/server/notifications")>()),
  drainOutbox: mocks.drainOutbox,
  runExecutiveSummary: mocks.runExecutiveSummary,
  runMonthlyReminders: mocks.runMonthlyReminders,
  runQuarterPublishedAlert: mocks.runQuarterPublishedAlert,
}));

vi.mock("@/lib/server/whatsapp-outbox", () => ({
  drainWhatsAppSafely: mocks.drainWhatsAppSafely,
  applyWhatsAppWebhook: vi.fn(),
}));

import { POST as dispatch } from "../../app/api/notifications/dispatch/route";
import { POST as executiveSummary } from "../../app/api/notifications/executive-summary/route";
import { POST as monthlyReminders } from "../../app/api/notifications/monthly-reminders/route";
import { POST as quarterPublished } from "../../app/api/notifications/quarter-published/route";

const SECRET = "cron-secret-for-tests";
const URL_BASE = "https://app.example.test";

let fake: FakeSupabase;

function cronRequest(path: string, body?: unknown, headers: Record<string, string> = { "x-cron-secret": SECRET }) {
  return new Request(`${URL_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  fake = createFakeSupabase();
  mocks.createServiceClient.mockReturnValue(fake.client);
  vi.stubEnv("NOTIFICATIONS_CRON_SECRET", SECRET);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://kano.example.test");
  mocks.drainOutbox.mockResolvedValue({ sent: 2, failed: 0 });
  mocks.drainWhatsAppSafely.mockResolvedValue({ sent: 1 });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const routes = [
  ["dispatch", "/api/notifications/dispatch", dispatch],
  ["executive-summary", "/api/notifications/executive-summary", executiveSummary],
  ["monthly-reminders", "/api/notifications/monthly-reminders", monthlyReminders],
  ["quarter-published", "/api/notifications/quarter-published", quarterPublished],
] as const;

describe.each(routes)("%s authorization", (_name, path, handler) => {
  it("rejects a wrong cron secret with 401", async () => {
    const res = await handler(cronRequest(path, {}, { "x-cron-secret": "wrong-secret-of-same-len" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid cron secret" });
  });

  it("rejects a request with no credentials", async () => {
    const res = await handler(cronRequest(path, {}, {}));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Missing credentials" });
  });

  it("rejects a signed-in non-admin", async () => {
    fake.client.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "u1" } }, error: null } as never);
    fake.respond("profiles", "select", { data: { role: "reviewer" } });
    const res = await handler(cronRequest(path, {}, { Authorization: "Bearer t" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Only Admins can run notification jobs" });
  });

  it("rejects an invalid session", async () => {
    const res = await handler(cronRequest(path, {}, { Authorization: "Bearer bad" }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid Supabase session" });
    expect(fake.client.auth.getUser).toHaveBeenCalledWith("bad");
  });
});

describe("POST /api/notifications/dispatch", () => {
  it("drains WhatsApp then email and merges the results", async () => {
    const res = await dispatch(cronRequest("/api/notifications/dispatch"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: 2, failed: 0, whatsapp: { sent: 1 } });
    expect(mocks.drainOutbox).toHaveBeenCalledWith({ appUrl: "https://kano.example.test" });
  });

  it("accepts an admin session", async () => {
    fake.client.auth.getUser.mockResolvedValueOnce({ data: { user: { id: "a1" } }, error: null } as never);
    fake.respond("profiles", "select", { data: { role: "admin" } });
    const res = await dispatch(cronRequest("/api/notifications/dispatch", undefined, { Authorization: "Bearer good" }));
    expect(res.status).toBe(200);
  });

  it("returns 500 when the email drain fails", async () => {
    mocks.drainOutbox.mockRejectedValue(new Error("Resend down"));
    const res = await dispatch(cronRequest("/api/notifications/dispatch"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Resend down" });
  });

  it("returns a generic message for non-Error failures", async () => {
    mocks.drainOutbox.mockRejectedValue("x");
    expect(await (await dispatch(cronRequest("/api/notifications/dispatch"))).json()).toEqual({ error: "Dispatch failed" });
  });
});

describe("POST /api/notifications/executive-summary", () => {
  const run = {
    model: { issue: "November 2026", fiscalYear: 2026, subject: "Executive summary" },
    recipients: ["a@example.test"],
    queued: 1,
    whatsapp: { queued: 0 },
    preview: { html: "<p>hi</p>" },
  };

  it("queues, drains both channels and reports the issue", async () => {
    mocks.runExecutiveSummary.mockResolvedValue(run);
    const res = await executiveSummary(cronRequest("/api/notifications/executive-summary", { runDate: "2026-11-07" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      issue: "November 2026",
      fiscalYear: 2026,
      subject: "Executive summary",
      recipients: ["a@example.test"],
      queued: 1,
      dispatch: { sent: 2, failed: 0 },
      whatsapp: { queued: 0 },
      whatsappDispatch: { sent: 1 },
      preview: null,
    });
    const args = mocks.runExecutiveSummary.mock.calls[0][0];
    expect(args.dryRun).toBe(false);
    expect(args.appUrl).toBe("https://kano.example.test");
    expect(args.runDate.toISOString()).toBe("2026-11-07T08:00:00.000Z");
  });

  it("does not send anything on a dry run and returns HTML when asked", async () => {
    mocks.runExecutiveSummary.mockResolvedValue(run);
    const res = await executiveSummary(
      cronRequest("/api/notifications/executive-summary", { dryRun: true, includeHtml: true, runDate: "2026-11-07T10:00:00+01:00" }),
    );
    const body = await res.json();
    expect(body.dispatch).toBeNull();
    expect(body.whatsappDispatch).toBeNull();
    expect(body.preview).toEqual({ html: "<p>hi</p>" });
    expect(mocks.drainOutbox).not.toHaveBeenCalled();
    expect(mocks.drainWhatsAppSafely).not.toHaveBeenCalled();
  });

  it("omits the preview on a dry run without includeHtml", async () => {
    mocks.runExecutiveSummary.mockResolvedValue(run);
    const body = await (await executiveSummary(cronRequest("/api/notifications/executive-summary", { dryRun: true }))).json();
    expect(body.preview).toBeNull();
  });

  it("returns 400 for an invalid job body", async () => {
    const res = await executiveSummary(cronRequest("/api/notifications/executive-summary", { runDate: "not a date" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/^Invalid request body/);
    expect(mocks.runExecutiveSummary).not.toHaveBeenCalled();
  });

  it("returns 500 with the job error", async () => {
    mocks.runExecutiveSummary.mockRejectedValue(new Error("no data"));
    const res = await executiveSummary(cronRequest("/api/notifications/executive-summary"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "no data" });

    mocks.runExecutiveSummary.mockRejectedValue(1);
    expect(await (await executiveSummary(cronRequest("/api/notifications/executive-summary"))).json()).toEqual({
      error: "Executive summary failed",
    });
  });
});

describe("POST /api/notifications/monthly-reminders", () => {
  const run = {
    plan: {
      period: "2026-10",
      quarterPublished: false,
      reminders: [
        {
          mda: { name: "Ministry of Health" },
          outstandingMonths: ["2026-09", "2026-10"],
          recipients: [{ email: "a@example.test" }, { email: "b@example.test" }],
        },
      ],
    },
    queued: 2,
    whatsapp: { queued: 1 },
    preview: { subject: "Outstanding entries", html: "<p>x</p>" },
  };

  it("summarises reminders by MDA and drains both channels", async () => {
    mocks.runMonthlyReminders.mockResolvedValue(run);
    const res = await monthlyReminders(cronRequest("/api/notifications/monthly-reminders"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      period: "2026-10",
      quarterPublished: false,
      reminders: [{ mda: "Ministry of Health", outstandingMonths: ["2026-09", "2026-10"], recipients: ["a@example.test", "b@example.test"] }],
      queued: 2,
      dispatch: { sent: 2, failed: 0 },
      whatsapp: { queued: 1 },
      whatsappDispatch: { sent: 1 },
      preview: null,
    });
  });

  it("returns the preview subject (and HTML only when asked) on a dry run", async () => {
    mocks.runMonthlyReminders.mockResolvedValue(run);
    const plain = await (await monthlyReminders(cronRequest("/api/notifications/monthly-reminders", { dryRun: true }))).json();
    expect(plain.preview).toEqual({ subject: "Outstanding entries" });
    expect(plain.dispatch).toBeNull();

    const withHtml = await (
      await monthlyReminders(cronRequest("/api/notifications/monthly-reminders", { dryRun: true, includeHtml: true }))
    ).json();
    expect(withHtml.preview).toEqual({ subject: "Outstanding entries", html: "<p>x</p>" });
  });

  it("returns a null preview on a dry run with nothing to send", async () => {
    mocks.runMonthlyReminders.mockResolvedValue({ ...run, preview: null });
    const body = await (await monthlyReminders(cronRequest("/api/notifications/monthly-reminders", { dryRun: true }))).json();
    expect(body.preview).toBeNull();
  });

  it("returns 500 when the job fails", async () => {
    mocks.runMonthlyReminders.mockRejectedValue(new Error("plan failed"));
    const res = await monthlyReminders(cronRequest("/api/notifications/monthly-reminders"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "plan failed" });

    mocks.runMonthlyReminders.mockRejectedValue(null);
    expect(await (await monthlyReminders(cronRequest("/api/notifications/monthly-reminders"))).json()).toEqual({
      error: "Monthly reminders failed",
    });
  });
});

describe("POST /api/notifications/quarter-published", () => {
  it("runs the alert and drains WhatsApp", async () => {
    mocks.runQuarterPublishedAlert.mockResolvedValue({ period: "2026 Q3", queued: 3 });
    const res = await quarterPublished(cronRequest("/api/notifications/quarter-published", { runDate: "2026-11-06" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ period: "2026 Q3", queued: 3, whatsappDispatch: { sent: 1 } });
    expect(mocks.runQuarterPublishedAlert.mock.calls[0][0]).toMatchObject({ dryRun: false });
  });

  it("skips the drain on a dry run", async () => {
    mocks.runQuarterPublishedAlert.mockResolvedValue({ period: "2026 Q3", queued: 0 });
    const body = await (await quarterPublished(cronRequest("/api/notifications/quarter-published", { dryRun: true }))).json();
    expect(body.whatsappDispatch).toBeNull();
    expect(mocks.drainWhatsAppSafely).not.toHaveBeenCalled();
  });

  it("returns 500 when the alert fails", async () => {
    mocks.runQuarterPublishedAlert.mockRejectedValue(new Error("db"));
    const res = await quarterPublished(cronRequest("/api/notifications/quarter-published"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "db" });

    mocks.runQuarterPublishedAlert.mockRejectedValue(undefined);
    expect(await (await quarterPublished(cronRequest("/api/notifications/quarter-published"))).json()).toEqual({
      error: "Quarter published alert failed",
    });
  });
});
