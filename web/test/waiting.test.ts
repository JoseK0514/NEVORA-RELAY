// What keeps the screen still: tickets that hold their places, and changes that wait for calm hands.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Hands } from '../src/calm.ts';
import { ActionRunner } from '../src/model.ts';
import { arrange, isSettled, type Slot } from '../src/slots.ts';

const orders = (...ids: string[]) => ids.map((id) => ({ id }));
const shown = (slots: Slot<{ id: string }>[]) => slots.map((slot) => (slot.gone ? `(${slot.item.id})` : slot.item.id)).join(' ');
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('a ticket that left keeps its place until the board settles', () => {
  const before = arrange([], orders('a', 'b', 'c'), true);
  const held = arrange(before, orders('a', 'c'), false);
  assert.equal(shown(held), 'a (b) c');
  assert.equal(isSettled(held, orders('a', 'c')), false);
  assert.equal(shown(arrange(held, orders('a', 'c'), true)), 'a c');
});

test('a new ticket goes last and a ticket that moved up stays, until the board settles', () => {
  const now = orders('c', 'a', 'new', 'b');
  const held = arrange(arrange([], orders('a', 'b', 'c'), true), now, false);
  assert.equal(shown(held), 'a b c new');
  assert.equal(shown(arrange(held, now, true)), 'c a new b');
});

test('a ticket shows the latest it holds, wherever it stands, and can come back to its place', () => {
  const first = arrange([], [{ id: 'a', v: 1 }, { id: 'b', v: 1 }], true);
  const left = arrange(first, [{ id: 'b', v: 2 }], false);
  assert.deepEqual(left.map((slot) => [slot.item.id, slot.item.v, slot.gone]), [['a', 1, true], ['b', 2, false]]);
  const back = arrange(left, [{ id: 'a', v: 3 }, { id: 'b', v: 2 }], false);
  assert.deepEqual(back.map((slot) => [slot.item.v, slot.gone]), [[3, false], [2, false]]);
});

test('tickets arriving on a board with nothing left on it take their proper order', () => {
  const emptied = arrange(arrange([], orders('a'), true), [], false);
  assert.equal(shown(emptied), '(a)');
  assert.equal(shown(arrange(emptied, orders('c', 'b'), false)), 'c b');
});

test('a change waits for calm hands, and goes ahead at once when they are', async () => {
  const hands = new Hands();
  const done: string[] = [];
  hands.whenCalm(() => done.push('at once'));
  assert.deepEqual(done, ['at once']);
  hands.press(1);
  hands.whenCalm(() => done.push('later'), { quiet: 80 });
  await wait(200);
  assert.deepEqual(done, ['at once'], 'not while a finger is down');
  hands.release(1);
  assert.equal(done.length, 1, 'not in the moment it is lifted');
  await wait(400);
  assert.deepEqual(done, ['at once', 'later']);
});

test('a change can be called off, and does not wait for ever under a hand that keeps moving', async () => {
  const hands = new Hands();
  const done: string[] = [];
  hands.stir();
  hands.whenCalm(() => done.push('called off'), { quiet: 50 })();
  hands.whenCalm(() => done.push('went ahead'), { quiet: 5000, atMost: 150 });
  const moving = setInterval(() => hands.stir(), 20);
  await wait(600);
  clearInterval(moving);
  assert.deepEqual(done, ['went ahead']);
});

test('a resting hand holds a new board back for a second at most', async () => {
  const hands = new Hands();
  await hands.lifted();
  hands.press(1);
  const began = Date.now();
  await hands.lifted();
  assert.ok(Date.now() - began >= 950 && Date.now() - began < 1500, `${Date.now() - began} ms`);
});

test('two taps in one moment send an action once', async () => {
  const runner = new ActionRunner();
  let sent = 0;
  const send = async () => {
    sent += 1;
    await wait(30);
  };
  const [first, second] = await Promise.all([runner.run('save', send), runner.run('save', send)]);
  assert.deepEqual([sent, first, second], [1, true, false]);
  assert.equal(runner.isPending('save'), false);
  await runner.run('save', send);
  assert.equal(sent, 2, 'and it can be sent again once it is done');
  await Promise.all([runner.enqueue('ticket', 'start', send), runner.enqueue('ticket', 'start', send), runner.enqueue('ticket', 'other', send)]);
  assert.equal(sent, 4, 'on a ticket too, where other actions wait their turn');
});
