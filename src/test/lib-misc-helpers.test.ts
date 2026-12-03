import { describe, expect, it } from "vitest";
import {
  allocationRemainingAmount,
  allocationsToRpcPayload,
  emptyFundingAllocationDraft,
  emptyFundingAllocationsDraft,
  formatFundingSourceSummary,
  parseAllocationAmount,
  sumAllocationAmounts,
} from "@/lib/expenditure/funding-allocations";
import { BPR_FUNDING_SOURCE_NOTE, LEDGER_ORIGIN_BADGES, LEDGER_ORIGIN_LABELS, ledgerOrigin } from "@/lib/ledger/origin";
import { getReferenceMeta, slugify } from "@/lib/reference/types";
import { formatCompactNaira, formatInteger, formatNaira, formatPercent } from "@/lib/format";
import { bulletList, meterTiles, muted, progressBar, statTiles } from "@/lib/notifications/email-layout";
import { parseWebhook, shouldApplyStatus, verifyWebhookSignature } from "@/lib/notifications/whatsapp-webhook";
import { createHmac } from "node:crypto";

describe("funding allocations", () => {
  it("creates empty drafts", () => {
    expect(emptyFundingAllocationDraft()).toEqual({ funding_source_id: "", amount: "" });
    expect(emptyFundingAllocationsDraft()).toEqual([{ funding_source_id: "", amount: "" }]);
  });

  it("parses amounts with separators and rejects junk", () => {
    expect(parseAllocationAmount("1,234.50")).toBe(1234.5);
    expect(parseAllocationAmount(" 1 000 ")).toBe(1000);
    expect(parseAllocationAmount("")).toBeNull();
    expect(parseAllocationAmount("abc")).toBeNull();
    expect(parseAllocationAmount("-5")).toBe(-5);
  });

  it("sums allocations, ignoring unparseable rows", () => {
    expect(sumAllocationAmounts([{ amount: "100" }, { amount: "x" }, { amount: "2,000" }])).toBe(2100);
    expect(sumAllocationAmounts([])).toBe(0);
  });

  it("computes the remaining amount, or null for an invalid total", () => {
    expect(allocationRemainingAmount("5,000", [{ amount: "1000" }, { amount: "1500" }])).toBe(2500);
    expect(allocationRemainingAmount("1000", [{ amount: "1500" }])).toBe(-500);
    expect(allocationRemainingAmount("", [{ amount: "1" }])).toBeNull();
  });

  it("summarises funding source names", () => {
    expect(formatFundingSourceSummary([])).toBe("—");
    expect(formatFundingSourceSummary([{ funding_sources: null }, {}])).toBe("—");
    expect(formatFundingSourceSummary([{ funding_sources: { name: "State" } }])).toBe("State");
    expect(
      formatFundingSourceSummary([
        { funding_sources: { name: "State" } },
        { funding_sources: null },
        { funding_sources: { name: "BHCPF" } },
        { funding_sources: { name: "Donor" } },
      ]),
    ).toBe("State +2 more");
  });

  it("maps validated allocations to the RPC payload shape only", () => {
    const extra = { funding_source_id: "fs1", amount: 10, ignored: true } as never;
    expect(allocationsToRpcPayload([extra])).toEqual([{ funding_source_id: "fs1", amount: 10 }]);
  });
});

describe("ledger origin", () => {
  it("treats rows without an origin as manual", () => {
    expect(ledgerOrigin({})).toBe("manual");
    expect(ledgerOrigin({ origin: null })).toBe("manual");
    expect(ledgerOrigin({ origin: "bpr" })).toBe("bpr");
  });

  it("has a badge for every non-manual origin and a label for every origin", () => {
    expect(Object.keys(LEDGER_ORIGIN_BADGES).sort()).toEqual(["bpr", "import"]);
    expect(Object.keys(LEDGER_ORIGIN_LABELS).sort()).toEqual(["bpr", "import", "manual"]);
    expect(BPR_FUNDING_SOURCE_NOTE).toMatch(/assumed/);
  });
});

describe("reference types", () => {
  it("slugifies like the SQL helper", () => {
    expect(slugify("  Kano State Govt. — Budget Release!! ")).toBe("kano-state-govt-budget-release");
    expect(slugify("---")).toBe("");
  });

  it("returns registry metadata for a kind", () => {
    const meta = getReferenceMeta("mda");
    expect(meta).toBeTruthy();
    expect(typeof meta).toBe("object");
  });
});

describe("format", () => {
  it("returns an em dash for missing values", () => {
    for (const fn of [formatNaira, formatCompactNaira, formatPercent, formatInteger]) {
      expect(fn(null)).toBe("—");
      expect(fn(undefined)).toBe("—");
      expect(fn(Number.NaN)).toBe("—");
    }
  });

  it("formats present values", () => {
    expect(formatNaira(1234.5)).toContain("1,234.5");
    expect(formatCompactNaira(2_500_000)).toMatch(/2\.50?\s?M/);
    expect(formatPercent(0.256)).toBe("25.6%");
    expect(formatInteger(1234.6)).toBe("1,235");
  });
});

describe("email layout fragments", () => {
  it("clamps progress bars between 1% and 100%", () => {
    expect(progressBar(0)).toContain('width="1%"');
    expect(progressBar(2)).toContain('width="100%"');
    expect(progressBar(0.42, "#000")).toContain("background:#000");
  });

  it("renders stat tiles with equal widths and escaped text", () => {
    const html = statTiles([
      { label: "A&B", value: "1", sub: "x" },
      { label: "C", value: "2", sub: "<y>" },
    ]);
    expect(html.match(/width="50%"/g)).toHaveLength(2);
    expect(html).toContain("A&amp;B");
    expect(html).toContain("&lt;y&gt;");
    expect(statTiles([])).toContain("<tr></tr>");
  });

  it("renders meter tiles with a bar only when a fraction is given", () => {
    const html = meterTiles([
      { label: "Spent", value: "₦1m", sub: "of budget", fraction: 0.5, color: "#123456" },
      { label: "Count", value: "3", sub: "rows", fraction: null },
    ]);
    expect(html.match(/<table role="presentation"/g)).toHaveLength(1);
    expect(html).toContain("color:#123456");
  });

  it("renders bullet lists and muted text", () => {
    expect(bulletList(["<b>a</b>", "b"])).toContain("<li style=\"margin:0 0 4px;\"><b>a</b></li>");
    expect(muted("<x>")).toContain("&lt;x&gt;");
  });
});

describe("whatsapp webhook parsing", () => {
  it("reads STOP/START from button and interactive replies", () => {
    const out = parseWebhook({
      entry: [
        {
          changes: [
            { field: "other", value: { messages: [{ from: "1", type: "text", text: { body: "STOP" } }] } },
            {
              field: "messages",
              value: {
                messages: [
                  { from: "+234 801", type: "button", button: { text: "Stop" } },
                  { from: "234802", type: "interactive", interactive: { button_reply: { title: "start" } } },
                  { from: "234803", type: "image" },
                  { type: "text", text: { body: "STOP" } },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(out.keywords).toEqual([
      { phone: "+234801", keyword: "stop" },
      { phone: "+234802", keyword: "start" },
    ]);
  });

  it("parses statuses with errors and falls back to now for bad timestamps", () => {
    const out = parseWebhook({
      entry: [
        {
          changes: [
            {
              field: "messages",
              value: {
                statuses: [
                  { id: "m1", status: "failed", timestamp: "abc", errors: [{ code: 131026, title: "Undeliverable", error_data: { details: "no wa" } }] },
                  { id: "m2", status: "queued", timestamp: "1" },
                  { status: "sent" },
                ],
              },
            },
          ],
        },
      ],
    });
    expect(out.statuses).toHaveLength(1);
    expect(out.statuses[0]).toMatchObject({ messageId: "m1", status: "failed", error: "131026: Undeliverable: no wa" });
    expect(Number.isNaN(Date.parse(out.statuses[0].at))).toBe(false);
    expect(parseWebhook(null)).toEqual({ keywords: [], statuses: [] });
  });

  it("verifies signatures and applies statuses monotonically", () => {
    const sig = createHmac("sha256", "s").update("body").digest("hex");
    expect(verifyWebhookSignature("body", `sha256=${sig}`, "s")).toBe(true);
    expect(verifyWebhookSignature("body", "sha256=abc", "s")).toBe(false);
    expect(verifyWebhookSignature("body", null, "s")).toBe(false);
    expect(verifyWebhookSignature("body", `sha256=${sig}`, "")).toBe(false);
    expect(shouldApplyStatus("read", "delivered")).toBe(false);
    expect(shouldApplyStatus("failed", "read")).toBe(false);
    expect(shouldApplyStatus("failed", "failed")).toBe(false);
    expect(shouldApplyStatus("sent", "failed")).toBe(true);
  });
});
