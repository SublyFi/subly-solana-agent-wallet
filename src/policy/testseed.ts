import type { Db } from "../db/client.js";
import { appendAudit } from "../audit/audit.js";
import type { PaymentAuditPayload } from "./spend.js";

/** Test-only seed helpers (not a .test.ts). */
export async function seedOrgAgentWallet(
  db: Db,
  opts: { orgId: string; agentId: string; wallet: string },
): Promise<void> {
  await db.query(`INSERT INTO orgs (org_id, name) VALUES ($1, $1)`, [opts.orgId]);
  await db.tx(async (tx) => {
    await tx.query(
      `INSERT INTO agents (agent_id, org_id, display_name, wallet_pubkey) VALUES ($1,$2,'agent',$3)`,
      [opts.agentId, opts.orgId, opts.wallet],
    );
    await tx.query(
      `INSERT INTO wallets (wallet_pubkey, org_id, agent_id, signer_kind) VALUES ($1,$2,$3,'local_ows')`,
      [opts.wallet, opts.orgId, opts.agentId],
    );
  });
}

/** Append a terminal-success payment audit event (the rolling/velocity projection source). */
export async function seedPaymentEvent(
  db: Db,
  opts: {
    orgId: string;
    wallet: string;
    agentId: string;
    amountRaw: bigint;
    payTo: string;
    assetMint?: string;
    occurredAt: Date;
    intentId?: string;
  },
): Promise<void> {
  const payload: PaymentAuditPayload = {
    wallet_pubkey: opts.wallet,
    agent_id: opts.agentId,
    intent_id: opts.intentId ?? `intent_${Math.random().toString(36).slice(2)}`,
    amount_raw_usdc: opts.amountRaw.toString(),
    pay_to: opts.payTo,
    asset_mint: opts.assetMint ?? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  };
  await appendAudit(db, {
    orgId: opts.orgId,
    eventType: "payment",
    refId: payload.intent_id,
    payload,
    onChainTx: `sig_${payload.intent_id}`,
    occurredAt: opts.occurredAt,
  });
}
