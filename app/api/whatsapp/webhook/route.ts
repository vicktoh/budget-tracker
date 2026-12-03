import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { parseWebhook, verifyWebhookSignature } from "@/lib/notifications/whatsapp-webhook";
import { applyWhatsAppWebhook } from "@/lib/server/whatsapp-outbox";

export const dynamic = "force-dynamic";

/**
 * Meta WhatsApp webhook (configured in the Meta app; see docs/whatsapp.md).
 * GET answers Meta's verification request. POST receives incoming messages
 * (STOP / START) and delivery statuses; every request must carry a valid
 * X-Hub-Signature-256 made with WHATSAPP_APP_SECRET.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim();
  const token = url.searchParams.get("hub.verify_token") ?? "";
  const matches =
    Boolean(expected) &&
    token.length === expected!.length &&
    timingSafeEqual(Buffer.from(token), Buffer.from(expected!));
  if (url.searchParams.get("hub.mode") === "subscribe" && matches) {
    return new NextResponse(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

export async function POST(request: Request) {
  const appSecret = process.env.WHATSAPP_APP_SECRET?.trim();
  if (!appSecret) return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });

  const raw = await request.text();
  if (!verifyWebhookSignature(raw, request.headers.get("x-hub-signature-256"), appSecret)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  try {
    const outcome = await applyWhatsAppWebhook(parseWebhook(payload));
    return NextResponse.json(outcome);
  } catch (error) {
    // A 5xx makes Meta retry the delivery later.
    console.error("WhatsApp webhook failed:", error);
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
