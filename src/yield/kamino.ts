import { PublicKey } from "@solana/web3.js";
import { ata } from "../solana/build.js";
import { sharesToRedeemRaw } from "./accounting.js";

/**
 * Kamino DeFi adapter boundary (06 §6.17). Production wires this to klend-sdk + RPC; the
 * accounting invariants and the yield_realize safety checks live above this interface.
 *
 * NOTE (M2 mainnet gate, 06 §6.16 / 03 §3.11.1): the raw klend-instruction byte decoder +
 * golden/mutation tests are gated on the per-vault mainnet probe and are NOT enabled here.
 * Until then, the structured yield_realize safety boundary (validateYieldRealize) enforces
 * destination = agent's own ATA, vault/shareMint match, and the share cap — fail-closed.
 */
export interface KaminoPosition {
  vault: string;
  shareMint: string;
  totalSharesRaw: bigint;
  exchangeRateScaled: bigint;
  instantRedeemCapacityRaw: bigint;
}

export interface YieldRealizeStructuredIntent {
  vault: string;
  shareMint: string;
  destinationUsdcAta: string; // MUST be the agent's own USDC ATA
  sharesToRedeemRaw: bigint;
  maxSharesToRedeemRaw: bigint;
  requiredWithdrawRawUsdc: bigint;
}

export interface KaminoAdapter {
  getPosition(wallet: string, vault: string): Promise<KaminoPosition>;
  buildRealize(args: {
    wallet: string;
    usdcMint: string;
    position: KaminoPosition;
    requiredWithdrawRawUsdc: bigint;
  }): YieldRealizeStructuredIntent;
  /** Subly submits the realize (fee payer = Subly sponsor). Returns the on-chain delta. */
  submitRealize(
    wallet: string,
    intent: YieldRealizeStructuredIntent,
  ): Promise<{ txSig: string; actualUsdcRaw: bigint; sharesBurnedRaw: bigint }>;
}

/** In-memory Kamino for tests. */
export class FakeKamino implements KaminoAdapter {
  private positions = new Map<string, KaminoPosition>();
  failNextRealize = false;

  setPosition(wallet: string, pos: KaminoPosition): void {
    this.positions.set(key(wallet, pos.vault), pos);
  }

  async getPosition(wallet: string, vault: string): Promise<KaminoPosition> {
    const p = this.positions.get(key(wallet, vault));
    if (!p) throw new Error(`no position ${wallet}/${vault}`);
    return { ...p };
  }

  buildRealize(args: {
    wallet: string;
    usdcMint: string;
    position: KaminoPosition;
    requiredWithdrawRawUsdc: bigint;
  }): YieldRealizeStructuredIntent {
    const shares = sharesToRedeemRaw(args.requiredWithdrawRawUsdc, args.position.exchangeRateScaled);
    const dest = ata(new PublicKey(args.usdcMint), new PublicKey(args.wallet)).toBase58();
    return {
      vault: args.position.vault,
      shareMint: args.position.shareMint,
      destinationUsdcAta: dest,
      sharesToRedeemRaw: shares,
      maxSharesToRedeemRaw: shares,
      requiredWithdrawRawUsdc: args.requiredWithdrawRawUsdc,
    };
  }

  async submitRealize(
    wallet: string,
    intent: YieldRealizeStructuredIntent,
  ): Promise<{ txSig: string; actualUsdcRaw: bigint; sharesBurnedRaw: bigint }> {
    if (this.failNextRealize) {
      this.failNextRealize = false;
      throw new Error("kamino: realize submit failed");
    }
    const p = this.positions.get(key(wallet, intent.vault));
    if (!p) throw new Error("no position");
    p.totalSharesRaw -= intent.sharesToRedeemRaw;
    p.instantRedeemCapacityRaw -= intent.requiredWithdrawRawUsdc;
    return {
      txSig: `kamino_${wallet.slice(0, 6)}_${intent.requiredWithdrawRawUsdc}`,
      actualUsdcRaw: intent.requiredWithdrawRawUsdc,
      sharesBurnedRaw: intent.sharesToRedeemRaw,
    };
  }
}

function key(wallet: string, vault: string): string {
  return `${wallet}|${vault}`;
}
