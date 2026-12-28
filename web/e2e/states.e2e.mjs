#!/usr/bin/env node
// What the screens do while they wait, and that nothing jumps (relay_test_webstates). Answers are
// held back on purpose; the browser's own layout-shift measurement and the places of the buttons
// say whether anything moved.
//
//   npm run build:development && npm run e2e:states
import { join } from 'node:path';
import { startService, stopService } from '../../scripts/lib/stack.mjs';
import { API, calledPretend, check, eventually, http, id, leaveAlone, measure, OWNER, PHONE, run, say, sleep, TABLET, text, WEB, watch } from './lib.mjs';

const PASSWORD = 'relay-demo-2026';
const HARBOR = 'owner@harbor.example.test';
const GRILL = ['Gary Grill', '4827'];
const EXPEDITER = ['Eli Expediter', '7306'];
/** Over a whole visit. Chrome calls 0.1 good for a page; here nothing may be seen to move. */
const MOST_SHIFT = 0.002;
const HELD_BACK = 600;
let OUT;

const same = (shown, wanted, what) => check(shown === wanted, `${what}: ${shown}${shown === wanted ? '' : `, ${wanted} expected`}`);
const shot = async (page, name) => {
  await sleep(350);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
};
const settled = (page) => page.waitForFunction(() => document.querySelector('h1') && !document.querySelector('.loading, .brand-wait, .spinner, [data-earlier]'));

/** Notes every shift of the layout and every title from the first moment of a page on. */
const observe = () => {
  window.shifts = [];
  window.titles = [];
  // Every page the router turns, with the way it goes.
  window.turns = [];
  window.left = [];
  const start = document.startViewTransition?.bind(document);
  if (start) document.startViewTransition = (update) => {
    window.turns.push(document.documentElement.dataset.turn);
    // The browser has its picture of the page being left by now: how far down that one was.
    return start(() => {
      window.left.push(Math.round(scrollY));
      return update();
    });
  };
  new PerformanceObserver((list) => {
    // A shift right after a tap or a key is what the person asked for.
    for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shifts.push({ value: entry.value, what: entry.sources.map((s) => `${s.node?.className ?? s.node?.nodeName} ${Math.round(s.previousRect.y)} to ${Math.round(s.currentRect.y)}`).slice(0, 2).join(', ') });
  }).observe({ type: 'layout-shift', buffered: true });
  new MutationObserver(() => {
    const title = document.querySelector('.o-screen h1, .d-kitchen h1');
    const shown = [...(title?.childNodes ?? [])].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.data).join('');
    if (shown && window.titles.at(-1) !== shown) window.titles.push(shown);
  }).observe(document, { childList: true, subtree: true, characterData: true });
};
async function shifted(page, what) {
  const shifts = await page.evaluate(() => window.shifts.splice(0));
  const sum = shifts.reduce((all, one) => all + one.value, 0);
  return sum <= MOST_SHIFT ? null : `${what}: ${sum.toFixed(4)} (${shifts.map((s) => s.what).join('; ')})`;
}
const still = async (page, what) => same(await shifted(page, what), null, `layout shifts, ${what}`);

/** Holds back what the server answers. The live stream goes through: it is what stays open. */
async function slow(page, ms = HELD_BACK, only = '**/api/v1/**') {
  const hold = async (route) => {
    if (!route.request().url().includes('/events')) await sleep(ms);
    await route.continue().catch(() => {});
  };
  await page.route(only, hold);
  return () => page.unroute(only, hold);
}

/** The top of the first thing under the title, in the page. */
const firstTop = (page) => page.evaluate(() => {
  const body = document.querySelector('.o-body, .d-kitchen .tickets');
  const first = body && [...body.querySelectorAll(':scope > *, .sk-part > *')].find((el) => el.getBoundingClientRect().height > 2 && !el.matches('.loading-words, .loading, .sk-part'));
  return first ? Math.round(first.getBoundingClientRect().top + scrollY) : null;
});

/** Where the buttons of the tickets are, by name. */
const places = (page, prefix) => page.evaluate((prefix) => Object.fromEntries([...document.querySelectorAll(`[data-testid^="${prefix}"]`)].map((el) => {
  const r = el.getBoundingClientRect();
  return [el.dataset.testid, `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)}`];
})), prefix);
const moved = (before, after) => Object.keys(before).filter((name) => after[name] !== undefined && after[name] !== before[name]).map((name) => `${name} ${before[name]} to ${after[name]}`).join('; ') || 'none';

async function signIn(page) {
  await page.goto(`${OWNER}/today`);
  await id(page, 'signin-email').fill(HARBOR);
  await id(page, 'signin-password').fill(PASSWORD);
  await id(page, 'signin-submit').click();
  await id(page, 'today').waitFor();
}

async function server() {
  const { token } = await http('POST', `${API}/auth/signin`, { body: { email: HARBOR, password: PASSWORD } });
  const session = await http('GET', `${API}/session`, { token });
  const at = `${API}/locations/${session.businesses[0].locations[0].id}`;
  const get = (path) => http('GET', `${at}${path}`, { token });
  const command = (type, payload) => http('POST', `${at}/commands`, { token, body: { commandId: crypto.randomUUID(), type, payload } });
  const onBoard = async (ticket) => (await get('/board')).orders.find((o) => o.displayReference === ticket);
  return {
    get,
    onBoard,
    async send(ticket, table, items) {
      await http('POST', `${at}/dev/simpos/orders`, { token, body: { ticket, table, items } });
      for (let i = 0; i < 100 && !(await onBoard(ticket)); i++) await sleep(100);
    },
    async work(ticket, ...steps) {
      for (const step of steps) {
        const from = step === 'start' ? 'queued' : 'preparing';
        for (;;) {
          const order = await onBoard(ticket);
          const next = order?.portions.flatMap((portion) => portion.tasks.map((task) => ({ portion, task }))).find(({ task }) => task.state === from);
          if (!next) break;
          await command(`kitchen.${step}Task`, { taskId: next.task.id, expectedOrderVersion: order.version, expectedRunVersion: order.run.version, expectedAttemptVersion: next.portion.version });
        }
      }
    },
    async handOff(ticket) {
      const order = await onBoard(ticket);
      await command('kitchen.handoff', { runId: order.run.id, expectedOrderVersion: order.version, expectedRunVersion: order.run.version });
    },
    async pairing(label, mode) {
      const stations = Object.fromEntries((await get('/menu')).stations.map((s) => [s.label, s.id]));
      const receipt = await command('access.createEnrollment', mode === 'station' ? { label, mode, stationIds: [stations.Grill, stations.Assembly] } : { label, mode });
      return receipt.result.shownOnce.code;
    },
  };
}

async function kitchenScreen(browser, api, mode, [name, pin], shape = TABLET) {
  const page = await (await browser.newContext({ ...shape, locale: 'en-US' })).newPage();
  watch(page, mode);
  await page.addInitScript(observe);
  const code = await api.pairing(`States ${mode} ${shape.viewport.width}`, mode);
  await page.goto(WEB);
  await id(page, 'pairing-code').fill(code);
  await id(page, 'pair-submit').click();
  await id(page, `staff-${name}`).click();
  for (const digit of pin) await page.getByRole('button', { name: `Digit ${digit}` }).click();
  return page;
}
const BURGER = [{ catalogId: 'itm_burger', qty: '1', hold: 'NONE' }];
const TWO_BURGERS = [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE' }];
const FRIES = [{ catalogId: 'itm_fries', qty: '1', hold: 'NONE' }];

await run({ name: 'states', database: 'relay_test_webstates', folders: ['loading'] }, async (browser, out) => {
  OUT = out;
  const api = await server();
  for (const [number, items] of [['801', BURGER], ['802', FRIES], ['803', BURGER], ['804', TWO_BURGERS]]) await api.send(number, '1', items);
  const order = (await api.get('/orders')).orders[0];
  const ingredient = (await api.get('/inventory')).ingredients[0];
  const recipe = (await api.get('/recipes')).recipes[0];
  const NAMED = { [`/orders/${order.id}`]: `#${order.displayReference}`, [`/inventory/${ingredient.id}`]: ingredient.name, [`/recipes/${recipe.id}`]: recipe.name };
  const SCREENS = ['/today', '/today/completed', '/orders', '/today/report', '/today?day=2026-01-05', '/overview', '/kitchen', '/inventory', '/recipes', '/setup', '/setup/checklist', '/menu', '/setup/stations', '/menu?show=without-recipe', '/setup/opening-count', '/setup/more', '/setup/account', '/setup/support', '/setup/team', '/setup/email', '/setup/password', '/setup/recovery-code', '/setup/sign-ins', '/setup/delete-account', '/setup/pos', '/setup/restaurant', '/setup/problems', '/setup/audit', '/setup/export', '/setup/recovery', '/setup/simulated-pos', `/inventory/${ingredient.id}/details`, ...Object.keys(NAMED)];

  for (const [name, shape, colorScheme] of [['tablet', TABLET, 'light'], ['phone', PHONE, 'dark']]) {
    say(`== Every owner screen opened with slow answers, on a ${name}`);
    const page = await (await browser.newContext({ ...shape, colorScheme, locale: 'en-US' })).newPage();
    watch(page, name);
    await page.addInitScript(observe);
    await signIn(page);
    await still(page, `signing in on a ${name}`);
    await slow(page);
    const jumped = [];
    const misplaced = [];
    const misnamed = [];
    for (const address of SCREENS) {
      await page.goto(`${OWNER}${address}`);
      await page.locator('.o-screen, .d-kitchen').waitFor();
      const skeleton = page.locator('.o-body.loading, .board-loading');
      const before = (await skeleton.count()) ? await firstTop(page) : null;
      if (['/today', '/inventory', '/kitchen', `/orders/${order.id}`].includes(address)) await shot(page, `loading/${address.split('/')[1]}-${name}`);
      await settled(page);
      const after = await firstTop(page);
      // A long name can take a second line on a phone; the content is then lower by that line.
      if (before !== null && !(address in NAMED) && Math.abs(before - after) > 2) misplaced.push(`${address} ${before} to ${after}`);
      const moves = await shifted(page, address);
      if (moves && !(address in NAMED)) jumped.push(moves);
      const titles = await page.evaluate(() => window.titles);
      if (titles.length !== 1 || (NAMED[address] && titles[0] !== NAMED[address])) misnamed.push(`${address} ${titles.join(', then ')}`);
    }
    same(jumped.join(' | ') || 'none', 'none', `on a ${name}, screens that move while they load, of ${SCREENS.length}`);
    same(misplaced.join(' | ') || 'none', 'none', `on a ${name}, screens whose content is not where its placeholder was`);
    same(misnamed.join(' | ') || 'none', 'none', `on a ${name}, screens that first show another title than their own`);
    await page.context().close();
  }

  say('== From a row to its screen and back, with slow answers');
  // A low window, so that the few ingredients there are do not all fit in it.
  const page = await (await browser.newContext({ ...PHONE, viewport: { width: 390, height: 480 }, locale: 'en-US' })).newPage();
  watch(page, 'owner');
  await page.addInitScript(observe);
  await signIn(page);
  await page.goto(`${OWNER}/inventory`);
  await settled(page);
  same(await page.evaluate(() => getComputedStyle(document.querySelector('.o-main')).getPropertyValue('--none') || document.querySelectorAll('.loading').length), 0, 'placeholders left once a screen has loaded');
  const last = page.locator('[data-testid^="ingredient-"]').last();
  await last.scrollIntoViewIfNeeded();
  const at = await page.evaluate(() => scrollY);
  check(at > 0, `the list is scrolled down before a row is opened: ${at} pixels`);
  let answer = await slow(page, 1500);
  const name = (await last.locator('.o-row-title').innerText()).trim();
  await last.click();
  await page.locator('.o-screen h1', { hasText: name }).waitFor({ timeout: 1000 });
  check((await page.locator('.loading').count()) > 0, `“${name}” is the title before its screen has loaded`);
  check((await text(page, 'stock-on-hand')).startsWith('On hand ') && (await id(page, 'action-receive').isEnabled()), 'what the row said is there with it, and stock can be added');
  same(await page.locator('.loading').first().evaluate((el) => getComputedStyle(el).animationDelay), '0.18s', 'a placeholder waits before it shows, so a quick answer never flashes one');
  same(await page.locator('.o-main').getAttribute('data-step'), 'on', 'the step into a screen');
  same(await page.evaluate(() => window.turns.splice(0).join()), 'on', 'pages turned by one tap');
  await page.evaluate(() => window.shifts.splice(0));
  await settled(page);
  await still(page, 'when the rest of an ingredient arrives');
  await id(page, 'back').click();
  await page.locator(`[data-testid="ingredient-${name}"]`).waitFor({ timeout: 1000 });
  same(await page.locator('.loading').count(), 0, 'placeholders on the way back: the list is there at once');
  await eventually(() => page.evaluate(() => scrollY), at, 'the list is where it was left, pixels from the top');
  same(await page.locator('.o-main').getAttribute('data-step'), 'back', 'the step out of a screen');
  same(await page.evaluate(() => window.turns.splice(0).join()), 'back', 'pages turned by the way back');
  await page.evaluate(() => window.left.splice(0));
  await page.goForward();
  await page.locator('.o-screen h1', { hasText: name }).waitFor({ timeout: 1000 });
  same(await page.evaluate(() => window.turns.splice(0).join()), 'on', 'pages turned by going forward again');
  same(await page.evaluate(() => window.left.splice(0).join()), `${at}`, 'where the list is when it is left by going forward: it does not jump first');
  await page.goBack();
  await page.locator(`[data-testid="ingredient-${name}"]`).waitFor({ timeout: 1000 });
  same(await page.evaluate(() => window.left.splice(0).join()), '0', 'where the ingredient is when it is left by going back');
  await eventually(() => page.evaluate(() => Math.round(scrollY)), at, 'the list is where it was left again');
  await page.reload();
  await page.locator(`[data-testid="ingredient-${name}"]`).waitFor();
  await eventually(() => page.evaluate(() => Math.round(scrollY)), at, 'and it stays there when the browser loads the page again');
  for (const [list, row, there] of [['/recipes', `a[href$="/recipes/${recipe.id}"]`, 'Versions'], ['/orders', `a[href$="/orders/${order.id}"]`, 'Placed']]) {
    await page.goto(`${OWNER}${list}`);
    await settled(page);
    await page.locator(row).first().click();
    await page.locator('.o-screen h1', { hasText: NAMED[`${list}/${list === '/orders' ? order.id : recipe.id}`] }).waitFor({ timeout: 1000 });
    await page.getByText(there, { exact: true }).waitFor({ timeout: 1000 });
    check(true, `${list}: a row opens with its name and with what the list knew, before the answer`);
    await page.evaluate(() => window.shifts.splice(0));
    await settled(page);
    await still(page, `when the rest arrives, from ${list}`);
  }
  await page.goto(`${OWNER}/inventory`);
  await settled(page);
  await answer();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('[data-testid^="ingredient-"]').last().click();
  same(await page.locator('.o-screen').evaluate((el) => getComputedStyle(el).animationName), 'arrive', 'with reduced motion a screen only fades');
  same(await page.evaluate(() => window.turns.length), 0, 'and no page is turned');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  say('== “Saved” comes and goes without moving anything');
  for (const [name, shape] of [['phone', PHONE], ['small phone', { ...PHONE, viewport: { width: 320, height: 640 } }], ['tablet', TABLET]]) {
    const form = await (await browser.newContext({ ...shape, locale: 'en-US' })).newPage();
    watch(form, `saving on a ${name}`);
    await signIn(form);
    for (const [address, change, save, saved, undo] of [
      ['/setup/restaurant', () => id(form, 'target-more').click(), 'save-settings', 'settings-saved', async () => { await id(form, 'target-less').click(); await id(form, 'save-settings').click(); }],
      ['/setup/pin', async () => { await id(form, 'pin-field').fill('5190'); await id(form, 'pin-again').fill('5190'); }, 'pin-save', 'pin-saved', () => id(form, 'pin-field').fill('5')],
    ]) {
      await form.goto(`${OWNER}${address}`);
      await settled(form);
      const box = () => form.evaluate(() => [document.documentElement.scrollHeight, ...[...document.querySelectorAll('.o-body .o-card, .o-body input, .o-body button')].map((el) => { const r = el.getBoundingClientRect(); return `${Math.round(r.x)},${Math.round(r.y + scrollY)} ${Math.round(r.width)}x${Math.round(r.height)}`; })].join(' '));
      const idle = await box();
      await change();
      same(await box(), idle, `on a ${name}, ${address}, changed`);
      await id(form, save).click();
      await id(form, saved).waitFor();
      same(await box(), idle, `on a ${name}, ${address}, saved`);
      const gap = await form.evaluate(([save, saved]) => {
        const [a, b] = [save, saved].map((name) => document.querySelector(`[data-testid="${name}"]`).getBoundingClientRect());
        return Math.round(Math.max(b.left - a.right, b.top - a.bottom));
      }, [save, saved]);
      check(gap >= 8, `with space between the button and what it says: ${gap} pixels`);
      await shot(form, `saved${address.replaceAll('/', '-')}-${name.replace(' ', '-')}`);
      await undo();
    }
    await form.context().close();
  }

  say('== A long wait, a failure and a refresh that fails');
  await page.goto(`${OWNER}/today`);
  await settled(page);
  await page.route('**/today', (route) => (route.request().resourceType() === 'document' ? route.continue() : route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL","message":"Synthetic failure."}}' })));
  await page.evaluate(() => window.shifts.splice(0));
  await api.send('805', '5', BURGER);
  await id(page, 'load-error').waitFor();
  check((await id(page, 'today').locator('.o-row').count()) > 3, 'a refresh that fails leaves the numbers on screen and says they are old');
  check(/^Couldn’t refresh\. Last updated at \d{1,2}:\d\d [AP]M\./.test(await text(page, 'load-error')), `it says when they were right: ${await text(page, 'load-error')}`);
  await still(page, 'when a refresh fails');
  await shot(page, 'refresh-failed-phone');
  await measure(page, 'a refresh that failed, phone');
  await page.unroute('**/today');
  await id(page, 'load-error').waitFor({ state: 'detached', timeout: 20_000 });
  check(true, 'and once the server answers again, the notice goes by itself');
  await page.route('**/today', (route) => (route.request().resourceType() === 'document' ? route.continue() : route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL","message":"Synthetic failure."}}' })));
  await page.goto(`${OWNER}/today`);
  await id(page, 'load-error').waitFor();
  await shot(page, 'failed-phone');
  await measure(page, 'nothing could be loaded, phone');
  await page.unroute('**/today');
  answer = await slow(page, 1200, '**/today');
  const again = page.getByRole('button', { name: /Try again/ });
  await again.click();
  same(await again.getAttribute('aria-busy'), 'true', '“Try again” shows that it is trying');
  await page.locator('[data-testid="load-error"]').waitFor({ state: 'detached' });
  await answer();
  answer = await slow(page, 9500, '**/today');
  await page.goto(`${OWNER}/today`);
  await page.locator('.slow').waitFor({ timeout: 20_000 });
  await shot(page, 'long-wait-phone');
  await measure(page, 'a long wait, phone');
  await settled(page);
  await answer();

  say('== A person’s own list that cannot be read is not an empty one');
  for (const [address, from, there] of [['/setup/sign-ins', '**/auth/sessions', 'sign-in-current'], ['/setup/delete-account', '**/auth/account/deletion', 'delete-go']]) {
    await page.route(from, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL","message":"Synthetic failure."}}' }));
    await page.goto(`${OWNER}${address}`);
    await id(page, 'load-error').waitFor();
    same(await id(page, there).count(), 0, `${address}: what is shown or offered while nothing could be read`);
    await measure(page, `${address} that could not be read, phone`);
    await page.unroute(from);
    await page.getByRole('button', { name: /Try again/ }).click();
    await id(page, there).waitFor();
    check(true, `${address}: “Try again” brings it`);
  }

  say('== The kitchen: tickets come and go without moving what a cook is about to press');
  const line = await kitchenScreen(browser, api, 'station', GRILL);
  answer = await slow(line, 1200);
  await id(line, 'unlock').click();
  await line.locator('.board-loading').waitFor();
  await shot(line, 'loading/board-tablet');
  same(await id(line, 'board-title').evaluate((el) => el.lastChild.textContent), '', 'the name of the station before it is known');
  await id(line, 'ticket-801').waitFor();
  same(await text(line, 'board-title'), `Grill · ${GRILL[0]}`, 'the name of the station');
  await answer();
  await still(line, 'from the PIN to the tickets');
  const stirring = async (page, until) => {
    let on = true;
    const hand = (async () => {
      for (let x = 0; on; x++) {
        await page.mouse.move(600 + (x % 5), 790);
        await sleep(100);
      }
    })();
    await until();
    on = false;
    await hand;
  };
  let before = await places(line, 'start-');
  check(Object.keys(before).length >= 4, `${Object.keys(before).length} rows wait to be started`);
  await stirring(line, async () => {
    await api.send('806', '6', BURGER);
    await id(line, 'ticket-806').waitFor();
    same(moved(before, await places(line, 'start-')), 'none', 'buttons moved by a ticket arriving');
    await api.work('801', 'start', 'ready');
    await api.handOff('801');
    await id(line, 'ticket-801').waitFor({ state: 'detached' });
    await sleep(600);
    same(moved(before, await places(line, 'start-')), 'none', 'buttons moved by a ticket leaving, while a hand is moving');
    await still(line, 'while tickets come and go');
  });
  await line.waitForFunction(() => !document.querySelector('.ticket-gone'));
  check(true, 'once the hands are still, the gap closes');
  await sleep(300);

  say('== One tap, one message');
  let sent = 0;
  await line.route('**/commands', async (route) => {
    sent += 1;
    await sleep(1200);
    await route.continue().catch(() => {});
  });
  const start = id(line, 'start-803-1');
  const idle = await start.boundingBox();
  await start.evaluate((button) => {
    button.click();
    button.click();
  });
  await line.locator('[data-testid="start-803-1"][aria-busy="true"]').waitFor();
  await shot(line, 'sending-tablet');
  same(JSON.stringify(await start.boundingBox()), JSON.stringify(idle), 'the button while it is being sent');
  await id(line, 'ready-803-1').waitFor();
  await sleep(500);
  same(sent, 1, 'messages sent by two taps in one moment');
  const rows = [];
  await id(line, 'start-group-804-1').click();
  for (let i = 0; i < 40 && !(await id(line, 'ready-group-804-1').count()); i++) {
    rows.push(await id(line, 'ticket-804').locator('.row').count());
    await sleep(100);
  }
  same([...new Set(rows)].join(), '1', 'rows two burgers take up while both are being started');
  await line.unroute('**/commands');

  say('== The connection goes and comes back');
  const pass = await kitchenScreen(browser, api, 'expediter', EXPEDITER, PHONE);
  await id(pass, 'unlock').click();
  await id(pass, 'ticket-803').waitFor();
  await page.goto(`${OWNER}/today`);
  await settled(page);
  const screens = [[line, 'the line screen'], [pass, 'the pass on a phone'], [page, 'Today on a phone']];
  before = [];
  for (const [screen] of screens) {
    before.push(await places(screen, ''));
    await screen.evaluate(() => window.shifts.splice(0));
  }
  await stopService('api');
  for (const [screen, what] of screens) {
    await id(screen, 'connection-banner').waitFor({ timeout: 45_000 });
    check((await text(screen, 'connection-banner')).startsWith('Reconnecting'), `${what} says how old it is: ${await text(screen, 'connection-banner')}`);
    await shot(screen, `reconnecting-${what.replaceAll(' ', '-').toLowerCase()}`);
    await measure(screen, `reconnecting, ${what}`, { inView: true });
  }
  for (const [index, [screen, what]] of screens.entries()) {
    await still(screen, `on ${what} when the connection goes`);
    const now = await places(screen, '');
    same(moved(Object.fromEntries(Object.entries(before[index]).filter(([key]) => !/^(tab-|board-title|connection)/.test(key))), now), 'none', `what moved on ${what}`);
  }
  // The server looks at each open screen at every heartbeat, which finds one left alone sooner below.
  process.env.RELAY_HEARTBEAT_MS = '1000';
  await startService('api');
  for (const [screen, what] of screens) {
    await id(screen, 'connection-banner').waitFor({ state: 'detached', timeout: 45_000 });
    await still(screen, `on ${what} when the connection is back`);
  }

  say('== A step that can be undone, and then no longer');
  const box = async (screen, name) => JSON.stringify(await id(screen, name).boundingBox());
  await line.evaluate(() => window.scrollTo(0, 0));
  await id(line, 'ready-803-1').click();
  await id(line, 'undo-ready-803-1').waitFor();
  await sleep(500);
  const word = await box(line, 'done-803-1');
  const card = await box(line, 'ticket-803');
  await shot(line, 'undo-ready-offered');
  await id(line, 'recall-803-1').waitFor({ timeout: 40_000 });
  await shot(line, 'undo-ready-over');
  same(await box(line, 'done-803-1'), word, 'the word Ready when “Undo Ready” takes the place of Undo');
  same(await box(line, 'ticket-803'), card, 'its ticket');
  await still(line, 'when Undo goes');

  say('== A screen that is left alone, and somebody back at it');
  before = await places(line, '');
  await leaveAlone(GRILL[0]);
  await id(line, 'pin-notice').waitFor();
  await shot(line, 'left-alone');
  await still(line, 'when nobody has touched the screen for a while');
  same(moved(Object.fromEntries(Object.entries(before).filter(([key]) => !/^(board-title|pin-notice)/.test(key))), await places(line, '')), 'none', 'what moved on the line screen');
  answer = await slow(line, 800);
  await id(line, 'recall-803-1').click();
  await id(line, `staff-${GRILL[0]}`).click();
  for (const digit of GRILL[1]) await line.getByRole('button', { name: `Digit ${digit}` }).click();
  await id(line, 'unlock').click();
  same(await id(line, 'unlock').getAttribute('aria-busy'), 'true', 'Unlock shows that it is being sent');
  await shot(line, 'pin-being-checked');
  await id(line, 'pin-sheet').waitFor({ state: 'detached' });
  await id(line, 'ready-803-1').waitFor();
  await answer();
  same(moved(Object.fromEntries(Object.entries(before).filter(([key]) => /^(ready|start|each)-/.test(key))), await places(line, '')), 'none', 'what moved by the time the tapped step was done');
  await still(line, 'from the PIN to the step that was tapped');

  say('== Locking with a slow server');
  answer = await slow(line, 800);
  await id(line, 'lock-device').click();
  same(await id(line, 'lock-device').getAttribute('aria-busy'), 'true', 'Lock shows that it is being sent');
  await id(line, `staff-${GRILL[0]}`).waitFor();
  same(await id(line, 'not-kitchen').count(), 0, 'wrong screens shown on the way');
  await answer();

  say('== Opening the practice kitchen says what is going on');
  for (const [name, shape, colorScheme] of [['tablet', TABLET, 'dark'], ['phone', PHONE, 'light']]) {
    const owner = await (await browser.newContext({ ...shape, colorScheme, locale: 'en-US' })).newPage();
    watch(owner, `demo ${name}`);
    await signIn(owner);
    await owner.goto(`${OWNER}/setup/more`);
    await settled(owner);
    const done = await slow(owner, 1500, '**/demo-restaurant');
    await id(owner, 'open-demo').click();
    await id(owner, 'waiting-room').waitFor();
    await shot(owner, `demo-opening-${name}`);
    await measure(owner, `opening the practice kitchen, ${name}, ${colorScheme}`);
    same((await calledPretend(owner)).join(', ') || 'none', 'none', 'words for something pretended while it is opened');
    await id(owner, 'waiting-room').waitFor({ state: 'detached', timeout: 40_000 });
    await id(owner, 'today').waitFor();
    await settled(owner);
    check((await text(owner, 'today')).includes('Send an order to the kitchen'), `on a ${name} it opens on Today`);
    await done();
    await owner.context().close();
  }
});
