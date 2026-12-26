// The owner's Today screen: six numbers and the list behind each; and a count in one step.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { audit, ingredientDetail, inventoryList, orderDetail, ordersList } from '../../src/app/queries/management.ts';
import { today } from '../../src/app/queries/today.ts';
import type { Scope } from '../../src/domain/permissions.ts';
import { type Biz, burgerKitchen, createWorld, type World, withTx } from '../helpers/world.ts';

let world: World;
let biz: Biz;
let k: Awaited<ReturnType<typeof burgerKitchen>>;
let grill: Scope;
let assembly: Scope;
let expediter: Scope;
let n = 0;

const read = <T>(fn: (tx: Parameters<Parameters<typeof withTx>[2]>[0]) => Promise<T>) =>
  withTx(world.app, { businessId: biz.businessId, locationId: biz.locationId }, fn, { readOnly: true });
const todayNow = async (scope: Scope = biz.ownerScope) => (await read((tx) => today(tx, scope))) as any;

/** A burger ticket that reached the kitchen `minutesAgo` minutes ago; cooked, and handed off if asked. */
async function ticket(minutesAgo: number, opts: { cook?: boolean; handOff?: boolean; quantity?: string } = {}) {
  n++;
  const r = await biz.deliver(biz.order(`T-${n}`, [{ externalItemId: 'item_burger', name: 'Burger', quantity: opts.quantity ?? '1' }]));
  if (opts.cook ?? true) {
    for (const task of await biz.tasks(r.orderId)) {
      const as = task.station === 'Grill' ? grill : assembly;
      await biz.act('kitchen.startTask', task.taskId, { as });
      await biz.act('kitchen.readyTask', task.taskId, { as });
    }
  }
  const run = await biz.run(r.orderId);
  await biz.sql(`UPDATE fulfillment_runs SET opened_at = now() - make_interval(mins => $2) WHERE id = $1`, [run.runId, minutesAgo]);
  if (opts.handOff) await biz.cmd('kitchen.handoff', { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion }, { as: expediter });
  return { orderId: r.orderId, reference: `T-${n}` };
}

before(async () => {
  world = await createWorld();
  biz = await world.business();
  // The service day changes twelve hours from now, so that tickets of a few minutes ago are always of today.
  await biz.sql(`UPDATE locations SET service_day_cutoff = ((now() AT TIME ZONE timezone) + interval '12 hours')::time(0) WHERE id = $1`, [biz.locationId]);
  k = await burgerKitchen(biz);
  grill = await biz.staff('Gia Grill', 'kitchen', ['kitchen.work', 'kitchen.view'], [k.grill]);
  assembly = await biz.staff('Asa Assembly', 'kitchen', ['kitchen.work', 'kitchen.view'], [k.assembly]);
  expediter = await biz.staff('Eli Expediter', 'expediter', ['kitchen.handoff', 'kitchen.view'], null);
});
after(async () => {
  await world.close();
});

test('a day with nothing in it reads as zeros, not as missing numbers', async () => {
  const t = await todayNow();
  assert.match(t.serviceDay, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(t.targetTicketMinutes, 10);
  assert.deepEqual(t.numbers, { ordersCompleted: 0, averageTicketSeconds: null, lateOrders: 0, remakes: 0, runningLow: 0, wasted: 0 });
  assert.deepEqual([t.tickets, t.remakes, t.low, t.waste], [[], [], [], []]);
  assert.deepEqual(t.attention, {
    lateNow: 0,
    oldTickets: 0,
    needsDecision: 0,
    openExceptions: 0,
    unclassifiedPortions: 0,
    inRecovery: false,
    pos: { status: t.attention.pos.status, displayName: t.attention.pos.displayName },
  });
});

test('the six numbers, each with the list behind it', async () => {
  const quick = await ticket(4, { handOff: true });
  const slow = await ticket(14, { handOff: true });
  const waiting = await ticket(12, { cook: false });
  const fresh = await ticket(1, { cook: false });

  // One burger is dropped at the grill: a remake, and the dropped one recorded as waste.
  const two = await biz.deliver(biz.order('T-drop', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '2' }]));
  const grillTasks = (await biz.tasks(two.orderId)).filter((x) => x.station === 'Grill');
  for (const task of grillTasks) await biz.act('kitchen.startTask', task.taskId, { as: grill });
  const [v] = await biz.sql(
    `SELECT o.version AS ov, r.version AS rv, a.version AS av FROM preparation_attempts a JOIN fulfillment_runs r ON r.id = a.run_id JOIN commercial_orders o ON o.id = a.order_id WHERE a.id = $1`,
    [grillTasks[0]!.attemptId],
  );
  await biz.cmd(
    'kitchen.reportMistake',
    { attemptId: grillTasks[0]!.attemptId, kind: 'dropped', expectedOrderVersion: v.ov, expectedRunVersion: v.rv, expectedAttemptVersion: v.av },
    { as: grill },
  );
  // Buns thrown away before use, and a warning level that the buns are now under.
  await biz.cmd('inventory.recordSpoilage', { ingredientId: k.buns, quantity: '2', unit: 'each', reason: 'Went stale' });
  await biz.cmd('inventory.updateIngredient', { ingredientId: k.buns, lowStockThreshold: '6' });

  const t = await todayNow();
  assert.equal(t.numbers.ordersCompleted, 2, 'two orders handed off');
  assert.ok(Math.abs(t.numbers.averageTicketSeconds - 9 * 60) <= 2, `4 and 14 minutes average 9: ${t.numbers.averageTicketSeconds} s`);
  assert.equal(t.numbers.lateOrders, 2, 'the 14-minute handoff and the open 12-minute ticket');
  assert.equal(t.numbers.remakes, 1);
  assert.equal(t.numbers.runningLow, 1);
  assert.equal(t.numbers.wasted, 2, 'one dropped burger and one entry of stale buns');

  // Each number is the length of its list, so the screen can never show a count its list contradicts.
  const row = (orderId: string) => t.tickets.find((x: any) => x.orderId === orderId);
  assert.equal(t.tickets.filter((x: any) => x.handedOffAt).length, 2);
  assert.equal(t.tickets.filter((x: any) => x.late).length, t.numbers.lateOrders);
  assert.equal(row(quick.orderId).late, false);
  assert.ok(Math.abs(row(quick.orderId).seconds - 240) <= 2);
  assert.equal(row(slow.orderId).late, true);
  assert.ok(Math.abs(row(slow.orderId).seconds - 840) <= 2);
  assert.deepEqual([row(waiting.orderId).late, row(waiting.orderId).handedOffAt], [true, null], 'still open and already past the target');
  assert.equal(row(fresh.orderId).late, false, 'still open and inside the target');
  assert.equal(row(quick.orderId).displayReference, quick.reference);

  // The order's own screen says the same about its time as the list does.
  const slowOrder = (await read((tx) => orderDetail(tx, biz.ownerScope, slow.orderId))) as any;
  assert.ok(Math.abs(slowOrder.runs[0].seconds - 840) <= 2);
  assert.deepEqual([slowOrder.runs[0].late, slowOrder.runs[0].handedOffAt !== null], [true, true]);
  const waitingOrder = (await read((tx) => orderDetail(tx, biz.ownerScope, waiting.orderId))) as any;
  assert.deepEqual([waitingOrder.runs[0].late, waitingOrder.runs[0].handedOffAt], [true, null]);

  assert.deepEqual(
    t.remakes.map((r: any) => [r.itemName, r.reason, r.displayReference]),
    [['Burger', 'Dropped', 'T-drop']],
  );
  assert.deepEqual(
    t.low.map((i: any) => [i.name, i.status, i.lowStockThreshold]),
    [['Burger buns', 'low', '6']],
  );
  const wasteRows = t.waste.map((w: any) => [w.kind, w.name, w.quantity, w.unit, w.displayReference]).sort();
  assert.deepEqual(wasteRows, [
    ['ingredient', 'Burger buns', '2', 'each', null],
    ['prepared', 'Burger', '1', null, 'T-drop'],
  ]);
});

test('a waste entry that was corrected is no longer counted', async () => {
  const before = (await todayNow()).numbers.wasted;
  const spoiled = await biz.cmd('inventory.recordSpoilage', { ingredientId: k.beef, quantity: '0.100', unit: 'kg', reason: 'Typed by mistake' });
  assert.equal((await todayNow()).numbers.wasted, before + 1);
  await biz.cmd('inventory.correctMovement', { movementId: spoiled.result.movementId, reason: 'Entered on the wrong item' });
  assert.equal((await todayNow()).numbers.wasted, before);
});

test('a stricter target changes which tickets are late, and nothing else', async () => {
  const before = await todayNow();
  await biz.cmd('config.updateLocation', { targetTicketMinutes: 3 });
  const strict = await todayNow();
  assert.equal(strict.targetTicketMinutes, 3);
  assert.equal(strict.numbers.lateOrders, before.numbers.lateOrders + 1, 'the 4-minute handoff is late against 3 minutes');
  assert.deepEqual({ ...strict.numbers, lateOrders: 0 }, { ...before.numbers, lateOrders: 0 });
  await biz.cmd('config.updateLocation', { targetTicketMinutes: 10 });
});

test('someone without stock access sees the count of low items but not the list', async () => {
  const host = await biz.staff('Hal Host', 'manager', ['orders.view'], null);
  const t = await todayNow(host);
  assert.equal(t.numbers.runningLow, 1);
  assert.deepEqual(t.low, []);
});

test('a count in one step sets the books to what was counted and keeps what tickets hold', async () => {
  const held = await ticket(1, { cook: false });
  const [onHand, reserved] = await biz.stock(k.beef);
  const counted = await biz.cmd('inventory.countNow', { ingredientId: k.beef, observedQuantity: '4.200', unit: 'kg' });
  assert.equal(counted.result.status, 'finalized');
  assert.equal(Number(counted.result.expectedQuantity).toFixed(3), onHand);
  assert.equal(Number(counted.result.adjustment).toFixed(3), (4.2 - Number(onHand)).toFixed(3));
  assert.deepEqual(await biz.stock(k.beef), ['4.200', reserved, (4.2 - Number(reserved)).toFixed(3)], 'on hand is the counted number; held stock is untouched');

  const [count] = await biz.sql(`SELECT status, timing, observed_qty::float AS observed, adjustment_movement_id IS NOT NULL AS moved FROM stock_counts WHERE id = $1`, [
    counted.result.countId,
  ]);
  assert.deepEqual(count, { status: 'finalized', timing: 'confirmed', observed: 4.2, moved: true });
  const [m] = await biz.sql(`SELECT kind, reason FROM stock_movements WHERE source_type = 'count' AND source_id = $1`, [counted.result.countId]);
  assert.equal(m.kind, 'count_adjustment');
  assert.match(m.reason, /: 4\.2 kg counted, [\d.]+ kg expected$/);

  // Counting the same number again records the count and moves nothing.
  const same = await biz.cmd('inventory.countNow', { ingredientId: k.beef, observedQuantity: '4.2', unit: 'kg' });
  assert.equal(Number(same.result.adjustment), 0);
  assert.equal(same.result.movementId, null);
  assert.deepEqual((await biz.stock(k.beef))[0], '4.200');

  // The held ticket still starts normally afterwards.
  const [task] = (await biz.tasks(held.orderId)).filter((x) => x.station === 'Grill');
  await biz.act('kitchen.startTask', task!.taskId, { as: grill });
  assert.equal((await biz.stock(k.beef))[0], '4.050');
});

test('a one-step count is refused while a three-step count is open, and for people who may not correct stock', async () => {
  const open = await biz.cmd('inventory.openCount', { ingredientId: k.buns });
  const refused = await biz.fail('inventory.countNow', { ingredientId: k.buns, observedQuantity: '5', unit: 'each' });
  assert.equal(refused.code, 'COUNT_ALREADY_OPEN');
  await biz.cmd('inventory.voidCount', { countId: open.result.countId, reason: 'Counting in one step instead' });
  const lead = await biz.staff('Lee Lead', 'manager', ['inventory.view', 'inventory.manage'], null);
  assert.equal((await biz.fail('inventory.countNow', { ingredientId: k.buns, observedQuantity: '5', unit: 'each' }, { as: lead })).status, 403);
  const negative = await biz.fail('inventory.countNow', { ingredientId: k.buns, observedQuantity: '-1', unit: 'each' });
  assert.equal(negative.status >= 400 && negative.status < 500, true, 'a negative count is refused');
  await biz.cmd('inventory.countNow', { ingredientId: k.buns, observedQuantity: '0', unit: 'each' });
  assert.equal((await biz.stock(k.buns))[0], '0.000', 'counting none is a valid count');
});

test('an ingredient says what it used and what was wasted today', async () => {
  const d = (await read((tx) => ingredientDetail(tx, biz.ownerScope, k.buns, {}))) as any;
  // Buns today: one per started burger, and two thrown away stale.
  const started = (await biz.sql(`SELECT count(*)::int AS n FROM preparation_attempts WHERE consumed`))[0].n;
  assert.equal(Number(d.ingredient.usedToday), started);
  assert.equal(Number(d.ingredient.wastedToday), 2);
});

test('a balance is an estimate from the first recipe use after a count until the next count', async () => {
  const own = await world.business('Estimates');
  const o = await burgerKitchen(own);
  const see = <T>(fn: (tx: Parameters<Parameters<typeof withTx>[2]>[0]) => Promise<T>) =>
    withTx(world.app, { businessId: own.businessId, locationId: own.locationId }, fn, { readOnly: true });
  /** What the list and the ingredient's own screen say; they must agree, however short the page. */
  const estimated = async () => {
    const list = ((await see((tx) => inventoryList(tx, own.ownerScope))) as any).ingredients.find((i: any) => i.id === o.beef).estimated;
    const detail = ((await see((tx) => ingredientDetail(tx, own.ownerScope, o.beef, { limit: 1 }))) as any).ingredient.estimated;
    assert.equal(list, detail);
    return list as boolean;
  };
  const grillTask = async (ref: string) => {
    const { orderId } = await own.deliver(own.order(ref, [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]));
    return (await own.tasks(orderId)).find((x) => x.station === 'Grill')!.taskId;
  };
  assert.equal(await estimated(), false, 'only an opening amount so far');
  await own.act('kitchen.startTask', await grillTask('E-1'));
  await own.cmd('inventory.receive', { ingredientId: o.beef, quantity: '1', unit: 'kg' });
  assert.equal(await estimated(), true);

  // An open count settles nothing yet; use while counting is still an estimate afterwards.
  const open = await own.cmd('inventory.openCount', { ingredientId: o.beef });
  assert.equal(await estimated(), true);
  await own.cmd('inventory.voidCount', { countId: open.result.countId, reason: 'Counting in one step' });
  assert.equal(await estimated(), true);
  await own.cmd('inventory.countNow', { ingredientId: o.beef, observedQuantity: '4.8', unit: 'kg' });
  assert.equal(await estimated(), false);

  // A Start that was undone used nothing.
  const task = await grillTask('E-2');
  await own.act('kitchen.startTask', task);
  assert.equal(await estimated(), true);
  await own.act('kitchen.undoStart', task);
  assert.equal(await estimated(), false);

  // A count that finds exactly what was expected settles it as well.
  await own.act('kitchen.startTask', task);
  assert.equal(await estimated(), true);
  const same = await own.cmd('inventory.countNow', { ingredientId: o.beef, observedQuantity: (await own.stock(o.beef))[0], unit: 'kg' });
  assert.equal(same.result.movementId, null);
  assert.equal(await estimated(), false);
});

test('paging through the audit log and the orders shows every entry once, also when many share a time', async () => {
  const own = await world.business('Pages');
  await burgerKitchen(own);
  const counts: Array<Record<string, unknown>> = [];
  for (let i = 0; i < 30; i++) {
    const made = await own.cmd('inventory.createIngredient', { name: `Item ${i}`, baseUnit: 'each' });
    counts.push({ ingredientId: made.result.ingredientId, observedQuantity: '1', unit: 'each' });
  }
  await own.cmd('inventory.countMany', { counts, opening: true });
  for (let i = 0; i < 9; i++) await own.deliver(own.order(`P-${i}`, [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]));
  // Orders placed within one millisecond of each other, and several at the same instant.
  await own.sql(`UPDATE commercial_orders SET placed_at = placed_at + interval '200 microseconds' WHERE location_id = $1 AND display_reference IN ('P-1', 'P-2', 'P-3')`, [
    own.locationId,
  ]);

  type Page = { rows: Array<{ id: string; at: Date }>; next: string | null };
  const lists: Record<string, (before?: string, limit?: number) => Promise<Page>> = {
    audit_events: async (before, limit) => {
      const p = (await withTx(world.app, own, (tx) => audit(tx, own.ownerScope, { limit, before }), { readOnly: true })) as any;
      return { rows: p.events, next: p.nextBefore };
    },
    commercial_orders: async (before, limit) => {
      const p = (await withTx(world.app, own, (tx) => ordersList(tx, own.ownerScope, { limit, before }), { readOnly: true })) as any;
      return { rows: p.orders.map((x: any) => ({ id: x.id, at: x.placedAt })), next: p.nextBefore };
    },
  };
  for (const [table, load] of Object.entries(lists)) {
    const [{ n: total }] = await own.sql(`SELECT count(*)::int AS n FROM ${table} WHERE location_id = $1`, [own.locationId]);
    for (const limit of [1, 4, 20]) {
      const seen: string[] = [];
      let before: string | undefined;
      do {
        const page = await load(before, limit);
        seen.push(...page.rows.map((x) => x.id));
        before = page.next ?? undefined;
      } while (before && seen.length <= total);
      assert.deepEqual([seen.length, new Set(seen).size], [total, total], `${table}, ${limit} at a time`);
    }
    // A screen opened before this version still holds a time only.
    const newest = (await load(undefined, 1)).rows[0]!;
    const older = await load(new Date(newest.at).toISOString(), 100);
    assert.ok(older.rows.every((x) => new Date(x.at) < new Date(newest.at)));
    for (const bad of ['yesterday', '2026-02-31T00:00:00.000Z', '2026-01-01T00:00:00.000Z_7', '2026-01-01T00:00:00.000Z_', "2026-01-01T00:00:00Z'; --"])
      await assert.rejects(load(bad), { code: 'INVALID_CURSOR' });
  }
});
