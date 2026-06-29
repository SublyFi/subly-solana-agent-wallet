import { createHash, randomBytes } from "node:crypto";
import type { Db } from "../db/client.js";

/**
 * Two-plane auth (CLAUDE.md invariant):
 *   - `subly_data_plane_token` — presented to the Subly backend by the agent to identify
 *     its grant. Subly stores ONLY a hash reference of it (subly_data_plane_token_ref).
 *   - `ows_local_agent_token` — scopes signing authority INSIDE the local OWS vault.
 *     Subly never receives its plaintext; only an opaque `ows_local_key_ref` is stored.
 *
 * This module covers the data-plane token. There is intentionally no code path that
 * accepts, stores, or transmits the OWS local agent token plaintext.
 */

export const DATA_PLANE_TOKEN_PREFIX = "subly_dp_";

export interface DataPlaneToken {
  /** Shown to the caller exactly once at grant creation; never persisted in plaintext. */
  plaintext: string;
  /** sha256 hex of the plaintext; this is what gets stored. */
  ref: string;
}

export function hashDataPlaneToken(plaintext: string): string {
  return createHash("sha256").update(plaintext, "utf8").digest("hex");
}

export function generateDataPlaneToken(): DataPlaneToken {
  const plaintext = DATA_PLANE_TOKEN_PREFIX + randomBytes(32).toString("base64url");
  return { plaintext, ref: hashDataPlaneToken(plaintext) };
}

export interface Principal {
  orgId: string;
  agentId: string;
  walletPubkey: string;
  grantId: string;
  policyId: string;
  policyVersion: number;
}

/**
 * Resolve a presented data-plane token to its principal, only if the backing grant is
 * active. Lookup is by hash (constant-work index lookup), so this is not timing-sensitive.
 */
export async function resolveDataPlaneToken(db: Db, plaintext: string): Promise<Principal | null> {
  const ref = hashDataPlaneToken(plaintext);
  const rows = await db.query<{
    org_id: string;
    agent_id: string;
    wallet_pubkey: string;
    grant_id: string;
    policy_id: string;
    policy_version: number;
  }>(
    `SELECT org_id, agent_id, wallet_pubkey, grant_id, policy_id, policy_version
     FROM delegation_grants
     WHERE subly_data_plane_token_ref = $1 AND status = 'active'
     LIMIT 1`,
    [ref],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    orgId: r.org_id,
    agentId: r.agent_id,
    walletPubkey: r.wallet_pubkey,
    grantId: r.grant_id,
    policyId: r.policy_id,
    policyVersion: Number(r.policy_version),
  };
}
