import { VersionedMessage, type MessageV0, type Message } from "@solana/web3.js";
import bs58 from "bs58";
import type { DecodedMessage, DecodedInstruction, DecodeOutcome } from "./types.js";
import { deny } from "./types.js";

/**
 * Deserialize raw Solana *message* bytes into a structured DecodedMessage.
 * Uses @solana/web3.js only for the wire-format deserialization (battle-tested); all
 * safety extraction/validation is Subly's own (programs.ts / validate.ts).
 *
 * Fail-closed: any deserialization error, or an unsupported shape, returns a deny.
 */
export function decodeMessage(messageBytes: Uint8Array): DecodeOutcome<DecodedMessage> {
  let msg: VersionedMessage;
  try {
    msg = VersionedMessage.deserialize(messageBytes);
  } catch (e) {
    return deny("decode_failed", `message deserialize failed: ${(e as Error).message}`);
  }

  const version = msg.version;
  if (version !== "legacy" && version !== 0) {
    return deny("unsupported_message_version", `version ${String(version)}`);
  }

  const accountKeys = staticKeys(msg).map((k) => k.toBase58());
  if (accountKeys.length === 0) return deny("decode_failed", "no account keys");

  const hasAddressTableLookups =
    version === 0 && (msg as MessageV0).addressTableLookups.length > 0;

  const numRequiredSignatures = msg.header.numRequiredSignatures;

  const signerSet = new Set<string>();
  const writableSet = new Set<string>();
  for (let i = 0; i < accountKeys.length; i++) {
    if (msg.isAccountSigner(i)) signerSet.add(accountKeys[i]!);
    if (msg.isAccountWritable(i)) writableSet.add(accountKeys[i]!);
  }

  // If ALT lookups are present we cannot resolve all accounts statically; we don't even
  // try to decode instructions — the validator rejects on the flag (fail-closed).
  let instructions: DecodedInstruction[] = [];
  if (!hasAddressTableLookups) {
    try {
      instructions = extractInstructions(msg, accountKeys, version);
    } catch (e) {
      return deny("decode_failed", `instruction decode failed: ${(e as Error).message}`);
    }
  }

  return {
    ok: true,
    value: {
      version,
      feePayer: accountKeys[0]!,
      recentBlockhash: msg.recentBlockhash,
      accountKeys,
      hasAddressTableLookups,
      numRequiredSignatures,
      signerSet,
      writableSet,
      instructions,
    },
  };
}

function staticKeys(msg: VersionedMessage) {
  if (msg.version === 0) return (msg as MessageV0).staticAccountKeys;
  return (msg as Message).accountKeys;
}

function extractInstructions(
  msg: VersionedMessage,
  accountKeys: string[],
  version: "legacy" | 0,
): DecodedInstruction[] {
  const resolve = (idx: number): string => {
    const k = accountKeys[idx];
    if (k === undefined) {
      // Index points into ALT-loaded space we cannot resolve statically.
      throw new Error(`account index ${idx} out of static range`);
    }
    return k;
  };

  if (version === 0) {
    return (msg as MessageV0).compiledInstructions.map((ci) => ({
      programId: resolve(ci.programIdIndex),
      accounts: ci.accountKeyIndexes.map(resolve),
      data: Uint8Array.from(ci.data),
    }));
  }
  return (msg as Message).instructions.map((ci) => ({
    programId: resolve(ci.programIdIndex),
    accounts: ci.accounts.map(resolve),
    data: bs58.decode(ci.data),
  }));
}
