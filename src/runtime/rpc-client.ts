import { Connection, PublicKey, type Finality } from "@solana/web3.js";
import type { SolanaRpc, Blockhash, SettlementObservation } from "../payments/rpc.js";

/**
 * Real Solana RPC adapter implementing the SolanaRpc boundary against a live cluster.
 * getSettlement observes a confirmed tx and reconstructs the USDC transfer (source/dest ATA,
 * mint, amount, fee payer) from token-balance deltas — the on-chain fact reconcile checks
 * (05 §5.5), never trusting the seller's word.
 */
export class SolanaRpcClient implements SolanaRpc {
  private readonly conn: Connection;

  constructor(rpcUrl: string, private readonly commitment: Finality = "confirmed") {
    this.conn = new Connection(rpcUrl, this.commitment);
  }

  async getLatestBlockhash(): Promise<Blockhash> {
    const r = await this.conn.getLatestBlockhash(this.commitment);
    return { blockhash: r.blockhash, lastValidBlockHeight: r.lastValidBlockHeight };
  }

  async getCurrentBlockHeight(): Promise<number> {
    return this.conn.getBlockHeight(this.commitment);
  }

  /** Raw token balance of an SPL token account (0 if it does not exist yet). */
  async getTokenBalanceRaw(ataBase58: string): Promise<bigint> {
    try {
      const r = await this.conn.getTokenAccountBalance(new PublicKey(ataBase58), this.commitment);
      return BigInt(r.value.amount);
    } catch {
      return 0n;
    }
  }

  async getSettlement(signature: string): Promise<SettlementObservation> {
    const tx = await this.conn.getTransaction(signature, {
      maxSupportedTransactionVersion: 0,
      commitment: this.commitment,
    });
    if (!tx) return { found: false, confirmed: false };
    if (tx.meta?.err) return { found: true, confirmed: false };

    const meta = tx.meta;
    if (!meta) return { found: true, confirmed: false };

    // Resolve full account key list (static + ALT-loaded) so token-balance accountIndex maps
    // to an address.
    const keys = tx.transaction.message.getAccountKeys({
      accountKeysFromLookups: meta.loadedAddresses ?? null,
    });
    const addr = (i: number): string => keys.get(i)?.toBase58() ?? "";

    const pre = meta.preTokenBalances ?? [];
    const post = meta.postTokenBalances ?? [];
    const preByIdx = new Map(pre.map((b) => [b.accountIndex, b]));

    let source: { addr: string; mint: string } | undefined;
    let destination: { addr: string; mint: string; amount: bigint } | undefined;

    for (const p of post) {
      const before = preByIdx.get(p.accountIndex);
      const beforeAmt = BigInt(before?.uiTokenAmount.amount ?? "0");
      const afterAmt = BigInt(p.uiTokenAmount.amount);
      const delta = afterAmt - beforeAmt;
      if (delta > 0n) destination = { addr: addr(p.accountIndex), mint: p.mint, amount: delta };
      else if (delta < 0n) source = { addr: addr(p.accountIndex), mint: p.mint };
    }

    if (!destination || !source) return { found: true, confirmed: false };

    return {
      found: true,
      confirmed: true,
      transfer: {
        source: source.addr,
        destination: destination.addr,
        mint: destination.mint,
        amountRaw: destination.amount,
        feePayer: addr(0),
      },
    };
  }
}
