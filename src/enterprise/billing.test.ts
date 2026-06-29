import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Db } from "../db/client.js";
import { registerAgent, listAgents } from "./registry.js";
import { computeActiveAgents, upsertAgentActivity } from "./billing.js";
import { createSigningPolicy, createGrant } from "../policy/grants.js";
import { seedPaymentEvent } from "../policy/testseed.js";
import { provisionUserFromClaims, type SsoConfig } from "./sso.js";

let db: Db;
const cfg: SsoConfig = { enforced: true, groupRoleMap: { admins: "admin" } };

beforeEach(async () => {
  db = await Db.createInMemory();
  await db.query(`INSERT INTO orgs (org_id, name) VALUES ('o1','o1')`);
});
afterEach(async () => {
  await db.close();
});

describe("agent registry", () => {
  it("registers agents (1 agent = 1 wallet) and lists them", async () => {
    const a = await registerAgent(db, { orgId: "o1", displayName: "bot A", walletPubkey: "WA", createdBy: "admin@x" });
    await registerAgent(db, { orgId: "o1", displayName: "bot B", walletPubkey: "WB", createdBy: "admin@x" });
    const list = await listAgents(db, "o1");
    expect(list.map((x) => x.displayName).sort()).toEqual(["bot A", "bot B"]);
    expect(list.find((x) => x.agentId === a.agentId)?.walletPubkey).toBe("WA");
  });
});

describe("active-agent billing reconciles with audit_log", () => {
  it("counts an agent as billable iff it has a grant AND signed >=1 in the JST month", async () => {
    const a = await registerAgent(db, { orgId: "o1", displayName: "bot A", walletPubkey: "WA", createdBy: "admin@x" });
    const b = await registerAgent(db, { orgId: "o1", displayName: "bot B", walletPubkey: "WB", createdBy: "admin@x" });
    await createSigningPolicy(db, { policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: 1_000_000n, allowedActions: ["payment"], sellerAllowlistStatic: ["S"] });
    await createGrant(db, { orgId: "o1", walletPubkey: "WA", agentId: a.agentId, policyId: "p", policyVersion: 1, createdBy: "admin@x" });
    await createGrant(db, { orgId: "o1", walletPubkey: "WB", agentId: b.agentId, policyId: "p", policyVersion: 1, createdBy: "admin@x" });

    // Agent A signs twice in June 2026 JST; agent B never signs.
    await seedPaymentEvent(db, { orgId: "o1", wallet: "WA", agentId: a.agentId, amountRaw: 1000n, payTo: "S", occurredAt: new Date("2026-06-10T02:00:00Z") });
    await seedPaymentEvent(db, { orgId: "o1", wallet: "WA", agentId: a.agentId, amountRaw: 1000n, payTo: "S", occurredAt: new Date("2026-06-20T02:00:00Z") });

    const rows = await computeActiveAgents(db, "o1", "2026-06");
    const ra = rows.find((r) => r.agentId === a.agentId)!;
    const rb = rows.find((r) => r.agentId === b.agentId)!;
    expect(ra).toMatchObject({ signedCount: 2, billable: true });
    expect(rb).toMatchObject({ signedCount: 0, billable: false });

    await upsertAgentActivity(db, "o1", "2026-06", rows);
    const persisted = await db.query<{ billable: boolean; signed_count: number }>(
      `SELECT billable, signed_count::int AS signed_count FROM agent_activity WHERE agent_id=$1`,
      [a.agentId],
    );
    expect(persisted[0]).toMatchObject({ billable: true, signed_count: 2 });
  });

  it("does not count signing from a different month", async () => {
    const a = await registerAgent(db, { orgId: "o1", displayName: "bot A", walletPubkey: "WA", createdBy: "admin@x" });
    await createSigningPolicy(db, { policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: 1_000_000n, allowedActions: ["payment"], sellerAllowlistStatic: ["S"] });
    await createGrant(db, { orgId: "o1", walletPubkey: "WA", agentId: a.agentId, policyId: "p", policyVersion: 1, createdBy: "admin@x" });
    await seedPaymentEvent(db, { orgId: "o1", wallet: "WA", agentId: a.agentId, amountRaw: 1000n, payTo: "S", occurredAt: new Date("2026-05-10T02:00:00Z") });
    const rows = await computeActiveAgents(db, "o1", "2026-06");
    expect(rows.find((r) => r.agentId === a.agentId)).toMatchObject({ signedCount: 0, billable: false });
  });
});

describe("SSO JIT provisioning", () => {
  it("provisions an org_user with mapped roles from IdP claims", async () => {
    const r = await provisionUserFromClaims(db, "o1", { sub: "u1", email: "u1@co.jp", groups: ["admins"] }, cfg);
    expect(r.roles).toEqual(["admin"]);
    const u = await db.query<{ roles: string[]; email: string }>(`SELECT roles, email FROM org_users WHERE org_id='o1' AND user_sub='u1'`);
    expect(u[0]?.roles).toContain("admin");
    // re-provision updates roles idempotently
    await provisionUserFromClaims(db, "o1", { sub: "u1", email: "u1@co.jp", groups: [] }, { ...cfg, defaultRoles: ["auditor"] });
    const u2 = await db.query<{ roles: string[] }>(`SELECT roles FROM org_users WHERE org_id='o1' AND user_sub='u1'`);
    expect(u2[0]?.roles).toEqual(["auditor"]);
  });
});
