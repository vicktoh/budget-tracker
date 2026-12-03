import { describe, expect, it } from "vitest";
import { createRateLimiter } from "@/lib/server/rate-limit";

describe("createRateLimiter", () => {
  it("allows up to the limit within the window, per key", () => {
    let t = 1_000;
    const limiter = createRateLimiter({ limit: 2, windowMs: 10_000, now: () => t });
    expect(limiter.take("u1")).toEqual({ ok: true, retryAfterSeconds: 0 });
    t += 1_000;
    expect(limiter.take("u1").ok).toBe(true);
    t += 1_000;
    // Oldest hit at 1000 leaves the window at 11000; now 3000 -> 8s.
    expect(limiter.take("u1")).toEqual({ ok: false, retryAfterSeconds: 8 });
    expect(limiter.take("u2").ok).toBe(true);
  });

  it("slides the window and never reports less than one second", () => {
    let t = 0;
    const limiter = createRateLimiter({ limit: 1, windowMs: 1_000, now: () => t });
    limiter.take("k");
    t = 999;
    expect(limiter.take("k")).toEqual({ ok: false, retryAfterSeconds: 1 });
    t = 1_000;
    expect(limiter.take("k").ok).toBe(true);
  });

  it("does not count rejected attempts and can be reset", () => {
    let t = 0;
    const limiter = createRateLimiter({ limit: 1, windowMs: 5_000, now: () => t });
    limiter.take("k");
    t = 1_000;
    limiter.take("k");
    limiter.take("k");
    t = 5_000;
    expect(limiter.take("k").ok).toBe(true);
    limiter.reset();
    expect(limiter.take("k").ok).toBe(true);
  });

  it("defaults to Date.now", () => {
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000 });
    expect(limiter.take("k").ok).toBe(true);
    expect(limiter.take("k")).toEqual({ ok: false, retryAfterSeconds: 60 });
  });
});
