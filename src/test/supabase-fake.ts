/**
 * Chainable fake of the supabase-js query builder for unit tests.
 *
 * Every `from(table)` (and `rpc(fn, args)`) creates a recorded query. Each
 * chained method call is captured in `query.calls` so tests can assert the
 * filters that were applied. When the query is awaited (or a terminal
 * `single` / `maybeSingle` / `csv` is called) the response is resolved by the
 * `respond` handler, or by the queued responses registered per table.
 *
 * Not a test file itself (no `.test.` in the name), so Vitest won't run it.
 */
import { vi } from "vitest";

export type FakeResponse = {
  data?: unknown;
  error?: { message: string; code?: string; details?: string } | null;
  count?: number | null;
  status?: number;
};

export type FakeCall = { method: string; args: unknown[] };

export type FakeQuery = {
  table: string;
  /** "select" | "insert" | "update" | "upsert" | "delete" | "rpc" */
  op: string;
  calls: FakeCall[];
  /** Payload passed to insert/update/upsert, or rpc args. */
  payload?: unknown;
  /** Find the args of the first call to `method`. */
  arg: (method: string) => unknown[] | undefined;
  /** All args of every call to `method`. */
  all: (method: string) => unknown[][];
  terminal?: "single" | "maybeSingle" | "csv";
};

export type Responder = (query: FakeQuery) => FakeResponse | undefined;

const CHAIN_METHODS = [
  "select",
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "like",
  "ilike",
  "is",
  "in",
  "contains",
  "containedBy",
  "not",
  "or",
  "and",
  "filter",
  "match",
  "textSearch",
  "order",
  "limit",
  "range",
  "returns",
  "abortSignal",
  "throwOnError",
  "overrideTypes",
];

const OP_METHODS = ["insert", "update", "upsert", "delete"];

export function createFakeSupabase(options: { respond?: Responder } = {}) {
  const queries: FakeQuery[] = [];
  const queued = new Map<string, FakeResponse[]>();

  function resolve(query: FakeQuery): FakeResponse {
    const fromHandler = options.respond?.(query);
    if (fromHandler) return fromHandler;
    const key = query.op === "rpc" ? `rpc:${query.table}` : query.table;
    const list = queued.get(key);
    if (list && list.length > 0) {
      return list.length === 1 ? list[0] : list.shift()!;
    }
    return { data: query.terminal ? null : [], error: null };
  }

  function normalise(response: FakeResponse) {
    return {
      data: response.data === undefined ? null : response.data,
      error: response.error ?? null,
      count: response.count ?? null,
      status: response.status ?? (response.error ? 400 : 200),
    };
  }

  function makeQuery(table: string, op: string): FakeQuery {
    const calls: FakeCall[] = [];
    const query: FakeQuery = {
      table,
      op,
      calls,
      arg: (method) => calls.find((c) => c.method === method)?.args,
      all: (method) =>
        calls.filter((c) => c.method === method).map((c) => c.args),
    };
    queries.push(query);
    return query;
  }

  function makeBuilder(query: FakeQuery) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const builder: any = {};
    for (const method of CHAIN_METHODS) {
      builder[method] = (...args: unknown[]) => {
        query.calls.push({ method, args });
        return builder;
      };
    }
    for (const method of OP_METHODS) {
      builder[method] = (...args: unknown[]) => {
        query.calls.push({ method, args });
        query.op = method;
        query.payload = args[0];
        return builder;
      };
    }
    for (const terminal of ["single", "maybeSingle", "csv"] as const) {
      builder[terminal] = (...args: unknown[]) => {
        query.calls.push({ method: terminal, args });
        query.terminal = terminal;
        return Promise.resolve(normalise(resolve(query)));
      };
    }
    builder.then = (
      onFulfilled: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => Promise.resolve(normalise(resolve(query))).then(onFulfilled, onRejected);
    return builder;
  }

  const client = {
    from: vi.fn((table: string) => makeBuilder(makeQuery(table, "select"))),
    rpc: vi.fn((fn: string, args?: unknown) => {
      const query = makeQuery(fn, "rpc");
      query.payload = args;
      return makeBuilder(query);
    }),
    auth: {
      getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
      admin: {
        listUsers: vi.fn(async () => ({ data: { users: [] }, error: null })),
        getUserById: vi.fn(async () => ({ data: { user: null }, error: null })),
        inviteUserByEmail: vi.fn(async () => ({ data: { user: null }, error: null })),
        generateLink: vi.fn(async () => ({ data: null, error: null })),
        createUser: vi.fn(async () => ({ data: { user: null }, error: null })),
        updateUserById: vi.fn(async () => ({ data: { user: null }, error: null })),
        deleteUser: vi.fn(async () => ({ data: null, error: null })),
      },
    },
  };

  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client: client as any,
    raw: client,
    queries,
    /** Queue a response for a table (or `rpc:<fn>`). The last one sticks. */
    queue(key: string, ...responses: FakeResponse[]) {
      const list = queued.get(key) ?? [];
      list.push(...responses);
      queued.set(key, list);
    },
    /** Queries against a given table (or rpc fn), in order. */
    on(table: string) {
      return queries.filter((q) => q.table === table);
    },
    last(table?: string) {
      const list = table ? queries.filter((q) => q.table === table) : queries;
      return list[list.length - 1];
    },
  };
}

export type FakeSupabase = ReturnType<typeof createFakeSupabase>;
