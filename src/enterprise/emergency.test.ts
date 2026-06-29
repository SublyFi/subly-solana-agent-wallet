import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Db } from "../db/client.js";
import { createSigningPolicy, createGrant } from "../policy/grants.js";
import { evaluateLayerB, type LayerBInput } from "../policy/layerB.js";
import { seedOrgAgentWallet } from "../policy/testseed.js";
import { pauseAgent, resumeAgent, suspendOrg, resumeOrg, markPropagated } from "./emergency.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NOW = new Date("2026-06-29T03:00:00.000Z");

let db: Db;
let grantId: string;

function input(): LayerBInput {
  return {
    orgId: "o1", walletPubkey: "W1", agentId: "a1", grantId,
    policyId: "p", policyVersion: 1, action: "payment",
    amountRaw: 100_000n, payTo: "S", assetMint: USDC, now: NOW,
  };
}

beforeEach(async () => {
  db = await Db.createInMemory();
  await seedOrgAgentWallet(db, { orgId: "o1", agentId: "a1", wallet: "W1" });
  await createSigningPolicy(db, { policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: 1_000_000n, assetAllowlist: [USDC], allowedActions: ["payment"], rollingCaps: { daily: 10_000_000n } });
  const g = await createGrant(db, { orgId: "o1", walletPubkey: "W1", agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x" });
  grantId = g.grantId;
});
afterEach(async () => {
  await db.close();
});

describe("emergency stop is effective in Layer B", () => {
  it("baseline: payment allowed", async () => {
    expect((await evaluateLayerB(db, input())).result).toBe("allow");
  });

  it("pauseAgent immediately blocks new payments; resumeAgent restores", async () => {
    const actionId = await pauseAgent(db, { orgId: "o1", agentId: "a1", actorSub: "admin@x", reason: "incident" });
    expect((await evaluateLayerB(db, input())).reasonCode).toBe("policy_agent_paused");

    // propagation to vault tracked separately (backend stop is already immediate)
    await markPropagated(db, actionId, NOW);
    const ea = await db.query<{ propagated_at: string | null }>(`SELECT propagated_at FROM emergency_actions WHERE action_id=$1`, [actionId]);
    expect(ea[0]?.propagated_at).not.toBeNull();

    await resumeAgent(db, { orgId: "o1", agentId: "a1", actorSub: "admin@x" });
    expect((await evaluateLayerB(db, input())).result).toBe("allow");
  });

  it("suspendOrg blocks all agents; resumeOrg restores", async () => {
    await suspendOrg(db, { orgId: "o1", actorSub: "owner@x", reason: "org-wide" });
    expect((await evaluateLayerB(db, input())).reasonCode).toBe("policy_org_suspended");
    await resumeOrg(db, { orgId: "o1", actorSub: "owner@x" });
    expect((await evaluateLayerB(db, input())).result).toBe("allow");
  });

  it("emergency actions are recorded in admin_audit and the hash-chain audit_log", async () => {
    await pauseAgent(db, { orgId: "o1", agentId: "a1", actorSub: "admin@x", reason: "incident" });
    const admin = await db.query<{ action: string }>(`SELECT action FROM admin_audit WHERE org_id='o1' AND action='emergency_pause'`);
    expect(admin.length).toBe(1);
    const audit = await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM audit_log WHERE org_id='o1' AND event_type='admin_action'`);
    expect(audit[0]?.n).toBe(1);
  });
});
