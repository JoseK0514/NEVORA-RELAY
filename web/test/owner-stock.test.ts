// The rules behind the owner's stock and setup screens: reading and writing quantities (the same
// cases as ios/RelayTests/CoreTests.swift), what the server's recorded answers must carry, and
// what a recipe or an opening count sends.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { amount, BASE_UNITS, display, entryUnits, inputText, parseInput, separators, sign, signed, usualWeight } from '../src/owner/quantity.ts';
import { draftOf, publishable, RecipePublisher, recipePayload } from '../src/owner/stock/recipe.ts';
import type { IngredientDetail, InventoryList, MenuCatalog, Movement, RecipeList, RecipeVersions, SetupProgress, SimState } from '../src/owner/stock/types.ts';
import {
  canReverse,
  checkFirst,
  componentText,
  countLines,
  countFinalized,
  countSaved,
  dateTime,
  type History,
  inOrder,
  missingPresets,
  movedText,
  namesMatching,
  withOrders,
  movementTitle,
  movementTrace,
  partTitle,
  ruleText,
  setupSummary,
  stockLine,
  stepAddress,
  theRest,
  withNewest,
  withOlder,
  withOnHand,
} from '../src/owner/stock/words.ts';

const US = 'en-US';
const GERMANY = 'de-DE';
const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`../../contracts/fixtures/${name}.json`, import.meta.url), 'utf8'));
const has = (object: object, keys: string[], what: string) => {
  for (const key of keys) assert.ok(key in object, `${what} has no "${key}"`);
};
const DECIMAL = /^-?\d+\.\d{3,6}$/;

test('amounts are exact to three places and drop zeros that say nothing', () => {
  assert.equal(display('4.850000', 'kg', US), '4.85 kg');
  assert.equal(display('5.000000', 'kg', US), '5 kg');
  assert.equal(display('9.000000', 'each', US), '9 each');
  assert.equal(display('0.150000', 'kg', US), '0.15 kg');
  assert.equal(display('0.500000', 'each', US), '0.5 each');
  assert.equal(display('2.000000', 'l', US), '2 L');
  assert.equal(display('0.150000', null, US), '0.15');
  assert.equal(display('1234567.5', 'g', US), '1,234,567.5 g');
  assert.equal(display('-0.150000', 'kg', US), '-0.15 kg');
  assert.equal(amount('4.850000', US), '4.85');
});

test('numbers follow the way the browser writes them', () => {
  assert.equal(display('4.850000', 'kg', GERMANY), '4,85 kg');
  assert.equal(display('1234.500000', 'kg', GERMANY), '1.234,5 kg');
});

test('what is not a number is shown as it came, and nothing as a dash', () => {
  assert.equal(display(null, 'kg', US), '—');
  assert.equal(display('n/a', 'kg', US), 'n/a');
});

test('signed changes', () => {
  assert.equal(signed('-0.150000', 'kg', US), '−0.15 kg');
  assert.equal(signed('1.000000', 'each', US), '+1 each');
  assert.equal(signed('0.000000', 'kg', US), '0 kg');
  assert.deepEqual(['-0.1', '0.000', '-0.000', '3', 'x'].map(sign), [-1, 0, 0, 1, null]);
});

test('digits are never pushed through floating point', () => {
  // 900719925474.099350 has no exact floating-point form, and 1.0005 is stored just under itself.
  assert.equal(display('900719925474.099350', 'kg', US), '900,719,925,474.099 kg');
  assert.equal(display('999999999999.999600', 'kg', US), '1,000,000,000,000 kg');
  // Halves go to the even digit, as on the iPad.
  assert.equal(display('1.000500', 'kg', US), '1 kg');
  assert.equal(display('1.001500', 'kg', US), '1.002 kg');
  assert.equal(display('1.000501', 'kg', US), '1.001 kg');
});

test('input parsing', () => {
  assert.equal(parseInput('4.8', US), '4.8');
  assert.equal(parseInput('4,8', GERMANY), '4.8');
  assert.equal(parseInput(' 12 ', US), '12');
  assert.equal(parseInput('1,000.5', US), '1000.5');
  for (const wrong of ['abc', '-1', '', '1.2345678', '1.', '.5', '1.2.3', '1e3', '1 kg']) assert.equal(parseInput(wrong, US), null, wrong);
});

test('a misplaced grouping mark is refused, never read as a larger number', () => {
  assert.equal(parseInput('4,8', US), null);
  assert.equal(parseInput('4.8', GERMANY), null);
  assert.equal(parseInput('1,00', US), null);
  assert.equal(parseInput('12,345,678', US), '12345678');
});

test('what could mean two amounts is refused: a decimal comma, or a thousands mark?', () => {
  for (const text of ['0,150', '00,150', '0,150.5', '0,150,000', '4,850', '1,000']) assert.equal(parseInput(text, US), null, text);
  for (const text of ['0.150', '4.850', '1.000']) assert.equal(parseInput(text, GERMANY), null, text);
  assert.equal(parseInput('0.150', US), '0.150');
  assert.equal(parseInput('0,150', GERMANY), '0.150');
  assert.equal(parseInput('4,850.0', US), '4850.0');
  // A space or an apostrophe is nobody's decimal mark.
  assert.equal(parseInput(`4${separators('fr-FR').group}850`, 'fr-FR'), '4850');
});

test('a stored amount becomes text to edit and comes back unchanged', () => {
  assert.equal(inputText('0.150000', US), '0.15');
  assert.equal(inputText('1234.500000', GERMANY), '1234,5');
  for (const locale of [US, GERMANY]) for (const stored of ['0.150000', '1234.500000', '10', '0.000001']) assert.equal(Number(parseInput(inputText(stored, locale), locale)), Number(stored));
});

test('the inventory answer carries what the list reads', () => {
  const { ingredients, missingCoverage } = fixture<InventoryList>('inventory');
  assert.ok(ingredients.length > 0);
  for (const i of ingredients) {
    has(i, ['id', 'name', 'baseUnit', 'lowStockThreshold', 'status', 'quarantined', 'openCountId', 'estimated'], 'ingredient');
    for (const figure of [i.onHand, i.reserved, i.available]) assert.match(figure, DECIMAL);
  }
  for (const item of missingCoverage) has(item, ['menuItemId', 'name', 'missingRecipe', 'unrouted'], 'missing coverage');
  assert.deepEqual(namesMatching(ingredients, (i) => i.name, ' BUN ').map((i) => i.name), ['Burger buns']);
  assert.equal(namesMatching(ingredients, (i) => i.name, '').length, ingredients.length);
});

test('what runs low comes first, and every ingredient is in one place', () => {
  const { ingredients } = fixture<InventoryList>('inventory');
  const [beef] = ingredients;
  assert.ok(beef);
  const made = (name: string, status: string, quarantined = false) => ({ ...beef, name, status, quarantined });
  const list = [made('Avocado', 'ok'), made('Buns', 'low'), made('Cheese', 'ok', true), made('Dill', 'negative'), made('Eggs', 'low', true)];
  assert.deepEqual(checkFirst(list).map((i) => i.name), ['Dill', 'Buns', 'Eggs', 'Cheese']);
  assert.deepEqual(theRest(list).map((i) => i.name), ['Avocado']);
  assert.equal(checkFirst(ingredients).length + theRest(ingredients).length, ingredients.length);
});

test('an ingredient says in one line what there is and what is held', () => {
  const line = { onHand: '4.850000', reserved: '0.450000', available: '4.400000', status: 'ok', baseUnit: 'kg', openCountId: 'c1' };
  assert.equal(stockLine(line), '4.85 kg on hand · 0.45 kg held for tickets · count in progress');
  assert.equal(stockLine({ ...line, reserved: '0.000000', openCountId: null }), '4.85 kg on hand');
  assert.equal(stockLine({ ...line, onHand: '3', reserved: '5', available: '-2.000000', status: 'negative', openCountId: null }), '3 kg on hand · 5 kg held for tickets · 2 kg short');
  assert.equal(stockLine({ ...line, onHand: '-2', reserved: '0', available: '-2', status: 'negative', openCountId: null }), '-2 kg on hand', 'the amount says it itself');
});

test('the ingredient answer carries what its screens read', () => {
  const beef = fixture<IngredientDetail>('ingredient-beef');
  has(beef.ingredient, ['id', 'name', 'baseUnit', 'lowStockThreshold', 'onHand', 'reserved', 'available', 'status', 'quarantined', 'estimated', 'usedToday', 'wastedToday'], 'ingredient');
  has(beef, ['conversions', 'reservations', 'movements', 'nextBeforeSequence', 'counts', 'usedByRecipes'], 'ingredient answer');
  assert.equal(display(beef.ingredient.usedToday, 'kg', US), '0.3 kg');
  for (const r of beef.reservations) has(r, ['id', 'quantity', 'orderId', 'orderReference', 'itemName', 'portionNo'], 'reservation');
  for (const c of beef.counts) has(c, ['id', 'status', 'cutoffSequence', 'expectedAtCutoff', 'observedQuantity', 'timing', 'adjustment', 'statusReason', 'finalizedBy', 'finalizedAt'], 'count');
  const [correction, spoilage, , forTicket, opening] = beef.movements as [Movement, Movement, Movement, Movement, Movement];
  assert.deepEqual(beef.movements.map(movementTitle), ['Correction', 'Waste', 'Used for a ticket', 'Used for a ticket', 'Opening amount']);
  assert.match(movementTrace(forTicket, 'America/New_York'), /^Ticket #0042 · Burger · portion 1 · Gary Grill · Grill tablet · Jan 15, 2026, 12:30\sPM$/);
  assert.ok(movementTrace(spoilage).startsWith('Entered as 0.25 kg · Olivia Owner'));
  assert.ok(movementTrace({ ...forTicket, attemptNumber: 2 }).includes('portion 1 · remake · '));
  assert.ok(movementTrace({ ...forTicket, attemptNumber: 3 }).includes('portion 1 · remake 2 · '));
  assert.ok(movementTrace({ ...opening, actor: null }).includes('System'));
  assert.deepEqual([correction, spoilage, forTicket, opening].map(canReverse), [false, false, false, true], 'only an entry not yet reversed, and not used by a ticket, can be reversed');
});

const entry = (sequence: number, extra: Partial<Movement> = {}): Movement => ({
  id: `m${sequence}`,
  kind: 'receipt',
  quantity: '1.000000',
  onHandAfter: '1.000000',
  sequence,
  occurredAt: '2026-01-15T17:30:00.000Z',
  reason: null,
  enteredQuantity: null,
  enteredUnit: null,
  actor: null,
  device: null,
  orderId: null,
  orderReference: null,
  attemptNumber: null,
  portionNo: null,
  itemName: null,
  correctsMovementId: null,
  correctedByMovementId: null,
  ...extra,
});

test('history keeps its older pages while the newest page is read again', () => {
  const sequences = (h: History) => h.movements.map((m) => m.sequence);
  const first: History = { movements: [entry(6), entry(5), entry(4)], next: 4 };
  const all = withOlder(first, { movements: [entry(3), entry(2)], nextBeforeSequence: null });
  assert.deepEqual(sequences(all), [6, 5, 4, 3, 2]);
  assert.equal(all.next, null);
  // A new entry pushes 4 off the newest page: it must not fall into a gap.
  const after = withNewest(all, { movements: [entry(7, { kind: 'correction', correctsMovementId: 'm2' }), entry(6), entry(5)], nextBeforeSequence: 5 });
  assert.deepEqual(sequences(after), [7, 6, 5, 4, 3, 2]);
  assert.equal(after.next, null);
  assert.equal(canReverse(after.movements.at(-1) as Movement), false, 'an entry on an older page is known to be reversed');
  // More happened than one page holds: start again rather than hide the gap.
  const far = withNewest(all, { movements: [entry(30), entry(29)], nextBeforeSequence: 29 });
  assert.deepEqual(sequences(far), [30, 29]);
  assert.equal(far.next, 29);
});

test('a count says what it did', () => {
  assert.equal(countSaved({ adjustment: '-0.350000' }, 'kg'), 'Count saved. On hand changed by −0.35 kg.');
  assert.equal(countSaved({ adjustment: '0.000000' }, 'kg'), 'Count saved. It matched.');
  assert.equal(countSaved(undefined, 'kg'), 'Count saved');
});

test('what changed stock is said with what is on hand now', () => {
  assert.equal(withOnHand('Stock added', { onHand: '6.500000' }, 'kg'), 'Stock added. 6.5 kg on hand now.');
  assert.equal(withOnHand(countSaved({ adjustment: '-0.350000' }, 'kg'), { onHand: '2.000000' }, 'kg'), 'Count saved. On hand changed by −0.35 kg. 2 kg on hand now.');
  assert.equal(withOnHand('Waste recorded', { onHand: '-2.000000' }, 'each'), 'Waste recorded. -2 each on hand now.');
  assert.equal(withOnHand('Stock added', {}, 'kg'), 'Stock added', 'no figure is made up when the server gave none');
  assert.equal(countFinalized({ status: 'finalized', onHand: '3.000000' }, 'kg'), 'Count finalized. 3 kg on hand now.');
  assert.equal(countFinalized({ status: 'needs_recount' }, 'kg'), 'Stock count marked for recount. On hand stays as it was.');
});

test('the recipe answers carry what the recipe screens read', () => {
  const [burger] = fixture<RecipeList>('recipes').recipes;
  assert.ok(burger);
  has(burger, ['id', 'name', 'currentVersionId', 'versionNumber', 'components', 'modifierRules', 'menuItems'], 'recipe');
  assert.equal(componentText(burger), '1 each Burger buns · 0.15 kg Ground beef');
  assert.deepEqual(burger.modifierRules.map(ruleText), ['No stock change']);
  assert.equal(ruleText({ externalModifierId: 'x', effect: 'adjust', ingredientId: 'i', ingredient: 'Burger buns', baseUnit: 'each', deltaBaseQuantity: '-1.000000', modifierName: 'No bun' }), '−1 each Burger buns');
  for (const v of fixture<RecipeVersions>('recipe-versions').versions) has(v, ['id', 'versionNumber', 'current', 'publishedAt', 'publishedBy', 'components', 'openTickets'], 'version');
});

test('a new recipe is published with what was typed, as plain decimals', () => {
  const { ingredients } = fixture<InventoryList>('inventory');
  const [buns, beef] = ingredients as [InventoryList['ingredients'][number], InventoryList['ingredients'][number]];
  const draft = draftOf(null, { name: 'Burger' }, GERMANY);
  assert.equal(draft.name, 'Burger', 'a recipe written for a menu item starts with its name');
  assert.equal(draft.components.length, 1, 'and one empty line');
  assert.equal(publishable(draft, ingredients, GERMANY), false);
  assert.equal(recipePayload(draft, ingredients, null, GERMANY), null);
  draft.components = [{ key: 1, ingredientId: beef.id, quantity: '0,15', unit: 'kg' }];
  draft.rules = {
    mod_well_done: { effect: 'none', ingredientId: '', quantity: '' },
    mod_no_bun: { effect: 'remove', ingredientId: buns.id, quantity: '1' },
    mod_extra_patty: { effect: 'add', ingredientId: beef.id, quantity: '0,150' },
    mod_gluten_free: { effect: 'unset', ingredientId: '', quantity: '' },
  };
  assert.deepEqual(recipePayload(draft, ingredients, null, GERMANY), {
    name: 'Burger',
    components: [{ ingredientId: beef.id, quantity: '0.15', unit: 'kg' }],
    modifierRules: [
      { externalModifierId: 'mod_extra_patty', effect: 'adjust', ingredientId: beef.id, quantity: '0.150', unit: 'kg', direction: 'add' },
      { externalModifierId: 'mod_no_bun', effect: 'adjust', ingredientId: buns.id, quantity: '1', unit: 'each', direction: 'remove' },
      { externalModifierId: 'mod_well_done', effect: 'none' },
    ],
  });
  // A rule that cannot be written out blocks publishing; it is never left out in silence.
  draft.rules.mod_no_bun = { effect: 'remove', ingredientId: 'gone', quantity: '1' };
  assert.equal(publishable(draft, ingredients, GERMANY), false);
  draft.rules.mod_no_bun = { effect: 'remove', ingredientId: buns.id, quantity: '' };
  assert.equal(publishable(draft, ingredients, GERMANY), false);
});

test('kilograms and pounds are offered together, and a count never becomes a weight', () => {
  assert.deepEqual(BASE_UNITS, ['kg', 'g', 'lb', 'oz', 'l', 'ml', 'each']);
  assert.deepEqual(entryUnits('kg', ['case']), ['kg', 'case', 'g', 'lb', 'oz']);
  assert.deepEqual(entryUnits('lb'), ['lb', 'kg', 'g', 'oz']);
  assert.deepEqual(entryUnits('l'), ['l', 'ml']);
  assert.deepEqual(entryUnits('each', ['box']), ['each', 'box']);
  assert.deepEqual(entryUnits(''), []);
});

test('a recipe line and a modifier amount are sent in the unit they were typed in', () => {
  const { ingredients } = fixture<InventoryList>('inventory');
  const beef = ingredients.find((i) => i.name === 'Ground beef');
  assert.ok(beef);
  const draft = draftOf(null, { name: 'Burger' }, US);
  draft.components = [{ key: 1, ingredientId: beef.id, quantity: '5.3', unit: 'oz' }];
  draft.rules = { mod_extra_patty: { effect: 'add', ingredientId: beef.id, quantity: '0.25', unit: 'lb' } };
  const sent = recipePayload(draft, ingredients, null, US);
  assert.deepEqual(sent?.components, [{ ingredientId: beef.id, quantity: '5.3', unit: 'oz' }]);
  assert.deepEqual(sent?.modifierRules, [{ externalModifierId: 'mod_extra_patty', effect: 'adjust', ingredientId: beef.id, quantity: '0.25', unit: 'lb', direction: 'add' }]);
});

test('a new version starts from the current one and changes only what was changed', () => {
  const [burger] = fixture<RecipeList>('recipes').recipes;
  assert.ok(burger);
  const { ingredients } = fixture<InventoryList>('inventory');
  const beef = ingredients.find((i) => i.name === 'Ground beef');
  assert.ok(beef);
  const draft = draftOf({ ...burger, modifierRules: [...burger.modifierRules, { externalModifierId: 'mod_half', effect: 'adjust', ingredientId: beef.id, ingredient: beef.name, baseUnit: 'kg', deltaBaseQuantity: '-0.075000', modifierName: 'Half patty' }] }, null, US);
  assert.deepEqual(draft.rules.mod_half, { effect: 'remove', ingredientId: beef.id, quantity: '0.075' });
  assert.deepEqual(recipePayload(draft, ingredients, burger.id, US), {
    name: 'Burger',
    recipeId: burger.id,
    components: burger.components.map((c) => ({ ingredientId: c.ingredientId, quantity: c.ingredient === 'Ground beef' ? '0.15' : '1', unit: c.enteredUnit })),
    modifierRules: [
      { externalModifierId: 'mod_half', effect: 'adjust', ingredientId: beef.id, quantity: '0.075', unit: 'kg', direction: 'remove' },
      { externalModifierId: 'mod_well_done', effect: 'none' },
    ],
  });
});

test('a retry after a failed link never publishes a second recipe', async () => {
  const { ingredients } = fixture<InventoryList>('inventory');
  const sent: { type: string; payload: Record<string, unknown> }[] = [];
  let linkWorks = false;
  const publisher = new RecipePublisher(
    async (type, payload) => {
      sent.push({ type, payload });
      if (type === 'config.mapMenuItem' && !linkWorks) throw new Error('The connection dropped.');
      return { result: { recipeId: 'recipe-1' } };
    },
    null,
    'item-1',
  );
  const draft = draftOf(null, { name: 'Fries' }, US);
  draft.components = [{ key: 1, ingredientId: ingredients[0]?.id ?? '', quantity: '1', unit: 'each' }];
  await assert.rejects(publisher.publish(draft, ingredients, US), /connection dropped/);
  await assert.rejects(publisher.publish(draft, ingredients, US), /connection dropped/);
  assert.deepEqual(sent.map((s) => s.type), ['config.publishRecipe', 'config.mapMenuItem', 'config.mapMenuItem']);
  // Edited between the two tries: a new version of the recipe already there, not another recipe.
  linkWorks = true;
  await publisher.publish({ ...draft, name: 'Fries, large' }, ingredients, US);
  assert.deepEqual(sent.slice(3).map((s) => [s.type, s.payload.recipeId]), [['config.publishRecipe', 'recipe-1'], ['config.mapMenuItem', 'recipe-1']]);
  assert.equal('recipeId' in (sent[0]?.payload ?? {}), false, 'the first publish is a new recipe');
});

test('the menu answer carries what routing reads, category by category', () => {
  const menu = fixture<MenuCatalog>('menu');
  for (const item of menu.items) has(item, ['id', 'name', 'variationName', 'quantityKind', 'recipeId', 'recipeName', 'stationIds', 'ready', 'category'], 'menu item');
  for (const m of menu.modifiers) has(m, ['externalModifierId', 'name'], 'modifier');
  for (const c of menu.categories) has(c, ['name', 'items', 'routed', 'stationIds'], 'category');
  const ids = menu.stations.map((s) => s.id);
  assert.deepEqual(inOrder(new Set([...ids].reverse()), menu.stations), ids, 'stations are sent in the restaurant’s own order');
});

test('ready-made stations are offered until the restaurant has them, whatever the capitals', () => {
  assert.deepEqual(missingPresets([]), ['Grill', 'Fryer', 'Prep', 'Pickup']);
  assert.deepEqual(missingPresets([{ id: '1', label: 'GRILL' }, { id: '2', label: 'Assembly' }]), ['Fryer', 'Prep', 'Pickup']);
});

test('setup comes in two parts, and every step has a screen', () => {
  const underway = fixture<SetupProgress>('setup-in-progress');
  assert.deepEqual(underway.parts.map(partTitle), ['Part 1 · The kitchen is live', 'Part 2 · Every ingredient accounted for']);
  assert.equal(setupSummary(underway), '7 of 11 steps done');
  assert.equal(setupSummary({ ...underway, kitchenLive: true, completedCount: 9 }), 'The kitchen is live. Stock is next: 9 of 11 steps done.');
  assert.equal(setupSummary(fixture<SetupProgress>('setup-complete')), 'Setup is complete. The kitchen is live and stock is being tracked.');
  assert.deepEqual(underway.steps.map((s) => stepAddress(s.key)), [
    '/setup/restaurant',
    '/setup/pos',
    '/setup/pos',
    '/setup/pos',
    '/setup/stations',
    '/menu',
    '/setup/devices',
    '/setup/team',
    '/setup/test-ticket',
    '/menu?show=without-recipe',
    '/setup/opening-count',
  ]);
  for (const item of fixture<SimState>('simpos-state').catalog.items) has(item, ['id', 'soldBy'], 'Simulated POS item');
});

test('the opening count sends only the lines that were filled in', () => {
  const list = [
    { id: 'beef', baseUnit: 'kg' },
    { id: 'buns', baseUnit: 'each' },
    { id: 'soda', baseUnit: 'each' },
  ];
  assert.deepEqual(countLines(list, { beef: ' 5.250 ', buns: '  ' }, US), { counts: [{ ingredientId: 'beef', observedQuantity: '5.250', unit: 'kg' }], invalid: [] });
  assert.deepEqual(countLines(list, { beef: '0', soda: 'two' }, US), { counts: [{ ingredientId: 'beef', observedQuantity: '0', unit: 'kg' }], invalid: ['soda'] });
  assert.deepEqual(countLines(list, {}, US), { counts: [], invalid: [] });
});

test('times are the restaurant’s own', () => {
  assert.match(dateTime('2026-01-15T17:30:00.000Z', 'America/New_York'), /^Jan 15, 2026, 12:30\sPM$/);
  assert.match(dateTime('2026-01-15T17:30:00.000Z', 'America/Chicago'), /^Jan 15, 2026, 11:30\sAM$/);
  assert.equal(dateTime('not a time'), 'not a time');
});

test('what moving work and saving a dish did is said in full', () => {
  assert.equal(movedText('Fry', 'Grill', 3, false), '3 portions moved from Fry to Grill.');
  assert.equal(movedText('Fry', 'Grill', 1, true), '1 portion moved from Fry to Grill. New orders go to Grill from now on.');
  assert.equal(movedText('Fry', 'Grill', 0, true), 'Fry had nothing open. New orders go to Grill from now on.');
  assert.equal(withOrders('Burger saved', 0), 'Burger saved');
  assert.equal(withOrders('Burger saved', undefined), 'Burger saved');
  assert.equal(withOrders('Burger saved', 2), 'Burger saved. 2 open orders updated.');
});

test('an ingredient is found by a part of its name, with or without its accents', () => {
  const names = ['Jalapeño', 'Ground beef', 'Beef stock', 'Crème fraîche'];
  const find = (search: string) => namesMatching(names, (name) => name, search);
  assert.deepEqual(find('jalapeno'), ['Jalapeño']);
  assert.deepEqual(find(' BEEF '), ['Ground beef', 'Beef stock']);
  assert.deepEqual(find('fraiche'), ['Crème fraîche']);
  assert.deepEqual(find(''), names);
  assert.deepEqual(find('zzz'), []);
});

test('a new ingredient starts in pounds where stock is bought by the pound', () => {
  for (const language of ['en-US', 'es-US', 'es-PR', 'en-GU', 'en-Latn-US', 'es_VI']) assert.equal(usualWeight(language), 'lb', language);
  for (const language of ['es-MX', 'en-GB', 'en', 'es', 'es-419', 'fr-CA', '']) assert.equal(usualWeight(language), 'kg', language);
});
