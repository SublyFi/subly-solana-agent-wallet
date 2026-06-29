import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Db } from "../db/client.js";
import { PaymentOrchestrator, type Principal } from "../payments/orchestrator.js";
import { FakeChain } from "../payments/rpc.js";
import { ata } from "../solana/build.js";
import { decodeMessage } from "../decoder/decode.js";
import { classifyInstruction } from "../decoder/programs.js";
import { createLocalOwsSigner } from "../signer/local-ows.js";
import { createSigningPolicy, createGrant } from "../policy/grants.js";
import { seedOrgAgentWallet } from "../policy/testseed.js";
import { createSublyClient, PAYMENT_SIGNATURE_HEADER, PAYMENT_RESPONSE_HEADER, type FetchFn, type HttpResponse } from "./fetch.js";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const NETWORK = "solana-mainnet";
const clock = () => new Date("2026-06-29T03:00:00.000Z");

function resp(status: number, opts: { json?: unknown; text?: string; headers?: Record<string, string> }): HttpResponse {
  return {
    status,
    json: async () => opts.json ?? {},
    text: async () => opts.text ?? "",
    headers: { get: (n) => opts.headers?.[n.toLowerCase()] ?? null },
  };
}

/** A fake HTTP x402 seller: 402 challenge first, settle-and-deliver on PAYMENT-SIGNATURE. */
function makeHttpSeller(chain: FakeChain, cfg: {
  amount: bigint; payTo: string; sellerAta: string; facilitator: string; sellerRequestId: string; body: string;
}): FetchFn {
  const challenge = {
    accepts: [{
      scheme: "exact", network: NETWORK, asset: USDC, maxAmountRequired: cfg.amount.toString(),
      payTo: cfg.payTo, payToAta: cfg.sellerAta, sellerRequestId: cfg.sellerRequestId,
      resource: { method: "GET", url: "https://api.example.com/x", bodyHash: "" }, extra: { feePayer: cfg.facilitator },
    }],
  };
  return async (_url, init) => {
    const sig = init?.headers?.[PAYMENT_SIGNATURE_HEADER];
    if (!sig) return resp(402, { json: challenge });
    const messageBytes = new Uint8Array(Buffer.from(sig, "base64"));
    const decoded = decodeMessage(messageBytes);
    if (!decoded.ok) return resp(400, {});
    const t = decoded.value.instructions.map(classifyInstruction).find((c) => c.kind === "token_transfer_checked");
    if (!t || t.kind !== "token_transfer_checked") return resp(400, {});
    if (t.transfer.destination !== cfg.sellerAta || t.transfer.amountRaw !== cfg.amount) return resp(402, {});
    const settlementSig = chain.submit(messageBytes);
    const pr = Buffer.from(JSON.stringify({ settlement_tx_signature: settlementSig, seller_request_id: cfg.sellerRequestId })).toString("base64");
    return resp(200, { text: cfg.body, headers: { [PAYMENT_RESPONSE_HEADER]: pr } });
  };
}

let db: Db;
let chain: FakeChain;
let agentKp: Keypair;
let principal: Principal;
let facilitator: string;
let sellerAta: string;
let payTo: string;
const perTxCap = 1_000_000n;

beforeEach(async () => {
  db = await Db.createInMemory();
  chain = new FakeChain();
  agentKp = Keypair.generate();
  facilitator = Keypair.generate().publicKey.toBase58();
  const payToKp = Keypair.generate();
  payTo = payToKp.publicKey.toBase58();
  sellerAta = ata(new PublicKey(USDC), payToKp.publicKey).toBase58();
  const wallet = agentKp.publicKey.toBase58();
  await seedOrgAgentWallet(db, { orgId: "o1", agentId: "a1", wallet });
  await createSigningPolicy(db, { policyId: "p", version: 1, orgId: "o1", perTxCapRawUsdc: perTxCap, assetAllowlist: [USDC], allowedActions: ["payment"], rollingCaps: { daily: 10_000_000n } });
  const g = await createGrant(db, { orgId: "o1", walletPubkey: wallet, agentId: "a1", policyId: "p", policyVersion: 1, createdBy: "admin@x" });
  principal = { orgId: "o1", agentId: "a1", walletPubkey: wallet, grantId: g.grantId, policyId: "p", policyVersion: 1 };
});
afterEach(async () => {
  await db.close();
});

function client(fetchFn: FetchFn) {
  const orchestrator = new PaymentOrchestrator(db, chain, Buffer.alloc(32, 9), clock);
  return createSublyClient({
    orchestrator, principal,
    signer: createLocalOwsSigner({ keypair: agentKp, network: NETWORK, clock }),
    network: NETWORK, usdcMint: USDC, perTxCapRawUsdc: perTxCap, fetchFn,
  });
}

describe("subly.fetch (one-call autonomous x402 pay)", () => {
  it("pays a 402 and returns the protected body", async () => {
    const fetchFn = makeHttpSeller(chain, { amount: 100_000n, payTo, sellerAta, facilitator, sellerRequestId: "r1", body: "SECRET-DATA" });
    const r = await client(fetchFn).fetch("https://api.example.com/x");
    expect(r.paid).toBe(true);
    if (r.paid) {
      expect(r.status).toBe("settled");
      expect(r.body).toBe("SECRET-DATA");
    }
  });

  it("passes through a non-402 response without paying", async () => {
    const fetchFn: FetchFn = async () => resp(200, { text: "FREE" });
    const r = await client(fetchFn).fetch("https://api.example.com/free");
    expect(r).toEqual({ paid: false, status: 200, body: "FREE" });
  });

  it("returns a structured denial (no throw) when over policy cap", async () => {
    const fetchFn = makeHttpSeller(chain, { amount: 5_000_000n, payTo, sellerAta, facilitator, sellerRequestId: "r2", body: "x" });
    const r = await client(fetchFn).fetch("https://api.example.com/expensive");
    expect(r).toEqual({ paid: false, status: "denied", detail: "policy_per_tx_cap_exceeded" });
  });
});
