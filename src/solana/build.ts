import {
  PublicKey,
  TransactionMessage,
  ComputeBudgetProgram,
  AddressLookupTableAccount,
  Keypair,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";

/**
 * Canonical x402 payment message builder (05 §5.4). Produces exactly the instruction shape
 * the decoder validates: optional ComputeBudget limit/price + a single SPL TransferChecked
 * (source = agent ATA, dest = seller ATA, authority = agent wallet, feePayer = facilitator).
 */
export interface BuildPaymentArgs {
  feePayer: PublicKey;
  agentWallet: PublicKey;
  mint: PublicKey;
  sourceAta: PublicKey;
  destAta: PublicKey;
  amount: bigint;
  decimals: number;
  blockhash: string;
  computeUnitLimit?: number;
  computeUnitPriceMicro?: bigint;
  extraInstructions?: TransactionInstruction[];
  useAlt?: boolean;
}

export function buildPaymentMessageBytes(a: BuildPaymentArgs): Uint8Array {
  const ixs: TransactionInstruction[] = [];
  if (a.computeUnitLimit !== undefined) {
    ixs.push(ComputeBudgetProgram.setComputeUnitLimit({ units: a.computeUnitLimit }));
  }
  if (a.computeUnitPriceMicro !== undefined) {
    ixs.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: a.computeUnitPriceMicro }));
  }
  ixs.push(
    createTransferCheckedInstruction(
      a.sourceAta, a.mint, a.destAta, a.agentWallet, a.amount, a.decimals, [], TOKEN_PROGRAM_ID,
    ),
  );
  if (a.extraInstructions) ixs.push(...a.extraInstructions);

  let alt: AddressLookupTableAccount[] = [];
  if (a.useAlt) {
    alt = [
      new AddressLookupTableAccount({
        key: Keypair.generate().publicKey,
        state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, addresses: [a.destAta] },
      }),
    ];
  }

  const msg = new TransactionMessage({
    payerKey: a.feePayer,
    recentBlockhash: a.blockhash,
    instructions: ixs,
  }).compileToV0Message(alt);
  return msg.serialize();
}

export function ata(mint: PublicKey, owner: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(mint, owner);
}
