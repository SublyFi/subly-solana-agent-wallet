import { FakeChain } from "./rpc.js";
import { decodeMessage } from "../decoder/decode.js";
import { classifyInstruction } from "../decoder/programs.js";
import type { X402Challenge } from "./x402.js";

export interface PaymentResponse {
  settlement_tx_signature: string;
  seller_request_id: string;
  request_binding_hash: string;
}

export interface SellerDelivery {
  status: 200;
  body: string;
  paymentResponse: PaymentResponse;
}

export interface SellerVerifyFailure {
  status: 402 | 400;
  error: string;
}

export type SellerRetryResult = SellerDelivery | SellerVerifyFailure;

export interface X402Seller {
  /** Initial request → 402 challenge. */
  challenge(): Promise<X402Challenge>;
  /** Retry carrying the partially-signed payment (PAYMENT-SIGNATURE). */
  payWith(input: { messageBytes: Uint8Array; requestBindingHash: string }): Promise<SellerRetryResult>;
}

export interface FakeSellerConfig {
  network: string;
  assetMint: string;
  amountRaw: bigint;
  payTo: string;
  sellerUsdcAta: string;
  sellerRequestId: string;
  facilitatorFeePayer: string;
  resource: { method: string; url: string; bodyHash: string };
  body: string;
}

/**
 * A controlled x402 seller for tests (05 §5.5 "controlled seller"): it verifies the payment
 * matches its requirement, settles via the (facilitator's) chain, and only then delivers the
 * protected body — settle-before-deliver. It de-dupes by request binding so a resend of the
 * same payment never settles twice.
 */
export class FakeControlledSeller implements X402Seller {
  private served = new Map<string, SellerDelivery>();

  constructor(
    private readonly chain: FakeChain,
    private readonly cfg: FakeSellerConfig,
  ) {}

  async challenge(): Promise<X402Challenge> {
    return {
      accepts: [
        {
          scheme: "exact",
          network: this.cfg.network,
          asset: this.cfg.assetMint,
          maxAmountRequired: this.cfg.amountRaw.toString(),
          payTo: this.cfg.payTo,
          payToAta: this.cfg.sellerUsdcAta,
          sellerRequestId: this.cfg.sellerRequestId,
          resource: this.cfg.resource,
          extra: { feePayer: this.cfg.facilitatorFeePayer },
        },
      ],
    };
  }

  async payWith(input: { messageBytes: Uint8Array; requestBindingHash: string }): Promise<SellerRetryResult> {
    const cached = this.served.get(input.requestBindingHash);
    if (cached) return cached; // idempotent: already settled+delivered

    const decoded = decodeMessage(input.messageBytes);
    if (!decoded.ok) return { status: 400, error: `undecodable: ${decoded.detail}` };
    const m = decoded.value;
    const transfer = m.instructions
      .map(classifyInstruction)
      .find((c) => c.kind === "token_transfer_checked");
    if (!transfer || transfer.kind !== "token_transfer_checked") {
      return { status: 400, error: "no transfer in payment" };
    }
    const t = transfer.transfer;
    if (t.destination !== this.cfg.sellerUsdcAta) return { status: 402, error: "wrong destination" };
    if (t.mint !== this.cfg.assetMint) return { status: 402, error: "wrong mint" };
    if (t.amountRaw !== this.cfg.amountRaw) return { status: 402, error: "wrong amount" };
    if (m.feePayer !== this.cfg.facilitatorFeePayer) return { status: 402, error: "wrong fee payer" };

    // verify ok → facilitator settles (submits) → only then deliver.
    const sig = this.chain.submit(input.messageBytes);
    const delivery: SellerDelivery = {
      status: 200,
      body: this.cfg.body,
      paymentResponse: {
        settlement_tx_signature: sig,
        seller_request_id: this.cfg.sellerRequestId,
        request_binding_hash: input.requestBindingHash,
      },
    };
    this.served.set(input.requestBindingHash, delivery);
    return delivery;
  }
}
