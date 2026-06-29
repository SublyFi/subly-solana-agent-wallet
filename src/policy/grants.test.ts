import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Db } from "../db/client.js";
import { createSigningPolicy, createGrant, revokeGrant, loadPolicy, PolicyValidationError } from "./grants.js";
import { seedOrgAgentWallet } from "./testseed.js";
import { resolveDataPlaneToken } from "../auth/tokens.js";

let db: Db;
beforeEach(async () => {
  db = await Db.createInMemory();
  await seedOrgAgentWallet(db, { orgId: "o1", agentId: "a1", wallet: "W1" });
});
afterEach(async () => {
  await db.close();
});

describe("createSigningPolicy: conservative-default invariant", () => {
  it("rejects per-tx cap <= 0", async () => {
    await expect(
      createSigningPolicy(db, { policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: 0n, allowedActions: ["payment"], sellerAllowlistStatic: ["S"] }),
    ).rejects.toBeInstanceOf(PolicyValidationError);
  });

  it("rejects a policy with no seller allowlist and no rolling caps (no unlimited grant)", async () => {
    await expect(
      createSigningPolicy(db, { policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: 1_000_000n, allowedActions: ["payment"] }),
    ).rejects.toMatchObject({ code: "must_constrain" });
  });

  it("accepts a constrained policy (rolling caps) and loads it back", async () => {
    await createSigningPolicy(db, {
      policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: 5_000_000n,
      assetAllowlist: ["USDC"], allowedActions: ["payment"],
      rollingCaps: { daily: 50_000_000n, monthly: 500_000_000n },
      velocity: { windowSec: 60, maxCount: 5 },
    });
    const p = await loadPolicy(db, "p", 1);
    expect(p?.perTxCapRawUsdc).toBe(5_000_000n);
    expect(p?.rollingCaps.daily).toBe(50_000_000n);
    expect(p?.rollingCaps.monthly).toBe(500_000_000n);
    expect(p?.velocity).toEqual({ windowSec: 60, maxCount: 5 });
  });

  it("policy versions are immutable (a new version is a new row)", async () => {
    const base = { orgId: "o1", perTxCapRawUsdc: 1_000_000n, allowedActions: ["payment"] as ("payment")[], sellerAllowlistStatic: ["S"] };
    await createSigningPolicy(db, { policyId: "p", version: 1, ...base });
    await createSigningPolicy(db, { policyId: "p", version: 2, ...base, perTxCapRawUsdc: 2_000_000n });
    expect((await loadPolicy(db, "p", 1))?.perTxCapRawUsdc).toBe(1_000_000n);
    expect((await loadPolicy(db, "p", 2))?.perTxCapRawUsdc).toBe(2_000_000n);
  });
});

describe("createGrant / revokeGrant", () => {
  beforeEach(async () => {
    await createSigningPolicy(db, { policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: 1_000_000n, allowedActions: ["payment"], sellerAllowlistStatic: ["S"] });
  });

  it("creates an active grant, returns a one-time data-plane token resolvable to the principal", async () => {
    const { grantId, dataPlaneToken } = await createGrant(db, {
      orgId: "o1", walletPubkey: "W1", agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x",
    });
    const principal = await resolveDataPlaneToken(db, dataPlaneToken);
    expect(principal?.grantId).toBe(grantId);
    expect(principal?.agentId).toBe("a1");
    const agent = await db.query<{ active_grant_id: string }>(`SELECT active_grant_id FROM agents WHERE agent_id='a1'`);
    expect(agent[0]?.active_grant_id).toBe(grantId);
  });

  it("refuses a second active grant for the same agent", async () => {
    await createGrant(db, { orgId: "o1", walletPubkey: "W1", agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x" });
    await expect(
      createGrant(db, { orgId: "o1", walletPubkey: "W1", agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x" }),
    ).rejects.toMatchObject({ code: "active_grant_exists" });
  });

  it("revoke makes the data-plane token stop resolving and writes audit", async () => {
    const { grantId, dataPlaneToken } = await createGrant(db, { orgId: "o1", walletPubkey: "W1", agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x" });
    await revokeGrant(db, { orgId: "o1", grantId, actorSub: "admin@x", reason: "test" });
    expect(await resolveDataPlaneToken(db, dataPlaneToken)).toBeNull();
    const audits = await db.query<{ event_type: string }>(`SELECT event_type FROM audit_log WHERE org_id='o1' AND event_type='grant_change'`);
    expect(audits.length).toBe(2); // create + revoke
    // a new active grant can now be created (slot freed)
    await expect(createGrant(db, { orgId: "o1", walletPubkey: "W1", agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x" })).resolves.toBeTruthy();
  });
});
