import { describe, it, expect } from "vitest";
import {
  positionValueRawUsdc,
  grossYieldRawUsdc,
  spendableYieldRawUsdc,
  sharesToRedeemRaw,
  principalProtected,
  liquidityGate,
} from "./accounting.js";
import { RATE_SCALE } from "../accounting/money.js";

describe("position value & gross yield (floor, never over-credit)", () => {
  it("position value floors", () => {
    // 3 shares @ rate 1.333..  -> floor
    const rate = (RATE_SCALE * 4n) / 3n; // 1.333..
    expect(positionValueRawUsdc(3n, rate)).toBe(3n); // floor(3*1.333)=3 (since rate floored too)
  });

  it("gross yield clamps at 0 (no negative yield)", () => {
    expect(grossYieldRawUsdc(100n, 120n)).toBe(0n);
    expect(grossYieldRawUsdc(150n, 120n)).toBe(30n);
  });
});

describe("spendable yield subtracts in-flight, fee debt, safety buffer; clamps at 0", () => {
  it("computes the budget", () => {
    expect(
      spendableYieldRawUsdc({ grossYieldRaw: 1000n, inFlightRealizeRaw: 100n, feeDebtRaw: 50n, safetyBufferRaw: 200n }),
    ).toBe(650n);
  });
  it("never goes negative", () => {
    expect(
      spendableYieldRawUsdc({ grossYieldRaw: 100n, inFlightRealizeRaw: 0n, feeDebtRaw: 0n, safetyBufferRaw: 200n }),
    ).toBe(0n);
  });
});

describe("shares to redeem (ceil, never under-redeem)", () => {
  it("rounds up", () => {
    const rate = RATE_SCALE * 2n; // 2 USDC per share
    expect(sharesToRedeemRaw(3n, rate)).toBe(2n); // need 1.5 shares -> 2
    expect(sharesToRedeemRaw(4n, rate)).toBe(2n);
  });
});

describe("liquidity gate", () => {
  it("ok when yield and instant capacity suffice", () => {
    expect(liquidityGate({ spendableYieldRaw: 1000n, requiredWithdrawRaw: 500n, estimatedFeeDebtRaw: 10n, instantRedeemCapacityRaw: 600n })).toBe("ok");
  });
  it("insufficient_yield when budget too small", () => {
    expect(liquidityGate({ spendableYieldRaw: 400n, requiredWithdrawRaw: 500n, estimatedFeeDebtRaw: 10n, instantRedeemCapacityRaw: 600n })).toBe("insufficient_yield");
  });
  it("budget_illiquid when instant capacity too small (would queue)", () => {
    expect(liquidityGate({ spendableYieldRaw: 1000n, requiredWithdrawRaw: 500n, estimatedFeeDebtRaw: 10n, instantRedeemCapacityRaw: 400n })).toBe("budget_illiquid");
  });
});

describe("PROPERTY: realizing within spendable yield never breaks principal", () => {
  it("holds across many randomized positions", () => {
    let rng = 123456789n;
    const next = (mod: bigint) => {
      rng = (rng * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
      return rng % mod;
    };
    for (let i = 0; i < 5000; i++) {
      const principal = next(10_000_000n);
      const buffer = next(1_000_000n);
      const feeDebt = next(100_000n);
      const yieldAmt = next(5_000_000n);
      const positionValue = principal + yieldAmt; // pv = principal + some yield
      const estFee = next(50_000n);

      const gross = grossYieldRawUsdc(positionValue, principal);
      const spendable = spendableYieldRawUsdc({ grossYieldRaw: gross, inFlightRealizeRaw: 0n, feeDebtRaw: feeDebt, safetyBufferRaw: buffer });
      if (spendable === 0n) continue;

      // Realize an amount within the budget (also covering this op's est fee).
      const required = spendable > estFee ? spendable - estFee : 0n;
      if (required === 0n) continue;

      const postPv = positionValue - required; // redeemed `required` USDC of value
      const protectedOk = principalProtected({
        postPositionValueRaw: postPv,
        inFlightRealizeRaw: 0n,
        currentEstimatedFeeDebtRaw: estFee,
        feeDebtRaw: feeDebt,
        principalBasisRaw: principal,
        safetyBufferRaw: buffer,
      });
      expect(protectedOk).toBe(true);
    }
  });

  it("rejects a realize that would dip into principal", () => {
    // Try to take more than spendable: position just above principal, redeem all yield+1
    const principal = 1_000_000n;
    const positionValue = 1_100_000n; // 100k yield
    const buffer = 50_000n;
    const required = 100_000n; // more than spendable (100k - buffer 50k = 50k)
    const postPv = positionValue - required;
    expect(
      principalProtected({ postPositionValueRaw: postPv, inFlightRealizeRaw: 0n, currentEstimatedFeeDebtRaw: 0n, feeDebtRaw: 0n, principalBasisRaw: principal, safetyBufferRaw: buffer }),
    ).toBe(false);
  });
});
