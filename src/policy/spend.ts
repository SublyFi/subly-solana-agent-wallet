import type { Db } from "../db/client.js";
import { jstWindowStarts } from "./windows.js";

/**
 * Payment audit payload contract (09 §9.9). A terminal-success payment writes an audit_log
 * row with event_type='payment' and this payload, which is the SOURCE for rolling caps and
 * velocity (they are projections of audit_log, 04 §4.7 — no separate counter is authoritative).
 * Only third-party seller outflow is recorded as a 'payment' event.
 */
export interface PaymentAuditPayload {
  wallet_pubkey: string;
  agent_id: string;
  intent_id: string;
  amount_raw_usdc: string;
  pay_to: string;
  asset_mint: string;
  [k: string]: string;
}

export interface RollingSpend {
  day: bigint;
  week: bigint;
  month: bigint;
}

/** Sum of third-party payment outflow per JST window, projected from audit_log. */
export async function computeRollingSpend(
  db: Db,
  orgId: string,
  walletPubkey: string,
  now: Date,
): Promise<RollingSpend> {
  const w = jstWindowStarts(now);
  const [day, week, month] = await Promise.all([
    sumSince(db, orgId, walletPubkey, w.day),
    sumSince(db, orgId, walletPubkey, w.week),
    sumSince(db, orgId, walletPubkey, w.month),
  ]);
  return { day, week, month };
}

async function sumSince(db: Db, orgId: string, wallet: string, jstStart: string): Promise<bigint> {
  const rows = await db.query<{ spent: string }>(
    `SELECT COALESCE(SUM((payload_json->>'amount_raw_usdc')::numeric), 0)::text AS spent
     FROM audit_log
     WHERE org_id = $1 AND event_type = 'payment'
       AND payload_json->>'wallet_pubkey' = $2
       AND occurred_at_jst >= $3`,
    [orgId, wallet, jstStart],
  );
  return BigInt(rows[0]?.spent ?? "0");
}

/** Count of payment events in the last `windowSec` (velocity), projected from audit_log. */
export async function countRecentPayments(
  db: Db,
  orgId: string,
  walletPubkey: string,
  now: Date,
  windowSec: number,
): Promise<number> {
  const sinceIso = new Date(now.getTime() - windowSec * 1000).toISOString();
  const rows = await db.query<{ c: number }>(
    `SELECT COUNT(*)::int AS c
     FROM audit_log
     WHERE org_id = $1 AND event_type = 'payment'
       AND payload_json->>'wallet_pubkey' = $2
       AND occurred_at_utc >= $3`,
    [orgId, walletPubkey, sinceIso],
  );
  return rows[0]?.c ?? 0;
}
