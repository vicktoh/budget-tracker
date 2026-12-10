/**
 * The PDF attached to the monthly summary: the Kano Health Budget performance
 * report. A short deck (portrait 9:16 pages, to fill a phone screen) whose headings state what each page shows,
 * without judgement, then one card per MDA (year to date, the current quarter,
 * its returns and desk officers), then the detailed tables the cover links to.
 * Built server-side with jsPDF + autotable as vector text, set in Inter (embedded,
 * so ₦ renders properly), with the Kano State seal and simple vector icons.
 */
import { GState, jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { ExecutiveSummaryMda, ExecutiveSummaryModel, MdaReturn } from "@/lib/notifications/executive-summary";
import { formatPct, joinList, MONTH_NAMES } from "@/lib/notifications/format";
import { interBold, interRegular, interSemiBold } from "@/lib/notifications/pdf-assets/inter";
import { kanoSealPng } from "@/lib/notifications/pdf-assets/kano-seal";

const FONT = "Inter";
/** The seal's aspect ratio (512 × 473). */
const SEAL_RATIO = 473 / 512;

type RGB = [number, number, number];
const WHITE: RGB = [255, 255, 255];
const GREEN: RGB = [22, 101, 52];
const GREEN_MID: RGB = [74, 160, 104];
const GREEN_PALE: RGB = [187, 222, 197];
const GREEN_TINT: RGB = [236, 246, 239];
const INK: RGB = [17, 24, 39];
const BODY: RGB = [55, 65, 81];
const MUTED: RGB = [107, 114, 128];
const LINE: RGB = [229, 231, 235];
const CARD: RGB = [246, 247, 246];
const GREEN_DARK: RGB = [14, 74, 37];
/** Semantic status colours, kept muted: the wording stays factual, the colour carries the signal. */
const RED: RGB = [196, 64, 64];
const RED_TINT: RGB = [252, 240, 240];
const AMBER: RGB = [201, 128, 20];
const AMBER_TINT: RGB = [253, 245, 230];

/** Portrait 9:16 page in points, so one page fills a phone screen. */
const W = 540;
const H = 960;
const M = 36;

const STATUS: Record<MdaReturn["status"], { colour: RGB; tint: RGB; label: string }> = {
  both: { colour: GREEN, tint: GREEN_TINT, label: "Funding and spending" },
  funding_only: { colour: AMBER, tint: AMBER_TINT, label: "Funding only" },
  expenditure_only: { colour: AMBER, tint: AMBER_TINT, label: "Spending only" },
  none: { colour: RED, tint: RED_TINT, label: "No entries yet" },
};

/** A small filled dot, the status marker used in legends, tiles and cards. */
function dot(doc: jsPDF, x: number, y: number, r: number, color: RGB) {
  doc.setFillColor(...color);
  doc.circle(x, y, r, "F");
}

/** Amount without the currency sign: 139.77bn, 808.5m, 148,000. */
function amount(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${(value / 1e9).toFixed(abs >= 1e11 ? 1 : 2)}bn`;
  if (abs >= 1e6) return `${(value / 1e6).toFixed(1)}m`;
  return Math.round(value).toLocaleString("en-NG");
}

function naira(value: number): string {
  return value < 0 ? `-₦${amount(-value)}` : `₦${amount(value)}`;
}

function shareOfBudget(value: number, budget: number): string {
  if (budget <= 0) return "—";
  const share = value / budget;
  return share > 0 && share < 0.001 ? "under 0.1%" : formatPct(share);
}

type TextStyle = { size: number; bold?: boolean; semi?: boolean; color?: RGB; align?: "left" | "right" | "center"; spacing?: number };

function setFont(doc: jsPDF, bold: boolean, semi = false) {
  doc.setFont(FONT, bold ? "bold" : semi ? "semibold" : "normal");
}

function put(doc: jsPDF, text: string, x: number, y: number, { size, bold = false, semi = false, color = INK, align = "left", spacing = 0 }: TextStyle): number {
  setFont(doc, bold, semi);
  doc.setFontSize(size);
  doc.setTextColor(...color);
  doc.text(text, x, y, { align, charSpace: spacing });
  return doc.getTextWidth(text) + spacing * text.length;
}

function width(doc: jsPDF, text: string, size: number, bold: boolean): number {
  setFont(doc, bold);
  doc.setFontSize(size);
  return doc.getTextWidth(text);
}

/** ₦ and an amount; returns the width drawn. */
function money(doc: jsPDF, value: number, x: number, y: number, style: TextStyle): number {
  const { bold = true } = style;
  put(doc, naira(value), x, y, { ...style, bold });
  return width(doc, naira(value), style.size, bold);
}

/** Shrinks, then truncates, a label to fit a width. */
function fit(doc: jsPDF, text: string, maxWidth: number, size: number, bold: boolean): { text: string; size: number } {
  for (const s of [size, size - 1, size - 2, size - 3]) {
    if (width(doc, text, s, bold) <= maxWidth) return { text, size: s };
  }
  const s = size - 3;
  let cut = text;
  while (cut.length > 1 && width(doc, `${cut}…`, s, bold) > maxWidth) cut = cut.slice(0, -1);
  return { text: `${cut.trimEnd()}…`, size: s };
}

/** The longest form of an MDA's name that fits: full, without the bracketed abbreviation, then the short name. */
function mdaName(doc: jsPDF, r: MdaReturn, maxWidth: number, size: number): { text: string; size: number } {
  for (const candidate of [r.name, r.name.replace(/\s*\([^)]*\)\s*$/, "")]) {
    for (const s of [size, size - 1, size - 2]) if (width(doc, candidate, s, true) <= maxWidth) return { text: candidate, size: s };
  }
  return fit(doc, r.short, maxWidth, size, true);
}

/** Wraps text to at most `maxLines`, ending the last line with an ellipsis if cut. */
function wrap(doc: jsPDF, text: string, maxWidth: number, size: number, bold: boolean, maxLines: number): string[] {
  setFont(doc, bold);
  doc.setFontSize(size);
  const lines = doc.splitTextToSize(text, maxWidth) as string[];
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last.length > 1 && doc.getTextWidth(`${last}…`) > maxWidth) last = last.slice(0, -1);
  kept[maxLines - 1] = `${last.trimEnd()}…`;
  return kept;
}

// ---------------------------------------------------------------------------
// Icons: simple line/solid pictograms drawn in a size × size box at (x, y).
// ---------------------------------------------------------------------------

type IconKind = "chart" | "coins" | "release" | "calendar" | "check" | "cross" | "clock" | "mail" | "user" | "building" | "alert" | "table" | "arrow";

function icon(doc: jsPDF, kind: IconKind, x: number, y: number, size: number, color: RGB) {
  const s = size;
  const X = (f: number) => x + f * s;
  const Y = (f: number) => y + f * s;
  doc.setDrawColor(...color);
  doc.setFillColor(...color);
  doc.setLineCap("round");
  doc.setLineJoin("round");
  doc.setLineWidth(Math.max(1, s * 0.09));
  const path = (points: Array<[number, number]>) => {
    for (let i = 1; i < points.length; i += 1) doc.line(X(points[i - 1][0]), Y(points[i - 1][1]), X(points[i][0]), Y(points[i][1]));
  };
  switch (kind) {
    case "chart":
      [0.12, 0.4, 0.68].forEach((bx, i) => {
        const h = [0.32, 0.52, 0.78][i];
        doc.roundedRect(X(bx), Y(0.9 - h), s * 0.2, s * h, s * 0.04, s * 0.04, "F");
      });
      break;
    case "coins":
      [0.74, 0.54, 0.34].forEach((cy) => {
        doc.setFillColor(...color);
        doc.ellipse(X(0.5), Y(cy), s * 0.36, s * 0.13, "F");
        doc.setDrawColor(255, 255, 255);
        doc.setLineWidth(s * 0.05);
        doc.ellipse(X(0.5), Y(cy), s * 0.36, s * 0.13, "S");
      });
      break;
    case "release":
      path([[0.5, 0.1], [0.5, 0.6]]);
      path([[0.28, 0.4], [0.5, 0.62], [0.72, 0.4]]);
      path([[0.14, 0.6], [0.14, 0.86], [0.86, 0.86], [0.86, 0.6]]);
      break;
    case "calendar":
      doc.setLineWidth(s * 0.08);
      doc.roundedRect(X(0.1), Y(0.18), s * 0.8, s * 0.72, s * 0.1, s * 0.1, "S");
      doc.rect(X(0.1), Y(0.18), s * 0.8, s * 0.2, "F");
      path([[0.32, 0.08], [0.32, 0.26]]);
      path([[0.68, 0.08], [0.68, 0.26]]);
      for (const [cx, cy] of [[0.3, 0.55], [0.5, 0.55], [0.7, 0.55], [0.3, 0.74], [0.5, 0.74]]) doc.circle(X(cx), Y(cy), s * 0.05, "F");
      break;
    case "check":
      doc.setLineWidth(s * 0.14);
      path([[0.2, 0.52], [0.42, 0.74], [0.8, 0.3]]);
      break;
    case "cross":
      doc.setLineWidth(s * 0.14);
      path([[0.28, 0.28], [0.72, 0.72]]);
      path([[0.72, 0.28], [0.28, 0.72]]);
      break;
    case "clock":
      doc.setLineWidth(s * 0.1);
      doc.circle(X(0.5), Y(0.5), s * 0.36, "S");
      path([[0.5, 0.28], [0.5, 0.5], [0.66, 0.6]]);
      break;
    case "mail":
      doc.setLineWidth(s * 0.08);
      doc.roundedRect(X(0.08), Y(0.2), s * 0.84, s * 0.6, s * 0.08, s * 0.08, "S");
      path([[0.12, 0.26], [0.5, 0.54], [0.88, 0.26]]);
      break;
    case "user":
      doc.circle(X(0.5), Y(0.3), s * 0.19, "F");
      doc.roundedRect(X(0.16), Y(0.56), s * 0.68, s * 0.36, s * 0.18, s * 0.18, "F");
      break;
    case "building":
      doc.triangle(X(0.06), Y(0.36), X(0.5), Y(0.08), X(0.94), Y(0.36), "F");
      [0.17, 0.42, 0.67].forEach((cx) => doc.rect(X(cx), Y(0.42), s * 0.16, s * 0.36, "F"));
      doc.rect(X(0.06), Y(0.82), s * 0.88, s * 0.1, "F");
      break;
    case "alert":
      doc.setLineWidth(s * 0.09);
      path([[0.5, 0.1], [0.92, 0.86], [0.08, 0.86], [0.5, 0.1]]);
      path([[0.5, 0.38], [0.5, 0.6]]);
      doc.circle(X(0.5), Y(0.73), s * 0.05, "F");
      break;
    case "table":
      doc.setLineWidth(s * 0.08);
      doc.roundedRect(X(0.08), Y(0.14), s * 0.84, s * 0.72, s * 0.08, s * 0.08, "S");
      doc.rect(X(0.08), Y(0.14), s * 0.84, s * 0.18, "F");
      path([[0.08, 0.56], [0.92, 0.56]]);
      path([[0.4, 0.32], [0.4, 0.86]]);
      break;
    case "arrow":
      doc.setLineWidth(s * 0.12);
      path([[0.15, 0.5], [0.8, 0.5]]);
      path([[0.55, 0.25], [0.82, 0.5], [0.55, 0.75]]);
      break;
  }
  doc.setLineCap("butt");
}

/** An icon centred in a filled circle of diameter d with its top-left at (x, y). */
function badge(doc: jsPDF, kind: IconKind, x: number, y: number, d: number, bg: RGB, fg: RGB) {
  doc.setFillColor(...bg);
  doc.circle(x + d / 2, y + d / 2, d / 2, "F");
  const s = d * 0.54;
  icon(doc, kind, x + (d - s) / 2, y + (d - s) / 2, s, fg);
}

function seal(doc: jsPDF, x: number, y: number, w: number) {
  doc.addImage(`data:image/png;base64,${kanoSealPng}`, "PNG", x, y, w, w * SEAL_RATIO, "kano-seal", "SLOW");
}

/** Faint rings for texture on a coloured panel. */
function rings(doc: jsPDF, cx: number, cy: number, from: number, to: number, step: number, color: RGB, opacity: number) {
  doc.setGState(new GState({ opacity, "stroke-opacity": opacity }));
  doc.setDrawColor(...color);
  doc.setLineWidth(1.4);
  for (let r = from; r <= to; r += step) doc.circle(cx, cy, r, "S");
  doc.setGState(new GState({ opacity: 1, "stroke-opacity": 1 }));
}

function button(
  doc: jsPDF,
  label: string,
  x: number,
  y: number,
  w: number,
  h: number,
  link: { url: string } | { pageNumber: number },
  variant: "filled" | "outline" = "filled",
  iconKind?: IconKind,
) {
  doc.setFillColor(...(variant === "filled" ? GREEN : WHITE));
  doc.setDrawColor(...GREEN);
  doc.setLineWidth(1.2);
  doc.roundedRect(x, y, w, h, h / 2, h / 2, variant === "outline" ? "FD" : "F");
  const fg: RGB = variant === "filled" ? WHITE : GREEN;
  const size = h > 32 ? 12 : 11;
  const textW = width(doc, label, size, true);
  const iconS = iconKind ? h * 0.42 : 0;
  const gap = iconKind ? 7 : 0;
  const left = x + (w - textW - iconS - gap) / 2;
  if (iconKind) icon(doc, iconKind, left, y + (h - iconS) / 2, iconS, fg);
  put(doc, label, left + iconS + gap, y + h / 2 + size * 0.36, { size, bold: true, color: fg });
  doc.link(x, y, w, h, link);
}

function card(doc: jsPDF, x: number, y: number, w: number, h: number, fill: RGB, stripe?: RGB) {
  doc.setFillColor(...fill);
  doc.roundedRect(x, y, w, h, 10, 10, "F");
  if (stripe) {
    doc.setFillColor(...stripe);
    doc.roundedRect(x, y, 6, h, 3, 3, "F");
    doc.rect(x + 3, y, 3, h, "F");
  }
}

/** Kicker + the page's title (up to two lines) + optional subtitle; returns the y where content starts. */
function header(doc: jsPDF, kicker: string, title: string, subtitle?: string): number {
  doc.setFillColor(...GREEN);
  doc.rect(0, 0, W, 6, "F");
  seal(doc, W - M - 40, 24, 40);
  put(doc, kicker.toUpperCase(), M, 46, { size: 9, semi: true, color: GREEN_MID, spacing: 0.9 });
  const lines = wrap(doc, title, W - 2 * M - 56, 25, true, 2);
  lines.forEach((line, i) => put(doc, line, M, 82 + i * 30, { size: 25, bold: true }));
  const y = 82 + (lines.length - 1) * 30;
  if (!subtitle) return y + 30;
  const sub = wrap(doc, subtitle, W - 2 * M, 12.5, false, 2);
  sub.forEach((line, i) => put(doc, line, M, y + 26 + i * 17, { size: 12.5, color: MUTED }));
  return y + 26 + (sub.length - 1) * 17 + 26;
}

function note(doc: jsPDF, text: string) {
  const lines = wrap(doc, text, W - 2 * M, 9.5, false, 3);
  lines.forEach((line, i) => put(doc, line, M, H - 50 - (lines.length - 1 - i) * 13, { size: 9.5, color: MUTED }));
}

function subjectFor(r: MdaReturn, quarterLabel: string): string {
  return encodeURIComponent(`${quarterLabel} funding and expenditure returns: ${r.short}`);
}

function mailto(r: MdaReturn, quarterLabel: string): string {
  return `mailto:${r.contacts.map((c) => c.email).join(",")}?subject=${subjectFor(r, quarterLabel)}`;
}

function monthList(months: number[], short = false): string {
  return joinList(months.map((m) => (short ? MONTH_NAMES[m - 1].slice(0, 3) : MONTH_NAMES[m - 1])));
}

/** What an MDA has entered for the quarter so far, in plain words. */
function returnsText(r: MdaReturn, months: number[]): string {
  const noFunding = months.filter((m) => !r.fundingMonths.includes(m));
  const noSpending = months.filter((m) => !r.expenditureMonths.includes(m));
  if (!noFunding.length && !noSpending.length) return `Funding and spending entered for ${monthList(months, true)}`;
  if (noFunding.length === months.length && noSpending.length === months.length) return `No entries for ${monthList(months)}`;
  if (noFunding.length && noFunding.length === noSpending.length && noFunding.every((m) => noSpending.includes(m))) return `No entries for ${monthList(noFunding)}`;
  const parts: string[] = [];
  if (noFunding.length) parts.push(`no funding entries for ${monthList(noFunding, true)}`);
  if (noSpending.length) parts.push(`no spending entries for ${monthList(noSpending, true)}`);
  const text = parts.join(" · ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ---------------------------------------------------------------------------
// Slides
// ---------------------------------------------------------------------------

type Context = { doc: jsPDF; model: ExecutiveSummaryModel; quarterLabel: string; monthsLabel: string; soFar: string };

const COVER_BUTTON_W = W - 2 * M;
const COVER_BUTTON_H = 44;
const COVER_BUTTON_Y = 812;

function coverSlide({ doc, model, quarterLabel, monthsLabel, soFar }: Context, reportsUrl: string) {
  const { totals, quarter, returns } = model;
  const entered = returns.filter((r) => r.status !== "none").length;
  const enteredShare = returns.length ? entered / returns.length : 1;
  const enteredTone: [RGB, RGB] = enteredShare >= 0.8 ? [GREEN, GREEN_TINT] : enteredShare >= 0.5 ? [AMBER, AMBER_TINT] : [RED, RED_TINT];
  const panel = 430;

  // Top: green panel with the seal and the title.
  doc.setFillColor(...GREEN);
  doc.rect(0, 0, W, panel, "F");
  doc.setFillColor(...GREEN_DARK);
  doc.rect(0, panel - 78, W, 78, "F");
  rings(doc, W - 30, panel - 60, 40, 300, 24, WHITE, 0.07);
  doc.setFillColor(...WHITE);
  doc.circle(M + 50, 100, 50, "F");
  seal(doc, M + 50 - 36, 100 - 36 * SEAL_RATIO, 72);
  put(doc, "KANO STATE GOVERNMENT", M, 192, { size: 10.5, semi: true, color: GREEN_PALE, spacing: 1.1 });
  put(doc, "Health budget", M, 240, { size: 38, bold: true, color: WHITE });
  put(doc, "performance report", M, 282, { size: 33, bold: true, color: WHITE });
  put(doc, `${MONTH_NAMES[model.issue.month - 1]} ${model.issue.year}`, M, 318, { size: 18, semi: true, color: WHITE });
  wrap(doc, `FY${model.fiscalYear} to date, and ${quarterLabel} (${monthsLabel}${soFar})`, W - 2 * M, 12.5, false, 2).forEach((line, i) =>
    put(doc, line, M, panel - 44 + i * 17, { size: 12.5, color: GREEN_PALE }),
  );

  // Below: three headline numbers, each with an icon.
  const rows: Array<{ icon: IconKind; tint: RGB; colour: RGB; value: string; isMoney?: number; text: [string, string] }> = [
    { icon: "chart", tint: GREEN_TINT, colour: GREEN, value: formatPct(totals.utilisation), text: [`of the FY${model.fiscalYear} health budget`, "spent, year to date"] },
    { icon: "coins", tint: GREEN_TINT, colour: INK, value: naira(quarter.spent), text: [`spent by MDAs in ${quarterLabel}`, `${monthsLabel}${soFar}`] },
    { icon: "building", tint: enteredTone[1], colour: enteredTone[0], value: `${entered} of ${returns.length}`, text: ["MDAs with entries", `for ${quarterLabel}`] },
  ];
  rows.forEach((row, i) => {
    const y = panel + 34 + i * 112;
    badge(doc, row.icon, M, y + 4, 52, row.tint, row.colour === INK ? GREEN : row.colour);
    put(doc, row.value, M + 70, y + 40, { size: 40, bold: true, color: row.colour === INK ? GREEN : row.colour });
    put(doc, row.text[0], M + 70, y + 64, { size: 14, semi: true, color: BODY });
    put(doc, row.text[1], M + 70, y + 82, { size: 13, color: MUTED });
    if (i < rows.length - 1) {
      doc.setDrawColor(...LINE);
      doc.setLineWidth(1);
      doc.line(M, y + 100, W - M, y + 100);
    }
  });

  button(doc, `Open the ${quarterLabel} reports`, M, COVER_BUTTON_Y, COVER_BUTTON_W, COVER_BUTTON_H, { url: reportsUrl }, "filled", "arrow");
  // The link to the detailed tables is added once their page number is known.
}

function yearSlide({ doc, model }: Context) {
  const { totals } = model;
  const top = header(doc, `Year to date · FY${model.fiscalYear}`, `FY${model.fiscalYear} budget performance`);

  // One bar: the approved budget, with what was released and spent inside it.
  const barY = top + 10;
  const barH = 60;
  const barW = W - 2 * M;
  const clamp = (f: number | null) => Math.max(0, Math.min(1, f ?? 0));
  doc.setFillColor(...LINE);
  doc.roundedRect(M, barY, barW, barH, 10, 10, "F");
  doc.setFillColor(...GREEN_PALE);
  doc.roundedRect(M, barY, Math.max(20, barW * clamp(totals.releaseRate)), barH, 10, 10, "F");
  doc.setFillColor(...GREEN);
  doc.roundedRect(M, barY, Math.max(20, barW * clamp(totals.utilisation)), barH, 10, 10, "F");
  const spentEnd = M + barW * clamp(totals.utilisation);
  const releasedEnd = M + barW * clamp(totals.releaseRate);
  put(doc, `Spent ${formatPct(totals.utilisation)}`, spentEnd - 14, barY + 36, { size: 14, bold: true, color: WHITE, align: "right" });
  if (releasedEnd - spentEnd > 110) put(doc, `Released ${formatPct(totals.releaseRate)}`, releasedEnd - 12, barY + 36, { size: 12, semi: true, color: GREEN, align: "right" });
  put(doc, "0", M, barY + barH + 18, { size: 10, color: MUTED });
  put(doc, "Approved budget", W - M, barY + barH + 18, { size: 10, color: MUTED, align: "right" });

  const cards = [
    { label: "Approved budget", value: totals.budget, sub: "the full year", swatch: LINE, icon: "building" as IconKind, fg: BODY },
    { label: "Released", value: totals.released, sub: `${formatPct(totals.releaseRate)} of the budget`, swatch: GREEN_PALE, icon: "release" as IconKind, fg: GREEN },
    { label: "Spent", value: totals.spent, sub: `${formatPct(totals.utilisation)} of the budget`, swatch: GREEN, icon: "coins" as IconKind, fg: WHITE },
  ];
  const ch = 150;
  cards.forEach((c, i) => {
    const cy = barY + barH + 50 + i * (ch + 22);
    card(doc, M, cy, W - 2 * M, ch, CARD);
    badge(doc, c.icon, M + 24, cy + 24, 40, c.swatch, c.fg);
    put(doc, c.label, M + 78, cy + 50, { size: 16, semi: true, color: BODY });
    money(doc, c.value, M + 26, cy + 112, { size: 40 });
    put(doc, c.sub, W - M - 24, cy + 112, { size: 14, color: MUTED, align: "right" });
  });
  note(doc, `How these figures are built: ${model.basis}`);
}

function quarterSlide({ doc, model, quarterLabel, monthsLabel, soFar }: Context) {
  const { quarter, totals, returns } = model;
  const spenders = returns.filter((r) => r.expenditure > 0).sort((a, b) => b.expenditure - a.expenditure);
  const q = quarterLabel.split(" ")[0];
  const top = header(
    doc,
    `${quarterLabel} · ${monthsLabel}${soFar}`,
    `${quarterLabel} releases and spending`,
    `As entered by MDAs on the platform. ${spenders.length} of ${returns.length} MDAs have spending entries for the quarter.`,
  );

  // Two cards side by side: released and spent in the quarter.
  const gap = 14;
  const cw = (W - 2 * M - gap) / 2;
  const ch = 136;
  [
    { label: `Released in ${q}`, value: quarter.released },
    { label: `Spent in ${q}`, value: quarter.spent },
  ].forEach((b, i) => {
    const x = M + i * (cw + gap);
    card(doc, x, top, cw, ch, i ? GREEN_TINT : CARD);
    badge(doc, i ? "coins" : "release", x + 18, top + 16, 32, i ? GREEN : WHITE, i ? WHITE : GREEN);
    put(doc, b.label, x + 58, top + 37, { size: 13, semi: true, color: BODY });
    const fitted = fit(doc, naira(b.value), cw - 36, 30, true);
    put(doc, fitted.text, x + 18, top + 88, { size: fitted.size, bold: true, color: i ? GREEN : INK });
    put(doc, `${shareOfBudget(b.value, totals.budget)} of the annual budget`, x + 18, top + 114, { size: 11.5, color: MUTED });
  });

  // Below: spending by MDA, as bars.
  const ly = top + ch + 44;
  icon(doc, "chart", M, ly - 14, 16, GREEN);
  put(doc, "Spending by MDA", M + 24, ly, { size: 15, semi: true, color: BODY });
  if (!spenders.length) {
    put(doc, "No spending entered for the quarter yet.", M, ly + 34, { size: 14, color: MUTED });
    return;
  }
  const shown = spenders.slice(0, 8);
  const max = shown[0].expenditure;
  const rw = W - 2 * M;
  shown.forEach((r, i) => {
    const y = ly + 40 + i * 62;
    badge(doc, "building", M, y - 13, 18, GREEN_TINT, GREEN);
    const name = mdaName(doc, r, rw - 26, 13);
    put(doc, name.text, M + 26, y, { size: name.size, semi: true });
    const bw = Math.max(6, (rw - 110) * (r.expenditure / max));
    doc.setFillColor(...GREEN);
    doc.roundedRect(M, y + 11, bw, 20, 4, 4, "F");
    money(doc, r.expenditure, M + bw + 10, y + 26, { size: 14 });
  });
  if (spenders.length > shown.length) put(doc, `and ${spenders.length - shown.length} more`, M, ly + 40 + shown.length * 62, { size: 12, color: MUTED });
}

/** Year-to-date figures for an MDA, from the performance table. */
function ytdFor(model: ExecutiveSummaryModel, r: MdaReturn): ExecutiveSummaryMda | undefined {
  return model.mdas.find((m) => m.id === r.id);
}

function legend(doc: jsPDF, returns: MdaReturn[], x: number, y: number) {
  const items: Array<{ colour: RGB; n: number; text: string }> = [
    { colour: GREEN, n: returns.filter((r) => r.status === "both").length, text: STATUS.both.label },
    { colour: AMBER, n: returns.filter((r) => r.status === "funding_only" || r.status === "expenditure_only").length, text: "Funding or spending only" },
    { colour: RED, n: returns.filter((r) => r.status === "none").length, text: STATUS.none.label },
  ];
  let lx = x;
  items.forEach((l) => {
    dot(doc, lx + 5, y - 4.5, 5, l.colour);
    const nw = put(doc, String(l.n), lx + 16, y, { size: 14, bold: true, color: INK });
    const tw = put(doc, l.text, lx + 21 + nw, y - 1, { size: 10.5, color: BODY });
    lx += 21 + nw + tw + 18;
  });
}

/** Every MDA as a tile: its Q4 entries, spending so far this year and in the quarter. */
function submissionsSlide({ doc, model, quarterLabel, monthsLabel, soFar }: Context) {
  const { returns } = model;
  const q = quarterLabel.split(" ")[0];
  const top = header(doc, `${quarterLabel} · ${monthsLabel}${soFar}`, `MDA submissions for ${quarterLabel}`);
  legend(doc, returns, M, top + 2);

  const cols = 3;
  const gap = 9;
  const tw = (W - 2 * M - gap * (cols - 1)) / cols;
  const th = 98;
  const gridY = top + 20;
  returns.forEach((r, i) => {
    const s = STATUS[r.status];
    const ytd = ytdFor(model, r);
    const x = M + (i % cols) * (tw + gap);
    const y = gridY + Math.floor(i / cols) * (th + gap);
    card(doc, x, y, tw, th, s.tint);
    doc.setFillColor(...s.colour);
    doc.roundedRect(x, y, tw, 4, 2, 2, "F");
    doc.rect(x, y + 2, tw, 2, "F");
    wrap(doc, r.short, tw - 20, 10.5, true, 2).forEach((line, j) => put(doc, line, x + 10, y + 22 + j * 13, { size: 10.5, bold: true, color: INK }));
    // Year to date: % of budget spent, with a thin bar.
    const share = ytd?.utilisation ?? null;
    put(doc, "Spent YTD", x + 10, y + 56, { size: 8.5, color: MUTED });
    put(doc, formatPct(share), x + tw - 10, y + 56, { size: 9.5, bold: true, color: INK, align: "right" });
    doc.setFillColor(...LINE);
    doc.roundedRect(x + 10, y + 61, tw - 20, 4, 2, 2, "F");
    if (share && share > 0) {
      doc.setFillColor(...GREEN);
      doc.roundedRect(x + 10, y + 61, Math.max(4, (tw - 20) * Math.min(1, share)), 4, 2, 2, "F");
    }
    put(doc, `${q} spent`, x + 10, y + 78, { size: 8.5, color: MUTED });
    put(doc, r.expenditure > 0 ? naira(r.expenditure) : "—", x + tw - 10, y + 78, { size: 9.5, bold: true, color: INK, align: "right" });
    dot(doc, x + 13.5, y + th - 9.5, 3.2, s.colour);
    put(doc, s.label, x + 21, y + th - 6.5, { size: 8.5, semi: true, color: s.colour });
  });
  note(doc, `Spent YTD: FY${model.fiscalYear} spending as a share of the MDA's approved budget. A month counts as entered when the MDA has at least one entry dated in it.`);
}

/** One card per MDA: year to date, the quarter, its returns and its desk officers (each name a mailto link). */
function mdaCardSlides(ctx: Context) {
  const { doc, model, quarterLabel, soFar } = ctx;
  const months = model.quarter.months;
  const q = quarterLabel.split(" ")[0];
  const items = model.returns;
  if (!items.length) return;
  const perSlide = 6;
  const pages = Math.ceil(items.length / perSlide);
  const cw = W - 2 * M;
  const ch = 124;

  for (let page = 0; page < pages; page += 1) {
    doc.addPage();
    const top = header(
      doc,
      `MDA by MDA${pages > 1 ? ` · ${page + 1} of ${pages}` : ""}`,
      "MDA performance and returns",
    );
    items.slice(page * perSlide, (page + 1) * perSlide).forEach((r, i) => {
      const s = STATUS[r.status];
      const ytd = ytdFor(model, r);
      const x = M;
      const y = top - 4 + i * (ch + 10);
      card(doc, x, y, cw, ch, s.tint, s.colour);
      const hasEmail = r.contacts.length > 0;
      const name = mdaName(doc, r, cw - (hasEmail ? 140 : 40), 13);
      put(doc, name.text, x + 20, y + 25, { size: name.size, bold: true });
      if (hasEmail) button(doc, "Email", x + cw - 100, y + 10, 84, 26, { url: mailto(r, quarterLabel) }, "outline", "mail");

      // Returns for the quarter.
      dot(doc, x + 24, y + 39, 3.5, s.colour);
      const returnsLine = fit(doc, `${quarterLabel}: ${returnsText(r, months)}`, cw - (hasEmail ? 150 : 60), 10, false);
      put(doc, returnsLine.text, x + 33, y + 42.5, { size: returnsLine.size, semi: true, color: s.colour });

      // Two figure columns: year to date, and the quarter.
      const colW = (cw - 40) / 2;
      const fx = x + 20;
      const fy = y + 62;
      put(doc, `SPENT, FY${model.fiscalYear} TO DATE`, fx, fy, { size: 8, semi: true, color: MUTED, spacing: 0.5 });
      if (ytd && ytd.budget > 0) {
        const pw = put(doc, formatPct(ytd.utilisation), fx, fy + 18, { size: 14, bold: true, color: INK });
        put(doc, `${naira(ytd.spent)} of ${naira(ytd.budget)}`, fx + pw + 8, fy + 17, { size: 9.5, color: BODY });
        doc.setFillColor(...LINE);
        doc.roundedRect(fx, fy + 24, colW - 16, 4, 2, 2, "F");
        if ((ytd.utilisation ?? 0) > 0) {
          doc.setFillColor(...GREEN);
          doc.roundedRect(fx, fy + 24, Math.max(4, (colW - 16) * Math.min(1, ytd.utilisation ?? 0)), 4, 2, 2, "F");
        }
      } else {
        put(doc, ytd ? `${naira(ytd.spent)} (no approved budget)` : "—", fx, fy + 17, { size: 10, color: BODY });
      }
      const qx = fx + colW;
      put(doc, `${q} SPENDING${soFar.toUpperCase()}`, qx, fy, { size: 8, semi: true, color: MUTED, spacing: 0.5 });
      if (r.expenditure > 0) {
        const mw = money(doc, r.expenditure, qx, fy + 18, { size: 14 });
        if (r.funding > 0) put(doc, `${naira(r.funding)} released`, qx + mw + 8, fy + 17, { size: 9.5, color: BODY });
      } else {
        put(doc, `No ${q} spending entered`, qx, fy + 17, { size: 10, color: MUTED });
      }

      // Desk officers.
      const dy = y + ch - 14;
      badge(doc, "user", x + 20, dy - 10, 13, GREEN_TINT, GREEN);
      if (!hasEmail) {
        put(doc, "No desk officer on the platform yet", x + 39, dy, { size: 10, color: MUTED });
        return;
      }
      let nx = x + 39;
      const maxX = x + cw - 16;
      for (let k = 0; k < r.contacts.length; k += 1) {
        const c = r.contacts[k];
        const label = k < r.contacts.length - 1 ? `${c.name},` : c.name;
        const lw = width(doc, label, 10.5, false);
        if (nx + lw > maxX) {
          put(doc, `+${r.contacts.length - k} more`, maxX, dy, { size: 10, color: MUTED, align: "right" });
          break;
        }
        put(doc, label, nx, dy, { size: 10.5, color: INK });
        const nameW = width(doc, c.name, 10.5, false);
        doc.setDrawColor(...GREEN_PALE);
        doc.setLineWidth(0.8);
        doc.line(nx, dy + 2.5, nx + nameW, dy + 2.5);
        doc.link(nx, dy - 10, nameW, 14, { url: `mailto:${c.email}?subject=${subjectFor(r, quarterLabel)}` });
        nx += lw + 6;
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Detailed tables (the appendix the first slide links to)
// ---------------------------------------------------------------------------

function detailedTables(doc: jsPDF, model: ExecutiveSummaryModel) {
  const quarters = model.actualsLabel.replace(/–/g, "-");
  const t = model.totals;
  const margin = M;
  const headStyles = { fillColor: GREEN, textColor: 255, fontStyle: "bold" as const, fontSize: 9.5 };
  const styles = { font: FONT, fontSize: 9.5, cellPadding: { top: 5, bottom: 5, left: 6, right: 6 }, textColor: INK, lineWidth: 0 };
  const alternateRowStyles = { fillColor: CARD };
  const finalY = () => (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY;
  const tableHeader = (kicker: string, title: string) => {
    badge(doc, "table", margin, 30, 40, GREEN_TINT, GREEN);
    put(doc, kicker.toUpperCase(), margin + 52, 45, { size: 8.5, semi: true, color: GREEN_MID, spacing: 0.8 });
    put(doc, title, margin + 52, 68, { size: 18, bold: true });
    const back = "Back to start";
    const bw = put(doc, back, W - margin, 68, { size: 10.5, semi: true, color: GREEN, align: "right" });
    doc.link(W - margin - bw, 56, bw, 16, { pageNumber: 1 });
  };

  doc.addPage();
  tableHeader(`Detailed tables · FY${model.fiscalYear} · actuals ${quarters}`, "1. Budget by economic class");
  autoTable(doc, {
    startY: 92,
    margin: { left: margin, right: margin, bottom: 50 },
    head: [["Class", "Approved", `Spent ${quarters}`, "Utilisation", "Share of budget"]],
    body: [
      ...model.components.map((c) => [c.label, naira(c.budget), naira(c.spent), formatPct(c.utilisation), formatPct(t.budget > 0 ? c.budget / t.budget : null)]),
      ["Total", naira(t.budget), naira(t.spent), formatPct(t.utilisation), "100.0%"],
    ],
    headStyles,
    styles,
    alternateRowStyles,
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" } },
    didParseCell: (data) => {
      if (data.section === "head" && data.column.index > 0) data.cell.styles.halign = "right";
      if (data.section === "body" && data.row.index === model.components.length) data.cell.styles.fontStyle = "bold";
    },
  });

  const notesY = finalY() + 34;
  put(doc, "Notes on the data", margin, notesY, { size: 12, bold: true });
  setFont(doc, false);
  doc.setFontSize(10);
  doc.setTextColor(...BODY);
  doc.text(doc.splitTextToSize(model.dataNotes.map((n) => `•  ${n}`).join("\n"), W - margin * 2), margin, notesY + 20, { lineHeightFactor: 1.5 });
  put(doc, "Amounts in Naira (₦). bn = billion, m = million.", margin, H - 50, { size: 9.5, color: MUTED });

  doc.addPage();
  tableHeader(`Detailed tables · FY${model.fiscalYear} · actuals ${quarters}`, "2. Performance by MDA");
  autoTable(doc, {
    startY: 92,
    margin: { left: margin, right: margin, top: 50, bottom: 50 },
    head: [["MDA", "Approved", "Released", "Spent", "Spent %", "Released %", "Balance"]],
    body: model.mdas.map((m) => [m.name, naira(m.budget), naira(m.released), naira(m.spent), formatPct(m.utilisation), formatPct(m.releaseRate), naira(m.budget - m.spent)]),
    headStyles,
    styles: { ...styles, fontSize: 8.5, cellPadding: { top: 4, bottom: 4, left: 4, right: 4 } },
    alternateRowStyles,
    columnStyles: { 0: { cellWidth: 128 }, ...Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [i, { halign: "right" as const }])) },
    didParseCell: (data) => {
      if (data.section === "head" && data.column.index >= 1) data.cell.styles.halign = "right";
    },
  });

  doc.addPage();
  tableHeader(`Detailed tables · FY${model.fiscalYear} · actuals ${quarters}`, "3. MDA spending by economic class");
  const classLabels = model.components.map((c) => c.label);
  autoTable(doc, {
    startY: 92,
    margin: { left: margin, right: margin, top: 50, bottom: 50 },
    head: [["MDA", ...classLabels.map((l) => `${l}\nspent of approved`)]],
    body: model.mdas.map((m) => [
      m.name,
      ...classLabels.map((label) => {
        const c = m.classes.find((cls) => cls.label === label);
        if (!c || c.budget === 0) return c && c.spent > 0 ? `${naira(c.spent)} (no budget)` : "-";
        return `${formatPct(c.utilisation)}\n${naira(c.spent)} of ${naira(c.budget)}`;
      }),
    ]),
    headStyles,
    styles: { ...styles, fontSize: 8, cellPadding: { top: 4, bottom: 4, left: 4, right: 4 } },
    alternateRowStyles,
    columnStyles: { 0: { cellWidth: 130 } },
  });
}

export function renderExecutiveSummaryPdf(model: ExecutiveSummaryModel): Uint8Array {
  const doc = new jsPDF({ orientation: "portrait", unit: "pt", format: [W, H] });
  for (const [file, data, style] of [
    ["Inter-Regular.ttf", interRegular, "normal"],
    ["Inter-SemiBold.ttf", interSemiBold, "semibold"],
    ["Inter-Bold.ttf", interBold, "bold"],
  ] as const) {
    doc.addFileToVFS(file, data);
    doc.addFont(file, FONT, style);
  }
  doc.setFont(FONT, "normal");
  const { quarter } = model;
  const months = quarter.months.map((m) => MONTH_NAMES[m - 1]);
  const ctx: Context = {
    doc,
    model,
    quarterLabel: `Q${quarter.quarter} ${quarter.year}`,
    monthsLabel: months.length > 1 ? `${months[0]}–${months[months.length - 1]}` : (months[0] ?? ""),
    soFar: months.length < 3 ? " so far" : "",
  };
  const reportsUrl = `${model.appUrl}/admin/reports?fy=${quarter.year}&q=${quarter.quarter}`;

  coverSlide(ctx, reportsUrl);
  doc.addPage();
  yearSlide(ctx);
  doc.addPage();
  quarterSlide(ctx);
  doc.addPage();
  submissionsSlide(ctx);
  mdaCardSlides(ctx);
  const tablesStart = doc.getNumberOfPages() + 1;
  detailedTables(doc, model);

  // The first slide links to the detailed tables now that their page is known.
  doc.setPage(1);
  button(doc, `Detailed tables (page ${tablesStart})`, M, COVER_BUTTON_Y + COVER_BUTTON_H + 12, COVER_BUTTON_W, COVER_BUTTON_H, { pageNumber: tablesStart }, "outline", "table");

  const pageCount = doc.getNumberOfPages();
  const issue = `${MONTH_NAMES[model.issue.month - 1]} ${model.issue.year}`;
  for (let page = 2; page <= pageCount; page += 1) {
    doc.setPage(page);
    put(doc, `Kano Health Budget · performance report · ${issue}`, M, H - 24, { size: 8.5, color: MUTED });
    put(doc, `${page} / ${pageCount}`, W - M, H - 24, { size: 8.5, color: MUTED, align: "right" });
  }

  return new Uint8Array(doc.output("arraybuffer"));
}
