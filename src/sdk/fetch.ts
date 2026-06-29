import type { PaymentOrchestrator, Principal, PayResult } from "../payments/orchestrator.js";
import type { AgentWalletSigner } from "../signer/types.js";
import type { X402Seller, SellerRetryResult } from "../payments/seller.js";
import type { X402Challenge } from "../payments/x402.js";

/**
 * Minimal HTTP shapes so the SDK does not depend on a specific fetch implementation.
 * `fetchFn` is the agent's own HTTP client (global fetch, undici, etc.).
 */
export interface HttpResponse {
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  headers: { get(name: string): string | null };
}
export type FetchFn = (url: string, init?: HttpRequestInit) => Promise<HttpResponse>;
export interface HttpRequestInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export const PAYMENT_SIGNATURE_HEADER = "payment-signature";
export const PAYMENT_RESPONSE_HEADER = "payment-response";

/**
 * Adapts a real HTTP x402 endpoint to the X402Seller interface the orchestrator drives.
 * On payWith it retries the request with the PAYMENT-SIGNATURE header and reads the
 * settlement signature from the PAYMENT-RESPONSE header/body (05 §5.5 step 2).
 */
export class HttpX402Seller implements X402Seller {
  constructor(
    private readonly fetchFn: FetchFn,
    private readonly url: string,
    private readonly init: HttpRequestInit,
    private readonly challengeBody: X402Challenge,
  ) {}

  async challenge(): Promise<X402Challenge> {
    return this.challengeBody;
  }

  async payWith(input: { messageBytes: Uint8Array; requestBindingHash: string }): Promise<SellerRetryResult> {
    const headers = {
      ...(this.init.headers ?? {}),
      [PAYMENT_SIGNATURE_HEADER]: Buffer.from(input.messageBytes).toString("base64"),
    };
    const res = await this.fetchFn(this.url, { ...this.init, headers });
    if (res.status !== 200) {
      return { status: 402, error: `seller retry returned ${res.status}` };
    }
    const pr = res.headers.get(PAYMENT_RESPONSE_HEADER);
    if (!pr) return { status: 400, error: "missing PAYMENT-RESPONSE" };
    const parsed = JSON.parse(Buffer.from(pr, "base64").toString("utf8")) as {
      settlement_tx_signature: string;
      seller_request_id?: string;
      request_binding_hash?: string;
    };
    return {
      status: 200,
      body: await res.text(),
      paymentResponse: {
        settlement_tx_signature: parsed.settlement_tx_signature,
        seller_request_id: parsed.seller_request_id ?? "",
        request_binding_hash: parsed.request_binding_hash ?? input.requestBindingHash,
      },
    };
  }
}

export interface SublyClientConfig {
  orchestrator: PaymentOrchestrator;
  principal: Principal;
  signer: AgentWalletSigner;
  network: string;
  usdcMint: string;
  perTxCapRawUsdc: bigint;
  fetchFn: FetchFn;
}

export type SublyFetchResult =
  | { paid: false; status: number; body: string } // no payment needed
  | { paid: true; status: "settled"; body: string; intentId: string; settlementSig: string }
  | { paid: false; status: "denied" | "settlement_unconfirmed" | "rejected_self_payment" | "signer_rejected" | "seller_error"; detail: string };

/**
 * One-call autonomous x402 payment (10 §10.7). On 402 it prepares (Layer B), signs locally
 * (Layer A — the secret never leaves the signer), submits, and confirms on-chain via the
 * orchestrator. Policy denials / insufficiency are returned as structured results, never
 * thrown, so callers do not loop-retry (10 §10.9).
 */
export function createSublyClient(cfg: SublyClientConfig) {
  return {
    async fetch(url: string, init: HttpRequestInit = {}): Promise<SublyFetchResult> {
      const res = await cfg.fetchFn(url, init);
      if (res.status !== 402) {
        return { paid: false, status: res.status, body: await res.text() };
      }
      const challenge = (await res.json()) as X402Challenge;
      const seller = new HttpX402Seller(cfg.fetchFn, url, init, challenge);
      const result: PayResult = await cfg.orchestrator.pay({
        principal: cfg.principal,
        signer: cfg.signer,
        seller,
        network: cfg.network,
        usdcMint: cfg.usdcMint,
        perTxCapRawUsdc: cfg.perTxCapRawUsdc,
      });
      return mapResult(result);
    },
  };
}

function mapResult(r: PayResult): SublyFetchResult {
  switch (r.status) {
    case "settled":
      return { paid: true, status: "settled", body: r.body, intentId: r.intentId, settlementSig: r.settlementSig };
    case "denied":
      return { paid: false, status: "denied", detail: r.reason };
    case "signer_rejected":
      return { paid: false, status: "signer_rejected", detail: r.code };
    case "seller_error":
      return { paid: false, status: "seller_error", detail: r.detail };
    case "settlement_unconfirmed":
      return { paid: false, status: "settlement_unconfirmed", detail: r.intentId };
    case "rejected_self_payment":
      return { paid: false, status: "rejected_self_payment", detail: "payTo is the agent wallet" };
  }
}
