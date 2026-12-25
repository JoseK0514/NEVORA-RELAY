import assert from 'node:assert/strict';
import { test } from 'node:test';
import { continuity, parseCursor, ServerEventParser } from '../src/sse.ts';

test('events are read whole however the stream is cut up', () => {
  const text = ': hello\n\nevent: stream.open\ndata: {"cursor":"L:1:4"}\n\nevent: task.started\r\ndata: {"a":1}\r\ndata: {"b":2}\r\n\r\ndata: plain\n\n';
  const whole = new ServerEventParser().feed(text);
  assert.deepEqual(whole, [
    { name: 'stream.open', data: '{"cursor":"L:1:4"}' },
    { name: 'task.started', data: '{"a":1}\n{"b":2}' },
    { name: 'message', data: 'plain' },
  ]);
  for (const size of [1, 2, 3, 7]) {
    const parser = new ServerEventParser();
    const pieces = [];
    for (let i = 0; i < text.length; i += size) pieces.push(...parser.feed(text.slice(i, i + size)));
    assert.deepEqual(pieces, whole, `in pieces of ${size}`);
  }
});

test('an unfinished event is not delivered', () => {
  assert.deepEqual(new ServerEventParser().feed('event: task.started\ndata: {"a":1}\n'), []);
});

test('a cursor is location, epoch and sequence', () => {
  assert.deepEqual(parseCursor('loc:2:17'), { epoch: 2, sequence: 17 });
  assert.equal(parseCursor('17'), null);
  assert.equal(parseCursor('loc:x:1'), null);
});

test('the next event follows, a repeat is dropped, and a hole asks for a fresh board', () => {
  assert.equal(continuity('L:1:4', 'L:1:5', 'L:1:4'), 'next');
  assert.equal(continuity('L:1:4', 'L:1:4', 'L:1:3'), 'duplicate');
  assert.equal(continuity('L:1:4', 'L:1:3', 'L:1:2'), 'duplicate');
  assert.equal(continuity('L:1:4', 'L:1:7', 'L:1:6'), 'gap');
  assert.equal(continuity('L:1:4', 'L:2:1', 'L:2:0'), 'gap', 'a new epoch never continues an old one');
  assert.equal(continuity(null, 'L:1:5', 'L:1:4'), 'next');
});
