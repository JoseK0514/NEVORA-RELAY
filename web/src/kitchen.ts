// How the kitchen screens put a ticket's portions together. The same rules as
// ios/Relay/Core/KitchenWork.swift, and tested against the same recorded boards. Nothing here
// changes what the server holds or what is sent to it: every portion is still its own action.
import { t } from './i18n.ts';
import type { BoardOrder, Change, Portion, Task } from './types.ts';

const UNIT = '\u001f';
const GROUP = '\u001c';

/** Two portions with the same key are the same food, made the same way. */
export function preparationKey(portion: Portion): string {
  const parts = [portion.itemName, portion.variationName ?? '', portion.quantity];
  for (const m of portion.modifiers) parts.push(`${m.name}\u001e${m.quantity}`);
  parts.push(`\u001d${(portion.note ?? '').trim()}`);
  return parts.join(UNIT);
}

/** The note, when there is one worth showing. */
export function shownNote(portion: Portion): string | null {
  const text = (portion.note ?? '').trim();
  return text === '' ? null : text;
}

/** Whether these words themselves speak of an allergy, in English or Spanish. Nothing is concluded where they don't. */
export const namesAllergy = (text: string): boolean => /\ball?erg/i.test(text.normalize('NFD').replace(/\p{M}/gu, ''));

const flags = (portion: Portion) => [portion.isRemake ? `remake:${portion.remakeReason ?? ''}` : '', portion.hasOpenChange ? 'changed' : ''];

export const pendingStates = new Set(['queued', 'preparing']);

export interface Entry {
  portion: Portion;
  task: Task;
}

/** One row on a station ticket: identical portions whose work at this station is at the same step. */
export interface StationGroup {
  id: string;
  state: string;
  stationId: string;
  stationLabel: string;
  entries: Entry[];
  portion: Portion;
  count: number;
}

/** A ticket is late once it has waited the restaurant's target time, and badly late at twice that. */
export const defaultTargetMinutes = 10;

export function wait(minutes: number, target: number): 'onTime' | 'late' | 'veryLate' {
  const limit = Math.max(1, target);
  return minutes >= limit * 2 ? 'veryLate' : minutes >= limit ? 'late' : 'onTime';
}

/**
 * The portions whose Start the reader may still take back, by the server's clock. The server
 * offers it to the person who tapped Start, for a short time, while no other station has started
 * the portion, and decides again when the undo arrives.
 */
export function undoable(entries: Entry[], serverNow: number): Entry[] {
  return entries.filter((entry) => entry.task.state === 'preparing' && !!entry.task.undoStartUntil && Date.parse(entry.task.undoStartUntil) > serverNow);
}

/** The same for Ready: the portions the reader tapped ready a moment ago, on a ticket that is still here. */
export function undoableReady(entries: Entry[], serverNow: number): Entry[] {
  return entries.filter((entry) => entry.task.state === 'ready' && !!entry.task.undoReadyUntil && Date.parse(entry.task.undoReadyUntil) > serverNow);
}

/** Whether the reader may still take their Hand off of this order back. Until then the ticket stays where it was. */
export const handoffUndoable = (order: BoardOrder, serverNow: number): boolean =>
  order.readiness === 'handed_off' && !!order.run?.undoHandoffUntil && Date.parse(order.run.undoHandoffUntil) > serverNow;

/** The reader's rows for a ticket, in ticket order. */
export function stationGroups(order: BoardOrder): StationGroup[] {
  const byKey = new Map<string, Entry[]>();
  for (const portion of order.portions) {
    for (const task of portion.tasks) {
      if (!task.mine) continue;
      const key = [preparationKey(portion), task.stationId, task.state, ...flags(portion)].join(GROUP);
      const entries = byKey.get(key);
      if (entries) entries.push({ portion, task });
      else byKey.set(key, [{ portion, task }]);
    }
  }
  const groups: StationGroup[] = [];
  for (const [id, entries] of byKey) {
    const first = entries[0];
    if (!first) continue;
    groups.push({ id, state: first.task.state, stationId: first.task.stationId, stationLabel: first.task.stationLabel, entries, portion: first.portion, count: entries.length });
  }
  return groups;
}

/** True when the reader works more than one station on this ticket, so rows name their station. */
export function spansStations(groups: StationGroup[]): boolean {
  return new Set(groups.map((g) => g.stationId)).size > 1;
}

const isPendingForReader = (portion: Portion) => portion.tasks.some((t) => t.mine && pendingStates.has(t.state));

export interface Total {
  key: string;
  portion: Portion;
  count: number;
}

/**
 * What is not finished yet at the reader's stations, over every open ticket. A portion counts
 * once, however many of the reader's stations it passes through. Oldest ticket's items first.
 */
export function totals(orders: BoardOrder[]): Total[] {
  const found = new Map<string, Total>();
  for (const order of orders) {
    if (order.readiness === 'handed_off') continue;
    for (const portion of order.portions) {
      if (!isPendingForReader(portion)) continue;
      const key = preparationKey(portion);
      const total = found.get(key);
      if (total) total.count += 1;
      else found.set(key, { key, portion, count: 1 });
    }
  }
  return [...found.values()];
}

/** Whether a ticket holds any of the unfinished work a total counts. */
export function contributes(order: BoardOrder, key: string): boolean {
  return order.readiness !== 'handed_off' && order.portions.some((p) => preparationKey(p) === key && isPendingForReader(p));
}

export interface Missing {
  stationId: string;
  stationLabel: string;
  items: { portion: Portion; count: number }[];
}

/** Every station that has not finished its part of the order, and what it still has to finish. */
export function missing(order: BoardOrder, nameOf: (portion: Portion) => string): Missing[] {
  const stations = new Map<string, { label: string; items: Map<string, { portion: Portion; count: number }> }>();
  for (const portion of order.portions) {
    for (const task of portion.tasks) {
      if (!pendingStates.has(task.state)) continue;
      let station = stations.get(task.stationId);
      if (!station) {
        station = { label: task.stationLabel, items: new Map() };
        stations.set(task.stationId, station);
      }
      const name = nameOf(portion);
      const item = station.items.get(name);
      if (item) item.count += 1;
      else station.items.set(name, { portion, count: 1 });
    }
  }
  return [...stations.entries()]
    .map(([stationId, s]) => ({ stationId, stationLabel: s.label, items: [...s.items.values()] }))
    .sort((a, b) => a.stationLabel.localeCompare(b.stationLabel, undefined, { numeric: true, sensitivity: 'base' }));
}

/** One row on a pass ticket: every portion of the same preparation, whatever step each is at. */
export interface PassGroup {
  id: string;
  portions: Portion[];
  portion: Portion;
  count: number;
}

export function passGroups(order: BoardOrder): PassGroup[] {
  const byKey = new Map<string, Portion[]>();
  for (const portion of order.portions) {
    const key = [preparationKey(portion), ...flags(portion)].join(GROUP);
    const list = byKey.get(key);
    if (list) list.push(portion);
    else byKey.set(key, [portion]);
  }
  const groups: PassGroup[] = [];
  for (const [id, portions] of byKey) {
    const first = portions[0];
    if (first) groups.push({ id, portions, portion: first, count: portions.length });
  }
  return groups;
}

/** Which stations still have to finish their part of these portions, and of how many. */
export function owed(portions: Portion[]): { stationId: string; label: string; count: number }[] {
  const stations = new Map<string, { label: string; count: number }>();
  for (const portion of portions) {
    for (const task of portion.tasks) {
      if (!pendingStates.has(task.state)) continue;
      const station = stations.get(task.stationId);
      if (station) station.count += 1;
      else stations.set(task.stationId, { label: task.stationLabel, count: 1 });
    }
  }
  return [...stations].map(([stationId, station]) => ({ stationId, ...station })).sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));
}

/**
 * Live work only; handed-off tickets are listed separately at the pass, once Hand off can no longer
 * be undone. `serverNow` is the time by the server's clock.
 */
export function visibleOrders(orders: BoardOrder[], mode: 'station' | 'expediter', serverNow: number): BoardOrder[] {
  const open = orders.filter((o) => o.readiness !== 'handed_off');
  if (mode === 'expediter') {
    const here = orders.filter((o) => o.readiness !== 'handed_off' || handoffUndoable(o, serverNow));
    const first = (o: BoardOrder) => o.readiness === 'ready' || o.readiness === 'handed_off';
    return [...here.filter(first), ...here.filter((o) => !first(o))];
  }
  return open.filter((o) => o.portions.some((p) => p.tasks.some((t) => t.mine)));
}

/** One run of a ticket through the kitchen, or its handoff. An older server sends no kind: every run after the first was a replacement. */
export interface Trip {
  generation: number;
  kind?: string | null;
}

export const isReplacement = (trip: Trip): boolean => (trip.kind ? trip.kind === 'replacement' : trip.generation > 1);

/** Whether what is on the ticket now was closed by a manager, and so handed off by nobody. */
export const closedByManager = (order: BoardOrder): boolean => order.readiness === 'handed_off' && order.handoffs.some((entry) => entry.generation === order.run?.generation && entry.closedByManager === true);

/** Which replacement this is, counted among the ticket's other runs or handoffs. */
export const replacementNumber = (trip: Trip, all: readonly Trip[]): number => all.filter((other) => isReplacement(other) && other.generation < trip.generation).length + 1;

/**
 * What a run is called: nothing for the order's first; "Later items" for food the POS released
 * after the first part was handed off; "Replacement", then "Replacement 2", for food made again.
 */
export function tripName(trip: Trip, all: readonly Trip[]): string | null {
  if (!isReplacement(trip)) return trip.generation > 1 ? t('Later items') : null;
  const number = replacementNumber(trip, all);
  return number > 1 ? t('Replacement %lld', number) : t('Replacement');
}

/** Whether a decision may be sent, going by the ticket on the board now. */
export type DecisionCheck =
  | { state: 'send'; version: number; changeId: string }
  /** The item changed again: this is the change that is open now, and nobody has decided about it yet. */
  | { state: 'changed'; change: Change }
  /** The portion was remade meanwhile, though its change is still open. */
  | { state: 'remade' }
  /** Someone else decided, or the change went away. */
  | { state: 'closed' };

/** What a person reads of a change. */
const wording = (c: Change) => JSON.stringify([c.kind, c.summary, c.newModifiers ?? null, c.newNote ?? null]);

const sameItem = (a: Change, b: Change) => (b.attemptId ? a.attemptId === b.attemptId : !a.attemptId && b.orderLineId !== null && a.orderLineId === b.orderLineId);

/** An update to another item makes the server list this change again under a new id, saying the same. */
const isSame = (a: Change, b: Change) => wording(a) === wording(b) && (a.id === b.id || sameItem(a, b));

const holds = (order: BoardOrder, attemptId: string | null) => order.portions.some((p) => p.attemptId === attemptId);

/**
 * A decision carries the version of the ticket on the board `now`, and the id its change has there,
 * so an update to another item does not refuse it. It is sent only about what the person read:
 * `change`, on the ticket as they last `saw` it.
 */
export function decisionCheck(now: BoardOrder | undefined, saw: BoardOrder, change: Change, decision: string): DecisionCheck {
  const same = now?.changes.find((c) => isSame(c, change));
  if (now && same?.allowedDecisions.includes(decision)) {
    if (change.attemptId && holds(saw, change.attemptId) && !holds(now, change.attemptId)) return { state: 'remade' };
    return { state: 'send', version: now.version, changeId: same.id };
  }
  const newer = same ?? now?.changes.find((c) => c.id === change.id) ?? now?.changes.find((c) => sameItem(c, change));
  return newer?.allowedDecisions.includes(decision) ? { state: 'changed', change: newer } : { state: 'closed' };
}

/** Whether a replacement may be sent, going by the ticket on the board now. */
export type ReplacementCheck =
  | { state: 'send'; version: number }
  /** The order changed after the person last saw it. A replacement answers these too, so they have to be read first. */
  | { state: 'changed'; changes: Change[] }
  /** The ticket went back to the kitchen meanwhile. */
  | { state: 'reopened' };

/** A ticket that has left the board is judged by the server, by the version it was last seen with. */
export function replacementCheck(now: BoardOrder | undefined, saw: BoardOrder): ReplacementCheck {
  if (!now) return { state: 'send', version: saw.version };
  if (now.run?.id !== saw.run?.id) return { state: 'reopened' };
  const changes = now.changes.filter((c) => !saw.changes.some((s) => isSame(c, s)));
  return changes.length > 0 ? { state: 'changed', changes } : { state: 'send', version: now.version };
}
