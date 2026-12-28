// The owner's day in the browser: addresses, wording and numbers, and that the server still sends
// every field these screens read. The recorded answers come from the server's own contract tests.
import assert from 'node:assert/strict';
import { globSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setLanguage } from '../src/i18n.ts';
import { alreadyKnown, remember } from '../src/owner/memory.ts';
import { match, tabAfter, tabOf } from '../src/owner/match.ts';
import { needsYou, urgentFirst } from '../src/owner/day/attention.ts';
import { fixFor, jobToRetry, ordersSentText, outcomesOf, problemText, problemTitle, resolvable, unconfirmed } from '../src/owner/day/problems.ts';
import { passwordWords } from '../src/owner/passwords.ts';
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
  for (const path of ['/today', '/today/late', '/orders', '/orders/8f/portions/2', '/days']) assert.equal(tabOf(path), '/today', path);
  for (const path of ['/kitchen', '/overview']) assert.equal(tabOf(path), '/kitchen', path);
  for (const path of ['/inventory', '/inventory/items/3']) assert.equal(tabOf(path), '/inventory', path);
  for (const path of ['/setup/pos', '/menu', '/recipes', '/recipes/8f']) assert.equal(tabOf(path), '/setup', path);
  assert.equal(tabOf('/nowhere'), null);
});

test('an order stays in the tab it was opened from', () => {
  assert.equal(tabAfter('/orders/8f', '/inventory'), '/inventory', 'from stock history');
  assert.equal(tabAfter('/orders/8f/portions/2', '/inventory'), '/inventory', 'and on to one portion');
  assert.equal(tabAfter('/orders/8f', '/setup'), '/setup');
  assert.equal(tabAfter('/orders/8f', null), '/today', 'opened by its address');
  assert.equal(tabAfter('/orders', '/inventory'), '/today', 'the list of orders has a tab of its own');
  assert.equal(tabAfter('/inventory/3', '/today'), '/inventory');
  assert.equal(tabAfter('/overview', '/setup'), '/setup', 'Right now, for someone without the Kitchen tab');
  assert.equal(tabAfter('/overview', '/kitchen'), '/kitchen');
});

test('no two of the day screens share an address, and the agreed ones are all there', () => {
  const source = ['routes', 'account'].map((file) => readFileSync(new URL(`../src/owner/day/${file}.tsx`, import.meta.url), 'utf8')).join('\n');
  const paths = [...source.matchAll(/(?:path: |^ +\[)'(\/[^']+)'/gm)].map((found) => found[1]);
  assert.equal(new Set(paths).size, paths.length);
  const agreed = '/today /orders /orders/:id /overview /days /kitchen /setup /setup/more /setup/account /setup/checklist /setup/support /setup/team /setup/devices /setup/pin /setup/email /setup/password /setup/recovery-code /setup/sign-ins /setup/delete-account /setup/pos /setup/restaurant /setup/problems /setup/audit /setup/export /setup/recovery /setup/simulated-pos /today/report /today/low /today/waste';
  for (const path of agreed.split(' ')) assert.ok(paths.includes(path), `${path} has no screen`);
  for (const kind of ['old', 'completed', 'times', 'late', 'remakes']) assert.ok(source.includes(`'${kind}'`), `/today/${kind} has no screen`);
});

// MARK: Numbers and dates in words

test('quantities keep the digits the server sent', () => {
  assert.equal(words.amount('4.85', 'kg'), '4.85 kg');
  assert.equal(words.amount('9.000', 'each'), '9 each');
  assert.equal(words.amount('0.5', 'l'), '0.5 L');
  assert.equal(words.amount('123456789012.125', 'kg'), '123,456,789,012.125 kg');
  assert.equal(words.amount(null, 'kg'), '—');
  assert.equal(words.amount('2'), '2');
  assert.equal(words.signed('-0.15', 'kg'), '−0.15 kg');
  assert.equal(words.signed('1', 'each'), '+1 each');
  assert.equal(words.signed('0.000', 'kg'), '0 kg', 'no change has no sign');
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
  assert.equal(words.serviceDay('2026-12-24', true), 'Thursday, December 24, 2026');
  assert.equal(words.serviceDay('2026-12-24', false), 'Thursday, December 24', 'one line on a phone');
  assert.equal(words.serviceDay('2019-12-24'), 'Tuesday, December 24, 2019', 'another year is said');
  assert.equal(words.shiftDay('2026-03-01', -1), '2026-02-28');
  assert.equal(words.shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(words.shiftDay('2026-03-08', 1), '2026-03-09', 'the clock change does not repeat a day');
  // Each tap counts from the day asked for last, and none goes past today.
  assert.equal(words.stepDay(null, -1, '2026-01-02'), '2026-01-01');
  assert.equal(words.stepDay(words.stepDay(null, -1, '2026-01-02'), -1, '2026-01-02'), '2025-12-31');
  assert.equal(words.stepDay('2025-12-31', 1, '2026-01-02'), '2026-01-01');
  assert.equal(words.stepDay('2026-01-01', 1, '2026-01-02'), null, 'today is not an earlier day');
  assert.equal(words.stepDay('nonsense', -1, '2026-01-02'), '2026-01-01');
  assert.equal(words.isDay('2026-12-24'), true);
  for (const wrong of ['', '2026-02-30', '2026-12', 'yesterday', '0026-12-24']) assert.equal(words.isDay(wrong), false, wrong);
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
  closedByManager: false,
});

test('completed orders count each order once, most recent first', () => {
  const rows = words.completedOrders([ticket('a', '2026-01-01T12:00:00Z'), ticket('b', '2026-01-01T11:00:00Z'), ticket('a', '2026-01-01T13:00:00Z'), ticket('c', null)]);
  assert.deepEqual(rows.map((r) => [r.orderId, r.handedOffAt]), [['a', '2026-01-01T12:00:00Z'], ['b', '2026-01-01T11:00:00Z']]);
});

test('late orders come longest first, and older pages never repeat a row', () => {
  assert.deepEqual(words.lateOrders([ticket('a', null, 700, true), ticket('b', null, 90), ticket('c', null, 900, true)]).map((r) => r.orderId), ['c', 'a']);
  assert.deepEqual(words.lateOrders([ticket('a', null, 700, true), ticket('b', '2026-01-01T11:00:00Z', 1900, true)]).map((r) => r.orderId), ['a', 'b'], 'one still in the kitchen comes before one that has left');
  assert.deepEqual(words.lateOrders([{ ...ticket('a', '2026-01-01T11:00:00Z'), seconds: null, late: null, closedByManager: true }]), [], 'a ticket a manager closed has no time');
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
  const account = { 'access.member.left': 'Left the team', 'business.handed_over': 'Restaurant handed over', 'business.closed': 'Restaurant closed', 'access.email.changed': 'Email changed', 'access.password.created': 'Password created', 'access.password.reset_by_email': 'New password chosen by email', 'access.sessions.ended': 'Signed out other devices' };
  for (const [action, said] of Object.entries(account)) assert.equal(words.auditAction(action), said, 'the same words as the iPhone app');
  assert.equal(words.auditAction('something.new_here'), 'Something · new here', 'an action this build does not know is still readable');
});

// MARK: What needs the owner

const attention = (now: Record<string, unknown> = {}) => ({ ...fixture('today'), attention: { ...fixture('today').attention, needsDecision: 0, openExceptions: 0, lateNow: 0, oldTickets: 0, ...now }, oldTickets: [] as never[], low: [] as never[], numbers: { ...fixture('today').numbers, runningLow: 0 } });
const everything = () => true;
const known = { setup: null, problems: [], demo: false, canAny: everything };

test('Today starts with the most urgent thing, and is calm when there is nothing', () => {
  const texts = (now: Record<string, unknown>, setup: unknown = null, demo = false, canAny: (p: string[]) => boolean = everything, problems: unknown = null) =>
    needsYou({ today: attention(now), setup: setup as never, problems: problems as never, demo, canAny }).map((n) => n.text);
  assert.deepEqual(texts({}), []);
  assert.deepEqual(texts({ unclassifiedPortions: 3 }), [], 'nothing can be done about these any more, so they do not call for anyone');
  assert.deepEqual(texts({ openExceptions: 2, needsDecision: 1, oldTickets: 1, lateNow: 3, inRecovery: true, pos: { status: 'degraded' } }), [
    'This location is being recovered. Review open orders and stock.',
    '3 orders are late right now',
    '1 ticket is still open from an earlier day',
    '1 order needs a decision',
    'The POS connection needs a look',
    '2 problems to review',
  ]);
  assert.deepEqual(texts({ pos: null }), ['POS not connected']);
  assert.deepEqual(texts({ pos: null }, null, true), [], 'the practice kitchen has no POS');
  assert.deepEqual(texts({ openExceptions: 1 }, null, false, () => false), [], 'nobody is sent to a screen they may not open');
  const setup = { ...fixture('setup-in-progress'), complete: false, kitchenLive: false };
  assert.deepEqual(texts({ pos: null, lateNow: 1 }, setup), ['Finish setting up the kitchen', '1 order is late right now'], 'connecting the POS is one of the steps, and no alarm');
  assert.deepEqual(texts({ lateNow: 1 }, { ...setup, kitchenLive: true }), ['1 order is late right now', 'The kitchen is live. Next: stock'], 'a kitchen that works comes first, and what is left is last');
});

test('each thing on Today leads to where it is handled, and says so', () => {
  const only = (now: Record<string, unknown>, canAny = everything as (p: string[]) => boolean) => {
    const [need] = needsYou({ ...known, today: attention(now), canAny });
    return [need?.to, need?.action];
  };
  assert.deepEqual(only({ oldTickets: 1 }), ['/today/old', 'See it']);
  assert.deepEqual(only({ lateNow: 1 }), ['/today/late', 'See it']);
  assert.deepEqual(only({ lateNow: 2 }), ['/today/late', 'See them']);
  assert.deepEqual(only({ needsDecision: 1 }), ['/kitchen', 'Open the kitchen']);
  assert.deepEqual(only({ pos: null }), ['/setup/pos', 'Connect it']);
  assert.deepEqual(only({ needsDecision: 1 }, () => false), [undefined, undefined], 'someone without the kitchen reads it, and has nothing to press');
});

test('what keeps a ticket from being cooked is not behind “See all”', () => {
  const types = ['MISSING_RECIPE', 'INCOMPLETE_STOCK_ESTIMATE', 'UNROUTED_ITEM', 'NEGATIVE_STOCK', 'ORDER_INTAKE_FAILED', 'AMBIGUOUS_REVISION', 'RECONCILIATION_FAILED'];
  const problems = types.map((type) => ({ ...(problem(type) as object), id: type })) as never[];
  assert.deepEqual(urgentFirst(problems as { type: string }[]).map((item) => item.type), ['UNROUTED_ITEM', 'ORDER_INTAKE_FAILED', 'AMBIGUOUS_REVISION', 'RECONCILIATION_FAILED', 'MISSING_RECIPE', 'INCOMPLETE_STOCK_ESTIMATE', 'NEGATIVE_STOCK']);
  const rows = needsYou({ ...known, today: attention({ openExceptions: types.length }), problems });
  assert.deepEqual(rows.map((row) => row.problem?.type ?? row.text), ['UNROUTED_ITEM', 'ORDER_INTAKE_FAILED', 'AMBIGUOUS_REVISION', 'See all 7 problems']);
});

test('three problems are rows of their own, each with its fix, and the rest are one tap away', () => {
  const four = ['a', 'b', 'c', 'd'].map((id) => ({ ...(problem('UNROUTED_ITEM') as object), id }));
  const rows = needsYou({ ...known, today: attention({ openExceptions: 4 }), problems: four as never });
  assert.deepEqual(rows.map((row) => row.text), ['Soup has no station', 'Soup has no station', 'Soup has no station', 'See all 4 problems']);
  assert.deepEqual([rows[0]?.action, rows[0]?.fix?.kind, rows[0]?.to], ['Choose its station', 'route', undefined]);
  assert.equal(rows[3]?.to, '/setup/problems');
  const one = needsYou({ ...known, today: attention({ openExceptions: 1 }), problems: [problem('SOMETHING_NEW')] });
  assert.deepEqual([one[0]?.action, one[0]?.to], ['See what happened', '/setup/problems'], 'without a fix it opens where it is explained');
  assert.deepEqual(one.slice(1).map((row) => [row.text, row.to]), [['See details or close a problem', '/setup/problems']], 'the way to the list is there for a single problem too');
  assert.deepEqual(needsYou({ ...known, today: attention(), problems: [] }), [], 'and not without one');
  const pos = needsYou({ ...known, today: attention({ openExceptions: 1, pos: { status: 'degraded' } }), problems: [problem('POS_CONNECTION_DEGRADED')] });
  assert.deepEqual(pos.map((row) => row.text), ['The POS connection needs a look', 'See details or close a problem'], 'the same trouble is not said twice, and its notice can still be closed');
});

// MARK: Closing a ticket

const portion = (state: string, current = true) => ({ state, current }) as never;

test('closing a ticket says what it does to stock before it is done', () => {
  const mixed = words.closing({ attempts: [portion('queued'), portion('queued'), portion('preparing'), portion('canceled'), portion('canceled', false)] });
  assert.deepEqual([mixed.untouched, mixed.started], [2, 1], 'portions replaced or canceled are not counted');
  assert.equal(mixed.cooked, 'Deducts the ingredients of the 2 portions nobody started.');
  assert.equal(mixed.notCooked, 'Deducts nothing for the 2 portions nobody started.');
  assert.equal(mixed.kept, '1 portion was already started. What was already deducted stays deducted either way.');
  const all = words.closing({ attempts: [portion('ready'), portion('preparing')] });
  assert.equal(all.cooked, 'Nothing more is deducted: every portion was started.');
  assert.equal(words.closing({ attempts: [portion('queued')] }).cooked, 'Deducts the ingredients of the portion nobody started.');
});

test('a closed ticket says who closed it, how and when', () => {
  const run = { closedOutcome: null, closedBy: null, handedOffAt: null };
  assert.equal(words.closedTicket({ runs: [run], timeline: [] } as never), null);
  assert.deepEqual(words.closedTicket({ runs: [run, { ...run, closedOutcome: 'not_cooked', closedBy: 'Olivia Owner' }], timeline: [{ kind: 'ticket_closed', at: 'then' }] } as never), { outcome: 'not_cooked', by: 'Olivia Owner', at: 'then' });
});

// MARK: Problems and their fixes

const problem = (type: string, rest: Record<string, unknown> = {}) => ({ type, menuItemId: 'm', recipeId: null, orderId: 'o', orderReference: '12', sourceId: 's', itemName: 'Soup', summary: 'S', status: 'open', ...rest }) as never;

test('each problem has the button that fixes it', () => {
  const title = (item: never) => {
    const fix = fixFor(item, everything);
    return fix && 'title' in fix ? fix.title : null;
  };
  assert.equal(title(problem('UNROUTED_ITEM')), 'Choose its station');
  assert.equal(title(problem('UNROUTED_ITEM', { menuItemId: null })), 'Update the menu from the POS', 'an item the menu lacks comes first');
  assert.equal(title(problem('MISSING_RECIPE')), 'Add its recipe');
  assert.equal(title(problem('UNMAPPED_MODIFIER', { recipeId: 'r' })), 'Open its recipe');
  assert.deepEqual(fixFor(problem('NEGATIVE_STOCK'), everything), { kind: 'open', title: 'Count or add stock', to: '/inventory/s' });
  assert.deepEqual(fixFor(problem('LATE_CHANGE_AFTER_HANDOFF'), everything), { kind: 'open', title: 'Decide on the order', to: '/orders/o' });
  assert.equal(resolvable(problem('LATE_CHANGE_AFTER_HANDOFF')), false);
  assert.equal(fixFor(problem('SOMETHING_NEW'), everything), null);
});

test('POS work that failed is tried again, and only the server calls it done', () => {
  const job = (jobState: string | null, rest: Record<string, unknown> = {}) => problem('ORDER_INTAKE_FAILED', { sourceType: 'job', sourceId: 'j', jobState, resolution: null, ...rest });
  assert.equal(jobToRetry(job('needs_review')), 'j');
  assert.equal(resolvable(job('needs_review')), true);
  assert.deepEqual(outcomesOf(job('needs_review')), ['accepted', 'dismissed'], 'never "fixed": the server refuses it');
  assert.deepEqual(outcomesOf(problem('NEGATIVE_STOCK')), ['fixed', 'accepted', 'dismissed']);
  assert.equal(problemText(job('needs_review')), 'S', 'what went wrong, in the server’s words');
  for (const state of ['pending', 'leased', 'retry_wait']) {
    assert.equal(jobToRetry(job(state)), null, state);
    assert.equal(resolvable(job(state)), false, state);
    assert.equal(fixFor(job(state), everything), null, state);
    assert.ok(problemText(job(state)).includes('hasn’t confirmed'), state);
  }
  const mayNot = fixFor(job('needs_review'), (wanted) => wanted.includes('diagnostics.view'));
  assert.ok(mayNot?.kind === 'ask' && mayNot.text.includes('Ask a manager'));
  const closed = { status: 'resolved', resolution: 'dismissed' };
  assert.equal(jobToRetry(job('needs_review', closed)), 'j', 'a closed notice is still a way back to the update');
  assert.ok(problemText(job('needs_review', closed)).includes('without confirming'));
  const earlier = job('needs_review', { status: 'resolved', resolution: 'reprocessed' });
  assert.equal(unconfirmed(earlier), true, 'an earlier server wrote this when the retry was only queued');
  assert.equal(problemText(earlier), 'Failed · needs review');
  assert.equal(problemText(job('succeeded', { status: 'resolved', resolution: 'reprocessed' })), 'Processed by the server');
});

test('what the server says about the inside of its practice POS is not shown', () => {
  const away = 'The POS could not be reached. Try again.';
  for (const type of ['POS_CONNECTION_DEGRADED', 'RECONCILIATION_FAILED', 'ORDER_INTAKE_FAILED'])
    for (const summary of ['The check for missed tickets failed: Simulated POS is unreachable: fetch failed', 'El punto de venta simulado no está encendido: fetch failed'])
      assert.equal(problemText(problem(type, { sourceType: 'job', jobState: 'needs_review', summary })), away, `${type}: ${summary}`);
  const plain = 'An order update from the POS could not be read: The order came without its items.';
  assert.equal(problemText(problem('ORDER_INTAKE_FAILED', { sourceType: 'job', jobState: 'needs_review', summary: plain })), plain);
  assert.equal(problemText(problem('MISSING_RECIPE', { summary: 'Demo burger has no recipe.' })), 'Demo burger has no recipe.', 'a dish keeps the name it was given');
});

test('stock that is promised twice is said in plain words, with the amount as the app writes it', () => {
  const short = (summary: string) => problem('NEGATIVE_STOCK', { summary });
  const english = short('Ground beef is over-committed: reserved demand exceeds on-hand by 4.000000.');
  assert.equal(problemText(english), 'Open orders need 4 more Ground beef than you have.');
  assert.equal(problemText(english, () => 'kg'), 'Open orders need 4 kg more Ground beef than you have.');
  assert.equal(problemText(short('Burger buns is over-committed: reserved demand exceeds on-hand by 1200.500000.'), () => 'each'), 'Open orders need 1,200.5 more Burger buns than you have.');
  assert.equal(problemText(short('Salt on-hand is below zero (-0.250000). Count or receive stock.')), 'Salt on-hand is below zero (-0.25). Count or receive stock.');
  setLanguage('es');
  try {
    assert.equal(problemText(short('No alcanza Carne molida: las órdenes abiertas necesitan 4.000000 más de lo que hay.'), () => 'kg'), 'Faltan 4 kg de Carne molida para las órdenes abiertas.');
  } finally {
    setLanguage('en');
  }
});

test('everything the server writes in the audit log has a name', () => {
  const root = new URL('../../backend/src/', import.meta.url).pathname;
  const written = new Set<string>();
  for (const file of globSync('**/*.ts', { cwd: root })) {
    const source = readFileSync(`${root}${file}`, 'utf8');
    for (const [, name = ''] of source.matchAll(/\baudit\(\s*'([a-z_.]+)'/g)) written.add(name);
    for (const [statement] of source.matchAll(/INSERT INTO audit_events[\s\S]{0,700}/g)) for (const [, name = ''] of statement.matchAll(/'((?:access|business|location|recovery|export)\.[a-z_.]+)'/g)) written.add(name);
  }
  assert.ok(written.size > 50, `only ${written.size} found`);
  const names = readFileSync(new URL('../src/owner/day/words.ts', import.meta.url), 'utf8');
  assert.deepEqual([...written].filter((name) => !names.includes(`'${name}': t(`)), []);
});

test('what a list said last about a row is what its page starts with', () => {
  const owner = { state: { live: null, place: { location: { id: 'here' } } } } as never;
  const list = (filter: string, state: string) => remember(owner, JSON.stringify(['here', '/orders', { filter }]), { data: { state }, at: 1 });
  list('all', 'held');
  list('active', 'cooking');
  assert.deepEqual(alreadyKnown(owner, '/orders'), [{ state: 'cooking' }, { state: 'held' }]);
  list('all', 'ready');
  assert.deepEqual(alreadyKnown(owner, '/orders'), [{ state: 'ready' }, { state: 'cooking' }], 'a list read again is the newest');
});

test('someone who may not fix it reads who can', () => {
  for (const type of ['UNROUTED_ITEM', 'MISSING_RECIPE', 'UNMAPPED_MODIFIER', 'NEGATIVE_STOCK', 'INCOMPLETE_STOCK_ESTIMATE', 'LATE_CHANGE_AFTER_HANDOFF', 'POS_CONNECTION_INVALID']) {
    const fix = fixFor(problem(type), () => false);
    assert.ok(fix?.kind === 'ask' && /owner|manager/.test(fix.text), type);
  }
  const manager = (wanted: string[]) => wanted.some((p) => p === 'config.manage' || p === 'diagnostics.view');
  assert.equal(fixFor(problem('UNROUTED_ITEM', { menuItemId: null }), manager)?.kind, 'menu', 'a manager refreshes the menu too');
  const shift = (wanted: string[]) => wanted.some((p) => p === 'exceptions.manage' || p === 'diagnostics.view');
  const fix = fixFor(problem('UNROUTED_ITEM', { menuItemId: null }), shift);
  assert.ok(fix?.kind === 'ask' && fix.text.includes('owner or a manager'), 'someone who manages neither the POS nor the setup cannot');
});

test('a problem is described without the long way round', () => {
  assert.equal(problemTitle(problem('UNROUTED_ITEM')), 'Soup has no station');
  assert.equal(problemTitle(problem('INCOMPLETE_STOCK_ESTIMATE')), 'Stock wasn’t fully counted for Soup');
  assert.equal(problemTitle(problem('INCOMPLETE_STOCK_ESTIMATE', { itemName: null })), 'Stock use is incomplete');
  assert.equal(problemTitle(problem('UNROUTED_ITEM', { menuItemId: null })), 'Soup is not in the menu yet');
  assert.equal(problemText(problem('UNROUTED_ITEM')), 'Order #12 waits for it. Choose where it is made, and every order waiting for it goes to the kitchen.');
  assert.equal(problemText(problem('UNROUTED_ITEM', { menuItemId: null })), 'Order #12 has an item that is new in the POS. Update the menu, then choose its station.');
  assert.equal(problemText(problem('MISSING_RECIPE')), 'S');
  assert.equal(problemText(problem('UNROUTED_ITEM', { status: 'resolved' })), 'S', 'once resolved, what was recorded');
  assert.equal(ordersSentText('Soup', 0), 'Stations saved for Soup. No order was waiting.');
  assert.equal(ordersSentText('Soup', 1), 'Soup: 1 waiting order sent to the kitchen');
  assert.equal(ordersSentText('Soup', 3), 'Soup: 3 waiting orders sent to the kitchen');
});

// MARK: Export

test('only a whole day that has begun is exported', () => {
  const today = '2027-02-10';
  for (const day of [today, '2027-02-09', '2026-12-28']) assert.equal(words.whyNotDay(day, today), null, day);
  assert.equal(words.whyNotDay('', today), 'Enter the whole date: day, month and year.');
  for (const day of ['0002-12-28', '0202-12-28', '0007-01-01', '12026-12-28']) assert.equal(words.whyNotDay(day, today), 'Check the year.', day);
  assert.equal(words.whyNotDay('2027-02-11', today), 'That day hasn’t started yet. The latest is Wednesday, February 10, 2027.');
});

// MARK: Passwords

test('what is refused about a password says what to do next', () => {
  assert.equal(passwordWords('change', 'RATE_LIMITED', 'Too many attempts. Try again in 840 seconds.'), 'Too many tries. Wait 14 minutes, then try again.');
  assert.equal(passwordWords('code', 'RATE_LIMITED', 'Too many attempts. Try again in 20 seconds.'), 'Too many tries. Wait a minute, then try again.');
  for (const code of ['WRONG_PASSWORD', 'SAME_PASSWORD']) assert.ok(passwordWords('change', code, 'x'), code);
  for (const code of ['NOT_FOUND', 'CODE_USED', 'CODE_EXPIRED', 'ACCOUNT_NOT_YOURS']) assert.ok(passwordWords('code', code, 'x'), code);
  assert.ok(passwordWords('invitation', 'INVALID_CREDENTIALS', 'x')?.includes('Yes, but I forgot my password'), 'it names the choice as the page does');
  assert.ok(passwordWords('code', 'CODE_EXPIRED', 'x')?.includes('Ask the owner'), 'a code the owner made');
  for (const step of ['email', 'prove', 'make'] as const) {
    assert.equal(passwordWords(step, 'CODE_EXPIRED', 'x'), 'That code no longer works. Ask for a new one.', 'a code that came by email');
    assert.ok(passwordWords(step, 'INVALID_CODE', 'x')?.includes('newest message'));
  }
  assert.equal(passwordWords('invitation', 'ROLE_DIFFERS', 'x'), null, 'the server already says this one plainly');
});

// MARK: What the server sends

test('Today, and each list adds up to its number', () => {
  const today = fixture('today');
  has(today, 'serviceDay targetTicketMinutes numbers attention tickets remakes low waste coverage', 'today');
  has(today.numbers, 'ordersCompleted averageTicketSeconds lateOrders remakes runningLow wasted', 'today numbers');
  has(today.attention, 'lateNow oldTickets needsDecision openExceptions unclassifiedPortions inRecovery pos', 'today attention');
  every(today.tickets, 'runId orderId displayReference serviceType tableRef pickupRef replacement openedAt handedOffAt seconds late closedByManager', 'today ticket');
  assert.ok(Array.isArray(today.oldTickets));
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
    has(detail.order, 'id displayReference externalOrderId serviceType tableRef pickupRef kitchenState commercialState paymentState placedAt revisionNo version recoveryRequired', file);
    every(detail.lines, 'id name orderedQuantity releasedQuantity canceled modifiers note blockedReason', `${file} line`);
    every(detail.timeline, 'at kind text actor refId', `${file} timeline`);
    for (const run of detail.runs) {
      has(run, 'id generation kind state reason handedOffAt seconds late attempts version openedAt canClose closedOutcome closedBy', `${file} run`);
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
  has(team, 'canManageAll members invitations roles stations', 'team');
  every(team.members, 'membershipId displayName email role hasPin permissions stationIds reason expiresAt expired isYou canSetPin canRemove canResetPassword', 'member');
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
  every(fixture('exceptions-open').exceptions, 'id type summary orderId orderReference status createdAt itemName menuItemId recipeId sourceType sourceId jobState', 'open problem');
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

test('the restaurant’s clock is named to someone whose own shows another time, and to nobody else', () => {
  const winter = new Date('2026-01-15T12:00:00Z');
  assert.equal(words.zoneNote('America/New_York', 'Europe/Madrid', winter), 'Times are New York time');
  assert.equal(words.zoneNote('America/New_York', 'America/New_York', winter), null);
  assert.equal(words.zoneNote('America/New_York', 'America/Toronto', winter), null, 'another name for the same clock');
  assert.equal(words.zoneNote('America/Phoenix', 'America/Denver', winter), 'Times are Phoenix time', 'the same today, and not in summer');
  assert.equal(words.zoneNote('UTC', 'America/Chicago', winter), 'Times are UTC time');
});
