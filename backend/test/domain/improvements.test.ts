// The rules behind the thirteen improvements: closing untapped tickets, undoing a hand off, moving a
// station's work, one step from problem to fix, and one problem per dish. Stock is checked exactly.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { board } from '../../src/app/queries/board.ts';
import { dailyReview, exceptions, orderDetail, team } from '../../src/app/queries/management.ts';
import { today } from '../../src/app/queries/today.ts';
import { ROLE_DEFAULTS, type Scope } from '../../src/domain/permissions.ts';
import { type Biz, burgerKitchen, createWorld, type World, withTx } from '../helpers/world.ts';

let world: World;
before(async () => {
  world = await createWorld();
});
after(async () => {
  await world.close();
});

type Kitchen = Awaited<ReturnType<typeof burgerKitchen>>;
const read = <T>(biz: Biz, fn: (tx: Parameters<Parameters<typeof withTx>[2]>[0]) => Promise<T>) =>
  withTx(world.app, { businessId: biz.businessId, locationId: biz.locationId }, fn, { readOnly: true }) as Promise<any>;
const boardOf = (biz: Biz, scope: Scope = biz.ownerScope) => read(biz, (tx) => board(tx, scope));
const todayOf = (biz: Biz) => read(biz, (tx) => today(tx, biz.ownerScope));
const problems = async (biz: Biz) => (await read(biz, (tx) => exceptions(tx, biz.ownerScope, {}))).exceptions as any[];

async function start(name: string): Promise<{ biz: Biz; k: Kitchen; manager: Scope; pass: Scope }> {
  const biz = await world.business(name);
  // Placed now: an order from another day is not sent to the kitchen by itself.
  const order = biz.order;
  biz.order = (ref, lines) => ({ ...order(ref, lines), placedAt: new Date().toISOString() });
  const k = await burgerKitchen(biz);
  const manager = await biz.staff('Mia Manager', 'manager', ROLE_DEFAULTS.manager);
  const pass = await biz.staff('Eli Expediter', 'expediter', ROLE_DEFAULTS.expediter);
  return { biz, k, manager, pass };
}
const burgers = async (biz: Biz, ref: string, quantity: string) => (await biz.deliver(biz.order(ref, [{ externalItemId: 'item_burger', name: 'Burger', quantity }]))).orderId;
const age = async (biz: Biz, orderId: string, minutes: number) => {
  await biz.sql(`UPDATE fulfillment_runs SET opened_at = now() - make_interval(mins => $2) WHERE order_id = $1`, [orderId, minutes]);
};
const onRun = async (biz: Biz, orderId: string) => {
  const r = await biz.run(orderId);
  return { runId: r.runId, expectedOrderVersion: r.orderVersion, expectedRunVersion: r.runVersion };
};
async function cookAll(biz: Biz, orderId: string): Promise<void> {
  for (const t of await biz.tasks(orderId)) {
    await biz.act('kitchen.startTask', t.taskId);
    await biz.act('kitchen.readyTask', t.taskId);
  }
}

test('an old ticket closed as cooked deducts what nobody tapped, once, and nothing twice', async () => {
  const { biz, k, manager } = await start('Close cooked');
  const orderId = await burgers(biz, 'C-1', '3');
  const tasks = await biz.tasks(orderId);
  // One of the three was started, so its stock is already used.
  await biz.act('kitchen.startTask', tasks[0]!.taskId);
  assert.deepEqual(await biz.stock(k.beef), ['4.850', '0.300', '4.550']);
  await age(biz, orderId, 600);

  const receipt = await biz.cmd('kitchen.closeTicket', { ...(await onRun(biz, orderId)), outcome: 'cooked' }, { as: manager });
  assert.deepEqual([receipt.result.runState, receipt.result.portions, receipt.result.neverStarted], ['handed_off', 3, 2]);
  assert.deepEqual(await biz.stock(k.beef), ['4.550', '0.000', '4.550'], 'three burgers in all, not two and not four');
  assert.deepEqual(await biz.stock(k.buns), ['7.000', '0.000', '7.000']);
  const used = await biz.sql(`SELECT count(*)::int AS n FROM stock_movements WHERE order_id = $1 AND ingredient_id = $2 AND kind = 'consumption'`, [orderId, k.beef]);
  assert.equal(used[0].n, 3, 'one deduction for each portion');

  // Nobody is written down as having cooked it, and no time is made up.
  const detail = await read(biz, (tx) => orderDetail(tx, biz.ownerScope, orderId));
  assert.deepEqual(
    [detail.runs[0].closedOutcome, detail.runs[0].closedBy, detail.runs[0].seconds, detail.runs[0].late, detail.runs[0].canClose],
    ['cooked', 'Mia Manager', null, null, false],
  );
  assert.equal(detail.timeline.filter((x: any) => x.kind === 'ticket_closed').length, 1);
  assert.equal(detail.timeline.filter((x: any) => x.kind === 'handoff' || x.kind === 'task_ready').length, 0);
  assert.equal(
    (await biz.sql(`SELECT count(*)::int AS n FROM station_tasks WHERE order_id = $1 AND state IN ('queued', 'preparing')`, [orderId]))[0].n,
    0,
    'no station still has it',
  );
  const again = await biz.fail('kitchen.closeTicket', { ...(await onRun(biz, orderId)), outcome: 'cooked' }, { as: manager });
  assert.equal(again.code, 'RUN_CLOSED');
  assert.deepEqual(await biz.stock(k.beef), ['4.550', '0.000', '4.550']);
});

test('an old ticket closed as not cooked deducts nothing for portions nobody started, and keeps what was used', async () => {
  const { biz, k, manager } = await start('Close not cooked');
  const orderId = await burgers(biz, 'C-2', '2');
  await biz.act('kitchen.startTask', (await biz.tasks(orderId))[0]!.taskId);
  await age(biz, orderId, 600);
  await biz.cmd('kitchen.closeTicket', { ...(await onRun(biz, orderId)), outcome: 'not_cooked', disposition: 'waste' }, { as: manager });
  assert.deepEqual(await biz.stock(k.beef), ['4.850', '0.000', '4.850'], 'the started one stays used; the other gives back what it held');
  assert.deepEqual(await biz.stock(k.buns), ['9.000', '0.000', '9.000']);
  const b = await boardOf(biz);
  assert.equal(b.orders.length, 0, 'gone from every kitchen screen');
  const t = await todayOf(biz);
  assert.deepEqual([t.numbers.ordersCompleted, t.numbers.wasted, t.attention.unclassifiedPortions], [0, 1, 0]);
});

test('after a ticket was closed as not cooked, the POS cannot send it to the kitchen again by itself', async () => {
  const { biz, k, manager } = await start('Closed then changed');
  const draft = biz.order('C-3', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '2' }]);
  const { orderId } = await biz.deliver(draft);
  await age(biz, orderId, 600);
  await biz.cmd('kitchen.closeTicket', { ...(await onRun(biz, orderId)), outcome: 'not_cooked' }, { as: manager });
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.000', '5.000']);

  // Paid, or tried again: nothing happens in the kitchen.
  draft.paymentState = 'paid';
  await biz.deliver(draft);
  await biz.cmd('orders.reprocess', { orderId });
  assert.equal((await biz.run(orderId)).state, 'canceled');
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.000', '5.000']);

  // One more burger is a question for a person, not two old burgers and a new one.
  draft.lines[0]!.quantity = '3';
  draft.lines[0]!.releasedQuantity = '3';
  await biz.deliver(draft);
  const o = (await boardOf(biz)).orders.find((x: any) => x.id === orderId);
  assert.deepEqual([o.readiness, o.changes.map((c: any) => c.kind)], ['blocked', ['late_change_after_handoff']]);
  const line = (await biz.sql('SELECT id FROM order_lines WHERE order_id = $1', [orderId]))[0].id;
  await biz.cmd(
    'kitchen.openReplacementRun',
    { orderId, items: [{ orderLineId: line, quantity: '1' }], reason: 'One more after all', expectedOrderVersion: o.version },
    { as: biz.ownerScope },
  );
  assert.equal((await biz.tasks(orderId)).length, 2, 'one burger at two stations');

  // The POS canceling a ticket that was never cooked needs no decision from anybody.
  const second = biz.order('C-4', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  const b = await biz.deliver(second);
  await age(biz, b.orderId, 600);
  await biz.cmd('kitchen.closeTicket', { ...(await onRun(biz, b.orderId)), outcome: 'not_cooked' }, { as: manager });
  second.commercialState = 'canceled';
  await biz.deliver(second);
  assert.equal((await boardOf(biz)).orders.filter((x: any) => x.id === b.orderId).length, 0);
});

test('only a manager or owner closes a ticket, and only one that is late', async () => {
  const { biz, manager, pass } = await start('Who closes');
  const orderId = await burgers(biz, 'C-5', '1');
  const fresh = await biz.fail('kitchen.closeTicket', { ...(await onRun(biz, orderId)), outcome: 'cooked' }, { as: manager });
  assert.equal(fresh.code, 'TICKET_NOT_LATE');
  await age(biz, orderId, 45);
  const cook = await biz.staff('Gia Grill', 'kitchen', ['kitchen.work', 'kitchen.view']);
  for (const as of [cook, pass]) assert.equal((await biz.fail('kitchen.closeTicket', { ...(await onRun(biz, orderId)), outcome: 'cooked' }, { as })).code, 'PERMISSION_DENIED');
  const seen = async (scope: Scope) => (await read(biz, (tx) => orderDetail(tx, scope, orderId))).runs[0].canClose;
  assert.deepEqual([await seen(manager), await seen(pass)], [true, false]);
});

test('closing a ticket answers its open questions and lets go of an item without a station', async () => {
  const { biz, k, manager } = await start('Close with questions');
  await biz.menuItem('item_soda', 'Soda');
  const draft = biz.order('C-6', [
    { externalItemId: 'item_burger', name: 'Burger', quantity: '1' },
    { externalItemId: 'item_soda', name: 'Soda', quantity: '1' },
  ]);
  const { orderId } = await biz.deliver(draft);
  await biz.act('kitchen.startTask', (await biz.tasks(orderId))[0]!.taskId);
  draft.lines[0]!.note = 'No onions';
  await biz.deliver(draft);
  assert.equal((await problems(biz)).length, 1);
  await age(biz, orderId, 45);
  await biz.cmd('kitchen.closeTicket', { ...(await onRun(biz, orderId)), outcome: 'cooked' }, { as: manager });
  assert.equal((await problems(biz)).length, 0);
  const o = (await boardOf(biz)).orders.find((x: any) => x.id === orderId);
  assert.deepEqual([o.readiness, o.changes.length, o.blockedLines.length], ['handed_off', 0, 0]);
  assert.deepEqual(await biz.stock(k.beef), ['4.850', '0.000', '4.850']);
});

test('Today: tickets from an earlier day are listed apart, and what is late now is counted', async () => {
  const { biz, manager } = await start('Old tickets');
  const old = await burgers(biz, 'D-1', '1');
  const late = await burgers(biz, 'D-2', '1');
  await burgers(biz, 'D-3', '1');
  await age(biz, old, 60 * 30);
  await age(biz, late, 11);
  // The service day may have begun a few minutes ago while this test runs.
  await biz.sql(`UPDATE locations SET service_day_cutoff = ((now() - interval '6 hours') AT TIME ZONE timezone)::time WHERE id = $1`, [biz.locationId]);
  let t = await todayOf(biz);
  assert.deepEqual([t.attention.lateNow, t.attention.oldTickets, t.oldTickets.map((x: any) => x.displayReference)], [1, 1, ['D-1']]);
  assert.equal(t.tickets.length, 2, 'yesterday’s ticket is not mixed into today’s');

  await biz.cmd('kitchen.closeTicket', { ...(await onRun(biz, old)), outcome: 'cooked' }, { as: manager });
  await biz.cmd('kitchen.closeTicket', { ...(await onRun(biz, late)), outcome: 'cooked' }, { as: manager });
  t = await todayOf(biz);
  assert.deepEqual([t.attention.lateNow, t.attention.oldTickets], [0, 0]);
  assert.deepEqual([t.numbers.ordersCompleted, t.numbers.averageTicketSeconds], [1, null], 'today’s counts as done; neither gets an invented time');
  assert.deepEqual(
    t.tickets.filter((x: any) => x.closedByManager).map((x: any) => [x.displayReference, x.seconds, x.late]),
    [['D-2', null, false]],
  );
  const review = await read(biz, (tx) => dailyReview(tx, biz.ownerScope));
  assert.deepEqual([review.kitchen.averageTicketSeconds, review.kitchen.lateTickets], [null, 0]);
});

test('a hand off tapped by mistake goes back to the pass, and can be handed off again', async () => {
  const { biz, k, pass } = await start('Undo hand off');
  const orderId = await burgers(biz, 'E-1', '1');
  await cookAll(biz, orderId);
  await biz.cmd('kitchen.handoff', await onRun(biz, orderId), { as: pass });
  const on = async (scope: Scope) => (await boardOf(biz, scope)).orders.find((x: any) => x.id === orderId);
  assert.ok((await on(pass)).run.undoHandoffUntil, 'offered to the person who tapped it');
  assert.equal((await on(biz.ownerScope)).run.undoHandoffUntil, null, 'and to nobody else');
  assert.equal((await biz.fail('kitchen.undoHandoff', await onRun(biz, orderId))).code, 'UNDO_NOT_YOURS');

  await biz.cmd('kitchen.undoHandoff', await onRun(biz, orderId), { as: pass });
  assert.deepEqual([(await on(pass)).readiness, (await on(pass)).handoffs.length, (await todayOf(biz)).numbers.ordersCompleted], ['ready', 0, 0]);
  assert.deepEqual(await biz.stock(k.beef), ['4.850', '0.000', '4.850'], 'stock does not move');
  await biz.cmd('kitchen.handoff', await onRun(biz, orderId), { as: pass });
  assert.deepEqual([(await on(pass)).readiness, (await todayOf(biz)).numbers.ordersCompleted], ['handed_off', 1]);
  const kinds = (await read(biz, (tx) => orderDetail(tx, biz.ownerScope, orderId))).timeline.map((x: any) => x.kind);
  assert.deepEqual([kinds.filter((x: string) => x === 'handoff').length, kinds.filter((x: string) => x === 'handoff_undone').length], [2, 1], 'the record keeps all three');

  await biz.sql(`UPDATE handoffs SET committed_at = now() - interval '31 seconds' WHERE order_id = $1 AND undone_at IS NULL`, [orderId]);
  assert.equal((await on(pass)).run.undoHandoffUntil, null);
  assert.equal((await biz.fail('kitchen.undoHandoff', await onRun(biz, orderId), { as: pass })).code, 'UNDO_WINDOW_CLOSED');
});

test('a hand off cannot be undone once the POS changed the order', async () => {
  const { biz, pass } = await start('Undo after change');
  const draft = biz.order('E-2', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  const { orderId } = await biz.deliver(draft);
  await cookAll(biz, orderId);
  await biz.cmd('kitchen.handoff', await onRun(biz, orderId), { as: pass });
  draft.lines[0]!.quantity = '2';
  draft.lines[0]!.releasedQuantity = '2';
  await biz.deliver(draft);
  assert.equal((await biz.fail('kitchen.undoHandoff', await onRun(biz, orderId), { as: pass })).code, 'UNDO_ORDER_CHANGED');
});

test('Ready is offered back to the person who tapped it, for as long as Start is', async () => {
  const { biz } = await start('Undo ready');
  const orderId = await burgers(biz, 'E-3', '1');
  const [t] = await biz.tasks(orderId);
  await biz.act('kitchen.startTask', t!.taskId);
  await biz.act('kitchen.readyTask', t!.taskId);
  const task = async () => (await boardOf(biz)).orders[0].portions[0].tasks.find((x: any) => x.id === t!.taskId);
  assert.ok((await task()).undoReadyUntil);
  await biz.act('kitchen.recallTask', t!.taskId);
  assert.deepEqual([(await task()).state, (await task()).undoReadyUntil], ['preparing', null]);
  await biz.act('kitchen.readyTask', t!.taskId);
  await biz.sql(`UPDATE station_tasks SET ready_at = now() - interval '31 seconds' WHERE id = $1`, [t!.taskId]);
  assert.equal((await task()).undoReadyUntil, null);
});

test('a station’s open work moves to another station; stock and who started it stay as they were', async () => {
  const { biz, k, manager } = await start('Move work');
  const fryer = (await biz.cmd('config.createStation', { label: 'Fryer' })).result.stationId as string;
  const one = await burgers(biz, 'F-1', '2');
  const [first] = (await biz.tasks(one)).filter((t) => t.station === 'Grill');
  await biz.act('kitchen.startTask', first!.taskId);
  const stock = await biz.stock(k.beef);
  assert.equal((await biz.fail('config.updateStation', { stationId: k.grill, active: false })).code, 'STATION_HAS_OPEN_WORK');

  const cook = await biz.staff('Gia Grill', 'kitchen', ['kitchen.work'], [k.grill]);
  assert.equal((await biz.fail('config.moveStationWork', { fromStationId: k.grill, toStationId: fryer, futureOrders: true }, { as: cook })).code, 'PERMISSION_DENIED');
  const moved = await biz.cmd('config.moveStationWork', { fromStationId: k.grill, toStationId: fryer, futureOrders: true }, { as: manager });
  assert.deepEqual([moved.result.portions, moved.result.orders, moved.result.dishes], [2, 1, 1]);
  assert.deepEqual((await biz.tasks(one)).map((t) => [t.station, t.taskState]).sort(), [
    ['Assembly', 'queued'],
    ['Assembly', 'queued'],
    ['Fryer', 'preparing'],
    ['Fryer', 'queued'],
  ]);
  assert.deepEqual(await biz.stock(k.beef), stock);
  const told = await biz.sql(
    `SELECT station_ids FROM location_events WHERE location_id = $1 AND order_id = $2 AND event_type = 'kitchen.order.changed' ORDER BY sequence DESC LIMIT 2`,
    [biz.locationId, one],
  );
  assert.ok(told.some((e) => e.station_ids.includes(k.grill)) && told.some((e) => e.station_ids.includes(fryer)), 'both stations’ screens hear about it');

  // New orders follow, so the station can now be closed.
  const two = await burgers(biz, 'F-2', '1');
  assert.deepEqual((await biz.tasks(two)).map((t) => t.station).sort(), ['Assembly', 'Fryer']);
  await biz.cmd('config.updateStation', { stationId: k.grill, active: false });
  await cookAll2(biz, one);
  assert.equal((await biz.run(one)).state, 'ready');
});
async function cookAll2(biz: Biz, orderId: string): Promise<void> {
  for (const t of await biz.tasks(orderId)) {
    if (t.taskState === 'queued') await biz.act('kitchen.startTask', t.taskId);
    await biz.act('kitchen.readyTask', t.taskId);
  }
}

test('moving work to a station that already has a part of the portion leaves it one job, done only when all of it is', async () => {
  const { biz, k } = await start('Merge work');
  const orderId = await burgers(biz, 'F-3', '1');
  const grill = (await biz.tasks(orderId)).find((t) => t.station === 'Grill')!;
  const assembly = (await biz.tasks(orderId)).find((t) => t.station === 'Assembly')!;
  await biz.act('kitchen.startTask', assembly.taskId);
  await biz.act('kitchen.readyTask', assembly.taskId);
  await biz.cmd('config.moveStationWork', { fromStationId: k.grill, toStationId: k.assembly, futureOrders: false });
  assert.deepEqual(
    (await biz.tasks(orderId)).map((t) => [t.station, t.taskState]),
    [['Assembly', 'preparing']],
    'the grill part is not lost',
  );
  assert.notEqual((await biz.run(orderId)).state, 'ready');
  await biz.act('kitchen.readyTask', assembly.taskId);
  assert.equal((await biz.run(orderId)).state, 'ready');

  // And back again: the canceled place at the grill is used once more.
  const second = await burgers(biz, 'F-4', '1');
  await biz.cmd('config.moveStationWork', { fromStationId: k.grill, toStationId: k.assembly, futureOrders: false });
  await biz.cmd('config.moveStationWork', { fromStationId: k.assembly, toStationId: k.grill, futureOrders: false });
  assert.deepEqual(
    (await biz.tasks(second)).map((t) => [t.station, t.taskState]),
    [['Grill', 'queued']],
  );
  assert.notEqual(grill.taskId, assembly.taskId);
});

test('choosing a station on the problem sends every order that was waiting for the item', async () => {
  const { biz, k, manager } = await start('One step fix');
  await biz.menuItem('item_soda', 'Soda');
  const both = async (ref: string) =>
    (
      await biz.deliver(
        biz.order(ref, [
          { externalItemId: 'item_burger', name: 'Burger', quantity: '1' },
          { externalItemId: 'item_soda', name: 'Soda', quantity: '2' },
        ]),
      )
    ).orderId;
  const one = await both('G-1');
  const two = await both('G-2');
  const old = await both('G-old');
  await biz.sql(`UPDATE commercial_orders SET placed_at = now() WHERE id = ANY($1::uuid[])`, [[one, two]]);
  await biz.sql(`UPDATE commercial_orders SET placed_at = now() - interval '3 days' WHERE id = $1`, [old]);
  const open = await problems(biz);
  assert.deepEqual([open.length, open[0].type, open[0].itemName, typeof open[0].menuItemId], [3, 'UNROUTED_ITEM', 'Soda', 'string']);
  const mine = open.find((e) => e.orderId === one);
  const receipt = await biz.cmd('exceptions.routeItem', { exceptionId: mine.id, stationIds: [k.assembly] }, { as: manager });
  assert.deepEqual([receipt.result.status, receipt.result.itemName, receipt.result.ordersSent], ['resolved', 'Soda', 2]);
  for (const id of [one, two]) assert.equal((await biz.tasks(id)).filter((t) => t.item === 'Soda').length, 2);
  assert.equal((await biz.tasks(old)).filter((t) => t.item === 'Soda').length, 0, 'an order from days ago is not sent by itself');
  const left = (await problems(biz)).filter((e) => e.type === 'UNROUTED_ITEM');
  assert.deepEqual(
    left.map((e) => e.orderId),
    [old],
  );
  assert.equal((await biz.fail('exceptions.routeItem', { exceptionId: mine.id, stationIds: [k.assembly] }, { as: manager })).code, 'EXCEPTION_ALREADY_RESOLVED');
  // Asked for by name, the old one goes too.
  await biz.cmd('exceptions.routeItem', { exceptionId: left[0].id, stationIds: [k.assembly] }, { as: manager });
  assert.equal((await biz.tasks(old)).filter((t) => t.item === 'Soda').length, 2);
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.450', '4.550'], 'the burgers are still held once each');
});

test('an item the menu does not know yet says to refresh the menu', async () => {
  const { biz, k } = await start('Unknown item');
  await biz.deliver(biz.order('G-3', [{ externalItemId: 'item_new', name: 'New dish', quantity: '1' }]));
  const [e] = await problems(biz);
  assert.deepEqual([e.itemName, e.menuItemId], ['New dish', null]);
  assert.equal((await biz.fail('exceptions.routeItem', { exceptionId: e.id, stationIds: [k.grill] })).code, 'ITEM_NOT_IN_MENU');
});

test('a dish without a recipe is one problem however often it is ordered, and clears when the recipe is added', async () => {
  const { biz, k } = await start('One per dish');
  const special = await biz.menuItem('item_special', 'Chef special');
  await biz.cmd('config.mapMenuItem', { menuItemId: special, stationIds: [k.grill] });
  const line = { externalItemId: 'item_special', name: 'Chef special', quantity: '1' };
  const first = (await biz.deliver(biz.order('H-1', [line]))).orderId;
  const second = (await biz.deliver(biz.order('H-2', [line, { ...line, externalLineId: 'ln_9' }]))).orderId;
  let open = await problems(biz);
  assert.deepEqual(
    open.map((e) => [e.type, e.itemName, e.menuItemId, e.recipeId]),
    [['MISSING_RECIPE', 'Chef special', special, null]],
  );

  await biz.act('kitchen.startTask', (await biz.tasks(first))[0]!.taskId);
  const recipeId = (await biz.cmd('config.publishRecipe', { name: 'Special', components: [{ ingredientId: k.beef, quantity: '0.200', unit: 'kg' }] })).result.recipeId as string;
  const mapped = await biz.cmd('config.mapMenuItem', { menuItemId: special, recipeId });
  open = await problems(biz);
  assert.deepEqual(open, [], 'nothing left to do');
  assert.equal(mapped.result.ordersUpdated, 1);
  // Portions nobody started take the recipe; the one already on the grill keeps what it froze.
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.400', '4.600']);
  for (const t of await biz.tasks(second)) await biz.act('kitchen.startTask', t.taskId);
  assert.deepEqual(await biz.stock(k.beef), ['4.600', '0.000', '4.600']);
});

test('a modifier without a rule stays one problem per dish until a recipe version covers it', async () => {
  const { biz, k } = await start('Modifier per dish');
  const order = (ref: string, mod: string) =>
    biz.deliver(biz.order(ref, [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1', modifiers: [{ externalModifierId: mod, name: mod, quantity: '1' }] }]));
  await order('I-1', 'mod_a');
  await order('I-2', 'mod_b');
  await biz.deliver(biz.order('I-3', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]));
  assert.deepEqual(
    (await problems(biz)).map((e) => [e.type, e.detail]),
    undefinedDetail([['UNMAPPED_MODIFIER']]),
  );
  const publish = (rules: string[]) =>
    biz.cmd('config.publishRecipe', {
      recipeId: k.recipeId,
      name: 'Classic burger',
      components: [
        { ingredientId: k.beef, quantity: '0.150', unit: 'kg' },
        { ingredientId: k.buns, quantity: '1', unit: 'each' },
      ],
      modifierRules: rules.map((externalModifierId) => ({ externalModifierId, effect: 'none' })),
    });
  await publish(['mod_a']);
  assert.equal((await problems(biz)).length, 1, 'the other modifier still has no rule');
  await publish(['mod_a', 'mod_b']);
  assert.equal((await problems(biz)).length, 0);
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.450', '4.550'], 'three burgers held, once each');
});
const undefinedDetail = (rows: string[][]) => rows.map((r) => [...r, undefined]);

test('a manager sets a new PIN for kitchen staff and removes one who left, and nobody else', async () => {
  const { biz, manager } = await start('Manager and staff');
  const cook = await biz.staff('Gia Grill', 'kitchen', ['kitchen.work']);
  const other = await biz.staff('Max Manager', 'manager', ROLE_DEFAULTS.manager);
  const mine = await read(biz, (tx) => team(tx, manager));
  assert.deepEqual([mine.canManageAll, mine.members.map((m: any) => m.displayName), mine.roles.length, mine.invitations.length], [false, ['Eli Expediter', 'Gia Grill'], 0, 0]);
  assert.ok(mine.members.every((m: any) => m.email === null && m.canSetPin && m.canRemove && !m.canResetPassword));

  await biz.cmd('access.setPin', { membershipId: cook.membershipId, pin: '4827' }, { as: manager });
  assert.equal((await biz.fail('access.setPin', { membershipId: other.membershipId, pin: '4827' }, { as: manager })).code, 'PERMISSION_DENIED');
  assert.equal((await biz.fail('access.revokeMember', { membershipId: other.membershipId, reason: 'Not mine to remove' }, { as: manager })).code, 'PERMISSION_DENIED');
  assert.equal((await biz.fail('access.revokeMember', { membershipId: biz.ownerScope.membershipId, reason: 'Not mine to remove' }, { as: manager })).code, 'OWNER_PROTECTED');
  for (const [type, payload] of [
    ['access.updateGrant', { membershipId: cook.membershipId, permissions: ['kitchen.work'] }],
    ['access.invite', { displayName: 'New Cook', email: 'new.cook@example.test', role: 'kitchen' }],
    ['access.createPasswordReset', { membershipId: other.membershipId }],
  ] as const)
    assert.equal((await biz.fail(type, payload as never, { as: manager })).code, 'PERMISSION_DENIED', type);
  await biz.cmd('access.revokeMember', { membershipId: cook.membershipId, reason: 'Left the company' }, { as: manager });
  assert.deepEqual(
    (await read(biz, (tx) => team(tx, manager))).members.map((m: any) => m.displayName),
    ['Eli Expediter'],
  );
  assert.equal((await biz.fail('access.setPin', { membershipId: cook.membershipId, pin: '4827' }, { as: manager })).code, 'NOT_FOUND');
  // A cook never does either.
  const cook2 = await biz.staff('Asa Assembly', 'kitchen', ['kitchen.work']);
  assert.equal((await biz.fail('access.revokeMember', { membershipId: other.membershipId, reason: 'No' + ' way' }, { as: cook2 })).code, 'PERMISSION_DENIED');
});

// ---- What the independent review found ----

const special = async (biz: Biz, stationIds: string[]): Promise<string> => {
  const id = await biz.menuItem('item_special', 'Special');
  await biz.cmd('config.mapMenuItem', { menuItemId: id, stationIds });
  return id;
};
const specials = async (biz: Biz, ref: string, quantity = '1') => (await biz.deliver(biz.order(ref, [{ externalItemId: 'item_special', name: 'Special', quantity }]))).orderId;
const recipe = async (biz: Biz, k: Kitchen) =>
  (await biz.cmd('config.publishRecipe', { name: 'Special', components: [{ ingredientId: k.beef, quantity: '0.150', unit: 'kg' }] })).result.recipeId as string;
const at = async (biz: Biz, orderId: string) => (await biz.tasks(orderId)).map((t) => [t.item, t.station]).sort();

test('taking every station off a dish leaves the tickets already waiting where they are', async () => {
  const { biz, k } = await start('No stations');
  const id = await special(biz, [k.grill]);
  const orderId = await specials(biz, 'R-1');
  const recipeId = await recipe(biz, k);
  await biz.cmd('config.mapMenuItem', { menuItemId: id, recipeId, stationIds: [] });
  assert.deepEqual(await at(biz, orderId), [['Special', 'Grill']]);
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.150', '4.850'], 'and it takes the recipe');
  await biz.cmd('orders.reprocess', { orderId });
  assert.deepEqual(await at(biz, orderId), [['Special', 'Grill']], 'also when a person tries the order again');
  await cookAll(biz, orderId);
  await biz.cmd('kitchen.handoff', await onRun(biz, orderId));
  assert.equal((await biz.run(orderId)).state, 'handed_off');
});

test('choosing other stations for a dish moves new orders, not the tickets in the kitchen', async () => {
  const { biz, k } = await start('Other stations');
  const id = await special(biz, [k.grill]);
  const orderId = await specials(biz, 'R-2');
  await biz.cmd('config.routeCategory', { category: null, stationIds: [k.assembly] });
  await biz.cmd('config.mapMenuItem', { menuItemId: id, recipeId: await recipe(biz, k) });
  assert.deepEqual(await at(biz, orderId), [['Special', 'Grill']]);
  assert.deepEqual(await at(biz, await specials(biz, 'R-3')), [['Special', 'Assembly']]);
});

test('setting up one dish leaves the other dishes of the order as a person settled them', async () => {
  const { biz, k } = await start('Settled dish');
  const soda = await biz.menuItem('item_soda', 'Soda');
  const id = await special(biz, [k.grill]);
  const { orderId } = await biz.deliver(
    biz.order('R-4', [
      { externalItemId: 'item_soda', name: 'Soda', quantity: '1' },
      { externalItemId: 'item_special', name: 'Special', quantity: '1' },
    ]),
  );
  const e = (await problems(biz)).find((x) => x.type === 'UNROUTED_ITEM');
  await biz.cmd('exceptions.resolve', { exceptionId: e.id, resolution: 'accepted', note: 'Served from the bar' });
  const recipeId = await recipe(biz, k);
  await biz.cmd('config.mapMenuItem', { menuItemId: soda, stationIds: [k.assembly], recipeId });
  assert.deepEqual(await at(biz, orderId), [['Special', 'Grill']]);
  await biz.cmd('config.mapMenuItem', { menuItemId: id, recipeId });
  assert.deepEqual(await at(biz, orderId), [['Special', 'Grill']], 'the soda was served already');
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.150', '4.850']);
});

test('switching a dish to “by weight” does not multiply the portions already ordered', async () => {
  const { biz, k } = await start('By weight');
  const id = await special(biz, [k.grill]);
  const draft = biz.order('R-5', [{ externalItemId: 'item_special', name: 'Special', quantity: '2' }]);
  const { orderId } = await biz.deliver(draft);
  await biz.cmd('config.mapMenuItem', { menuItemId: id, recipeId: await recipe(biz, k), quantityKind: 'weighed' });
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.300', '4.700']);
  // Nor when the POS sends the order again, or a portion of it is cooked again.
  draft.paymentState = 'paid';
  await biz.deliver(draft);
  await biz.cmd('orders.reprocess', { orderId });
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.300', '4.700']);
  const [first] = await biz.tasks(orderId);
  await biz.act('kitchen.startTask', first!.taskId);
  assert.deepEqual(await biz.stock(k.beef), ['4.850', '0.150', '4.700']);
  const now = (await biz.tasks(orderId)).find((t) => t.taskId === first!.taskId)!;
  await biz.cmd('kitchen.reportMistake', {
    attemptId: now.attemptId,
    kind: 'dropped',
    expectedOrderVersion: now.orderVersion,
    expectedRunVersion: now.runVersion,
    expectedAttemptVersion: now.attemptVersion,
  });
  for (const t of await biz.tasks(orderId)) await biz.act('kitchen.startTask', t.taskId);
  assert.deepEqual(await biz.stock(k.beef), ['4.550', '0.000', '4.550'], 'two portions and one dropped: three, never four');
  draft.lines[0]!.quantity = '3';
  draft.lines[0]!.releasedQuantity = '3';
  await biz.deliver(draft);
  assert.deepEqual(await biz.stock(k.beef), ['4.550', '0.150', '4.400'], 'one more is one more');
  // A new order is by weight: one portion of 1.5.
  await specials(biz, 'R-6', '1.5');
  assert.deepEqual(await biz.stock(k.beef), ['4.550', '0.375', '4.175']);
});

test('moved work keeps who started it, can be undone, and is not sent back', async () => {
  const { biz, k } = await start('Moved and started');
  const one = await burgers(biz, 'R-7', '1');
  const grill = (await biz.tasks(one)).find((t) => t.station === 'Grill')!;
  await biz.act('kitchen.startTask', grill.taskId);
  await biz.cmd('config.moveStationWork', { fromStationId: k.grill, toStationId: k.assembly, futureOrders: false });
  const task = async (orderId: string) => (await boardOf(biz)).orders.find((x: any) => x.id === orderId).portions[0].tasks;
  const [t] = await task(one);
  assert.deepEqual([(await task(one)).length, t.state, typeof t.startedBy], [1, 'preparing', 'string']);
  assert.ok(t.undoStartUntil);
  await biz.act('kitchen.undoStart', t.id);
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.150', '4.850']);

  // Not started before the move: Start at the other station can be undone too.
  await biz.act('kitchen.startTask', t.id);
  await biz.act('kitchen.undoStart', t.id);

  // Two people had started: nobody can take back the other's work.
  const two = await burgers(biz, 'R-8', '1');
  for (const x of await biz.tasks(two)) await biz.act('kitchen.startTask', x.taskId);
  await biz.cmd('config.moveStationWork', { fromStationId: k.grill, toStationId: k.assembly, futureOrders: false });
  const [both] = await task(two);
  assert.equal(both.undoStartUntil, null);

  // New orders still go to the grill; what was moved stays moved when the order changes or is remade.
  const fryer = (await biz.cmd('config.createStation', { label: 'Fryer' })).result.stationId as string;
  const draft = biz.order('R-9', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  const { orderId } = await biz.deliver(draft);
  await biz.cmd('config.moveStationWork', { fromStationId: k.grill, toStationId: fryer, futureOrders: false });
  draft.lines[0]!.note = 'No onions';
  await biz.deliver(draft);
  const moved = [
    ['Burger', 'Assembly'],
    ['Burger', 'Fryer'],
  ];
  assert.deepEqual(await at(biz, orderId), moved);
  const f = (await biz.tasks(orderId)).find((x) => x.station === 'Fryer')!;
  await biz.act('kitchen.startTask', f.taskId);
  const now = (await biz.tasks(orderId)).find((x) => x.taskId === f.taskId)!;
  await biz.cmd('kitchen.reportMistake', {
    attemptId: now.attemptId,
    kind: 'dropped',
    expectedOrderVersion: now.orderVersion,
    expectedRunVersion: now.runVersion,
    expectedAttemptVersion: now.attemptVersion,
  });
  assert.deepEqual(await at(biz, orderId), moved);
});

// ---- What the second review found ----

const mistake = async (biz: Biz, t: any, kind = 'dropped') =>
  biz.cmd('kitchen.reportMistake', {
    attemptId: t.attemptId,
    kind,
    expectedOrderVersion: t.orderVersion,
    expectedRunVersion: t.runVersion,
    expectedAttemptVersion: t.attemptVersion,
  });
const again = async (biz: Biz, draft: any, quantity: string) => {
  draft.lines[0].quantity = quantity;
  draft.lines[0].releasedQuantity = quantity;
  await biz.deliver(draft);
};
const reserved = async (biz: Biz, id: string) => (await biz.stock(id))[1];

test('another dish on a line that was started is remade at its own station', async () => {
  const { biz, k } = await start('Another dish');
  const cold = (await biz.cmd('config.createStation', { label: 'Cold' })).result.stationId as string;
  const salad = await biz.menuItem('item_salad', 'Salad');
  await biz.cmd('config.mapMenuItem', { menuItemId: salad, stationIds: [cold] });
  const draft = biz.order('S-1', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  const { orderId } = await biz.deliver(draft);
  await biz.act('kitchen.startTask', (await biz.tasks(orderId)).find((t) => t.station === 'Grill')!.taskId);
  Object.assign(draft.lines[0]!, { externalItemId: 'item_salad', name: 'Salad' });
  await biz.deliver(draft);
  const change = (await boardOf(biz)).orders.find((o: any) => o.id === orderId).changes[0];
  const order = (await boardOf(biz)).orders.find((o: any) => o.id === orderId);
  await biz.cmd('kitchen.resolveChange', { changeId: change.id, decision: 'replace', disposition: 'waste', reason: 'Guest changed', expectedOrderVersion: order.version });
  assert.deepEqual(await at(biz, orderId), [['Salad', 'Cold']]);
  assert.deepEqual(await biz.stock(k.beef), ['4.850', '0.000', '4.850'], 'the burger that was started stays used');
});

test('an order in the kitchen is never cut again, whatever the dish is set to', async () => {
  const { biz, k } = await start('Cut once');
  const id = await special(biz, [k.grill]);
  const recipeId = await recipe(biz, k);
  await biz.cmd('config.mapMenuItem', { menuItemId: id, recipeId });
  const draft = biz.order('S-2', [{ externalItemId: 'item_special', name: 'Special', quantity: '2' }]);
  await biz.deliver(draft);
  await biz.cmd('config.mapMenuItem', { menuItemId: id, quantityKind: 'weighed' });
  for (const [quantity, beef] of [
    ['2.5', '0.375'],
    ['2.7', '0.405'],
    ['1.2', '0.180'],
    ['3', '0.450'],
    ['2', '0.300'],
  ] as const) {
    await again(biz, draft, quantity);
    assert.equal(await reserved(biz, k.beef), beef, `${quantity} ordered`);
  }

  // The dish loses its stations while more of it is ordered, and comes back by weight.
  const { biz: b2, k: k2 } = await start('Cut once more');
  const id2 = await special(b2, [k2.grill]);
  await b2.cmd('config.mapMenuItem', { menuItemId: id2, recipeId: await recipe(b2, k2) });
  const d2 = b2.order('S-3', [{ externalItemId: 'item_special', name: 'Special', quantity: '2' }]);
  const o2 = (await b2.deliver(d2)).orderId;
  await b2.cmd('config.mapMenuItem', { menuItemId: id2, stationIds: [] });
  await again(b2, d2, '3');
  await b2.cmd('config.mapMenuItem', { menuItemId: id2, stationIds: [k2.assembly], quantityKind: 'weighed' });
  assert.equal(await reserved(b2, k2.beef), '0.450');
  assert.deepEqual(await at(b2, o2), [
    ['Special', 'Assembly'],
    ['Special', 'Grill'],
    ['Special', 'Grill'],
  ]);
});

test('a heavier portion needs no new ticket, so no problem says one is missing', async () => {
  const { biz, k } = await start('Heavier');
  const id = await special(biz, [k.grill]);
  await biz.cmd('config.mapMenuItem', { menuItemId: id, recipeId: await recipe(biz, k), quantityKind: 'weighed' });
  const draft = biz.order('S-4', [{ externalItemId: 'item_special', name: 'Special', quantity: '1' }]);
  const { orderId } = await biz.deliver(draft);
  await biz.cmd('config.mapMenuItem', { menuItemId: id, stationIds: [] });
  await again(biz, draft, '1.5');
  assert.equal(await reserved(biz, k.beef), '0.225');
  assert.deepEqual(
    (await problems(biz)).filter((e) => e.type === 'UNROUTED_ITEM'),
    [],
  );
  await cookAll(biz, orderId);
  await biz.cmd('kitchen.handoff', await onRun(biz, orderId));
  assert.equal((await biz.run(orderId)).state, 'handed_off');
});

test('a portion whose station closed and whose dish has none is not remade into nothing', async () => {
  const { biz, k } = await start('Nowhere');
  const extra = (await biz.cmd('config.createStation', { label: 'Extra' })).result.stationId as string;
  const id = await special(biz, [extra]);
  await biz.cmd('config.mapMenuItem', { menuItemId: id, recipeId: await recipe(biz, k) });
  const orderId = await specials(biz, 'S-5');
  await biz.cmd('config.mapMenuItem', { menuItemId: id, stationIds: [] });
  await cookAll(biz, orderId);
  const [ready] = await biz.tasks(orderId);
  await biz.cmd('config.updateStation', { stationId: extra, active: false });
  await assert.rejects(mistake(biz, ready), (e: any) => e.code === 'ITEM_NOT_ROUTED');
  await biz.cmd('config.mapMenuItem', { menuItemId: id, stationIds: [k.grill] });
  await mistake(biz, (await biz.tasks(orderId))[0]);
  assert.deepEqual(await at(biz, orderId), [['Special', 'Grill']]);
});
