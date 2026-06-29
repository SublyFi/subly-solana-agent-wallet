import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { parseUsdc } from "../accounting/money.js";

export interface RuntimeConfig {
  keypair: Keypair;
  rpcUrl: string;
  network: string;
  usdcMint: string;
  perTxCapRawUsdc: bigint;
  dailyCapRawUsdc: bigint;
  dataDir: string;
}

const MAINNET_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/** Load an ed25519 keypair from a solana-keygen JSON file (array of 64 bytes). */
export function loadKeypair(path: string): Keypair {
  const raw = JSON.parse(readFileSync(path, "utf8")) as number[];
  if (!Array.isArray(raw) || raw.length !== 64) {
    throw new Error(`keypair file ${path} must be a JSON array of 64 bytes`);
  }
  return Keypair.fromSecretKey(Uint8Array.from(raw));
}

export function loadConfigFromEnv(env: NodeJS.ProcessEnv = process.env): RuntimeConfig {
  const keypairPath = env.SUBLY_AGENT_KEYPAIR_PATH;
  if (!keypairPath) {
    throw new Error(
      "SUBLY_AGENT_KEYPAIR_PATH is required (path to a solana-keygen JSON keypair the agent signs with)",
    );
  }
  return {
    keypair: loadKeypair(keypairPath),
    rpcUrl: env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com",
    network: env.SUBLY_NETWORK ?? "solana-mainnet",
    usdcMint: env.SUBLY_USDC_MINT ?? MAINNET_USDC,
    perTxCapRawUsdc: parseUsdc(env.SUBLY_PER_TX_CAP_USDC ?? "1"),
    dailyCapRawUsdc: parseUsdc(env.SUBLY_DAILY_CAP_USDC ?? "10"),
    dataDir: env.SUBLY_DATA_DIR ?? join(homedir(), ".subly", "data"),
  };
}
