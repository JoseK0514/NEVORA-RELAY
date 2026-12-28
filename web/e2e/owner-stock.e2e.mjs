#!/usr/bin/env node
// Drives the owner's stock and setup screens against the real local stack: the real server, its
// PostgreSQL and the Simulated POS, on a disposable test database (relay_test_webstock).
// Two owners at once: one running a stocked restaurant on a tablet, one setting up a new one on a
// phone. Every number on a screen is compared with the number the server holds.
//
//   npm run build:development && node e2e/owner-stock.e2e.mjs            (both parts)
//   node e2e/owner-stock.e2e.mjs stock | setup               (one part)
//
// A stack already running on the same ports is stopped first and is not restarted afterwards.
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { API, check, eventually, http, id, measure, PHONE as PHONE_SCREEN, run, say, sleep, TABLET as TABLET_SCREEN, text, WEB, watch } from './lib.mjs';

let OUT;
const OWNER = { email: 'owner@harbor.example.test', password: 'relay-demo-2026' };
const TABLET = { ...TABLET_SCREEN, locale: 'en-US' };
const PHONE = { ...PHONE_SCREEN, locale: 'en-US' };

const same = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(want)}${JSON.stringify(got) === JSON.stringify(want) ? '' : `, but got ${JSON.stringify(got)}`}`);

/** The same server the screens talk to, asked directly: the only source for what is true. */
function serverFor(token, locationId) {
  const at = `${API}/locations/${locationId}`;
  const get = (path) => http('GET', `${at}${path}`, { token });
  return {
    at,
    token,
    get,
    command: async (type, payload) => (await http('POST', `${at}/commands`, { token, body: { commandId: randomUUID(), type, payload } })).result,
    ticket: (ticket, items) => http('POST', `${at}/dev/simpos/orders`, { token, body: { ticket, table: '4', items } }),
    async ingredient(name) {
      const row = (await get('/inventory')).ingredients.find((i) => i.name === name);
      if (!row) throw new Error(`The server has no ingredient called ${name}`);
      return row;
    },
    /** Item name to station names, for every item on the menu. */
    async routing() {
      const menu = await get('/menu');
      const label = Object.fromEntries(menu.stations.map((s) => [s.id, s.label]));
      return Object.fromEntries(menu.items.map((i) => [i.name, i.stationIds.map((s) => label[s])]).sort());
    },
  };
}
const signIn = async ({ email, password }) => (await http('POST', `${API}/auth/signin`, { body: { email, password } })).token;


// A screenshot waits for the short entrance of a sheet or a colour change to finish.
const shot = async (page, name) => {
  await sleep(450);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
};
/** Measures a screen in light and in dark, and keeps a picture of the light one (and of the dark one if asked). */
async function look(page, name, { dark = false } = {}) {
  await shot(page, name);
  await measure(page, name);
  await page.emulateMedia({ colorScheme: 'dark' });
  await sleep(300);
  await measure(page, `${name}, dark`);
  if (dark) await shot(page, `${name}-dark`);
  await page.emulateMedia({ colorScheme: 'light' });
}

async function open(browser, options, who, person, path) {
  const page = await (await browser.newContext(options)).newPage();
  watch(page, who);
  await page.goto(`${WEB}/owner${path}`);
  await id(page, 'signin-email').fill(person.email);
  await id(page, 'signin-password').fill(person.password);
  await id(page, 'signin-submit').click();
  return page;
}
const go = (page, path) => page.goto(`${WEB}/owner${path}`);

/** Presses the sheet's button and waits for the sheet to close: the server accepted it. A sheet can be open over another one. */
async function save(page, sheet) {
  await id(page, sheet).getByTestId('sheet-confirm').click();
  await id(page, sheet).waitFor({ state: 'detached' });
}
const toast = async (page, text) => {
  await id(page, 'toast').filter({ hasText: text }).waitFor();
  check(true, `the screen says “${text}”`);
};

/** An amount as the browser writes it, worked out here apart from the code under test. */
function written(quantity, unit) {
  const each = unit === 'each';
  const [whole, part] = String(Number(Number(quantity).toFixed(3))).split('.');
  const digits = each ? String(Number(quantity)) : `${Number(whole).toLocaleString('en-US')}${part ? `.${part}` : ''}`;
  return `${digits} ${unit}`;
}

/** The three figures: exactly what the server holds, and exactly what the screen shows. */
async function figures(page, server, name, want) {
  let row;
  for (let i = 0; i < 40; i++) {
    row = await server.ingredient(name);
    if (Number(row.onHand) === want.onHand && Number(row.reserved) === want.reserved) break;
    await sleep(250);
  }
  same([row.onHand, row.reserved, row.available].map(Number), [want.onHand, want.reserved, Math.round((want.onHand - want.reserved) * 1000) / 1000], `${name} on the server (on hand, reserved, available)`);
  const shown = [];
  const expected = [row.onHand, row.reserved, row.available].map((q) => written(q, row.baseUnit));
  for (let i = 0; i < 20; i++) {
    shown.length = 0;
    for (const key of ['stock-on-hand', 'stock-reserved', 'stock-available']) shown.push((await text(page, key)).replace(/^On hand | held for open tickets$| available$/g, ''));
    if (JSON.stringify(shown) === JSON.stringify(expected)) break;
    await sleep(150);
  }
  same(shown, expected, `${name} on the screen`);
}

// ---- A stocked restaurant, on a tablet

async function stockPart(browser) {
  const token = await signIn(OWNER);
  const session = await http('GET', `${API}/session`, { token });
  const server = serverFor(token, session.businesses[0].locations[0].id);
  const page = await open(browser, TABLET, 'stock', OWNER, '/inventory');

  say('== The ingredient list shows what the server holds');
  await id(page, 'ingredient-Ground beef').waitFor();
  const { ingredients } = await server.get('/inventory');
  /** A row of the list: what there is, and what is held only when something is. */
  const line = (i) => `${i.name} ${written(i.onHand, i.baseUnit)} on hand${Number(i.reserved) ? ` · ${written(i.reserved, i.baseUnit)} held for tickets` : ''}`;
  for (const i of ingredients) same(await text(page, `ingredient-${i.name}`), line(i), `the row of ${i.name}`);
  same(await id(page, 'stock-low').count(), 0, 'nothing runs low, so nothing says it does');
  same(await text(page, 'missing-coverage'), '1 dish doesn’t track stock', 'the way to the menu');
  await look(page, 'inventory', { dark: true });
  await id(page, 'inventory-search').fill('bun');
  check((await page.locator('[data-testid^="ingredient-"]').count()) === 1, 'search narrows the list to Burger buns');
  await id(page, 'inventory-search').fill('zzz');
  await page.getByText('No results for “zzz”').waitFor();
  await id(page, 'inventory-search').fill('');
  await id(page, 'missing-coverage').click();
  await id(page, 'menu-Chef special').waitFor();
  same(new URL(page.url()).pathname + new URL(page.url()).search, '/owner/menu?show=without-recipe', 'the menu opens on the dishes without a recipe');
  check((await id(page, 'menu-filter-without-recipe').isChecked()) && (await page.locator('[data-testid^="menu-"]').filter({ hasText: 'stock not tracked' }).count()) === 1, 'the filter is on, and one dish is listed');
  const lacking = await text(page, 'menu-Chef special');
  check(lacking.includes('Chef special') && lacking.includes('No recipe') && lacking.includes('No station'), 'the dish without a recipe or station is named');
  await id(page, 'back').click();
  await id(page, 'ingredient-Ground beef').waitFor();

  say('== Adding an ingredient');
  await id(page, 'add-ingredient').click();
  await look(page, 'add-ingredient');
  same(await id(page, 'ingredient-unit').inputValue(), 'lb', 'the unit a new ingredient starts in, for a browser from the United States');
  await id(page, 'ingredient-unit').selectOption('kg');
  await id(page, 'ingredient-name').fill('ground beef');
  await id(page, 'sheet-confirm').click();
  await id(page, 'form-refusal').waitFor();
  check((await id(page, 'add-ingredient-sheet').count()) === 1, `a name already used is refused in the sheet: “${await text(page, 'form-refusal')}”`);
  await look(page, 'add-ingredient-refused');
  await id(page, 'ingredient-name').fill('Red onions');
  await id(page, 'ingredient-opening').fill('2.5');
  await id(page, 'ingredient-threshold').fill('3');
  await save(page, 'add-ingredient-sheet');
  await toast(page, 'Ingredient added');
  same(Number((await server.ingredient('Red onions')).onHand), 2.5, 'Red onions on the server');
  await eventually(() => id(page, 'stock-low').locator('[data-testid^="ingredient-"]').allInnerTexts().then((rows) => rows.join().replace(/\s+/g, ' ')), 'Red onions 2.5 kg on hand', 'what runs low, under a title that says so');
  check((await text(page, 'stock-low')).startsWith('Running low'), 'and that title comes first');
  same(await page.locator('[data-testid^="ingredient-"]').first().getAttribute('data-testid'), 'ingredient-Red onions', 'the first ingredient of the list');
  check((await text(page, 'stock-rest')).startsWith('Everything else'), 'the rest has its own title');
  same(await id(page, 'stock-rest').getByTestId('ingredient-Red onions').count(), 0, 'Red onions among the rest');
  await look(page, 'inventory-running-low');

  say('== Add stock, waste and count on Ground beef');
  await id(page, 'ingredient-Ground beef').click();
  await id(page, 'stock-on-hand').waitFor();
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
  await id(page, 'action-receive').focus();
  await page.keyboard.press('Enter');
  await id(page, 'stock-sheet').waitFor();
  same(await focused(), 'quantity-field', 'opened from the keyboard, the sheet starts in its first field');
  await page.keyboard.press('Escape');
  await id(page, 'stock-sheet').waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement !== document.body);
  same(await focused(), 'action-receive', 'Escape closes it and goes back to the button that opened it');
  await figures(page, server, 'Ground beef', { onHand: 5, reserved: 0 });
  await id(page, 'action-receive').click();
  await id(page, 'quantity-field').fill('1,5');
  check(await id(page, 'sheet-confirm').isDisabled(), '“1,5” is not taken for 15: Save stays off');
  await page.getByText('Enter a number, for example 5 or 2.5.').waitFor();
  await look(page, 'add-stock-not-a-number');
  await id(page, 'quantity-field').fill('1.5');
  await id(page, 'note-field').fill('Morning delivery');
  await save(page, 'stock-sheet');
  await figures(page, server, 'Ground beef', { onHand: 6.5, reserved: 0 });
  await id(page, 'action-spoilage').click();
  await id(page, 'quantity-field').fill('0.25');
  check(await id(page, 'sheet-confirm').isDisabled(), 'waste needs a reason');
  await id(page, 'reason-choice-Dropped').click();
  await look(page, 'record-waste', { dark: true });
  await save(page, 'stock-sheet');
  await figures(page, server, 'Ground beef', { onHand: 6.25, reserved: 0 });
  check((await text(page, 'stock-today')).includes('Wasted today 0.25 kg'), 'today’s waste is shown: 0.25 kg');
  await id(page, 'action-count').click();
  await look(page, 'count-in-one-step');
  await id(page, 'quantity-field').fill('6');
  await save(page, 'stock-sheet');
  await toast(page, 'Count saved. On hand changed by −0.25 kg.');
  await figures(page, server, 'Ground beef', { onHand: 6, reserved: 0 });

  say('== Two burgers and one replacement use three portions, never four');
  await server.ticket('8801', [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE', mods: [] }]);
  const order = async () => (await server.get('/board')).orders.find((o) => o.displayReference === '8801');
  for (let i = 0; i < 60 && !(await order())?.portions.length; i++) await sleep(250);
  await page.reload();
  await figures(page, server, 'Ground beef', { onHand: 6, reserved: 0.3 });
  await look(page, 'ingredient-held-for-a-ticket');
  await id(page, 'action-count').click();
  await id(page, 'quantity-field').fill('5.9');
  await save(page, 'stock-sheet');
  await figures(page, server, 'Ground beef', { onHand: 5.9, reserved: 0.3 });
  const grill = (await server.get('/menu')).stations.find((s) => s.label === 'Grill').id;
  const start = async (portionNo) => {
    const o = await order();
    const p = o.portions.find((x) => x.portionNo === portionNo);
    await server.command('kitchen.startTask', { taskId: p.tasks.find((t) => t.stationId === grill).id, expectedOrderVersion: o.version, expectedRunVersion: o.run.version, expectedAttemptVersion: p.version });
  };
  await start(1);
  await start(2);
  await page.reload();
  await figures(page, server, 'Ground beef', { onHand: 5.6, reserved: 0 });
  const o = await order();
  const dropped = o.portions.find((p) => p.portionNo === 1);
  await server.command('kitchen.reportMistake', { attemptId: dropped.attemptId, kind: 'dropped', expectedOrderVersion: o.version, expectedRunVersion: o.run.version, expectedAttemptVersion: dropped.version });
  await page.reload();
  await figures(page, server, 'Ground beef', { onHand: 5.6, reserved: 0.15 });
  await start(1);
  await page.reload();
  await figures(page, server, 'Ground beef', { onHand: 5.45, reserved: 0 });
  await id(page, 'ingredient-details').click();
  await id(page, 'history').waitFor();
  const used = await page.locator('[data-testid^="movement-consumption-"]').allInnerTexts();
  same(used.length, 3, 'the history has one entry for each portion cooked');
  check(used.filter((t) => t.includes('remake')).length === 1 && used.every((t) => t.includes('#8801')), 'one of them is the remake, and all three name the ticket');
  check((await page.locator('[data-testid^="movement-consumption-"]').first().evaluate((el) => el.closest('li').querySelector('button'))) === null, 'an entry made by a ticket cannot be reversed here');
  await look(page, 'details', { dark: true });

  say('== Warning level, pack size, reversing a delivery');
  await id(page, 'action-threshold').click();
  await id(page, 'threshold-field').fill('5.5');
  await look(page, 'warning-level');
  await save(page, 'threshold-sheet');
  await id(page, 'warning-level').filter({ hasText: 'Below 5.5 kg' }).waitFor();
  same(Number((await server.ingredient('Ground beef')).lowStockThreshold), 5.5, 'the warning level on the server');
  await id(page, 'action-rename').click();
  check(await id(page, 'sheet-confirm').isDisabled(), 'the name it has is no new name');
  await id(page, 'rename-ingredient').fill('burger buns');
  await id(page, 'sheet-confirm').click();
  await id(page, 'form-refusal').waitFor();
  check((await text(page, 'form-refusal')).includes('already'), `a name another ingredient has is refused: “${await text(page, 'form-refusal')}”`);
  await id(page, 'rename-ingredient').fill('Beef');
  await look(page, 'rename-ingredient');
  await save(page, 'rename-sheet');
  await toast(page, 'Renamed to Beef');
  same(Number((await server.ingredient('Beef')).onHand), 5.45, 'the same ingredient under its new name');
  await id(page, 'action-rename').click();
  await id(page, 'rename-ingredient').fill('Ground beef');
  await save(page, 'rename-sheet');
  await id(page, 'ingredient-called').filter({ hasText: 'Ground beef' }).waitFor();
  await id(page, 'action-conversion').click();
  await id(page, 'pack-name').fill('box');
  await id(page, 'pack-amount').fill('2.5');
  await look(page, 'pack-size');
  await save(page, 'conversion-sheet');
  await id(page, 'pack-sizes').filter({ hasText: '2.5 kg' }).waitFor();
  const reverseLastDelivery = async () => {
    await page.locator('[data-testid^="movement-receipt-"]').first().evaluate((el) => el.closest('li').querySelector('button').click());
    await id(page, 'reason-sheet').waitFor();
    await id(page, 'reason-field').fill('Entered twice');
  };
  await reverseLastDelivery();
  await id(page, 'sheet-confirm').click();
  await id(page, 'form-refusal').waitFor();
  check((await text(page, 'form-refusal')).includes('was counted after this entry'), `a delivery from before a count is not reversed: “${await text(page, 'form-refusal')}”`);
  same(await id(page, 'reason-field').inputValue(), 'Entered twice', 'the reason typed for it');
  same(Number((await server.ingredient('Ground beef')).onHand), 5.45, 'Ground beef after the refusal');
  await look(page, 'reverse-refused');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await id(page, 'reason-sheet').waitFor({ state: 'detached' });
  await server.command('inventory.receive', { ingredientId: (await server.ingredient('Ground beef')).id, quantity: '1.5', unit: 'kg' });
  await page.waitForFunction(() => document.querySelectorAll('[data-testid^="movement-receipt-"]').length === 2);
  await reverseLastDelivery();
  await look(page, 'reverse');
  await save(page, 'reason-sheet');
  await page.getByText('Reversed by a later entry').waitFor();
  same(Number((await server.ingredient('Ground beef')).onHand), 5.45, 'Ground beef after reversing the 1.5 kg delivery');
  await id(page, 'back').click();
  await figures(page, server, 'Ground beef', { onHand: 5.45, reserved: 0 });
  await id(page, 'action-receive').click();
  await id(page, 'unit-picker').selectOption('box');
  await id(page, 'quantity-field').fill('2');
  await look(page, 'add-stock-by-the-pack');
  await save(page, 'stock-sheet');
  await figures(page, server, 'Ground beef', { onHand: 10.45, reserved: 0 });

  say('== Pounds for an ingredient kept in kilograms');
  await id(page, 'action-receive').click();
  await id(page, 'unit-picker').selectOption('lb');
  await id(page, 'quantity-field').fill('10');
  await look(page, 'add-stock-in-pounds');
  await save(page, 'stock-sheet');
  await id(page, 'stock-on-hand').filter({ hasText: '14.986' }).waitFor();
  same((await server.ingredient('Ground beef')).onHand, '14.985924', 'Ground beef after 10 lb were delivered');
  await id(page, 'action-count').click();
  await id(page, 'unit-picker').selectOption('kg');
  await id(page, 'quantity-field').fill('8.95');
  // The count takes the note about estimates away, so what stands below it slides up. A browser can
  // leave a movement waiting to start: here every one of them does.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    window.stalled = [];
    window.moveAgain = () => {
      Element.prototype.animate = animate;
    };
    Element.prototype.animate = function (...args) {
      const movement = animate.apply(this, args);
      movement.pause();
      window.stalled.push({ name: this.className, at: performance.now(), movement });
      return movement;
    };
  });
  await save(page, 'stock-sheet');
  await figures(page, server, 'Ground beef', { onHand: 8.95, reserved: 0 });

  say('== Movements that never start hold nothing up');
  const pressable = () =>
    page.evaluate(() => {
      const row = document.querySelector('[data-testid="ingredient-details"]');
      const { x, y, width, height } = row.getBoundingClientRect();
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      const now = performance.now();
      return {
        stalled: window.stalled.map(({ name }) => name),
        reached: row.contains(hit),
        sheets: document.querySelectorAll('.sheet-leaving').length,
        // What to read when it is not reached.
        seen: {
          hit: hit?.className,
          row: [x, y, width, height].map(Math.round).join(' '),
          holds: [row, row.parentElement, row.closest('.o-section')].map((el) => `${el.className}: ${getComputedStyle(el).pointerEvents}, ${getComputedStyle(el).translate}, ${el.getAnimations().map((a) => a.playState).join() || 'no movement'}`),
          movements: window.stalled.map(({ name, at, movement }) => `${name}, ${Math.round(now - at)} ms ago: ${movement.playState}`),
        },
      };
    });
  // Each is ended 0.6 seconds after it began. A busy machine is given more, a dead row never recovers.
  let held = await pressable();
  for (let i = 0; i < 50 && !(held.stalled.includes('o-section') && held.reached && held.sheets === 0); i++) {
    await sleep(100);
    held = await pressable();
  }
  say(`  ${JSON.stringify(held.seen)}`);
  await page.evaluate(() => window.moveAgain());
  check(held.stalled.includes('o-section') && held.stalled.some((name) => name.includes('sheet-leaving')), 'a row and a closed sheet were both left waiting to move');
  check(held.reached, 'the row can be pressed all the same');
  // A browser may keep what an ended movement said about taps, now and then: so no movement says anything about them.
  same(
    await page.evaluate(() => [window.stalled.filter(({ movement }) => movement.effect.getKeyframes().some((frame) => 'pointerEvents' in frame)).length, document.querySelectorAll('[data-gliding]').length]),
    [0, 0],
    'movements that hold taps back themselves, and parts still held back',
  );
  check(held.sheets === 0, 'and nothing of the closed sheet is left on the screen');

  say('== A count while the kitchen keeps working');
  const beef = await server.ingredient('Ground beef');
  const beefNow = async () => Number((await server.ingredient('Ground beef')).onHand);
  const beefCounts = async () => (await server.get(`/inventory/${beef.id}`)).counts;
  const openCounts = async () => (await beefCounts()).filter((c) => c.status === 'open').length;
  /** Opens Count, lets `meanwhile` happen on another device, types an amount and presses Save. */
  const count = async (amount, meanwhile) => {
    await id(page, 'action-count').click();
    await id(page, 'stock-sheet').waitFor();
    await meanwhile();
    await id(page, 'quantity-field').fill(amount);
    await id(page, 'sheet-confirm').click();
  };
  const receive = (quantity) => server.command('inventory.receive', { ingredientId: beef.id, quantity, unit: 'kg' });
  await count('8.8', () => receive('1'));
  await id(page, 'count-moved').waitFor();
  same(await text(page, 'count-moved'), '1 kg came in while you counted. Did you count before or after? Before After Not sure', 'the one question');
  same(await beefNow(), 9.95, 'nothing is saved before it is answered');
  await look(page, 'count-question', { dark: true });
  await page.keyboard.press('Escape');
  await id(page, 'stock-sheet').waitFor({ state: 'detached' });
  same(await text(page, 'refusal'), 'Nothing was saved Count the shelf once more, then save. OK', 'what not knowing leads to');
  await page.keyboard.press('Enter');
  await id(page, 'refusal').waitFor({ state: 'detached' });
  await eventually(focused, 'action-count', 'the keyboard is back on Count');
  await eventually(openCounts, 0, 'counts left open after Escape, which is not knowing');
  same(await beefNow(), 9.95, 'and Ground beef is as it was');
  await count('8.8', () => receive('0.5'));
  await look(page, 'count-question-of-a-delivery');
  await page.route('**/commands', (route) =>
    route.request().postDataJSON()?.type === 'inventory.recordCount'
      ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'BUSY', message: 'The server is busy. Try again.' } }) })
      : route.continue(),
  );
  await id(page, 'count-before').focus();
  await page.keyboard.press('Enter');
  await id(page, 'count-moved').getByTestId('form-refusal').waitFor();
  same([await focused(), await beefNow()], ['count-before', 10.45], 'an answer that did not get through is tried again from the same button: the keyboard, and beef');
  await page.unroute('**/commands');
  await id(page, 'count-before').click();
  await id(page, 'stock-sheet').waitFor({ state: 'detached' });
  await figures(page, server, 'Ground beef', { onHand: 9.3, reserved: 0 });
  check(true, 'counted before the delivery: 8.8 counted + 0.5 delivered');
  await count('9.8', () => server.command('inventory.recordSpoilage', { ingredientId: beef.id, quantity: '0.1', unit: 'kg', reason: 'Dropped' }));
  same((await text(page, 'count-moved')).split(' Did')[0], '0.1 kg went to waste while you counted.', 'what the question says of waste');
  await id(page, 'count-after').click();
  await id(page, 'stock-sheet').waitFor({ state: 'detached' });
  await figures(page, server, 'Ground beef', { onHand: 9.8, reserved: 0 });
  check(true, 'counted after the waste: 9.8 is what there is');
  await count('9.7', () => receive('0.3'));
  await id(page, 'count-not-sure').click();
  same(await text(page, 'refusal'), 'Nothing was saved Count the shelf once more, then save. OK', 'what not knowing leads to');
  await page.keyboard.press('Enter');
  await id(page, 'refusal').waitFor({ state: 'detached' });
  await eventually(openCounts, 0, 'counts left open after “Not sure”');
  await figures(page, server, 'Ground beef', { onHand: 10.1, reserved: 0 });
  await count('10', async () => {
    await receive('0.5');
    await server.command('inventory.recordSpoilage', { ingredientId: beef.id, quantity: '0.5', unit: 'kg', reason: 'Dropped' });
  });
  same((await text(page, 'count-moved')).split(' Did')[0], 'Stock came in and went out while you counted.', 'as much in as out is asked about too');
  await id(page, 'count-not-sure').click();
  await page.keyboard.press('Enter');
  await id(page, 'refusal').waitFor({ state: 'detached' });
  await eventually(openCounts, 0, 'counts left open');
  await count('9.8', () => {});
  await toast(page, 'Count saved. On hand changed by −0.3 kg.');
  await figures(page, server, 'Ground beef', { onHand: 9.8, reserved: 0 });
  await id(page, 'action-count').click();
  await id(page, 'stock-sheet').waitFor();
  await page.keyboard.press('Escape');
  await eventually(openCounts, 0, 'counts left open by a canceled one');

  say('== A count an earlier version left open is finished or discarded');
  const leftOpen = async (amount, timing) => {
    const { countId } = await server.command('inventory.openCount', { ingredientId: beef.id });
    if (amount) await server.command('inventory.recordCount', { countId, observedQuantity: amount, unit: 'kg', timing });
    await id(page, 'count-open').waitFor();
  };
  await leftOpen('8.8', 'confirmed');
  await id(page, 'count-observed').filter({ hasText: '8.8 kg' }).waitFor();
  await receive('1');
  await look(page, 'count-left-open');
  await id(page, 'count-finalize').click();
  await toast(page, 'Count finalized');
  await figures(page, server, 'Ground beef', { onHand: 9.8, reserved: 0 });
  check(true, 'the delivery during the count is kept (8.8 counted + 1 delivered)');
  await leftOpen('4', 'ambiguous');
  await id(page, 'count-finalize').click();
  await toast(page, 'Stock count marked for recount');
  same(await beefNow(), 9.8, 'a count nobody is sure of changes nothing');
  await leftOpen();
  await id(page, 'count-record').click();
  await id(page, 'quantity-field').fill('9.8');
  await save(page, 'stock-sheet');
  await id(page, 'count-open').waitFor({ state: 'detached' });
  same([await openCounts(), await beefNow()], [0, 9.8], 'one without an amount is finished from its own button: open counts, and beef');
  await leftOpen('4', 'confirmed');
  await id(page, 'action-count').click();
  await id(page, 'confirm').waitFor();
  check((await text(page, 'confirm')).includes('counted 4 kg. If you start over, that amount is discarded.'), `a new count says what it replaces: “${await text(page, 'confirm')}”`);
  await look(page, 'count-not-finished');
  await id(page, 'confirm-yes').click();
  await id(page, 'quantity-field').fill('9.8');
  await save(page, 'stock-sheet');
  same([await openCounts(), await beefNow()], [0, 9.8], 'started over: open counts, and beef');
  await leftOpen('4', 'confirmed');
  await id(page, 'count-discard').click();
  await look(page, 'discard-count');
  await id(page, 'confirm-yes').click();
  await toast(page, 'Count discarded. On hand stays as it was.');
  await id(page, 'count-open').waitFor({ state: 'detached' });
  same([await openCounts(), await beefNow()], [0, 9.8], 'discarded: open counts, and beef');
  await id(page, 'ingredient-details').click();
  await page.getByText('Needs recount').first().waitFor();
  await page.getByText('Discarded').first().waitFor();

  say('== A long history, page by page');
  const soda = await server.ingredient('Soda cans');
  for (let i = 0; i < 120; i++) await server.command('inventory.receive', { ingredientId: soda.id, quantity: '1', unit: 'each' });
  const all = [];
  for (let before = ''; before !== null; ) {
    const part = await server.get(`/inventory/${soda.id}?limit=50${before}`);
    all.push(...part.movements.map((m) => m.sequence));
    before = part.nextBeforeSequence === null ? null : `&beforeSequence=${part.nextBeforeSequence}`;
  }
  await go(page, `/inventory/${soda.id}/details`);
  await id(page, 'history').waitFor();
  const listed = () => page.locator('[data-testid^="movement-"]').evaluateAll((els) => els.map((el) => Number(el.dataset.testid.split('-').pop())));
  check((await listed()).length < all.length, 'the oldest entries are not loaded at first');
  for (let i = 0; i < 10 && (await id(page, 'history-older').count()); i++) {
    const n = (await listed()).length;
    await id(page, 'history-older').click();
    await page.waitForFunction((k) => document.querySelectorAll('[data-testid^="movement-"]').length > k, n);
  }
  check(JSON.stringify(await listed()) === JSON.stringify(all), `after the last page all ${all.length} entries are there, in order, none missing or twice`);
  const oldest = page.locator('[data-testid^="reverse-"]').last();
  const reversed = (await oldest.getAttribute('data-testid')).split('-').pop();
  await oldest.click();
  await id(page, 'reason-field').fill('Wrong ingredient');
  await save(page, 'reason-sheet');
  await page.waitForFunction((k) => document.querySelectorAll('[data-testid^="movement-"]').length === k, all.length + 1);
  check((await listed()).length === all.length + 1, 'reversing an old entry keeps the older pages open and adds one entry');
  check((await page.locator(`[data-testid^="movement-"][data-testid$="-${reversed}"]`).innerText()).includes('Reversed by a later entry') && (await id(page, `reverse-${reversed}`).count()) === 0, 'the old entry is marked as reversed and cannot be reversed again');

  say('== Recipes: a new version, a failed load, a new ingredient inside the editor');
  await go(page, '/recipes');
  await id(page, 'recipe-Burger').waitFor();
  await look(page, 'recipes', { dark: true });
  await id(page, 'recipe-Burger').click();
  await id(page, 'version-1').waitFor();
  await look(page, 'recipe');
  await page.route('**/menu', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'The server couldn’t complete that. Try again.' } }) }));
  await id(page, 'edit-recipe').click();
  await id(page, 'recipe-lookups-error').waitFor();
  check(await id(page, 'sheet-confirm').isDisabled(), 'publishing is off while the modifiers have not loaded');
  await look(page, 'recipe-editor-not-loaded');
  await page.unroute('**/menu');
  await id(page, 'recipe-lookups-error').getByRole('button').click();
  await id(page, 'rule-mod_cheese').waitFor();
  check(await id(page, 'sheet-confirm').isEnabled(), 'after they load, it can be published');
  await look(page, 'recipe-editor', { dark: true });
  await id(page, 'component-amount').nth(1).fill('0.18');
  await id(page, 'rule-mod_gluten_free').selectOption('none');
  let answer;
  const answered = new Promise((resolve) => (answer = resolve));
  await page.route('**/recipes', async (route) => {
    await answered;
    await route.abort();
  });
  await save(page, 'recipe-editor');
  await sleep(300);
  check(await id(page, 'edit-recipe').isDisabled(), 'Edit is off while the page still holds the recipe from before');
  answer();
  await id(page, 'load-error').waitFor();
  check((await id(page, 'edit-recipe').isDisabled()) && (await text(page, 'load-error')).startsWith('Couldn’t refresh.'), 'and stays off when the new one could not be read, which is said');
  await page.unroute('**/recipes');
  await id(page, 'load-error').getByRole('button').click();
  await id(page, 'version-2').waitFor();
  await eventually(() => id(page, 'edit-recipe').isEnabled(), true, 'with the new version read, Edit is on again');
  await id(page, 'edit-recipe').click();
  same(await id(page, 'component-amount').nth(1).inputValue(), '0.18', 'and starts from the new amount');
  await page.keyboard.press('Escape');
  await id(page, 'recipe-editor').waitFor({ state: 'detached' });
  const burger = (await server.get('/recipes')).recipes.find((r) => r.name === 'Burger');
  same(
    [burger.versionNumber, Object.fromEntries(burger.components.map((c) => [c.ingredient, Number(c.enteredQuantity)])), burger.modifierRules.map((r) => [r.externalModifierId, r.effect, Number(r.deltaBaseQuantity ?? 0)]).sort()],
    [2, { 'Burger buns': 1, 'Ground beef': 0.18 }, [['mod_cheese', 'adjust', 1], ['mod_extra_patty', 'adjust', 0.15], ['mod_gluten_free', 'none', 0], ['mod_no_bun', 'adjust', -1], ['mod_well_done', 'none', 0]]],
    'version 2 on the server: the changed amount, the new rule, and every other rule as it was',
  );

  say('== A recipe for a menu item: the link fails, and trying again does not make a second recipe');
  const recipesBefore = (await server.get('/recipes')).recipes.length;
  await go(page, '/setup/recipes');
  same(await text(page, 'coverage-summary'), '5 of 6 dishes track stock', 'the menu');
  same(await page.evaluate(() => location.pathname + location.search), '/owner/menu?show=without-recipe', 'where the old address of the best sellers leads');
  await look(page, 'menu-without-recipe', { dark: true });
  await id(page, 'menu-Chef special').click();
  await id(page, 'menu-write-recipe').click();
  check((await id(page, 'recipe-name').inputValue()) === 'Chef special', 'the recipe starts with the item’s name');
  await id(page, 'component-new').click();
  await id(page, 'new-ingredient-name').fill('red onions');
  check(await id(page, 'new-ingredient-create').isDisabled(), 'an ingredient that is already in the list is not created twice');
  await id(page, 'new-ingredient-name').fill('Halibut');
  await id(page, 'new-ingredient-unit').selectOption('kg');
  await look(page, 'recipe-editor-new-ingredient');
  await id(page, 'new-ingredient-create').click();
  await id(page, 'new-ingredient-name').waitFor({ state: 'detached' });
  await id(page, 'component-amount').first().fill('0.2');
  let refused = 0;
  await page.route('**/commands', (route) => {
    if (route.request().postDataJSON()?.type !== 'config.mapMenuItem') return route.continue();
    refused += 1;
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'BUSY', message: 'The server is busy. Try again.' } }) });
  });
  await id(page, 'recipe-editor').getByTestId('sheet-confirm').click();
  await id(page, 'form-refusal').waitFor();
  same([refused, (await server.get('/recipes')).recipes.length - recipesBefore], [1, 1], 'link attempts refused, and recipes added so far');
  await look(page, 'recipe-editor-link-failed');
  await page.unroute('**/commands');
  await save(page, 'recipe-editor');
  same(await text(page, 'menu-recipe-said'), 'Recipe published', 'what a screen reader is told in the dish, which is still open');
  same(await id(page, 'menu-recipe').evaluate((el) => el.selectedOptions[0].textContent), 'Chef special', 'its recipe there');
  same(await focused(), 'menu-write-recipe', 'the keyboard is back on the button that opened the recipe');
  await look(page, 'dish-with-its-new-recipe');
  await page.keyboard.press('Escape');
  const recipesNow = (await server.get('/recipes')).recipes.filter((r) => r.name === 'Chef special');
  same([recipesNow.length, recipesNow[0].versionNumber, recipesNow[0].menuItems.length], [1, 1, 1], 'Chef special on the server: recipes, version, menu items linked');

  say('== A recipe is edited from the menu only in its newest version');
  await page.goto(`${WEB}/owner/menu`);
  await id(page, 'menu-Chef special').waitFor();
  await id(page, 'tab-inventory').click();
  await id(page, 'ingredient-Halibut').waitFor();
  let allow;
  const letGo = new Promise((resolve) => {
    allow = resolve;
  });
  await page.route('**/recipes', async (route) => {
    await letGo;
    await route.continue();
  });
  await page.goBack();
  await id(page, 'menu-Chef special').click();
  check(await id(page, 'menu-write-recipe').isDisabled(), 'the recipe kept from before cannot be edited until the server has answered');
  allow();
  await eventually(() => id(page, 'menu-write-recipe').isEnabled(), true, 'and then it can');
  await page.unroute('**/recipes');
  await id(page, 'menu-write-recipe').click();
  await id(page, 'component-amount').first().fill('0.3');
  await save(page, 'recipe-editor');
  await id(page, 'menu-write-recipe').click();
  same(await id(page, 'component-amount').first().inputValue(), '0.3', 'edited again at once, it starts from the version just published');
  await page.keyboard.press('Escape');
  await id(page, 'recipe-editor').waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await page.goto(`${WEB}/owner/menu?show=without-recipe`);
  await eventually(() => text(page, 'coverage-summary'), '6 of 6 dishes track stock', 'the menu');
  same(await text(page, 'menu-all-tracked'), 'Every dish has a recipe', 'and the list of dishes without a recipe');

  say('== Sending a category to its stations, checked dish by dish');
  const before = await server.routing();
  await go(page, '/setup/categories');
  await id(page, 'category-Sides').waitFor();
  same(await page.evaluate(() => location.pathname + location.search), '/owner/menu', 'where the old address of the categories leads');
  same(await text(page, 'needs-station'), 'Needs a station Chef special Choose station Their tickets can’t reach the kitchen until you choose one.', 'what comes first: the dish whose tickets wait');
  await look(page, 'menu', { dark: true });
  await id(page, 'category-Sides').click();
  check(await id(page, 'sheet-confirm').isDisabled(), 'dishes that go to different stations start with nothing chosen, and Save is off');
  await id(page, 'category-station-Grill').check();
  await id(page, 'category-station-Fry').check();
  await look(page, 'category-stations', { dark: true });
  await save(page, 'category-sheet');
  await toast(page, '2 dishes sent to their stations');
  same(await server.routing(), { ...before, Fries: ['Grill', 'Fry'], 'House salad': ['Grill', 'Fry'] }, 'every dish’s stations on the server: only the two sides changed');
  await id(page, 'category-none').click();
  await id(page, 'category-station-Assembly').check();
  await save(page, 'category-sheet');
  await toast(page, '1 dish sent to its stations');
  same((await server.routing())['Chef special'], ['Assembly'], 'Chef special, which has no category');
  await id(page, 'needs-station').waitFor({ state: 'detached' });

  say('== One dish at a time');
  await go(page, '/setup/menu');
  await id(page, 'menu-House salad').click();
  await id(page, 'menu-station-Grill').uncheck();
  await id(page, 'menu-station-Fry').uncheck();
  await id(page, 'menu-station-Assembly').check();
  await look(page, 'menu-item', { dark: true });
  await save(page, 'menu-item-sheet');
  await toast(page, 'House salad saved');
  const salad = (await server.get('/menu')).items.find((i) => i.name === 'House salad');
  same([(await server.routing())['House salad'], salad.recipeName, salad.quantityKind], [['Assembly'], 'House salad', 'count'], 'House salad: new station, same recipe, still by the portion');
  await id(page, 'menu-search').fill('sides');
  same(await page.locator('.o-section:has([data-testid^="category-"]) [data-testid^="menu-"]').evaluateAll((rows) => rows.map((row) => row.dataset.testid).sort()), ['menu-Fries', 'menu-House salad'], 'the dishes found by their category');
  await id(page, 'menu-search').fill('zzz');
  await page.getByText('No results for “zzz”').waitFor();
  await id(page, 'menu-search').fill('');

  say('== A station breaks down: its open work goes to another one, its dishes stay');
  const heldBefore = await server.ingredient('Ground beef');
  await server.command('config.mapMenuItem', { menuItemId: (await server.get('/menu')).items.find((i) => i.name === 'Soda').id, recipeId: null, stationIds: [(await server.get('/menu')).stations.find((st) => st.label === 'Fry').id], quantityKind: 'count' });
  const { order: broken } = await server.ticket('7801', [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE' }]);
  const tasks = async () => {
    const { orders } = await server.get('/board');
    return (orders.find((o) => o.displayReference === '7801')?.portions ?? []).flatMap((portion) => portion.tasks.filter((t) => t.state !== 'canceled').map((t) => t.stationLabel)).sort();
  };
  await eventually(async () => (await tasks()).filter((l) => l === 'Grill').length, 2, 'portions of the ticket waiting at Grill');
  const openAt = async (label) => (await server.get('/board')).orders.flatMap((o) => o.portions.flatMap((p) => p.tasks)).filter((t) => t.stationLabel === label && ['queued', 'preparing'].includes(t.state)).length;
  const atGrill = await openAt('Grill');
  const others = (await tasks()).filter((l) => l !== 'Grill');
  const beefHeld = Number((await server.ingredient('Ground beef')).reserved);
  const routes = await server.routing();
  await go(page, '/setup/stations');
  await id(page, 'station-move-Grill').click();
  await id(page, 'move-station-sheet').waitFor();
  check(await id(page, 'sheet-confirm').isDisabled(), 'nothing is moved before a station is chosen');
  await id(page, 'move-to').selectOption({ label: 'Fry' });
  check(!(await id(page, 'move-future').isChecked()), 'new orders stay where they are unless it is asked');
  await look(page, 'move-station', { dark: true });
  await save(page, 'move-station-sheet');
  await toast(page, `${atGrill} portions moved from Grill to Fry.`);
  same(await openAt('Grill'), 0, 'portions still open at Grill, of any ticket');
  same(await tasks(), [...others, 'Fry', 'Fry'].sort(), 'where the ticket is prepared now');
  same(await server.routing(), routes, 'where new orders go: as before');
  same([Number((await server.ingredient('Ground beef')).reserved), Number((await server.ingredient('Ground beef')).onHand)], [beefHeld, Number(heldBefore.onHand)], 'beef held and on hand: moving changes no stock');

  say('== Refusals and a server that does not answer');
  await id(page, 'station-remove-Grill').click();
  await look(page, 'remove-station');
  await id(page, 'confirm-yes').click();
  await id(page, 'form-refusal').waitFor();
  check((await server.get('/menu')).stations.some((s) => s.label === 'Grill'), `a station in use is not removed: “${await text(page, 'form-refusal')}”`);
  await look(page, 'remove-station-refused');
  await id(page, 'remove-move').click();
  await id(page, 'move-station-sheet').waitFor();
  await id(page, 'move-to').selectOption({ label: 'Fry' });
  await look(page, 'move-and-remove');
  await save(page, 'move-station-sheet');
  await toast(page, 'Grill is removed');
  same((await server.get('/menu')).stations.some((st) => st.label === 'Grill'), false, 'Grill among the stations');
  // Which stations, not in which order: a set has none.
  const sorted = (routing) => Object.fromEntries(Object.entries(routing).map(([dish, at]) => [dish, [...at].sort()]));
  same(sorted(await server.routing()), Object.fromEntries(Object.entries(routes).map(([dish, at]) => [dish, [...new Set(at.map((l) => (l === 'Grill' ? 'Fry' : l)))].sort()])), 'every dish that went to Grill now goes to Fry');
  await http('POST', `${server.at}/dev/simpos/orders/${broken.id}/actions`, { token: server.token, body: { action: 'cancel' } });
  await eventually(async () => Number((await server.ingredient('Ground beef')).reserved), 0, 'beef held once the ticket is canceled');
  await page.route('**/inventory', (route) => (route.request().resourceType() === 'document' ? route.continue() : route.abort()));
  await go(page, '/inventory');
  await id(page, 'load-error').waitFor({ timeout: 30_000 });
  await look(page, 'inventory-no-answer');
  await page.unroute('**/inventory');
  await id(page, 'load-error').getByRole('button').click();
  await id(page, 'ingredient-Ground beef').waitFor();
  check((await id(page, 'load-error').count()) === 0, '“Try again” brings the list back');

  say('== A count names what it counts, and a list that did not load is not an empty one');
  await go(page, `/inventory/${(await server.ingredient('Potatoes')).id}`);
  await id(page, 'action-count').click();
  await id(page, 'stock-sheet').waitFor();
  same(await text(page, 'stock-sheet').then((words) => words.split(' Quantity')[0]), 'Count Potatoes', 'what is counted');
  check((await text(page, 'stock-sheet')).includes('Count everything on the shelf. What is held for tickets is part of it.'), 'and that everything on the shelf belongs to it');
  const room = await id(page, 'stock-sheet').evaluate((el) => el.offsetHeight);
  check(await id(page, 'sheet-confirm').isDisabled(), 'nothing to save before a number is typed');
  await id(page, 'quantity-field').fill('11.6');
  same(await text(page, 'sheet-confirm'), 'Save', 'the button');
  same(await id(page, 'stock-sheet').evaluate((el) => el.offsetHeight), room, 'nothing moved when the number came');
  await look(page, 'count-sheet');
  await page.keyboard.press('Escape');
  await id(page, 'stock-sheet').waitFor({ state: 'detached' });
  await page.route('**/recipes', (route) => (route.request().resourceType() === 'document' ? route.continue() : route.abort()));
  await go(page, '/setup/menu');
  await id(page, 'menu-Burger').click();
  await id(page, 'menu-recipes-error').waitFor();
  check((await text(page, 'menu-recipes-error')).startsWith('The recipes couldn’t be loaded, so this one stays as it is.'), 'recipes that did not load are not shown as none');
  check(await id(page, 'menu-recipe').isDisabled(), 'and nothing can be chosen from a list that is not there');
  same(await id(page, 'menu-recipe').evaluate((el) => el.selectedOptions[0].textContent), 'Burger', 'the recipe the dish has is still named');
  await look(page, 'menu-item-not-loaded');
  await page.unroute('**/recipes');
  await id(page, 'menu-recipes-error').getByRole('button').click();
  await id(page, 'menu-recipes-error').waitFor({ state: 'detached' });
  check(await id(page, 'menu-recipe').isEnabled(), '“Try again” brings the choice back');
  await page.keyboard.press('Escape');
  const burgerId = (await server.get('/recipes')).recipes.find((r) => r.name === 'Burger').id;
  await page.route('**/versions', (route) => route.abort());
  await go(page, `/recipes/${burgerId}`);
  await id(page, 'versions-error').waitFor();
  check((await text(page, 'versions-error')).startsWith('Couldn’t load the versions.') && (await id(page, 'edit-recipe').count()) === 1, 'a history that did not load says so, next to the recipe that did');
  await look(page, 'versions-not-loaded');
  await page.unroute('**/versions');
  await id(page, 'versions-error').getByRole('button').click();
  await id(page, 'version-1').waitFor();
  check((await id(page, 'versions-error').count()) === 0, 'and “Try again” brings it back');

  say('== A long list of ingredients is searched, not scrolled');
  for (const name of ['Jalapeño', 'Avocado', 'Red onion', 'Romaine', 'Cheddar', 'Mustard', 'Mayonnaise', 'Oat milk', 'Black beans']) await server.command('inventory.createIngredient', { name, baseUnit: 'kg' });
  await go(page, `/recipes/${burgerId}`);
  await id(page, 'edit-recipe').click();
  await id(page, 'component-ingredient').nth(1).click();
  await id(page, 'component-ingredient-search').fill('jalapeno');
  same(await id(page, 'component-ingredient-sheet').locator('li').allInnerTexts(), ['Jalapeño'], 'found without its accent');
  await look(page, 'ingredient-search');
  await id(page, 'component-ingredient-search').fill('zzz');
  check((await text(page, 'component-ingredient-sheet')).includes('No ingredient matches.'), 'a search that finds nothing says so');
  await id(page, 'component-ingredient-search').fill('avo');
  await id(page, 'component-ingredient-sheet').locator('li button').click();
  same((await id(page, 'component-ingredient').nth(1).innerText()).trim(), 'Avocado', 'the one that was chosen');
  check((await id(page, 'recipe-editor').count()) === 1, 'and the recipe is still open under it');
  await page.keyboard.press('Escape');

  say('== Someone who may manage stock but not correct it');
  const person = { email: 'morgan.shift@example.test', password: 'synthetic-shift-lead' };
  const invited = await server.command('access.invite', { displayName: 'Morgan Shift', email: person.email, role: 'manager', permissions: ['inventory.view', 'inventory.manage', 'kitchen.view'] });
  await http('POST', `${API}/auth/invitations/redeem`, { body: { code: invited.shownOnce.code, password: person.password } });
  const limited = await open(browser, TABLET, 'limited', person, '/inventory');
  await id(limited, 'ingredient-Potatoes').click();
  await id(limited, 'action-count').click();
  await id(limited, 'quantity-field').fill('11');
  await save(limited, 'stock-sheet');
  await toast(limited, 'Counted amount saved. An owner or manager finalizes it.');
  await id(limited, 'count-observed').filter({ hasText: '11 kg' }).waitFor();
  check((await id(limited, 'count-finalize').count()) === 0, 'they can count, but applying the count is left to someone who may correct stock');
  same(Number((await server.ingredient('Potatoes')).onHand), 11.6, 'and until then Potatoes stays as it was');
  await look(limited, 'count-waiting-for-a-manager');
  check((await limited.locator('[data-testid^="reverse-"]').count()) === 0, 'they are not offered Reverse');
  const unfinished = (await server.get('/menu')).items.find((i) => i.name === 'House salad');
  await server.command('config.mapMenuItem', { menuItemId: unfinished.id, recipeId: null, stationIds: unfinished.stationIds, quantityKind: 'count' });
  await go(limited, '/inventory');
  await eventually(() => text(limited, 'not-set-up'), 'Menu items not fully set up House salad No recipe · stock not tracked Soda No recipe · stock not tracked The owner or a manager can finish them in Menu.', 'which dishes the numbers leave out, to read');
  same(await id(limited, 'not-set-up').locator('a, button').count(), 0, 'things to press there');
  await look(limited, 'inventory-without-the-menu');
  await id(limited, 'inventory-recipes').click();
  await id(limited, 'recipe-Burger').waitFor();
  check(true, 'without the menu, the recipes are opened from Inventory');
  await id(limited, 'back').click();
  await id(limited, 'ingredient-Potatoes').waitFor();
  await go(page, `/inventory/${(await server.ingredient('Potatoes')).id}`);
  await id(page, 'count-by').filter({ hasText: 'Morgan Shift' }).waitFor();
  await look(page, 'count-of-somebody-else');
  await id(page, 'count-finalize').click();
  await figures(page, server, 'Potatoes', { onHand: 11, reserved: 0 });

  say('== Someone who may read the menu but not change it');
  const reader = { email: 'riley.reader@example.test', password: 'synthetic-menu-reader' };
  const asked = await server.command('access.invite', { displayName: 'Riley Reader', email: reader.email, role: 'manager', permissions: ['pos.manage', 'kitchen.view'] });
  await http('POST', `${API}/auth/invitations/redeem`, { body: { code: asked.shownOnce.code, password: reader.password } });
  const reading = await open(browser, PHONE, 'reading', reader, '/menu');
  await id(reading, 'menu-Burger').waitFor();
  same(await reading.locator('.o-body button').count(), 0, 'buttons on the menu');
  check(/^Burger Tracks stock Goes to /.test(await text(reading, 'menu-Burger')), 'where a dish goes, and that it has a recipe, is there to read');
  await look(reading, 'phone-menu-to-read');
  await go(limited, '/setup/opening-count');
  await limited.getByRole('heading', { name: 'No access' }).waitFor();
  await look(limited, 'opening-count-no-access');

  say('== The same stock on a phone');
  const phone = await open(browser, PHONE, 'phone', OWNER, '/inventory');
  await id(phone, 'ingredient-Ground beef').waitFor();
  await look(phone, 'phone-inventory', { dark: true });
  await id(phone, 'ingredient-Ground beef').click();
  await figures(phone, server, 'Ground beef', { onHand: 9.8, reserved: 0 });
  await look(phone, 'phone-ingredient');
  await id(phone, 'ingredient-details').click();
  await id(phone, 'history').waitFor();
  await look(phone, 'phone-details');
  await go(phone, '/menu');
  await id(phone, 'menu-Burger').waitFor();
  await look(phone, 'phone-menu', { dark: true });
  await id(phone, 'menu-Burger').click();
  await id(phone, 'menu-item-sheet').waitFor();
  await look(phone, 'phone-dish');
  await go(phone, '/recipes');
  await id(phone, 'recipe-Burger').click();
  await id(phone, 'edit-recipe').click();
  await id(phone, 'rule-mod_cheese').waitFor();
  await look(phone, 'phone-recipe-editor');
}

// ---- A new restaurant, set up on a phone

async function setupPart(browser) {
  const person = { email: 'sam.setup@example.test', password: 'synthetic-setup-owner' };
  const { token } = await http('POST', `${API}/auth/signup`, { body: { ...person, displayName: 'Sam Setup' } });
  const { locationId } = await http('POST', `${API}/businesses`, { token, body: { businessName: 'Synthetic Bistro', locationName: 'Main', timezone: 'America/Chicago' } });
  const server = serverFor(token, locationId);
  const page = await open(browser, PHONE, 'setup', person, '/setup/checklist');
  const step = async (key) => (await server.get('/setup')).steps.find((s) => s.key === key).done;

  say('== [setup] A new restaurant: nothing is there yet, and every screen says what to do');
  await id(page, 'setup-progress').waitFor();
  same(await text(page, 'setup-progress'), '0 of 4 steps done', 'the checklist');
  const addresses = await page.locator('main [data-testid^="setup-"][href]').evaluateAll((els) => els.map((el) => el.getAttribute('href').replace('/owner', '')));
  same(addresses, ['/setup/pos', '/menu', '/setup/team', '/setup/test-ticket', '/menu?show=without-recipe', '/setup/opening-count'], 'each step opens its own screen');
  await look(page, 'phone-checklist', { dark: true });
  for (const [path, title, name] of [
    ['/inventory', 'No ingredients yet', 'phone-inventory-empty'],
    ['/recipes', 'No recipes yet', 'phone-recipes-empty'],
    ['/menu', 'No menu items', 'phone-menu-empty'],
    ['/menu?show=without-recipe', 'No menu items', 'phone-menu-without-recipe-empty'],
    ['/setup/opening-count', 'No ingredients yet', 'phone-opening-count-empty'],
  ]) {
    await go(page, path);
    await page.getByRole('heading', { name: title }).waitFor();
    await look(page, name);
  }

  say('== [setup] Stations: ready-made, own name, rename, remove');
  await go(page, '/setup/stations');
  await page.getByRole('heading', { name: 'No stations yet' }).waitFor();
  await look(page, 'phone-stations-empty');
  for (const name of ['Grill', 'Fryer', 'Prep']) {
    await id(page, `preset-${name}`).click();
    await toast(page, `${name} added`);
    await id(page, `preset-${name}`).waitFor({ state: 'detached' });
  }
  await id(page, 'add-station').click();
  await id(page, 'station-name').fill('Cold line');
  await look(page, 'phone-station-name');
  await id(page, 'station-name').press('Enter');
  await toast(page, 'Cold line added');
  await id(page, 'station-rename-Cold line').click();
  await id(page, 'station-name').fill('Salads');
  await save(page, 'station-sheet');
  await toast(page, 'Renamed to Salads');
  await id(page, 'station-remove-Prep').click();
  await id(page, 'confirm-yes').click();
  await toast(page, 'Prep removed');
  same((await server.get('/menu')).stations.map((s) => s.label), ['Grill', 'Fryer', 'Salads'], 'stations on the server');
  await look(page, 'phone-stations');

  // Connecting the POS has its own screens, built and tested elsewhere.
  const connected = await server.command('pos.connect', { provider: 'simulated' });
  await server.command('pos.mapLocation', { connectionId: connected.connectionId, externalLocationId: connected.locations[0].externalLocationId });
  await server.command('pos.importMenu', { connectionId: connected.connectionId });

  say('== [setup] The menu goes to its stations, category by category');
  await go(page, '/menu');
  const needing = () => page.locator('[data-testid^="needs-station-"], [data-testid^="needs-category-"]').evaluateAll((rows) => rows.map((row) => row.dataset.testid).sort().join());
  await eventually(needing, 'needs-category-Mains,needs-category-Sides,needs-station-Chef special,needs-station-Soda', 'a category is one row while none of its dishes has a station, and one dish alone is a dish');
  await look(page, 'phone-menu-needs-stations', { dark: true });
  for (const [row, station, stations, message] of [
    ['needs-category-Mains', 'category', ['Grill'], '2 dishes sent to their stations'],
    ['category-Sides', 'category', ['Fryer', 'Salads'], '2 dishes sent to their stations'],
    ['category-Drinks', 'category', ['Salads'], '1 dish sent to its stations'],
    ['needs-station-Chef special', 'menu', ['Grill'], 'Chef special saved'],
  ]) {
    await id(page, row).click();
    for (const s of stations) await id(page, `${station}-station-${s}`).check();
    if (row === 'category-Sides') await look(page, 'phone-category-stations');
    await save(page, station === 'menu' ? 'menu-item-sheet' : 'category-sheet');
    await toast(page, message);
  }
  await id(page, 'needs-station').waitFor({ state: 'detached' });
  same(
    await server.routing(),
    { 'Brisket by weight': ['Grill'], Burger: ['Grill'], 'Chef special': ['Grill'], Fries: ['Fryer', 'Salads'], 'House salad': ['Fryer', 'Salads'], Soda: ['Salads'] },
    'every dish’s stations on the server',
  );
  await look(page, 'phone-menu-routed');

  say('== [setup] The first ticket');
  await go(page, '/setup/test-ticket');
  await id(page, 'test-ticket-waiting').waitFor();
  await look(page, 'phone-test-ticket-waiting', { dark: true });
  // As in the app a restaurant gets: the practice POS is there, and nothing to send a ticket with.
  await page.route('**/api/v1/meta', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), developmentControls: false } });
  });
  await go(page, '/setup/test-ticket');
  await page.getByText('This step finishes with the first order from your own POS.').waitFor();
  same([await page.locator('.spinner').count(), await id(page, 'send-test-ticket').count()], [0, 0], 'where no ticket can come by itself, nothing turns as if one were on its way');
  await look(page, 'phone-test-ticket-not-yet');
  await page.unroute('**/api/v1/meta');
  await go(page, '/setup/test-ticket');
  await id(page, 'send-test-ticket').click();
  await id(page, 'test-ticket-arrived').waitFor({ timeout: 30_000 });
  check(await step('test_ticket'), 'the ticket reached the kitchen, and the screen noticed on its own');
  await look(page, 'phone-test-ticket-arrived');

  say('== [setup] A first recipe, then the opening count');
  await go(page, '/menu?show=without-recipe');
  same(await text(page, 'coverage-summary'), '0 of 6 dishes track stock', 'the menu');
  await id(page, 'menu-Burger').click();
  await id(page, 'menu-write-recipe').click();
  for (const [i, [name, unit, amount]] of [['Beef patties', 'each', '1'], ['Cheddar', 'g', '25'], ['Buns', 'each', '1']].entries()) {
    if (i > 0) await id(page, 'add-component').click();
    await id(page, 'component').nth(i).getByTestId('component-new').click();
    await id(page, 'new-ingredient-name').fill(name);
    await id(page, 'new-ingredient-unit').selectOption(unit);
    await id(page, 'new-ingredient-create').click();
    await id(page, 'new-ingredient-name').waitFor({ state: 'detached' });
    await id(page, 'component').nth(i).getByTestId('component-amount').fill(amount);
  }
  await save(page, 'recipe-editor');
  same(await text(page, 'menu-recipe-said'), 'Recipe published', 'what is said in the dish');
  await save(page, 'menu-item-sheet');
  await toast(page, 'Burger saved');
  const { recipes } = await server.get('/recipes');
  same(recipes.map((r) => [r.name, Object.fromEntries(r.components.map((c) => [c.ingredient, `${Number(c.enteredQuantity)} ${c.enteredUnit}`]).sort())]), [['Burger', { 'Beef patties': '1 each', Buns: '1 each', Cheddar: '25 g' }]], 'the recipe on the server');
  await eventually(() => text(page, 'coverage-summary'), '1 of 6 dishes tracks stock', 'the menu');

  await go(page, '/setup/opening-count');
  await id(page, 'opening-Buns').waitFor();
  check(await id(page, 'opening-save').isDisabled(), 'with nothing typed there is nothing to save');
  await id(page, 'opening-Beef patties').fill('40');
  await id(page, 'opening-Beef patties').press('Enter');
  check((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'opening-Buns', 'Return moves to the next line and saves nothing');
  await id(page, 'opening-Buns').fill('a few');
  await id(page, 'opening-invalid').waitFor();
  check(await id(page, 'opening-save').isDisabled(), 'an amount that is not a number keeps Save off');
  same(await text(page, 'opening-invalid'), 'Not a number: Buns', 'what is wrong is named under the list');
  same(await text(page, 'opening-problem-Buns'), 'Enter a number, for example 5 or 2.5.', 'and said under its own line');
  await id(page, 'opening-Cheddar').fill('2.');
  same(await id(page, 'opening-problem-Cheddar').count(), 0, 'a number on its way, still being typed, is not called wrong');
  await id(page, 'opening-go').click();
  same(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'opening-Buns', 'one tap goes to the line that is wrong');
  await id(page, 'opening-problem-Cheddar').waitFor();
  await look(page, 'phone-opening-count-not-a-number');
  await id(page, 'opening-Buns').fill('');
  await id(page, 'opening-Cheddar').fill('1250.5');
  same(await text(page, 'opening-save'), 'Save 2 counts', 'the button');
  await look(page, 'phone-opening-count', { dark: true });
  await id(page, 'opening-save').click();
  await toast(page, '2 ingredients counted');
  const counted = (await server.get('/inventory')).ingredients;
  same(Object.fromEntries(counted.map((i) => [i.name, [Number(i.onHand), i.baseUnit]]).sort()), { 'Beef patties': [40, 'each'], Buns: [0, 'each'], Cheddar: [1250.5, 'g'] }, 'the shelf on the server after one Save');
  const buns = await server.get(`/inventory/${counted.find((i) => i.name === 'Buns').id}`);
  same([buns.counts.length, buns.movements.length], [0, 0], 'the line left empty was not counted: counts and movements for Buns');
  check(!(await step('opening_count')), 'so the opening count is not finished yet');
  await id(page, 'opening-Buns').fill('0');
  await id(page, 'opening-save').click();
  await toast(page, '1 ingredient counted');
  check(await step('opening_count'), 'counting zero is a count: the step is done');

  await id(page, 'back').click();
  await id(page, 'setup-progress').waitFor();
  const setup = await server.get('/setup');
  same([await text(page, 'setup-progress'), setup.nextStep], ['3 of 4 steps done', 'device'], 'the checklist and the next step');
  same(setup.completedCount, 9, 'steps done; pairing a screen and inviting staff are left');
  check((await text(page, 'setup-recipes')).endsWith('Done') && (await text(page, 'setup-count')).endsWith('Done'), 'both steps about stock are marked done');
  await look(page, 'phone-checklist-later');

  say('== [setup] The setup screens on a tablet');
  const tablet = await open(browser, TABLET, 'setup tablet', person, '/setup/checklist');
  await id(tablet, 'setup-progress').waitFor();
  await look(tablet, 'checklist', { dark: true });
  await go(tablet, '/setup/opening-count');
  await id(tablet, 'opening-Buns').waitFor();
  await look(tablet, 'opening-count');
  await go(tablet, '/setup/stations');
  await id(tablet, 'station-Grill').waitFor();
  await look(tablet, 'stations');
  await go(tablet, '/setup/test-ticket');
  await id(tablet, 'test-ticket-arrived').waitFor();
  await look(tablet, 'test-ticket');
}

const wanted = process.argv[2];
const parts = Object.entries({ stock: stockPart, setup: setupPart }).filter(([name]) => !wanted || name === wanted);
if (parts.length === 0) throw new Error(`There is no part called ${wanted}. Choose stock or setup.`);
await run({ name: 'owner-stock', database: 'relay_test_webstock' }, async (browser, out) => {
  OUT = out;
  // The two parts use different restaurants, so they run at the same time.
  const results = await Promise.allSettled(parts.map(([, part]) => part(browser)));
  const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${parts[i][0]}: ${r.reason.message}`] : []));
  if (failed.length) throw new Error(failed.join('\n        '));
});
