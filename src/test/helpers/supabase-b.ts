/**
 * Minimal chainable fake of the Supabase query builder for UI tests.
 *
 * `fakeClient({ mda_types: { data: [...] } })` returns an object whose
 * `from(table)` yields a builder: every method (select/eq/order/...) returns
 * the builder, and awaiting it resolves to the configured `{ data, error }`
 * for that table (default `{ data: [], error: null }`). `single()` and
 * `maybeSingle()` resolve to the first row. Calls are recorded in `calls`.
 */
export type FakeResult = { data?: unknown; error?: unknown; count?: number };

export function fakeClient(
  tables: Record<string, FakeResult | (() => FakeResult)> = {},
  extra: Record<string, unknown> = {},
) {
  const calls: Array<{ table: string; method: string; args: unknown[] }> = [];
  const resolve = (table: string) => {
    const entry = tables[table];
    const value = typeof entry === "function" ? entry() : entry;
    return { data: value?.data ?? [], error: value?.error ?? null, count: value?.count };
  };
  const from = (table: string) => {
    const builder: Record<string, unknown> = {};
    const proxy: unknown = new Proxy(builder, {
      get(_target, prop: string) {
        if (prop === "then") {
          return (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
            Promise.resolve(resolve(table)).then(ok, fail);
        }
        if (prop === "single" || prop === "maybeSingle") {
          return (...args: unknown[]) => {
            calls.push({ table, method: prop, args });
            const r = resolve(table);
            const data = Array.isArray(r.data) ? (r.data[0] ?? null) : r.data;
            return Promise.resolve({ ...r, data });
          };
        }
        return (...args: unknown[]) => {
          calls.push({ table, method: prop, args });
          return proxy;
        };
      },
    });
    return proxy;
  };
  const client = {
    from: (table: string) => {
      calls.push({ table, method: "from", args: [] });
      return from(table);
    },
    rpc: async () => ({ data: null, error: null }),
    auth: {
      getSession: async () => ({ data: { session: { access_token: "tok" } } }),
    },
    ...extra,
  };
  return { client: client as never, calls };
}
