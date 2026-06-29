import { createHash } from "node:crypto";
import type {
  SublyPolicyContext,
  DecodeOutcome,
  TokenTransfer,
  ComputeBudgetSettings,
} from "./types.js";
import { deny } from "./types.js";
import { decodeMessage } from "./decode.js";
import { classifyInstruction } from "./programs.js";
import { verifyPolicyContextHash } from "./sidecar.js";

export interface ValidatePaymentResult {
  transfer: TokenTransfer;
  compute: ComputeBudgetSettings;
}

export interface ValidateOptions {
  /** Wall clock used for expiry. */
  now: Date;
  /** The network this signer is configured to operate on (e.g. "solana-mainnet"). */
  network: string;
}

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Fail-closed validation of an x402 payment message against its SublyPolicyContext
 * (03 §3.4 / §3.11.1). Returns ok only if the raw bytes decode to *exactly* the intended,
 * in-policy single USDC TransferChecked, with correct fee-payer privilege separation,
 * matching hashes, no ALT, no extra movement, within cap and compute limits, not expired.
 */
export function validatePaymentMessage(
  messageBytes: Uint8Array,
  ctx: SublyPolicyContext,
  opts: ValidateOptions,
): DecodeOutcome<ValidatePaymentResult> {
  if (ctx.actionType !== "payment") {
    return deny("action_type_unsupported", `validator handles payment, got ${ctx.actionType}`);
  }

  // Sidecar self-integrity: the expected_* values must match their bound hash.
  if (!verifyPolicyContextHash(ctx)) {
    return deny("policy_context_hash_mismatch", "policyContextHash does not match sidecar content");
  }

  // The signer only operates on its configured network.
  if (ctx.network !== opts.network) {
    return deny("network_mismatch", `sidecar network ${ctx.network} != signer ${opts.network}`);
  }

  // The bytes about to be signed must be the bytes the backend prepared.
  if (sha256Bytes(messageBytes) !== ctx.preparedMessageHash) {
    return deny("prepared_message_hash_mismatch", "message bytes do not match preparedMessageHash");
  }

  const decoded = decodeMessage(messageBytes);
  if (!decoded.ok) return decoded;
  const m = decoded.value;

  // ALT means accounts cannot be statically verified → refuse.
  if (m.hasAddressTableLookups) {
    return deny("address_table_lookup_present", "address table lookups cannot be statically verified");
  }

  if (m.recentBlockhash !== ctx.recentBlockhash) {
    return deny("blockhash_mismatch", "recentBlockhash != sidecar");
  }

  if (opts.now.getTime() > Date.parse(ctx.expiresAt)) {
    return deny("expired", `now > expiresAt (${ctx.expiresAt})`);
  }

  if (m.feePayer !== ctx.expectedFeePayer) {
    return deny("fee_payer_mismatch", `feePayer ${m.feePayer} != expected ${ctx.expectedFeePayer}`);
  }

  if (!m.signerSet.has(ctx.wallet)) {
    return deny("wallet_not_signer", `agent wallet ${ctx.wallet} is not a required signer`);
  }

  // Classify every instruction; default-deny anything unknown/disallowed.
  let transfer: TokenTransfer | undefined;
  let compute: ComputeBudgetSettings = {};
  for (const ix of m.instructions) {
    const c = classifyInstruction(ix);
    if (c.kind === "unknown_program") {
      return deny("unknown_program", `program ${c.programId} not in registry`);
    }
    if (c.kind === "disallowed") {
      return deny("disallowed_instruction", c.detail);
    }
    if (c.kind === "compute_budget") {
      compute = { ...compute, ...c.setting };
    }
    if (c.kind === "token_transfer_checked") {
      if (transfer) return deny("extra_token_transfer", "more than one token transfer");
      transfer = c.transfer;
    }
  }

  if (!transfer) return deny("missing_token_transfer", "no TransferChecked found");

  if (transfer.mint !== ctx.expectedAssetMint) {
    return deny("mint_mismatch", `mint ${transfer.mint} != ${ctx.expectedAssetMint}`);
  }
  if (transfer.source !== ctx.expectedSourceAta) {
    return deny("source_ata_mismatch", `source ${transfer.source} != ${ctx.expectedSourceAta}`);
  }
  if (transfer.destination !== ctx.expectedDestinationAta) {
    return deny("destination_ata_mismatch", `dest ${transfer.destination} != ${ctx.expectedDestinationAta}`);
  }
  if (transfer.authority !== ctx.wallet) {
    return deny("authority_mismatch", `authority ${transfer.authority} != wallet ${ctx.wallet}`);
  }

  const expectedAmount = BigInt(ctx.expectedAmountRawUsdc);
  if (transfer.amountRaw !== expectedAmount) {
    return deny("amount_mismatch", `amount ${transfer.amountRaw} != ${expectedAmount}`);
  }
  const cap = BigInt(ctx.perTxCapRawUsdc);
  if (transfer.amountRaw > cap) {
    return deny("amount_exceeds_cap", `amount ${transfer.amountRaw} > cap ${cap}`);
  }

  // Privilege separation: fee payer must not also be a token account or the authority.
  if (
    m.feePayer === transfer.source ||
    m.feePayer === transfer.destination ||
    m.feePayer === transfer.authority
  ) {
    return deny("fee_payer_holds_authority", "fee payer also holds token authority/account");
  }

  // Compute budget within declared limits.
  if (compute.unitLimit !== undefined && compute.unitLimit > ctx.computeBudgetLimits.maxUnitLimit) {
    return deny("compute_budget_exceeded", `unitLimit ${compute.unitLimit} > max`);
  }
  if (
    compute.unitPriceMicroLamports !== undefined &&
    compute.unitPriceMicroLamports > BigInt(ctx.computeBudgetLimits.maxUnitPriceMicroLamports)
  ) {
    return deny("compute_budget_exceeded", `unitPrice ${compute.unitPriceMicroLamports} > max`);
  }

  // No writable account outside {feePayer, source, destination} (blocks hidden movement).
  const allowedWritable = new Set([m.feePayer, transfer.source, transfer.destination]);
  for (const w of m.writableSet) {
    if (!allowedWritable.has(w)) {
      return deny("extra_writable_account", `unexpected writable account ${w}`);
    }
  }

  return { ok: true, value: { transfer, compute } };
}
