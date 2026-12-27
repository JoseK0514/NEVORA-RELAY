// Orders that change, run late or are counted at an awkward moment. Each of these once went wrong.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { board } from '../../src/app/queries/board.ts';
import { ordersList } from '../../src/app/queries/management.ts';
import { withTx } from '../../src/db/pool.ts';
import type { Scope } from '../../src/domain/permissions.ts';
import { type Biz, burgerKitchen, createWorld, type OrderDraft, type World } from '../helpers/world.ts';

let world: World;
before(async () => {
  world = await createWorld();
});
after(async () => {
  await world.close();
});

type Kitchen = Awaited<ReturnType<typeof burgerKitchen>>;
interface Setup {
  biz: Biz;
  k: Kitchen;
  order: OrderDraft;
  orderId: string;
}
async function burgers(label: string, quantity: string, released = quantity): Promise<Setup> {
  const biz = await world.business(label);
  const k = await burgerKitchen(biz);
  const order = biz.order('H-1', [{ externalItemId: 'item_burger', name: 'Burger', quantity, releasedQuantity: released }]);
  return { biz, k, order, orderId: (await biz.deliver(order)).orderId };
}
async function finishAll(s: { biz: Biz; orderId: string }): Promise<void> {
  for (const t of await s.biz.tasks(s.orderId)) if (t.taskState === 'queued') await s.biz.act('kitchen.startTask', t.taskId);
  for (const t of await s.biz.tasks(s.orderId)) if (t.taskState === 'preparing') await s.biz.act('kitchen.readyTask', t.taskId);
}
async function handoff(s: { biz: Biz; orderId: string }) {
  const run = await s.biz.run(s.orderId);
  return s.biz.cmd('kitchen.handoff', { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion });
}
const version = async (s: { biz: Biz; orderId: string }) => (await s.biz.sql('SELECT version FROM commercial_orders WHERE id = $1', [s.orderId]))[0].version as number;
const read = <T>(biz: Biz, fn: (tx: any) => Promise<T>, scope: Scope = biz.ownerScope) =>
  withTx(world.app, { businessId: scope.businessId, locationId: scope.locationId }, fn, { readOnly: true, snapshot: true });
const attemptOf = async (biz: Biz, id: string) =>
  (
    await biz.sql(
      'SELECT a.version AS av, r.version AS rv, o.version AS ov FROM preparation_attempts a JOIN fulfillment_runs r ON r.id=a.run_id JOIN commercial_orders o ON o.id=a.order_id WHERE a.id=$1',
      [id],
    )
  )[0];
const mistake = async (biz: Biz, id: string) => {
  const v = await attemptOf(biz, id);
  return biz.cmd('kitchen.reportMistake', { attemptId: id, kind: 'dropped', expectedOrderVersion: v.ov, expectedRunVersion: v.rv, expectedAttemptVersion: v.av });
};

async function openReplacement(s: Setup, quantity: string) {
  const [line] = await s.biz.sql('SELECT id FROM order_lines WHERE order_id=$1 ORDER BY external_line_id LIMIT 1', [s.orderId]);
  return s.biz.cmd('kitchen.openReplacementRun', {
    orderId: s.orderId,
    items: [{ orderLineId: line.id, quantity }],
    reason: 'Guest sent it back',
    expectedOrderVersion: await version(s),
  });
}

async function withSoup(label: string): Promise<Setup> {
  const s = await burgers(label, '1');
  await s.biz.menuItem('item_soup', 'Soup');
  s.order.lines.push(s.biz.line('ln_2', 'item_soup', '1', '1', { name: 'Soup' }));
  await s.biz.deliver(s.order);
  return s;
}
const ticket = async (s: Setup): Promise<any> => ((await read(s.biz, (tx) => board(tx, s.biz.ownerScope))).orders as any[]).find((o) => o.id === s.orderId);
const problems = (s: Setup, type: string) => s.biz.sql('SELECT id, status FROM operational_exceptions WHERE order_id=$1 AND type=$2', [s.orderId, type]);

test('a POS change while a replacement is open does not cook the whole order again (2 burgers + 1 replacement = 3)', async () => {
  const s = await burgers('H1', '2');
  await finishAll(s);
  await handoff(s);
  await openReplacement(s, '1');
  await s.biz.menuItem('item_soda', 'Soda');
  s.order.lines.push(s.biz.line('ln_2', 'item_soda', '1', '1', { name: 'Soda' }));
  await s.biz.deliver(s.order);
  const portions = new Set((await s.biz.tasks(s.orderId)).filter((t) => t.generation === 2 && t.item === 'Burger').map((t) => t.attemptId));
  assert.equal(portions.size, 1, `the replacement run holds ${portions.size} burgers`);
  await finishAll(s);
  assert.deepEqual(await s.biz.stock(s.k.buns), ['7.000', '0.000', '7.000']);
});

test('reprocessing an order while a replacement is open does not cook the whole order again', async () => {
  const s = await burgers('H1b', '2');
  await finishAll(s);
  await handoff(s);
  await openReplacement(s, '1');
  await s.biz.cmd('orders.reprocess', { orderId: s.orderId });
  const portions = new Set((await s.biz.tasks(s.orderId)).filter((t) => t.generation === 2).map((t) => t.attemptId));
  assert.equal(portions.size, 1, `the replacement run holds ${portions.size} burgers`);
});

test('stock counted between a mistaken Start and its Undo is not given back twice', async () => {
  const s = await burgers('H2', '1');
  const [t] = await s.biz.tasks(s.orderId);
  await s.biz.act('kitchen.startTask', t!.taskId); // tapped by mistake: nothing left the shelf
  await s.biz.cmd('inventory.countNow', { ingredientId: s.k.beef, observedQuantity: '5', unit: 'kg' });
  await s.biz.act('kitchen.undoStart', t!.taskId);
  assert.equal((await s.biz.stock(s.k.beef))[0], '5.000');
});

test('a three-step count opened between Start and Undo does not give the stock back twice', async () => {
  const s = await burgers('H2b', '1');
  const [t] = await s.biz.tasks(s.orderId);
  await s.biz.act('kitchen.startTask', t!.taskId);
  const c = await s.biz.cmd('inventory.openCount', { ingredientId: s.k.beef });
  await s.biz.act('kitchen.undoStart', t!.taskId);
  await s.biz.cmd('inventory.recordCount', { countId: c.result.countId, observedQuantity: '5', unit: 'kg', timing: 'confirmed' });
  const f = await s.biz.cmd('inventory.finalizeCount', { countId: c.result.countId });
  if (f.result.status === 'finalized') assert.equal((await s.biz.stock(s.k.beef))[0], '5.000');
});

test('a portion the POS removed can still be stopped after a cook reports it dropped', async () => {
  const s = await burgers('H3', '2');
  for (const t of await s.biz.tasks(s.orderId)) if (t.station === 'Grill') await s.biz.act('kitchen.startTask', t.taskId);
  s.order.lines[0]!.quantity = '1';
  s.order.lines[0]!.releasedQuantity = '1';
  await s.biz.deliver(s.order);
  const [c] = await s.biz.sql(`SELECT id, attempt_id FROM order_changes WHERE order_id=$1 AND status='open'`, [s.orderId]);
  await mistake(s.biz, c.attempt_id);
  await s.biz.cmd('kitchen.resolveChange', { changeId: c.id, decision: 'cancel', disposition: 'waste', reason: 'Guest wanted one', expectedOrderVersion: await version(s) });
  const left = new Set((await s.biz.tasks(s.orderId)).map((t) => t.attemptId));
  assert.equal(left.size, 1);
});

test('a changed portion that a cook dropped is made again with the change, and nothing is left to decide', async () => {
  const s = await burgers('H3b', '1');
  await s.biz.act('kitchen.startTask', (await s.biz.tasks(s.orderId))[0]!.taskId);
  s.order.lines[0]!.note = 'no onion';
  await s.biz.deliver(s.order);
  const [c] = await s.biz.sql(`SELECT id, attempt_id FROM order_changes WHERE order_id=$1 AND status='open'`, [s.orderId]);
  const r = await mistake(s.biz, c.attempt_id);
  const [made] = await s.biz.sql(`SELECT snapshot->>'note' AS note FROM preparation_attempts WHERE id=$1`, [r.result.attemptId]);
  assert.equal(made.note, 'no onion');
  assert.equal((await s.biz.sql(`SELECT status FROM order_changes WHERE id=$1`, [c.id]))[0].status, 'superseded');
  await finishAll(s);
  await handoff(s);
});

test('replacing a weighed portion after the POS changed its weight cooks the new weight', async () => {
  const biz = await world.business('H4');
  const k = await burgerKitchen(biz);
  const brisket = (await biz.cmd('inventory.createIngredient', { name: 'Brisket', baseUnit: 'kg', openingQuantity: '10' })).result.ingredientId as string;
  const recipe = (await biz.cmd('config.publishRecipe', { name: 'Brisket', components: [{ ingredientId: brisket, quantity: '1', unit: 'kg' }] })).result.recipeId;
  const item = await biz.menuItem('item_brisket', 'Brisket', { quantityKind: 'weighed' });
  await biz.cmd('config.mapMenuItem', { menuItemId: item, recipeId: recipe, stationIds: [k.grill] });
  const order = biz.order('W-1', [{ externalItemId: 'item_brisket', name: 'Brisket', quantity: '0.5' }]);
  const { orderId } = await biz.deliver(order);
  await biz.act('kitchen.startTask', (await biz.tasks(orderId))[0]!.taskId);
  order.lines[0]!.quantity = '0.8';
  order.lines[0]!.releasedQuantity = '0.8';
  await biz.deliver(order);
  const [c] = await biz.sql(`SELECT id, kind FROM order_changes WHERE order_id=$1 AND status='open'`, [orderId]);
  await biz.cmd('kitchen.resolveChange', {
    changeId: c.id,
    decision: 'replace',
    disposition: 'waste',
    reason: 'Guest changed it',
    expectedOrderVersion: await version({ biz, orderId }),
  });
  assert.deepEqual(await biz.stock(brisket), ['9.500', '0.800', '8.700']);
});

test('the board shows a new ticket when 150 older ones were handed off in the last four hours', async () => {
  const biz = await world.business('H5');
  await burgerKitchen(biz);
  await biz.sql(
    `INSERT INTO commercial_orders (business_id, location_id, connection_id, external_order_id, display_reference, service_type, placed_at, service_day, kitchen_state, first_released_at)
     SELECT $1, $2, $3, 'old_' || n, 'O-' || n, 'dine_in', now() - interval '3 hours', current_date, 'handed_off', now() - interval '3 hours' FROM generate_series(1, 150) n`,
    [biz.businessId, biz.locationId, biz.connectionId],
  );
  const order = biz.order('NEW', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  await biz.deliver(order);
  await biz.sql(`UPDATE commercial_orders SET placed_at = now() WHERE display_reference='NEW'`);
  const b = await read(biz, (tx) => board(tx, biz.ownerScope));
  assert.ok(
    (b.orders as any[]).some((o) => o.displayReference === 'NEW'),
    'the new ticket is on the board',
  );
});

test('an order with a released item that no station was told about is not handed off, and trying again sends it', async () => {
  const s = await withSoup('H6');
  await finishAll(s);
  const o = await ticket(s);
  assert.equal(o.readiness, 'blocked');
  assert.deepEqual(o.blockedReasons, ['Soup is not routed to a station']);
  const run = await s.biz.run(s.orderId);
  const refused = await s.biz.fail('kitchen.handoff', { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion });
  assert.equal(refused.code, 'HANDOFF_BLOCKED');
  const [m] = await s.biz.sql(`SELECT id FROM menu_items WHERE external_item_id='item_soup' AND location_id=$1`, [s.biz.locationId]);
  await s.biz.cmd('config.mapMenuItem', { menuItemId: m.id, stationIds: [s.k.grill] });
  await s.biz.cmd('orders.reprocess', { orderId: s.orderId });
  assert.equal((await s.biz.tasks(s.orderId)).filter((t) => t.item === 'Soup').length, 1);
  assert.equal((await problems(s, 'UNROUTED_ITEM')).filter((e) => e.status === 'open').length, 0);
  await finishAll(s);
  await handoff(s);
});

test('an item someone settles without the kitchen no longer holds the ticket, also after another change', async () => {
  const s = await withSoup('H6b');
  await finishAll(s);
  const [problem] = await problems(s, 'UNROUTED_ITEM');
  await s.biz.cmd('exceptions.resolve', { exceptionId: problem!.id, resolution: 'accepted', note: 'Served from the counter' });
  assert.equal((await ticket(s)).readiness, 'ready');
  s.order.lines[1]!.note = 'extra bread';
  await s.biz.deliver(s.order);
  assert.equal((await ticket(s)).readiness, 'ready');
  await handoff(s);
});

test('an item the kitchen still waits for can’t be closed as fixed; choosing its station closes it', async () => {
  const s = await withSoup('H6c');
  await finishAll(s);
  const [problem] = await problems(s, 'UNROUTED_ITEM');
  const fixed = { exceptionId: problem!.id, resolution: 'fixed', note: 'Looked at it' };
  assert.equal((await s.biz.fail('exceptions.resolve', fixed)).code, 'ITEM_STILL_BLOCKED');
  assert.equal((await problems(s, 'UNROUTED_ITEM'))[0]!.status, 'open', 'the alert stays while the ticket is stuck');
  assert.equal((await ticket(s)).readiness, 'blocked');
  await s.biz.cmd('exceptions.routeItem', { exceptionId: problem!.id, stationIds: [s.k.grill] });
  const [after] = await s.biz.sql('SELECT status, resolution FROM operational_exceptions WHERE id = $1', [problem!.id]);
  assert.deepEqual([after.status, after.resolution], ['resolved', 'fixed']);
  assert.equal((await s.biz.tasks(s.orderId)).filter((t) => t.item === 'Soup').length, 1);
  await finishAll(s);
  await handoff(s);
});

test('an alert left open for an item that no longer waits can be closed as fixed', async () => {
  const s = await withSoup('H6d');
  const [problem] = await problems(s, 'UNROUTED_ITEM');
  await s.biz.sql('UPDATE order_lines SET blocked_reason = NULL WHERE order_id = $1', [s.orderId]);
  await s.biz.cmd('exceptions.resolve', { exceptionId: problem!.id, resolution: 'fixed', note: 'Its station was chosen' });
  assert.equal((await problems(s, 'UNROUTED_ITEM'))[0]!.status, 'resolved');
});

for (const resolution of ['accepted', 'dismissed'])
  test(`an unrouted item closed as ${resolution} frees the ticket and never reaches the kitchen`, async () => {
    const s = await withSoup(`H6-${resolution}`);
    await finishAll(s);
    const [problem] = await problems(s, 'UNROUTED_ITEM');
    await s.biz.cmd('exceptions.resolve', { exceptionId: problem!.id, resolution, note: 'Served from the counter' });
    assert.equal((await problems(s, 'UNROUTED_ITEM'))[0]!.status, 'resolved');
    assert.equal((await ticket(s)).readiness, 'ready');
    assert.equal((await s.biz.tasks(s.orderId)).filter((t) => t.item === 'Soup').length, 0);
    await handoff(s);
  });

test('a second course released after the first was handed off reaches the kitchen', async () => {
  const s = await burgers('H7', '2', '1');
  await finishAll(s);
  await handoff(s);
  s.order.lines[0]!.releasedQuantity = '2';
  await s.biz.deliver(s.order);
  const open = (await s.biz.tasks(s.orderId)).filter((t) => t.taskState === 'queued');
  const ch = await s.biz.sql(`SELECT kind, summary FROM order_changes WHERE order_id=$1`, [s.orderId]);
  assert.ok(open.length > 0, JSON.stringify(ch));
});

test('a remake answers with the order version that is now current', async () => {
  const s = await burgers('H8', '1');
  const [t] = await s.biz.tasks(s.orderId);
  await s.biz.act('kitchen.startTask', t!.taskId);
  const r = await mistake(s.biz, t!.attemptId);
  assert.equal(r.result.orderVersion, await version(s));
});

test('reversing a delivery entered before a count does not undo the count', async () => {
  const s = await burgers('H12', '1');
  const r = await s.biz.cmd('inventory.receive', { ingredientId: s.k.beef, quantity: '10', unit: 'kg' }); // entered by mistake
  await s.biz.cmd('inventory.countNow', { ingredientId: s.k.beef, observedQuantity: '5', unit: 'kg' }); // the shelf really holds 5
  const e = await s.biz.fail('inventory.correctMovement', { movementId: r.result.movementId, reason: 'Entered twice' }).catch((x) => x);
  assert.equal((await s.biz.stock(s.k.beef))[0], '5.000', String(e.message));
});

test('keeping an extra portion is remembered when that portion is remade', async () => {
  const s = await burgers('H13', '2');
  for (const t of await s.biz.tasks(s.orderId)) if (t.station === 'Grill') await s.biz.act('kitchen.startTask', t.taskId);
  s.order.lines[0]!.quantity = '1';
  s.order.lines[0]!.releasedQuantity = '1';
  await s.biz.deliver(s.order);
  const [c] = await s.biz.sql(`SELECT id, attempt_id FROM order_changes WHERE order_id=$1 AND status='open'`, [s.orderId]);
  await s.biz.cmd('kitchen.resolveChange', { changeId: c.id, decision: 'retain', reason: 'Guest keeps both', expectedOrderVersion: await version(s) });
  await mistake(s.biz, c.attempt_id);
  // An unrelated change on the order.
  await s.biz.menuItem('item_soda', 'Soda');
  s.order.lines.push(s.biz.line('ln_2', 'item_soda', '1', '1', { name: 'Soda' }));
  await s.biz.deliver(s.order);
  const left = new Set((await s.biz.tasks(s.orderId)).filter((t) => t.item === 'Burger').map((t) => t.attemptId));
  assert.equal(left.size, 2);
});

test('a replacement of a 0.250 kg brisket (sent as "1", as both clients do) reserves 0.250 kg, not 1 kg', async () => {
  const biz = await world.business('H14');
  const k = await burgerKitchen(biz);
  const brisket = (await biz.cmd('inventory.createIngredient', { name: 'Brisket', baseUnit: 'kg', openingQuantity: '10' })).result.ingredientId as string;
  const recipe = (await biz.cmd('config.publishRecipe', { name: 'Brisket', components: [{ ingredientId: brisket, quantity: '1', unit: 'kg' }] })).result.recipeId;
  const item = await biz.menuItem('item_brisket', 'Brisket', { quantityKind: 'weighed' });
  await biz.cmd('config.mapMenuItem', { menuItemId: item, recipeId: recipe, stationIds: [k.grill] });
  const { orderId } = await biz.deliver(biz.order('W-2', [{ externalItemId: 'item_brisket', name: 'Brisket', quantity: '0.25' }]));
  const s: Setup = { biz, k, order: null as unknown as OrderDraft, orderId };
  await finishAll(s);
  await handoff(s);
  await openReplacement(s, '1');
  assert.deepEqual(await biz.stock(brisket), ['9.750', '0.250', '9.500']);
});

test('"0150" is what the clients send for "0,150"; it must not be taken as 150', async () => {
  const biz = await world.business('H16');
  const id = (await biz.cmd('inventory.createIngredient', { name: 'Salt', baseUnit: 'kg', openingQuantity: '1' })).result.ingredientId as string;
  await assert.rejects(biz.cmd('inventory.receive', { ingredientId: id, quantity: '0150', unit: 'kg' }), 'the server took "0150" and booked 150 kg');
});

test('later items cooked after the first handoff take additions, and the food already served is not cooked again', async () => {
  const s = await burgers('L1', '2', '1');
  await finishAll(s);
  await handoff(s);
  s.order.lines[0]!.releasedQuantity = '2';
  await s.biz.deliver(s.order);
  assert.equal((await problems(s, 'LATE_CHANGE_AFTER_HANDOFF')).length, 0, 'a release is not a surprise');
  const soda = await s.biz.menuItem('item_soda', 'Soda');
  await s.biz.cmd('config.mapMenuItem', { menuItemId: soda, stationIds: [s.k.grill] });
  s.order.lines.push(s.biz.line('ln_2', 'item_soda', '1', '1', { name: 'Soda' }));
  await s.biz.deliver(s.order);
  const second = (await s.biz.tasks(s.orderId)).filter((t) => t.generation === 2);
  assert.equal(new Set(second.filter((t) => t.item === 'Burger').map((t) => t.attemptId)).size, 1);
  assert.equal(new Set(second.filter((t) => t.item === 'Soda').map((t) => t.attemptId)).size, 1);
  await finishAll(s);
  await handoff(s);
  assert.deepEqual(await s.biz.stock(s.k.buns), ['8.000', '0.000', '8.000']);
});

test('the order list counts replacements apart from items that came later', async () => {
  const s = await burgers('L6', '2', '1');
  await finishAll(s);
  await handoff(s);
  s.order.lines[0]!.releasedQuantity = '2';
  await s.biz.deliver(s.order);
  const counts = async () => {
    const list: any = await read(s.biz, (tx) => ordersList(tx, s.biz.ownerScope, {}));
    const row = list.orders.find((o: any) => o.id === s.orderId);
    return [row.runs, row.replacements];
  };
  assert.deepEqual(await counts(), [2, 0]);
  await finishAll(s);
  await handoff(s);
  await openReplacement(s, '1');
  assert.deepEqual(await counts(), [3, 1]);
});

test('a course released while a replacement is being cooked joins it, and both are used once', async () => {
  const s = await burgers('L2', '2', '1');
  await finishAll(s);
  await handoff(s);
  await openReplacement(s, '1');
  s.order.lines[0]!.releasedQuantity = '2';
  await s.biz.deliver(s.order);
  await s.biz.cmd('orders.reprocess', { orderId: s.orderId });
  assert.equal(new Set((await s.biz.tasks(s.orderId)).filter((t) => t.generation === 2).map((t) => t.attemptId)).size, 2);
  await finishAll(s);
  await handoff(s);
  await s.biz.cmd('orders.reprocess', { orderId: s.orderId });
  assert.deepEqual(await s.biz.stock(s.k.buns), ['7.000', '0.000', '7.000']);
});

test('taking an item off the order while its replacement is open asks a person and cancels nothing by itself', async () => {
  const s = await burgers('L3', '2');
  await finishAll(s);
  await handoff(s);
  await openReplacement(s, '1');
  s.order.lines[0]!.quantity = '1';
  s.order.lines[0]!.releasedQuantity = '1';
  await s.biz.deliver(s.order);
  const changes = await s.biz.sql(`SELECT id, kind FROM order_changes WHERE order_id=$1 AND status='open'`, [s.orderId]);
  assert.deepEqual(
    changes.map((c) => c.kind),
    ['late_change_after_handoff'],
  );
  await finishAll(s);
  await s.biz.cmd('kitchen.resolveChange', { changeId: changes[0]!.id, decision: 'dismiss', reason: 'Guest knows', expectedOrderVersion: await version(s) });
  assert.equal((await ticket(s)).readiness, 'ready');
  await handoff(s);
});

test('an item added after handoff asks a person once, and trying the order again does not cook it', async () => {
  const s = await burgers('L4', '1');
  await finishAll(s);
  await handoff(s);
  const soda = await s.biz.menuItem('item_soda', 'Soda');
  await s.biz.cmd('config.mapMenuItem', { menuItemId: soda, stationIds: [s.k.grill] });
  s.order.lines.push(s.biz.line('ln_2', 'item_soda', '1', '1', { name: 'Soda' }));
  await s.biz.deliver(s.order);
  await s.biz.cmd('orders.reprocess', { orderId: s.orderId });
  assert.equal((await s.biz.tasks(s.orderId)).filter((t) => t.item === 'Soda').length, 0);
  assert.equal((await problems(s, 'LATE_CHANGE_AFTER_HANDOFF')).length, 1);
});

test('after a count between Start and Undo, the next Start uses the stock once', async () => {
  const s = await burgers('L5', '1');
  const [t] = await s.biz.tasks(s.orderId);
  await s.biz.act('kitchen.startTask', t!.taskId);
  await s.biz.cmd('inventory.countNow', { ingredientId: s.k.beef, observedQuantity: '5', unit: 'kg' });
  await s.biz.act('kitchen.undoStart', t!.taskId);
  assert.deepEqual(await s.biz.stock(s.k.beef), ['5.000', '0.150', '4.850']);
  await s.biz.act('kitchen.startTask', t!.taskId);
  assert.deepEqual(await s.biz.stock(s.k.beef), ['4.850', '0.000', '4.850']);
  const [used] = await s.biz.sql(`SELECT sum(signed_qty)::text AS qty FROM stock_movements WHERE ingredient_id=$1 AND kind='consumption'`, [s.k.beef]);
  assert.equal(used.qty, '-0.150000', 'the day says what was really used');
});

test('a change after Start reaches the cook, and stays on the ticket when the dish is kept as made', async () => {
  const s = await burgers('N1', '1');
  const [grill] = await s.biz.tasks(s.orderId);
  await s.biz.act('kitchen.startTask', grill!.taskId);
  assert.equal((await ticket(s)).portions[0].orderNow, null);
  s.order.lines[0]!.note = 'PEANUT ALLERGY';
  await s.biz.deliver(s.order);
  const asked = { itemName: 'Burger', modifiers: [], note: 'PEANUT ALLERGY' };
  const cook = await s.biz.staff('Cook', 'kitchen', ['kitchen.view', 'kitchen.work'], [grill!.stationId]);
  const seen = ((await read(s.biz, (tx) => board(tx, cook))).orders as any[]).find((o: any) => o.id === s.orderId).portions[0];
  assert.deepEqual([seen.note, seen.hasOpenChange, seen.orderNow], [null, true, asked]);
  const [change] = (await ticket(s)).changes;
  await s.biz.cmd('kitchen.resolveChange', { changeId: change.id, decision: 'retain', reason: 'Already plated', expectedOrderVersion: await version(s) });
  const kept = (await ticket(s)).portions[0];
  assert.deepEqual([kept.note, kept.hasOpenChange, kept.orderNow], [null, false, asked]);
});

test('a dish made again for a change is what the order asks for now', async () => {
  const s = await burgers('N2', '1');
  const [grill] = await s.biz.tasks(s.orderId);
  await s.biz.act('kitchen.startTask', grill!.taskId);
  s.order.lines[0]!.note = 'PEANUT ALLERGY';
  await s.biz.deliver(s.order);
  const [change] = (await ticket(s)).changes;
  await s.biz.cmd('kitchen.resolveChange', { changeId: change.id, decision: 'replace', disposition: 'waste', reason: 'Allergy', expectedOrderVersion: await version(s) });
  const again = (await ticket(s)).portions[0];
  assert.deepEqual([again.note, again.hasOpenChange, again.orderNow], ['PEANUT ALLERGY', false, null]);
});

test('a change after handoff says what changed, and keeps what nobody has decided about yet', async () => {
  const s = await burgers('N3', '2');
  await finishAll(s);
  await handoff(s);
  s.order.lines[0]!.note = 'PEANUT ALLERGY';
  await s.biz.deliver(s.order);
  let [change] = (await ticket(s)).changes;
  const line = change.lines[0];
  assert.deepEqual([change.lines.length, line.itemName, line.change, line.quantity, line.leftKitchen, line.note], [1, 'Burger', 'changed', '2', '2', 'PEANUT ALLERGY']);
  assert.equal((await ticket(s)).portions[0].orderNow.note, 'PEANUT ALLERGY');
  const soda = await s.biz.menuItem('item_soda', 'Soda');
  await s.biz.cmd('config.mapMenuItem', { menuItemId: soda, stationIds: [s.k.grill] });
  s.order.lines.push(s.biz.line('ln_2', 'item_soda', '1', '1', { name: 'Soda' }));
  await s.biz.deliver(s.order);
  [change] = (await ticket(s)).changes;
  assert.deepEqual(
    change.lines.map((l: any) => [l.itemName, l.change, l.note]),
    [
      ['Burger', 'changed', 'PEANUT ALLERGY'],
      ['Soda', 'added', null],
    ],
  );
  s.order.lines[0]!.quantity = '1';
  s.order.lines[0]!.releasedQuantity = '1';
  await s.biz.deliver(s.order);
  [change] = (await ticket(s)).changes;
  const burger = change.lines.find((l: any) => l.itemName === 'Burger');
  assert.deepEqual([burger.change, burger.quantity, burger.leftKitchen, burger.note], ['fewer', '1', '2', 'PEANUT ALLERGY']);
  // Sending the added item is one answer to the change.
  assert.deepEqual(change.allowedDecisions, ['dismiss', 'open_replacement_run']);
  const added = change.lines.find((l: any) => l.itemName === 'Soda');
  await s.biz.cmd('kitchen.openReplacementRun', {
    orderId: s.orderId,
    items: [{ orderLineId: added.orderLineId, quantity: '1' }],
    reason: 'Added by the guest',
    expectedOrderVersion: await version(s),
  });
  const now = await ticket(s);
  assert.deepEqual([now.changes.length, now.portions.map((p: any) => p.itemName)], [0, ['Soda']]);
});

test('a replacement is offered for a late change only when the ticket has no other work', async () => {
  const s = await burgers('N4', '2');
  await finishAll(s);
  await handoff(s);
  await openReplacement(s, '1');
  s.order.lines[0]!.note = 'PEANUT ALLERGY';
  await s.biz.deliver(s.order);
  assert.deepEqual((await ticket(s)).changes.find((c: any) => c.kind === 'late_change_after_handoff')?.allowedDecisions, ['dismiss']);
});
