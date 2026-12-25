#!/usr/bin/env node
// Drives the browser kitchen and pass screens against the real local stack: the real server,
// its PostgreSQL and the Simulated POS, on a disposable test database (relay_test_webkitchen).
// Two browsers at once, a line screen and a pass screen, as two tablets in a kitchen.
//
//   npm run build && npm run e2e
//
// A running development stack is stopped first and is not restarted afterwards.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropDatabase } from '../../scripts/lib/pg.mjs';
import { API_PORT, down, startService, stopService, up } from '../../scripts/lib/stack.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'out', 'kitchen');
const WEB_PORT = Number(process.env.RELAY_WEB_PORT ?? 4320);
const API = `http://127.0.0.1:${API_PORT}/api/v1`;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const DATABASE = 'relay_test_webkitchen';
const FIXTURES = { ownerEmail: 'owner@harbor.example.test', password: 'relay-demo-2026', grill: ['Gary Grill', '4827'], assembly: ['Ana Assembly', '5913'], expediter: ['Eli Expediter', '7306'] };

const checkpoints = [];
const say = (text) => console.log(text);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition, what) {
  if (!condition) throw new Error(`Check failed: ${what}`);
  checkpoints.push(what);
  say(`  ok  ${what}`);
}

async function http(method, url, { token, body } = {}) {
  const response = await fetch(url, { method, headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${url} -> ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/** What an owner does from their own device: pairing codes, and reading stock. */
async function ownerApi() {
  const { token } = await http('POST', `${API}/auth/signin`, { body: { email: FIXTURES.ownerEmail, password: FIXTURES.password } });
  const session = await http('GET', `${API}/session`, { token });
  const locationId = session.businesses[0].locations[0].id;
  const at = `${API}/locations/${locationId}`;
  const command = (type, payload) => http('POST', `${at}/commands`, { token, body: { commandId: crypto.randomUUID(), type, payload } });
  return {
    async stations() {
      const menu = await http('GET', `${at}/menu`, { token });
      return Object.fromEntries(menu.stations.map((s) => [s.label, s.id]));
    },
    async pairingCode(label, mode, stationIds = []) {
      const receipt = await command('access.createEnrollment', mode === 'station' ? { label, mode, stationIds } : { label, mode });
      return receipt.result.shownOnce.code;
    },
    async stock(name) {
      const { ingredients } = await http('GET', `${at}/inventory`, { token });
      const row = ingredients.find((i) => i.name === name);
      return { onHand: Number(row.onHand), reserved: Number(row.reserved), available: Number(row.available) };
    },
    // The Simulated POS: an external system as far as the screens are concerned.
    async posSendTicket(ticket, table, items) {
      return (await http('POST', `${at}/dev/simpos/orders`, { token, body: { ticket, table, items } })).order.id;
    },
  };
}

const round = (n) => Math.round(n * 1000) / 1000;

/** Waits for stock to reach exact numbers; the server is the only source for them. */
async function expectStock(api, label, before, used) {
  const want = {
    beef: { onHand: round(before.beef.onHand - used.beef), reserved: round(used.beefReserved ?? 0) },
    buns: { onHand: round(before.buns.onHand - used.buns), reserved: round(used.bunsReserved ?? 0) },
  };
  let now;
  for (let i = 0; i < 50; i++) {
    now = { beef: await api.stock('Ground beef'), buns: await api.stock('Burger buns') };
    if (now.beef.onHand === want.beef.onHand && now.buns.onHand === want.buns.onHand && now.beef.reserved === want.beef.reserved && now.buns.reserved === want.buns.reserved) break;
    await sleep(300);
  }
  const text = `${label}: beef on hand ${now.beef.onHand.toFixed(3)} (reserved ${now.beef.reserved.toFixed(3)}), buns on hand ${now.buns.onHand} (reserved ${now.buns.reserved})`;
  check(
    now.beef.onHand === want.beef.onHand && now.buns.onHand === want.buns.onHand && now.beef.reserved === want.beef.reserved && now.buns.reserved === want.buns.reserved,
    `${text}; expected beef ${want.beef.onHand.toFixed(3)} (reserved ${want.beef.reserved.toFixed(3)}), buns ${want.buns.onHand} (reserved ${want.buns.reserved})`,
  );
}

function startWeb() {
  const child = spawn(process.execPath, [join(HERE, '..', 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--bypass-lock'], {
    cwd: join(HERE, '..'),
    env: { ...process.env, RELAY_API_BASE_URL: `http://127.0.0.1:${API_PORT}`, RELAY_WEB_PORT: String(WEB_PORT) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  return { child, log: () => log };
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

const findings = [];

/**
 * Measures what is on the screen right now, as rendered: every control a finger has to hit is at
 * least 44 by 44 CSS pixels, and every piece of text has at least 4.5:1 contrast against what is
 * behind it (3:1 for large text), the WCAG 2.1 AA levels. Disabled controls are exempt from
 * contrast, as in WCAG, but not from size.
 */
async function measure(page, screen) {
  const found = await page.evaluate(() => {
    const out = [];
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && r.bottom > 0 && r.top < innerHeight;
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

async function pair(page, code) {
  await page.goto(WEB);
  await id(page, 'pairing-code').fill(code);
  await id(page, 'pair-submit').click();
}

async function unlock(page, [name, pin]) {
  await id(page, `staff-${name}`).click();
  // The PIN goes in on the screen's own keys, as on a wall tablet.
  for (const digit of pin) await page.getByRole('button', { name: new RegExp(`(Digit|Dígito) ${digit}$`) }).click();
  await id(page, 'unlock').click();
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  say('== Starting the local stack on a fresh synthetic test database');
  await down({ keepDatabase: true });
  dropDatabase(DATABASE);
  dropDatabase(`${DATABASE}_ctl`);
  await up({ seed: true, database: DATABASE, controlDatabase: `${DATABASE}_ctl` });
  const web = startWeb();
  let browser;
  const errors = [];
  try {
    await waitForWeb();
    browser = await chromium.launch();
    const api = await ownerApi();
    const stations = await api.stations();
    const ticket = `7${String(Date.now() % 1000).padStart(3, '0')}`;
    const tablet = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true };
    const watch = (page, who) => {
      page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error' && !/Failed to load resource|ERR_|net::/.test(m.text())) errors.push(`${who}: ${m.text()}`);
      });
    };
    const line = await (await browser.newContext({ ...tablet, locale: 'en-US' })).newPage();
    const pass = await (await browser.newContext({ ...tablet, locale: 'en-US' })).newPage();
    watch(line, 'line');
    watch(pass, 'pass');

    say('== Pairing a line screen (Grill and Assembly) and a pass screen');
    await pair(line, await api.pairingCode(`Web line ${ticket}`, 'station', [stations.Grill, stations.Assembly]));
    await pair(pass, await api.pairingCode(`Web pass ${ticket}`, 'expediter'));
    await id(line, `staff-${FIXTURES.grill[0]}`).waitFor();
    check((await id(line, 'device-label').innerText()).includes('Grill'), 'the line screen says which stations it is paired to');
    check((await id(line, 'environment').innerText()).includes('synthetic'), 'the screen says the data is synthetic');
    await shot(line, '01-who-is-working');
    await measure(line, 'who is working');

    say('== A wrong PIN is refused');
    await id(line, `staff-${FIXTURES.grill[0]}`).click();
    await shot(line, '01b-pin');
    await measure(line, 'PIN keypad');
    for (const digit of '0000') await line.getByRole('button', { name: `Digit ${digit}` }).click();
    await id(line, 'unlock').click();
    await id(line, 'unlock-error').waitFor();
    check((await id(line, 'unlock-error').innerText()).includes('PIN'), 'a wrong PIN is refused in plain words');
    check((await id(line, 'lock-device').count()) === 0, 'a wrong PIN does not open the board');
    await line.getByRole('button', { name: 'Choose someone else' }).click();

    await unlock(line, FIXTURES.grill);
    await id(line, 'board-empty').waitFor();
    check((await id(line, 'board-title').innerText()).includes('Gary Grill'), 'the board names who is working');
    await unlock(pass, FIXTURES.expediter);
    await id(pass, 'board-title').waitFor();
    check((await id(pass, 'board-title').innerText()).startsWith('Pass'), 'the pass screen opens as the pass');

    const before = { beef: await api.stock('Ground beef'), buns: await api.stock('Burger buns') };
    say(`== Ticket ${ticket}: two burgers from the POS, with both screens already open`);
    await api.posSendTicket(ticket, '4', [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE' }]);

    // Both screens show it on their own: nobody reloads.
    const startBoth = id(line, `start-group-${ticket}-1`);
    await startBoth.waitFor();
    check(true, 'the ticket appears on the line screen without reloading');
    check((await startBoth.getAttribute('aria-label')) === 'Start 2 Burger', 'two identical burgers are one row with one Start');
    check((await id(line, 'totals-strip').innerText()).includes('Burger'), 'the totals strip adds up what is left to make');
    check((await id(line, 'announcement').innerText()).includes(ticket), 'a new ticket is announced for screen readers');
    await id(pass, `readiness-${ticket}`).waitFor();
    check((await id(pass, `readiness-${ticket}`).innerText()).includes('Missing'), 'the pass sees the ticket as Missing');
    const owed = await id(pass, `reasons-${ticket}`).innerText();
    check(owed.includes('2 Burger at Grill') && owed.includes('2 Burger at Assembly'), 'the pass sees which station owes what');
    check(await id(pass, `handoff-${ticket}`).isDisabled(), 'Hand off cannot be pressed yet');
    await expectStock(api, 'Released, nothing started', before, { beef: 0, buns: 0, beefReserved: 0.3, bunsReserved: 2 });
    await shot(line, '02-line-released');
    await shot(pass, '03-pass-missing');
    await measure(line, 'line, released');
    await measure(pass, 'pass, missing');

    say('== Grill taps Start by mistake and takes it back');
    await startBoth.click();
    const undoBoth = id(line, `undo-group-${ticket}-1`);
    await undoBoth.waitFor();
    check((await undoBoth.getAttribute('aria-label')) === 'Undo Start for 2 Burger', 'for a short time after Start the row offers Undo, beside Ready');
    await expectStock(api, 'Started by mistake', before, { beef: 0.3, buns: 2 });
    await shot(line, '02b-line-undo-offered');
    await measure(line, 'line, undo offered');
    await undoBoth.click();
    await startBoth.waitFor();
    check((await id(line, 'toast').innerText()).includes(`Start undone on ticket ${ticket}`), 'the undo is confirmed in words');
    await expectStock(api, 'Start undone: everything back, and held for the ticket again', before, { beef: 0, buns: 0, beefReserved: 0.3, bunsReserved: 2 });
    check((await id(pass, `reasons-${ticket}`).innerText()).includes('2 Burger at Grill'), 'the pass sees Grill owing both again');

    say('== Grill starts both with one tap');
    await startBoth.click();
    await id(line, `ready-group-${ticket}-1`).waitFor();
    await expectStock(api, 'Both started', before, { beef: 0.3, buns: 2 });
    await undoBoth.waitFor({ state: 'detached', timeout: 40_000 });
    check((await id(line, `ready-group-${ticket}-1`).count()) === 1, '30 seconds after Start the Undo offer is gone and Ready stays');
    await expectStock(api, 'After the offer ended the Start stands', before, { beef: 0.3, buns: 2 });

    say('== One is dropped: the cook reports it from the row');
    await id(line, `each-${ticket}-1`).click();
    await id(line, `mistake-${ticket}-1`).click();
    await id(line, 'mistake-choice-dropped').waitFor();
    check((await id(line, 'mistake-choice-guest_change').count()) === 0, 'a cook is offered the two mistakes a cook can report');
    await shot(line, '04-report-a-mistake');
    await measure(line, 'mistake sheet');
    await id(line, 'mistake-choice-dropped').click();
    await id(line, `start-${ticket}-1`).waitFor();
    await id(line, `ready-${ticket}-2`).waitFor();
    check((await id(line, 'toast').innerText()).includes(ticket), 'the remake is confirmed in words');
    await expectStock(api, 'One dropped, remake not started', before, { beef: 0.3, buns: 2, beefReserved: 0.15, bunsReserved: 1 });
    await shot(line, '05-remake-waiting');
    await measure(line, 'line, remake waiting');
    await id(line, `start-${ticket}-1`).click();
    // The remake keeps its own row, marked as a remake, next to the burger still cooking.
    await id(line, `ready-${ticket}-1`).waitFor();
    check((await id(line, `ticket-${ticket}`).innerText()).includes('Remake · Dropped'), 'the remake says why it is being made again');
    await expectStock(api, 'Remake started: three portions, never four', before, { beef: 0.45, buns: 3 });

    say('== Grill finishes; the pass follows without reloading');
    await id(line, `ready-${ticket}-1`).click();
    await id(line, `ready-${ticket}-2`).click();
    await id(line, `done-${ticket}-1`).waitFor();
    await id(line, `done-${ticket}-2`).waitFor();
    await pass.waitForFunction((t) => document.querySelector(`[data-testid="reasons-${t}"]`)?.textContent?.includes('Grill') === false, ticket);
    check((await id(pass, `reasons-${ticket}`).innerText()).includes('2 Burger at Assembly'), 'the pass now waits for Assembly only');

    say('== The cook locks the screen; Assembly unlocks it with their own PIN');
    await id(line, 'lock-device').click();
    await id(line, `staff-${FIXTURES.assembly[0]}`).waitFor();
    check((await id(line, `ticket-${ticket}`).count()) === 0, 'a locked screen shows no tickets');
    await unlock(line, FIXTURES.assembly);
    for (const n of [1, 2]) {
      await id(line, `start-${ticket}-${n}`).click();
      await id(line, `ready-${ticket}-${n}`).click();
      await id(line, `done-${ticket}-${n}`).waitFor();
    }
    await expectStock(api, 'Assembly done: starting a second station uses nothing more', before, { beef: 0.45, buns: 3 });

    say('== The pass hands off');
    await pass.waitForFunction((t) => document.querySelector(`[data-testid="readiness-${t}"]`)?.textContent?.includes('Ready to hand off'), ticket);
    await shot(pass, '06-pass-ready');
    await measure(pass, 'pass, ready');
    await id(pass, `handoff-${ticket}`).click();
    await id(pass, 'toast').waitFor();
    check((await id(pass, 'toast').innerText()).includes(ticket), 'the handoff is confirmed in words');
    await id(pass, 'handed-off-toggle').waitFor();
    await line.waitForFunction((t) => !document.querySelector(`[data-testid="ticket-${t}"]`), ticket);
    check(true, 'the handed-off ticket leaves the line screen on its own');
    await id(pass, 'handed-off-toggle').click();
    check((await id(pass, `handoffs-${ticket}`).innerText()).includes('Eli Expediter'), 'the pass keeps who handed it off');
    await expectStock(api, 'Handed off', before, { beef: 0.45, buns: 3 });

    say('== The server goes away and comes back');
    await stopService('api');
    await id(pass, 'connection-banner').waitFor({ timeout: 45_000 });
    check((await id(pass, 'connection-banner').innerText()).includes('Reconnecting'), 'the pass says its tickets may be out of date');
    await shot(pass, '07-pass-reconnecting');
    await measure(pass, 'pass, reconnecting');
    await startService('api');
    const later = `${Number(ticket) + 1}`;
    await api.posSendTicket(later, '9', [{ catalogId: 'itm_burger', qty: '1', hold: 'NONE' }]);
    await id(pass, `ticket-${later}`).waitFor({ timeout: 45_000 });
    await id(pass, 'connection-banner').waitFor({ state: 'detached', timeout: 45_000 });
    check(true, 'after the outage the pass catches up on its own and the notice goes away');
    await id(line, `start-${later}-1`).waitFor({ timeout: 45_000 });
    check((await id(line, `start-${later}-1`).getAttribute('aria-label')) === 'Start 1 Burger', 'the line screen catches up too (Assembly waits for Grill, so only Grill work shows a Start)') ;

    say('== The same line screen in Spanish, on a phone-sized browser');
    const spanish = await (await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, locale: 'es-US' })).newPage();
    watch(spanish, 'spanish');
    await pair(spanish, await api.pairingCode(`Web Spanish ${ticket}`, 'station', [stations.Grill]));
    await id(spanish, `staff-${FIXTURES.grill[0]}`).waitFor();
    check((await spanish.locator('h2').first().innerText()) === '¿Quién está trabajando?', 'the staff list reads in Spanish');
    await unlock(spanish, FIXTURES.grill);
    const empezar = id(spanish, `start-${later}-1`);
    await empezar.waitFor();
    check((await empezar.innerText()).includes('Empezar'), 'Start reads Empezar');
    check((await id(spanish, 'totals-strip').innerText()).toLowerCase().includes('por hacer'), 'the totals strip is titled Por hacer');
    check((await spanish.evaluate(() => document.documentElement.lang)) === 'es', 'the page declares Spanish to screen readers');
    check(await spanish.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'nothing overflows sideways on a phone');
    await shot(spanish, '08-spanish-phone');
    await measure(spanish, 'phone, Spanish');
    await empezar.click();
    const deshacer = id(spanish, `undo-${later}-1`);
    await deshacer.waitFor();
    check((await deshacer.innerText()).includes('Deshacer'), 'Undo reads Deshacer');
    check(await spanish.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Undo beside Ready still fits a phone');
    await shot(spanish, '08b-spanish-phone-undo');
    await measure(spanish, 'phone, Spanish, undo offered');
    await deshacer.click();
    await empezar.waitFor();
    check((await id(spanish, 'toast').innerText()).includes('Inicio deshecho'), 'the undo is confirmed in Spanish');

    say('== The same screens in dark mode');
    await line.emulateMedia({ colorScheme: 'dark' });
    await pass.emulateMedia({ colorScheme: 'dark' });
    await shot(line, '09-line-dark');
    await shot(pass, '10-pass-dark');
    await measure(line, 'line, dark');
    await measure(pass, 'pass, dark');

    check(findings.length === 0, `every control is at least 44 by 44 and all text meets WCAG AA contrast, on every screen measured${findings.length ? `: ${findings.join(' | ')}` : ''}`);
    check(errors.length === 0, `no errors in any browser console${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    writeFileSync(join(OUT, 'checkpoints.txt'), `${checkpoints.join('\n')}\n`);
    say(`\nPassed: ${checkpoints.length} checks. Screenshots and checkpoints: ${OUT}`);
  } catch (error) {
    say(`\nFAILED: ${error.message}`);
    if (errors.length) say(`Browser console: ${errors.join(' | ')}`);
    if (browser) {
      let n = 0;
      for (const context of browser.contexts()) for (const page of context.pages()) await page.screenshot({ path: join(OUT, `failure-${n++}.png`) }).catch(() => {});
    }
    process.exitCode = 1;
  } finally {
    await browser?.close();
    web.child.kill('SIGTERM');
    await down({ keepDatabase: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
