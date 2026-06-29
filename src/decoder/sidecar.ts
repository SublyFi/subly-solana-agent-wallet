import { canonicalJson, sha256Hex, type Json } from "../audit/hash.js";
import type { SublyPolicyContext } from "./types.js";

/**
 * policy_context_hash = sha256(canonical(SublyPolicyContext without policyContextHash))
 * (03 §3.13). Binding this hash into the signed intent makes the sidecar tamper-evident:
 * change any expected value and the hash no longer matches.
 */
export function computePolicyContextHash(ctx: SublyPolicyContext): string {
  const { policyContextHash: _omit, ...rest } = ctx;
  return sha256Hex(canonicalJson(toJson(rest)));
}

/** True iff the context's stored policyContextHash matches its content. */
export function verifyPolicyContextHash(ctx: SublyPolicyContext): boolean {
  return ctx.policyContextHash === computePolicyContextHash(ctx);
}

function toJson(obj: Omit<SublyPolicyContext, "policyContextHash">): Json {
  // Convert to a plain Json structure (all values are string/number/nested plain object).
  return {
    intentId: obj.intentId,
    actionType: obj.actionType,
    wallet: obj.wallet,
    network: obj.network,
    policyId: obj.policyId,
    policyVersion: obj.policyVersion,
    grantId: obj.grantId,
    grantVersion: obj.grantVersion,
    preparedMessageHash: obj.preparedMessageHash,
    requestBindingHash: obj.requestBindingHash,
    expectedAssetMint: obj.expectedAssetMint,
    expectedAmountRawUsdc: obj.expectedAmountRawUsdc,
    perTxCapRawUsdc: obj.perTxCapRawUsdc,
    expectedSourceAta: obj.expectedSourceAta,
    expectedDestinationAta: obj.expectedDestinationAta,
    expectedPayTo: obj.expectedPayTo,
    expectedFeePayer: obj.expectedFeePayer,
    computeBudgetLimits: {
      maxUnitLimit: obj.computeBudgetLimits.maxUnitLimit,
      maxUnitPriceMicroLamports: obj.computeBudgetLimits.maxUnitPriceMicroLamports,
    },
    expiresAt: obj.expiresAt,
    recentBlockhash: obj.recentBlockhash,
    lastValidBlockHeight: obj.lastValidBlockHeight,
  };
}
