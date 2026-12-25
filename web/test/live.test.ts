// The board keeps up with the stream. The same rules as ios/Relay/Core/BoardReads.swift, which
// ios/RelayTests/BoardReadsTests.swift checks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient, type TokenStore } from '../src/api.ts';
import { LiveStore } from '../src/live.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const tokens: TokenStore = { get: () => 'token', set: () => {} };

/** A server with one board and a stream that can be written to and cut. */
function fakeServer() {
  let orders = ['101'];
  let sequence = 1;
  let down = false;
  let boardDown = false;
  let slow = 0;
  let reads = 0;
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const say = (event: string, data: unknown) => stream?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const cursor = () => `loc:1:${sequence}`;
  const fetcher = (async (url: string, init?: RequestInit) => {
    if (down) throw new TypeError('Failed to fetch');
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
    const answer = { serverTime: new Date().toISOString(), cursor: cursor(), orders: orders.map((r) => ({ displayReference: r })), stations: [] };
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
    /** The stream stays up, but the board cannot be read. */
    setBoardDown(value: boolean) {
      boardDown = value;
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
