// Acceptance A: one order, two burgers, two stations, one replacement — exact stock at every checkpoint.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { type Biz, burgerKitchen, createWorld, type OrderDraft, type World } from '../helpers/world.ts';

let world: World;
let biz: Biz;
let k: Awaited<ReturnType<typeof burgerKitchen>>;
let order: OrderDraft;
let orderId: string;

const check = async (label: string, beef: [string, string, string], buns: [string, string, string]) => {
  assert.deepEqual(await biz.stock(k.beef), beef, `${label}: beef on-hand/reserved/available`);
  assert.deepEqual(await biz.stock(k.buns), buns, `${label}: buns on-hand/reserved/available`);
};

before(async () => {
  world = await createWorld();
  biz = await world.business();
  k = await burgerKitchen(biz);
});
after(async () => {
  await world.close();
});

test('held order creates no kitchen work and reserves nothing', async () => {
  order = biz.order('A-101', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '2', releasedQuantity: '0' }]);
  const r = await biz.deliver(order);
  assert.equal(r.status, 'APPLIED');
  orderId = r.orderId;
  assert.equal((await biz.tasks(orderId)).length, 0);
  const [o] = await biz.sql('SELECT kitchen_state FROM commercial_orders WHERE id = $1', [orderId]);
  assert.equal(o.kitchen_state, 'held');
  await check('Held', ['5.000', '0.000', '5.000'], ['10.000', '0.000', '10.000']);
});

test('releasing both burgers reserves the frozen recipe for each portion', async () => {
  order.lines[0]!.releasedQuantity = '2';
  order.lines[0]!.hold = 'none';
  await biz.deliver(order);
  const tasks = await biz.tasks(orderId);
  assert.equal(tasks.length, 4, 'two portions × two stations');
  await check('Both released', ['5.000', '0.300', '4.700'], ['10.000', '2.000', '8.000']);
});

test('first start consumes one portion exactly once; duplicates and the second station change nothing', async () => {
  const grillCook = await biz.staff('Gia Grill', 'kitchen', ['kitchen.work'], [k.grill]);
  const assemblyCook = await biz.staff('Asa Assembly', 'kitchen', ['kitchen.work'], [k.assembly]);
  let tasks = await biz.tasks(orderId);
  const grill1 = tasks.find((t) => t.portionNo === 1 && t.station === 'Grill')!;
  const assembly1 = tasks.find((t) => t.portionNo === 1 && t.station === 'Assembly')!;

  const first = await biz.act('kitchen.startTask', grill1.taskId, { as: grillCook, commandId: 'cmd-grill-start-0001' });
  assert.equal(first.result.inventoryEffectRecorded, true);
  await check('First started', ['4.850', '0.150', '4.700'], ['9.000', '1.000', '8.000']);

  // Lost response: the same command ID with the same content returns the original outcome.
  const replay = await biz.cmd(
    'kitchen.startTask',
    { taskId: grill1.taskId, expectedOrderVersion: grill1.orderVersion, expectedRunVersion: grill1.runVersion, expectedAttemptVersion: grill1.attemptVersion },
    { as: grillCook, commandId: 'cmd-grill-start-0001' },
  );
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.result, first.result);
  // A second tap with a new command ID is rejected with the current state.
  const dup = await biz.fail(
    'kitchen.startTask',
    { taskId: grill1.taskId, expectedOrderVersion: grill1.orderVersion, expectedRunVersion: grill1.runVersion, expectedAttemptVersion: grill1.attemptVersion },
    { as: grillCook },
  );
  assert.equal(dup.status, 409);
  await check('Duplicate start', ['4.850', '0.150', '4.700'], ['9.000', '1.000', '8.000']);

  // The same command ID with different content is rejected and changes nothing.
  const reuse = await biz.fail(
    'kitchen.startTask',
    { taskId: assembly1.taskId, expectedOrderVersion: 1, expectedRunVersion: 1, expectedAttemptVersion: 1 },
    { as: grillCook, commandId: 'cmd-grill-start-0001' },
  );
  assert.equal(reuse.code, 'IDEMPOTENCY_KEY_REUSED');

  // A cook cannot act on another station's task.
  const cross = await biz.fail('kitchen.startTask', { taskId: assembly1.taskId, expectedOrderVersion: 1, expectedRunVersion: 1, expectedAttemptVersion: 1 }, { as: grillCook });
  assert.equal(cross.code, 'STATION_NOT_ASSIGNED');

  // Assembly starts the same burger: the task starts, stock does not move again.
  const second = await biz.act('kitchen.startTask', assembly1.taskId, { as: assemblyCook });
  assert.equal(second.result.inventoryEffectRecorded, false);
  await check('Assembly starts same burger', ['4.850', '0.150', '4.700'], ['9.000', '1.000', '8.000']);

  tasks = await biz.tasks(orderId);
  const grill2 = tasks.find((t) => t.portionNo === 2 && t.station === 'Grill')!;
  await biz.act('kitchen.startTask', grill2.taskId, { as: grillCook });
  await check('Second started', ['4.700', '0.000', '4.700'], ['8.000', '0.000', '8.000']);
});

test('handoff is blocked while a required station task is missing, with a concrete reason', async () => {
  let tasks = await biz.tasks(orderId);
  for (const t of tasks.filter((x) => x.station === 'Grill')) await biz.act('kitchen.readyTask', t.taskId);
  tasks = await biz.tasks(orderId);
  const a1 = tasks.find((t) => t.portionNo === 1 && t.station === 'Assembly')!;
  await biz.act('kitchen.readyTask', a1.taskId);
  const run = await biz.run(orderId);
  assert.equal(run.state, 'active');
  const blocked = await biz.fail('kitchen.handoff', { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion });
  assert.equal(blocked.code, 'HANDOFF_BLOCKED');
  assert.deepEqual(blocked.extra.reasons, ['Waiting for Assembly · 1 Burger']);
  const [h] = await biz.sql('SELECT count(*)::int AS n FROM handoffs WHERE order_id = $1', [orderId]);
  assert.equal(h.n, 0);
});

test('two concurrent handoffs produce exactly one', async () => {
  const tasks = await biz.tasks(orderId);
  const a2 = tasks.find((t) => t.portionNo === 2 && t.station === 'Assembly')!;
  await biz.act('kitchen.startTask', a2.taskId);
  await biz.act('kitchen.readyTask', a2.taskId);
  const run = await biz.run(orderId);
  assert.equal(run.state, 'ready');
  const payload = { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion };
  const results = await Promise.allSettled([biz.cmd('kitchen.handoff', payload), biz.cmd('kitchen.handoff', payload)]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one handoff commits');
  const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
  assert.equal(rejected.reason.status, 409);
  const [h] = await biz.sql('SELECT count(*)::int AS n FROM handoffs WHERE order_id = $1', [orderId]);
  assert.equal(h.n, 1);
  await check('Handed off once', ['4.700', '0.000', '4.700'], ['8.000', '0.000', '8.000']);
});

test('replaying the same POS delivery changes nothing', async () => {
  const before = await biz.sql('SELECT last_sequence FROM location_runtime WHERE location_id = $1', [biz.locationId]);
  const r = await biz.deliver(order, { bump: false });
  assert.equal(r.status, 'DUPLICATE');
  const afterSeq = await biz.sql('SELECT last_sequence FROM location_runtime WHERE location_id = $1', [biz.locationId]);
  assert.deepEqual(afterSeq, before);
  await check('Replayed delivery', ['4.700', '0.000', '4.700'], ['8.000', '0.000', '8.000']);
});

test('an authorized post-handoff replacement opens a new numbered run and reserves one portion', async () => {
  const run = await biz.run(orderId);
  const [line] = await biz.sql('SELECT id FROM order_lines WHERE order_id = $1', [orderId]);
  // A cook without the permission cannot open a replacement.
  const cook = await biz.staff('Cy Cook', 'kitchen', ['kitchen.work']);
  const denied = await biz.fail(
    'kitchen.openReplacementRun',
    { orderId, items: [{ orderLineId: line.id, quantity: '1' }], reason: 'Dropped at the pass', expectedOrderVersion: run.orderVersion },
    { as: cook },
  );
  assert.equal(denied.code, 'PERMISSION_DENIED');
  const r = await biz.cmd('kitchen.openReplacementRun', {
    orderId,
    items: [{ orderLineId: line.id, quantity: '1' }],
    reason: 'Dropped at the pass',
    expectedOrderVersion: run.orderVersion,
  });
  assert.equal(r.result.generation, 2);
  await check('Replacement released', ['4.700', '0.150', '4.550'], ['8.000', '1.000', '7.000']);
});

test('replacement is cooked and handed off; the original handoff stays visible', async () => {
  let tasks = (await biz.tasks(orderId)).filter((t) => t.generation === 2);
  assert.equal(tasks.length, 2);
  for (const t of tasks) await biz.act('kitchen.startTask', t.taskId);
  for (const t of tasks) await biz.act('kitchen.readyTask', t.taskId);
  const run = await biz.run(orderId);
  assert.equal(run.generation, 2);
  assert.equal(run.state, 'ready');
  await biz.cmd('kitchen.handoff', { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion });
  await check('Replacement handed off', ['4.550', '0.000', '4.550'], ['7.000', '0.000', '7.000']);
  tasks = await biz.tasks(orderId);

  const [orders] = await biz.sql('SELECT count(*)::int AS n FROM commercial_orders WHERE location_id = $1', [biz.locationId]);
  const runs = await biz.sql('SELECT generation, kind, state FROM fulfillment_runs WHERE order_id = $1 ORDER BY generation', [orderId]);
  const [handoffs] = await biz.sql('SELECT count(*)::int AS n FROM handoffs WHERE order_id = $1', [orderId]);
  const [consumed] = await biz.sql(`SELECT count(*)::int AS n FROM preparation_attempts WHERE order_id = $1 AND consumed`, [orderId]);
  assert.equal(orders.n, 1, 'one commercial sale');
  assert.deepEqual(runs, [
    { generation: 1, kind: 'original', state: 'handed_off' },
    { generation: 2, kind: 'replacement', state: 'handed_off' },
  ]);
  assert.equal(handoffs.n, 2);
  assert.equal(consumed.n, 3, 'three portions consumed');

  // Traceable journal: opening + three consumptions per ingredient, each linked to order, attempt and actor.
  const journal = await biz.sql(
    `SELECT i.name, m.kind, m.signed_qty, m.on_hand_after, m.attempt_id IS NOT NULL AS has_attempt, m.order_id IS NOT NULL AS has_order, m.actor_user_id IS NOT NULL AS has_actor
     FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id WHERE m.location_id = $1 ORDER BY m.location_sequence`,
    [biz.locationId],
  );
  const beef = journal.filter((j) => j.name === 'Ground beef');
  assert.deepEqual(
    beef.map((j) => [j.kind, j.signed_qty, j.on_hand_after]),
    [
      ['opening', '5.000000', '5.000000'],
      ['consumption', '-0.150000', '4.850000'],
      ['consumption', '-0.150000', '4.700000'],
      ['consumption', '-0.150000', '4.550000'],
    ],
  );
  assert.ok(journal.filter((j) => j.kind === 'consumption').every((j) => j.has_attempt && j.has_order && j.has_actor));
  const [sum] = await biz.sql(`SELECT sum(signed_qty)::text AS s FROM stock_movements WHERE ingredient_id = $1`, [k.buns]);
  assert.equal(sum.s, '7.000000');
  // Sequences are gap-free per location across events and movements.
  const [gap] = await biz.sql(
    `SELECT (SELECT last_sequence FROM location_runtime WHERE location_id = $1) AS last,
            (SELECT count(*)::int FROM (SELECT sequence FROM location_events WHERE location_id = $1 UNION ALL SELECT location_sequence FROM stock_movements WHERE location_id = $1) x) AS n`,
    [biz.locationId],
  );
  assert.equal(gap.last, gap.n);
});
