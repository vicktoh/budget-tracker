import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/server/invites";
import { authorizeNotificationJob, drainOutbox } from "@/lib/server/notifications";
import { drainWhatsAppSafely } from "@/lib/server/whatsapp-outbox";

export const dynamic = "force-dynamic";

/**
 * Sends queued emails and WhatsApp messages. Called by the database right
 * after a comment email is queued, by pg_cron every 10 minutes, and after the
 * monthly jobs enqueue their messages. WhatsApp is sent only when
 * WHATSAPP_MODE is live.
 */
export async function POST(request: Request) {
  try {
    await authorizeNotificationJob(request);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unauthorized" }, { status: 401 });
  }

  try {
    const whatsapp = await drainWhatsAppSafely();
    const result = await drainOutbox({ appUrl: requestOrigin(request) });
    return NextResponse.json({ ...result, whatsapp });
  } catch (error) {
    console.error("Email dispatch failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Dispatch failed" }, { status: 500 });
  }
}
