// Units and dimensions. Standard conversions exist only within one dimension.
// Packs and any cross-dimension factor are ingredient-specific, versioned rows.
import { type Micro, mulQty } from './decimal.ts';

export type Dimension = 'mass' | 'volume' | 'count';

interface UnitDef {
  dimension: Dimension;
  /**
   * Billionths of the dimension's reference unit (g, ml, each) per one of this unit. Nine places,
   * because an ounce is exactly 28.349523125 g: with fewer, 16 oz would not be exactly 1 lb.
   */
  toReference: bigint;
}

const u = (dimension: Dimension, toReference: bigint): UnitDef => ({ dimension, toReference });

export const STANDARD_UNITS: Record<string, UnitDef> = {
  g: u('mass', 1_000_000_000n),
  kg: u('mass', 1_000_000_000_000n),
  oz: u('mass', 28_349_523_125n),
  lb: u('mass', 453_592_370_000n),
  ml: u('volume', 1_000_000_000n),
  l: u('volume', 1_000_000_000_000n),
  each: u('count', 1_000_000_000n),
};

export const BASE_UNITS: Record<Dimension, string[]> = {
  mass: ['g', 'kg', 'oz', 'lb'],
  volume: ['ml', 'l'],
  count: ['each'],
};

export class UnitError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** An amount in a sentence for people: "4.2 kg", "20 L", "15" for things that are counted. */
export function plainAmount(quantity: string, unit: string): string {
  const number = quantity.replace(/\.?0+$/, '');
  return unit === 'each' ? number : `${number} ${unit === 'l' ? 'L' : unit}`;
}

export function dimensionOf(unit: string): Dimension | null {
  return STANDARD_UNITS[unit]?.dimension ?? null;
}

export interface PackConversion {
  id: string;
  fromUnit: string;
  kind: 'pack' | 'cross_dimension';
  basePerUnit: Micro;
}

/**
 * Convert an entered quantity to the ingredient's base unit.
 * Same-dimension standard units convert exactly through the reference unit; anything else needs
 * an ingredient-specific conversion row. There is never an implicit mass-to-volume conversion.
 */
export function toBase(
  qty: Micro,
  fromUnit: string,
  ingredient: { baseUnit: string; dimension: Dimension },
  conversions: PackConversion[],
): { base: Micro; conversionId: string | null } {
  if (fromUnit === ingredient.baseUnit) return { base: qty, conversionId: null };
  const from = STANDARD_UNITS[fromUnit];
  const base = STANDARD_UNITS[ingredient.baseUnit];
  if (!base) throw new UnitError('INVALID_UNIT', `Base unit "${ingredient.baseUnit}" is not a supported unit.`);
  if (from && from.dimension === base.dimension) {
    // qty * from.toReference / base.toReference, exact to 6 decimals.
    const inReference = qty * from.toReference;
    const scaled = inReference / base.toReference; // back to 6 decimals, truncated
    const remainder = inReference % base.toReference;
    const rounded = remainder * 2n >= base.toReference ? scaled + 1n : scaled;
    return { base: rounded, conversionId: null };
  }
  const row = conversions.find((c) => c.fromUnit === fromUnit);
  if (row) return { base: mulQty(qty, row.basePerUnit), conversionId: row.id };
  if (from && from.dimension !== base.dimension) {
    throw new UnitError(
      'CROSS_DIMENSION_CONVERSION_REQUIRED',
      `"${fromUnit}" measures ${from.dimension} but this ingredient is tracked by ${base.dimension}. Add an approved ingredient-specific conversion first.`,
    );
  }
  throw new UnitError('UNKNOWN_UNIT', `No conversion from "${fromUnit}" to ${ingredient.baseUnit} exists for this ingredient.`);
}
