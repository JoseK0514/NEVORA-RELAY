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
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  return { fetcher, made, setSessionDown: (value: boolean) => (sessionDown = value) };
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
