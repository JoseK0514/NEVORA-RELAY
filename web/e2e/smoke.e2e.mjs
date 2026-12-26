#!/usr/bin/env node
// The shortest way through both sides of Relay, for browsers other than the one the long runs use
// (relay_test_websmoke): a kitchen screen is paired and unlocked and makes a ticket, and an owner signs
// in and looks at Today, the orders and a sheet.
//
//   npm run build:development && RELAY_BROWSER=firefox npm run e2e:smoke       (or webkit, or nothing for Chromium)
//
// Playwright's Firefox and WebKit have to be installed. See "Browsers" in web/README.md.
import { join } from 'node:path';
import { API, check, eventually, http, id, measure, openKitchenScreen, OWNER, run, say, sleep, text, watch } from './lib.mjs';

const HARBOR = { email: 'owner@harbor.example.test', password: 'relay-demo-2026' };
const PIN = '2468';
const TICKET = '7101';
// Not every engine can pretend to be a phone, but every one has a narrow window.
const WIDE = { viewport: { width: 1180, height: 820 }, locale: 'en-US' };
const NARROW = { viewport: { width: 390, height: 844 }, locale: 'en-US' };

await run({ name: 'smoke', database: 'relay_test_websmoke' }, async (browser, out) => {
  const look = async (page, name) => {
    await sleep(450);
    await page.screenshot({ path: join(out, `${name}.png`) });
    await measure(page, name);
  };
  const signIn = async (screen, who) => {
    const page = await (await browser.newContext(screen)).newPage();
    watch(page, who);
    await page.goto(OWNER);
    await id(page, 'signin-email').fill(HARBOR.email);
    await id(page, 'signin-password').fill(HARBOR.password);
    await id(page, 'signin-submit').click();
    await id(page, 'today').waitFor();
    return page;
  };

  say('== An owner signs in');
  const owner = await signIn(WIDE, 'owner');
  check((await owner.evaluate(() => [sessionStorage.getItem('relay.owner') !== null, localStorage.getItem('relay.owner') !== null].join())) === 'true,false', 'the sign-in is kept for this tab');
  await look(owner, 'today');

  say('== A kitchen screen is paired and unlocked, and makes a ticket');
  const line = await openKitchenScreen(browser, owner, { name: 'Olivia Owner', label: 'Smoke line', stations: ['Grill'], pin: PIN });
  await look(line, 'board-empty');
  const { token } = await http('POST', `${API}/auth/signin`, { body: HARBOR });
  const { businesses } = await http('GET', `${API}/session`, { token });
  const at = `${API}/locations/${businesses[0].locations[0].id}`;
  await http('POST', `${at}/dev/simpos/orders`, { token, body: { ticket: TICKET, table: '5', items: [{ catalogId: 'itm_burger', qty: '1', hold: 'NONE', note: 'No onions' }] } });
  await id(line, `start-${TICKET}-1`).waitFor();
  check(true, 'the ticket arrives by itself');
  await look(line, 'ticket');
  await id(line, `start-${TICKET}-1`).click();
  await id(line, `ready-${TICKET}-1`).waitFor();
  await look(line, 'started');
  await id(line, `ready-${TICKET}-1`).click();
  await eventually(async () => (await http('GET', `${at}/board`, { token })).orders.find((o) => o.displayReference === TICKET)?.portions[0].tasks.filter((t) => t.state === 'ready').length, 1, 'tasks ready at the server');

  say('== The owner sees it among the orders, and opens a sheet');
  await owner.goto(`${OWNER}/orders`);
  await owner.locator('[data-testid^="order-"]').filter({ hasText: TICKET }).waitFor();
  await look(owner, 'orders');
  await owner.goto(`${OWNER}/setup/team`);
  await id(owner, 'invite-person').click();
  await id(owner, 'invite-sheet').waitFor();
  await look(owner, 'sheet');
  await owner.keyboard.press('Escape');
  await id(owner, 'invite-sheet').waitFor({ state: 'detached' });
  check(true, 'Escape closes the sheet');

  say('== The same on a narrow window');
  const phone = await signIn(NARROW, 'narrow');
  await look(phone, 'today-narrow');
  await phone.goto(`${OWNER}/orders`);
  await phone.locator('[data-testid^="order-"]').filter({ hasText: TICKET }).waitFor();
  await look(phone, 'orders-narrow');
  check((await text(phone, 'tab-setup')) === 'Setup', 'the tabs are there');
});
