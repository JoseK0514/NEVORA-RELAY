// The simpler app: setup in four steps, what a kitchen screen is called, what a code is for, and what
// Today says about stock. The same cases as the iPhone app (ios/RelayTests/SimplerRelayTests.swift).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { ApiClient, ApiError, type TokenStore } from '../src/api.ts';
import { cleanCode, isEmailed, isWhole, knownKind, toKind } from '../src/owner/codeKind.ts';
import { needsYou, problemRows, ordersToday, stockNeed } from '../src/owner/day/attention.ts';
import { nextScreenName } from '../src/owner/day/screenName.ts';
import { groupAddress, kitchenGroups, stepsDone, stockGroups, whatIsLeft, whereSetupStands } from '../src/owner/day/steps.ts';
import { OwnerModel } from '../src/owner/model.ts';

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.json`, import.meta.url), 'utf8'));

// MARK: Setup in four steps

/** The recorded progress, with these server steps done and no others. */
const setup = (...done: string[]) => {
  const recorded = fixture('setup-in-progress');
  return { ...recorded, complete: false, kitchenLive: false, steps: recorded.steps.map((step: { key: string }) => ({ ...step, done: done.includes(step.key) })) };
};

test('the kitchen is ready in four steps, and then the stock', () => {
  assert.deepEqual(kitchenGroups(setup()).map((group) => group.key), ['pos', 'stations', 'people', 'test']);
  assert.deepEqual(stockGroups(setup()).map((group) => group.key), ['recipes', 'count']);
});

test('every step the server asks for has its place', () => {
  const grouped = [...kitchenGroups(setup()), ...stockGroups(setup())].flatMap((group) => group.steps.map((step) => step.key));
  // Naming the location is done by making the restaurant, before the checklist is ever seen.
  assert.deepEqual([...grouped, 'location'].sort(), setup().steps.map((step: { key: string }) => step.key).sort());
  assert.equal(new Set(grouped).size, grouped.length);
});

test('a step says what is left of it, and is done only with all its parts', () => {
  const [pos] = kitchenGroups(setup('pos_connect'));
  assert.equal(pos?.done, false);
  assert.equal(pos?.next?.key, 'pos_map');
  assert.equal(whatIsLeft(pos!), 'Next: choose its location');
  const groups = kitchenGroups(setup('pos_connect', 'pos_map', 'menu', 'stations'));
  assert.deepEqual(groups.map((group) => group.done), [true, false, false, false]);
  assert.equal(groups[0]?.next, null);
  assert.equal(whatIsLeft(groups[0]!), null);
  for (const group of [...kitchenGroups(setup()), ...stockGroups(setup())]) assert.ok(whatIsLeft(group), `${group.key} says what it is about`);
});

test('where setup stands counts the steps as they are shown', () => {
  const half = setup('pos_connect', 'pos_map', 'menu', 'stations', 'routing');
  assert.equal(stepsDone(half), '2 of 4 steps done');
  assert.equal(whereSetupStands(half), '2 of 4 steps done');
  const live = { ...setup('recipes'), kitchenLive: true };
  assert.equal(stepsDone(live), '1 of 2 steps done');
  assert.equal(whereSetupStands(live), 'The kitchen is live. Next: stock');
  assert.ok(whereSetupStands({ ...live, complete: true }).startsWith('Setup is complete.'));
  assert.equal(groupAddress('stations'), '/menu');
  assert.equal(groupAddress('recipes'), '/menu?show=without-recipe');
});

// MARK: What a kitchen screen is called

test('a screen is named after its station, with a number once that name is taken', () => {
  assert.equal(nextScreenName('Grill', []), 'Grill');
  assert.equal(nextScreenName('Grill', ['Fry']), 'Grill');
  assert.equal(nextScreenName('Grill', ['grill']), 'Grill 2');
  assert.equal(nextScreenName('Grill', ['Grill', 'Grill 2', 'Grill 4']), 'Grill 3');
});

test('a long name stays within what the server keeps', () => {
  const long = 'Station '.repeat(12);
  const first = nextScreenName(long, []);
  const second = nextScreenName(long, [first]);
  assert.ok(first.length <= 60 && second.length <= 60);
  assert.notEqual(first, second);
});

// MARK: What a code is for

test('a recovery code is known by its length, and six digits came by email', () => {
  assert.equal(cleanCode(' ab-12 '), 'AB12');
  assert.equal(knownKind('abcd-efgh jklm-npqr'), 'recovery');
  assert.equal(knownKind('ABCD-EFGH'), null);
  assert.equal(isEmailed('123 456'), true);
  assert.equal(isEmailed('12A 456'), false);
  assert.equal(isEmailed('1234567'), false);
  assert.equal(isWhole('AB-C12'), false);
  assert.equal(isWhole('ABC-123'), true);
  for (const kind of ['pairing', 'invitation', 'password', 'recovery', 'unknown']) assert.equal(toKind(kind), kind);
  assert.equal(toKind('something-new'), 'unknown', 'a kind this page does not know');
});

const store = (): TokenStore & { kept: Record<string, string | null> } => {
  const kept: Record<string, string | null> = { session: 'old' };
  const set = (key: string, value: string | null) => {
    kept[key] = value;
  };
  return { kept, get: (key) => kept[key] ?? null, set };
};
const answering = (status: number, body: unknown) => {
  const asked: { path: string; body: unknown; headers: Record<string, string> }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    asked.push({ path: String(url), body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { asked, model: new OwnerModel(new ApiClient('/api/v1', store(), fetcher)) };
};

test('the server says what a code is for, and an older one leaves it to the person', async () => {
  const { asked, model } = answering(200, { kind: 'invitation' });
  assert.equal(await model.kindOfCode('ABCD-EFGH'), 'invitation');
  assert.ok(asked[0]?.path.endsWith('/auth/code/kind'));
  assert.deepEqual(asked[0]?.body, { code: 'ABCD-EFGH' });
  assert.ok(!('Authorization' in (asked[0]?.headers ?? {})), 'asked without a sign-in');
  assert.equal(await answering(404, { error: { code: 'NOT_FOUND', message: 'Not found' } }).model.kindOfCode('ABCD-EFGH'), null);
  await assert.rejects(answering(429, { error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in 120 seconds.' } }).model.kindOfCode('ABCD-EFGH'), (error) => error instanceof ApiError && error.message.includes('2 minutes'));
});

test('a code for a kitchen screen makes this browser one', async () => {
  const kitchen = store();
  const { asked, model } = answering(200, { deviceToken: 'made-up' });
  await model.pairHere('ABCD-EFGH', kitchen);
  assert.ok(asked[0]?.path.endsWith('/auth/devices/enroll'));
  assert.deepEqual(kitchen.kept, { session: null, device: 'made-up' }, 'whoever used the screen before is signed out of it');
});

// MARK: Stock on Today, and the day's orders

const low = (ingredientId: string, name: string, status: string) => ({ ingredientId, name, status, baseUnit: 'g', onHand: '0', available: '0', lowStockThreshold: '10', estimated: false });
const today = (...items: ReturnType<typeof low>[]) => ({ ...fixture('today'), low: items, numbers: { ...fixture('today').numbers, runningLow: items.length } });
const negative = (sourceId: string) => ({ id: 'p1', type: 'NEGATIVE_STOCK', sourceType: 'ingredient', sourceId, status: 'open', summary: 's', itemName: null, menuItemId: null });

test('one ingredient is named, several are counted', () => {
  const one = stockNeed(today(low('a', 'Buns', 'low')), []);
  assert.deepEqual(one, { text: 'Running low: Buns', belowZero: false, ingredient: { id: 'a', name: 'Buns' } });
  assert.deepEqual(stockNeed(today(low('a', 'Buns', 'low'), low('b', 'Beef', 'negative')), []), { text: '2 ingredients are running low', belowZero: true, ingredient: null });
  assert.equal(stockNeed(today(), []), null);
  assert.equal(stockNeed({ ...today(), numbers: { ...today().numbers, runningLow: 1 } }, [])?.text, '1 ingredient is running low', 'the list itself is not for everyone');
});

test('an ingredient with a problem of its own is not said twice', () => {
  assert.equal(stockNeed(today(low('b', 'Beef', 'negative')), [negative('b')]), null);
  assert.equal(stockNeed(today(low('a', 'Buns', 'low'), low('b', 'Beef', 'negative')), [negative('b')])?.text, 'Running low: Buns');
});

test('stock comes after the kitchen and its problems, and before what is left to set up', () => {
  const day = today(low('a', 'Buns', 'low'));
  const needs = needsYou({ today: { ...day, attention: { ...day.attention, inRecovery: false, lateNow: 1, oldTickets: 0, needsDecision: 0, openExceptions: 1, pos: { status: 'verified' } } }, setup: { ...setup(), kitchenLive: true }, problems: [negative('b')] as never, demo: false, canAny: () => true });
  assert.deepEqual(needs.map((need) => need.key), ['late', 'problem', 'problems', 'stock', 'setup']);
  assert.deepEqual(needs.map((need) => need.action), ['See it', 'Count or add stock', undefined, 'Count or add stock', '0 of 2 steps done']);
});

test('Today keeps its numbers in sight: five rows in all, and a problem always has one', () => {
  assert.deepEqual([0, 2, 3, 4, 7].map(problemRows), [3, 3, 2, 1, 1]);
  const day = today(low('a', 'Buns', 'low'));
  const many = ['w', 'x', 'y', 'z'].map((id) => ({ ...negative(id), id }));
  const needs = needsYou({ today: { ...day, attention: { ...day.attention, inRecovery: false, lateNow: 1, oldTickets: 2, needsDecision: 0, openExceptions: 4, pos: { status: 'verified' } } }, setup: null, problems: many as never, demo: false, canAny: () => true });
  assert.deepEqual(needs.map((need) => need.key), ['late', 'old', 'problem', 'problem', 'problems', 'stock']);
  assert.equal(needs.find((need) => need.key === 'problems')?.text, 'See all 4 problems');
});

test('an order with a replacement is one order', () => {
  const { tickets } = fixture('today');
  const before = new Set(tickets.map((ticket: { orderId: string }) => ticket.orderId)).size;
  assert.equal(ordersToday([...tickets, { ...tickets[0], runId: 'again', replacement: true }]), before);
});
