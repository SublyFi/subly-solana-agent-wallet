import type { Db } from "../db/client.js";
import { exportAuditRows } from "./export.js";
import { mulDivFloor, RATE_SCALE } from "../accounting/money.js";

/**
 * JPY rate source (07 §7.4): JPY per 1 USDC, scaled by RATE_SCALE, at a transaction time.
 * Production wires this to a fixed, documented rate feed; the rounding rule is fixed here.
 */
export interface JpyRateProvider {
  rateScaledAt(assetMint: string, atUtc: Date): bigint;
}

export type TaxCategory = "usdc_payment_disposal" | "yield_income" | "crypto_swap" | "withdraw";

export interface TaxLotRow {
  seq: number;
  occurredAtJst: string;
  eventType: string;
  category: TaxCategory;
  assetMint: string;
  amountRawUsdc: string; // raw integer (internal source of truth)
  jpyRateScaled: string;
  jpyValueMicro: string; // raw integer JPY * 1e6 (no float)
  jpyValueDisplay: string; // for accountant-facing CSV, 2 dp
}

const EVENT_CATEGORY: Record<string, { category: TaxCategory; amountField: string } | undefined> = {
  payment: { category: "usdc_payment_disposal", amountField: "amount_raw_usdc" },
  yield_realize: { category: "yield_income", amountField: "usdc_realized_raw" },
};

/** Format micro-JPY (1e-6 JPY) to a 2-decimal yen display string (display only, never re-ingested). */
function formatJpyMicro(micro: bigint): string {
  const neg = micro < 0n;
  const abs = neg ? -micro : micro;
  const yen = abs / 1_000_000n;
  const frac2 = (abs % 1_000_000n) / 10_000n; // 2 dp
  return `${neg ? "-" : ""}${yen.toString()}.${frac2.toString().padStart(2, "0")}`;
}

/**
 * Tax/accounting export (07 §7.4): taxable events with JPY valuation at the transaction-time
 * rate. All arithmetic is raw integer; JPY display is derived only at the boundary.
 */
export async function exportTaxLots(
  db: Db,
  f: { orgId: string; from?: Date; to?: Date },
  rates: JpyRateProvider,
): Promise<TaxLotRow[]> {
  const rows = await exportAuditRows(db, {
    orgId: f.orgId,
    ...(f.from ? { from: f.from } : {}),
    ...(f.to ? { to: f.to } : {}),
    eventTypes: Object.keys(EVENT_CATEGORY),
  });

  const out: TaxLotRow[] = [];
  for (const r of rows) {
    const meta = EVENT_CATEGORY[r.eventType];
    if (!meta) continue;
    const payload = r.payload as Record<string, unknown>;
    const amountStr = payload[meta.amountField];
    const assetMint = (payload["asset_mint"] as string) ?? "USDC";
    if (typeof amountStr !== "string") continue;
    const amountRaw = BigInt(amountStr);
    const rateScaled = rates.rateScaledAt(assetMint, new Date(r.occurredAtUtc));
    // micro-JPY = amountRawUsdc (1e-6 USDC) * (JPY/USDC * RATE_SCALE) / RATE_SCALE
    const jpyValueMicro = mulDivFloor(amountRaw, rateScaled, RATE_SCALE);
    out.push({
      seq: r.seq,
      occurredAtJst: r.occurredAtJst,
      eventType: r.eventType,
      category: meta.category,
      assetMint,
      amountRawUsdc: amountRaw.toString(),
      jpyRateScaled: rateScaled.toString(),
      jpyValueMicro: jpyValueMicro.toString(),
      jpyValueDisplay: formatJpyMicro(jpyValueMicro),
    });
  }
  return out;
}
