import type { Db } from "../db/client.js";

/**
 * Active-agent billing (08 §8.8). "active" in a JST billing month = an agent that holds a
 * grant AND signed (produced ≥1 settlement/operation) that month. Derived from audit_log
 * (the only source of truth) so it reconciles with the audit trail. JST month = "YYYY-MM"
 * prefix of occurred_at_jst.
 */
export interface AgentBillingRow {
  agentId: string;
  signedCount: number;
  billable: boolean;
}

const SIGNING_EVENT_TYPES = ["payment", "yield_realize", "deposit", "withdraw", "swap"];

export async function computeActiveAgents(
  db: Db,
  orgId: string,
  billingPeriodJstMonth: string, // "YYYY-MM"
): Promise<AgentBillingRow[]> {
  const rows = await db.query<{ agent_id: string; signed_count: number; has_grant: boolean }>(
    `SELECT a.agent_id,
            COUNT(al.audit_id)::int AS signed_count,
            EXISTS (SELECT 1 FROM delegation_grants g WHERE g.agent_id = a.agent_id) AS has_grant
     FROM agents a
     LEFT JOIN audit_log al
       ON al.org_id = a.org_id
      AND al.event_type = ANY($3)
      AND al.payload_json->>'agent_id' = a.agent_id
      AND al.occurred_at_jst LIKE $2
     WHERE a.org_id = $1
     GROUP BY a.agent_id`,
    [orgId, `${billingPeriodJstMonth}%`, SIGNING_EVENT_TYPES],
  );

  return rows.map((r) => ({
    agentId: r.agent_id,
    signedCount: Number(r.signed_count),
    billable: Number(r.signed_count) >= 1 && r.has_grant,
  }));
}

/** Persist the derived billing counters (a projection of audit_log) for the period. */
export async function upsertAgentActivity(
  db: Db,
  orgId: string,
  billingPeriod: string,
  rows: AgentBillingRow[],
): Promise<void> {
  for (const r of rows) {
    await db.query(
      `INSERT INTO agent_activity (org_id, agent_id, billing_period, signed_count, billable)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (org_id, agent_id, billing_period)
       DO UPDATE SET signed_count = EXCLUDED.signed_count, billable = EXCLUDED.billable`,
      [orgId, r.agentId, billingPeriod, r.signedCount, r.billable],
    );
  }
}
