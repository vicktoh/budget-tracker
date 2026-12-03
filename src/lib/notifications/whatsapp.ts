/**
 * WhatsApp notifications: phone numbers, templates, message parameters and
 * who receives what. Pure functions only. Sending is in
 * `src/lib/server/whatsapp.ts`; the jobs that use this are in
 * `src/lib/server/notifications.ts`.
 *
 * A message the platform starts has to use a template Meta approved in
 * advance. The template text below is exactly what is submitted in WhatsApp
 * Manager (docs/whatsapp.md); the code only fills the numbered blanks.
 */
import type { ExecutiveSummaryModel } from "@/lib/notifications/executive-summary";
import { formatDay, formatNairaShort, formatPct, joinList, MONTH_NAMES, monthKey } from "@/lib/notifications/format";
import type { ReminderPeriod } from "@/lib/notifications/monthly-reminder";
import { periodLabel } from "@/lib/public/model";

export type WhatsAppReport = "executive_summary" | "monthly_reminder" | "quarter_published";

export const WHATSAPP_REPORTS: WhatsAppReport[] = ["executive_summary", "monthly_reminder", "quarter_published"];

export const REPORT_LABELS: Record<WhatsAppReport, string> = {
  executive_summary: "Monthly executive summary",
  monthly_reminder: "Monthly reminder",
  quarter_published: "Quarter published",
};

// ---------------------------------------------------------------------------
// Phone numbers
// ---------------------------------------------------------------------------

const NIGERIA = "234";

/**
 * E.164 ("+2348031234567") from what people type: "0803 123 4567",
 * "803-123-4567", "234 803 123 4567", "+44 7700 900123", "00447700900123".
 * Numbers without a country code are taken as Nigerian. Returns null when
 * the input cannot be a valid number.
 */
export function normalisePhone(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/[^\d\s+().-]/.test(trimmed)) return null;
  let digits = trimmed.replace(/[\s().-]/g, "");
  if (digits.indexOf("+") > 0 || (digits.match(/\+/g)?.length ?? 0) > 1) return null;

  let international: string;
  if (digits.startsWith("+")) international = digits.slice(1);
  else if (digits.startsWith("00")) international = digits.slice(2);
  else if (digits.startsWith("0")) international = NIGERIA + digits.slice(1);
  else if (digits.startsWith(NIGERIA) && digits.length === 13) international = digits;
  else if (digits.length === 10) international = NIGERIA + digits;
  else international = digits;
  digits = international;

  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  // Nigerian numbers: country code plus 10 digits, the first of them 7, 8 or 9.
  if (digits.startsWith(NIGERIA) && !/^234[789]\d{9}$/.test(digits)) return null;
  return `+${digits}`;
}

/** "+234 803 123 4567" for Nigerian numbers; other numbers as stored. */
export function formatPhone(e164: string): string {
  const match = e164.match(/^\+234(\d{3})(\d{3})(\d{4})$/);
  return match ? `+234 ${match[1]} ${match[2]} ${match[3]}` : e164;
}

/** "+234 803 *** 4567": enough to recognise a number in logs and previews. */
export function maskPhone(e164: string): string {
  const match = e164.match(/^\+234(\d{3})\d{3}(\d{4})$/);
  if (match) return `+234 ${match[1]} *** ${match[2]}`;
  return e164.length > 8 ? `${e164.slice(0, 4)} *** ${e164.slice(-4)}` : e164;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export const WHATSAPP_TEMPLATE_LANGUAGE = "en";
/** Base of the URL buttons. Meta fixes it when the template is approved. */
export const WHATSAPP_BUTTON_BASE_URL = "https://kanohealthbudget.org/";
export const WHATSAPP_FOOTER = "Reply STOP to stop these messages";

export type WhatsAppTemplate = {
  key: WhatsAppReport;
  /** Template name in WhatsApp Manager. */
  name: string;
  category: "UTILITY";
  /** A PDF sent as the message header. */
  header: { type: "document"; exampleFilename: string } | null;
  body: string;
  bodyExample: string[];
  footer: string;
  button: { text: string; url: string; example: string } | null;
};

export const WHATSAPP_TEMPLATES: Record<WhatsAppReport, WhatsAppTemplate> = {
  executive_summary: {
    key: "executive_summary",
    name: "health_budget_monthly_summary",
    category: "UTILITY",
    header: { type: "document", exampleFilename: "Kano-health-budget-summary-2026-11.pdf" },
    body: [
      "Kano State health budget summary for {{1}}. Figures are for FY {{2}}, with actuals recorded up to {{3}}.",
      "",
      "Approved budget: {{4}}",
      "Released: {{5}}, {{6}} of the budget",
      "Spent: {{7}}, {{8}} of the budget",
      "MDAs falling behind: {{9}} of {{10}}",
      "",
      "The full summary is attached.",
    ].join("\n"),
    bodyExample: ["November 2026", "2026", "30 Sept 2026", "₦146.20bn", "₦72.10bn", "49.3%", "₦58.10bn", "39.7%", "9", "18"],
    footer: WHATSAPP_FOOTER,
    button: null,
  },
  monthly_reminder: {
    key: "monthly_reminder",
    name: "mda_monthly_entries_reminder",
    category: "UTILITY",
    header: null,
    body:
      "Hello {{1}}. The Kano Health Budget platform has no funding or expenditure entries from {{2}} for {{3}}. " +
      "Please record the entries for these months on the platform.",
    bodyExample: ["Amina", "Hospital Management Board", "October 2026"],
    footer: WHATSAPP_FOOTER,
    button: { text: "Record entries", url: `${WHATSAPP_BUTTON_BASE_URL}{{1}}`, example: "expenditure/new" },
  },
  quarter_published: {
    key: "quarter_published",
    name: "quarter_report_published",
    category: "UTILITY",
    header: null,
    body: [
      "The {{1}} Budget Implementation Report is published on kanohealthbudget.org.",
      "",
      "Health sector, {{2}}: approved budget {{3}}, spent {{4}}, {{5}} of the budget.",
    ].join("\n"),
    bodyExample: ["Q3 2026", "January–September 2026", "₦214.84bn", "₦138.96bn", "64.7%"],
    footer: WHATSAPP_FOOTER,
    button: { text: "View the report", url: `${WHATSAPP_BUTTON_BASE_URL}reports/{{1}}`, example: "2026-Q3" },
  },
};

export function placeholderCount(text: string): number {
  const numbers = [...text.matchAll(/\{\{(\d+)\}\}/g)].map((match) => Number(match[1]));
  return numbers.length ? Math.max(...numbers) : 0;
}

/** Meta rejects parameters with new lines, tabs or more than four spaces in a row. */
function cleanParam(value: string): string {
  const cleaned = value.replace(/\s+/g, " ").trim();
  return cleaned || "—";
}

function fill(text: string, params: string[]): string {
  return text.replace(/\{\{(\d+)\}\}/g, (_, n: string) => params[Number(n) - 1] ?? `{{${n}}}`);
}

/** What one template message carries; stored in the outbox payload. */
export type WhatsAppMessage = {
  template: WhatsAppReport;
  bodyParams: string[];
  /** URL suffix for the template's button, if it has one. */
  buttonParam: string | null;
  /** Filename of the PDF header (executive summary). */
  documentFilename: string | null;
};

function message(template: WhatsAppReport, bodyParams: string[], buttonParam: string | null, documentFilename: string | null): WhatsAppMessage {
  const definition = WHATSAPP_TEMPLATES[template];
  const params = bodyParams.map(cleanParam);
  const expected = placeholderCount(definition.body);
  if (params.length !== expected) {
    throw new Error(`Template ${definition.name} needs ${expected} body values, got ${params.length}.`);
  }
  if (Boolean(definition.button) !== Boolean(buttonParam)) {
    throw new Error(`Template ${definition.name} button value ${definition.button ? "missing" : "not expected"}.`);
  }
  if (Boolean(definition.header) !== Boolean(documentFilename)) {
    throw new Error(`Template ${definition.name} document ${definition.header ? "missing" : "not expected"}.`);
  }
  return { template, bodyParams: params, buttonParam, documentFilename };
}

/** Plain-text preview of a message, as the recipient would read it. */
export function renderWhatsAppText(msg: WhatsAppMessage): string {
  const definition = WHATSAPP_TEMPLATES[msg.template];
  const lines: string[] = [];
  if (definition.header && msg.documentFilename) lines.push(`[PDF: ${msg.documentFilename}]`, "");
  lines.push(fill(definition.body, msg.bodyParams), "", definition.footer);
  if (definition.button && msg.buttonParam) {
    lines.push(`[${definition.button.text}: ${fill(definition.button.url, [msg.buttonParam])}]`);
  }
  return lines.join("\n");
}

/**
 * The Cloud API request body for one template message
 * (POST /{phone-number-id}/messages). `documentId` is the uploaded PDF's
 * media id.
 */
export function buildTemplateRequest(msg: WhatsAppMessage, to: string, documentId?: string | null) {
  const definition = WHATSAPP_TEMPLATES[msg.template];
  const components: Array<Record<string, unknown>> = [];
  if (definition.header) {
    if (!documentId || !msg.documentFilename) throw new Error(`Template ${definition.name} needs an uploaded document.`);
    components.push({
      type: "header",
      parameters: [{ type: "document", document: { id: documentId, filename: msg.documentFilename } }],
    });
  }
  components.push({ type: "body", parameters: msg.bodyParams.map((text) => ({ type: "text", text })) });
  if (definition.button && msg.buttonParam) {
    components.push({
      type: "button",
      sub_type: "url",
      index: "0",
      parameters: [{ type: "text", text: msg.buttonParam }],
    });
  }
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: to.replace(/^\+/, ""),
    type: "template",
    template: { name: definition.name, language: { code: WHATSAPP_TEMPLATE_LANGUAGE }, components },
  };
}

// ---------------------------------------------------------------------------
// Message content
// ---------------------------------------------------------------------------

export function executiveSummaryWhatsApp(model: ExecutiveSummaryModel): WhatsAppMessage {
  const { totals } = model;
  // With no actuals yet, say so rather than inventing a date.
  const through = model.dataThrough ? formatDay(model.dataThrough) : "(none recorded)";
  return message(
    "executive_summary",
    [
      `${MONTH_NAMES[model.issue.month - 1]} ${model.issue.year}`,
      String(model.fiscalYear),
      through,
      formatNairaShort(totals.budget),
      formatNairaShort(totals.released),
      formatPct(totals.releaseRate),
      formatNairaShort(totals.spent),
      formatPct(totals.utilisation),
      String(model.mdas.filter((mda) => mda.lagging).length),
      String(model.mdaCount),
    ],
    null,
    model.pdfFilename,
  );
}

/** "October 2026"; "August and September 2026". */
export function outstandingMonthsLabel(period: Pick<ReminderPeriod, "year">, months: number[]): string {
  const names = [...new Set(months)].sort((a, b) => a - b).map((month) => MONTH_NAMES[month - 1]);
  return `${joinList(names)} ${period.year}`;
}

export function monthlyReminderWhatsApp(input: {
  recipientName: string;
  mdaName: string;
  period: Pick<ReminderPeriod, "year">;
  outstandingMonths: number[];
}): WhatsAppMessage {
  const firstName = input.recipientName.trim().split(/\s+/)[0] || "there";
  return message(
    "monthly_reminder",
    [firstName, input.mdaName, outstandingMonthsLabel(input.period, input.outstandingMonths)],
    "expenditure/new",
    null,
  );
}

export type QuarterAlert = {
  slug: string;
  fiscalYear: number;
  quarter: number;
  /** "January–September 2026"; "Full year 2026". */
  periodLabel: string;
  budget: number | null;
  spent: number | null;
  share: number | null;
};

function toNumber(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Alert figures from the report's health-sector row (MDA lens, all classes),
 * the same row and the same rule (spent ÷ original budget) as the public site.
 */
export function quarterAlertFrom(
  report: Pick<PublicReportRow, "slug" | "fiscal_year" | "quarter">,
  sector: { original_budget: number | string | null; revised_budget: number | string | null; ytd_actual: number | string | null } | null,
): QuarterAlert {
  const budget = toNumber(sector?.original_budget) ?? toNumber(sector?.revised_budget);
  const spent = toNumber(sector?.ytd_actual);
  return {
    slug: report.slug,
    fiscalYear: report.fiscal_year,
    quarter: report.quarter,
    periodLabel: periodLabel(report.fiscal_year, report.quarter).replace(/^Full year/, "full year"),
    budget,
    spent,
    share: budget && spent !== null ? spent / budget : null,
  };
}

export function quarterPublishedWhatsApp(alert: QuarterAlert): WhatsAppMessage {
  const missing = "not in the report";
  return message(
    "quarter_published",
    [
      `Q${alert.quarter} ${alert.fiscalYear}`,
      alert.periodLabel,
      alert.budget === null ? missing : formatNairaShort(alert.budget),
      alert.spent === null ? missing : formatNairaShort(alert.spent),
      alert.share === null ? missing : formatPct(alert.share),
    ],
    alert.slug,
    null,
  );
}

// ---------------------------------------------------------------------------
// Quarter-published alert: which report to announce
// ---------------------------------------------------------------------------

export type PublicReportRow = {
  slug: string;
  fiscal_year: number;
  quarter: number;
  full_year_only: boolean;
  data_status: string;
  is_listed: boolean;
  published_at: string | null;
};

/** Days after publication during which the alert may still go out. */
export const QUARTER_ALERT_WINDOW_DAYS = 14;

/**
 * The report to announce, if any: the latest published period, published
 * within the last QUARTER_ALERT_WINDOW_DAYS. Older periods that are
 * published later (back-filled history) are never announced.
 */
export function quarterToAnnounce(reports: PublicReportRow[], runDate: Date): PublicReportRow | null {
  const published = reports.filter(
    (report) => report.data_status === "published" && report.is_listed && !report.full_year_only && report.published_at,
  );
  if (!published.length) return null;
  const latest = published.reduce((best, report) =>
    report.fiscal_year > best.fiscal_year || (report.fiscal_year === best.fiscal_year && report.quarter > best.quarter)
      ? report
      : best,
  );
  const publishedAt = new Date(latest.published_at as string).getTime();
  const age = runDate.getTime() - publishedAt;
  if (age < 0 || age > QUARTER_ALERT_WINDOW_DAYS * 86_400_000) return null;
  return latest;
}

// ---------------------------------------------------------------------------
// Who receives what
// ---------------------------------------------------------------------------

export type ListRole = "commissioner" | "system_admin";

export const LIST_ROLE_LABELS: Record<ListRole, string> = {
  commissioner: "Commissioner",
  system_admin: "System admin",
};

export type WhatsAppContact = {
  id: string;
  user_id: string | null;
  list_role: ListRole | null;
  name: string | null;
  title: string | null;
  phone_e164: string;
  executive_summary: boolean;
  quarter_published: boolean;
  active: boolean;
  opted_out_at: string | null;
};

export type WhatsAppPreferences = {
  whatsapp_executive_summary: boolean;
  whatsapp_monthly_reminder: boolean;
  whatsapp_quarter_published: boolean;
};

export const DEFAULT_WHATSAPP_PREFERENCES: WhatsAppPreferences = {
  whatsapp_executive_summary: true,
  whatsapp_monthly_reminder: true,
  whatsapp_quarter_published: true,
};

const PREFERENCE_KEY: Record<WhatsAppReport, keyof WhatsAppPreferences> = {
  executive_summary: "whatsapp_executive_summary",
  monthly_reminder: "whatsapp_monthly_reminder",
  quarter_published: "whatsapp_quarter_published",
};

export type WhatsAppRecipient = {
  contactId: string;
  userId: string | null;
  name: string;
  /** "Commissioner", "System admin", or the user's platform role. */
  label: string;
  phone: string;
};

export type NotReached = { name: string; label: string; reason: string };

export type Reach = { ok: true; recipient: WhatsAppRecipient } | { ok: false; notReached: NotReached };

function optedOutReason(contact: WhatsAppContact): string {
  return `Replied STOP on ${formatDay(contact.opted_out_at as string)}`;
}

/** Whether a Commissioner or system admin on the list receives `report`. */
export function reachListContact(report: WhatsAppReport, contact: WhatsAppContact): Reach {
  const label = contact.list_role ? LIST_ROLE_LABELS[contact.list_role] : "Contact";
  const name = contact.name?.trim() || "Unnamed";
  const fail = (reason: string): Reach => ({ ok: false, notReached: { name, label, reason } });
  if (report === "monthly_reminder") return fail("Monthly reminders go to MDA submitters only");
  if (!contact.active) return fail("Deactivated by an Admin");
  if (contact.opted_out_at) return fail(optedOutReason(contact));
  if (!(report === "executive_summary" ? contact.executive_summary : contact.quarter_published)) {
    return fail("This report is turned off for this recipient");
  }
  return { ok: true, recipient: { contactId: contact.id, userId: null, name, label, phone: contact.phone_e164 } };
}

/** Whether a platform user (already eligible for `report` by role) receives it on WhatsApp. */
export function reachUser(
  report: WhatsAppReport,
  user: { id: string; name: string; label: string },
  contact: WhatsAppContact | undefined,
  preferences: WhatsAppPreferences | undefined,
): Reach {
  const fail = (reason: string): Reach => ({ ok: false, notReached: { name: user.name, label: user.label, reason } });
  if (!contact) return fail("No WhatsApp number");
  if (!contact.active) return fail("Deactivated by an Admin");
  if (contact.opted_out_at) return fail(optedOutReason(contact));
  if (!(preferences ?? DEFAULT_WHATSAPP_PREFERENCES)[PREFERENCE_KEY[report]]) return fail("Turned off in settings");
  return {
    ok: true,
    recipient: { contactId: contact.id, userId: user.id, name: user.name, label: user.label, phone: contact.phone_e164 },
  };
}

/**
 * Splits reach results into recipients and people not reached, sending once
 * per phone number (the first entry for a number wins).
 */
export function collectAudience(reaches: Reach[]): { recipients: WhatsAppRecipient[]; notReached: NotReached[] } {
  const recipients: WhatsAppRecipient[] = [];
  const notReached: NotReached[] = [];
  const phones = new Set<string>();
  for (const reach of reaches) {
    if (!reach.ok) {
      notReached.push(reach.notReached);
      continue;
    }
    if (phones.has(reach.recipient.phone)) continue;
    phones.add(reach.recipient.phone);
    recipients.push(reach.recipient);
  }
  return { recipients, notReached };
}

// ---------------------------------------------------------------------------
// Outbox keys
// ---------------------------------------------------------------------------

export function whatsAppDedupeKey(
  report: WhatsAppReport,
  subject: string,
  phone: string,
  options: { dryRun?: boolean } = {},
): string {
  return `${options.dryRun ? "dry_run:" : ""}whatsapp:${report}:${subject}:${phone}`;
}

export function reminderSubject(period: Pick<ReminderPeriod, "year" | "month">, mdaId: string): string {
  return `${monthKey(period.year, period.month)}:${mdaId}`;
}
