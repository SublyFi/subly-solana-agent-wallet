import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Db } from "../db/client.js";
import { FakeKamino, type KaminoPosition } from "./kamino.js";
import { decideRoute, validateYieldRealize, executeYieldRealize } from "./realize.js";
import { ata } from "../solana/build.js";
import { computeRollingSpend } from "../policy/spend.js";
import { RATE_SCALE } from "../accounting/money.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function pos(over: Partial<KaminoPosition> = {}): KaminoPosition {
  return {
    vault: "VAULT1",
    shareMint: "kUSDC",
    totalSharesRaw: 1_100_000n, // ~1.1 USDC value at rate 1.0
    exchangeRateScaled: RATE_SCALE,
    instantRedeemCapacityRaw: 1_000_000n,
    ...over,
  };
}

describe("decideRoute", () => {
  const common = { principalBasisRaw: 1_000_000n, safetyBufferRaw: 10_000n, feeDebtRaw: 0n, inFlightRealizeRaw: 0n, estimatedFeeDebtRaw: 1_000n };

  it("pays from yield when spendable yield covers and principal stays protected", () => {
    // position 1.1 USDC, principal 1.0, buffer 0.01 -> spendable ~0.09
    const r = decideRoute({ position: pos(), requiredWithdrawRawUsdc: 50_000n, fallback: "reject", ...common });
    expect(r.route).toBe("yield_realize_then_pay");
  });

  it("reject fallback -> deny insufficient_yield when yield too small", () => {
    const r = decideRoute({ position: pos(), requiredWithdrawRawUsdc: 200_000n, fallback: "reject", ...common });
    expect(r).toEqual({ route: "deny", reason: "insufficient_yield" });
  });

  it("allow_principal fallback -> direct when yield insufficient", () => {
    const r = decideRoute({ position: pos(), requiredWithdrawRawUsdc: 200_000n, fallback: "allow_principal", ...common });
    expect(r.route).toBe("direct");
  });

  it("require_approval fallback -> approval when yield insufficient", () => {
    const r = decideRoute({ position: pos(), requiredWithdrawRawUsdc: 200_000n, fallback: "require_approval", ...common });
    expect(r.route).toBe("approval");
  });

  it("budget_illiquid (instant capacity too low) -> deny budget_illiquid under reject", () => {
    const r = decideRoute({ position: pos({ totalSharesRaw: 5_000_000n, instantRedeemCapacityRaw: 10_000n }), requiredWithdrawRawUsdc: 50_000n, fallback: "reject", ...common });
    expect(r).toEqual({ route: "deny", reason: "budget_illiquid" });
  });
});

describe("validateYieldRealize (fail-closed)", () => {
  const wallet = Keypair.generate().publicKey.toBase58();
  const ownAta = ata(new PublicKey(USDC), new PublicKey(wallet)).toBase58();
  const base = { vault: "VAULT1", shareMint: "kUSDC", destinationUsdcAta: ownAta, sharesToRedeemRaw: 100n, maxSharesToRedeemRaw: 100n, requiredWithdrawRawUsdc: 100n };
  const ctx = { wallet, usdcMint: USDC, vault: "VAULT1", shareMint: "kUSDC" };

  it("accepts a realize to the agent's own ATA", () => {
    expect(validateYieldRealize(base, ctx).ok).toBe(true);
  });
  it("rejects a destination that is not the agent's own ATA (no pooling)", () => {
    const evil = ata(new PublicKey(USDC), Keypair.generate().publicKey).toBase58();
    expect(validateYieldRealize({ ...base, destinationUsdcAta: evil }, ctx)).toEqual({ ok: false, code: "realize_destination_invalid" });
  });
  it("rejects vault mismatch", () => {
    expect(validateYieldRealize({ ...base, vault: "OTHER" }, ctx)).toEqual({ ok: false, code: "vault_mismatch" });
  });
  it("rejects shares exceeding the cap", () => {
    expect(validateYieldRealize({ ...base, sharesToRedeemRaw: 200n }, ctx)).toEqual({ ok: false, code: "shares_exceed_max" });
  });
});

describe("executeYieldRealize (internal move, not counted in rolling spend)", () => {
  let db: Db;
  let kamino: FakeKamino;
  let wallet: string;
  beforeEach(async () => {
    db = await Db.createInMemory();
    await db.query(`INSERT INTO orgs (org_id, name) VALUES ('o1','o1')`);
    kamino = new FakeKamino();
    wallet = Keypair.generate().publicKey.toBase58();
    kamino.setPosition(wallet, pos());
  });
  afterEach(async () => {
    await db.close();
  });

  it("realizes to the agent ATA, records a yield_realize audit (NOT a payment), reduces position", async () => {
    const position = await kamino.getPosition(wallet, "VAULT1");
    const r = await executeYieldRealize(db, kamino, {
      orgId: "o1", wallet, usdcMint: USDC, paymentIntentId: "pay_1", position, requiredWithdrawRawUsdc: 50_000n,
    });
    expect(r.ok).toBe(true);
    expect(r.actualUsdcRaw).toBe(50_000n);

    const realizeEvents = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log WHERE event_type='yield_realize'`);
    expect(realizeEvents[0]?.n).toBe(1);
    // yield_realize is an internal move: it must NOT appear in rolling spend (04 §4.7)
    const spend = await computeRollingSpend(db, "o1", wallet, new Date());
    expect(spend.day).toBe(0n);

    const after = await kamino.getPosition(wallet, "VAULT1");
    expect(after.totalSharesRaw).toBeLessThan(position.totalSharesRaw);
  });

  it("non-atomic: a realize failure writes no audit and leaves the position unchanged", async () => {
    const position = await kamino.getPosition(wallet, "VAULT1");
    kamino.failNextRealize = true;
    const r = await executeYieldRealize(db, kamino, {
      orgId: "o1", wallet, usdcMint: USDC, paymentIntentId: "pay_2", position, requiredWithdrawRawUsdc: 50_000n,
    });
    expect(r).toMatchObject({ ok: false, code: "submit_failed" });
    const events = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log`);
    expect(events[0]?.n).toBe(0);
    const after = await kamino.getPosition(wallet, "VAULT1");
    expect(after.totalSharesRaw).toBe(position.totalSharesRaw);
  });
});
