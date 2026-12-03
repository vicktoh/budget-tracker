import { vi } from "vitest";

/**
 * A small in-memory stand-in for a Supabase client, for API route tests.
 * Every `from(table)...` chain records an operation and resolves to the
 * result registered for `table:action` (select | insert | update | delete).
 * Results registered as an array are consumed in order (the last one sticks).
 */

export type FakeResult = { data?: unknown; error?: { message: string } | null };

export type FakeOp = {
  table: string;
  action: "select" | "insert" | "update" | "delete";
  columns?: string;
  payload?: unknown;
  filters: Array<[string, string, unknown]>;
  single: boolean;
};

type Responder = FakeResult | ((op: FakeOp) => FakeResult);

export function createFakeSupabase() {
  const responders = new Map<string, Responder[]>();
  const ops: FakeOp[] = [];

  function resolve(op: FakeOp): FakeResult {
    const queue = responders.get(`${op.table}:${op.action}`);
    if (!queue || queue.length === 0) return { data: op.single ? null : [], error: null };
    const responder = queue.length > 1 ? queue.shift()! : queue[0];
    const result = typeof responder === "function" ? responder(op) : responder;
    return { data: result.data ?? null, error: result.error ?? null };
  }

  function from(table: string) {
    const op: FakeOp = { table, action: "select", filters: [], single: false };
    let actionSet = false;
    const setAction = (action: FakeOp["action"], payload?: unknown) => {
      if (!actionSet) {
        op.action = action;
        op.payload = payload;
        actionSet = true;
      }
    };
    const builder: Record<string, unknown> = {
      select(columns?: string) {
        if (!actionSet) op.columns = columns;
        setAction("select");
        return builder;
      },
      insert(payload: unknown) {
        setAction("insert", payload);
        return builder;
      },
      update(payload: unknown) {
        setAction("update", payload);
        return builder;
      },
      delete() {
        setAction("delete");
        return builder;
      },
      eq(column: string, value: unknown) {
        op.filters.push(["eq", column, value]);
        return builder;
      },
      in(column: string, value: unknown) {
        op.filters.push(["in", column, value]);
        return builder;
      },
      order() {
        return builder;
      },
      maybeSingle() {
        op.single = true;
        return builder;
      },
      single() {
        op.single = true;
        return builder;
      },
      then(onFulfilled: (value: FakeResult) => unknown, onRejected?: (reason: unknown) => unknown) {
        ops.push(op);
        return new Promise<FakeResult>((done) => done(resolve(op))).then(onFulfilled, onRejected);
      },
    };
    return builder;
  }

  const client = {
    from: vi.fn(from),
    rpc: vi.fn(async () => ({ data: null, error: null })),
    auth: {
      getUser: vi.fn(async () => ({ data: { user: null }, error: null })),
      admin: {
        listUsers: vi.fn(async () => ({ data: { users: [] }, error: null })),
        createUser: vi.fn(async () => ({ data: { user: null }, error: null })),
        deleteUser: vi.fn(async () => ({ data: null, error: null })),
        getUserById: vi.fn(async () => ({ data: { user: null }, error: null })),
        updateUserById: vi.fn(async () => ({ data: { user: null }, error: null })),
        generateLink: vi.fn(async () => ({ data: null, error: null })),
      },
    },
  };

  return {
    client,
    ops,
    /** Register the result(s) for `table:action`. */
    respond(table: string, action: FakeOp["action"], ...results: Responder[]) {
      responders.set(`${table}:${action}`, [...results]);
    },
    opsFor(table: string, action?: FakeOp["action"]) {
      return ops.filter((op) => op.table === table && (!action || op.action === action));
    },
  };
}

export type FakeSupabase = ReturnType<typeof createFakeSupabase>;

export function jsonRequest(url: string, body: unknown, init: RequestInit = {}) {
  return new Request(url, {
    method: "POST",
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
