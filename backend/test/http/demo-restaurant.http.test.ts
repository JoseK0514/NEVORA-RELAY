// The demo restaurant: ready to use on opening, honest about being a demo, and never able to touch
// a real restaurant's stock, tickets or POS.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { SAMPLE_MENU, SAMPLE_ORDERS, sampleOrder } from '../../src/adapters/sample.ts';
import { MAX_OPEN_SAMPLE_ORDERS } from '../../src/app/demo.ts';
import { boardOrder, burgerRestaurant, createStack, type Restaurant, type Stack, staffOnDevice, stockOf, taskCommand } from '../helpers/stack.ts';

const code = (res: { body: any }) => res.body?.error?.code as string;
const open = (s: Stack, auth: { token: string }, body: Record<string, unknown> = {}) =>
  s.http('POST', '/api/v1/demo-restaurant', { ...auth, body: { timezone: 'America/New_York', ...body } });
const newOwner = async (s: Stack) => {
  const r = await s.http('POST', '/api/v1/auth/signup', {
    body: { email: `demo.${randomBytes(4).toString('hex')}@example.test`, password: 'correct-horse-battery', displayName: 'Dana Demo' },
  });
  assert.equal(r.status, 200);
  return { token: r.body.token as string };
};
const L = (id: string) => `/api/v1/locations/${id}`;

describe('Demo restaurant', () => {
  let s: Stack;
  let real: Restaurant;
  before(async () => {
    s = await createStack();
    real = await burgerRestaurant(s, 'Real Bistro');
  });
  after(async () => {
    await s.close();
  });

  it('opens ready to cook, with two tickets waiting, and says it is a demo', async () => {
    const owner = await newOwner(s);
    const r = await open(s, owner);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.created, true);
    await s.drain();
    const session = await s.get(owner, '/api/v1/session');
    assert.deepEqual(
      session.businesses.map((b: any) => [b.name, b.demo, b.role]),
      [['Demo restaurant', true, 'owner']],
    );
    const board = await s.get(owner, `${L(r.body.locationId)}/board`);
    assert.deepEqual(board.orders.map((o: any) => o.displayReference).sort(), ['101', '102']);
    const setup = await s.get(owner, `${L(r.body.locationId)}/setup`);
    assert.deepEqual(setup.coverage, { tracked: SAMPLE_MENU.items.length, total: SAMPLE_MENU.items.length });
    const exceptions = await s.get(owner, `${L(r.body.locationId)}/exceptions`);
    assert.deepEqual(exceptions.exceptions ?? exceptions.items, []);
    // Opening it again goes back to the same one.
    const again = await open(s, owner);
    assert.deepEqual([again.body.locationId, again.body.created], [r.body.locationId, false]);
  });

  it('two burgers and one replacement take three burgers from stock, never four', async () => {
    const owner = await newOwner(s);
    const { locationId } = (await open(s, owner)).body;
    await s.drain();
    const inv = await s.get(owner, `${L(locationId)}/inventory`);
    const beef = inv.ingredients.find((i: any) => i.name === 'Ground beef').id as string;
    const buns = inv.ingredients.find((i: any) => i.name === 'Burger buns').id as string;
    const stations = (await s.get(owner, `${L(locationId)}/menu`)).stations as Array<{ id: string; label: string }>;
    const grill = stations.find((x) => x.label === 'Grill')?.id as string;
    const burgers = async () => {
      const o = await boardOrder(s, owner, locationId, '101');
      return { o, portions: o.portions.filter((p: any) => p.tasks.some((t: any) => t.stationId === grill)) };
    };
    for (let i = 0; i < 2; i++) {
      const { o, portions } = await burgers();
      const waiting = portions.find((p: any) => p.tasks.find((t: any) => t.stationId === grill).state === 'queued');
      assert.equal((await taskCommand(s, owner, locationId, 'kitchen.startTask', o, waiting, grill)).status, 200);
    }
    assert.equal((await stockOf(s, owner, locationId, beef))[0], '5.700');
    const { o, portions } = await burgers();
    await s.cmd(owner, locationId, 'kitchen.remake', {
      attemptId: portions[0].attemptId,
      reason: 'Dropped at the pass',
      disposition: 'waste',
      expectedOrderVersion: o.version,
      expectedRunVersion: o.run.version,
      expectedAttemptVersion: portions[0].version,
    });
    const after = await burgers();
    const fresh = after.portions.find((p: any) => p.tasks.find((t: any) => t.stationId === grill).state === 'queued');
    assert.equal((await taskCommand(s, owner, locationId, 'kitchen.startTask', after.o, fresh, grill)).status, 200);
    assert.equal((await stockOf(s, owner, locationId, beef))[0], '5.550');
    assert.equal((await stockOf(s, owner, locationId, buns))[0], '37.000');
  });

  it('sends the sample orders in a fixed rotation and stops when the board is full', async () => {
    const owner = await newOwner(s);
    const { locationId } = (await open(s, owner)).body;
    const numbers: string[] = [];
    for (let i = 2; i < MAX_OPEN_SAMPLE_ORDERS; i++) numbers.push((await s.cmd(owner, locationId, 'demo.sendOrder', {})).result.orderNumber);
    assert.deepEqual(
      numbers,
      Array.from({ length: MAX_OPEN_SAMPLE_ORDERS - 2 }, (_, i) => String(103 + i)),
    );
    const full = await s.tryCmd(owner, locationId, 'demo.sendOrder', {});
    assert.deepEqual([full.status, code(full)], [409, 'SAMPLE_ORDERS_FULL']);
    await s.drain();
    assert.equal((await s.get(owner, `${L(locationId)}/board`)).orders.length, MAX_OPEN_SAMPLE_ORDERS);
    assert.equal(code(await s.tryCmd(owner, locationId, 'demo.sendOrder', {})), 'SAMPLE_ORDERS_FULL');
    assert.deepEqual(sampleOrder('m', 1, 't').lines, sampleOrder('m', 1 + SAMPLE_ORDERS.length, 't').lines);
  });

  it('two private demos keep separate tickets, shelves and access when one owner starts over', async () => {
    const [a, b] = await Promise.all([newOwner(s), newOwner(s)]);
    const [first, second] = await Promise.all([open(s, a), open(s, b)]);
    const left = first.body.locationId;
    const right = second.body.locationId;
    assert.notEqual(left, right);
    await s.drain();
    const tickets = async (owner: { token: string }, id: string) => (await s.get(owner, `${L(id)}/board`)).orders.map((o: any) => o.displayReference).sort();
    const beef = async (owner: { token: string }, id: string) => (await s.get(owner, `${L(id)}/inventory`)).ingredients.find((i: any) => i.name === 'Ground beef');
    for (const [owner, other] of [
      [a, right],
      [b, left],
    ] as const) {
      assert.equal((await s.http('GET', `${L(other)}/board`, owner)).status, 404);
      assert.equal((await s.tryCmd(owner, other, 'demo.sendOrder', {})).status, 404);
    }
    await s.cmd(b, right, 'inventory.recordSpoilage', { ingredientId: (await beef(b, right)).id, quantity: '1', unit: 'kg', reason: 'Practice' });
    await s.cmd(b, right, 'demo.sendOrder', {});
    await s.drain();
    assert.deepEqual(await tickets(a, left), ['101', '102']);
    assert.equal(Number((await beef(a, left)).onHand), 6);
    const reset = await open(s, a, { startOver: true });
    assert.equal(reset.status, 200);
    await s.drain();
    assert.deepEqual(await tickets(a, reset.body.locationId), ['101', '102']);
    assert.deepEqual(await tickets(b, right), ['101', '102', '103']);
    assert.equal(Number((await beef(b, right)).onHand), 5);
  });

  it('two people tapping at once get two different tickets', async () => {
    const owner = await newOwner(s);
    const { locationId } = (await open(s, owner)).body;
    const sent = await Promise.all([1, 2, 3].map(() => s.cmd(owner, locationId, 'demo.sendOrder', {})));
    assert.deepEqual(sent.map((x) => x.result.orderNumber).sort(), ['103', '104', '105']);
  });

  it('stays apart from a real restaurant: no sample orders there, no POS here', async () => {
    const before = await stockOf(s, real.owner, real.locationId, real.ingredients.beef as string);
    const refused = await s.tryCmd(real.owner, real.locationId, 'demo.sendOrder', {});
    assert.deepEqual([refused.status, code(refused)], [409, 'NOT_A_DEMO_RESTAURANT']);

    const demo = (await open(s, real.owner)).body;
    await s.drain();
    const connect = await s.tryCmd(real.owner, demo.locationId, 'pos.connect', { provider: 'simulated' });
    assert.deepEqual([connect.status, code(connect)], [409, 'DEMO_RESTAURANT']);
    const conn = (await s.get(real.owner, `${L(demo.locationId)}/integration`)).connection;
    assert.equal(conn.provider, 'sample');
    const gone = await s.tryCmd(real.owner, demo.locationId, 'pos.disconnect', { connectionId: conn.id, reason: 'Trying it out' });
    assert.deepEqual([gone.status, code(gone)], [409, 'DEMO_RESTAURANT']);

    // The real restaurant is still the first one offered, and nothing in it moved.
    const session = await s.get(real.owner, '/api/v1/session');
    assert.deepEqual(
      session.businesses.map((b: any) => [b.name, b.demo]),
      [
        ['Real Bistro', false],
        ['Demo restaurant', true],
      ],
    );
    assert.deepEqual(await stockOf(s, real.owner, real.locationId, real.ingredients.beef as string), before);
    assert.equal((await s.get(real.owner, `${L(real.locationId)}/board`)).orders.length, 0);

    // The database refuses it too, whatever the application asks for.
    await assert.rejects(s.sql(`UPDATE pos_connections SET provider = 'sample' WHERE location_id = $1`, [real.locationId]), /demo restaurant/);
    await assert.rejects(s.sql(`UPDATE pos_connections SET provider = 'simulated' WHERE location_id = $1`, [demo.locationId]), /demo restaurant/);
  });

  it('takes nothing from outside, even at its own address', async () => {
    const owner = await newOwner(s);
    const { locationId } = (await open(s, owner)).body;
    const [c] = await s.sql('SELECT endpoint_id FROM pos_connections WHERE location_id = $1', [locationId]);
    const r = await s.http('POST', `/api/v1/ingress/${c.endpoint_id}`, { raw: '{"order":{}}', headers: { 'content-type': 'application/json' } });
    assert.deepEqual([r.status, code(r)], [401, 'WEBHOOK_REJECTED']);
  });

  it('starts over with full shelves, and the old one is gone from every screen', async () => {
    const owner = await newOwner(s);
    const first = (await open(s, owner)).body;
    await s.drain();
    const stations = (await s.get(owner, `${L(first.locationId)}/menu`)).stations as Array<{ id: string; label: string }>;
    const cook = await staffOnDevice(
      s,
      { ...real, owner, locationId: first.locationId },
      { name: 'Trainee Cook', role: 'kitchen', stationIds: [stations[0]!.id] },
      { label: 'Practice tablet', mode: 'station', stationIds: [stations[0]!.id] },
    );
    const beef = (await s.get(owner, `${L(first.locationId)}/inventory`)).ingredients.find((i: any) => i.name === 'Ground beef').id;
    await s.cmd(owner, first.locationId, 'inventory.recordSpoilage', { ingredientId: beef, quantity: '2', unit: 'kg', reason: 'Practice' });

    const second = (await open(s, owner, { startOver: true })).body;
    assert.notEqual(second.locationId, first.locationId);
    assert.equal(second.created, true);
    assert.equal((await s.http('GET', `${L(first.locationId)}/board`, owner)).status, 404);
    assert.equal((await s.http('GET', `${L(first.locationId)}/board`, { token: cook.token })).status, 401);
    assert.equal((await s.http('GET', '/api/v1/auth/device', { device: cook.deviceToken })).status, 401);
    const inv = await s.get(owner, `${L(second.locationId)}/inventory`);
    assert.equal(Number(inv.ingredients.find((i: any) => i.name === 'Ground beef').onHand), 6);
    assert.equal((await s.get(owner, '/api/v1/session')).businesses.length, 1);
    await s.drain();
    assert.equal((await s.get(owner, `${L(second.locationId)}/board`)).orders.length, 2);
  });

  it('starting over closes the old one on the owner’s other screens without signing them out', async () => {
    const owner = await newOwner(s);
    const first = (await open(s, owner)).body;
    const stream = await s.sse(owner, first.locationId);
    await stream.waitFor((e) => e.event === 'stream.open');
    const second = (await open(s, owner, { startOver: true })).body;
    await stream.waitFor((e) => e.event === 'location.closed', 3000);
    await stream.closed;
    assert.ok(!stream.events.some((e) => e.event === 'session.revoked' || e.event === 'session.locked'), stream.events.map((e) => e.event).join(', '));
    // The same sign-in finds the new demo restaurant.
    const session = await s.get(owner, '/api/v1/session');
    assert.ok(JSON.stringify(session.businesses).includes(second.locationId));
    assert.equal((await s.sse(owner, first.locationId)).status, 404);
    const next = await s.sse(owner, second.locationId);
    assert.equal(next.status, 200);
    next.close();
  });

  it('opening it twice at the same moment gives one demo restaurant', async () => {
    const owner = await newOwner(s);
    const both = await Promise.all([open(s, owner), open(s, owner)]);
    assert.deepEqual(
      both.map((r) => r.status),
      [200, 200],
    );
    assert.equal(both[0]?.body.locationId, both[1]?.body.locationId);
    assert.equal((await s.get(owner, '/api/v1/session')).businesses.length, 1);
    // The spare copy no longer asks for anything in the background.
    const [n] = await s.sql(
      `SELECT count(*)::int AS n FROM pos_connections c JOIN businesses b ON b.id = c.business_id WHERE b.status = 'suspended' AND c.status <> 'disconnected'`,
    );
    assert.equal(n.n, 0);
  });

  it('is for people signed in as themselves, not a shared kitchen device', async () => {
    const pass = await staffOnDevice(s, real, { name: 'Pat Pass', role: 'expediter' }, { label: 'Pass tablet', mode: 'expediter' });
    assert.equal((await open(s, { token: pass.token })).status, 403);
    assert.equal((await s.http('POST', '/api/v1/demo-restaurant', { body: { timezone: 'America/New_York' } })).status, 401);
  });
});
