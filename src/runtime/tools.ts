import { z } from "zod";
import { PublicKey } from "@solana/web3.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Db } from "../db/client.js";
import type { Principal } from "../payments/orchestrator.js";
import type { SolanaRpcClient } from "./rpc-client.js";
import type { RuntimeConfig } from "./config.js";
import { ata } from "../solana/build.js";
import { formatUsdc } from "../accounting/money.js";
import { computeRollingSpend } from "../policy/spend.js";
import { loadPolicy } from "../policy/grants.js";
import { exportAuditRows } from "../audit/export.js";
import type { createSublyClient } from "../sdk/fetch.js";

type SublyClient = ReturnType<typeof createSublyClient>;

export interface ToolDeps {
  db: Db;
  rpc: SolanaRpcClient;
  client: SublyClient;
  principal: Principal;
  cfg: RuntimeConfig;
}

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });

const M2_GATE = {
  status: "not_enabled",
  gate: "M2_kamino",
  reason:
    "Kamino yield/deposit/withdraw require the real klend adapter + per-vault mainnet probe (docs/gates). " +
    "Not wired to a fake — returns gated until enabled.",
};

/**
 * Register the full agent-facing wallet surface as MCP tools. Read + payment tools are real;
 * Kamino-dependent tools open their window but return a gated result (never a fake), because
 * faking money movement would violate the non-custodial / no-mock-the-boundary invariants.
 * Human governance (SSO/RBAC/emergency stop/policy edit) is intentionally NOT exposed here —
 * that is the Control Plane (a separate admin actor), not an agent tool.
 */
export function registerWalletTools(server: McpServer, d: ToolDeps): void {
  const wallet = d.principal.walletPubkey;

  server.registerTool(
    "subly_wallet_info",
    { title: "Wallet info", description: "Agent wallet address, network and policy caps (no secrets).", inputSchema: {} },
    async () =>
      text({
        wallet,
        network: d.cfg.network,
        usdc_mint: d.cfg.usdcMint,
        per_tx_cap_usdc: formatUsdc(d.cfg.perTxCapRawUsdc),
        daily_cap_usdc: formatUsdc(d.cfg.dailyCapRawUsdc),
      }),
  );

  server.registerTool(
    "subly_balance",
    { title: "USDC balance", description: "Spendable USDC in the agent's own ATA (on-chain).", inputSchema: {} },
    async () => {
      const sourceAta = ata(new PublicKey(d.cfg.usdcMint), new PublicKey(wallet)).toBase58();
      const raw = await d.rpc.getTokenBalanceRaw(sourceAta);
      return text({ wallet, usdc_ata: sourceAta, balance_raw_usdc: raw.toString(), balance_usdc: formatUsdc(raw) });
    },
  );

  server.registerTool(
    "subly_budget",
    {
      title: "Spend budget",
      description: "Remaining rolling spend room (per policy caps) and yield budget (gated until M2).",
      inputSchema: {},
    },
    async () => {
      const now = new Date();
      const spend = await computeRollingSpend(d.db, d.principal.orgId, wallet, now);
      const policy = await loadPolicy(d.db, d.principal.policyId, d.principal.policyVersion);
      const remaining = (cap: bigint | undefined, spent: bigint) =>
        cap === undefined ? null : formatUsdc(cap > spent ? cap - spent : 0n);
      return text({
        per_tx_cap_usdc: formatUsdc(d.cfg.perTxCapRawUsdc),
        rolling_remaining: {
          daily_usdc: remaining(policy?.rollingCaps.daily, spend.day),
          weekly_usdc: remaining(policy?.rollingCaps.weekly, spend.week),
          monthly_usdc: remaining(policy?.rollingCaps.monthly, spend.month),
        },
        yield_budget: { ...M2_GATE },
      });
    },
  );

  server.registerTool(
    "subly_history",
    {
      title: "Activity history",
      description: "Recent wallet events from the append-only audit log (payments, decisions, admin actions).",
      inputSchema: { limit: z.number().int().min(1).max(100).optional().describe("max rows (default 20)") },
    },
    async ({ limit }) => {
      const rows = await exportAuditRows(d.db, { orgId: d.principal.orgId });
      const n = limit ?? 20;
      const tail = rows.slice(-n).map((r) => ({
        seq: r.seq,
        type: r.eventType,
        at_jst: r.occurredAtJst,
        ref: r.refId,
        on_chain_tx: r.onChainTx,
        payload: r.payload,
      }));
      return text({ count: tail.length, events: tail });
    },
  );

  server.registerTool(
    "subly_fetch",
    {
      title: "Autonomous fetch (pay 402)",
      description:
        "GET/POST a resource and autonomously pay any x402 (HTTP 402) charge from the agent's " +
        "wallet within policy. Returns the body on success, or a structured reason (no throw).",
      inputSchema: {
        url: z.string().describe("Resource URL"),
        method: z.string().optional(),
        body: z.string().optional(),
      },
    },
    async ({ url, method, body }) =>
      text(await d.client.fetch(url, { ...(method ? { method } : {}), ...(body ? { body } : {}) })),
  );

  // --- Kamino-dependent tools: window open, gated until the real adapter is enabled (M2) ---
  server.registerTool(
    "subly_deposit",
    { title: "Deposit to vault (M2)", description: "Deposit USDC into the Kamino vault. Gated until M2.", inputSchema: { amount_usdc: z.string() } },
    async () => text(M2_GATE),
  );
  server.registerTool(
    "subly_withdraw",
    { title: "Withdraw from vault (M2)", description: "Withdraw USDC from the Kamino vault to the agent's own ATA. Gated until M2.", inputSchema: { amount_usdc: z.string() } },
    async () => text(M2_GATE),
  );
  server.registerTool(
    "subly_pay_with_yield",
    { title: "Pay from yield (M2)", description: "Pay a 402 by realizing yield first (principal protected). Gated until M2.", inputSchema: { url: z.string() } },
    async () => text(M2_GATE),
  );
}
