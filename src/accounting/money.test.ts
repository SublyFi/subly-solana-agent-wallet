import { describe, it, expect } from "vitest";
import {
  USDC_DECIMALS,
  RATE_SCALE,
  parseUsdc,
  formatUsdc,
  toRaw,
  fromDb,
  toDb,
  addRaw,
  subRaw,
  mulDivFloor,
  mulDivCeil,
  sharesToUsdcFloor,
  usdcToSharesCeil,
  isNonNegative,
  assertNonNegative,
} from "./money.js";

describe("money: parse/format USDC (display only)", () => {
  it("parses whole and fractional USDC to 6-decimal raw", () => {
    expect(parseUsdc("1")).toBe(1_000_000n);
    expect(parseUsdc("1.5")).toBe(1_500_000n);
    expect(parseUsdc("0.000001")).toBe(1n);
    expect(parseUsdc("0")).toBe(0n);
    expect(parseUsdc("1234.567890")).toBe(1_234_567_890n);
  });

  it("rejects more decimals than USDC supports (no silent rounding)", () => {
    expect(() => parseUsdc("0.0000001")).toThrow();
  });

  it("rejects non-numeric / float-y input", () => {
    expect(() => parseUsdc("1e6")).toThrow();
    expect(() => parseUsdc("abc")).toThrow();
    expect(() => parseUsdc("")).toThrow();
    expect(() => parseUsdc("1.2.3")).toThrow();
  });

  it("formats raw USDC back to a decimal string for display", () => {
    expect(formatUsdc(1_000_000n)).toBe("1.000000");
    expect(formatUsdc(1n)).toBe("0.000001");
    expect(formatUsdc(0n)).toBe("0.000000");
    expect(formatUsdc(1_234_567_890n)).toBe("1234.567890");
  });

  it("USDC_DECIMALS is 6", () => {
    expect(USDC_DECIMALS).toBe(6);
  });
});

describe("money: db round-trip uses strings, never float", () => {
  it("toDb produces a base-10 string; fromDb parses it back", () => {
    expect(toDb(12345n)).toBe("12345");
    expect(fromDb("12345")).toBe(12345n);
    expect(fromDb(toDb(0n))).toBe(0n);
  });

  it("fromDb rejects floats and junk (DB must hold integers)", () => {
    expect(() => fromDb("1.5")).toThrow();
    expect(() => fromDb("1e3")).toThrow();
    expect(() => fromDb("")).toThrow();
    expect(() => fromDb("0x10")).toThrow();
  });

  it("toRaw accepts bigint and integer number but rejects floats", () => {
    expect(toRaw(5n)).toBe(5n);
    expect(toRaw(5)).toBe(5n);
    expect(() => toRaw(5.5)).toThrow();
    expect(() => toRaw(Number.NaN)).toThrow();
  });
});

describe("money: integer arithmetic", () => {
  it("adds and subtracts raw integers", () => {
    expect(addRaw(100n, 50n)).toBe(150n);
    expect(subRaw(100n, 50n)).toBe(50n);
  });

  it("subRaw refuses to go negative (would mean spending more than held)", () => {
    expect(() => subRaw(50n, 100n)).toThrow();
  });
});

describe("money: rounding direction (06 §6.3) — increases floor, costs ceil", () => {
  it("mulDivFloor truncates", () => {
    expect(mulDivFloor(10n, 1n, 3n)).toBe(3n); // 3.33 -> 3
    expect(mulDivFloor(7n, 1n, 2n)).toBe(3n); // 3.5 -> 3
  });

  it("mulDivCeil rounds up", () => {
    expect(mulDivCeil(10n, 1n, 3n)).toBe(4n); // 3.33 -> 4
    expect(mulDivCeil(7n, 1n, 2n)).toBe(4n); // 3.5 -> 4
    expect(mulDivCeil(6n, 1n, 3n)).toBe(2n); // exact stays exact
  });

  it("mulDiv rejects zero denominator", () => {
    expect(() => mulDivFloor(1n, 1n, 0n)).toThrow();
    expect(() => mulDivCeil(1n, 1n, 0n)).toThrow();
  });

  it("sharesToUsdc (value the user receives) floors", () => {
    // shares * rate / RATE_SCALE, floored — never over-credit the user
    const rate = RATE_SCALE * 2n + 1n; // rate ~ 2.000...
    expect(sharesToUsdcFloor(1n, rate)).toBe(2n);
  });

  it("usdcToShares (shares to redeem to cover a cost) ceils", () => {
    // must redeem enough shares to cover required USDC — round up
    const rate = RATE_SCALE * 2n; // exactly 2
    expect(usdcToSharesCeil(3n, rate)).toBe(2n); // 1.5 shares -> 2
    expect(usdcToSharesCeil(4n, rate)).toBe(2n); // exact
  });
});

describe("money: non-negativity guards", () => {
  it("isNonNegative", () => {
    expect(isNonNegative(0n)).toBe(true);
    expect(isNonNegative(1n)).toBe(true);
    expect(isNonNegative(-1n)).toBe(false);
  });

  it("assertNonNegative throws on negative", () => {
    expect(() => assertNonNegative(-1n, "balance")).toThrow(/balance/);
    expect(assertNonNegative(0n, "x")).toBe(0n);
  });
});
