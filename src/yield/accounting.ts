import { mulDivFloor, usdcToSharesCeil, RATE_SCALE } from "../accounting/money.js";

/**
 * Yield budget accounting (06 §6.3), all raw integer. Rounding direction:
 *  - values that increase the budget (position value, spendable yield) -> floor
 *  - costs / shares to burn (shares_to_redeem) -> ceil
 * so we never over-credit yield nor under-redeem to cover a cost.
 */

export function positionValueRawUsdc(totalSharesRaw: bigint, exchangeRateScaled: bigint): bigint {
  return mulDivFloor(totalSharesRaw, exchangeRateScaled, RATE_SCALE);
}

export function grossYieldRawUsdc(positionValueRaw: bigint, principalBasisRaw: bigint): bigint {
  const g = positionValueRaw - principalBasisRaw;
  return g > 0n ? g : 0n;
}

export interface SpendableYieldInput {
  grossYieldRaw: bigint;
  inFlightRealizeRaw: bigint;
  feeDebtRaw: bigint;
  safetyBufferRaw: bigint;
}

export function spendableYieldRawUsdc(i: SpendableYieldInput): bigint {
  const s = i.grossYieldRaw - i.inFlightRealizeRaw - i.feeDebtRaw - i.safetyBufferRaw;
  return s > 0n ? s : 0n;
}

/** Shares to redeem to cover required USDC (penalty-inclusive gross), rounded up. */
export function sharesToRedeemRaw(requiredWithdrawRawUsdc: bigint, exchangeRateScaled: bigint): bigint {
  return usdcToSharesCeil(requiredWithdrawRawUsdc, exchangeRateScaled);
}

export interface PrincipalInvariantInput {
  postPositionValueRaw: bigint; // position value AFTER this withdraw
  inFlightRealizeRaw: bigint; // other in-flight realizes on the same wallet
  currentEstimatedFeeDebtRaw: bigint; // fee debt of this operation
  feeDebtRaw: bigint; // accrued fee debt
  principalBasisRaw: bigint;
  safetyBufferRaw: bigint;
}

/**
 * Principal-protection invariant (06 §6.5): even after this realize and accounting for other
 * in-flight realizes and fee debt, the position must not drop below principal + safety buffer.
 */
export function principalProtected(i: PrincipalInvariantInput): boolean {
  const lhs = i.postPositionValueRaw - i.inFlightRealizeRaw - i.currentEstimatedFeeDebtRaw - i.feeDebtRaw;
  const rhs = i.principalBasisRaw + i.safetyBufferRaw;
  return lhs >= rhs;
}

export type LiquidityGateReason = "ok" | "insufficient_yield" | "budget_illiquid";

export interface LiquidityGateInput {
  spendableYieldRaw: bigint;
  requiredWithdrawRaw: bigint;
  estimatedFeeDebtRaw: bigint;
  instantRedeemCapacityRaw: bigint;
}

/**
 * Liquidity gate (06 §6.7): require enough spendable yield AND enough INSTANT redeem capacity
 * (no withdrawal queue). Funds that would queue are not used for payment.
 */
export function liquidityGate(i: LiquidityGateInput): LiquidityGateReason {
  if (i.spendableYieldRaw < i.requiredWithdrawRaw + i.estimatedFeeDebtRaw) return "insufficient_yield";
  if (i.instantRedeemCapacityRaw < i.requiredWithdrawRaw) return "budget_illiquid";
  return "ok";
}
