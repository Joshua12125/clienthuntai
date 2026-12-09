/**
 * Fixed-window in-process rate limiter. Suitable for a single instance; replace
 * with a Redis-backed limiter (same interface) before running several replicas.
 */
export interface RateLimiter {
  /** Returns true when the call is allowed. */
  hit(key: string): { allowed: boolean; retryAfterSeconds: number };
}

export class MemoryRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  hit(key: string) {
    const t = this.now();
    const w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      this.windows.set(key, { start: t, count: 1 });
      this.gc(t);
      return { allowed: true, retryAfterSeconds: 0 };
    }
    w.count += 1;
    if (w.count > this.limit) {
      return { allowed: false, retryAfterSeconds: Math.ceil((w.start + this.windowMs - t) / 1000) };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private gc(t: number) {
    if (this.windows.size < 10_000) return;
    for (const [k, w] of this.windows) if (t - w.start >= this.windowMs) this.windows.delete(k);
  }
}
