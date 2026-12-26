// The board keeps up with the stream. The same rules as ios/Relay/Core/BoardReads.swift, which
// ios/RelayTests/BoardReadsTests.swift checks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient, type ApiError, type TokenStore } from '../src/api.ts';
import { LiveStore } from '../src/live.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const tokens: TokenStore = { get: () => 'token', set: () => {} };

/** A server with one board and a stream that can be written to and cut. */
function fakeServer() {
  let orders = ['101'];
  let sequence = 1;
  let down = false;
  let boardDown = false;
  let gone = false;
  let opened = 0;
  let slow = 0;
  let ahead = 0;
  let reads = 0;
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const say = (event: string, data: unknown) => stream?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const cursor = () => `loc:1:${sequence}`;
  const fetcher = (async (url: string, init?: RequestInit) => {
    if (down) throw new TypeError('Failed to fetch');
    if (url.includes('/events')) opened += 1;
    if (gone) return Response.json({ error: { code: 'NOT_FOUND', message: 'Location not found.' } }, { status: 404 });
    if (url.includes('/events')) {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          stream = c;
          init?.signal?.addEventListener('abort', () => c.error(new DOMException('Stopped', 'AbortError')));
        },
      });
      setTimeout(() => say('stream.open', { cursor: cursor() }), 5);
      return new Response(body, { status: 200 });
    }
    if (boardDown) throw new TypeError('Failed to fetch');
    reads += 1;
    const answer = { serverTime: new Date(Date.now() + ahead).toISOString(), cursor: cursor(), orders: orders.map((r) => ({ displayReference: r })), stations: [] };
    if (slow) await wait(slow);
    return Response.json(answer);
  }) as unknown as typeof fetch;
  return {
    fetcher,
    say,
    reads: () => reads,
    newTicket(reference: string) {
      const previousCursor = cursor();
      sequence += 1;
      orders = [...orders, reference];
      say('order.changed', { cursor: cursor(), previousCursor });
    },
    cut() {
      down = true;
      stream?.error(new Error('network changed'));
    },
    back() {
      down = false;
    },
    setDown(value: boolean) {
      down = value;
    },
    /** How often the stream was asked for. */
    opened: () => opened,
    /** The person is still signed in, but this place answers as if it were not there. */
    setGone(value: boolean) {
      gone = value;
    },
    /** The stream stays up, but the board cannot be read. */
    setBoardDown(value: boolean) {
      boardDown = value;
    },
    /** How far the server's clock is ahead of this device's. */
    setAhead(ms: number) {
      ahead = ms;
    },
    /** How long an answer is on its way. It says what was true when it was asked for. */
    setSlow(ms: number) {
      slow = ms;
    },
  };
}
const shown = (live: LiveStore) => live.getState().board?.orders.map((o) => o.displayReference);
const follow = (server: ReturnType<typeof fakeServer>) => new LiveStore(new ApiClient('http://x', tokens, server.fetcher), 'loc', () => {});

test('a ticket whose event arrived just before the network dropped is on the board after it comes back', async () => {
  const server = fakeServer();
  const live = follow(server);
  live.start();
  await wait(100);
  assert.deepEqual(shown(live), ['101']);
  server.newTicket('102'); // the event gets through ...
  await wait(20);
  server.cut(); // ... and the network goes before the board is read again (120 ms later)
  await wait(500);
  server.back();
  await wait(3000);
  assert.equal(live.getState().connection, 'live');
  const board = shown(live);
  live.stop();
  assert.deepEqual(board, ['101', '102'], `connection is live and no notice is shown, but the board holds ${board}`);
});

test('a device whose clock is wrong counts by the server\'s', async () => {
  const server = fakeServer();
  const live = follow(server);
  for (const minutes of [20, -20]) {
    server.setAhead(minutes * 60_000);
    await live.refresh();
    assert.ok(Math.abs(live.getState().serverClockOffset - minutes * 60_000) < 1000, `${minutes} minutes`);
  }
});

test('one failed board read while the stream stays up is made good', async () => {
  const server = fakeServer();
  const live = follow(server);
  live.start();
  await wait(100);
  server.setDown(true);
  server.newTicket('102');
  await wait(400);
  server.setDown(false);
  await wait(3000);
  const board = shown(live);
  live.stop();
  assert.deepEqual(board, ['101', '102'], `the board holds ${board}`);
});

test('while the board cannot be read it is not called live, whatever the stream says', async () => {
  const server = fakeServer();
  const live = follow(server);
  live.start();
  await wait(100);
  assert.equal(live.getState().connection, 'live');
  server.setBoardDown(true);
  server.newTicket('102');
  await wait(300);
  assert.equal(live.getState().connection, 'reconnecting');
  server.say('heartbeat', {});
  await wait(50);
  assert.equal(live.getState().connection, 'reconnecting', 'a heartbeat does not make the board new');
  server.setBoardDown(false);
  await wait(1200);
  const { connection } = live.getState();
  const board = shown(live);
  live.stop();
  assert.equal(connection, 'live');
  assert.deepEqual(board, ['101', '102']);
});

test('under a steady stream of events the board keeps up, and the last change is read after the read in progress', async () => {
  const server = fakeServer();
  const live = follow(server);
  live.start();
  await wait(100);
  const before = server.reads();
  server.setSlow(200);
  // Events 50 ms apart for a second: never a pause as long as the one that gathers a burst.
  for (let n = 102; n < 122; n++) {
    server.newTicket(String(n));
    await wait(50);
  }
  const during = shown(live)?.length ?? 0;
  await wait(800);
  const board = shown(live);
  live.stop();
  assert.ok(during > 5, `after a second of events the board holds ${during} of 21 tickets`);
  assert.equal(board?.length, 21);
  assert.ok(server.reads() - before <= 6, `${server.reads() - before} reads for 20 events`);
});

test('the steps of one burst are read together, when it ends', async () => {
  const server = fakeServer();
  const live = follow(server);
  live.start();
  await wait(100);
  const before = server.reads();
  for (const n of ['102', '103', '104', '105', '106']) {
    server.newTicket(n);
    await wait(60);
  }
  const during = server.reads() - before;
  await wait(400);
  const board = shown(live);
  live.stop();
  assert.equal(during, 0, 'nothing half-finished is shown');
  assert.equal(server.reads() - before, 1);
  assert.equal(board?.length, 6);
});

/** Follows a place until access to it ends, and says how it ended. */
function followUntilLost(server: ReturnType<typeof fakeServer>) {
  const lost: ApiError[] = [];
  const live = new LiveStore(new ApiClient('http://x', tokens, server.fetcher), 'loc', (error) => lost.push(error));
  live.start();
  return { live, lost };
}

test('a place that closes is reported once, as closed and not as signed out, and is not asked for again', async () => {
  const server = fakeServer();
  const { live, lost } = followUntilLost(server);
  await wait(100);
  server.say('location.closed', { reason: 'closed' });
  await wait(1500);
  assert.equal(lost.length, 1);
  assert.equal(lost[0]?.placeClosed, true);
  assert.equal(lost[0]?.sessionEnded, false);
  assert.equal(lost[0]?.locked, false);
  assert.equal(server.opened(), 1);
  assert.equal(live.getState().connection, 'reconnecting', 'it does not claim to be live');
});

test('a place that closed while the connection was down is found out on the way back', async () => {
  const server = fakeServer();
  const { lost } = followUntilLost(server);
  await wait(100);
  server.setGone(true);
  server.cut();
  server.back();
  await wait(1500);
  assert.equal(lost.length, 1);
  assert.equal(lost[0]?.placeClosed, true);
  assert.equal(server.opened(), 2);
});

test('a place whose board is gone after a change is closed too', async () => {
  const server = fakeServer();
  const { lost } = followUntilLost(server);
  await wait(100);
  server.setGone(true);
  server.newTicket('102');
  await wait(1500);
  assert.equal(lost.length, 1);
  assert.equal(lost[0]?.placeClosed, true);
});

test('a locked or ended session is still told apart from a closed place', async () => {
  for (const [event, kind] of [['session.locked', 'locked'], ['session.revoked', 'sessionEnded']] as const) {
    const server = fakeServer();
    const { lost } = followUntilLost(server);
    await wait(100);
    server.say(event, {});
    await wait(50);
    assert.equal(lost.length, 1);
    assert.equal(lost[0]?.[kind], true, event);
    assert.equal(lost[0]?.placeClosed, false, event);
  }
});

test('a refresh that fails keeps the tickets, says that they may be old, and makes it good by itself', async () => {
  const server = fakeServer();
  const live = follow(server);
  live.start();
  await wait(100);
  const read = live.getState().lastSyncedAt;
  server.setBoardDown(true);
  // After a tap, or on coming back to the page: nothing was reported on the stream.
  await live.refresh();
  assert.deepEqual(shown(live), ['101'], 'the tickets stay');
  assert.equal(live.getState().connection, 'reconnecting', 'the screen does not pass for up to date');
  assert.equal(live.getState().lastSyncedAt, read, 'and says when it was last read');
  server.setBoardDown(false);
  await wait(900);
  const { connection, lastSyncedAt } = live.getState();
  live.stop();
  assert.equal(connection, 'live', 'the next read that works takes the notice away');
  assert.ok((lastSyncedAt ?? 0) > (read ?? 0));
});

test('a refresh that fails after a newer one worked changes nothing', async () => {
  const server = fakeServer();
  const live = follow(server);
  live.start();
  await wait(100);
  server.setBoardDown(true);
  const failing = live.refresh();
  server.setBoardDown(false);
  await Promise.all([failing, live.refresh()]);
  const { connection } = live.getState();
  await wait(700);
  live.stop();
  assert.equal(connection, 'live');
});
