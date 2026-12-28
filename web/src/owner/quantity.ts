// Exact quantities, read as ios/Relay/Core/Support.swift reads them. The server sends decimal strings; they
// are read, rounded and written as text here and never pass through a floating-point number.
import { t } from '../i18n.ts';

interface Decimal {
  negative: boolean;
  whole: string;
  fraction: string;
}

export interface Separators {
  decimal: string;
  group: string;
}

/** The way this browser writes numbers. Someone whose keyboard offers a comma can type "4,8". */
export function numberLocale(): string {
  return (typeof navigator === 'undefined' ? undefined : navigator.language) || 'en-US';
}

export function separators(locale: string = numberLocale()): Separators {
  let parts: Intl.NumberFormatPart[];
  try {
    parts = new Intl.NumberFormat(locale, { numberingSystem: 'latn', useGrouping: true }).formatToParts(1234567.5);
  } catch {
    parts = new Intl.NumberFormat('en-US').formatToParts(1234567.5);
  }
  return { decimal: parts.find((p) => p.type === 'decimal')?.value ?? '.', group: parts.find((p) => p.type === 'group')?.value ?? '' };
}

function decimal(text: string | null | undefined): Decimal | null {
  const found = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec((text ?? '').trim());
  if (!found) return null;
  const whole = (found[2] ?? '').replace(/^0+(?=\d)/, '');
  const fraction = found[3] ?? '';
  const zero = !/[1-9]/.test(whole + fraction);
  return { negative: found[1] === '-' && !zero, whole, fraction };
}

/** Rounds to `places`, halves to the even digit, by carrying through the digits themselves. */
function rounded(value: Decimal, places: number): Decimal {
  if (value.fraction.length <= places) return value;
  const rest = value.fraction.slice(places);
  let digits = BigInt(value.whole + value.fraction.slice(0, places));
  const half = `5${'0'.repeat(rest.length - 1)}`;
  if (rest > half || (rest === half && digits % 2n === 1n)) digits += 1n;
  const text = digits.toString().padStart(places + 1, '0');
  const whole = places ? text.slice(0, -places) : text;
  return { negative: value.negative && digits !== 0n, whole, fraction: places ? text.slice(-places) : '' };
}

function written(value: Decimal, marks: Separators, min: number, max: number, grouped: boolean): string {
  const v = rounded(value, max);
  const fraction = v.fraction.replace(/0+$/, '').padEnd(min, '0');
  const whole = grouped && marks.group ? v.whole.replace(/\B(?=(\d{3})+(?!\d))/g, marks.group) : v.whole;
  return `${v.negative ? '-' : ''}${whole}${fraction ? marks.decimal + fraction : ''}`;
}

export function isMeasured(unit: string): boolean {
  return ['kg', 'g', 'lb', 'oz', 'l', 'ml', 'L'].includes(unit);
}

export function unitLabel(unit: string): string {
  if (unit === 'l') return 'L';
  return unit === 'each' ? t('each') : unit;
}

const WEIGHTS = ['kg', 'g', 'lb', 'oz'];
const VOLUMES = ['l', 'ml'];

/** Where stock is bought by the pound, a new ingredient starts in pounds. A browser that names no region says nothing about it. */
export function usualWeight(language: string = globalThis.navigator?.language ?? ''): 'lb' | 'kg' {
  const region = language.match(/[-_]([A-Za-z]{2})(?![A-Za-z])/)?.[1]?.toUpperCase() ?? '';
  return ['US', 'PR', 'VI', 'GU', 'AS', 'MP'].includes(region) ? 'lb' : 'kg';
}

/** The units an ingredient can be tracked in. */
export const BASE_UNITS = [...WEIGHTS, ...VOLUMES, 'each'];

/**
 * What an amount of an ingredient can be entered in: its own unit first, then its pack sizes, then
 * the other weights or volumes. The server converts; stock stays in the ingredient's unit.
 */
export function entryUnits(baseUnit: string, packs: string[] = []): string[] {
  const related = [WEIGHTS, VOLUMES].find((units) => units.includes(baseUnit)) ?? [];
  return [...new Set([baseUnit, ...packs, ...related])].filter(Boolean);
}

/** The number alone, exact to three places and without zeros that say nothing: "4.85", "5". */
export function amount(text: string | null | undefined, locale?: string): string {
  const value = decimal(text);
  if (!value) return text ?? '—';
  return written(value, separators(locale), 0, 3, true);
}

/** "4.85 kg", "9 each". */
export function display(text: string | null | undefined, unit?: string | null, locale?: string): string {
  const number = amount(text, locale);
  return unit && decimal(text) ? `${number} ${unitLabel(unit)}` : number;
}

/** -1, 0 or 1; null when the text is not a number. */
export function sign(text: string | null | undefined): -1 | 0 | 1 | null {
  const value = decimal(text);
  if (!value) return null;
  if (value.negative) return -1;
  return /[1-9]/.test(value.whole + value.fraction) ? 1 : 0;
}

/** The same number without its sign, as the server writes it. */
export function magnitude(text: string): string {
  return text.trim().replace(/^[+-]/, '');
}

const PLACES = 6;
/** In millionths, the smallest amount the server keeps. */
const millionths = (text: string): bigint => {
  const value = decimal(text);
  if (!value) return 0n;
  const size = BigInt(value.whole + value.fraction.slice(0, PLACES).padEnd(PLACES, '0'));
  return value.negative ? -size : size;
};

/** Amounts in one unit added up exactly, written as the server writes them: "-0.450000". */
export function total(amounts: readonly string[]): string {
  const sum = amounts.map(millionths).reduce((all, one) => all + one, 0n);
  const digits = (sum < 0n ? -sum : sum).toString().padStart(PLACES + 1, '0');
  return `${sum < 0n ? '-' : ''}${digits.slice(0, -PLACES)}.${digits.slice(-PLACES)}`;
}

/** A change: "−0.15 kg", "+1 each". */
export function signed(text: string | null | undefined, unit?: string | null, locale?: string): string {
  const direction = sign(text);
  if (direction === null) return text ?? '—';
  const size = display(magnitude(text ?? ''), unit, locale);
  return direction === 0 ? size : `${direction < 0 ? '−' : '+'}${size}`;
}

/** A stored quantity as text to edit, without grouping. */
export function inputText(text: string, locale?: string): string {
  const value = decimal(text);
  return value ? written(value, separators(locale), 0, 6, false) : text;
}

/**
 * What a person typed, as the plain decimal string the server accepts; null when it is not one.
 * A grouping mark counts only where one belongs: "1,000.5" is a thousand and a half, while "4,8"
 * is refused rather than read as forty-eight. What could mean two amounts is refused too: "0,150"
 * is a decimal comma, and "4,850" is four thousand to one person and under five to another.
 */
export function parseInput(text: string, locale?: string): string | null {
  const marks = separators(locale);
  let plain = text.trim();
  if (marks.group && plain.includes(marks.group)) {
    const [whole = '', ...rest] = plain.split(marks.decimal);
    const groups = whole.split(marks.group);
    if (!/^[1-9]\d{0,2}$/.test(groups[0] ?? '') || groups.slice(1).some((g) => !/^\d{3}$/.test(g))) return null;
    // One comma or point, and nothing else to say which it is.
    if (groups.length === 2 && rest.length === 0 && /[.,]/.test(marks.group)) return null;
    plain = [groups.join(''), ...rest].join(marks.decimal);
  }
  plain = plain.replace(marks.decimal, '.');
  return /^\d{1,12}(\.\d{1,6})?$/.test(plain) ? plain : null;
}

/** Not a number yet, but on the way to one: "2." before "2.5", or ".5". */
export const isUnfinished = (text: string, locale?: string): boolean => parseInput(text, locale) === null && parseInput(`0${text.trim()}0`, locale) !== null;
