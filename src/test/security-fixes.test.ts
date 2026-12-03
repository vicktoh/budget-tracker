import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { safeRedirectPath } from "@/lib/auth/safe-redirect";
import { generateTemporaryPassword } from "@/lib/admin/passwords";
import { idleTimeoutMinutes, isIdle } from "@/lib/auth/idle-timeout";
import { createRateLimiter } from "@/lib/server/rate-limit";

/** Tests for the handover security fixes (December 2026). */

describe("safeRedirectPath (open redirect after sign-in)", () => {
  it.each([
    ["/reports", "/reports"],
    ["/funding/new?x=1#a", "/funding/new?x=1#a"],
  ])("keeps the on-site path %s", (input, expected) => {
    expect(safeRedirectPath(input)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    "",
    "https://evil.example",
    "javascript:alert(1)",
    "//evil.example",
    "/\\evil.example",
    "/ok\\..\\evil",
    "/path\nwith-newline",
    "/\tx",
    "reports",
  ])("falls back for %j", (input) => {
    expect(safeRedirectPath(input as string | null | undefined)).toBe("/mda");
  });

  it("uses the given fallback", () => {
    expect(safeRedirectPath("//x", "/home")).toBe("/home");
  });
});

describe("generateTemporaryPassword", () => {
  it("has the fixed prefix, suffix and length", () => {
    const pw = generateTemporaryPassword();
    expect(pw).toMatch(/^Kano-[a-km-zA-HJ-NP-Z2-9]{10}!$/);
    expect(generateTemporaryPassword(16)).toHaveLength("Kano-".length + 16 + 1);
  });

  it("never uses look-alike characters", () => {
    const body = Array.from({ length: 200 }, () => generateTemporaryPassword(20).slice(5, -1)).join("");
    expect(body).not.toMatch(/[01lIO]/);
  });

  it("uses crypto randomness, not Math.random", () => {
    const spy = vi.spyOn(Math, "random");
    const seen = new Set(Array.from({ length: 50 }, () => generateTemporaryPassword()));
    expect(spy).not.toHaveBeenCalled();
    expect(seen.size).toBe(50);
    spy.mockRestore();
  });

  it("skips biased bytes (>= 224) from the random source", () => {
    const spy = vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(((array: Uint8Array) => {
      const bytes = array;
      bytes.fill(255);
      bytes[0] = 0; // 'a'
      bytes[1] = 230; // skipped
      bytes[2] = 1; // 'b'
      return array;
    }) as never);
    // Only two usable bytes per call, so it loops until it has five.
    expect(generateTemporaryPassword(5)).toBe("Kano-ababa!");
    spy.mockRestore();
  });
});

describe("idle timeout settings", () => {
  it("defaults to 30 minutes", () => {
    expect(idleTimeoutMinutes(undefined)).toBe(30);
    expect(idleTimeoutMinutes("")).toBe(30);
    expect(idleTimeoutMinutes("abc")).toBe(30);
    expect(idleTimeoutMinutes("-5")).toBe(30);
  });

  it("reads a configured value; 0 turns it off", () => {
    expect(idleTimeoutMinutes("15")).toBe(15);
    expect(idleTimeoutMinutes("0")).toBe(0);
    expect(isIdle(0, 10 * 3600_000, 0)).toBe(false);
  });

  it("is idle only once the full period has passed", () => {
    expect(isIdle(0, 30 * 60_000 - 1, 30)).toBe(false);
    expect(isIdle(0, 30 * 60_000, 30)).toBe(true);
  });
});

describe("createRateLimiter (staff assistant)", () => {
  it("allows up to the limit per key and reports when to retry", () => {
    let t = 1_000_000;
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, now: () => t });
    expect(limiter.take("u1").ok).toBe(true);
    t += 10_000;
    expect(limiter.take("u1").ok).toBe(true);
    const blocked = limiter.take("u1");
    expect(blocked).toEqual({ ok: false, retryAfterSeconds: 50 });
    expect(limiter.take("u2").ok).toBe(true);
    t += 50_001;
    expect(limiter.take("u1").ok).toBe(true);
    limiter.reset();
  });
});

describe("sign-out clears this device's cached data", () => {
  const clearCachedStores = vi.fn();
  const getAllOperations = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    clearCachedStores.mockReset().mockResolvedValue(undefined);
    getAllOperations.mockReset();
    vi.doMock("@/lib/offline/idb", () => ({ clearCachedStores, getAllOperations }));
  });

  afterEach(() => {
    vi.doUnmock("@/lib/offline/idb");
    vi.unstubAllGlobals();
  });

  it("deletes runtime caches but keeps the precache", async () => {
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      keys: async () => ["serwist-precache-v2-https://x/", "pages", "apis", "next-data"],
      delete: async (name: string) => {
        deleted.push(name);
        return true;
      },
    });
    const { clearLocalUserData } = await import("@/lib/auth/sign-out");
    await clearLocalUserData();
    expect(clearCachedStores).toHaveBeenCalledOnce();
    expect(deleted.sort()).toEqual(["apis", "next-data", "pages"]);
  });

  it("does not throw when storage fails or Cache Storage is missing", async () => {
    clearCachedStores.mockRejectedValue(new Error("blocked"));
    vi.stubGlobal("caches", undefined);
    const { clearLocalUserData } = await import("@/lib/auth/sign-out");
    await expect(clearLocalUserData()).resolves.toBeUndefined();
  });

  it("counts unsynced entries, and treats unreadable storage as none", async () => {
    getAllOperations.mockResolvedValueOnce([{ id: "a" }, { id: "b" }]);
    const { pendingSyncCount } = await import("@/lib/auth/sign-out");
    expect(await pendingSyncCount()).toBe(2);
    getAllOperations.mockRejectedValueOnce(new Error("no idb"));
    expect(await pendingSyncCount()).toBe(0);
  });
});

describe("public assistant guard", () => {
  const ENV = { ...process.env };
  type Call = { table: string; op: string; args: unknown[] };
  let calls: Call[];
  let results: Record<string, unknown>;

  function fakeClient() {
    return {
      from(table: string) {
        let op = "select";
        const chain: Record<string, unknown> = {};
        const record = (name: string) => (...args: unknown[]) => {
          if (["select", "insert", "update"].includes(name) && op === "select") op = name === "select" ? op : name;
          calls.push({ table, op: name, args });
          return chain;
        };
        for (const m of ["select", "insert", "update", "eq", "gte", "gt", "range", "single"]) chain[m] = record(m);
        chain.then = (resolve: (v: unknown) => void) => resolve(results[op] ?? { data: null, error: null });
        return chain;
      },
    };
  }

  beforeEach(() => {
    vi.resetModules();
    calls = [];
    results = {};
    vi.doMock("@/lib/server/auth", () => ({ createServiceClient: () => fakeClient() }));
  });

  afterEach(() => {
    process.env = { ...ENV };
    vi.doUnmock("@/lib/server/auth");
    vi.unstubAllGlobals();
  });

  const req = (headers: Record<string, string>) => new Request("https://x/api/public/chat", { headers });

  it("takes the client IP from our load balancer's X-Forwarded-For entry, not the spoofable left end", async () => {
    const { clientIp } = await import("@/lib/public/assistant-guard");
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 1.2.3.4, 35.0.0.1" }))).toBe("1.2.3.4");
    expect(clientIp(req({ "x-forwarded-for": "1.2.3.4" }))).toBe("1.2.3.4");
    expect(clientIp(req({ "x-real-ip": "9.9.9.9" }))).toBe("9.9.9.9");
    expect(clientIp(req({}))).toBe("unknown");
  });

  it("ignores cf-connecting-ip unless Cloudflare is trusted", async () => {
    const { clientIp } = await import("@/lib/public/assistant-guard");
    const r = req({ "cf-connecting-ip": "7.7.7.7", "x-forwarded-for": "1.2.3.4, 35.0.0.1" });
    expect(clientIp(r)).toBe("1.2.3.4");
    process.env.TRUST_CF_CONNECTING_IP = "1";
    expect(clientIp(r)).toBe("7.7.7.7");
  });

  it("honours a configured hop count", async () => {
    process.env.PUBLIC_ASSISTANT_XFF_HOPS = "3";
    const { clientIp } = await import("@/lib/public/assistant-guard");
    expect(clientIp(req({ "x-forwarded-for": "a, b, c, d" }))).toBe("b");
  });

  it("hashes on IP only, so changing the user agent does not reset the limit", async () => {
    const { visitorHash } = await import("@/lib/public/assistant-guard");
    const xff = "1.2.3.4, 35.0.0.1";
    const a = visitorHash(req({ "x-forwarded-for": xff, "user-agent": "A" }));
    const b = visitorHash(req({ "x-forwarded-for": xff, "user-agent": "B" }));
    const c = visitorHash(req({ "x-forwarded-for": "5.5.5.5, 35.0.0.1", "user-agent": "A" }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toContain("1.2.3.4");
  });

  it("counts this request's reserved row when checking the hourly limit", async () => {
    process.env.PUBLIC_ASSISTANT_MESSAGES_PER_HOUR = "3";
    const { checkGuards } = await import("@/lib/public/assistant-guard");
    results.select = { count: 3, data: [], error: null };
    expect((await checkGuards("v", false)).ok).toBe(false);
    expect((await checkGuards("v", true)).ok).toBe(true);
    results.select = { count: 4, data: [], error: null };
    const blocked = await checkGuards("v", true);
    expect(blocked).toMatchObject({ ok: false, status: 429, reason: "rate_limited" });
  });

  it("stops when the monthly spend cap is reached", async () => {
    process.env.PUBLIC_ASSISTANT_MONTHLY_CAP_USD = "1";
    const { checkGuards } = await import("@/lib/public/assistant-guard");
    results.select = { count: 0, data: [{ cost_usd: 0.6 }, { cost_usd: 0.5 }], error: null };
    expect(await checkGuards("v")).toMatchObject({ ok: false, status: 503, reason: "budget_exhausted" });
  });

  it("without a Turnstile secret, passes unless Turnstile is required", async () => {
    delete process.env.TURNSTILE_SECRET_KEY;
    const { verifyTurnstile } = await import("@/lib/public/assistant-guard");
    expect(await verifyTurnstile(null, req({}))).toBe(true);
    process.env.PUBLIC_ASSISTANT_REQUIRE_TURNSTILE = "1";
    expect(await verifyTurnstile(null, req({}))).toBe(false);
  });

  it("with a Turnstile secret, needs a token Cloudflare accepts", async () => {
    process.env.TURNSTILE_SECRET_KEY = "secret";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true })));
    vi.stubGlobal("fetch", fetchMock);
    const { verifyTurnstile } = await import("@/lib/public/assistant-guard");
    expect(await verifyTurnstile(null, req({}))).toBe(false);
    expect(await verifyTurnstile("tok", req({}))).toBe(true);
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ success: false })));
    expect(await verifyTurnstile("tok", req({}))).toBe(false);
  });

  it("reserves a log row before the checks and finishes it afterwards", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { reserveExchange, finishExchange } = await import("@/lib/public/assistant-guard");
    results.insert = { data: { id: 42 }, error: null };
    const id = await reserveExchange({ visitor: "v", conversationId: "c", question: "q?" });
    expect(id).toBe(42);
    const insert = calls.find((c) => c.op === "insert");
    expect(insert?.args[0]).toMatchObject({ visitor_hash: "v", status: "error", cost_usd: 0 });

    await finishExchange(42, { visitor: "v", conversationId: "c", question: "q?", answer: "a", inputTokens: 1_000_000, outputTokens: 0, status: "ok" });
    const update = calls.find((c) => c.op === "update");
    expect(update?.args[0]).toMatchObject({ status: "ok", answer: "a", cost_usd: 0.25 });
    expect(calls.some((c) => c.op === "eq" && c.args[0] === "id" && c.args[1] === 42)).toBe(true);
    vi.unstubAllEnvs();
  });

  it("does not log outside production, and falls back to a plain insert without a reservation", async () => {
    vi.stubEnv("NODE_ENV", "test");
    const { reserveExchange, finishExchange } = await import("@/lib/public/assistant-guard");
    expect(await reserveExchange({ visitor: "v", conversationId: "c", question: "q" })).toBeNull();
    await finishExchange(null, { visitor: "v", conversationId: "c", question: "q", status: "rejected" });
    expect(calls).toHaveLength(0);

    vi.stubEnv("NODE_ENV", "production");
    await finishExchange(null, { visitor: "v", conversationId: "c", question: "q", status: "rejected" });
    expect(calls.find((c) => c.op === "insert")?.args[0]).toMatchObject({ status: "rejected" });
    vi.unstubAllEnvs();
  });
});
