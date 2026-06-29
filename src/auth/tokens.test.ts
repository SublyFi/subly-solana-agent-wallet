import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Db } from "../db/client.js";
import {
  generateDataPlaneToken,
  hashDataPlaneToken,
  resolveDataPlaneToken,
  DATA_PLANE_TOKEN_PREFIX,
} from "./tokens.js";

let db: Db;

async function seedActiveGrant(): Promise<string> {
  await db.query(`INSERT INTO orgs (org_id, name) VALUES ('o1', 'one')`);
  await db.tx(async (tx) => {
    await tx.query(
      `INSERT INTO agents (agent_id, org_id, display_name, wallet_pubkey)
       VALUES ('a1','o1','agent','W1')`,
    );
    await tx.query(
      `INSERT INTO wallets (wallet_pubkey, org_id, agent_id, signer_kind)
       VALUES ('W1','o1','a1','local_ows')`,
    );
  });
  await db.query(
    `INSERT INTO signing_policies (policy_id, version, org_id, per_tx_cap_raw_usdc)
     VALUES ('p1', 1, 'o1', 1000000)`,
  );
  const { plaintext, ref } = generateDataPlaneToken();
  await db.query(
    `INSERT INTO delegation_grants
       (grant_id, org_id, wallet_pubkey, agent_id, status, subly_data_plane_token_ref,
        ows_local_key_ref, policy_id, policy_version)
     VALUES ('g1','o1','W1','a1','active',$1,'ows-ref-only','p1',1)`,
    [ref],
  );
  return plaintext;
}

beforeEach(async () => {
  db = await Db.createInMemory();
});
afterEach(async () => {
  await db.close();
});

describe("data-plane token primitives", () => {
  it("generates a prefixed token and a hash ref; plaintext is not the ref", () => {
    const { plaintext, ref } = generateDataPlaneToken();
    expect(plaintext.startsWith(DATA_PLANE_TOKEN_PREFIX)).toBe(true);
    expect(ref).not.toContain(plaintext);
    expect(ref).toHaveLength(64); // sha256 hex
    expect(hashDataPlaneToken(plaintext)).toBe(ref);
  });

  it("two generations differ", () => {
    expect(generateDataPlaneToken().plaintext).not.toBe(generateDataPlaneToken().plaintext);
  });
});

describe("resolveDataPlaneToken", () => {
  it("resolves an active grant to a principal", async () => {
    const token = await seedActiveGrant();
    const p = await resolveDataPlaneToken(db, token);
    expect(p).toEqual({
      orgId: "o1",
      agentId: "a1",
      walletPubkey: "W1",
      grantId: "g1",
      policyId: "p1",
      policyVersion: 1,
    });
  });

  it("returns null for an unknown token", async () => {
    await seedActiveGrant();
    expect(await resolveDataPlaneToken(db, "subly_dp_unknown")).toBeNull();
  });

  it("returns null when the grant is revoked (revocation takes effect)", async () => {
    const token = await seedActiveGrant();
    await db.query(`UPDATE delegation_grants SET status='revoked' WHERE grant_id='g1'`);
    expect(await resolveDataPlaneToken(db, token)).toBeNull();
  });
});

describe("two-plane invariant: Subly never stores the OWS local agent token plaintext", () => {
  it("delegation_grants holds only *_ref columns for tokens/keys, no plaintext column", async () => {
    const rows = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'delegation_grants'
         AND (column_name LIKE '%token%' OR column_name LIKE '%ows%'
              OR column_name LIKE '%secret%' OR column_name LIKE '%private%')`,
    );
    const cols = rows.map((r) => r.column_name);
    expect(cols).toContain("subly_data_plane_token_ref");
    expect(cols).toContain("ows_local_key_ref");
    // Every token/ows/secret-bearing column is a reference/hash, never a plaintext column.
    for (const c of cols) {
      expect(c.endsWith("_ref")).toBe(true);
    }
  });

  it("wallets table holds no private key material, only a key ref", async () => {
    const rows = await db.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'wallets'`,
    );
    const cols = rows.map((r) => r.column_name);
    expect(cols).not.toContain("private_key");
    expect(cols).not.toContain("secret_key");
    expect(cols).toContain("ows_key_ref");
  });
});
