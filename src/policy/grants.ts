import { randomUUID } from "node:crypto";
import type { Db } from "../db/client.js";
import { appendAuditTx } from "../audit/audit.js";
import { generateDataPlaneToken } from "../auth/tokens.js";

export type GrantAction = "payment" | "deposit" | "withdraw" | "swap" | "yield_realize";
export type YieldFallback = "allow_principal" | "require_approval" | "reject";

export interface RollingCaps {
  daily?: bigint;
  weekly?: bigint;
  monthly?: bigint;
}

export interface SigningPolicyInput {
  policyId: string;
  version: number;
  orgId: string;
  perTxCapRawUsdc: bigint;
  assetAllowlist?: string[];
  instructionAllowlist?: string[];
  sellerAllowlistStatic?: string[];
  rollingCaps?: RollingCaps;
  conditionalYield?: { enabled: boolean; fallback: YieldFallback };
  velocity?: { windowSec: number; maxCount: number };
  allowedActions: GrantAction[];
  feePayerExpectedRule?: Record<string, unknown>;
}

export interface SigningPolicy {
  policyId: string;
  version: number;
  orgId: string;
  perTxCapRawUsdc: bigint;
  assetAllowlist: string[];
  instructionAllowlist: string[];
  sellerAllowlistStatic: string[];
  rollingCaps: RollingCaps;
  conditionalYield: { enabled: boolean; fallback: YieldFallback } | null;
  velocity: { windowSec: number; maxCount: number } | null;
  allowedActions: GrantAction[];
}

export class PolicyValidationError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PolicyValidationError";
    this.code = code;
  }
}

/**
 * Create an immutable signing policy version (04 §4.4). Enforces the conservative-default
 * invariant: a per-tx cap is mandatory AND the grant must be constrained by either a static
 * seller allowlist or rolling caps — no "unlimited / allow-all" policy can be created.
 */
export async function createSigningPolicy(db: Db, input: SigningPolicyInput): Promise<void> {
  if (input.perTxCapRawUsdc <= 0n) {
    throw new PolicyValidationError("per_tx_cap_required", "per-tx cap must be > 0");
  }
  const hasSellerAllowlist = (input.sellerAllowlistStatic ?? []).length > 0;
  const rc = input.rollingCaps ?? {};
  const hasRolling = rc.daily !== undefined || rc.weekly !== undefined || rc.monthly !== undefined;
  if (!hasSellerAllowlist && !hasRolling) {
    throw new PolicyValidationError(
      "must_constrain",
      "policy must have a static seller allowlist or rolling caps (no unlimited grant)",
    );
  }
  if (input.allowedActions.length === 0) {
    throw new PolicyValidationError("no_actions", "allowed_actions must be non-empty");
  }

  await db.query(
    `INSERT INTO signing_policies
       (policy_id, version, org_id, per_tx_cap_raw_usdc, asset_allowlist, instruction_allowlist,
        seller_allowlist_static, rolling_caps_json, conditional_yield_json, velocity_json,
        allowed_actions, fee_payer_expected_rule)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12::jsonb)`,
    [
      input.policyId,
      input.version,
      input.orgId,
      input.perTxCapRawUsdc.toString(),
      input.assetAllowlist ?? [],
      input.instructionAllowlist ?? [],
      input.sellerAllowlistStatic ?? [],
      JSON.stringify(rollingToJson(rc)),
      input.conditionalYield ? JSON.stringify(input.conditionalYield) : null,
      input.velocity ? JSON.stringify(input.velocity) : null,
      input.allowedActions,
      input.feePayerExpectedRule ? JSON.stringify(input.feePayerExpectedRule) : null,
    ],
  );
}

function rollingToJson(rc: RollingCaps): Record<string, string> {
  const o: Record<string, string> = {};
  if (rc.daily !== undefined) o.daily_raw = rc.daily.toString();
  if (rc.weekly !== undefined) o.weekly_raw = rc.weekly.toString();
  if (rc.monthly !== undefined) o.monthly_raw = rc.monthly.toString();
  return o;
}

export interface CreateGrantInput {
  orgId: string;
  walletPubkey: string;
  agentId: string;
  policyId: string;
  policyVersion: number;
  createdBy: string;
  expiresAt?: Date;
}

export interface CreatedGrant {
  grantId: string;
  /** Returned once; only the hash is persisted. */
  dataPlaneToken: string;
}

/** Create a delegation grant. At most one active grant per agent (04 §4.4). */
export async function createGrant(db: Db, input: CreateGrantInput): Promise<CreatedGrant> {
  const existing = await db.query(
    `SELECT grant_id FROM delegation_grants WHERE agent_id = $1 AND status = 'active'`,
    [input.agentId],
  );
  if (existing.length > 0) {
    throw new PolicyValidationError("active_grant_exists", "agent already has an active grant; revoke it first");
  }

  const grantId = `grant_${randomUUID()}`;
  const { plaintext, ref } = generateDataPlaneToken();

  await db.tx(async (tx) => {
    await tx.query(
      `INSERT INTO delegation_grants
         (grant_id, org_id, wallet_pubkey, agent_id, status, subly_data_plane_token_ref,
          ows_local_key_ref, policy_id, policy_version, created_by, expires_at)
       VALUES ($1,$2,$3,$4,'active',$5,$6,$7,$8,$9,$10)`,
      [
        grantId,
        input.orgId,
        input.walletPubkey,
        input.agentId,
        ref,
        `ows-ref:${grantId}`,
        input.policyId,
        input.policyVersion,
        input.createdBy,
        input.expiresAt ? input.expiresAt.toISOString() : null,
      ],
    );
    await tx.query(`UPDATE agents SET active_grant_id = $1 WHERE agent_id = $2`, [grantId, input.agentId]);
    await tx.query(
      `INSERT INTO admin_audit (audit_ref, org_id, actor_sub, action, target, after_json)
       VALUES ($1,$2,$3,'grant_create',$4,$5::jsonb)`,
      [randomUUID(), input.orgId, input.createdBy, grantId, JSON.stringify({ policy_id: input.policyId, policy_version: input.policyVersion })],
    );
    await appendAuditTx(tx, {
      orgId: input.orgId,
      eventType: "grant_change",
      refId: grantId,
      payload: { action: "create", agent_id: input.agentId, wallet_pubkey: input.walletPubkey, policy_id: input.policyId, policy_version: input.policyVersion },
    });
  });

  return { grantId, dataPlaneToken: plaintext };
}

export async function revokeGrant(
  db: Db,
  input: { orgId: string; grantId: string; actorSub: string; reason?: string },
): Promise<void> {
  await db.tx(async (tx) => {
    const rows = await tx.query<{ agent_id: string }>(
      `UPDATE delegation_grants SET status = 'revoked', version = version + 1
       WHERE grant_id = $1 AND org_id = $2 AND status = 'active'
       RETURNING agent_id`,
      [input.grantId, input.orgId],
    );
    if (rows.length === 0) {
      throw new PolicyValidationError("grant_not_active", "no active grant to revoke");
    }
    await tx.query(`UPDATE agents SET active_grant_id = NULL WHERE active_grant_id = $1`, [input.grantId]);
    await tx.query(
      `INSERT INTO admin_audit (audit_ref, org_id, actor_sub, action, target, after_json)
       VALUES ($1,$2,$3,'grant_revoke',$4,$5::jsonb)`,
      [randomUUID(), input.orgId, input.actorSub, input.grantId, JSON.stringify({ reason: input.reason ?? null })],
    );
    await appendAuditTx(tx, {
      orgId: input.orgId,
      eventType: "grant_change",
      refId: input.grantId,
      payload: { action: "revoke", reason: input.reason ?? null },
    });
  });
}

interface PolicyRow {
  policy_id: string;
  version: number;
  org_id: string;
  per_tx_cap_raw_usdc: string;
  asset_allowlist: string[];
  instruction_allowlist: string[];
  seller_allowlist_static: string[];
  rolling_caps_json: Record<string, string> | null;
  conditional_yield_json: { enabled: boolean; fallback: YieldFallback } | null;
  velocity_json: { windowSec: number; maxCount: number } | null;
  allowed_actions: string[];
}

export async function loadPolicy(db: Db, policyId: string, version: number): Promise<SigningPolicy | null> {
  const rows = await db.query<PolicyRow>(
    `SELECT policy_id, version, org_id, per_tx_cap_raw_usdc::text AS per_tx_cap_raw_usdc,
            asset_allowlist, instruction_allowlist, seller_allowlist_static,
            rolling_caps_json, conditional_yield_json, velocity_json, allowed_actions
     FROM signing_policies WHERE policy_id = $1 AND version = $2`,
    [policyId, version],
  );
  const r = rows[0];
  if (!r) return null;
  const rc = r.rolling_caps_json ?? {};
  return {
    policyId: r.policy_id,
    version: Number(r.version),
    orgId: r.org_id,
    perTxCapRawUsdc: BigInt(r.per_tx_cap_raw_usdc),
    assetAllowlist: r.asset_allowlist,
    instructionAllowlist: r.instruction_allowlist,
    sellerAllowlistStatic: r.seller_allowlist_static,
    rollingCaps: {
      ...(rc.daily_raw !== undefined ? { daily: BigInt(rc.daily_raw) } : {}),
      ...(rc.weekly_raw !== undefined ? { weekly: BigInt(rc.weekly_raw) } : {}),
      ...(rc.monthly_raw !== undefined ? { monthly: BigInt(rc.monthly_raw) } : {}),
    },
    conditionalYield: r.conditional_yield_json,
    velocity: r.velocity_json,
    allowedActions: r.allowed_actions as GrantAction[],
  };
}
