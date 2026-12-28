// One count on the phone, while the kitchen keeps working. These are the commands the app sends:
// it opens the count when Count opens, reads what moved when Save is tapped, asks once if something
// did, and records and finalizes on the right count. See ios/Relay/Core/CountSession.swift.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { ingredientDetail } from '../../src/app/queries/management.ts';
import { withTx } from '../../src/db/pool.ts';
import type { Scope } from '../../src/domain/permissions.ts';
import { type Biz, burgerKitchen, createWorld, type World } from '../helpers/world.ts';

let world: World;
before(async () => {
  world = await createWorld();
});
after(async () => {
  await world.close();
});

type Answer = 'before' | 'after' | 'not sure';
interface Moment {
  /** Between the last read and the first command that saves. */
  beforeSaving?: () => Promise<unknown>;
  /** While the question is on the screen. */
  whileAsked?: () => Promise<unknown>;
  as?: Scope;
}

const BOOKS = new Set(['correction', 'count_adjustment', 'recovery_adjustment']);

/** What really left or came in after `start`: no corrections of the books, and nothing that was taken back. */
function moved(entries: any[], start: number, end = Number.MAX_SAFE_INTEGER): { net: number; books: boolean } {
  const window = entries.filter((m) => Number(m.sequence) > start && Number(m.sequence) <= end);
  const back = new Set(window.map((m) => m.correctsMovementId));
  const real = window.filter((m) => !BOOKS.has(m.kind) && m.correctsMovementId === null && !back.has(m.id));
  return { net: Number(real.reduce((sum, m) => sum + Number(m.quantity), 0).toFixed(6)), books: window.some((m) => BOOKS.has(m.kind)) };
}

const read = (biz: Biz, id: string): Promise<any> =>
  withTx(world.app, { businessId: biz.businessId, locationId: biz.locationId }, (tx) => ingredientDetail(tx, biz.ownerScope, id, { limit: 200 }), {
    readOnly: true,
    snapshot: true,
  });

/** The app's Count, from the tap on Count to the end of Save. `asked` is the amount in its question. */
async function open(biz: Biz, ingredientId: string, as?: Scope) {
  const start = async () => {
    const r = await biz.cmd('inventory.openCount', { ingredientId }, { as });
    return { id: r.result.countId as string, cutoff: Number(r.result.cutoffSequence) };
  };
  const discard = (id: string) => biz.cmd('inventory.voidCount', { countId: id, reason: 'Canceled' }, { as });
  let count = await start();
  return {
    discard: () => discard(count.id),
    async save(typed: string, unit: string, answer?: Answer, moment: Moment = {}): Promise<{ asked: number | null; status: string }> {
      const finish = async () => {
        await moment.beforeSaving?.();
        await biz.cmd('inventory.recordCount', { countId: count.id, observedQuantity: typed, unit, timing: 'confirmed' }, { as });
        if (as && !as.permissions.has('inventory.correct')) return 'waiting';
        return (await biz.cmd('inventory.finalizeCount', { countId: count.id }, { as })).result.status as string;
      };
      const movements = (await read(biz, ingredientId)).movements;
      const asOf = Math.max(count.cutoff, ...movements.map((m: any) => Number(m.sequence)));
      const seen = moved(movements, count.cutoff);
      const asked = seen.net === 0 ? null : seen.net;
      if (asked !== null) await moment.whileAsked?.();
      if (asked !== null && answer === 'not sure') {
        await discard(count.id);
        return { asked, status: 'nothing saved' };
      }
      if ((asked !== null && answer === 'after') || (asked === null && seen.books)) {
        // What was typed is the shelf as of the last entry that was read, so the count starts there.
        await discard(count.id);
        count = await start();
        if (moved((await read(biz, ingredientId)).movements, asOf, count.cutoff).net !== 0) {
          await discard(count.id);
          return { asked, status: 'nothing saved' };
        }
      }
      return { asked, status: await finish() };
    },
  };
}

async function kitchen(label: string) {
  const biz = await world.business(label);
  const k = await burgerKitchen(biz);
  const order = biz.order('C-1', [{ externalItemId: 'item_burger', name: 'Burger', quantity: '4' }]);
  const { orderId } = await biz.deliver(order);
  const grill = (await biz.tasks(orderId)).filter((t) => t.station === 'Grill').map((t) => t.taskId);
  /** The cook taps Start on one burger: 0.150 kg of beef leaves for a ticket. */
  const startOne = () => {
    const taskId = grill.shift() as string;
    return biz.act('kitchen.startTask', taskId).then(() => taskId);
  };
  const beef = async () => (await biz.stock(k.beef))[0];
  const openCounts = async () => (await biz.sql(`SELECT id FROM stock_counts WHERE ingredient_id = $1 AND status = 'open'`, [k.beef])).length;
  return { biz, k, startOne, beef, openCounts };
}

test('nothing moved: saved with no question, and what is held for tickets stays held', async () => {
  const s = await kitchen('Still');
  const count = await open(s.biz, s.k.beef);
  assert.deepEqual(await count.save('4.8', 'kg'), { asked: null, status: 'finalized' });
  assert.deepEqual(await s.biz.stock(s.k.beef), ['4.800', '0.600', '4.200']);
});

test('a ticket that starts between the look and the save is kept on top of what was counted', async () => {
  const s = await kitchen('Between');
  const count = await open(s.biz, s.k.beef);
  assert.deepEqual(await count.save('4.8', 'kg', undefined, { beforeSaving: s.startOne }), { asked: null, status: 'finalized' });
  assert.equal(await s.beef(), '4.650', 'counting in one step at this moment would have said 4.800');
});

test('counted before the tickets: what left is taken off the typed amount', async () => {
  const s = await kitchen('Before');
  const count = await open(s.biz, s.k.beef);
  await s.startOne();
  await s.startOne();
  assert.deepEqual(await count.save('4.8', 'kg', 'before', { whileAsked: s.startOne, beforeSaving: s.startOne }), { asked: -0.3, status: 'finalized' });
  assert.equal(await s.beef(), '4.200', '4.800 counted, and all four burgers left after that');
});

test('counted after the tickets: the typed amount stands, and what leaves from then on comes off', async () => {
  const s = await kitchen('After');
  const count = await open(s.biz, s.k.beef);
  await s.startOne();
  assert.deepEqual(await count.save('4.7', 'kg', 'after', { beforeSaving: s.startOne }), { asked: -0.15, status: 'finalized' });
  assert.equal(await s.beef(), '4.550');
});

test('counted after the tickets, but another one started before the answer: nothing is saved, never a guess', async () => {
  const s = await kitchen('Late answer');
  const count = await open(s.biz, s.k.beef);
  await s.startOne();
  assert.deepEqual(await count.save('4.7', 'kg', 'after', { whileAsked: s.startOne }), { asked: -0.15, status: 'nothing saved' });
  assert.equal(await s.beef(), '4.700', 'the books still say 5.000 less two burgers');
  assert.equal(await s.openCounts(), 0, 'and no count is left open');
});

test('a delivery while counting is asked about in the other direction, and pounds are converted exactly', async () => {
  const s = await kitchen('Delivery');
  const first = await open(s.biz, s.k.beef);
  await s.biz.cmd('inventory.receive', { ingredientId: s.k.beef, quantity: '2', unit: 'kg' });
  assert.deepEqual(await first.save('10', 'lb', 'before'), { asked: 2, status: 'finalized' });
  assert.equal(await s.beef(), '6.536', '10 lb is 4.535924 kg, and 2 kg came after');
  const second = await open(s.biz, s.k.beef);
  await s.biz.cmd('inventory.receive', { ingredientId: s.k.beef, quantity: '2', unit: 'kg' });
  assert.deepEqual(await second.save('10', 'lb', 'after'), { asked: 2, status: 'finalized' });
  assert.equal(await s.beef(), '4.536');
});

test('not sure: nothing is saved and no count is left open', async () => {
  const s = await kitchen('Not sure');
  const count = await open(s.biz, s.k.beef);
  await s.startOne();
  assert.deepEqual(await count.save('4', 'kg', 'not sure'), { asked: -0.15, status: 'nothing saved' });
  assert.equal(await s.beef(), '4.850');
  assert.equal(await s.openCounts(), 0);
});

test('a Start that was a mistake and is undone never left the shelf, whenever it was undone', async () => {
  // Undone while counting: there is nothing to ask.
  const a = await kitchen('Undone meanwhile');
  const first = await open(a.biz, a.k.beef);
  await a.biz.act('kitchen.undoStart', await a.startOne());
  assert.deepEqual(await first.save('5', 'kg'), { asked: null, status: 'finalized' });
  assert.equal(await a.beef(), '5.000');

  // Undone while counting, and started before it.
  const b = await kitchen('Started before');
  const mistake = await b.startOne();
  const second = await open(b.biz, b.k.beef);
  await b.biz.act('kitchen.undoStart', mistake);
  assert.deepEqual(await second.save('5', 'kg'), { asked: null, status: 'finalized' });
  assert.equal(await b.beef(), '5.000');

  // Undone after the count was saved, for both answers.
  for (const answer of ['before', 'after'] as const) {
    const c = await kitchen(`Undone after ${answer}`);
    const third = await open(c.biz, c.k.beef);
    const started = await c.startOne();
    assert.equal((await third.save('5', 'kg', answer)).status, 'finalized');
    await c.biz.act('kitchen.undoStart', started);
    assert.equal(await c.beef(), '5.000', answer);
  }
});

test('an entry reversed while counting changes the books and not the shelf: what was typed stands', async () => {
  const s = await kitchen('Reversed');
  const twice = await s.biz.cmd('inventory.receive', { ingredientId: s.k.beef, quantity: '3', unit: 'kg' });
  const count = await open(s.biz, s.k.beef);
  await s.biz.cmd('inventory.correctMovement', { movementId: twice.result.movementId, reason: 'Entered twice' });
  assert.deepEqual(await count.save('4.9', 'kg'), { asked: null, status: 'finalized' });
  assert.equal(await s.beef(), '4.900');
});

test('somebody who may not correct stock: the amount waits, and is right whenever it is finalized', async () => {
  for (const [answer, expected] of [
    ['before', '4.500'],
    ['after', '4.650'],
  ] as const) {
    const s = await kitchen(`Waits ${answer}`);
    const lead = await s.biz.staff('Lena Lead', 'manager', ['inventory.view', 'inventory.manage']);
    const count = await open(s.biz, s.k.beef, lead);
    await s.startOne();
    assert.deepEqual(await count.save('4.8', 'kg', answer, { as: lead }), { asked: -0.15, status: 'waiting' });
    assert.equal(await s.beef(), '4.850', 'nothing changes until it is finalized');
    await s.startOne();
    const detail = await read(s.biz, s.k.beef);
    const waiting = detail.counts.find((c: any) => c.status === 'open');
    assert.equal((await s.biz.cmd('inventory.finalizeCount', { countId: waiting.id })).result.status, 'finalized');
    assert.equal(await s.beef(), expected);
  }
});

test('two people counting at once: the second is told, and starting over ends the first count without saving it', async () => {
  const s = await kitchen('Two people');
  const first = await open(s.biz, s.k.beef);
  assert.equal((await s.biz.fail('inventory.openCount', { ingredientId: s.k.beef })).code, 'COUNT_ALREADY_OPEN');
  assert.equal((await s.biz.fail('inventory.countNow', { ingredientId: s.k.beef, observedQuantity: '1', unit: 'kg' })).code, 'COUNT_ALREADY_OPEN');
  await first.discard();
  const second = await open(s.biz, s.k.beef);
  await assert.rejects(first.save('1', 'kg'), /already closed/);
  assert.equal(await s.beef(), '5.000');
  assert.equal((await second.save('4.9', 'kg')).status, 'finalized');
  assert.equal(await s.beef(), '4.900');
});
