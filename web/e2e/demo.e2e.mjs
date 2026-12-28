#!/usr/bin/env node
// The practice kitchen (relay_test_webdemo): opened by someone without a restaurant, used to train,
// started over, left for a real restaurant and opened again from it.
//
//   npm run build:development && npm run e2e:demo
import { join } from 'node:path';
import { API, calledPretend, check, eventually, http, id, measure, openKitchenScreen, OWNER, ownerServer, PHONE, run, say, sleep, TABLET, text, twoBurgersAndAReplacement, watch } from './lib.mjs';

const PERSON = { email: 'dana@practice.example.test', password: 'dana-practice-owner' };
const NAME = 'Dana Diaz';
/** What the server calls it, and what the screens do. */
const DEMO = 'Demo restaurant';
const SHOWN = 'Relay Kitchen';
const OWN = 'Corner Diner';
const MANAGER = { email: 'mina@practice.example.test', password: 'mina-practice-manager' };
const HERS = 'Mina’s Bakery';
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

async function signIn(page, who) {
  await id(page, 'signin-email').fill(who.email);
  await id(page, 'signin-password').fill(who.password);
  await id(page, 'signin-submit').click();
  await id(page, 'today').waitFor();
}

/** Notes whose page is on screen each time one is turned: that is the picture the browser keeps of it. */
const turnsFrom = (page) => page.evaluate(() => {
  window.leaving = [];
  const start = document.startViewTransition.bind(document);
  document.startViewTransition = (update) => {
    window.leaving.push(`${document.querySelector('.o-place strong')?.innerText} · ${document.querySelector('h1')?.innerText}`);
    return start(update);
  };
});

/** Every owner screen of the practice kitchen that has something to show. */
const SCREENS = ['/today', '/today/completed', '/orders', '/today/report', '/overview', '/kitchen', '/inventory', '/recipes', '/setup', '/menu', '/setup/stations', '/menu?show=without-recipe', '/setup/opening-count', '/setup/more', '/setup/account', '/setup/team', '/setup/email', '/setup/password', '/setup/recovery-code', '/setup/sign-ins', '/setup/pin', '/setup/restaurant', '/setup/problems', '/setup/audit', '/setup/export', '/setup/recovery', '/setup/nothing-here'];

async function everyScreen(browser, shape, name, order, language = 'en') {
  const page = await (await browser.newContext({ ...shape, locale: language === 'es' ? 'es-MX' : 'en-US' })).newPage();
  watch(page, name);
  await page.goto(`${OWNER}/today`);
  await id(page, 'signin-email').fill(PERSON.email);
  await id(page, 'signin-password').fill(PERSON.password);
  await id(page, 'signin-submit').click();
  await id(page, 'today').waitFor();
  const pretend = [];
  const screens = [...SCREENS, order];
  for (const address of screens) {
    await go(page, address);
    for (const words of await calledPretend(page, language)) pretend.push(`${address} “${words}”`);
  }
  same(pretend.join(', ') || 'none', 'none', `on a ${name}, words for something pretended on ${screens.length} screens of the practice kitchen${language === 'es' ? ', in Spanish' : ''}`);
  if (language === 'es') return page.context().close();
  for (const address of ['/today', '/setup', '/kitchen']) {
    await go(page, address);
    if (address === '/kitchen') await page.locator('[data-testid^="ticket-"]').first().waitFor();
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme });
      await measure(page, `practice kitchen ${address.slice(1)}, ${name}, ${colorScheme}`);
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
  await id(page, 'signin-submit').waitFor();
  same((await calledPretend(page)).join(', ') || 'none', 'none', 'words for something pretended on the sign-in page');
  await id(page, 'go-signup').click();
  await id(page, 'signup-name').fill(NAME);
  await id(page, 'signup-email').fill(PERSON.email);
  await id(page, 'signup-password').fill(PERSON.password);
  await id(page, 'signup-submit').click();
  await id(page, 'recovery-saved').click();
  await id(page, 'open-demo').waitFor();
  same(await page.getByTestId('open-demo').locator('.o-row-title').innerText(), 'Try a practice kitchen', 'the offer');
  same((await calledPretend(page)).join(', ') || 'none', 'none', 'words for something pretended beside the offer');
  await shot(page, '01-offer');
  await measure(page, 'the offer');
  await id(page, 'open-demo').click();
  await id(page, 'today').waitFor({ timeout: 40_000 });
  same(await place(page), SHOWN, 'the open restaurant');
  const person = await ownerServer(PERSON);
  let server = await person.at(DEMO);
  await eventually(async () => (await server.get('/orders')).orders.length, 2, 'orders waiting when it opens');

  say('== What does not belong in a practice kitchen is not there');
  await settled(page);
  same(await id(page, 'overview-setup').count(), 0, 'setup rows on Today');
  same(await id(page, 'today-pos').count(), 0, 'POS rows on Today');
  same((await text(page, 'today-calm')).trim(), 'Nothing needs your attention right now.', 'with nothing late, open or broken, Today says so in one calm sentence');
  await go(page, '/setup');
  for (const address of ['/setup', '/setup/more', '/setup/restaurant']) {
    await go(page, address);
    for (const row of ['add-location', 'more-setup', 'more-integration', 'more-simpos', 'more-support', 'open-demo']) same(await id(page, row).count(), 0, `“${row}” rows in ${address}`);
  }
  await go(page, '/overview');
  same(await page.getByRole('heading', { name: 'POS', exact: true }).count(), 0, 'POS sections on Right now');
  same(await id(page, 'overview-setup').count(), 0, 'setup rows on Right now');
  await go(page, '/setup/pos');
  await id(page, 'not-in-demo').waitFor();
  check((await page.locator('h1').innerText()).trim() === 'Nothing to do here', 'the POS address says there is nothing to do');

  say('== Orders sent from Today, Setup and Kitchen');
  for (const [address, button, number] of [['/today', 'demo-send', '103'], ['/setup', 'demo-send', '104'], ['/kitchen', 'demo-send-kitchen', '105']]) {
    await go(page, address);
    await id(page, button).click();
    await id(page, 'toast').filter({ hasText: `Order ${number} is on its way to the kitchen` }).waitFor();
    check(true, `sent from ${address}: order ${number}`);
  }
  await id(page, 'ticket-105').waitFor();
  check(true, 'and it appears on the open board without reloading');
  await shot(page, '02-kitchen');

  say('== Training: two burgers and a replacement on a paired kitchen screen');
  const line = await openKitchenScreen(browser, page, { name: NAME, stations: ['Grill'], pin: '7351' });
  await id(line, 'start-group-101-1').waitFor();
  same((await calledPretend(line)).join(', ') || 'none', 'none', 'words for something pretended on the kitchen screen');
  await go(page, '/inventory');
  await id(page, 'ingredient-Ground beef').click();
  await twoBurgersAndAReplacement(line, server, '101', { beef: 'Ground beef', buns: 'Burger buns', perBurger: 0.15 });
  await eventually(() => text(page, 'stock-on-hand'), 'On hand 5.55 kg', 'beef on the open screen: 6 less three portions, never four');

  say('== No screen calls it anything pretended, on a tablet, on a phone and in Spanish');
  const order = `/orders/${(await server.get('/orders')).orders[0].id}`;
  await Promise.all([everyScreen(browser, TABLET, 'tablet', order), everyScreen(browser, PHONE, 'phone', order), everyScreen(browser, PHONE, 'phone', order, 'es')]);
  await go(page, order);
  same((await id(page, 'order-items').count()) - (await id(page, 'order-pos-record').count()), 1, 'an order shows its items and no POS record');

  say('== A setting changed here leaves its names alone');
  await go(page, '/setup/restaurant');
  await id(page, 'target-more').click();
  await id(page, 'save-settings').click();
  await id(page, 'settings-saved').waitFor();
  const kept = (await person.session()).businesses.find((b) => b.name === DEMO).locations[0];
  same(`${kept.name}, ${kept.targetTicketMinutes} min`, 'Sample kitchen, 11 min', 'what the server keeps');

  say('== The board fills up, and the server says so');
  let refused = null;
  for (let i = 0; i < 12 && !refused; i++) refused = await server.command('demo.sendOrder', {}).then(() => null, (e) => e.message);
  await go(page, '/today');
  await id(page, 'demo-send').click();
  await id(page, 'refusal').waitFor();
  check((await text(page, 'refusal')).includes('The kitchen has 12 open orders. Finish one, then send another.') && (await calledPretend(page)).length === 0, 'one order too many is refused in plain words');
  await measure(page, 'too many orders');
  await id(page, 'refusal').getByRole('button', { name: 'OK' }).click();

  say('== Resetting it while it is open in another window too');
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
  await measure(page, 'reset');
  const asked = await text(page, 'confirm');
  check(asked.includes('Reset this kitchen?') && asked.includes('Current tickets, changes and paired devices are removed.'), 'it says what goes');
  await id(page, 'confirm').getByRole('button', { name: 'Cancel' }).click();
  same((await person.at(DEMO)).locationId, server.locationId, 'after Cancel it is the same one');
  await id(page, 'demo-start-over').click();
  await id(page, 'confirm-yes').click();
  await at(page, '/today');
  await settled(page);
  const fresh = await person.at(DEMO);
  check(fresh.locationId !== server.locationId, 'a reset opens a new one');
  server = fresh;
  same((await server.stock('Ground beef')).onHand, 6, 'beef on its shelf');
  await eventually(async () => (await server.get('/orders')).orders.length, 2, 'orders in it');
  await id(page, 'tab-inventory').click();
  check((await text(page, 'ingredient-Ground beef')).startsWith('Ground beef 6 kg on hand'), 'the screen shows the full shelf, not the old one');
  await id(line, 'pairing-code').waitFor({ timeout: 45_000 });
  check(true, 'the screen paired to the old one is unpaired');
  await shot(line, '03-pairing');
  await measure(line, 'pairing a screen');
  await id(line, 'go-code').click();
  await line.waitForURL(`${OWNER}/code`);
  check(true, 'someone with a code of any kind finds the way from the plain address');
  await line.context().close();
  await at(other, '/today');
  await settled(other);
  same(await place(other), SHOWN, 'the other window, still signed in, is in');
  await eventually(() => other.evaluate(() => sessionStorage.getItem('relay.owner.place')), server.locationId, 'and that is the new one');
  await id(other, 'tab-inventory').click();
  check((await text(other, 'ingredient-Ground beef')).startsWith('Ground beef 6 kg on hand'), 'with the full shelf');
  await sleep(2500);
  same(await id(other, 'connection-banner').count(), 0, 'notices that it is reconnecting');
  await other.context().close();

  say('== On to a real restaurant');
  await go(page, '/setup');
  same(await id(page, 'demo-leave').count(), 0, 'without one of their own there is none to go to');
  await id(page, 'demo-create-own').click();
  await id(page, 'own-restaurant-sheet').waitFor();
  await measure(page, 'your restaurant, from the practice kitchen');
  await id(page, 'sheet-confirm').click();
  await eventually(() => page.evaluate(() => document.activeElement?.dataset.testid), 'business-name', 'without a name, the button leads to the field for it');
  await id(page, 'business-name').fill(OWN);
  await id(page, 'location-name').fill('Main kitchen');
  await shot(page, '04-own-restaurant');
  await id(page, 'sheet-confirm').click();
  await at(page, '/today');
  await eventually(() => place(page), OWN, 'the open restaurant');
  await settled(page);
  same(await id(page, 'overview-setup').count(), 1, 'its setup row on Today');

  say('== Back and forth, and what opens first');
  await go(page, '/setup/more');
  same(await id(page, 'open-demo').locator('.o-row-title').innerText(), 'Open the practice kitchen', 'the offer in a real restaurant');
  await id(page, 'open-demo').click();
  await at(page, '/today');
  await eventually(() => place(page), SHOWN, 'the open restaurant');
  same((await person.at(DEMO)).locationId, server.locationId, 'the one opened is the one left before');
  await go(page, '/setup');
  same(await id(page, 'demo-leave').locator('.o-row-title').innerText(), `Go to ${OWN}`, 'the way to the real restaurant');
  await turnsFrom(page);
  await id(page, 'demo-leave').click();
  await eventually(() => place(page), OWN, 'the open restaurant');
  same(await page.evaluate(() => window.leaving.splice(0).join()), `${SHOWN} · Setup`, 'what the page that turns away shows');
  await go(page, '/setup/location');
  await turnsFrom(page);
  await id(page, `location-${SHOWN}`).click();
  await eventually(() => place(page), SHOWN, 'the open restaurant');
  same(await page.evaluate(() => window.leaving.splice(0).join()), `${OWN} · Switch location`, 'what the page that turns away shows');
  await go(page, '/setup');
  await id(page, 'demo-leave').click();
  await eventually(() => place(page), OWN, 'the open restaurant');
  const anew = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(anew, 'signing in anew');
  await anew.goto(OWNER);
  await id(anew, 'signin-email').fill(PERSON.email);
  await id(anew, 'signin-password').fill(PERSON.password);
  await id(anew, 'signin-submit').click();
  await id(anew, 'today').waitFor();
  same(await place(anew), OWN, 'signing in opens the real restaurant before the practice kitchen');
  await anew.context().close();

  say('== A cook who signs in on their own phone reads where they work');
  const own = await person.at(OWN);
  const COOK = { email: 'cleo.cook@example.test', password: 'cleo-cooks-2026' };
  const cook = await own.command('access.invite', { email: COOK.email, displayName: 'Cleo Cook', role: 'kitchen' });
  await http('POST', `${API}/auth/invitations/redeem`, { body: { code: cook.shownOnce.code, password: COOK.password, pin: '482715' } });
  const pocket = await (await browser.newContext({ ...PHONE, locale: 'en-US' })).newPage();
  watch(pocket, 'cook');
  await pocket.goto(OWNER);
  await id(pocket, 'signin-email').fill(COOK.email);
  await id(pocket, 'signin-password').fill(COOK.password);
  await id(pocket, 'signin-submit').click();
  await id(pocket, 'kitchen-staff').waitFor();
  same(await id(pocket, 'create-restaurant').count(), 0, 'forms for a restaurant they do not have');
  await shot(pocket, '04-cook-own-phone');
  await measure(pocket, 'a cook on their own phone');
  await id(pocket, 'own-restaurant').click();
  await id(pocket, 'create-restaurant').waitFor();
  check(true, 'and can still start one of their own');
  await pocket.context().close();

  say('== Someone removed from one restaurant stays signed in to their own');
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
