import { randomUUID } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import type { Db } from "../db/client.js";
import { appendAudit } from "../audit/audit.js";
import { ata } from "../solana/build.js";
import type { KaminoAdapter, KaminoPosition, YieldRealizeStructuredIntent } from "./kamino.js";
import {
  positionValueRawUsdc,
  grossYieldRawUsdc,
  spendableYieldRawUsdc,
  principalProtected,
  liquidityGate,
} from "./accounting.js";
import type { YieldFallback } from "../policy/grants.js";

export type RealizeDeny =
  | "realize_destination_invalid"
  | "vault_mismatch"
  | "share_mint_mismatch"
  | "shares_exceed_max"
  | "principal_would_break";

export interface YieldRealizeContext {
  wallet: string;
  usdcMint: string;
  vault: string;
  shareMint: string;
}

/**
 * Structured yield_realize safety boundary (06 §6.6 / 03 §3.4). Fail-closed: the destination
 * MUST be the agent's own USDC ATA (never Subly), vault/shareMint must match, and shares must
 * not exceed the cap. (The raw klend byte decoder is the deferred M2 mainnet gate.)
 */
export function validateYieldRealize(
  intent: YieldRealizeStructuredIntent,
  ctx: YieldRealizeContext,
): { ok: true } | { ok: false; code: RealizeDeny } {
  const ownAta = ata(new PublicKey(ctx.usdcMint), new PublicKey(ctx.wallet)).toBase58();
  if (intent.destinationUsdcAta !== ownAta) return { ok: false, code: "realize_destination_invalid" };
  if (intent.vault !== ctx.vault) return { ok: false, code: "vault_mismatch" };
  if (intent.shareMint !== ctx.shareMint) return { ok: false, code: "share_mint_mismatch" };
  if (intent.sharesToRedeemRaw > intent.maxSharesToRedeemRaw) return { ok: false, code: "shares_exceed_max" };
  return { ok: true };
}

export type Route =
  | { route: "yield_realize_then_pay" }
  | { route: "direct" }
  | { route: "approval" }
  | { route: "deny"; reason: "insufficient_yield" | "budget_illiquid" };

export interface RouteInput {
  position: KaminoPosition;
  principalBasisRaw: bigint;
  safetyBufferRaw: bigint;
  feeDebtRaw: bigint;
  inFlightRealizeRaw: bigint;
  requiredWithdrawRawUsdc: bigint;
  estimatedFeeDebtRaw: bigint;
  fallback: YieldFallback;
}

/**
 * Decide payment route (04 §4.5 / 06 §6.7): pay from yield when spendable yield covers the
 * cost with instant liquidity AND principal stays protected; otherwise apply the grant's
 * fallback (allow_principal -> direct, require_approval -> approval, reject -> deny).
 */
export function decideRoute(i: RouteInput): Route {
  const pv = positionValueRawUsdc(i.position.totalSharesRaw, i.position.exchangeRateScaled);
  const gross = grossYieldRawUsdc(pv, i.principalBasisRaw);
  const spendable = spendableYieldRawUsdc({
    grossYieldRaw: gross,
    inFlightRealizeRaw: i.inFlightRealizeRaw,
    feeDebtRaw: i.feeDebtRaw,
    safetyBufferRaw: i.safetyBufferRaw,
  });

  const gate = liquidityGate({
    spendableYieldRaw: spendable,
    requiredWithdrawRaw: i.requiredWithdrawRawUsdc,
    estimatedFeeDebtRaw: i.estimatedFeeDebtRaw,
    instantRedeemCapacityRaw: i.position.instantRedeemCapacityRaw,
  });

  if (gate === "ok") {
    const postPv = pv - i.requiredWithdrawRawUsdc;
    const protectedOk = principalProtected({
      postPositionValueRaw: postPv,
      inFlightRealizeRaw: i.inFlightRealizeRaw,
      currentEstimatedFeeDebtRaw: i.estimatedFeeDebtRaw,
      feeDebtRaw: i.feeDebtRaw,
      principalBasisRaw: i.principalBasisRaw,
      safetyBufferRaw: i.safetyBufferRaw,
    });
    if (protectedOk) return { route: "yield_realize_then_pay" };
  }

  // yield cannot cover (or would break principal) -> apply fallback
  switch (i.fallback) {
    case "allow_principal":
      return { route: "direct" };
    case "require_approval":
      return { route: "approval" };
    case "reject":
      return { route: "deny", reason: gate === "budget_illiquid" ? "budget_illiquid" : "insufficient_yield" };
  }
}

export interface ExecuteRealizeResult {
  ok: boolean;
  txSig?: string;
  actualUsdcRaw?: bigint;
  code?: RealizeDeny | "submit_failed";
}

/**
 * Execute the realize step (Kamino withdraw -> agent's own ATA), Subly-submitted. Records a
 * yield_realize audit event (an internal move — NOT counted toward rolling spend, 04 §4.7)
 * and reduces the position projection. principal_basis is unchanged (only yield was taken).
 */
export async function executeYieldRealize(
  db: Db,
  adapter: KaminoAdapter,
  args: {
    orgId: string;
    wallet: string;
    usdcMint: string;
    paymentIntentId: string;
    position: KaminoPosition;
    requiredWithdrawRawUsdc: bigint;
  },
): Promise<ExecuteRealizeResult> {
  const intent = adapter.buildRealize({
    wallet: args.wallet,
    usdcMint: args.usdcMint,
    position: args.position,
    requiredWithdrawRawUsdc: args.requiredWithdrawRawUsdc,
  });

  const v = validateYieldRealize(intent, {
    wallet: args.wallet,
    usdcMint: args.usdcMint,
    vault: args.position.vault,
    shareMint: args.position.shareMint,
  });
  if (!v.ok) return { ok: false, code: v.code };

  let res: { txSig: string; actualUsdcRaw: bigint; sharesBurnedRaw: bigint };
  try {
    res = await adapter.submitRealize(args.wallet, intent);
  } catch {
    return { ok: false, code: "submit_failed" };
  }

  await appendAudit(db, {
    orgId: args.orgId,
    eventType: "yield_realize",
    refId: args.paymentIntentId,
    payload: {
      wallet_pubkey: args.wallet,
      vault: args.position.vault,
      usdc_realized_raw: res.actualUsdcRaw.toString(),
      shares_burned_raw: res.sharesBurnedRaw.toString(),
      destination_ata: intent.destinationUsdcAta,
      payment_intent_id: args.paymentIntentId,
    },
    onChainTx: res.txSig,
  });

  return { ok: true, txSig: res.txSig, actualUsdcRaw: res.actualUsdcRaw };
}

export function newRealizeIntentId(): string {
  return `realize_${randomUUID()}`;
}
