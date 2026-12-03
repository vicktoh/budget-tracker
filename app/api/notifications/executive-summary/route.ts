import { NextResponse } from "next/server";
import { parseJobRequest, type JobRequest } from "@/lib/server/notification-job-request";
import { requestOrigin } from "@/lib/server/invites";
import { authorizeNotificationJob, drainOutbox, runExecutiveSummary } from "@/lib/server/notifications";
import { drainWhatsAppSafely } from "@/lib/server/whatsapp-outbox";

export const dynamic = "force-dynamic";

/**
 * Queues the monthly executive summary (pg_cron, 7th of the month) by email
 * to Admins and Viewers, and by WhatsApp to the Commissioners and system
 * admins on the list and to Admins and Viewers with a number. Safe to re-run:
 * each recipient gets one per month per channel. `{ "dryRun": true }` returns
 * the recipients and messages without queueing.
 */
export async function POST(request: Request) {
  try {
    await authorizeNotificationJob(request);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unauthorized" }, { status: 401 });
  }

  let job: JobRequest;
  try {
    job = await parseJobRequest(request);
  } catch {
    return NextResponse.json(
      { error: "Invalid request body: expected JSON with optional runDate (ISO date), dryRun and includeHtml." },
      { status: 400 },
    );
  }

  try {
    const appUrl = requestOrigin(request);
    const run = await runExecutiveSummary({ runDate: job.runDate, appUrl, dryRun: job.dryRun });
    const whatsappDispatch = job.dryRun ? null : await drainWhatsAppSafely();
    const dispatch = job.dryRun ? null : await drainOutbox({ appUrl });
    return NextResponse.json({
      issue: run.model.issue,
      fiscalYear: run.model.fiscalYear,
      subject: run.model.subject,
      recipients: run.recipients,
      queued: run.queued,
      dispatch,
      whatsapp: run.whatsapp,
      whatsappDispatch,
      preview: job.dryRun && job.includeHtml ? { html: run.preview.html } : null,
    });
  } catch (error) {
    console.error("Executive summary failed:", error);
    return NextResponse.json({ error: error instanceof Error ? error.message : "Executive summary failed" }, { status: 500 });
  }
}
