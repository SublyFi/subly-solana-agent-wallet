import { randomUUID } from "node:crypto";
import type { Db } from "../db/client.js";
import { appendAuditTx } from "../audit/audit.js";

/**
 * Agent registry (08 §8.7). 1 agent = 1 wallet = 1 active grant. Registration inserts the
 * agent+wallet pair (deferred circular FK) and audits the admin action.
 */
export interface RegisterAgentInput {
  orgId: string;
  displayName: string;
  walletPubkey: string;
  signerKind?: "local_ows" | "customer_kms" | "embedded";
  owsKeyRef?: string;
  createdBy: string;
  securityMode?: "standard" | "customer_managed_key";
}

export async function registerAgent(db: Db, i: RegisterAgentInput): Promise<{ agentId: string }> {
  const agentId = `agent_${randomUUID()}`;
  await db.tx(async (tx) => {
    await tx.query(
      `INSERT INTO agents (agent_id, org_id, display_name, wallet_pubkey, security_mode, created_by)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [agentId, i.orgId, i.displayName, i.walletPubkey, i.securityMode ?? "standard", i.createdBy],
    );
    await tx.query(
      `INSERT INTO wallets (wallet_pubkey, org_id, agent_id, signer_kind, ows_key_ref)
       VALUES ($1,$2,$3,$4,$5)`,
      [i.walletPubkey, i.orgId, agentId, i.signerKind ?? "local_ows", i.owsKeyRef ?? null],
    );
    await tx.query(
      `INSERT INTO admin_audit (audit_ref, org_id, actor_sub, action, target, after_json)
       VALUES ($1,$2,$3,'grant_create',$4,$5::jsonb)`,
      [randomUUID(), i.orgId, i.createdBy, agentId, JSON.stringify({ display_name: i.displayName, wallet_pubkey: i.walletPubkey })],
    );
    await appendAuditTx(tx, {
      orgId: i.orgId,
      eventType: "admin_action",
      refId: agentId,
      payload: { kind: "agent_register", wallet_pubkey: i.walletPubkey, actor: i.createdBy },
    });
  });
  return { agentId };
}

export interface AgentRow {
  agentId: string;
  displayName: string;
  walletPubkey: string;
  activeGrantId: string | null;
  status: string;
  securityMode: string;
  lastSignedAt: string | null;
}

export async function listAgents(db: Db, orgId: string): Promise<AgentRow[]> {
  const rows = await db.query<{
    agent_id: string;
    display_name: string;
    wallet_pubkey: string;
    active_grant_id: string | null;
    status: string;
    security_mode: string;
    last_signed_at: string | null;
  }>(
    `SELECT agent_id, display_name, wallet_pubkey, active_grant_id, status, security_mode, last_signed_at::text AS last_signed_at
     FROM agents WHERE org_id = $1 ORDER BY created_at ASC`,
    [orgId],
  );
  return rows.map((r) => ({
    agentId: r.agent_id,
    displayName: r.display_name,
    walletPubkey: r.wallet_pubkey,
    activeGrantId: r.active_grant_id,
    status: r.status,
    securityMode: r.security_mode,
    lastSignedAt: r.last_signed_at,
  }));
}
