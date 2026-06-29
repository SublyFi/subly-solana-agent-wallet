import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Db } from "./client.js";

let db: Db;

beforeAll(async () => {
  db = await Db.createInMemory();
});

afterAll(async () => {
  await db.close();
});

describe("migration loads in real Postgres-WASM", () => {
  it("creates the core tables", async () => {
    const rows = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' ORDER BY table_name`,
    );
    const names = rows.map((r) => r.table_name);
    for (const t of [
      "orgs",
      "org_users",
      "agents",
      "wallets",
      "signing_policies",
      "delegation_grants",
      "action_intents",
      "payment_details",
      "audit_log",
      "audit_sequences",
      "spend_counters",
    ]) {
      expect(names).toContain(t);
    }
  });

  it("enforces signing_policies per-tx cap > 0 (no unlimited grant at DB level)", async () => {
    await db.query(`INSERT INTO orgs (org_id, name) VALUES ('o_cap', 'capco')`);
    await expect(
      db.query(
        `INSERT INTO signing_policies (policy_id, version, org_id, per_tx_cap_raw_usdc)
         VALUES ('p1', 1, 'o_cap', 0)`,
      ),
    ).rejects.toThrow();
  });

  it("stores large raw integers exactly (no float precision loss)", async () => {
    // App layer always serializes via money.toDb (a base-10 string); the column is
    // NUMERIC(39,0) so it holds full-precision integers far beyond Number.MAX_SAFE_INTEGER.
    await db.query(`INSERT INTO orgs (org_id, name) VALUES ('o_num', 'numco')`);
    const big = "123456789012345678901234567890";
    await db.query(
      `INSERT INTO signing_policies (policy_id, version, org_id, per_tx_cap_raw_usdc)
       VALUES ('p2', 1, 'o_num', $1)`,
      [big],
    );
    const rows = await db.query<{ cap: string }>(
      `SELECT per_tx_cap_raw_usdc::text AS cap FROM signing_policies WHERE policy_id = 'p2'`,
    );
    expect(rows[0]?.cap).toBe(big);
  });
});

describe("circular agent<->wallet 1:1 via deferred FKs", () => {
  it("inserts agent + wallet in one transaction", async () => {
    await db.query(`INSERT INTO orgs (org_id, name) VALUES ('o1', 'org one')`);
    await db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO agents (agent_id, org_id, display_name, wallet_pubkey)
         VALUES ('a1', 'o1', 'agent one', 'W1')`,
      );
      await tx.query(
        `INSERT INTO wallets (wallet_pubkey, org_id, agent_id, signer_kind)
         VALUES ('W1', 'o1', 'a1', 'local_ows')`,
      );
    });
    const rows = await db.query(`SELECT agent_id FROM wallets WHERE wallet_pubkey = 'W1'`);
    expect(rows).toHaveLength(1);
  });

  it("enforces 1 wallet : 1 agent (wallets.agent_id UNIQUE)", async () => {
    await db.tx(async (tx) => {
      await tx.query(
        `INSERT INTO agents (agent_id, org_id, display_name, wallet_pubkey)
         VALUES ('a2', 'o1', 'agent two', 'W2')`,
      );
      await tx.query(
        `INSERT INTO wallets (wallet_pubkey, org_id, agent_id, signer_kind)
         VALUES ('W2', 'o1', 'a2', 'local_ows')`,
      );
    });
    await expect(
      db.query(
        `INSERT INTO wallets (wallet_pubkey, org_id, agent_id, signer_kind)
         VALUES ('W3', 'o1', 'a1', 'local_ows')`,
      ),
    ).rejects.toThrow();
  });
});
