#!/usr/bin/env node
// Everything that confirms an action, on the owner's side and in the kitchen: each kind of message
// appears once, in a live region that was there before it, says what changed, covers no button or
// field (on a phone it may lie on a row of a list, and a tap goes through it) and leaves by itself with a fade; each kind of sheet leaves with a fade while the keyboard is already
// back where it was. On a tablet and on a phone, light and dark, and with reduced motion
// (relay_test_webfeedback).
//
//   npm run build:development && npm run e2e:feedback
import { join } from 'node:path';
import { misfits } from './fit.mjs';
import { twice } from './layout.e2e.mjs';
import { API, check, codeFor, eventually, http, id, measure, OWNER, PHONE, run, say, sleep, TABLET, text, watch, WEB } from './lib.mjs';

const PASSWORD = 'relay-demo-2026';
let OUT;
const go = async (page, path) => {
  await page.goto(`${OWNER}${path}`);
  await page.waitForFunction(() => document.querySelector('h1') && !document.querySelector('.o-loading, .spinner'));
};
const shot = (page, name) => page.screenshot({ path: join(OUT, `${name}.png`) });

/** Runs in the page before anything of Relay does, and writes down what is said and what leaves. */
function recorder() {
  const said = [];
  const left = [];
  window.__said = said;
  window.__left = left;
  const regions = new WeakMap();
  /** As the animation itself says it, so a slow machine cannot change the answer. */
  const leaving = (picture) => {
    const [effect] = picture.getAnimations().map((a) => a.effect);
    const end = effect?.getKeyframes().at(-1);
    return { duration: effect?.getTiming().duration ?? 0, fades: Number(end?.opacity) === 0, moved: Boolean(end?.translate) };
  };
  const step = () => {
    const at = performance.now();
    const region = document.querySelector('[data-testid="toast-region"]');
    if (region && !regions.has(region)) regions.set(region, at);
    const words = region?.querySelector('.toast-words') ?? null;
    if (words && !words.__entry) {
      words.__entry = { text: words.innerText.replace(/\s+/g, ' ').trim(), at, regionSince: regions.get(region), live: region.getAttribute('role') === 'status' && region.getAttribute('aria-live') === 'polite', drawn: Boolean(words.querySelector('.drawn-check')), covers: null, faded: false, gone: null };
      said.push(words.__entry);
    }
    for (const entry of said) {
      if (entry.gone !== null) continue;
      if (words?.__entry !== entry) {
        entry.gone = at;
        continue;
      }
      const pill = region.querySelector('.toast');
      if (pill.classList.contains('toast-leaving') && pill.getAnimations().some((a) => a.transitionProperty === 'opacity' && a.effect.getTiming().duration <= 200)) entry.faded = true;
      // Once its entrance is over: which buttons and fields does it lie on?
      if (entry.covers === null && at - entry.at > 450) {
        const box = pill.getBoundingClientRect();
        const lies = (el) => {
          const r = el.getBoundingClientRect();
          return el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && r.width > 0 && r.left < box.right - 1 && r.right > box.left + 1 && r.top < box.bottom - 1 && r.bottom > box.top + 1;
        };
        // Inside the kitchen's bar it hides no button of the tickets: those have scrolled under the
        // bar itself. There it may not lie on anything the bar says either.
        const bar = pill.closest('.bar');
        const edge = bar?.getBoundingClientRect();
        const inBar = edge && box.top >= edge.top && box.bottom <= edge.bottom;
        const under = [...document.querySelectorAll('button, a[href], input, select, textarea')].filter((el) => lies(el) && !(inBar && !bar.contains(el)));
        if (bar) under.push(...[...bar.querySelectorAll('h1, .bar-notice')].filter(lies));
        // The rows of a list fill a phone from edge to edge, so there it lies on one, and a tap goes through to it.
        const rows = under.filter((el) => innerWidth <= 760 && el.matches('.o-row-link'));
        entry.covers = under.filter((el) => !rows.includes(el)).map((el) => el.dataset.testid ?? el.innerText.trim());
        const point = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
        entry.takesTaps = pill.contains(point);
        entry.inside = box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
        entry.cut = pill.scrollWidth > pill.clientWidth || pill.scrollHeight > pill.clientHeight;
      }
    }
    for (const picture of document.querySelectorAll('.sheet-leaving')) {
      if (!picture.__entry) {
        picture.__entry = { at, open: document.querySelectorAll('dialog[open]').length, focus: null, gone: null, text: picture.textContent, ...leaving(picture), findable: Boolean(picture.querySelector('[id], [data-testid]')), silent: picture.inert && picture.getAttribute('aria-hidden') === 'true' };
        left.push(picture.__entry);
      }
      picture.__entry.focus = document.activeElement?.dataset?.testid ?? document.activeElement?.tagName ?? null;
    }
    for (const entry of left) if (entry.gone === null && ![...document.querySelectorAll('.sheet-leaving')].some((p) => p.__entry === entry)) entry.gone = at;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

async function open(browser, options, who) {
  const page = await (await browser.newContext({ locale: 'en-US', ...options })).newPage();
  watch(page, who);
  await page.addInitScript(recorder);
  return page;
}
async function signIn(page, path) {
  await page.goto(`${OWNER}${path}`);
  await id(page, 'signin-email').fill('owner@harbor.example.test');
  await id(page, 'signin-password').fill(PASSWORD);
  await id(page, 'signin-submit').click();
  await id(page, 'tab-setup').waitFor();
}

/**
 * Does something and reads what was said about it: these words, once, in a region that was already
 * there, over no control. `leaves` also waits for it to go by itself.
 */
async function saysOnce(page, what, words, act, { leaves = false, picture = null, drawn = false } = {}) {
  const before = await page.evaluate(() => window.__said.length);
  await act();
  const wanted = words instanceof RegExp ? words : null;
  await page.waitForFunction(
    ([n, source, plain]) => window.__said.slice(n).some((m) => (source ? new RegExp(source).test(m.text) : m.text === plain) && m.covers !== null),
    [before, wanted?.source ?? null, wanted ? null : words],
  ).catch(async () => {
    throw new Error(`${what}: “${words}” was not said. Said instead: ${JSON.stringify((await page.evaluate((n) => window.__said.slice(n), before)).map((m) => m.text))}`);
  });
  if (picture) await shot(page, picture);
  if (leaves) await page.waitForFunction((n) => window.__said.slice(n).every((m) => m.gone !== null), before);
  const all = await page.evaluate((n) => window.__said.slice(n), before);
  const [m] = all;
  const wrong = [];
  if (all.length !== 1) wrong.push(`said ${all.length} times`);
  if (!m.live || m.regionSince >= m.at) wrong.push('not in a live region that was there before');
  if (m.covers.length) wrong.push(`covers ${m.covers.join(', ')}`);
  if (!m.inside) wrong.push('partly outside the window');
  if (m.cut) wrong.push('cut off');
  if (m.takesTaps) wrong.push('takes taps');
  if (m.drawn !== drawn) wrong.push(drawn ? 'no drawn check mark' : 'a drawn check mark for something ordinary');
  if (leaves && !m.faded) wrong.push('went without a fade');
  if (leaves && m.gone - m.at < 4000) wrong.push(`gone after ${Math.round(m.gone - m.at)} ms`);
  check(wrong.length === 0, `${what}: “${m.text}”, once${leaves ? `, for ${((m.gone - m.at) / 1000).toFixed(1)} s, then it fades` : ''}${wrong.length ? `: ${wrong.join('; ')}` : ''}`);
  return m;
}

/** Closes a sheet and reads how it left. */
async function leaves(page, what, act, { focus = null, still = false } = {}) {
  const before = await page.evaluate(() => window.__left.length);
  await act();
  await page.waitForFunction((n) => window.__left[n]?.gone, before, { timeout: 5000 });
  const p = await page.evaluate((n) => window.__left[n], before);
  const wrong = [];
  if (p.open !== 0) wrong.push('the real sheet is still open');
  if (!p.silent || p.findable) wrong.push('its picture can be found by a screen reader or a script');
  if (!p.fades) wrong.push('does not fade');
  if (p.moved === still) wrong.push(still ? 'moves although motion is reduced' : 'does not move');
  if (p.duration === 0 || p.duration > 200) wrong.push('not a short fade');
  if (focus && p.focus !== focus) wrong.push(`the keyboard is at ${p.focus}, not ${focus}`);
  check(wrong.length === 0, `${what} leaves in ${p.duration} ms${focus ? `, with the keyboard already back at ${focus}` : ''}${wrong.length ? `: ${wrong.join('; ')}` : ''}`);
}

async function serverSide() {
  const { token } = await http('POST', `${API}/auth/signin`, { body: { email: 'owner@harbor.example.test', password: PASSWORD } });
  const session = await http('GET', `${API}/session`, { token });
  const at = `${API}/locations/${session.businesses[0].locations[0].id}`;
  const get = (path) => http('GET', `${at}${path}`, { token });
  const command = async (type, payload) => (await http('POST', `${at}/commands`, { token, body: { commandId: crypto.randomUUID(), type, payload } })).result;
  const order = async (ticket) => (await get('/board')).orders.find((o) => o.displayReference === ticket);
  const lines = {};
  return {
    get,
    command,
    /** The POS's own names for the lines of a ticket sent here. */
    lines,
    async ticket(ticket, items) {
      const sent = await http('POST', `${at}/dev/simpos/orders`, { token, body: { ticket, table: '4', items: items.map(([catalogId, qty]) => ({ catalogId, qty, hold: 'NONE' })) } });
      for (let i = 0; i < 80 && !(await order(ticket))?.portions.length; i++) await sleep(100);
      lines[ticket] = sent.order.items.map((item) => item.uid);
      return sent.order.id;
    },
    inPos: (simId, body) => http('POST', `${at}/dev/simpos/orders/${simId}/actions`, { token, body }),
    async work(ticket, step) {
      const from = step === 'start' ? 'queued' : 'preparing';
      for (;;) {
        const o = await order(ticket);
        const next = o?.portions.flatMap((p) => p.tasks.map((task) => ({ p, task }))).find(({ task }) => task.state === from);
        if (!next) return;
        await command(`kitchen.${step}Task`, { taskId: next.task.id, expectedOrderVersion: o.version, expectedRunVersion: o.run.version, expectedAttemptVersion: next.p.version });
      }
    },
  };
}

// ---- The parts

async function sheets(browser) {
  say('== Sheets come and go');
  const page = await open(browser, TABLET, 'sheets');
  await signIn(page, '/inventory');
  await id(page, 'ingredient-Ground beef').click();
  // The page has arrived once its title has the keyboard.
  await page.waitForFunction(() => document.activeElement?.matches('h1') && document.activeElement.textContent.includes('Ground beef'));
  const press = async (testId) => {
    await id(page, testId).focus();
    await page.keyboard.press('Enter');
    await page.locator('dialog[open]').waitFor();
  };
  await press('action-receive');
  await sleep(400);
  await leaves(page, 'a form closed with Escape', () => page.keyboard.press('Escape'), { focus: 'action-receive' });
  await press('action-receive');
  await sleep(400);
  await leaves(page, 'a form closed with Cancel', () => page.getByRole('button', { name: 'Cancel' }).click(), { focus: 'action-receive' });

  // Closed in the middle of its entrance, it leaves from where it is and never flashes to full.
  await id(page, 'action-spoilage').focus();
  const start = await page.evaluate(async () => {
    document.activeElement.click();
    while (!(Number(getComputedStyle(document.querySelector('dialog[open]') ?? document.body).opacity) > 0.2 && document.querySelector('dialog[open]'))) await new Promise(requestAnimationFrame);
    const now = Number(getComputedStyle(document.querySelector('dialog[open]')).opacity);
    return new Promise((resolve) => {
      new MutationObserver((_, watching) => {
        const picture = document.querySelector('.sheet-leaving');
        if (!picture) return;
        watching.disconnect();
        requestAnimationFrame(() => resolve({ now, first: Number(getComputedStyle(picture).opacity) }));
      }).observe(document.body, { childList: true });
      [...document.querySelectorAll('dialog[open] button')].find((b) => b.innerText === 'Cancel').click();
    });
  });
  check(start.now < 1 && start.first <= start.now + 0.15, `closed at ${Math.round(start.now * 100)}% of its entrance, it leaves from ${Math.round(start.first * 100)}%`);

  // Opened again while the last one is still fading, the new one is a sheet like any other.
  await press('action-receive');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await id(page, 'stock-sheet').waitFor();
  await page.waitForFunction(() => !document.querySelector('.sheet-leaving'));
  check((await page.locator('dialog[open]').count()) === 1, 'a sheet opened again at once is the only one left');
  await id(page, 'quantity-field').fill('1');
  await page.keyboard.press('Escape');

  say('== One sheet that takes the place of another');
  await go(page, '/setup/team');
  await id(page, 'member-Marco Manager').click();
  await sleep(400);
  const dim = await page.evaluate(async () => {
    document.querySelector('[data-testid="remove-access"]').click();
    let least = 1;
    for (let i = 0; i < 15; i++) {
      await new Promise(requestAnimationFrame);
      const sheet = document.querySelector('dialog[open]');
      least = Math.min(least, sheet ? Number(getComputedStyle(sheet, '::backdrop').opacity) : 0);
    }
    return least;
  });
  await id(page, 'remove-sheet').waitFor();
  check(dim === 1 && (await page.locator('.sheet-leaving').count()) === 0, `the dimmed screen behind them stays as it is (${dim})`);
  await page.keyboard.press('Escape');

  say('== A sheet whose answer is on its way');
  await go(page, '/setup/stations');
  let release;
  await page.route('**/commands', async (route) => {
    await new Promise((resolve) => {
      release = resolve;
    });
    await route.continue();
  });
  await id(page, 'add-station').click();
  await id(page, 'station-name').fill('Pastry');
  await id(page, 'sheet-confirm').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="sheet-confirm"]')?.getAttribute('aria-busy') === 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  check((await id(page, 'station-sheet').count()) === 1 && (await page.getByRole('button', { name: 'Cancel' }).isDisabled()), 'it cannot be closed before the answer is there to show');
  await saysOnce(page, 'and then', 'Pastry added', async () => release());
  await page.unroute('**/commands');

  say('== What is asked before something is taken away');
  const asks = async (testId, words, button, danger) => {
    await id(page, testId).click();
    const sheet = page.locator('dialog[open]');
    await sheet.waitFor();
    const described = await sheet.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.innerText ?? '');
    const yes = sheet.locator('[data-testid="confirm-yes"]');
    check((await sheet.getAttribute('role')) === 'alertdialog' && words.test(described), `it says what will happen, also to a screen reader: “${described}”`);
    check((await yes.innerText()).trim() === button && (await yes.evaluate((el) => el.classList.contains('button-danger'))) === danger, `its button is “${button}”${danger ? ', in red' : ', not in red'}`);
    await measure(page, `asking: ${button}`);
    await page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'detached' });
  };
  await asks('station-remove-Pastry', /Pastry|station/i, 'Remove Pastry', true);
  await page.context().close();

  say('== With reduced motion');
  const calm = await open(browser, { ...TABLET, reducedMotion: 'reduce' }, 'reduced motion');
  await signIn(calm, '/setup/stations');
  await id(calm, 'add-station').click();
  await sleep(300);
  await leaves(calm, 'a sheet', () => calm.keyboard.press('Escape'), { still: true });
  await id(calm, 'add-station').click();
  await id(calm, 'station-name').fill('Raw bar');
  await saysOnce(calm, 'a message', 'Raw bar added', () => id(calm, 'sheet-confirm').click(), { leaves: true });
  await calm.context().close();
}

/** Each thing an owner changes, said with what it is now. */
async function owner(browser, server, options, shape) {
  const phone = shape === 'phone';
  const page = await open(browser, options, `owner, ${shape}`);
  await signIn(page, '/inventory');
  const send = () => id(page, 'sheet-confirm').click();
  const name = phone ? 'Shallots' : 'Red onions';
  const on = (what) => `${what}, ${shape}`;

  say(`== Stock, on a ${shape}`);
  await id(page, 'add-ingredient').click();
  await id(page, 'ingredient-name').fill(name);
  // A browser from the United States starts in pounds.
  await id(page, 'ingredient-unit').selectOption('kg');
  await id(page, 'ingredient-opening').fill('2.5');
  await saysOnce(page, on('an ingredient added'), `Ingredient added: ${name}, 2.5 kg on hand`, send, { leaves: true, picture: `${shape}-ingredient-added` });
  await id(page, `ingredient-${name}`).click();
  await id(page, 'action-receive').click();
  await id(page, 'quantity-field').fill('1.5');
  await saysOnce(page, on('stock added'), 'Stock added. 4 kg on hand now.', send, { picture: `${shape}-stock-added` });
  await measure(page, on('a message on an ingredient'));
  await id(page, 'action-spoilage').click();
  await id(page, 'quantity-field').fill('0.5');
  await id(page, 'reason-choice-Dropped').click();
  await saysOnce(page, on('waste'), 'Waste recorded. 3.5 kg on hand now.', send);
  await id(page, 'action-count').click();
  await id(page, 'quantity-field').fill('3');
  await saysOnce(page, on('a count'), 'Count saved. On hand changed by −0.5 kg. 3 kg on hand now.', send);
  if (!phone) {
    await id(page, 'ingredient-details').click();
    await id(page, 'action-threshold').click();
    await id(page, 'threshold-field').fill('1');
    await saysOnce(page, 'a warning level', 'Low-stock warning set at 1 kg', send);
    await id(page, 'action-conversion').click();
    await id(page, 'pack-name').fill('bag');
    await id(page, 'pack-amount').fill('5');
    await saysOnce(page, 'a pack size', 'Pack size saved: 1 bag is 5 kg', send);
    await page.locator('[data-testid^="reverse-"]').first().click();
    await id(page, 'reason-choice-Entered twice').click();
    await send();
    await id(page, 'form-refusal').waitFor();
    check((await text(page, 'form-refusal')).startsWith('This ingredient was counted after this entry, so the count already put the amount right.'), 'an entry from before a count is not reversed, and the sheet says why');
    await shot(page, 'reverse-before-a-count');
    await page.keyboard.press('Escape');
    await id(page, 'reason-sheet').waitFor({ state: 'detached' });
    await id(page, 'back').click();
    await id(page, 'action-receive').click();
    await id(page, 'quantity-field').fill('1');
    await saysOnce(page, 'stock added after the count', 'Stock added. 4 kg on hand now.', send);
    await id(page, 'ingredient-details').click();
    await page.locator('[data-testid^="reverse-"]').first().click();
    await id(page, 'reason-choice-Entered twice').click();
    await saysOnce(page, 'an entry reversed', /^Entry reversed\. \d(\.\d{1,3})? kg on hand now\.$/, send);
    await id(page, 'back').click();
    await id(page, 'action-count').waitFor();
    // One an earlier version left open, with its amount.
    const { countId } = await server.command('inventory.openCount', { ingredientId: page.url().split('/').pop() });
    await server.command('inventory.recordCount', { countId, observedQuantity: '3', unit: 'kg', timing: 'confirmed' });
    await saysOnce(page, 'a count finalized', 'Count finalized. 3 kg on hand now.', () => id(page, 'count-finalize').click());
    await server.command('inventory.openCount', { ingredientId: page.url().split('/').pop() });
    await id(page, 'count-discard').click();
    check((await text(page, 'confirm')).includes('On hand stays as it is.'), 'discarding a count says what happens to the stock');
    await saysOnce(page, 'a count discarded', 'Count discarded. On hand stays as it was.', () => id(page, 'confirm-yes').click());
  }

  say(`== The restaurant, on a ${shape}`);
  const station = phone ? 'Smoker' : 'Bakery';
  await go(page, '/setup/stations');
  await id(page, 'add-station').click();
  await id(page, 'station-name').fill(station);
  await saysOnce(page, on('a station'), `${station} added`, send);
  await id(page, `station-remove-${station}`).click();
  await saysOnce(page, on('a station removed'), `${station} removed`, () => id(page, 'confirm-yes').click());
  if (phone) {
    await page.context().close();
    return;
  }
  await go(page, '/menu');
  await id(page, 'menu-Burger').click();
  await id(page, 'menu-item-sheet').waitFor();
  await saysOnce(page, 'a dish', / saved$/, send);
  await go(page, '/setup/team');
  await id(page, 'member-Marco Manager').click();
  await saysOnce(page, 'someone’s access', 'Access updated for Marco Manager', send);
  await go(page, '/setup/opening-count');
  await id(page, 'opening-Red onions').fill('6');
  await saysOnce(page, 'the opening count', '1 ingredient counted. On hand is now what you typed.', () => id(page, 'opening-save').click(), { drawn: true, leaves: true, picture: 'tablet-opening-count' });

  say('== A code that is shown once');
  await go(page, '/setup/team');
  await id(page, 'pair-device').click();
  await id(page, 'screen-pass').click();
  const code = (await id(page, 'one-time-code').innerText()).trim();
  const pictures = await page.evaluate(() => window.__left.length);
  await id(page, 'code-done').click();
  await page.waitForFunction((n) => window.__left.length > n, pictures);
  const left = await page.evaluate((n) => window.__left[n].text, pictures);
  check(code.length > 4 && !left.includes(code) && !left.includes([...code].join(' ')), 'is gone with its sheet, also from the picture that fades');

  say('== The POS');
  await go(page, '/setup/pos');
  await saysOnce(page, 'a menu brought in again', 'Menu updated. No new items.', () => id(page, 'import-menu').click());
  await saysOnce(page, 'a check for missed tickets', 'Check requested', () => id(page, 'reconcile').click());
  await go(page, '/setup/simulated-pos');
  await id(page, 'simpos-new-ticket').click();
  await id(page, 'sim-qty-itm_fries-more').click();
  await saysOnce(page, 'a simulated ticket', 'Ticket sent from the practice POS', send);

  say('== Said in the form itself, and nowhere else');
  const inPlace = async (what, testId, act) => {
    const before = await page.evaluate(() => window.__said.length);
    check((await id(page, testId).count()) === 0, `${what}: nothing is claimed before it is done`);
    await act();
    await id(page, testId).waitFor();
    const region = await id(page, testId).evaluate((el) => Boolean(el.parentElement?.closest('[role="status"]')));
    await sleep(300);
    check(region && (await page.evaluate(() => window.__said.length)) === before, `${what}: “${await text(page, testId)}”, in a live region, and no message as well`);
  };
  await go(page, '/setup/pin');
  await id(page, 'pin-field').fill('8362');
  await id(page, 'pin-again').fill('8362');
  await inPlace('a PIN', 'pin-saved', () => id(page, 'pin-save').click());
  await go(page, '/setup/restaurant');
  await id(page, 'target-more').click();
  await inPlace('the settings', 'settings-saved', () => id(page, 'save-settings').click());
  await go(page, '/setup/export');
  await inPlace('an export', 'export-filename', () => id(page, 'export-orders').click());
  await page.context().close();
}

/** Lock, the bar and every ticket, as they lie on the page. */
const places = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.bar, .status, .bar > .button, .ticket')].map((el) => {
    const r = el.getBoundingClientRect();
    return [el.dataset.testid ?? el.className.split(' ')[0], Math.round(r.top + scrollY), Math.round(r.height)].join(' ');
  }));

async function kitchen(browser, server) {
  say('== The kitchen’s own screens');
  const stations = Object.fromEntries((await server.get('/menu')).stations.map((s) => [s.label, s.id]));
  const screen = async (options, label, enrollment, person, pin, { on = browser, before = () => {} } = {}) => {
    const page = await open(on, options, label);
    await before(page);
    const { shownOnce } = await server.command('access.createEnrollment', { label, ...enrollment });
    await page.goto(WEB);
    await id(page, 'pairing-code').fill(shownOnce.code);
    await id(page, 'pair-submit').click();
    await id(page, `staff-${person}`).click();
    for (const digit of pin) await page.getByRole('button', { name: new RegExp(`(Digit|Dígito) ${digit}$`) }).click();
    await id(page, 'unlock').click();
    return page;
  };
  for (const ticket of ['7101', '7102', '7103', '7104']) await server.ticket(ticket, [['itm_burger', '2']]);
  const line = await screen(TABLET, 'Grill tablet', { mode: 'station', stationIds: [stations.Grill] }, 'Gary Grill', '4827');
  const pass = await screen({ ...TABLET, colorScheme: 'dark' }, 'Pass tablet', { mode: 'expediter' }, 'Eli Expediter', '7306');
  const heard = (page) => eventually.bind(null, () => text(page, 'announcement'));

  say('== A cook: the row itself answers at once, and a screen reader is told');
  const start = id(line, 'start-group-7101-1');
  await start.waitFor();
  const quiet = await line.evaluate(() => window.__said.length);
  await start.focus();
  await line.keyboard.press('Enter');
  await id(line, 'ready-group-7101-1').waitFor();
  await heard(line)('Ticket 7101: 2 Burger started', 'Start is heard');
  await eventually(() => line.evaluate(() => document.activeElement?.dataset.testid ?? null), 'ready-group-7101-1', 'the keyboard stays on the row, at its next step');
  check((await line.evaluate(() => window.__said.length)) === quiet, 'and no message pops up for it');
  const before = await id(line, 'board-title').boundingBox();
  await saysOnce(line, 'a Start taken back, for both at once', 'Start undone on ticket 7101', () => id(line, 'undo-group-7101-1').click(), { leaves: true, picture: 'kitchen-start-undone' });
  const after = await id(line, 'board-title').boundingBox();
  check(JSON.stringify(before) === JSON.stringify(after), 'the bar it was said in did not move');
  await start.click();
  await id(line, 'ready-group-7101-1').click();
  await heard(line)('Ticket 7101: 2 Burger ready', 'Ready is heard');
  await id(line, 'start-group-7102-1').click();
  await id(line, 'ready-group-7102-1').waitFor();
  await id(line, 'each-7102-1').click();
  await id(line, 'mistake-7102-1').click();
  await saysOnce(line, 'a mistake reported', 'Remake sent for ticket 7102', () => id(line, 'mistake-choice-dropped').click());

  say('== A message while the connection is down: both are read, and nothing moves for either');
  const large = await twice(browser);
  const small320 = { ...PHONE, viewport: { width: 320, height: 568 } };
  try {
    for (const [what, options, on, spanish] of [
      ['tablet', TABLET, browser, false],
      ['tablet upright, dark', { ...TABLET, viewport: { width: 820, height: 1180 }, colorScheme: 'dark' }, browser, true],
      ['phone', PHONE, browser, true],
      ['small phone, dark', { ...small320, colorScheme: 'dark' }, browser, true],
      ['phone sideways', { ...PHONE, viewport: { width: 844, height: 390 } }, browser, true],
      ['tablet, text 200%', TABLET, large, true],
      ['phone, text 200%', PHONE, large, true],
      ['phone sideways, text 200%', { ...PHONE, viewport: { width: 844, height: 390 } }, large, true],
    ]) {
      // Its event stream never comes through; everything else does.
      const down = await screen({ ...options, locale: spanish ? 'es-US' : 'en-US' }, `Down ${what}`.slice(0, 40), { mode: 'station', stationIds: [stations.Grill] }, 'Gary Grill', '4827', { on, before: (page) => page.route((url) => url.pathname.endsWith('/events'), (route) => route.abort()) });
      await id(down, 'ticket-7104').waitFor();
      await down.evaluate(() => window.scrollTo(0, 0));
      const first = await places(down);
      await id(down, 'connection-banner').waitFor({ timeout: 20_000 });
      await sleep(400);
      same(JSON.stringify(await places(down)), JSON.stringify(first), `${what}: where the bar and the tickets are once the connection is down`);
      await id(down, 'start-group-7104-1').click();
      const undo = id(down, 'undo-group-7104-1');
      await undo.waitFor();
      await saysOnce(down, `${what}: a Start taken back meanwhile`, spanish ? 'Inicio deshecho en la orden 7104' : 'Start undone on ticket 7104', () => undo.click());
      check(await id(down, 'connection-banner').isVisible(), `${what}: the notice is still there beside it`);
      await down.evaluate(() => window.scrollTo(0, 0));
      await shot(down, `both-at-once-${what.replace(/[^\w]+/g, '-')}`);
      same(JSON.stringify(await places(down)), JSON.stringify(first), `${what}: where the bar and the tickets are while both show`);
      same((await misfits(down)).join(' | ') || 'none', 'none', `${what}: what does not fit`);
      // The longest thing the kitchen says, with a long number, in the same place.
      await id(down, 'start-group-7104-1').click();
      await undo.click();
      await down.locator('.toast').waitFor();
      await down.evaluate((words) => {
        document.querySelector('.toast-words > span').textContent = words;
      }, spanish ? 'Reposición de la orden 710433 enviada a la cocina' : 'Replacement for ticket 710433 sent to the kitchen');
      same((await misfits(down)).join(' | ') || 'none', 'none', `${what}: what does not fit with the longest message`);
      check(await down.locator('.toast').isVisible(), `${what}: the longest message was there while it was measured`);
      await down.context().close();
    }
  } finally {
    await large.close();
  }

  say('== The pass');
  const at = await server.ticket('7105', [['itm_burger', '1']]);
  await server.work('7105', 'start');
  await server.inPos(at, { action: 'cancel' });
  const other = await server.ticket('7106', [['itm_burger', '1']]);
  await server.work('7106', 'start');
  await server.inPos(other, { action: 'cancel' });
  await id(pass, 'decision-retain-7105').click();
  same(await text(pass, 'sheet-confirm'), 'Keep as made', 'the button names the decision');
  await id(pass, 'reason').fill('Already plated');
  await saysOnce(pass, 'a portion kept', 'Ticket 7105: kept as made', () => id(pass, 'sheet-confirm').click());
  await id(pass, 'decision-cancel-7106').click();
  await id(pass, 'reason').fill('Guest left');
  await saysOnce(pass, 'an item stopped', 'Ticket 7106: item stopped', () => id(pass, 'sheet-confirm').click());

  say('== A decision while the ticket changes');
  const busy = await server.ticket('7111', [['itm_burger', '1'], ['itm_burger', '1']]);
  const [one, two] = server.lines['7111'];
  const change = (uid, mod) => server.inPos(busy, { action: 'set_mods', uid, mods: [{ id: mod }] });
  await server.work('7111', 'start');
  await change(one, 'mod_no_bun');
  const notices = pass.locator('[data-testid="change-7111"]');
  await notices.first().waitFor();
  await id(pass, 'decision-retain-7111').first().click();
  await id(pass, 'reason').fill('Already plated');
  await change(two, 'mod_no_bun');
  await pass.waitForFunction(() => document.querySelectorAll('[data-testid="change-7111"]').length === 2);
  await saysOnce(pass, 'a decision made while the other item changed', 'Ticket 7111: kept as made', () => id(pass, 'sheet-confirm').click());
  await pass.waitForFunction(() => document.querySelectorAll('[data-testid="change-7111"]').length === 1);
  await id(pass, 'decision-retain-7111').click();
  await id(pass, 'reason').fill('Guest is happy');
  await change(two, 'mod_well_done');
  await pass.waitForFunction(() => /well done/i.test(document.querySelector('[data-testid="change-7111"]')?.innerText ?? ''));
  check(!/well done/i.test(await text(pass, 'decision-sheet')), 'the sheet still asks about the first change');
  await id(pass, 'sheet-confirm').click();
  await id(pass, 'sheet-error').waitFor();
  check((await text(pass, 'sheet-error')).includes('This item changed again while this was open.'), 'a decision about a change that is no longer the open one is not sent, and says so');
  check(/well done/i.test(await text(pass, 'decision-sheet')), 'the sheet shows the change that is open now');
  same(await id(pass, 'reason').inputValue(), 'Guest is happy', 'the reason typed before');
  await shot(pass, 'decision-changed-again');
  await saysOnce(pass, 'the decision about the new change', 'Ticket 7111: kept as made', () => id(pass, 'sheet-confirm').click());
  await server.work('7101', 'start');
  await server.work('7101', 'ready');
  await pass.waitForFunction(() => document.querySelector('[data-testid="handoff-7101"]')?.disabled === false);
  // A ticket that is ready goes first, once the hands are still. That movement is over before this one is looked at.
  await eventually(() => pass.evaluate(() => document.querySelector('.grid .ticket')?.dataset.testid), 'ticket-7101', 'first at the pass, now that it is ready');
  await sleep(500);
  const glides = await pass.evaluate(() => {
    window.__glides = 0;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if (this.matches('.ticket') && args[0][0]?.translate) window.__glides += 1;
      return animate.apply(this, args);
    };
    return document.querySelectorAll('.grid .ticket').length;
  });
  await saysOnce(pass, 'an order handed off', 'Order 7101 handed off', () => id(pass, 'handoff-7101').click(), { picture: 'pass-handed-off-dark' });
  await measure(pass, 'pass with a message, dark', { inView: true });
  same(await pass.evaluate(() => window.__glides), 0, 'tickets that move while the Hand off can still be undone');
  await saysOnce(pass, 'a hand off undone', 'Hand off undone on ticket 7101', () => id(pass, 'undo-handoff-7101').click());
  await saysOnce(pass, 'the order handed off after all', 'Order 7101 handed off', () => id(pass, 'handoff-7101').click());
  await id(pass, 'undo-handoff-7101').waitFor({ state: 'detached', timeout: 40_000 });
  await pass.waitForFunction(() => window.__glides > 0, undefined, { timeout: 5000 });
  check(glides > 1 && (await pass.evaluate(() => window.__glides)) > 0, 'the tickets after it glide into its place');

  say('== The same on a phone, in Spanish');
  const small = await screen({ ...PHONE, locale: 'es-US' }, 'Grill phone', { mode: 'station', stationIds: [stations.Grill] }, 'Gary Grill', '4827');
  await id(small, 'start-group-7103-1').click();
  await saysOnce(small, 'un inicio deshecho', 'Inicio deshecho en la orden 7103', () => id(small, 'undo-group-7103-1').click(), { picture: 'kitchen-phone-spanish' });
  await id(small, 'start-group-7103-1').click();
  await heard(small)('Orden 7103: 2 Burger empezado', 'Empezar se anuncia');
  await id(small, 'ready-group-7103-1').waitFor();
  await id(small, 'each-7103-1').click();
  await id(small, 'mistake-7103-1').click();
  await saysOnce(small, 'algo mal hecho', 'Se mandó a rehacer en la orden 7103', () => id(small, 'mistake-choice-dropped').click());
  for (const page of [line, small]) await page.context().close();

  say('== The pass inside the owner’s page');
  await server.work('7104', 'start');
  await server.work('7104', 'ready');
  const own = await open(browser, TABLET, 'owner’s kitchen');
  await signIn(own, '/kitchen');
  await id(own, 'handoff-7104').waitFor();
  await saysOnce(own, 'an order handed off by the owner', 'Order 7104 handed off', () => id(own, 'handoff-7104').click(), { picture: 'owner-kitchen-handed-off' });
  // The ticket stays where it is while the Hand off can be undone, and then joins the others.
  await id(own, 'undo-handoff-7104').waitFor({ state: 'detached', timeout: 40_000 });
  await id(own, 'handed-off-toggle').click();
  await id(own, 'replacement-7104').click();
  await id(own, 'replacement-qty-Burger').getByRole('button', { name: /^More/ }).click();
  await id(own, 'reason').fill('Dropped by guest');
  await saysOnce(own, 'a replacement', 'Replacement for ticket 7104 sent to the kitchen', () => id(own, 'sheet-confirm').click());
  for (const page of [pass, own]) await page.context().close();
}

const same = (shown, wanted, what) => check(shown === wanted, `${what}: ${shown}${shown === wanted ? '' : ` on screen, ${wanted} expected`}`);

/** The few moments that get a drawn check mark, and what outlives the screen it was done on. */
async function once(browser) {
  say('== Once in the life of a restaurant');
  const page = await open(browser, { ...PHONE, colorScheme: 'dark' }, 'new owner');
  await page.goto(`${OWNER}/sign-up`);
  await id(page, 'signup-name').fill('Nora New');
  await id(page, 'signup-email').fill('nora@feedback.example.test');
  await id(page, 'signup-password').fill('synthetic-feedback-owner');
  await id(page, 'signup-submit').click();
  await id(page, 'recovery-saved').click();
  await id(page, 'open-demo').click();
  await id(page, 'today').waitFor();
  await go(page, '/setup');
  await id(page, 'demo-start-over').click();
  const over = id(page, 'confirm-yes');
  check((await over.innerText()).trim() === 'Reset' && (await over.evaluate((el) => el.classList.contains('button-danger'))), 'resetting the practice kitchen is marked as something that cannot be taken back');
  await saysOnce(page, 'the practice kitchen reset, said on the screen it leads to', 'This kitchen is ready. Shelves are full again.', () => over.click(), { drawn: true, picture: 'phone-dark-demo-started-over' });
  check(new URL(page.url()).pathname.endsWith('/today'), 'which is Today');
  await go(page, '/setup');
  await id(page, 'demo-create-own').click();
  await id(page, 'business-name').fill('Synthetic Harvest');
  await id(page, 'location-name').fill('Main kitchen');
  await saysOnce(page, 'a restaurant created', 'Synthetic Harvest is ready to set up', () => id(page, 'sheet-confirm').click(), { drawn: true, leaves: true });

  const token = (await http('POST', `${API}/auth/signin`, { body: { email: 'nora@feedback.example.test', password: 'synthetic-feedback-owner' } })).token;
  const place = (await http('GET', `${API}/session`, { token })).businesses.find((b) => b.name === 'Synthetic Harvest').locations[0].id;
  const command = async (type, payload) => (await http('POST', `${API}/locations/${place}/commands`, { token, body: { commandId: crypto.randomUUID(), type, payload } })).result;
  const connected = await command('pos.connect', { provider: 'simulated' });
  await command('pos.mapLocation', { connectionId: connected.connectionId, externalLocationId: connected.locations[0].externalLocationId });
  await command('pos.importMenu', { connectionId: connected.connectionId });
  // This one waits for the ticket with a spinner from the start.
  await page.goto(`${OWNER}/setup/test-ticket`);
  await id(page, 'test-ticket-waiting').waitFor();
  await id(page, 'send-test-ticket').click();
  await id(page, 'test-ticket-arrived').waitFor({ timeout: 30_000 });
  const card = page.locator('.s-waiting');
  check((await card.getAttribute('role')) === 'status' && (await card.locator('.drawn-check').count()) === 1, 'the first ticket is announced, with a drawn check mark for whoever saw it arrive');
  await sleep(700);
  await shot(page, 'phone-dark-first-ticket');
  await page.reload();
  await id(page, 'test-ticket-arrived').waitFor();
  check((await card.locator('.drawn-check').count()) === 0, 'and not drawn again later');
  await page.context().close();
}

/** The account’s own screens: what is said, and what is asked before something ends. */
async function account(browser) {
  say('== My account');
  const person = { email: 'ines@feedback.example.test', password: 'synthetic-feedback-owner' };
  const { token } = await http('POST', `${API}/auth/signup`, { body: { displayName: 'Ines Account', ...person } });
  await http('POST', `${API}/businesses`, { token, body: { businessName: 'Synthetic Orchard', locationName: 'Main kitchen', timezone: 'America/New_York' } });
  await http('POST', `${API}/auth/signin`, { body: person });
  const page = await open(browser, PHONE, 'account');
  await page.goto(`${OWNER}/today`);
  await id(page, 'signin-email').fill(person.email);
  await id(page, 'signin-password').fill(person.password);
  await id(page, 'signin-submit').click();
  await id(page, 'tab-setup').waitFor();
  await go(page, '/setup/email');
  await id(page, 'email-confirm').click();
  const code = await codeFor(person.email);
  await saysOnce(page, 'an email confirmed', 'Email confirmed', () => id(page, 'code').fill(code));
  await go(page, '/setup/sign-ins');
  await id(page, 'end-others').waitFor();
  const others = await id(page, 'sign-in-other').count();
  await id(page, 'end-others').click();
  await leaves(page, 'the question before the others end, answered with Cancel', () => page.keyboard.press('Escape'), { focus: 'end-others' });
  same(await id(page, 'sign-in-other').count(), others, 'sign-ins that ended by asking');
  // Escape is not a click, so nothing here waits as a person would before the same button again.
  await sleep(500);
  await id(page, 'end-others').click();
  await saysOnce(page, 'the others signed out', 'Signed out of other devices', () => id(page, 'confirm-yes').click());
  await page.context().close();
}

const parts = { sheets, owner: (b, s) => owner(b, s, TABLET, 'tablet'), phone: (b, s) => owner(b, s, { ...PHONE, colorScheme: 'dark' }, 'phone'), kitchen, once, account };
const only = process.argv[2];
await run({ name: 'feedback', database: 'relay_test_webfeedback' }, async (browser, out) => {
  OUT = out;
  const server = await serverSide();
  for (const [name, part] of Object.entries(parts)) if (!only || name === only) await part(browser, server);
});
