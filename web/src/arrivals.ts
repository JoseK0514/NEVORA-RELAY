// Which tickets are new on this screen: they are heard once, and carry a mark for a short time.
import type { BoardOrder } from './types.ts';

/** How long a ticket is marked as new, unless somebody starts something on it first. */
export const NEW_FOR_MS = 120_000;

/** What this screen has shown so far. Nothing in it is changed; each board gives a new one. */
export interface Seen {
  /** Which run of each ticket was seen last. Food made again after a hand off is a new run. */
  readonly runs: ReadonlyMap<string, number>;
  /** Tickets marked as new, and until when by this device's clock. */
  readonly marks: ReadonlyMap<string, number>;
  /** Which session the board was read with, and when by the server's clock. */
  readonly reader: number;
  readonly serverTime: string;
  /** The tickets that came with this board and were never here before. */
  readonly arrived: readonly BoardOrder[];
}

export interface Shown {
  /** The tickets on the screen. */
  tickets: readonly BoardOrder[];
  /** Tickets the board still holds without showing them, such as those handed off. */
  others?: readonly BoardOrder[];
  /** Replacements this screen sends for itself: the ticket, and the run it had before. Whoever sent one knows about it. */
  own?: ReadonlyMap<string, number>;
  reader: number;
  serverTime: string;
}

const runOf = (order: BoardOrder) => order.run?.generation ?? 0;
const begun = (order: BoardOrder) => order.portions.some((portion) => portion.tasks.some((task) => task.state !== 'queued'));

/**
 * Compares a board with what was here before. Nothing is new on the first board, nor is a ticket that
 * comes back: after a dropped connection, a Hand off taken back, or a decision. When another person
 * takes over the screen they may see more stations; of the tickets that come with those, only what the
 * kitchen received since the last board is new.
 */
export function arrivals(before: Seen | null, now: Shown, clock: number): Seen {
  const runs = new Map(before?.runs);
  const arrived: BoardOrder[] = [];
  for (const order of now.tickets) {
    const last = runs.get(order.id);
    // A held order that is released had no run: it is the same ticket, now with its first.
    const known = last !== undefined && runOf(order) <= Math.max(last, 1);
    const received = before?.reader === now.reader || (before !== null && order.firstReleasedAt !== null && Date.parse(order.firstReleasedAt) > Date.parse(before.serverTime));
    const mine = now.own?.get(order.id) === runOf(order) - 1;
    if (before && !known && received && !mine) arrived.push(order);
  }
  for (const order of [...now.tickets, ...(now.others ?? [])]) runs.set(order.id, Math.max(runOf(order), runs.get(order.id) ?? 0));

  const marks = new Map<string, number>();
  for (const order of now.tickets) {
    const until = arrived.includes(order) ? clock + NEW_FOR_MS : before?.marks.get(order.id);
    if (until !== undefined && until > clock && !begun(order)) marks.set(order.id, until);
  }
  return { runs, marks, reader: now.reader, serverTime: now.serverTime, arrived };
}
