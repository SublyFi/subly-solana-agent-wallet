import type { DecodedInstruction, TokenTransfer, ComputeBudgetSettings } from "./types.js";

/**
 * Program registry (03 §3.11.2). default-deny: only program ids and instruction layouts
 * registered here are decoded; everything else is rejected by the validator as
 * unknown_program / disallowed_instruction. Adding a capability = registering here, never
 * loosening the default.
 */
export const SPL_TOKEN_PROGRAM_ID = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";

export type ClassifiedInstruction =
  | { kind: "compute_budget"; setting: ComputeBudgetSettings }
  | { kind: "token_transfer_checked"; transfer: TokenTransfer }
  | { kind: "unknown_program"; programId: string }
  | { kind: "disallowed"; detail: string };

function readU32LE(d: Uint8Array, off: number): number {
  if (off + 4 > d.length) throw new RangeError("u32 out of range");
  return d[off]! | (d[off + 1]! << 8) | (d[off + 2]! << 16) | (d[off + 3]! * 0x1000000);
}

function readU64LE(d: Uint8Array, off: number): bigint {
  if (off + 8 > d.length) throw new RangeError("u64 out of range");
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(d[off + i]!);
  return v;
}

/** ComputeBudget instructions: only SetComputeUnitLimit(2)/SetComputeUnitPrice(3) allowed. */
function classifyComputeBudget(ix: DecodedInstruction): ClassifiedInstruction {
  const d = ix.data;
  if (d.length < 1) return { kind: "disallowed", detail: "empty compute budget ix" };
  const disc = d[0]!;
  try {
    if (disc === 2) {
      return { kind: "compute_budget", setting: { unitLimit: readU32LE(d, 1) } };
    }
    if (disc === 3) {
      return { kind: "compute_budget", setting: { unitPriceMicroLamports: readU64LE(d, 1) } };
    }
  } catch {
    return { kind: "disallowed", detail: "malformed compute budget ix" };
  }
  return { kind: "disallowed", detail: `compute budget discriminator ${disc} not allowed` };
}

/** SPL Token: only TransferChecked(12) allowed. Transfer/Approve/Close/SetAuthority denied. */
function classifyToken(ix: DecodedInstruction): ClassifiedInstruction {
  const d = ix.data;
  if (d.length < 1) return { kind: "disallowed", detail: "empty token ix" };
  const disc = d[0]!;
  if (disc !== 12) {
    return { kind: "disallowed", detail: `spl-token instruction ${disc} not allowed (require TransferChecked)` };
  }
  // TransferChecked: [12][amount u64][decimals u8]; accounts [source, mint, dest, authority, ...]
  if (d.length < 10) return { kind: "disallowed", detail: "truncated TransferChecked data" };
  if (ix.accounts.length < 4) return { kind: "disallowed", detail: "TransferChecked needs >=4 accounts" };
  let amountRaw: bigint;
  try {
    amountRaw = readU64LE(d, 1);
  } catch {
    return { kind: "disallowed", detail: "bad TransferChecked amount" };
  }
  const decimals = d[9]!;
  return {
    kind: "token_transfer_checked",
    transfer: {
      source: ix.accounts[0]!,
      mint: ix.accounts[1]!,
      destination: ix.accounts[2]!,
      authority: ix.accounts[3]!,
      amountRaw,
      decimals,
    },
  };
}

export function classifyInstruction(ix: DecodedInstruction): ClassifiedInstruction {
  switch (ix.programId) {
    case COMPUTE_BUDGET_PROGRAM_ID:
      return classifyComputeBudget(ix);
    case SPL_TOKEN_PROGRAM_ID:
      return classifyToken(ix);
    default:
      return { kind: "unknown_program", programId: ix.programId };
  }
}
