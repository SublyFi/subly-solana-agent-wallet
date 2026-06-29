import { randomUUID } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import type { Db } from "../db/client.js";
import { appendAuditTx } from "../audit/audit.js";
import { evaluateLayerB, type PolicyReasonCode } from "../policy/layerB.js";
import type { AgentWalletSigner, SignedActionIntent } from "../signer/types.js";
import { SignerRejection } from "../signer/types.js";
import type { SublyPolicyContext } from "../decoder/types.js";
import { computePolicyContextHash } from "../decoder/sidecar.js";
import { sha256Bytes } from "../decoder/validate.js";
import { buildPaymentMessageBytes, ata } from "../solana/build.js";
import { encryptPayload, decryptPayload } from "./payload-crypto.js";
import { parse402, computeRequestBindingHash } from "./x402.js";
import type { X402Seller } from "./seller.js";
import type { SolanaRpc } from "./rpc.js";
import { reconcileSettlement } from "./reconcile.js";
import type { PaymentAuditPayload } from "../policy/spend.js";

export interface Principal {
  orgId: string;
  agentId: string;
  walletPubkey: string;
  grantId: string;
  policyId: string;
  policyVersion: number;
}

export interface PayParams {
  principal: Principal;
  signer: AgentWalletSigner;
  seller: X402Seller;
  network: string;
  usdcMint: string;
  perTxCapRawUsdc: bigint;
  computeUnitLimit?: number;
  computeUnitPriceMicro?: bigint;
  ttlSeconds?: number;
}

export type PayResult =
  | { status: "settled"; intentId: string; body: string; settlementSig: string; newlySettled: boolean }
  | { status: "denied"; reason: PolicyReasonCode }
  | { status: "rejected_self_payment" }
  | { status: "signer_rejected"; code: string }
  | { status: "seller_error"; detail: string }
  | { status: "settlement_unconfirmed"; intentId: string };

export class PaymentOrchestrator {
  constructor(
    private readonly db: Db,
    private readonly rpc: SolanaRpc,
    private readonly payloadKey: Buffer,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async pay(p: PayParams): Promise<PayResult> {
    const req = parse402(await p.seller.challenge(), { network: p.network, usdcMint: p.usdcMint });
    const bindingHash = computeRequestBindingHash(req);

    // Non-custodial: never pay yourself (05 §5.13).
    if (req.payTo === p.principal.walletPubkey) return { status: "rejected_self_payment" };

    const existing = await this.findIntent(p.principal.orgId, req.sellerRequestId, bindingHash);

    let intentId: string;
    let messageBytes: Uint8Array;

    if (existing) {
      // Double-pay guard (05 §5.7): resend the SAME stored payload, never build a new tx.
      intentId = existing.intentId;
      messageBytes = decryptPayload(this.payloadKey, existing.signedPayload);
    } else {
      // Layer B (stateful) before building anything.
      const decision = await evaluateLayerB(this.db, {
        orgId: p.principal.orgId,
        walletPubkey: p.principal.walletPubkey,
        agentId: p.principal.agentId,
        grantId: p.principal.grantId,
        policyId: p.principal.policyId,
        policyVersion: p.principal.policyVersion,
        action: "payment",
        amountRaw: req.amountRaw,
        payTo: req.payTo,
        assetMint: req.assetMint,
        now: this.clock(),
      });
      if (decision.result === "deny") return { status: "denied", reason: decision.reasonCode };

      const built = await this.prepareAndSign(p, req, bindingHash);
      if ("signerRejected" in built) return { status: "signer_rejected", code: built.signerRejected };
      intentId = built.intentId;
      messageBytes = built.messageBytes;
    }

    // Submit to seller (PAYMENT-SIGNATURE). Facilitator verifies + settles.
    const sellerResult = await p.seller.payWith({ messageBytes, requestBindingHash: bindingHash });
    if (sellerResult.status !== 200) {
      await this.setStatus(intentId, "sent");
      return { status: "seller_error", detail: sellerResult.error };
    }
    await this.setStatus(intentId, "sent");

    // settle-before-deliver: confirm on-chain BEFORE trusting the body.
    const sig = sellerResult.paymentResponse.settlement_tx_signature;
    const confirmed = await reconcileSettlement(this.db, this.rpc, {
      intentId,
      orgId: p.principal.orgId,
      settlementSig: sig,
    });
    if (!confirmed.ok) return { status: "settlement_unconfirmed", intentId };

    const newlySettled = await this.markSettledOnce(p.principal.orgId, intentId, sig);
    return { status: "settled", intentId, body: sellerResult.body, settlementSig: sig, newlySettled };
  }

  private async prepareAndSign(
    p: PayParams,
    req: ReturnType<typeof parse402>,
    bindingHash: string,
  ): Promise<{ intentId: string; messageBytes: Uint8Array } | { signerRejected: string }> {
    const wallet = new PublicKey(p.principal.walletPubkey);
    const mint = new PublicKey(p.usdcMint);
    const sourceAta = ata(mint, wallet);
    const destAta = new PublicKey(req.sellerUsdcAta);
    const feePayer = new PublicKey(req.feePayer);
    const { blockhash, lastValidBlockHeight } = await this.rpc.getLatestBlockhash();

    const messageBytes = buildPaymentMessageBytes({
      feePayer, agentWallet: wallet, mint, sourceAta, destAta,
      amount: req.amountRaw, decimals: 6, blockhash,
      ...(p.computeUnitLimit !== undefined ? { computeUnitLimit: p.computeUnitLimit } : {}),
      ...(p.computeUnitPriceMicro !== undefined ? { computeUnitPriceMicro: p.computeUnitPriceMicro } : {}),
    });
    const preparedMessageHash = sha256Bytes(messageBytes);
    const intentId = `intent_${randomUUID()}`;
    const now = this.clock();
    const expiresAt = new Date(now.getTime() + (p.ttlSeconds ?? 120) * 1000).toISOString();

    const ctxBase: Omit<SublyPolicyContext, "policyContextHash"> = {
      intentId,
      actionType: "payment",
      wallet: p.principal.walletPubkey,
      network: p.network,
      policyId: p.principal.policyId,
      policyVersion: p.principal.policyVersion,
      grantId: p.principal.grantId,
      grantVersion: 1,
      preparedMessageHash,
      requestBindingHash: bindingHash,
      expectedAssetMint: p.usdcMint,
      expectedAmountRawUsdc: req.amountRaw.toString(),
      perTxCapRawUsdc: p.perTxCapRawUsdc.toString(),
      expectedSourceAta: sourceAta.toBase58(),
      expectedDestinationAta: req.sellerUsdcAta,
      expectedPayTo: req.payTo,
      expectedFeePayer: req.feePayer,
      computeBudgetLimits: { maxUnitLimit: 200_000, maxUnitPriceMicroLamports: "1000000" },
      expiresAt,
      recentBlockhash: blockhash,
      lastValidBlockHeight,
    };
    const ctx: SublyPolicyContext = { ...ctxBase, policyContextHash: computePolicyContextHash({ ...ctxBase, policyContextHash: "" }) };

    await this.createIntent(p, req, bindingHash, intentId, ctx, sourceAta.toBase58(), blockhash, lastValidBlockHeight, expiresAt);

    const intent: SignedActionIntent = {
      intentId,
      action: "payment",
      wallet: p.principal.walletPubkey,
      preparedMessageHash,
      policyContextHash: ctx.policyContextHash,
    };
    let signature: Uint8Array;
    try {
      signature = await p.signer.signIntent(intent, ctx, messageBytes);
    } catch (e) {
      if (e instanceof SignerRejection) {
        await this.setStatus(intentId, "failed");
        return { signerRejected: e.code };
      }
      throw e;
    }

    // Persist the signed payload encrypted, for safe resend (never a new tx) on retry.
    const blob = encryptPayload(this.payloadKey, packPayload(messageBytes, signature));
    await this.db.query(
      `UPDATE action_intents SET status='signed', signed_payload_encrypted=$2,
         signed_payload_expires_at=$3, tx_signature=NULL WHERE intent_id=$1`,
      [intentId, blob, expiresAt],
    );
    return { intentId, messageBytes };
  }

  private async createIntent(
    p: PayParams,
    req: ReturnType<typeof parse402>,
    bindingHash: string,
    intentId: string,
    ctx: SublyPolicyContext,
    sourceAta: string,
    blockhash: string,
    lastValidBlockHeight: number,
    expiresAt: string,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO action_intents
         (intent_id, org_id, wallet_pubkey, agent_id, grant_id, policy_id, policy_version,
          action_type, submitter, fee_payer_expected, network, prepared_message_hash,
          policy_context_hash, recent_blockhash, last_valid_block_height, status, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'payment','facilitator',$8,$9,$10,$11,$12,$13,'prepared',$14)`,
      [
        intentId, p.principal.orgId, p.principal.walletPubkey, p.principal.agentId, p.principal.grantId,
        p.principal.policyId, p.principal.policyVersion, req.feePayer, p.network,
        ctx.preparedMessageHash, ctx.policyContextHash, blockhash, lastValidBlockHeight, expiresAt,
      ],
    );
    await this.db.query(
      `INSERT INTO payment_details
         (intent_id, org_id, rail, seller_request_id, http_method, canonical_resource_url,
          request_body_hash, request_binding_hash, asset_mint, amount_raw_usdc, pay_to,
          seller_usdc_ata, source_usdc_ata, route)
       VALUES ($1,$2,'x402',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'direct')`,
      [
        intentId, p.principal.orgId, req.sellerRequestId, req.resource.method, req.resource.url,
        req.resource.bodyHash, bindingHash, req.assetMint, req.amountRaw.toString(), req.payTo,
        req.sellerUsdcAta, sourceAta,
      ],
    );
  }

  private async findIntent(
    orgId: string,
    sellerRequestId: string,
    bindingHash: string,
  ): Promise<{ intentId: string; signedPayload: Buffer; status: string } | null> {
    const rows = await this.db.query<{ intent_id: string; signed_payload_encrypted: Uint8Array | null; status: string }>(
      `SELECT ai.intent_id, ai.signed_payload_encrypted, ai.status
       FROM payment_details pd JOIN action_intents ai ON ai.intent_id = pd.intent_id
       WHERE pd.org_id=$1 AND pd.rail='x402' AND pd.seller_request_id=$2 AND pd.request_binding_hash=$3`,
      [orgId, sellerRequestId, bindingHash],
    );
    const r = rows[0];
    if (!r || !r.signed_payload_encrypted) return null;
    return { intentId: r.intent_id, signedPayload: Buffer.from(r.signed_payload_encrypted), status: r.status };
  }

  private async setStatus(intentId: string, status: string): Promise<void> {
    await this.db.query(
      `UPDATE action_intents SET status=$2 WHERE intent_id=$1 AND status NOT IN ('settled','failed','expired')`,
      [intentId, status],
    );
  }

  /** Mark settled and append the canonical payment audit event exactly once (idempotent). */
  private async markSettledOnce(orgId: string, intentId: string, sig: string): Promise<boolean> {
    return this.db.tx(async (tx) => {
      const rows = await tx.query<{ status: string; wallet_pubkey: string; agent_id: string }>(
        `SELECT status, wallet_pubkey, agent_id FROM action_intents WHERE intent_id=$1 FOR UPDATE`,
        [intentId],
      );
      const r = rows[0];
      if (!r) throw new Error(`intent ${intentId} not found`);
      if (r.status === "settled") return false; // already counted

      const pd = await tx.query<{ amount_raw_usdc: string; pay_to: string; asset_mint: string }>(
        `SELECT amount_raw_usdc::text AS amount_raw_usdc, pay_to, asset_mint FROM payment_details WHERE intent_id=$1`,
        [intentId],
      );
      const d = pd[0]!;
      await tx.query(
        `UPDATE action_intents SET status='settled', tx_signature=$2, terminal_at=now() WHERE intent_id=$1`,
        [intentId, sig],
      );
      const payload: PaymentAuditPayload = {
        wallet_pubkey: r.wallet_pubkey,
        agent_id: r.agent_id,
        intent_id: intentId,
        amount_raw_usdc: d.amount_raw_usdc,
        pay_to: d.pay_to,
        asset_mint: d.asset_mint,
      };
      await appendAuditTx(tx, { orgId, eventType: "payment", refId: intentId, payload, onChainTx: sig });
      return true;
    });
  }
}

function packPayload(messageBytes: Uint8Array, signature: Uint8Array): Uint8Array {
  // [4 bytes msg len][message][signature]
  const len = messageBytes.length;
  const out = new Uint8Array(4 + len + signature.length);
  new DataView(out.buffer).setUint32(0, len, false);
  out.set(messageBytes, 4);
  out.set(signature, 4 + len);
  return out;
}
