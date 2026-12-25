// A step and its opposite share a place. A double tap must not do both.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changed, since } from '../src/places.ts';

const row = (a: string, b = a): [string, string][] => [['a', a], ['b', b]];

test('what was there when the ticket came can be used at once', () => {
  const places = changed(null, row('queued'), 1000);
  assert.equal(since(places, ['a', 'b']), 0);
});

test('a place counts from when its step changed, and no other place does', () => {
  const first = changed(null, row('queued'), 1000);
  const next = changed(first, row('preparing', 'queued'), 5000);
  assert.equal(since(next, ['a']), 5000);
  assert.equal(since(next, ['b']), 0);
  assert.equal(since(next, ['a', 'b']), 5000, 'a button for a whole row waits for the last of them');
});

test('a step and the way back each count anew', () => {
  const started = changed(changed(null, row('queued'), 0), row('preparing'), 1000);
  const undone = changed(started, row('queued'), 1400);
  assert.equal(since(undone, ['a', 'b']), 1400);
});

test('a board that says the same again changes nothing', () => {
  const places = changed(null, row('queued'), 1000);
  assert.equal(changed(places, row('queued'), 9000), places);
});

test('food made again stands where the other was, so it waits too', () => {
  const places = changed(changed(null, row('ready'), 0), [['a', 'ready'], ['c', 'queued']], 3000);
  assert.equal(since(places, ['c']), 3000);
  assert.equal(since(places, ['a']), 0);
});
