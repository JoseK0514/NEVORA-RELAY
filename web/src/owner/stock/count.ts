// One count of one ingredient, from the tap on Count to the end of Save, while the kitchen works on.
// The same steps as ios/Relay/Core/CountSession.swift and StockWork.swift.
//
// The server notes where the stock history stands when the count opens. On Save the page reads what
// moved since. If nothing did, the amount is saved. If something did, it asks once:
// - Counted before: the same count is finished. The server keeps what moved since it opened.
// - Counted after: that count is dropped, and one that starts now is finished with the typed amount.
//
// Both are finished by the server from the place where they opened, so what moves between the look
// and the save is never lost.
import { ApiError } from '../../api.ts';
import { t } from '../../i18n.ts';
import { DISCARDED } from '../day/words.ts';
import { display, magnitude, sign, total } from '../quantity.ts';
import type { IngredientDetail, Movement, StockCount } from './types.ts';

// ---- What moved while somebody was counting

export interface StockMoves {
  /** Below zero when more left than came in. */
  net: string;
  /** Whether anything moved at all. A delivery and as much used add up to nothing, and still somebody may have counted between the two. */
  happened: boolean;
  cause: 'tickets' | 'waste' | 'deliveries' | 'several';
  /**
   * Somebody put the books right meanwhile. Nothing left the shelf for it, but a count that was open
   * then can no longer be finished: what it expected is not true any more.
   */
  booksChanged: boolean;
}

const BOOK_ENTRIES = new Set(['correction', 'count_adjustment', 'recovery_adjustment']);
const CAUSES: Record<string, StockMoves['cause']> = { consumption: 'tickets', spoilage: 'waste', receipt: 'deliveries', opening: 'deliveries' };

type Entry = Pick<Movement, 'id' | 'kind' | 'quantity' | 'sequence' | 'correctsMovementId'>;

/** What left the shelf or came in after `start`, up to and including `end`. */
export function movesAfter(entries: readonly Entry[], start: number, end = Number.POSITIVE_INFINITY): StockMoves {
  const within = entries.filter((m) => m.sequence > start && m.sequence <= end);
  // A Start that was undone and a delivery that was reversed never moved anything. That holds for one
  // from before the count too: what was counted is what is there.
  const takenBack = new Set(within.map((m) => m.correctsMovementId));
  const real = within.filter((m) => !BOOK_ENTRIES.has(m.kind) && m.correctsMovementId === null && !takenBack.has(m.id));
  const causes = new Set(real.map((m) => CAUSES[m.kind] ?? 'several'));
  const [only = 'several'] = causes;
  return { net: total(real.map((m) => m.quantity)), happened: real.length > 0, cause: causes.size === 1 ? only : 'several', booksChanged: within.some((m) => BOOK_ENTRIES.has(m.kind)) };
}

/** What happened, for the person who was counting meanwhile. */
export function movesText(moves: StockMoves, unit: string): string {
  const amount = display(magnitude(moves.net), unit);
  switch (moves.cause) {
    case 'tickets':
      return t('%@ left for tickets while you counted.', amount);
    case 'waste':
      return t('%@ went to waste while you counted.', amount);
    case 'deliveries':
      return t('%@ came in while you counted.', amount);
    default:
      if (sign(moves.net) === 0) return t('Stock came in and went out while you counted.');
      return sign(moves.net) === -1 ? t('On hand went down by %@ while you counted.', amount) : t('On hand went up by %@ while you counted.', amount);
  }
}

// ---- The count

/** The two things a count asks of the server. */
export interface CountServer {
  send: (command: string, payload: Record<string, unknown>) => Promise<{ result?: Record<string, unknown> }>;
  /** The ingredient with its history, newest first, from before that entry when there is one. */
  read: (beforeSequence: number | null) => Promise<IngredientDetail>;
}

export type Answer = 'before' | 'after';

/**
 * Why nothing was saved, and the shelf has to be counted again.
 * - `moved`: more moved between the question and its answer.
 * - `booksChanged`: an earlier entry was reversed meanwhile.
 * - `closed`: finished or discarded on another device.
 * - `interrupted`: the first count was dropped here, and nothing is known of the next one.
 */
export type Again = 'notSure' | 'moved' | 'booksChanged' | 'closed' | 'interrupted';

export type Step =
  /**
   * `adjustment`: how far on hand was off. `waits`: for somebody who may finalize it. `earlier`: an
   * earlier Save went through although its answer never came, and another amount was typed since:
   * the one that was saved.
   */
  | { kind: 'saved'; adjustment: string | null; onHand: string | null; waits: boolean; earlier?: string }
  | { kind: 'ask'; moves: StockMoves }
  | { kind: 'again'; why: Again };

export function againText(why: Again): string {
  switch (why) {
    case 'notSure':
      return t('Count the shelf once more, then save.');
    case 'moved':
      return t('More stock moved before you answered. Count once more.');
    case 'booksChanged':
      return t('Somebody corrected this ingredient while you counted. Count once more.');
    case 'closed':
      return t('Somebody finished or discarded this count on another device. Check what is on hand first.');
    case 'interrupted':
      return t('The connection was lost. Count once more when it is back.');
  }
}

interface Typed {
  quantity: string;
  unit: string;
}

const again = (why: Again): Step => ({ kind: 'again', why });
const textOr = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const refusedAs = (error: unknown, code: string): boolean => error instanceof ApiError && error.code === code;

const isOver = (error: unknown): boolean => refusedAs(error, 'COUNT_CLOSED') || refusedAs(error, 'COUNT_ALREADY_FINALIZED');
const sameAmount = (a: Typed, b: Typed): boolean => a.unit === b.unit && total([a.quantity]) === total([b.quantity]);

interface Opened {
  id: string;
  cutoff: number;
}

export class CountSession {
  countId: string;
  /** Whether this person may finalize. Without it the amount waits for an owner or manager. */
  readonly finalizes: boolean;
  private readonly server: CountServer;
  private readonly ingredientId: string;
  private cutoff: number;
  /** Opened here, so canceling drops it. One that was open before stays. */
  private startedHere: boolean;
  private open = true;
  /** Every count this one opened: they are its own work, not counts somebody left behind. */
  private readonly mine = new Set<string>();
  /** Being saved: the page may be left meanwhile, and that must not drop the count under the save. */
  private saving = false;
  private left = false;
  private waits = false;
  /** The last amount the server may have. */
  private sent: Typed | null = null;
  /** This began to drop its own count, so finding it dropped is nobody else's doing. */
  private dropping = false;
  /** What was typed when the question came up, and the last entry the answer is about. */
  private asked: { typed: Typed; lastEntry: number } | null = null;

  private constructor(opened: Opened, startedHere: boolean, ingredientId: string, finalizes: boolean, server: CountServer) {
    this.countId = opened.id;
    this.cutoff = opened.cutoff;
    this.startedHere = startedHere;
    this.ingredientId = ingredientId;
    this.finalizes = finalizes;
    this.server = server;
    if (startedHere) this.mine.add(opened.id);
  }

  /** Goes on with a count that is open already. */
  static resume(count: Pick<StockCount, 'id' | 'cutoffSequence'>, ingredientId: string, finalizes: boolean, server: CountServer): CountSession {
    return new CountSession({ id: count.id, cutoff: count.cutoffSequence }, false, ingredientId, finalizes, server);
  }

  /** Opens a count now. `old` is one that was left open and is dropped for it. */
  static async start(ingredientId: string, finalizes: boolean, server: CountServer, old: string | null = null): Promise<CountSession> {
    if (old !== null) {
      try {
        await CountSession.drop(old, server);
      } catch (error) {
        // Somebody else ended it meanwhile, which is what was wanted.
        if (!refusedAs(error, 'COUNT_CLOSED')) throw error;
      }
    }
    return new CountSession(await CountSession.begin(ingredientId, server), true, ingredientId, finalizes, server);
  }

  /** Save was pressed. When this throws, nothing is known to be saved, and Save can be pressed again. */
  save(quantity: string, unit: string): Promise<Step> {
    const typed = { quantity, unit };
    return this.whileSaving(typed, async () => {
      const detail = await this.history(this.cutoff);
      const over = this.ended(detail, typed);
      if (over) return over;
      const { movements } = detail;
      const moves = movesAfter(movements, this.cutoff);
      const lastEntry = Math.max(this.cutoff, movements[0]?.sequence ?? 0);
      if (moves.happened) {
        this.asked = { typed, lastEntry };
        return { kind: 'ask', moves };
      }
      return moves.booksChanged ? this.startOver(typed, lastEntry) : this.finish(typed);
    });
  }

  /** The question was answered. */
  async answer(answer: Answer): Promise<Step> {
    const { asked, sent } = this;
    // Answered already, and then it did not get through: what was typed stands for the count that is open now.
    if (!asked) return sent ? this.save(sent.quantity, sent.unit) : again('notSure');
    const { typed, lastEntry } = asked;
    return this.whileSaving(typed, () => (answer === 'before' ? this.finish(typed) : this.startOver(typed, lastEntry)));
  }

  /** The sheet closed without saving. False when the count may still be open. */
  async discard(): Promise<boolean> {
    if (this.saving) {
      this.left = true;
      return true;
    }
    if (!this.open || !this.startedHere) return true;
    try {
      await CountSession.drop(this.countId, this.server);
      this.open = false;
      return true;
    } catch (error) {
      return refusedAs(error, 'COUNT_CLOSED');
    }
  }

  /** Whether an open count on the page is this one at work. Once it waits for somebody, it is shown to everybody. */
  covers(count: Pick<StockCount, 'id' | 'observedQuantity'>): boolean {
    return this.mine.has(count.id) && !(this.waits && count.observedQuantity !== null);
  }

  /**
   * What was typed is the shelf as it was at `lastEntry`: a count that opens now stands for that as
   * long as nothing moved in between. If something did, a sum would go wrong when a cook undoes a
   * Start, so nothing is saved and nothing is guessed.
   */
  private async startOver(typed: Typed, lastEntry: number): Promise<Step> {
    this.dropping = true;
    await CountSession.drop(this.countId, this.server);
    this.open = false;
    try {
      const next = await CountSession.begin(this.ingredientId, this.server);
      this.countId = next.id;
      this.cutoff = next.cutoff;
      this.mine.add(next.id);
      this.open = true;
      this.startedHere = true;
      this.dropping = false;
      this.asked = null;
      const { movements } = await this.history(lastEntry);
      if (movesAfter(movements, lastEntry, next.cutoff).happened) return again('moved');
    } catch {
      return again('interrupted');
    }
    return this.finish(typed);
  }

  private async finish(typed: Typed): Promise<Step> {
    const before = this.sent;
    this.sent = typed;
    try {
      await this.server.send('inventory.recordCount', { countId: this.countId, observedQuantity: typed.quantity, unit: typed.unit, timing: 'confirmed' });
    } catch (error) {
      // Refused, so the server does not have this amount: what it saved can only be the one before.
      if (isOver(error)) this.sent = before;
      throw error;
    }
    if (!this.finalizes) {
      this.open = false;
      this.waits = true;
      return { kind: 'saved', adjustment: null, onHand: null, waits: true };
    }
    const { result } = await this.server.send('inventory.finalizeCount', { countId: this.countId });
    this.open = false;
    if (result?.status === 'needs_recount') return again('booksChanged');
    return { kind: 'saved', adjustment: textOr(result?.adjustment), onHand: textOr(result?.onHand), waits: false };
  }

  /** The ingredient with every entry after `sequence`. The first page nearly always has them all. */
  private async history(sequence: number): Promise<Pick<IngredientDetail, 'ingredient' | 'counts' | 'movements'>> {
    const { ingredient, counts, movements, nextBeforeSequence } = await this.server.read(null);
    const all = [...movements];
    for (let next = nextBeforeSequence; next !== null && next > sequence; ) {
      const page = await this.server.read(next);
      all.push(...page.movements);
      next = page.nextBeforeSequence;
    }
    return { ingredient, counts, movements: all };
  }

  /** What to say when the count is over already. The answer to an earlier try may have been lost on its way, though the count went through. */
  private ended({ ingredient, counts }: Pick<IngredientDetail, 'ingredient' | 'counts'>, typed: Typed): Step | null {
    const own = counts.find((c) => c.id === this.countId);
    if (!own || own.status === 'open') return null;
    this.open = false;
    const { sent } = this;
    if (sent && own.status === 'finalized') {
      const saved = { kind: 'saved', adjustment: own.adjustment, onHand: ingredient.onHand, waits: false } as const;
      return sameAmount(sent, typed) ? saved : { ...saved, earlier: display(sent.quantity, sent.unit) };
    }
    if (sent && own.status === 'needs_recount') return again('booksChanged');
    return again(this.dropping && own.status === 'void' ? 'interrupted' : 'closed');
  }

  private async whileSaving(typed: Typed, work: () => Promise<Step>): Promise<Step> {
    this.saving = true;
    try {
      return await work();
    } catch (error) {
      const over = isOver(error) ? this.ended(await this.server.read(null), typed) : null;
      if (over) return over;
      throw error;
    } finally {
      this.saving = false;
      if (this.left) await this.discard();
    }
  }

  private static async begin(ingredientId: string, server: CountServer): Promise<Opened> {
    const { result } = await server.send('inventory.openCount', { ingredientId });
    const { countId, cutoffSequence } = result ?? {};
    if (typeof countId !== 'string' || typeof cutoffSequence !== 'number') throw new ApiError('server', t('Something went wrong. Try again.'));
    return { id: countId, cutoff: cutoffSequence };
  }

  private static async drop(countId: string, server: CountServer): Promise<void> {
    await server.send('inventory.voidCount', { countId, reason: DISCARDED });
  }
}

/** A count that was left open, before a new one takes its place. `amount` is what was typed for it, if anything was. */
export function unfinishedCount(person: string | null, amount: string | null): string {
  const who = person ?? t('Somebody');
  if (amount === null) return t('%@ started it and hasn’t saved an amount. If you start over, that count is discarded.', who);
  return t('%@ counted %@. If you start over, that amount is discarded.', who, amount);
}
