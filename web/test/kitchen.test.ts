// How tickets are read on the kitchen screens. The same cases as ios/RelayTests/KitchenWorkTests,
// so the browser and the iPad group, total and report the same way.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { change as changeText, displayName, toMake, waitsFor, wantedNow } from '../src/format.ts';
import { closedByManager, contributes, decisionCheck, handoffUndoable, lateWarnings, missing, namesAllergy, news, noteWarns, offered, openChange, owed, passGroups, REPLACEMENT, replacementCheck, replacementLines, shownNote, spansStations, stationGroups, totals, tripName, undoable, undoableReady, visibleOrders, wait, warns } from '../src/kitchen.ts';
import type { Board, BoardOrder, Change } from '../src/types.ts';

interface Spec {
  item?: string;
  variation?: string;
  quantity?: string;
  modifiers?: string[];
  note?: string;
  tasks?: [string, string][];
  remake?: string;
  changed?: boolean;
  /** What the order asks for now: the choices, then the note. */
  now?: [string[], string | null];
}

let nextId = 0;
const uid = () => `00000000-0000-4000-8000-${String(++nextId).padStart(12, '0')}`;

function order(reference: string, specs: Spec[], mine: string[] = ['Grill'], readiness = 'waiting'): BoardOrder {
  const line = uid();
  const portions = specs.map((spec, index) => {
    const tasks = spec.tasks ?? [['Grill', 'queued']];
    const states = tasks.map((t) => t[1]);
    const state = states.every((s) => s === 'ready') ? 'ready' : states.some((s) => s !== 'queued') ? 'preparing' : 'queued';
    return {
      attemptId: uid(), orderLineId: line, portionNo: index + 1, attemptNumber: 1, version: 1, state,
      quantity: spec.quantity ?? '1', itemName: spec.item ?? 'Burger', variationName: spec.variation ?? null,
      modifiers: (spec.modifiers ?? []).map((name) => ({ name, quantity: '1' })), note: spec.note ?? null,
      coverage: 'complete', isRemake: spec.remake !== undefined, remakeReason: spec.remake ?? null,
      hasOpenChange: spec.changed ?? false, startedAt: null, readyAt: null,
      orderNow: spec.now ? { itemName: spec.item ?? 'Burger', modifiers: spec.now[0].map((name) => ({ name, quantity: '1' })), note: spec.now[1] } : null,
      tasks: tasks.map(([station, taskState]) => ({
        id: uid(), stationId: `station-${station}`, stationLabel: station, state: taskState,
        startedAt: null, readyAt: null, startedBy: null, mine: mine.includes(station),
      })),
    };
  });
  return {
    id: uid(), displayReference: reference, serviceType: 'takeout', tableRef: null, pickupRef: 'A7', version: 1,
    kitchenState: 'active', commercialState: 'open', placedAt: '2026-01-15T17:30:00.000Z',
    firstReleasedAt: '2026-01-15T17:30:00.000Z', revisionNo: 1,
    run: { id: uid(), generation: 1, kind: 'original', state: 'active', version: 1, reason: null },
    readiness, blockedReasons: [], changes: [], portions, heldLines: [], blockedLines: [], handoffs: [],
  } as unknown as BoardOrder;
}

const counts = (groups: { count: number }[]) => groups.map((g) => g.count);

test('identical portions share one row and different modifiers never do', () => {
  const groups = stationGroups(order('0042', [{}, {}, { modifiers: ['No onion'] }, { modifiers: ['No onion'] }]));
  assert.deepEqual(counts(groups), [2, 2]);
  assert.deepEqual(groups.map((g) => g.portion.modifiers.map((m) => m.name)), [[], ['No onion']]);
  assert.deepEqual(groups.flatMap((g) => g.entries.map((e) => e.portion.portionNo)), [1, 2, 3, 4], 'every portion is still its own action');
});

test('a note, a variation or a quantity keeps portions apart', () => {
  const groups = stationGroups(
    order('0042', [{}, { note: 'Allergy: sesame' }, { variation: 'Large' }, { quantity: '0.25' }, { note: '  ' }, { modifiers: ['Extra cheese', 'No onion'] }, { modifiers: ['No onion', 'Extra cheese'] }]),
  );
  // Only the plain burger and the one whose note is blank are the same food.
  assert.deepEqual(counts(groups), [2, 1, 1, 1, 1, 1]);
  assert.equal(shownNote(groups[1]!.portion), 'Allergy: sesame');
  assert.equal(shownNote(groups[0]!.entries[1]!.portion), null);
});

test('starting one of two splits the row and finishing both joins them again', () => {
  const started = stationGroups(order('0042', [{ tasks: [['Grill', 'preparing']] }, {}]));
  assert.deepEqual(started.map((g) => g.state), ['preparing', 'queued']);
  assert.deepEqual(counts(started), [1, 1]);
  const both = stationGroups(order('0042', [{ tasks: [['Grill', 'ready']] }, { tasks: [['Grill', 'ready']] }]));
  assert.deepEqual(counts(both), [2]);
  assert.equal(both[0]!.state, 'ready');
});

test("only the reader's own station makes a row", () => {
  const groups = stationGroups(order('0042', [{ tasks: [['Assembly', 'queued'], ['Grill', 'preparing']] }]));
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.stationLabel, 'Grill');
  assert.equal(spansStations(groups), false);
  const both = stationGroups(order('0042', [{ tasks: [['Assembly', 'queued'], ['Grill', 'preparing']] }], ['Grill', 'Assembly']));
  assert.equal(both.length, 2, "someone working two stations sees each station's step");
  assert.equal(spansStations(both), true);
});

test('a remake and a changed item stand apart', () => {
  const ticket = order('0042', [{}, { remake: 'Dropped' }, { changed: true }]);
  assert.deepEqual(counts(stationGroups(ticket)), [1, 1, 1]);
  assert.deepEqual(counts(passGroups(ticket)), [1, 1, 1]);
});

test('totals add identical work across tickets and keep modifiers separate', () => {
  const found = totals([
    order('0042', [{}, {}, { modifiers: ['No onion'] }]),
    order('0043', [{}, { item: 'Chicken sandwich' }]),
    order('0044', [{ modifiers: ['No onion'] }, { tasks: [['Grill', 'preparing']] }]),
  ]);
  assert.deepEqual(found.map((t) => t.portion.itemName), ['Burger', 'Burger', 'Chicken sandwich']);
  assert.deepEqual(found.map((t) => t.portion.modifiers.map((m) => m.name)), [[], ['No onion'], []]);
  assert.deepEqual(counts(found), [4, 2, 1], 'a burger that is cooking still has to be finished, so it counts');
});

test('totals leave out finished work, other stations and handed-off tickets', () => {
  const tickets = [
    order('0042', [{ tasks: [['Grill', 'ready']] }, {}]),
    order('0043', [{ tasks: [['Assembly', 'queued']] }]),
    order('0044', [{}], ['Grill'], 'handed_off'),
    order('0045', [{ tasks: [['Assembly', 'queued'], ['Grill', 'queued']] }], ['Grill', 'Assembly']),
  ];
  const found = totals(tickets);
  assert.equal(found.length, 1);
  assert.equal(found[0]!.count, 2, "one unfinished on 0042, and one on 0045 counted once although it passes two of the reader's stations");
  assert.deepEqual(tickets.map((o) => contributes(o, found[0]!.key)), [true, false, false, true]);
});

test('no open work means no totals', () => {
  assert.deepEqual(totals([]), []);
  assert.deepEqual(totals([order('0042', [{ tasks: [['Grill', 'ready']] }])]), []);
});

test('the pass is told which station still owes what', () => {
  const ticket = order(
    '0042',
    [{ tasks: [['Assembly', 'preparing'], ['Grill', 'ready']] }, { tasks: [['Assembly', 'queued'], ['Grill', 'ready']] }, { item: 'Fries', tasks: [['Fryer', 'queued']] }],
    [],
  );
  const owed = missing(ticket, displayName);
  assert.deepEqual(owed.map((m) => m.stationLabel), ['Assembly', 'Fryer'], 'Grill has finished, so it is not named');
  assert.deepEqual(owed.map((m) => m.items.map((i) => [displayName(i.portion), i.count])), [[['Burger', 2]], [['Fries', 1]]]);
  assert.deepEqual(missing(order('0043', [{ tasks: [['Assembly', 'ready'], ['Grill', 'ready']] }], [], 'ready'), displayName), []);
});

test('pass rows group the same preparation whatever step it is at', () => {
  const groups = passGroups(order('0042', [{ tasks: [['Grill', 'ready']] }, { tasks: [['Grill', 'preparing']] }, {}, { modifiers: ['No onion'] }], []));
  assert.deepEqual(counts(groups), [3, 1]);
  assert.deepEqual(groups[0]!.portions.filter((p) => p.state === 'preparing' || p.state === 'ready').map((p) => p.portionNo), [1, 2], 'only food that is cooking or cooked can be remade');
});

test('names carry size and measured quantity', () => {
  const ticket = order('0042', [{ variation: 'Large' }, { item: 'Brisket', quantity: '0.25' }]);
  assert.deepEqual(ticket.portions.map(displayName), ['Burger (Large)', 'Brisket · 0.25']);
});

test('a station sees only tickets with its own work; the pass sees ready tickets first', () => {
  const tickets = [order('0042', [{ tasks: [['Assembly', 'queued']] }]), order('0043', [{}]), order('0044', [{ tasks: [['Grill', 'ready']] }], ['Grill'], 'ready'), order('0045', [{}], ['Grill'], 'handed_off')];
  assert.deepEqual(visibleOrders(tickets, 'station', 0).map((o) => o.displayReference), ['0043', '0044']);
  assert.deepEqual(visibleOrders(tickets, 'expediter', 0).map((o) => o.displayReference), ['0044', '0042', '0043']);
});

// The boards the server's contract tests record. If the server's shape changes, these change with it.
test('a Start can be taken back only until the server\'s deadline', () => {
  const started = order('0042', [{ tasks: [['Grill', 'preparing']] }, { tasks: [['Grill', 'preparing']] }, { tasks: [['Grill', 'preparing']] }]);
  const rows = stationGroups(started);
  assert.deepEqual(rows.map((r) => r.count), [3]);
  const now = Date.parse('2026-01-15T17:30:00.000Z');
  const at = (ms: number) => new Date(now + ms).toISOString();
  const entries = rows[0]!.entries.map((entry, i) => ({ ...entry, task: { ...entry.task, undoStartUntil: [at(12_000), null, at(-1_000)][i] } }));
  assert.deepEqual(undoable(entries, now).map((e) => e.task.id), [entries[0]!.task.id], 'only the one the server still offers');
  assert.equal(undoable(entries, now + 12_000).length, 0, 'nothing once the deadline arrives');
  // A device whose clock runs a minute fast reads the deadline correctly once the difference is taken off.
  assert.equal(undoable(entries, now + 60_000 - 60_000).length, 1);
  const ready = [{ ...entries[0]!, task: { ...entries[0]!.task, state: 'ready' } }];
  assert.equal(undoable(ready, now).length, 0, 'a task no longer being prepared is never offered');
});

test('a Ready can be taken back only until the server\'s deadline', () => {
  const now = Date.parse('2026-01-15T17:30:00.000Z');
  const row = stationGroups(order('0042', [{ tasks: [['Grill', 'ready']] }, { tasks: [['Grill', 'ready']] }]))[0]!;
  const entries = row.entries.map((entry, i) => ({ ...entry, task: { ...entry.task, undoReadyUntil: i === 0 ? new Date(now + 5_000).toISOString() : null } }));
  assert.deepEqual(undoableReady(entries, now).map((e) => e.task.id), [entries[0]!.task.id]);
  assert.equal(undoableReady(entries, now + 5_000).length, 0);
  assert.equal(undoableReady(row.entries, now).length, 0, 'an older server offers none');
});

test('a ticket handed off a moment ago stays in its place at the pass until that can no longer be undone', () => {
  const now = Date.parse('2026-01-15T17:30:00.000Z');
  const until = (o: BoardOrder, ms: number) => ({ ...o, run: { ...o.run!, state: 'handed_off', undoHandoffUntil: new Date(now + ms).toISOString() } }) as BoardOrder;
  const left = until(order('0044', [{ tasks: [['Grill', 'ready']] }], ['Grill'], 'handed_off'), 30_000);
  const tickets = [order('0042', [{}]), order('0043', [{ tasks: [['Grill', 'ready']] }], ['Grill'], 'ready'), left, order('0045', [{ tasks: [['Grill', 'ready']] }], ['Grill'], 'ready')];
  assert.equal(handoffUndoable(left, now), true);
  assert.deepEqual(visibleOrders(tickets, 'expediter', now).map((o) => o.displayReference), ['0043', '0044', '0045', '0042']);
  assert.deepEqual(visibleOrders(tickets, 'expediter', now + 30_000).map((o) => o.displayReference), ['0043', '0045', '0042']);
  assert.deepEqual(visibleOrders(tickets, 'station', now).map((o) => o.displayReference), ['0042', '0043', '0045'], 'it leaves the stations at once');
});

test('a ticket a manager closed was handed off by nobody', () => {
  const entry = (generation: number, byManager?: boolean) => ({ generation, kind: 'original', committedAt: '2026-01-15T17:30:00.000Z', by: 'Olivia Owner', ...(byManager === undefined ? {} : { closedByManager: byManager }) });
  const ticket = (readiness: string, generation: number, handoffs: BoardOrder['handoffs']) => {
    const o = order('0042', [{ tasks: [['Grill', 'ready']] }], ['Grill'], readiness);
    return { ...o, run: { ...o.run!, generation }, handoffs };
  };
  assert.equal(closedByManager(ticket('handed_off', 1, [entry(1, true)])), true);
  assert.equal(closedByManager(ticket('handed_off', 1, [entry(1, false)])), false);
  assert.equal(closedByManager(ticket('handed_off', 1, [entry(1)])), false, 'an older server does not say');
  assert.equal(closedByManager(ticket('handed_off', 2, [entry(1, true), entry(2, false)])), false, 'the food that went out last counts');
  assert.equal(closedByManager(ticket('waiting', 2, [entry(1, true)])), false, 'a replacement is being made');
});

test('a row at the pass names the stations that still owe it, and how much', () => {
  const ticket = order('0042', [
    { tasks: [['Grill', 'preparing'], ['Assembly', 'queued']] },
    { tasks: [['Grill', 'queued'], ['Assembly', 'ready']] },
    { item: 'Fries', tasks: [['Fryer', 'ready']] },
  ]);
  const rows = passGroups(ticket).map((group) => owed(group.portions).map(({ label, count }) => [label, count]));
  assert.deepEqual(rows, [[['Assembly', 1], ['Grill', 2]], []]);
});

test('a ticket is late at the target time and very late at twice it', () => {
  assert.equal(wait(9, 10), 'onTime');
  assert.equal(wait(10, 10), 'late');
  assert.equal(wait(19, 10), 'late');
  assert.equal(wait(20, 10), 'veryLate');
  assert.equal(wait(6, 6), 'late', "the owner's own target, not a fixed ten minutes");
  assert.equal(wait(12, 6), 'veryLate');
  assert.equal(wait(0, 0), 'onTime', 'a nonsense target never makes a new ticket late');
});

test('recorded boards carry the target time and the undo offer', () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.json`, import.meta.url), 'utf8')) as Board;
  const station = read('board-station');
  assert.equal(station.targetTicketMinutes, 10);
  const tasks = station.orders.flatMap((o) => o.portions).flatMap((p) => p.tasks);
  assert.ok(tasks.some((t) => t.undoStartUntil), 'the cook who just tapped Start is offered the undo');
  assert.ok(tasks.filter((t) => !t.mine).every((t) => t.undoStartUntil === null), "never for another station's task");
  assert.ok(read('board-expediter').orders.flatMap((o) => o.portions).flatMap((p) => p.tasks).every((t) => t.undoStartUntil === null), 'the pass did not start anything');
});

test('recorded boards group without losing a portion', () => {
  for (const name of ['board-station', 'board-expediter', 'board-owner', 'board-held']) {
    const board = JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.json`, import.meta.url), 'utf8')) as Board;
    assert.ok(Array.isArray(board.orders), name);
    for (const o of board.orders) {
      const mine = o.portions.flatMap((p) => p.tasks.filter((t) => t.mine)).length;
      assert.equal(stationGroups(o).reduce((n, g) => n + g.count, 0), mine, `${name} #${o.displayReference}`);
      assert.equal(passGroups(o).reduce((n, g) => n + g.count, 0), o.portions.length, `${name} #${o.displayReference}`);
      for (const p of o.portions) assert.equal(typeof displayName(p), 'string');
    }
  }
});

/** An open change to the first portion of a ticket. */
const changeOn = (ticket: BoardOrder, extra: Partial<Change> = {}): Change => ({
  id: uid(), kind: 'modifier_changed', summary: 'Burger changed', itemName: 'Burger', newModifiers: [{ name: 'No onion', quantity: '1' }], newNote: null,
  attemptId: ticket.portions[0]!.attemptId, orderLineId: ticket.portions[0]!.orderLineId, allowedDecisions: ['retain', 'cancel', 'replace'], ...extra,
});

test('a decision carries the version on the board now, not the one its sheet opened with', () => {
  const base = order('0042', [{}, {}]);
  const change = changeOn(base);
  const saw = { ...base, changes: [change] };
  assert.deepEqual(decisionCheck(saw, saw, change, 'retain'), { state: 'send', version: 1, changeId: change.id });
  assert.deepEqual(decisionCheck({ ...saw, version: 5 }, saw, change, 'retain'), { state: 'send', version: 5, changeId: change.id });
  // An update to another item makes the server list this change again, under a new id.
  const again = { ...change, id: uid() };
  const elsewhere = changeOn(base, { attemptId: base.portions[1]!.attemptId });
  assert.deepEqual(decisionCheck({ ...saw, version: 6, changes: [elsewhere, again] }, saw, change, 'retain'), { state: 'send', version: 6, changeId: again.id });
});

test('a decision is not sent about a change the person has not read', () => {
  const base = order('0042', [{}, {}]);
  const change = changeOn(base);
  const saw = { ...base, changes: [change] };
  // The POS changed the item again: the first change was replaced by another.
  const next = changeOn(base, { newModifiers: [{ name: 'Extra cheese', quantity: '1' }] });
  assert.deepEqual(decisionCheck({ ...base, version: 2, changes: [next] }, saw, change, 'retain'), { state: 'changed', change: next });
  // The same change, saying something else now.
  const reworded = { ...change, newNote: 'Allergy: sesame' };
  assert.deepEqual(decisionCheck({ ...base, version: 2, changes: [reworded] }, saw, change, 'retain'), { state: 'changed', change: reworded });
  // A newer change that does not allow this decision, a change to another portion, no change, and no ticket.
  const elsewhere = changeOn(base, { attemptId: base.portions[1]!.attemptId });
  for (const changes of [[{ ...next, allowedDecisions: ['dismiss'] }], [elsewhere], []]) assert.deepEqual(decisionCheck({ ...base, changes }, saw, change, 'retain'), { state: 'closed' });
  assert.deepEqual(decisionCheck(undefined, saw, change, 'retain'), { state: 'closed' });
});

test('a decision about a portion that was remade meanwhile is not sent until that was said', () => {
  const base = order('0042', [{}, {}]);
  const change = changeOn(base);
  const saw = { ...base, changes: [change] };
  const now = { ...saw, version: 3, portions: base.portions.slice(1) };
  assert.deepEqual(decisionCheck(now, saw, change, 'retain'), { state: 'remade' });
  // Once seen, the change is still open and still has to be decided.
  assert.deepEqual(decisionCheck(now, now, change, 'retain'), { state: 'send', version: 3, changeId: change.id });
  // The server may move the change along to the portion that is made instead.
  const moved = { ...now, changes: [{ ...change, attemptId: base.portions[1]!.attemptId }] };
  assert.deepEqual(decisionCheck(moved, saw, change, 'retain'), { state: 'remade' });
  assert.deepEqual(decisionCheck(moved, moved, change, 'retain'), { state: 'send', version: 3, changeId: change.id });
});

test('a replacement carries the version on the board now, and waits when the ticket moved on unseen', () => {
  const saw = order('0044', [{}], ['Grill'], 'handed_off');
  assert.deepEqual(replacementCheck({ ...saw, version: 7 }, saw), { state: 'send', version: 7 });
  assert.deepEqual(replacementCheck(undefined, saw), { state: 'send', version: 1 }, 'a ticket off the board is for the server to judge');
  const late = changeOn(saw, { kind: 'late_change_after_handoff', attemptId: null, orderLineId: null, allowedDecisions: ['dismiss'] });
  const now = { ...saw, version: 2, changes: [late] };
  assert.deepEqual(replacementCheck(now, saw), { state: 'changed', changes: [late] });
  assert.deepEqual(replacementCheck(now, now), { state: 'send', version: 2 });
  const read = { ...saw, changes: [changeOn(saw)] };
  assert.deepEqual(replacementCheck({ ...read, version: 3, changes: [{ ...read.changes[0]!, id: uid() }] }, read), { state: 'send', version: 3 }, 'a change listed again was read before');
  assert.deepEqual(replacementCheck({ ...saw, version: 2, run: { ...saw.run!, id: uid(), generation: 2 } }, saw), { state: 'reopened' });
});

test('only a replacement is called one, and replacements are counted', () => {
  const trips = ['original', 'original', 'replacement', 'original', 'replacement'].map((kind, index) => ({ generation: index + 1, kind }));
  assert.deepEqual(trips.map((trip) => tripName(trip, trips)), [null, 'Later items', 'Replacement', 'Later items', 'Replacement 2']);
  // Where the others are not known, it is not numbered.
  assert.equal(tripName({ generation: 5, kind: 'replacement' }, []), 'Replacement');
  // An older server sends no kind: every run after the first was a replacement.
  const old = [1, 2, 3].map((generation) => ({ generation }));
  assert.deepEqual(old.map((trip) => tripName(trip, old)), [null, 'Replacement', 'Replacement 2']);
});

test('words that speak of an allergy are marked, in both languages; nothing else is taken for one', () => {
  for (const text of ['Peanut allergy', 'ALLERGIC to shellfish', 'allergen: sesame', 'Alergia al cacahuate', 'alérgico a la nuez', 'NUT_ALLERGY', 'PeanutAllergy', '2ALLERGY']) assert.ok(namesAllergy(text), text);
  for (const text of ['Gluten free', 'No peanuts', 'Energy drink', 'Galleria sauce', '']) assert.ok(!namesAllergy(text), text);
});

test('a note that names a common allergen stands out as an allergy does', () => {
  for (const note of ['No peanuts', 'nut free please', 'Gluten free', 'sin nueces', 'sin maní', 'NO MARISCOS', 'Shellfish!', 'celiac', 'celíaca', 'no dairy', 'without egg', 'sin huevo', 'intolerante a la lactosa', 'Soy intolerance', 'Peanut allergy']) assert.ok(noteWarns(note), note);
  // Asked for, not left out; or nothing to do with an allergen. Coconut and doughnut are not nuts.
  for (const note of ['Extra egg on top', 'Milk on the side', 'con leche', 'No onions', 'Sin cebolla', 'Well done', 'Table by the window', 'No coconut', 'doughnut to go', '']) assert.ok(!noteWarns(note), note);
});

test('an allergy that comes after the start is said on the dish, and what was dropped with it', () => {
  const ticket = order('0050', [{ modifiers: ['Extra pickles'], note: 'cut in half', tasks: [['Grill', 'preparing']], changed: true, now: [['No onion'], 'PEANUT ALLERGY'] }, {}, { now: [[], null] }]);
  const portion = ticket.portions[0]!;
  const found = news(portion)!;
  assert.deepEqual([found.item, found.wanted.map((m) => m.name), found.note, found.dropped.map((m) => m.name), found.droppedNote], [null, ['No onion'], 'PEANUT ALLERGY', ['Extra pickles'], 'cut in half']);
  assert.deepEqual(lateWarnings(portion), ['PEANUT ALLERGY']);
  assert.deepEqual(wantedNow(found), [{ text: 'Now: No onion', warns: false }, { text: 'Now: PEANUT ALLERGY', warns: true }]);
  assert.ok(warns(portion));
  assert.equal(toMake(portion), 'Burger · Extra pickles · cut in half · PEANUT ALLERGY', 'what is still to make names it too');
  assert.deepEqual(ticket.portions.slice(1).map(news), [null, null], 'nothing is said where the order asks for what is made');
});

test('a portion made before an allergy is never in the row of one that is as asked for', () => {
  const kept: Spec = { tasks: [['Grill', 'preparing']], now: [[], 'No shellfish'] };
  const plain: Spec = { tasks: [['Grill', 'preparing']] };
  assert.deepEqual(counts(stationGroups(order('0051', [kept, plain, kept]))), [2, 1]);
  assert.deepEqual(counts(passGroups(order('0051', [kept, plain]))), [1, 1]);
});

test('the kind of a change is said on the dish it is about', () => {
  const base = order('0052', [{ changed: true }, { changed: true }]);
  const ticket = { ...base, changes: [changeOn(base, { kind: 'line_canceled' }), changeOn(base, { kind: 'quantity_reduced', attemptId: base.portions[1]!.attemptId })] };
  assert.deepEqual(ticket.portions.map((p) => waitsFor(openChange(p, ticket)?.kind, true)), ['Canceled · needs a decision', 'Fewer wanted · needs a decision']);
  assert.deepEqual(counts(passGroups(ticket)), [1, 1], 'two different changes are two rows');
  assert.equal(waitsFor(undefined, false), 'Changed · waiting for the pass');
});

test('a replacement offers what the order asks for now, and what it gained after hand off', () => {
  const served = order('0053', [{ item: 'Fries', now: [[], 'No shellfish'] }, { item: 'Fries', now: [[], 'No shellfish'] }], ['Grill'], 'handed_off');
  const line = served.portions[0]!.orderLineId;
  const late = changeOn(served, {
    kind: 'late_change_after_handoff', attemptId: null, orderLineId: null, allowedDecisions: ['dismiss', REPLACEMENT],
    lines: [
      { orderLineId: line, itemName: 'Fries', change: 'more', quantity: '3', leftKitchen: '2', modifiers: [], note: 'No shellfish' },
      { orderLineId: 'new', itemName: 'Burger', change: 'added', quantity: '1', leftKitchen: '0', modifiers: [{ name: 'No onion', quantity: '1' }], note: null },
      { orderLineId: 'gone', itemName: 'Soup', change: 'removed', quantity: '0', leftKitchen: '1', modifiers: [], note: null },
    ],
  });
  const lines = replacementLines({ ...served, changes: [late] });
  assert.deepEqual(lines.map((l) => [l.name, l.most, l.modifiers.map((m) => m.name).join(), l.note]), [['Fries', 3, '', 'No shellfish'], ['Burger', 1, 'No onion', null]]);
  assert.deepEqual(replacementLines(served).map((l) => [l.name, l.most]), [['Fries', 2]]);
  assert.equal(changeText(late), 'The order changed after this ticket was done. 3 Fries wanted, 2 made · No shellfish. Added: 1 Burger · No onion. Canceled: Soup.');
  assert.deepEqual([offered(late, true), offered(late, false)], [['dismiss', REPLACEMENT], ['dismiss']], 'only somebody who may send a replacement is offered one');
  // Said differently now: whoever fills in a replacement reads it first.
  const reworded = { ...late, id: uid(), lines: late.lines!.map((l) => ({ ...l, note: 'Allergy: fish' })) };
  assert.equal(replacementCheck({ ...served, changes: [reworded] }, { ...served, changes: [late] }).state, 'changed');
});
