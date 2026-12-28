// A Start tapped by mistake can be taken back: by the same person, for 30 seconds, while no other
// station has touched the portion. Stock returns exactly, and starting again uses it exactly once.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { board } from '../../src/app/queries/board.ts';
import { dailyReview } from '../../src/app/queries/management.ts';
import type { Scope } from '../../src/domain/permissions.ts';
import { type Biz, burgerKitchen, createWorld, type World, withTx } from '../helpers/world.ts';

let world: World;
let biz: Biz;
let k: Awaited<ReturnType<typeof burgerKitchen>>;
let grillCook: Scope;
let otherGrillCook: Scope;
let assemblyCook: Scope;
let n = 0;

const stock = async (label: string, beef: [string, string, string], buns: [string, string, string]) => {
  assert.deepEqual(await biz.stock(k.beef), beef, `${label}: beef on-hand/reserved/available`);
  assert.deepEqual(await biz.stock(k.buns), buns, `${label}: buns on-hand/reserved/available`);
};

/** A fresh one-burger ticket; returns its Grill and Assembly tasks. Stock is reset to 5 kg and 10 buns of headroom by never being exhausted. */
async function ticket(quantity = '1') {
  n++;
  const r = await biz.deliver(biz.order(`U-${n}`, [{ externalItemId: 'item_burger', name: 'Burger', quantity }]));
  const tasks = await biz.tasks(r.orderId);
  return { orderId: r.orderId, grill: tasks.filter((t) => t.station === 'Grill'), assembly: tasks.filter((t) => t.station === 'Assembly') };
}

/** Asks to undo a Start and returns the refusal; fails if it was allowed. */
const refused = (taskId: string, as: Scope) =>
  biz.act('kitchen.undoStart', taskId, { as }).then(
    () => assert.fail('the undo was expected to be refused'),
    (e) => e as { code: string; status: number },
  );

const view = <T>(scope: Scope, fn: (tx: Parameters<Parameters<typeof withTx>[2]>[0]) => Promise<T>) =>
  withTx(world.app, { businessId: biz.businessId, locationId: biz.locationId }, fn, { readOnly: true });

before(async () => {
  world = await createWorld();
  biz = await world.business();
  k = await burgerKitchen(biz);
  grillCook = await biz.staff('Gia Grill', 'kitchen', ['kitchen.work', 'kitchen.view'], [k.grill]);
  otherGrillCook = await biz.staff('Gus Grill', 'kitchen', ['kitchen.work', 'kitchen.view'], [k.grill]);
  assemblyCook = await biz.staff('Asa Assembly', 'kitchen', ['kitchen.work', 'kitchen.view'], [k.assembly]);
});
after(async () => {
  await world.close();
});

test('undoing a Start returns the stock exactly and holds it for the portion again', async () => {
  const t = await ticket();
  await stock('Released', ['5.000', '0.150', '4.850'], ['10.000', '1.000', '9.000']);
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  await stock('Started', ['4.850', '0.000', '4.850'], ['9.000', '0.000', '9.000']);

  const [v] = await biz.sql(
    `SELECT o.version AS ov, r.version AS rv, a.version AS av FROM preparation_attempts a JOIN fulfillment_runs r ON r.id = a.run_id JOIN commercial_orders o ON o.id = a.order_id WHERE a.id = $1`,
    [t.grill[0]!.attemptId],
  );
  const payload = { taskId: t.grill[0]!.taskId, expectedOrderVersion: v.ov, expectedRunVersion: v.rv, expectedAttemptVersion: v.av };
  const undone = await biz.cmd('kitchen.undoStart', payload, { as: grillCook, commandId: 'cmd-undo-start-0001' });
  assert.equal(undone.result.taskState, 'queued');
  assert.equal(undone.result.attemptState, 'queued');
  assert.equal(undone.result.inventoryEffectReversed, true);
  await stock('Start undone', ['5.000', '0.150', '4.850'], ['10.000', '1.000', '9.000']);

  const [task] = await biz.sql('SELECT state, started_by, started_at FROM station_tasks WHERE id = $1', [t.grill[0]!.taskId]);
  assert.deepEqual(task, { state: 'queued', started_by: null, started_at: null });
  const [attempt] = await biz.sql('SELECT state, consumed, started_at, start_undos FROM preparation_attempts WHERE id = $1', [t.grill[0]!.attemptId]);
  assert.deepEqual(attempt, { state: 'queued', consumed: false, started_at: null, start_undos: 1 });

  // The journal keeps both entries, linked; nothing was edited or deleted.
  const journal = await biz.sql(
    `SELECT m.kind, m.signed_qty::float AS qty, m.reason, (m.corrects_movement_id IS NOT NULL) AS linked FROM stock_movements m
     WHERE m.attempt_id = $1 AND m.ingredient_id = $2 ORDER BY m.location_sequence`,
    [t.grill[0]!.attemptId, k.beef],
  );
  assert.deepEqual(journal, [
    { kind: 'consumption', qty: -0.15, reason: null, linked: false },
    { kind: 'consumption', qty: 0.15, reason: 'Start undone', linked: true },
  ]);

  // A lost answer: the same command again returns the first outcome and changes nothing.
  const replay = await biz.cmd('kitchen.undoStart', payload, { as: grillCook, commandId: 'cmd-undo-start-0001' });
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.result, undone.result);
  await stock('After the same undo arrives twice', ['5.000', '0.150', '4.850'], ['10.000', '1.000', '9.000']);
  // A second undo under a new command ID finds nothing to undo.
  const second = await biz.fail(
    'kitchen.undoStart',
    { ...payload, expectedRunVersion: undone.result.runVersion, expectedAttemptVersion: undone.result.attemptVersion, expectedOrderVersion: undone.result.orderVersion },
    { as: grillCook },
  );
  assert.equal(second.code, 'UNDO_NOT_AVAILABLE');
});

test('starting again after an undo uses the stock once, and it can be undone once more', async () => {
  const t = await ticket();
  const before = await biz.stock(k.beef);
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  await biz.act('kitchen.undoStart', t.grill[0]!.taskId, { as: grillCook });
  const again = await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  assert.equal(again.result.inventoryEffectRecorded, true);
  assert.equal((Number(before[0]) - Number((await biz.stock(k.beef))[0])).toFixed(3), '0.150', 'one portion of beef used, not two and not none');
  await biz.act('kitchen.undoStart', t.grill[0]!.taskId, { as: grillCook });
  assert.deepEqual(await biz.stock(k.beef), before, 'back to where it was');
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  const used = await biz.sql(`SELECT coalesce(-sum(signed_qty), 0)::float AS used, count(*)::int AS entries FROM stock_movements WHERE attempt_id = $1 AND ingredient_id = $2`, [
    t.grill[0]!.attemptId,
    k.beef,
  ]);
  assert.deepEqual(used, [{ used: 0.15, entries: 5 }], 'three uses and two returns net to one portion');
});

test('only the person who tapped Start can undo it', async () => {
  const t = await ticket();
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  const before = await biz.stock(k.beef);
  const e = await refused(t.grill[0]!.taskId, otherGrillCook);
  assert.equal(e.code, 'UNDO_NOT_YOURS');
  assert.equal(e.status, 403);
  const other = await refused(t.grill[0]!.taskId, assemblyCook);
  assert.equal(other.code, 'STATION_NOT_ASSIGNED', 'another station cannot even address the task');
  assert.deepEqual(await biz.stock(k.beef), before);
});

test('after 30 seconds the Start stands', async () => {
  const t = await ticket();
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  const before = await biz.stock(k.beef);
  await biz.sql(`UPDATE station_tasks SET started_at = now() - interval '31 seconds' WHERE id = $1`, [t.grill[0]!.taskId]);
  const e = await refused(t.grill[0]!.taskId, grillCook);
  assert.equal(e.code, 'UNDO_WINDOW_CLOSED');
  assert.equal(e.status, 409);
  assert.deepEqual(await biz.stock(k.beef), before);
  const [task] = await biz.sql('SELECT state FROM station_tasks WHERE id = $1', [t.grill[0]!.taskId]);
  assert.equal(task.state, 'preparing');
});

test('once another station has started the portion, the Start stands', async () => {
  const t = await ticket();
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  await biz.act('kitchen.startTask', t.assembly[0]!.taskId, { as: assemblyCook });
  const before = await biz.stock(k.beef);
  const e = await refused(t.grill[0]!.taskId, grillCook);
  assert.equal(e.code, 'UNDO_OTHER_STATION_STARTED');
  assert.deepEqual(await biz.stock(k.beef), before);
});

test('a task that was not started, or is already ready, has nothing to undo', async () => {
  const t = await ticket();
  const notStarted = await refused(t.grill[0]!.taskId, grillCook);
  assert.equal(notStarted.code, 'UNDO_NOT_AVAILABLE');
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  await biz.act('kitchen.readyTask', t.grill[0]!.taskId, { as: grillCook });
  const ready = await refused(t.grill[0]!.taskId, grillCook);
  assert.equal(ready.code, 'UNDO_NOT_AVAILABLE');
});

test('the order is Start, Ready, Done: a step out of turn is refused and moves no stock', async () => {
  const t = await ticket();
  const [grill, assembly] = [t.grill[0]!.taskId, t.assembly[0]!.taskId];
  const code = (type: 'kitchen.startTask' | 'kitchen.readyTask', taskId: string, as: Scope) =>
    biz.act(type, taskId, { as }).then(
      () => 'allowed',
      (e) => (e as { code: string }).code,
    );
  const before = { beef: await biz.stock(k.beef), buns: await biz.stock(k.buns) };
  assert.equal(await code('kitchen.readyTask', grill, grillCook), 'TASK_NOT_STARTED');
  assert.deepEqual({ beef: await biz.stock(k.beef), buns: await biz.stock(k.buns) }, before);
  const [task] = await biz.sql('SELECT state, ready_at FROM station_tasks WHERE id = $1', [grill]);
  assert.deepEqual(task, { state: 'queued', ready_at: null });

  assert.equal(await code('kitchen.startTask', grill, grillCook), 'allowed');
  assert.equal(await code('kitchen.readyTask', assembly, assemblyCook), 'TASK_NOT_STARTED', 'another station having started changes nothing');
  assert.equal(await code('kitchen.readyTask', grill, grillCook), 'allowed');
  const used = { beef: await biz.stock(k.beef), buns: await biz.stock(k.buns) };
  assert.equal(await code('kitchen.readyTask', grill, grillCook), 'TASK_ALREADY_READY');
  assert.deepEqual({ beef: await biz.stock(k.beef), buns: await biz.stock(k.buns) }, used);
});

test('the second of two portions can be undone without touching the first', async () => {
  const t = await ticket('2');
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  await biz.act('kitchen.startTask', t.grill[1]!.taskId, { as: grillCook });
  const both = await biz.stock(k.beef);
  await biz.act('kitchen.undoStart', t.grill[1]!.taskId, { as: grillCook });
  const after = await biz.stock(k.beef);
  assert.equal((Number(after[0]) - Number(both[0])).toFixed(3), '0.150', 'one portion back on hand');
  assert.equal((Number(after[1]) - Number(both[1])).toFixed(3), '0.150', 'and held for the portion again');
  const states = (await biz.tasks(t.orderId)).filter((x) => x.station === 'Grill').map((x) => x.taskState);
  assert.deepEqual(states, ['preparing', 'queued']);
});

test('the board tells only the person who tapped Start, and only in time, that it can be undone', async () => {
  const t = await ticket();
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  const taskOn = async (scope: Scope) => {
    const b = (await view(scope, (tx) => board(tx, scope))) as any;
    const order = b.orders.find((o: any) => o.id === t.orderId);
    return order.portions[0].tasks.find((x: any) => x.id === t.grill[0]!.taskId);
  };
  const mine = await taskOn(grillCook);
  assert.ok(mine.undoStartUntil, 'the cook who started it is offered the undo');
  const left = new Date(mine.undoStartUntil).getTime() - Date.now();
  assert.ok(left > 20_000 && left <= 30_500, `the offer ends 30 seconds after the Start (${left} ms left)`);
  assert.equal((await taskOn(otherGrillCook)).undoStartUntil, null, 'another cook at the same station is not');

  await biz.sql(`UPDATE station_tasks SET started_at = now() - interval '31 seconds' WHERE id = $1`, [t.grill[0]!.taskId]);
  assert.equal((await taskOn(grillCook)).undoStartUntil, null, 'nor is anyone after 30 seconds');

  const b = (await view(grillCook, (tx) => board(tx, grillCook))) as any;
  assert.equal(b.targetTicketMinutes, 10, 'the board carries the target time, 10 minutes unless changed');
});

test('an undone Start does not count as food started or stock used in the daily review', async () => {
  const before = (await view(biz.ownerScope, (tx) => dailyReview(tx, biz.ownerScope))) as any;
  const beefBefore = Number(before.usage.find((u: any) => u.ingredientId === k.beef)?.consumed ?? 0);
  const t = await ticket();
  await biz.act('kitchen.startTask', t.grill[0]!.taskId, { as: grillCook });
  await biz.act('kitchen.undoStart', t.grill[0]!.taskId, { as: grillCook });
  const after = (await view(biz.ownerScope, (tx) => dailyReview(tx, biz.ownerScope))) as any;
  assert.equal(after.kitchen.portionsStarted, before.kitchen.portionsStarted);
  assert.equal(Number(after.usage.find((u: any) => u.ingredientId === k.beef).consumed).toFixed(3), beefBefore.toFixed(3));
});

test('the owner sets one target time; late tickets and ticket time are counted against it', async () => {
  // The tickets below are up to 14 minutes old. The day started long before, whatever the time is when this runs.
  await biz.sql(`UPDATE locations SET service_day_cutoff = ((now() AT TIME ZONE timezone) + interval '12 hours')::time(0) WHERE id = $1`, [biz.ownerScope.locationId]);
  const review = async () => ((await view(biz.ownerScope, (tx) => dailyReview(tx, biz.ownerScope))) as any).kitchen;
  const expediter = await biz.staff('Eli Expediter', 'expediter', ['kitchen.handoff', 'kitchen.view'], null);
  const start = await review();
  assert.equal(start.targetTicketMinutes, 10);

  // One ticket handed off 4 minutes after reaching the kitchen, one after 14, one still open at 12.
  const finish = async (minutesAgo: number, handOff: boolean) => {
    const t = await ticket();
    for (const task of [t.grill[0]!, t.assembly[0]!]) {
      const as = task.station === 'Grill' ? grillCook : assemblyCook;
      await biz.act('kitchen.startTask', task.taskId, { as });
      await biz.act('kitchen.readyTask', task.taskId, { as });
    }
    const run = await biz.run(t.orderId);
    await biz.sql(`UPDATE fulfillment_runs SET opened_at = now() - make_interval(mins => $2) WHERE id = $1`, [run.runId, minutesAgo]);
    if (handOff) await biz.cmd('kitchen.handoff', { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion }, { as: expediter });
  };
  await finish(4, true);
  await finish(14, true);
  await finish(12, false);
  const after = await review();
  assert.equal(after.lateTickets - start.lateTickets, 2, 'the 14-minute handoff and the open 12-minute ticket are late; the 4-minute one is not');
  assert.equal(after.handoffs - start.handoffs, 2);
  assert.equal(start.averageTicketSeconds, null, 'nothing was handed off before this test');
  assert.ok(Math.abs(after.averageTicketSeconds - 9 * 60) <= 2, `ticket time averages 4 and 14 minutes: ${after.averageTicketSeconds} s`);

  // A stricter target makes the 4-minute ticket late too; nothing else about the day changes.
  await biz.cmd('config.updateLocation', { targetTicketMinutes: 3 });
  const strict = await review();
  assert.equal(strict.targetTicketMinutes, 3);
  assert.equal(strict.lateTickets - start.lateTickets, 3);
  const invalid = await biz.fail('config.updateLocation', { targetTicketMinutes: 0 });
  assert.equal(invalid.status, 400, 'zero minutes is not a target');
  const manager = await biz.staff('Kit Kitchen', 'kitchen', ['kitchen.work'], [k.grill]);
  assert.equal((await biz.fail('config.updateLocation', { targetTicketMinutes: 20 }, { as: manager })).status, 403, 'a cook cannot change the target');
});
