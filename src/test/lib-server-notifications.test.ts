import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeQuery, type FakeResponse, type FakeSupabase } from "@/test/supabase-fake";
import { reminderPeriod } from "@/lib/notifications/monthly-reminder";
import type { WhatsAppContact, WhatsAppMessage } from "@/lib/notifications/whatsapp";

let fake: FakeSupabase;
vi.mock("@/lib/server/auth", () => ({ createServiceClient: () => fake.client }));

const loadDataset = vi.fn();
vi.mock("@/lib/reporting/queries", () => ({ loadReportingDataset: (...a: unknown[]) => loadDataset(...a) }));

const computePerformance = vi.fn();
vi.mock("@/lib/reporting/executive", () => ({ computeMdaPerformance: (...a: unknown[]) => computePerformance(...a) }));

const planReminders = vi.fn();
const renderReminder = vi.fn((model: { recipientName: string }) => ({
  subject: `Reminder for ${model.recipientName}`,
  html: "<p>r</p>",
  text: "r",
}));
vi.mock("@/lib/notifications/monthly-reminder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications/monthly-reminder")>()),
  planMonthlyReminders: (...a: unknown[]) => planReminders(...a),
  renderMonthlyReminderEmail: (m: { recipientName: string }) => renderReminder(m),
}));

const buildSummary = vi.fn();
const renderSummaryEmail = vi.fn((..._a: unknown[]) => ({ subject: "Summary", html: "<p>s</p>", text: "s" }));
vi.mock("@/lib/notifications/executive-summary", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications/executive-summary")>()),
  buildExecutiveSummary: (...a: unknown[]) => buildSummary(...a),
  renderExecutiveSummaryEmail: (...a: unknown[]) => renderSummaryEmail(...a),
}));

const renderPdf = vi.fn((..._a: unknown[]) => new Uint8Array([37, 80, 68, 70]));
vi.mock("@/lib/notifications/executive-summary-pdf", () => ({ renderExecutiveSummaryPdf: (...a: unknown[]) => renderPdf(...a) }));

const renderComment = vi.fn((..._a: unknown[]) => ({ subject: "New comment", html: "<p>c</p>", text: "c" }));
vi.mock("@/lib/notifications/entry-comment-email", () => ({ renderEntryCommentEmail: (...a: unknown[]) => renderComment(...a) }));

const summaryMessage: WhatsAppMessage = {
  template: "executive_summary",
  bodyParams: Array.from({ length: 10 }, (_, i) => `v${i}`),
  buttonParam: null,
  documentFilename: "summary.pdf",
};
const execWhatsApp = vi.fn((..._a: unknown[]) => summaryMessage);
vi.mock("@/lib/notifications/whatsapp", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/notifications/whatsapp")>()),
  executiveSummaryWhatsApp: (...a: unknown[]) => execWhatsApp(...a),
}));

const sendEmail = vi.fn();
const emailConfigured = vi.fn(() => true);
vi.mock("@/lib/server/email", () => ({
  sendEmail: (...a: unknown[]) => sendEmail(...a),
  isEmailConfigured: () => emailConfigured(),
}));

const loadContacts = vi.fn();
const recordWhatsApp = vi.fn();
vi.mock("@/lib/server/whatsapp-outbox", () => ({
  loadWhatsAppContacts: (...a: unknown[]) => loadContacts(...a),
  recordWhatsApp: (...a: unknown[]) => recordWhatsApp(...a),
}));

import {
  authorizeNotificationJob,
  dispatchQueuedEmails,
  drainOutbox,
  runExecutiveSummary,
  runMonthlyReminders,
  runQuarterPublishedAlert,
} from "@/lib/server/notifications";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const RUN_DATE = new Date("2026-11-05T08:00:00Z");
const APP_URL = "https://app.example.org";

const profiles = [
  { id: "a1", full_name: "Zainab Admin", role: "admin" },
  { id: "a2", full_name: "Old Admin", role: "admin" },
  { id: "r1", full_name: "  ", role: "reviewer" },
  { id: "u1", full_name: "Amina Bello", role: "mda_user" },
  { id: "u2", full_name: "Bala Musa", role: "mda_user" },
  { id: "u3", full_name: "No Account", role: "mda_user" },
];
const accounts = [
  { id: "a1", email: "a1@e.org", last_sign_in_at: "2026-11-01T00:00:00Z" },
  { id: "a2", email: "a2@e.org", last_sign_in_at: "2026-11-04T00:00:00Z", banned_until: "2999-01-01T00:00:00Z" },
  { id: "r1", email: "r1@e.org", last_sign_in_at: null, banned_until: "2000-01-01T00:00:00Z" },
  { id: "u1", email: "u1@e.org", last_sign_in_at: null },
  { id: "u2", email: "u2@e.org", last_sign_in_at: null },
];

function contact(overrides: Partial<WhatsAppContact>): WhatsAppContact {
  return {
    id: "c",
    user_id: null,
    list_role: null,
    name: null,
    title: null,
    phone_e164: "+2348030000000",
    executive_summary: true,
    quarter_published: true,
    active: true,
    opted_out_at: null,
    ...overrides,
  };
}

const contacts = [
  contact({ id: "c-u1", user_id: "u1", phone_e164: "+2348030000001" }),
  contact({ id: "c-a1", user_id: "a1", phone_e164: "+2348030000002" }),
  contact({ id: "c-comm", list_role: "commissioner", name: "Commissioner", phone_e164: "+2348030000003" }),
  contact({ id: "c-dup", list_role: "system_admin", name: "Same phone", phone_e164: "+2348030000002" }),
];

type Tables = Record<string, FakeResponse | ((q: FakeQuery) => FakeResponse | undefined)>;

function setup(tables: Tables = {}) {
  const defaults: Tables = {
    profiles: { data: profiles },
    notification_preferences: (q) =>
      String(q.arg("select")?.[0]).includes("whatsapp_")
        ? { data: [{ user_id: "u1", whatsapp_executive_summary: true, whatsapp_monthly_reminder: true, whatsapp_quarter_published: true }] }
        : { data: [{ user_id: "u2", entry_comment_emails: true, monthly_reminder_emails: false, executive_summary_emails: true }, { user_id: "a1", entry_comment_emails: true, monthly_reminder_emails: true, executive_summary_emails: true }] },
    user_mda_memberships: {
      data: [
        { user_id: "u1", mda_id: "m1", membership_role: "expenditure_submitter" },
        { user_id: "u2", mda_id: "m1", membership_role: "funding_submitter" },
        { user_id: "u1", mda_id: "m1", membership_role: "funding_submitter" },
        { user_id: "ghost", mda_id: "m1", membership_role: "funding_submitter" },
      ],
    },
    mdas: { data: [{ id: "m1", name: "Ministry of Health", abbreviation: "SMOH", active: true }] },
    email_delivery_events: (q) => (q.op === "upsert" ? { data: (q.payload as unknown[]).map((_, i) => ({ id: `e${i}` })) } : undefined),
  };
  const merged = { ...defaults, ...tables };
  fake = createFakeSupabase({
    respond: (q) => {
      const handler = merged[q.table];
      if (!handler) return undefined;
      return typeof handler === "function" ? handler(q) : handler;
    },
  });
  fake.raw.auth.admin.listUsers.mockResolvedValue({ data: { users: accounts }, error: null } as never);
}

function reminderPlan(reminders: unknown[] = []) {
  return { period: reminderPeriod(RUN_DATE), quarterPublished: false, reminders };
}

const reminderM1 = {
  mda: { id: "m1", name: "Ministry of Health" },
  months: [],
  outstandingMonths: [10],
  lastEntryDate: "2026-09-30",
  position: null,
  recipients: [
    { user_id: "u1", name: "Amina Bello", email: "u1@e.org" },
    { user_id: "u2", name: "Bala Musa", email: "u2@e.org" },
  ],
  whatsappRecipients: [],
};

const summaryModel = { issue: { key: "2026-11", year: 2026, month: 11 }, pdfFilename: "summary.pdf" };

beforeEach(() => {
  setup();
  loadDataset.mockResolvedValue({
    funding: [{ mda_id: "m1", transaction_date: "2026-08-01", fiscal_year: 2026 }],
    expenditure: [
      { mda_id: "m1", transaction_date: "2026-09-30", fiscal_year: 2026 },
      { mda_id: "m1", transaction_date: "2026-07-01", fiscal_year: 2026 },
      { mda_id: "m2", transaction_date: "2025-12-31", fiscal_year: 2025 },
    ],
    publications: [{ fiscal_year: 2026, quarter: 2 }],
  });
  computePerformance.mockReturnValue({
    mdas: [{ mda_id: "m1", budget: 100, released: 50, spent: 25, utilisation: 0.5, release_rate: 0.5 }],
  });
  planReminders.mockReset();
  planReminders.mockReturnValue(reminderPlan([reminderM1]));
  buildSummary.mockReset();
  buildSummary.mockReturnValue(summaryModel);
  loadContacts.mockReset();
  loadContacts.mockResolvedValue(contacts);
  recordWhatsApp.mockReset();
  recordWhatsApp.mockImplementation(async (_s, report, planned, notReached) => ({ report, planned, notReached, recorded: planned.length }));
  sendEmail.mockReset();
  sendEmail.mockResolvedValue({ sent: true, messageId: "re_1" });
  emailConfigured.mockReturnValue(true);
  renderComment.mockClear();
  renderPdf.mockClear();
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void) => {
    fn();
    return 0;
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

// ---------------------------------------------------------------------------
// authorizeNotificationJob
// ---------------------------------------------------------------------------

describe("authorizeNotificationJob", () => {
  const req = (headers: Record<string, string>) => new Request("http://localhost/job", { headers });

  it("accepts the matching cron secret", async () => {
    vi.stubEnv("NOTIFICATIONS_CRON_SECRET", "s3cret");
    expect(await authorizeNotificationJob(req({ "x-cron-secret": "s3cret" }))).toEqual({ via: "cron" });
  });

  it("rejects a wrong cron secret of either length", async () => {
    vi.stubEnv("NOTIFICATIONS_CRON_SECRET", "s3cret");
    await expect(authorizeNotificationJob(req({ "x-cron-secret": "s3creT" }))).rejects.toThrow("Invalid cron secret");
    await expect(authorizeNotificationJob(req({ "x-cron-secret": "short" }))).rejects.toThrow("Invalid cron secret");
  });

  it("falls back to an admin session when no cron secret is configured", async () => {
    vi.stubEnv("NOTIFICATIONS_CRON_SECRET", "");
    await expect(authorizeNotificationJob(req({ "x-cron-secret": "x" }))).rejects.toThrow("Missing credentials");

    fake.raw.auth.getUser.mockResolvedValueOnce({ data: { user: null }, error: { message: "jwt" } } as never);
    await expect(authorizeNotificationJob(req({ Authorization: "Bearer t" }))).rejects.toThrow("Invalid Supabase session");

    setup({ profiles: { data: { role: "reviewer" } } });
    fake.raw.auth.getUser.mockResolvedValue({ data: { user: { id: "r1" } }, error: null } as never);
    await expect(authorizeNotificationJob(req({ Authorization: "Bearer t" }))).rejects.toThrow("Only Admins");

    setup({ profiles: { data: { role: "admin" } } });
    fake.raw.auth.getUser.mockResolvedValue({ data: { user: { id: "a1" } }, error: null } as never);
    expect(await authorizeNotificationJob(req({ Authorization: "Bearer tok" }))).toEqual({ via: "admin" });
    expect(fake.raw.auth.getUser).toHaveBeenCalledWith("tok");
    expect(fake.last("profiles").arg("eq")).toEqual(["id", "a1"]);
  });
});

// ---------------------------------------------------------------------------
// Monthly reminders
// ---------------------------------------------------------------------------

describe("runMonthlyReminders", () => {
  it("plans from submitter memberships and queues one email per recipient", async () => {
    const run = await runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false });

    // Only submitter memberships are loaded.
    expect(fake.last("user_mda_memberships").arg("in")).toEqual([
      "membership_role",
      ["funding_submitter", "expenditure_submitter"],
    ]);

    const input = planReminders.mock.calls[0][0];
    expect(input.runDate).toBe(RUN_DATE);
    expect(input.lastEntryDates.get("m1")).toBe("2026-09-30");
    expect(input.positions.get("m1")).toEqual({ budget: 100, released: 50, spent: 25, utilisation: 0.5, release_rate: 0.5 });
    expect(computePerformance).toHaveBeenCalledWith(expect.anything(), 2026);
    // ghost membership dropped; preferences and WhatsApp reach applied.
    const members = input.members as Array<{ user_id: string; monthlyReminderEmails: boolean; monthlyReminderWhatsApp: boolean; email: string | null }>;
    expect(members.map((m) => m.user_id)).toEqual(["u1", "u2", "u1"]);
    expect(members[0]).toMatchObject({ monthlyReminderEmails: true, monthlyReminderWhatsApp: true, email: "u1@e.org" });
    expect(members[1]).toMatchObject({ monthlyReminderEmails: false, monthlyReminderWhatsApp: false });

    const upsert = fake.on("email_delivery_events").find((q) => q.op === "upsert")!;
    expect(upsert.arg("upsert")?.[1]).toEqual({ onConflict: "dedupe_key", ignoreDuplicates: true });
    const rows = upsert.payload as Array<Record<string, unknown> & { payload: Record<string, unknown> }>;
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      recipient_id: "u1",
      recipient_email: "u1@e.org",
      template_key: "monthly_reminder",
      entity_type: "mda",
      entity_id: "m1",
      dedupe_key: expect.stringContaining("m1"),
    });
    // The admin contact is the most recently signed-in, non-banned admin with an email.
    expect(rows[0].payload).toMatchObject({
      appUrl: APP_URL,
      recipientName: "Amina Bello",
      mdaName: "Ministry of Health",
      actualsThrough: "2026-09-30",
      adminContact: { name: "Zainab Admin", email: "a1@e.org" },
    });
    expect(run.queued).toBe(2);
    expect(run.preview?.subject).toBe("Reminder for Amina Bello");

    // WhatsApp: one message to u1 (de-duplicated), u2 not reached.
    const [, report, planned, notReached, options] = recordWhatsApp.mock.calls[0];
    expect(report).toBe("monthly_reminder");
    expect(planned).toHaveLength(1);
    expect(planned[0].recipient).toMatchObject({ userId: "u1", phone: "+2348030000001", label: "Ministry of Health" });
    expect(planned[0].message.bodyParams[0]).toBe("Amina");
    expect(planned[0].subject).toContain("m1");
    expect(notReached).toEqual([{ name: "Bala Musa", label: "Ministry of Health", reason: "No WhatsApp number" }]);
    expect(options.dryRun).toBe(false);
    expect(options.sample.bodyParams[0]).toBe("[Name]");
  });

  it("queues nothing on a dry run", async () => {
    const run = await runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: true });
    expect(run.queued).toBe(0);
    expect(fake.on("email_delivery_events")).toHaveLength(0);
    expect(recordWhatsApp.mock.calls[0][4].dryRun).toBe(true);
  });

  it("handles no reminders and no eligible admin", async () => {
    planReminders.mockReturnValue(reminderPlan([]));
    setup({ profiles: { data: profiles.filter((p) => p.role !== "admin") } });
    const run = await runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false });
    expect(run.queued).toBe(0);
    expect(run.preview).toBeNull();
    expect(recordWhatsApp.mock.calls[0][4].sample).toBeNull();
  });

  it("reports WhatsApp data errors without stopping the emails", async () => {
    loadContacts.mockRejectedValue({ message: "relation whatsapp_contacts does not exist" });
    const run = await runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false });
    expect(run.queued).toBe(2);
    expect(recordWhatsApp).not.toHaveBeenCalled();
    expect(run.whatsapp).toMatchObject({
      template: expect.any(String),
      messages: [],
      recorded: 0,
      error: "WhatsApp data could not be loaded: relation whatsapp_contacts does not exist",
      sample: expect.stringContaining("[Name]"),
    });
    const members = planReminders.mock.calls[0][0].members as Array<{ monthlyReminderWhatsApp: boolean }>;
    expect(members.every((m) => !m.monthlyReminderWhatsApp)).toBe(true);
  });

  it("reports a WhatsApp preferences error the same way", async () => {
    setup({
      notification_preferences: (q) =>
        String(q.arg("select")?.[0]).includes("whatsapp_") ? { error: { message: "column missing" } } : { data: [] },
    });
    const run = await runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: true });
    expect(run.whatsapp.error).toContain("column missing");
  });

  it("throws when a core loader fails", async () => {
    setup({ mdas: { error: { message: "mdas failed" } } });
    await expect(runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false })).rejects.toMatchObject({ message: "mdas failed" });
    setup({ user_mda_memberships: { error: { message: "memberships failed" } } });
    await expect(runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false })).rejects.toMatchObject({ message: "memberships failed" });
    setup({ profiles: { error: { message: "profiles failed" } } });
    await expect(runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false })).rejects.toMatchObject({ message: "profiles failed" });
    setup({ notification_preferences: { error: { message: "prefs failed" } } });
    await expect(runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false })).rejects.toMatchObject({ message: "prefs failed" });
    setup({ email_delivery_events: { error: { message: "upsert failed" } } });
    await expect(runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false })).rejects.toMatchObject({ message: "upsert failed" });
    setup();
    fake.raw.auth.admin.listUsers.mockResolvedValue({ data: { users: [] }, error: { message: "auth admin failed" } } as never);
    await expect(runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false })).rejects.toMatchObject({ message: "auth admin failed" });
  });

  it("pages through auth users 1000 at a time", async () => {
    const page1 = Array.from({ length: 1000 }, (_, i) => ({ id: `x${i}`, email: `x${i}@e.org`, last_sign_in_at: null }));
    fake.raw.auth.admin.listUsers
      .mockResolvedValueOnce({ data: { users: page1 }, error: null } as never)
      .mockResolvedValueOnce({ data: { users: accounts }, error: null } as never);
    await runMonthlyReminders({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: true });
    expect((fake.raw.auth.admin.listUsers.mock.calls as unknown[][]).map((c) => c[0])).toEqual([
      { page: 1, perPage: 1000 },
      { page: 2, perPage: 1000 },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Executive summary
// ---------------------------------------------------------------------------

describe("runExecutiveSummary", () => {
  it("emails non-banned admins and reviewers who have not opted out", async () => {
    const run = await runExecutiveSummary({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false });
    // All memberships (no submitter filter).
    expect(fake.last("user_mda_memberships").arg("in")).toBeUndefined();
    expect(buildSummary.mock.calls[0][0]).toMatchObject({ runDate: RUN_DATE, appUrl: APP_URL });
    expect(buildSummary.mock.calls[0][0].mdaMeta).toHaveLength(1);
    // r1's ban has expired, so r1 (named by email) is included; a2 is banned.
    expect(run.recipients).toEqual([
      { name: "r1@e.org", email: "r1@e.org", role: "reviewer" },
      { name: "Zainab Admin", email: "a1@e.org", role: "admin" },
    ]);
    const rows = fake.on("email_delivery_events").find((q) => q.op === "upsert")!.payload as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.dedupe_key)).toEqual([expect.stringContaining("2026-11"), expect.stringContaining("2026-11")]);
    expect(rows[0]).toMatchObject({ template_key: "executive_summary", entity_type: "executive_summary", entity_id: null, payload: summaryModel });
    expect(run.queued).toBe(2);
    expect(run.preview.subject).toBe("Summary");

    // WhatsApp: list commissioner, then a1 (the system_admin with a1's phone is dropped as a duplicate).
    const [, report, planned, notReached] = recordWhatsApp.mock.calls[0];
    expect(report).toBe("executive_summary");
    expect(planned.map((p: { recipient: { name: string } }) => p.recipient.name)).toEqual(["Commissioner", "Same phone"]);
    expect(planned[0]).toMatchObject({ subject: "2026-11", summary: summaryModel, message: summaryMessage });
    expect(notReached.map((n: { name: string }) => n.name)).toEqual(expect.arrayContaining(["r1@e.org"]));
  });

  it("excludes recipients who turned the summary off", async () => {
    setup({
      notification_preferences: (q) =>
        String(q.arg("select")?.[0]).includes("whatsapp_")
          ? { data: [] }
          : { data: [{ user_id: "a1", entry_comment_emails: true, monthly_reminder_emails: true, executive_summary_emails: false }] },
    });
    const run = await runExecutiveSummary({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: true });
    expect(run.recipients.map((r) => r.email)).toEqual(["r1@e.org"]);
    expect(run.queued).toBe(0);
  });

  it("reports WhatsApp as unavailable with the summary sample", async () => {
    loadContacts.mockRejectedValue(new Error("boom"));
    const run = await runExecutiveSummary({ runDate: RUN_DATE, appUrl: APP_URL, dryRun: false });
    expect(run.whatsapp.error).toBe("WhatsApp data could not be loaded: boom");
    expect(run.whatsapp.sample).toContain("[PDF: summary.pdf]");
  });
});

// ---------------------------------------------------------------------------
// Quarter published alert
// ---------------------------------------------------------------------------

describe("runQuarterPublishedAlert", () => {
  const report = {
    id: "rep-1",
    slug: "2026-q3",
    fiscal_year: 2026,
    quarter: 3,
    full_year_only: false,
    data_status: "published",
    is_listed: true,
    published_at: "2026-11-04T10:00:00Z",
  };

  it("records an empty run when nothing is due", async () => {
    setup({ bir_reports: { data: [{ ...report, published_at: "2026-09-01T00:00:00Z" }] } });
    const run = await runQuarterPublishedAlert({ runDate: RUN_DATE, dryRun: false });
    expect(run).toMatchObject({ report: null, alert: null });
    expect(recordWhatsApp).toHaveBeenCalledWith(fake.client, "quarter_published", [], [], { dryRun: false });
    expect(fake.on("bir_figures")).toHaveLength(0);
  });

  it("reports WhatsApp unavailable when nothing is due and data failed", async () => {
    setup({ bir_reports: { data: [] } });
    loadContacts.mockRejectedValue(new Error("nope"));
    const run = await runQuarterPublishedAlert({ runDate: RUN_DATE, dryRun: false });
    expect(run.whatsapp).toMatchObject({ error: expect.stringContaining("nope"), sample: null });
    expect(recordWhatsApp).not.toHaveBeenCalled();
  });

  it("announces the latest published quarter with the sector figures", async () => {
    setup({
      bir_reports: { data: [report] },
      bir_figures: { data: { original_budget: "1000000000", revised_budget: null, ytd_actual: 250000000 } },
    });
    const run = await runQuarterPublishedAlert({ runDate: RUN_DATE, dryRun: true });
    const figures = fake.last("bir_figures");
    expect(figures.all("eq")).toEqual([
      ["report_id", "rep-1"],
      ["lens", "mda"],
      ["econ_class", "total"],
      ["code", expect.any(String)],
    ]);
    expect(run.report).toEqual({ slug: "2026-q3", publishedAt: report.published_at });
    expect(run.alert).toMatchObject({ slug: "2026-q3", budget: 1e9, spent: 2.5e8, share: 0.25 });
    const [, kind, planned, , options] = recordWhatsApp.mock.calls[0];
    expect(kind).toBe("quarter_published");
    // Not banned users with consent + list contacts; one per phone.
    expect(planned.map((p: { recipient: { name: string } }) => p.recipient.name)).toEqual(["Commissioner", "Same phone", "Amina Bello"]);
    expect(planned[0].subject).toBe("2026-q3");
    expect(options).toMatchObject({ dryRun: true });
  });

  it("throws report and figure errors", async () => {
    setup({ bir_reports: { error: { message: "reports" } } });
    await expect(runQuarterPublishedAlert({ runDate: RUN_DATE, dryRun: false })).rejects.toMatchObject({ message: "reports" });
    setup({ bir_reports: { data: [report] }, bir_figures: { error: { message: "figures" } } });
    await expect(runQuarterPublishedAlert({ runDate: RUN_DATE, dryRun: false })).rejects.toMatchObject({ message: "figures" });
  });

  it("returns the alert with WhatsApp unavailable", async () => {
    setup({ bir_reports: { data: [report] }, bir_figures: { data: null } });
    loadContacts.mockRejectedValue(new Error("down"));
    const run = await runQuarterPublishedAlert({ runDate: RUN_DATE, dryRun: false });
    expect(run.alert).toMatchObject({ budget: null, spent: null, share: null });
    expect(run.whatsapp.error).toContain("down");
    expect(run.whatsapp.sample).toContain("not in the report");
  });
});

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

function row(overrides: Record<string, unknown>) {
  return {
    id: "o1",
    recipient_id: "u1",
    recipient_email: "u1@e.org",
    template_key: "monthly_reminder",
    entity_id: null,
    payload: { recipientName: "Amina" },
    attempts: 1,
    dedupe_key: "dk-1",
    ...overrides,
  };
}

const comment = {
  id: "cm1",
  entry_type: "funding_entry",
  entry_id: "abcdef1234567890",
  body: "Please attach the voucher",
  author_id: "a1",
  author_name: "Zainab Admin",
  author_role: "admin",
  created_at: "2026-11-02T10:00:00Z",
};

function commentTables(overrides: Tables = {}): Tables {
  return {
    entry_comments: (q) =>
      q.terminal === "maybeSingle"
        ? { data: comment }
        : {
            data: [
              { id: "p2", body: "Earlier by admin", author_id: "a1", author_name: "Zainab Admin", author_role: "admin", created_at: "2026-11-01T12:00:00Z" },
              { id: "p1", body: "Uploaded", author_id: "u1", author_name: "Amina Bello", author_role: "mda_user", created_at: "2026-11-01T10:00:00Z" },
            ],
          },
    funding_entries: {
      data: {
        id: comment.entry_id,
        public_id: null,
        amount: "1500000.50",
        transaction_date: "2026-10-15",
        fiscal_year: 2026,
        quarter: 4,
        reference_no: null,
        entered_by: "u2",
        mda: { name: "Ministry of Health", abbreviation: "SMOH" },
        source: { name: "Statutory allocation" },
      },
    },
    expenditure_entries: {
      data: {
        id: "exp-1",
        public_id: "EXP-0001",
        amount: 99,
        transaction_date: "2026-10-01",
        fiscal_year: 2026,
        quarter: 4,
        voucher_ref_no: "V-9",
        entered_by: null,
        mda: null,
        category: null,
      },
    },
    profiles: { data: [{ id: "u1", full_name: "Amina Bello", role: "mda_user" }, { id: "u2", full_name: " Bala Musa ", role: "mda_user" }] },
    budget_implementation_report_publications: { data: [{ id: "pub" }] },
    ...overrides,
  };
}

describe("dispatchQueuedEmails", () => {
  it("refuses to run without Resend configured", async () => {
    emailConfigured.mockReturnValue(false);
    await expect(dispatchQueuedEmails({ appUrl: APP_URL })).rejects.toThrow(/RESEND_API_KEY/);
    expect(fake.queries).toHaveLength(0);
  });

  it("throws claim errors and passes the limit", async () => {
    setup({ claim_email_deliveries: { error: { message: "claim failed" } } });
    await expect(dispatchQueuedEmails({ appUrl: APP_URL, limit: 7 })).rejects.toMatchObject({ message: "claim failed" });
    expect(fake.last("claim_email_deliveries").payload).toEqual({ p_limit: 7 });
  });

  it("renders and sends each template, recording outcomes", async () => {
    setup({
      ...commentTables(),
      claim_email_deliveries: {
        data: [
          row({ id: "mr", template_key: "monthly_reminder" }),
          row({ id: "es1", template_key: "executive_summary", payload: summaryModel, dedupe_key: null }),
          row({ id: "es2", template_key: "executive_summary", payload: summaryModel }),
          row({ id: "cm", template_key: "entry_comment", entity_id: "cm1" }),
          row({ id: "unknown", template_key: "weekly_digest" }),
          row({ id: "fail", attempts: 2 }),
          row({ id: "dead", attempts: 5 }),
        ],
      },
    });
    sendEmail
      .mockResolvedValueOnce({ sent: true, messageId: "re_mr" })
      .mockResolvedValueOnce({ sent: true, messageId: "re_es1" })
      .mockResolvedValueOnce({ sent: true, messageId: "re_es2" })
      .mockResolvedValueOnce({ sent: true, messageId: "re_cm" })
      .mockResolvedValueOnce({ sent: false, error: "429" })
      .mockResolvedValueOnce({ sent: false, error: "hard bounce" });

    const result = await dispatchQueuedEmails({ appUrl: APP_URL });
    expect(result).toEqual({ claimed: 7, sent: 4, failed: 1, retrying: 1, skipped: 1 });

    // Executive summary PDF rendered once and attached to both.
    expect(renderPdf).toHaveBeenCalledTimes(1);
    const es1 = sendEmail.mock.calls[1][0];
    expect(es1.attachments).toEqual([{ filename: "summary.pdf", content: expect.any(Buffer) }]);
    expect(es1.idempotencyKey).toBe("es1");
    expect(sendEmail.mock.calls[2][0].attachments[0].content).toBe(es1.attachments[0].content);
    expect(sendEmail.mock.calls[0][0]).toMatchObject({ to: "u1@e.org", subject: "Reminder for Amina", idempotencyKey: "dk-1" });

    // Comment model built from live data.
    const model = renderComment.mock.calls[0][0] as Record<string, unknown> & {
      recipient: Record<string, unknown>;
      entry: Record<string, unknown>;
      previousComment: Record<string, unknown> | null;
    };
    expect(model.recipient).toEqual({ name: "Amina Bello", side: "mda", previouslyCommented: true });
    expect(model.previousComment).toMatchObject({ authorName: "Amina Bello", body: "Uploaded" });
    expect(model.entry).toMatchObject({
      type: "funding_entry",
      publicId: "abcdef12",
      url: `${APP_URL}/entries/funding/${comment.entry_id}`,
      mdaName: "Ministry of Health",
      mdaAbbreviation: "SMOH",
      amount: 1500000.5,
      detailLabel: "Funding source",
      detailValue: "Statutory allocation",
      referenceLabel: "Reference no.",
      referenceValue: "—",
      recordedBy: "Bala Musa",
      quarterPublished: true,
    });
    const thread = fake.on("entry_comments").find((q) => q.terminal === undefined)!;
    expect(thread.all("eq")).toEqual([["entry_type", "funding_entry"], ["entry_id", comment.entry_id]]);
    expect(thread.arg("lt")).toEqual(["created_at", comment.created_at]);
    expect(fake.last("profiles").arg("in")).toEqual(["id", ["u1", "u2"]]);
    expect(fake.last("budget_implementation_report_publications").all("eq")).toEqual([["fiscal_year", 2026], ["quarter", 4]]);

    const outcome = Object.fromEntries(
      fake.on("email_delivery_events").filter((q) => q.op === "update").map((q) => [q.arg("eq")?.[1], q.payload as Record<string, unknown>]),
    );
    expect(outcome.mr).toMatchObject({ status: "sent", provider_message_id: "re_mr", error_message: null });
    expect(outcome.unknown).toMatchObject({ status: "skipped" });
    expect(outcome.fail).toEqual({ status: "queued", error_message: "429" });
    expect(outcome.dead).toEqual({ status: "failed", error_message: "hard bounce" });
  });

  it("builds expenditure comment models with fallbacks and oversight recipients", async () => {
    setup({
      ...commentTables({
        entry_comments: (q) =>
          q.terminal === "maybeSingle" ? { data: { ...comment, entry_type: "expenditure_entry", entry_id: "exp-1" } } : { data: null },
        profiles: { data: [{ id: "a1", full_name: null, role: "admin" }] },
        budget_implementation_report_publications: { data: [] },
      }),
      claim_email_deliveries: { data: [row({ template_key: "entry_comment", entity_id: "cm1", recipient_id: "a1" })] },
    });
    await dispatchQueuedEmails({ appUrl: APP_URL });
    const model = renderComment.mock.calls[0][0] as { recipient: unknown; entry: Record<string, unknown>; previousComment: unknown };
    expect(model.recipient).toEqual({ name: "there", side: "oversight", previouslyCommented: false });
    expect(model.previousComment).toBeNull();
    expect(model.entry).toMatchObject({
      type: "expenditure_entry",
      publicId: "EXP-0001",
      url: `${APP_URL}/entries/expenditure/exp-1`,
      mdaName: "Unknown MDA",
      mdaAbbreviation: null,
      detailLabel: "Expenditure category",
      detailValue: "—",
      referenceLabel: "Voucher ref. no.",
      referenceValue: "V-9",
      recordedBy: null,
      quarterPublished: false,
    });
    expect(fake.last("profiles").arg("in")).toEqual(["id", ["a1"]]);
  });

  it("skips comments whose comment, entry or recipient is gone", async () => {
    for (const overrides of [
      { entry_comments: { data: null } },
      { funding_entries: { data: null } },
      { profiles: { data: [] } },
    ] as Tables[]) {
      setup({ ...commentTables(overrides), claim_email_deliveries: { data: [row({ template_key: "entry_comment", entity_id: "cm1" })] } });
      const result = await dispatchQueuedEmails({ appUrl: APP_URL });
      expect(result).toMatchObject({ skipped: 1, sent: 0 });
    }
    // A comment row with no entity id is skipped too.
    setup({ claim_email_deliveries: { data: [row({ template_key: "entry_comment", entity_id: null })] } });
    expect((await dispatchQueuedEmails({ appUrl: APP_URL })).skipped).toBe(1);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("retries rows whose rendering throws", async () => {
    setup({ claim_email_deliveries: { data: [row({ id: "bad", template_key: "executive_summary", payload: summaryModel })] } });
    renderPdf.mockImplementationOnce(() => {
      throw new Error("font missing");
    });
    const result = await dispatchQueuedEmails({ appUrl: APP_URL });
    expect(result).toMatchObject({ retrying: 1 });
    const update = fake.on("email_delivery_events").find((q) => q.op === "update")!;
    expect(update.payload).toEqual({ status: "queued", error_message: "Render failed: font missing" });

    setup({ claim_email_deliveries: { data: [row({ id: "bad2", attempts: 9 })] } });
    renderReminder.mockImplementationOnce(() => {
      throw "plain";
    });
    expect(await dispatchQueuedEmails({ appUrl: APP_URL })).toMatchObject({ failed: 1 });
    expect(fake.on("email_delivery_events").find((q) => q.op === "update")!.payload).toEqual({
      status: "failed",
      error_message: "Render failed: plain",
    });
  });
});

describe("drainOutbox", () => {
  it("runs batches until the queue empties", async () => {
    let batch = 0;
    setup({
      claim_email_deliveries: () => {
        batch += 1;
        return { data: batch <= 2 ? [row({ id: `b${batch}` })] : [] };
      },
    });
    const total = await drainOutbox({ appUrl: APP_URL });
    expect(total).toEqual({ claimed: 2, sent: 2, failed: 0, retrying: 0, skipped: 0 });
    expect(batch).toBe(3);
  });

  it("stops when a batch only produced retries, and honours maxBatches", async () => {
    setup({ claim_email_deliveries: { data: [row({})] } });
    sendEmail.mockResolvedValue({ sent: false, error: "x" });
    expect(await drainOutbox({ appUrl: APP_URL })).toMatchObject({ claimed: 1, retrying: 1 });
    expect(fake.on("claim_email_deliveries")).toHaveLength(1);

    sendEmail.mockResolvedValue({ sent: true, messageId: "m" });
    setup({ claim_email_deliveries: { data: [row({})] } });
    expect(await drainOutbox({ appUrl: APP_URL, maxBatches: 2 })).toMatchObject({ claimed: 2, sent: 2 });
  });
});
