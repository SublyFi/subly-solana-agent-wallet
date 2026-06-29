import type { Db } from "../db/client.js";
import type { SolanaRpc } from "./rpc.js";

export interface ReconcileResult {
  ok: boolean;
  reason?: string;
}

/**
 * On-chain settlement verification (05 §5.5). Subly does not submit the payment, so it never
 * trusts the seller's response alone: it observes the settlement tx and confirms the actual
 * transfer (mint, source ATA, seller ATA, amount, fee payer) matches the stored intent before
 * the payment can be counted as settled. Any mismatch or unconfirmed tx → not settled.
 */
export async function reconcileSettlement(
  db: Db,
  rpc: SolanaRpc,
  input: { intentId: string; orgId: string; settlementSig: string },
): Promise<ReconcileResult> {
  const obs = await rpc.getSettlement(input.settlementSig);
  if (!obs.found || !obs.confirmed) return { ok: false, reason: "settlement_unconfirmed" };
  if (!obs.transfer) return { ok: false, reason: "no_transfer_observed" };

  const rows = await db.query<{
    amount_raw_usdc: string;
    pay_to: string;
    seller_usdc_ata: string;
    source_usdc_ata: string;
    asset_mint: string;
    fee_payer_expected: string;
  }>(
    `SELECT pd.amount_raw_usdc::text AS amount_raw_usdc, pd.pay_to, pd.seller_usdc_ata,
            pd.source_usdc_ata, pd.asset_mint, ai.fee_payer_expected
     FROM payment_details pd JOIN action_intents ai ON ai.intent_id = pd.intent_id
     WHERE pd.intent_id = $1 AND pd.org_id = $2`,
    [input.intentId, input.orgId],
  );
  const d = rows[0];
  if (!d) return { ok: false, reason: "intent_not_found" };

  const t = obs.transfer;
  if (t.mint !== d.asset_mint) return { ok: false, reason: "mint_mismatch" };
  if (t.destination !== d.seller_usdc_ata) return { ok: false, reason: "destination_mismatch" };
  if (t.source !== d.source_usdc_ata) return { ok: false, reason: "source_mismatch" };
  if (t.amountRaw !== BigInt(d.amount_raw_usdc)) return { ok: false, reason: "amount_mismatch" };
  if (t.feePayer !== d.fee_payer_expected) return { ok: false, reason: "fee_payer_mismatch" };

  return { ok: true };
}
