// Bug hunt reproductions (engine). Every test states the RIGHT behaviour, so a failure is a fault.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { board } from '../src/app/queries/board.ts';
import * as q from '../src/app/queries/management.ts';
import { withTx } from '../src/db/pool.ts';
import type { Scope } from '../src/domain/permissions.ts';
import { type Biz, burgerKitchen, createWorld, type OrderDraft, type World } from '../test/helpers/world.ts';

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
const attemptOf = async (biz: Biz, id: string) => (await biz.sql('SELECT a.version AS av, r.version AS rv, o.version AS ov FROM preparation_attempts a JOIN fulfillment_runs r ON r.id=a.run_id JOIN commercial_orders o ON o.id=a.order_id WHERE a.id=$1', [id]))[0];
const mistake = async (biz: Biz, id: string) => {
  const v = await attemptOf(biz, id);
  return biz.cmd('kitchen.reportMistake', { attemptId: id, kind: 'dropped', expectedOrderVersion: v.ov, expectedRunVersion: v.rv, expectedAttemptVersion: v.av });
};

async function openReplacement(s: Setup, quantity: string) {
  const [line] = await s.biz.sql('SELECT id FROM order_lines WHERE order_id=$1 ORDER BY external_line_id LIMIT 1', [s.orderId]);
  return s.biz.cmd('kitchen.openReplacementRun', { orderId: s.orderId, items: [{ orderLineId: line.id, quantity }], reason: 'Guest sent it back', expectedOrderVersion: await version(s) });
}

test('H1 a POS change while a replacement is open does not cook the whole order again (2 burgers + 1 replacement = 3)', async () => {
  const s = await burgers('H1', '2');
  await finishAll(s);
  await handoff(s);
  await openReplacement(s, '1');
  // The server adds a table note to a second line (or any other item change): burgers unchanged at 2.
  await s.biz.menuItem('item_soda', 'Soda');
  s.order.lines.push(s.biz.line('ln_2', 'item_soda', '1', '1', { name: 'Soda' }));
  await s.biz.deliver(s.order);
  const portions = new Set((await s.biz.tasks(s.orderId)).filter((t) => t.generation === 2 && t.item === 'Burger').map((t) => t.attemptId));
  assert.equal(portions.size, 1, `the replacement run holds ${portions.size} burgers`);
  await finishAll(s);
  assert.deepEqual(await s.biz.stock(s.k.buns), ['7.000', '0.000', '7.000']);
});

test('H1b reprocessing an order while a replacement is open does not cook the whole order again', async () => {
  const s = await burgers('H1b', '2');
  await finishAll(s);
  await handoff(s);
  await openReplacement(s, '1');
  await s.biz.cmd('orders.reprocess', { orderId: s.orderId });
  const portions = new Set((await s.biz.tasks(s.orderId)).filter((t) => t.generation === 2).map((t) => t.attemptId));
  assert.equal(portions.size, 1, `the replacement run holds ${portions.size} burgers`);
});

test('H2 stock counted between a mistaken Start and its Undo is not given back twice', async () => {
  const s = await burgers('H2', '1');
  const [t] = await s.biz.tasks(s.orderId);
  await s.biz.act('kitchen.startTask', t!.taskId); // tapped by mistake: nothing left the shelf
  await s.biz.cmd('inventory.countNow', { ingredientId: s.k.beef, observedQuantity: '5', unit: 'kg' });
  await s.biz.act('kitchen.undoStart', t!.taskId);
  assert.equal((await s.biz.stock(s.k.beef))[0], '5.000');
});

test('H2b a three-step count opened between Start and Undo does not give the stock back twice', async () => {
  const s = await burgers('H2b', '1');
  const [t] = await s.biz.tasks(s.orderId);
  await s.biz.act('kitchen.startTask', t!.taskId);
  const c = await s.biz.cmd('inventory.openCount', { ingredientId: s.k.beef });
  await s.biz.act('kitchen.undoStart', t!.taskId);
  await s.biz.cmd('inventory.recordCount', { countId: c.result.countId, observedQuantity: '5', unit: 'kg', timing: 'confirmed' });
  const f = await s.biz.cmd('inventory.finalizeCount', { countId: c.result.countId });
  if (f.result.status === 'finalized') assert.equal((await s.biz.stock(s.k.beef))[0], '5.000');
});

test('H3 a portion the POS removed can still be stopped after a cook reports it dropped', async () => {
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

test('H3b "replace" on a changed portion works after a cook reported it dropped', async () => {
  const s = await burgers('H3b', '1');
  await s.biz.act('kitchen.startTask', (await s.biz.tasks(s.orderId))[0]!.taskId);
  s.order.lines[0]!.note = 'no onion';
  await s.biz.deliver(s.order);
  const [c] = await s.biz.sql(`SELECT id, attempt_id FROM order_changes WHERE order_id=$1 AND status='open'`, [s.orderId]);
  await mistake(s.biz, c.attempt_id);
  await s.biz.cmd('kitchen.resolveChange', { changeId: c.id, decision: 'replace', disposition: 'waste', reason: 'Guest changed it', expectedOrderVersion: await version(s) });
});

test('H4 replacing a weighed portion after the POS changed its weight cooks the new weight', async () => {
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
  await biz.cmd('kitchen.resolveChange', { changeId: c.id, decision: 'replace', disposition: 'waste', reason: 'Guest changed it', expectedOrderVersion: await version({ biz, orderId }) });
  assert.deepEqual(await biz.stock(brisket), ['9.500', '0.800', '8.700']);
});

test('H5 the board shows a new ticket when 150 older ones were handed off in the last four hours', async () => {
  const biz = await world.business('H5');
  const k = await burgerKitchen(biz);
  await biz.sql(
    `INSERT INTO commercial_orders (business_id, location_id, connection_id, external_order_id, display_reference, service_type, placed_at, service_day, kitchen_state, first_released_at)
     SELECT $1, $2, $3, 'old_' || n, 'O-' || n, 'dine_in', now() - interval '3 hours', current_date, 'handed_off', now() - interval '3 hours' FROM generate_series(1, 150) n`,
    [biz.businessId, biz.locationId, biz.connectionId],
  );
  const order = biz.order('NEW', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  await biz.deliver(order);
  await biz.sql(`UPDATE commercial_orders SET placed_at = now() WHERE display_reference='NEW'`);
  void k;
  const b = await read(biz, (tx) => board(tx, biz.ownerScope));
  assert.ok((b.orders as any[]).some((o) => o.displayReference === 'NEW'), 'the new ticket is on the board');
});

test('H6 an order with a released item no station was told about is not handed off as complete', async () => {
  const s = await burgers('H6', '1');
  await s.biz.menuItem('item_soup', 'Soup');
  s.order.lines.push(s.biz.line('ln_2', 'item_soup', '1', '1', { name: 'Soup' }));
  await s.biz.deliver(s.order);
  await finishAll(s);
  const b = await read(s.biz, (tx) => board(tx, s.biz.ownerScope));
  const o = (b.orders as any[])[0];
  console.log('readiness', o.readiness, o.blockedReasons, o.blockedLines);
  await handoff(s);
  // Someone routes the item and reprocesses, as the exception says to.
  const [m] = await s.biz.sql(`SELECT id FROM menu_items WHERE external_item_id='item_soup' AND location_id=$1`, [s.biz.locationId]);
  await s.biz.cmd('config.mapMenuItem', { menuItemId: m.id, stationIds: [s.k.grill] });
  const r = await s.biz.cmd('orders.reprocess', { orderId: s.orderId });
  console.log('reprocess', r.result);
  const soup = (await s.biz.tasks(s.orderId)).filter((t) => t.item === 'Soup');
  const ex = await s.biz.sql(`SELECT type, status FROM operational_exceptions WHERE order_id=$1`, [s.orderId]);
  console.log(ex);
  assert.ok(soup.length > 0, 'the soup reached a station');
});

test('H7 a second course released after the first was handed off reaches the kitchen', async () => {
  const s = await burgers('H7', '2', '1');
  await finishAll(s);
  await handoff(s);
  s.order.lines[0]!.releasedQuantity = '2';
  await s.biz.deliver(s.order);
  const open = (await s.biz.tasks(s.orderId)).filter((t) => t.taskState === 'queued');
  const ch = await s.biz.sql(`SELECT kind, summary FROM order_changes WHERE order_id=$1`, [s.orderId]);
  assert.ok(open.length > 0, JSON.stringify(ch));
});

test('H8 a remake answers with the order version that is now current', async () => {
  const s = await burgers('H8', '1');
  const [t] = await s.biz.tasks(s.orderId);
  await s.biz.act('kitchen.startTask', t!.taskId);
  const r = await mistake(s.biz, t!.attemptId);
  assert.equal(r.result.orderVersion, await version(s));
});

test('H9 renaming to a name in use is refused in words, not as a server error', async () => {
  const s = await burgers('H9', '1');
  const e1 = await s.biz.fail('config.updateStation', { stationId: s.k.grill, label: 'Assembly' }).catch((e) => e);
  const e2 = await s.biz.fail('inventory.updateIngredient', { ingredientId: s.k.beef, name: 'burger buns' }).catch((e) => e);
  const e3 = await s.biz.fail('config.createStation', { label: '   ' }).catch((e) => e);
  assert.deepEqual([e1, e2, e3].map((e) => e.constructor.name + ':' + e.code), ['RelayError:STATION_EXISTS', 'RelayError:INGREDIENT_EXISTS', 'RelayError:INVALID_NAME']);
});

test('H10 paging through the audit log shows every entry, also when one save wrote many', async () => {
  const s = await burgers('H10', '1');
  const counts = [];
  for (let i = 0; i < 30; i++) {
    const r = await s.biz.cmd('inventory.createIngredient', { name: `Item ${i}`, baseUnit: 'each' });
    counts.push({ ingredientId: r.result.ingredientId, observedQuantity: '1', unit: 'each' });
  }
  await s.biz.cmd('inventory.countMany', { counts, opening: true });
  const [{ n }] = await s.biz.sql('SELECT count(*)::int AS n FROM audit_events WHERE location_id=$1', [s.biz.locationId]);
  let before: string | undefined;
  let seen = 0;
  for (let i = 0; i < 50; i++) {
    const p: any = await read(s.biz, (tx) => q.audit(tx, s.biz.ownerScope, { limit: 20, before }));
    seen += p.events.length;
    if (!p.nextBefore) break;
    before = p.nextBefore;
  }
  assert.equal(seen, n);
});

test('H11 a count makes the balance a fact: it is no longer marked as an estimate', async () => {
  const s = await burgers('H11', '1');
  await s.biz.act('kitchen.startTask', (await s.biz.tasks(s.orderId))[0]!.taskId);
  await s.biz.cmd('inventory.countNow', { ingredientId: s.k.beef, observedQuantity: '4.8', unit: 'kg' });
  const l: any = await read(s.biz, (tx) => q.inventoryList(tx, s.biz.ownerScope));
  assert.equal(l.ingredients.find((i: any) => i.id === s.k.beef).estimated, false);
});

test('H12 reversing a delivery entered before a count does not undo the count', async () => {
  const s = await burgers('H12', '1');
  const r = await s.biz.cmd('inventory.receive', { ingredientId: s.k.beef, quantity: '10', unit: 'kg' }); // entered by mistake
  await s.biz.cmd('inventory.countNow', { ingredientId: s.k.beef, observedQuantity: '5', unit: 'kg' }); // the shelf really holds 5
  const e = await s.biz.fail('inventory.correctMovement', { movementId: r.result.movementId, reason: 'Entered twice' }).catch((x) => x);
  assert.equal((await s.biz.stock(s.k.beef))[0], '5.000', String(e.message));
});

test('H13 keeping an extra portion is remembered when that portion is remade', async () => {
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

test('H14 a replacement of a 0.250 kg brisket (sent as "1", as both clients do) reserves 0.250 kg, not 1 kg', async () => {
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


test('H16 "0150" is what the clients send for "0,150"; it must not be taken as 150', async () => {
  const biz = await world.business('H16');
  const id = (await biz.cmd('inventory.createIngredient', { name: 'Salt', baseUnit: 'kg', openingQuantity: '1' })).result.ingredientId as string;
  await assert.rejects(biz.cmd('inventory.receive', { ingredientId: id, quantity: '0150', unit: 'kg' }), 'the server took "0150" and booked 150 kg');
});
