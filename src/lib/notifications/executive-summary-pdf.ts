/**
 * The PDF attached to the monthly summary: the Kano Health Budget performance
 * report. A short deck (16:9 pages) whose headings state what each page shows,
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

/** 16:9 slide in points. */
const W = 960;
const H = 540;
const M = 56;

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

/** Kicker + the page's message as its title; returns the y below the title. */
function header(doc: jsPDF, kicker: string, title: string, subtitle?: string): number {
  doc.setFillColor(...GREEN);
  doc.rect(0, 0, W, 6, "F");
  seal(doc, W - M - 46, 26, 46);
  put(doc, kicker.toUpperCase(), M, 50, { size: 10, semi: true, color: GREEN_MID, spacing: 1.1 });
  put(doc, title, M, 88, { size: 28, bold: true });
  if (!subtitle) return 112;
  put(doc, subtitle, M, 114, { size: 13.5, color: MUTED });
  return 136;
}

function note(doc: jsPDF, text: string) {
  const lines = wrap(doc, text, W - 2 * M, 9.5, false, 2);
  lines.forEach((line, i) => put(doc, line, M, H - 50 - (lines.length - 1 - i) * 12, { size: 9.5, color: MUTED }));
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

function coverSlide({ doc, model, quarterLabel, monthsLabel, soFar }: Context, reportsUrl: string) {
  const { totals, quarter, returns } = model;
  const entered = returns.filter((r) => r.status !== "none").length;
  const enteredShare = returns.length ? entered / returns.length : 1;
  const enteredTone: [RGB, RGB] = enteredShare >= 0.8 ? [GREEN, GREEN_TINT] : enteredShare >= 0.5 ? [AMBER, AMBER_TINT] : [RED, RED_TINT];
  const panel = 340;

  // Left: green panel with the seal and the title.
  doc.setFillColor(...GREEN);
  doc.rect(0, 0, panel, H, "F");
  doc.setFillColor(...GREEN_DARK);
  doc.rect(0, H - 120, panel, 120, "F");
  rings(doc, panel - 10, H - 40, 40, 260, 22, WHITE, 0.07);
  doc.setFillColor(...WHITE);
  doc.circle(44 + 52, 98, 52, "F");
  seal(doc, 44 + 52 - 38, 98 - 38 * SEAL_RATIO, 76);
  put(doc, "KANO STATE GOVERNMENT", 44, 190, { size: 10, semi: true, color: GREEN_PALE, spacing: 1.1 });
  put(doc, "Health budget", 44, 236, { size: 34, bold: true, color: WHITE });
  put(doc, "performance report", 44, 274, { size: 30, bold: true, color: WHITE });
  put(doc, `${MONTH_NAMES[model.issue.month - 1]} ${model.issue.year}`, 44, 310, { size: 17, semi: true, color: WHITE });
  wrap(doc, `FY${model.fiscalYear} to date, and ${quarterLabel} (${monthsLabel}${soFar})`, panel - 88, 11.5, false, 3).forEach((line, i) =>
    put(doc, line, 44, H - 74 + i * 16, { size: 11.5, color: GREEN_PALE }),
  );

  // Right: three headline numbers, each with an icon.
  const x = panel + 52;
  const right = W - 52;
  const rows: Array<{ icon: IconKind; tint: RGB; colour: RGB; draw: (x: number, y: number) => void; text: [string, string] }> = [
    {
      icon: "chart",
      tint: GREEN_TINT,
      colour: GREEN,
      draw: (nx, y) => put(doc, formatPct(totals.utilisation), nx, y, { size: 42, bold: true, color: GREEN }),
      text: [`of the FY${model.fiscalYear} health budget`, "spent, year to date"],
    },
    {
      icon: "coins",
      tint: GREEN_TINT,
      colour: GREEN,
      draw: (nx, y) => money(doc, quarter.spent, nx, y, { size: 42 }),
      text: [`spent by MDAs in ${quarterLabel}`, `${monthsLabel}${soFar}`],
    },
    {
      icon: "building",
      tint: enteredTone[1],
      colour: enteredTone[0],
      draw: (nx, y) => put(doc, `${entered} of ${returns.length}`, nx, y, { size: 42, bold: true, color: enteredTone[0] }),
      text: ["MDAs with entries", `for ${quarterLabel}`],
    },
  ];
  rows.forEach((row, i) => {
    const y = 120 + i * 104;
    badge(doc, row.icon, x, y - 38, 52, row.tint, row.colour);
    row.draw(x + 70, y);
    row.text.forEach((line, j) => put(doc, line, x + 300, y - 22 + j * 20, { size: 14, semi: !j, color: j ? MUTED : BODY }));
    if (i < rows.length - 1) {
      doc.setDrawColor(...LINE);
      doc.setLineWidth(1);
      doc.line(x, y + 34, right, y + 34);
    }
  });

  button(doc, `Open the ${quarterLabel} reports`, x, 432, 250, 42, { url: reportsUrl }, "filled", "arrow");
  // The link to the detailed tables is added once their page number is known.
}

function yearSlide({ doc, model }: Context) {
  const { totals } = model;
  const top = header(doc, `Year to date · FY${model.fiscalYear}`, `Budget performance, FY${model.fiscalYear} to date`);

  // One bar: the approved budget, with what was released and spent inside it.
  const barY = top + 26;
  const barH = 64;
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
  put(doc, `Spent ${formatPct(totals.utilisation)}`, spentEnd - 16, barY + 38, { size: 14, bold: true, color: WHITE, align: "right" });
  if (releasedEnd - spentEnd > 130) put(doc, `Released ${formatPct(totals.releaseRate)}`, releasedEnd - 14, barY + 38, { size: 13, semi: true, color: GREEN, align: "right" });
  put(doc, "0", M, barY + barH + 18, { size: 10, color: MUTED });
  put(doc, "Approved budget", W - M, barY + barH + 18, { size: 10, color: MUTED, align: "right" });

  const cards = [
    { label: "Approved budget", value: totals.budget, sub: "the full year", swatch: LINE, icon: "building" as IconKind, fg: BODY },
    { label: "Released", value: totals.released, sub: `${formatPct(totals.releaseRate)} of the budget`, swatch: GREEN_PALE, icon: "release" as IconKind, fg: GREEN },
    { label: "Spent", value: totals.spent, sub: `${formatPct(totals.utilisation)} of the budget`, swatch: GREEN, icon: "coins" as IconKind, fg: WHITE },
  ];
  const gap = 20;
  const cw = (W - 2 * M - 2 * gap) / 3;
  const cy = barY + barH + 44;
  cards.forEach((c, i) => {
    const cx = M + i * (cw + gap);
    card(doc, cx, cy, cw, 130, CARD);
    badge(doc, c.icon, cx + 20, cy + 18, 34, c.swatch, c.fg);
    put(doc, c.label, cx + 64, cy + 40, { size: 13, semi: true, color: BODY });
    money(doc, c.value, cx + 22, cy + 92, { size: 32 });
    put(doc, c.sub, cx + 22, cy + 115, { size: 11.5, color: MUTED });
  });
  note(doc, `How these figures are built: ${model.basis}`);
}

function quarterSlide({ doc, model, quarterLabel, monthsLabel, soFar }: Context) {
  const { quarter, totals, returns } = model;
  const spenders = returns.filter((r) => r.expenditure > 0).sort((a, b) => b.expenditure - a.expenditure);
  const top = header(
    doc,
    `${quarterLabel} · ${monthsLabel}${soFar}`,
    `${quarterLabel} releases and spending`,
    `As entered by MDAs on the platform. ${spenders.length} of ${returns.length} MDAs have spending entries for the quarter.`,
  );

  // Left: the two quarter numbers.
  const lw = 300;
  const blocks = [
    { label: `Released in ${quarterLabel.split(" ")[0]}`, value: quarter.released },
    { label: `Spent in ${quarterLabel.split(" ")[0]}`, value: quarter.spent },
  ];
  blocks.forEach((b, i) => {
    const y = top + 24 + i * 156;
    card(doc, M, y, lw, 136, i ? GREEN_TINT : CARD);
    badge(doc, i ? "coins" : "release", M + 22, y + 16, 32, i ? GREEN : WHITE, i ? WHITE : GREEN);
    put(doc, b.label, M + 64, y + 37, { size: 13, semi: true, color: BODY });
    money(doc, b.value, M + 24, y + 88, { size: 36, color: i ? GREEN : INK });
    put(doc, `${shareOfBudget(b.value, totals.budget)} of the annual budget`, M + 24, y + 112, { size: 12, color: MUTED });
  });

  // Right: who spent, as bars.
  const rx = M + lw + 48;
  const rw = W - M - rx;
  icon(doc, "chart", rx, top + 30, 16, GREEN);
  put(doc, `Spending by MDA`, rx + 24, top + 44, { size: 14, semi: true, color: BODY });
  if (!spenders.length) {
    put(doc, "No spending entered for the quarter yet.", rx, top + 80, { size: 14, color: MUTED });
    return;
  }
  const shown = spenders.slice(0, 5);
  const max = shown[0].expenditure;
  shown.forEach((r, i) => {
    const y = top + 82 + i * 58;
    badge(doc, "building", rx, y - 13, 18, GREEN_TINT, GREEN);
    const name = mdaName(doc, r, rw - 26, 12.5);
    put(doc, name.text, rx + 26, y, { size: name.size, semi: true });
    const bw = Math.max(6, (rw - 110) * (r.expenditure / max));
    doc.setFillColor(...GREEN);
    doc.roundedRect(rx, y + 10, bw, 18, 4, 4, "F");
    money(doc, r.expenditure, rx + bw + 10, y + 24, { size: 13 });
  });
  if (spenders.length > shown.length) put(doc, `and ${spenders.length - shown.length} more`, rx, top + 82 + shown.length * 58, { size: 12, color: MUTED });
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
    dot(doc, lx + 6, y - 5, 6, l.colour);
    const nw = put(doc, String(l.n), lx + 20, y, { size: 16, bold: true, color: INK });
    const tw = put(doc, l.text, lx + 26 + nw, y - 1, { size: 12, color: BODY });
    lx += 26 + nw + tw + 32;
  });
}

/** Every MDA as a tile: its Q4 entries, spending so far this year and in the quarter. */
function submissionsSlide({ doc, model, quarterLabel, monthsLabel, soFar }: Context) {
  const { returns } = model;
  const q = quarterLabel.split(" ")[0];
  const top = header(doc, `${quarterLabel} · ${monthsLabel}${soFar}`, `MDA submissions for ${quarterLabel}`);
  legend(doc, returns, M, top + 8);

  const cols = 7;
  const gap = 10;
  const tw = (W - 2 * M - gap * (cols - 1)) / cols;
  const th = 98;
  const gridY = top + 26;
  returns.forEach((r, i) => {
    const s = STATUS[r.status];
    const ytd = ytdFor(model, r);
    const x = M + (i % cols) * (tw + gap);
    const y = gridY + Math.floor(i / cols) * (th + gap);
    card(doc, x, y, tw, th, s.tint);
    doc.setFillColor(...s.colour);
    doc.roundedRect(x, y, tw, 4, 2, 2, "F");
    doc.rect(x, y + 2, tw, 2, "F");
    wrap(doc, r.short, tw - 18, 9.5, true, 2).forEach((line, j) => put(doc, line, x + 9, y + 21 + j * 12, { size: 9.5, bold: true, color: INK }));
    // Year to date: % of budget spent, with a thin bar.
    const share = ytd?.utilisation ?? null;
    put(doc, "Spent YTD", x + 9, y + 54, { size: 7.5, color: MUTED });
    put(doc, formatPct(share), x + tw - 9, y + 54, { size: 8.5, bold: true, color: INK, align: "right" });
    doc.setFillColor(...LINE);
    doc.roundedRect(x + 9, y + 59, tw - 18, 4, 2, 2, "F");
    if (share && share > 0) {
      doc.setFillColor(...GREEN);
      doc.roundedRect(x + 9, y + 59, Math.max(4, (tw - 18) * Math.min(1, share)), 4, 2, 2, "F");
    }
    put(doc, `${q} spent`, x + 9, y + 76, { size: 7.5, color: MUTED });
    put(doc, r.expenditure > 0 ? naira(r.expenditure) : "—", x + tw - 9, y + 76, { size: 8.5, bold: true, color: INK, align: "right" });
    dot(doc, x + 12, y + th - 10, 3, s.colour);
    put(doc, s.label, x + 19, y + th - 7.5, { size: 7.5, semi: true, color: s.colour });
  });
  note(doc, `Spent YTD: FY${model.fiscalYear} spending as a share of the MDA's approved budget. A month counts as entered when the MDA has at least one entry dated in it.`);
}

/** One card per MDA: year to date, the quarter, its returns and its desk officers (each name a mailto link). */
function mdaCardSlides(ctx: Context) {
  const { doc, model, quarterLabel, monthsLabel, soFar } = ctx;
  const months = model.quarter.months;
  const q = quarterLabel.split(" ")[0];
  const items = model.returns;
  if (!items.length) return;
  const perSlide = 6;
  const pages = Math.ceil(items.length / perSlide);
  const gap = 16;
  const cw = (W - 2 * M - gap) / 2;
  const ch = 120;

  for (let page = 0; page < pages; page += 1) {
    doc.addPage();
    const top = header(
      doc,
      `MDA by MDA · FY${model.fiscalYear} to date and ${quarterLabel}${pages > 1 ? ` · ${page + 1} of ${pages}` : ""}`,
      "Budget performance and returns by MDA",
    );
    items.slice(page * perSlide, (page + 1) * perSlide).forEach((r, i) => {
      const s = STATUS[r.status];
      const ytd = ytdFor(model, r);
      const x = M + (i % 2) * (cw + gap);
      const y = top + 4 + Math.floor(i / 2) * (ch + 8);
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
      put(doc, `SPENT, FY${model.fiscalYear} TO DATE`, fx, fy, { size: 7.5, semi: true, color: MUTED, spacing: 0.5 });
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
      put(doc, `${q} SPENDING · ${monthsLabel.toUpperCase()}${soFar.toUpperCase()}`, qx, fy, { size: 7.5, semi: true, color: MUTED, spacing: 0.5 });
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
    badge(doc, "table", margin, 34, 40, GREEN_TINT, GREEN);
    put(doc, kicker.toUpperCase(), margin + 52, 48, { size: 9.5, semi: true, color: GREEN_MID, spacing: 1.1 });
    put(doc, title, margin + 52, 72, { size: 19, bold: true });
    const back = "Back to the first slide";
    const bw = put(doc, back, W - margin, 52, { size: 10.5, semi: true, color: GREEN, align: "right" });
    doc.link(W - margin - bw, 40, bw, 16, { pageNumber: 1 });
  };

  doc.addPage();
  tableHeader(`Detailed tables · FY${model.fiscalYear} · actuals ${quarters}`, "1. Budget by economic class");
  autoTable(doc, {
    startY: 90,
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
    startY: 90,
    margin: { left: margin, right: margin, top: 50, bottom: 50 },
    head: [["MDA", "Approved", "Released", "Spent", "Utilisation", "Release rate", "Balance"]],
    body: model.mdas.map((m) => [m.name, naira(m.budget), naira(m.released), naira(m.spent), formatPct(m.utilisation), formatPct(m.releaseRate), naira(m.budget - m.spent)]),
    headStyles,
    styles: { ...styles, fontSize: 9, cellPadding: { top: 3.4, bottom: 3.4, left: 6, right: 6 } },
    alternateRowStyles,
    columnStyles: Object.fromEntries([1, 2, 3, 4, 5, 6].map((i) => [i, { halign: "right" as const }])),
    didParseCell: (data) => {
      if (data.section === "head" && data.column.index >= 1) data.cell.styles.halign = "right";
    },
  });

  doc.addPage();
  tableHeader(`Detailed tables · FY${model.fiscalYear} · actuals ${quarters}`, "3. MDA spending by economic class");
  const classLabels = model.components.map((c) => c.label);
  autoTable(doc, {
    startY: 90,
    margin: { left: margin, right: margin, top: 50, bottom: 50 },
    head: [["MDA", ...classLabels.map((l) => `${l}\nspent / approved`)]],
    body: model.mdas.map((m) => [
      m.name,
      ...classLabels.map((label) => {
        const c = m.classes.find((cls) => cls.label === label);
        if (!c || c.budget === 0) return c && c.spent > 0 ? `${naira(c.spent)} (no budget)` : "-";
        return `${naira(c.spent)} / ${naira(c.budget)}  ${formatPct(c.utilisation)}`;
      }),
    ]),
    headStyles,
    styles: { ...styles, fontSize: 8.5, cellPadding: { top: 3, bottom: 3, left: 6, right: 6 } },
    alternateRowStyles,
    columnStyles: { 0: { cellWidth: 250 } },
  });
}

export function renderExecutiveSummaryPdf(model: ExecutiveSummaryModel): Uint8Array {
  const doc = new jsPDF({ orientation: "landscape", unit: "pt", format: [W, H] });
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
  button(doc, `Detailed tables (page ${tablesStart})`, 340 + 52 + 266, 432, 230, 42, { pageNumber: tablesStart }, "outline", "table");

  const pageCount = doc.getNumberOfPages();
  const issue = `${MONTH_NAMES[model.issue.month - 1]} ${model.issue.year}`;
  for (let page = 2; page <= pageCount; page += 1) {
    doc.setPage(page);
    put(doc, `Kano Health Budget · performance report · ${issue}`, M, H - 24, { size: 8.5, color: MUTED });
    put(doc, `${page} / ${pageCount}`, W - M, H - 24, { size: 8.5, color: MUTED, align: "right" });
  }

  return new Uint8Array(doc.output("arraybuffer"));
}
