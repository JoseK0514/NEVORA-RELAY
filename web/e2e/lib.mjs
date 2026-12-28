// What the browser runs share: a stack of their own on a disposable test database, the server asked
// directly, checks that count, and the measuring of a screen as it is rendered.
//
// Each run takes its ports from the environment (RELAY_API_PORT, RELAY_SIM_PORT, RELAY_WEB_PORT) and
// its name from RELAY_STACK, so several can go at once: see check.mjs.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dropDatabase, ensureCluster, ROOT, urls } from '../../scripts/lib/pg.mjs';
import { API_PORT, down, farDayCutoff, up } from '../../scripts/lib/stack.mjs';
import { misfits } from './fit.mjs';

const playwright = createRequire(import.meta.url)('playwright');
const { Client } = createRequire(join(ROOT, 'backend', 'package.json'))('pg');
const HERE = dirname(fileURLToPath(import.meta.url));
const WEB_PORT = Number(process.env.RELAY_WEB_PORT ?? 4320);
export const API = `http://127.0.0.1:${API_PORT}/api/v1`;
export const WEB = `http://127.0.0.1:${WEB_PORT}`;
export const OWNER = `${WEB}/owner`;
export const TABLET = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true };
export const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };

export const checkpoints = [];
export const findings = [];
export const measured = [];
export const errors = [];
export const say = (text) => console.log(text);
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function check(condition, what) {
  if (!condition) throw new Error(`Check failed: ${what}`);
  checkpoints.push(what);
  say(`  ok  ${what}`);
}

export const id = (page, testId) => page.getByTestId(testId);
export const text = async (page, testId) => (await id(page, testId).innerText()).replace(/\s+/g, ' ').trim();

/** Reads until it gives what is wanted, for what arrives on its own. */
export async function eventually(read, wanted, what, timeout = 15_000) {
  const end = Date.now() + timeout;
  let last;
  do {
    last = await read().catch((error) => `(${error.message.split('\n')[0]})`);
    if (last === wanted) break;
    await sleep(150);
  } while (Date.now() < end);
  check(last === wanted, `${what}: ${last}${last === wanted ? '' : ` on screen, ${wanted} expected`}`);
}

export async function http(method, url, { token, body } = {}) {
  const response = await fetch(url, { method, headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${url} -> ${response.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/** Everything the server mailed to an address, newest first. It is read here and never from a page. */
export const mailTo = async (email) => (await http('GET', `http://127.0.0.1:${API_PORT + 3}/messages?to=${encodeURIComponent(email)}`)).messages;

/** The code of the newest message, once there are more messages than `before`. */
export async function codeFor(email, before = 0) {
  for (let i = 0; i < 100; i++) {
    const messages = await mailTo(email);
    if (messages.length > before) return messages[0].code;
    await sleep(100);
  }
  throw new Error(`No message came for ${email.split('@')[0]}`);
}

/** Collects what goes wrong inside a page. What the network does is not an error of the page. */
export function watch(page, who) {
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|ERR_|net::/.test(m.text())) errors.push(`${who}: ${m.text()}`);
  });
}

/**
 * Measures the whole page as rendered, or the sheet on top of it: every control is at least 44 by
 * 44 CSS pixels and has a name, all text has at least 4.5:1 contrast with what is behind it (3:1
 * for large text), the WCAG 2.1 AA levels, nothing is wider than the window, and there is one
 * main heading. The words in an empty
 * field count as text. Disabled controls are exempt from contrast, as in WCAG, but not from size.
 * `inView` leaves out what is scrolled away, for a board of any length.
 */
export async function measure(page, screen, { inView = false } = {}) {
  // Colours are read once an entrance or a press has finished.
  await sleep(350);
  measured.push(screen);
  const found = await page.evaluate((inView) => {
    const out = [];
    const visible = (el) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none' && (!inView || (r.bottom > 0 && r.top < innerHeight));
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
    for (const el of scope.querySelectorAll('input[placeholder], textarea[placeholder]')) {
      if (!visible(el) || el.value) continue;
      const ink = parse(getComputedStyle(el, '::placeholder').color);
      const ratio = Math.min(
        ...backdrops(el).map((bg) => {
          const [hi, lo] = [lum(over(ink, bg)), lum(bg)].sort((a, b) => b - a);
          return (hi + 0.05) / (lo + 0.05);
        }),
      );
      if (ratio < 4.5) out.push(`placeholder contrast ${ratio.toFixed(2)}:1: ${el.placeholder}`);
    }
    if (top && top.scrollWidth > top.clientWidth) out.push(`the sheet is ${top.scrollWidth - top.clientWidth}px wider than itself`);
    if (document.documentElement.scrollWidth > window.innerWidth) out.push(`page is ${document.documentElement.scrollWidth}px wide in a ${window.innerWidth}px window`);
    if (document.querySelectorAll('h1').length !== 1) out.push(`${document.querySelectorAll('h1').length} main headings`);
    return out;
  }, inView);
  // What is measured in passing, in the middle of a scroll, is not moved.
  if (!inView) found.push(...(await misfits(page)));
  for (const f of found) findings.push(`${screen}: ${f}`);
  say(`  measured ${screen}: ${found.length === 0 ? 'fine' : found.join(' | ')}`);
}

/** The testing tools' build, or, with RELAY_WEB_BUILD=release, the one that a restaurant would get. */
const RELEASE = process.env.RELAY_WEB_BUILD === 'release';

function startWeb() {
  return spawn(process.execPath, [join(HERE, '..', 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--mode', RELEASE ? 'production' : 'development', '--bypass-lock'], {
    cwd: join(HERE, '..'),
    env: { ...process.env, RELAY_API_BASE_URL: `http://127.0.0.1:${API_PORT}`, RELAY_WEB_PORT: String(WEB_PORT) },
    stdio: 'ignore',
  });
}

/**
 * Chromium, or the engine named in RELAY_BROWSER: `firefox` and `webkit` are Playwright's own builds
 * and have to be installed. RELAY_BROWSER_PATH is a Firefox as anybody has it, driven over WebDriver BiDi.
 */
const ENGINE = process.env.RELAY_BROWSER || 'chromium';
const STOCK = process.env.RELAY_BROWSER_PATH;

function launch() {
  if (!['chromium', 'firefox', 'webkit'].includes(ENGINE)) throw new Error(`RELAY_BROWSER is chromium, firefox or webkit, not ${ENGINE}.`);
  if (STOCK && ENGINE !== 'firefox') throw new Error('RELAY_BROWSER_PATH goes with RELAY_BROWSER=firefox.');
  return playwright[ENGINE].launch(STOCK ? { channel: 'moz-firefox', executablePath: STOCK } : {});
}

async function waitForWeb(child) {
  for (let i = 0; i < 60; i++) {
    if (child.exitCode !== null) throw new Error(`The web server stopped: is port ${WEB_PORT} already in use, or is there no build?`);
    try {
      if ((await fetch(WEB)).ok) return;
    } catch {
      // not up yet
    }
    await sleep(250);
  }
  throw new Error('The web server did not start.');
}

/** The database of the run that is going on. */
let running;

/**
 * A kitchen screen that nobody has touched for a while, without the wait: its session's last action
 * is moved back past the server's limit. The server finds out by itself, at its next heartbeat.
 */
export async function leaveAlone(person) {
  const db = new Client({ connectionString: urls(running).owner });
  await db.connect();
  try {
    const { rowCount } = await db.query(
      `UPDATE sessions SET last_active_at = now() - interval '16 minutes'
        WHERE kind = 'pin' AND revoked_at IS NULL AND user_id = (SELECT id FROM users WHERE display_name = $1)`,
      [person],
    );
    if (rowCount === 0) throw new Error(`${person} has no open kitchen screen`);
  } finally {
    await db.end();
  }
}

/**
 * Writes down each sound the page starts and each time it asks to keep the screen on or lets go.
 * The browser of these runs lets every page make a sound. A tablet's does not until the page is
 * touched, and again after a reload, so that rule is put in here.
 */
export const listen = (context) =>
  context.addInitScript(() => {
    window.heard = { tones: 0, awake: 0 };
    const tone = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function (...args) {
      window.heard.tones += 1;
      return tone.apply(this, args);
    };
    const state = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state').get;
    const resume = AudioContext.prototype.resume;
    const woken = new WeakSet();
    Object.defineProperty(AudioContext.prototype, 'state', {
      get() {
        return woken.has(this) ? state.call(this) : 'suspended';
      },
    });
    AudioContext.prototype.resume = async function () {
      if (!navigator.userActivation.hasBeenActive) return new Promise(() => {});
      woken.add(this);
      await resume.call(this);
      this.dispatchEvent(new Event('statechange'));
    };
    const request = async () => {
      window.heard.awake += 1;
      const lock = { released: false, release: async () => void (lock.released || ((lock.released = true), (window.heard.awake -= 1))) };
      window.heard.lock = lock;
      return lock;
    };
    Object.defineProperty(navigator, 'wakeLock', { value: { request }, configurable: true });
  });

/** A tablet whose own clock is wrong by this many minutes, as one that lost its power may be. */
export const clockOff = (context, minutes) =>
  context.addInitScript((ms) => {
    const now = Date.now.bind(Date);
    Date.now = () => now() + ms;
  }, minutes * 60_000);

/** The steps this page sends to the kitchen, from now on. */
export function sentBy(page) {
  const sent = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().endsWith('/commands')) sent.push(request.postDataJSON().type.replace('kitchen.', ''));
  });
  return sent;
}

/**
 * Taps one spot again and again, as a hurried hand does: at once, and at the moments when what the
 * first tap was for has just made room for something else.
 */
export async function hurriedTaps(page, control, { at = 0.2, after = [150, 300, 500] } = {}) {
  await control.scrollIntoViewIfNeeded();
  // It has been there for a while: a person sees it before they tap.
  await sleep(1000);
  const box = await control.boundingBox();
  const spot = [box.x + box.width * at, box.y + box.height / 2];
  const began = Date.now();
  await page.touchscreen.tap(...spot);
  for (const moment of after) {
    await sleep(Math.max(0, moment - (Date.now() - began)));
    await page.touchscreen.tap(...spot);
  }
}

/** Longer than the page waits for the second tap of a double tap (AGAIN_MS in src/ui/leaving.ts). */
const NEXT_TAP_MS = 450;

/**
 * Clicks no faster than a person where a sheet has just opened or closed. The page takes a click
 * within 0.4 seconds of the last one, on the same spot, for the end of a double tap that was not
 * meant for what came up there. Nobody sees a new sheet, reads it and answers it in that time; a
 * test does. What a hurried hand does is tested with `hurriedTaps`, which this leaves alone.
 */
async function clickLikeAPerson(browser) {
  const page = await browser.newPage();
  const locator = Object.getPrototypeOf(page.locator('html'));
  await page.close();
  const last = new WeakMap();
  const sheets = (on) => on.evaluate(() => [...document.querySelectorAll('dialog[open]')].map((d) => d.dataset.testid ?? d.className).join()).catch(() => '');
  for (const action of ['click', 'check', 'uncheck']) {
    const quick = locator[action];
    locator[action] = async function (...given) {
      const on = this.page();
      await this.waitFor({ timeout: given[0]?.timeout }).catch(() => {});
      const now = await sheets(on);
      const before = last.get(on);
      if (before && (before.sheets !== '' || now !== '')) await sleep(Math.max(0, NEXT_TAP_MS - (Date.now() - before.at)));
      const done = await quick.apply(this, given);
      last.set(on, { at: Date.now(), sheets: now });
      return done;
    };
  }
}

/**
 * Over WebDriver BiDi a field is not filled as a person fills it: its value is set from a script, which
 * React does not take for typing. So it is typed, key by key.
 */
async function typeLikeAPerson(browser) {
  const page = await browser.newPage();
  const locator = Object.getPrototypeOf(page.locator('html'));
  await page.close();
  locator.fill = async function (words) {
    await this.click();
    await this.selectText();
    const { keyboard } = this.page();
    await keyboard.press('Delete');
    await keyboard.type(words);
  };
}

// "Muestra cada porción" and "Muestra más de este plato" say that a button shows something: the verb, not a sample.
const PRACTICE = { en: /demo|sample|synthetic|simulat/i, es: /(?<!\p{L})(?:demo|muestra(?! cada porción| más de este plato)|prueba|sint[eé]tic|simulad)/iu };
/** What the page says, to the eye or to a screen reader, that would call the restaurant on it pretended. */
export async function calledPretend(page, language = 'en') {
  const said = await page.evaluate(() => {
    const out = [document.title];
    const all = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = all.nextNode(); node; node = all.nextNode()) if (!node.parentElement.closest('script, style')) out.push(node.textContent);
    for (const el of document.querySelectorAll('*')) for (const name of ['aria-label', 'aria-description', 'aria-valuetext', 'placeholder', 'title', 'alt']) if (el.getAttribute(name)) out.push(el.getAttribute(name));
    for (const el of document.querySelectorAll('input, textarea')) if (el.type !== 'password') out.push(el.value);
    return out.map((words) => words.replace(/\s+/g, ' ').trim()).filter(Boolean);
  });
  return [...new Set(said)].filter((words) => PRACTICE[language].test(words));
}

/** Where the keyboard is. */
export const focusOf = (page) => page.evaluate(() => document.activeElement?.dataset.testid ?? document.activeElement?.tagName);

/**
 * One run from an empty database to its verdict. `work` gets the browser and the folder for
 * pictures. A development stack on the same ports is stopped first and is not started again.
 */
export async function run({ name: given, database: base, seed = true, folders = [] }, work) {
  const name = `${given}${RELEASE ? '-release' : ''}${ENGINE === 'chromium' ? '' : `-${ENGINE}`}`;
  const database = RELEASE ? `${base}_release` : base;
  running = database;
  const out = join(HERE, 'out', name);
  rmSync(out, { recursive: true, force: true });
  for (const folder of ['', ...folders]) mkdirSync(join(out, folder), { recursive: true });
  say('== Starting the local stack on a fresh synthetic test database');
  await down({ keepDatabase: true });
  let web;
  let browser;
  // Stopped half way: the servers were started apart from this process and would stay behind.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      web?.kill('SIGTERM');
      void down({ keepDatabase: true }).finally(() => process.exit(130));
    });
  }
  try {
    // A run by itself may be the first to need PostgreSQL.
    ensureCluster();
    dropDatabase(database);
    dropDatabase(`${database}_ctl`);
    process.env.RELAY_SEED_DAY_CUTOFF ??= farDayCutoff();
    await up({ seed, database, controlDatabase: `${database}_ctl` });
    web = startWeb();
    await waitForWeb(web);
    say(`== Browser build: ${RELEASE ? 'release' : 'development, with the testing tools'}`);
    browser = await launch();
    say(`== ${ENGINE} ${browser.version()}`);
    await clickLikeAPerson(browser);
    if (STOCK) await typeLikeAPerson(browser);
    await work(browser, out);
    check(findings.length === 0, `on ${measured.length} screens and states every control is at least 44 by 44 and named, all text meets WCAG AA contrast, and nothing overflows${findings.length ? `: ${findings.join(' | ')}` : ''}`);
    check(errors.length === 0, `no errors in any browser console${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    writeFileSync(join(out, 'checkpoints.txt'), `${checkpoints.join('\n')}\n`);
    say(`\nPassed: ${checkpoints.length} checks. Screenshots and checkpoints: ${out}`);
  } catch (error) {
    say(`\nFAILED: ${error.message}`);
    if (findings.length) say(`Measured: ${findings.join('\n  ')}`);
    if (errors.length) say(`Browser console: ${errors.join(' | ')}`);
    let n = 0;
    for (const context of browser?.contexts() ?? []) for (const page of context.pages()) await page.screenshot({ path: join(out, `failure-${n++}.png`) }).catch(() => {});
    process.exitCode = 1;
  } finally {
    await browser?.close();
    web?.kill('SIGTERM');
    await down({ keepDatabase: true });
  }
}

// ---- What the two runs that follow one owner through the whole product share

/** The server as one signed-in owner sees it, for the place whose name is given. */
export async function ownerServer(person) {
  const { token } = await http('POST', `${API}/auth/signin`, { body: person });
  const session = () => http('GET', `${API}/session`, { token });
  const at = async (businessName) => {
    const business = (await session()).businesses.find((b) => b.name === businessName);
    if (!business) throw new Error(`The server has no restaurant called ${businessName}`);
    const base = `${API}/locations/${business.locations[0].id}`;
    const get = (path) => http('GET', `${base}${path}`, { token });
    return {
      locationId: business.locations[0].id,
      get,
      command: async (type, payload) => (await http('POST', `${base}/commands`, { token, body: { commandId: crypto.randomUUID(), type, payload } })).result,
      async stock(name) {
        const row = (await get('/inventory')).ingredients.find((i) => i.name === name);
        return row ? { onHand: Number(row.onHand), reserved: Number(row.reserved) } : null;
      },
    };
  };
  return { session, at };
}

/** Sets a PIN on the owner's own screen, pairs a kitchen screen for the given stations and unlocks it with that PIN. */
export async function openKitchenScreen(browser, page, { name, stations, pin }) {
  await page.goto(`${OWNER}/setup/pin`);
  await id(page, 'pin-field').fill(pin);
  await id(page, 'pin-again').fill(pin);
  await id(page, 'pin-save').click();
  await id(page, 'pin-saved').waitFor();
  await page.goto(`${OWNER}/setup/team`);
  await id(page, 'pair-device').click();
  // One tap on a station makes the code. Several are chosen first.
  if (stations.length === 1) await id(page, `screen-${stations[0]}`).click();
  else {
    await id(page, 'screen-several').click();
    for (const station of stations) await id(page, 'pair-sheet').getByLabel(station, { exact: true }).check();
    await id(page, 'screen-several-create').click();
  }
  await id(page, 'code-sheet').waitFor();
  const code = await text(page, 'one-time-code');
  await id(page, 'code-done').click();
  const line = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(line, `${stations.join(' + ')} screen`);
  await line.goto(WEB);
  await id(line, 'pairing-code').fill(code);
  await id(line, 'pair-submit').click();
  await id(line, `staff-${name}`).click();
  for (const digit of pin) await line.getByRole('button', { name: `Digit ${digit}` }).click();
  await id(line, 'unlock').click();
  await id(line, 'board-title').waitFor();
  return line;
}

const round = (n) => Math.round(n * 1000) / 1000;

/**
 * The core rule, worked by hand on a kitchen screen: a ticket's two burgers are started, one is
 * dropped and made again, and each step is compared with the server's stock. Two and one is three
 * portions, never four.
 */
export async function twoBurgersAndAReplacement(line, server, ticket, { beef, buns, perBurger }) {
  const before = { beef: await server.stock(beef), buns: await server.stock(buns) };
  const used = (portions, waiting, what) =>
    eventually(
      async () => {
        const now = { beef: await server.stock(beef), buns: await server.stock(buns) };
        return `${round(before.beef.onHand - now.beef.onHand)} of ${beef}, ${before.buns.onHand - now.buns.onHand} of ${buns}, ${before.buns.reserved - now.buns.reserved} no longer held`;
      },
      `${round(portions * perBurger)} of ${beef}, ${portions} of ${buns}, ${2 - waiting} no longer held`,
      `${what}, used according to the server`,
    );
  await used(0, 2, 'before anyone starts');
  await id(line, `start-group-${ticket}-1`).click();
  await used(2, 0, 'both burgers started');
  await id(line, `each-${ticket}-1`).click();
  await id(line, `mistake-${ticket}-1`).click();
  await id(line, 'mistake-choice-dropped').click();
  await id(line, `start-${ticket}-1`).waitFor();
  await used(2, 1, 'one dropped, its replacement not started');
  await id(line, `start-${ticket}-1`).click();
  await used(3, 0, 'the replacement started: three portions, never four');
  await id(line, `ready-${ticket}-1`).click();
  await id(line, `ready-${ticket}-2`).click();
  await id(line, `done-${ticket}-2`).waitFor();
  await used(3, 0, 'all ready: still three portions');
}
