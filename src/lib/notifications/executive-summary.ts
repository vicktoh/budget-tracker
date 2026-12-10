/**
 * Monthly executive summary for Admins and Viewers (sent on the 7th).
 *
 * Deliberately short and visual: the year to date, the current quarter on
 * its own, and which MDAs have not sent funding or expenditure returns for
 * the quarter, with the desk officer to contact. Every figure comes from the
 * same executive metrics module that feeds the Commissioner overview
 * (`computeExecutiveOverview`), so the email, /admin and the assistant agree.
 * The attached PDF carries the detail by MDA and economic class.
 */
import { computeExecutiveOverview, LOW_UTILISATION, type MdaFlag, type MdaPerformance } from "@/lib/reporting/executive";
import type { EconomicClass } from "@/lib/reporting/economic-class";
import type { ReportingDataset } from "@/lib/reporting/types";
import {
  button,
  emailShell,
  escapeHtml,
  eyebrow,
  footer,
  heading,
  htmlToText,
  link,
  meterTiles,
  paragraph,
  type RenderedEmail,
} from "@/lib/notifications/email-layout";
import {
  formatDay,
  formatMonthRuns,
  formatNairaShort,
  formatPct,
  joinList,
  kanoDateParts,
  MONTH_NAMES,
  monthKey,
  previousKanoMonth,
  quarterOfMonth,
  shortMdaName,
} from "@/lib/notifications/format";

const e = escapeHtml;

/** Flags that put an MDA on the "falling behind" list (used by the WhatsApp summary). */
const LAGGING_FLAGS: MdaFlag[] = ["not_reporting", "no_spend", "low_utilisation", "no_release", "low_release"];
const SUBMITTER_ROLES = new Set(["funding_submitter", "expenditure_submitter"]);
/** Seed accounts with no real mailbox behind them. */
const PLACEHOLDER_EMAIL = /@example\./i;

export type DirectoryUser = {
  id: string;
  name: string;
  email: string | null;
  role: string;
  lastSignInAt: string | null;
  banned: boolean;
};

export type TrackingTone = "red" | "amber" | "ok";

export type ExecutiveSummaryMda = {
  id: string;
  name: string;
  short: string;
  budget: number;
  released: number;
  spent: number;
  utilisation: number | null;
  releaseRate: number | null;
  unspentRelease: number;
  tracking: { label: string; tone: TrackingTone };
  reportingStatus: MdaPerformance["reporting_status"];
  userCount: number;
  lagging: boolean;
  classes: Array<{ budget_class: EconomicClass; label: string; budget: number; spent: number; utilisation: number | null }>;
};

/** both = funding and expenditure entries in the quarter; none = neither. */
export type ReturnStatus = "both" | "funding_only" | "expenditure_only" | "none";

export type MdaReturn = {
  id: string;
  name: string;
  short: string;
  budget: number;
  status: ReturnStatus;
  /** Months of the quarter so far with at least one entry of that kind. */
  fundingMonths: number[];
  expenditureMonths: number[];
  funding: number;
  expenditure: number;
  /** Desk officers: MDA users who can enter funding or expenditure. */
  contacts: Array<{ name: string; email: string; lastSignInAt: string | null }>;
};

export type ExecutiveSummaryModel = {
  appUrl: string;
  /** Month the summary is sent in, e.g. October 2026. */
  issue: { year: number; month: number; key: string };
  fiscalYear: number;
  subject: string;
  headline: string;
  /** What the year-to-date figures are made of. */
  basis: string;
  totals: { budget: number; released: number; spent: number; balance: number; utilisation: number | null; releaseRate: number | null };
  /** The quarter of the month just ended, on its own, up to that month. */
  quarter: { quarter: 1 | 2 | 3 | 4; year: number; months: number[]; released: number; spent: number; published: boolean };
  /** Every MDA's returns for that quarter: none first, then partial, then both; larger budgets first. */
  returns: MdaReturn[];
  mdaCount: number;
  upToDateCount: number;
  components: Array<{ label: string; budget: number; spent: number; utilisation: number | null; weak: boolean }>;
  mdas: ExecutiveSummaryMda[];
  dataNotes: string[];
  pdfFilename: string;
  quartersWithActuals: number[];
  /** "Q1–Q3 + part Q4". */
  actualsLabel: string;
  partialQuarters: PartialQuarter[];
  dataThrough: string | null;
  publications: Array<{ quarter: number; version: number }>;
};

function trackingFor(mda: MdaPerformance): { label: string; tone: TrackingTone } {
  if (mda.reporting_status === "never") return { label: "Never submitted", tone: "red" };
  if (mda.reporting_status === "missed_latest") {
    return {
      label: `Missing ${formatMonthRuns(mda.missing_months)}`,
      tone: mda.missing_months.length >= 3 ? "red" : "amber",
    };
  }
  return { label: "Up to date", tone: "ok" };
}

function quartersLabel(quarters: number[]): string {
  if (!quarters.length) return "no quarters";
  const last = Math.max(...quarters);
  return last === 1 ? "Q1" : `Q1–Q${last}`;
}

/** A quarter that only some MDAs have entered actuals for, and that isn't published. */
export type PartialQuarter = { quarter: number; mdasReported: number; spent: number; through: string | null };

/**
 * Splits the quarters with actuals into those that are in and the trailing
 * ones that are only part-reported. A quarter is in once its report is
 * published or every MDA has entered actuals for it; everything before the
 * newest such quarter counts as in too. Without this, a few early Q4 entries
 * made the year to date read "Q1–Q4".
 */
export function splitQuarters(input: {
  dataset: ReportingDataset;
  fiscalYear: number;
  quartersWithActuals: number[];
  publishedQuarters: number[];
  mdaIds: Set<string>;
}): { complete: number[]; partial: PartialQuarter[]; completeThrough: string | null } {
  const rows = input.dataset.expenditure.filter((row) => row.fiscal_year === input.fiscalYear && input.mdaIds.has(row.mda_id));
  const latest = (dates: string[]) => dates.reduce<string | null>((max, d) => (max === null || d > max ? d : max), null);
  const inQuarter = (q: number) => rows.filter((row) => row.quarter === q);
  const mdasIn = (q: number) => new Set(inQuarter(q).map((row) => row.mda_id)).size;

  const partial: PartialQuarter[] = [];
  for (const q of [...input.quartersWithActuals].sort((a, b) => b - a)) {
    if (input.publishedQuarters.includes(q) || mdasIn(q) >= input.mdaIds.size) break;
    const quarterRows = inQuarter(q);
    partial.unshift({
      quarter: q,
      mdasReported: mdasIn(q),
      spent: quarterRows.reduce((sum, row) => sum + row.amount, 0),
      through: latest(quarterRows.map((row) => row.transaction_date)),
    });
  }
  const partialSet = new Set(partial.map((p) => p.quarter));
  const complete = input.quartersWithActuals.filter((q) => !partialSet.has(q));
  const completeThrough = latest(rows.filter((row) => complete.includes(row.quarter)).map((row) => row.transaction_date));
  return { complete, partial, completeThrough };
}

/** "Q1–Q3", "Q1–Q3 + part Q4", or "part Q1" when no quarter is in yet. */
function actualsLabel(complete: number[], partial: PartialQuarter[]): string {
  if (!partial.length) return quartersLabel(complete);
  const part = `part ${joinList(partial.map((p) => `Q${p.quarter}`))}`;
  return complete.length ? `${quartersLabel(complete)} + ${part}` : part;
}

const STATUS_ORDER: Record<ReturnStatus, number> = { none: 0, funding_only: 1, expenditure_only: 1, both: 2 };

export function executiveSummaryDedupeKey(issueKey: string, userId: string): string {
  return `executive_summary:${issueKey}:${userId}`;
}

export function buildExecutiveSummary(input: {
  runDate: Date;
  appUrl: string;
  dataset: ReportingDataset;
  mdaMeta: Array<{ id: string; name: string; abbreviation: string | null }>;
  users: DirectoryUser[];
  /** Without a role, a membership counts as a desk officer. */
  memberships: Array<{ user_id: string; mda_id: string; membership_role?: string | null }>;
}): ExecutiveSummaryModel {
  const { dataset, appUrl } = input;
  const issueParts = kanoDateParts(input.runDate);
  const issue = { year: issueParts.year, month: issueParts.month, key: monthKey(issueParts.year, issueParts.month) };
  // The summary reports on the fiscal year and quarter of the month just ended.
  const covered = previousKanoMonth(input.runDate);
  const fiscalYear = covered.year;
  const currentQuarter = quarterOfMonth(covered.month);
  const quarterMonths: number[] = [];
  for (let m = (currentQuarter - 1) * 3 + 1; m <= covered.month; m += 1) quarterMonths.push(m);

  const overview = computeExecutiveOverview(dataset, fiscalYear);
  const { totals, coverage } = overview;
  const abbreviation = new Map(input.mdaMeta.map((m) => [m.id, m.abbreviation]));
  const short = (mda: { mda_id: string; mda_name: string }) => shortMdaName(mda.mda_name, abbreviation.get(mda.mda_id));

  // Active MDA users per MDA, and the desk officers among them.
  const usersById = new Map(input.users.map((u) => [u.id, u]));
  const mdaUsers = new Map<string, Map<string, DirectoryUser>>();
  const deskOfficers = new Map<string, Map<string, DirectoryUser>>();
  for (const membership of input.memberships) {
    const user = usersById.get(membership.user_id);
    if (!user || user.role !== "mda_user" || user.banned || !user.email) continue;
    const byUser = mdaUsers.get(membership.mda_id) ?? new Map<string, DirectoryUser>();
    byUser.set(user.id, user);
    mdaUsers.set(membership.mda_id, byUser);
    const isSubmitter = !membership.membership_role || SUBMITTER_ROLES.has(membership.membership_role);
    if (isSubmitter && !PLACEHOLDER_EMAIL.test(user.email)) {
      const officers = deskOfficers.get(membership.mda_id) ?? new Map<string, DirectoryUser>();
      officers.set(user.id, user);
      deskOfficers.set(membership.mda_id, officers);
    }
  }

  const mdas: ExecutiveSummaryMda[] = overview.mdas.map((mda) => ({
    id: mda.mda_id,
    name: mda.mda_name,
    short: short(mda),
    budget: mda.budget,
    released: mda.released,
    spent: mda.spent,
    utilisation: mda.utilisation,
    releaseRate: mda.release_rate,
    unspentRelease: Math.max(0, mda.released - mda.spent),
    tracking: trackingFor(mda),
    reportingStatus: mda.reporting_status,
    userCount: mdaUsers.get(mda.mda_id)?.size ?? 0,
    lagging: mda.budget > 0 && mda.flags.some((flag) => LAGGING_FLAGS.includes(flag)),
    classes: mda.components
      .filter((c) => c.budget_class !== "other" || c.budget > 0)
      .map((c) => ({ budget_class: c.budget_class, label: c.label, budget: c.budget, spent: c.spent, utilisation: c.utilisation })),
  }));
  const mdaIds = new Set(mdas.map((m) => m.id));

  // ----- Year to date ------------------------------------------------------
  const yearPublications = dataset.publications
    .filter((pub) => pub.fiscal_year === fiscalYear)
    .map((pub) => ({ quarter: pub.quarter, version: pub.version }));
  const publishedQuarters = [...new Set(yearPublications.map((pub) => pub.quarter))].sort();
  const quarters = splitQuarters({ dataset, fiscalYear, quartersWithActuals: coverage.quarters_with_actuals, publishedQuarters, mdaIds });
  const label = actualsLabel(quarters.complete, quarters.partial);
  const basisParts: string[] = [];
  if (quarters.complete.length) {
    const published = quarters.complete.filter((q) => publishedQuarters.includes(q as 1 | 2 | 3 | 4));
    basisParts.push(
      `${quartersLabel(quarters.complete)} ${published.length === quarters.complete.length ? "from the published reports" : "from MDA entries"}`,
    );
  }
  for (const p of quarters.partial) {
    basisParts.push(`Q${p.quarter} from entries made so far${p.through ? `, latest ${formatDay(p.through)}` : ""}`);
  }
  const basis = basisParts.length ? `${basisParts.join("; ")}.` : "No spending has been recorded yet.";

  // ----- Current quarter and returns ---------------------------------------
  const inQuarter = <T extends { fiscal_year: number; quarter: number; mda_id: string }>(rows: T[]) =>
    rows.filter((row) => row.fiscal_year === fiscalYear && row.quarter === currentQuarter && mdaIds.has(row.mda_id));
  const quarterFunding = inQuarter(dataset.funding);
  const quarterSpending = inQuarter(dataset.expenditure);
  const monthOf = (date: string) => Number.parseInt(date.slice(5, 7), 10);
  const monthsWith = (rows: Array<{ mda_id: string; transaction_date: string }>, mdaId: string) =>
    [...new Set(rows.filter((row) => row.mda_id === mdaId).map((row) => monthOf(row.transaction_date)))].sort((a, b) => a - b);
  const sumFor = (rows: Array<{ mda_id: string; amount: number }>, mdaId: string) =>
    rows.filter((row) => row.mda_id === mdaId).reduce((sum, row) => sum + row.amount, 0);

  const returns: MdaReturn[] = mdas
    .map((m) => {
      const fundingRows = quarterFunding.filter((row) => row.mda_id === m.id).length;
      const spendingRows = quarterSpending.filter((row) => row.mda_id === m.id).length;
      const status: ReturnStatus =
        fundingRows && spendingRows ? "both" : fundingRows ? "funding_only" : spendingRows ? "expenditure_only" : "none";
      return {
        id: m.id,
        name: m.name,
        short: m.short,
        budget: m.budget,
        status,
        fundingMonths: monthsWith(quarterFunding, m.id),
        expenditureMonths: monthsWith(quarterSpending, m.id),
        funding: sumFor(quarterFunding, m.id),
        expenditure: sumFor(quarterSpending, m.id),
        contacts: [...(deskOfficers.get(m.id)?.values() ?? [])]
          .map((u) => ({ name: u.name, email: u.email as string, lastSignInAt: u.lastSignInAt }))
          .sort((a, b) => (b.lastSignInAt ?? "").localeCompare(a.lastSignInAt ?? "") || a.name.localeCompare(b.name)),
      };
    })
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.budget - a.budget);

  const noReturns = returns.filter((r) => r.status === "none").length;
  const quarter = {
    quarter: currentQuarter,
    year: fiscalYear,
    months: quarterMonths,
    released: quarterFunding.reduce((sum, row) => sum + row.amount, 0),
    spent: quarterSpending.reduce((sum, row) => sum + row.amount, 0),
    published: publishedQuarters.includes(currentQuarter),
  };

  // ----- Detail kept for the attached PDF ----------------------------------
  const rated = overview.components.filter((c) => c.budget_class !== "other" && c.budget > 0);
  const weakest = [...rated].sort((a, b) => (a.utilisation ?? 0) - (b.utilisation ?? 0))[0];
  const components = overview.components
    .filter((c) => c.budget > 0 || c.spent > 0)
    .map((c) => ({
      label: c.label,
      budget: c.budget,
      spent: c.spent,
      utilisation: c.utilisation,
      weak: c.budget_class === weakest?.budget_class && (c.utilisation ?? 0) < LOW_UTILISATION,
    }));

  const issueMonthName = MONTH_NAMES[issue.month - 1];
  return {
    appUrl,
    issue,
    fiscalYear,
    subject: `Kano Health Budget performance report, ${issueMonthName} ${issue.year}: ${formatPct(totals.utilisation)} of FY${fiscalYear} budget spent; Q${currentQuarter} entries from ${returns.length - noReturns} of ${returns.length} MDAs`,
    headline: `FY${fiscalYear} health budget: ${formatPct(totals.utilisation)} spent to date`,
    basis,
    totals: { ...totals, releaseRate: totals.release_rate },
    quarter,
    returns,
    mdaCount: mdas.length,
    upToDateCount: mdas.filter((m) => m.reportingStatus === "up_to_date").length,
    components,
    mdas,
    dataNotes: coverage.gaps,
    pdfFilename: `Kano-Health-Budget-Performance-Report-${issueMonthName}-${issue.year}.pdf`,
    quartersWithActuals: coverage.quarters_with_actuals,
    actualsLabel: label,
    partialQuarters: quarters.partial,
    dataThrough: coverage.data_through,
    publications: yearPublications,
  };
}

// ---------------------------------------------------------------------------
// Rendering: a short email; the slides in the attached PDF carry the rest.
// ---------------------------------------------------------------------------

export function renderExecutiveSummaryEmail(
  model: ExecutiveSummaryModel,
  { hasAttachment = true }: { hasAttachment?: boolean } = {},
): RenderedEmail {
  const { appUrl, totals, quarter, returns } = model;
  const issueLabel = `${MONTH_NAMES[model.issue.month - 1]} ${model.issue.year}`;
  const quarterLabel = `Q${quarter.quarter} ${quarter.year}`;
  const soFar = quarter.months.length < 3 ? " so far" : "";
  const sent = returns.filter((r) => r.status !== "none").length;

  const body =
    eyebrow(`Performance report · ${issueLabel}`) +
    heading(model.headline) +
    '<div style="height:8px;"></div>' +
    meterTiles([
      { label: `Spent, FY${model.fiscalYear}`, value: formatPct(totals.utilisation), sub: `${formatNairaShort(totals.spent)} of ${formatNairaShort(totals.budget)}`, fraction: totals.utilisation ?? 0 },
      { label: `Spent in Q${quarter.quarter}${soFar}`, value: formatNairaShort(quarter.spent), sub: `${formatNairaShort(quarter.released)} released in Q${quarter.quarter}` },
      {
        label: `Q${quarter.quarter} returns`,
        value: `${sent} of ${returns.length}`,
        sub: "MDAs with entries",
      },
    ]) +
    '<div style="height:16px;"></div>' +
    (hasAttachment
      ? paragraph(
          `The attached report (<strong>${e(model.pdfFilename)}</strong>) shows the year to date, ${e(quarterLabel)}${soFar}, and each MDA's budget performance and returns, ` +
            "with a button to email its desk officers. The detailed tables are at the end.",
          { size: 14, color: "#1a1a1a" },
        )
      : "") +
    button(`Open the ${quarterLabel} reports`, `${appUrl}/admin/reports?fy=${quarter.year}&q=${quarter.quarter}`) +
    footer(`Sent on the 7th of each month to Admins and Viewers. ${link("Notification settings", `${appUrl}/settings/notifications`)}`);

  const preheader = `${formatNairaShort(totals.spent)} of ${formatNairaShort(totals.budget)} spent · ${quarterLabel} returns from ${sent} of ${returns.length} MDAs`;
  const html = emailShell({ body, preheader });
  return { subject: model.subject, html, text: htmlToText(html) };
}
