import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Db } from "../db/client.js";
import { appendAudit, verifyAuditChain } from "./audit.js";

let db: Db;

beforeEach(async () => {
  db = await Db.createInMemory();
  await db.query(`INSERT INTO orgs (org_id, name) VALUES ('o1', 'one'), ('o2', 'two')`);
});

afterEach(async () => {
  await db.close();
});

describe("appendAudit: serial seq + hash chain", () => {
  it("assigns 1-based serial seq per org and links prev_hash", async () => {
    const a = await appendAudit(db, { orgId: "o1", eventType: "signing", payload: { n: 1 } });
    const b = await appendAudit(db, { orgId: "o1", eventType: "payment", payload: { n: 2 } });
    expect(a.seq).toBe(1);
    expect(b.seq).toBe(2);
    expect(a.prevHash).toBe("");
    expect(b.prevHash).toBe(a.recordHash);
  });

  it("sequences are independent per org (tenant isolation)", async () => {
    await appendAudit(db, { orgId: "o1", eventType: "signing", payload: { n: 1 } });
    const o2first = await appendAudit(db, { orgId: "o2", eventType: "signing", payload: { n: 1 } });
    expect(o2first.seq).toBe(1);
    expect(o2first.prevHash).toBe("");
  });

  it("records on_chain_tx and ref_id", async () => {
    await appendAudit(db, {
      orgId: "o1",
      eventType: "payment",
      refId: "intent_1",
      payload: { amount_raw_usdc: "100" },
      onChainTx: "settlementSig",
    });
    const rows = await db.query<{ ref_id: string; on_chain_tx: string }>(
      `SELECT ref_id, on_chain_tx FROM audit_log WHERE org_id = 'o1'`,
    );
    expect(rows[0]?.ref_id).toBe("intent_1");
    expect(rows[0]?.on_chain_tx).toBe("settlementSig");
  });
});

describe("verifyAuditChain", () => {
  it("passes for an untampered chain", async () => {
    for (let i = 0; i < 5; i++) {
      await appendAudit(db, { orgId: "o1", eventType: "payment", payload: { i } });
    }
    const r = await verifyAuditChain(db, "o1");
    expect(r.ok).toBe(true);
    expect(r.count).toBe(5);
  });

  it("detects payload tampering done out-of-band (trigger bypassed)", async () => {
    for (let i = 0; i < 3; i++) {
      await appendAudit(db, { orgId: "o1", eventType: "payment", payload: { amount: i } });
    }
    // Simulate an attacker with elevated DB rights who disabled the append-only trigger.
    await db.exec(`ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update`);
    await db.query(
      `UPDATE audit_log SET payload_json = '{"amount":999}'::jsonb WHERE org_id='o1' AND seq=2`,
    );
    await db.exec(`ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_update`);

    const r = await verifyAuditChain(db, "o1");
    expect(r.ok).toBe(false);
    expect(r.brokenAtSeq).toBe(2);
  });

  it("detects a deleted record (seq gap) done out-of-band", async () => {
    for (let i = 0; i < 3; i++) {
      await appendAudit(db, { orgId: "o1", eventType: "payment", payload: { i } });
    }
    await db.exec(`ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_delete`);
    await db.query(`DELETE FROM audit_log WHERE org_id='o1' AND seq=2`);
    await db.exec(`ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_delete`);

    const r = await verifyAuditChain(db, "o1");
    expect(r.ok).toBe(false);
    expect(r.brokenAtSeq).toBe(3); // seq jumps 1 -> 3
  });
});

describe("append-only DB constraint (the trigger itself)", () => {
  it("rejects UPDATE on audit_log", async () => {
    await appendAudit(db, { orgId: "o1", eventType: "signing", payload: { n: 1 } });
    await expect(
      db.query(`UPDATE audit_log SET ref_id = 'x' WHERE org_id = 'o1'`),
    ).rejects.toThrow(/append-only/);
  });

  it("rejects DELETE on audit_log", async () => {
    await appendAudit(db, { orgId: "o1", eventType: "signing", payload: { n: 1 } });
    await expect(
      db.query(`DELETE FROM audit_log WHERE org_id = 'o1'`),
    ).rejects.toThrow(/append-only/);
  });
});
