// Bug hunt reproductions (web logic). Every test states the RIGHT behaviour, so a failure is a fault.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient, ApiError, type TokenStore } from '../src/api.ts';
import { LiveStore } from '../src/live.ts';
import { refusalTitle } from '../src/model.ts';
import { parseInput } from '../src/owner/quantity.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const tokens: TokenStore = { get: () => 'token', set: () => {} };

/** A server with one board and a stream that can be written to and cut. */
function fakeServer() {
  let orders = ['101'];
  let sequence = 1;
  let down = false;
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const say = (event: string, data: unknown) => stream?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const cursor = () => `loc:1:${sequence}`;
  const fetcher = (async (url: string) => {
    if (down) throw new TypeError('Failed to fetch');
    if (url.includes('/events')) {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          stream = c;
        },
      });
      setTimeout(() => say('stream.open', { cursor: cursor() }), 5);
      return new Response(body, { status: 200 });
    }
    return Response.json({ serverTime: new Date().toISOString(), cursor: cursor(), orders: orders.map((r) => ({ displayReference: r })), stations: [] });
  }) as unknown as typeof fetch;
  return {
    fetcher,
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
  };
}
const shown = (live: LiveStore) => live.getState().board?.orders.map((o) => o.displayReference);

test('B1 a ticket whose event arrived just before the network dropped is on the board after it comes back', async () => {
  const server = fakeServer();
  const live = new LiveStore(new ApiClient('http://x', tokens, server.fetcher), 'loc', () => {});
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

test('B2 one failed board read while the stream stays up is made good', async () => {
  const server = fakeServer();
  const live = new LiveStore(new ApiClient('http://x', tokens, server.fetcher), 'loc', () => {});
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

test('B3 "0,150" typed with a decimal comma is refused, not read as 150', () => {
  assert.equal(parseInput('4,8', 'en-US'), null, 'the rule the file states');
  assert.equal(parseInput('0,150', 'en-US'), null);
});

test('B4 a refusal that is not about another device is not titled "This changed on another device"', () => {
  for (const code of ['STATION_EXISTS', 'RUN_STILL_OPEN', 'SAMPLE_ORDERS_FULL']) {
    const title = refusalTitle(new ApiError('server', 'Refused for its own reason.', 409, code));
    assert.notEqual(title, 'This changed on another device', code);
  }
});
