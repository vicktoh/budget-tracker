import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fx from "@/test/reporting-fixtures";
import { buildExecutiveSummary } from "@/lib/notifications/executive-summary";
import { planMonthlyReminders, type ReminderMember } from "@/lib/notifications/monthly-reminder";
import {
  buildTemplateRequest,
  collectAudience,
  executiveSummaryWhatsApp,
  formatPhone,
  maskPhone,
  monthlyReminderWhatsApp,
  normalisePhone,
  outstandingMonthsLabel,
  placeholderCount,
  quarterAlertFrom,
  quarterPublishedWhatsApp,
  quarterToAnnounce,
  reachListContact,
  reachUser,
  renderWhatsAppText,
  WHATSAPP_TEMPLATES,
  whatsAppDedupeKey,
  type PublicReportRow,
  type WhatsAppContact,
} from "@/lib/notifications/whatsapp";
import {
  keywordOf,
  parseWebhook,
  shouldApplyStatus,
  verifyWebhookSignature,
} from "@/lib/notifications/whatsapp-webhook";
import { sendWhatsAppRequest, uploadWhatsAppMedia, whatsAppMode, whatsAppStatus } from "@/lib/server/whatsapp";
import { recordWhatsApp, type PlannedWhatsApp } from "@/lib/server/whatsapp-outbox";
import type { ReportingDataset } from "@/lib/reporting/types";

afterEach(() => {
  vi.unstubAllEnvs();
});

function contact(overrides: Partial<WhatsAppContact> = {}): WhatsAppContact {
  return {
    id: "c1",
    user_id: null,
    list_role: "commissioner",
    name: "Hon. Commissioner",
    title: "Commissioner for Health",
    phone_e164: "+2348031234567",
    executive_summary: true,
    quarter_published: true,
    active: true,
    opted_out_at: null,
    ...overrides,
  };
}

describe("phone numbers", () => {
  it("normalises Nigerian and international numbers to E.164", () => {
    expect(normalisePhone("0803 123 4567")).toBe("+2348031234567");
    expect(normalisePhone("0803-123-4567")).toBe("+2348031234567");
    expect(normalisePhone("803 123 4567")).toBe("+2348031234567");
    expect(normalisePhone("2348031234567")).toBe("+2348031234567");
    expect(normalisePhone("+234 (803) 123 4567")).toBe("+2348031234567");
    expect(normalisePhone("+44 7700 900123")).toBe("+447700900123");
    expect(normalisePhone("00447700900123")).toBe("+447700900123");
  });

  it("rejects numbers that cannot be valid", () => {
    expect(normalisePhone("")).toBeNull();
    expect(normalisePhone("0803 123 456")).toBeNull(); // 10 digits
    expect(normalisePhone("0603 123 4567")).toBeNull(); // not a Nigerian mobile prefix
    expect(normalisePhone("+234 803 123 45678")).toBeNull();
    expect(normalisePhone("phone: 0803")).toBeNull();
    expect(normalisePhone("0803+1234567")).toBeNull();
  });

  it("formats and masks", () => {
    expect(formatPhone("+2348031234567")).toBe("+234 803 123 4567");
    expect(maskPhone("+2348031234567")).toBe("+234 803 *** 4567");
    expect(maskPhone("+447700900123")).toBe("+447 *** 0123");
  });
});

describe("templates", () => {
  for (const template of Object.values(WHATSAPP_TEMPLATES)) {
    it(`${template.name} meets Meta's template rules`, () => {
      expect(template.name).toMatch(/^[a-z0-9_]{1,512}$/);
      expect(template.bodyExample).toHaveLength(placeholderCount(template.body));
      // Blanks are numbered 1..n without gaps.
      const numbers = [...template.body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
      expect(new Set(numbers)).toEqual(new Set(Array.from({ length: numbers.length }, (_, i) => i + 1)));
      // The body may not start or end with a blank.
      expect(template.body.trim()).not.toMatch(/^\{\{\d+\}\}/);
      expect(template.body.trim()).not.toMatch(/\{\{\d+\}\}$/);
      expect(template.body.length).toBeLessThanOrEqual(1024);
      expect(template.footer.length).toBeLessThanOrEqual(60);
      if (template.button) {
        expect(template.button.text.length).toBeLessThanOrEqual(25);
        expect(template.button.url).toMatch(/^https:\/\/kanohealthbudget\.org\/.*\{\{1\}\}$/);
      }
    });
  }

  it("builds the Cloud API request for a template with a button", () => {
    const message = monthlyReminderWhatsApp({
      recipientName: "Amina Bello",
      mdaName: "Hospital Management Board",
      period: { year: 2026 },
      outstandingMonths: [10],
    });
    expect(buildTemplateRequest(message, "+2348031234567")).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "2348031234567",
      type: "template",
      template: {
        name: "mda_monthly_entries_reminder",
        language: { code: "en" },
        components: [
          {
            type: "body",
            parameters: [
              { type: "text", text: "Amina" },
              { type: "text", text: "Hospital Management Board" },
              { type: "text", text: "October 2026" },
            ],
          },
          { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: "expenditure/new" }] },
        ],
      },
    });
    expect(renderWhatsAppText(message)).toBe(
      [
        "Hello Amina. The Kano Health Budget platform has no funding or expenditure entries from Hospital Management Board for October 2026. Please record the entries for these months on the platform.",
        "",
        "Reply STOP to stop these messages",
        "[Record entries: https://kanohealthbudget.org/expenditure/new]",
      ].join("\n"),
    );
  });

  it("lists months in order", () => {
    expect(outstandingMonthsLabel({ year: 2026 }, [9, 8])).toBe("August and September 2026");
    expect(outstandingMonthsLabel({ year: 2026 }, [7, 8, 9])).toBe("July, August and September 2026");
  });
});

describe("executive summary on WhatsApp", () => {
  const dataset = {
    funding: fx.fundingFixtures(),
    expenditure: fx.expenditureFixtures(),
    budgets: fx.budgetFixtures(),
    approvedBudgetLines: [],
    revenues: fx.revenueFixtures(),
    monthly: fx.monthlyFixtures(),
    aopActivities: fx.aopFixtures(),
    publications: [],
  } as unknown as ReportingDataset;
  const summary = buildExecutiveSummary({
    runDate: new Date("2026-11-07T08:00:00Z"),
    appUrl: "https://kanohealthbudget.org",
    dataset,
    mdaMeta: [],
    users: [],
    memberships: [],
  });

  it("carries the summary's own figures and its PDF", () => {
    const message = executiveSummaryWhatsApp(summary);
    expect(message.documentFilename).toBe(summary.pdfFilename);
    expect(message.bodyParams[0]).toBe("November 2026");
    expect(message.bodyParams[1]).toBe("2026");
    expect(message.bodyParams[9]).toBe(String(summary.mdaCount));
    expect(message.bodyParams[8]).toBe(String(summary.mdas.filter((m) => m.lagging).length));
    const text = renderWhatsAppText(message);
    expect(text.startsWith(`[PDF: ${summary.pdfFilename}]`)).toBe(true);
    expect(text).toContain(`Approved budget: ₦`);
    expect(text).not.toMatch(/\{\{\d+\}\}/);
  });

  it("needs the uploaded PDF to build the request", () => {
    const message = executiveSummaryWhatsApp(summary);
    expect(() => buildTemplateRequest(message, "+2348031234567")).toThrow(/uploaded document/);
    const request = buildTemplateRequest(message, "+2348031234567", "MEDIA-1");
    expect(request.template.components[0]).toEqual({
      type: "header",
      parameters: [{ type: "document", document: { id: "MEDIA-1", filename: summary.pdfFilename } }],
    });
    expect((request.template.components[1].parameters as unknown[]).length).toBe(10);
  });
});

describe("quarter published alert", () => {
  const report = (overrides: Partial<PublicReportRow>): PublicReportRow => ({
    slug: "2026-Q3",
    fiscal_year: 2026,
    quarter: 3,
    full_year_only: false,
    data_status: "published",
    is_listed: true,
    published_at: "2026-11-05T13:59:29Z",
    ...overrides,
  });

  it("announces the latest published period within 14 days", () => {
    const reports = [
      report({}),
      report({ slug: "2026-Q2", quarter: 2, published_at: "2026-10-22T09:00:00Z" }),
      // Back-filled history published later must not be announced.
      report({ slug: "2024-Q4", fiscal_year: 2024, quarter: 4, published_at: "2026-11-06T08:00:00Z" }),
    ];
    expect(quarterToAnnounce(reports, new Date("2026-11-06T09:00:00Z"))?.slug).toBe("2026-Q3");
    expect(quarterToAnnounce(reports, new Date("2026-11-20T09:00:00Z"))).toBeNull();
    expect(quarterToAnnounce(reports, new Date("2026-11-04T09:00:00Z"))).toBeNull();
  });

  it("ignores unpublished, unlisted and full-year-only reports", () => {
    const now = new Date("2026-11-06T09:00:00Z");
    expect(quarterToAnnounce([report({ data_status: "download_only" })], now)).toBeNull();
    expect(quarterToAnnounce([report({ is_listed: false })], now)).toBeNull();
    expect(quarterToAnnounce([report({ full_year_only: true })], now)).toBeNull();
    expect(quarterToAnnounce([report({ published_at: null })], now)).toBeNull();
  });

  it("uses the health-sector row: spent over original budget", () => {
    const alert = quarterAlertFrom(report({}), {
      original_budget: "214839309263.70",
      revised_budget: null,
      ytd_actual: "138957139523.02",
    });
    expect(alert).toMatchObject({ slug: "2026-Q3", periodLabel: "January–September 2026" });
    expect(renderWhatsAppText(quarterPublishedWhatsApp(alert))).toBe(
      [
        "The Q3 2026 Budget Implementation Report is published on kanohealthbudget.org.",
        "",
        "Health sector, January–September 2026: approved budget ₦214.84bn, spent ₦138.96bn, 64.7% of the budget.",
        "",
        "Reply STOP to stop these messages",
        "[View the report: https://kanohealthbudget.org/reports/2026-Q3]",
      ].join("\n"),
    );
  });

  it("says when the report has no health-sector figures", () => {
    const alert = quarterAlertFrom(report({ quarter: 4, slug: "2026-Q4" }), null);
    const text = renderWhatsAppText(quarterPublishedWhatsApp(alert));
    expect(text).toContain("Health sector, full year 2026: approved budget not in the report, spent not in the report");
  });
});

describe("who receives WhatsApp messages", () => {
  const user = { id: "u1", name: "Amina", label: "Viewer" };

  it("sends to list contacts unless deactivated, stopped or turned off", () => {
    expect(reachListContact("executive_summary", contact()).ok).toBe(true);
    const cases: Array<[Partial<WhatsAppContact>, string]> = [
      [{ active: false }, "Deactivated by an Admin"],
      [{ opted_out_at: "2026-11-06T10:00:00Z" }, "Replied STOP on 6 Nov 2026"],
      [{ executive_summary: false }, "This report is turned off for this recipient"],
    ];
    for (const [overrides, reason] of cases) {
      const reach = reachListContact("executive_summary", contact(overrides));
      expect(reach).toEqual({ ok: false, notReached: { name: "Hon. Commissioner", label: "Commissioner", reason } });
    }
    expect(reachListContact("quarter_published", contact({ executive_summary: false })).ok).toBe(true);
    expect(reachListContact("monthly_reminder", contact()).ok).toBe(false);
  });

  it("sends to users only with a consented number and the report on", () => {
    const own = contact({ id: "c2", user_id: "u1", list_role: null, name: null });
    expect(reachUser("executive_summary", user, own, undefined)).toEqual({
      ok: true,
      recipient: { contactId: "c2", userId: "u1", name: "Amina", label: "Viewer", phone: "+2348031234567" },
    });
    expect(reachUser("executive_summary", user, undefined, undefined)).toMatchObject({
      ok: false,
      notReached: { reason: "No WhatsApp number" },
    });
    expect(
      reachUser("executive_summary", user, own, {
        whatsapp_executive_summary: false,
        whatsapp_monthly_reminder: true,
        whatsapp_quarter_published: true,
      }),
    ).toMatchObject({ ok: false, notReached: { reason: "Turned off in settings" } });
    expect(reachUser("quarter_published", user, { ...own, opted_out_at: "2026-11-06T10:00:00Z" }, undefined)).toMatchObject({
      ok: false,
      notReached: { reason: "Replied STOP on 6 Nov 2026" },
    });
  });

  it("sends once per number", () => {
    const audience = collectAudience([
      reachListContact("executive_summary", contact()),
      reachUser("executive_summary", user, contact({ id: "c2", user_id: "u1", list_role: null }), undefined),
      reachUser("executive_summary", { id: "u2", name: "Bello", label: "Admin" }, undefined, undefined),
    ]);
    expect(audience.recipients.map((r) => r.contactId)).toEqual(["c1"]);
    expect(audience.notReached).toEqual([{ name: "Bello", label: "Admin", reason: "No WhatsApp number" }]);
  });

  it("plans a reminder for an MDA reachable only on WhatsApp", () => {
    const member: ReminderMember = {
      user_id: "u1",
      mda_id: fx.MDA_HEALTH,
      name: "Amina",
      email: "amina@example.gov.ng",
      role: "mda_user",
      banned: false,
      monthlyReminderEmails: false,
      monthlyReminderWhatsApp: true,
    };
    const plan = planMonthlyReminders({
      runDate: new Date("2026-11-05T08:00:00Z"),
      mdas: [{ id: fx.MDA_HEALTH, name: "Ministry of Health", active: true }],
      entries: [],
      lastEntryDates: new Map(),
      members: [member, { ...member, user_id: "u2", name: "Banned", banned: true }],
      publications: [],
      positions: new Map(),
    });
    expect(plan.reminders).toHaveLength(1);
    expect(plan.reminders[0].recipients).toEqual([]);
    expect(plan.reminders[0].whatsappRecipients).toEqual([{ user_id: "u1", name: "Amina" }]);
  });

  it("keeps dry-run rows apart from live ones", () => {
    expect(whatsAppDedupeKey("executive_summary", "2026-11", "+2348031234567")).toBe(
      "whatsapp:executive_summary:2026-11:+2348031234567",
    );
    expect(whatsAppDedupeKey("executive_summary", "2026-11", "+2348031234567", { dryRun: true })).toBe(
      "dry_run:whatsapp:executive_summary:2026-11:+2348031234567",
    );
  });
});

describe("channel mode and recording", () => {
  const planned: PlannedWhatsApp[] = [
    {
      recipient: { contactId: "c1", userId: null, name: "Hon. Commissioner", label: "Commissioner", phone: "+2348031234567" },
      subject: "2026-Q3",
      message: quarterPublishedWhatsApp({
        slug: "2026-Q3",
        fiscalYear: 2026,
        quarter: 3,
        periodLabel: "January–September 2026",
        budget: 1e11,
        spent: 5e10,
        share: 0.5,
      }),
    },
  ];

  function fakeService() {
    const upserts: Array<Array<Record<string, unknown>>> = [];
    const service = {
      from: (table: string) => {
        expect(table).toBe("whatsapp_delivery_events");
        return {
          upsert: (rows: Array<Record<string, unknown>>) => {
            upserts.push(rows);
            return { select: async () => ({ data: rows.map((_, i) => ({ id: String(i) })), error: null }) };
          },
        };
      },
    };
    return { service: service as never, upserts };
  }

  it("reads WHATSAPP_MODE, defaulting to off", () => {
    expect(whatsAppMode({})).toBe("off");
    expect(whatsAppMode({ WHATSAPP_MODE: "LIVE" })).toBe("live");
    expect(whatsAppMode({ WHATSAPP_MODE: "dry_run" })).toBe("dry_run");
    expect(whatsAppMode({ WHATSAPP_MODE: "yes" })).toBe("off");
    expect(whatsAppStatus({ WHATSAPP_MODE: "live", WHATSAPP_ACCESS_TOKEN: "t" })).toEqual({
      mode: "live",
      credentials: false,
      webhook: false,
    });
  });

  it("records nothing when off or for a dry-run request, but still returns the messages", async () => {
    const { service, upserts } = fakeService();
    vi.stubEnv("WHATSAPP_MODE", "");
    const off = await recordWhatsApp(service, "quarter_published", planned, [], { dryRun: false });
    expect(off).toMatchObject({ mode: "off", recorded: 0, template: "quarter_report_published" });
    expect(off.messages).toEqual([
      expect.objectContaining({ to: "Hon. Commissioner", label: "Commissioner", phone: "+234 803 *** 4567" }),
    ]);
    vi.stubEnv("WHATSAPP_MODE", "live");
    const request = await recordWhatsApp(service, "quarter_published", planned, [], { dryRun: true });
    expect(request.recorded).toBe(0);
    expect(upserts).toHaveLength(0);
  });

  it("records 'dry_run' rows in dry-run mode and 'queued' rows when live", async () => {
    const { service, upserts } = fakeService();
    vi.stubEnv("WHATSAPP_MODE", "dry_run");
    expect((await recordWhatsApp(service, "quarter_published", planned, [], { dryRun: false })).recorded).toBe(1);
    vi.stubEnv("WHATSAPP_MODE", "live");
    await recordWhatsApp(service, "quarter_published", planned, [], { dryRun: false });
    expect(upserts[0][0]).toMatchObject({
      status: "dry_run",
      dedupe_key: "dry_run:whatsapp:quarter_published:2026-Q3:+2348031234567",
      template_name: "quarter_report_published",
    });
    expect(upserts[1][0]).toMatchObject({ status: "queued", dedupe_key: "whatsapp:quarter_published:2026-Q3:+2348031234567" });
  });
});

describe("Cloud API client", () => {
  const credentials = { accessToken: "token", phoneNumberId: "123", graphVersion: "v23.0" };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

  it("sends and returns the message id", async () => {
    const fetchImpl = vi.fn(async () => json(200, { messages: [{ id: "wamid.1" }] }));
    const result = await sendWhatsAppRequest({ hello: 1 }, { credentials, fetchImpl });
    expect(result).toEqual({ sent: true, messageId: "wamid.1" });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://graph.facebook.com/v23.0/123/messages",
      expect.objectContaining({ method: "POST", headers: expect.objectContaining({ Authorization: "Bearer token" }) }),
    );
  });

  it("retries throttling and server errors, not bad requests", async () => {
    const send = (response: Response) => sendWhatsAppRequest({}, { credentials, fetchImpl: async () => response });
    expect(await send(json(429, { error: { code: 130429, message: "Rate limit hit" } }))).toMatchObject({ sent: false, retryable: true });
    expect(await send(json(500, {}))).toMatchObject({ sent: false, retryable: true });
    expect(
      await send(json(400, { error: { code: 132001, message: "Template name does not exist in the translation" } })),
    ).toEqual({ sent: false, retryable: false, error: "132001: Template name does not exist in the translation" });
    expect(
      await sendWhatsAppRequest({}, { credentials, fetchImpl: async () => Promise.reject(new Error("socket hang up")) }),
    ).toMatchObject({ sent: false, retryable: true, error: "Network error: socket hang up" });
  });

  it("uploads media and returns its id", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.body).toBeInstanceOf(FormData);
      return json(200, { id: "MEDIA-1" });
    });
    const id = await uploadWhatsAppMedia(
      { bytes: new Uint8Array([37, 80, 68, 70]), filename: "summary.pdf", mimeType: "application/pdf" },
      { credentials, fetchImpl },
    );
    expect(id).toBe("MEDIA-1");
    expect(fetchImpl.mock.calls[0][0]).toBe("https://graph.facebook.com/v23.0/123/media");
  });
});

describe("webhook", () => {
  const secret = "app-secret";
  const sign = (body: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

  it("verifies the signature", () => {
    const body = JSON.stringify({ object: "whatsapp_business_account" });
    expect(verifyWebhookSignature(body, sign(body), secret)).toBe(true);
    expect(verifyWebhookSignature(`${body} `, sign(body), secret)).toBe(false);
    expect(verifyWebhookSignature(body, null, secret)).toBe(false);
    expect(verifyWebhookSignature(body, "sha256=abc", secret)).toBe(false);
  });

  it("recognises STOP and START", () => {
    expect(keywordOf(" stop ")).toBe("stop");
    expect(keywordOf("Stop.")).toBe("stop");
    expect(keywordOf("UNSUBSCRIBE")).toBe("stop");
    expect(keywordOf("start")).toBe("start");
    expect(keywordOf("please stop sending")).toBeNull();
    expect(keywordOf("Thanks")).toBeNull();
  });

  it("reads keywords and statuses from Meta's payload", () => {
    const parsed = parseWebhook({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                messages: [
                  { from: "2348031234567", type: "text", text: { body: "STOP" } },
                  { from: "2348039999999", type: "button", button: { payload: "START", text: "Start" } },
                  { from: "2348030000000", type: "text", text: { body: "Hello" } },
                ],
                statuses: [
                  { id: "wamid.1", status: "delivered", timestamp: "1762430400" },
                  {
                    id: "wamid.2",
                    status: "failed",
                    timestamp: "1762430400",
                    errors: [{ code: 131026, title: "Message undeliverable", error_data: { details: "Not on WhatsApp" } }],
                  },
                  { id: "wamid.3", status: "deleted" },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(parsed.keywords).toEqual([
      { phone: "+2348031234567", keyword: "stop" },
      { phone: "+2348039999999", keyword: "start" },
    ]);
    expect(parsed.statuses).toEqual([
      { messageId: "wamid.1", status: "delivered", at: "2025-11-06T12:00:00.000Z", error: null },
      { messageId: "wamid.2", status: "failed", at: "2025-11-06T12:00:00.000Z", error: "131026: Message undeliverable: Not on WhatsApp" },
    ]);
    expect(parseWebhook(null)).toEqual({ keywords: [], statuses: [] });
  });

  it("never moves a status backwards", () => {
    expect(shouldApplyStatus("sent", "delivered")).toBe(true);
    expect(shouldApplyStatus("read", "delivered")).toBe(false);
    expect(shouldApplyStatus("delivered", "failed")).toBe(true);
    expect(shouldApplyStatus("failed", "read")).toBe(false);
  });
});

describe("WhatsApp migration contract", () => {
  const sql = readFileSync(resolve(process.cwd(), "supabase/migrations/20261106120000_whatsapp_notifications.sql"), "utf8");

  it("requires consent and a valid number for every contact", () => {
    expect(sql).toContain("phone_e164 text not null check (phone_e164 ~ '^\\+[1-9][0-9]{7,14}$')");
    expect(sql).toContain("consent_at timestamptz not null");
    expect(sql).toContain("check ((user_id is null) <> (list_role is null))");
  });

  it("protects contacts and the outbox with RLS", () => {
    expect(sql).toContain("alter table public.whatsapp_contacts enable row level security");
    expect(sql).toContain("alter table public.whatsapp_delivery_events enable row level security");
    // Users may only write their own row, never a list entry.
    expect(sql).toContain("(user_id = (select auth.uid()) and list_role is null)");
    expect(sql).toContain("grant execute on function public.claim_whatsapp_deliveries(integer) to service_role");
    expect(sql).toContain("revoke all on function public.claim_whatsapp_deliveries(integer) from authenticated");
  });

  it("adds WhatsApp preferences next to the email ones", () => {
    for (const column of ["whatsapp_executive_summary", "whatsapp_monthly_reminder", "whatsapp_quarter_published"]) {
      expect(sql).toContain(`add column ${column} boolean not null default true`);
    }
  });
});
