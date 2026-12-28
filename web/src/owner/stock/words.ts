// What the stock and setup screens say, in the iPad app's words, and the rules behind them.
import { t } from '../../i18n.ts';
import { humanize } from '../../format.ts';
import { dateTime, remakeName } from '../day/words.ts';
import { display, magnitude, parseInput, sign, signed, unitLabel } from '../quantity.ts';
import type { IngredientDetail, InventoryIngredient, MenuItem, ModifierRule, Movement, Recipe, SetupProgress, Station } from './types.ts';

export { dateTime };

/** From this many on, a list of ingredients is searched instead of scrolled. */
export const LONG_LIST = 12;

/** Without capitals and accents, so “jalapeno” finds “Jalapeño”. */
export const plainly = (text: string): string => text.trim().normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

export function namesMatching<T>(items: readonly T[], nameOf: (item: T) => string, search: string): T[] {
  const words = plainly(search);
  return items.filter((item) => plainly(nameOf(item)).includes(words));
}

export const notANumber = (): string => t('Enter a number, for example 5 or 2.5.');

// ---- Inventory

const URGENCY: Record<string, number> = { negative: 0, low: 1 };
const urgency = ({ status, quarantined }: InventoryIngredient): number | null => URGENCY[status] ?? (quarantined ? 2 : null);

/** What to look at first: below zero, then running low, then what a recovery left to review. */
export const checkFirst = (ingredients: InventoryIngredient[]): InventoryIngredient[] => [0, 1, 2].flatMap((level) => ingredients.filter((i) => urgency(i) === level));

/** The rest, by name as the server sends them. */
export const theRest = (ingredients: InventoryIngredient[]): InventoryIngredient[] => ingredients.filter((i) => urgency(i) === null);

/** What there is of an ingredient, in one line. */
export function stockLine({ onHand, reserved, available, status, baseUnit, openCountId }: Pick<InventoryIngredient, 'onHand' | 'reserved' | 'available' | 'status' | 'baseUnit' | 'openCountId'>): string {
  const parts = [t('%@ on hand', display(onHand, baseUnit))];
  if (sign(reserved) !== 0) {
    parts.push(t('%@ held for tickets', display(reserved, baseUnit)));
    // More is promised than there is: without this, “Below zero” stands beside an amount that is not.
    if (status === 'negative' && sign(available) === -1) parts.push(t('%@ short', display(magnitude(available), baseUnit)));
  }
  if (openCountId) parts.push(t('count in progress'));
  return parts.join(' · ');
}

export function movementTitle(movement: { kind: string }): string {
  switch (movement.kind) {
    case 'consumption':
      return t('Used for a ticket');
    case 'receipt':
      return t('Received');
    case 'spoilage':
      return t('Waste');
    case 'opening':
      return t('Opening amount');
    case 'count_adjustment':
      return t('Count adjustment');
    case 'correction':
      return t('Correction');
    case 'recovery_adjustment':
      return t('Recovery adjustment');
    default:
      return humanize(movement.kind);
  }
}

/** Where a change came from: the ticket, what was typed, who, on which device, and when. */
export function movementTrace(movement: Movement, timeZone?: string): string {
  const parts: string[] = [];
  if (movement.orderReference) {
    let text = t('Ticket #%@', movement.orderReference);
    if (movement.itemName) text += ` · ${movement.itemName}`;
    if (movement.portionNo) text += ` · ${t('portion %lld', movement.portionNo)}`;
    const attempt = movement.attemptNumber ?? 1;
    if (attempt > 1) text += ` · ${remakeName(attempt)}`;
    parts.push(text);
  }
  if (movement.enteredQuantity && movement.enteredUnit && movement.kind !== 'consumption') parts.push(t('Entered as %@', `${display(movement.enteredQuantity)} ${unitLabel(movement.enteredUnit)}`));
  parts.push(movement.actor === 'Deleted account' ? t('Deleted account') : (movement.actor ?? t('System')));
  if (movement.device) parts.push(movement.device);
  parts.push(dateTime(movement.occurredAt, timeZone));
  return parts.join(' · ');
}

/** A delivery, waste or opening amount that has not been reversed and is not itself a reversal. */
export function canReverse(movement: Movement): boolean {
  return ['receipt', 'spoilage', 'opening'].includes(movement.kind) && !movement.correctedByMovementId && !movement.correctsMovementId;
}

export interface History {
  movements: Movement[];
  /** Ask for entries before this one; null when the oldest is here. */
  next: number | null;
}

type HistoryPage = Pick<IngredientDetail, 'movements' | 'nextBeforeSequence'>;

/**
 * The newest page read again, on top of the older pages already open. An entry reversed since
 * then is marked from the reversal itself, so an older page never offers to reverse it twice.
 */
export function withNewest(held: History, page: HistoryPage): History {
  const known = new Set(held.movements.map((m) => m.id));
  // Nothing in common: more happened in between than one page holds, so start again from it.
  if (!page.movements.some((m) => known.has(m.id))) return { movements: page.movements, next: page.nextBeforeSequence };
  return { movements: joined(page.movements, held.movements), next: held.next };
}

export function withOlder(held: History, page: HistoryPage): History {
  return { movements: joined(held.movements, page.movements), next: page.nextBeforeSequence };
}

function joined(newer: Movement[], older: Movement[]): Movement[] {
  const seen = new Set(newer.map((m) => m.id));
  const all = [...newer, ...older.filter((m) => !seen.has(m.id))].sort((a, b) => b.sequence - a.sequence);
  const reversedBy = new Map(all.filter((m) => m.correctsMovementId).map((m) => [m.correctsMovementId, m.id]));
  return all.map((m) => (!m.correctedByMovementId && reversedBy.has(m.id) ? { ...m, correctedByMovementId: reversedBy.get(m.id) ?? null } : m));
}

/** What a count did, in the words of the person who counted. */
export function countSaved(result: Record<string, unknown> | undefined, unit: string): string {
  const adjustment = result?.adjustment;
  if (typeof adjustment !== 'string' || sign(adjustment) === null) return t('Count saved');
  if (sign(adjustment) === 0) return t('Count saved. It matched.');
  return t('Count saved. On hand changed by %@.', signed(adjustment, unit));
}

/** The figure after a change, as the server answered it: "Stock added. 6.500 kg on hand now." */
export function withOnHand(said: string, result: Record<string, unknown> | undefined, unit: string): string {
  const onHand = result?.onHand;
  return typeof onHand === 'string' && sign(onHand) !== null ? `${said.replace(/\.$/, '')}. ${t('%@ on hand now.', display(onHand, unit))}` : said;
}

/** What finalizing a count did that was waiting for it. */
export function countFinalized(result: Record<string, unknown> | undefined, unit: string): string {
  if (result?.status === 'needs_recount') return t('Stock count marked for recount. On hand stays as it was.');
  return withOnHand(t('Count finalized'), result, unit);
}

// ---- Recipes

export function componentText(recipe: Pick<Recipe, 'components'>): string {
  return recipe.components.map((c) => `${display(c.enteredQuantity, c.enteredUnit)} ${c.ingredient}`).join(' · ');
}

export function ruleText(rule: ModifierRule): string {
  if (rule.effect !== 'adjust' || !rule.deltaBaseQuantity || !rule.ingredient) return t('No stock change');
  return `${signed(rule.deltaBaseQuantity, rule.baseUnit)} ${rule.ingredient}`;
}

// ---- Stations and menu

const presets = (): [english: string, name: string][] => [
  ['Grill', t('Grill')],
  ['Fryer', t('Fryer')],
  ['Prep', t('Prep')],
  ['Pickup', t('Pickup')],
];

/** The ready-made stations this restaurant does not have yet, under either name: a “Grill” is not offered again as “Parrilla”. */
export function missingPresets(stations: Station[]): string[] {
  const have = new Set(stations.map((s) => s.label.toLowerCase()));
  return presets().flatMap(([english, name]) => (have.has(english.toLowerCase()) || have.has(name.toLowerCase()) ? [] : [name]));
}

/** What saving a dish or a category also did: orders that were waiting for it went on. */
export const withOrders = (said: string, updated: unknown): string => (typeof updated === 'number' && updated > 0 ? `${said}. ${updated === 1 ? t('1 open order updated.') : t('%lld open orders updated.', updated)}` : said);

/** What moving a station's work did. Nothing open is worth saying too: the switch may still have changed. */
export function movedText(from: string, to: string, portions: number, future: boolean): string {
  const now = portions === 0 ? t('%@ had nothing open.', from) : portions === 1 ? t('1 portion moved from %@ to %@.', from, to) : t('%lld portions moved from %@ to %@.', portions, from, to);
  return future ? `${now} ${t('New orders go to %@ from now on.', to)}` : now;
}

export function itemTitle(item: Pick<MenuItem, 'name' | 'variationName'>): string {
  return item.variationName ? `${item.name} (${item.variationName})` : item.name;
}

/** The chosen stations in the restaurant's own order. */
export function inOrder(chosen: ReadonlySet<string>, stations: Station[]): string[] {
  return stations.map((s) => s.id).filter((id) => chosen.has(id));
}

// ---- Setup

/** Where setup stands in one line: the kitchen first, then stock. */
export function setupSummary(setup: SetupProgress): string {
  if (setup.complete) return t('Setup is complete. The kitchen is live and stock is being tracked.');
  const { completedCount: done, steps } = setup;
  return setup.kitchenLive ? t('The kitchen is live. Stock is next: %lld of %lld steps done.', done, steps.length) : t('%lld of %lld steps done', done, steps.length);
}

export function partTitle(part: { key: string; title: string }): string {
  if (part.key === 'kitchen') return t('Part 1 · The kitchen is live');
  if (part.key === 'stock') return t('Part 2 · Every ingredient accounted for');
  return part.title;
}

/** The screen where a step is done. */
export function stepAddress(key: string): string {
  switch (key) {
    case 'pos_connect':
    case 'pos_map':
    case 'menu':
      return '/setup/pos';
    case 'stations':
      return '/setup/stations';
    case 'routing':
      return '/menu';
    case 'test_ticket':
      return '/setup/test-ticket';
    case 'recipes':
      return '/menu?show=without-recipe';
    case 'opening_count':
      return '/setup/opening-count';
    case 'team':
      return '/setup/team';
    case 'device':
      return '/setup/devices';
    default:
      return '/setup/restaurant';
  }
}

export interface CountLines {
  counts: { ingredientId: string; observedQuantity: string; unit: string }[];
  /** Lines with something typed that is not a number. */
  invalid: string[];
}

/** What was typed in the opening count, ready to send. A line left empty is not counted. */
export function countLines(ingredients: Pick<InventoryIngredient, 'id' | 'baseUnit'>[], typed: Readonly<Record<string, string>>, locale?: string): CountLines {
  const lines: CountLines = { counts: [], invalid: [] };
  for (const ingredient of ingredients) {
    const text = typed[ingredient.id]?.trim();
    if (!text) continue;
    const observedQuantity = parseInput(text, locale);
    if (observedQuantity === null) lines.invalid.push(ingredient.id);
    else lines.counts.push({ ingredientId: ingredient.id, observedQuantity, unit: ingredient.baseUnit });
  }
  return lines;
}
