// @vitest-environment node
import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ applyWhatsAppWebhook: vi.fn() }));

vi.mock("@/lib/server/whatsapp-outbox", () => ({
  applyWhatsAppWebhook: mocks.applyWhatsAppWebhook,
  drainWhatsAppSafely: vi.fn(),
}));

import { GET, POST } from "../../app/api/whatsapp/webhook/route";

const APP_SECRET = "test-app-secret";
const VERIFY_TOKEN = "verify-me";
const URL_BASE = "https://app.example.test/api/whatsapp/webhook";

function sign(raw: string, secret = APP_SECRET) {
  return `sha256=${createHmac("sha256", secret).update(raw, "utf8").digest("hex")}`;
}

function webhook(raw: string, signature: string | null = sign(raw)) {
  return POST(
    new Request(URL_BASE, {
      method: "POST",
      headers: signature ? { "x-hub-signature-256": signature } : {},
      body: raw,
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("WHATSAPP_APP_SECRET", APP_SECRET);
  vi.stubEnv("WHATSAPP_WEBHOOK_VERIFY_TOKEN", VERIFY_TOKEN);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET /api/whatsapp/webhook (Meta verification)", () => {
  it("echoes the challenge for a matching subscribe request", async () => {
    const res = await GET(new Request(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=12345`));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("12345");
  });

  it("returns an empty body when no challenge is given", async () => {
    const res = await GET(new Request(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}`));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it.each([
    ["wrong token", `hub.mode=subscribe&hub.verify_token=verify-it&hub.challenge=1`],
    ["token of different length", `hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1`],
    ["missing token", `hub.mode=subscribe&hub.challenge=1`],
    ["wrong mode", `hub.mode=unsubscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1`],
  ])("returns 403 for a %s", async (_label, query) => {
    const res = await GET(new Request(`${URL_BASE}?${query}`));
    expect(res.status).toBe(403);
    expect(await res.text()).toBe("Forbidden");
  });

  it("returns 403 when no verify token is configured", async () => {
    vi.stubEnv("WHATSAPP_WEBHOOK_VERIFY_TOKEN", "  ");
    const res = await GET(new Request(`${URL_BASE}?hub.mode=subscribe&hub.verify_token=&hub.challenge=1`));
    expect(res.status).toBe(403);
  });
});

describe("POST /api/whatsapp/webhook", () => {
  const payload = {
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              messages: [{ from: "2348012345678", type: "text", text: { body: " Stop. " } }],
              statuses: [],
            },
          },
        ],
      },
    ],
  };

  it("returns 503 when the app secret is not configured", async () => {
    vi.stubEnv("WHATSAPP_APP_SECRET", "");
    const res = await webhook("{}");
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "Webhook not configured" });
  });

  it.each([
    ["missing signature", null],
    ["signature made with another secret", sign("{}", "other-secret")],
    ["malformed signature", "md5=abc"],
  ])("returns 401 for a %s", async (_label, signature) => {
    const res = await webhook("{}", signature);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "Invalid signature" });
    expect(mocks.applyWhatsAppWebhook).not.toHaveBeenCalled();
  });

  it("returns 400 for a correctly signed body that is not JSON", async () => {
    const res = await webhook("not json");
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid JSON" });
  });

  it("parses STOP keywords and returns the outcome", async () => {
    mocks.applyWhatsAppWebhook.mockResolvedValue({ optedOut: 1, optedIn: 0, statuses: 0, replies: 0 });
    const raw = JSON.stringify(payload);
    const res = await webhook(raw);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ optedOut: 1, optedIn: 0, statuses: 0, replies: 0 });
    expect(mocks.applyWhatsAppWebhook).toHaveBeenCalledWith(
      expect.objectContaining({ keywords: [{ phone: "+2348012345678", keyword: "stop" }] }),
    );
  });

  it("returns 500 so Meta retries when processing fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.applyWhatsAppWebhook.mockRejectedValue(new Error("db down"));
    const res = await webhook(JSON.stringify(payload));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "Webhook processing failed" });
  });
});
