// A kitchen screen that was left alone keeps its board. Acting asks for a PIN over it, and what was
// tapped is sent after the PIN as it was tapped, or not at all.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient, type ApiError, type TokenStore } from '../src/api.ts';
import { AppModel, SKIPPED } from '../src/model.ts';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(true_: () => boolean, what: string) {
  for (let n = 0; n < 200; n++) {
    if (true_()) return;
    await wait(10);
  }
  assert.fail(`never: ${what}`);
}

interface Sent {
  token: string;
  payload: { expectedOrderVersion: number };
}

/** A paired station screen. One session at a time: a new PIN ends the one before. */
function kitchen() {
  let session = 'ana-1';
  let idle = false;
  let locked = false;
  let version = 1;
  let conflict = false;
  let count = 1;
  const sent: Sent[] = [];
  const seen: string[] = [];
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const held = new Map<string, string>([['session', session], ['device', 'device']]);
  const store = { get: (k: string) => held.get(k) ?? null, set: (k: string, v: string | null) => void (v === null ? held.delete(k) : held.set(k, v)) } as unknown as TokenStore;
  const refuse = (status: number, code: string) => Response.json({ error: { code, message: code } }, { status });
  const cursor = () => `loc:1:${version}`;
  const say = (token: string, event: string, data: unknown = {}) => streams.get(token)?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const fetcher = (async (url: string, init: RequestInit) => {
    const token = String((init.headers as Record<string, string>).authorization ?? (init.headers as Record<string, string>).Authorization ?? '').replace('Bearer ', '');
    const path = url.replace(/^.*\/api\/v1/, '').replace(/\?.*$/, '');
    seen.push(path);
    if (path === '/meta') return Response.json({ environment: { label: 'Test' } });
    if (path === '/auth/device') return Response.json({ staff: [{ membershipId: 'm-ben', displayName: 'Ben' }], stations: [] });
    if (path === '/auth/device/unlock') {
      if (JSON.parse(String(init.body)).pin !== '1234') return refuse(401, 'INVALID_PIN');
      const old = session;
      session = `ben-${++count}`;
      idle = false;
      say(old, 'session.locked');
      return Response.json({ token: session });
    }
    if (token !== session) return refuse(423, 'SESSION_LOCKED');
    if (locked) return refuse(423, 'SESSION_LOCKED');
    if (path === '/session') {
      return Response.json({
        user: { displayName: session.split('-')[0] }, environment: { label: 'Test' }, pinRequired: idle, device: { locationId: 'loc', mode: 'station' },
        businesses: [{ name: 'B', role: 'staff', locations: [{ id: 'loc', permissions: ['kitchen.work'] }] }],
      });
    }
    if (path.endsWith('/board')) return Response.json({ serverTime: new Date().toISOString(), cursor: cursor(), orders: [{ id: 'o', version }], stations: [], pinRequired: idle });
    if (path.endsWith('/events')) {
      const mine = token;
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          streams.set(mine, c);
          init.signal?.addEventListener('abort', () => {
            streams.delete(mine);
            c.error(new DOMException('Stopped', 'AbortError'));
          });
        },
      });
      setTimeout(() => say(mine, 'stream.open', { cursor: cursor() }), 2);
      return new Response(body, { status: 200 });
    }
    if (path.endsWith('/commands')) {
      if (idle) return refuse(423, 'PIN_REQUIRED');
      if (conflict) return refuse(409, 'ORDER_VERSION_CONFLICT');
      sent.push({ token, payload: JSON.parse(String(init.body)).payload });
      return Response.json({ status: 'accepted' });
    }
    return refuse(404, 'NOT_FOUND');
  }) as unknown as typeof fetch;
  const model = new AppModel(new ApiClient('http://x/api/v1', store, fetcher));
  return {
    model, sent, seen,
    leave: () => void (idle = true),
    lock: () => void (locked = true),
    change: () => void (conflict = true),
    say: (event: string) => say(session, event),
    streams,
  };
}

async function open(k: ReturnType<typeof kitchen>) {
  await k.model.start();
  await until(() => k.model.state.live?.getState().connection === 'live', 'the board is live');
  return k.model.state.live!;
}
const act = (k: ReturnType<typeof kitchen>) => k.model.command('kitchen.startTask', { expectedOrderVersion: 7 });

test('the stream says the screen was left alone, and the board stays', async () => {
  const k = kitchen();
  const live = await open(k);
  k.leave();
  k.say('session.idle');
  await until(() => live.getState().pinRequired, 'the screen says so');
  await wait(250);
  assert.equal(k.model.state.phase, 'ready');
  assert.equal(live.getState().connection, 'live');
  assert.equal(live.getState().board?.orders.length, 1);
  assert.equal(k.model.state.pinAsked, false, 'nobody is asked before they act');
  live.stop();
});

test('a refused action asks for the PIN, goes on with the new session, and the board is never empty', async () => {
  const k = kitchen();
  const live = await open(k);
  k.leave();
  let empty = false;
  let lost = false;
  live.subscribe(() => {
    empty ||= live.getState().board === null;
  });
  k.model.subscribe(() => {
    lost ||= k.model.state.phase !== 'ready' || k.model.state.live !== live;
  });
  const answer = act(k);
  await until(() => k.model.state.pinAsked, 'the PIN is asked for');
  assert.equal(k.sent.length, 0);
  await assert.rejects(k.model.returnWithPin('m-ben', '0000'), (error: ApiError) => error.code === 'INVALID_PIN');
  assert.equal(k.model.state.pinAsked, true, 'a wrong PIN leaves the question open');
  await k.model.returnWithPin('m-ben', '1234');
  await answer;
  assert.deepEqual(k.sent, [{ token: 'ben-2', payload: { expectedOrderVersion: 7 } }], 'once, as it was tapped, by the person who typed the PIN');
  assert.equal(k.model.state.pinAsked, false);
  assert.equal(k.model.state.workspace?.userName, 'ben');
  await until(() => live.getState().connection === 'live' && !live.getState().pinRequired, 'the board goes on');
  await wait(100);
  assert.equal(empty, false);
  assert.equal(lost, false, 'the lock screen never came');
  live.stop();
});

test('closing the PIN sends nothing, for everything that waited', async () => {
  const k = kitchen();
  const live = await open(k);
  k.leave();
  const answers = [act(k), act(k)].map((p) => p.then(() => 'sent', (error) => error));
  await until(() => k.model.state.pinAsked, 'the PIN is asked for');
  await wait(20);
  k.model.cancelPin();
  assert.deepEqual(await Promise.all(answers), [SKIPPED, SKIPPED]);
  assert.equal(k.sent.length, 0);
  assert.equal(k.model.state.phase, 'ready');
  assert.equal(live.getState().pinRequired, true);
  live.stop();
});

test('an action refused after the PIN says that there was a PIN in between', async () => {
  const k = kitchen();
  const live = await open(k);
  k.leave();
  const answer = act(k).then(() => null, (error: ApiError) => error);
  await until(() => k.model.state.pinAsked, 'the PIN is asked for');
  k.change();
  await k.model.returnWithPin('m-ben', '1234');
  const error = await answer;
  assert.equal(error?.code, 'ORDER_VERSION_CONFLICT');
  assert.equal(error?.afterPin, true);
  live.stop();
});

test('a page opened on a screen left alone shows the board', async () => {
  const k = kitchen();
  k.leave();
  const live = await open(k);
  assert.equal(live.getState().pinRequired, true);
  assert.equal(live.getState().board?.orders.length, 1);
  live.stop();
});

test('a locked session still leaves for the lock screen', async () => {
  const k = kitchen();
  await open(k);
  k.lock();
  await assert.rejects(act(k), (error: ApiError) => error.locked && !error.pinRequired);
  await until(() => k.model.state.phase === 'locked', 'the lock screen');
  assert.equal(k.model.state.live, null);
});
