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

