/**
 * Dry run of the three WhatsApp messages against the database in .env.local:
 * who would receive which message, and who would not and why. Calls the same
 * job functions as the scheduled routes with dryRun: true, so nothing is
 * queued, recorded or sent on any channel.
 *
 *   npx tsx scripts/whatsapp-dry-run.ts                       # as of now
 *   npx tsx scripts/whatsapp-dry-run.ts --summary 2026-12-07 --reminder 2026-12-05 --quarter 2026-11-06
 *
 * Prints Markdown. Numbers are masked.
 */
import path from "node:path";
import { runExecutiveSummary, runMonthlyReminders, runQuarterPublishedAlert } from "@/lib/server/notifications";
import type { WhatsAppJobSummary } from "@/lib/server/whatsapp-outbox";

process.loadEnvFile(path.join(__dirname, "..", ".env.local"));

function arg(name: string): Date {
  const index = process.argv.indexOf(`--${name}`);
  const value = index > -1 ? process.argv[index + 1] : null;
  return value ? new Date(`${value}T09:00:00+01:00`) : new Date();
}

function section(title: string, runDate: Date, run: WhatsAppJobSummary, notes: string[] = []): string {
  const lines = [`## ${title}`, "", `Run date ${runDate.toISOString().slice(0, 10)} · template \`${run.template}\` · WHATSAPP_MODE ${run.mode}`, ""];
  if (run.error) lines.push(`**Not planned:** ${run.error}`, "");
  lines.push(...notes.map((note) => `${note}`), ...(notes.length ? [""] : []));
  if (run.sample && !run.messages.length) lines.push("Message text with this run's figures:", "", "```", run.sample, "```", "");
  lines.push(`**${run.messages.length} message${run.messages.length === 1 ? "" : "s"}**`, "");

  const byText = new Map<string, WhatsAppJobSummary["messages"]>();
  for (const message of run.messages) byText.set(message.text, [...(byText.get(message.text) ?? []), message]);
  for (const [text, messages] of byText) {
    lines.push(...messages.map((m) => `- ${m.to} (${m.label}, ${m.phone})`), "", "```", text, "```", "");
  }

  if (run.notReached.length) {
    lines.push(`**Not reached on WhatsApp (${run.notReached.length})**`, "");
    const byReason = new Map<string, string[]>();
    for (const person of run.notReached) {
      byReason.set(person.reason, [...(byReason.get(person.reason) ?? []), `${person.name} (${person.label})`]);
    }
    for (const [reason, people] of byReason) lines.push(`- ${reason}: ${people.join(", ")}`);
    lines.push("");
  }
  return lines.join("\n");
}

async function main() {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "https://kanohealthbudget.org";
  const summaryDate = arg("summary");
  const reminderDate = arg("reminder");
  const quarterDate = arg("quarter");

  const [summary, reminders, quarter] = await Promise.all([
    runExecutiveSummary({ runDate: summaryDate, appUrl, dryRun: true }),
    runMonthlyReminders({ runDate: reminderDate, appUrl, dryRun: true }),
    runQuarterPublishedAlert({ runDate: quarterDate, dryRun: true }),
  ]);

  const out = [
    "# WhatsApp dry run",
    "",
    "Nothing was queued, recorded or sent.",
    "",
    section("Monthly executive summary", summaryDate, summary.whatsapp, [
      `Email goes to ${summary.recipients.length}: ${summary.recipients.map((r) => r.name).join(", ")}.`,
    ]),
    section("Monthly reminder", reminderDate, reminders.whatsapp, [
      reminders.plan.quarterPublished
        ? `Q${reminders.plan.period.quarter} ${reminders.plan.period.year} is published, so there are no reminders.`
        : `${reminders.plan.reminders.length} MDAs have months with no entries in Q${reminders.plan.period.quarter} ${reminders.plan.period.year}: ` +
          reminders.plan.reminders.map((r) => r.mda.name).join(", ") + ".",
    ]),
    section("Quarter published", quarterDate, quarter.whatsapp, [
      quarter.report
        ? `Announces ${quarter.report.slug}, published ${quarter.report.publishedAt.slice(0, 10)}.`
        : "No newly published quarter to announce on this date.",
    ]),
  ];
  console.log(out.join("\n"));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
