import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Db } from "../db/client.js";
import { PaymentOrchestrator, type Principal } from "./orchestrator.js";
import { FakeChain } from "./rpc.js";
import { FakeControlledSeller, type FakeSellerConfig } from "./seller.js";
import { ata } from "../solana/build.js";
import { createLocalOwsSigner } from "../signer/local-ows.js";
import { createSigningPolicy, createGrant } from "../policy/grants.js";
import { seedOrgAgentWallet } from "../policy/testseed.js";
import { computeRollingSpend } from "../policy/spend.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NETWORK = "solana-mainnet";
const PAYLOAD_KEY = Buffer.alloc(32, 7);

let db: Db;
let chain: FakeChain;
let agentKp: Keypair;
let facilitatorKp: Keypair;
let payToKp: Keypair;
let principal: Principal;
const perTxCap = 1_000_000n;

function makeSeller(chainForSeller: FakeChain, amount: bigint, sellerRequestId = "req-1"): FakeControlledSeller {
  const cfg: FakeSellerConfig = {
    network: NETWORK,
    assetMint: USDC,
    amountRaw: amount,
    payTo: payToKp.publicKey.toBase58(),
    sellerUsdcAta: ata(new PublicKey(USDC), payToKp.publicKey).toBase58(),
    sellerRequestId,
    facilitatorFeePayer: facilitatorKp.publicKey.toBase58(),
    resource: { method: "GET", url: "https://api.example.com/data", bodyHash: "" },
    body: "PROTECTED-DATA",
  };
  return new FakeControlledSeller(chainForSeller, cfg);
}

function orchestrator(rpc = chain): PaymentOrchestrator {
  return new PaymentOrchestrator(db, rpc, PAYLOAD_KEY, () => new Date("2026-06-29T03:00:00.000Z"));
}

function signer(kp = agentKp) {
  return createLocalOwsSigner({ keypair: kp, network: NETWORK, clock: () => new Date("2026-06-29T03:00:00.000Z") });
}

beforeEach(async () => {
  db = await Db.createInMemory();
  chain = new FakeChain();
  agentKp = Keypair.generate();
  facilitatorKp = Keypair.generate();
  payToKp = Keypair.generate();
  const wallet = agentKp.publicKey.toBase58();
  await seedOrgAgentWallet(db, { orgId: "o1", agentId: "a1", wallet });
  await createSigningPolicy(db, {
    policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: perTxCap,
    assetAllowlist: [USDC], allowedActions: ["payment"], rollingCaps: { daily: 10_000_000n },
  });
  const g = await createGrant(db, { orgId: "o1", walletPubkey: wallet, agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x" });
  principal = { orgId: "o1", agentId: "a1", walletPubkey: wallet, grantId: g.grantId, policyId: "p", policyVersion: 1 };
});
afterEach(async () => {
  await db.close();
});

describe("PaymentOrchestrator: M1 happy path", () => {
  it("autonomously pays, settles on-chain, then delivers — and records one payment in audit", async () => {
    const seller = makeSeller(chain, 100_000n);
    const r = await orchestrator().pay({ principal, signer: signer(), seller, network: NETWORK, usdcMint: USDC, perTxCapRawUsdc: perTxCap, computeUnitLimit: 100_000, computeUnitPriceMicro: 1_000n });

    expect(r.status).toBe("settled");
    if (r.status !== "settled") return;
    expect(r.body).toBe("PROTECTED-DATA");
    expect(r.newlySettled).toBe(true);

    const intent = await db.query<{ status: string; tx_signature: string }>(`SELECT status, tx_signature FROM action_intents WHERE intent_id=$1`, [r.intentId]);
    expect(intent[0]?.status).toBe("settled");
    expect(intent[0]?.tx_signature).toBe(r.settlementSig);

    const payEvents = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log WHERE org_id='o1' AND event_type='payment'`);
    expect(payEvents[0]?.n).toBe(1);

    const spend = await computeRollingSpend(db, "o1", principal.walletPubkey, new Date("2026-06-29T03:00:00.000Z"));
    expect(spend.day).toBe(100_000n);
  });
});

describe("PaymentOrchestrator: settle-before-deliver", () => {
  it("does NOT deliver if the settlement cannot be confirmed on-chain (seller word not trusted)", async () => {
    // Seller settles on its own chain; orchestrator's RPC is a different (empty) chain.
    const sellerChain = new FakeChain();
    const seller = makeSeller(sellerChain, 100_000n);
    const emptyRpc = new FakeChain();
    const r = await orchestrator(emptyRpc).pay({ principal, signer: signer(), seller, network: NETWORK, usdcMint: USDC, perTxCapRawUsdc: perTxCap });
    expect(r.status).toBe("settlement_unconfirmed");
    const payEvents = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log WHERE event_type='payment'`);
    expect(payEvents[0]?.n).toBe(0); // not counted until confirmed
  });
});

describe("PaymentOrchestrator: policy + safety", () => {
  it("denies an over-cap payment — no tx, no payment audit event", async () => {
    const seller = makeSeller(chain, 2_000_000n); // > 1 USDC cap
    const r = await orchestrator().pay({ principal, signer: signer(), seller, network: NETWORK, usdcMint: USDC, perTxCapRawUsdc: perTxCap });
    expect(r).toMatchObject({ status: "denied", reason: "policy_per_tx_cap_exceeded" });
    const payEvents = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log WHERE event_type='payment'`);
    expect(payEvents[0]?.n).toBe(0);
  });

  it("rejects a self-payment (payTo == agent wallet)", async () => {
    // payTo is the agent's own wallet
    const cfg: FakeSellerConfig = {
      network: NETWORK, assetMint: USDC, amountRaw: 100_000n,
      payTo: principal.walletPubkey,
      sellerUsdcAta: ata(new PublicKey(USDC), agentKp.publicKey).toBase58(),
      sellerRequestId: "self", facilitatorFeePayer: facilitatorKp.publicKey.toBase58(),
      resource: { method: "GET", url: "u", bodyHash: "" }, body: "x",
    };
    const seller = new FakeControlledSeller(chain, cfg);
    const r = await orchestrator().pay({ principal, signer: signer(), seller, network: NETWORK, usdcMint: USDC, perTxCapRawUsdc: perTxCap });
    expect(r.status).toBe("rejected_self_payment");
  });

  it("rejects when the signer is for a different wallet (Layer A independence)", async () => {
    const seller = makeSeller(chain, 100_000n);
    const wrongSigner = signer(Keypair.generate());
    const r = await orchestrator().pay({ principal, signer: wrongSigner, seller, network: NETWORK, usdcMint: USDC, perTxCapRawUsdc: perTxCap });
    expect(r).toMatchObject({ status: "signer_rejected", code: "wallet_mismatch" });
  });
});

describe("PaymentOrchestrator: idempotency / no double-pay", () => {
  it("a retry resends the same payload — one on-chain settlement, counted once", async () => {
    const seller = makeSeller(chain, 100_000n);
    const o = orchestrator();
    const first = await o.pay({ principal, signer: signer(), seller, network: NETWORK, usdcMint: USDC, perTxCapRawUsdc: perTxCap, computeUnitLimit: 100_000 });
    const second = await o.pay({ principal, signer: signer(), seller, network: NETWORK, usdcMint: USDC, perTxCapRawUsdc: perTxCap, computeUnitLimit: 100_000 });

    expect(first.status).toBe("settled");
    expect(second.status).toBe("settled");
    if (first.status === "settled" && second.status === "settled") {
      expect(second.intentId).toBe(first.intentId); // same intent reused
      expect(second.settlementSig).toBe(first.settlementSig); // same settlement
      expect(first.newlySettled).toBe(true);
      expect(second.newlySettled).toBe(false); // not counted again
    }

    const payEvents = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log WHERE event_type='payment'`);
    expect(payEvents[0]?.n).toBe(1);
    const spend = await computeRollingSpend(db, "o1", principal.walletPubkey, new Date("2026-06-29T03:00:00.000Z"));
    expect(spend.day).toBe(100_000n); // counted once, not 200k
  });
});
