// Opening another restaurant: a person moves there only once the session that lists it has loaded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiClient, type TokenStore } from '../src/api.ts';
import { OwnerModel } from '../src/owner/model.ts';

const tokens: TokenStore = { get: () => 'token', set: () => {} };
const names = { businessName: 'Harbor', locationName: 'Main', timezone: 'UTC', serviceDayCutoff: '04:00' };

/** A server with one restaurant, where the session can stop loading. */
function fakeServer() {
  const made: string[] = ['loc-1'];
  const sent: unknown[] = [];
  let sessionDown = false;
  const fetcher = (async (url: string, init?: RequestInit) => {
    const path = url.replace('/api/v1', '');
    if (path === '/meta') return Response.json({ apiVersion: 1 });
    if (path === '/session') {
      if (sessionDown) throw new TypeError('Failed to fetch');
      return Response.json({ businesses: made.map((id) => ({ id: `b-${id}`, name: id, role: 'owner', locations: [{ id, name: 'Main', timezone: 'UTC', permissions: [], stationIds: [] }] })) });
    }
    if (path === '/businesses' && init?.method === 'POST') {
      made.push(`loc-${made.length + 1}`);
      return Response.json({ locationId: made.at(-1) });
    }
    if (path === '/businesses/b-loc-1/locations' && init?.method === 'POST') {
      sent.push(JSON.parse(String(init.body)));
      made.push(`loc-${made.length + 1}`);
      return Response.json({ locationId: made.at(-1) });
    }
    if (path === '/auth/password') return Response.json({ error: { code: 'WRONG_PASSWORD', message: 'Your current password is not right.' } }, { status: 422 });
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  return { fetcher, made, sent, setSessionDown: (value: boolean) => (sessionDown = value) };
}

test('when the session cannot be read after a restaurant was created, one stays put and trying again opens that restaurant', async () => {
  const server = fakeServer();
  const model = new OwnerModel(new ApiClient('/api/v1', tokens, server.fetcher));
  await model.start();
  assert.equal(model.state.place?.location.id, 'loc-1');
  server.setSessionDown(true);
  await assert.rejects(model.createRestaurant(names));
  assert.equal(model.state.phase, 'ready');
  assert.equal(model.state.place?.location.id, 'loc-1');
  server.setSessionDown(false);
  await model.createRestaurant(names);
  assert.equal(model.state.place?.location.id, 'loc-2');
  assert.deepEqual(server.made, ['loc-1', 'loc-2'], 'it was created once');
  // The same names again are another restaurant.
  await model.createRestaurant(names);
  assert.equal(server.made.length, 3);
  model.state.live?.stop();
});

test('a location is added to the restaurant being looked at, once, and then opened', async () => {
  const server = fakeServer();
  const model = new OwnerModel(new ApiClient('/api/v1', tokens, server.fetcher));
  await model.start();
  const place = { locationName: 'Riverside', timezone: 'UTC', serviceDayCutoff: '05:00' };
  server.setSessionDown(true);
  await assert.rejects(model.createLocation(place));
  assert.equal(model.state.place?.location.id, 'loc-1', 'one stays where one was');
  server.setSessionDown(false);
  await model.createLocation(place);
  assert.equal(model.state.place?.location.id, 'loc-2');
  assert.deepEqual(server.sent, [place], 'it was made once');
  model.state.live?.stop();
});

test('a location whose answer was lost is opened by trying again, and not said to exist already', async () => {
  const main = { id: 'loc-1', name: 'Main', timezone: 'UTC', serviceDayCutoff: '04:00:00', permissions: [], stationIds: [] };
  const run = async (theirs: Partial<typeof main>, known = false) => {
    const locations = known ? [main, { ...main, id: 'loc-2', name: 'Riverside' }] : [main];
    let posts = 0;
    const fetcher = (async (url: string, init?: RequestInit) => {
      const path = String(url).replace('/api/v1', '').split('?')[0];
      if (path === '/meta') return Response.json({ minimumPasswordLength: 10 });
      if (path === '/session') return Response.json({ businesses: [{ id: 'b1', name: 'B', role: 'owner', locations: [...locations] }] });
      if (path === '/businesses/b1/locations' && init?.method === 'POST') {
        posts += 1;
        if (posts === 1 && !known) {
          locations.push({ ...main, id: 'loc-2', name: 'Riverside', ...theirs });
          throw new TypeError('Failed to fetch');
        }
        return Response.json({ error: { code: 'LOCATION_EXISTS', message: 'Taken' } }, { status: 409 });
      }
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const model = new OwnerModel(new ApiClient('/api/v1', tokens, fetcher));
    await model.start();
    const asked = { locationName: 'Riverside ', timezone: 'UTC', serviceDayCutoff: '04:00' };
    return { model, ask: () => model.createLocation(asked) };
  };

  const lost = await run({});
  await assert.rejects(lost.ask());
  assert.equal(lost.model.state.place?.location.id, 'loc-1');
  // Meanwhile the list may have been read again on its own: it is still the one that was asked for.
  await lost.model.loadSession();
  await lost.ask();
  assert.equal(lost.model.state.place?.location.id, 'loc-2');
  lost.model.state.live?.stop();

  const other = await run({ timezone: 'America/Denver' });
  await assert.rejects(other.ask());
  await assert.rejects(other.ask(), { message: 'Taken' });
  assert.equal(other.model.state.place?.location.id, 'loc-1', 'one with other details is not opened as if it were this one');
  assert.equal(other.model.state.session?.businesses[0]?.locations.length, 2, 'but it is listed');
  other.model.state.live?.stop();

  const taken = await run({}, true);
  await assert.rejects(taken.ask(), { message: 'Taken' });
  assert.equal(taken.model.state.place?.location.id, 'loc-1', 'one that was there before is only said to exist');
  taken.model.state.live?.stop();
});

test('a wrong current password is said plainly and does not sign anyone out', async () => {
  const server = fakeServer();
  const model = new OwnerModel(new ApiClient('/api/v1', tokens, server.fetcher));
  await model.start();
  await assert.rejects(model.changePassword('wrong', 'long-enough-1'), { message: 'That isn’t your current password. Check it and try again.' });
  assert.equal(model.state.phase, 'ready');
  model.state.live?.stop();
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A server with several restaurants, any of which can close while it is being followed. */
function severalPlaces(...ids: string[]) {
  let places = ids;
  let sessionDown = false;
  let ended = false;
  let sessions = 0;
  let stored: string | null = 'token';
  let startOver: (() => void) | null = null;
  const streams = new Map<string, ReadableStreamDefaultController<Uint8Array>>();
  const say = (id: string, event: string, data: unknown) => streams.get(id)?.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  const fetcher = (async (url: string, init?: RequestInit) => {
    const path = url.replace('/api/v1', '').replace(/\?.*/, '');
    if (path === '/meta') return Response.json({ apiVersion: 1 });
    if (path === '/session') {
      sessions += 1;
      if (sessionDown) throw new TypeError('Failed to fetch');
      if (ended) return Response.json({ error: { code: 'SESSION_REVOKED', message: 'Ended' } }, { status: 401 });
      return Response.json({ businesses: places.map((id) => ({ id: `b-${id}`, name: id, role: 'owner', demo: id.startsWith('demo'), locations: [{ id, name: 'Main', timezone: 'UTC', permissions: [], stationIds: [] }] })) });
    }
    if (path === '/demo-restaurant') {
      await new Promise<void>((resolve) => (startOver = resolve));
      return Response.json({ locationId: places.find((id) => id.startsWith('demo')) });
    }
    const [, , id = '', what] = path.split('/');
    if (!places.includes(id)) return Response.json({ error: { code: 'NOT_FOUND', message: 'Location not found.' } }, { status: 404 });
    if (what === 'events') {
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          streams.set(id, c);
          init?.signal?.addEventListener('abort', () => c.error(new DOMException('Stopped', 'AbortError')));
        },
      });
      setTimeout(() => say(id, 'stream.open', { cursor: 'x:1:1' }), 5);
      return new Response(body, { status: 200 });
    }
    return Response.json({ serverTime: new Date().toISOString(), cursor: 'x:1:1', orders: [], stations: [] });
  }) as unknown as typeof fetch;
  const store: TokenStore = { get: (key) => (key === 'session' ? stored : null), set: (key, value) => void (key === 'session' && (stored = value)) };
  return {
    model: new OwnerModel(new ApiClient('/api/v1', store, fetcher)),
    token: () => stored,
    sessions: () => sessions,
    /** `now` are the restaurants this person has from here on. */
    close(id: string, ...now: string[]) {
      places = now;
      say(id, 'location.closed', { reason: 'closed' });
    },
    change(...now: string[]) {
      places = now;
    },
    setSessionDown: (value: boolean) => (sessionDown = value),
    setEnded: (value: boolean) => (ended = value),
    demoIsReady: () => startOver?.(),
  };
}
const open = (model: OwnerModel) => model.state.place?.location.id ?? null;

test('when a restaurant closes to someone, they stay signed in and are taken to another one of the same kind', async () => {
  for (const [from, left, to] of [
    ['real-1', ['demo-1', 'real-2'], 'real-2'],
    ['demo-1', ['real-1', 'demo-2'], 'demo-2'],
    ['real-1', ['demo-1'], 'demo-1'],
  ] as const) {
    const server = severalPlaces(from, 'demo-0', 'real-0');
    const { model } = server;
    await model.start();
    assert.equal(open(model), from);
    await wait(50);
    server.close(from, ...left);
    await wait(50);
    assert.equal(model.state.phase, 'ready');
    assert.equal(open(model), to);
    assert.equal(server.token(), 'token');
    assert.equal(model.state.moves, 1, 'the open screen belonged to the old restaurant');
    await wait(50);
    assert.equal(model.state.live?.getState().connection, 'live', 'the new one is followed');
    model.state.live?.stop();
  }
});

test('with no restaurant left, the screen for someone without one is shown, still signed in', async () => {
  const server = severalPlaces('real-1');
  const { model } = server;
  await model.start();
  await wait(50);
  server.close('real-1');
  await wait(50);
  assert.equal(model.state.phase, 'noRestaurant');
  assert.equal(model.state.live, null);
  assert.equal(server.token(), 'token');
  assert.equal(model.state.moves, 1);
});

test('when the session cannot be read after a restaurant closed, it is tried again until it can', async () => {
  const server = severalPlaces('real-1');
  const { model } = server;
  await model.start();
  await wait(50);
  server.setSessionDown(true);
  server.close('real-1', 'real-2');
  await wait(200);
  assert.equal(open(model), 'real-1');
  assert.equal(model.state.live?.getState().connection, 'reconnecting', 'meanwhile it does not claim to be live');
  server.setSessionDown(false);
  await wait(1200);
  assert.equal(open(model), 'real-2');
  model.state.live?.stop();
});

test('when the sign-in ended as well, that is what is said', async () => {
  const server = severalPlaces('real-1');
  const { model } = server;
  await model.start();
  await wait(50);
  server.setEnded(true);
  server.close('real-1', 'real-2');
  await wait(50);
  assert.equal(model.state.phase, 'signedOut');
  assert.equal(server.token(), null);
});

test('starting the demo over here is not mistaken for losing it', async () => {
  const server = severalPlaces('demo-1', 'real-1');
  const { model } = server;
  await model.start();
  await wait(50);
  const before = server.sessions();
  const over = model.openDemo(true);
  await wait(20);
  // The old demo closes before the answer to starting over is there.
  server.close('demo-1', 'real-1', 'demo-2');
  await wait(50);
  assert.equal(server.sessions(), before, 'nobody is moved while it is being made');
  server.demoIsReady();
  await over;
  assert.equal(open(model), 'demo-2');
  await wait(1200);
  assert.equal(open(model), 'demo-2');
  assert.equal(model.state.moves, 0, 'whoever started over chooses the next screen');
  assert.equal(server.sessions(), before + 1);
  model.state.live?.stop();
});

test('a recovery code confirmed while the session is still on its way counts as saved, and a newer code does not', async () => {
  let made = '2026-01-15T17:30:00.000Z';
  let saved: boolean | null = false;
  let answer: (() => void) | null = null;
  const session = () => ({
    user: { id: 'u', displayName: 'Olivia', recoveryCodeCreatedAt: made, recoveryCodeSaved: saved },
    businesses: [{ id: 'b', name: 'Harbor', role: 'owner', locations: [{ id: 'loc-1', name: 'Main', timezone: 'UTC', permissions: [], stationIds: [] }] }],
  });
  const fetcher = (async (url: string) => {
    if (url.endsWith('/meta')) return Response.json({ apiVersion: 1 });
    if (url.endsWith('/auth/recovery-code/saved')) return Response.json({ saved: true, createdAt: made });
    if (url.endsWith('/session')) {
      const asked = session();
      await new Promise<void>((resolve) => (answer = resolve));
      return Response.json(asked);
    }
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  const model = new OwnerModel(new ApiClient('/api/v1', tokens, fetcher));
  const load = async (between: () => Promise<void> = async () => {}) => {
    answer = null;
    const loading = model.start();
    while (!answer) await new Promise((resolve) => setTimeout(resolve, 1));
    await between();
    (answer as () => void)();
    await loading;
    return model.state.session?.user.recoveryCodeSaved;
  };
  assert.equal(await load(), false);
  assert.equal(await load(() => model.confirmCode('ABCD-EFGH-JKMN-PQRS')), true);
  saved = null;
  assert.equal(await load(), null, 'somebody who became a manager since then has no code to be asked about');
  saved = false;
  made = '2026-01-16T09:00:00.000Z';
  assert.equal(await load(), false, 'a code made since then has not been confirmed');
  model.state.live?.stop();
});
