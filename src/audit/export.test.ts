import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Db } from "../db/client.js";
import { appendAudit } from "./audit.js";
import { exportAuditRows, exportAuditCsv } from "./export.js";
import { exportTaxLots, type JpyRateProvider } from "./tax.js";
import { RATE_SCALE } from "../accounting/money.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const rates: JpyRateProvider = { rateScaledAt: () => 150n * RATE_SCALE }; // 150 JPY / USDC

let db: Db;
beforeEach(async () => {
  db = await Db.createInMemory();
  await db.query(`INSERT INTO orgs (org_id, name) VALUES ('o1','o1'), ('o2','o2')`);
  await appendAudit(db, { orgId: "o1", eventType: "payment", refId: "i1", payload: { wallet_pubkey: "W1", amount_raw_usdc: "100000", pay_to: "S", asset_mint: USDC }, onChainTx: "sig1", occurredAt: new Date("2026-06-29T01:00:00Z") });
  await appendAudit(db, { orgId: "o1", eventType: "yield_realize", refId: "i1", payload: { wallet_pubkey: "W1", usdc_realized_raw: "50000", asset_mint: USDC }, onChainTx: "sigR", occurredAt: new Date("2026-06-29T02:00:00Z") });
  await appendAudit(db, { orgId: "o1", eventType: "policy_decision", refId: "g1", payload: { result: "allow" }, occurredAt: new Date("2026-06-29T03:00:00Z") });
  await appendAudit(db, { orgId: "o2", eventType: "payment", refId: "x", payload: { amount_raw_usdc: "999", asset_mint: USDC }, occurredAt: new Date("2026-06-29T01:00:00Z") });
});
afterEach(async () => {
  await db.close();
});

describe("exportAuditRows", () => {
  it("returns org-scoped rows in seq order (no cross-tenant leakage)", async () => {
    const rows = await exportAuditRows(db, { orgId: "o1" });
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(rows.every((r) => r.eventType !== undefined)).toBe(true);
    // o2 data is not present
    const o2 = await exportAuditRows(db, { orgId: "o2" });
    expect(o2).toHaveLength(1);
  });

  it("filters by eventType", async () => {
    const rows = await exportAuditRows(db, { orgId: "o1", eventTypes: ["payment", "yield_realize"] });
    expect(rows.map((r) => r.eventType)).toEqual(["payment", "yield_realize"]);
  });

  it("filters by time range", async () => {
    const rows = await exportAuditRows(db, { orgId: "o1", from: new Date("2026-06-29T01:30:00Z"), to: new Date("2026-06-29T02:30:00Z") });
    expect(rows.map((r) => r.seq)).toEqual([2]);
  });
});

describe("exportAuditCsv", () => {
  it("emits a header and one line per row with round-trippable payload", async () => {
    const csv = await exportAuditCsv(db, { orgId: "o1", eventTypes: ["payment"] });
    const lines = csv.split("\n");
    expect(lines[0]).toContain("seq,occurred_at_utc");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('"{""amount_raw_usdc"":""100000""'); // canonical JSON, CSV-escaped
  });
});

describe("exportTaxLots (JPY valuation, raw integer internal)", () => {
  it("classifies and values payment + yield income at the transaction-time rate", async () => {
    const lots = await exportTaxLots(db, { orgId: "o1" }, rates);
    expect(lots).toHaveLength(2);
    const payment = lots.find((l) => l.eventType === "payment")!;
    expect(payment.category).toBe("usdc_payment_disposal");
    expect(payment.amountRawUsdc).toBe("100000");
    // 0.1 USDC * 150 JPY = 15 JPY = 15_000_000 micro-JPY
    expect(payment.jpyValueMicro).toBe("15000000");
    expect(payment.jpyValueDisplay).toBe("15.00");

    const yieldRow = lots.find((l) => l.eventType === "yield_realize")!;
    expect(yieldRow.category).toBe("yield_income");
    expect(yieldRow.jpyValueDisplay).toBe("7.50"); // 0.05 USDC * 150
  });
});
