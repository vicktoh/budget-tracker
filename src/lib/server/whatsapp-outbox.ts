/**
 * WhatsApp outbox (`whatsapp_delivery_events`): recording planned messages,
 * sending queued ones, and applying Meta's webhook (STOP / START, delivery
 * statuses). Service role throughout: these run from scheduled calls and the
 * webhook, not as a signed-in user.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { ExecutiveSummaryModel } from "@/lib/notifications/executive-summary";
import { renderExecutiveSummaryPdf } from "@/lib/notifications/executive-summary-pdf";
import {
  buildTemplateRequest,
  maskPhone,
  renderWhatsAppText,
  WHATSAPP_TEMPLATES,
  whatsAppDedupeKey,
  type NotReached,
  type WhatsAppContact,
  type WhatsAppMessage,
  type WhatsAppRecipient,
  type WhatsAppReport,
} from "@/lib/notifications/whatsapp";
import {
  shouldApplyStatus,
  START_CONFIRMATION,
  STOP_CONFIRMATION,
  type ParsedWebhook,
} from "@/lib/notifications/whatsapp-webhook";
import { createServiceClient } from "@/lib/server/auth";
import {
  sendWhatsAppRequest,
  textMessageRequest,
  uploadWhatsAppMedia,
  whatsAppCredentials,
  whatsAppMode,
  type WhatsAppMode,
} from "@/lib/server/whatsapp";

type ServiceClient = SupabaseClient;

const MAX_ATTEMPTS = 5;
const SEND_SPACING_MS = 100;

export async function loadWhatsAppContacts(service: ServiceClient): Promise<WhatsAppContact[]> {
  const { data, error } = await service
    .from("whatsapp_contacts")
    .select("id, user_id, list_role, name, title, phone_e164, executive_summary, quarter_published, active, opted_out_at");
  if (error) throw error;
  return (data ?? []) as WhatsAppContact[];
}

// ---------------------------------------------------------------------------
// Recording planned messages
// ---------------------------------------------------------------------------

export type PlannedWhatsApp = {
  recipient: WhatsAppRecipient;
  message: WhatsAppMessage;
  /** Identifies the issue for the dedupe key: "2026-11", "2026-10:<mda id>", "2026-Q3". */
  subject: string;
  /** The executive summary model, so the PDF can be rendered at send time. */
  summary?: ExecutiveSummaryModel;
};

export type WhatsAppJobSummary = {
  mode: WhatsAppMode;
  template: string;
  /** What each recipient would get. Numbers are masked. */
  messages: Array<{ to: string; label: string; phone: string; text: string }>;
  notReached: NotReached[];
  /** Rows written: 'queued' in live mode, 'dry_run' in dry-run mode, 0 otherwise. */
  recorded: number;
  /** Set when WhatsApp could not be planned; the email part of the job still ran. */
  error?: string;
  /** The message text with this run's figures, shown even when nobody would receive it. */
  sample: string | null;
};

type OutboxPayload = { message: WhatsAppMessage; summary?: ExecutiveSummaryModel };

/**
 * Records planned messages according to WHATSAPP_MODE. `dryRun` (the job
 * request flag) records nothing in any mode.
 */
export async function recordWhatsApp(
  service: ServiceClient,
  report: WhatsAppReport,
  planned: PlannedWhatsApp[],
  notReached: NotReached[],
  { dryRun, sample = null }: { dryRun: boolean; sample?: WhatsAppMessage | null },
): Promise<WhatsAppJobSummary> {
  const mode = whatsAppMode();
  const summary: WhatsAppJobSummary = {
    mode,
    template: WHATSAPP_TEMPLATES[report].name,
    sample: sample ? renderWhatsAppText(sample) : planned[0] ? renderWhatsAppText(planned[0].message) : null,
    messages: planned.map((item) => ({
      to: item.recipient.name,
      label: item.recipient.label,
      phone: maskPhone(item.recipient.phone),
      text: renderWhatsAppText(item.message),
    })),
    notReached,
    recorded: 0,
  };
  if (dryRun || mode === "off" || !planned.length) return summary;

  const rows = planned.map((item) => ({
    contact_id: item.recipient.contactId,
    recipient_id: item.recipient.userId,
    recipient_name: item.recipient.name,
    phone_e164: item.recipient.phone,
    template_key: report,
    template_name: WHATSAPP_TEMPLATES[report].name,
    payload: { message: item.message, ...(item.summary ? { summary: item.summary } : {}) } satisfies OutboxPayload,
    dedupe_key: whatsAppDedupeKey(report, item.subject, item.recipient.phone, { dryRun: mode === "dry_run" }),
    status: mode === "live" ? "queued" : "dry_run",
  }));
  const { data, error } = await service
    .from("whatsapp_delivery_events")
    .upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true })
    .select("id");
  if (error) throw error;
  summary.recorded = data?.length ?? 0;
  return summary;
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

type OutboxRow = {
  id: string;
  contact_id: string | null;
  phone_e164: string;
  template_key: WhatsAppReport;
  payload: OutboxPayload;
  attempts: number;
};

export type WhatsAppDispatchResult = { claimed: number; sent: number; failed: number; retrying: number; skipped: number };

const emptyResult = (): WhatsAppDispatchResult => ({ claimed: 0, sent: 0, failed: 0, retrying: 0, skipped: 0 });

export async function dispatchQueuedWhatsApp({ limit = 25 }: { limit?: number } = {}): Promise<WhatsAppDispatchResult> {
  const result = emptyResult();
  if (whatsAppMode() !== "live") return result;
  const credentials = whatsAppCredentials();
  if (!credentials) {
    throw new Error("WHATSAPP_MODE is live but WHATSAPP_ACCESS_TOKEN or WHATSAPP_PHONE_NUMBER_ID is missing; queued messages were left in the outbox.");
  }

  const service = createServiceClient();
  const { data, error } = await service.rpc("claim_whatsapp_deliveries", { p_limit: limit });
  if (error) throw error;
  const rows = (data ?? []) as OutboxRow[];
  result.claimed = rows.length;
  if (!rows.length) return result;

  // A STOP can arrive after a message was queued: check again before sending.
  const { data: stopped } = await service
    .from("whatsapp_contacts")
    .select("phone_e164")
    .in("phone_e164", [...new Set(rows.map((row) => row.phone_e164))])
    .or("opted_out_at.not.is.null,active.eq.false");
  const blocked = new Set((stopped ?? []).map((row: { phone_e164: string }) => row.phone_e164));

  const mediaIds = new Map<string, string>();
  for (const [index, row] of rows.entries()) {
    if (index > 0) await new Promise((resolve) => setTimeout(resolve, SEND_SPACING_MS));

    if (blocked.has(row.phone_e164)) {
      await service
        .from("whatsapp_delivery_events")
        .update({ status: "skipped", error_message: "Recipient opted out or was deactivated before sending." })
        .eq("id", row.id);
      result.skipped += 1;
      continue;
    }

    let request: ReturnType<typeof buildTemplateRequest>;
    try {
      let documentId: string | null = null;
      const summary = row.payload.summary;
      if (row.template_key === "executive_summary") {
        if (!summary) throw new Error("Executive summary row has no summary model.");
        documentId = mediaIds.get(summary.issue.key) ?? null;
        if (!documentId) {
          documentId = await uploadWhatsAppMedia(
            { bytes: renderExecutiveSummaryPdf(summary), filename: summary.pdfFilename, mimeType: "application/pdf" },
            { credentials },
          );
          mediaIds.set(summary.issue.key, documentId);
        }
      }
      request = buildTemplateRequest(row.payload.message, row.phone_e164, documentId);
    } catch (cause) {
      await markRetry(service, row, `Prepare failed: ${cause instanceof Error ? cause.message : String(cause)}`, true, result);
      continue;
    }

    const sent = await sendWhatsAppRequest(request, { credentials });
    if (sent.sent) {
      await service
        .from("whatsapp_delivery_events")
        .update({
          status: "sent",
          provider_message_id: sent.messageId,
          sent_at: new Date().toISOString(),
          status_updated_at: new Date().toISOString(),
          error_message: null,
        })
        .eq("id", row.id);
      result.sent += 1;
    } else {
      await markRetry(service, row, sent.error, sent.retryable, result);
    }
  }
  return result;
}

async function markRetry(
  service: ServiceClient,
  row: OutboxRow,
  message: string,
  retryable: boolean,
  result: WhatsAppDispatchResult,
) {
  const exhausted = !retryable || row.attempts >= MAX_ATTEMPTS;
  await service
    .from("whatsapp_delivery_events")
    .update({ status: exhausted ? "failed" : "queued", error_message: message })
    .eq("id", row.id);
  if (exhausted) result.failed += 1;
  else result.retrying += 1;
}

/** Sends queued messages in batches. Returns null when WhatsApp is not live. */
export async function drainWhatsAppOutbox({ maxBatches = 8 }: { maxBatches?: number } = {}): Promise<WhatsAppDispatchResult | null> {
  if (whatsAppMode() !== "live") return null;
  const total = emptyResult();
  for (let batch = 0; batch < maxBatches; batch += 1) {
    const result = await dispatchQueuedWhatsApp();
    for (const key of Object.keys(total) as Array<keyof WhatsAppDispatchResult>) total[key] += result[key];
    if (result.claimed === 0 || result.sent + result.skipped === 0) break;
  }
  return total;
}

// ---------------------------------------------------------------------------
// Webhook
// ---------------------------------------------------------------------------

export type WebhookOutcome = { optedOut: number; optedIn: number; statuses: number; replies: number };

export async function applyWhatsAppWebhook(parsed: ParsedWebhook): Promise<WebhookOutcome> {
  const service = createServiceClient();
  const outcome: WebhookOutcome = { optedOut: 0, optedIn: 0, statuses: 0, replies: 0 };
  const credentials = whatsAppMode() === "live" ? whatsAppCredentials() : null;

  for (const { phone, keyword } of parsed.keywords) {
    const { data: contacts, error } = await service
      .from("whatsapp_contacts")
      .select("id, opted_out_at")
      .eq("phone_e164", phone);
    if (error) throw error;
    if (!contacts?.length) continue; // Not a number we message.

    if (keyword === "stop") {
      const { error: updateError } = await service
        .from("whatsapp_contacts")
        .update({ opted_out_at: new Date().toISOString(), opt_out_source: "reply_stop" })
        .eq("phone_e164", phone)
        .is("opted_out_at", null);
      if (updateError) throw updateError;
      // Anything still waiting for this number is not sent.
      await service
        .from("whatsapp_delivery_events")
        .update({ status: "skipped", error_message: "Recipient replied STOP." })
        .eq("phone_e164", phone)
        .eq("status", "queued");
      outcome.optedOut += 1;
    } else {
      const { error: updateError } = await service
        .from("whatsapp_contacts")
        .update({ opted_out_at: null, opt_out_source: null })
        .eq("phone_e164", phone)
        .not("opted_out_at", "is", null);
      if (updateError) throw updateError;
      outcome.optedIn += 1;
    }

    // The recipient just wrote to us, so a free-form reply is allowed.
    if (credentials) {
      const reply = await sendWhatsAppRequest(
        textMessageRequest(phone, keyword === "stop" ? STOP_CONFIRMATION : START_CONFIRMATION),
        { credentials },
      );
      if (reply.sent) outcome.replies += 1;
      else console.error(`WhatsApp ${keyword} confirmation failed for ${maskPhone(phone)}: ${reply.error}`);
    }
  }

  for (const status of parsed.statuses) {
    const { data: row } = await service
      .from("whatsapp_delivery_events")
      .select("id, status")
      .eq("provider_message_id", status.messageId)
      .maybeSingle<{ id: string; status: string }>();
    if (!row || !shouldApplyStatus(row.status, status.status)) continue;
    await service
      .from("whatsapp_delivery_events")
      .update({
        status: status.status,
        status_updated_at: status.at,
        ...(status.status === "failed" ? { error_message: status.error ?? "Failed (no reason given)" } : {}),
      })
      .eq("id", row.id);
    outcome.statuses += 1;
  }
  return outcome;
}

/**
 * drainWhatsAppOutbox for the job routes: a WhatsApp failure is reported in
 * the response instead of stopping the email dispatch.
 */
export async function drainWhatsAppSafely(): Promise<WhatsAppDispatchResult | { error: string } | null> {
  try {
    return await drainWhatsAppOutbox();
  } catch (cause) {
    console.error("WhatsApp dispatch failed:", cause);
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}
