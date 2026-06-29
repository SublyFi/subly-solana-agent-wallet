import type { Db } from "../db/client.js";
import { canonicalJson, type Json } from "./hash.js";

export interface AuditExportFilter {
  orgId: string;
  from?: Date;
  to?: Date;
  eventTypes?: string[];
}

export interface AuditExportRow {
  seq: number;
  occurredAtUtc: string;
  occurredAtJst: string;
  eventType: string;
  refId: string | null;
  onChainTx: string | null;
  recordHash: string;
  payload: Json;
}

/** Read audit_log rows for export (07 §7.3), org-scoped, ordered by seq. */
export async function exportAuditRows(db: Db, f: AuditExportFilter): Promise<AuditExportRow[]> {
  const params: (string | string[])[] = [f.orgId];
  let sql =
    `SELECT seq::int AS seq, occurred_at_utc, occurred_at_jst, event_type, ref_id, on_chain_tx, record_hash, payload_json
     FROM audit_log WHERE org_id = $1`;
  if (f.from) {
    params.push(f.from.toISOString());
    sql += ` AND occurred_at_utc >= $${params.length}`;
  }
  if (f.to) {
    params.push(f.to.toISOString());
    sql += ` AND occurred_at_utc <= $${params.length}`;
  }
  if (f.eventTypes && f.eventTypes.length > 0) {
    params.push(f.eventTypes);
    sql += ` AND event_type = ANY($${params.length})`;
  }
  sql += ` ORDER BY seq ASC`;

  const rows = await db.query<{
    seq: number;
    occurred_at_utc: string;
    occurred_at_jst: string;
    event_type: string;
    ref_id: string | null;
    on_chain_tx: string | null;
    record_hash: string;
    payload_json: Json;
  }>(sql, params);

  return rows.map((r) => ({
    seq: Number(r.seq),
    occurredAtUtc: new Date(r.occurred_at_utc).toISOString(),
    occurredAtJst: r.occurred_at_jst,
    eventType: r.event_type,
    refId: r.ref_id,
    onChainTx: r.on_chain_tx,
    recordHash: r.record_hash,
    payload: r.payload_json,
  }));
}

const CSV_COLUMNS = [
  "seq",
  "occurred_at_utc",
  "occurred_at_jst",
  "event_type",
  "ref_id",
  "on_chain_tx",
  "record_hash",
  "payload_json",
] as const;

function csvEscape(v: string): string {
  if (/[",\n\r]/.test(v)) return `"${v.replace(/"/g, '""')}"`;
  return v;
}

/** CSV export (07 §7.3). payload is embedded as canonical JSON so it round-trips. */
export async function exportAuditCsv(db: Db, f: AuditExportFilter): Promise<string> {
  const rows = await exportAuditRows(db, f);
  const lines = [CSV_COLUMNS.join(",")];
  for (const r of rows) {
    lines.push(
      [
        String(r.seq),
        r.occurredAtUtc,
        r.occurredAtJst,
        r.eventType,
        r.refId ?? "",
        r.onChainTx ?? "",
        r.recordHash,
        canonicalJson(r.payload),
      ]
        .map(csvEscape)
        .join(","),
    );
  }
  return lines.join("\n");
}
