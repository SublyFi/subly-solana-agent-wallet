import { randomUUID } from "node:crypto";
import type { Db, Tx } from "../db/client.js";
import { appendAuditTx } from "../audit/audit.js";

/**
 * Emergency stop / kill switch (08 §8.6). Backend effect is immediate: a paused agent or a
 * suspended org is refused by Layer B (policy_agent_paused / policy_org_suspended) so no new
 * payment can be prepared/signed. Propagation to the vault (ows key revoke command) is tracked
 * separately via propagated_at — the backend stop is immediate; vault propagation has an SLA.
 */
export interface EmergencyInput {
  orgId: string;
  actorSub: string;
  reason?: string;
}

async function record(
  tx: Tx,
  i: EmergencyInput,
  scope: "agent" | "org",
  target: string | null,
  action: "pause" | "resume",
): Promise<string> {
  const actionId = randomUUID();
  await tx.query(
    `INSERT INTO emergency_actions (action_id, org_id, scope, target, action, actor_sub, reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [actionId, i.orgId, scope, target, action, i.actorSub, i.reason ?? null],
  );
  await tx.query(
    `INSERT INTO admin_audit (audit_ref, org_id, actor_sub, action, target, after_json)
     VALUES ($1,$2,$3,'emergency_pause',$4,$5::jsonb)`,
    [randomUUID(), i.orgId, i.actorSub, target ?? i.orgId, JSON.stringify({ scope, action, reason: i.reason ?? null })],
  );
  await appendAuditTx(tx, {
    orgId: i.orgId,
    eventType: "admin_action",
    refId: target ?? i.orgId,
    payload: { kind: "emergency", scope, action, actor: i.actorSub },
  });
  return actionId;
}

export async function pauseAgent(db: Db, i: EmergencyInput & { agentId: string }): Promise<string> {
  return db.tx(async (tx) => {
    await tx.query(`UPDATE agents SET status='paused' WHERE agent_id=$1 AND org_id=$2 AND status='active'`, [i.agentId, i.orgId]);
    await tx.query(`UPDATE wallets SET status='paused' WHERE agent_id=$1 AND status='active'`, [i.agentId]);
    return record(tx, i, "agent", i.agentId, "pause");
  });
}

export async function resumeAgent(db: Db, i: EmergencyInput & { agentId: string }): Promise<string> {
  return db.tx(async (tx) => {
    await tx.query(`UPDATE agents SET status='active' WHERE agent_id=$1 AND org_id=$2 AND status='paused'`, [i.agentId, i.orgId]);
    await tx.query(`UPDATE wallets SET status='active' WHERE agent_id=$1 AND status='paused'`, [i.agentId]);
    return record(tx, i, "agent", i.agentId, "resume");
  });
}

export async function suspendOrg(db: Db, i: EmergencyInput): Promise<string> {
  return db.tx(async (tx) => {
    await tx.query(`UPDATE orgs SET status='suspended' WHERE org_id=$1`, [i.orgId]);
    return record(tx, i, "org", null, "pause");
  });
}

export async function resumeOrg(db: Db, i: EmergencyInput): Promise<string> {
  return db.tx(async (tx) => {
    await tx.query(`UPDATE orgs SET status='active' WHERE org_id=$1`, [i.orgId]);
    return record(tx, i, "org", null, "resume");
  });
}

/** Mark the vault-side revoke command as propagated (08 §8.6 SLA tracking). */
export async function markPropagated(db: Db, actionId: string, at: Date = new Date()): Promise<void> {
  await db.query(`UPDATE emergency_actions SET propagated_at=$2 WHERE action_id=$1`, [actionId, at.toISOString()]);
}
