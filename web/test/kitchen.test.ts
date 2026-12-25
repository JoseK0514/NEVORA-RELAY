// How tickets are read on the kitchen screens. The same cases as ios/RelayTests/KitchenWorkTests,
// so the browser and the iPad group, total and report the same way.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { displayName } from '../src/format.ts';
import { contributes, missing, passGroups, shownNote, spansStations, stationGroups, totals, visibleOrders } from '../src/kitchen.ts';
import type { Board, BoardOrder } from '../src/types.ts';

interface Spec {
  item?: string;
  variation?: string;
  quantity?: string;
  modifiers?: string[];
  note?: string;
  tasks?: [string, string][];
  remake?: string;
  changed?: boolean;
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
  assert.deepEqual(visibleOrders(tickets, 'station').map((o) => o.displayReference), ['0043', '0044']);
  assert.deepEqual(visibleOrders(tickets, 'expediter').map((o) => o.displayReference), ['0044', '0042', '0043']);
});

// The boards the server's contract tests record. If the server's shape changes, these change with it.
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
