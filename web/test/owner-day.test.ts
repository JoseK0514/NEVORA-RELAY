// The owner's day in the browser: addresses, wording and numbers, and that the server still sends
// every field these screens read. The recorded answers come from the server's own contract tests.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { match, tabAfter, tabOf } from '../src/owner/match.ts';
import * as words from '../src/owner/day/words.ts';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.json`, import.meta.url), 'utf8'));
const has = (object: Record<string, unknown>, keys: string, what: string) => {
  for (const key of keys.split(' ')) assert.ok(object && key in object, `${what} has no "${key}"`);
};
const every = (rows: Record<string, unknown>[], keys: string, what: string) => {
  assert.ok(rows.length > 0, `${what}: the recorded answer has none, so nothing was checked`);
  for (const row of rows) has(row, keys, what);
};
const NY = 'America/New_York';

// MARK: Addresses

test('an address matches one screen, and what is in it is decoded', () => {
  assert.deepEqual(match('/today', '/today'), {});
  assert.deepEqual(match('/orders/:id', '/orders/8f'), { id: '8f' });
  assert.deepEqual(match('/orders/:id/portions/:attempt', '/orders/8f/portions/a%20b'), { id: '8f', attempt: 'a b' });
  assert.equal(match('/orders/:id', '/orders'), null);
  assert.equal(match('/orders/:id', '/orders/'), null, 'a missing id is not an order');
  assert.equal(match('/orders/:id', '/orders/8f/portions'), null);
  assert.equal(match('/today', '/today/late'), null);
  assert.equal(match('/orders/:id', '/orders/%E0%A4%A'), null, 'a broken address is not found, not a crash');
});

test('each screen keeps its tab marked', () => {
  for (const path of ['/today', '/today/late', '/orders', '/orders/8f/portions/2', '/overview', '/days']) assert.equal(tabOf(path), '/today', path);
  assert.equal(tabOf('/kitchen'), '/kitchen');
  for (const path of ['/inventory', '/inventory/items/3', '/recipes', '/recipes/8f']) assert.equal(tabOf(path), '/inventory', path);
  assert.equal(tabOf('/setup/pos'), '/setup');
  assert.equal(tabOf('/nowhere'), null);
});

test('an order stays in the tab it was opened from', () => {
  assert.equal(tabAfter('/orders/8f', '/inventory'), '/inventory', 'from stock history');
  assert.equal(tabAfter('/orders/8f/portions/2', '/inventory'), '/inventory', 'and on to one portion');
  assert.equal(tabAfter('/orders/8f', '/setup'), '/setup');
  assert.equal(tabAfter('/orders/8f', null), '/today', 'opened by its address');
  assert.equal(tabAfter('/orders', '/inventory'), '/today', 'the list of orders has a tab of its own');
  assert.equal(tabAfter('/inventory/3', '/today'), '/inventory');
});

test('no two of the day screens share an address, and the agreed ones are all there', () => {
  const source = readFileSync(new URL('../src/owner/day/routes.tsx', import.meta.url), 'utf8');
  const paths = [...source.matchAll(/path: '([^']+)'/g)].map((found) => found[1]);
  assert.equal(new Set(paths).size, paths.length);
  const agreed = '/today /orders /orders/:id /overview /days /kitchen /setup /setup/team /setup/devices /setup/pin /setup/pos /setup/restaurant /setup/problems /setup/audit /setup/export /setup/recovery /setup/simulated-pos';
  for (const path of agreed.split(' ')) assert.ok(paths.includes(path), `${path} has no screen`);
  for (const kind of ['completed', 'times', 'late', 'remakes', 'low', 'waste']) assert.ok(source.includes(`'${kind}'`), `/today/${kind} has no screen`);
});

// MARK: Numbers and dates in words

test('quantities keep the digits the server sent', () => {
  assert.equal(words.amount('4.85', 'kg'), '4.850 kg');
  assert.equal(words.amount('9.000', 'each'), '9 each');
  assert.equal(words.amount('0.5', 'l'), '0.500 L');
  assert.equal(words.amount('123456789012.125', 'kg'), '123,456,789,012.125 kg');
  assert.equal(words.amount(null, 'kg'), '—');
  assert.equal(words.amount('2'), '2');
  assert.equal(words.signed('-0.15', 'kg'), '−0.150 kg');
  assert.equal(words.signed('1', 'each'), '+1 each');
  assert.equal(words.signed('0.000', 'kg'), '0.000 kg', 'no change has no sign');
});

test('a typed amount becomes plain decimal text, and anything else is refused', () => {
  assert.equal(words.parseAmount(' 1,250.5 '), '1250.5');
  for (const wrong of ['', '-1', '1.2.3', '1e3', 'ten', '1.1234567']) assert.equal(words.parseAmount(wrong), null, wrong);
});

test('how long an order took', () => {
  assert.equal(words.duration(45), '45 sec');
  assert.equal(words.duration(8 * 60), '8 min');
  assert.equal(words.duration(65 * 60), '1 hr 5 min');
  assert.equal(words.duration(-3), '0 sec');
  assert.equal(words.kitchenTime({ seconds: 720, late: true, handedOffAt: '2026-01-01T00:00:00Z' }), 'In the kitchen for 12 min · late');
  assert.equal(words.kitchenTime({ seconds: 60, late: false, handedOffAt: null }), 'In the kitchen for 1 min so far');
  assert.equal(words.kitchenTime({ seconds: null, late: null, handedOffAt: null }), null);
});

test('a service day is a calendar date and never moves with a time zone', () => {
  assert.equal(words.serviceDay('2026-12-24'), 'Thursday, December 24, 2026');
  assert.equal(words.shiftDay('2026-03-01', -1), '2026-02-28');
  assert.equal(words.shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(words.shiftDay('2026-03-08', 1), '2026-03-09', 'the clock change does not repeat a day');
});

test('times are in the restaurant’s time zone, with the date once it is another day', () => {
  const now = new Date('2026-12-25T04:30:00Z');
  assert.equal(words.dayAwareTime('2026-12-25T03:47:00Z', NY, now), '10:47 PM');
  assert.equal(words.dayAwareTime('2026-12-23T22:42:00Z', NY, now), 'Dec 23, 2026, 5:42 PM');
  assert.equal(words.clockTime('04:00'), '4:00 AM');
  assert.equal(words.clockTime('00:30'), '12:30 AM');
});

test('time zones are found by any part of their name', () => {
  const zones = ['America/New_York', 'America/Los_Angeles', 'Europe/Madrid'];
  assert.deepEqual(words.zonesMatching(zones, 'new york'), ['America/New_York']);
  assert.equal(words.zonesMatching(zones, ' ').length, 3);
});

// MARK: Lists behind the numbers

const ticket = (orderId: string, handedOffAt: string | null, seconds = 60, late = false) => ({
  runId: `${orderId}-${handedOffAt}`,
  orderId,
  displayReference: orderId,
  serviceType: 'dine_in',
  tableRef: null,
  pickupRef: null,
  replacement: false,
  openedAt: '2026-01-01T10:00:00Z',
  handedOffAt,
  seconds,
  late,
});

test('completed orders count each order once, most recent first', () => {
  const rows = words.completedOrders([ticket('a', '2026-01-01T12:00:00Z'), ticket('b', '2026-01-01T11:00:00Z'), ticket('a', '2026-01-01T13:00:00Z'), ticket('c', null)]);
  assert.deepEqual(rows.map((r) => [r.orderId, r.handedOffAt]), [['a', '2026-01-01T12:00:00Z'], ['b', '2026-01-01T11:00:00Z']]);
});

test('late orders come longest first, and older pages never repeat a row', () => {
  assert.deepEqual(words.lateOrders([ticket('a', null, 700, true), ticket('b', null, 90), ticket('c', null, 900, true)]).map((r) => r.orderId), ['c', 'a']);
  const row = (id: string, minute: number) => ({ id, at: `2026-12-24T10:${minute}:00.000Z` });
  const ids = (first: string[], more: boolean, older: string[]) =>
    words.joinPages(first.map((id) => row(id, 60 - Number(id))), more, older.map((id) => row(id, 60 - Number(id))), (r) => r.at).map((r) => r.id);
  assert.deepEqual(ids(['10', '12'], true, ['12', '13']), ['10', '12', '13'], 'nothing twice');
  assert.deepEqual(ids(['10', '12'], true, ['11', '12', '13']), ['10', '12', '13'], 'a row that left the first page left the list');
  assert.deepEqual(ids(['10', '12'], false, ['13']), ['10', '12'], 'nothing comes after the only page');
});

test('small wording', () => {
  assert.equal(words.placeOf({ serviceType: 'dine_in', tableRef: '4', pickupRef: null }), 'Dine in · Table 4');
  assert.equal(words.initials('Olivia  Owner'), 'OO');
  assert.equal(words.initials(''), '');
  assert.equal(words.coverageText({ tracked: 1, total: 6 }), '1 of 6 items tracks stock');
  assert.equal(words.remakeName(2), 'remake');
  assert.equal(words.remakeName(3), 'remake 2');
  assert.equal(words.pinWellFormed('1234'), true);
  for (const pin of ['123', '123456789', '12a4']) assert.equal(words.pinWellFormed(pin), false, pin);
  assert.equal(words.reasonValid('  ok '), false);
  assert.equal(words.auditAction('something.new_here'), 'Something · new here', 'an action this build does not know is still readable');
});

// MARK: What the server sends

test('Today, and each list adds up to its number', () => {
  const today = fixture('today');
  has(today, 'serviceDay targetTicketMinutes numbers attention tickets remakes low waste coverage', 'today');
  has(today.numbers, 'ordersCompleted averageTicketSeconds lateOrders remakes runningLow wasted', 'today numbers');
  has(today.attention, 'needsDecision openExceptions unclassifiedPortions inRecovery pos', 'today attention');
  every(today.tickets, 'runId orderId displayReference serviceType tableRef pickupRef replacement openedAt handedOffAt seconds late', 'today ticket');
  // The recorded day has nothing wasted; the end-to-end run reads a real waste row.
  for (const row of today.waste) has(row, 'id kind name quantity unit reason at by orderId displayReference ingredientId', 'today waste');
  assert.equal(words.completedOrders(today.tickets).length, today.numbers.ordersCompleted);
  assert.equal(words.lateOrders(today.tickets).length, today.numbers.lateOrders);
  assert.equal(today.remakes.length, today.numbers.remakes);
  assert.equal(today.low.length, today.numbers.runningLow);
  assert.equal(today.waste.length, today.numbers.wasted);
});

test('right now, orders and the daily review', () => {
  const overview = fixture('overview');
  has(overview, 'serviceDay kitchen stations inventory exceptions integration authority', 'overview');
  has(overview.kitchen, 'cooking ready held needsDecision handedOffToday ordersToday oldestOpenAt', 'overview kitchen');
  every(overview.stations, 'id label queued preparing oldestAt', 'overview station');
  const orders = fixture('orders');
  has(orders, 'orders nextBefore', 'orders');
  every(orders.orders, 'id displayReference serviceType tableRef pickupRef kitchenState commercialState placedAt runs openChanges summary', 'order row');
  const review = fixture('daily-review');
  has(review, 'serviceDay isToday window kitchen exceptions usage preparedFood', 'daily review');
  has(review.kitchen, 'orders canceledOrders handoffs replacementRuns remakes portionsStarted averagePrepSeconds', 'daily review kitchen');
  every(review.usage, 'ingredientId name baseUnit consumed received spoiled adjusted', 'daily review usage');
});

test('one order in full', () => {
  const details = readdirSync(new URL('../../contracts/fixtures/', import.meta.url)).filter((name) => /^order-\d+\.json$/.test(name));
  assert.ok(details.length > 0);
  for (const file of details) {
    const detail = fixture(file.replace('.json', ''));
    has(detail, 'order lines runs changes handoffs timeline', file);
    has(detail.order, 'id displayReference externalOrderId serviceType tableRef pickupRef kitchenState commercialState paymentState placedAt revisionNo recoveryRequired', file);
    every(detail.lines, 'id name orderedQuantity releasedQuantity canceled modifiers note blockedReason', `${file} line`);
    every(detail.timeline, 'at kind text actor refId', `${file} timeline`);
    for (const run of detail.runs) {
      has(run, 'id generation kind state reason handedOffAt seconds late attempts', `${file} run`);
      for (const attempt of run.attempts) {
        has(attempt, 'id portionNo attemptNumber current state itemName recipe consumed remakeReason canceledReason tasks reservations movements dispositionRecord', `${file} attempt`);
        for (const task of attempt.tasks) has(task, 'id stationLabel state startedAt startedBy readyAt readyBy', `${file} task`);
        for (const movement of attempt.movements) has(movement, 'id ingredientId ingredient baseUnit quantity kind onHandAfter occurredAt actor', `${file} movement`);
      }
    }
  }
});

test('people, devices and the POS connection', () => {
  const team = fixture('team');
  has(team, 'members invitations roles stations', 'team');
  every(team.members, 'membershipId displayName email role hasPin permissions stationIds reason expiresAt expired isYou', 'member');
  every(team.roles, 'role defaults allowed', 'role');
  for (const role of team.roles) for (const permission of role.allowed) assert.ok(!/[._]/.test(words.permissionLabel(permission)), `${permission} has no words`);
  const devices = fixture('devices');
  has(devices, 'devices pendingEnrollments stations', 'devices');
  every(devices.devices, 'id label mode stationIds status enrolledAt enrolledBy lastSeenAt revokedAt unlockedBy', 'device');
  const pos = fixture('integration');
  has(pos, 'connection capabilities intake recentEvents failedWork', 'integration');
  has(pos.connection, 'id displayName status externalLocationId externalLocationName lastEventAt lastAppliedAt lastReconciledAt lastError', 'connection');
  every(pos.recentEvents, 'id eventType externalOrderId state outcome receivedAt', 'event');
  every(fixture('provider-locations').locations, 'externalLocationId name', 'POS location');
  assert.equal(typeof words.connectionExplanation(pos.connection.status), 'string');
});

test('the codes shown once arrive where the screens look for them', () => {
  for (const name of ['command-invite', 'command-enrollment']) assert.equal(typeof fixture(name).result?.shownOnce?.code, 'string', name);
});

test('problems, the audit log, recovery and the testing tools', () => {
  every(fixture('exceptions-open').exceptions, 'id type summary orderId orderReference status createdAt', 'open problem');
  every(fixture('exceptions-resolved').exceptions, 'id resolution resolutionNote resolvedBy resolvedAt', 'resolved problem');
  const audit = fixture('audit');
  has(audit, 'events nextBefore', 'audit');
  every(audit.events, 'id action actor device reason at', 'audit event');
  has(fixture('recovery-none'), 'case orders balances', 'recovery');
  has(fixture('meta'), 'environment', 'meta');
  const sim = fixture('simpos-state');
  has(sim, 'deliveryMode credentialsValid catalog orders events', 'simulated POS');
  every(sim.orders, 'id rev ticket status payment items', 'simulated ticket');
  every(sim.catalog.items, 'id title', 'simulated item');
});
