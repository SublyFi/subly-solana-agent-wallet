import { describe, it, expect } from "vitest";
import nacl from "tweetnacl";
import { Keypair } from "@solana/web3.js";
import { createLocalOwsSigner } from "./local-ows.js";
import { SignerRejection, type SignedActionIntent } from "./types.js";
import { buildGoldenPayment, buildPaymentMessageBytes, buildContext, makeKeys, DEFAULT_BLOCKHASH } from "../decoder/testkit.js";
import { sha256Bytes } from "../decoder/validate.js";

function intentFor(ctx: { wallet: string; intentId: string; preparedMessageHash: string; policyContextHash: string }): SignedActionIntent {
  return {
    intentId: ctx.intentId,
    action: "payment",
    wallet: ctx.wallet,
    preparedMessageHash: ctx.preparedMessageHash,
    policyContextHash: ctx.policyContextHash,
  };
}

describe("LocalOwsSigner: non-custodial invariants", () => {
  it("never exposes a private key (no getPrivateKey, secret not enumerable)", async () => {
    const { keys } = buildGoldenPayment();
    const signer = createLocalOwsSigner({ keypair: keys.agentWallet, network: "solana-mainnet" });
    expect("getPrivateKey" in signer).toBe(false);
    // No own property holds the 64-byte secret.
    const secret = keys.agentWallet.secretKey;
    for (const v of Object.values(signer as unknown as Record<string, unknown>)) {
      expect(v).not.toBe(secret);
    }
    expect(JSON.stringify(signer)).not.toContain(Buffer.from(secret).toString("base64"));
  });

  it("getPublicKey returns the wallet address only", async () => {
    const kp = Keypair.generate();
    const signer = createLocalOwsSigner({ keypair: kp, network: "solana-mainnet" });
    expect(await signer.getPublicKey()).toBe(kp.publicKey.toBase58());
  });
});

describe("LocalOwsSigner: signs only valid, in-policy payments", () => {
  it("signs a golden payment and the signature verifies against the wallet pubkey", async () => {
    const { keys, messageBytes, ctx } = buildGoldenPayment();
    const signer = createLocalOwsSigner({
      keypair: keys.agentWallet,
      network: "solana-mainnet",
      clock: () => new Date("2026-06-29T00:00:00.000Z"),
    });
    const sig = await signer.signIntent(intentFor(ctx), ctx, messageBytes);
    expect(sig).toHaveLength(64);
    const verified = nacl.sign.detached.verify(messageBytes, sig, keys.agentWallet.publicKey.toBytes());
    expect(verified).toBe(true);
  });

  it("rejects an over-cap payment before signing (policy enforced at signer)", async () => {
    const keys = makeKeys();
    const big = 5_000_000n;
    const msg = buildPaymentMessageBytes({ keys, amount: big, decimals: 6, blockhash: DEFAULT_BLOCKHASH });
    const ctx = buildContext({ keys, amount: big, perTxCap: 1_000_000n, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    const signer = createLocalOwsSigner({ keypair: keys.agentWallet, network: "solana-mainnet" });
    await expect(signer.signIntent(intentFor(ctx), ctx, msg)).rejects.toMatchObject({
      name: "SignerRejection",
      code: "amount_exceeds_cap",
    });
  });

  it("rejects a tampered message (amount mismatch) before signing", async () => {
    const keys = makeKeys();
    const msg = buildPaymentMessageBytes({ keys, amount: 999n, decimals: 6, blockhash: DEFAULT_BLOCKHASH });
    const ctx = buildContext({ keys, amount: 100n, perTxCap: 1_000_000n, blockhash: DEFAULT_BLOCKHASH, preparedMessageHash: sha256Bytes(msg) });
    const signer = createLocalOwsSigner({ keypair: keys.agentWallet, network: "solana-mainnet" });
    await expect(signer.signIntent(intentFor(ctx), ctx, msg)).rejects.toBeInstanceOf(SignerRejection);
  });

  it("does not sign once the delegation is revoked (revocation takes effect)", async () => {
    const { keys, messageBytes, ctx } = buildGoldenPayment();
    const signer = createLocalOwsSigner({
      keypair: keys.agentWallet,
      network: "solana-mainnet",
      clock: () => new Date("2026-06-29T00:00:00.000Z"),
    });
    expect(await signer.getDelegationStatus()).toBe("active");
    signer.revoke();
    expect(await signer.getDelegationStatus()).toBe("revoked");
    await expect(signer.signIntent(intentFor(ctx), ctx, messageBytes)).rejects.toMatchObject({
      code: "delegation_revoked",
    });
  });

  it("rejects when the intent's hashes disagree with the sidecar", async () => {
    const { keys, messageBytes, ctx } = buildGoldenPayment();
    const signer = createLocalOwsSigner({
      keypair: keys.agentWallet,
      network: "solana-mainnet",
      clock: () => new Date("2026-06-29T00:00:00.000Z"),
    });
    const badIntent = { ...intentFor(ctx), preparedMessageHash: "deadbeef" };
    await expect(signer.signIntent(badIntent, ctx, messageBytes)).rejects.toMatchObject({
      code: "intent_context_mismatch",
    });
  });

  it("refuses to sign for a different wallet's sidecar", async () => {
    const { messageBytes, ctx } = buildGoldenPayment();
    const otherKp = Keypair.generate();
    const signer = createLocalOwsSigner({ keypair: otherKp, network: "solana-mainnet" });
    await expect(signer.signIntent(intentFor(ctx), ctx, messageBytes)).rejects.toMatchObject({
      code: "wallet_mismatch",
    });
  });
});
