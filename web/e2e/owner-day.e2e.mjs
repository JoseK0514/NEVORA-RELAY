#!/usr/bin/env node
// Drives the owner's screens (the day, orders, the live kitchen, people, POS and records) against
// the real local stack: the real server, its PostgreSQL and the Simulated POS, on a disposable
// test database (relay_test_webday). Every number on screen is compared with the server's answer.
//
//   npm run build:development && npm run e2e:owner-day
//
// A development stack running on the same ports is stopped first and is not restarted afterwards.
import { readFileSync } from 'node:fs';
import { startService, stopService } from '../../scripts/lib/stack.mjs';
import { join } from 'node:path';
import { inDatabase } from './database.mjs';
import { API, calledPretend, check, checkpoints, clockOff, eventually, http, id, measure, OWNER, PHONE, run, say, sleep, TABLET, WEB, watch } from './lib.mjs';

let OUT;
const PASSWORD = 'relay-demo-2026';
const HARBOR = 'owner@harbor.example.test';

const same = (shown, wanted, what) => check(shown === wanted, `${what}: ${shown}${shown === wanted ? '' : ` on screen, ${wanted} expected`}`);

/** The same server, asked directly: what the screens are compared with, and the kitchen's side of the day. */
async function serverAs(email) {
  const { token } = await http('POST', `${API}/auth/signin`, { body: { email, password: PASSWORD } });
  const session = await http('GET', `${API}/session`, { token });
  const at = `${API}/locations/${session.businesses[0].locations[0].id}`;
  const get = (path) => http('GET', `${at}${path}`, { token });
  const command = (type, payload) => http('POST', `${at}/commands`, { token, body: { commandId: crypto.randomUUID(), type, payload } });
  const onBoard = async (ticket) => (await get('/board')).orders.find((o) => o.displayReference === ticket);
  const api = {
    token,
    get,
    command,
    onBoard,
    // The Simulated POS: an external system as far as the screens are concerned.
    send: (ticket, table, items) => http('POST', `${at}/dev/simpos/orders`, { token, body: { ticket, table, items } }),
    async ticket(ticket, table, items) {
      const { order } = await api.send(ticket, table, items);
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

const text = async (page, testId) => (await id(page, testId).innerText()).trim();
const rows = (page, prefix) => page.locator(`[data-testid^="${prefix}"]`);
const settled = (page) => page.waitForFunction(() => document.querySelector('h1') && !document.querySelector('.loading, .brand-wait, .spinner, [data-earlier]'));
const go = async (page, path) => {
  await page.goto(`${OWNER}${path}`);
  await settled(page);
};
const back = async (page, to) => {
  await id(page, 'back').click();
  await page.waitForURL(`${OWNER}${to}`);
  await settled(page);
};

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

/** What Today says about stock, against the server's own list: one row, however many ingredients. */
async function lowOnToday(page, today) {
  const { low, numbers } = today;
  if (numbers.runningLow === 0) return same(await id(page, 'today-low').count(), 0, 'rows about stock while nothing runs low');
  const [only] = low;
  const wanted = low.length > 1 ? `${low.length} ingredients are running low` : `${only.status === 'negative' ? 'Below zero' : 'Running low'}: ${only.name}`;
  check((await text(page, 'today-low')).startsWith(wanted), `stock on Today: ${wanted}`);
}

/** What needs someone, in order: the first words of each row. */
const needs = async (page) => (await id(page, 'today-attention').locator('.o-row-title').allInnerTexts()).map((title) => title.trim());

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
  await eventually(() => page.evaluate(() => document.activeElement?.tagName), 'H1', 'a new screen moves focus to its title', 1000);

  say('== Today, compared with the server');
  await settled(page);
  const today = await api.get('/today');
  const n = today.numbers;
  const orders = new Set(today.tickets.map((ticket) => ticket.orderId)).size;
  for (const [row, wanted] of [['completed', orders], ['late', n.lateOrders]]) {
    same(await text(page, `today-${row}-value`), `${wanted}`, `Today, ${row}`);
  }
  check((await text(page, 'today-completed')).includes(`${n.ordersCompleted} handed off`), 'the orders row says how many were handed off');
  check((await text(page, 'today-remakes')).includes(`${n.remakes} remade · ${n.wasted} wasted`), 'remakes and waste says how many of each');
  check((await text(page, 'today-late')).includes(`Longer than ${today.targetTicketMinutes} min`), 'the late row says what late means');
  same(await rows(page, 'today-').and(page.locator('[data-testid$="-value"]')).count(), 3, 'numbers on Today');
  await lowOnToday(page, today);
  const setup = await api.get('/setup');
  const done = (...keys) => setup.steps.filter((step) => keys.includes(step.key)).every((step) => step.done);
  const groups = setup.kitchenLive ? [done('recipes'), done('opening_count')] : [done('pos_connect', 'pos_map', 'menu'), done('stations', 'routing'), done('device', 'team'), done('test_ticket')];
  check((await text(page, 'overview-setup')).includes(`${groups.filter(Boolean).length} of ${groups.length} steps done`), 'unfinished setup has its own row');
  same(await id(page, 'overview-setup').getAttribute('href'), '/owner/setup/checklist', 'the setup row leads to the checklist');
  same(await id(page, 'today-decisions').count(), 0, 'rows about decisions while none is needed');
  check((await id(page, 'today-attention').locator('.o-row').first().innerText()).startsWith('Finish setting up the kitchen'), 'with the kitchen not live yet, Today starts with the setup that is left');

  say('== The day moves on, with Today left open');
  await api.ticket('8101', '4', [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE', mods: [{ id: 'mod_well_done' }], note: 'No onions' }, { catalogId: 'itm_fries', qty: '1', hold: 'NONE' }]).catch(async () => {
    throw new Error('Ticket 8101 was refused');
  });
  await api.ticket('8102', '9', [{ catalogId: 'itm_salad', qty: '1', hold: 'NONE' }]);
  await api.ticket('8103', '2', [{ catalogId: 'itm_special', qty: '1', hold: 'NONE' }]);
  await api.ticket('8104', '7', [{ catalogId: 'itm_burger', qty: '1', hold: 'HOLD' }]);
  await eventually(async () => (await needs(page)).filter((title) => title === 'Chef special has no station').length, 1, 'an item without a station appears without reloading');
  check((await text(page, 'fix-UNROUTED_ITEM')).includes('Choose its station'), 'with what puts it right');
  await eventually(() => text(page, 'today-completed-value'), `${orders + 2}`, 'two more orders are counted: neither the held one nor the one without a station is in the kitchen yet');
  await api.work('8102', 'start');
  await api.remake('8102', 'House salad', 'Dropped');
  await eventually(async () => (await text(page, 'today-remakes')).includes(`${n.remakes + 1} remade · ${n.wasted + 1} wasted`), true, 'a remake, and the salad it replaces, are counted without reloading');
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
  await eventually(async () => (await text(page, 'today-completed')).includes(`${n.ordersCompleted + 1} handed off`), true, 'the handed-off order is counted on Today');

  say('== The list behind each number');
  await id(page, 'today-completed').click();
  await page.waitForURL(`${OWNER}/orders?day=${today.serviceDay}`);
  await settled(page);
  await eventually(() => rows(page, 'order-').count(), (await api.get(`/orders?serviceDay=${today.serviceDay}`)).orders.length, 'orders of the day behind “completed”');
  await back(page, '/today');
  await id(page, 'today-average').click();
  await page.waitForURL(`${OWNER}/today/times`);
  await eventually(() => rows(page, 'time-').count(), (await api.get('/today')).tickets.length, 'rows behind “average”');
  await back(page, '/today');
  await id(page, 'today-remakes').click();
  await page.waitForURL(`${OWNER}/today/remakes`);
  await eventually(() => id(page, 'remade').locator('.o-row').count(), n.remakes + 1, 'portions made again');
  check((await text(page, 'remade')).includes('Dropped · #8102'), 'the remake says why and which ticket');
  await eventually(() => rows(page, 'waste-').count(), (await api.get('/today')).numbers.wasted, 'and what was wasted, on the same page');
  await back(page, '/today');
  await go(page, '/today/completed');
  await eventually(() => rows(page, 'completed-').count(), (await api.get('/today')).numbers.ordersCompleted, 'orders completed, for someone who may not search orders');
  await back(page, '/today');
  await id(page, 'today-late').click();
  check((await page.locator('.o-empty').innerText()).includes('No late orders'), 'a zero opens a list that says so in words');
  await back(page, '/today');
  const spoiled = (await api.get('/today')).waste.find((w) => w.kind === 'ingredient');
  await go(page, '/today/remakes');
  check((await text(page, `waste-${spoiled.name}`)).includes('0.2 kg'), 'wasted stock shows its exact quantity');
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
  same(await id(page, 'orders-state-held').isChecked(), true, 'the filter says it is on');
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
  await eventually(() => page.locator('h1').innerText(), '#8101', 'the order’s own title', 1000);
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
  check((await text(page, 'attempt-movement-Ground beef')).includes('−0.15 kg'), 'the beef used is exact');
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
  // The same screen on a computer whose clock is an hour and a half ahead.
  const ahead = await page.context().newPage();
  await ahead.addInitScript((stored) => sessionStorage.setItem('relay.owner', stored), await page.evaluate(() => sessionStorage.getItem('relay.owner')));
  await clockOff(ahead, 90);
  await ahead.goto(page.url());
  const oldest = ahead.locator('.elapsed').first();
  await oldest.waitFor();
  const waited = Math.floor((Date.parse((await api.get('/overview')).serverTime ?? new Date().toISOString()) - Date.parse(now.kitchen.oldestOpenAt)) / 60_000);
  const minutes = async () => { const shown = await oldest.innerText(); return shown.includes('sec') ? 0 : (Number(shown.match(/(\d+) hr/)?.[1] ?? 0) * 60 + Number(shown.match(/(\d+) min/)?.[1])); };
  await eventually(async () => Math.abs((await minutes()) - waited) <= 1, true, `the oldest ticket has waited ${waited} min, whatever this computer's clock says`);
  await ahead.close();
  await go(page, '/kitchen');
  await id(page, 'kitchen-now').click();
  await page.waitForURL(`${OWNER}/overview`);
  await settled(page);
  same(await id(page, 'tab-kitchen').getAttribute('aria-current'), 'page', 'Right now stays in the Kitchen tab');
  await back(page, '/kitchen');
  await go(page, '/today');
  await id(page, 'today-report').click();
  await page.waitForURL(`${OWNER}/today/report`);
  await settled(page);
  const review = await api.get('/daily-review');
  const inTheKitchen = async () => (await text(page, 'days-kitchen')).replace(/\s+/g, ' ');
  check((await inTheKitchen()).includes(`Orders ${review.kitchen.orders} Handoffs ${review.kitchen.handoffs}`), `the full report: ${review.kitchen.orders} orders, ${review.kitchen.handoffs} handoffs`);
  check((await text(page, 'report')).includes('0.2 kg'), 'the spoiled salad is in it');
  await shot(page, '06-full-report');
  await back(page, '/today');

  say('== An earlier day, in the same place');
  check(await id(page, 'day-next').isDisabled(), 'there is no tomorrow to open');
  const shown = await text(page, 'review-day');
  const before = new Date(Date.parse(`${review.serviceDay}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await id(page, 'day-previous').click();
  await page.waitForURL(`${OWNER}/today?day=${before}`);
  await id(page, 'days-kitchen').waitFor();
  check((await text(page, 'review-day')) !== shown, 'the row says which day it is');
  same(await page.locator('h1').innerText(), 'Earlier day', 'and the title that it is not today');
  same((await id(page, 'today-attention').count()) + (await id(page, 'today-numbers').count()), 0, 'today’s own sections beside it');
  const earlier = await api.get(`/daily-review?serviceDay=${before}`);
  check((await inTheKitchen()).includes(`Orders ${earlier.kitchen.orders} Handoffs ${earlier.kitchen.handoffs}`), `the day before: ${earlier.kitchen.orders} orders, ${earlier.kitchen.handoffs} handoffs`);
  same(await id(page, 'days-to-orders').getAttribute('href'), `/owner/orders?day=${before}`, 'the orders of that day');
  await page.reload();
  await settled(page);
  check(await id(page, 'days-kitchen').isVisible(), 'a reload keeps the day');
  await id(page, 'day-next').click();
  await eventually(() => text(page, 'review-day'), shown, 'and today again');
  await id(page, 'today-attention').waitFor();
  await id(page, 'day-previous').click();
  await id(page, 'days-kitchen').waitFor();
  await id(page, 'day-today').click();
  await id(page, 'today-attention').waitFor();
  check(new URL(page.url()).search === '', 'one tap leads back to today from any day');
  await eventually(() => page.evaluate(() => document.activeElement?.tagName), 'H1', 'the keyboard goes on from the title once that button is gone');
  // The browser's Back leaves an earlier day, however many days back, and not the page.
  await go(page, '/setup');
  await id(page, 'tab-today').click();
  await id(page, 'today-attention').waitFor();
  await id(page, 'day-previous').click();
  await id(page, 'days-kitchen').waitFor();
  await id(page, 'day-previous').click();
  await page.goBack();
  await eventually(() => text(page, 'review-day'), shown, 'Back leads to today');
  await id(page, 'today-attention').waitFor();
  await page.goBack();
  await page.waitForURL(`${OWNER}/setup`);
  check(true, 'and once more to where Today was opened from');

  // The first answer is slow. Two more taps at once go two more days, and that late answer does not win.
  const dayOf = (days) => new Date(Date.parse(`${review.serviceDay}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
  let asked = 0;
  const answers = [];
  await page.route(`**/daily-review?serviceDay=${dayOf(4)}`, async (route) => {
    asked += 1;
    const response = await route.fetch();
    await sleep(1500);
    const json = await response.json();
    await route.fulfill({ response, json: { ...json, kitchen: { ...json.kitchen, orders: 987 } } });
    answers.push('late');
  });
  await go(page, `/today?day=${dayOf(3)}`);
  await id(page, 'day-previous').click();
  await eventually(async () => asked, 1, 'the day before is asked for');
  same(answers.length, 0, 'answers for it so far');
  await page.evaluate(() => {
    const button = document.querySelector('[data-testid="day-previous"]');
    button.click();
    button.click();
  });
  same(new URL(page.url()).search, `?day=${dayOf(6)}`, 'three quick taps go three days');
  const name = await text(page, 'review-day');
  await page.waitForFunction(() => !document.querySelector('.d-review[inert]'));
  await eventually(async () => answers.length, 1, 'the answer for the day in between arrived late');
  await sleep(300);
  same(`${await text(page, 'review-day')}, ${(await inTheKitchen()).includes('987')}`, `${name}, false`, 'and changed neither the date nor the numbers');
  await page.unroute(`**/daily-review?serviceDay=${dayOf(4)}`);
  await page.route('**/daily-review?serviceDay=*', async (route) => (await sleep(800), route.continue()));
  await go(page, '/today');
  await page.evaluate(() => document.querySelector('[data-testid="day-previous"]').click());
  check((await page.locator('.d-review[inert]').count()) === 1 && Number(await page.locator('.d-review').evaluate((el) => getComputedStyle(el).opacity)) < 0.5, 'on the first step back, today’s rows are dimmed and closed until that day is there');
  await page.waitForFunction(() => !document.querySelector('.d-review[inert]'));
  await page.unroute('**/daily-review?serviceDay=*');

  say('== Addresses from before');
  for (const [was, now] of [['/days', '/today'], [`/days?day=${before}`, `/today?day=${before}`], ['/setup/devices', '/setup/team'], ['/today/waste', '/today/remakes'], ['/today/low', '/inventory?show=attention']]) {
    await go(page, was);
    await page.waitForURL(`${OWNER}${now}`);
    await settled(page);
    check((await page.locator('h1').count()) === 1, `${was} leads to ${now}`);
  }
  await go(page, `/today?day=${before}`);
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
  await shot(page, '07-invite');
  same(await id(page, 'permissions').count(), 0, 'lists of what a person may do before anyone asks for them');
  await id(page, 'invite-choices').click();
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
  await id(guest, 'go-code').click();
  await id(guest, 'any-code').fill(code.toLowerCase());
  await measure(guest, 'I have a code, phone');
  await shot(guest, '07-code-phone');
  await id(guest, 'any-code-submit').click();
  await guest.waitForURL(`${OWNER}/invitation`);
  same(await id(guest, 'invite-code').inputValue(), code.toLowerCase(), 'the code is already in the invitation');
  await id(guest, 'invite-password').fill(PASSWORD);
  await measure(guest, 'invitation, phone');
  await id(guest, 'invite-submit').click();
  await id(guest, 'tab-today').waitFor();
  same(await guest.locator('.o-nav li').count(), 3, 'tabs for someone without inventory');
  await eventually(() => rows(page, 'member-').count(), team.members.length + 1, 'the new person appears in Team on its own');
  await go(guest, '/setup');
  same(await id(guest, 'more-team').count() + (await id(guest, 'more-settings').count()) + (await id(guest, 'more-more').count()), 0, 'rows this manager may not open');
  await go(guest, '/setup/more');
  check(await id(guest, 'refused').isVisible(), 'More is refused in words by its address');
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
  await id(page, 'sheet-confirm').click();
  await id(page, 'form-refusal').waitFor();
  check((await id(page, 'member-pin').inputValue()) === '1111', 'an easy-to-guess PIN is refused inside the sheet, which stays with what was typed');
  const under = () => id(page, 'remove-access').evaluate((el) => Math.round(el.getBoundingClientRect().top + el.closest('dialog').scrollTop));
  await id(page, 'member-pin').fill('7294');
  const idle = await under();
  await id(page, 'member-pin').fill('72');
  check(await page.getByText('A PIN has 4 to 8 digits. Clear it to keep the old one.').isVisible(), 'a PIN that is too short says so');
  same(await under(), idle, 'the place of what follows, which does not move');
  check(await id(page, 'sheet-confirm').isDisabled(), 'Save waits while the PIN typed is too short to be one');
  await id(page, 'member-pin').fill('7294');
  await shot(page, '08-member');
  await measure(page, 'member sheet');
  const sent = [];
  let refuses = true;
  await page.route('**/commands', async (route) => {
    const { type } = route.request().postDataJSON();
    sent.push(type);
    if (type !== 'access.updateGrant' || !refuses) return route.continue();
    refuses = false;
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'CONFLICT', message: 'Their access was changed meanwhile.' } }) });
  });
  await id(page, 'sheet-confirm').click();
  await id(page, 'form-refusal').waitFor();
  same(await text(page, 'member-pin-kept'), 'New PIN set for Mara Manager', 'the PIN was saved and the rest refused: the sheet says both');
  same(await id(page, 'member-pin').inputValue(), '', 'and the field is empty again');
  await shot(page, '08-member-pin-kept');
  await measure(page, 'member sheet, PIN saved and access refused');
  await id(page, 'sheet-confirm').click();
  await page.getByText('Access updated for Mara Manager').waitFor();
  same(sent.join(), 'access.setPin,access.updateGrant,access.updateGrant', 'the next Save does not send the PIN again');
  await page.unroute('**/commands');
  await id(page, 'member-sheet').waitFor({ state: 'detached' });
  await id(page, 'member-Mara Manager').click();
  await id(page, 'member-pin').fill('8362');
  await id(page, 'sheet-confirm').click();
  await page.getByText('New PIN set for Mara Manager').waitFor();
  check((await api.get('/team')).members.find((m) => m.displayName === 'Mara Manager').hasPin, 'the PIN typed is saved with the rest');
  await id(page, 'member-sheet').waitFor({ state: 'detached' });
  await id(page, 'member-Mara Manager').click();
  await id(page, 'remove-access').click();
  await id(page, 'remove-sheet').waitFor();
  check(await id(page, 'sheet-confirm').isDisabled(), 'removing access asks why first');
  await page.getByRole('button', { name: 'Added by mistake' }).click();
  await id(page, 'sheet-confirm').click();
  await id(page, 'member-Mara Manager').waitFor({ state: 'detached' });
  await id(guest, 'signin-email').waitFor({ timeout: 30_000 });
  check((await text(guest, 'access-notice')).includes('Your access ended'), 'the removed person is signed out at once and told why');
  await forgottenPasswords(page, guest, browser, api, watch);

  say('== Pairing a kitchen screen, and removing it');
  await go(page, '/setup/team');
  await id(page, 'pair-device').click();
  await id(page, 'pair-sheet').waitFor();
  await measure(page, 'add a kitchen screen');
  await shot(page, '08-add-screen');
  await id(page, 'screen-pass').click();
  await id(page, 'code-sheet').waitFor();
  const pairing = await text(page, 'one-time-code');
  await measure(page, 'code for the screen');
  await shot(page, '08-screen-code');
  await id(page, 'code-done').click();
  const waiting = async () => (await api.get('/devices')).pendingEnrollments.map((d) => d.label);
  same((await waiting()).join(), 'Pass', 'one tap made the code, and the screen is named after where it stands');
  check((await text(page, 'devices-waiting')).includes('Pass'), 'the screen waits for its code');
  await id(page, 'pair-device').click();
  await id(page, 'screen-Grill').click();
  await id(page, 'code-done').click();
  const taken = (await api.get('/devices')).devices.filter((d) => d.status === 'active').map((d) => d.label);
  await id(page, 'pair-device').click();
  await id(page, 'screen-Grill').click();
  await id(page, 'code-done').click();
  const grills = (await waiting()).filter((label) => label.startsWith('Grill')).sort();
  same(`${grills.length}, ${new Set([...grills, ...taken]).size === grills.length + taken.length}`, '2, true', `two screens for one station have two names (${grills.join(' and ')})`);
  await id(page, 'pair-device').click();
  await id(page, 'screen-several').click();
  check(await id(page, 'screen-several-create').isDisabled(), 'more than one station: they are chosen first');
  for (const station of ['Grill', 'Fry']) await id(page, 'pair-sheet').getByLabel(station, { exact: true }).check();
  await measure(page, 'add a screen for several stations');
  await shot(page, '08-add-screen-several');
  await id(page, 'screen-several-create').click();
  await id(page, 'code-done').click();
  same((await api.get('/devices')).pendingEnrollments.filter((d) => d.label.includes(' + ')).map((d) => d.stationIds.length).join(), '2', 'one screen for two stations');

  await lostCodes(page, api);

  const tablet = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(tablet, 'pass tablet');
  await tablet.goto(WEB);
  same(await id(tablet, 'go-owner').getAttribute('href'), '/owner', 'the pairing screen leads owners to their own sign-in');
  // The same code in the owner's one box: this browser becomes the kitchen screen at once.
  await tablet.goto(OWNER);
  await id(tablet, 'go-code').click();
  await id(tablet, 'any-code').fill(pairing);
  await id(tablet, 'any-code-submit').click();
  await tablet.waitForURL(`${WEB}/`);
  await id(tablet, 'staff-Eli Expediter').waitFor();
  check(true, 'a kitchen screen’s code pairs this browser from the sign-in page');
  await id(page, 'device-Pass').waitFor();
  check((await text(page, 'device-Pass')).includes('Locked'), 'the paired device appears on its own, locked');
  await measure(page, 'devices');
  await shot(page, '08-team-and-devices', true);
  await id(page, 'device-remove-Pass').click();
  await id(page, 'confirm-yes').click();
  await id(page, 'device-Pass').waitFor({ state: 'detached' });
  await id(page, 'devices-removed').click();
  check((await page.locator('.d-folded').innerText()).includes('Pass'), 'a removed device is kept in the list as removed');
  await tablet.context().close();
  await oneBox(browser, api, watch);
  await support(page, api);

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

/** The owner's two ways to let someone back in, and the manager's own look at the kitchen staff. */
async function forgottenPasswords(page, guest, browser, api, watch) {
  say('== Someone who worked here before, and forgot their password');
  const invited = await api.command('access.invite', { displayName: 'Mara Manager', email: 'mara@harbor.example.test', role: 'manager', permissions: ['orders.view', 'kitchen.view'] });
  await go(guest, '/invitation');
  await id(guest, 'invite-code').fill(invited.result.shownOnce.code);
  await id(guest, 'invite-password').fill('relay-other-2026');
  await id(guest, 'invite-submit').click();
  await id(guest, 'signin-refusal').waitFor();
  check((await text(guest, 'signin-refusal')).includes('Yes, but I forgot my password'), 'another password than before is refused, and it names the choice to make');
  await id(guest, 'invite-known').getByText('Yes, but I forgot my password', { exact: true }).click();
  same(await id(guest, 'invite-password').inputValue(), 'relay-other-2026', 'the new password typed already stays');
  await measure(guest, 'invitation, forgot, phone');
  await shot(guest, '08-invitation-forgot-phone');
  await id(guest, 'invite-submit').click();
  await id(guest, 'tab-today').waitFor();
  check(true, 'with “Yes, but I forgot my password” the new password opens the app');

  say('== A password code, from the owner to a manager');
  await id(page, 'member-Mara Manager').click();
  await id(page, 'member-sheet').waitFor();
  await id(page, 'password-code').click();
  await id(page, 'code-sheet').waitFor();
  const code = await text(page, 'one-time-code');
  const wording = await id(page, 'code-sheet').innerText();
  check(wording.includes('in person') && wording.includes('one hour') && wording.includes('once'), 'the code is shown once, with how and how long it works');
  await measure(page, 'password code');
  await shot(page, '08-password-code');
  await id(page, 'code-done').click();
  check(!(await page.content()).includes(code), 'after Done the code is nowhere on the page');
  const forgetful = await (await browser.newContext({ ...PHONE, locale: 'en-US' })).newPage();
  watch(forgetful, 'forgot the password');
  await forgetful.goto(OWNER);
  await id(forgetful, 'go-forgot').click();
  await id(forgetful, 'go-password-code').click();
  await id(forgetful, 'reset-code').fill('AAAA-BBBB-CCCC');
  await id(forgetful, 'reset-password').fill('relay-third-2026');
  same([await id(forgetful, 'reset-password').getAttribute('autocomplete'), await id(forgetful, 'reset-code').getAttribute('autocomplete')].join(), 'new-password,one-time-code', 'what a password manager is told');
  await id(forgetful, 'reset-submit').click();
  await id(forgetful, 'signin-refusal').waitFor();
  check(true, `a wrong code is refused: “${await text(forgetful, 'signin-refusal')}”`);
  await measure(forgetful, 'password code, phone');
  await shot(forgetful, '08-password-code-phone');
  await id(forgetful, 'reset-code').fill(code);
  await id(forgetful, 'reset-submit').click();
  await id(forgetful, 'tab-today').waitFor();
  await id(guest, 'signin-email').waitFor({ timeout: 30_000 });
  check(true, 'the code signs in with the new password, and ends the sign-in that used the old one');
  await go(guest, '/password-code');
  await id(guest, 'reset-code').fill(code);
  await id(guest, 'reset-password').fill('relay-fourth-2026');
  await id(guest, 'reset-submit').click();
  await id(guest, 'signin-refusal').waitFor();
  check(true, `the same code a second time is refused: “${await text(guest, 'signin-refusal')}”`);
  await forgetful.context().close();
  await guest.context().close();
  await api.command('access.revokeMember', { membershipId: (await api.get('/team')).members.find((m) => m.displayName === 'Mara Manager').membershipId, reason: 'Added by mistake' });

  say('== Team, for a manager who looks after the kitchen staff');
  const staff = await api.command('access.invite', { displayName: 'Tia Temporary', email: 'tia@harbor.example.test', role: 'kitchen', permissions: ['kitchen.work'] });
  await http('POST', `${API}/auth/invitations/redeem`, { body: { code: staff.result.shownOnce.code, password: PASSWORD, pin: '7412' } });
  const manager = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(manager, 'manager');
  await manager.goto(OWNER);
  await signIn(manager, 'manager@harbor.example.test');
  await go(manager, '/setup');
  same(await id(manager, 'add-location').count(), 0, 'Add location in Setup');
  await go(manager, '/setup/restaurant');
  same(await id(manager, 'add-location').count(), 0, 'Add location, for a manager');
  await go(manager, '/setup');
  await id(manager, 'more-team').click();
  await id(manager, 'member-Gary Grill').waitFor();
  const theirs = (await (await serverAs('manager@harbor.example.test')).get('/team')).members;
  check(theirs.every((m) => m.role === 'kitchen' || m.role === 'expediter'), 'the server gives this manager only kitchen and pass staff');
  same(await rows(manager, 'member-').count(), theirs.length, 'people listed for the manager');
  same((await id(manager, 'invite-person').count()) + (await id(manager, 'invitations').count()), 0, 'Invite and an empty list of invitations');
  await measure(manager, 'team, manager');
  await shot(manager, '08-team-manager');
  await id(manager, 'member-Gary Grill').click();
  same((await id(manager, 'permissions').count()) + (await id(manager, 'password-code').count()), 0, 'permissions and a password code in the manager’s sheet');
  same(await text(manager, 'sheet-confirm'), 'Set PIN', 'the one thing it does');
  check(await id(manager, 'sheet-confirm').isDisabled(), 'which waits for a PIN');
  await id(manager, 'member-pin').fill('5937');
  await measure(manager, 'member sheet, manager');
  await shot(manager, '08-member-manager');
  await id(manager, 'sheet-confirm').click();
  await manager.getByText('New PIN set for Gary Grill').waitFor();
  await id(manager, 'member-sheet').waitFor({ state: 'detached' });
  await id(manager, 'member-Tia Temporary').click();
  await id(manager, 'remove-access').click();
  await manager.getByRole('button', { name: 'Added by mistake' }).click();
  await id(manager, 'sheet-confirm').click();
  await id(manager, 'member-Tia Temporary').waitFor({ state: 'detached' });
  check(!(await api.get('/team')).members.some((m) => m.displayName === 'Tia Temporary'), 'the manager removed someone who left, on the server too');
  await manager.context().close();
}

/** The server gives a code once. When that answer never arrives, the page says so, and makes no second one. */
async function lostCodes(page, api) {
  say('== A code whose answer was lost');
  const loseOne = () => page.route('**/commands', async (route) => (await route.fetch(), route.abort()), { times: 1 });
  const pending = async () => (await api.get('/devices')).pendingEnrollments.length;
  const screens = await pending();
  await id(page, 'pair-device').click();
  await loseOne();
  await id(page, 'screen-pass').click();
  await id(page, 'form-refusal').waitFor();
  check((await text(page, 'form-refusal')).startsWith('The code couldn’t be shown. Close this page and add the screen again.'), 'a screen’s code that never arrived is said, with what to do');
  same(await rows(page, 'screen-').and(page.locator(':enabled')).count(), 1, 'ways left to make another one here (the fold with several stations only opens)');
  await measure(page, 'a lost screen code');
  await page.keyboard.press('Escape');
  await id(page, 'pair-sheet').waitFor({ state: 'detached' });
  same((await pending()) - screens, 1, 'screens waiting, more than before');
  await eventually(() => id(page, 'devices-waiting').locator('.o-row').count().then((n) => n > 0), true, 'and the list has it already');

  await id(page, 'invite-person').click();
  await id(page, 'invite-name').fill('Lost Letter');
  await id(page, 'invite-email').fill('lost@harbor.example.test');
  await id(page, 'invite-choices').click();
  const boxes = id(page, 'permissions').locator('input:checked');
  while ((await boxes.count()) > 0) await boxes.first().setChecked(false);
  await id(page, 'invite-choices').click();
  same(await text(page, 'invite-help'), 'Choose at least one permission.', 'why there is no code yet, with the permissions folded away');
  await id(page, 'invite-choices').click();
  await id(page, 'permissions').locator('input').first().setChecked(true);
  await loseOne();
  await id(page, 'sheet-confirm').click();
  await id(page, 'form-refusal').waitFor();
  check((await text(page, 'form-refusal')).startsWith('The code couldn’t be shown. The invitation is in the list without its code.'), 'the same for an invitation');
  check(await id(page, 'sheet-confirm').isDisabled(), 'and no second one can be sent by accident');
  await page.keyboard.press('Escape');
  await id(page, 'invitation-Lost Letter').getByRole('button').click();
  await id(page, 'confirm-yes').click();
  await id(page, 'invitation-Lost Letter').waitFor({ state: 'detached' });
}

/** One box for every code: what the server says it is for, what needs no asking, and an older server that cannot say. */
async function oneBox(browser, api, watch) {
  say('== One box for any code');
  const page = await (await browser.newContext({ ...PHONE, locale: 'en-US' })).newPage();
  watch(page, 'a code, phone');
  const asked = [];
  page.on('request', (request) => request.url().endsWith('/auth/code/kind') && asked.push(request.url()));
  await go(page, '/code');
  const box = id(page, 'any-code');
  const enter = async (code) => {
    await box.fill(code);
    await id(page, 'any-code-submit').click();
  };
  const refused = async (words, what) => {
    await id(page, 'any-code-problem').filter({ hasText: words }).waitFor();
    same(await box.evaluate((el) => `${el === document.activeElement} ${el.getAttribute('aria-invalid')}`), 'true true', what);
  };
  await enter('AB');
  await refused('Enter the whole code.', 'a code with a part missing is refused on the field');
  await enter('123 456');
  await refused('That looks like a code from an email.', 'six digits belong to the screen that asked for them');
  same(asked.length, 0, 'questions to the server about codes that say it themselves');
  await enter('AAAA-BBBB-CCCC');
  await refused('That code isn’t right.', 'a code nobody made is refused');
  await measure(page, 'a code refused, phone');
  await shot(page, '09-code-refused-phone');
  const before = asked.length;
  await enter('aaaa-bbbb-cccc-dddd');
  await page.waitForURL(`${OWNER}/recovery-code`);
  same(`${await id(page, 'recover-code').inputValue()}, ${asked.length - before}`, 'aaaa-bbbb-cccc-dddd, 0', 'a recovery code is known by its length, and goes with the person');
  await id(page, 'back').click();
  await page.waitForURL(`${OWNER}/code`);
  check(true, 'and Back leads to the box');
  const staff = await api.command('access.invite', { displayName: 'Tomas Trial', email: 'tomas@harbor.example.test', role: 'manager', permissions: ['orders.view', 'kitchen.view'] });
  await http('POST', `${API}/auth/invitations/redeem`, { body: { code: staff.result.shownOnce.code, password: PASSWORD } });
  const { membershipId } = (await api.get('/team')).members.find((m) => m.displayName === 'Tomas Trial');
  const { code } = (await api.command('access.createPasswordReset', { membershipId })).result.shownOnce;
  await enter(code);
  await page.waitForURL(`${OWNER}/password-code`);
  same(await id(page, 'reset-code').inputValue(), code, 'a password code opens its page with the code in it');

  say('== A server from before it could say what a code is for');
  await page.route('**/auth/code/kind', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{"error":{"code":"NOT_FOUND","message":"Not found."}}' }));
  await go(page, '/code');
  await enter(code);
  await id(page, 'code-for-password').waitFor();
  same(await rows(page, 'code-for-').count(), 3, 'the person says what it is for: a kitchen screen, joining, or a password');
  await measure(page, 'what is it for, phone');
  await shot(page, '09-code-what-for-phone');
  await id(page, 'code-for-pairing').click();
  await id(page, 'any-code-problem').or(id(page, 'signin-refusal')).first().waitFor();
  check(new URL(page.url()).pathname === '/owner/code', 'the wrong answer pairs nothing, and says so');
  same(await rows(page, 'code-for-').count(), 3, 'and the question is still there, to answer it again');
  await id(page, 'code-for-password').click();
  await page.waitForURL(`${OWNER}/password-code`);
  same(await id(page, 'reset-code').inputValue(), code, 'the right one opens its page with the code in it');
  await api.command('access.revokeMember', { membershipId, reason: 'Added by mistake' });
  await page.context().close();
}

/** Access for support, apart from the people who work here. */
async function support(page, api) {
  say('== Support access, on its own page');
  await go(page, '/setup');
  await id(page, 'more-more').click();
  await id(page, 'more-support').click();
  await id(page, 'support').waitFor();
  await settled(page);
  await measure(page, 'support access');
  await shot(page, '09-support');
  await id(page, 'give-support').click();
  await id(page, 'invite-name').fill('Sam Support');
  await id(page, 'invite-email').fill('sam@support.example.test');
  check(await id(page, 'sheet-confirm').isDisabled(), 'access for support needs a reason');
  await id(page, 'reason-field').fill('The pass printer stopped');
  await measure(page, 'support access sheet');
  await id(page, 'sheet-confirm').click();
  await id(page, 'code-done').click();
  await id(page, 'support-Sam Support').waitFor();
  same((await api.get('/team')).invitations.filter((i) => i.role === 'support').length, 1, 'invitations for support on the server');
  await go(page, '/setup/team');
  await id(page, 'invite-person').click();
  check(!(await id(page, 'invite-role').innerText()).includes('Support'), 'the invitation for people who work here does not offer it');
  await page.keyboard.press('Escape');
}

/** Every problem carries its own way out. */
async function problemsFixed(page, browser, api, watch) {
  const open = async () => (await api.get('/exceptions?status=open')).exceptions;
  const row = (item) => id(page, 'exception').filter({ hasText: item });
  say('== A dish without a station: stations chosen, waiting orders sent');
  await go(page, '/today');
  await id(page, 'fix-UNROUTED_ITEM').click();
  await id(page, 'route-sheet').waitFor();
  check((await text(page, 'route-sheet')).includes('Where is Chef special made?'), 'the row on Today opens what fixes it, right there');
  await measure(page, 'choose stations, from Today');
  await shot(page, '10-fix-on-today');
  await page.keyboard.press('Escape');
  await id(page, 'route-sheet').waitFor({ state: 'detached' });
  await go(page, '/setup/problems');
  const special = (await open()).find((e) => e.type === 'UNROUTED_ITEM');
  same(special.itemName, 'Chef special', 'the item without a station');
  await measure(page, 'exceptions with their fixes');
  await shot(page, '10-problems');
  await row('Chef special').getByTestId('fix-problem').click();
  await id(page, 'route-sheet').waitFor();
  check(await id(page, 'sheet-confirm').isDisabled(), 'nothing is sent before a station is chosen');
  await id(page, 'route-station-Assembly').check();
  await measure(page, 'choose stations');
  await shot(page, '10-choose-stations');
  await id(page, 'sheet-confirm').click();
  await id(page, 'toast').filter({ hasText: 'Chef special: 1 waiting order sent to the kitchen' }).waitFor();
  check(Boolean((await api.onBoard('8103'))?.portions.some((p) => p.itemName === 'Chef special')), 'and the waiting order is on the kitchen’s board');

  say('== The same dish has no recipe: added from the problem');
  await eventually(async () => (await open()).filter((e) => e.type === 'MISSING_RECIPE' && e.itemName === 'Chef special').length, 1, 'open problems about the missing recipe');
  await eventually(() => row('Chef special').count(), 1, 'the dish is listed once');
  await row('Chef special').getByTestId('fix-problem').click();
  await id(page, 'recipe-editor').waitFor();
  same(await id(page, 'recipe-name').inputValue(), 'Chef special', 'the recipe is about that dish');
  await id(page, 'component-ingredient').first().selectOption({ label: 'Potatoes' });
  await id(page, 'component-amount').first().fill('0.1');
  await id(page, 'sheet-confirm').click();
  await id(page, 'recipe-editor').waitFor({ state: 'detached' });
  await eventually(async () => (await open()).filter((e) => e.itemName === 'Chef special').length, 0, 'open problems about the dish, once it has a recipe');
  await eventually(() => row('Chef special').count(), 0, 'and it leaves the list on its own');

  say('== A modifier nobody has decided about');
  await api.ticket('8131', '3', [{ catalogId: 'itm_burger', qty: '1', hold: 'NONE', mods: [{ id: 'mod_gluten_free' }] }]);
  await eventually(async () => (await open()).filter((e) => e.type === 'UNMAPPED_MODIFIER').length, 1, 'open problems about the modifier');
  await row('Burger').getByTestId('fix-problem').click();
  await id(page, 'rule-mod_gluten_free').waitFor();
  await sleep(400);
  check(await id(page, 'rule-mod_gluten_free').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight), 'the recipe opens where the modifiers are');
  await id(page, 'rule-mod_gluten_free').selectOption('none');
  await id(page, 'sheet-confirm').click();
  await id(page, 'recipe-editor').waitFor({ state: 'detached' });
  await eventually(async () => (await open()).filter((e) => e.type === 'UNMAPPED_MODIFIER').length, 0, 'open problems about the modifier, once decided');

  say('== A dish that is new in the POS');
  const db = inDatabase('relay_test_webday');
  db.newInPos('itm_soup', 'Soup of the day');
  await api.ticket('8132', '3', [{ catalogId: 'itm_soup', qty: '1', hold: 'NONE' }]);
  await api.ticket('8133', '3', [{ catalogId: 'itm_soup', qty: '2', hold: 'NONE' }]);
  await row('Soup of the day').first().waitFor();
  const manager = await (await browser.newContext({ ...PHONE, locale: 'en-US' })).newPage();
  watch(manager, 'manager, problems');
  await manager.goto(OWNER);
  await signIn(manager, 'manager@harbor.example.test');
  await go(manager, '/setup/problems');
  const theirs = id(manager, 'exception').filter({ hasText: 'Soup of the day' }).first();
  same((await theirs.getByTestId('fix-problem').innerText()).trim(), 'Update the menu from the POS', 'what a manager may do about it');
  same(await theirs.getByTestId('fix-ask').count(), 0, 'words sending a manager to someone else');
  await measure(manager, 'exceptions, manager, phone');
  await shot(manager, '10-problems-manager-phone');
  await theirs.getByTestId('fix-problem').click();
  await id(manager, 'route-sheet').waitFor();
  check((await api.get('/menu')).items.some((i) => i.name === 'Soup of the day'), 'the manager refreshed the menu, and its stations are asked for right away');
  await id(manager, 'route-station-Grill').check();
  await id(manager, 'sheet-confirm').click();
  await id(manager, 'toast').filter({ hasText: 'Soup of the day: 2 waiting orders sent to the kitchen' }).waitFor();
  await go(manager, '/setup/pos');
  await id(manager, 'import-menu').click();
  await id(manager, 'toast').filter({ hasText: 'Menu updated. No new items.' }).waitFor();
  check(true, 'and may update it from the POS connection too');
  await manager.context().close();

  say('== A dish the POS stopped selling while an order waits for it');
  db.newInPos('itm_pie', 'Pie of the day');
  await api.ticket('8134', '3', [{ catalogId: 'itm_pie', qty: '1', hold: 'NONE' }]);
  await row('Pie of the day').first().getByTestId('fix-problem').click();
  await id(page, 'route-sheet').waitFor();
  await page.keyboard.press('Escape');
  await id(page, 'route-sheet').waitFor({ state: 'detached' });
  db.goneFromPos('itm_pie');
  await api.command('pos.importMenu', { connectionId: (await api.get('/integration')).connection.id });
  check(!(await api.get('/menu')).items.some((i) => i.name === 'Pie of the day'), 'the menu no longer lists the dish');
  await go(page, '/setup/problems');
  await row('Pie of the day').first().getByTestId('fix-problem').click();
  await id(page, 'route-sheet').waitFor();
  check((await text(page, 'route-sheet')).includes('The POS no longer sells this item.'), 'its stations are asked for all the same, and the sheet says what is true');
  await measure(page, 'choose stations, no longer sold');
  await shot(page, '10-no-longer-sold');
  await id(page, 'route-station-Grill').check();
  await id(page, 'sheet-confirm').click();
  await id(page, 'toast').filter({ hasText: 'Pie of the day: 1 waiting order sent to the kitchen' }).waitFor();
  check(Boolean((await api.onBoard('8134'))?.portions.some((p) => p.itemName === 'Pie of the day')), 'and the order is on the kitchen’s board');
  const potatoes = async () => Number((await api.get('/inventory')).ingredients.find((i) => i.name === 'Potatoes').reserved);
  const held = await potatoes();
  await eventually(async () => (await open()).filter((e) => e.type === 'MISSING_RECIPE' && e.itemName === 'Pie of the day').length, 1, 'open problems about its recipe');
  await eventually(() => row('Pie of the day').getByTestId('fix-problem').innerText(), 'Add its recipe', 'what can be done next');
  await row('Pie of the day').getByTestId('fix-problem').click();
  await id(page, 'recipe-editor').waitFor();
  check((await text(page, 'recipe-editor')).includes('The POS no longer sells Pie of the day.'), 'the recipe says what it is still good for');
  await id(page, 'component-ingredient').first().selectOption({ label: 'Potatoes' });
  await id(page, 'component-amount').first().fill('0.2');
  await id(page, 'sheet-confirm').click();
  await id(page, 'recipe-editor').waitFor({ state: 'detached' });
  await eventually(async () => (await open()).filter((e) => e.itemName === 'Pie of the day').length, 0, 'open problems about the dish');
  same(((await potatoes()) - held).toFixed(3), '0.200', 'potatoes now held for the waiting pie');
  same((await open()).filter((e) => e.type === 'UNROUTED_ITEM').length, 0, 'items left without a station');
}

/** An order update the worker could not take in: tried again, never called done before it is. */
async function failedUpdate(page, browser, api, watch) {
  const db = inDatabase('relay_test_webday');
  const failed = async (status) => (await api.get(`/exceptions?status=${status}`)).exceptions.filter((e) => e.type === 'ORDER_INTAKE_FAILED');
  const row = (p = page) => id(p, 'exception').filter({ hasText: '#8151' });
  const buttons = async (p = page) => (await row(p).first().locator('button, a').allInnerTexts()).map((label) => label.trim());
  say('== An order update that failed: what it says, and closing only the notice');
  db.refuseNewOrders();
  await api.send('8151', '5', [{ catalogId: 'itm_salad', qty: '1', hold: 'NONE' }]);
  await go(page, '/setup/problems');
  await row().waitFor();
  same((await buttons()).join(' · '), 'Try again · Open the POS connection · Close notice…', 'what can be done about it');
  await measure(page, 'a failed order update');
  await shot(page, '10-failed-update');
  await row().getByTestId('resolve-exception').click();
  await id(page, 'resolve-sheet').waitFor();
  const sheet = await text(page, 'resolve-sheet');
  check(!sheet.includes('Fixed the cause') && sheet.includes('This closes only the notice.'), 'nobody can call it fixed, and the sheet says what closing does');
  await measure(page, 'close a notice');
  await shot(page, '10-close-notice');
  await id(page, 'reason-field').fill('The server is taking it by hand');
  await id(page, 'sheet-confirm').click();
  await id(page, 'toast').filter({ hasText: 'Notice closed. The update still needs review.' }).waitFor();
  await row().waitFor({ state: 'detached' });
  await id(page, 'exceptions-resolved').click();
  await row().waitFor();
  check((await row().innerText()).includes('Failed · needs review'), 'the closed notice still says that the update was never made');

  say('== The same failure under POS connection, on a phone');
  const phone = await (await browser.newContext({ ...PHONE, locale: 'en-US' })).newPage();
  watch(phone, 'owner, failed work');
  await phone.goto(OWNER);
  await signIn(phone, HARBOR.email);
  await go(phone, '/setup/pos');
  // A scheduled check can encounter the same refusal. Exercise that overlap on every run.
  // The two jobs have independent retry buttons, and only intake belongs to order #8151.
  const intake = phone.locator('.o-row').filter({ has: phone.getByText('Applying a ticket from the POS', { exact: true }) });
  const checks = phone.locator('.o-row').filter({ has: phone.getByText('Checking for missed tickets', { exact: true }) });
  await id(phone, 'reconcile').click();
  await eventually(async () => (await id(checks, 'retry-job').count()) > 0, true, 'a separate check for missed tickets also failed');
  await id(intake, 'retry-job').waitFor();
  const intakeJobs = (await api.get('/integration')).failedWork.filter((job) => job.type === 'ingest');
  same(intakeJobs.length, 1, 'one failed intake job');
  same(intakeJobs[0].id, (await failed('resolved'))[0].sourceId, 'the retry belongs to the closed order notice');
  await measure(phone, 'failed work, phone');
  await shot(phone, '11-failed-work-phone');

  say('== Tried again while the cause is still there');
  await row().getByTestId('retry-job').click();
  await eventually(() => text(row(), 'job-state'), 'Retry queued', 'the retry is queued, and nothing more is claimed');
  same(await row().getByTestId('retry-job').count(), 0, 'and cannot be asked for twice');
  await eventually(() => text(intake, 'job-state'), 'Retry queued', 'the other screen says the same without reloading');
  same(await id(intake, 'retry-job').count(), 0, 'no second retry on the phone while queued');
  check((await id(checks, 'retry-job').count()) > 0, 'retrying the order left the missed-ticket check alone');
  await id(page, 'exceptions-open').click();
  await row().waitFor();
  check((await row().innerText()).includes('Check the kitchen before making another ticket.'), 'the open list warns before anyone makes the ticket twice');
  same(await row().getByTestId('resolve-exception').count(), 0, 'a retry on its way cannot be closed');
  await measure(page, 'a retry on its way');
  await shot(page, '10-retry-queued');
  await row().getByTestId('retry-job').waitFor({ timeout: 20_000 });
  check(true, 'it failed again: the button is back by itself');
  await id(intake, 'retry-job').waitFor();
  same((await api.get('/orders?q=8151')).orders.length, 0, 'orders made by a failed update');

  say('== The cause is put right, and the update is tried once more');
  db.takeNewOrders();
  await go(phone, '/setup/problems');
  await measure(phone, 'a failed order update, phone');
  await shot(phone, '10-failed-update-phone');
  await row(phone).getByTestId('retry-job').click();
  await row(phone).waitFor({ state: 'detached', timeout: 20_000 });
  await row().waitFor({ state: 'detached' });
  check(true, 'it leaves the open list on both screens once the worker confirms it');
  same((await failed('open')).length, 0, 'failed updates still open');
  same((await api.get('/orders?q=8151')).orders.length, 1, 'orders made by the update');
  same((await api.onBoard('8151')).portions.length, 1, 'salads on the kitchen’s board');
  await id(page, 'exceptions-resolved').click();
  await eventually(async () => (await row().first().innerText()).includes('Processed by the server'), true, 'and the record says the server processed it');
  same(await id(page, 'retry-job').count(), 0, 'nothing left to try again');
  await measure(page, 'the record of it');
  await shot(page, '10-update-processed');
  db.asBefore();

  // Finish the separate checks too. They must not create another copy of the ticket.
  const pending = async () => (await api.get('/integration')).failedWork;
  for (const job of await pending()) {
    same(job.type, 'reconcile', 'only a missed-ticket check remains');
    await api.command('pos.retryJob', { jobId: job.id });
  }
  await eventually(async () => (await pending()).length, 0, 'no failed work remains after the checks');
  same((await api.get('/orders?q=8151')).orders.length, 1, 'still one order after reconciliation');
  same((await api.onBoard('8151')).portions.length, 1, 'still one salad after reconciliation');
  await phone.context().close();
}

/** A ticket nobody finished on a screen, closed both ways, with the exact stock after each. */
async function closedTickets(page, api) {
  const db = inDatabase('relay_test_webday');
  const stock = async () => {
    const { ingredients } = await api.get('/inventory');
    const of = (name) => ingredients.find((i) => i.name === name);
    return Object.fromEntries([['beef', 'Ground beef'], ['buns', 'Burger buns']].flatMap(([key, name]) => [[key, Number(of(name).onHand)], [`${key}Held`, Number(of(name).reserved)]]));
  };
  const changed = (from, to) => JSON.stringify(Object.fromEntries(Object.keys(from).map((key) => [key, Math.round((to[key] - from[key]) * 1000) / 1000])));
  const change = (beef, beefHeld, buns, bunsHeld) => JSON.stringify({ beef, beefHeld, buns, bunsHeld });
  const twoBurgers = async (ticket) => {
    const order = await api.ticket(ticket, '6', [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE' }]);
    const first = (await api.onBoard(ticket)).portions[0].attemptId;
    await api.work(ticket, 'start', (portion) => portion.attemptId === first);
    return order;
  };

  say('== A late ticket, from the sentence on Today to closed: it was cooked');
  const start = await stock();
  const cooked = await twoBurgers('8120');
  same(changed(start, await stock()), change(-0.15, 0.15, -1, 1), 'stock with one burger started and one waiting');
  await go(page, `/orders/${cooked.id}`);
  same(await id(page, 'close-ticket').count(), 0, 'Close ticket, on a ticket that is on time');
  const { targetTicketMinutes } = await api.get('/today');
  const lateBefore = (await api.get('/today')).attention.lateNow;
  db.openedAgo(cooked.id, targetTicketMinutes - 0.25);
  await go(page, '/today');
  // The order becomes late in a few seconds, and just then the numbers cannot be read.
  let reads = 0;
  const lost = (route) => (++reads === 1 ? route.abort() : route.continue());
  await page.route('**/api/v1/locations/*/today', lost);
  const late = lateBefore + 1;
  const saysLate = (count) => (count === 1 ? '1 order is late right now' : `${count} orders are late right now`);
  await eventually(async () => (await needs(page)).includes(saysLate(late)), true, 'a failed read is tried again, so Today says that the order is late', 60_000);
  check(reads >= 2, `the first read was lost, and nothing else asked for one (${reads} reads)`);
  await page.unroute('**/api/v1/locations/*/today', lost);
  db.openedAgo(cooked.id, 47);
  await go(page, '/today');
  const { attention } = await api.get('/today');
  check((await needs(page)).filter((title) => title !== 'Finish setting up the kitchen')[0] === saysLate(attention.lateNow), `what is most urgent comes first: ${attention.lateNow} late`);
  await measure(page, 'today, late');
  await shot(page, '15-today-late');
  await id(page, 'today-late-now').click();
  await page.waitForURL(`${OWNER}/today/late`);
  await page.locator('a').filter({ hasText: '#8120' }).first().click();
  await id(page, 'close-ticket').waitFor();
  await measure(page, 'order, late');
  await shot(page, '15-late-order');
  await id(page, 'close-ticket').click();
  await id(page, 'close-ticket-sheet').waitFor();
  check(await id(page, 'sheet-confirm').isDisabled(), 'neither answer is chosen beforehand');
  const words = await text(page, 'close-ticket-sheet');
  check(words.includes('Deducts the ingredients of the portion nobody started.') && words.includes('Deducts nothing for the portion nobody started.'), 'each answer says what it does to stock');
  check((await text(page, 'close-kept')).includes('What was already deducted stays deducted'), 'and that what was deducted stays deducted');
  await id(page, 'close-outcome').getByText('It was cooked', { exact: true }).click();
  same(await id(page, 'close-food').count(), 0, 'questions about the food when it was cooked');
  await measure(page, 'close ticket');
  await shot(page, '15-close-cooked');
  await id(page, 'sheet-confirm').click();
  await id(page, 'toast').filter({ hasText: '#8120 closed. It was cooked.' }).waitFor();
  same(changed(start, await stock()), change(-0.3, 0, -2, 0), 'stock after “It was cooked”: both burgers deducted, nothing held');
  await eventually(() => text(page, 'closed-how').then((t) => t.includes('It was cooked')), true, 'the order says how it was closed');
  const owner = (await api.get('/team')).members.find((m) => m.isYou).displayName;
  check((await text(page, 'closed-by')).includes(owner), `and by whom: ${owner}`);
  same(await id(page, 'close-ticket').count(), 0, 'ways to close it again');
  // The board keeps what left in the last hours among the finished ones, however it left.
  const { run, handoffs, portions } = await api.onBoard('8120');
  same(JSON.stringify([run.state, handoffs.map((h) => h.closedByManager), portions.flatMap((p) => p.tasks).filter((t) => ['queued', 'preparing'].includes(t.state)).length]), '["handed_off",[true],0]', 'on the kitchen’s board it is finished, by a manager, with no work left');
  await measure(page, 'order, closed');
  await shot(page, '15-closed-order', true);

  say('== A ticket from an earlier day: it was not cooked');
  const before = await stock();
  const old = await twoBurgers('8121');
  db.openedAgo(old.id, 60 * 14);
  const older = await api.ticket('8122', '6', [{ catalogId: 'itm_burger', qty: '1', hold: 'NONE' }]);
  db.openedAgo(older.id, 60 * 40);
  await go(page, '/today');
  same((await api.get('/today')).attention.oldTickets, 2, 'tickets from earlier days on the server');
  check((await text(page, 'today-old')).startsWith('2 tickets are still open from an earlier day'), 'Today says so');
  same(await rows(page, 'time-812').count(), 0, 'old tickets among today’s numbers');
  await measure(page, 'today, old tickets');
  await shot(page, '15-today-old', true);
  await id(page, 'today-old').click();
  await page.waitForURL(`${OWNER}/today/old`);
  await eventually(() => rows(page, 'old-812').count(), 2, 'tickets listed on a page of their own');
  await measure(page, 'tickets from earlier days');
  await id(page, 'old-8121').click();
  await page.waitForURL(`${OWNER}/orders/${old.id}`);
  await id(page, 'close-ticket').click();
  await id(page, 'close-outcome').getByText('It was not cooked', { exact: true }).click();
  await id(page, 'close-food').waitFor();
  await id(page, 'close-food').getByText('Staff meal', { exact: true }).click();
  await measure(page, 'close ticket, not cooked');
  await shot(page, '15-close-not-cooked');
  await id(page, 'sheet-confirm').click();
  await id(page, 'toast').filter({ hasText: '#8121 closed.' }).waitFor();
  await eventually(() => text(page, 'closed-how').then((t) => t.includes('It was not cooked')), true, 'the order says it was not cooked');
  same(changed(before, await stock()), change(-0.15, 0.15, -1, 1), 'stock after “It was not cooked”: only the burger that was started stays deducted, and #8122 still holds its own');
  same((await api.get(`/orders/${old.id}`)).runs[0].closedOutcome, 'not_cooked', 'on the server');

  await go(page, '/today');
  check((await text(page, 'today-old')).startsWith('1 ticket is still open from an earlier day'), 'one is left');
  await id(page, 'today-old').click();
  await id(page, 'old-8122').click();
  await page.waitForURL(`${OWNER}/orders/${older.id}`);
  await id(page, 'close-ticket').click();
  await id(page, 'close-outcome').getByText('It was not cooked', { exact: true }).click();
  same(await id(page, 'close-food').count(), 0, 'questions about food nobody started');
  await id(page, 'sheet-confirm').click();
  await id(page, 'toast').filter({ hasText: '#8122 closed.' }).waitFor();
  same(changed(before, await stock()), change(-0.15, 0, -1, 0), 'stock after closing the one nobody touched: nothing deducted, nothing held');
  await go(page, '/today');
  same((await id(page, 'old-tickets').count()) + (await id(page, 'today-old').count()), 0, 'earlier days on Today once they are closed');
}

/** A second location of the same restaurant: added, switched to and from, and never mixed up. */
async function twoLocations(browser, api, watch) {
  say('== A second location, at a desk');
  const desk = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' })).newPage();
  watch(desk, 'two locations, desk');
  await desk.goto(OWNER);
  await signIn(desk);
  const place = (page) => page.locator('.o-place').innerText().then((t) => t.replace(/\s+/g, ' '));
  await go(desk, '/setup');
  await id(desk, 'more-settings').click();
  await id(desk, 'add-location').click();
  await id(desk, 'location-sheet').waitFor();
  check(await id(desk, 'sheet-confirm').isDisabled(), 'a location needs a name');
  await id(desk, 'new-location-name').fill('Harbor Street');
  await id(desk, 'new-location-cutoff').fill('05:00');
  await measure(desk, 'add location');
  await shot(desk, '16-add-location');
  const taken = (await place(desk)).trim();
  await id(desk, 'new-location-name').fill('Riverside');
  // The server adds it, and its answer is lost on the way back.
  await desk.route('**/api/v1/businesses/*/locations', async (route) => (await route.fetch(), route.abort()), { times: 1 });
  await id(desk, 'sheet-confirm').click();
  await id(desk, 'form-refusal').waitFor();
  const listed = async () => (await http('GET', `${API}/session`, { token: api.token })).businesses[0].locations.filter((l) => l.name === 'Riverside').length;
  same(await listed(), 1, `locations named Riverside after an answer that never came (“${await text(desk, 'form-refusal')}”)`);
  await id(desk, 'sheet-confirm').click();
  await desk.waitForURL(`${OWNER}/today`);
  same(await listed(), 1, 'trying again opens that one: locations named Riverside');
  await eventually(async () => (await place(desk)).includes('Riverside'), true, `the new location is open (it was “${taken}”)`);
  await settled(desk);
  same(await text(desk, 'today-completed-value'), '0', 'orders of the new location');
  await measure(desk, 'today, second location, desk');
  await shot(desk, '16-second-location');
  await go(desk, '/orders');
  await id(desk, 'orders-empty').waitFor();
  await go(desk, '/inventory');
  same(await rows(desk, 'ingredient-').count(), 0, 'ingredients of the first location in the second');

  say('== The same name again, and someone with another role');
  await go(desk, '/setup/restaurant');
  await id(desk, 'add-location').click();
  await id(desk, 'new-location-name').fill('Riverside');
  await id(desk, 'sheet-confirm').click();
  await id(desk, 'form-refusal').waitFor();
  check(true, `a name that is taken is refused inside the sheet: “${await text(desk, 'form-refusal')}”`);
  await desk.keyboard.press('Escape');
  await go(desk, '/setup/team');
  const invite = async (role) => {
    await id(desk, 'invite-person').click();
    await id(desk, 'invite-name').fill('Marco Manager');
    await id(desk, 'invite-email').fill('manager@harbor.example.test');
    await id(desk, 'invite-role').getByText(role, { exact: true }).click();
    await id(desk, 'sheet-confirm').click();
  };
  await invite('Cook');
  await id(desk, 'form-refusal').waitFor();
  check((await text(desk, 'form-refusal')).includes('different role at another location'), `another role than at the first location: “${await text(desk, 'form-refusal')}”`);
  await shot(desk, '16-role-differs');
  await desk.keyboard.press('Escape');
  await invite('Manager');
  await id(desk, 'code-sheet').waitFor();
  const code = await text(desk, 'one-time-code');
  await id(desk, 'code-done').click();
  await http('POST', `${API}/auth/invitations/redeem`, { body: { code, password: PASSWORD } });
  const marco = rows(desk, 'member-').filter({ hasText: 'manager@harbor.example.test' });
  await marco.waitFor();
  check(true, 'whoever accepts appears in the second location’s Team without reloading');
  await marco.click();
  await id(desk, 'remove-access').click();
  await desk.getByRole('button', { name: 'Added by mistake' }).click();
  await id(desk, 'sheet-confirm').click();
  await id(desk, 'toast').filter({ hasText: 'They keep their access at another location' }).waitFor();
  check((await api.get('/team')).members.some((m) => m.email === 'manager@harbor.example.test'), 'removed from the second location, still in the first');

  say('== Back and forth on a phone and at the desk, with live updates');
  const phone = await (await browser.newContext({ ...PHONE, locale: 'en-US' })).newPage();
  watch(phone, 'two locations, phone');
  await phone.goto(OWNER);
  await signIn(phone);
  const to = async (page, name) => {
    await id(page, 'tab-setup').click();
    await id(page, 'more-switch').click();
    await id(page, `location-${name}`).waitFor();
    await id(page, `location-${name}`).click();
  };
  // From tab to tab, never by its address: what was on screen has to give way without a reload.
  const orders = async (page) => {
    await id(page, 'tab-today').click();
    await id(page, 'today-completed').click();
    await page.waitForURL(`${OWNER}/orders?day=*`);
  };
  const first = (await http('GET', `${API}/session`, { token: api.token })).businesses[0].locations[0].name;
  await to(phone, 'Riverside');
  await eventually(async () => (await id(phone, 'place-note').innerText()).includes('Riverside'), true, 'on a phone each screen says which location it is');
  await orders(phone);
  await id(phone, 'orders-empty').waitFor();
  await measure(phone, 'orders, second location, phone');
  await shot(phone, '16-second-location-phone');
  // Everything the second location reads while the first one is busy.
  const read = [];
  phone.on('response', async (response) => {
    if (response.url().includes('/api/v1/locations/')) read.push(await response.text().catch(() => ''));
  });
  await to(desk, first);
  await orders(desk);
  await id(desk, 'order-8102').waitFor();
  await api.ticket('8140', '1', [{ catalogId: 'itm_soda', qty: '1', hold: 'NONE' }]);
  await id(desk, 'order-8140').waitFor();
  check(true, 'at the desk, back in the first location, a new order arrives without reloading');
  await sleep(1500);
  same(await rows(phone, 'order-').count(), 0, 'orders of the first location on the phone that is in the second');
  await phone.reload();
  await settled(phone);
  await id(phone, 'orders-empty').waitFor();
  check(!read.some((body) => body.includes('8140') || body.includes('Ground beef')), `nothing of the first location was even sent to it (${read.length} answers read)`);
  await to(phone, first);
  await orders(phone);
  await id(phone, 'order-8140').waitFor();
  await api.ticket('8141', '1', [{ catalogId: 'itm_soda', qty: '1', hold: 'NONE' }]);
  await id(phone, 'order-8141').waitFor();
  check(true, 'and the phone, switched to the first location, follows it live');
  await go(phone, '/setup');
  await id(phone, 'more-switch').click();
  await settled(phone);
  await measure(phone, 'switch location, phone');
  await shot(phone, '16-switch-phone');
  await phone.context().close();
  await desk.context().close();
}

/** Types a date with real keys, from the first part of the field on, in the order of the language. */
async function typeDay(page, day, locale) {
  const [year, month, date] = day.split('-');
  await page.locator('h1').click();
  await id(page, 'export-day').focus();
  await page.keyboard.type(locale === 'en-GB' ? `${date}${month}${year}` : `${month}${date}${year}`, { delay: 60 });
}

const EXPORTS = ['export-orders', 'export-stock-movements', 'export-audit'];

/** The day stays as it was typed, is refused in words on the field, and nothing can be exported. */
async function refusedDay(page, value, words, what) {
  await eventually(async () => (await id(page, 'export-day').getAttribute('aria-invalid')) === 'true', true, `${what} is refused`);
  const said = await id(page, 'export-day').evaluate((el) => document.getElementById(el.getAttribute('aria-describedby')).textContent);
  check(said.startsWith(words), `in words, on the field: “${said}”`);
  same(await id(page, 'export-day').inputValue(), value, 'and what was typed is still there');
  same((await Promise.all(EXPORTS.map((row) => id(page, row).isDisabled()))).filter(Boolean).length, 3, 'exports that cannot be made');
}

/** The same dates typed in two languages, on a day in February: on the way there, each passes through days still to come. */
async function typedDates(browser, locale, watch) {
  say(`== A date typed with the keyboard, ${locale}`);
  // Which part of a date field comes first is up to the language of the browser itself, not of the page.
  const own = await browser.browserType().launch({ env: { ...process.env, LANGUAGE: locale.replace('-', '_') } });
  const desk = await (await own.newContext({ viewport: { width: 1280, height: 800 }, locale })).newPage();
  watch(desk, `export, ${locale}`);
  await desk.route('**/daily-review*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), serviceDay: '2026-02-10' } });
  });
  await desk.goto(OWNER);
  await signIn(desk);
  await go(desk, '/setup/export');
  await eventually(() => id(desk, 'export-day').inputValue(), '2026-02-10', 'today');
  await typeDay(desk, '2025-12-28', locale);
  same(await id(desk, 'export-day').inputValue(), '2025-12-28', 'the day typed, December 28 of the year before');
  const [request] = await Promise.all([desk.waitForRequest((r) => r.url().includes('/exports/orders')), id(desk, 'export-orders').click()]);
  same(new URL(request.url()).searchParams.get('serviceDay'), '2025-12-28', 'the day exported');
  await id(desk, 'export-filename').filter({ hasText: '2025-12-28' }).waitFor();
  await typeDay(desk, '2026-12-28', locale);
  same(await id(desk, 'export-orders').isDisabled(), true, 'exports closed at once for a day still to come');
  await refusedDay(desk, '2026-12-28', 'That day hasn’t started yet', 'a day still to come, with the field still in use');
  await typeDay(desk, '0007-12-28', locale);
  await desk.keyboard.press('Tab');
  await refusedDay(desk, '0007-12-28', 'Check the year', 'the year 0007');
  await id(desk, 'export-day').focus();
  await desk.keyboard.press('Backspace');
  await refusedDay(desk, '', 'Enter the whole date', 'a date with a part missing');
  await typeDay(desk, '2026-02-09', locale);
  same(await id(desk, 'export-day').inputValue(), '2026-02-09', 'and a good day typed over it');
  await eventually(() => id(desk, 'export-orders').isDisabled(), false, 'the exports are closed');
  await own.close();
}

async function restaurantAndRecords(page, browser, api, watch) {
  say('== Restaurant settings');
  await go(page, '/setup/restaurant');
  check(await id(page, 'save-settings').isDisabled(), 'nothing to save until something changes');
  await id(page, 'target-more').click();
  await id(page, 'target-more').click();
  check(await id(page, 'settings-unsaved').isVisible(), 'a change says it is not saved yet');
  await measure(page, 'settings, changed');
  check((await calledPretend(page)).length === 0, 'Restaurant settings call nothing pretended');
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
  // One dish more that is new in the POS, and that nobody will route: settled by hand.
  inDatabase('relay_test_webday').newInPos('itm_stew', 'Old stew');
  await api.ticket('8134', '3', [{ catalogId: 'itm_stew', qty: '1', hold: 'NONE' }]);
  await go(page, '/setup/problems');
  const open = (await api.get('/exceptions?status=open')).exceptions;
  same(await id(page, 'exception').count(), open.length, 'open exceptions');
  await shot(page, '10-exceptions');
  await id(page, 'resolve-exception').first().click();
  await id(page, 'resolve-sheet').waitFor();
  await measure(page, 'resolve sheet');
  await id(page, 'reason-field').fill('Old stew is not made today');
  await id(page, 'sheet-confirm').click();
  await eventually(() => id(page, 'exception').count(), open.length - 1, 'open exceptions after resolving one');
  await id(page, 'exceptions-resolved').click();
  await eventually(async () => (await text(page, 'problems')).includes('Old stew is not made today'), true, 'the note is kept with the resolved exception');

  await go(page, '/setup/audit');
  const audit = await api.get('/audit?limit=100');
  same(await id(page, 'audit-list').locator('.o-row').count(), audit.events.length, 'events in the audit log');
  check(!/[a-z]\.[a-z]+[A-Z]/.test(await text(page, 'audit-list')), 'every action in the audit log is in words, not codes');
  await go(page, '/setup/export');
  const serviceDay = (await api.get('/daily-review')).serviceDay;
  const dayBefore = new Date(Date.parse(`${serviceDay}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await eventually(() => id(page, 'export-day').inputValue(), serviceDay, 'the day to export starts as today, by the restaurant’s own clock');
  same(await id(page, 'export-day').getAttribute('max'), serviceDay, 'the last day that can be chosen');
  for (const [kind, column] of [['orders', '8102'], ['stock-movements', 'Salad mix'], ['audit', 'exception.resolved']]) {
    const button = rows(page, 'export-').filter({ hasText: { orders: 'Orders', 'stock-movements': 'Stock movements', audit: 'Audit log' }[kind] }).first();
    const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
    const csv = readFileSync(await download.path(), 'utf8');
    check(download.suggestedFilename().endsWith('.csv') && csv.includes(column), `the ${kind} export is a CSV file with the day in it (${download.suggestedFilename()})`);
  }
  const asked = [];
  page.on('request', (request) => request.url().includes('/exports/') && asked.push(new URL(request.url()).searchParams.get('serviceDay')));
  await typeDay(page, dayBefore, 'en-US');
  const [earlier] = await Promise.all([page.waitForEvent('download'), id(page, 'export-orders').click()]);
  same(asked.at(-1), dayBefore, 'the day asked for');
  check(!readFileSync(await earlier.path(), 'utf8').includes('8102') && earlier.suggestedFilename().includes(dayBefore), `the day before has none of today’s orders (${earlier.suggestedFilename()})`);
  await shot(page, '10-export');
  await measure(page, 'export, another day');
  const tomorrow = new Date(Date.parse(`${serviceDay}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  await typeDay(page, tomorrow, 'en-US');
  await refusedDay(page, tomorrow, 'That day hasn’t started yet', 'a day that has not begun');
  await measure(page, 'export, a day refused');
  await shot(page, '10-export-refused');
  for (const locale of ['en-US', 'en-GB']) await typedDates(browser, locale, watch);

  await go(page, '/setup/recovery');
  check((await text(page, 'recovery-none')).includes('No recovery in progress'), 'recovery says nothing is being recovered');
}

async function simulatedPos(page, api) {
  say('== The practice POS panel and the POS connection');
  await go(page, '/setup/simulated-pos');
  same(await text(page, 'simpos-label'), 'Practice POS · testing only', 'the panel says what it is');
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
  check((await text(page, 'integration-status')).includes('Working'), 'a connection that has carried a ticket is Working');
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
  await id(page, 'save-recovery-code').waitFor();
  const firstCode = await text(page, 'one-time-code');
  check(/^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/.test(firstCode), 'the recovery code is shown before anything else');
  await measure(page, 'save the recovery code, phone');
  await shot(page, '12-recovery-code-phone');
  // Closed before it was written down: the code cannot be shown again, and Relay does not say that it is saved.
  await page.reload();
  await id(page, 'business-name').waitFor();
  const at = () => page.evaluate(() => document.activeElement?.dataset.testid);
  await id(page, 'create-restaurant').click();
  await eventually(at, 'business-name', 'without a name, the button leads to the field for it');
  await id(page, 'business-name').fill('Taller Verde');
  await id(page, 'create-restaurant').click();
  await eventually(at, 'location-name', 'then to the first location’s');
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
  same((await needs(page)).join(), 'Finish setting up the kitchen', 'what a new restaurant’s Today asks for');
  check((await text(page, 'overview-setup')).includes('of 4 steps done'), 'in four steps');
  await settled(page);
  same(await text(page, 'today-completed-value'), '0', 'orders on its first day');
  same(await id(page, 'today-average-value').innerText(), '—', 'an average of nothing is a dash');
  await shot(page, '13-first-day-phone');
  await id(page, 'overview-setup').click();
  await page.waitForURL(`${OWNER}/setup/checklist`);
  await settled(page);
  await eventually(() => rows(page, 'setup-').and(page.locator('a')).count(), 6, 'steps: four for the kitchen, two for stock');
  await measure(page, 'setup checklist, phone');
  await shot(page, '13-checklist-phone', true);
  await id(page, 'setup-pos').click();
  await id(page, 'connect-pos').click();
  await measure(page, 'connect POS, phone');
  await id(page, 'sheet-confirm').click();
  await id(page, 'connect-sheet').waitFor({ state: 'detached' });
  await id(page, 'integration-status').waitFor();
  // The POS is asked for its locations once the connection is there.
  await settled(page);
  const choices = rows(page, 'pos-location-');
  // The POS is asked for its locations; with one alone there is nothing to choose.
  await choices.first().or(id(page, 'integration-status').filter({ hasText: 'Waiting for the first order' })).first().waitFor();
  if ((await choices.count()) > 0) {
    await choices.first().click();
    await choices.first().waitFor({ state: 'detached' });
  }
  await eventually(async () => (await text(page, 'integration-status')).includes('Waiting for the first order'), true, 'connected and mapped, and no more than that is claimed');
  await id(page, 'disconnect-pos').click();
  check((await page.locator('dialog[open]').innerText()).includes('At least three characters.'), 'the field for a reason says what is asked');
  await page.getByRole('button', { name: 'Changing POS' }).click();
  await measure(page, 'disconnect, phone');
  await id(page, 'sheet-confirm').click();
  await id(page, 'connect-pos').or(page.getByText('Not connected. New tickets are not arriving.')).first().waitFor();
  check(true, 'disconnecting takes a reason and says tickets no longer arrive');
  await go(page, '/setup/restaurant');
  same(await id(page, 'cutoff').inputValue(), '05:00', 'the service day starts when the new owner said');

  say('== The new owner changes the password');
  await go(page, '/setup');
  check((await text(page, 'my-account')).includes('Your recovery code isn’t saved yet.'), 'a code that was never confirmed is asked for under Setup');
  await id(page, 'my-account').click();
  check((await text(page, 'more-recovery-code')).includes('Not saved yet'), 'and in My account');
  await go(page, '/setup/password');
  const field = (name) => id(page, `password-${name}`);
  same([await field('current').getAttribute('autocomplete'), await field('new').getAttribute('autocomplete')].join(), 'current-password,new-password', 'what a password manager is told');
  await field('current').fill('not-the-password');
  await field('new').fill('relay-changed-2026');
  await field('again').fill('relay-changed-2027');
  check(await id(page, 'password-save').isDisabled(), 'a slip between the two new passwords is caught');
  await field('again').fill('relay-changed-2026');
  await id(page, 'password-save').click();
  await page.getByText('That isn’t your current password').waitFor();
  check(await field('current').isVisible(), 'a wrong current password is said, and nobody is signed out');
  await measure(page, 'change password, phone');
  await shot(page, '13-password-phone');
  await page.keyboard.press('Escape');
  await id(page, 'refusal').waitFor({ state: 'detached' });
  same(await field('new').inputValue(), 'relay-changed-2026', 'the new password is still there to send again');
  await field('current').fill(PASSWORD);
  await id(page, 'password-save').click();
  await id(page, 'code-sheet').waitFor();
  const changedCode = await text(page, 'one-time-code');
  check(changedCode !== firstCode && (await id(page, 'code-sheet').innerText()).includes('no longer works'), 'a new password comes with a new recovery code, and says so');
  await measure(page, 'the code after a new password, phone');
  await shot(page, '13-password-code-phone');
  await id(page, 'code-done').click();
  await id(page, 'password-saved').waitFor();
  same((await field('current').inputValue()) + (await field('new').inputValue()), '', 'passwords left on screen once saved');
  const signin = (password) => fetch(`${API}/auth/signin`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'nico@taller.example.test', password }) }).then((r) => r.status);
  same([await signin(PASSWORD), await signin('relay-changed-2026')].join(), '401,200', 'signing in with the old password, and with the new one');

  say('== The new owner makes another recovery code');
  await id(page, 'tab-setup').click();
  await eventually(async () => (await text(page, 'my-account')).includes('isn’t saved yet'), false, 'Setup does not remind of a code that was saved');
  await id(page, 'my-account').click();
  await id(page, 'more-recovery-code').click();
  check((await text(page, 'recovery-code-made')).startsWith('You made your recovery code on '), 'it says when the code was made');
  await id(page, 'recovery-code-password').fill('not-the-password');
  await id(page, 'recovery-code-make').click();
  await page.getByText('That isn’t your current password').waitFor();
  await page.keyboard.press('Escape');
  await id(page, 'refusal').waitFor({ state: 'detached' });
  await id(page, 'recovery-code-password').fill('relay-changed-2026');
  await measure(page, 'recovery code, phone');
  await shot(page, '13-recovery-code-phone');
  await id(page, 'recovery-code-make').click();
  await id(page, 'code-sheet').waitFor();
  const newCode = await text(page, 'one-time-code');
  await measure(page, 'new recovery code, phone');
  await shot(page, '13-recovery-code-new-phone');
  await id(page, 'code-done').click();
  check(newCode !== changedCode && !(await page.content()).includes(newCode), 'another code, and nowhere on the page after Done');

  await id(page, 'tab-setup').click();
  await id(page, 'my-account').click();
  await id(page, 'sign-out').click();
  await id(page, 'confirm-yes').click();
  await id(page, 'signin-email').waitFor();

  say('== The new owner forgets the password');
  await shot(page, '14-sign-in-phone');
  await id(page, 'go-forgot').click();
  await id(page, 'go-recovery-code').click();
  await id(page, 'recover-email').fill('nico@taller.example.test');
  await id(page, 'recover-code').fill(changedCode);
  await id(page, 'recover-password').fill('relay-recovered-2026');
  await id(page, 'recover-submit').click();
  await id(page, 'signin-refusal').waitFor();
  check((await text(page, 'signin-refusal')).includes('Only your newest code works'), 'the code from before is refused, and it says why that can be');
  await measure(page, 'use the recovery code, phone');
  await shot(page, '14-use-recovery-code-phone');
  // As it may be typed from paper.
  await id(page, 'recover-code').fill(newCode.toLowerCase().replaceAll('-', ' '));
  await id(page, 'recover-submit').click();
  await id(page, 'save-recovery-code').waitFor();
  check(!(await text(page, 'one-time-code')).includes(newCode), 'the code was used, and the next one is shown to save');
  await id(page, 'recovery-saved').click();
  await id(page, 'tab-setup').waitFor();
  await eventually(() => page.evaluate(() => document.activeElement?.tagName), 'H1', 'after the code, reading starts at the title of the screen');
  same([await signin('relay-changed-2026'), await signin('relay-recovered-2026')].join(), '401,200', 'signing in with the forgotten password, and with the new one');
  await id(page, 'tab-setup').click();
  await id(page, 'more-more').click();
  await id(page, 'more-audit').click();
  await page.getByText('Password changed with a recovery code').first().waitFor();
  check(true, 'the audit log says that it happened');
  await id(page, 'tab-setup').click();
  await id(page, 'my-account').click();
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
  const stew = async () => (await needs(page)).filter((title) => title === 'Old stew is not in the menu yet').length;
  same(await stew(), 0, 'rows about the stew, which was settled by hand');
  await stopService('api');
  await id(page, 'connection-banner').waitFor({ timeout: 45_000 });
  check((await text(page, 'connection-banner')).startsWith('Reconnecting. These numbers were last updated at'), 'Today says how old its numbers are');
  check((await rows(page, 'today-completed').count()) > 0, 'and keeps showing them');
  await shot(page, '14-reconnecting');
  await measure(page, 'today, reconnecting');
  await startService('api');
  await id(page, 'connection-banner').waitFor({ state: 'detached', timeout: 45_000 });
  // The POS sells the stew without listing it in its menu.
  await api.ticket('8110', '5', [{ catalogId: 'itm_stew', qty: '1', hold: 'NONE' }]);
  await eventually(stew, 1, 'after the outage Today catches up on its own', 45_000);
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

const SCREENS = ['/today', '/today/completed', '/today/times', '/today/late', '/today/old', '/today/remakes', '/today/report', '/today?day=2026-01-05', '/orders', '/overview', '/kitchen', '/setup', '/setup/more', '/setup/checklist', '/setup/account', '/setup/support', '/setup/team', '/setup/pin', '/setup/email', '/setup/password', '/setup/recovery-code', '/setup/sign-ins', '/setup/delete-account', '/setup/pos', '/setup/restaurant', '/setup/problems', '/setup/audit', '/setup/export', '/setup/recovery', '/setup/simulated-pos', '/setup/nothing-here'];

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
      const label = path.startsWith('/orders/') ? 'order' : path.slice(1).replace(/[^\w]+/g, '-');
      await measure(page, `${label}, ${name}, ${colorScheme}`);
      await shot(page, `screens/${label}-${name}-${colorScheme}`, !path.includes('kitchen'));
    }
  }
  await page.context().close();
}

await run({ name: 'owner-day', database: 'relay_test_webday', folders: ['screens'] }, async (browser, out) => {
  OUT = out;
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
  await problemsFixed(page, browser, api, watch);
  await failedUpdate(page, browser, api, watch);
  await closedTickets(page, api);
  await restaurantAndRecords(page, browser, api, watch);
  await simulatedPos(page, api);
  await newRestaurant(browser, watch);
  await twoLocations(browser, api, watch);
  await secondPlace(browser, watch);
  await outage(page, api);
  await paging(page, api);
});
