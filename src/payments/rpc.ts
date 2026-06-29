import { createHash } from "node:crypto";
import { decodeMessage } from "../decoder/decode.js";
import { classifyInstruction } from "../decoder/programs.js";

export interface Blockhash {
  blockhash: string;
  lastValidBlockHeight: number;
}

/** What we can observe on-chain about a settlement tx (05 §5.5 step 4). */
export interface SettlementObservation {
  found: boolean;
  confirmed: boolean;
  transfer?: {
    source: string;
    destination: string;
    mint: string;
    amountRaw: bigint;
    feePayer: string;
  };
}

/**
 * Solana RPC boundary. Production wires this to a real RPC; the safety logic
 * (reconcile match, double-pay guard) lives above this interface, not in it.
 */
export interface SolanaRpc {
  getLatestBlockhash(): Promise<Blockhash>;
  getCurrentBlockHeight(): Promise<number>;
  getSettlement(signature: string): Promise<SettlementObservation>;
}

/**
 * In-memory chain for tests. Submitting a message records the (decoded) transfer keyed by a
 * deterministic signature = sha256(messageBytes). Re-submitting the same payload returns the
 * same signature without recording twice — this models the facilitator's same-payment
 * de-duplication that makes resend safe (05 §5.7).
 */
export class FakeChain implements SolanaRpc {
  private height = 1000;
  private blockhashHeight = 1100;
  private settlements = new Map<string, SettlementObservation>();
  private nextBlockhash = "GfVcyD4kkTrj4bKc7WA9sZCin9JDbdT4Zkd3EZD3GdfX";

  setBlockhash(bh: string, lastValidBlockHeight = 1100): void {
    this.nextBlockhash = bh;
    this.blockhashHeight = lastValidBlockHeight;
  }
  advanceHeightTo(h: number): void {
    this.height = h;
  }

  async getLatestBlockhash(): Promise<Blockhash> {
    return { blockhash: this.nextBlockhash, lastValidBlockHeight: this.blockhashHeight };
  }
  async getCurrentBlockHeight(): Promise<number> {
    return this.height;
  }
  async getSettlement(signature: string): Promise<SettlementObservation> {
    return this.settlements.get(signature) ?? { found: false, confirmed: false };
  }

  /** Settle (submit) a signed payment message. Idempotent per identical payload. */
  submit(messageBytes: Uint8Array): string {
    const sig = sigOf(messageBytes);
    if (this.settlements.has(sig)) return sig; // de-dupe: same payload, same settlement

    const decoded = decodeMessage(messageBytes);
    if (!decoded.ok) throw new Error(`FakeChain.submit: undecodable message: ${decoded.detail}`);
    const m = decoded.value;
    let transfer: SettlementObservation["transfer"] | undefined;
    for (const ix of m.instructions) {
      const c = classifyInstruction(ix);
      if (c.kind === "token_transfer_checked") {
        transfer = {
          source: c.transfer.source,
          destination: c.transfer.destination,
          mint: c.transfer.mint,
          amountRaw: c.transfer.amountRaw,
          feePayer: m.feePayer,
        };
      }
    }
    this.settlements.set(sig, { found: true, confirmed: true, ...(transfer ? { transfer } : {}) });
    return sig;
  }
}

export function sigOf(messageBytes: Uint8Array): string {
  return createHash("sha256").update(messageBytes).digest("hex");
}
