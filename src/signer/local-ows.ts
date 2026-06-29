import nacl from "tweetnacl";
import { Keypair } from "@solana/web3.js";
import type { AgentWalletSigner, DelegationStatus, SignedActionIntent } from "./types.js";
import { SignerRejection } from "./types.js";
import type { SublyPolicyContext } from "../decoder/types.js";
import { validatePaymentMessage } from "../decoder/validate.js";

export interface LocalOwsSignerHandle extends AgentWalletSigner {
  /** Local revoke (simulates `ows key revoke`): after this, signing is refused. */
  revoke(): void;
}

export interface LocalOwsSignerOptions {
  keypair: Keypair;
  network: string;
  clock?: () => Date;
}

/**
 * First signer implementation: a local OWS-style signer (03 §3.6.1). The secret key is held
 * in a closure — there is NO getPrivateKey and the secret is never a property of the returned
 * object, so it cannot leak across the AgentWalletSigner boundary.
 *
 * Before signing it independently decodes the canonical message and matches it against the
 * SublyPolicyContext sidecar (no blind signing). Anything the decoder denies, or a revoked
 * delegation, throws SignerRejection.
 */
export function createLocalOwsSigner(opts: LocalOwsSignerOptions): LocalOwsSignerHandle {
  // Captured privately; intentionally not exposed on the returned object.
  const secretKey = opts.keypair.secretKey;
  const publicKey = opts.keypair.publicKey.toBase58();
  const network = opts.network;
  const clock = opts.clock ?? (() => new Date());
  let status: DelegationStatus = "active";

  return {
    async getPublicKey() {
      return publicKey;
    },

    async getDelegationStatus() {
      return status;
    },

    revoke() {
      status = "revoked";
    },

    async signIntent(
      intent: SignedActionIntent,
      ctx: SublyPolicyContext,
      canonicalMessage: Uint8Array,
    ): Promise<Uint8Array> {
      if (status === "revoked") {
        throw new SignerRejection("delegation_revoked", "delegation has been revoked");
      }

      // The intent and the sidecar must refer to the same operation.
      if (intent.policyContextHash !== ctx.policyContextHash) {
        throw new SignerRejection("intent_context_mismatch", "intent.policyContextHash != sidecar");
      }
      if (intent.preparedMessageHash !== ctx.preparedMessageHash) {
        throw new SignerRejection("intent_context_mismatch", "intent.preparedMessageHash != sidecar");
      }
      // We only sign for our own key.
      if (ctx.wallet !== publicKey) {
        throw new SignerRejection("wallet_mismatch", `sidecar wallet ${ctx.wallet} != signer ${publicKey}`);
      }

      if (ctx.actionType !== "payment") {
        throw new SignerRejection("action_unsupported", `action ${ctx.actionType} not yet supported`);
      }

      const result = validatePaymentMessage(canonicalMessage, ctx, { now: clock(), network });
      if (!result.ok) {
        throw new SignerRejection(result.code, result.detail);
      }

      // Policy satisfied: produce the ed25519 detached signature over the message bytes.
      return nacl.sign.detached(canonicalMessage, secretKey);
    },
  };
}
