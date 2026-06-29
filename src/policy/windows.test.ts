import { describe, it, expect } from "vitest";
import { jstWindowStarts } from "./windows.js";

describe("jstWindowStarts (JST-anchored, no carry-over)", () => {
  it("day/week/month starts for a mid-week JST afternoon", () => {
    // 2026-06-29 is a Monday. 03:00 UTC = 12:00 JST Monday.
    const w = jstWindowStarts(new Date("2026-06-29T03:00:00.000Z"));
    expect(w.day).toBe("2026-06-29 00:00:00");
    expect(w.week).toBe("2026-06-29 00:00:00"); // Monday itself
    expect(w.month).toBe("2026-06-01 00:00:00");
  });

  it("handles a UTC evening that is already next-day JST", () => {
    // 2026-06-29 16:00 UTC = 2026-06-30 01:00 JST (Tuesday)
    const w = jstWindowStarts(new Date("2026-06-29T16:00:00.000Z"));
    expect(w.day).toBe("2026-06-30 00:00:00");
    expect(w.week).toBe("2026-06-29 00:00:00"); // Monday of that week
  });

  it("week start rolls back to Monday from a Sunday JST", () => {
    // 2026-07-05 is a Sunday. 00:00 UTC = 09:00 JST Sunday.
    const w = jstWindowStarts(new Date("2026-07-05T00:00:00.000Z"));
    expect(w.day).toBe("2026-07-05 00:00:00");
    expect(w.week).toBe("2026-06-29 00:00:00"); // previous Monday
  });
});
