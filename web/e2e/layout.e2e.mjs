#!/usr/bin/env node
// Whether every screen fits (relay_test_weblayout): each one at every size and shape, with the
// browser's text at 100% and at 200%, with ordinary names and with very long ones, and the kitchen
// in English and in Spanish, half of it in dark. The owner's side in Spanish is in spanish.e2e.mjs. No text cut off or shortened, nothing on top of something else,
// nothing left behind a bar, nothing wider than the screen.
//
//   npm run build:development && npm run e2e:layout
//
// The long names are put into the server's answers on their way to the page: the screens are what
// is looked at here, and what they do is checked in the other runs.
import { join } from 'node:path';
import { misfits } from './fit.mjs';
import { API, check, http, OWNER, run, say, sleep, WEB, watch } from './lib.mjs';

const HARBOR = { email: 'owner@harbor.example.test', password: 'relay-demo-2026' };

/** A tablet both ways, a phone both ways, and the narrowest screen there is, which is also a computer at 400%. */
export const SHAPES = { tablet: [1180, 820], 'tablet upright': [820, 1180], phone: [390, 844], 'phone sideways': [844, 390], 'small phone': [320, 568] };

// MARK: Long names and large numbers

const LONG = [
  'Rindfleischetikettierungsüberwachungsaufgabe mit Röstzwiebeln',
  'Hamburguesa extraordinaria de ternera madurada con cebolla caramelizada',
  'Donaudampfschifffahrtsgesellschaftskapitänsfrühstück',
  'Pechuga de pollo a la plancha con guarnición de verduras de temporada',
];
const NAMES = new Set(['name', 'itemName', 'ingredient', 'displayName', 'label', 'stationLabel', 'title', 'recipeName', 'modifierName', 'actor', 'by', 'createdBy', 'enrolledBy', 'unlockedBy', 'publishedBy', 'finalizedBy', 'startedBy', 'readyBy', 'device', 'category', 'pickupRef', 'summary', 'note', 'externalLocationName', 'businessName', 'locationName', 'fromUnit', 'deviceLabel']);
const AMOUNTS = new Set(['onHand', 'reserved', 'available', 'onHandAfter', 'usedToday', 'wastedToday', 'consumed', 'received', 'lowStockThreshold', 'expectedAtCutoff', 'observedQuantity']);
const pick = (text) => LONG[[...text].reduce((sum, c) => sum + c.charCodeAt(0), 0) % LONG.length];

function stretched(value, key = '') {
  if (Array.isArray(value)) return value.map((v) => stretched(v, key));
  if (value && typeof value === 'object') {
    // What this build calls itself, the setup steps and the names of roles are Relay's own words.
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, ['environment', 'provider', 'parts', 'steps', 'roles', 'capabilities', 'result'].includes(k) ? v : k === 'numbers' ? { ...v, ordersCompleted: 12840, averageTicketSeconds: 45296 } : stretched(v, k)]));
  }
  if (typeof value !== 'string' || !value) return value;
  if (NAMES.has(key)) return `${pick(value)} ${value}`;
  if (AMOUNTS.has(key)) return /^-?0*(\.0*)?$/.test(value) ? value : '123456.125';
  if (key === 'email') return `very.long.address.for.a.kitchen.${value}`;
  if (key === 'tableRef') return 'Terrasse Nord 12';
  return value;
}

const stretch = (page) =>
  page.route(
    (url) => url.pathname.startsWith('/api/v1/') && !url.pathname.includes('/stream'),
    async (route) => {
      if (route.request().method() !== 'GET' || route.request().headers().accept?.includes('event-stream')) return route.fallback();
      try {
        const response = await route.fetch();
        if (!(response.headers()['content-type'] ?? '').includes('json')) return await route.fulfill({ response });
        await route.fulfill({ response, json: stretched(await response.json()) });
      } catch {
        // The page moved on before the answer was here.
        await route.abort().catch(() => {});
      }
    },
  );

// MARK: A kitchen in the middle of its day

async function prepare() {
  const { token } = await http('POST', `${API}/auth/signin`, { body: HARBOR });
  const session = await http('GET', `${API}/session`, { token });
  const at = `${API}/locations/${session.businesses[0].locations[0].id}`;
  const get = (path) => http('GET', `${at}${path}`, { token });
  const command = async (type, payload) => (await http('POST', `${at}/commands`, { token, body: { commandId: crypto.randomUUID(), type, payload } })).result;
  const onBoard = async (ticket) => (await get('/board')).orders.find((o) => o.displayReference === ticket);
  const send = async (ticket, table, items) => {
    const { order } = await http('POST', `${at}/dev/simpos/orders`, { token, body: { ticket, table, items: items.map((i) => ({ hold: 'NONE', ...i })) } });
    for (let i = 0; i < 100 && !(await onBoard(ticket)); i++) await sleep(150);
    return order;
  };
  const work = async (ticket, step, wanted = () => true) => {
    for (;;) {
      const order = await onBoard(ticket);
      const next = order?.portions.flatMap((portion) => portion.tasks.map((task) => ({ portion, task }))).find(({ portion, task }) => task.state === (step === 'start' ? 'queued' : 'preparing') && wanted(portion));
      if (!next) return;
      await command(`kitchen.${step}Task`, { taskId: next.task.id, expectedOrderVersion: order.version, expectedRunVersion: order.run.version, expectedAttemptVersion: next.portion.version });
    }
  };
  const remake = async (ticket) => {
    const order = await onBoard(ticket);
    const portion = order.portions.find((p) => p.state !== 'queued');
    await command('kitchen.remake', { attemptId: portion.attemptId, reason: 'Dropped', disposition: 'waste', expectedOrderVersion: order.version, expectedRunVersion: order.run.version, expectedAttemptVersion: portion.version });
  };
  const handoff = async (ticket) => {
    const order = await onBoard(ticket);
    await command('kitchen.handoff', { runId: order.run.id, expectedOrderVersion: order.version, expectedRunVersion: order.run.version });
  };

  // Every kind of ticket at once: handed off with a remake behind it, waiting for a decision, half
  // made, ready to go, held, and one with an item no station prepares.
  await send('8201', '4', [{ catalogId: 'itm_burger', qty: '2', mods: [{ id: 'mod_well_done' }], note: 'No onions' }, { catalogId: 'itm_fries', qty: '1' }]);
  await work('8201', 'start');
  await remake('8201');
  await work('8201', 'start');
  await work('8201', 'ready');
  await handoff('8201');
  const undecided = await send('8202', '9', [{ catalogId: 'itm_burger', qty: '2' }]);
  await work('8202', 'start');
  await http('POST', `${at}/dev/simpos/orders/${undecided.id}/actions`, { token, body: { action: 'set_mods', uid: undecided.items[0].uid, mods: [{ id: 'mod_no_bun' }, { id: 'mod_well_done' }] } });
  await send('8203', '12', [{ catalogId: 'itm_burger', qty: '3', mods: [{ id: 'mod_gluten_free' }], note: 'Sauce on the side, please' }, { catalogId: 'itm_fries', qty: '2' }, { catalogId: 'itm_salad', qty: '1' }, { catalogId: 'itm_brisket', qty: '0.25' }]);
  await work('8203', 'start', (portion) => portion.portionNo === 1);
  await send('8204', '7', [{ catalogId: 'itm_soda', qty: '1' }, { catalogId: 'itm_burger', qty: '1', hold: 'HOLD' }]);
  await work('8204', 'start');
  await work('8204', 'ready');
  await send('8205', '2', [{ catalogId: 'itm_special', qty: '1' }, { catalogId: 'itm_burger', qty: '1' }]);

  const stock = Object.fromEntries((await get('/inventory')).ingredients.map((i) => [i.name, i]));
  await command('inventory.setConversion', { ingredientId: stock['Burger buns'].id, fromUnit: 'case', basePerUnit: '48' });
  await command('inventory.updateIngredient', { ingredientId: stock['Ground beef'].id, lowStockThreshold: '50' });
  const { countId } = await command('inventory.openCount', { ingredientId: stock.Potatoes.id });
  await command('inventory.recordCount', { countId, observedQuantity: '11', unit: 'kg', timing: 'ambiguous' });
  await command('access.invite', { displayName: 'Nadia New', email: 'nadia@example.test', role: 'expediter', permissions: ['expedite.view'] }).catch(() => command('access.invite', { displayName: 'Nadia New', email: 'nadia@example.test', role: 'support', reason: 'Looking at a printer', accessHours: 24 }));
  const stations = (await get('/menu')).stations;
  const screen = async (label, mode) => (await command('access.createEnrollment', { label, mode, ...(mode === 'station' ? { stationIds: stations.map((s) => s.id) } : {}) })).shownOnce.code;

  // A second owner with nothing yet, and a third in the demo.
  const person = async (name, email) => {
    const it = { email, password: 'synthetic-layout-owner' };
    const { token } = await http('POST', `${API}/auth/signup`, { body: { ...it, displayName: name } });
    return { ...it, token };
  };
  const fresh = await person('Nora New', 'nora.layout@example.test');
  await http('POST', `${API}/businesses`, { token: fresh.token, body: { businessName: 'Synthetic Bistro', locationName: 'Main', timezone: 'America/Chicago' } });
  const homeless = await person('Dana Demo', 'dana.layout@example.test');
  const orders = Object.fromEntries((await get('/orders')).orders.map((o) => [o.displayReference, o.id]));
  const recipes = (await get('/recipes')).recipes;
  const attempt = (await get(`/orders/${orders['8201']}`)).runs[0].attempts[0].id;
  return { screen, fresh, homeless, orders, beef: stock['Ground beef'].id, buns: stock['Burger buns'].id, potatoes: stock.Potatoes.id, recipe: recipes.find((r) => r.name === 'Burger').id, attempt };
}

// MARK: Going round

const settled = (page) => page.waitForFunction(() => document.querySelector('h1') && !document.querySelector('.o-loading, .spinner, .access-wait'));
const first = (page, prefix) => page.locator(`[data-testid^="${prefix}"]`).first();
const sheet = (page) => page.locator('dialog[open]').last();

/** Every owner screen, then every sheet: what to press to open it. */
const ownerScreens = (now) => [
  ...['/today', '/today/completed', '/today/times', '/today/late', '/today/old', '/today/remakes', '/today/report', '/today?day=2026-01-05', '/orders', '/overview', '/kitchen'].map((path) => [path]),
  [`/orders/${now.orders['8201']}`],
  [`/orders/${now.orders['8202']}`],
  [`/orders/${now.orders['8201']}/portions/${now.attempt}`],
  ['/inventory'],
  [`/inventory/${now.beef}`],
  [`/inventory/${now.beef}/details`],
  [`/inventory/${now.potatoes}`],
  [`/inventory/${now.buns}/details`],
  ['/recipes'],
  ['/menu'],
  ['/menu?show=without-recipe'],
  [`/recipes/${now.recipe}`],
  ...['', '/checklist', '/stations', '/opening-count', '/test-ticket', '/more', '/support', '/account', '/team', '/pin', '/email', '/password', '/recovery-code', '/sign-ins', '/delete-account', '/pos', '/restaurant', '/problems', '/audit', '/export', '/recovery', '/simulated-pos', '/nothing-here'].map((path) => [`/setup${path}`]),
];
const ownerSheets = (now) => [
  ['/inventory', (page) => page.getByTestId('add-ingredient').click()],
  [`/inventory/${now.buns}`, (page) => page.getByTestId('action-receive').click()],
  [`/inventory/${now.beef}`, (page) => page.getByTestId('action-spoilage').click()],
  [`/recipes/${now.recipe}`, (page) => page.getByTestId('edit-recipe').click()],
  ['/recipes', async (page) => {
    await page.getByTestId('add-recipe').click();
    await page.getByTestId('component-new').click();
  }],
  ['/menu', (page) => page.locator('button[data-testid^="menu-"]').first().click()],
  ['/menu', async (page) => {
    await page.locator('button[data-testid^="menu-"]').first().click();
    await page.getByTestId('menu-write-recipe').click();
  }],
  ['/menu', (page) => first(page, 'category-').click()],
  ['/setup/stations', (page) => first(page, 'station-remove-').click()],
  ['/setup/stations', (page) => first(page, 'station-move-').click()],
  ['/setup/restaurant', (page) => page.getByTestId('add-location').click()],
  ['/setup/problems', (page) => page.getByTestId('fix-problem').first().click()],
  ['/today', (page) => page.getByTestId('fix-UNROUTED_ITEM').click()],
  ['/setup/team', async (page) => {
    await page.getByTestId('invite-person').click();
    await page.getByTestId('invite-choices').click();
    await page.getByTestId('invite-stations').click();
  }],
  ['/setup/support', (page) => page.getByTestId('give-support').click()],
  ['/setup/team', (page) => page.locator('button[data-testid^="member-"]').first().click()],
  ['/setup/team', async (page) => {
    await page.getByTestId('pair-device').click();
    await page.getByTestId('screen-several').click();
  }],
  ['/setup/restaurant', (page) => page.getByTestId('zone').click()],
  ['/setup/problems', (page) => page.getByTestId('resolve-exception').first().click()],
  ['/setup/pos', (page) => page.getByTestId('disconnect-pos').click()],
  ['/setup/simulated-pos', (page) => page.getByTestId('simpos-new-ticket').click()],
  ['/setup/simulated-pos', (page) => first(page, 'simpos-order-').click()],
  ['/setup/account', (page) => page.getByTestId('sign-out').click()],
  [`/orders/${now.orders['8202']}`, (page) => first(page, 'order-decision-').click()],
];

/** `language` is the owner's: a paired screen says its own. `look` is called with every screen at every size. */
export function rounds(browsers, now, out, { only = () => true, misfit, shots = false, shapes = SHAPES, language = 'en-US', look = async () => {} }) {
  let looked = 0;
  const oneShape = async (page, name, shape) => {
    for (const what of await misfits(page)) misfit(`${name}, ${shape}`, what);
    if (shots) await page.screenshot({ path: join(out, `${`${name}-${shape}`.replace(/[^\w%]+/g, '-')}.png`) });
    await look(page, `${name}, ${shape}`);
    looked += 1;
  };
  /** One screen as it is open now, at every size. */
  const everyShape = async (page, name) => {
    for (const [shape, [width, height]] of Object.entries(shapes)) {
      // 320 wide is a phone at 200% already, or a computer at 400%: nobody has both.
      if (shape === 'small phone' && name.includes('200%')) continue;
      await page.setViewportSize({ width, height });
      await oneShape(page, name, shape);
    }
  };
  const open = async (size, who, { long = false, locale = language } = {}) => {
    const page = await (await browsers[size].newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true, locale, reducedMotion: 'reduce', colorScheme: long ? 'dark' : 'light' })).newPage();
    watch(page, who);
    if (long) await stretch(page);
    return page;
  };
  const signIn = async (page, person) => {
    await page.goto(`${OWNER}/setup`);
    await page.getByTestId('signin-email').fill(person.email);
    await page.getByTestId('signin-password').fill(person.password);
    await page.getByTestId('signin-submit').click();
  };
  const visit = async (page, kind, list) => {
    for (const [path, press] of list) {
      const name = `${path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'one')}${press ? ', sheet' : ''}, ${kind}`;
      if (!only(name)) continue;
      await page.setViewportSize({ width: 1180, height: 820 });
      await page.goto(`${OWNER}${path}`);
      await settled(page);
      if (path === '/kitchen') await first(page, 'ticket-').waitFor();
      if (press) {
        await press(page);
        await sheet(page).waitFor();
        await page.waitForFunction(() => !document.querySelector('dialog[open] .spinner'));
      }
      await everyShape(page, name);
      if (path === '/today/times' && kind.includes('200%')) {
        await page.setViewportSize({ width: SHAPES.phone[0], height: SHAPES.phone[1] });
        const status = await page.evaluate(() => [...document.querySelectorAll('.o-row:has(.d-pair)')].map((row) => {
          const [ticket, pair] = [row.querySelector('.o-row-title'), row.querySelector('.d-pair')].map((el) => el.getBoundingClientRect());
          return pair.top >= ticket.bottom - 1;
        }));
        check(status.length > 0 && status.every(Boolean), `${name}, phone: how each of ${status.length} tickets ended is on a line below it`);
      }
    }
  };

  return {
    looked: () => looked,
    async owner(size, long) {
      const kind = `${size}${long ? ', long names' : ''}`;
      const page = await open(size, `owner ${kind}`, { long });
      await signIn(page, HARBOR);
      await page.getByTestId('setup').waitFor();
      await visit(page, kind, ownerScreens(now));
      await visit(page, kind, ownerSheets(now));
      await page.context().close();
    },
    /** The same screens as a manager has them, who may do less. */
    async manager(size) {
      const page = await open(size, `manager ${size}`);
      await signIn(page, { ...HARBOR, email: 'manager@harbor.example.test' });
      await page.getByTestId('setup').waitFor();
      await visit(page, `${size}, manager`, ownerScreens(now));
      await page.context().close();
    },
    /** Nothing on any list yet, and what comes before a restaurant. */
    async beginnings(size) {
      const page = await open(size, `a new owner ${size}`);
      for (const [path, name] of [['/', 'sign in'], ['/sign-up', 'sign up'], ['/invitation', 'invitation'], ['/code', 'any code'], ['/password-code', 'password code'], ['/recovery-code', 'recovery code'], ['/forgot-password', 'ways back in'], ['/email-code', 'emailed code'], ['/new-password', 'new password']]) {
        if (!only(name)) continue;
        await page.goto(`${OWNER}${path}`);
        await page.locator('.o-access h2').first().waitFor();
        await everyShape(page, `${name}, ${size}`);
      }
      // The step with the code itself, with the same address both times so that it is asked for once.
      for (const [path, field, send] of [['/email-code', 'email-code-address', 'email-code-send'], ['/new-password', 'new-password-address', 'new-password-ask']]) {
        if (!only('code step')) continue;
        await page.goto(`${OWNER}${path}`);
        await page.getByTestId(field).fill(`nobody.with.a.rather.long.address.${size.replaceAll(' ', '-')}@example.test`);
        await page.getByTestId(send).click();
        await page.getByTestId('code').waitFor();
        await everyShape(page, `code step ${path}, ${size}`);
      }
      await signIn(page, now.fresh);
      await page.getByTestId('setup').waitFor();
      await visit(page, `${size}, nothing yet`, ['/today', '/orders', '/overview', '/inventory', '/recipes', '/setup/checklist', '/menu', '/setup/stations', '/setup/more', '/setup/support', '/setup/team', '/setup/pos', '/setup/problems'].map((path) => [path]));
      await page.context().close();
    },
    async demo(size) {
      const page = await open(size, `demo ${size}`);
      await signIn(page, now.homeless);
      await page.getByTestId('setup').or(page.getByTestId('open-demo')).first().waitFor();
      if ((await page.getByTestId('setup').count()) === 0) {
        await everyShape(page, `the offer, ${size}`);
        await page.getByTestId('open-demo').click();
        // It opens on the address that was asked for, which was Setup.
        await page.getByTestId('setup').waitFor({ timeout: 40_000 });
      }
      await visit(page, `${size}, demo`, [['/today'], ['/kitchen'], ['/setup'], ['/setup/more']]);
      await page.context().close();
    },
    /** A paired screen: who is working, the PIN, the tickets, a row opened, and what can be reported. */
    async kitchen(size, mode, locale, long) {
      const kind = `${mode === 'station' ? 'line' : 'pass'}, ${locale.slice(0, 2)}, ${size}${long ? ', long names' : ''}`;
      if (!only(`kitchen ${kind}`)) return;
      const code = await now.screen(`Layout ${kind}`.slice(0, 60), mode);
      const page = await open(size, `kitchen ${kind}`, { locale, long });
      await page.goto(WEB);
      await page.getByTestId('pairing-code').waitFor();
      await everyShape(page, `pairing, ${kind}`);
      await page.getByTestId('pairing-code').fill(code);
      await page.getByTestId('pair-submit').click();
      await first(page, 'staff-').waitFor();
      await everyShape(page, `who is working, ${kind}`);
      // The owner may do everything on either kind of screen, and is last in the alphabet; a long
      // name would hide who is who.
      await page.locator('[data-testid^="staff-"]').last().click();
      await everyShape(page, `PIN, ${kind}`);
      for (const digit of '9051') await page.getByRole('button', { name: new RegExp(`(Digit|Dígito) ${digit}$`) }).click();
      await page.getByTestId('unlock').click();
      await first(page, 'ticket-').waitFor();
      await everyShape(page, `tickets, ${kind}`);
      for (const row of await page.locator('[data-testid^="each-"]').all()) await row.click();
      if (mode === 'expediter') await page.getByTestId('handed-off-toggle').click();
      await everyShape(page, `tickets opened, ${kind}`);
      if (size === 'text 200%') {
        await page.setViewportSize({ width: SHAPES.phone[0], height: SHAPES.phone[1] });
        const squeezed = await page.evaluate(() => [...document.querySelectorAll('.ticket .row')].flatMap((row) => {
          const name = row.querySelector('.prep-name')?.getBoundingClientRect();
          return [...row.querySelectorAll('.badge')].filter((badge) => {
            const words = document.createRange();
            words.selectNode([...badge.childNodes].findLast((node) => node.nodeType === Node.TEXT_NODE));
            const height = words.getBoundingClientRect().height;
            const letters = parseFloat(getComputedStyle(badge).fontSize);
            // One line is less than twice as high as its letters.
            return name && badge.getBoundingClientRect().top < name.bottom - 1 && height > letters * 2;
          }).map((badge) => badge.textContent);
        }));
        check(squeezed.length === 0, `${kind}, phone: a status stands whole beside a short name, or on a line of its own${squeezed.length ? `, but not ${squeezed.join(', ')}` : ''}`);
      }
      if (mode === 'station') {
        const below = await page.evaluate(() => [...document.querySelectorAll('.ticket .row-cook')].flatMap((row) => {
          const button = row.querySelector('.step .button')?.getBoundingClientRect();
          if (!button) return [];
          const above = [...row.querySelectorAll('.dish, .dish-details')].map((el) => el.getBoundingClientRect().bottom);
          return [button.top >= Math.max(...above) - 5 && button.width >= row.clientWidth - 1];
        }));
        check(below.length > 0 && below.every(Boolean), `${kind}: Start and Ready stand under the dish and all its words, as wide as the ticket (${below.length})`);
      }
      if (long) {
        const [station, who] = await Promise.all(['.bar-station', '.bar-who'].map((part) => page.locator(part).evaluate((el) => ({ top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, weight: Number(getComputedStyle(el).fontWeight) }))));
        check(station.bottom <= who.top + 2 && station.weight > who.weight, `${kind}: the station stands on a line of its own above a long name`);
      }
      const sheets = mode === 'station' ? ['mistake-82'] : ['remake-82', 'decision-replace', 'replacement-82'];
      for (const which of sheets) {
        await first(page, which).click();
        await sheet(page).waitFor();
        await everyShape(page, `${which.replace(/-82$/, '')} sheet, ${kind}`);
        await page.keyboard.press('Escape');
        await sheet(page).waitFor({ state: 'detached' });
      }

      // What lasts for seconds, or comes after a quarter of an hour, is written into the board on its
      // way: all steps can be undone, one order is late, and the untouched tickets come a little later.
      let come = false;
      let alone = false;
      await page.route((url) => url.pathname.endsWith('/board'), async (route) => {
        try {
          const response = await route.fetch();
          const board = await response.json();
          const soon = alone ? null : new Date(Date.now() + 600_000).toISOString();
          for (const order of board.orders) {
            if (order.readiness === 'handed_off') order.run.undoHandoffUntil = soon;
            for (const task of order.portions.flatMap((portion) => portion.tasks)) {
              if (task.mine && task.state === 'preparing') task.undoStartUntil = soon;
              if (task.mine && task.state === 'ready') task.undoReadyUntil = soon;
            }
            if (order.displayReference === '8202') order.firstReleasedAt = new Date(Date.now() - 1_500_000).toISOString();
          }
          if (!come) board.orders = board.orders.filter((order) => order.portions.some((portion) => portion.tasks.some((task) => task.state !== 'queued')));
          board.pinRequired = alone;
          await route.fulfill({ response, json: long ? stretched(board) : board });
        } catch {
          await route.abort().catch(() => {});
        }
      });
      const readAgain = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.reload();
      await first(page, 'ticket-').waitFor();
      come = true;
      await readAgain();
      await page.locator('.new-mark').first().waitFor();
      await first(page, 'undo-').waitFor();
      await everyShape(page, `new tickets and steps to undo, ${kind}`);
      check((await page.locator('.new-mark').count()) > 0, `${kind}: a new ticket was there while it was measured`);
      alone = true;
      await readAgain();
      await page.getByTestId('pin-notice').waitFor();
      // Tickets handed off have left for the others by now.
      await page.waitForFunction(() => !document.querySelector('.ticket-gone, [data-testid^="undo-"]'));
      await everyShape(page, `left alone, ${kind}`);
      if (mode === 'station') await first(page, 'start-').click();
      else {
        await page.getByTestId('each-8202-1').click();
        await first(page, 'remake-8202').click();
        await page.getByTestId('mistake-choice-dropped').click();
      }
      await page.getByTestId('pin-sheet').waitFor();
      await first(page, 'staff-').waitFor();
      await everyShape(page, `who is working, over the board, ${kind}`);
      await page.locator('[data-testid^="staff-"]').last().click();
      await everyShape(page, `PIN, over the board, ${kind}`);
      await page.context().close();
    },
    /** What is there for a moment only: the shape of a screen that loads, a long wait, a failure, a
        refresh that failed, a connection that is down, a message, and a sheet on its way out. */
    async moments(size) {
      if (!only(`moments ${size}`)) return;
      const page = await open(size, `moments ${size}`);
      await signIn(page, HARBOR);
      await page.getByTestId('setup').waitFor();
      const ofPlace = (url) => /\/api\/v1\/locations\/[^/]+\/(?!events)/.test(url.pathname);
      for (const path of ['/today', '/orders', '/overview', `/orders/${now.orders['8201']}`, '/inventory', `/inventory/${now.beef}`, `/inventory/${now.beef}/details`, '/recipes', `/recipes/${now.recipe}`, '/menu', '/setup/team', '/setup/pos', '/setup/audit']) {
        const name = path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'one');
        const letGo = await holdBack(page, ofPlace);
        await page.setViewportSize({ width: 1180, height: 820 });
        await page.goto(`${OWNER}${path}`);
        await page.locator('.o-loading').first().waitFor();
        await sleep(250);
        await everyShape(page, `${name} while it loads, ${size}`);
        if (['/today', '/inventory'].includes(path)) {
          await page.locator('.o-loading .slow').waitFor({ timeout: 20_000 });
          await everyShape(page, `${name} after a long wait, ${size}`);
        }
        await letGo();
      }

      const refuse = (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":{"code":"INTERNAL","message":"Synthetic failure."}}' }) : route.fallback());
      await page.goto(`${OWNER}/inventory`);
      await settled(page);
      await page.route(ofPlace, refuse);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await page.getByTestId('load-error').waitFor();
      await everyShape(page, `a refresh that failed, ${size}`);
      await page.goto(`${OWNER}/inventory`);
      await page.getByTestId('load-error').waitFor();
      await everyShape(page, `nothing could be loaded, ${size}`);
      await page.unroute(ofPlace, refuse);

      // A message goes by itself, so each shape gets its own.
      for (const down of [false, true]) {
        const cut = (route) => route.abort();
        if (down) await page.route((url) => url.pathname.endsWith('/events'), cut);
        await page.goto(`${OWNER}/setup/pos`);
        await settled(page);
        if (down) await page.locator('.o-notices > *').first().waitFor({ timeout: 45_000 });
        for (const [shape, view] of Object.entries(shapes)) {
          if (shape === 'small phone' && size.includes('200%')) continue;
          await page.locator('.toast').waitFor({ state: 'detached' });
          await page.setViewportSize({ width: view[0], height: view[1] });
          await page.getByTestId('import-menu').click();
          await page.locator('.toast').waitFor();
          await oneShape(page, `a message${down ? ' while the connection is down' : ''}, ${size}`, shape);
          check(await page.locator('.toast').isVisible(), `${size}, ${shape}: the message${down ? ' beside the notice' : ''} was there while it was measured`);
        }
      }

      // The picture of a sheet that leaves is held at its first moment: every part where it was.
      await page.goto(`${OWNER}/inventory/${now.buns}`);
      await settled(page);
      await page.evaluate(() => {
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (...args) {
          const run = animate.apply(this, args);
          if (this.matches('.sheet-leaving')) run.pause();
          return run;
        };
      });
      for (const [shape, view] of Object.entries(shapes)) {
        if (shape === 'small phone' && size.includes('200%')) continue;
        await page.setViewportSize({ width: view[0], height: view[1] });
        await page.getByTestId('action-receive').click();
        await sheet(page).waitFor();
        await sleep(400);
        const inside = (of) => page.evaluate((of) => [...[...document.querySelectorAll(of)].pop().querySelectorAll('*')].map((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return [x, y, width, height];
        }), of);
        const before = await inside('dialog[open]');
        await page.keyboard.press('Escape');
        await sheet(page).waitFor({ state: 'detached' });
        const after = await inside('.sheet-leaving');
        const most = before.length === after.length ? Math.max(...before.flatMap((place, i) => place.map((at, k) => Math.abs(at - after[i][k])))) : Number.POSITIVE_INFINITY;
        if (most >= 1) misfit(`a sheet on its way out, ${size}, ${shape}`, `a part of it is ${most.toFixed(1)} from where it was`);
        looked += 1;
        await page.evaluate(() => document.querySelectorAll('.sheet-leaving').forEach((el) => el.remove()));
      }
      await page.context().close();
    },
    /** The same for a paired screen: the board on its way, a long wait, the connection down. */
    async kitchenMoments(size, mode, locale) {
      const kind = `${mode === 'station' ? 'line' : 'pass'}, ${locale.slice(0, 2)}, ${size}`;
      if (!only(`kitchen moments ${kind}`)) return;
      const code = await now.screen(`Moments ${kind}`.slice(0, 60), mode);
      const page = await open(size, `kitchen moments ${kind}`, { locale });
      await page.route((url) => url.pathname.endsWith('/events'), (route) => route.abort());
      await page.goto(WEB);
      await page.getByTestId('pairing-code').fill(code);
      await page.getByTestId('pair-submit').click();
      await first(page, 'staff-').waitFor();
      await page.locator('[data-testid^="staff-"]').last().click();
      for (const digit of '9051') await page.getByRole('button', { name: new RegExp(`(Digit|Dígito) ${digit}$`) }).click();
      const board = await holdBack(page, (url) => url.pathname.endsWith('/board'));
      await page.getByTestId('unlock').click();
      await page.locator('.board-loading').waitFor();
      await sleep(250);
      await everyShape(page, `the board while it loads, ${kind}`);
      await page.locator('.board-loading .slow').waitFor({ timeout: 20_000 });
      await everyShape(page, `the board after a long wait, ${kind}`);
      await board();
      await first(page, 'ticket-').waitFor();
      await page.getByTestId('connection-banner').waitFor({ timeout: 45_000 });
      await everyShape(page, `the connection down, ${kind}`);
      if (mode === 'station') {
        // Never sent on: the tickets stay as they are for the other rounds.
        await holdBack(page, (url) => url.pathname.endsWith('/commands'), 'POST');
        await first(page, 'start-group-').click();
        await page.getByTestId('slow-note').waitFor({ timeout: 20_000 });
        await everyShape(page, `a step that takes long, ${kind}`);
      }
      await page.context().close();
    },
  };
}

/** Keeps answers back until the returned function is called. */
async function holdBack(page, which, method = 'GET') {
  let open;
  const gate = new Promise((done) => {
    open = done;
  });
  const hold = async (route) => {
    if (route.request().method() === method) await gate;
    await route.continue().catch(() => {});
  };
  await page.route(which, hold);
  return async () => {
    open();
    await page.unroute(which, hold);
  };
}

export const twice = (browser) => browser.browserType().launch({ args: ['--blink-settings=defaultFontSize=32,defaultFixedFontSize=26'] });
export { prepare };

if (process.argv[1] === import.meta.filename) {
  await run({ name: 'layout', database: 'relay_test_weblayout' }, async (browser, out) => {
    const large = await twice(browser);
    try {
      say('== A kitchen in the middle of its day');
      const now = await prepare();
      const found = [];
      const go = rounds({ 'text 100%': browser, 'text 200%': large }, now, out, {
        misfit: (where, what) => {
          found.push(`${where}: ${what}`);
          say(`  misfit  ${where}: ${what}`);
        },
      });
      // One after the other: it is the same person's demo.
      const queue = [() => go.demo('text 100%').then(() => go.demo('text 200%'))];
      for (const size of ['text 100%', 'text 200%']) {
        queue.push(() => go.owner(size, true), () => go.owner(size, false), () => go.beginnings(size), () => go.moments(size), () => go.kitchenMoments(size, 'station', 'es-US'), () => go.kitchenMoments(size, 'expediter', 'en-US'));
        for (const mode of ['station', 'expediter']) for (const locale of ['en-US', 'es-US']) queue.push(() => go.kitchen(size, mode, locale, locale === 'es-US'));
      }
      await Promise.all([0, 1, 2].map(async () => {
        for (let next = queue.shift(); next; next = queue.shift()) await next();
      }));
      check(found.length === 0, `on ${go.looked()} screens and sizes nothing is cut off, shortened, on top of something else, behind a bar or wider than the screen${found.length ? `: ${found.length} do not fit` : ''}`);
    } finally {
      await large.close();
    }
  });
}
