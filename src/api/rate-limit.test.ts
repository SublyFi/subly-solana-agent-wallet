import { describe, it, expect } from "vitest";
import { RateLimiter } from "./rate-limit.js";

describe("RateLimiter (token bucket)", () => {
  it("allows a burst up to capacity then blocks", () => {
    const rl = new RateLimiter({ capacity: 3, refillPerSec: 1 });
    const now = new Date("2026-06-29T00:00:00Z");
    expect(rl.tryConsume("k", now)).toBe(true);
    expect(rl.tryConsume("k", now)).toBe(true);
    expect(rl.tryConsume("k", now)).toBe(true);
    expect(rl.tryConsume("k", now)).toBe(false); // bucket empty
  });

  it("refills over time", () => {
    const rl = new RateLimiter({ capacity: 2, refillPerSec: 1 });
    const t0 = new Date("2026-06-29T00:00:00Z");
    expect(rl.tryConsume("k", t0)).toBe(true);
    expect(rl.tryConsume("k", t0)).toBe(true);
    expect(rl.tryConsume("k", t0)).toBe(false);
    const t1 = new Date(t0.getTime() + 1100); // ~1.1s later -> 1 token back
    expect(rl.tryConsume("k", t1)).toBe(true);
    expect(rl.tryConsume("k", t1)).toBe(false);
  });

  it("isolates buckets per key (per token / per org)", () => {
    const rl = new RateLimiter({ capacity: 1, refillPerSec: 0 });
    const now = new Date();
    expect(rl.tryConsume("orgA", now)).toBe(true);
    expect(rl.tryConsume("orgA", now)).toBe(false);
    expect(rl.tryConsume("orgB", now)).toBe(true); // separate bucket
  });
});
