/**
 * Test fixtures for the decoder: build a canonical x402 payment message and a matching
 * SublyPolicyContext, plus knobs to produce tampered variants for mutation testing.
 * Not a test file (no .test.ts) — imported by decoder tests and reused by later phases.
 */
import {
  PublicKey,
  Keypair,
  TransactionMessage,
  ComputeBudgetProgram,
  AddressLookupTableAccount,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import type { SublyPolicyContext } from "./types.js";
import { computePolicyContextHash } from "./sidecar.js";
import { sha256Bytes } from "./validate.js";

export const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");

export interface PaymentKeys {
  facilitator: Keypair;
  agentWallet: Keypair;
  payTo: PublicKey;
  mint: PublicKey;
  sourceAta: PublicKey;
  destAta: PublicKey;
}

export function makeKeys(): PaymentKeys {
  const facilitator = Keypair.generate();
  const agentWallet = Keypair.generate();
  const payTo = Keypair.generate().publicKey;
  const mint = USDC_MINT;
  const sourceAta = getAssociatedTokenAddressSync(mint, agentWallet.publicKey);
  const destAta = getAssociatedTokenAddressSync(mint, payTo);
  return { facilitator, agentWallet, payTo, mint, sourceAta, destAta };
}

export interface MessageParams {
  keys: PaymentKeys;
  amount: bigint;
  decimals: number;
  blockhash: string;
  feePayer?: PublicKey; // defaults to facilitator
  computeUnitLimit?: number;
  computeUnitPriceMicro?: bigint;
  sourceAta?: PublicKey; // override transfer source
  destAta?: PublicKey; // override transfer destination
  mint?: PublicKey; // override transfer mint
  authority?: PublicKey; // override transfer authority
  extraInstructions?: TransactionInstruction[];
  useAlt?: boolean;
}

const DEFAULT_BLOCKHASH = "GfVcyD4kkTrj4bKc7WA9sZCin9JDbdT4Zkd3EZD3GdfX";

export function buildPaymentMessageBytes(p: MessageParams): Uint8Array {
  const k = p.keys;
  const feePayer = p.feePayer ?? k.facilitator.publicKey;
  const ixs: TransactionInstruction[] = [];
  if (p.computeUnitLimit !== undefined) {
    ixs.push(ComputeBudgetProgram.setComputeUnitLimit({ units: p.computeUnitLimit }));
  }
  if (p.computeUnitPriceMicro !== undefined) {
    ixs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: p.computeUnitPriceMicro }));
  }
  ixs.push(
    createTransferCheckedInstruction(
      p.sourceAta ?? k.sourceAta,
      p.mint ?? k.mint,
      p.destAta ?? k.destAta,
      p.authority ?? k.agentWallet.publicKey,
      p.amount,
      p.decimals,
      [],
      TOKEN_PROGRAM_ID,
    ),
  );
  if (p.extraInstructions) ixs.push(...p.extraInstructions);

  let altAccounts: AddressLookupTableAccount[] = [];
  if (p.useAlt) {
    // Put the destination ATA into a lookup table so it is resolved via ALT, not statically.
    const table = new AddressLookupTableAccount({
      key: Keypair.generate().publicKey,
      state: {
        deactivationSlot: 2n ** 64n - 1n,
        lastExtendedSlot: 0,
        lastExtendedSlotStartIndex: 0,
        addresses: [p.destAta ?? k.destAta],
      },
    });
    altAccounts = [table];
  }

  const msg = new TransactionMessage({
    payerKey: feePayer,
    recentBlockhash: p.blockhash,
    instructions: ixs,
  }).compileToV0Message(altAccounts);
  return msg.serialize();
}

export interface ContextParams {
  keys: PaymentKeys;
  amount: bigint;
  perTxCap: bigint;
  blockhash: string;
  preparedMessageHash: string;
  network?: string;
  expiresAt?: string;
  maxUnitLimit?: number;
  maxUnitPriceMicro?: bigint;
  expectedFeePayer?: PublicKey;
  expectedSourceAta?: PublicKey;
  expectedDestAta?: PublicKey;
  expectedMint?: PublicKey;
}

export function buildContext(p: ContextParams): SublyPolicyContext {
  const k = p.keys;
  const base: Omit<SublyPolicyContext, "policyContextHash"> = {
    intentId: "intent_test_1",
    actionType: "payment",
    wallet: k.agentWallet.publicKey.toBase58(),
    network: p.network ?? "solana-mainnet",
    policyId: "p1",
    policyVersion: 1,
    grantId: "g1",
    grantVersion: 1,
    preparedMessageHash: p.preparedMessageHash,
    requestBindingHash: "rbh_test",
    expectedAssetMint: (p.expectedMint ?? k.mint).toBase58(),
    expectedAmountRawUsdc: p.amount.toString(),
    perTxCapRawUsdc: p.perTxCap.toString(),
    expectedSourceAta: (p.expectedSourceAta ?? k.sourceAta).toBase58(),
    expectedDestinationAta: (p.expectedDestAta ?? k.destAta).toBase58(),
    expectedPayTo: k.payTo.toBase58(),
    expectedFeePayer: (p.expectedFeePayer ?? k.facilitator.publicKey).toBase58(),
    computeBudgetLimits: {
      maxUnitLimit: p.maxUnitLimit ?? 200_000,
      maxUnitPriceMicroLamports: (p.maxUnitPriceMicro ?? 1_000_000n).toString(),
    },
    expiresAt: p.expiresAt ?? "2999-01-01T00:00:00.000Z",
    recentBlockhash: p.blockhash,
    lastValidBlockHeight: 1_000_000,
  };
  const policyContextHash = computePolicyContextHash({ ...base, policyContextHash: "" });
  return { ...base, policyContextHash };
}

/** Build a fully-consistent golden payment (message + matching sidecar). */
export function buildGoldenPayment(opts?: {
  amount?: bigint;
  perTxCap?: bigint;
  computeUnitLimit?: number;
  computeUnitPriceMicro?: bigint;
}): { keys: PaymentKeys; messageBytes: Uint8Array; ctx: SublyPolicyContext; blockhash: string } {
  const keys = makeKeys();
  const amount = opts?.amount ?? 100_000n; // 0.1 USDC
  const perTxCap = opts?.perTxCap ?? 1_000_000n; // 1 USDC
  const blockhash = DEFAULT_BLOCKHASH;
  const messageBytes = buildPaymentMessageBytes({
    keys,
    amount,
    decimals: 6,
    blockhash,
    computeUnitLimit: opts?.computeUnitLimit ?? 100_000,
    computeUnitPriceMicro: opts?.computeUnitPriceMicro ?? 1_000n,
  });
  const ctx = buildContext({
    keys,
    amount,
    perTxCap,
    blockhash,
    preparedMessageHash: sha256Bytes(messageBytes),
  });
  return { keys, messageBytes, ctx, blockhash };
}

export { DEFAULT_BLOCKHASH };
