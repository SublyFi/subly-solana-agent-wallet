import type { Db } from "../db/client.js";
import type { Principal } from "../payments/orchestrator.js";
import { registerAgent } from "../enterprise/registry.js";
import { createSigningPolicy, createGrant } from "../policy/grants.js";

/**
 * Idempotently provision a single local agent (org/agent/wallet/policy/grant) from a keypair,
 * for the self-contained local MCP runtime. On first run it registers everything; on restart
 * it reuses the existing rows. Subly still holds no key — the keypair lives only in the signer.
 */
export interface BootstrapInput {
  walletPubkey: string;
  usdcMint: string;
  perTxCapRawUsdc: bigint;
  dailyCapRawUsdc: bigint;
}

const ORG_ID = "org_local";
const POLICY_ID = "policy_local";
const POLICY_VERSION = 1;

export async function bootstrapLocalAgent(db: Db, i: BootstrapInput): Promise<Principal> {
  await db.query(`INSERT INTO orgs (org_id, name) VALUES ($1,'Local') ON CONFLICT (org_id) DO NOTHING`, [ORG_ID]);

  // Already provisioned? Reuse the existing active grant.
  const existing = await db.query<{ agent_id: string; grant_id: string; policy_id: string; policy_version: number }>(
    `SELECT g.agent_id, g.grant_id, g.policy_id, g.policy_version
     FROM delegation_grants g
     WHERE g.org_id = $1 AND g.wallet_pubkey = $2 AND g.status = 'active' LIMIT 1`,
    [ORG_ID, i.walletPubkey],
  );
  if (existing[0]) {
    const r = existing[0];
    return { orgId: ORG_ID, agentId: r.agent_id, walletPubkey: i.walletPubkey, grantId: r.grant_id, policyId: r.policy_id, policyVersion: Number(r.policy_version) };
  }

  // Policy may already exist (created on a prior run); ignore conflict.
  const policyExists = await db.query(`SELECT 1 FROM signing_policies WHERE policy_id=$1 AND version=$2`, [POLICY_ID, POLICY_VERSION]);
  if (policyExists.length === 0) {
    await createSigningPolicy(db, {
      policyId: POLICY_ID, version: POLICY_VERSION, orgId: ORG_ID,
      perTxCapRawUsdc: i.perTxCapRawUsdc,
      assetAllowlist: [i.usdcMint],
      allowedActions: ["payment"],
      rollingCaps: { daily: i.dailyCapRawUsdc },
    });
  }

  const { agentId } = await registerAgent(db, {
    orgId: ORG_ID, displayName: "local-agent", walletPubkey: i.walletPubkey, createdBy: "local",
  });
  const { grantId } = await createGrant(db, {
    orgId: ORG_ID, walletPubkey: i.walletPubkey, agentId, policyId: POLICY_ID, policyVersion: POLICY_VERSION, createdBy: "local",
  });

  return { orgId: ORG_ID, agentId, walletPubkey: i.walletPubkey, grantId, policyId: POLICY_ID, policyVersion: POLICY_VERSION };
}
