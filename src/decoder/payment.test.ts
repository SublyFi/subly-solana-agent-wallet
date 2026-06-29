import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  createTransferCheckedInstruction,
  createApproveInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { validatePaymentMessage } from "./validate.js";
import { sha256Bytes } from "./validate.js";
import {
  buildGoldenPayment,
  buildPaymentMessageBytes,
  buildContext,
  makeKeys,
  DEFAULT_BLOCKHASH,
  USDC_MINT,
} from "./testkit.js";

const NOW = new Date("2026-06-29T00:00:00.000Z");
const OPTS = { now: NOW, network: "solana-mainnet" };

describe("GOLDEN: a correct x402 payment validates", () => {
  it("accepts and extracts the transfer", () => {
    const { messageBytes, ctx } = buildGoldenPayment();
    const r = validatePaymentMessage(messageBytes, ctx, OPTS);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.transfer.amountRaw).toBe(100_000n);
      expect(r.value.transfer.mint).toBe(USDC_MINT.toBase58());
      expect(r.value.compute.unitLimit).toBe(100_000);
    }
  });

  it("accepts a payment with no compute budget instructions", () => {
    const keys = makeKeys();
    const blockhash = DEFAULT_BLOCKHASH;
    const messageBytes = buildPaymentMessageBytes({ keys, amount: 50_000n, decimals: 6, blockhash });
    const ctx = buildContext({
      keys,
      amount: 50_000n,
      perTxCap: 1_000_000n,
      blockhash,
      preparedMessageHash: sha256Bytes(messageBytes),
    });
    expect(validatePaymentMessage(messageBytes, ctx, OPTS).ok).toBe(true);
  });
});

/**
 * Mutation helper: build a tampered message and a sidecar whose preparedMessageHash matches
 * the tampered bytes (simulating a backend that produced a consistent message+hash), while
 * the expected_* intent stays honest. This proves the signer independently re-derives intent
 * from the bytes and refuses on mismatch (defense in depth, not just hash trust).
 */
function expectDeny(
  messageBytes: Uint8Array,
  ctx: ReturnType<typeof buildContext>,
  code: string,
  opts = OPTS,
) {
  const r = validatePaymentMessage(messageBytes, ctx, opts);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.code).toBe(code);
}

describe("MUTATION matrix: every tampered tx is rejected fail-closed", () => {
  const honestAmount = 100_000n;
  const cap = 1_000_000n;

  it("1. amount tampered -> amount_mismatch", () => {
    const keys = makeKeys();
    const msg = buildPaymentMessageBytes({ keys, amount: 999_999n, decimals: 6, blockhash: DEFAULT_BLOCKHASH });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "amount_mismatch");
  });

  it("2. seller (destination) ATA tampered -> destination_ata_mismatch", () => {
    const keys = makeKeys();
    const evilDest = getAssociatedTokenAddressSync(USDC_MINT, Keypair.generate().publicKey);
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, destAta: evilDest });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "destination_ata_mismatch");
  });

  it("3. fee payer tampered -> fee_payer_mismatch", () => {
    const keys = makeKeys();
    const evilPayer = Keypair.generate().publicKey;
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, feePayer: evilPayer });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "fee_payer_mismatch");
  });

  it("4. mint tampered -> mint_mismatch", () => {
    const keys = makeKeys();
    const evilMint = Keypair.generate().publicKey;
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, mint: evilMint });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "mint_mismatch");
  });

  it("5. compute budget over limit -> compute_budget_exceeded", () => {
    const keys = makeKeys();
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, computeUnitLimit: 2_000_000 });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg), maxUnitLimit: 200_000 });
    expectDeny(msg, ctx, "compute_budget_exceeded");
  });

  it("6. additional token transfer -> extra_token_transfer", () => {
    const keys = makeKeys();
    const extraDest = getAssociatedTokenAddressSync(USDC_MINT, Keypair.generate().publicKey);
    const extra = createTransferCheckedInstruction(
      keys.sourceAta, keys.mint, extraDest, keys.agentWallet.publicKey, 1n, 6, [], TOKEN_PROGRAM_ID,
    );
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, extraInstructions: [extra] });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "extra_token_transfer");
  });

  it("7. address lookup table swap -> address_table_lookup_present", () => {
    const keys = makeKeys();
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, useAlt: true });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "address_table_lookup_present");
  });

  it("8a. blockhash tampered -> blockhash_mismatch", () => {
    const keys = makeKeys();
    const otherBlockhash = Keypair.generate().publicKey.toBase58();
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: otherBlockhash });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "blockhash_mismatch");
  });

  it("8b. expired intent -> expired", () => {
    const keys = makeKeys();
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg), expiresAt: "2020-01-01T00:00:00.000Z" });
    expectDeny(msg, ctx, "expired");
  });

  it("9. unknown program instruction -> unknown_program", () => {
    const keys = makeKeys();
    const evil = new TransactionInstruction({
      programId: Keypair.generate().publicKey,
      keys: [],
      data: Buffer.from([1, 2, 3]),
    });
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, extraInstructions: [evil] });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "unknown_program");
  });
});

describe("additional safety boundaries", () => {
  const honestAmount = 100_000n;
  const cap = 1_000_000n;

  it("amount within intent but over per-tx cap -> amount_exceeds_cap", () => {
    const keys = makeKeys();
    const big = 2_000_000n;
    const msg = buildPaymentMessageBytes({ keys, amount: big, decimals: 6, blockhash: DEFAULT_BLOCKHASH });
    // honest backend requests a payment that exceeds the LOCAL per-tx cap
    const ctx = buildContext({ keys, amount: big, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "amount_exceeds_cap");
  });

  it("disallowed SPL instruction (Approve) -> disallowed_instruction", () => {
    const keys = makeKeys();
    const approve = createApproveInstruction(keys.sourceAta, Keypair.generate().publicKey, keys.agentWallet.publicKey, 1n, [], TOKEN_PROGRAM_ID);
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, extraInstructions: [approve] });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "disallowed_instruction");
  });

  it("fee payer also being the transfer authority -> fee_payer_holds_authority", () => {
    const keys = makeKeys();
    // fee payer == agent wallet == authority (privilege separation broken)
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, feePayer: keys.agentWallet.publicKey });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg), expectedFeePayer: keys.agentWallet.publicKey });
    expectDeny(msg, ctx, "fee_payer_holds_authority");
  });

  it("source ATA tampered -> source_ata_mismatch", () => {
    const keys = makeKeys();
    const evilSource = getAssociatedTokenAddressSync(USDC_MINT, Keypair.generate().publicKey);
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, sourceAta: evilSource });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "source_ata_mismatch");
  });

  it("agent wallet not a signer -> wallet_not_signer", () => {
    const keys = makeKeys();
    const otherAuthority = Keypair.generate().publicKey;
    const msg = buildPaymentMessageBytes({ keys, amount: honestAmount, decimals: 6, blockhash: DEFAULT_BLOCKHASH, authority: otherAuthority });
    const ctx = buildContext({ keys, amount: honestAmount, perTxCap: cap, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    expectDeny(msg, ctx, "wallet_not_signer");
  });

  it("message bytes tampered without updating preparedMessageHash -> prepared_message_hash_mismatch", () => {
    const { ctx } = buildGoldenPayment();
    const keys2 = makeKeys();
    const tampered = buildPaymentMessageBytes({ keys: keys2, amount: 100_000n, decimals: 6, blockhash: DEFAULT_BLOCKHASH });
    expectDeny(tampered, ctx, "prepared_message_hash_mismatch");
  });

  it("sidecar expected_* tampered after hashing -> policy_context_hash_mismatch", () => {
    const { messageBytes, ctx } = buildGoldenPayment();
    const tamperedCtx = { ...ctx, expectedAmountRawUsdc: "1" };
    expectDeny(messageBytes, tamperedCtx, "policy_context_hash_mismatch");
  });

  it("wrong network -> network_mismatch", () => {
    const { messageBytes, ctx } = buildGoldenPayment();
    expectDeny(messageBytes, ctx, "network_mismatch", { now: NOW, network: "solana-devnet" });
  });
});
