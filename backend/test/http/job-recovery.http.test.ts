// U11. The retry command is a receipt for queueing work, never proof of delivery.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { runNextJob } from '../../src/app/integration.ts';
import { burgerRestaurant, createStack, posAction, type Restaurant, type Stack, sendTicket, staffOnDevice, stockOf, taskCommand } from '../helpers/stack.ts';

describe('Manager recovery of POS work', () => {
  let s: Stack;
  let r: Restaurant;
  const path = () => `/api/v1/locations/${r.locationId}`;
  const stock = () => stockOf(s, r.owner, r.locationId, r.ingredients.beef!);
  const tickets = async () => (await s.get(r.owner, `${path()}/board`)).orders.filter((o: any) => o.displayReference === '0407');
  const history = async (jobId: string, status = 'open') => (await s.get(r.owner, `${path()}/exceptions?status=${status}`)).exceptions.filter((e: any) => e.sourceId === jobId);
  const send = () => sendTicket(s, r, { ticket: '0407', table: '8', items: [{ catalogId: 'itm_burger', qty: '1', hold: 'NONE', mods: [] }] });
  const retry = (jobId: string, commandId = randomUUID()) => s.tryCmd(r.owner, r.locationId, 'pos.retryJob', { jobId }, { commandId });

  beforeEach(async () => {
    s = await createStack();
    r = await burgerRestaurant(s, 'Bistro 407');
  });
  afterEach(async () => {
    await s.close();
  });

  async function exhaust() {
    const [job] = await s.sql("SELECT id, max_attempts FROM jobs WHERE location_id = $1 AND state = 'pending' AND type = 'ingest'", [r.locationId]);
    for (let i = 0; i < job.max_attempts; i++) {
      s.faults.at = 'worker-before-apply';
      const result = await runNextJob(s.runtime.integration, { backoffSeconds: 0 });
      assert.equal(result?.outcome, i + 1 === job.max_attempts ? 'needs_review' : 'retry_wait');
    }
    const [e] = await history(job.id);
    assert.equal(e.type, 'ORDER_INTAKE_FAILED');
    assert.equal(e.orderReference, '0407');
    return { jobId: job.id as string, exceptionId: e.id as string };
  }

  it('rejects a legacy Fixed command while the ticket is missing', async () => {
    const before = await stock();
    await send();
    const { jobId, exceptionId } = await exhaust();
    const response = await s.tryCmd(r.owner, r.locationId, 'exceptions.resolve', { exceptionId, resolution: 'fixed', note: 'Fixed the cause' });
    assert.equal(response.status, 422);
    assert.equal(response.body.error.code, 'JOB_UNRESOLVED');
    assert.equal((await history(jobId))[0].jobState, 'needs_review');
    assert.deepEqual(await history(jobId, 'resolved'), []);
    assert.deepEqual(await tickets(), []);
    assert.deepEqual(await stock(), before);
  });

  it('keeps the same exception until the worker succeeds, across repeated failures, races, replay and restart', async () => {
    const before = await stock();
    const { eventId } = await send();
    const { jobId, exceptionId } = await exhaust();
    const assertOpen = async (state: string) => {
      const open = await history(jobId);
      assert.deepEqual(
        open.map((e: any) => e.id),
        [exceptionId],
      );
      assert.deepEqual(await history(jobId, 'resolved'), []);
      assert.equal(open[0].jobState, state);
      assert.equal((await s.get(r.owner, `${path()}/integration`)).failedWork.find((j: any) => j.id === jobId).state, state);
      assert.deepEqual(await tickets(), []);
      assert.deepEqual(await stock(), before);
    };
    const id = randomUUID();
    assert.equal((await retry(jobId, id)).status, 200);
    await assertOpen('pending');
    await s.restartApi();
    assert.equal((await retry(jobId, id)).status, 200);
    assert.equal((await retry(jobId)).status, 409);
    s.faults.at = 'worker-before-apply';
    await runNextJob(s.runtime.integration, { backoffSeconds: 0 });
    await assertOpen('retry_wait');
    for (;;) {
      s.faults.at = 'worker-before-apply';
      const next = await runNextJob(s.runtime.integration, { backoffSeconds: 0 });
      if (next?.outcome !== 'retry_wait') break;
    }
    await assertOpen('needs_review');
    const manager = await staffOnDevice(s, r, { name: 'Mara', role: 'manager', permissions: ['exceptions.manage'] }, { label: 'Manager', mode: 'manager' });
    const results = await Promise.all([retry(jobId), s.tryCmd(manager, r.locationId, 'pos.retryJob', { jobId })]);
    assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
    await s.sql("UPDATE jobs SET state = 'leased', lease_token = $2, lease_until = now() - interval '1 second' WHERE id = $1", [jobId, randomUUID()]);
    await assertOpen('leased');
    await Promise.all([s.drain(), s.drain()]);
    assert.deepEqual(await history(jobId), []);
    const resolved = await history(jobId, 'resolved');
    assert.equal(resolved.length, 1);
    assert.equal(resolved[0].id, exceptionId);
    assert.equal(resolved[0].resolution, 'reprocessed');
    assert.equal(resolved[0].jobState, 'succeeded');
    assert.ok(resolved[0].resolvedAt);
    assert.equal((await retry(jobId)).status, 409);
    await s.sim('POST', `/control/merchants/${r.merchantId}/events/${eventId}/deliver`);
    await s.drain();
    const orders = await tickets();
    assert.equal(orders.length, 1);
    assert.equal(orders[0].portions.length, 1);
    assert.deepEqual(await stock(), ['5.000', '0.150', '4.850']);
    const startId = randomUUID();
    for (let i = 0; i < 2; i++)
      assert.equal((await taskCommand(s, r.owner, r.locationId, 'kitchen.startTask', orders[0], orders[0].portions[0], r.stations.grill!, { commandId: startId })).status, 200);
    assert.deepEqual(await stock(), ['4.850', '0.000', '4.850']);
  });

  it('limits retry to the right location and permission and never hides a running retry', async () => {
    await send();
    const { jobId, exceptionId } = await exhaust();
    const cook = await staffOnDevice(s, r, { name: 'Luis', role: 'kitchen' }, { label: 'Grill', mode: 'station', stationIds: [r.stations.grill!] });
    assert.equal((await s.tryCmd(cook, r.locationId, 'pos.retryJob', { jobId })).status, 403);
    const other = await burgerRestaurant(s, 'Another restaurant');
    assert.equal((await s.tryCmd(other.owner, other.locationId, 'pos.retryJob', { jobId })).status, 404);
    assert.equal((await retry(jobId)).status, 200);
    for (const resolution of ['accepted', 'dismissed', 'fixed']) {
      const res = await s.tryCmd(r.owner, r.locationId, 'exceptions.resolve', { exceptionId, resolution, note: 'Old form' });
      assert.equal(res.body.error.code, 'JOB_UNRESOLVED');
    }
    assert.equal((await history(jobId))[0].jobState, 'pending');
    await s.drain();
    assert.equal((await tickets()).length, 1);
  });

  it('never treats a skipped reconciliation on an invalid connection as a success', async () => {
    await s.sim('POST', `/control/merchants/${r.merchantId}/settings`, { credentialsValid: false });
    await s.cmd(r.owner, r.locationId, 'pos.reconcile', { connectionId: r.connectionId });
    await s.drain();
    const [job] = await s.sql("SELECT id, state FROM jobs WHERE type = 'reconcile' AND location_id = $1", [r.locationId]);
    assert.equal(job.state, 'needs_review');
    const [exception] = await history(job.id);
    assert.equal(exception.type, 'RECONCILIATION_FAILED');
    const res = await s.tryCmd(r.owner, r.locationId, 'exceptions.resolve', { exceptionId: exception.id, resolution: 'fixed', note: 'Old form' });
    assert.equal(res.body.error.code, 'JOB_UNRESOLVED');
    assert.equal((await retry(job.id)).status, 200);
    await s.drain();
    assert.equal((await history(job.id))[0].id, exception.id);
    assert.deepEqual(await history(job.id, 'resolved'), []);
  });

  it('changes the original ticket once and retains a prior manual dismissal as history', async () => {
    const t = await send();
    await s.drain();
    const [original] = await tickets();
    const update = await posAction(s, r, t.order.id, { action: 'set_qty', uid: 'li_1', qty: '3' });
    const { jobId, exceptionId } = await exhaust();
    await s.cmd(r.owner, r.locationId, 'exceptions.resolve', { exceptionId, resolution: 'dismissed', note: 'Checked by phone' });
    assert.equal((await history(jobId, 'resolved'))[0].resolution, 'dismissed');
    assert.equal((await retry(jobId)).status, 200);
    assert.equal((await history(jobId))[0]?.jobState, 'pending');
    assert.equal((await history(jobId))[0]?.orderReference, '0407');
    assert.equal((await tickets())[0].portions.length, 1);
    assert.deepEqual(await stock(), ['5.000', '0.150', '4.850']);
    await s.drain();
    await s.sim('POST', `/control/merchants/${r.merchantId}/events/${update.eventId}/deliver`);
    await s.drain();
    const orders = await tickets();
    assert.equal(orders.length, 1);
    assert.equal(orders[0].id, original.id);
    assert.equal(orders[0].portions.length, 3);
    assert.deepEqual(await stock(), ['5.000', '0.450', '4.550']);
    assert.deepEqual((await history(jobId, 'resolved')).map((e: any) => e.resolution).sort(), ['dismissed', 'reprocessed']);
  });
});
