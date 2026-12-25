// Setup in two parts: the kitchen first (stations, routing a whole category at once), stock
// afterwards (recipes for the best sellers, one list for the opening count).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { menu, setupProgress } from '../../src/app/queries/management.ts';
import { today } from '../../src/app/queries/today.ts';
import { type Biz, burgerKitchen, createWorld, type World, withTx } from '../helpers/world.ts';

let world: World;
let biz: Biz;
let k: Awaited<ReturnType<typeof burgerKitchen>>;
let fries: string;
let salad: string;
let soda: string;
let special: string;

const read = <T>(fn: (tx: Parameters<Parameters<typeof withTx>[2]>[0]) => Promise<T>) =>
  withTx(world.app, { businessId: biz.businessId, locationId: biz.locationId }, fn, { readOnly: true });
const setup = async () => (await read((tx) => setupProgress(tx, biz.ownerScope))) as any;
const menuNow = async () => (await read((tx) => menu(tx, biz.ownerScope))) as any;
const step = (s: any, key: string) => s.steps.find((x: any) => x.key === key);
const routing = async () =>
  Object.fromEntries((await biz.sql('SELECT name, station_ids, routing_version FROM menu_items ORDER BY name')).map((r: any) => [r.name, [r.station_ids, r.routing_version]]));

before(async () => {
  world = await createWorld();
  biz = await world.business();
  k = await burgerKitchen(biz);
  fries = await biz.menuItem('item_fries', 'Fries');
  salad = await biz.menuItem('item_salad', 'House salad');
  soda = await biz.menuItem('item_soda', 'Soda');
  special = await biz.menuItem('item_special', 'Chef special');
  await biz.sql(`UPDATE menu_items SET category = 'Mains' WHERE id = $1`, [k.burgerItem]);
  await biz.sql(`UPDATE menu_items SET category = 'Sides' WHERE id = ANY($1::uuid[])`, [[fries, salad]]);
  await biz.sql(`UPDATE menu_items SET category = 'Drinks' WHERE id = $1`, [soda]);
});
after(async () => {
  await world.close();
});

test('the checklist has two parts, and stock does not hold up the kitchen', async () => {
  const s = await setup();
  assert.deepEqual(
    s.parts.map((p: any) => [p.key, p.steps.map((x: any) => x.key)]),
    [
      ['kitchen', ['location', 'pos_connect', 'pos_map', 'menu', 'stations', 'routing', 'device', 'team', 'test_ticket']],
      ['stock', ['recipes', 'opening_count']],
    ],
  );
  assert.deepEqual(
    s.steps.map((x: any) => x.key),
    s.parts.flatMap((p: any) => p.steps.map((x: any) => x.key)),
    'the flat list is the two parts in order',
  );
  // One of five items has a recipe: stock is already under way while the kitchen part is not finished.
  assert.deepEqual(s.coverage, { tracked: 1, total: 5 });
  assert.equal(step(s, 'recipes').detail, '1 of 5 items tracks stock');
  assert.equal(step(s, 'recipes').done, true);
  assert.equal(step(s, 'routing').detail, '1 of 5 items has a station');
  assert.equal(step(s, 'routing').done, false);
  assert.equal(s.kitchenLive, false);
  assert.equal(s.complete, false);
  assert.equal(((await read((tx) => today(tx, biz.ownerScope))) as any).coverage.tracked, 1);
});

test('the menu lists its categories with how far each is routed', async () => {
  const m = await menuNow();
  assert.deepEqual(
    m.categories.map((c: any) => [c.name, c.items, c.routed]),
    [
      ['Drinks', 1, 0],
      ['Mains', 1, 1],
      ['Sides', 2, 0],
      [null, 1, 0],
    ],
    'named categories in order, then the items the POS filed under none',
  );
  assert.deepEqual([...m.categories[1].stationIds].sort(), [k.grill, k.assembly].sort(), 'a category whose items agree says where they go');
  assert.equal(m.items.find((i: any) => i.id === fries).category, 'Sides');
  assert.equal(m.items.find((i: any) => i.id === special).category, null);
});

test('a whole category is sent to a station in one step', async () => {
  const fryer = (await biz.cmd('config.createStation', { label: 'Fryer' })).result.stationId as string;
  const before = await routing();
  const sides = await biz.cmd('config.routeCategory', { category: 'Sides', stationIds: [fryer] });
  assert.deepEqual([sides.result.items, sides.result.changed], [2, 2]);
  const now = await routing();
  assert.deepEqual(
    [now.Fries, now['House salad']],
    [
      [[fryer], 1],
      [[fryer], 1],
    ],
  );
  assert.deepEqual([now.Burger, now.Soda, now['Chef special']], [before.Burger, before.Soda, before['Chef special']], 'other categories are untouched');

  // Saying the same thing again changes nothing, so open tickets are not disturbed for no reason.
  const same = await biz.cmd('config.routeCategory', { category: 'Sides', stationIds: [fryer] });
  assert.deepEqual([same.result.items, same.result.changed], [2, 0]);
  assert.deepEqual((await routing()).Fries, [[fryer], 1]);

  // One item moved on its own afterwards: the category says its items differ.
  await biz.cmd('config.mapMenuItem', { menuItemId: salad, stationIds: [k.assembly] });
  const mixed = (await menuNow()).categories.find((c: any) => c.name === 'Sides');
  assert.deepEqual([mixed.routed, mixed.stationIds], [2, null]);

  // Items without a category are routed together too.
  const none = await biz.cmd('config.routeCategory', { category: null, stationIds: [k.grill] });
  assert.deepEqual([none.result.items, none.result.changed], [1, 1]);
  assert.deepEqual((await routing())['Chef special'], [[k.grill], 1]);

  // A ticket for a routed item goes to that station.
  const r = await biz.deliver(biz.order('S-1', [{ externalItemId: 'item_fries', name: 'Fries', quantity: '1' }]));
  assert.deepEqual(
    (await biz.tasks(r.orderId)).map((t) => t.station),
    ['Fryer'],
  );
});

test('routing a category is refused for a station that is not here, a category with nothing in it, and people who may not change the menu', async () => {
  const before = await routing();
  const stranger = '00000000-0000-4000-8000-00000000abcd';
  assert.equal((await biz.fail('config.routeCategory', { category: 'Drinks', stationIds: [stranger] })).code, 'UNKNOWN_STATION');
  assert.equal((await biz.fail('config.routeCategory', { category: 'Desserts', stationIds: [k.grill] })).code, 'EMPTY_CATEGORY');
  const cook = await biz.staff('Cam Cook', 'kitchen', ['kitchen.work', 'kitchen.view'], [k.grill]);
  assert.equal((await biz.fail('config.routeCategory', { category: 'Drinks', stationIds: [k.grill] }, { as: cook })).status, 403);
  assert.deepEqual(await routing(), before, 'nothing changed');

  await biz.cmd('config.routeCategory', { category: 'Drinks', stationIds: [k.assembly] });
  const s = await setup();
  assert.equal(step(s, 'routing').detail, '5 of 5 items have a station');
  assert.equal(step(s, 'routing').done, true);
});

test('one list for the opening count: every line counted and applied, or none', async () => {
  const oil = (await biz.cmd('inventory.createIngredient', { name: 'Fryer oil', baseUnit: 'l' })).result.ingredientId as string;
  const potatoes = (await biz.cmd('inventory.createIngredient', { name: 'Potatoes', baseUnit: 'kg' })).result.ingredientId as string;
  let s = await setup();
  assert.equal(step(s, 'opening_count').detail, '2 of 4 ingredients not counted yet');
  assert.equal(step(s, 'opening_count').done, false);

  // A list with a mistake in it applies nothing.
  const dup = await biz.fail('inventory.countMany', {
    opening: true,
    counts: [
      { ingredientId: oil, observedQuantity: '20', unit: 'l' },
      { ingredientId: oil, observedQuantity: '21', unit: 'l' },
    ],
  });
  assert.equal(dup.code, 'DUPLICATE_INGREDIENT');
  const open = await biz.cmd('inventory.openCount', { ingredientId: potatoes });
  const blocked = await biz.fail('inventory.countMany', {
    opening: true,
    counts: [
      { ingredientId: oil, observedQuantity: '20', unit: 'l' },
      { ingredientId: potatoes, observedQuantity: '25', unit: 'kg' },
    ],
  });
  assert.equal(blocked.code, 'COUNT_ALREADY_OPEN');
  assert.deepEqual(await biz.stock(oil), ['0.000', '0.000', '0.000'], 'the oil line was not applied on its own');
  await biz.cmd('inventory.voidCount', { countId: open.result.countId, reason: 'Counting everything in one list' });

  const counted = await biz.cmd('inventory.countMany', {
    opening: true,
    counts: [
      { ingredientId: oil, observedQuantity: '20', unit: 'l' },
      { ingredientId: potatoes, observedQuantity: '25.5', unit: 'kg' },
      { ingredientId: k.buns, observedQuantity: '10', unit: 'each' },
    ],
  });
  assert.deepEqual([counted.result.counted, counted.result.adjusted], [3, 2], 'the buns matched the books, so they are counted and not adjusted');
  assert.deepEqual([(await biz.stock(oil))[0], (await biz.stock(potatoes))[0], (await biz.stock(k.buns))[0]], ['20.000', '25.500', '10.000']);
  const journal = await biz.sql(
    `SELECT i.name, m.kind, m.signed_qty::float AS qty, m.reason FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id WHERE m.source_type = 'count' ORDER BY i.name`,
  );
  assert.deepEqual(
    journal.map((j: any) => [j.name, j.kind, j.qty]),
    [
      ['Fryer oil', 'count_adjustment', 20],
      ['Potatoes', 'count_adjustment', 25.5],
    ],
  );
  assert.match(journal[0].reason, /^Opening count: 20 L counted, 0 L expected$/);
  assert.equal((await biz.sql(`SELECT count(*)::int AS n FROM stock_counts WHERE status = 'finalized'`))[0].n, 3, 'each line is its own recorded count');

  s = await setup();
  assert.equal(step(s, 'opening_count').detail, '4 ingredients counted');
  assert.equal(step(s, 'opening_count').done, true);

  const lead = await biz.staff('Lee Lead', 'manager', ['inventory.view', 'inventory.manage'], null);
  assert.equal((await biz.fail('inventory.countMany', { counts: [{ ingredientId: oil, observedQuantity: '19', unit: 'l' }] }, { as: lead })).status, 403);
  assert.equal((await biz.stock(oil))[0], '20.000');
});

test('the first ticket to reach the kitchen completes "Send a test ticket"', async () => {
  // The routing test above sent one ticket; a restaurant that has had none says so.
  assert.equal(step(await setup(), 'test_ticket').done, true);
  const other = await world.business();
  const fresh = (await withTx(world.app, { businessId: other.businessId, locationId: other.locationId }, (tx) => setupProgress(tx, other.ownerScope), { readOnly: true })) as any;
  assert.deepEqual([step(fresh, 'test_ticket').done, step(fresh, 'test_ticket').detail], [false, 'No ticket received yet']);
  assert.deepEqual([step(fresh, 'opening_count').done, step(fresh, 'opening_count').detail], [false, 'No ingredients yet']);
  assert.deepEqual(fresh.coverage, { tracked: 0, total: 0 });
});

test('a name in use or a blank one is refused in words, when creating, renaming and bringing back', async () => {
  const own = await world.business('Names');
  const o = await burgerKitchen(own);
  const codes = async (list: Array<[string, Record<string, unknown>]>) => {
    const out: string[] = [];
    for (const [type, payload] of list) {
      const e = await own.fail(type, payload);
      assert.ok(e.status === 409 || e.status === 422, `${type} answered ${e.status}`);
      out.push(e.code);
    }
    return out;
  };
  assert.deepEqual(
    await codes([
      ['config.updateStation', { stationId: o.grill, label: 'Assembly' }],
      ['config.updateStation', { stationId: o.grill, label: ' assembly ' }],
      ['inventory.updateIngredient', { ingredientId: o.beef, name: 'burger buns' }],
    ]),
    ['STATION_EXISTS', 'STATION_EXISTS', 'INGREDIENT_EXISTS'],
  );
  assert.deepEqual(
    new Set(
      await codes([
        ['config.createStation', { label: '   ' }],
        ['config.updateStation', { stationId: o.grill, label: '   ' }],
        ['inventory.updateIngredient', { ingredientId: o.beef, name: '   ' }],
        ['config.publishRecipe', { name: '   ', components: [{ ingredientId: o.beef, quantity: '1', unit: 'kg' }] }],
        ['config.updateLocation', { name: '   ' }],
        ['access.invite', { displayName: '   ', email: 'blank@example.test', role: 'manager' }],
        ['access.createEnrollment', { label: '   ', mode: 'expediter' }],
      ]),
    ),
    new Set(['INVALID_NAME']),
  );

  // Its own name, in other capitals, is not a clash.
  await own.cmd('config.updateStation', { stationId: o.grill, label: ' GRILL ' });
  await own.cmd('inventory.updateIngredient', { ingredientId: o.beef, name: 'Ground Beef' });
  assert.equal((await own.sql('SELECT label FROM stations WHERE id = $1', [o.grill]))[0].label, 'GRILL');

  // An archived name is free. Bringing the old one back needs a free name again.
  const fry = (await own.cmd('config.createStation', { label: 'Fry' })).result.stationId;
  await own.cmd('config.updateStation', { stationId: fry, active: false });
  await own.cmd('config.createStation', { label: 'fry' });
  assert.equal((await own.fail('config.updateStation', { stationId: fry, active: true })).code, 'STATION_EXISTS');
  await own.cmd('config.updateStation', { stationId: fry, active: true, label: 'Fry 2' });
  const salt = (await own.cmd('inventory.createIngredient', { name: 'Salt', baseUnit: 'kg' })).result.ingredientId;
  await own.cmd('inventory.updateIngredient', { ingredientId: salt, active: false });
  await own.cmd('inventory.createIngredient', { name: 'salt', baseUnit: 'kg' });
  assert.equal((await own.fail('inventory.updateIngredient', { ingredientId: salt, active: true })).code, 'INGREDIENT_EXISTS');
  await own.cmd('inventory.updateIngredient', { ingredientId: salt, active: true, name: 'Sea salt' });
});

test('an ingredient or a pack without a name is refused in words', async () => {
  const biz = await world.business('Blank names');
  assert.equal((await biz.fail('inventory.createIngredient', { name: '  ', baseUnit: 'g' })).code, 'INVALID_NAME');
  const r = await biz.cmd('inventory.createIngredient', { name: 'Flour', baseUnit: 'g' });
  assert.equal((await biz.fail('inventory.setConversion', { ingredientId: r.result.ingredientId, fromUnit: ' ', basePerUnit: '5' })).code, 'INVALID_UNIT');
});
