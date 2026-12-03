/**
 * WhatsApp Cloud API channel (Meta Graph API).
 *
 * WHATSAPP_MODE decides what the notification jobs do with WhatsApp:
 *   off      (default, and any unknown value) nothing is queued or sent
 *   dry_run  messages are recorded in whatsapp_delivery_events with status
 *            'dry_run' and never sent
 *   live     messages are queued and sent
 * A job called with `{ "dryRun": true }` records nothing in any mode.
 *
 * Credentials (live only): WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID,
 * optional WHATSAPP_GRAPH_VERSION. Webhook: WHATSAPP_APP_SECRET,
 * WHATSAPP_WEBHOOK_VERIFY_TOKEN. See docs/whatsapp.md.
 */

export type WhatsAppMode = "off" | "dry_run" | "live";

type Env = Record<string, string | undefined>;

export function whatsAppMode(env: Env = process.env): WhatsAppMode {
  const value = env.WHATSAPP_MODE?.trim().toLowerCase();
  return value === "live" || value === "dry_run" ? value : "off";
}

export type WhatsAppCredentials = { accessToken: string; phoneNumberId: string; graphVersion: string };

export const DEFAULT_GRAPH_VERSION = "v23.0";

export function whatsAppCredentials(env: Env = process.env): WhatsAppCredentials | null {
  const accessToken = env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!accessToken || !phoneNumberId) return null;
  return { accessToken, phoneNumberId, graphVersion: env.WHATSAPP_GRAPH_VERSION?.trim() || DEFAULT_GRAPH_VERSION };
}

export type WhatsAppStatus = {
  mode: WhatsAppMode;
  credentials: boolean;
  webhook: boolean;
};

export function whatsAppStatus(env: Env = process.env): WhatsAppStatus {
  return {
    mode: whatsAppMode(env),
    credentials: Boolean(whatsAppCredentials(env)),
    webhook: Boolean(env.WHATSAPP_APP_SECRET?.trim() && env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim()),
  };
}

export type SendResult =
  | { sent: true; messageId: string }
  | { sent: false; error: string; retryable: boolean };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

type ClientOptions = { credentials: WhatsAppCredentials; fetchImpl?: FetchLike };

function graphUrl(credentials: WhatsAppCredentials, path: string): string {
  return `https://graph.facebook.com/${credentials.graphVersion}/${credentials.phoneNumberId}/${path}`;
}

/** Meta error codes worth retrying: throttling and temporary service errors. */
const RETRYABLE_CODES = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131056, 133004]);

function describeError(status: number, body: unknown): { error: string; retryable: boolean } {
  const error = (body as { error?: { code?: number; message?: string; error_data?: { details?: string } } } | null)?.error;
  const code = error?.code;
  const text = [code, error?.message, error?.error_data?.details].filter(Boolean).join(": ") || `HTTP ${status}`;
  const retryable = status >= 500 || status === 429 || (code !== undefined && RETRYABLE_CODES.has(code));
  return { error: text, retryable };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** POST /{phone-number-id}/messages. */
export async function sendWhatsAppRequest(body: unknown, { credentials, fetchImpl = fetch }: ClientOptions): Promise<SendResult> {
  let response: Response;
  try {
    response = await fetchImpl(graphUrl(credentials, "messages"), {
      method: "POST",
      headers: { Authorization: `Bearer ${credentials.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (cause) {
    return { sent: false, error: `Network error: ${cause instanceof Error ? cause.message : String(cause)}`, retryable: true };
  }
  const json = await readJson(response);
  if (!response.ok) return { sent: false, ...describeError(response.status, json) };
  const messageId = (json as { messages?: Array<{ id?: string }> } | null)?.messages?.[0]?.id;
  if (!messageId) return { sent: false, error: "Meta accepted the request but returned no message id", retryable: false };
  return { sent: true, messageId };
}

/** Free-form text, allowed only within 24 hours of the recipient's last message (STOP / START replies). */
export function textMessageRequest(to: string, text: string) {
  return { messaging_product: "whatsapp", recipient_type: "individual", to: to.replace(/^\+/, ""), type: "text", text: { body: text } };
}

/** Uploads a file to Meta and returns its media id (valid for 30 days). */
export async function uploadWhatsAppMedia(
  file: { bytes: Uint8Array; filename: string; mimeType: string },
  { credentials, fetchImpl = fetch }: ClientOptions,
): Promise<string> {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", file.mimeType);
  form.append("file", new Blob([file.bytes as BlobPart], { type: file.mimeType }), file.filename);
  const response = await fetchImpl(graphUrl(credentials, "media"), {
    method: "POST",
    headers: { Authorization: `Bearer ${credentials.accessToken}` },
    body: form,
  });
  const json = await readJson(response);
  if (!response.ok) throw new Error(`Media upload failed: ${describeError(response.status, json).error}`);
  const id = (json as { id?: string } | null)?.id;
  if (!id) throw new Error("Media upload returned no id");
  return id;
}
