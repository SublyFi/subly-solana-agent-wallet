/**
 * Types for the subly-solana-intent-decoder (03 §3.11.1).
 *
 * The decoder takes raw Solana *message* bytes (what OWS passes as raw_hex) plus a
 * SublyPolicyContext sidecar (03 §3.13) and decides, fail-closed, whether the bytes are
 * exactly the intended, in-policy operation. Anything it cannot positively verify is denied.
 */

export interface DecodedInstruction {
  programId: string; // base58
  accounts: string[]; // resolved account pubkeys, base58, in instruction order
  data: Uint8Array;
}

export interface DecodedMessage {
  version: "legacy" | 0;
  feePayer: string; // base58, always accountKeys[0]
  recentBlockhash: string;
  accountKeys: string[]; // resolved static account keys (base58)
  hasAddressTableLookups: boolean;
  numRequiredSignatures: number;
  signerSet: Set<string>;
  writableSet: Set<string>;
  instructions: DecodedInstruction[];
}

/** A single SPL-Token TransferChecked extracted from the message. */
export interface TokenTransfer {
  source: string;
  mint: string;
  destination: string;
  authority: string;
  amountRaw: bigint;
  decimals: number;
}

export interface ComputeBudgetSettings {
  unitLimit?: number;
  unitPriceMicroLamports?: bigint;
}

/**
 * SublyPolicyContext sidecar (03 §3.13). canonical JSON of this object (minus
 * policyContextHash) hashes to policyContextHash, which is bound into the signed intent.
 */
export interface SublyPolicyContext {
  intentId: string;
  actionType: "payment" | "yield_realize" | "deposit" | "withdraw" | "swap";
  wallet: string; // agent wallet pubkey
  network: string; // e.g. "solana-mainnet"
  policyId: string;
  policyVersion: number;
  grantId: string;
  grantVersion: number;
  preparedMessageHash: string;
  policyContextHash: string;
  requestBindingHash: string;
  expectedAssetMint: string;
  expectedAmountRawUsdc: string; // raw integer as string
  perTxCapRawUsdc: string; // raw integer as string (policy_config Layer A cap)
  expectedSourceAta: string;
  expectedDestinationAta: string;
  expectedPayTo: string;
  expectedFeePayer: string;
  computeBudgetLimits: { maxUnitLimit: number; maxUnitPriceMicroLamports: string };
  expiresAt: string; // ISO 8601
  recentBlockhash: string;
  lastValidBlockHeight: number;
}

export type DecoderDenyCode =
  | "decode_failed"
  | "unsupported_message_version"
  | "address_table_lookup_present"
  | "network_mismatch"
  | "fee_payer_mismatch"
  | "fee_payer_holds_authority"
  | "blockhash_mismatch"
  | "expired"
  | "wallet_not_signer"
  | "unknown_program"
  | "disallowed_instruction"
  | "missing_token_transfer"
  | "extra_token_transfer"
  | "mint_mismatch"
  | "source_ata_mismatch"
  | "destination_ata_mismatch"
  | "authority_mismatch"
  | "amount_mismatch"
  | "amount_exceeds_cap"
  | "compute_budget_exceeded"
  | "prepared_message_hash_mismatch"
  | "policy_context_hash_mismatch"
  | "extra_writable_account"
  | "action_type_unsupported";

export type DecodeOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; code: DecoderDenyCode; detail: string };

export function deny(code: DecoderDenyCode, detail: string): { ok: false; code: DecoderDenyCode; detail: string } {
  return { ok: false, code, detail };
}
