import { randomUUID } from "node:crypto";
import type { Db, Tx } from "../db/client.js";
import { canonicalJson, computeRecordHash, type Json } from "./hash.js";

export type AuditEventType =
  | "payment"
  | "yield_realize"
  | "deposit"
  | "withdraw"
  | "swap"
  | "policy_decision"
  | "signing"
  | "grant_change"
  | "sync"
  | "admin_action";

export interface AppendAuditInput {
  orgId: string;
  eventType: AuditEventType;
  refId?: string | null;
  payload: Json;
  onChainTx?: string | null;
  occurredAt?: Date;
}

export interface AuditRecord {
  auditId: string;
  seq: number;
  prevHash: string;
  recordHash: string;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** YYYY-MM-DD HH:mm:ss in JST, used for window/period boundary reasoning (9.1 #8). */
function toJstString(d: Date): string {
  const j = new Date(d.getTime() + JST_OFFSET_MS);
  return j.toISOString().slice(0, 19).replace("T", " ");
}

/**
 * Append one record to the hash-chain audit log (09 §9.9), the DB's only source of truth.
 * Serializes per-org by locking the audit_sequences row FOR UPDATE, so seq and the hash
 * chain are strictly ordered even under concurrency.
 *
 * Always runs in its own transaction (or a caller-supplied one) so the audit_log insert
 * and the audit_sequences advance commit atomically.
 */
export async function appendAudit(db: Db, input: AppendAuditInput): Promise<AuditRecord> {
  return db.tx((tx) => appendAuditTx(tx, input));
}

export async function appendAuditTx(tx: Tx, input: AppendAuditInput): Promise<AuditRecord> {
  const occurredAt = input.occurredAt ?? new Date();
  const occurredAtUtc = occurredAt.toISOString();

  // Lock (or create) the per-org sequence row.
  const seqRows = await tx.query<{ last_seq: string; last_hash: string }>(
    `SELECT last_seq::text AS last_seq, last_hash FROM audit_sequences
     WHERE org_id = $1 FOR UPDATE`,
    [input.orgId],
  );

  let lastSeq: bigint;
  let prevHash: string;
  if (seqRows.length === 0) {
    await tx.query(
      `INSERT INTO audit_sequences (org_id, last_seq, last_hash) VALUES ($1, 0, '')`,
      [input.orgId],
    );
    lastSeq = 0n;
    prevHash = "";
  } else {
    lastSeq = BigInt(seqRows[0]!.last_seq);
    prevHash = seqRows[0]!.last_hash;
  }

  const seq = lastSeq + 1n;
  const refId = input.refId ?? null;
  const onChainTx = input.onChainTx ?? null;

  const recordHash = computeRecordHash({
    orgId: input.orgId,
    seq,
    prevHash,
    eventType: input.eventType,
    refId,
    payload: input.payload,
    onChainTx,
    occurredAtUtc,
  });

  const auditId = randomUUID();
  await tx.query(
    `INSERT INTO audit_log
       (audit_id, org_id, seq, prev_hash, record_hash, event_type, ref_id,
        payload_json, on_chain_tx, occurred_at_utc, occurred_at_jst)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)`,
    [
      auditId,
      input.orgId,
      seq.toString(),
      prevHash,
      recordHash,
      input.eventType,
      refId,
      canonicalJson(input.payload),
      onChainTx,
      occurredAtUtc,
      toJstString(occurredAt),
    ],
  );

  await tx.query(
    `UPDATE audit_sequences SET last_seq = $2, last_hash = $3, version = version + 1
     WHERE org_id = $1`,
    [input.orgId, seq.toString(), recordHash],
  );

  return { auditId, seq: Number(seq), prevHash, recordHash };
}

export interface VerifyResult {
  ok: boolean;
  count: number;
  /** seq of the first record that fails verification, if any. */
  brokenAtSeq?: number;
  reason?: string;
}

/**
 * Recompute the hash chain for an org from seq 1 and confirm linkage + record hashes.
 * Detects any out-of-band tampering (e.g. an attacker who bypassed the append-only trigger).
 */
export async function verifyAuditChain(db: Db, orgId: string): Promise<VerifyResult> {
  const rows = await db.query<{
    seq: string;
    prev_hash: string;
    record_hash: string;
    event_type: string;
    ref_id: string | null;
    payload_json: unknown;
    on_chain_tx: string | null;
    occurred_at_utc: string;
  }>(
    `SELECT seq::text AS seq, prev_hash, record_hash, event_type, ref_id,
            payload_json, on_chain_tx, occurred_at_utc
     FROM audit_log WHERE org_id = $1 ORDER BY seq ASC`,
    [orgId],
  );

  let expectedPrev = "";
  let expectedSeq = 1n;
  for (const r of rows) {
    const seq = BigInt(r.seq);
    if (seq !== expectedSeq) {
      return { ok: false, count: rows.length, brokenAtSeq: Number(seq), reason: "seq gap or reorder" };
    }
    if (r.prev_hash !== expectedPrev) {
      return { ok: false, count: rows.length, brokenAtSeq: Number(seq), reason: "prev_hash mismatch" };
    }
    const recomputed = computeRecordHash({
      orgId,
      seq,
      prevHash: r.prev_hash,
      eventType: r.event_type,
      refId: r.ref_id,
      payload: normalizePayload(r.payload_json),
      onChainTx: r.on_chain_tx,
      occurredAtUtc: new Date(r.occurred_at_utc).toISOString(),
    });
    if (recomputed !== r.record_hash) {
      return { ok: false, count: rows.length, brokenAtSeq: Number(seq), reason: "record_hash mismatch" };
    }
    expectedPrev = r.record_hash;
    expectedSeq = seq + 1n;
  }
  return { ok: true, count: rows.length };
}

/** jsonb comes back already parsed; ensure it round-trips through canonicalJson. */
function normalizePayload(p: unknown): Json {
  return p as Json;
}
