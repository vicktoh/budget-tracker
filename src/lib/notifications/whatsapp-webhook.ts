/**
 * Meta WhatsApp webhook: signature check and payload parsing (pure).
 * The route is `app/api/whatsapp/webhook/route.ts`.
 *
 * Incoming messages are read only for STOP / START. Message statuses
 * (sent, delivered, read, failed) update the outbox.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const STOP_WORDS = new Set(["STOP", "STOP ALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPT OUT", "OPTOUT"]);
const START_WORDS = new Set(["START", "UNSTOP", "SUBSCRIBE", "RESUME"]);

export const STOP_CONFIRMATION =
  "You will no longer receive WhatsApp messages from the Kano Health Budget platform. Reply START to receive them again.";
export const START_CONFIRMATION =
  "WhatsApp messages from the Kano Health Budget platform are on again. Reply STOP to stop them.";

/** Checks `X-Hub-Signature-256` ("sha256=<hex>") against the raw request body. */
export function verifyWebhookSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header?.startsWith("sha256=") || !appSecret) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  const provided = header.slice("sha256=".length);
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided, "utf8"), Buffer.from(expected, "utf8"));
}

/** "stop", "Stop.", " STOP " → "stop"; anything else → null. */
export function keywordOf(text: string | null | undefined): "stop" | "start" | null {
  if (!text) return null;
  const word = text.trim().replace(/[.!\s]+$/g, "").replace(/\s+/g, " ").toUpperCase();
  if (STOP_WORDS.has(word)) return "stop";
  if (START_WORDS.has(word)) return "start";
  return null;
}

export type DeliveryStatus = "sent" | "delivered" | "read" | "failed";

export type ParsedWebhook = {
  /** E.164 numbers that sent STOP / START, in order received. */
  keywords: Array<{ phone: string; keyword: "stop" | "start" }>;
  statuses: Array<{ messageId: string; status: DeliveryStatus; at: string; error: string | null }>;
};

type Json = Record<string, unknown>;

function asArray(value: unknown): Json[] {
  return Array.isArray(value) ? (value.filter((item) => item && typeof item === "object") as Json[]) : [];
}

function textOf(message: Json): string | null {
  const type = message.type;
  if (type === "text") return ((message.text as Json | undefined)?.body as string | undefined) ?? null;
  if (type === "button") {
    const button = message.button as Json | undefined;
    return ((button?.payload ?? button?.text) as string | undefined) ?? null;
  }
  if (type === "interactive") {
    const reply = (message.interactive as Json | undefined)?.button_reply as Json | undefined;
    return ((reply?.id ?? reply?.title) as string | undefined) ?? null;
  }
  return null;
}

export function parseWebhook(payload: unknown): ParsedWebhook {
  const result: ParsedWebhook = { keywords: [], statuses: [] };
  if (!payload || typeof payload !== "object") return result;
  for (const entry of asArray((payload as Json).entry)) {
    for (const change of asArray(entry.changes)) {
      if (change.field !== "messages") continue;
      const value = (change.value ?? {}) as Json;

      for (const message of asArray(value.messages)) {
        const keyword = keywordOf(textOf(message));
        const from = typeof message.from === "string" ? message.from.replace(/\D/g, "") : "";
        if (keyword && from) result.keywords.push({ phone: `+${from}`, keyword });
      }

      for (const status of asArray(value.statuses)) {
        const name = status.status;
        if (typeof status.id !== "string") continue;
        if (name !== "sent" && name !== "delivered" && name !== "read" && name !== "failed") continue;
        const seconds = Number(status.timestamp);
        const errors = asArray(status.errors);
        const error = errors.length
          ? errors
              .map((e) => {
                const details = (e.error_data as Json | undefined)?.details;
                return [e.code, e.title ?? e.message, details].filter(Boolean).join(": ");
              })
              .join("; ")
          : null;
        result.statuses.push({
          messageId: status.id,
          status: name,
          at: Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000).toISOString() : new Date().toISOString(),
          error,
        });
      }
    }
  }
  return result;
}

const STATUS_RANK: Record<string, number> = { queued: 0, sending: 1, sent: 2, delivered: 3, read: 4 };

/**
 * Whether a status from Meta should replace the stored one. Statuses can
 * arrive out of order; `read` must not fall back to `delivered`. A failure
 * always wins.
 */
export function shouldApplyStatus(current: string, next: DeliveryStatus): boolean {
  if (next === "failed") return current !== "failed";
  if (current === "failed") return false;
  return (STATUS_RANK[next] ?? 0) > (STATUS_RANK[current] ?? 0);
}
