import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabase } from "@/test/supabase-fake";
import type { WhatsAppMessage } from "@/lib/notifications/whatsapp";

let fake: FakeSupabase;
vi.mock("@/lib/server/auth", () => ({ createServiceClient: () => fake.client }));

const renderPdf = vi.fn((..._args: unknown[]) => new Uint8Array([1, 2, 3]));
vi.mock("@/lib/notifications/executive-summary-pdf", () => ({
  renderExecutiveSummaryPdf: (...args: unknown[]) => renderPdf(...args),
}));

const sendRequest = vi.fn();
const uploadMedia = vi.fn();
vi.mock("@/lib/server/whatsapp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/whatsapp")>();
  return {
    ...actual,
    sendWhatsAppRequest: (...args: unknown[]) => sendRequest(...args),
    uploadWhatsAppMedia: (...args: unknown[]) => uploadMedia(...args),
  };
});

import {
  applyWhatsAppWebhook,
  dispatchQueuedWhatsApp,
  drainWhatsAppOutbox,
  drainWhatsAppSafely,
  loadWhatsAppContacts,
  recordWhatsApp,
  type PlannedWhatsApp,
} from "@/lib/server/whatsapp-outbox";
const actualWhatsApp = await vi.importActual<typeof import("@/lib/server/whatsapp")>("@/lib/server/whatsapp");
const { textMessageRequest, whatsAppCredentials } = actualWhatsApp;
const realUpload = actualWhatsApp.uploadWhatsAppMedia;
const realSend = actualWhatsApp.sendWhatsAppRequest;

const reminder: WhatsAppMessage = {
  template: "monthly_reminder",
  bodyParams: ["Amina", "SMOH", "October 2026"],
  buttonParam: "expenditure/new",
  documentFilename: null,
};
const summaryMessage: WhatsAppMessage = {
  template: "executive_summary",
  bodyParams: Array.from({ length: 10 }, (_, i) => `v${i}`),
  buttonParam: null,
  documentFilename: "summary.pdf",
};
const summaryModel = { issue: { key: "2026-11" }, pdfFilename: "summary.pdf" };

function outboxRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "row-1",
    contact_id: "c1",
    phone_e164: "+2348030000001",
    template_key: "monthly_reminder",
    payload: { message: reminder },
    attempts: 1,
    ...overrides,
  };
}

function live() {
  vi.stubEnv("WHATSAPP_MODE", "live");
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "token");
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "12345");
}

const updates = (table = "whatsapp_delivery_events") => fake.on(table).filter((q) => q.op === "update");

beforeEach(() => {
  fake = createFakeSupabase();
  sendRequest.mockReset();
  uploadMedia.mockReset();
  renderPdf.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("loadWhatsAppContacts", () => {
  it("selects the contact columns and returns rows", async () => {
    fake.queue("whatsapp_contacts", { data: [{ id: "c1" }] });
    expect(await loadWhatsAppContacts(fake.client)).toEqual([{ id: "c1" }]);
    expect(fake.last("whatsapp_contacts").arg("select")?.[0]).toContain("phone_e164");
  });

  it("returns [] for null data and throws on error", async () => {
    fake.queue("whatsapp_contacts", { data: null }, { error: { message: "relation does not exist" } });
    expect(await loadWhatsAppContacts(fake.client)).toEqual([]);
    await expect(loadWhatsAppContacts(fake.client)).rejects.toMatchObject({ message: "relation does not exist" });
  });
});

describe("dispatchQueuedWhatsApp", () => {
  it("does nothing unless WHATSAPP_MODE is live", async () => {
    vi.stubEnv("WHATSAPP_MODE", "dry_run");
    expect(await dispatchQueuedWhatsApp()).toEqual({ claimed: 0, sent: 0, failed: 0, retrying: 0, skipped: 0 });
    expect(fake.queries).toHaveLength(0);
  });

  it("throws when live without credentials", async () => {
    vi.stubEnv("WHATSAPP_MODE", "live");
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
    await expect(dispatchQueuedWhatsApp()).rejects.toThrow(/WHATSAPP_ACCESS_TOKEN/);
  });

  it("claims with the limit and throws claim errors", async () => {
    live();
    fake.queue("rpc:claim_whatsapp_deliveries", { error: { message: "no fn" } });
    await expect(dispatchQueuedWhatsApp({ limit: 3 })).rejects.toMatchObject({ message: "no fn" });
    expect(fake.last("claim_whatsapp_deliveries").payload).toEqual({ p_limit: 3 });
  });

  it("returns early when nothing is claimed", async () => {
    live();
    fake.queue("rpc:claim_whatsapp_deliveries", { data: [] });
    expect((await dispatchQueuedWhatsApp()).claimed).toBe(0);
    expect(fake.on("whatsapp_contacts")).toHaveLength(0);
  });

  it("sends, skips opted-out numbers, retries and fails", async () => {
    live();
    fake.queue("rpc:claim_whatsapp_deliveries", {
      data: [
        outboxRow({ id: "ok" }),
        outboxRow({ id: "stopped", phone_e164: "+2348030000009" }),
        outboxRow({ id: "retry", phone_e164: "+2348030000002" }),
        outboxRow({ id: "dead", phone_e164: "+2348030000003", attempts: 5 }),
      ],
    });
    fake.queue("whatsapp_contacts", { data: [{ phone_e164: "+2348030000009" }] });
    sendRequest
      .mockResolvedValueOnce({ sent: true, messageId: "wamid.1" })
      .mockResolvedValueOnce({ sent: false, error: "throttled", retryable: true })
      .mockResolvedValueOnce({ sent: false, error: "throttled", retryable: true });

    const result = await dispatchQueuedWhatsApp();
    expect(result).toEqual({ claimed: 4, sent: 1, failed: 1, retrying: 1, skipped: 1 });

    const stopCheck = fake.last("whatsapp_contacts");
    expect(stopCheck.arg("in")).toEqual([
      "phone_e164",
      ["+2348030000001", "+2348030000009", "+2348030000002", "+2348030000003"],
    ]);
    expect(stopCheck.arg("or")).toEqual(["opted_out_at.not.is.null,active.eq.false"]);

    const request = sendRequest.mock.calls[0][0] as { to: string; template: { name: string } };
    expect(request.to).toBe("2348030000001");
    expect(sendRequest.mock.calls[0][1]).toEqual({
      credentials: { accessToken: "token", phoneNumberId: "12345", graphVersion: "v23.0" },
    });

    const byId = Object.fromEntries(updates().map((q) => [q.arg("eq")?.[1], q.payload as Record<string, unknown>]));
    expect(byId.ok).toMatchObject({ status: "sent", provider_message_id: "wamid.1", error_message: null });
    expect(byId.stopped).toMatchObject({ status: "skipped" });
    expect(byId.retry).toEqual({ status: "queued", error_message: "throttled" });
    expect(byId.dead).toEqual({ status: "failed", error_message: "throttled" });
  });

  it("marks non-retryable send errors failed immediately", async () => {
    live();
    fake.queue("rpc:claim_whatsapp_deliveries", { data: [outboxRow()] });
    sendRequest.mockResolvedValueOnce({ sent: false, error: "bad number", retryable: false });
    expect(await dispatchQueuedWhatsApp()).toMatchObject({ failed: 1, retrying: 0 });
  });

  it("uploads the summary PDF once per issue and attaches it", async () => {
    live();
    fake.queue("rpc:claim_whatsapp_deliveries", {
      data: [
        outboxRow({ id: "a", template_key: "executive_summary", payload: { message: summaryMessage, summary: summaryModel } }),
        outboxRow({ id: "b", phone_e164: "+2348030000002", template_key: "executive_summary", payload: { message: summaryMessage, summary: summaryModel } }),
      ],
    });
    uploadMedia.mockResolvedValue("media-1");
    sendRequest.mockResolvedValue({ sent: true, messageId: "w" });
    const result = await dispatchQueuedWhatsApp();
    expect(result.sent).toBe(2);
    expect(uploadMedia).toHaveBeenCalledTimes(1);
    expect(uploadMedia.mock.calls[0][0]).toMatchObject({ filename: "summary.pdf", mimeType: "application/pdf" });
    expect(renderPdf).toHaveBeenCalledWith(summaryModel);
    const header = (sendRequest.mock.calls[1][0] as { template: { components: Array<{ type: string; parameters: unknown[] }> } })
      .template.components[0];
    expect(header).toEqual({
      type: "header",
      parameters: [{ type: "document", document: { id: "media-1", filename: "summary.pdf" } }],
    });
  });

  it("retries rows that cannot be prepared", async () => {
    live();
    fake.queue("rpc:claim_whatsapp_deliveries", {
      data: [
        outboxRow({ id: "nosummary", template_key: "executive_summary", payload: { message: summaryMessage } }),
        outboxRow({ id: "upload", phone_e164: "+2348030000002", template_key: "executive_summary", payload: { message: summaryMessage, summary: summaryModel } }),
      ],
    });
    uploadMedia.mockRejectedValueOnce("meta down");
    const result = await dispatchQueuedWhatsApp();
    expect(result).toMatchObject({ retrying: 2, sent: 0 });
    expect(sendRequest).not.toHaveBeenCalled();
    const messages = updates().map((q) => (q.payload as { error_message: string }).error_message);
    expect(messages).toEqual([
      "Prepare failed: Executive summary row has no summary model.",
      "Prepare failed: meta down",
    ]);
  });
});

describe("drainWhatsAppOutbox / drainWhatsAppSafely", () => {
  it("returns null unless live", async () => {
    vi.stubEnv("WHATSAPP_MODE", "off");
    expect(await drainWhatsAppOutbox()).toBeNull();
    expect(await drainWhatsAppSafely()).toBeNull();
  });

  it("loops batches until the queue is empty and sums results", async () => {
    live();
    fake.queue("rpc:claim_whatsapp_deliveries", { data: [outboxRow()] }, { data: [outboxRow({ id: "2" })] }, { data: [] });
    sendRequest.mockResolvedValue({ sent: true, messageId: "w" });
    const total = await drainWhatsAppOutbox({ maxBatches: 5 });
    expect(total).toEqual({ claimed: 2, sent: 2, failed: 0, retrying: 0, skipped: 0 });
    expect(fake.on("claim_whatsapp_deliveries")).toHaveLength(3);
  });

  it("stops after a batch with only retries", async () => {
    live();
    fake.queue("rpc:claim_whatsapp_deliveries", { data: [outboxRow()] });
    sendRequest.mockResolvedValue({ sent: false, error: "x", retryable: true });
    const total = await drainWhatsAppOutbox({ maxBatches: 5 });
    expect(total).toMatchObject({ claimed: 1, retrying: 1 });
    expect(fake.on("claim_whatsapp_deliveries")).toHaveLength(1);
  });

  it("reports a dispatch failure instead of throwing", async () => {
    vi.stubEnv("WHATSAPP_MODE", "live");
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "");
    const result = await drainWhatsAppSafely();
    expect(result).toEqual({ error: expect.stringMatching(/WHATSAPP_MODE is live/) });
    live();
    // a non-Error rejection is stringified
    fake = createFakeSupabase({ respond: () => { throw "boom"; } });
    expect(await drainWhatsAppSafely()).toEqual({ error: "boom" });
  });
});

describe("applyWhatsAppWebhook", () => {
  it("opts a known number out, skips queued rows and confirms when live", async () => {
    live();
    fake.queue("whatsapp_contacts", { data: [{ id: "c1", opted_out_at: null }] });
    sendRequest.mockResolvedValue({ sent: true, messageId: "r" });
    const outcome = await applyWhatsAppWebhook({ keywords: [{ phone: "+2348030000001", keyword: "stop" }], statuses: [] });
    expect(outcome).toEqual({ optedOut: 1, optedIn: 0, statuses: 0, replies: 1 });

    const contactUpdate = fake.on("whatsapp_contacts").find((q) => q.op === "update")!;
    expect(contactUpdate.payload).toMatchObject({ opt_out_source: "reply_stop", opted_out_at: expect.any(String) });
    expect(contactUpdate.arg("eq")).toEqual(["phone_e164", "+2348030000001"]);
    expect(contactUpdate.arg("is")).toEqual(["opted_out_at", null]);

    const skipped = updates()[0];
    expect(skipped.payload).toEqual({ status: "skipped", error_message: "Recipient replied STOP." });
    expect(skipped.all("eq")).toEqual([["phone_e164", "+2348030000001"], ["status", "queued"]]);
    expect((sendRequest.mock.calls[0][0] as { type: string }).type).toBe("text");
  });

  it("opts a number back in and logs a failed confirmation", async () => {
    live();
    fake.queue("whatsapp_contacts", { data: [{ id: "c1", opted_out_at: "2026-11-01" }] });
    sendRequest.mockResolvedValue({ sent: false, error: "outside window", retryable: false });
    const outcome = await applyWhatsAppWebhook({ keywords: [{ phone: "+2348030000001", keyword: "start" }], statuses: [] });
    expect(outcome).toMatchObject({ optedIn: 1, replies: 0 });
    const update = fake.on("whatsapp_contacts").find((q) => q.op === "update")!;
    expect(update.payload).toEqual({ opted_out_at: null, opt_out_source: null });
    expect(update.arg("not")).toEqual(["opted_out_at", "is", null]);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("start confirmation failed"));
  });

  it("ignores unknown numbers and sends no reply when not live", async () => {
    vi.stubEnv("WHATSAPP_MODE", "dry_run");
    fake.queue("whatsapp_contacts", { data: [] }, { data: [{ id: "c" }] });
    const outcome = await applyWhatsAppWebhook({
      keywords: [
        { phone: "+1", keyword: "stop" },
        { phone: "+2", keyword: "start" },
      ],
      statuses: [],
    });
    expect(outcome).toEqual({ optedOut: 0, optedIn: 1, statuses: 0, replies: 0 });
    expect(sendRequest).not.toHaveBeenCalled();
  });

  it("throws contact lookup and update errors", async () => {
    fake.queue("whatsapp_contacts", { error: { message: "lookup" } });
    await expect(applyWhatsAppWebhook({ keywords: [{ phone: "+1", keyword: "stop" }], statuses: [] })).rejects.toMatchObject({ message: "lookup" });

    fake = createFakeSupabase({
      respond: (q) => (q.op === "update" ? { error: { message: "update" } } : q.table === "whatsapp_contacts" ? { data: [{ id: "c" }] } : undefined),
    });
    await expect(applyWhatsAppWebhook({ keywords: [{ phone: "+1", keyword: "stop" }], statuses: [] })).rejects.toMatchObject({ message: "update" });
    await expect(applyWhatsAppWebhook({ keywords: [{ phone: "+1", keyword: "start" }], statuses: [] })).rejects.toMatchObject({ message: "update" });
  });

  it("applies forward status changes only", async () => {
    vi.stubEnv("WHATSAPP_MODE", "off");
    const stored: Record<string, { id: string; status: string } | null> = {
      m1: { id: "e1", status: "sent" },
      m2: { id: "e2", status: "read" },
      m3: null,
      m4: { id: "e4", status: "sent" },
    };
    fake = createFakeSupabase({
      respond: (q) => (q.op === "select" ? { data: stored[q.arg("eq")?.[1] as string] } : undefined),
    });
    const outcome = await applyWhatsAppWebhook({
      keywords: [],
      statuses: [
        { messageId: "m1", status: "delivered", at: "2026-11-07T10:00:00Z", error: null },
        { messageId: "m2", status: "delivered", at: "2026-11-07T10:00:00Z", error: null },
        { messageId: "m3", status: "read", at: "2026-11-07T10:00:00Z", error: null },
        { messageId: "m4", status: "failed", at: "2026-11-07T10:00:00Z", error: null },
      ],
    });
    expect(outcome.statuses).toBe(2);
    const lookups = fake.on("whatsapp_delivery_events").filter((q) => q.op === "select");
    expect(lookups[0].arg("eq")).toEqual(["provider_message_id", "m1"]);
    const applied = updates();
    expect(applied[0].payload).toEqual({ status: "delivered", status_updated_at: "2026-11-07T10:00:00Z" });
    expect(applied[0].arg("eq")).toEqual(["id", "e1"]);
    expect(applied[1].payload).toEqual({
      status: "failed",
      status_updated_at: "2026-11-07T10:00:00Z",
      error_message: "Failed (no reason given)",
    });
  });
});

describe("whatsapp client helpers (unmocked)", () => {
  const credentials = { accessToken: "t", phoneNumberId: "1", graphVersion: "v23.0" };

  it("builds a free-form text request without the plus", () => {
    expect(textMessageRequest("+2348030000001", "Hi")).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "2348030000001",
      type: "text",
      text: { body: "Hi" },
    });
  });

  it("reads credentials with a custom graph version", () => {
    expect(whatsAppCredentials({ WHATSAPP_ACCESS_TOKEN: " t ", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_GRAPH_VERSION: "v99.0" })).toEqual({
      accessToken: "t",
      phoneNumberId: "1",
      graphVersion: "v99.0",
    });
    expect(whatsAppCredentials({ WHATSAPP_ACCESS_TOKEN: "t" })).toBeNull();
  });

  it("treats a non-JSON error body as an HTTP status error", async () => {
    const fetchImpl = vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 }));
    const result = await realSend({}, { credentials, fetchImpl });
    expect(result).toEqual({ sent: false, error: "HTTP 502", retryable: true });
  });

  it("throws when a media upload returns no id or fails", async () => {
    const file = { bytes: new Uint8Array([1]), filename: "a.pdf", mimeType: "application/pdf" };
    await expect(realUpload(file, { credentials, fetchImpl: async () => new Response("{}", { status: 200 }) })).rejects.toThrow(
      "Media upload returned no id",
    );
    await expect(
      realUpload(file, {
        credentials,
        fetchImpl: async () => new Response(JSON.stringify({ error: { code: 100, message: "Invalid" } }), { status: 400 }),
      }),
    ).rejects.toThrow("Media upload failed: 100: Invalid");
  });
});

describe("recordWhatsApp", () => {
  const planned: PlannedWhatsApp[] = [
    {
      recipient: { contactId: "c1", userId: "u1", name: "Amina", label: "SMOH", phone: "+2348030000001" },
      message: reminder,
      subject: "2026-10:m1",
    },
    {
      recipient: { contactId: "c2", userId: null, name: "Commissioner", label: "Commissioner", phone: "+2348030000002" },
      message: summaryMessage,
      subject: "2026-11",
      summary: summaryModel as never,
    },
  ];

  it("summarises without writing when off, on a dry-run request, or with nobody planned", async () => {
    vi.stubEnv("WHATSAPP_MODE", "off");
    const off = await recordWhatsApp(fake.client, "monthly_reminder", planned, [], { dryRun: false });
    expect(off).toMatchObject({ mode: "off", recorded: 0 });
    expect(off.messages[0]).toMatchObject({ to: "Amina", label: "SMOH" });
    expect(off.messages[0].phone).not.toBe("+2348030000001");
    expect(off.sample).toContain("Amina");

    vi.stubEnv("WHATSAPP_MODE", "live");
    await recordWhatsApp(fake.client, "monthly_reminder", planned, [], { dryRun: true });
    const empty = await recordWhatsApp(fake.client, "monthly_reminder", [], [], { dryRun: false });
    expect(empty.sample).toBeNull();
    expect(fake.queries).toHaveLength(0);
  });

  it("queues rows in live mode with the payload and dedupe key", async () => {
    vi.stubEnv("WHATSAPP_MODE", "live");
    fake.queue("whatsapp_delivery_events", { data: [{ id: "1" }] });
    const result = await recordWhatsApp(fake.client, "executive_summary", planned, [], { dryRun: false, sample: summaryMessage });
    expect(result.recorded).toBe(1);
    expect(result.sample).toContain("[PDF: summary.pdf]");
    const upsert = fake.last("whatsapp_delivery_events");
    expect(upsert.op).toBe("upsert");
    expect(upsert.arg("upsert")?.[1]).toEqual({ onConflict: "dedupe_key", ignoreDuplicates: true });
    const rows = upsert.payload as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({ contact_id: "c1", recipient_id: "u1", phone_e164: "+2348030000001", template_key: "executive_summary", status: "queued", payload: { message: reminder } });
    expect(rows[0].payload).not.toHaveProperty("summary");
    expect(rows[1].payload).toEqual({ message: summaryMessage, summary: summaryModel });
    expect(rows[0].dedupe_key).not.toBe(rows[1].dedupe_key);
  });

  it("records dry_run rows with distinct keys and throws write errors", async () => {
    vi.stubEnv("WHATSAPP_MODE", "dry_run");
    fake.queue("whatsapp_delivery_events", { data: null });
    const result = await recordWhatsApp(fake.client, "monthly_reminder", planned.slice(0, 1), [], { dryRun: false });
    expect(result.recorded).toBe(0);
    const row = (fake.last("whatsapp_delivery_events").payload as Array<Record<string, unknown>>)[0];
    expect(row.status).toBe("dry_run");

    fake = createFakeSupabase();
    fake.queue("whatsapp_delivery_events", { error: { message: "no table" } });
    await expect(recordWhatsApp(fake.client, "monthly_reminder", planned.slice(0, 1), [], { dryRun: false })).rejects.toMatchObject({ message: "no table" });
  });
});

describe("whatsapp send helper edge cases (unmocked)", () => {
  const credentials = { accessToken: "t", phoneNumberId: "1", graphVersion: "v23.0" };

  it("reports network errors as retryable", async () => {
    const result = await actualWhatsApp.sendWhatsAppRequest({}, { credentials, fetchImpl: async () => { throw new Error("ECONNRESET"); } });
    expect(result).toEqual({ sent: false, error: "Network error: ECONNRESET", retryable: true });
    const nonError = await actualWhatsApp.sendWhatsAppRequest({}, { credentials, fetchImpl: async () => { throw "down"; } });
    expect(nonError).toMatchObject({ error: "Network error: down" });
  });

  it("classifies Meta errors and a missing message id", async () => {
    const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
    expect(await actualWhatsApp.sendWhatsAppRequest({}, { credentials, fetchImpl: reply(400, { error: { code: 131000, message: "Something", error_data: { details: "try later" } } }) })).toEqual({
      sent: false,
      error: "131000: Something: try later",
      retryable: true,
    });
    expect(await actualWhatsApp.sendWhatsAppRequest({}, { credentials, fetchImpl: reply(400, { error: { code: 100, message: "Bad param" } }) })).toMatchObject({ retryable: false });
    expect(await actualWhatsApp.sendWhatsAppRequest({}, { credentials, fetchImpl: reply(429, {}) })).toMatchObject({ retryable: true, error: "HTTP 429" });
    expect(await actualWhatsApp.sendWhatsAppRequest({}, { credentials, fetchImpl: reply(200, { messages: [] }) })).toEqual({
      sent: false,
      error: "Meta accepted the request but returned no message id",
      retryable: false,
    });
    const fetchImpl = vi.fn(reply(200, { messages: [{ id: "wamid.X" }] }));
    expect(await actualWhatsApp.sendWhatsAppRequest({ a: 1 }, { credentials, fetchImpl })).toEqual({ sent: true, messageId: "wamid.X" });
    expect(fetchImpl).toHaveBeenCalledWith("https://graph.facebook.com/v23.0/1/messages", expect.objectContaining({ method: "POST", body: JSON.stringify({ a: 1 }) }));
  });

  it("uploads media and returns its id", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ id: "media-9" }), { status: 200 }));
    const id = await actualWhatsApp.uploadWhatsAppMedia({ bytes: new Uint8Array([1]), filename: "a.pdf", mimeType: "application/pdf" }, { credentials, fetchImpl });
    expect(id).toBe("media-9");
    expect(fetchImpl.mock.calls[0][0]).toBe("https://graph.facebook.com/v23.0/1/media");
    expect(fetchImpl.mock.calls[0][1]?.body).toBeInstanceOf(FormData);
  });

  it("reports status flags", () => {
    expect(actualWhatsApp.whatsAppStatus({ WHATSAPP_MODE: " LIVE ", WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "1", WHATSAPP_APP_SECRET: "s", WHATSAPP_WEBHOOK_VERIFY_TOKEN: "v" })).toEqual({
      mode: "live",
      credentials: true,
      webhook: true,
    });
    expect(actualWhatsApp.whatsAppStatus({ WHATSAPP_MODE: "sometimes", WHATSAPP_APP_SECRET: " " })).toEqual({ mode: "off", credentials: false, webhook: false });
  });
});
