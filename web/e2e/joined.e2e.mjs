#!/usr/bin/env node
// One owner through the whole product, across every part of the owner's side and the kitchen's:
// signing up, setting the restaurant up on screen, the first ticket, stock numbers, and from a
// line of stock history to the order that used it (relay_test_webjoined). Then what the parts
// share: live updates that leave typing alone, focus, messages on a phone, the page's language.
//
//   npm run build:development && npm run e2e:joined
import { join } from 'node:path';
import { check, eventually, id, measure, openKitchenScreen, OWNER, ownerServer, PHONE, run, say, sleep, TABLET, text, twoBurgersAndAReplacement, WEB, watch } from './lib.mjs';

const PERSON = { email: 'olive@joined.example.test', password: 'synthetic-joined-owner' };
const NAME = 'Olive Owner';
const PLACE = 'Synthetic Corner';
let OUT;

const same = (shown, wanted, what) => check(shown === wanted, `${what}: ${shown}${shown === wanted ? '' : ` on screen, ${wanted} expected`}`);
const path = (page) => new URL(page.url()).pathname.replace('/owner', '');
const at = (page, address) => page.waitForURL(`${OWNER}${address}`);
const go = (page, address) => page.goto(`${OWNER}${address}`);
const shot = async (page, name) => {
  await sleep(450);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
};
const save = async (page, sheet) => {
  await id(page, sheet).getByTestId('sheet-confirm').click();
  await id(page, sheet).waitFor({ state: 'detached' });
};
/** The way back always leads to the screen this one was opened from. */
const back = async (page, address) => {
  await id(page, 'back').click();
  await at(page, address);
  check(true, `back leads to ${address}`);
};
/** Waits until an open screen has read something again on its own, after `change` happened elsewhere. */
async function readAgain(page, address, change) {
  const read = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(address) && r.ok());
  await change();
  await read;
  await sleep(200);
}

async function signUpAndSetUp(page) {
  say('== A new owner signs up and names a restaurant');
  await page.goto(OWNER);
  await id(page, 'go-signup').click();
  await id(page, 'signup-name').fill(NAME);
  await id(page, 'signup-email').fill(PERSON.email);
  await id(page, 'signup-password').fill(PERSON.password);
  await id(page, 'signup-submit').click();
  await id(page, 'recovery-saved').click();
  await id(page, 'business-name').fill(PLACE);
  await id(page, 'location-name').fill('Main kitchen');
  await id(page, 'create-restaurant').click();
  await id(page, 'today').waitFor();

  say('== From Today to the checklist, and through its steps');
  await id(page, 'overview-setup').click();
  await at(page, '/setup/checklist');
  await id(page, 'setup-progress').waitFor();
  await shot(page, '01-checklist');
  await measure(page, 'checklist');
  await id(page, 'setup-pos').click();
  await at(page, '/setup/pos');
  await id(page, 'connect-pos').click();
  await save(page, 'connect-sheet');
  await id(page, 'integration-status').waitFor();
  // The POS is asked for its locations; with one alone there is nothing to choose.
  const choice = page.locator('[data-testid^="pos-location-"]').first();
  await choice.or(id(page, 'integration-status').filter({ hasText: 'Waiting for the first order' })).first().waitFor();
  if (await choice.count()) await choice.click();
  await eventually(async () => (await text(page, 'integration-status')).includes('Waiting for the first order'), true, 'the POS is connected and mapped');
  await back(page, '/setup/checklist');

  // Stations, and where each dish is made, are both on the menu.
  await id(page, 'setup-stations').click();
  await at(page, '/menu');
  await id(page, 'menu-add-stations').click();
  await at(page, '/setup/stations');
  await id(page, 'preset-Grill').click();
  await id(page, 'station-Grill').waitFor();
  await back(page, '/menu');
  await id(page, 'category-Mains').click();
  await id(page, 'category-station-Grill').check();
  await save(page, 'category-sheet');
  await back(page, '/setup/checklist');
  await eventually(async () => (await text(page, 'setup-stations')).includes('Next: choose where each dish is made'), true, 'with stations there and one of the categories sent, the step says what is left of it');

  say('== The first ticket');
  await id(page, 'setup-test').click();
  await id(page, 'send-test-ticket').click();
  await id(page, 'test-ticket-arrived').waitFor({ timeout: 30_000 });
  check(true, 'the screen notices the first ticket through the event stream');
  await back(page, '/setup/checklist');
}

async function recipeAndCount(page, server) {
  say('== A recipe, from the checklist');
  await id(page, 'setup-recipes').click();
  await at(page, '/menu?show=without-recipe');
  await id(page, 'menu-Burger').click();
  await id(page, 'menu-write-recipe').click();
  for (const [i, [name, unit, amount]] of [['Ground beef', 'kg', '0.150'], ['Buns', 'each', '1']].entries()) {
    if (i > 0) await id(page, 'add-component').click();
    const component = id(page, 'component').nth(i);
    await component.getByTestId('component-new').click();
    await id(page, 'new-ingredient-name').fill(name);
    await id(page, 'new-ingredient-unit').selectOption(unit);
    await id(page, 'new-ingredient-create').click();
    await id(page, 'new-ingredient-name').waitFor({ state: 'detached' });
    await component.getByTestId('component-amount').fill(amount);
  }
  // Someone else changes the restaurant while the recipe is half written.
  await readAgain(page, '/menu', () => server.command('config.createStation', { label: 'Pass-through' }));
  same(await id(page, 'component').first().getByTestId('component-amount').inputValue(), '0.150', 'a change elsewhere leaves a half-written recipe alone');
  await save(page, 'recipe-editor');
  await save(page, 'menu-item-sheet');
  await eventually(() => text(page, 'coverage-summary').then((t) => t.startsWith('1 of ')), true, 'one dish tracks stock');
  await back(page, '/setup/checklist');

  say('== The opening count, typed while something changes elsewhere');
  await go(page, '/setup/opening-count');
  await id(page, 'opening-Ground beef').fill('10');
  const beef = (await server.get('/inventory')).ingredients.find((i) => i.name === 'Ground beef');
  await readAgain(page, '/inventory', () => server.command('inventory.receive', { ingredientId: beef.id, quantity: '1', unit: 'kg' }));
  await eventually(async () => (await page.getByText('Relay has 1 kg').count()) === 1, true, 'the books on screen follow the change');
  same(await id(page, 'opening-Ground beef').inputValue(), '10', 'and the count being typed stays');
  await id(page, 'opening-Buns').fill('40');
  await id(page, 'opening-save').click();
  await eventually(() => server.stock('Ground beef').then((s) => s.onHand), 10, 'beef on the server after the count');
}

async function theBurgers(browser, page, server) {
  say('== A kitchen screen, paired and unlocked from the owner’s own screens');
  const line = await openKitchenScreen(browser, page, { name: NAME, stations: ['Grill'], pin: '8362' });

  // Nobody started the setup ticket, so its one burger took the recipe written after it came.
  await eventually(() => server.stock('Ground beef').then((s) => s.reserved), 0.15, 'beef held for the first ticket since the dish has a recipe');

  say('== Two burgers from the POS panel, one of them made twice');
  await go(page, '/setup/simulated-pos');
  await id(page, 'simpos-new-ticket').click();
  await id(page, 'sim-qty-itm_burger-more').click();
  await id(page, 'sim-qty-itm_burger-more').click();
  await id(page, 'sim-table').fill('5');
  await save(page, 'simpos-ticket');
  let order;
  await eventually(async () => Boolean((order = (await server.get('/orders')).orders.find((o) => o.tableRef === '5'))), true, 'the ticket reached the server');
  const ticket = order.displayReference;
  await id(line, `start-group-${ticket}-1`).waitFor();

  // The owner keeps the ingredient open: every number that follows arrives without a reload.
  await id(page, 'tab-inventory').click();
  await id(page, 'ingredient-Ground beef').click();
  await eventually(() => text(page, 'stock-reserved'), '0.45 kg held for open tickets', 'held for this ticket and the first one');
  await twoBurgersAndAReplacement(line, server, ticket, { beef: 'Ground beef', buns: 'Buns', perBurger: 0.15 });
  await eventually(() => text(page, 'stock-on-hand'), 'On hand 9.55 kg', 'beef on the open screen: 10 less three portions, never four');
  await eventually(() => text(page, 'stock-reserved'), '0.15 kg held for open tickets', 'only the first ticket still holds any');
  await shot(page, '02-ingredient-after');
  await measure(page, 'ingredient after the burgers');

  say('== From a line of stock history to the order, and back');
  const ingredient = path(page);
  await id(page, 'ingredient-details').click();
  await at(page, `${ingredient}/details`);
  const uses = page.locator(`a[data-testid^="movement-consumption-"][href="/owner/orders/${order.id}"]`);
  await eventually(() => uses.count(), 3, 'lines of history that used beef for this order');
  await uses.first().scrollIntoViewIfNeeded();
  await shot(page, '03-history');
  await uses.first().click();
  await at(page, `/orders/${order.id}`);
  await id(page, 'order-items').waitFor();
  await eventually(() => page.locator('h1').innerText(), `#${ticket}`, 'the line opens its order', 1000);
  same(await page.locator('[data-testid^="attempt-1-"]').count(), 3, 'portions made for two burgers sold');
  same(await id(page, 'tab-inventory').getAttribute('aria-current'), 'page', 'opened from stock, the order stays in the Inventory tab');
  same(await text(page, 'back'), 'Ground beef details', 'the way back says whose details');
  await shot(page, '04-order-from-history');
  await measure(page, 'order from history');
  await back(page, `${ingredient}/details`);

  say('== Hand off from the owner’s kitchen; Today counts it');
  await id(page, 'tab-kitchen').click();
  await id(page, `handoff-${ticket}`).click();
  await id(page, 'toast').waitFor();
  await id(page, 'tab-today').click();
  await eventually(async () => (await text(page, 'today-remakes')).includes('1 remade · 1 wasted'), true, 'remakes and waste today');
  await eventually(async () => (await text(page, 'today-completed')).includes('1 handed off'), true, 'orders handed off today');

  say('== A new PIN for someone locks the kitchen screen they had unlocked');
  await server.command('access.setPin', { pin: '5917' });
  await id(line, 'access-notice').waitFor();
  same(await text(line, 'access-notice'), 'This device was locked. Enter your PIN to continue.', 'the kitchen screen');
  const enter = async (pin) => {
    await id(line, `staff-${NAME}`).click();
    for (const digit of pin) await line.getByRole('button', { name: `Digit ${digit}` }).click();
    await id(line, 'unlock').click();
  };
  await shot(line, '05-locked-by-a-new-pin');
  await enter('5917');
  await id(line, 'board-title').waitFor();
  check(true, 'the new PIN opens it again');
  await line.context().close();
}

async function whatThePartsShare(browser, page, server) {
  say('== Focus returns to what opened a sheet, with the keyboard alone');
  const beef = (await server.get('/inventory')).ingredients.find((i) => i.name === 'Ground beef');
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.tagName);
  for (const [address, opener, sheet] of [
    [`/inventory/${beef.id}`, 'action-receive', 'dialog[open]'],
    ['/inventory', 'add-ingredient', 'dialog[open]'],
    ['/setup/team', 'invite-person', 'dialog[open]'],
    ['/setup/account', 'sign-out', 'dialog[open]'],
  ]) {
    await go(page, address);
    await id(page, opener).focus();
    await page.keyboard.press('Enter');
    await page.locator(sheet).waitFor();
    await page.keyboard.press('Escape');
    await page.locator(sheet).waitFor({ state: 'detached' });
    await eventually(focused, opener, `focus after closing a sheet on ${address === '/setup/account' ? 'My account' : address.split('/')[1]}`);
  }

  say('== A half-typed amount in a sheet survives a change elsewhere');
  await go(page, `/inventory/${beef.id}`);
  await id(page, 'action-receive').click();
  const amount = page.locator('dialog[open] input[inputmode="decimal"]').first();
  await amount.fill('2.5');
  await readAgain(page, `/inventory/${beef.id}`, () => server.command('inventory.receive', { ingredientId: beef.id, quantity: '0.450', unit: 'kg' }));
  await eventually(() => text(page, 'stock-on-hand'), 'On hand 10 kg', 'the numbers behind the sheet follow');
  same(await amount.inputValue(), '2.5', 'and the amount being typed stays');
  await page.keyboard.press('Escape');

  say('== Recipes belong to the menu, in the Setup tab');
  await go(page, '/recipes');
  await id(page, 'recipe-Burger').waitFor();
  same(await id(page, 'tab-setup').getAttribute('aria-current'), 'page', 'the Setup tab on /recipes');
  await id(page, 'recipe-Burger').click();
  await id(page, 'recipe-components').waitFor();
  same(await id(page, 'tab-setup').getAttribute('aria-current'), 'page', 'the Setup tab on one recipe');

  say('== On a phone, a message leaves the tab bar free');
  const phone = await (await browser.newContext({ ...PHONE, locale: 'en-US' })).newPage();
  watch(phone, 'phone');
  await go(phone, `/inventory/${beef.id}`);
  await id(phone, 'signin-email').fill(PERSON.email);
  await id(phone, 'signin-password').fill(PERSON.password);
  await id(phone, 'signin-submit').click();
  await id(phone, 'action-receive').click();
  await phone.locator('dialog[open] input[inputmode="decimal"]').first().fill('1');
  await id(phone, 'sheet-confirm').click();
  await id(phone, 'toast').waitFor();
  await sleep(400);
  const box = async (locator) => (await locator.boundingBox()) ?? { y: 0, height: 0 };
  const message = await box(id(phone, 'toast'));
  const bar = await box(phone.locator('.o-nav'));
  check(message.y + message.height <= bar.y, `the message ends ${Math.round(bar.y - message.y - message.height)}px above the tab bar`);
  await shot(phone, '05-message-on-a-phone');
  await measure(phone, 'message on a phone');
  await phone.context().close();

  say('== In a Spanish browser: the owner’s side is Spanish and says so, like the kitchen’s');
  const spanish = await browser.newContext({ ...TABLET, locale: 'es-MX' });
  const es = await spanish.newPage();
  watch(es, 'spanish');
  await es.goto(OWNER);
  await id(es, 'signin-email').waitFor();
  same(await es.evaluate(() => document.documentElement.lang), 'es', 'the language of an owner’s page');
  same(await text(es, 'signin-submit'), 'Iniciar sesión', 'the button to sign in');
  await id(es, 'signin-email').fill(PERSON.email);
  await id(es, 'signin-password').fill(PERSON.password);
  await id(es, 'signin-submit').click();
  await id(es, 'tab-inventory').click();
  await id(es, 'ingredient-Ground beef').waitFor();
  same(await es.evaluate(() => document.documentElement.lang), 'es', 'and once signed in');
  same(await text(es, 'tab-inventory'), 'Inventario', 'the tab of the stock');
  await es.goto(WEB);
  await id(es, 'pairing-code').waitFor();
  same(await es.evaluate(() => document.documentElement.lang), 'es', 'the language of the kitchen’s page');
  await spanish.close();
}

await run({ name: 'joined', database: 'relay_test_webjoined', seed: false }, async (browser, out) => {
  OUT = out;
  const page = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(page, 'owner');
  await signUpAndSetUp(page);
  const server = await (await ownerServer(PERSON)).at(PLACE);
  await recipeAndCount(page, server);
  await theBurgers(browser, page, server);
  await whatThePartsShare(browser, page, server);
});
