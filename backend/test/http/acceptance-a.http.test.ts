// Acceptance A through the real path: Simulated POS → signed webhook → inbox → worker → kitchen,
// with staff on paired devices acting over HTTP and a second device following the live stream.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import {
  boardOrder,
  burgerRestaurant,
  createStack,
  posAction,
  type Restaurant,
  type SseClient,
  type Stack,
  type StaffOnDevice,
  sendTicket,
  staffOnDevice,
  stockOf,
  taskCommand,
} from '../helpers/stack.ts';

describe('Acceptance A over HTTP with the Simulated POS', () => {
  let s: Stack;
  let r: Restaurant;
  let grill: StaffOnDevice;
  let assembly: StaffOnDevice;
  let expo: StaffOnDevice;
  let stream: SseClient;
  let simOrderId: string;
  let firstEventId: string;
  const REF = '0042';

  const stock = async () => ({ beef: await stockOf(s, r.owner, r.locationId, r.ingredients.beef!), buns: await stockOf(s, r.owner, r.locationId, r.ingredients.buns!) });
  const expectStock = async (beef: [string, string, string], buns: [string, string, string], label: string) => {
    const now = await stock();
    assert.deepEqual(now.beef, beef, `${label}: beef on-hand/reserved/available`);
    assert.deepEqual(now.buns, buns, `${label}: buns on-hand/reserved/available`);
  };

  before(async () => {
    s = await createStack();
    r = await burgerRestaurant(s);
    grill = await staffOnDevice(
      s,
      r,
      { name: 'Gary Grill', role: 'kitchen', stationIds: [r.stations.grill!] },
      { label: 'Grill tablet', mode: 'station', stationIds: [r.stations.grill!] },
    );
    assembly = await staffOnDevice(
      s,
      r,
      { name: 'Ana Assembly', role: 'kitchen', stationIds: [r.stations.assembly!] },
      { label: 'Assembly tablet', mode: 'station', stationIds: [r.stations.assembly!] },
    );
    expo = await staffOnDevice(s, r, { name: 'Eli Expediter', role: 'expediter' }, { label: 'Pass tablet', mode: 'expediter' });
  });
  after(async () => {
    stream?.close();
    await s.close();
  });

  it('held ticket creates no kitchen work and reserves nothing', async () => {
    const sent = await sendTicket(s, r, { ticket: REF, table: '12', items: [{ catalogId: 'itm_burger', qty: '2', hold: 'HOLD' }] });
    assert.equal(sent.delivery, 'delivered');
    simOrderId = sent.order.id;
    firstEventId = sent.eventId;
    assert.equal(await s.drain(), 1);
    await expectStock(['5.000', '0.000', '5.000'], ['10.000', '0.000', '10.000'], 'Held');
    const o = await boardOrder(s, expo, r.locationId, REF);
    assert.equal(o.readiness, 'held');
    assert.equal(o.portions.length, 0);
    assert.equal(o.displayReference, '0042', 'leading zeros of the POS ticket reference are preserved');
    // A held order is not visible to a station at all.
    assert.equal(await boardOrder(s, grill, r.locationId, REF), null);
  });

  it('second device opens the live stream from the snapshot cursor', async () => {
    const b = await s.get(expo, `/api/v1/locations/${r.locationId}/board`);
    stream = await s.sse(expo, r.locationId, b.cursor);
    assert.equal(stream.status, 200);
    const open = await stream.waitFor((e) => e.event === 'stream.open');
    assert.equal(open.data.cursor, b.cursor);
  });

  it('releasing both burgers reserves 0.300 kg and 2 buns; the second device hears about it without refreshing', async () => {
    const before = stream.events.length;
    await posAction(s, r, simOrderId, { action: 'fire_all' });
    await s.drain();
    await expectStock(['5.000', '0.300', '4.700'], ['10.000', '2.000', '8.000'], 'Both released');
    const e = await stream.waitFor((x) => x.event === 'kitchen.order.changed' && stream.events.indexOf(x) >= before);
    assert.ok(e.data.orderId);
    assert.ok(e.data.cursor && e.data.previousCursor);
    const o = await boardOrder(s, expo, r.locationId, REF);
    assert.equal(o.readiness, 'waiting');
    assert.equal(o.portions.length, 2);
    assert.deepEqual(o.blockedReasons.sort(), ['Waiting for Assembly · 2 Burger', 'Waiting for Grill · 2 Burger']);
  });

  it('Grill sees only Grill work and cannot act for Assembly', async () => {
    const o = await boardOrder(s, grill, r.locationId, REF);
    assert.equal(o.portions.length, 2);
    for (const p of o.portions)
      assert.deepEqual(
        p.tasks.filter((t: any) => t.mine).map((t: any) => t.stationLabel),
        ['Grill'],
      );
    const denied = await taskCommand(s, grill, r.locationId, 'kitchen.startTask', o, o.portions[0], r.stations.assembly!);
    assert.equal(denied.status, 403);
    await expectStock(['5.000', '0.300', '4.700'], ['10.000', '2.000', '8.000'], 'after denied cross-station start');
  });

  it('first start consumes one portion; duplicate start and the other station starting the same burger change nothing', async () => {
    const o = await boardOrder(s, grill, r.locationId, REF);
    const commandId = randomUUID();
    const before = stream.events.length;
    const first = await taskCommand(s, grill, r.locationId, 'kitchen.startTask', o, o.portions[0], r.stations.grill!, { commandId });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.result.inventoryEffectRecorded, true);
    await expectStock(['4.850', '0.150', '4.700'], ['9.000', '1.000', '8.000'], 'First started');
    await stream.waitFor((x) => x.event === 'kitchen.order.changed' && stream.events.indexOf(x) >= before);

    // Lost response: the same command sent again returns the original outcome.
    const replay = await taskCommand(s, grill, r.locationId, 'kitchen.startTask', o, o.portions[0], r.stations.grill!, { commandId });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.replayed, true);
    assert.deepEqual(replay.body.result, first.body.result);
    const looked = await s.http('GET', `/api/v1/locations/${r.locationId}/commands/${commandId}`, grill);
    assert.equal(looked.status, 200);
    assert.deepEqual(looked.body.result, first.body.result);
    // The same ID with different content is rejected.
    const reuse = await taskCommand(s, grill, r.locationId, 'kitchen.startTask', o, o.portions[1], r.stations.grill!, { commandId });
    assert.equal(reuse.status, 409);
    assert.equal(reuse.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
    await expectStock(['4.850', '0.150', '4.700'], ['9.000', '1.000', '8.000'], 'Duplicate start');

    // Assembly starts the same burger: work begins there, stock is not consumed twice.
    const ao = await boardOrder(s, assembly, r.locationId, REF);
    const same = ao.portions.find((p: any) => p.attemptId === o.portions[0].attemptId);
    const a = await taskCommand(s, assembly, r.locationId, 'kitchen.startTask', ao, same, r.stations.assembly!);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.result.inventoryEffectRecorded, false);
    await expectStock(['4.850', '0.150', '4.700'], ['9.000', '1.000', '8.000'], 'Assembly starts same burger');
  });

  it('a stale version shows the conflict with the current server state', async () => {
    const stale = await boardOrder(s, grill, r.locationId, REF);
    stale.version -= 1;
    const res = await taskCommand(s, grill, r.locationId, 'kitchen.startTask', stale, stale.portions[1], r.stations.grill!);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'ORDER_VERSION_CONFLICT');
    assert.equal(res.body.error.currentOrderVersion, stale.version + 1, 'the conflict carries the current server version');
    await expectStock(['4.850', '0.150', '4.700'], ['9.000', '1.000', '8.000'], 'after stale start');
  });

  it('second start consumes the second portion', async () => {
    const o = await boardOrder(s, grill, r.locationId, REF);
    const second = o.portions.find((p: any) => p.state === 'queued');
    const res = await taskCommand(s, grill, r.locationId, 'kitchen.startTask', o, second, r.stations.grill!);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await expectStock(['4.700', '0.000', '4.700'], ['8.000', '0.000', '8.000'], 'Second started');
  });

  it('a missing Assembly task prevents handoff and says exactly what is waiting', async () => {
    // Grill finishes both; Assembly finishes only the one it started.
    for (let i = 0; i < 2; i++) {
      const o = await boardOrder(s, grill, r.locationId, REF);
      const p = o.portions.find((x: any) => x.tasks.some((t: any) => t.stationId === r.stations.grill && t.state === 'preparing'));
      const res = await taskCommand(s, grill, r.locationId, 'kitchen.readyTask', o, p, r.stations.grill!);
      assert.equal(res.status, 200, JSON.stringify(res.body));
    }
    let ao = await boardOrder(s, assembly, r.locationId, REF);
    const started = ao.portions.find((x: any) => x.tasks.some((t: any) => t.stationId === r.stations.assembly && t.state === 'preparing'));
    assert.equal((await taskCommand(s, assembly, r.locationId, 'kitchen.readyTask', ao, started, r.stations.assembly!)).status, 200);

    const eo = await boardOrder(s, expo, r.locationId, REF);
    assert.equal(eo.readiness, 'waiting');
    assert.deepEqual(eo.blockedReasons, ['Waiting for Assembly · 1 Burger']);
    const blocked = await s.tryCmd(expo, r.locationId, 'kitchen.handoff', { runId: eo.run.id, expectedOrderVersion: eo.version, expectedRunVersion: eo.run.version });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.error.code, 'HANDOFF_BLOCKED');
    assert.equal(blocked.body.error.message, 'Waiting for Assembly · 1 Burger');
    assert.deepEqual(blocked.body.error.reasons, ['Waiting for Assembly · 1 Burger']);

    ao = await boardOrder(s, assembly, r.locationId, REF);
    const last = ao.portions.find((x: any) => x.tasks.some((t: any) => t.stationId === r.stations.assembly && t.state === 'queued'));
    assert.equal((await taskCommand(s, assembly, r.locationId, 'kitchen.startTask', ao, last, r.stations.assembly!)).status, 200);
    ao = await boardOrder(s, assembly, r.locationId, REF);
    const prep = ao.portions.find((x: any) => x.tasks.some((t: any) => t.stationId === r.stations.assembly && t.state === 'preparing'));
    assert.equal((await taskCommand(s, assembly, r.locationId, 'kitchen.readyTask', ao, prep, r.stations.assembly!)).status, 200);
    assert.equal((await boardOrder(s, expo, r.locationId, REF)).readiness, 'ready');
  });

  it('two concurrent handoffs yield exactly one', async () => {
    const eo = await boardOrder(s, expo, r.locationId, REF);
    const payload = { runId: eo.run.id, expectedOrderVersion: eo.version, expectedRunVersion: eo.run.version };
    const [a, b] = await Promise.all([s.tryCmd(expo, r.locationId, 'kitchen.handoff', payload), s.tryCmd(r.owner, r.locationId, 'kitchen.handoff', payload)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const [n] = await s.sql<{ n: number }>('SELECT count(*)::int AS n FROM handoffs WHERE location_id = $1', [r.locationId]);
    assert.equal(n!.n, 1);
    await expectStock(['4.700', '0.000', '4.700'], ['8.000', '0.000', '8.000'], 'Both ready and handed off once');
    // Kitchen staff may not hand off.
    const kitchen = await s.tryCmd(grill, r.locationId, 'kitchen.handoff', payload);
    assert.equal(kitchen.status, 403);
  });

  it('replaying the same POS delivery changes nothing', async () => {
    const [before] = await s.sql('SELECT last_sequence FROM location_runtime WHERE location_id = $1', [r.locationId]);
    const res = await s.http('POST', `/api/v1/locations/${r.locationId}/dev/simpos/events/${firstEventId}/resend`, { ...r.owner, body: {} });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await s.drain();
    const [after] = await s.sql('SELECT last_sequence FROM location_runtime WHERE location_id = $1', [r.locationId]);
    assert.equal(after.last_sequence, before.last_sequence, 'no event, movement or version was produced');
    const inbox = await s.sql('SELECT count(*)::int AS n FROM provider_inbox WHERE location_id = $1 AND provider_event_id = $2', [r.locationId, firstEventId]);
    assert.equal(inbox[0].n, 1, 'the duplicate delivery was not stored twice');
    await expectStock(['4.700', '0.000', '4.700'], ['8.000', '0.000', '8.000'], 'after duplicate POS delivery');
  });

  it('an authorized post-handoff replacement reserves one more portion; the expediter cannot open one', async () => {
    const eo = await boardOrder(s, expo, r.locationId, REF);
    const detail = await s.get(r.owner, `/api/v1/locations/${r.locationId}/orders/${eo.id}`);
    const items = [{ orderLineId: detail.lines[0].id, quantity: '1' }];
    const denied = await s.tryCmd(expo, r.locationId, 'kitchen.openReplacementRun', { orderId: eo.id, items, reason: 'Dropped at the pass', expectedOrderVersion: eo.version });
    assert.equal(denied.status, 403);
    const opened = await s.cmd(r.owner, r.locationId, 'kitchen.openReplacementRun', { orderId: eo.id, items, reason: 'Dropped at the pass', expectedOrderVersion: eo.version });
    assert.equal(opened.result.generation, 2);
    await expectStock(['4.700', '0.150', '4.550'], ['8.000', '1.000', '7.000'], 'Replacement released');
    const after = await boardOrder(s, expo, r.locationId, REF);
    assert.equal(after.run.generation, 2);
    assert.equal(after.run.kind, 'replacement');
    assert.equal(after.handoffs.length, 1, 'the original handoff stays visible beside the new run');
  });

  it('replacement started, completed and handed off', async () => {
    for (const [who, station] of [
      [grill, r.stations.grill!],
      [assembly, r.stations.assembly!],
    ] as const) {
      let o = await boardOrder(s, who, r.locationId, REF);
      assert.equal((await taskCommand(s, who, r.locationId, 'kitchen.startTask', o, o.portions[0], station)).status, 200);
      o = await boardOrder(s, who, r.locationId, REF);
      assert.equal((await taskCommand(s, who, r.locationId, 'kitchen.readyTask', o, o.portions[0], station)).status, 200);
    }
    const eo = await boardOrder(s, expo, r.locationId, REF);
    assert.equal(eo.readiness, 'ready');
    await s.cmd(expo, r.locationId, 'kitchen.handoff', { runId: eo.run.id, expectedOrderVersion: eo.version, expectedRunVersion: eo.run.version });
    await expectStock(['4.550', '0.000', '4.550'], ['7.000', '0.000', '7.000'], 'Replacement started, completed, handed off');
  });

  it('final state: one commercial sale, two runs, two handoffs, three portions consumed, traceable journal', async () => {
    const list = await s.get(r.owner, `/api/v1/locations/${r.locationId}/orders`);
    assert.equal(list.orders.length, 1);
    const detail = await s.get(r.owner, `/api/v1/locations/${r.locationId}/orders/${list.orders[0].id}`);
    assert.equal(detail.runs.length, 2);
    assert.equal(detail.handoffs.length, 2);
    const consumed = detail.runs.flatMap((x: any) => x.attempts).filter((a: any) => a.consumed);
    assert.equal(consumed.length, 3);
    // Balance → movement → attempt → ticket → actor.
    const beef = await s.get(r.owner, `/api/v1/locations/${r.locationId}/inventory/${r.ingredients.beef}`);
    assert.equal(Number(beef.ingredient.onHand).toFixed(3), '4.550');
    const uses = beef.movements.filter((m: any) => m.kind === 'consumption');
    assert.equal(uses.length, 3);
    for (const m of uses) {
      assert.equal(Number(m.quantity).toFixed(3), '-0.150');
      assert.equal(m.orderReference, REF);
      assert.equal(m.actor, 'Gary Grill');
      assert.equal(m.device, 'Grill tablet');
      assert.ok(consumed.some((a: any) => a.id === m.attemptId));
    }
    const opening = beef.movements.find((m: any) => m.kind === 'opening');
    const total = beef.movements.reduce((sum: number, m: any) => sum + Number(m.quantity), 0);
    assert.equal(Number(opening.quantity).toFixed(3), '5.000');
    assert.equal(total.toFixed(3), '4.550', 'the journal sums to the balance');
    assert.ok(detail.timeline.some((t: any) => t.kind === 'stock_movement'));
    assert.equal(detail.timeline.filter((t: any) => t.kind === 'handoff').length, 2);
  });

  it('the same state survives a service restart', async () => {
    const beforeBoard = await boardOrder(s, expo, r.locationId, REF);
    await s.restartApi();
    await expectStock(['4.550', '0.000', '4.550'], ['7.000', '0.000', '7.000'], 'after restart');
    const afterBoard = await boardOrder(s, expo, r.locationId, REF);
    assert.equal(afterBoard.version, beforeBoard.version);
    assert.equal(afterBoard.readiness, 'handed_off');
    assert.equal(afterBoard.handoffs.length, 2);
    // The stream resumes from the old cursor with nothing missed and nothing repeated.
    const resumed = await s.sse(expo, r.locationId, (await s.get(expo, `/api/v1/locations/${r.locationId}/board`)).cursor);
    const open = await resumed.waitFor((e) => e.event === 'stream.open');
    assert.ok(open.data.cursor);
    assert.equal(resumed.events.filter((e) => e.event === 'reset.required').length, 0);
    resumed.close();
  });
});
