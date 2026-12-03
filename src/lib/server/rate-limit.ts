/**
 * Sliding-window rate limiter held in memory. Each server instance keeps
 * its own counts, so this is a best-effort brake (it stops one signed-in
 * user from running up AI costs in a loop) rather than a hard global limit.
 */
export function createRateLimiter(options: { limit: number; windowMs: number; now?: () => number }) {
  const hits = new Map<string, number[]>();
  const now = options.now ?? Date.now;

  return {
    /** Records a hit for `key` and says whether it is within the limit. */
    take(key: string): { ok: boolean; retryAfterSeconds: number } {
      const t = now();
      const windowStart = t - options.windowMs;
      const recent = (hits.get(key) ?? []).filter((ts) => ts > windowStart);
      if (recent.length >= options.limit) {
        hits.set(key, recent);
        const retryAfterMs = recent[0] + options.windowMs - t;
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) };
      }
      recent.push(t);
      hits.set(key, recent);
      return { ok: true, retryAfterSeconds: 0 };
    },
    reset() {
      hits.clear();
    },
  };
}
