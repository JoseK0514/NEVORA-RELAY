// What the stock and setup screens say, in the iPad app's words, and the rules behind them.
import { humanize } from '../../format.ts';
import { dateTime } from '../day/words.ts';
import { display, parseInput, sign, signed, unitLabel } from '../quantity.ts';
import type { IngredientDetail, InventoryIngredient, MenuCategory, MenuItem, ModifierRule, Movement, Recipe, SetupProgress, Station } from './types.ts';

export { dateTime };

/** From this many on, a list of ingredients is searched instead of scrolled. */
export const LONG_LIST = 12;

/** Without capitals and accents, so “jalapeno” finds “Jalapeño”. */
const plainly = (text: string): string => text.trim().normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

export function namesMatching<T>(items: readonly T[], nameOf: (item: T) => string, search: string): T[] {
  const words = plainly(search);
  return items.filter((item) => plainly(nameOf(item)).includes(words));
}

export const NOT_A_NUMBER = 'Enter a number, for example 5 or 2.5.';

// ---- Inventory

export function shownIngredients(ingredients: InventoryIngredient[], alertsOnly: boolean, search: string): InventoryIngredient[] {
  return namesMatching(ingredients, (i) => i.name, search).filter((i) => !alertsOnly || i.status !== 'ok' || i.quarantined || i.openCountId !== null);
}

export function movementTitle(movement: Movement): string {
  switch (movement.kind) {
    case 'consumption':
      return 'Used for a ticket';
    case 'receipt':
      return 'Received';
    case 'spoilage':
      return 'Waste';
    case 'opening':
      return 'Opening amount';
    case 'count_adjustment':
      return 'Count adjustment';
    case 'correction':
      return 'Correction';
    default:
      return humanize(movement.kind);
  }
}

/** Where a change came from: the ticket, what was typed, who, on which device, and when. */
export function movementTrace(movement: Movement, timeZone?: string): string {
  const parts: string[] = [];
  if (movement.orderReference) {
    let text = `Ticket #${movement.orderReference}`;
    if (movement.itemName) text += ` · ${movement.itemName}`;
    if (movement.portionNo) text += ` · portion ${movement.portionNo}`;
    const attempt = movement.attemptNumber ?? 1;
    if (attempt > 1) text += attempt > 2 ? ` · remake ${attempt - 1}` : ' · remake';
    parts.push(text);
  }
  if (movement.enteredQuantity && movement.enteredUnit && movement.kind !== 'consumption') parts.push(`Entered as ${display(movement.enteredQuantity)} ${unitLabel(movement.enteredUnit)}`);
  parts.push(movement.actor ?? 'System');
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

/** What a one-step count did, in the words of the person who counted. */
export function countSaved(result: Record<string, unknown> | undefined, unit: string): string {
  const adjustment = result?.adjustment;
  if (typeof adjustment !== 'string' || sign(adjustment) === null) return 'Count saved';
  if (sign(adjustment) === 0) return 'Count saved. It matched the books.';
  return `Count saved. On hand changed by ${signed(adjustment, unit)}.`;
}

/** The figure after a change, as the server answered it: "Stock added. 6.500 kg on hand now." */
export function withOnHand(said: string, result: Record<string, unknown> | undefined, unit: string): string {
  const onHand = result?.onHand;
  return typeof onHand === 'string' && sign(onHand) !== null ? `${said.replace(/\.$/, '')}. ${display(onHand, unit)} on hand now.` : said;
}

/** What finalizing a count in three steps did. */
export function countFinalized(result: Record<string, unknown> | undefined, unit: string): string {
  if (result?.status === 'needs_recount') return 'Stock count marked for recount. On hand stays as it was.';
  return withOnHand('Count finalized', result, unit);
}

// ---- Recipes

export function componentText(recipe: Pick<Recipe, 'components'>): string {
  return recipe.components.map((c) => `${display(c.enteredQuantity, c.enteredUnit)} ${c.ingredient}`).join(' · ');
}

export function ruleText(rule: ModifierRule): string {
  if (rule.effect !== 'adjust' || !rule.deltaBaseQuantity || !rule.ingredient) return 'No stock change';
  return `${signed(rule.deltaBaseQuantity, rule.baseUnit)} ${rule.ingredient}`;
}

// ---- Stations and menu

const PRESETS = ['Grill', 'Fryer', 'Prep', 'Pickup'];

/** The ready-made stations this restaurant does not have yet. */
export function missingPresets(stations: Station[]): string[] {
  const have = new Set(stations.map((s) => s.label.toLowerCase()));
  return PRESETS.filter((name) => !have.has(name.toLowerCase()));
}

/** What saving a dish or a category also did: orders that were waiting for it went on. */
export const withOrders = (said: string, updated: unknown): string => (typeof updated === 'number' && updated > 0 ? `${said}. ${updated === 1 ? '1 open order' : `${updated} open orders`} updated.` : said);

/** What moving a station's work did. Nothing open is worth saying too: the switch may still have changed. */
export function movedText(from: string, to: string, portions: number, future: boolean): string {
  const now = portions === 0 ? `${from} had nothing open.` : `${portions === 1 ? '1 portion' : `${portions} portions`} moved from ${from} to ${to}.`;
  return future ? `${now} New orders go to ${to} from now on.` : now;
}

export function itemTitle(item: Pick<MenuItem, 'name' | 'variationName'>): string {
  return item.variationName ? `${item.name} (${item.variationName})` : item.name;
}

const labels = (ids: string[], stations: Station[]) => ids.flatMap((id) => stations.find((s) => s.id === id)?.label ?? []).join(' + ');

export function itemStations(item: Pick<MenuItem, 'stationIds'>, stations: Station[]): string {
  const text = labels(item.stationIds, stations);
  return text ? `Stations: ${text}` : 'No station · tickets will be blocked';
}

/** Where a category's items go. */
export function categoryStations(category: MenuCategory, stations: Station[]): string {
  if (category.routed === 0) return 'No station yet · tickets will be blocked';
  if (!category.stationIds) return category.routed < category.items ? `${category.routed} of ${category.items} items have a station` : 'Its items go to different stations';
  return `Goes to ${labels(category.stationIds, stations)}`;
}

/** The chosen stations in the restaurant's own order. */
export function inOrder(chosen: ReadonlySet<string>, stations: Station[]): string[] {
  return stations.map((s) => s.id).filter((id) => chosen.has(id));
}

// ---- Setup

/** Where setup stands in one line: the kitchen first, then stock. */
export function setupSummary(setup: SetupProgress): string {
  if (setup.complete) return 'Setup is complete. The kitchen is live and stock is being tracked.';
  const count = `${setup.completedCount} of ${setup.steps.length} steps done`;
  return setup.kitchenLive ? `The kitchen is live. Stock is next: ${count}.` : count;
}

export function partTitle(part: { key: string; title: string }): string {
  if (part.key === 'kitchen') return 'Part 1 · The kitchen is live';
  if (part.key === 'stock') return 'Part 2 · Every ingredient accounted for';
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
      return '/setup/categories';
    case 'test_ticket':
      return '/setup/test-ticket';
    case 'recipes':
      return '/setup/recipes';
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
