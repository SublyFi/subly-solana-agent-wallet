#!/usr/bin/env node
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Db } from "../db/client.js";
import { loadConfigFromEnv } from "../runtime/config.js";
import { bootstrapLocalAgent } from "../runtime/bootstrap.js";
import { SolanaRpcClient } from "../runtime/rpc-client.js";
import { PaymentOrchestrator } from "../payments/orchestrator.js";
import { createLocalOwsSigner } from "../signer/local-ows.js";
import { createSublyClient, type FetchFn, type HttpResponse } from "../sdk/fetch.js";
import { registerWalletTools } from "../runtime/tools.js";

/**
 * Self-contained local Subly MCP server (stdio). Drop-in for Claude Desktop / Claude Code /
 * Cline etc. The agent's keypair lives only in the local signer; this process prepares,
 * locally signs (Layer A/B), submits to the x402 seller, and confirms settlement on-chain.
 */
async function main(): Promise<void> {
  const cfg = loadConfigFromEnv();
  mkdirSync(cfg.dataDir, { recursive: true });

  const db = await Db.open(cfg.dataDir);
  const wallet = cfg.keypair.publicKey.toBase58();
  const principal = await bootstrapLocalAgent(db, {
    walletPubkey: wallet,
    usdcMint: cfg.usdcMint,
    perTxCapRawUsdc: cfg.perTxCapRawUsdc,
    dailyCapRawUsdc: cfg.dailyCapRawUsdc,
  });

  const rpc = new SolanaRpcClient(cfg.rpcUrl);
  // Payload-encryption key derived from the secret (stable across restarts, never persisted).
  const payloadKey = createHash("sha256").update(cfg.keypair.secretKey).digest();
  const orchestrator = new PaymentOrchestrator(db, rpc, payloadKey);
  const signer = createLocalOwsSigner({ keypair: cfg.keypair, network: cfg.network });

  // Adapt global fetch (Response is structurally compatible with HttpResponse).
  const fetchFn: FetchFn = (url, init) => fetch(url, init as RequestInit) as unknown as Promise<HttpResponse>;

  const client = createSublyClient({
    orchestrator, principal, signer,
    network: cfg.network, usdcMint: cfg.usdcMint, perTxCapRawUsdc: cfg.perTxCapRawUsdc, fetchFn,
  });

  const server = new McpServer({ name: "subly", version: "0.1.0" });
  registerWalletTools(server, { db, rpc, client, principal, cfg });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  // Diagnostics go to stderr so they don't corrupt the stdio JSON-RPC stream.
  process.stderr.write(`subly mcp ready: wallet=${wallet} network=${cfg.network}\n`);
}

main().catch((e) => {
  process.stderr.write(`subly mcp fatal: ${(e as Error).message}\n`);
  process.exit(1);
});
