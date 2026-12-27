#!/usr/bin/env node
// What a cook, the pass and an owner see when the POS changes an order that is already cooking, or
// gone (relay_test_webchanges): an allergy that comes late, a dish kept as it was made, and a
// replacement for a change after hand off. And the ticket itself: every step under its dish, as wide
// as the ticket, and nothing that moves when Undo comes and goes.
//
//   npm run build:development && npm run e2e:changes
import { join } from 'node:path';
import { API, check, eventually, http, id, measure, OWNER, PHONE, run, say, sleep, TABLET, text, WEB, watch } from './lib.mjs';

const HARBOR = { email: 'owner@harbor.example.test', password: 'relay-demo-2026' };
const FRY = ['Fay Fryer', '3608'];
const EXPEDITER = ['Eli Expediter', '7306'];
let OUT;

const same = (shown, wanted, what) => check(shown === wanted, `${what}: ${shown}${shown === wanted ? '' : `, ${wanted} expected`}`);
const shot = async (page, name) => {
  await sleep(450);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
};
const box = async (page, name) => JSON.stringify(await id(page, name).boundingBox());

/** Every step on the board stands under its dish and is as wide as its row. */
async function stepsUnder(page, what) {
  const wrong = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.row-cook')];
    if (rows.length === 0) return ['no rows'];
    return rows.filter((row) => {
      const [dish, step] = [row.querySelector('.dish'), row.querySelector('.step')].map((el) => el.getBoundingClientRect());
      const button = row.querySelector('.step > .button')?.getBoundingClientRect();
      return step.top < dish.bottom - 5 || (button && Math.abs(button.width - row.getBoundingClientRect().width) > 1);
    }).map((row) => row.textContent);
  });
  check(wrong.length === 0, `${what}: every step is under its dish and as wide as the ticket${wrong.length ? `, but not ${wrong.join(' | ')}` : ''}`);
}

await run({ name: 'changes', database: 'relay_test_webchanges' }, async (browser, out) => {
  OUT = out;
  const { token } = await http('POST', `${API}/auth/signin`, { body: HARBOR });
  const session = await http('GET', `${API}/session`, { token });
  const at = `${API}/locations/${session.businesses[0].locations[0].id}`;
  const get = (path) => http('GET', `${at}${path}`, { token });
  const command = (type, payload) => http('POST', `${at}/commands`, { token, body: { commandId: crypto.randomUUID(), type, payload } });
  const { stations } = await get('/menu');
  const { members } = await get('/team');
  // Sending a replacement is a permission of its own, which an owner gives.
  const eli = members.find((m) => m.displayName === EXPEDITER[0]);
  await command('access.updateGrant', { membershipId: eli.membershipId, permissions: [...new Set([...eli.permissions, 'kitchen.remake'])] });
  const send = async (ticket, items) => (await http('POST', `${at}/dev/simpos/orders`, { token, body: { ticket, table: '6', items } })).order;
  const inPos = (order, body) => http('POST', `${at}/dev/simpos/orders/${order.id}/actions`, { token, body });
  const onBoard = async (ticket) => (await get('/board')).orders.find((o) => o.displayReference === ticket);
  const screen = async (name, mode, [who, pin], shape, locale) => {
    const fry = stations.find((s) => s.label === 'Fry').id;
    const { result } = await command('access.createEnrollment', mode === 'station' ? { label: name, mode, stationIds: [fry] } : { label: name, mode });
    const page = await (await browser.newContext({ ...shape, locale })).newPage();
    watch(page, name);
    await page.goto(WEB);
    await id(page, 'pairing-code').fill(result.shownOnce.code);
    await id(page, 'pair-submit').click();
    await id(page, `staff-${who}`).click();
    for (const digit of pin) await page.getByRole('button', { name: new RegExp(`(Digit|Dígito) ${digit}$`) }).click();
    await id(page, 'unlock').click();
    await id(page, 'board-title').waitFor();
    return page;
  };

  const [line, telefono, pass, pase] = await Promise.all([
    screen('Line', 'station', FRY, TABLET, 'en-US'),
    screen('Línea', 'station', FRY, PHONE, 'es-US'),
    screen('Pass', 'expediter', EXPEDITER, TABLET, 'en-US'),
    screen('Pase', 'expediter', EXPEDITER, PHONE, 'es-US'),
  ]);

  say('== Start, Undo, Ready: every step has its place');
  const fries = { catalogId: 'itm_fries', qty: '1', hold: 'NONE', mods: [] };
  const first = await send('6101', [fries]);
  await send('6102', [{ ...fries, qty: '3' }]);
  for (const page of [line, telefono]) {
    await id(page, 'start-6101-1').waitFor();
    await id(page, 'start-group-6102-1').waitFor();
  }
  await stepsUnder(line, 'line, to start');
  await stepsUnder(telefono, 'phone, to start');
  await shot(line, '01-line-to-start');
  await shot(telefono, '01-phone-to-start');
  for (const [page, other, name] of [[line, telefono, 'line'], [telefono, line, 'phone']]) {
    const card = await box(page, 'ticket-6102');
    const start = await box(page, 'start-group-6102-1');
    await id(page, 'start-group-6102-1').click();
    await id(page, 'undo-group-6102-1').waitFor();
    await sleep(400);
    same(await box(page, 'ready-group-6102-1'), start, `${name}: Ready stands exactly where Start was`);
    same(await box(page, 'ticket-6102'), card, `${name}: its ticket keeps its size when Undo is offered`);
    await stepsUnder(page, `${name}, started`);
    await shot(page, `02-${name}-started`);
    await measure(page, `${name}, started`);
    await sleep(400);
    await id(page, 'undo-group-6102-1').click();
    await id(page, 'start-group-6102-1').waitFor();
    await id(other, 'start-group-6102-1').waitFor();
    await sleep(800);
  }
  await id(line, 'start-group-6102-1').click();
  await id(line, 'ready-group-6102-1').waitFor();
  await sleep(900);
  const ticket = await box(line, 'ticket-6102');
  await id(line, 'ready-group-6102-1').click();
  await id(line, 'undo-ready-group-6102-1').waitFor();
  await sleep(400);
  same(await box(line, 'ticket-6102'), ticket, 'the ticket keeps its size when everything on it is ready');
  await id(line, 'each-6102-1').click();
  await shot(line, '03-line-ready');
  await shot(telefono, '03-phone-ready');
  await id(line, 'each-6102-1').click();

  say('== An allergy comes after the cook has started');
  await id(line, 'start-6101-1').click();
  await id(line, 'ready-6101-1').waitFor();
  await inPos(first, { action: 'set_note', uid: first.items[0].uid, note: 'PEANUT ALLERGY' });
  const row = id(line, 'dish-6101-1');
  await eventually(async () => (await row.innerText()).includes('Now: PEANUT ALLERGY'), true, 'the cook sees the allergy on the dish');
  same(await line.locator('[data-testid="dish-6101-1"] .prep-allergy').count(), 1, 'warnings on it');
  check((await row.innerText()).includes('Changed · waiting for the pass'), 'and that the pass decides');
  check((await line.locator('.total-allergy').innerText()).includes('PEANUT ALLERGY'), 'the allergy is marked in what is still to make');
  check((await line.locator('.total:has(.total-allergy)').getAttribute('aria-label')).includes('PEANUT ALLERGY'), 'and a screen reader says it there');
  await eventually(async () => (await id(telefono, 'dish-6101-1').innerText()).includes('Ahora: PEANUT ALLERGY'), true, 'on the phone it is said in Spanish');
  await stepsUnder(line, 'line, changed');
  await shot(line, '04-line-allergy');
  await shot(telefono, '04-phone-allergy');
  await measure(line, 'line, a late allergy');
  await measure(telefono, 'phone, a late allergy');

  say('== The pass keeps the dish as it was made, and it still says so');
  await id(pass, 'change-6101').waitFor();
  await shot(pass, '05-pass-change');
  await shot(pase, '05-pass-phone-change');
  await measure(pass, 'pass, a late allergy');
  await measure(pase, 'pass on a phone, a late allergy');
  same(await pass.locator('[data-testid="change-6101"] .prep-allergy').innerText(), 'PEANUT ALLERGY', 'the change names the allergy');
  await id(pass, 'decision-retain-6101').click();
  await id(pass, 'decision-sheet').waitFor();
  same(await pass.locator('[data-testid="decision-sheet"] .prep-allergy').innerText(), 'PEANUT ALLERGY', 'the sheet names it too');
  await id(pass, 'reason').fill('Guest was asked');
  await shot(pass, '06-decision');
  await measure(pass, 'decision sheet');
  await id(pass, 'sheet-confirm').click();
  await id(pass, 'change-6101').waitFor({ state: 'detached' });
  for (const [page, part] of [[line, 'dish'], [pass, 'each']]) await eventually(async () => (await id(page, `${part}-6101-1`).innerText()).includes('Made before this change: PEANUT ALLERGY'), true, 'a dish kept as made says that it was made before the allergy');
  await shot(line, '07-line-kept');
  await shot(pass, '07-pass-kept');

  say('== Handed off, and then the order changes');
  await id(line, 'ready-6101-1').click();
  await eventually(() => id(pass, 'handoff-6101').isEnabled(), true, 'the ticket can be handed off');
  await id(pass, 'handoff-6101').click();
  await eventually(async () => (await onBoard('6101'))?.readiness, 'handed_off', 'the order');
  await inPos(first, { action: 'set_note', uid: first.items[0].uid, note: 'No shellfish' });
  await inPos(first, { action: 'add_item', item: fries });
  await eventually(async () => (await onBoard('6101'))?.changes.at(-1)?.lines?.length, 2, 'lines the server says are different');
  // What was handed off stands apart from what is being made.
  for (const page of [pass, pase]) {
    if ((await id(page, 'change-6101').count()) === 0) await id(page, 'handed-off-toggle').click();
    await id(page, 'decision-open_replacement_run-6101').waitFor();
    await eventually(async () => (await page.locator('[data-testid="change-6101"] .change-lines li').count()) >= 2, true, 'both changes are on the ticket');
  }
  check((await text(pass, 'change-6101')).includes('Added: 1 Fries'), 'the pass reads what was added');
  await id(pass, 'change-6101').scrollIntoViewIfNeeded();
  await id(pase, 'change-6101').scrollIntoViewIfNeeded();
  await shot(pass, '08-pass-after-hand-off');
  await shot(pase, '08-pass-phone-after-hand-off');
  await measure(pass, 'pass, changed after hand off');
  await measure(pase, 'pass on a phone, changed after hand off');

  say('== Whoever may not send a replacement is not offered one; the owner is, on the order itself');
  const office = await (await browser.newContext({ ...TABLET, locale: 'en-US' })).newPage();
  watch(office, 'owner');
  await office.goto(`${OWNER}/setup`);
  await id(office, 'signin-email').fill(HARBOR.email);
  await id(office, 'signin-password').fill(HARBOR.password);
  await id(office, 'signin-submit').click();
  await id(office, 'setup').waitFor();
  await office.goto(`${OWNER}/orders/${(await onBoard('6101')).id}`);
  await id(office, 'order-decision-open_replacement_run').first().click();
  await id(office, 'replacement-sheet').waitFor();
  await shot(office, '09-owner-replacement');
  await measure(office, 'the owner’s replacement sheet');
  await office.keyboard.press('Escape');
  await id(office, 'replacement-sheet').waitFor({ state: 'detached' });

  say('== The replacement answers the change');
  await id(pase, 'decision-open_replacement_run-6101').click();
  await id(pase, 'replacement-sheet').waitFor();
  await shot(pase, '10-phone-replacement');
  await measure(pase, 'replacement sheet on a phone');
  await pase.keyboard.press('Escape');
  await id(pass, 'decision-open_replacement_run-6101').click();
  await id(pass, 'replacement-sheet').waitFor();
  const items = pass.locator('[data-testid="replacement-sheet"] .steppers li');
  same(await items.count(), 2, 'what can be made again, the added dish too');
  check((await items.first().innerText()).includes('No shellfish'), 'each as the order asks for it now');
  await items.nth(1).locator('button').last().click();
  await id(pass, 'reason').fill('Allergy');
  await shot(pass, '10-replacement');
  await id(pass, 'sheet-confirm').click();
  await id(pass, 'replacement-sheet').waitFor({ state: 'detached' });
  await eventually(async () => (await onBoard('6101'))?.run.generation, 2, 'the run the kitchen has now');
  same((await onBoard('6101')).portions.length, 1, 'portions to make again');
  same((await onBoard('6101')).changes.length, 0, 'changes left to decide');
  await id(line, 'start-6101-1').waitFor();
  check(true, 'the cook has it on the line screen');
  await shot(line, '11-line-replacement');
});
