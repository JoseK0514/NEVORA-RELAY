// Exact decimal quantities. Storage is numeric(18,6); arithmetic here uses integer micro-units
// (BigInt) so no binary floating point ever touches a stock quantity.

export const SCALE = 6;
const FACTOR = 1_000_000n;
const MAX_ABS = 999_999_999_999n * FACTOR; // numeric(18,6) integer part limit

export type Micro = bigint;

export class QuantityError extends Error {
  readonly code = 'INVALID_QUANTITY';
}

// No leading zeros: "0150" is a mistyped "0,150" far more often than it is 150.
const PATTERN = /^-?(0|[1-9]\d{0,11})(\.\d{1,6})?$/;

/** Parse a decimal string. Rejects numbers, exponents, NaN/Infinity, more than 6 decimals and out-of-range values. */
export function parseQty(input: unknown, opts: { allowNegative?: boolean; allowZero?: boolean } = {}): Micro {
  if (typeof input !== 'string') throw new QuantityError('Quantity must be a decimal string.');
  const s = input.trim();
  if (!PATTERN.test(s)) throw new QuantityError(`"${input}" is not a valid quantity (up to 12 digits and 6 decimals).`);
  const neg = s.startsWith('-');
  const [intPart = '0', frac = ''] = (neg ? s.slice(1) : s).split('.');
  let v = BigInt(intPart) * FACTOR + BigInt(frac.padEnd(SCALE, '0'));
  if (neg) v = -v;
  if (v > MAX_ABS || v < -MAX_ABS) throw new QuantityError('Quantity is out of range.');
  if (v < 0n && !opts.allowNegative) throw new QuantityError('Quantity cannot be negative.');
  if (v === 0n && opts.allowZero === false) throw new QuantityError('Quantity must be greater than zero.');
  return v;
}

/** Canonical fixed 6-decimal string, the same form PostgreSQL numeric(18,6) returns. */
export function formatQty(v: Micro): string {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const s = `${abs / FACTOR}.${(abs % FACTOR).toString().padStart(SCALE, '0')}`;
  return neg ? `-${s}` : s;
}

/** From a trusted database numeric string. */
export function fromDb(v: string | null | undefined): Micro {
  if (v === null || v === undefined) return 0n;
  return parseQty(v, { allowNegative: true });
}

/** Multiply two 6-decimal quantities, rounding half away from zero to 6 decimals. */
export function mulQty(a: Micro, b: Micro): Micro {
  const p = a * b;
  const neg = p < 0n;
  const abs = neg ? -p : p;
  const q = (abs + FACTOR / 2n) / FACTOR;
  return neg ? -q : q;
}

export function isWhole(v: Micro): boolean {
  return v % FACTOR === 0n;
}

export function wholeUnits(v: Micro): number {
  return Number(v / FACTOR);
}

export const ONE: Micro = FACTOR;
export const ZERO: Micro = 0n;
