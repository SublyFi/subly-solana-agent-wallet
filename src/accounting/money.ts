/**
 * Raw-integer money primitives.
 *
 * Non-negotiable invariant (CLAUDE.md / 09 §9.1 / 06 §6.3):
 *   会計は raw integer のみ（float 禁止）。 All money/share/rate arithmetic is done in
 *   integers (bigint). Floating point is never used for value. Decimal strings exist
 *   only at the display/tax boundary (formatUsdc) and are never fed back into accounting.
 *
 * Units:
 *   - USDC amounts: raw integer, 6 decimals (1 USDC = 1_000_000 raw).
 *   - Kamino vault shares: raw integer (share decimals are vault-specific; treated as raw).
 *   - Exchange rate: scaled integer, RATE_SCALE = 1e12, so rate_scaled = rate * RATE_SCALE.
 *
 * Rounding direction (06 §6.3):
 *   - Values that *increase* what the user holds  -> floor   (never over-credit).
 *   - Costs / amounts the user must *cover/pay*    -> ceil    (never under-charge).
 */

export const USDC_DECIMALS = 6;
const USDC_SCALE = 10n ** BigInt(USDC_DECIMALS);

/** Fixed-point scale for exchange rates. rate_scaled = realRate * RATE_SCALE. */
export const RATE_SCALE = 1_000_000_000_000n; // 1e12

const DECIMAL_RE = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;
const INTEGER_RE = /^-?(0|[1-9][0-9]*)$/;

/**
 * Parse a human-entered USDC decimal string into raw integer (6 decimals).
 * Display/import boundary only. Rejects anything that could silently lose precision.
 */
export function parseUsdc(input: string): bigint {
  if (typeof input !== "string" || !DECIMAL_RE.test(input)) {
    throw new Error(`parseUsdc: invalid USDC decimal string: ${JSON.stringify(input)}`);
  }
  const dot = input.indexOf(".");
  const whole = dot === -1 ? input : input.slice(0, dot);
  const frac = dot === -1 ? "" : input.slice(dot + 1);
  if (frac.length > USDC_DECIMALS) {
    throw new Error(
      `parseUsdc: too many decimals (${frac.length} > ${USDC_DECIMALS}) in ${JSON.stringify(input)}`,
    );
  }
  const fracPadded = frac.padEnd(USDC_DECIMALS, "0");
  return BigInt(whole) * USDC_SCALE + BigInt(fracPadded);
}

/** Format raw USDC integer to a fixed 6-decimal string. Display/tax only. */
export function formatUsdc(raw: bigint): string {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const whole = abs / USDC_SCALE;
  const frac = abs % USDC_SCALE;
  const fracStr = frac.toString().padStart(USDC_DECIMALS, "0");
  return `${neg ? "-" : ""}${whole.toString()}.${fracStr}`;
}

/** Coerce a bigint or integer-valued number into a raw bigint. Rejects floats/NaN. */
export function toRaw(v: bigint | number): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number") {
    if (!Number.isInteger(v)) {
      throw new Error(`toRaw: refusing non-integer number ${v} (float not allowed in accounting)`);
    }
    return BigInt(v);
  }
  throw new Error(`toRaw: unsupported type ${typeof v}`);
}

/** Serialize a raw integer for DB storage as a base-10 string (numeric/text column). */
export function toDb(raw: bigint): string {
  return raw.toString();
}

/** Parse a raw integer from a DB string. Rejects floats / non-integers. */
export function fromDb(s: string): bigint {
  if (typeof s !== "string" || !INTEGER_RE.test(s)) {
    throw new Error(`fromDb: not an integer string: ${JSON.stringify(s)}`);
  }
  return BigInt(s);
}

export function addRaw(a: bigint, b: bigint): bigint {
  return a + b;
}

/** Subtract, refusing to produce a negative (would mean spending more than held). */
export function subRaw(a: bigint, b: bigint): bigint {
  const r = a - b;
  if (r < 0n) {
    throw new Error(`subRaw: result negative (${a} - ${b}); cannot spend more than held`);
  }
  return r;
}

function assertPositiveDenom(denom: bigint): void {
  if (denom <= 0n) throw new Error(`mulDiv: denominator must be > 0 (got ${denom})`);
}

/** floor(a * b / denom) — for values that increase what the user holds. */
export function mulDivFloor(a: bigint, b: bigint, denom: bigint): bigint {
  assertPositiveDenom(denom);
  return (a * b) / denom;
}

/** ceil(a * b / denom) — for costs / amounts the user must cover. */
export function mulDivCeil(a: bigint, b: bigint, denom: bigint): bigint {
  assertPositiveDenom(denom);
  const num = a * b;
  return (num + denom - 1n) / denom;
}

/** Value (USDC raw) of `shares` at `rateScaled`. User receives -> floor. */
export function sharesToUsdcFloor(shares: bigint, rateScaled: bigint): bigint {
  return mulDivFloor(shares, rateScaled, RATE_SCALE);
}

/** Shares to redeem to cover `requiredUsdc` at `rateScaled`. Must cover cost -> ceil. */
export function usdcToSharesCeil(requiredUsdc: bigint, rateScaled: bigint): bigint {
  return mulDivCeil(requiredUsdc * RATE_SCALE, 1n, rateScaled);
}

export function isNonNegative(v: bigint): boolean {
  return v >= 0n;
}

export function assertNonNegative(v: bigint, label: string): bigint {
  if (v < 0n) throw new Error(`${label} must be non-negative (got ${v})`);
  return v;
}
