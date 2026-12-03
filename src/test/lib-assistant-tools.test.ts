import { describe, expect, it } from "vitest";
import {
  ASSISTANT_QUERYABLE_TABLES,
  chartInputSchema,
  createAssistantTools,
} from "@/lib/assistant/tools";
import { createFakeSupabase } from "@/test/supabase-fake";

type QueryInput = Parameters<
  NonNullable<ReturnType<typeof createAssistantTools>["queryDatabase"]["execute"]>
>[0];

const opts = { toolCallId: "t", messages: [] } as never;

function setup(respond?: NonNullable<Parameters<typeof createFakeSupabase>[0]>["respond"]) {
  const fake = createFakeSupabase({ respond });
  const tools = createAssistantTools(fake.client);
  const run = (input: Partial<QueryInput>) => {
    // Apply the tool's own zod defaults, as the AI SDK would.
    const parsed = (tools.queryDatabase.inputSchema as { parse: (v: unknown) => QueryInput }).parse(input);
    return tools.queryDatabase.execute!(parsed, opts) as unknown as Promise<Record<string, unknown>>;
  };
  return { fake, tools, run };
}

describe("assistant queryDatabase tool", () => {
  it("whitelists reporting views but not plumbing tables", () => {
    expect(ASSISTANT_QUERYABLE_TABLES).toContain("mda_budget_vs_actual");
    expect(ASSISTANT_QUERYABLE_TABLES).not.toContain("auth.users" as never);
    const { tools } = setup();
    const schema = tools.queryDatabase.inputSchema as { safeParse: (v: unknown) => { success: boolean } };
    expect(schema.safeParse({ table: "secrets" }).success).toBe(false);
    expect(schema.safeParse({ table: "mdas", limit: 500 }).success).toBe(false);
  });

  it("builds select, filters, order and range from the input", async () => {
    const rows = [{ id: 1 }, { id: 2 }];
    const { fake, run } = setup(() => ({ data: rows }));
    const result = await run({
      table: "expenditure_entries",
      select: "id,amount,mdas(name)",
      filters: [
        { column: "fiscal_year", operator: "eq", value: 2026 },
        { column: "mda_id", operator: "in", value: ["a", "b"] },
        { column: "remarks", operator: "ilike", value: "%drug%" },
      ],
      orderBy: { column: "amount", ascending: true },
      limit: 2,
      offset: 4,
    });

    const q = fake.last("expenditure_entries");
    expect(q.arg("select")).toEqual(["id,amount,mdas(name)", { count: undefined, head: false }]);
    expect(q.all("filter")).toEqual([
      ["fiscal_year", "eq", 2026],
      ["remarks", "ilike", "%drug%"],
    ]);
    expect(q.arg("in")).toEqual(["mda_id", ["a", "b"]]);
    expect(q.arg("order")).toEqual(["amount", { ascending: true }]);
    expect(q.arg("range")).toEqual([4, 5]);
    expect(result).toEqual({ table: "expenditure_entries", rowCount: 2, possiblyMore: true, rows });
  });

  it("uses defaults: select *, limit 50 from offset 0, no order", async () => {
    const { fake, run } = setup(() => ({ data: null }));
    const result = await run({ table: "mdas" });
    const q = fake.last("mdas");
    expect(q.arg("select")?.[0]).toBe("*");
    expect(q.arg("range")).toEqual([0, 49]);
    expect(q.arg("order")).toBeUndefined();
    expect(result).toMatchObject({ rowCount: 0, possiblyMore: false, rows: [] });
  });

  it("countOnly asks for an exact head count and skips the range", async () => {
    const { fake, run } = setup(() => ({ data: null, count: 17 }));
    const result = await run({ table: "funding_entries", select: "id", countOnly: true });
    const q = fake.last("funding_entries");
    expect(q.arg("select")).toEqual(["*", { count: "exact", head: true }]);
    expect(q.arg("range")).toBeUndefined();
    expect(result).toEqual({ table: "funding_entries", matchingRows: 17 });
  });

  it("countOnly reports 0 when the count is missing", async () => {
    const { run } = setup(() => ({ data: null, count: null }));
    expect(await run({ table: "mdas", countOnly: true })).toEqual({ table: "mdas", matchingRows: 0 });
  });

  it("rejects an 'in' filter whose value is not an array without querying", async () => {
    const { fake, run } = setup();
    const result = await run({
      table: "mdas",
      filters: [{ column: "id", operator: "in", value: "x" }],
    });
    expect(result).toEqual({ error: "Filter on 'id': operator 'in' requires an array value." });
    // The builder is created but never awaited/ranged.
    expect(fake.last("mdas").arg("range")).toBeUndefined();
  });

  it("returns the database error with hint/details", async () => {
    const { run } = setup(() => ({
      error: { message: "column does not exist", details: "d", hint: "h" } as never,
    }));
    expect(await run({ table: "mdas" })).toEqual({
      error: "column does not exist",
      hint: "h",
      details: "d",
    });
  });

  it("omits absent hint/details", async () => {
    const { run } = setup(() => ({ error: { message: "nope" } }));
    expect(await run({ table: "mdas" })).toEqual({ error: "nope", hint: undefined, details: undefined });
  });

  it("halves oversized results until they fit and adds a note", async () => {
    const big = "x".repeat(1_000);
    const rows = Array.from({ length: 100 }, (_, i) => ({ id: i, big }));
    const { run } = setup(() => ({ data: rows }));
    const result = await run({ table: "entry_comments", limit: 100 });
    // 100 rows ≈ 101k chars → 50 → 25 (≈25k chars fits under 40k)
    expect(result.rowCount).toBe(25);
    expect(result.note).toContain("only the first 25 rows");
    expect(JSON.stringify(result.rows).length).toBeLessThanOrEqual(40_000);
    // Truncated results report possiblyMore=false because rowCount ≠ limit; the note carries the signal.
    expect(result.possiblyMore).toBe(false);
  });
});

describe("assistant renderChart tool", () => {
  it("echoes chart metadata", async () => {
    const { tools } = setup();
    const input = chartInputSchema.parse({
      type: "bar",
      title: "Spend by MDA",
      xKey: "mda",
      series: [{ dataKey: "spent" }, { dataKey: "budget", label: "Budget" }],
      data: [
        { mda: "A", spent: 1, budget: 2 },
        { mda: "B", spent: 3, budget: null },
      ],
    });
    expect(input.valueFormat).toBe("naira");
    expect(await tools.renderChart.execute!(input, opts)).toEqual({
      rendered: true,
      type: "bar",
      points: 2,
      seriesCount: 2,
    });
  });

  it("validates chart input bounds", () => {
    const base = { type: "line", title: "t", xKey: "x", data: [{ x: "a", y: 1 }] };
    expect(chartInputSchema.safeParse({ ...base, series: [] }).success).toBe(false);
    expect(chartInputSchema.safeParse({ ...base, type: "radar", series: [{ dataKey: "y" }] }).success).toBe(false);
    expect(chartInputSchema.safeParse({ ...base, data: [], series: [{ dataKey: "y" }] }).success).toBe(false);
    expect(chartInputSchema.safeParse({ ...base, series: [{ dataKey: "y" }] }).success).toBe(true);
  });
});
