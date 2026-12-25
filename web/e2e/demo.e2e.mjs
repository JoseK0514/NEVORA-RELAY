#!/usr/bin/env node
// The demo restaurant (relay_test_webdemo): opened by someone without a restaurant, used to train,
// started over, left for a real restaurant and opened again from it.
//
//   npm run build:development && npm run e2e:demo
import { join } from 'node:path';
import { API, check, eventually, http, id, measure, openKitchenScreen, OWNER, ownerServer, PHONE, run, say, sleep, TABLET, text, twoBurgersAndAReplacement, watch } from './lib.mjs';

const PERSON = { email: 'dana@demo.example.test', password: 'synthetic-demo-owner' };
const NAME = 'Dana Demo';
const DEMO = 'Demo restaurant';
const OWN = 'Synthetic Diner';
const MANAGER = { email: 'mina@demo.example.test', password: 'synthetic-demo-manager' };
const HERS = 'Synthetic Bakery';
let OUT;

const same = (shown, wanted, what) => check(shown === wanted, `${what}: ${shown}${shown === wanted ? '' : `, ${wanted} expected`}`);
const at = (page, address) => page.waitForURL(`${OWNER}${address}`);
const settled = (page) => page.waitForFunction(() => document.querySelector('h1') && !document.querySelector('.loading, .brand-wait, .spinner, [data-earlier]'));
const go = async (page, address) => {
  await page.goto(`${OWNER}${address}`);
  await settled(page);
};
const shot = async (page, name) => {
  await sleep(450);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
};
const place = (page) => page.locator('.o-place strong').innerText();
const label = (page) => page.locator('[data-testid="demo-label"]:visible');

async function signIn(page, who) {
  await id(page, 'signin-email').fill(who.email);
  await id(page, 'signin-password').fill(who.password);
  await id(page, 'signin-submit').click();
  await id(page, 'today').waitFor();
}

/** Every owner screen of the demo that has something to show. */
const SCREENS = ['/today', '/today/completed', '/orders', '/overview', '/days', '/kitchen', '/inventory', '/recipes', '/setup', '/setup/menu', '/setup/categories', '/setup/stations', '/setup/recipes', '/setup/opening-count', '/setup/team', '/setup/devices', '/setup/pin', '/setup/restaurant', '/setup/problems', '/setup/audit', '/setup/export', '/setup/recovery', '/setup/nothing-here'];

async function everyScreen(browser, shape, name) {
  const page = await (await browser.newContext({ ...shape, locale: 'en-US' })).newPage();
  watch(page, name);
  await page.goto(`${OWNER}/today`);
  await id(page, 'signin-email').fill(PERSON.email);
  await id(page, 'signin-password').fill(PERSON.password);
  await id(page, 'signin-submit').click();
  await id(page, 'today').waitFor();
  const missing = [];
  for (const address of SCREENS) {
    await go(page, address);
    if ((await label(page).count()) !== 1) missing.push(address);
  }
  same(missing.join(', ') || 'none', 'none', `on a ${name}, screens of the demo that don’t say so, of ${SCREENS.length}`);
  for (const address of ['/today', '/setup', '/kitchen']) {
    await go(page, address);
    if (address === '/kitchen') await page.locator('[data-testid^="ticket-"]').first().waitFor();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await measure(page, `demo ${address.slice(1)}, ${name}, ${colorScheme}`);
      await shot(page, `screens/${address.slice(1)}-${name}-${colorScheme}`);
    }
  }
  await page.context().close();
}

await run({ name: 'demo', database: 'relay_test_webdemo', seed: false, folders: ['screens'] }, async (browser, out) => {
  OUT = out;
  const page = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(page, 'owner');

  say('== Someone without a restaurant looks around first');
  await page.goto(OWNER);
  await id(page, 'go-signup').click();
  await id(page, 'signup-name').fill(NAME);
  await id(page, 'signup-email').fill(PERSON.email);
  await id(page, 'signup-password').fill(PERSON.password);
  await id(page, 'signup-submit').click();
  await id(page, 'recovery-saved').click();
  await id(page, 'open-demo').waitFor();
  same(await page.getByTestId('open-demo').locator('.o-row-title').innerText(), 'Try the demo restaurant', 'the offer');
  await shot(page, '01-offer');
  await measure(page, 'the offer');
  await id(page, 'open-demo').click();
  await id(page, 'today').waitFor({ timeout: 40_000 });
  same(await place(page), DEMO, 'the open restaurant');
  check(await label(page).isVisible(), 'the screen says it is a demo');
  const person = await ownerServer(PERSON);
  let server = await person.at(DEMO);
  await eventually(async () => (await server.get('/orders')).orders.length, 2, 'sample orders waiting when it opens');

  say('== What does not belong in a demo is not there');
  await settled(page);
  same(await id(page, 'overview-setup').count(), 0, 'setup rows on Today');
  same(await id(page, 'today-pos').count(), 0, 'POS rows on Today');
  check((await id(page, 'today-headline').innerText()).includes('Nothing needs you right now'), 'with nothing late, open or broken, Today says so in one calm sentence');
  await go(page, '/setup');
  for (const row of ['add-location', 'more-setup', 'more-integration', 'more-simpos', 'open-demo']) same(await id(page, row).count(), 0, `“${row}” rows in Setup`);
  await go(page, '/overview');
  same(await page.getByRole('heading', { name: 'POS', exact: true }).count(), 0, 'POS sections on Right now');
  same(await id(page, 'overview-setup').count(), 0, 'setup rows on Right now');
  await go(page, '/setup/pos');
  await id(page, 'not-in-demo').waitFor();
  check(true, 'the POS address says it is not in the demo');

  say('== Sample orders from Today, Setup and Kitchen');
  for (const [address, button, number] of [['/today', 'demo-send', '103'], ['/setup', 'demo-send', '104'], ['/kitchen', 'demo-send-kitchen', '105']]) {
    await go(page, address);
    await id(page, button).click();
    await id(page, 'toast').filter({ hasText: `Sample order ${number} is on its way to the kitchen` }).waitFor();
    check(true, `sent from ${address}: order ${number}`);
  }
  await id(page, 'ticket-105').waitFor();
  check(true, 'and it appears on the open board without reloading');
  await shot(page, '02-kitchen');

  say('== Training: two burgers and a replacement on a paired kitchen screen');
  const line = await openKitchenScreen(browser, page, { name: NAME, label: 'Training tablet', stations: ['Grill'], pin: '7351' });
  await id(line, 'start-group-101-1').waitFor();
  await go(page, '/inventory');
  await id(page, 'ingredient-Ground beef').click();
  await twoBurgersAndAReplacement(line, server, '101', { beef: 'Ground beef', buns: 'Burger buns', perBurger: 0.15 });
  await eventually(() => text(page, 'stock-on-hand'), 'On hand 5.550 kg', 'beef on the open screen: 6 less three portions, never four');

  say('== Every screen says it is a demo, on a tablet and on a phone');
  await Promise.all([everyScreen(browser, TABLET, 'tablet'), everyScreen(browser, PHONE, 'phone')]);

  say('== The board fills up, and the server says so');
  let refused = null;
  for (let i = 0; i < 12 && !refused; i++) refused = await server.command('demo.sendOrder', {}).then(() => null, (e) => e.message);
  await go(page, '/today');
  await id(page, 'demo-send').click();
  await id(page, 'refusal').waitFor();
  check((await text(page, 'refusal')).includes('12 sample orders are already open'), 'one order too many is refused in plain words');
  await measure(page, 'too many sample orders');
  await id(page, 'refusal').getByRole('button', { name: 'OK' }).click();

  say('== Starting over, with the demo open in another window too');
  const other = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(other, 'the other window');
  await other.goto(OWNER);
  await signIn(other, PERSON);
  await id(other, 'tab-inventory').click();
  await id(other, 'ingredient-Ground beef').click();
  await id(other, 'stock-on-hand').waitFor();
  await go(page, '/setup');
  await id(page, 'demo-start-over').click();
  await id(page, 'confirm').waitFor();
  await shot(page, '03-start-over');
  await measure(page, 'start over');
  await id(page, 'confirm').getByRole('button', { name: 'Cancel' }).click();
  same((await person.at(DEMO)).locationId, server.locationId, 'after Cancel the demo is the same one');
  await id(page, 'demo-start-over').click();
  await id(page, 'confirm-yes').click();
  await at(page, '/today');
  await settled(page);
  const fresh = await person.at(DEMO);
  check(fresh.locationId !== server.locationId, 'starting over opens a new demo');
  server = fresh;
  same((await server.stock('Ground beef')).onHand, 6, 'beef on its shelf');
  await eventually(async () => (await server.get('/orders')).orders.length, 2, 'orders in it');
  await id(page, 'tab-inventory').click();
  check((await text(page, 'ingredient-Ground beef')).includes('On hand 6.000 kg'), 'the screen shows the full shelf, not the old one');
  await id(line, 'pairing-code').waitFor({ timeout: 45_000 });
  check(true, 'the screen paired to the old demo is unpaired');
  await line.context().close();
  await at(other, '/today');
  await settled(other);
  same(await place(other), DEMO, 'the other window, still signed in, is in');
  await eventually(() => other.evaluate(() => sessionStorage.getItem('relay.owner.place')), server.locationId, 'and that is the new demo');
  await id(other, 'tab-inventory').click();
  check((await text(other, 'ingredient-Ground beef')).includes('On hand 6.000 kg'), 'with the full shelf');
  await sleep(2500);
  same(await id(other, 'connection-banner').count(), 0, 'notices that it is reconnecting');
  await other.context().close();

  say('== On to a real restaurant');
  await go(page, '/setup');
  same(await id(page, 'demo-leave').count(), 0, 'without one of their own there is none to go to');
  await id(page, 'demo-create-own').click();
  await id(page, 'own-restaurant-sheet').waitFor();
  await measure(page, 'your restaurant, from the demo');
  await id(page, 'business-name').fill(OWN);
  await id(page, 'location-name').fill('Main kitchen');
  await shot(page, '04-own-restaurant');
  await id(page, 'sheet-confirm').click();
  await at(page, '/today');
  await eventually(() => place(page), OWN, 'the open restaurant');
  same(await label(page).count(), 0, 'demo labels in a real restaurant');
  await settled(page);
  same(await id(page, 'overview-setup').count(), 1, 'its setup row on Today');

  say('== Back and forth, and what opens first');
  await go(page, '/setup');
  same(await id(page, 'open-demo').locator('.o-row-title').innerText(), 'Open the demo restaurant', 'the offer in a real restaurant');
  await id(page, 'open-demo').click();
  await at(page, '/today');
  await eventually(() => place(page), DEMO, 'the open restaurant');
  same((await person.at(DEMO)).locationId, server.locationId, 'the demo opened is the one left before');
  await go(page, '/setup');
  same(await id(page, 'demo-leave').locator('.o-row-title').innerText(), `Go to ${OWN}`, 'the way to the real restaurant');
  await id(page, 'demo-leave').click();
  await eventually(() => place(page), OWN, 'the open restaurant');
  const anew = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(anew, 'signing in anew');
  await anew.goto(OWNER);
  await id(anew, 'signin-email').fill(PERSON.email);
  await id(anew, 'signin-password').fill(PERSON.password);
  await id(anew, 'signin-submit').click();
  await id(anew, 'today').waitFor();
  same(await place(anew), OWN, 'signing in opens the real restaurant before the demo');
  await anew.context().close();

  say('== Someone removed from one restaurant stays signed in to their own');
  const own = await person.at(OWN);
  const invited = await own.command('access.invite', { email: MANAGER.email, displayName: 'Mina Manager', role: 'manager' });
  const { token } = await http('POST', `${API}/auth/invitations/redeem`, { body: { code: invited.shownOnce.code, password: MANAGER.password } });
  await http('POST', `${API}/businesses`, { token, body: { businessName: HERS, locationName: 'Main kitchen', timezone: 'UTC' } });
  const manager = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(manager, 'manager');
  await manager.goto(OWNER);
  await signIn(manager, MANAGER);
  // Whichever of the two opens first, the one they will lose is the one on screen.
  await manager.evaluate((where) => sessionStorage.setItem('relay.owner.place', where), own.locationId);
  await go(manager, '/orders');
  await eventually(() => place(manager), OWN, 'the open restaurant');
  const signedIn = await manager.evaluate(() => sessionStorage.getItem('relay.owner'));
  const member = (await own.get('/team')).members.find((m) => m.displayName === 'Mina Manager');
  await own.command('access.revokeMember', { membershipId: member.membershipId, reason: 'Moved to another restaurant' });
  await eventually(() => place(manager), HERS, 'the open restaurant after they were removed');
  await at(manager, '/today');
  await settled(manager);
  same((await manager.evaluate(() => sessionStorage.getItem('relay.owner'))) === signedIn, true, 'the sign-in is the same one');
  await sleep(2500);
  same(await id(manager, 'connection-banner').count(), 0, 'notices that it is reconnecting');
  await shot(manager, '05-removed-from-one');
  await manager.context().close();
});
