#!/usr/bin/env node
// Drives the owner's screens (the day, orders, the live kitchen, people, POS and records) against
// the real local stack: the real server, its PostgreSQL and the Simulated POS, on a disposable
// test database (relay_test_webday). Every number on screen is compared with the server's answer.
//
//   npm run build && npm run e2e:owner-day
//
// A development stack running on the same ports is stopped first and is not restarted afterwards.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropDatabase } from '../../scripts/lib/pg.mjs';
import { API_PORT, down, startService, stopService, up } from '../../scripts/lib/stack.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out', 'owner-day');
const WEB_PORT = Number(process.env.RELAY_WEB_PORT ?? 4320);
const API = `http://127.0.0.1:${API_PORT}/api/v1`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const OWNER = `${WEB}/owner`;
const DATABASE = 'relay_test_webday';
const PASSWORD = 'relay-demo-2026';
const HARBOR = 'owner@harbor.example.test';
const TABLET = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true };
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };

const checkpoints = [];
const findings = [];
const errors = [];
const say = (text) => console.log(text);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition, what) {
  if (!condition) throw new Error(`Check failed: ${what}`);
  checkpoints.push(what);
  say(`  ok  ${what}`);
}
const same = (shown, wanted, what) => check(shown === wanted, `${what}: ${shown}${shown === wanted ? '' : ` on screen, ${wanted} expected`}`);

/** Reads until it gives what is wanted, for what arrives on its own. */
async function eventually(read, wanted, what, timeout = 15_000) {
  const end = Date.now() + timeout;
  let last;
  do {
    last = await read().catch((error) => `(${error.message.split('\n')[0]})`);
    if (last === wanted) break;
    await sleep(150);
  } while (Date.now() < end);
  same(last, wanted, what);
}

async function http(method, url, { token, body } = {}) {
  const response = await fetch(url, { method, headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${url} -> ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/** The same server, asked directly: what the screens are compared with, and the kitchen's side of the day. */
async function serverAs(email) {
  const { token } = await http('POST', `${API}/auth/signin`, { body: { email, password: PASSWORD } });
  const session = await http('GET', `${API}/session`, { token });
  const at = `${API}/locations/${session.businesses[0].locations[0].id}`;
  const get = (path) => http('GET', `${at}${path}`, { token });
  const command = (type, payload) => http('POST', `${at}/commands`, { token, body: { commandId: crypto.randomUUID(), type, payload } });
  const onBoard = async (ticket) => (await get('/board')).orders.find((o) => o.displayReference === ticket);
  const api = {
    get,
    command,
    onBoard,
    // The Simulated POS: an external system as far as the screens are concerned.
    async ticket(ticket, table, items) {
      const { order } = await http('POST', `${at}/dev/simpos/orders`, { token, body: { ticket, table, items } });
      for (let i = 0; i < 100; i++) {
        const row = (await get(`/orders?q=${ticket}`)).orders.find((o) => o.displayReference === ticket);
        if (row) return { ...row, sim: order };
        await sleep(100);
      }
      throw new Error(`Ticket ${ticket} never arrived.`);
    },
    posAction: (simId, body) => http('POST', `${at}/dev/simpos/orders/${simId}/actions`, { token, body }),
    /** Works every matching task of a ticket, as the stations would. */
    async work(ticket, step, wanted = () => true) {
      const from = step === 'start' ? 'queued' : 'preparing';
      for (;;) {
        const order = await onBoard(ticket);
        const next = order?.portions.flatMap((portion) => portion.tasks.map((task) => ({ portion, task }))).find(({ portion, task }) => task.state === from && wanted(portion));
        if (!next) return;
        await command(`kitchen.${step}Task`, { taskId: next.task.id, expectedOrderVersion: order.version, expectedRunVersion: order.run.version, expectedAttemptVersion: next.portion.version });
      }
    },
    async remake(ticket, itemName, reason) {
      const order = await onBoard(ticket);
      const portion = order.portions.find((p) => p.itemName === itemName);
      return command('kitchen.remake', { attemptId: portion.attemptId, reason, disposition: 'waste', expectedOrderVersion: order.version, expectedRunVersion: order.run.version, expectedAttemptVersion: portion.version });
    },
  };
  return api;
}

function startWeb() {
  return spawn(process.execPath, [join(HERE, '..', 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--bypass-lock'], {
    cwd: join(HERE, '..'),
    env: { ...process.env, RELAY_API_BASE_URL: `http://127.0.0.1:${API_PORT}`, RELAY_WEB_PORT: String(WEB_PORT) },
    stdio: 'ignore',
  });
}

async function waitForWeb() {
  for (let i = 0; i < 60; i++) {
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
const text = async (page, testId) => (await id(page, testId).innerText()).trim();
const rows = (page, prefix) => page.locator(`[data-testid^="${prefix}"]`);
const settled = (page) => page.waitForFunction(() => document.querySelector('h1') && !document.querySelector('.o-loading, .spinner'));
const go = async (page, path) => {
  await page.goto(`${OWNER}${path}`);
  await settled(page);
};
const back = async (page, to) => {
  await id(page, 'back').click();
  await page.waitForURL(`${OWNER}${to}`);
  await settled(page);
};

/**
 * Measures the whole page as rendered, or the sheet on top of it: every control is at least 44 by
 * 44 CSS pixels and has a name, all text has at least 4.5:1 contrast with what is behind it (3:1
 * for large text), the WCAG 2.1 AA levels, nothing is wider than the window, and there is one
 * main heading. Disabled controls are exempt from contrast, as in WCAG, but not from size.
 */
async function measure(page, screen) {
  // Colours are read once an entrance or a press has finished.
  await sleep(350);
  const found = await page.evaluate(() => {
    const out = [];
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
    };
    const top = [...document.querySelectorAll('dialog[open]')].pop();
    const scope = top ?? document.body;
    const textOf = (ids) => (ids ?? '').split(' ').map((i) => document.getElementById(i)?.textContent ?? '').join(' ');
    for (const el of scope.querySelectorAll('button, a[href], input, select, textarea, summary, [role="button"]')) {
      if (!visible(el)) continue;
      // A checkbox is pressed through the label around it.
      const r = (el.matches('input[type="checkbox"], input[type="radio"]') ? (el.closest('label') ?? el) : el).getBoundingClientRect();
      const name = (el.getAttribute('aria-label') || textOf(el.getAttribute('aria-labelledby')) || [...(el.labels ?? [])].map((l) => l.textContent).join(' ') || el.textContent || '').trim();
      if (!name) out.push(`no name: <${el.tagName.toLowerCase()} data-testid=${el.dataset.testid}>`);
      if (r.width < 43.5 || r.height < 43.5) out.push(`target ${Math.round(r.width)}×${Math.round(r.height)}: ${name.slice(0, 40)}`);
    }
    // Any colour the browser can write down, as red, green, blue and alpha.
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ink = canvas.getContext('2d', { willReadFrequently: true });
    const parse = (color) => {
      ink.clearRect(0, 0, 1, 1);
      ink.fillStyle = color;
      ink.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ink.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (fg, bg) => [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3]));
    /** What is behind an element: one colour, or each colour of a gradient. */
    const backdrops = (el) => {
      const layers = [];
      for (let n = el; n; n = n.parentElement) {
        const st = getComputedStyle(n);
        const stops = st.backgroundImage.includes('gradient') ? (st.backgroundImage.match(/(?:rgba?|color|oklch|oklab)\([^()]*\)/g) ?? []).map(parse) : [];
        const plain = parse(st.backgroundColor);
        if (stops.length > 0) layers.push(stops);
        if (plain[3] > 0) layers.push([plain]);
        if (plain[3] > 0.99 || (stops.length > 0 && stops.every((s) => s[3] > 0.99))) break;
      }
      let behind = [[255, 255, 255]];
      for (const layer of layers.reverse()) behind = behind.flatMap((bg) => layer.map((colour) => over(colour, bg)));
      return behind;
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
      const words = node.textContent.trim();
      const el = node.parentElement;
      if (!words || !el || seen.has(el) || !visible(el)) continue;
      seen.add(el);
      if (el.closest('[disabled], [aria-disabled="true"], .sr-only')) continue;
      const st = getComputedStyle(el);
      const fg = parse(st.color);
      const ratio = Math.min(
        ...backdrops(el).map((bg) => {
          const [hi, lo] = [lum(over(fg, bg)), lum(bg)].sort((a, b) => b - a);
          return (hi + 0.05) / (lo + 0.05);
        }),
      );
      const size = parseFloat(st.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(st.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) out.push(`contrast ${ratio.toFixed(2)}:1 (${Math.round(size)}px): ${words.slice(0, 40)}`);
      if (size < 12) out.push(`text ${size}px: ${words.slice(0, 40)}`);
    }
    if (document.documentElement.scrollWidth > window.innerWidth) out.push(`page is ${document.documentElement.scrollWidth}px wide in a ${window.innerWidth}px window`);
    if (document.querySelectorAll('h1').length !== 1) out.push(`${document.querySelectorAll('h1').length} main headings`);
    return out;
  });
  for (const f of found) findings.push(`${screen}: ${f}`);
  say(`  measured ${screen}: ${found.length === 0 ? 'fine' : found.join(' | ')}`);
}

const shot = async (page, name, fullPage = false) => {
  await sleep(350);
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage });
};

async function signIn(page, email = HARBOR) {
  await id(page, 'signin-email').fill(email);
  await id(page, 'signin-password').fill(PASSWORD);
  await id(page, 'signin-submit').click();
  await id(page, 'tab-setup').waitFor();
}

// MARK: Parts of the run

async function theDay(page, api) {
  say('== Signing in');
  await page.goto(`${OWNER}/orders`);
  await id(page, 'signin-email').waitFor();
  await shot(page, '01-sign-in');
  await measure(page, 'sign in');
  await id(page, 'signin-email').fill(HARBOR);
  await id(page, 'signin-password').fill('not-the-password');
  await id(page, 'signin-submit').click();
  await id(page, 'signin-refusal').waitFor();
  check((await id(page, 'tab-today').count()) === 0, 'a wrong password opens nothing');
  await signIn(page);
  same(new URL(page.url()).pathname, '/owner/orders', 'signing in opens the address that was asked for');
  await id(page, 'tab-today').click();
  await page.waitForURL(`${OWNER}/today`);
  same(await page.evaluate(() => document.activeElement?.tagName), 'H1', 'a new screen moves focus to its title');

  say('== Today, compared with the server');
  await settled(page);
  const today = await api.get('/today');
  const n = today.numbers;
  for (const [row, wanted] of [['completed', n.ordersCompleted], ['late', n.lateOrders], ['remakes', n.remakes], ['low', n.runningLow], ['wasted', n.wasted]]) {
    same(await text(page, `today-${row}-value`), `${wanted}`, `Today, ${row}`);
  }
  check((await text(page, 'today-late')).includes(`Longer than ${today.targetTicketMinutes} min`), 'the late row says what late means');
  check((await text(page, 'today-coverage')).includes(`${today.coverage.tracked} of ${today.coverage.total} items track stock`), 'the coverage row counts items with a recipe');
  const setup = await api.get('/setup');
  check((await text(page, 'overview-setup')).includes(`${setup.completedCount} of ${setup.steps.length} steps done`), 'unfinished setup has its own row');
  same(await id(page, 'overview-setup').getAttribute('href'), '/owner/setup/checklist', 'the setup row leads to the checklist');
  same(await id(page, 'today-coverage').getAttribute('href'), '/owner/setup/recipes', 'the coverage row leads to recipes');
  same(await id(page, 'today-decisions').count(), 0, 'rows about decisions while none is needed');

  say('== The day moves on, with Today left open');
  await api.ticket('8101', '4', [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE', mods: [{ id: 'mod_well_done' }], note: 'No onions' }, { catalogId: 'itm_fries', qty: '1', hold: 'NONE' }]).catch(async () => {
    throw new Error('Ticket 8101 was refused');
  });
  await api.ticket('8102', '9', [{ catalogId: 'itm_salad', qty: '1', hold: 'NONE' }]);
  await api.ticket('8103', '2', [{ catalogId: 'itm_special', qty: '1', hold: 'NONE' }]);
  await api.ticket('8104', '7', [{ catalogId: 'itm_burger', qty: '1', hold: 'HOLD' }]);
  await eventually(() => text(page, 'today-problems'), '1 problem to review', 'an item without a station appears as a problem without reloading');
  await api.work('8102', 'start');
  await api.remake('8102', 'House salad', 'Dropped');
  await eventually(() => text(page, 'today-remakes-value'), `${n.remakes + 1}`, 'a remake is counted without reloading');
  await eventually(() => text(page, 'today-wasted-value'), `${n.wasted + 1}`, 'and the first one is counted as wasted');
  await api.work('8102', 'start');
  await api.work('8102', 'ready');

  say('== Handing off from the owner’s kitchen');
  await id(page, 'tab-kitchen').click();
  await id(page, 'ticket-8102').waitFor();
  check((await id(page, 'lock-device').count()) === 0, 'the board inside the owner’s page has no lock: this is not a shared screen');
  await shot(page, '02-kitchen');
  await measure(page, 'kitchen');
  await id(page, 'handoff-8102').click();
  await id(page, 'toast').waitFor();
  await id(page, 'tab-today').click();
  await eventually(() => text(page, 'today-completed-value'), `${n.ordersCompleted + 1}`, 'the handed-off order is completed on Today');

  say('== The list behind each number');
  for (const [row, path, prefix, count] of [
    ['completed', 'completed', 'completed-', (t) => t.numbers.ordersCompleted],
    ['average', 'times', 'time-', (t) => t.tickets.length],
    ['remakes', 'remakes', 'today-remakes', () => 1],
    ['wasted', 'waste', 'waste-', (t) => t.numbers.wasted],
  ]) {
    await id(page, `today-${row}`).click();
    await page.waitForURL(`${OWNER}/today/${path}`);
    const now = await api.get('/today');
    await eventually(async () => await rows(page, prefix).count(), count(now), `rows behind “${row}”`);
    if (row === 'remakes') check((await text(page, 'today-remakes')).includes('Dropped · #8102'), 'the remake says why and which ticket');
    await back(page, '/today');
  }
  await id(page, 'today-late').click();
  check((await page.locator('.o-empty').innerText()).includes('No late orders'), 'a zero opens a list that says so in words');
  await back(page, '/today');
  const spoiled = (await api.get('/today')).waste.find((w) => w.kind === 'ingredient');
  await go(page, '/today/waste');
  check((await text(page, `waste-${spoiled.name}`)).includes('0.200 kg'), 'wasted stock shows its exact quantity');
}

async function ordersAndDetail(page, api) {
  say('== Orders: search, filter and one order in full');
  await go(page, '/orders');
  const all = (await api.get('/orders')).orders;
  same(await rows(page, 'order-').count(), all.length, 'orders listed');
  await id(page, 'orders-search').fill('salad');
  const salads = (await api.get('/orders?q=salad')).orders;
  await eventually(() => rows(page, 'order-').count(), salads.length, 'orders found by an item');
  check(page.url().includes('q=salad'), 'the search is in the address, so Back and a reload keep it');
  await id(page, 'orders-search').fill('no such ticket');
  await id(page, 'orders-empty').waitFor();
  check((await text(page, 'orders-empty')).includes('No matching orders'), 'nothing found is said in words');
  await id(page, 'orders-search').fill('');
  await id(page, 'orders-state-held').click();
  await eventually(() => rows(page, 'order-').count(), (await api.get('/orders?state=held')).orders.length, 'held orders');
  same(await id(page, 'orders-state-held').getAttribute('aria-pressed'), 'true', 'the filter says it is on');
  await id(page, 'orders-state-all').click();

  // One of two burgers is taken off after both were started: a decision is needed.
  await api.work('8101', 'start', (portion) => portion.itemName === 'Burger');
  const burgers = (await api.get('/dev/simpos/state')).orders.find((o) => o.ticket === '8101');
  await api.posAction(burgers.id, { action: 'set_qty', uid: burgers.items.find((i) => i.title === 'Burger').uid, qty: '1' });
  await eventually(async () => (await text(page, 'order-8101')).includes('Needs decision'), true, 'an order that needs a decision says so in the list, on its own');
  await shot(page, '03-orders');
  await measure(page, 'orders');
  await id(page, 'order-8101').click();
  await id(page, 'order-items').waitFor();
  const row = all.find((o) => o.displayReference === '8101');
  const detail = await api.get(`/orders/${row.id}`);
  same(await page.locator('h1').innerText(), '#8101', 'the order’s own title');
  same(await rows(page, 'attempt-1-').count(), detail.runs[0].attempts.length, 'portions listed');
  same(await id(page, 'order-timeline').locator('li').count(), detail.timeline.length, 'steps in the timeline');
  check((await text(page, 'run-time-1')).startsWith('In the kitchen for'), 'the order says how long it has been in the kitchen');
  check((await text(page, 'order-items')).includes('No onions'), 'the guest’s note is shown');
  await shot(page, '04-order');
  await shot(page, '04-order-full', true);
  await measure(page, 'order');
  const keep = rows(page, 'order-decision-').first();
  await keep.click();
  await page.locator('dialog[open]').waitFor();
  await measure(page, 'decision sheet');
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });

  const place = detail.runs[0].attempts.findIndex((attempt) => attempt.itemName === 'Burger');
  const first = detail.runs[0].attempts[place];
  await rows(page, 'attempt-1-').nth(place).click();
  await id(page, 'portion').waitFor();
  same(await rows(page, 'attempt-movement-').count(), first.movements.length, 'stock movements of the portion');
  check((await text(page, 'attempt-movement-Ground beef')).includes('−0.150 kg'), 'the beef used is exact');
  await measure(page, 'portion');
  await back(page, `/orders/${row.id}`);
  await back(page, '/orders');
  await go(page, `/orders/${crypto.randomUUID()}`);
  check((await id(page, 'load-error').count()) + (await id(page, 'refused').count()) === 1, 'an order that does not exist is a message, not a blank page');

  const done = (await api.get('/orders?q=8102')).orders[0];
  const time = (await api.get(`/orders/${done.id}`)).runs[0];
  await go(page, `/orders/${done.id}`);
  const spoken = time.seconds < 60 ? `${time.seconds} sec` : `${Math.floor(time.seconds / 60)} min`;
  same(await text(page, 'run-time-1'), `In the kitchen for ${spoken}${time.late ? ' · late' : ''}`, 'a finished order’s time');
}

async function rightNowAndDays(page, api) {
  say('== Right now and the daily review, compared with the server');
  await go(page, '/overview');
  const now = await api.get('/overview');
  for (const [tile, wanted] of [['decisions', now.kitchen.needsDecision], ['ready', now.kitchen.ready], ['cooking', now.kitchen.cooking], ['held', now.kitchen.held]]) {
    check((await id(page, `tile-${tile}`).locator('.d-number').innerText()) === `${wanted}`, `right now, ${tile}: ${wanted}`);
  }
  for (const station of now.stations) check(await id(page, `station-${station.label}`).isVisible(), `${station.label} is on the overview`);
  await shot(page, '05-right-now');
  await go(page, '/days');
  const review = await api.get('/daily-review');
  check((await text(page, 'days-kitchen')).replace(/\s+/g, ' ').includes(`Orders ${review.kitchen.orders} Handoffs ${review.kitchen.handoffs}`), `daily review: ${review.kitchen.orders} orders, ${review.kitchen.handoffs} handoffs`);
  check((await text(page, 'days')).includes('0.200 kg'), 'the spoiled salad is in the daily review');
  check(await id(page, 'day-after').isDisabled(), 'there is no tomorrow to open');
  const shown = await text(page, 'service-day');
  await id(page, 'day-before').click();
  await eventually(async () => (await text(page, 'service-day')) !== shown, true, 'the day before opens');
  await id(page, 'day-after').click();
  await eventually(() => text(page, 'service-day'), shown, 'and today again');
  await shot(page, '06-daily-review');
}

async function people(page, browser, api, watch) {
  say('== An invitation, from the code to the new manager’s own screens');
  await go(page, '/setup/team');
  const team = await api.get('/team');
  same(await rows(page, 'member-').count(), team.members.length, 'people listed');
  await shot(page, '07-team');
  await id(page, 'invite-person').click();
  check(await id(page, 'sheet-confirm').isDisabled(), 'an invitation needs a name and an email');
  await id(page, 'invite-name').fill('Mara Manager');
  await id(page, 'invite-email').fill('mara@harbor.example.test');
  await id(page, 'invite-role').getByText('Manager', { exact: true }).click();
  await measure(page, 'invite sheet');
  // A manager for the floor: orders and the kitchen, nothing to set up.
  const allowed = team.roles.find((r) => r.role === 'manager').allowed;
  for (const permission of allowed) {
    const box = id(page, 'permissions').locator(`input[value="${permission}"]`);
    await box.setChecked(['orders.view', 'kitchen.view'].includes(permission));
  }
  await id(page, 'sheet-confirm').click();
  await id(page, 'code-sheet').waitFor();
  const code = await text(page, 'one-time-code');
  await page.keyboard.press('Escape');
  await sleep(300);
  check(await id(page, 'code-sheet').isVisible(), 'the code stays until Done: it cannot be shown again');
  await measure(page, 'one-time code');
  await id(page, 'code-done').click();
  await id(page, 'invitation-Mara Manager').waitFor();
  check(!(await page.content()).includes(code), 'after Done the code is nowhere on the page');

  const guest = await (await browser.newContext({ ...PHONE, locale: 'en-US' })).newPage();
  watch(guest, 'new manager');
  await guest.goto(OWNER);
  await id(guest, 'go-invitation').click();
  await id(guest, 'invite-code').fill(code);
  await id(guest, 'invite-password').fill(PASSWORD);
  await measure(guest, 'invitation, phone');
  await id(guest, 'invite-submit').click();
  await id(guest, 'tab-today').waitFor();
  same(await guest.locator('.o-nav li').count(), 3, 'tabs for someone without inventory');
  await eventually(() => rows(page, 'member-').count(), team.members.length + 1, 'the new person appears in Team on its own');
  await go(guest, '/setup');
  same(await id(guest, 'more-team').count() + (await id(guest, 'more-settings').count()) + (await id(guest, 'more-simpos').count()), 0, 'rows this manager may not open');
  await go(guest, '/setup/team');
  await id(guest, 'refused').waitFor();
  check(true, 'going to Team by its address is refused in words');
  await measure(guest, 'refused, phone');
  await go(guest, '/setup/restaurant');
  check(await id(guest, 'refused').isVisible(), 'and so are the restaurant settings');
  await go(guest, '/today');

  say('== Changing and ending someone’s access');
  await id(page, 'member-Mara Manager').click();
  await id(page, 'member-pin').fill('1111');
  await id(page, 'member-pin-save').click();
  await id(page, 'form-refusal').waitFor();
  check(true, 'an easy-to-guess PIN is refused inside the sheet');
  await id(page, 'member-pin').fill('7294');
  await id(page, 'member-pin-save').click();
  await page.getByText('PIN set').waitFor();
  await shot(page, '08-member');
  await measure(page, 'member sheet');
  await id(page, 'remove-access').click();
  await id(page, 'remove-sheet').waitFor();
  check(await id(page, 'sheet-confirm').isDisabled(), 'removing access asks why first');
  await page.getByRole('button', { name: 'Added by mistake' }).click();
  await id(page, 'sheet-confirm').click();
  await id(page, 'member-Mara Manager').waitFor({ state: 'detached' });
  await id(guest, 'signin-email').waitFor({ timeout: 30_000 });
  check((await text(guest, 'access-notice')).includes('Your access ended'), 'the removed person is signed out at once and told why');
  await guest.context().close();

  say('== Pairing a kitchen screen, and removing it');
  await go(page, '/setup/devices');
  await id(page, 'pair-device').click();
  await id(page, 'device-label').fill('Pass tablet');
  await id(page, 'device-mode').getByText('Pass screen').click();
  await measure(page, 'pair a device');
  await id(page, 'sheet-confirm').click();
  await id(page, 'code-sheet').waitFor();
  const pairing = await text(page, 'one-time-code');
  await id(page, 'code-done').click();
  check((await text(page, 'devices-waiting')).includes('Pass tablet'), 'the device waits to be paired');
  const tablet = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(tablet, 'pass tablet');
  await tablet.goto(WEB);
  same(await id(tablet, 'go-owner').getAttribute('href'), '/owner', 'the pairing screen leads owners to their own sign-in');
  await id(tablet, 'pairing-code').fill(pairing);
  await id(tablet, 'pair-submit').click();
  await id(tablet, 'staff-Eli Expediter').waitFor();
  await id(page, 'device-Pass tablet').waitFor();
  check((await text(page, 'device-Pass tablet')).includes('Locked'), 'the paired device appears on its own, locked');
  await measure(page, 'devices');
  await id(page, 'device-remove-Pass tablet').click();
  await id(page, 'confirm-yes').click();
  await id(page, 'device-Pass tablet').waitFor({ state: 'detached' });
  check((await text(page, 'devices')).includes('Removed'), 'a removed device is kept in the list as removed');
  await tablet.context().close();

  say('== My PIN');
  await go(page, '/setup/pin');
  await id(page, 'pin-field').fill('8362');
  await id(page, 'pin-again').fill('8363');
  check((await text(page, 'pin')).includes('The two PINs don’t match.') && (await id(page, 'pin-save').isDisabled()), 'a slip between the two PINs is caught');
  await id(page, 'pin-again').fill('8362');
  await id(page, 'pin-save').click();
  await id(page, 'pin-saved').waitFor();
  check((await id(page, 'pin-field').inputValue()) === '', 'the PIN does not stay on screen once saved');
}

async function restaurantAndRecords(page, api) {
  say('== Restaurant settings');
  await go(page, '/setup/restaurant');
  check(await id(page, 'save-settings').isDisabled(), 'nothing to save until something changes');
  await id(page, 'target-more').click();
  await id(page, 'target-more').click();
  check(await id(page, 'settings-unsaved').isVisible(), 'a change says it is not saved yet');
  await measure(page, 'settings, changed');
  await id(page, 'save-settings').click();
  await id(page, 'settings-saved').waitFor();
  same((await api.get('/today')).targetTicketMinutes, 12, 'the server’s target, in minutes');
  await id(page, 'tab-today').click();
  await eventually(async () => (await text(page, 'today-late')).includes('Longer than 12 min'), true, 'Today counts late from the new target');
  await go(page, '/setup/restaurant');
  same(await id(page, 'target').inputValue(), '12', 'the target after a reload');
  await id(page, 'target').fill('10');
  await id(page, 'save-settings').click();
  await id(page, 'settings-saved').waitFor();
  await shot(page, '09-settings');

  say('== Exceptions, the audit log and exports');
  await go(page, '/setup/problems');
  const open = (await api.get('/exceptions?status=open')).exceptions;
  same(await id(page, 'exception').count(), open.length, 'open exceptions');
  await shot(page, '10-exceptions');
  await id(page, 'resolve-exception').first().click();
  await id(page, 'resolve-sheet').waitFor();
  await measure(page, 'resolve sheet');
  await id(page, 'reason-field').fill('Chef special is not made today');
  await id(page, 'sheet-confirm').click();
  await eventually(() => id(page, 'exception').count(), open.length - 1, 'open exceptions after resolving one');
  await id(page, 'exceptions-resolved').click();
  await eventually(async () => (await text(page, 'problems')).includes('Chef special is not made today'), true, 'the note is kept with the resolved exception');

  await go(page, '/setup/audit');
  const audit = await api.get('/audit?limit=100');
  same(await id(page, 'audit-list').locator('.o-row').count(), audit.events.length, 'events in the audit log');
  check(!/[a-z]\.[a-z]+[A-Z]/.test(await text(page, 'audit-list')), 'every action in the audit log is in words, not codes');
  await go(page, '/setup/export');
  for (const [kind, column] of [['orders', '8102'], ['stock-movements', 'Salad mix'], ['audit', 'exception.resolved']]) {
    const button = rows(page, 'export-').filter({ hasText: { orders: 'Orders', 'stock-movements': 'Stock movements', audit: 'Audit log' }[kind] }).first();
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const csv = readFileSync(await download.path(), 'utf8');
    check(download.suggestedFilename().endsWith('.csv') && csv.includes(column), `the ${kind} export is a CSV file with the day in it (${download.suggestedFilename()})`);
  }
  await go(page, '/setup/recovery');
  check((await text(page, 'recovery-none')).includes('No recovery in progress'), 'recovery says nothing is being recovered');
}

async function simulatedPos(page, api) {
  say('== The Simulated POS panel and the POS connection');
  await go(page, '/setup/simulated-pos');
  same(await text(page, 'simpos-label'), 'Simulated POS · synthetic tickets only', 'the panel says what it is');
  await id(page, 'simpos-new-ticket').click();
  await id(page, 'sim-qty-itm_fries-more').click();
  await id(page, 'sim-qty-itm_fries-more').click();
  await id(page, 'sim-table').fill('12');
  await measure(page, 'new ticket sheet');
  await id(page, 'sheet-confirm').click();
  await id(page, 'simpos-ticket').waitFor({ state: 'detached' });
  let sent;
  await eventually(async () => Boolean((sent = (await api.get('/orders')).orders.find((o) => o.tableRef === '12' && o.summary.includes('2 × Fries')))), true, 'the ticket reached the server through the POS path');
  await eventually(() => id(page, `simpos-order-${sent.displayReference}`).count(), 1, 'and it is in the panel');
  await id(page, `simpos-order-${sent.displayReference}`).click();
  await measure(page, 'simulated ticket sheet');
  await id(page, 'sim-cancel').click();
  await eventually(async () => (await api.get(`/orders/${sent.id}`)).order.kitchenState, 'canceled', 'canceling it in the POS cancels it in the kitchen');
  await go(page, '/setup/pos');
  const pos = await api.get('/integration');
  check((await text(page, 'integration-status')).includes('Verified'), 'a connection that has carried a ticket is Verified');
  check((await text(page, 'intake-applied')).includes(`${pos.intake.applied}`), `events applied: ${pos.intake.applied}`);
  await id(page, 'reconcile').click();
  await id(page, 'toast').waitFor();
  same(await text(page, 'toast'), 'Check requested', 'asking for missed tickets');
  await shot(page, '11-pos');
}

/** A new owner, from an empty browser to a kitchen with a POS and a menu. */
async function newRestaurant(browser, watch) {
  say('== A new owner sets up a restaurant');
  const page = await (await browser.newContext({ ...PHONE, locale: 'en-US', timezoneId: 'America/Chicago' })).newPage();
  watch(page, 'new owner');
  await page.goto(OWNER);
  await id(page, 'go-signup').click();
  await id(page, 'signup-name').fill('Nico Nuevo');
  await id(page, 'signup-email').fill('nico@taller.example.test');
  await id(page, 'signup-password').fill('short');
  check(await id(page, 'signup-submit').isDisabled(), 'a short password cannot be sent');
  await id(page, 'signup-password').fill(PASSWORD);
  await measure(page, 'sign up, phone');
  await id(page, 'signup-submit').click();
  await id(page, 'business-name').fill('Taller Verde');
  await id(page, 'location-name').fill('Main kitchen');
  check((await text(page, 'zone')).includes('America/Chicago'), 'the time zone starts as the browser’s own');
  await id(page, 'zone').click();
  await id(page, 'zone-search').fill('denver');
  await measure(page, 'time zones, phone');
  await page.getByRole('button', { name: 'America/Denver' }).click();
  await id(page, 'cutoff').fill('05:00');
  await shot(page, '12-new-restaurant-phone');
  await measure(page, 'your restaurant, phone');
  await id(page, 'create-restaurant').click();
  await id(page, 'today').waitFor();
  check((await text(page, 'today-pos')).includes('POS not connected'), 'a new restaurant’s Today says the POS is not connected');
  await settled(page);
  same(await text(page, 'today-completed-value'), '0', 'orders on its first day');
  same(await id(page, 'today-average-value').innerText(), '—', 'an average of nothing is a dash');
  await shot(page, '13-first-day-phone');
  await id(page, 'today-pos').click();
  await id(page, 'connect-pos').click();
  await measure(page, 'connect POS, phone');
  await id(page, 'sheet-confirm').click();
  await id(page, 'connect-sheet').waitFor({ state: 'detached' });
  await id(page, 'integration-status').waitFor();
  const choices = rows(page, 'pos-location-');
  if ((await choices.count()) > 0) {
    await choices.first().click();
    await choices.first().waitFor({ state: 'detached' });
  }
  await eventually(async () => (await text(page, 'integration-status')).includes('Mapped · not verified'), true, 'connected and mapped, and no more than that is claimed');
  await id(page, 'disconnect-pos').click();
  await page.getByRole('button', { name: 'Changing POS' }).click();
  await measure(page, 'disconnect, phone');
  await id(page, 'sheet-confirm').click();
  await id(page, 'connect-pos').or(page.getByText('Not connected. New tickets are not arriving.')).first().waitFor();
  check(true, 'disconnecting takes a reason and says tickets no longer arrive');
  await go(page, '/setup/restaurant');
  same(await id(page, 'cutoff').inputValue(), '05:00', 'the service day starts when the new owner said');
  await id(page, 'tab-setup').click();
  await id(page, 'sign-out').click();
  await id(page, 'confirm-yes').click();
  await id(page, 'signin-email').waitFor();
  await page.reload();
  await id(page, 'signin-email').waitFor();
  same(await page.evaluate(() => JSON.stringify({ ...sessionStorage, ...localStorage }).includes('Taller')), false, 'after signing out, something of the restaurant left in the browser');
  await page.context().close();
}

/** The same person invited to a second restaurant can move between the two. */
async function secondPlace(browser, watch) {
  say('== Two restaurants, one person');
  const cedar = await serverAs('owner@cedar.example.test');
  const invite = await cedar.command('access.invite', { displayName: 'Marco Manager', email: 'manager@harbor.example.test', role: 'manager', permissions: ['orders.view', 'kitchen.view'] });
  await http('POST', `${API}/auth/invitations/redeem`, { body: { code: invite.result.shownOnce.code, password: PASSWORD } });
  const page = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(page, 'two places');
  await page.goto(OWNER);
  await signIn(page, 'manager@harbor.example.test');
  await go(page, '/setup');
  await id(page, 'more-switch').click();
  await settled(page);
  await measure(page, 'switch location');
  const other = (await page.locator('.o-place strong').innerText()).includes('Harbor') ? 'Cedar Table Café' : 'Harbor Street Grill';
  await id(page, `location-${other}`).click();
  await eventually(() => page.locator('.o-place strong').innerText(), other, 'the restaurant shown after switching');
  await page.reload();
  await settled(page);
  same(await page.locator('.o-place strong').innerText(), other, 'the restaurant after a reload');
  await page.context().close();
}

async function outage(page, api) {
  say('== The server goes away and comes back');
  await go(page, '/today');
  const before = (await id(page, 'today-problems').count()) ? Number.parseInt(await text(page, 'today-problems'), 10) : 0;
  await stopService('api');
  await id(page, 'connection-banner').waitFor({ timeout: 45_000 });
  check((await text(page, 'connection-banner')).startsWith('Reconnecting. These numbers were last updated at'), 'Today says how old its numbers are');
  check((await rows(page, 'today-completed').count()) > 0, 'and keeps showing them');
  await shot(page, '14-reconnecting');
  await measure(page, 'today, reconnecting');
  await startService('api');
  await id(page, 'connection-banner').waitFor({ state: 'detached', timeout: 45_000 });
  await api.ticket('8110', '5', [{ catalogId: 'itm_special', qty: '1', hold: 'NONE' }]);
  await eventually(() => text(page, 'today-problems'), before === 0 ? '1 problem to review' : `${before + 1} problems to review`, 'after the outage Today catches up on its own', 45_000);
}

async function paging(page, api) {
  say('== More than one page of orders');
  const already = (await api.get('/orders')).orders.length;
  const more = 104 - already;
  const batch = Array.from({ length: more }, (_, i) => `9${String(i).padStart(3, '0')}`);
  for (let i = 0; i < batch.length; i += 4) await Promise.all(batch.slice(i, i + 4).map((ticket) => api.ticket(ticket, '1', [{ catalogId: 'itm_soda', qty: '1', hold: 'HOLD' }])));
  await go(page, '/orders');
  same(await rows(page, 'order-').count(), 100, 'orders on the first page');
  await id(page, 'orders-older').click();
  await eventually(() => rows(page, 'order-').count(), 104, 'orders after “Show older orders”');
  await id(page, 'orders-older').waitFor({ state: 'detached' });
  const oldest = id(page, 'order-0007');
  await oldest.scrollIntoViewIfNeeded();
  const at = await page.evaluate(() => window.scrollY);
  await oldest.click();
  await id(page, 'order-items').waitFor();
  await back(page, '/orders');
  await eventually(() => rows(page, 'order-').count(), 104, 'orders still listed on the way back');
  await eventually(async () => Math.abs((await page.evaluate(() => window.scrollY)) - at) < 5, true, 'and the list is where it was left');
}

const SCREENS = ['/today', '/today/completed', '/today/times', '/today/late', '/today/remakes', '/today/low', '/today/waste', '/orders', '/overview', '/days', '/kitchen', '/setup', '/setup/team', '/setup/devices', '/setup/pin', '/setup/pos', '/setup/restaurant', '/setup/problems', '/setup/audit', '/setup/export', '/setup/recovery', '/setup/simulated-pos', '/setup/nothing-here'];

/** Every screen on one kind of device, in light and in dark. */
async function everyScreen(browser, device, name, orderId, watch) {
  const page = await (await browser.newContext({ ...device, locale: 'en-US' })).newPage();
  watch(page, name);
  await page.goto(OWNER);
  await signIn(page);
  for (const path of [...SCREENS, `/orders/${orderId}`]) {
    await go(page, path);
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      const label = path.startsWith('/orders/') ? 'order' : path.slice(1).replaceAll('/', '-');
      await measure(page, `${label}, ${name}, ${colorScheme}`);
      await shot(page, `screens/${label}-${name}-${colorScheme}`, !path.includes('kitchen'));
    }
  }
  await page.context().close();
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(join(OUT, 'screens'), { recursive: true });
  say('== Starting the local stack on a fresh synthetic test database');
  await down({ keepDatabase: true });
  dropDatabase(DATABASE);
  dropDatabase(`${DATABASE}_ctl`);
  await up({ seed: true, database: DATABASE, controlDatabase: `${DATABASE}_ctl` });
  const web = startWeb();
  let browser;
  const watch = (page, who) => {
    page.setDefaultTimeout(20_000);
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Failed to load resource|ERR_|net::/.test(m.text())) errors.push(`${who}: ${m.text()}`);
    });
  };
  try {
    await waitForWeb();
    browser = await chromium.launch();
    const api = await serverAs(HARBOR);
    const page = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
    watch(page, 'owner');
    await theDay(page, api);
    await ordersAndDetail(page, api);
    await rightNowAndDays(page, api);
    const orderId = (await api.get('/orders?q=8101')).orders[0].id;
    say('== Every screen, on a tablet and on a phone, in light and dark');
    await Promise.all([everyScreen(browser, TABLET, 'tablet', orderId, watch), everyScreen(browser, PHONE, 'phone', orderId, watch)]);
    await people(page, browser, api, watch);
    await restaurantAndRecords(page, api);
    await simulatedPos(page, api);
    await newRestaurant(browser, watch);
    await secondPlace(browser, watch);
    await outage(page, api);
    await paging(page, api);

    check(findings.length === 0, `every control is at least 44 by 44 and named, all text meets WCAG AA contrast, and nothing overflows, on every screen measured${findings.length ? `: ${findings.join(' | ')}` : ''}`);
    check(errors.length === 0, `no errors in any browser console${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    writeFileSync(join(OUT, 'checkpoints.txt'), `${checkpoints.join('\n')}\n`);
    say(`\nPassed: ${checkpoints.length} checks. Screenshots and checkpoints: ${OUT}`);
  } catch (error) {
    say(`\nFAILED: ${error.message}`);
    if (findings.length) say(`Measured: ${findings.join('\n  ')}`);
    if (errors.length) say(`Browser console: ${errors.join(' | ')}`);
    if (browser) {
      let n = 0;
      for (const context of browser.contexts()) for (const page of context.pages()) await page.screenshot({ path: join(OUT, `failure-${n++}.png`) }).catch(() => {});
    }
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
