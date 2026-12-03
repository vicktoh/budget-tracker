import { NextResponse } from "next/server";
import { parseJobRequest } from "@/lib/server/notification-job-request";
import { authorizeNotificationJob, runQuarterPublishedAlert } from "@/lib/server/notifications";
import { drainWhatsAppSafely } from "@/lib/server/whatsapp-outbox";

export const dynamic = "force-dynamic";

/**
 * WhatsApp alert when a quarter's Budget Implementation Report is published
 * on kanohealthbudget.org (pg_cron, daily). Only the latest period is
 * announced, and only within 14 days of publication; each number gets it
 * once. `{ "dryRun": true }` returns the messages without queueing.
 */
export async function POST(request: Request) {
  try {
    await authorizeNotificationJob(request);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unauthorized" }, { status: 401 });
  }

  try {
    const job = await parseJobRequest(request);
    const run = await runQuarterPublishedAlert({ runDate: job.runDate, dryRun: job.dryRun });
    const whatsappDispatch = job.dryRun ? null : await drainWhatsAppSafely();
    return NextResponse.json({ ...run, whatsappDispatch });
  } catch (error) {
    console.error("Quarter published alert failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Quarter published alert failed" }, { status: 500 });
  }
}
