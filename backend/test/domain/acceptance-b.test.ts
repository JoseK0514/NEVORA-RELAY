// Acceptance B (engine): order changes, cancellations, dispositions, stock rules, counts,
// races, retries, rollback and tenancy. Every scenario gets its own synthetic business with
// 5.000 kg beef and 10 buns; a burger uses 0.150 kg and 1 bun and needs Grill and Assembly.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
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

async function kitchen(label: string): Promise<{ biz: Biz; k: Kitchen }> {
  const biz = await world.business(label);
  const k = await burgerKitchen(biz);
  return { biz, k };
}

/** A released burger order of the given quantity. */
async function burgers(label: string, quantity: string, released = quantity): Promise<Setup> {
  const { biz, k } = await kitchen(label);
  const order = biz.order('B-200', [{ externalItemId: 'item_burger', name: 'Burger', quantity, releasedQuantity: released }]);
  const r = await biz.deliver(order);
  return { biz, k, order, orderId: r.orderId };
}

const stock = async (s: { biz: Biz; k: Kitchen }) => ({ beef: await s.biz.stock(s.k.beef), buns: await s.biz.stock(s.k.buns) });

async function startPortion(s: Setup, portionNo: number, station = 'Grill'): Promise<void> {
  const t = (await s.biz.tasks(s.orderId)).find((x) => x.portionNo === portionNo && x.station === station);
  assert.ok(t, `portion ${portionNo} has a ${station} task`);
  await s.biz.act('kitchen.startTask', t.taskId);
}

/** Start and finish every current task so the run is ready. */
async function finishAll(s: Setup): Promise<void> {
  for (const t of await s.biz.tasks(s.orderId)) {
    if (t.taskState === 'queued') await s.biz.act('kitchen.startTask', t.taskId);
  }
  for (const t of await s.biz.tasks(s.orderId)) {
    if (t.taskState !== 'ready') await s.biz.act('kitchen.readyTask', t.taskId);
  }
}

async function handoff(s: Setup): Promise<void> {
  const run = await s.biz.run(s.orderId);
  await s.biz.cmd('kitchen.handoff', { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion });
}

const openChanges = (s: Setup) => s.biz.sql(`SELECT id, kind, attempt_id FROM order_changes WHERE order_id = $1 AND status = 'open' ORDER BY created_at`, [s.orderId]);
const movements = (s: { biz: Biz }, ingredientId: string) =>
  s.biz.sql('SELECT id, kind, signed_qty FROM stock_movements WHERE ingredient_id = $1 ORDER BY location_sequence', [ingredientId]);
const orderVersion = async (s: Setup) => (await s.biz.sql('SELECT version FROM commercial_orders WHERE id = $1', [s.orderId]))[0].version as number;

// ---------------------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------------------

test('partial and scheduled release: only released quantity becomes kitchen work', async () => {
  const s = await burgers('Partial release', '3', '1');
  assert.equal((await s.biz.tasks(s.orderId)).length, 2, 'one released portion × two stations');
  assert.deepEqual(await stock(s), { beef: ['5.000', '0.150', '4.850'], buns: ['10.000', '1.000', '9.000'] });

  s.order.lines[0]!.releasedQuantity = '2';
  await s.biz.deliver(s.order);
  assert.equal((await s.biz.tasks(s.orderId)).length, 4, 'the second released portion is added; the first is untouched');
  assert.deepEqual((await stock(s)).beef, ['5.000', '0.300', '4.700']);

  // A scheduled line waits: it is known but creates no work until the POS releases it.
  const scheduled = s.biz.order('B-201', [
    { externalItemId: 'item_burger', name: 'Burger', quantity: '1', releasedQuantity: '0', hold: 'scheduled', scheduledFor: '2026-12-24T23:00:00.000Z' },
  ]);
  const r = await s.biz.deliver(scheduled);
  assert.equal((await s.biz.tasks(r.orderId)).length, 0);
  assert.deepEqual((await stock(s)).beef, ['5.000', '0.300', '4.700'], 'a scheduled order reserves nothing');
});

test('duplicate, stale and conflicting revisions never create work or move stock', async () => {
  const s = await burgers('Revisions', '1');
  const before = await stock(s);

  const dup = await s.biz.deliver(s.order, { bump: false });
  assert.equal(dup.status, 'DUPLICATE');

  const stale = structuredClone(s.order);
  stale.revision = 0;
  stale.lines[0]!.quantity = '5';
  stale.lines[0]!.releasedQuantity = '5';
  assert.equal((await s.biz.deliver(stale, { bump: false })).status, 'STALE');

  // Same revision number, different content: surfaced for a person, never guessed.
  const conflicting = structuredClone(s.order);
  conflicting.lines[0]!.quantity = '4';
  conflicting.lines[0]!.releasedQuantity = '4';
  assert.equal((await s.biz.deliver(conflicting, { bump: false })).status, 'AMBIGUOUS');
  const ex = await s.biz.sql(`SELECT type FROM operational_exceptions WHERE order_id = $1 AND status = 'open'`, [s.orderId]);
  assert.deepEqual(
    ex.map((e) => e.type),
    ['AMBIGUOUS_REVISION'],
  );

  assert.deepEqual(await stock(s), before);
  assert.equal((await s.biz.tasks(s.orderId)).length, 2);

  // Reconciliation rediscovering the applied revision is also a no-op.
  assert.equal((await s.biz.deliver(s.order, { bump: false, source: 'reconciliation' })).status, 'DUPLICATE');
});

// ---------------------------------------------------------------------------------------
// Quantity changes
// ---------------------------------------------------------------------------------------

test('quantity increase adds only the new portions and keeps existing work', async () => {
  const s = await burgers('Increase', '1');
  await startPortion(s, 1);
  const startedAttempt = (await s.biz.tasks(s.orderId))[0]!.attemptId;
  assert.deepEqual((await stock(s)).beef, ['4.850', '0.000', '4.850']);

  s.order.lines[0]!.quantity = '3';
  s.order.lines[0]!.releasedQuantity = '3';
  await s.biz.deliver(s.order);

  const tasks = await s.biz.tasks(s.orderId);
  assert.equal(tasks.length, 6, 'three portions × two stations');
  assert.equal(tasks.find((t) => t.portionNo === 1)!.attemptId, startedAttempt, 'the started portion is the same attempt');
  assert.equal(tasks.find((t) => t.portionNo === 1 && t.station === 'Grill')!.taskState, 'preparing');
  assert.deepEqual(await stock(s), { beef: ['4.850', '0.300', '4.550'], buns: ['9.000', '2.000', '7.000'] });
  assert.equal((await openChanges(s)).length, 0);
});

test('quantity reduced before cooking cancels only unstarted portions and releases their reservation', async () => {
  const s = await burgers('Reduce queued', '3');
  assert.deepEqual((await stock(s)).beef, ['5.000', '0.450', '4.550']);

  s.order.lines[0]!.quantity = '1';
  s.order.lines[0]!.releasedQuantity = '1';
  await s.biz.deliver(s.order);

  assert.equal((await s.biz.tasks(s.orderId)).length, 2, 'one portion remains');
  assert.deepEqual(await stock(s), { beef: ['5.000', '0.150', '4.850'], buns: ['10.000', '1.000', '9.000'] });
  assert.equal((await openChanges(s)).length, 0, 'nothing was cooking, so nobody has to decide anything');
  assert.equal((await movements(s, s.k.beef)).filter((m) => m.kind === 'consumption').length, 0);
});

test('quantity reduced after cooking started: the cooked portion needs a decision and stock is not returned', async () => {
  const s = await burgers('Reduce started', '2');
  await startPortion(s, 1);
  await startPortion(s, 2);
  assert.deepEqual(await stock(s), { beef: ['4.700', '0.000', '4.700'], buns: ['8.000', '0.000', '8.000'] });

  s.order.lines[0]!.quantity = '1';
  s.order.lines[0]!.releasedQuantity = '1';
  await s.biz.deliver(s.order);

  const changes = await openChanges(s);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'quantity_reduced');
  assert.deepEqual((await stock(s)).beef, ['4.700', '0.000', '4.700'], 'the POS reducing a quantity never un-cooks food');

  // The run cannot be handed off while the change is unresolved, even with every task ready.
  await finishAll(s);
  const run = await s.biz.run(s.orderId);
  const blocked = await s.biz.fail('kitchen.handoff', { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion });
  assert.equal(blocked.code, 'HANDOFF_BLOCKED');

  // Cancel the extra portion as waste: a classification, not a second deduction.
  const beefMovesBefore = (await movements(s, s.k.beef)).length;
  const bad = await s.biz.fail('kitchen.resolveChange', {
    changeId: changes[0].id,
    decision: 'cancel',
    reason: 'Guest changed their mind',
    expectedOrderVersion: await orderVersion(s),
  });
  assert.equal(bad.code, 'DISPOSITION_REQUIRED');
  await s.biz.cmd('kitchen.resolveChange', {
    changeId: changes[0].id,
    decision: 'cancel',
    disposition: 'waste',
    reason: 'Guest changed their mind',
    expectedOrderVersion: await orderVersion(s),
  });
  assert.deepEqual(await stock(s), { beef: ['4.700', '0.000', '4.700'], buns: ['8.000', '0.000', '8.000'] });
  assert.equal((await movements(s, s.k.beef)).length, beefMovesBefore, 'waste classification posts no stock movement');
  const [disposed] = await s.biz.sql(`SELECT disposition, state FROM preparation_attempts WHERE id = $1`, [changes[0].attempt_id]);
  assert.equal(disposed.state, 'canceled');
  assert.equal(disposed.disposition, 'waste');

  await handoff(s);
  assert.equal((await s.biz.run(s.orderId)).state, 'handed_off');
});

// ---------------------------------------------------------------------------------------
// Modifier changes
// ---------------------------------------------------------------------------------------

async function withExtraPatty(s: { biz: Biz; k: Kitchen }): Promise<void> {
  await s.biz.cmd('config.publishRecipe', {
    recipeId: s.k.recipeId,
    name: 'Classic burger',
    components: [
      { ingredientId: s.k.beef, quantity: '0.150', unit: 'kg' },
      { ingredientId: s.k.buns, quantity: '1', unit: 'each' },
    ],
    modifierRules: [
      { externalModifierId: 'mod_extra_patty', effect: 'adjust', ingredientId: s.k.beef, quantity: '0.150', unit: 'kg', direction: 'add' },
      { externalModifierId: 'mod_no_bun', effect: 'adjust', ingredientId: s.k.buns, quantity: '1', unit: 'each', direction: 'remove' },
      { externalModifierId: 'mod_well_done', effect: 'none' },
    ],
  });
}
const extraPatty = { externalModifierId: 'mod_extra_patty', name: 'Extra patty', quantity: '1' };
const noBun = { externalModifierId: 'mod_no_bun', name: 'No bun', quantity: '1' };

test('modifier change before cooking replaces the frozen recipe and its reservation', async () => {
  const { biz, k } = await kitchen('Modifier queued');
  await withExtraPatty({ biz, k });
  const order = biz.order('B-210', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  const { orderId } = await biz.deliver(order);
  const s: Setup = { biz, k, order, orderId };
  assert.deepEqual(await stock(s), { beef: ['5.000', '0.150', '4.850'], buns: ['10.000', '1.000', '9.000'] });

  order.lines[0]!.modifiers = [extraPatty, noBun];
  await biz.deliver(order);
  assert.deepEqual(await stock(s), { beef: ['5.000', '0.300', '4.700'], buns: ['10.000', '0.000', '10.000'] }, 'extra patty adds beef, no bun removes the bun');
  assert.equal((await openChanges(s)).length, 0);

  await startPortion(s, 1);
  assert.deepEqual(await stock(s), { beef: ['4.700', '0.000', '4.700'], buns: ['10.000', '0.000', '10.000'] });
});

test('modifier change after cooking started: keep or replace is an explicit decision, and a newer POS change supersedes it', async () => {
  const { biz, k } = await kitchen('Modifier started');
  await withExtraPatty({ biz, k });
  const order = biz.order('B-211', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  const { orderId } = await biz.deliver(order);
  const s: Setup = { biz, k, order, orderId };
  await startPortion(s, 1);
  assert.deepEqual((await stock(s)).beef, ['4.850', '0.000', '4.850']);

  order.lines[0]!.modifiers = [extraPatty];
  await biz.deliver(order);
  let changes = await openChanges(s);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'modifier_changed');
  assert.deepEqual((await stock(s)).beef, ['4.850', '0.000', '4.850'], 'consumption is preserved; nothing is silently re-estimated');

  // Retain: an authorized person accepts the already cooked burger for the current order.
  await biz.cmd('kitchen.resolveChange', { changeId: changes[0].id, decision: 'retain', reason: 'Guest is fine with it', expectedOrderVersion: await orderVersion(s) });
  assert.equal((await openChanges(s)).length, 0);

  // A later conflicting POS revision invalidates that decision and asks again.
  order.lines[0]!.modifiers = [extraPatty, noBun];
  await biz.deliver(order);
  changes = await openChanges(s);
  assert.equal(changes.length, 1, 'the newer change needs its own decision');
  const decisions = await biz.sql('SELECT decision, status FROM order_change_decisions WHERE order_id = $1 ORDER BY created_at', [orderId]);
  assert.deepEqual(
    decisions.map((d) => [d.decision, d.status]),
    [['retain', 'superseded']],
  );

  // A decision made on a stale screen is rejected.
  const stale = await biz.fail('kitchen.resolveChange', { changeId: changes[0].id, decision: 'retain', reason: 'Old screen', expectedOrderVersion: (await orderVersion(s)) - 1 });
  assert.equal(stale.code, 'ORDER_VERSION_CONFLICT');

  // Replace before handoff: the first burger stays consumed and is classified; the new one
  // reserves the current recipe (0.300 kg, no bun) and consumes it when it starts.
  await biz.cmd('kitchen.resolveChange', {
    changeId: changes[0].id,
    decision: 'replace',
    disposition: 'staff_meal',
    reason: 'Remade to the new order',
    expectedOrderVersion: await orderVersion(s),
  });
  assert.deepEqual(await stock(s), { beef: ['4.850', '0.300', '4.550'], buns: ['9.000', '0.000', '9.000'] });
  await startPortion(s, 1);
  assert.deepEqual(await stock(s), { beef: ['4.550', '0.000', '4.550'], buns: ['9.000', '0.000', '9.000'] });
  const attempts = await biz.sql(
    'SELECT attempt_number, state, disposition, remake_of_id IS NOT NULL AS remake FROM preparation_attempts WHERE order_id = $1 ORDER BY attempt_number',
    [orderId],
  );
  assert.deepEqual(
    attempts.map((a) => [a.attempt_number, a.state, a.disposition, a.remake]),
    [
      [1, 'canceled', 'staff_meal', false],
      [2, 'preparing', null, true],
    ],
  );
  await finishAll(s);
  await handoff(s);
});

// ---------------------------------------------------------------------------------------
// Cancellations and replacement
// ---------------------------------------------------------------------------------------

test('order cancelled before cooking: reservations are released and a fully cancelled run is not ready', async () => {
  const s = await burgers('Cancel queued', '2');
  const run = await s.biz.run(s.orderId);
  s.order.commercialState = 'canceled';
  await s.biz.deliver(s.order);

  assert.deepEqual(await stock(s), { beef: ['5.000', '0.000', '5.000'], buns: ['10.000', '0.000', '10.000'] });
  assert.equal((await s.biz.tasks(s.orderId)).length, 0);
  const after = await s.biz.run(s.orderId);
  assert.equal(after.state, 'canceled', 'a run with nothing left to serve is cancelled, never ready');
  const [o] = await s.biz.sql('SELECT kitchen_state FROM commercial_orders WHERE id = $1', [s.orderId]);
  assert.equal(o.kitchen_state, 'canceled');
  const rejected = await s.biz.fail('kitchen.handoff', { runId: run.runId, expectedOrderVersion: after.orderVersion, expectedRunVersion: after.runVersion });
  assert.ok(['HANDOFF_BLOCKED', 'RUN_CLOSED', 'RUN_NOT_OPEN'].includes(rejected.code), `handoff of a cancelled run is rejected (${rejected.code})`);
  assert.equal((await s.biz.sql('SELECT 1 FROM handoffs WHERE order_id = $1', [s.orderId])).length, 0);
});

test('order cancelled after cooking: prepared food stays consumed and gets a disposition', async () => {
  const s = await burgers('Cancel prepared', '1');
  await startPortion(s, 1);
  s.order.lines[0]!.canceled = true;
  await s.biz.deliver(s.order);

  const changes = await openChanges(s);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'line_canceled');
  assert.deepEqual((await stock(s)).beef, ['4.850', '0.000', '4.850']);

  await s.biz.cmd('kitchen.resolveChange', {
    changeId: changes[0].id,
    decision: 'cancel',
    disposition: 'comped',
    reason: 'Cancelled at the table',
    expectedOrderVersion: await orderVersion(s),
  });
  assert.deepEqual(await stock(s), { beef: ['4.850', '0.000', '4.850'], buns: ['9.000', '0.000', '9.000'] }, 'cancelling prepared food returns nothing to stock');
  assert.equal((await s.biz.run(s.orderId)).state, 'canceled');
  const [rec] = await s.biz.sql('SELECT disposition FROM preparation_attempts WHERE order_id = $1', [s.orderId]);
  assert.equal(rec.disposition, 'comped');
});

test('remake before handoff: the first attempt stays consumed, the remake consumes again, one handoff', async () => {
  const s = await burgers('Remake', '1');
  await startPortion(s, 1);
  const first = (await s.biz.tasks(s.orderId))[0]!;

  const cook = await s.biz.staff('Cory Cook', 'kitchen', ['kitchen.work'], [s.k.grill]);
  const denied = await s.biz.fail(
    'kitchen.remake',
    {
      attemptId: first.attemptId,
      reason: 'Dropped',
      disposition: 'waste',
      expectedOrderVersion: first.orderVersion,
      expectedRunVersion: first.runVersion,
      expectedAttemptVersion: first.attemptVersion + 1,
    },
    { as: cook },
  );
  assert.equal(denied.code, 'PERMISSION_DENIED', 'a cook cannot authorize a remake');

  const fresh = (await s.biz.tasks(s.orderId))[0]!;
  await s.biz.cmd('kitchen.remake', {
    attemptId: fresh.attemptId,
    reason: 'Dropped on the floor',
    disposition: 'waste',
    expectedOrderVersion: fresh.orderVersion,
    expectedRunVersion: fresh.runVersion,
    expectedAttemptVersion: fresh.attemptVersion,
  });
  assert.deepEqual(await stock(s), { beef: ['4.850', '0.150', '4.700'], buns: ['9.000', '1.000', '8.000'] });
  await finishAll(s);
  assert.deepEqual(await stock(s), { beef: ['4.700', '0.000', '4.700'], buns: ['8.000', '0.000', '8.000'] });
  await handoff(s);
  assert.equal((await s.biz.sql('SELECT 1 FROM handoffs WHERE order_id = $1', [s.orderId])).length, 1);
  assert.equal((await s.biz.sql('SELECT 1 FROM fulfillment_runs WHERE order_id = $1', [s.orderId])).length, 1, 'a remake before handoff stays in the same run');
});

test('a cook reports a dropped burger at their own station: two burgers and one remake use three portions, never four', async () => {
  const s = await burgers('Cook mistake', '2');
  const grill = await s.biz.staff('Gary Grill', 'kitchen', ['kitchen.work'], [s.k.grill]);
  const assembly = await s.biz.staff('Ana Assembly', 'kitchen', ['kitchen.work'], [s.k.assembly]);
  const mistake = async (kind: string, as: Scope, portionNo = 1) => {
    const t = (await s.biz.tasks(s.orderId)).find((x) => x.portionNo === portionNo)!;
    return {
      attemptId: t.attemptId,
      payload: { attemptId: t.attemptId, kind, expectedOrderVersion: t.orderVersion, expectedRunVersion: t.runVersion, expectedAttemptVersion: t.attemptVersion },
      as,
    };
  };

  // Nothing has been started: there is nothing to remake, and nothing moves.
  const early = await mistake('dropped', grill);
  assert.equal((await s.biz.fail('kitchen.reportMistake', early.payload, { as: grill })).code, 'NOTHING_TO_REMAKE');

  // Grill starts both burgers: two portions used.
  for (const t of (await s.biz.tasks(s.orderId)).filter((x) => x.station === 'Grill')) await s.biz.act('kitchen.startTask', t.taskId, { as: grill });
  assert.deepEqual(await stock(s), { beef: ['4.700', '0.000', '4.700'], buns: ['8.000', '0.000', '8.000'] });

  // Assembly has not touched the burger, so it is not Assembly's mistake to report.
  const notMine = await mistake('dropped', assembly);
  assert.equal((await s.biz.fail('kitchen.reportMistake', notMine.payload, { as: assembly })).code, 'NOTHING_TO_REMAKE');
  // Only the two fixed reasons are accepted.
  const other = await mistake('guest_changed_mind', grill);
  assert.equal((await s.biz.fail('kitchen.reportMistake', other.payload, { as: grill })).code, 'INVALID_PAYLOAD');
  assert.deepEqual(await stock(s), { beef: ['4.700', '0.000', '4.700'], buns: ['8.000', '0.000', '8.000'] }, 'a refused report moves nothing');

  // Grill drops the first burger. The dropped one stays used; its remake is reserved, not yet used.
  const drop = await mistake('dropped', grill);
  const receipt = await s.biz.cmd('kitchen.reportMistake', drop.payload, { as: grill });
  assert.equal((receipt.result as any).replacedAttemptId, drop.attemptId);
  assert.deepEqual(await stock(s), { beef: ['4.700', '0.150', '4.550'], buns: ['8.000', '1.000', '7.000'] });
  const [old] = await s.biz.sql('SELECT state, disposition, canceled_reason, consumed FROM preparation_attempts WHERE id = $1', [drop.attemptId]);
  assert.deepEqual(old, { state: 'canceled', disposition: 'waste', canceled_reason: 'Dropped', consumed: true });
  const waste = await s.biz.sql('SELECT classification, reason, actor_user_id FROM inventory_dispositions WHERE attempt_id = $1', [drop.attemptId]);
  assert.deepEqual(waste, [{ classification: 'waste', reason: 'Dropped', actor_user_id: grill.userId }], 'the dropped burger is recorded as waste, by the cook who reported it');

  // The same report sent again (stale screen, second tap) is refused and moves nothing.
  const again = await s.biz.fail('kitchen.reportMistake', drop.payload, { as: grill });
  assert.ok(
    ['ORDER_VERSION_CONFLICT', 'RUN_VERSION_CONFLICT', 'ATTEMPT_VERSION_CONFLICT', 'ATTEMPT_NOT_CURRENT'].includes(again.code),
    `a repeated report is refused (${again.code})`,
  );
  assert.deepEqual(await stock(s), { beef: ['4.700', '0.150', '4.550'], buns: ['8.000', '1.000', '7.000'] });

  // The remake is cooked and the order goes out once: three portions used in total.
  await finishAll(s);
  assert.deepEqual(await stock(s), { beef: ['4.550', '0.000', '4.550'], buns: ['7.000', '0.000', '7.000'] });
  await handoff(s);
  const used = await s.biz.sql('SELECT 1 FROM preparation_attempts WHERE order_id = $1 AND consumed', [s.orderId]);
  assert.equal(used.length, 3, 'two burgers and one remake: three portions used stock');
  assert.equal((await movements(s, s.k.beef)).filter((m) => m.kind === 'consumption').length, 3);
  assert.equal((await s.biz.sql('SELECT 1 FROM handoffs WHERE order_id = $1', [s.orderId])).length, 1);
});

test('a cook cannot report a mistake for a station they are not assigned to', async () => {
  const s = await burgers('Cook mistake scope', '1');
  await startPortion(s, 1, 'Grill');
  const { biz: otherBiz, k: otherK } = await kitchen('Cook mistake elsewhere');
  const outsider = await otherBiz.staff('Olga Outside', 'kitchen', ['kitchen.work'], [otherK.grill]);
  const t = (await s.biz.tasks(s.orderId))[0]!;
  const payload = { attemptId: t.attemptId, kind: 'dropped', expectedOrderVersion: t.orderVersion, expectedRunVersion: t.runVersion, expectedAttemptVersion: t.attemptVersion };
  const refused = await otherBiz.fail('kitchen.reportMistake', payload, { as: outsider });
  assert.ok(['NOT_FOUND', 'STATION_NOT_ASSIGNED'].includes(refused.code), `another business cannot reach this portion (${refused.code})`);
  // Someone at this location without a station on the portion is refused by station scope.
  const [fryer] = await s.biz.sql<{ id: string }>(`INSERT INTO stations (business_id, location_id, label, sort_order) VALUES ($1, $2, 'Fryer', 9) RETURNING id`, [
    s.biz.businessId,
    s.biz.locationId,
  ]);
  const fry = await s.biz.staff('Finn Fryer', 'kitchen', ['kitchen.work'], [fryer!.id]);
  assert.equal((await s.biz.fail('kitchen.reportMistake', payload, { as: fry })).code, 'STATION_NOT_ASSIGNED');
  assert.deepEqual(await stock(s), { beef: ['4.850', '0.000', '4.850'], buns: ['9.000', '0.000', '9.000'] });
});

test('payment-only refund changes nothing in the kitchen or in stock; a late item change after handoff becomes a review', async () => {
  const s = await burgers('Refund', '1');
  await finishAll(s);
  await handoff(s);
  const before = await stock(s);

  s.order.paymentState = 'refunded';
  s.order.commercialState = 'completed';
  const refund = await s.biz.deliver(s.order);
  assert.equal(refund.kitchenChanged, false);
  assert.deepEqual(await stock(s), before, 'a refund never restores ingredients');
  assert.equal((await openChanges(s)).length, 0);
  assert.equal((await s.biz.sql(`SELECT 1 FROM operational_exceptions WHERE order_id = $1 AND status = 'open'`, [s.orderId])).length, 0);
  const [o] = await s.biz.sql('SELECT kitchen_state, payment_state FROM commercial_orders WHERE id = $1', [s.orderId]);
  assert.deepEqual([o.kitchen_state, o.payment_state], ['handed_off', 'refunded'], 'payment state never replaces kitchen state');

  // The POS edits the item after it was handed off: history is kept and a person reviews it.
  s.order.lines[0]!.quantity = '2';
  s.order.lines[0]!.releasedQuantity = '2';
  await s.biz.deliver(s.order);
  assert.deepEqual(await stock(s), before, 'no work and no reservation appear on their own after handoff');
  const changes = await openChanges(s);
  assert.equal(changes[0]?.kind, 'late_change_after_handoff');
  const ex = await s.biz.sql(`SELECT type FROM operational_exceptions WHERE order_id = $1 AND status = 'open'`, [s.orderId]);
  assert.deepEqual(
    ex.map((e) => e.type),
    ['LATE_CHANGE_AFTER_HANDOFF'],
  );
  await s.biz.cmd('kitchen.resolveChange', { changeId: changes[0].id, decision: 'dismiss', reason: 'Server keyed it by mistake', expectedOrderVersion: await orderVersion(s) });
  assert.equal((await s.biz.sql(`SELECT 1 FROM operational_exceptions WHERE order_id = $1 AND status = 'open'`, [s.orderId])).length, 0);
  assert.equal((await s.biz.sql('SELECT 1 FROM handoffs WHERE order_id = $1', [s.orderId])).length, 1, 'the original handoff is untouched');
});

// ---------------------------------------------------------------------------------------
// Recipes, units and coverage
// ---------------------------------------------------------------------------------------

test('released demand keeps the recipe version it was frozen with when the recipe changes', async () => {
  const s = await burgers('Frozen recipe', '1');
  await s.biz.cmd('config.publishRecipe', {
    recipeId: s.k.recipeId,
    name: 'Classic burger',
    components: [
      { ingredientId: s.k.beef, quantity: '0.200', unit: 'kg' },
      { ingredientId: s.k.buns, quantity: '1', unit: 'each' },
    ],
  });
  assert.deepEqual((await stock(s)).beef, ['5.000', '0.150', '4.850'], 'the open ticket still reserves the old 0.150 kg');
  await startPortion(s, 1);
  assert.deepEqual((await stock(s)).beef, ['4.850', '0.000', '4.850'], 'and consumes the old 0.150 kg');

  const next = s.biz.order('B-221', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  await s.biz.deliver(next);
  assert.deepEqual((await stock(s)).beef, ['4.850', '0.200', '4.650'], 'a new ticket uses the new version');
  const versions = await s.biz.sql(
    `SELECT a.snapshot->'recipe'->>'versionNumber' AS v FROM preparation_attempts a JOIN commercial_orders o ON o.id = a.order_id WHERE o.location_id = $1 ORDER BY a.created_at`,
    [s.biz.locationId],
  );
  assert.deepEqual(
    versions.map((r) => r.v),
    ['1', '2'],
  );
});

test('pack conversions, fractional quantities and invalid units', async () => {
  const { biz, k } = await kitchen('Units');
  await biz.cmd('inventory.setConversion', { ingredientId: k.buns, fromUnit: 'case', basePerUnit: '12' });
  const received = await biz.cmd('inventory.receive', { ingredientId: k.buns, quantity: '2', unit: 'case' });
  assert.equal(Number(received.result.baseQuantity), 24);
  assert.deepEqual(await biz.stock(k.buns), ['34.000', '0.000', '34.000']);

  await biz.cmd('inventory.receive', { ingredientId: k.buns, quantity: '0.5', unit: 'case' });
  assert.deepEqual(await biz.stock(k.buns), ['40.000', '0.000', '40.000'], 'half a case is six buns');

  await biz.cmd('inventory.receive', { ingredientId: k.beef, quantity: '250', unit: 'g' });
  assert.deepEqual(await biz.stock(k.beef), ['5.250', '0.000', '5.250'], 'grams convert exactly to kilograms');

  // Mass cannot be received into a count ingredient without an approved factor.
  const wrongDimension = await biz.fail('inventory.receive', { ingredientId: k.buns, quantity: '1', unit: 'kg' });
  assert.equal(wrongDimension.status, 422);
  const unknownUnit = await biz.fail('inventory.receive', { ingredientId: k.beef, quantity: '1', unit: 'box' });
  assert.equal(unknownUnit.status, 422);
  for (const quantity of ['-1', '0', 'abc', '1e3', '1.0000001', 'NaN']) {
    const bad = await biz.fail('inventory.receive', { ingredientId: k.beef, quantity, unit: 'kg' });
    assert.ok(bad.status === 400 || bad.status === 422, `quantity ${quantity} is rejected (${bad.status})`);
  }
  assert.deepEqual(await biz.stock(k.beef), ['5.250', '0.000', '5.250'], 'rejected entries change nothing');
});

test('weighed items reserve and consume the exact fractional quantity', async () => {
  const { biz, k } = await kitchen('Weighed');
  const brisket = (await biz.cmd('inventory.createIngredient', { name: 'Brisket', baseUnit: 'kg', openingQuantity: '3.000' })).result.ingredientId as string;
  const recipeId = (await biz.cmd('config.publishRecipe', { name: 'Brisket by weight', components: [{ ingredientId: brisket, quantity: '1', unit: 'kg' }] })).result
    .recipeId as string;
  const item = await biz.menuItem('item_brisket', 'Brisket by weight', { quantityKind: 'weighed' });
  await biz.cmd('config.mapMenuItem', { menuItemId: item, recipeId, stationIds: [k.grill], quantityKind: 'weighed' });

  const order = biz.order('B-230', [{ externalItemId: 'item_brisket', name: 'Brisket by weight', quantity: '0.350' }]);
  const { orderId } = await biz.deliver(order);
  assert.deepEqual(await biz.stock(brisket), ['3.000', '0.350', '2.650']);
  const tasks = await biz.tasks(orderId);
  assert.equal(tasks.length, 1, 'a weighed line is one portion, not 0.35 portions');
  await biz.act('kitchen.startTask', tasks[0]!.taskId);
  assert.deepEqual(await biz.stock(brisket), ['2.650', '0.000', '2.650']);
});

test('missing recipe and unmapped modifier are flagged as incomplete estimates, never guessed', async () => {
  const { biz, k } = await kitchen('Coverage');
  const special = await biz.menuItem('item_special', 'Chef special');
  await biz.cmd('config.mapMenuItem', { menuItemId: special, stationIds: [k.grill] });

  const order = biz.order('B-240', [
    { externalItemId: 'item_special', name: 'Chef special', quantity: '1' },
    { externalItemId: 'item_burger', name: 'Burger', quantity: '1', modifiers: [{ externalModifierId: 'mod_mystery', name: 'Mystery sauce', quantity: '1' }] },
  ]);
  const { orderId } = await biz.deliver(order);
  const coverage = await biz.sql(`SELECT a.snapshot->>'itemName' AS item, a.coverage FROM preparation_attempts a WHERE a.order_id = $1 ORDER BY 1`, [orderId]);
  assert.deepEqual(
    coverage.map((c) => [c.item, c.coverage]),
    [
      ['Burger', 'unmapped_modifier'],
      ['Chef special', 'missing_recipe'],
    ],
  );
  const types = (await biz.sql(`SELECT type FROM operational_exceptions WHERE order_id = $1 AND status = 'open' ORDER BY type`, [orderId])).map((e) => e.type);
  assert.deepEqual(types, ['MISSING_RECIPE', 'UNMAPPED_MODIFIER']);
  // The burger's known base recipe is still reserved; the special reserves nothing.
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.150', '4.850']);

  // The kitchen can still cook: an accepted order is never blocked by a missing estimate.
  for (const t of await biz.tasks(orderId)) if (t.station === 'Grill') await biz.act('kitchen.startTask', t.taskId);
  assert.deepEqual(await biz.stock(k.beef), ['4.850', '0.000', '4.850']);
});

test('low and negative stock warn a manager and never reject an accepted order', async () => {
  const biz = await world.business('Negative');
  const grill = (await biz.cmd('config.createStation', { label: 'Grill' })).result.stationId as string;
  const beef = (await biz.cmd('inventory.createIngredient', { name: 'Ground beef', baseUnit: 'kg', openingQuantity: '0.200', lowStockThreshold: '1.000' })).result
    .ingredientId as string;
  const recipeId = (await biz.cmd('config.publishRecipe', { name: 'Patty', components: [{ ingredientId: beef, quantity: '0.150', unit: 'kg' }] })).result.recipeId as string;
  const item = await biz.menuItem('item_burger', 'Burger');
  await biz.cmd('config.mapMenuItem', { menuItemId: item, recipeId, stationIds: [grill] });

  const order = biz.order('B-250', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '2' }]);
  const { orderId } = await biz.deliver(order);
  assert.deepEqual(await biz.stock(beef), ['0.200', '0.300', '-0.100'], 'available goes negative; the order is still accepted');
  const open = async () => (await biz.sql(`SELECT type FROM operational_exceptions WHERE location_id = $1 AND status = 'open'`, [biz.locationId])).map((e) => e.type);
  assert.deepEqual(await open(), ['NEGATIVE_STOCK']);

  for (const t of await biz.tasks(orderId)) await biz.act('kitchen.startTask', t.taskId);
  assert.deepEqual(await biz.stock(beef), ['-0.100', '0.000', '-0.100'], 'on hand goes negative rather than refusing to cook');
  assert.deepEqual(await open(), ['NEGATIVE_STOCK'], 'one warning per ingredient, not one per ticket');

  // A delivery brings it back; the warning clears on its own.
  await biz.cmd('inventory.receive', { ingredientId: beef, quantity: '2', unit: 'kg' });
  assert.deepEqual(await biz.stock(beef), ['1.900', '0.000', '1.900']);
  assert.deepEqual(await open(), []);
});

// ---------------------------------------------------------------------------------------
// Journal: spoilage, corrections, counts
// ---------------------------------------------------------------------------------------

test('spoilage is its own movement; corrections are linked entries and history is append-only', async () => {
  const { biz, k } = await kitchen('Journal');
  const spoil = await biz.cmd('inventory.recordSpoilage', { ingredientId: k.beef, quantity: '0.400', unit: 'kg', reason: 'Left out overnight' });
  assert.deepEqual(await biz.stock(k.beef), ['4.600', '0.000', '4.600']);

  const receipt = await biz.cmd('inventory.receive', { ingredientId: k.beef, quantity: '10', unit: 'kg', note: 'Typo: should be 1' });
  assert.deepEqual(await biz.stock(k.beef), ['14.600', '0.000', '14.600']);
  const fix = await biz.cmd('inventory.correctMovement', { movementId: receipt.result.movementId, reason: 'Entered 10 instead of 1' });
  assert.deepEqual(await biz.stock(k.beef), ['4.600', '0.000', '4.600']);
  assert.equal(fix.result.correctsMovementId, receipt.result.movementId);

  const again = await biz.fail('inventory.correctMovement', { movementId: receipt.result.movementId, reason: 'Second try' });
  assert.equal(again.code, 'ALREADY_CORRECTED');
  assert.deepEqual(await biz.stock(k.beef), ['4.600', '0.000', '4.600']);

  const rows = await biz.sql('SELECT id, kind, signed_qty, corrects_movement_id, actor_user_id, reason FROM stock_movements WHERE ingredient_id = $1 ORDER BY location_sequence', [
    k.beef,
  ]);
  assert.deepEqual(
    rows.map((r) => [r.kind, Number(r.signed_qty)]),
    [
      ['opening', 5],
      ['spoilage', -0.4],
      ['receipt', 10],
      ['correction', -10],
    ],
  );
  assert.equal(rows[3].corrects_movement_id, receipt.result.movementId, 'the reversal points at the entry it corrects');
  assert.equal(rows[2].reason, 'Typo: should be 1', 'the original entry is unchanged');
  assert.ok(
    rows.every((r) => r.actor_user_id),
    'every entry names who made it',
  );
  assert.equal(spoil.result.movementId, rows[1].id);

  // The runtime role cannot rewrite or delete journal rows, whatever the application does.
  await assert.rejects(world.app.query('UPDATE stock_movements SET signed_qty = 0 WHERE id = $1', [rows[0].id]), /permission denied|row-level security/i);
  await assert.rejects(world.app.query('DELETE FROM stock_movements WHERE id = $1', [rows[0].id]), /permission denied|row-level security/i);

  // Consumption is corrected with a count, not by reversing a ticket.
  const order = biz.order('B-260', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '1' }]);
  const { orderId } = await biz.deliver(order);
  await biz.act('kitchen.startTask', (await biz.tasks(orderId))[0]!.taskId);
  const [use] = await biz.sql(`SELECT id FROM stock_movements WHERE ingredient_id = $1 AND kind = 'consumption'`, [k.beef]);
  assert.equal((await biz.fail('inventory.correctMovement', { movementId: use.id, reason: 'Undo the ticket' })).code, 'NOT_CORRECTABLE');
});

test('count during service: 5.000 expected at cutoff, 4.800 observed, 1.000 received before finalizing → 5.800 with reservations preserved', async () => {
  const s = await burgers('Count', '1'); // one burger released: 0.150 kg reserved, nothing consumed
  assert.deepEqual((await stock(s)).beef, ['5.000', '0.150', '4.850']);

  const opened = await s.biz.cmd('inventory.openCount', { ingredientId: s.k.beef });
  assert.equal(Number(opened.result.expectedAtCutoff), 5);
  const countId = opened.result.countId as string;
  assert.equal((await s.biz.fail('inventory.openCount', { ingredientId: s.k.beef })).code, 'COUNT_ALREADY_OPEN');
  assert.equal((await s.biz.fail('inventory.finalizeCount', { countId })).code, 'COUNT_NOT_RECORDED');

  await s.biz.cmd('inventory.recordCount', { countId, observedQuantity: '4.800', unit: 'kg', timing: 'confirmed' });
  // A delivery arrives after the cutoff and before the count is finalized.
  await s.biz.cmd('inventory.receive', { ingredientId: s.k.beef, quantity: '1.000', unit: 'kg' });
  assert.deepEqual((await stock(s)).beef, ['6.000', '0.150', '5.850']);

  const done = await s.biz.cmd('inventory.finalizeCount', { countId });
  assert.equal(done.result.status, 'finalized');
  assert.equal(Number(done.result.adjustment), -0.2);
  assert.deepEqual((await stock(s)).beef, ['5.800', '0.150', '5.650'], 'the later delivery is kept and the open reservation is untouched');

  // Finalizing twice posts nothing more — as a new command or as a retry of the first.
  const moves = (await movements(s, s.k.beef)).length;
  assert.equal((await s.biz.fail('inventory.finalizeCount', { countId })).code, 'COUNT_ALREADY_FINALIZED');
  assert.equal((await movements(s, s.k.beef)).length, moves);
  assert.deepEqual((await stock(s)).beef, ['5.800', '0.150', '5.650']);
  const adjustments = (await movements(s, s.k.beef)).filter((m) => m.kind === 'count_adjustment');
  assert.equal(adjustments.length, 1);
  assert.equal(Number(adjustments[0].signed_qty), -0.2);
});

test('count with ambiguous timing, or a ledger corrected mid-count, becomes “needs recount” with no adjustment', async () => {
  const { biz, k } = await kitchen('Recount');
  const a = (await biz.cmd('inventory.openCount', { ingredientId: k.beef })).result.countId as string;
  await biz.cmd('inventory.recordCount', { countId: a, observedQuantity: '4.5', unit: 'kg', timing: 'ambiguous' });
  const r1 = await biz.cmd('inventory.finalizeCount', { countId: a });
  assert.equal(r1.result.status, 'needs_recount');
  assert.equal(r1.result.adjustment, null);
  assert.deepEqual(await biz.stock(k.beef), ['5.000', '0.000', '5.000'], 'no invented adjustment');

  const receipt = await biz.cmd('inventory.receive', { ingredientId: k.buns, quantity: '5', unit: 'each' });
  const b = (await biz.cmd('inventory.openCount', { ingredientId: k.buns })).result.countId as string;
  await biz.cmd('inventory.recordCount', { countId: b, observedQuantity: '15', unit: 'each', timing: 'confirmed' });
  await biz.cmd('inventory.correctMovement', { movementId: receipt.result.movementId, reason: 'Delivery went to the other site' });
  const r2 = await biz.cmd('inventory.finalizeCount', { countId: b });
  assert.equal(r2.result.status, 'needs_recount', 'the expected quantity at cutoff is no longer reliable');
  assert.deepEqual(await biz.stock(k.buns), ['10.000', '0.000', '10.000']);
});

// ---------------------------------------------------------------------------------------
// Races, retries and rollback
// ---------------------------------------------------------------------------------------

test('two stations starting the same burger at the same moment consume its recipe once', async () => {
  const s = await burgers('Race start', '1');
  const [grill, assembly] = await s.biz.tasks(s.orderId);
  const payload = (t: typeof grill) => ({ taskId: t!.taskId, expectedOrderVersion: t!.orderVersion, expectedRunVersion: t!.runVersion, expectedAttemptVersion: t!.attemptVersion });
  const results = await Promise.allSettled([s.biz.cmd('kitchen.startTask', payload(grill)), s.biz.cmd('kitchen.startTask', payload(assembly))]);
  const applied = results.filter((r) => r.status === 'fulfilled');
  assert.ok(applied.length >= 1, 'at least one start is applied');
  for (const r of results) {
    if (r.status === 'rejected') assert.match((r.reason as { code: string }).code, /VERSION_CONFLICT/, 'the loser is told its screen is out of date');
  }
  assert.deepEqual(await stock(s), { beef: ['4.850', '0.000', '4.850'], buns: ['9.000', '0.000', '9.000'] });
  assert.equal((await movements(s, s.k.beef)).filter((m) => m.kind === 'consumption').length, 1);
});

test('the same start sent twice at once (double tap, two connections) is applied once', async () => {
  const s = await burgers('Race duplicate', '1');
  const t = (await s.biz.tasks(s.orderId))[0]!;
  const payload = { taskId: t.taskId, expectedOrderVersion: t.orderVersion, expectedRunVersion: t.runVersion, expectedAttemptVersion: t.attemptVersion };
  const commandId = `cmd_${randomUUID()}`;
  const [a, b] = await Promise.all([s.biz.cmd('kitchen.startTask', payload, { commandId }), s.biz.cmd('kitchen.startTask', payload, { commandId })]);
  assert.deepEqual([a.replayed, b.replayed].sort(), [false, true]);
  assert.equal(a.eventCursor, b.eventCursor, 'both callers get the original outcome');
  assert.deepEqual((await stock(s)).beef, ['4.850', '0.000', '4.850']);
});

test('lost response: retrying with the same command ID returns the original outcome; reusing the ID for something else is rejected', async () => {
  const { biz, k } = await kitchen('Retry');
  const commandId = `cmd_${randomUUID()}`;
  const first = await biz.cmd('inventory.receive', { ingredientId: k.beef, quantity: '1', unit: 'kg' }, { commandId });
  const retry = await biz.cmd('inventory.receive', { ingredientId: k.beef, quantity: '1', unit: 'kg' }, { commandId });
  assert.equal(first.replayed, false);
  assert.equal(retry.replayed, true);
  assert.deepEqual(retry.result, first.result);
  assert.equal(new Date(retry.committedAt).toISOString(), new Date(first.committedAt).toISOString(), 'the replay reports the original commit time');
  assert.deepEqual(await biz.stock(k.beef), ['6.000', '0.000', '6.000'], 'received once');

  const changed = await biz.fail('inventory.receive', { ingredientId: k.beef, quantity: '2', unit: 'kg' }, { commandId });
  assert.equal(changed.code, 'IDEMPOTENCY_KEY_REUSED');
  const otherType = await biz.fail('inventory.recordSpoilage', { ingredientId: k.beef, quantity: '1', unit: 'kg', reason: 'Reused id' }, { commandId });
  assert.equal(otherType.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.deepEqual(await biz.stock(k.beef), ['6.000', '0.000', '6.000']);
});

test('a failure at any point inside a command rolls everything back, and the retry then applies it once', async () => {
  for (const point of ['after-kitchen-before-stock', 'after-handler', 'before-commit']) {
    const s = await burgers(`Fault ${point}`, '1');
    const t = (await s.biz.tasks(s.orderId))[0]!;
    const payload = { taskId: t.taskId, expectedOrderVersion: t.orderVersion, expectedRunVersion: t.runVersion, expectedAttemptVersion: t.attemptVersion };
    const commandId = `cmd_${randomUUID()}`;
    const [seqBefore] = await s.biz.sql('SELECT last_sequence FROM location_runtime WHERE location_id = $1', [s.biz.locationId]);

    world.faults.at = point;
    await assert.rejects(s.biz.cmd('kitchen.startTask', payload, { commandId }), /injected fault/);

    assert.deepEqual(await stock(s), { beef: ['5.000', '0.150', '4.850'], buns: ['10.000', '1.000', '9.000'] }, `${point}: stock untouched`);
    assert.equal((await s.biz.tasks(s.orderId))[0]!.taskState, 'queued', `${point}: the task is still queued`);
    assert.equal((await s.biz.sql('SELECT 1 FROM command_receipts WHERE command_id = $1', [commandId])).length, 0, `${point}: no receipt`);
    assert.equal(
      (await s.biz.sql(`SELECT 1 FROM audit_events WHERE location_id = $1 AND action = 'kitchen.task.started'`, [s.biz.locationId])).length,
      0,
      `${point}: no audit entry`,
    );
    const [seqAfter] = await s.biz.sql('SELECT last_sequence FROM location_runtime WHERE location_id = $1', [s.biz.locationId]);
    assert.equal(seqAfter.last_sequence, seqBefore.last_sequence, `${point}: no event was published`);

    const retry = await s.biz.cmd('kitchen.startTask', payload, { commandId });
    assert.equal(retry.replayed, false);
    assert.deepEqual((await stock(s)).beef, ['4.850', '0.000', '4.850'], `${point}: the retry applies exactly once`);
  }
});

// ---------------------------------------------------------------------------------------
// Tenancy and permissions
// ---------------------------------------------------------------------------------------

test('a person from another business, station or role cannot see or act on this kitchen', async () => {
  const s = await burgers('Tenant A', '1');
  const other = await kitchen('Tenant B');
  const [grillTask, assemblyTask] = await s.biz.tasks(s.orderId);
  const payload = (t: typeof grillTask) => ({
    taskId: t!.taskId,
    expectedOrderVersion: t!.orderVersion,
    expectedRunVersion: t!.runVersion,
    expectedAttemptVersion: t!.attemptVersion,
  });

  // Another business's owner, acting in their own location, cannot reach this task or this ingredient.
  const crossTask = await other.biz.fail('kitchen.startTask', payload(grillTask));
  assert.equal(crossTask.code, 'NOT_FOUND');
  const crossStock = await other.biz.fail('inventory.receive', { ingredientId: s.k.beef, quantity: '1', unit: 'kg' });
  assert.equal(crossStock.code, 'NOT_FOUND');
  // …and cannot point their session at this location either.
  const forged: Scope = { ...other.biz.ownerScope, locationId: s.biz.locationId };
  const forgedResult = await s.biz.fail('kitchen.startTask', payload(grillTask), { as: forged });
  assert.ok(['NOT_FOUND', 'PERMISSION_DENIED'].includes(forgedResult.code), `forged location is refused (${forgedResult.code})`);

  // A grill cook cannot work Assembly's task.
  const grillCook = await s.biz.staff('Gia Grill', 'kitchen', ['kitchen.work'], [s.k.grill]);
  assert.equal((await s.biz.fail('kitchen.startTask', payload(assemblyTask), { as: grillCook })).code, 'STATION_NOT_ASSIGNED');
  // A cook cannot hand off, receive stock or change configuration.
  const run = await s.biz.run(s.orderId);
  assert.equal(
    (await s.biz.fail('kitchen.handoff', { runId: run.runId, expectedOrderVersion: run.orderVersion, expectedRunVersion: run.runVersion }, { as: grillCook })).code,
    'PERMISSION_DENIED',
  );
  assert.equal((await s.biz.fail('inventory.receive', { ingredientId: s.k.beef, quantity: '1', unit: 'kg' }, { as: grillCook })).code, 'PERMISSION_DENIED');
  assert.equal((await s.biz.fail('config.createStation', { label: 'Secret' }, { as: grillCook })).code, 'PERMISSION_DENIED');
  // A support account has no access unless it is granted.
  const support = await s.biz.staff('Sam Support', 'support', []);
  assert.equal((await s.biz.fail('inventory.receive', { ingredientId: s.k.beef, quantity: '1', unit: 'kg' }, { as: support })).code, 'PERMISSION_DENIED');

  assert.deepEqual(await stock(s), { beef: ['5.000', '0.150', '4.850'], buns: ['10.000', '1.000', '9.000'] }, 'none of the refused actions changed anything');
  assert.deepEqual(await stock(other), { beef: ['5.000', '0.000', '5.000'], buns: ['10.000', '0.000', '10.000'] });
});

test('someone removed while their command was on its way is told the place is gone, not that they were signed out', async () => {
  const own = await world.business('Removed');
  const mia = await own.staff('Mia Manager', 'manager', ['config.manage'], null);
  await own.cmd('config.createStation', { label: 'Before' }, { as: mia });
  // Their access was read just before it ended, and their sign-in still opens another restaurant.
  await own.sql(`UPDATE memberships SET status = 'revoked' WHERE id = $1`, [mia.membershipId]);
  assert.equal((await own.fail('config.createStation', { label: 'After' }, { as: mia })).status, 404);
  await own.sql('UPDATE sessions SET revoked_at = now() WHERE id = $1', [mia.sessionId]);
  assert.equal((await own.fail('config.createStation', { label: 'After' }, { as: mia })).code, 'SESSION_REVOKED');
  assert.equal((await own.sql(`SELECT count(*)::int AS n FROM stations WHERE location_id = $1 AND label = 'After'`, [own.locationId]))[0].n, 0);
});

test('the database itself denies by default: no tenant context, no rows — and contexts do not leak across pooled connections', async () => {
  const a = await burgers('Rows A', '1');
  const b = await burgers('Rows B', '1');

  // The runtime role with no tenant context sees nothing at all.
  for (const table of ['commercial_orders', 'stock_balances', 'stock_movements', 'ingredients', 'station_tasks', 'audit_events', 'memberships']) {
    const r = await world.app.query(`SELECT count(*)::int AS n FROM ${table}`);
    assert.equal(r.rows[0].n, 0, `${table} is invisible without a tenant context`);
  }
  await assert.rejects(
    world.app.query(`INSERT INTO ingredients (business_id, location_id, name, base_unit, dimension) VALUES ($1, $2, 'Smuggled', 'kg', 'mass')`, [
      a.biz.businessId,
      a.biz.locationId,
    ]),
    /row-level security|permission denied/i,
  );

  // Hammer one small pool with interleaved work for two businesses; each must only ever see its own.
  const seen = await Promise.all(
    Array.from({ length: 40 }, (_, i) => {
      const s = i % 2 === 0 ? a : b;
      return s.biz.cmd('inventory.receive', { ingredientId: s.k.buns, quantity: '1', unit: 'each' }).then((r) => [s.biz.locationId, r.authority] as const);
    }),
  );
  assert.equal(seen.length, 40);
  assert.deepEqual(await a.biz.stock(a.k.buns), ['30.000', '1.000', '29.000']);
  assert.deepEqual(await b.biz.stock(b.k.buns), ['30.000', '1.000', '29.000']);
  const leak = await a.biz.sql(`SELECT count(*)::int AS n FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id WHERE m.location_id <> i.location_id`);
  assert.equal(leak[0].n, 0);
  // After all that reuse, a bare connection from the pool still has no tenant context.
  const after = await world.app.query('SELECT count(*)::int AS n FROM stock_movements');
  assert.equal(after.rows[0].n, 0, 'tenant context never survives on a pooled connection');
});
