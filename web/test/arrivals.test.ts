// Which tickets are new. The sound and the mark both follow from this and nothing else.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { arrivals, NEW_FOR_MS, type Seen } from '../src/arrivals.ts';
import type { BoardOrder } from '../src/types.ts';

const START = Date.parse('2026-01-15T17:30:00.000Z');
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();

function ticket(id: string, { state = 'queued', generation = 1, released = at(0), portions = 1 }: { state?: string; generation?: number | null; released?: string | null; portions?: number } = {}): BoardOrder {
  return {
    id, displayReference: id, firstReleasedAt: released,
    run: generation === null ? null : { id: `${id}-${generation}`, generation },
    portions: Array.from({ length: portions }, () => ({ tasks: [{ state }] })),
  } as unknown as BoardOrder;
}

const ids = (seen: Seen) => seen.arrived.map((o) => o.id);
/** Boards one after another, five seconds apart. */
function screen() {
  let seen: Seen | null = null;
  let seconds = 0;
  return (tickets: BoardOrder[], { others = [], reader = 1, after = 5 }: { others?: BoardOrder[]; reader?: number; after?: number } = {}): Seen => {
    seconds += after;
    seen = arrivals(seen, { tickets, others, reader, serverTime: at(seconds) }, START + seconds * 1000);
    return seen;
  };
}

test('nothing is new when a board first loads', () => {
  const seen = screen()([ticket('A'), ticket('B')]);
  assert.deepEqual(ids(seen), []);
  assert.equal(seen.marks.size, 0);
});

test('a ticket is new once, however many portions it has', () => {
  const show = screen();
  show([ticket('A')]);
  const came = show([ticket('A'), ticket('B', { portions: 6 })]);
  assert.deepEqual(ids(came), ['B']);
  const next = show([ticket('A'), ticket('B', { portions: 6 })]);
  assert.deepEqual(ids(next), [], 'the next board does not say it again');
  assert.ok(next.marks.has('B'), 'its mark stays');
});

test('the first ticket on an empty board is new', () => {
  const show = screen();
  show([]);
  assert.deepEqual(ids(show([ticket('A')])), ['A']);
});

test('a replacement is new, but not on the screen that sent it', () => {
  const pass = (own?: Map<string, number>) => {
    const seen = arrivals(null, { tickets: [], others: [ticket('A')], own, reader: 1, serverTime: at(0) }, START);
    return (tickets: BoardOrder[]) => arrivals(seen, { tickets, own, reader: 1, serverTime: at(5) }, START + 5000);
  };
  assert.deepEqual(ids(pass()([ticket('A', { generation: 2 })])), ['A'], 'the stations, and another pass, hear it');
  const sender = pass(new Map([['A', 1]]))([ticket('A', { generation: 2 }), ticket('B')]);
  assert.deepEqual(ids(sender), ['B'], 'a ticket that comes at the same moment is still heard');
  assert.equal(sender.marks.has('A'), false);
  assert.deepEqual(ids(pass(new Map([['A', 1]]))([ticket('A', { generation: 3 })])), ['A'], 'a later one, sent by somebody else, is news again');
});

test('a ticket that comes back is not new', () => {
  const show = screen();
  show([ticket('A'), ticket('B')]);
  show([ticket('B')]);
  assert.deepEqual(ids(show([ticket('A'), ticket('B')])), [], 'after a dropped connection or a decision');
  const done = ticket('C');
  const other = screen();
  other([], { others: [done] });
  assert.deepEqual(ids(other([done])), [], 'after a Hand off was undone, on a screen that saw it only among those');
});

test('what the kitchen received while the connection was down is new', () => {
  const show = screen();
  show([ticket('A')]);
  assert.deepEqual(ids(show([ticket('A'), ticket('B', { released: at(200) })], { after: 300 })), ['B']);
});

test('the mark goes when somebody starts something, and does not come back', () => {
  const show = screen();
  show([]);
  show([ticket('A')]);
  assert.equal(show([ticket('A', { state: 'preparing' })]).marks.size, 0);
  assert.equal(show([ticket('A')]).marks.size, 0, 'Start undone');
});

test('the mark goes after two minutes', () => {
  const show = screen();
  show([]);
  const came = show([ticket('A')]);
  assert.equal(came.marks.get('A'), START + 10_000 + NEW_FOR_MS);
  assert.equal(show([ticket('A')], { after: 119 }).marks.size, 1);
  assert.equal(show([ticket('A')], { after: 1 }).marks.size, 0);
});

test('a ticket that was already begun when it came is heard but not marked', () => {
  const show = screen();
  show([]);
  const came = show([ticket('A', { state: 'preparing' })]);
  assert.deepEqual(ids(came), ['A']);
  assert.equal(came.marks.size, 0);
});

test('food made again is new; a held order that is released is the same ticket', () => {
  const show = screen();
  show([ticket('A'), ticket('H', { generation: null, released: null })]);
  assert.deepEqual(ids(show([ticket('A', { generation: 2 }), ticket('H')])), ['A']);
});

test('another person’s stations bring tickets that were there before: only what came since is new', () => {
  const show = screen();
  show([ticket('A')]);
  const seen = show([ticket('A'), ticket('OLD', { released: at(1) }), ticket('NOW', { released: at(8) })], { reader: 2 });
  assert.deepEqual(ids(seen), ['NOW']);
  assert.deepEqual(ids(show([ticket('A'), ticket('OLD', { released: at(1) }), ticket('NOW', { released: at(8) })], { reader: 2 })), []);
});
