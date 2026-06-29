import { sha256Hex, canonicalJson } from "../audit/hash.js";

export interface PaymentRequirement {
  scheme: string; // "exact"
  network: string; // "solana-mainnet"
  assetMint: string; // USDC mint
  amountRaw: bigint;
  payTo: string; // seller wallet
  sellerUsdcAta: string;
  sellerRequestId: string;
  feePayer: string; // extra.feePayer (facilitator) — agent is gasless
  resource: { method: string; url: string; bodyHash: string };
}

/** One entry of an x402 v2 402 challenge `accepts[]`. */
export interface X402Accept {
  scheme: string;
  network: string;
  asset: string;
  maxAmountRequired: string; // raw integer string
  payTo: string;
  payToAta?: string;
  sellerRequestId: string;
  resource?: { method?: string; url?: string; bodyHash?: string };
  extra?: { feePayer?: string };
}

export interface X402Challenge {
  accepts: X402Accept[];
}

export class UnsupportedRequirementError extends Error {
  readonly code = "unsupported_payment_requirement";
}

/**
 * Parse a 402 challenge and select a requirement Subly can pay: Solana USDC, exact scheme,
 * with a facilitator fee payer (gasless) and an observable settlement (05 §5.3). Anything
 * else is rejected (the agent does not pay requirements it cannot verify/settle).
 */
export function parse402(challenge: X402Challenge, opts: { network: string; usdcMint: string }): PaymentRequirement {
  const candidates = (challenge.accepts ?? []).filter(
    (a) =>
      a.scheme === "exact" &&
      a.network === opts.network &&
      a.asset === opts.usdcMint &&
      !!a.extra?.feePayer &&
      !!a.payToAta &&
      !!a.sellerRequestId,
  );
  const a = candidates[0];
  if (!a) throw new UnsupportedRequirementError("no payable Solana USDC exact requirement in accepts[]");
  return {
    scheme: a.scheme,
    network: a.network,
    assetMint: a.asset,
    amountRaw: BigInt(a.maxAmountRequired),
    payTo: a.payTo,
    sellerUsdcAta: a.payToAta!,
    sellerRequestId: a.sellerRequestId,
    feePayer: a.extra!.feePayer!,
    resource: {
      method: a.resource?.method ?? "GET",
      url: a.resource?.url ?? "",
      bodyHash: a.resource?.bodyHash ?? "",
    },
  };
}

/**
 * requestBindingHash (05 §5.8): binds the signed payment to this exact request so it cannot
 * be replayed against a different request/destination/amount.
 */
export function computeRequestBindingHash(r: PaymentRequirement): string {
  return sha256Hex(
    canonicalJson({
      sellerRequestId: r.sellerRequestId,
      method: r.resource.method,
      url: r.resource.url,
      bodyHash: r.resource.bodyHash,
      amount: r.amountRaw.toString(),
      asset: r.assetMint,
      payTo: r.payTo,
      sellerUsdcAta: r.sellerUsdcAta,
    }),
  );
}
