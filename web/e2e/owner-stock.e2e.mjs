#!/usr/bin/env node
// Drives the owner's stock and setup screens against the real local stack: the real server, its
// PostgreSQL and the Simulated POS, on a disposable test database (relay_test_webstock).
// Two owners at once: one running a stocked restaurant on a tablet, one setting up a new one on a
// phone. Every number on a screen is compared with the number the server holds.
//
//   npm run build && node e2e/owner-stock.e2e.mjs            (both parts)
//   node e2e/owner-stock.e2e.mjs stock | setup               (one part)
//
// A stack already running on the same ports is stopped first and is not restarted afterwards.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropDatabase } from '../../scripts/lib/pg.mjs';
import { API_PORT, down, up } from '../../scripts/lib/stack.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out', 'owner-stock');
const WEB_PORT = Number(process.env.RELAY_WEB_PORT ?? 4320);
const API = `http://127.0.0.1:${API_PORT}/api/v1`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const DATABASE = 'relay_test_webstock';
const OWNER = { email: 'owner@harbor.example.test', password: 'relay-demo-2026' };
const TABLET = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true, locale: 'en-US' };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, locale: 'en-US' };

const checkpoints = [];
const findings = [];
const measured = [];
const errors = [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (text) => console.log(text);

function check(condition, what) {
  if (!condition) throw new Error(`Check failed: ${what}`);
  checkpoints.push(what);
  say(`  ok  ${what}`);
}
const same = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(want)}${JSON.stringify(got) === JSON.stringify(want) ? '' : `, but got ${JSON.stringify(got)}`}`);

async function http(method, url, { token, body } = {}) {
  const response = await fetch(url, { method, headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${url.replace(API, '')} -> ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/** The same server the screens talk to, asked directly: the only source for what is true. */
function serverFor(token, locationId) {
  const at = `${API}/locations/${locationId}`;
  const get = (path) => http('GET', `${at}${path}`, { token });
  return {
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

function startWeb() {
  const child = spawn(process.execPath, [join(HERE, '..', 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--bypass-lock'], {
    cwd: join(HERE, '..'),
    env: { ...process.env, RELAY_API_BASE_URL: `http://127.0.0.1:${API_PORT}`, RELAY_WEB_PORT: String(WEB_PORT) },
    stdio: 'ignore',
  });
  return child;
}

async function waitForWeb(child) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`The web server stopped: is port ${WEB_PORT} already in use?`);
    try {
      if ((await fetch(WEB)).ok) return;
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  throw new Error('The web server did not start.');
}

const id = (page, testId) => page.getByTestId(testId);

/**
 * Measures the whole screen, as rendered, scrolled out of view or not: every control a finger has to hit is at
 * least 44 by 44 CSS pixels, and every piece of text has at least 4.5:1 contrast against what is
 * behind it (3:1 for large text), the WCAG 2.1 AA levels. Disabled controls are exempt from
 * contrast, as in WCAG, but not from size.
 */
async function measure(page, screen) {
  measured.push(screen);
  const found = await page.evaluate(() => {
    const out = [];
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
    };
    const top = [...document.querySelectorAll('dialog[open]')].pop();
    const scope = top ?? document.body;
    for (const el of scope.querySelectorAll('button, a[href], input, select, textarea, summary, [role="button"]')) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 43.5 || r.height < 43.5) out.push(`target ${Math.round(r.width)}×${Math.round(r.height)}: ${(el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40)}`);
    }
    const parse = (c) => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const [r, g, b, a = '1'] = m[1].split(/[ ,/]+/).filter(Boolean);
      return [Number(r), Number(g), Number(b), Number(a)];
    };
    const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3]));
    const backdrop = (el) => {
      const layers = [];
      for (let n = el; n; n = n.parentElement) {
        const c = parse(getComputedStyle(n).backgroundColor);
        if (c && c[3] > 0) layers.push(c);
        if (c && c[3] === 1) break;
      }
      let bg = [255, 255, 255];
      for (const layer of layers.reverse()) bg = over(layer, bg);
      return bg;
    };
    const lum = (c) => {
      const [r, g, b] = c.map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    const seen = new Set();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim();
      const el = node.parentElement;
      if (!text || !el || seen.has(el) || !visible(el)) continue;
      seen.add(el);
      if (el.closest('[disabled], [aria-disabled="true"], .sr-only')) continue;
      const st = getComputedStyle(el);
      const fg = parse(st.color);
      if (!fg) continue;
      const bg = backdrop(el);
      const shown = over(fg, bg);
      const [hi, lo] = [lum(shown), lum(bg)].sort((a, b) => b - a);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(st.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(st.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) out.push(`contrast ${ratio.toFixed(2)}:1 (${Math.round(size)}px): ${text.slice(0, 40)}`);
      if (size < 12) out.push(`text ${size}px: ${text.slice(0, 40)}`);
    }
    for (const el of scope.querySelectorAll('input[placeholder]')) {
      if (!visible(el) || el.value) continue;
      const bg = backdrop(el);
      const [hi, lo] = [lum(over(parse(getComputedStyle(el, '::placeholder').color), bg)), lum(bg)].sort((x, y) => y - x);
      if ((hi + 0.05) / (lo + 0.05) < 4.5) out.push(`placeholder contrast: ${el.placeholder}`);
    }
    if (document.documentElement.scrollWidth > innerWidth) out.push(`the page is ${document.documentElement.scrollWidth - innerWidth}px wider than the screen`);
    if (top && top.scrollWidth > top.clientWidth) out.push(`the sheet is ${top.scrollWidth - top.clientWidth}px wider than itself`);
    return out;
  });
  for (const f of found) findings.push(`${screen}: ${f}`);
  say(`  measured ${screen}: ${found.length === 0 ? 'targets and contrast fine' : found.join(' | ')}`);
}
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
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|ERR_|net::/.test(m.text())) errors.push(`${who}: ${m.text()}`);
  });
  await page.goto(`${WEB}/owner${path}`);
  await id(page, 'signin-email').fill(person.email);
  await id(page, 'signin-password').fill(person.password);
  await id(page, 'signin-submit').click();
  return page;
}
const go = (page, path) => page.goto(`${WEB}/owner${path}`);

/** Presses the sheet's button and waits for the sheet to close: the server accepted it. */
async function save(page, sheet) {
  await id(page, 'sheet-confirm').click();
  await id(page, sheet).waitFor({ state: 'detached' });
}
const toast = async (page, text) => {
  await id(page, 'toast').filter({ hasText: text }).waitFor();
  check(true, `the screen says “${text}”`);
};
const text = async (page, testId) => (await id(page, testId).innerText()).replace(/\s+/g, ' ').trim();

/** The iPad's way of writing a number, worked out here apart from the code under test. */
function written(quantity, unit) {
  const each = unit === 'each';
  const [whole, part] = Number(quantity).toFixed(3).split('.');
  const digits = each ? String(Number(quantity)) : `${Number(whole).toLocaleString('en-US')}.${part}`;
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
    for (const key of ['stock-on-hand', 'stock-reserved', 'stock-available']) shown.push((await text(page, key)).replace(/^(On hand|Reserved|Available) /, ''));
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
  for (const i of ingredients) {
    const row = await text(page, `ingredient-${i.name}`);
    const want = `On hand ${written(i.onHand, i.baseUnit)} Reserved ${written(i.reserved, i.baseUnit)} Available ${written(i.available, i.baseUnit)}`;
    check(row.endsWith(want), `${i.name}: ${want}${row.endsWith(want) ? '' : ` (screen: ${row})`}`);
  }
  const lacking = await text(page, 'missing-coverage');
  check(lacking.includes('Chef special') && lacking.includes('No recipe') && lacking.includes('No station'), 'the menu item without a recipe or station is named');
  await look(page, 'inventory', { dark: true });
  await id(page, 'inventory-search').fill('bun');
  check((await page.locator('[data-testid^="ingredient-"]').count()) === 1, 'search narrows the list to Burger buns');
  await id(page, 'inventory-search').fill('zzz');
  await page.getByText('No results for “zzz”').waitFor();
  await id(page, 'inventory-search').fill('');
  await id(page, 'inventory-filter-attention').check();
  await id(page, 'no-alerts').waitFor();
  await look(page, 'inventory-no-alerts');
  await id(page, 'inventory-filter-all').check();

  say('== Adding an ingredient');
  await id(page, 'add-ingredient').click();
  await look(page, 'add-ingredient');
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
  check((await text(page, 'ingredient-Red onions')).includes('Low'), 'below its warning level, it is marked low in words');
  await id(page, 'inventory-filter-attention').check();
  check((await page.locator('[data-testid^="ingredient-"]').count()) === 1, 'stock alerts lists only Red onions');
  await id(page, 'inventory-filter-all').check();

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
  check((await text(page, 'stock-today')).includes('Wasted today 0.250 kg'), 'today’s waste is shown: 0.250 kg');
  await id(page, 'action-count').click();
  await look(page, 'count-in-one-step');
  await id(page, 'quantity-field').fill('6');
  await save(page, 'stock-sheet');
  await toast(page, 'Count saved. On hand changed by −0.250 kg.');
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
  await id(page, 'warning-level').filter({ hasText: 'Below 5.500 kg' }).waitFor();
  same(Number((await server.ingredient('Ground beef')).lowStockThreshold), 5.5, 'the warning level on the server');
  await id(page, 'action-conversion').click();
  await id(page, 'pack-name').fill('box');
  await id(page, 'pack-amount').fill('2.5');
  await look(page, 'pack-size');
  await save(page, 'conversion-sheet');
  await id(page, 'pack-sizes').filter({ hasText: '2.500 kg' }).waitFor();
  await page.locator('[data-testid^="movement-receipt-"]').first().evaluate((el) => el.closest('li').querySelector('button').click());
  await id(page, 'reason-sheet').waitFor();
  await look(page, 'reverse');
  await id(page, 'reason-field').fill('Entered twice');
  await save(page, 'reason-sheet');
  await page.getByText('Reversed by a later entry').waitFor();
  same(Number((await server.ingredient('Ground beef')).onHand), 3.95, 'Ground beef after reversing the 1.500 kg delivery');
  await id(page, 'back').click();
  await figures(page, server, 'Ground beef', { onHand: 3.95, reserved: 0 });
  await id(page, 'action-receive').click();
  await id(page, 'unit-picker').selectOption('box');
  await id(page, 'quantity-field').fill('2');
  await look(page, 'add-stock-by-the-pack');
  await save(page, 'stock-sheet');
  await figures(page, server, 'Ground beef', { onHand: 8.95, reserved: 0 });

  say('== Counting while stock is moving, in three steps');
  await id(page, 'ingredient-details').click();
  // Starting opens the amount at once; whoever counts a full walk-in closes it and comes back.
  await id(page, 'action-count-long').click();
  await id(page, 'stock-sheet').waitFor();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await id(page, 'count-open').waitFor();
  check((await text(page, 'count-expected')).includes('8.950 kg'), 'the count remembers what the books said when it started: 8.950 kg');
  const beef = await server.ingredient('Ground beef');
  await server.command('inventory.receive', { ingredientId: beef.id, quantity: '1', unit: 'kg' });
  await id(page, 'count-record').click();
  await id(page, 'quantity-field').fill('8.8');
  await look(page, 'count-in-three-steps-amount');
  await save(page, 'stock-sheet');
  await id(page, 'count-observed').filter({ hasText: '8.800 kg' }).waitFor();
  await look(page, 'count-in-three-steps');
  await id(page, 'count-finalize').click();
  await toast(page, 'Count finalized');
  same(Number((await server.ingredient('Ground beef')).onHand), 9.8, 'the delivery during the count is kept (8.8 counted + 1 delivered)');
  await id(page, 'action-count-long').click();
  await id(page, 'quantity-field').fill('4');
  await id(page, 'count-ambiguous').check();
  await save(page, 'stock-sheet');
  await id(page, 'count-finalize').click();
  await toast(page, 'Stock count marked for recount');
  same(Number((await server.ingredient('Ground beef')).onHand), 9.8, 'a count nobody is sure of changes nothing');
  await page.getByText('Needs recount').first().waitFor();
  await id(page, 'action-count-long').click();
  await id(page, 'stock-sheet').waitFor();
  await page.keyboard.press('Escape');
  await id(page, 'count-discard').click();
  await look(page, 'discard-count');
  await id(page, 'confirm-danger').click();
  await id(page, 'action-count-long').waitFor();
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
  await save(page, 'recipe-editor');
  await id(page, 'version-2').waitFor();
  const burger = (await server.get('/recipes')).recipes.find((r) => r.name === 'Burger');
  same(
    [burger.versionNumber, Object.fromEntries(burger.components.map((c) => [c.ingredient, Number(c.enteredQuantity)])), burger.modifierRules.map((r) => [r.externalModifierId, r.effect, Number(r.deltaBaseQuantity ?? 0)]).sort()],
    [2, { 'Burger buns': 1, 'Ground beef': 0.18 }, [['mod_cheese', 'adjust', 1], ['mod_extra_patty', 'adjust', 0.15], ['mod_gluten_free', 'none', 0], ['mod_no_bun', 'adjust', -1], ['mod_well_done', 'none', 0]]],
    'version 2 on the server: the changed amount, the new rule, and every other rule as it was',
  );

  say('== A recipe for a menu item: the link fails, and trying again does not make a second recipe');
  const recipesBefore = (await server.get('/recipes')).recipes.length;
  await go(page, '/setup/recipes');
  same(await text(page, 'coverage-summary'), '5 of 6 items track stock', 'the best sellers screen');
  await look(page, 'best-sellers', { dark: true });
  await id(page, 'bestseller-Chef special').click();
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
  await id(page, 'sheet-confirm').click();
  await id(page, 'form-refusal').waitFor();
  same([refused, (await server.get('/recipes')).recipes.length - recipesBefore], [1, 1], 'link attempts refused, and recipes added so far');
  await look(page, 'recipe-editor-link-failed');
  await page.unroute('**/commands');
  await save(page, 'recipe-editor');
  await toast(page, 'Chef special now tracks stock');
  const recipesNow = (await server.get('/recipes')).recipes.filter((r) => r.name === 'Chef special');
  same([recipesNow.length, recipesNow[0].versionNumber, recipesNow[0].menuItems.length], [1, 1, 1], 'Chef special on the server: recipes, version, menu items linked');
  same(await text(page, 'coverage-summary'), '6 of 6 items track stock', 'the best sellers screen');

  say('== Sending a category to its stations, checked item by item');
  const before = await server.routing();
  await go(page, '/setup/categories');
  await id(page, 'category-Sides').waitFor();
  await look(page, 'categories');
  await id(page, 'category-Sides').click();
  check(await id(page, 'sheet-confirm').isDisabled(), 'items that go to different stations start with nothing chosen, and Save is off');
  await id(page, 'category-station-Grill').check();
  await id(page, 'category-station-Fry').check();
  await look(page, 'category-stations', { dark: true });
  await save(page, 'category-sheet');
  await toast(page, '2 items sent to their stations');
  same(await server.routing(), { ...before, Fries: ['Grill', 'Fry'], 'House salad': ['Grill', 'Fry'] }, 'every item’s stations on the server: only the two sides changed');
  await id(page, 'category-none').click();
  await id(page, 'category-station-Assembly').check();
  await save(page, 'category-sheet');
  await toast(page, '1 item sent to its stations');
  same((await server.routing())['Chef special'], ['Assembly'], 'Chef special, which has no category');

  say('== One item at a time');
  await id(page, 'routing-by-item').click();
  await id(page, 'menu-House salad').click();
  await id(page, 'menu-station-Grill').uncheck();
  await id(page, 'menu-station-Fry').uncheck();
  await id(page, 'menu-station-Assembly').check();
  await look(page, 'menu-item');
  await save(page, 'menu-item-sheet');
  await toast(page, 'House salad saved');
  const salad = (await server.get('/menu')).items.find((i) => i.name === 'House salad');
  same([(await server.routing())['House salad'], salad.recipeName, salad.quantityKind], [['Assembly'], 'House salad', 'count'], 'House salad: new station, same recipe, still by the portion');
  await look(page, 'menu', { dark: true });

  say('== Refusals and a server that does not answer');
  await go(page, '/setup/stations');
  await id(page, 'station-remove-Grill').click();
  await look(page, 'remove-station');
  await id(page, 'confirm-danger').click();
  await id(page, 'form-refusal').waitFor();
  check((await server.get('/menu')).stations.some((s) => s.label === 'Grill'), `a station in use is not removed: “${await text(page, 'form-refusal')}”`);
  await look(page, 'remove-station-refused');
  await page.route('**/inventory', (route) => (route.request().resourceType() === 'document' ? route.continue() : route.abort()));
  await go(page, '/inventory');
  await id(page, 'load-error').waitFor({ timeout: 30_000 });
  await look(page, 'inventory-no-answer');
  await page.unroute('**/inventory');
  await id(page, 'load-error').getByRole('button').click();
  await id(page, 'ingredient-Ground beef').waitFor();
  check((await id(page, 'load-error').count()) === 0, '“Try again” brings the list back');

  say('== Someone who may manage stock but not correct it');
  const person = { email: 'morgan.shift@example.test', password: 'synthetic-shift-lead' };
  const invited = await server.command('access.invite', { displayName: 'Morgan Shift', email: person.email, role: 'manager', permissions: ['inventory.view', 'inventory.manage', 'kitchen.view'] });
  await http('POST', `${API}/auth/invitations/redeem`, { body: { code: invited.shownOnce.code, password: person.password } });
  const limited = await open(browser, TABLET, 'limited', person, '/inventory');
  await id(limited, 'ingredient-Potatoes').click();
  await id(limited, 'action-count').click();
  await id(limited, 'quantity-field').fill('11');
  await save(limited, 'stock-sheet');
  await id(limited, 'count-observed').filter({ hasText: '11.000 kg' }).waitFor();
  check((await id(limited, 'count-finalize').count()) === 0, 'they can count, but applying the count is left to someone who may correct stock');
  same(Number((await server.ingredient('Potatoes')).onHand), 11.6, 'and until then Potatoes stays as it was');
  await look(limited, 'count-waiting-for-a-manager');
  check((await limited.locator('[data-testid^="reverse-"]').count()) === 0, 'they are not offered Reverse');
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
  same(await text(page, 'setup-progress'), '1 of 11 steps done', 'the checklist');
  const addresses = await page.locator('[data-testid^="setup-"][href]').evaluateAll((els) => els.map((el) => el.getAttribute('href').replace('/owner', '')));
  same(addresses, ['/setup/restaurant', '/setup/pos', '/setup/pos', '/setup/pos', '/setup/stations', '/setup/categories', '/setup/devices', '/setup/team', '/setup/test-ticket', '/setup/recipes', '/setup/opening-count'], 'each step opens its own screen');
  await look(page, 'phone-checklist', { dark: true });
  for (const [path, title, name] of [
    ['/inventory', 'No ingredients yet', 'phone-inventory-empty'],
    ['/recipes', 'No recipes yet', 'phone-recipes-empty'],
    ['/setup/menu', 'No menu items', 'phone-menu-empty'],
    ['/setup/categories', 'No menu items', 'phone-categories-empty'],
    ['/setup/recipes', 'No menu items', 'phone-best-sellers-empty'],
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
  await id(page, 'confirm-danger').click();
  await toast(page, 'Prep removed');
  same((await server.get('/menu')).stations.map((s) => s.label), ['Grill', 'Fryer', 'Salads'], 'stations on the server');
  await look(page, 'phone-stations');

  // Connecting the POS has its own screens, built and tested elsewhere.
  const connected = await server.command('pos.connect', { provider: 'simulated' });
  await server.command('pos.mapLocation', { connectionId: connected.connectionId, externalLocationId: connected.locations[0].externalLocationId });
  await server.command('pos.importMenu', { connectionId: connected.connectionId });

  say('== [setup] The menu goes to its stations, category by category');
  await go(page, '/setup/categories');
  for (const [category, stations, message] of [
    ['Mains', ['Grill'], '2 items sent to their stations'],
    ['Sides', ['Fryer', 'Salads'], '2 items sent to their stations'],
    ['Drinks', ['Salads'], '1 item sent to its stations'],
    ['none', ['Grill'], '1 item sent to its stations'],
  ]) {
    await id(page, `category-${category}`).click();
    for (const s of stations) await id(page, `category-station-${s}`).check();
    if (category === 'Sides') await look(page, 'phone-category-stations');
    await save(page, 'category-sheet');
    await toast(page, message);
  }
  same(
    await server.routing(),
    { 'Brisket by weight': ['Grill'], Burger: ['Grill'], 'Chef special': ['Grill'], Fries: ['Fryer', 'Salads'], 'House salad': ['Fryer', 'Salads'], Soda: ['Salads'] },
    'every item’s stations on the server',
  );
  await look(page, 'phone-categories');

  say('== [setup] The first ticket');
  await go(page, '/setup/test-ticket');
  await id(page, 'test-ticket-waiting').waitFor();
  await look(page, 'phone-test-ticket-waiting', { dark: true });
  await id(page, 'send-test-ticket').click();
  await id(page, 'test-ticket-arrived').waitFor({ timeout: 30_000 });
  check(await step('test_ticket'), 'the ticket reached the kitchen, and the screen noticed on its own');
  await look(page, 'phone-test-ticket-arrived');

  say('== [setup] A first recipe, then the opening count');
  await go(page, '/setup/recipes');
  same(await text(page, 'coverage-summary'), '0 of 6 items track stock', 'the best sellers screen');
  await id(page, 'bestseller-Burger').click();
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
  await toast(page, 'Burger now tracks stock');
  const { recipes } = await server.get('/recipes');
  same(recipes.map((r) => [r.name, Object.fromEntries(r.components.map((c) => [c.ingredient, `${Number(c.enteredQuantity)} ${c.enteredUnit}`]).sort())]), [['Burger', { 'Beef patties': '1 each', Buns: '1 each', Cheddar: '25 g' }]], 'the recipe on the server');
  same(await text(page, 'coverage-summary'), '1 of 6 items tracks stock', 'the best sellers screen');

  await go(page, '/setup/opening-count');
  await id(page, 'opening-Buns').waitFor();
  check(await id(page, 'opening-save').isDisabled(), 'with nothing typed there is nothing to save');
  await id(page, 'opening-Beef patties').fill('40');
  await id(page, 'opening-Beef patties').press('Enter');
  check((await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))) === 'opening-Buns', 'Return moves to the next line and saves nothing');
  await id(page, 'opening-Buns').fill('a few');
  await id(page, 'opening-invalid').waitFor();
  check(await id(page, 'opening-save').isDisabled(), 'an amount that is not a number keeps Save off');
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
  same([await text(page, 'setup-progress'), setup.nextStep], [`${setup.completedCount} of 11 steps done`, 'device'], 'the checklist and the next step');
  same(setup.completedCount, 9, 'steps done; pairing a screen and inviting staff are left');
  check((await text(page, 'setup-part-stock')).includes('Done'), 'part 2 is marked done');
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

async function main() {
  const wanted = process.argv[2];
  const parts = Object.entries({ stock: stockPart, setup: setupPart }).filter(([name]) => !wanted || name === wanted);
  if (parts.length === 0) throw new Error(`There is no part called ${wanted}. Choose stock or setup.`);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  say('== Starting the local stack on a fresh synthetic test database');
  await down({ keepDatabase: true });
  dropDatabase(DATABASE);
  dropDatabase(`${DATABASE}_ctl`);
  await up({ seed: true, database: DATABASE, controlDatabase: `${DATABASE}_ctl` });
  const web = startWeb();
  let browser;
  try {
    await waitForWeb(web);
    browser = await chromium.launch();
    // The two parts use different restaurants, so they run at the same time.
    const results = await Promise.allSettled(parts.map(([, run]) => run(browser)));
    const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${parts[i][0]}: ${r.reason.message}`] : []));
    if (failed.length) throw new Error(failed.join('\n        '));
    check(findings.length === 0, `on ${measured.length} screens and states, light and dark, every control is at least 44 by 44, all text meets WCAG AA contrast and nothing is wider than the screen${findings.length ? `: ${findings.join(' | ')}` : ''}`);
    check(errors.length === 0, `no errors in any browser console${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    writeFileSync(join(OUT, 'checkpoints.txt'), `${checkpoints.join('\n')}\n`);
    say(`\nPassed: ${checkpoints.length} checks. Screenshots and checkpoints: ${OUT}`);
  } catch (error) {
    say(`\nFAILED: ${error.message}`);
    if (findings.length) say(`Measured: ${findings.join(' | ')}`);
    if (errors.length) say(`Browser console: ${errors.join(' | ')}`);
    let n = 0;
    for (const context of browser?.contexts() ?? []) for (const page of context.pages()) await page.screenshot({ path: join(OUT, `failure-${n++}.png`) }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await browser?.close();
    web.kill('SIGTERM');
    await down({ keepDatabase: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
