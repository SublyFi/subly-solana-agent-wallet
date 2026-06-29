import { randomUUID } from "node:crypto";
import type { Db } from "../db/client.js";
import { appendAudit } from "../audit/audit.js";
import { loadPolicy, type GrantAction } from "./grants.js";
import { computeRollingSpend, countRecentPayments } from "./spend.js";
import type { Json } from "../audit/hash.js";

export type PolicyReasonCode =
  | "allow"
  | "policy_grant_missing"
  | "policy_grant_revoked"
  | "policy_grant_expired"
  | "policy_agent_paused"
  | "policy_agent_revoked"
  | "policy_org_suspended"
  | "policy_action_not_allowed"
  | "policy_per_tx_cap_exceeded"
  | "policy_rolling_cap_exceeded"
  | "policy_seller_not_allowed"
  | "policy_asset_not_allowed"
  | "policy_velocity_exceeded"
  | "policy_yield_insufficient"
  | "policy_requires_approval";

export interface LayerBInput {
  orgId: string;
  walletPubkey: string;
  agentId: string;
  grantId: string;
  policyId: string;
  policyVersion: number;
  action: GrantAction;
  amountRaw: bigint;
  payTo: string;
  assetMint: string;
  now: Date;
}

export interface LayerBResult {
  result: "allow" | "deny";
  reasonCode: PolicyReasonCode;
  evaluatedCaps: Record<string, unknown>;
}

/**
 * Layer B (04 §4.2/§4.6): stateful policy evaluation before tx assembly. Rolling caps and
 * velocity are computed as projections of audit_log (04 §4.7). Only third-party payment
 * outflow is subject to rolling/velocity/seller checks; internal moves are not (04 §4.7).
 * Every decision is recorded to policy_decisions and the audit_log.
 */
export async function evaluateLayerB(db: Db, input: LayerBInput): Promise<LayerBResult> {
  const res = await evaluate(db, input);
  await recordDecision(db, input, res);
  return res;
}

async function evaluate(db: Db, input: LayerBInput): Promise<LayerBResult> {
  const caps: Record<string, unknown> = {};

  const grantRows = await db.query<{
    grant_status: string;
    expires_at: string | null;
    agent_status: string;
    org_status: string;
  }>(
    `SELECT g.status AS grant_status, g.expires_at::text AS expires_at,
            a.status AS agent_status, o.status AS org_status
     FROM delegation_grants g
     JOIN agents a ON a.agent_id = g.agent_id
     JOIN orgs o ON o.org_id = g.org_id
     WHERE g.grant_id = $1 AND g.org_id = $2`,
    [input.grantId, input.orgId],
  );
  const grant = grantRows[0];
  if (!grant) return deny("policy_grant_missing", caps);
  // org / agent emergency state takes precedence (08 §8.6 kill switch).
  if (grant.org_status === "suspended") return deny("policy_org_suspended", caps);
  if (grant.agent_status === "paused") return deny("policy_agent_paused", caps);
  if (grant.agent_status === "revoked") return deny("policy_agent_revoked", caps);
  if (grant.grant_status === "revoked") return deny("policy_grant_revoked", caps);
  if (grant.grant_status === "expired") return deny("policy_grant_expired", caps);
  if (grant.expires_at && Date.parse(grant.expires_at) <= input.now.getTime()) {
    return deny("policy_grant_expired", caps);
  }

  const policy = await loadPolicy(db, input.policyId, input.policyVersion);
  if (!policy) return deny("policy_grant_missing", caps);

  if (!policy.allowedActions.includes(input.action)) {
    return deny("policy_action_not_allowed", caps);
  }

  if (policy.assetAllowlist.length > 0 && !policy.assetAllowlist.includes(input.assetMint)) {
    return deny("policy_asset_not_allowed", caps);
  }

  caps.per_tx_cap = policy.perTxCapRawUsdc.toString();
  if (input.amountRaw > policy.perTxCapRawUsdc) {
    return deny("policy_per_tx_cap_exceeded", caps);
  }

  // Internal moves (deposit/withdraw/swap/yield_realize) skip seller/rolling/velocity (§4.7).
  if (input.action === "payment") {
    const sellerDecision = await checkSeller(db, input, policy.sellerAllowlistStatic);
    if (sellerDecision) return deny(sellerDecision, caps);

    const spend = await computeRollingSpend(db, input.orgId, input.walletPubkey, input.now);
    caps.rolling = {
      day: spend.day.toString(),
      week: spend.week.toString(),
      month: spend.month.toString(),
      caps: {
        daily: policy.rollingCaps.daily?.toString() ?? null,
        weekly: policy.rollingCaps.weekly?.toString() ?? null,
        monthly: policy.rollingCaps.monthly?.toString() ?? null,
      },
    };
    if (policy.rollingCaps.daily !== undefined && spend.day + input.amountRaw > policy.rollingCaps.daily) {
      return deny("policy_rolling_cap_exceeded", caps);
    }
    if (policy.rollingCaps.weekly !== undefined && spend.week + input.amountRaw > policy.rollingCaps.weekly) {
      return deny("policy_rolling_cap_exceeded", caps);
    }
    if (policy.rollingCaps.monthly !== undefined && spend.month + input.amountRaw > policy.rollingCaps.monthly) {
      return deny("policy_rolling_cap_exceeded", caps);
    }

    if (policy.velocity) {
      const count = await countRecentPayments(db, input.orgId, input.walletPubkey, input.now, policy.velocity.windowSec);
      caps.velocity = { window_sec: policy.velocity.windowSec, max_count: policy.velocity.maxCount, observed: count };
      if (count + 1 > policy.velocity.maxCount) {
        return deny("policy_velocity_exceeded", caps);
      }
    }
  }

  return { result: "allow", reasonCode: "allow", evaluatedCaps: caps };
}

/** Returns a deny reason if the seller is blocked, else null. */
async function checkSeller(
  db: Db,
  input: LayerBInput,
  staticAllow: string[],
): Promise<PolicyReasonCode | null> {
  const lists = await db.query<{ kind: string; pay_to: string }>(
    `SELECT kind, pay_to FROM seller_lists WHERE org_id = $1 AND pay_to = $2`,
    [input.orgId, input.payTo],
  );
  if (lists.some((l) => l.kind === "deny")) return "policy_seller_not_allowed";

  const dynamicAllow = lists.filter((l) => l.kind === "allow").map((l) => l.pay_to);
  const anyAllowConfigured =
    staticAllow.length > 0 || (await hasAnyAllowList(db, input.orgId));
  if (anyAllowConfigured) {
    const allowed = staticAllow.includes(input.payTo) || dynamicAllow.includes(input.payTo);
    if (!allowed) return "policy_seller_not_allowed";
  }
  return null;
}

async function hasAnyAllowList(db: Db, orgId: string): Promise<boolean> {
  const rows = await db.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM seller_lists WHERE org_id = $1 AND kind = 'allow'`,
    [orgId],
  );
  return (rows[0]?.n ?? 0) > 0;
}

function deny(reasonCode: PolicyReasonCode, caps: Record<string, unknown>): LayerBResult {
  return { result: "deny", reasonCode, evaluatedCaps: caps };
}

async function recordDecision(db: Db, input: LayerBInput, res: LayerBResult): Promise<void> {
  await db.query(
    `INSERT INTO policy_decisions
       (decision_id, org_id, wallet_pubkey, agent_id, grant_id, intent_id, layer, result, reason_code, evaluated_caps_json)
     VALUES ($1,$2,$3,$4,$5,$6,'B',$7,$8,$9::jsonb)`,
    [
      randomUUID(),
      input.orgId,
      input.walletPubkey,
      input.agentId,
      input.grantId,
      null,
      res.result,
      res.reasonCode,
      JSON.stringify(res.evaluatedCaps),
    ],
  );
  await appendAudit(db, {
    orgId: input.orgId,
    eventType: "policy_decision",
    refId: input.grantId,
    payload: {
      layer: "B",
      result: res.result,
      reason_code: res.reasonCode,
      wallet_pubkey: input.walletPubkey,
      action: input.action,
      amount_raw_usdc: input.amountRaw.toString(),
      pay_to: input.payTo,
    } as Json,
  });
}
