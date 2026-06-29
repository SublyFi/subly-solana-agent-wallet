import type { SublyPolicyContext, DecoderDenyCode } from "../decoder/types.js";

/** Minimal signed-action intent spine (03 §3.4) needed at the signing boundary. */
export interface SignedActionIntent {
  intentId: string;
  action: SublyPolicyContext["actionType"];
  wallet: string;
  preparedMessageHash: string;
  policyContextHash: string;
}

export type DelegationStatus = "active" | "revoked";

export type SignerRejectionCode =
  | DecoderDenyCode
  | "delegation_revoked"
  | "intent_context_mismatch"
  | "wallet_mismatch"
  | "action_unsupported";

export class SignerRejection extends Error {
  readonly code: SignerRejectionCode;
  constructor(code: SignerRejectionCode, detail: string) {
    super(`SignerRejection[${code}]: ${detail}`);
    this.name = "SignerRejection";
    this.code = code;
  }
}

/**
 * AgentWalletSigner (03 §3.3). Every key backend implements this. Invariants:
 *  - no getPrivateKey: the secret never crosses this boundary.
 *  - no blind signing: signIntent decodes the message and matches it to the sidecar+intent.
 *  - policy violations are rejected before signing (independent of the backend).
 *  - revoked delegations do not sign.
 */
export interface AgentWalletSigner {
  getPublicKey(): Promise<string>;
  getDelegationStatus(): Promise<DelegationStatus>;
  signIntent(
    intent: SignedActionIntent,
    policyContext: SublyPolicyContext,
    canonicalMessage: Uint8Array,
  ): Promise<Uint8Array>;
}
