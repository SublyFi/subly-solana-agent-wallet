/**
 * Token-bucket rate limiter (10 §10.10): per data-plane token / per org. Defense-in-depth
 * alongside velocity policy (04). In-memory; production can back it with a shared store.
 */
export interface RateLimitConfig {
  capacity: number; // max burst
  refillPerSec: number; // sustained rate
}

interface Bucket {
  tokens: number;
  lastMs: number;
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly cfg: RateLimitConfig) {}

  /** Try to consume one token for `key`. Returns true if allowed. */
  tryConsume(key: string, now: Date = new Date()): boolean {
    const nowMs = now.getTime();
    const b = this.buckets.get(key) ?? { tokens: this.cfg.capacity, lastMs: nowMs };
    // refill
    const elapsedSec = Math.max(0, (nowMs - b.lastMs) / 1000);
    b.tokens = Math.min(this.cfg.capacity, b.tokens + elapsedSec * this.cfg.refillPerSec);
    b.lastMs = nowMs;
    if (b.tokens >= 1) {
      b.tokens -= 1;
      this.buckets.set(key, b);
      return true;
    }
    this.buckets.set(key, b);
    return false;
  }
}

export class RateLimitedError extends Error {
  readonly code = "rate_limited";
  constructor(key: string) {
    super(`rate limited: ${key}`);
    this.name = "RateLimitedError";
  }
}
