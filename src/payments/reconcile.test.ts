import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Db } from "../db/client.js";
import { reconcileSettlement } from "./reconcile.js";
import type { SolanaRpc, SettlementObservation } from "./rpc.js";
import { PaymentOrchestrator } from "./orchestrator.js";
import { FakeChain } from "./rpc.js";
import { FakeControlledSeller, type FakeSellerConfig } from "./seller.js";
import { ata } from "../solana/build.js";
import { createLocalOwsSigner } from "../signer/local-ows.js";
import { createSigningPolicy, createGrant } from "../policy/grants.js";
import { seedOrgAgentWallet } from "../policy/testseed.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NETWORK = "solana-mainnet";

function stubRpc(obs: SettlementObservation): SolanaRpc {
  return {
    async getLatestBlockhash() {
      return { blockhash: "GfVcyD4kkTrj4bKc7WA9sZCin9JDbdT4Zkd3EZD3GdfX", lastValidBlockHeight: 1100 };
    },
    async getCurrentBlockHeight() {
      return 1000;
    },
    async getSettlement() {
      return obs;
    },
  };
}

let db: Db;
let intentId: string;
let expected: { source: string; destination: string; mint: string; amountRaw: bigint; feePayer: string };

beforeEach(async () => {
  db = await Db.createInMemory();
  const chain = new FakeChain();
  const agentKp = Keypair.generate();
  const facilitatorKp = Keypair.generate();
  const payToKp = Keypair.generate();
  const wallet = agentKp.publicKey.toBase58();
  await seedOrgAgentWallet(db, { orgId: "o1", agentId: "a1", wallet });
  await createSigningPolicy(db, { policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: 1_000_000n, assetAllowlist: [USDC], allowedActions: ["payment"], rollingCaps: { daily: 10_000_000n } });
  const g = await createGrant(db, { orgId: "o1", walletPubkey: wallet, agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x" });

  const sellerAta = ata(new PublicKey(USDC), payToKp.publicKey).toBase58();
  const cfg: FakeSellerConfig = {
    network: NETWORK, assetMint: USDC, amountRaw: 100_000n, payTo: payToKp.publicKey.toBase58(),
    sellerUsdcAta: sellerAta, sellerRequestId: "r", facilitatorFeePayer: facilitatorKp.publicKey.toBase58(),
    resource: { method: "GET", url: "u", bodyHash: "" }, body: "data",
  };
  const seller = new FakeControlledSeller(chain, cfg);
  const o = new PaymentOrchestrator(db, chain, Buffer.alloc(32, 1), () => new Date("2026-06-29T03:00:00.000Z"));
  const principal = { orgId: "o1", agentId: "a1", walletPubkey: wallet, grantId: g.grantId, policyId: "p", policyVersion: 1 };
  const r = await o.pay({ principal, signer: createLocalOwsSigner({ keypair: agentKp, network: NETWORK, clock: () => new Date("2026-06-29T03:00:00.000Z") }), seller, network: NETWORK, usdcMint: USDC, perTxCapRawUsdc: 1_000_000n, computeUnitLimit: 100_000 });
  if (r.status !== "settled") throw new Error("setup pay failed: " + r.status);
  intentId = r.intentId;
  expected = {
    source: ata(new PublicKey(USDC), agentKp.publicKey).toBase58(),
    destination: sellerAta,
    mint: USDC,
    amountRaw: 100_000n,
    feePayer: facilitatorKp.publicKey.toBase58(),
  };
});
afterEach(async () => {
  await db.close();
});

describe("reconcileSettlement", () => {
  it("accepts a settlement whose on-chain transfer matches the intent", async () => {
    const r = await reconcileSettlement(db, stubRpc({ found: true, confirmed: true, transfer: expected }), { intentId, orgId: "o1", settlementSig: "sig" });
    expect(r.ok).toBe(true);
  });

  it("rejects an unconfirmed settlement", async () => {
    const r = await reconcileSettlement(db, stubRpc({ found: false, confirmed: false }), { intentId, orgId: "o1", settlementSig: "sig" });
    expect(r).toMatchObject({ ok: false, reason: "settlement_unconfirmed" });
  });

  it("rejects an on-chain transfer with the wrong amount", async () => {
    const r = await reconcileSettlement(db, stubRpc({ found: true, confirmed: true, transfer: { ...expected, amountRaw: 999_999n } }), { intentId, orgId: "o1", settlementSig: "sig" });
    expect(r).toMatchObject({ ok: false, reason: "amount_mismatch" });
  });

  it("rejects an on-chain transfer to the wrong destination", async () => {
    const r = await reconcileSettlement(db, stubRpc({ found: true, confirmed: true, transfer: { ...expected, destination: "EVIL" } }), { intentId, orgId: "o1", settlementSig: "sig" });
    expect(r).toMatchObject({ ok: false, reason: "destination_mismatch" });
  });
});
