import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pdfState = vi.hoisted(() => ({
  instances: [] as Array<Record<string, ReturnType<typeof vi.fn>> & { ctorArgs: unknown[] }>,
  pageHeight: 595,
  finalY: 100,
}));

vi.mock("jspdf", () => {
  class FakePdf {
    ctorArgs: unknown[];
    internal = {
      pageSize: { getWidth: () => 842, getHeight: () => pdfState.pageHeight },
    };
    lastAutoTable?: { finalY: number };
    addPage = vi.fn();
    addImage = vi.fn();
    save = vi.fn();
    output = vi.fn(() => new Blob(["pdf"], { type: "application/pdf" }));
    setFontSize = vi.fn();
    setTextColor = vi.fn();
    setFont = vi.fn();
    setDrawColor = vi.fn();
    setFillColor = vi.fn();
    roundedRect = vi.fn();
    text = vi.fn();
    splitTextToSize = vi.fn((t: string) => [t, "second", "third"]);
    constructor(...args: unknown[]) {
      this.ctorArgs = args;
      pdfState.instances.push(this as never);
    }
  }
  return { jsPDF: FakePdf };
});

const autoTable = vi.hoisted(() =>
  vi.fn((doc: { lastAutoTable?: { finalY: number } }) => {
    doc.lastAutoTable = { finalY: pdfState.finalY };
  }),
);
vi.mock("jspdf-autotable", () => ({ default: autoTable }));

const html2canvas = vi.hoisted(() => vi.fn());
vi.mock("html2canvas-pro", () => ({ default: html2canvas }));

import { downloadCsv, toCsv } from "@/lib/reporting/export-csv";
import { exportElementToPdf, exportElementToPdfBlob } from "@/lib/reporting/export-pdf";
import { exportAuditPdf } from "@/lib/reporting/export-audit-pdf";

beforeEach(() => {
  pdfState.instances.length = 0;
  pdfState.pageHeight = 595;
  pdfState.finalY = 100;
  autoTable.mockClear();
  html2canvas.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("toCsv", () => {
  it("escapes commas, quotes and newlines and prepends a BOM", () => {
    const csv = toCsv(
      [
        { header: "Name", value: (r: { n: string; a: number }) => r.n },
        { header: "Amount, NGN", value: (r) => r.a },
      ],
      [
        { n: 'Say "hi"', a: 10 },
        { n: "line\nbreak", a: 2.5 },
        { n: "plain", a: 0 },
      ],
    );
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1).split("\r\n")).toEqual([
      'Name,"Amount, NGN"',
      '"Say ""hi""",10',
      '"line\nbreak",2.5',
      "plain,0",
    ]);
  });

  it("emits only a header for no rows", () => {
    expect(toCsv([{ header: "A", value: () => "" }], [])).toBe("﻿A");
  });
});

describe("downloadCsv", () => {
  it("creates an object URL, clicks a temporary anchor and revokes it", () => {
    const createObjectURL = vi.fn(() => "blob:x");
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    downloadCsv("out.csv", "a,b");

    expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe("out.csv");
    expect(anchor.href).toBe("blob:x");
    expect(document.body.contains(anchor)).toBe(false);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:x");
  });
});

describe("export-pdf", () => {
  function fakeCanvas(width: number, height: number) {
    return { width, height } as HTMLCanvasElement;
  }

  beforeEach(() => {
    const ctx = { fillRect: vi.fn(), drawImage: vi.fn(), fillStyle: "" };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,x");
  });

  it("splits a tall capture into A4 pages and saves", async () => {
    // content 194mm x 281mm → page height px = floor(281/194 * 1000) = 1448
    html2canvas.mockResolvedValue(fakeCanvas(1000, 3000));
    const el = document.createElement("div");
    await exportElementToPdf(el, "report.pdf");

    const opts = html2canvas.mock.calls[0][1];
    expect(opts.scale).toBe(2);
    const excluded = document.createElement("button");
    excluded.setAttribute("data-pdf-exclude", "");
    expect(opts.ignoreElements(excluded)).toBe(true);
    expect(opts.ignoreElements(document.createElement("span"))).toBe(false);

    const pdf = pdfState.instances[0];
    expect(pdf.ctorArgs[0]).toEqual({ orientation: "portrait", unit: "mm", format: "a4" });
    expect(pdf.addImage).toHaveBeenCalledTimes(3);
    expect(pdf.addPage).toHaveBeenCalledTimes(2);
    expect(pdf.save).toHaveBeenCalledWith("report.pdf");
    // Last slice is 3000 - 2*1448 = 104px tall.
    const lastHeightMm = pdf.addImage.mock.calls[2][5] as number;
    expect(lastHeightMm).toBeCloseTo((104 / 1000) * 194);
  });

  it("returns a blob for a single page", async () => {
    html2canvas.mockResolvedValue(fakeCanvas(1000, 500));
    const blob = await exportElementToPdfBlob(document.createElement("div"));
    expect(blob).toBeInstanceOf(Blob);
    const pdf = pdfState.instances[0];
    expect(pdf.addPage).not.toHaveBeenCalled();
    expect(pdf.output).toHaveBeenCalledWith("blob");
  });

  it("throws when a 2d context is unavailable", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    html2canvas.mockResolvedValue(fakeCanvas(100, 100));
    await expect(exportElementToPdf(document.createElement("div"), "x.pdf")).rejects.toThrow(
      "Could not create export canvas context.",
    );
  });
});

describe("exportAuditPdf", () => {
  it("renders summary cards, one table per section, right-aligned amounts", async () => {
    await exportAuditPdf(
      [
        { title: "Expenditure register", columns: ["Ref", "Amount"], rows: [["V1", 10]], rightAlign: [1] },
        { title: "Funding register", columns: ["Ref"], rows: [] },
      ],
      "audit.pdf",
      {
        title: "Audit",
        period: "FY 2026",
        summary: [1, 2, 3, 4, 5].map((i) => ({ label: `l${i}`, value: `v${i}`, helper: `h${i}` })),
      },
    );
    const doc = pdfState.instances[0];
    expect(doc.ctorArgs[0]).toEqual({ orientation: "landscape", unit: "pt", format: "a4" });
    // Only four summary cards are drawn.
    expect(doc.roundedRect).toHaveBeenCalledTimes(4);
    expect(doc.text).toHaveBeenCalledWith("L1", expect.any(Number), 90);
    expect(doc.text).not.toHaveBeenCalledWith("L5", expect.anything(), expect.anything());
    // helper text truncated to 2 lines
    expect(doc.text).toHaveBeenCalledWith(["h1", "second"], expect.any(Number), 121);

    expect(autoTable).toHaveBeenCalledTimes(2);
    const first = (autoTable.mock.calls as unknown as Array<[unknown, Record<string, unknown>]>)[0][1];
    expect(first.head).toEqual([["Ref", "Amount"]]);
    expect(first.startY).toBe(158 + 8);
    expect(first.columnStyles).toEqual({ 1: { halign: "right" } });
    const second = (autoTable.mock.calls as unknown as Array<[unknown, Record<string, unknown>]>)[1][1];
    expect(second.startY).toBe(100 + 28 + 8);
    expect(second.columnStyles).toEqual({});
    expect(doc.save).toHaveBeenCalledWith("audit.pdf");
  });

  it("starts at the default offset without a summary and adds pages for long tables", async () => {
    pdfState.finalY = 560; // pushes past pageHeight - 60
    await exportAuditPdf(
      [
        { title: "A", columns: ["x"], rows: [["1"]] },
        { title: "B", columns: ["x"], rows: [["2"]] },
      ],
      "a.pdf",
      { title: "T", period: "P" },
    );
    const doc = pdfState.instances[0];
    expect(doc.roundedRect).not.toHaveBeenCalled();
    expect((autoTable.mock.calls as unknown as Array<[unknown, Record<string, unknown>]>)[0][1].startY).toBe(88);
    expect(doc.addPage).toHaveBeenCalledTimes(2);
    expect((autoTable.mock.calls as unknown as Array<[unknown, Record<string, unknown>]>)[1][1].startY).toBe(68);
  });
});
