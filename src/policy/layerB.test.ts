import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Db } from "../db/client.js";
import { createSigningPolicy, createGrant } from "./grants.js";
import { evaluateLayerB, type LayerBInput } from "./layerB.js";
import { seedOrgAgentWallet, seedPaymentEvent } from "./testseed.js";

let db: Db;
let grantId: string;

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NOW = new Date("2026-06-29T03:00:00.000Z"); // Monday 12:00 JST

async function setupPolicy(overrides: Parameters<typeof createSigningPolicy>[1] extends infer T ? Partial<T> : never = {}) {
  await createSigningPolicy(db, {
    policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: 5_000_000n,
    assetAllowlist: [USDC], allowedActions: ["payment"],
    rollingCaps: { daily: 10_000_000n },
    velocity: { windowSec: 60, maxCount: 3 },
    sellerAllowlistStatic: [],
    ...overrides,
  });
  const g = await createGrant(db, { orgId: "o1", walletPubkey: "W1", agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x" });
  grantId = g.grantId;
}

function input(over: Partial<LayerBInput> = {}): LayerBInput {
  return {
    orgId: "o1", walletPubkey: "W1", agentId: "a1", grantId,
    policyId: "p", policyVersion: 1, action: "payment",
    amountRaw: 1_000_000n, payTo: "SELLER", assetMint: USDC, now: NOW,
    ...over,
  };
}

beforeEach(async () => {
  db = await Db.createInMemory();
  await seedOrgAgentWallet(db, { orgId: "o1", agentId: "a1", wallet: "W1" });
});
afterEach(async () => {
  await db.close();
});

describe("evaluateLayerB", () => {
  it("allows an in-policy payment and records the decision in audit", async () => {
    await setupPolicy();
    const r = await evaluateLayerB(db, input());
    expect(r.result).toBe("allow");
    const dec = await db.query<{ result: string }>(`SELECT result FROM policy_decisions WHERE org_id='o1'`);
    expect(dec[0]?.result).toBe("allow");
    const aud = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log WHERE event_type='policy_decision'`);
    expect(aud[0]?.n).toBe(1);
  });

  it("denies per-tx cap exceeded", async () => {
    await setupPolicy();
    const r = await evaluateLayerB(db, input({ amountRaw: 6_000_000n }));
    expect(r).toMatchObject({ result: "deny", reasonCode: "policy_per_tx_cap_exceeded" });
  });

  it("denies asset not allowed", async () => {
    await setupPolicy();
    const r = await evaluateLayerB(db, input({ assetMint: "OTHERMINT" }));
    expect(r.reasonCode).toBe("policy_asset_not_allowed");
  });

  it("denies action not allowed", async () => {
    await setupPolicy({ allowedActions: ["deposit"] });
    const r = await evaluateLayerB(db, input());
    expect(r.reasonCode).toBe("policy_action_not_allowed");
  });

  it("denies rolling daily cap exceeded (projected from audit_log)", async () => {
    await setupPolicy();
    // 9.5 USDC already spent today; daily cap 10 USDC; a 1 USDC payment would exceed.
    await seedPaymentEvent(db, { orgId: "o1", wallet: "W1", agentId: "a1", amountRaw: 9_500_000n, payTo: "S", occurredAt: new Date("2026-06-29T02:00:00.000Z") });
    const r = await evaluateLayerB(db, input({ amountRaw: 1_000_000n }));
    expect(r.reasonCode).toBe("policy_rolling_cap_exceeded");
  });

  it("allows when prior spend was on a previous day (window reset)", async () => {
    await setupPolicy();
    await seedPaymentEvent(db, { orgId: "o1", wallet: "W1", agentId: "a1", amountRaw: 9_500_000n, payTo: "S", occurredAt: new Date("2026-06-27T02:00:00.000Z") });
    const r = await evaluateLayerB(db, input({ amountRaw: 1_000_000n }));
    expect(r.result).toBe("allow");
  });

  it("denies velocity exceeded", async () => {
    await setupPolicy();
    for (let i = 0; i < 3; i++) {
      await seedPaymentEvent(db, { orgId: "o1", wallet: "W1", agentId: "a1", amountRaw: 1_000n, payTo: "S", occurredAt: new Date(NOW.getTime() - 10_000) });
    }
    const r = await evaluateLayerB(db, input({ amountRaw: 1_000n }));
    expect(r.reasonCode).toBe("policy_velocity_exceeded");
  });

  it("denies a denylisted seller", async () => {
    await setupPolicy();
    await db.query(`INSERT INTO seller_lists (list_id, org_id, kind, pay_to) VALUES ('l1','o1','deny','BADSELLER')`);
    const r = await evaluateLayerB(db, input({ payTo: "BADSELLER" }));
    expect(r.reasonCode).toBe("policy_seller_not_allowed");
  });

  it("with a static allowlist, denies sellers outside it and allows those inside", async () => {
    await setupPolicy({ sellerAllowlistStatic: ["GOODSELLER"], rollingCaps: { daily: 10_000_000n } });
    expect((await evaluateLayerB(db, input({ payTo: "OTHER" }))).reasonCode).toBe("policy_seller_not_allowed");
    expect((await evaluateLayerB(db, input({ payTo: "GOODSELLER" }))).result).toBe("allow");
  });

  it("denies a revoked grant", async () => {
    await setupPolicy();
    await db.query(`UPDATE delegation_grants SET status='revoked' WHERE grant_id=$1`, [grantId]);
    const r = await evaluateLayerB(db, input());
    expect(r.reasonCode).toBe("policy_grant_revoked");
  });

  it("denies an expired grant", async () => {
    await setupPolicy();
    await db.query(`UPDATE delegation_grants SET expires_at=$2 WHERE grant_id=$1`, [grantId, "2020-01-01T00:00:00Z"]);
    const r = await evaluateLayerB(db, input());
    expect(r.reasonCode).toBe("policy_grant_expired");
  });
});
