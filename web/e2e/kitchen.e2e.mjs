#!/usr/bin/env node
// Drives the browser kitchen and pass screens against the real local stack: the real server,
// its PostgreSQL and the Simulated POS, on a disposable test database (relay_test_webkitchen).
// Two browsers at once, a line screen and a pass screen, as two tablets in a kitchen.
//
//   npm run build:development && npm run e2e
//
// A running development stack is stopped first and is not restarted afterwards.
import { join } from 'node:path';
import { startService, stopService } from '../../scripts/lib/stack.mjs';
import { inDatabase } from './database.mjs';
import { API, check, clockOff, eventually, focusOf, http, hurriedTaps, id, leaveAlone, listen, measure as measureScreen, run, say, sentBy, sleep, WEB, watch } from './lib.mjs';

let OUT;
/** A board can be of any length: what is on the screen is what is measured. */
const measure = (page, screen) => measureScreen(page, screen, { inView: true });
const FIXTURES = { ownerEmail: 'owner@harbor.example.test', password: 'relay-demo-2026', grill: ['Gary Grill', '4827'], assembly: ['Ana Assembly', '5913'], expediter: ['Eli Expediter', '7306'], manager: ['Marco Manager', '6142'] };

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
    /** What a manager does from the pass on another device. */
    async remakeFirst(ticket) {
      const { orders } = await http('GET', `${at}/board`, { token });
      const order = orders.find((o) => o.displayReference === ticket);
      const portion = order.portions.find((p) => p.portionNo === 1);
      await command('kitchen.remake', { attemptId: portion.attemptId, reason: 'Dropped', disposition: 'waste', expectedOrderVersion: order.version, expectedRunVersion: order.run.version, expectedAttemptVersion: portion.version });
    },
    /** What a manager does from their own screens with a late ticket nobody tapped. */
    async closeAsCooked(ticket) {
      const { orders } = await http('GET', `${at}/board`, { token });
      const order = orders.find((o) => o.displayReference === ticket);
      inDatabase('relay_test_webkitchen').openedAgo(order.id, 60);
      await command('kitchen.closeTicket', { runId: order.run.id, outcome: 'cooked', expectedOrderVersion: order.version, expectedRunVersion: order.run.version });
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

/** Where a ticket stands, and how large it is. */
const placeOf = async (page, ticket) => JSON.stringify(await id(page, `ticket-${ticket}`).boundingBox());

async function unlock(page, [name, pin]) {
  await id(page, `staff-${name}`).click();
  // The PIN goes in on the screen's own keys, as on a wall tablet.
  for (const digit of pin) await page.getByRole('button', { name: new RegExp(`(Digit|Dígito) ${digit}$`) }).click();
  await id(page, 'unlock').click();
}

await run({ name: 'kitchen', database: 'relay_test_webkitchen' }, async (browser, out) => {
  OUT = out;
  const api = await ownerApi();
  const stations = await api.stations();
  const ticket = `7${String(Date.now() % 1000).padStart(3, '0')}`;
  const tablet = { viewport: { width: 1180, height: 820 }, deviceScaleFactor: 2, hasTouch: true };
  const lineContext = await browser.newContext({ ...tablet, locale: 'en-US' });
  await listen(lineContext);
  const line = await lineContext.newPage();
  const tones = () => line.evaluate(() => window.heard.tones);
  const awake = () => line.evaluate(() => window.heard.awake);
  // The clock of the tablet at the pass is slow, and that of the phone further down is fast.
  const passContext = await browser.newContext({ ...tablet, locale: 'en-US' });
  await clockOff(passContext, -20);
  await listen(passContext);
  const pass = await passContext.newPage();
  watch(line, 'line');
  watch(pass, 'pass');

  say('== Pairing a line screen (Grill and Assembly) and a pass screen');
  await pair(line, await api.pairingCode(`Web line ${ticket}`, 'station', [stations.Grill, stations.Assembly]));
  await pair(pass, await api.pairingCode(`Web pass ${ticket}`, 'expediter'));
  await id(line, `staff-${FIXTURES.grill[0]}`).waitFor();
  check((await awake()) === 0, 'with no board open the screen may go to sleep');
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
  await eventually(() => focusOf(line), 'pin', 'after a refused PIN the keyboard types into the field again');
  await line.getByRole('button', { name: 'Choose someone else' }).click();
  await eventually(() => focusOf(line), `staff-${FIXTURES.grill[0]}`, 'back at the list, the keyboard is at the person chosen before');
  await line.keyboard.press('Enter');
  await eventually(() => focusOf(line), 'pin', 'after a person is chosen, the keyboard types their PIN');
  await line.keyboard.type('12');
  check((await id(line, 'pin').inputValue()) === '12', 'and no digit is lost');
  await line.getByRole('button', { name: 'Choose someone else' }).click();

  await unlock(line, FIXTURES.grill);
  await id(line, 'board-empty').waitFor();
  check((await id(line, 'board-title').innerText()).includes('Gary Grill'), 'the board names who is working');
  await eventually(awake, 1, 'an open board keeps the screen on');
  check((await tones()) === 0, 'a board that opens makes no sound');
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
  await eventually(tones, 2, 'two burgers on one ticket make one sound, of two tones');
  check((await id(line, `ticket-${ticket}`).innerText()).includes('New'), 'the ticket is marked as new');
  await id(pass, `readiness-${ticket}`).waitFor();
  check((await id(pass, `readiness-${ticket}`).innerText()).trim() === 'Being made', 'the pass sees that the ticket is being made');
  check((await id(pass, `readiness-${ticket}`).getAttribute('class')).includes('tone-neutral'), 'in a calm colour, as the order is not late');
  const owed = () => id(pass, `owed-${ticket}-1`).innerText();
  check((await owed()).trim() === 'Assembly · Grill', 'on the item, the pass sees which stations still owe it');
  check((await id(pass, `ticket-${ticket}`).innerText()).split('Grill').length === 2, 'and each station is named once');
  check(await id(pass, `handoff-${ticket}`).isDisabled(), 'Hand off cannot be pressed yet');
  await expectStock(api, 'Released, nothing started', before, { beef: 0, buns: 0, beefReserved: 0.3, bunsReserved: 2 });
  await shot(line, '02-line-released');
  await shot(pass, '03-pass-being-made');
  await measure(line, 'line, released');
  await measure(pass, 'pass, being made');

  say('== Grill taps Start by mistake and takes it back');
  await startBoth.click();
  const undoBoth = id(line, `undo-group-${ticket}-1`);
  await undoBoth.waitFor();
  check(!(await id(line, `ticket-${ticket}`).innerText()).includes('New'), 'once somebody starts, the ticket is no longer marked as new');
  check((await undoBoth.getAttribute('aria-label')) === 'Undo Start for 2 Burger', 'for a short time after Start the row offers Undo, beside Ready');
  await expectStock(api, 'Started by mistake', before, { beef: 0.3, buns: 2 });
  await shot(line, '02b-line-undo-offered');
  await measure(line, 'line, undo offered');
  await undoBoth.click();
  await startBoth.waitFor();
  check((await id(line, 'toast').innerText()).includes(`Start undone on ticket ${ticket}`), 'the undo is confirmed in words');
  await expectStock(api, 'Start undone: everything back, and held for the ticket again', before, { beef: 0, buns: 0, beefReserved: 0.3, bunsReserved: 2 });
  check((await owed()).includes('Grill'), 'the pass sees Grill owing both again');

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
  // The remake has a row of its own, so each burger says what it waits for.
  await eventually(async () => (await owed()).trim(), 'Assembly', 'the pass now waits for Assembly only');
  await eventually(async () => (await id(pass, `owed-${ticket}-2`).innerText()).trim(), 'Assembly', 'for the other burger too');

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
  // One ticket of the synthetic history is gone already.
  const goneBefore = await id(pass, 'handed-off-toggle').innerText();
  const placeBefore = await placeOf(pass, ticket);
  const sentByPass = sentBy(pass);
  // Tapped on its left third, where Undo comes to stand, and more than once.
  await hurriedTaps(pass, id(pass, `handoff-${ticket}`));
  await sleep(800);
  check(sentByPass.join() === 'handoff', `a double tap on Hand off hands off once, and does not undo it (${sentByPass.join()})`);
  await id(pass, 'toast').waitFor();
  check((await id(pass, 'toast').innerText()).includes(ticket), 'the handoff is confirmed in words');
  await line.waitForFunction((t) => !document.querySelector(`[data-testid="ticket-${t}"]`), ticket);
  check(true, 'the handed-off ticket leaves the line screen on its own');

  say('== It was the wrong plate: the pass takes the Hand off back');
  const undoHandoff = id(pass, `undo-handoff-${ticket}`);
  await undoHandoff.waitFor();
  check((await id(pass, `readiness-${ticket}`).innerText()).includes('Handed off'), 'for a short time the ticket stays where it was, as handed off, with Undo');
  check((await id(pass, 'handed-off-toggle').innerText()) === goneBefore, 'and is not among the ones that are gone yet');
  check((await placeOf(pass, ticket)) === placeBefore, 'nothing on the pass has moved');
  await shot(pass, '06b-pass-undo-offered');
  await measure(pass, 'pass, undo offered');
  const heardBefore = await tones();
  sentByPass.length = 0;
  await hurriedTaps(pass, undoHandoff, { at: 0.5 });
  await sleep(800);
  check(sentByPass.join() === 'undoHandoff', `a double tap on Undo undoes it once, and does not hand off again (${sentByPass.join()})`);
  await id(pass, `handoff-${ticket}`).waitFor();
  check((await id(pass, 'toast').innerText()).includes(`Hand off undone on ticket ${ticket}`), 'the undo is confirmed in words');
  check((await id(pass, `readiness-${ticket}`).innerText()).includes('Ready to hand off'), 'the ticket can be handed off again');
  await id(line, `ticket-${ticket}`).waitFor();
  check((await tones()) === heardBefore && !(await id(line, `ticket-${ticket}`).innerText()).includes('New'), 'a ticket that comes back to the line screen is not new, and makes no sound');
  await expectStock(api, 'Hand off undone: no stock moves', before, { beef: 0.45, buns: 3 });
  await id(pass, `handoff-${ticket}`).click();
  await undoHandoff.waitFor();
  await undoHandoff.waitFor({ state: 'detached', timeout: 40_000 });
  await eventually(async () => (await id(pass, 'handed-off-toggle').innerText()) !== goneBefore, true, 'the ticket is counted among the ones that are gone');
  await id(pass, `ticket-${ticket}`).waitFor({ state: 'detached' });
  check((await id(pass, `ticket-${ticket}`).count()) === 0, '30 seconds later the ticket has moved to the ones that are gone');
  await id(pass, 'handed-off-toggle').click();
  check((await id(pass, `handoffs-${ticket}`).innerText()).includes('Eli Expediter'), 'the pass keeps who handed it off');
  await expectStock(api, 'Handed off', before, { beef: 0.45, buns: 3 });

  say('== Assembly finishes two at once, and takes both back with one tap');
  const pair2 = `${Number(ticket) + 2}`;
  await api.posSendTicket(pair2, '6', [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE' }]);
  await id(line, `start-group-${pair2}-1`).click();
  await id(line, `ready-group-${pair2}-1`).click();
  const undoReady = id(line, `undo-ready-group-${pair2}-1`);
  await undoReady.waitFor();
  check((await undoReady.getAttribute('aria-label')) === 'Undo Ready for 2 Burger', 'after Ready the whole row offers Undo, before the word Ready');
  await shot(line, '06c-line-undo-ready');
  await measure(line, 'line, undo ready offered');
  await undoReady.click();
  await id(line, `ready-group-${pair2}-1`).waitFor();
  check((await id(line, 'toast').innerText()).includes(`Ready undone on ticket ${pair2}`), 'both are being made again, and one message says so');

  say('== A hurried hand taps twice, or holds a key down');
  const hurried = `${Number(ticket) + 5}`;
  await api.posSendTicket(hurried, '8', [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE' }]);
  const step = (name) => id(line, `${name}-group-${hurried}-1`);
  await step('start').waitFor();
  const sentByLine = sentBy(line);
  /** Both portions of the row take the one step, and nothing else is sent. */
  const once = async (how, type, next) => {
    await sleep(800);
    check(sentByLine.join() === `${type},${type}`, `${how} does it once for both, and not the opposite (${sentByLine.join()})`);
    check((await step(next).count()) === 1, `and the row offers ${next}`);
    sentByLine.length = 0;
  };
  for (const at of [0.15, 0.85]) {
    await hurriedTaps(line, step('start'), { at });
    await once(`a double tap on Start, at ${at * 100}% of its width,`, 'startTask', 'ready');
    await hurriedTaps(line, step('undo'), { at });
    await once(`a double tap on its Undo, at ${at * 100}%,`, 'undoStart', 'start');
  }
  await sleep(1000);
  await step('start').focus();
  await line.keyboard.down('Enter');
  for (let n = 0; n < 12; n += 1) {
    await sleep(100);
    await line.keyboard.down('Enter');
  }
  await line.keyboard.up('Enter');
  await once('holding Enter down on Start', 'startTask', 'ready');
  for (const at of [0.15, 0.85]) {
    await hurriedTaps(line, step('ready'), { at });
    await once(`a double tap on Ready, at ${at * 100}% of its width,`, 'readyTask', 'undo-ready');
    await hurriedTaps(line, step('undo-ready'), { at });
    await once(`a double tap on its Undo, at ${at * 100}%,`, 'recallTask', 'ready');
  }

  say('== One of two cannot be taken back');
  await id(line, `ready-group-${pair2}-1`).click();
  await undoReady.waitFor();
  let recalls = 0;
  await line.route('**/commands', async (route) => {
    if (route.request().postDataJSON().type !== 'kitchen.recallTask' || ++recalls !== 2) return route.continue();
    return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'TASK_NOT_READY', message: 'This task is not ready.' } }) });
  });
  await undoReady.click();
  await id(line, 'refusal').waitFor();
  check((await id(line, 'refusal').innerText()).includes('Only 1 of 2 undone'), 'it says how many were taken back');
  await shot(line, '06d-line-one-of-two');
  await measure(line, 'line, one of two undone');
  await id(line, 'refusal-ok').click();
  await line.unroute('**/commands');
  check((await id(line, `ready-${pair2}-1`).count()) === 1 && (await id(line, `done-${pair2}-2`).count()) === 1, 'and the ticket shows one being made and one ready');
  await id(line, `ready-${pair2}-1`).click();
  await id(line, `done-group-${pair2}-1`).waitFor();
  await undoReady.waitFor({ state: 'detached', timeout: 40_000 });
  check((await id(line, `done-group-${pair2}-1`).count()) === 1, '30 seconds after Ready its Undo is gone and Ready stays');

  say('== The server goes away and comes back');
  // The server looks at each open screen at every heartbeat, which finds one left alone sooner below.
  process.env.RELAY_HEARTBEAT_MS = '1000';
  const heardSoFar = await tones();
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
  await eventually(tones, heardSoFar + 2, 'only the ticket that came meanwhile is heard, not the ones that were there');
  check((await id(line, `ticket-${later}`).innerText()).includes('New') && !(await id(line, `ticket-${pair2}`).innerText()).includes('New'), 'and only that one is marked as new');

  say('== Nobody has touched the line screen for a while');
  const [cook] = FIXTURES.assembly;
  await leaveAlone(cook);
  await id(line, 'pin-notice').waitFor();
  check((await id(line, `ticket-${later}`).count()) === 1, 'the tickets stay on the screen, which says that the next action asks for a PIN');
  await shot(line, '11-line-left-alone');
  await measure(line, 'line, left alone');
  const idleTicket = `${Number(ticket) + 3}`;
  const heardIdle = await tones();
  await api.posSendTicket(idleTicket, '2', [{ catalogId: 'itm_burger', qty: '2', hold: 'NONE' }]);
  await id(line, `ticket-${idleTicket}`).waitFor();
  await eventually(tones, heardIdle + 2, 'a new ticket still arrives, and is heard');
  await line.reload();
  await id(line, `ticket-${idleTicket}`).waitFor();
  await id(line, 'pin-notice').waitFor();
  check((await id(line, 'pin-sheet').count()) === 0, 'the page opened again shows the board, and asks nothing yet');
  check((await id(line, 'sound-notice').innerText()).trim() === 'Tap once for sound', 'it says that the browser waits for a tap before it makes a sound');
  check((await id(line, 'sound').getAttribute('title')) === 'Tap once for sound', 'and so does the switch');
  await shot(line, '11b-line-opened-again');
  await measure(line, 'line, opened again');
  const heardReload = await tones();

  say('== The cook taps Start and changes their mind');
  const startIdle = id(line, `start-group-${idleTicket}-1`);
  await startIdle.click();
  await id(line, 'pin-sheet').waitFor();
  await id(line, `staff-${cook}`).waitFor();
  check((await id(line, 'sound-notice').count()) === 0, 'the first touch was enough for the sound');
  check((await id(line, `ticket-${idleTicket}`).count()) === 1, 'the PIN is asked for over the board');
  await shot(line, '12-line-pin-over-board');
  await measure(line, 'who is working, over the board');
  await id(line, 'pin-cancel').click();
  await id(line, 'pin-sheet').waitFor({ state: 'detached' });
  await eventually(() => startIdle.isEnabled(), true, 'closing it gives the button back');
  await eventually(() => focusOf(line), `start-group-${idleTicket}-1`, 'and the keyboard is at that button again');
  await sleep(1000);
  await startIdle.click();
  await id(line, 'pin-cancel').waitFor();
  await line.evaluate(() => {
    window.throughSheet = 0;
    document.body.addEventListener('click', (event) => { if (!event.target.closest('dialog')) window.throughSheet += 1; });
  });
  const under = await id(line, 'pin-cancel').boundingBox();
  await hurriedTaps(line, id(line, 'pin-cancel'), { at: 0.5, after: [150, 300] });
  await id(line, 'pin-sheet').waitFor({ state: 'detached' });
  check((await line.evaluate(() => window.throughSheet)) === 0, 'a double tap on the button of a sheet does not reach the board under it');
  await sleep(1000);
  await line.touchscreen.tap(under.x + under.width / 2, under.y + under.height / 2);
  await eventually(() => line.evaluate(() => window.throughSheet), 1, 'and a moment later a tap there counts again');
  await sleep(500);
  if (await id(line, 'pin-cancel').count()) await id(line, 'pin-cancel').click();
  await id(line, 'pin-sheet').waitFor({ state: 'detached' });
  await sleep(500);
  await startIdle.focus();
  await line.keyboard.press('Enter');
  await id(line, `staff-${cook}`).waitFor();
  await line.keyboard.press('Escape');
  await id(line, 'pin-sheet').waitFor({ state: 'detached' });
  await eventually(() => focusOf(line), `start-group-${idleTicket}-1`, 'also after Escape');
  check((await startIdle.count()) === 1 && (await id(line, 'pin-notice').count()) === 1 && (await id(line, 'refusal').count()) === 0, 'nothing was started, for either burger, and nothing complains');

  say('== The cook taps Start and types the PIN');
  await line.evaluate(() => {
    window.flashes = 0;
    const board = document.querySelector('.tickets');
    new MutationObserver(() => {
      if (document.querySelector('.tickets') !== board || document.querySelector('.board-loading') || !document.querySelector('.ticket')) window.flashes += 1;
    }).observe(document.getElementById('root') ?? document.body, { childList: true, subtree: true });
  });
  await startIdle.click();
  await id(line, `staff-${cook}`).click();
  await eventually(() => focusOf(line), 'pin', 'over the board too, the keyboard types the PIN of the person chosen');
  for (const digit of '0000') await line.getByRole('button', { name: `Digit ${digit}` }).click();
  await shot(line, '13-line-pin-typed');
  await measure(line, 'PIN, over the board');
  await id(line, 'unlock').click();
  await id(line, 'unlock-error').waitFor();
  check((await id(line, 'pin-sheet').count()) === 1, 'a wrong PIN is refused in the sheet, which stays');
  for (const digit of FIXTURES.assembly[1]) await line.getByRole('button', { name: `Digit ${digit}` }).click();
  await id(line, 'unlock').click();
  await id(line, `ready-group-${idleTicket}-1`).waitFor();
  check((await id(line, 'pin-sheet').count()) === 0, 'after the PIN both burgers are started, as tapped');
  check((await line.evaluate(() => window.flashes)) === 0, 'the board stayed on the screen all the time');
  check((await id(line, 'pin-notice').count()) === 0, 'the screen asks for no PIN any more');
  check((await tones()) === heardReload, 'coming back makes no sound');

  say('== Somebody else types their PIN, for work that is not theirs');
  const [helper, helperPin] = FIXTURES.grill;
  await leaveAlone(cook);
  await id(line, 'pin-notice').waitFor();
  await id(line, `each-${idleTicket}-1`).click();
  await id(line, `mistake-${idleTicket}-1`).click();
  await id(line, 'mistake-choice-dropped').click();
  await id(line, `staff-${cook}`).waitFor();
  await line.keyboard.press('Escape');
  await id(line, 'pin-sheet').waitFor({ state: 'detached' });
  await eventually(() => focusOf(line), 'mistake-choice-dropped', 'over the mistake sheet it is at the mistake that was chosen');
  await line.keyboard.press('Escape');
  await id(line, 'mistake-choice-dropped').waitFor({ state: 'detached' });
  await id(line, `each-${idleTicket}-1`).click();
  await id(line, `ready-group-${idleTicket}-1`).click();
  await unlock(line, [helper, helperPin]);
  await id(line, 'refusal').waitFor();
  check((await id(line, 'refusal').innerText()).includes('station you are not assigned to'), 'the action is refused in plain words, once for both burgers');
  await id(line, 'refusal-ok').click();
  check((await id(line, 'board-title').innerText()) === `Grill · ${helper}`, 'the board names the person who typed the PIN, and shows their station');
  check((await tones()) === heardReload && (await line.locator('.new-mark').count()) === 0, 'the tickets of that station were there before: none is new');

  say('== The server cannot say who it is, after a PIN that was right');
  await leaveAlone(helper);
  await id(line, 'pin-notice').waitFor();
  const sentAsNobody = sentBy(line);
  await line.route('**/api/v1/session', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }));
  await id(line, `start-group-${idleTicket}-1`).click();
  await id(line, `staff-${cook}`).click();
  await line.keyboard.type(FIXTURES.assembly[1]);
  await line.keyboard.press('Enter');
  await id(line, 'unlock-error').waitFor({ timeout: 30_000 });
  await line.unroute('**/api/v1/session');
  await id(line, 'pin-cancel').click();
  await id(line, 'pin-sheet').waitFor({ state: 'detached' });
  await id(line, 'connection-banner').waitFor({ state: 'detached' });
  await sleep(1500);
  check((await id(line, 'pin-notice').count()) === 1, 'the screen still asks for a PIN');
  const unnamed = (await id(line, 'board-title').innerText()).trim();
  check(unnamed.length > 0 && ![helper, cook].some((name) => unnamed.includes(name)), `and names nobody (${unnamed})`);
  await shot(line, '13b-line-nobody');
  await measure(line, 'line, nobody named');

  say('== The answer to a PIN is lost on its way');
  await id(line, `ready-group-${idleTicket}-1`).click();
  await line.route('**/auth/device/unlock', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await unlock(line, [cook, FIXTURES.assembly[1]]);
  await id(line, 'unlock-error').waitFor();
  await line.unroute('**/auth/device/unlock');
  check(sentAsNobody.length === 0, 'nothing was sent for anybody meanwhile');
  await sleep(1500);
  check((await id(line, 'pin-sheet').count()) === 1 && (await id(line, `ticket-${idleTicket}`).count()) === 1, 'the PIN can be typed again, over the board');
  await line.keyboard.type(FIXTURES.assembly[1]);
  await line.keyboard.press('Enter');
  await id(line, `undo-ready-group-${idleTicket}-1`).waitFor();
  check(sentAsNobody.join() === 'readyTask,readyTask', 'and what was tapped goes on, once for each burger');
  check((await id(line, 'board-title').innerText()).includes(cook), 'the board names who did it');
  await id(line, `undo-ready-group-${idleTicket}-1`).click();
  await id(line, `ready-group-${idleTicket}-1`).waitFor();
  await id(line, 'lock-device').click();
  await unlock(line, FIXTURES.grill);
  await id(line, `start-group-${idleTicket}-1`).waitFor();

  say('== The ticket changes while the PIN is typed');
  await leaveAlone(helper);
  await id(line, 'pin-notice').waitFor();
  await id(line, `start-group-${idleTicket}-1`).click();
  await id(line, `staff-${helper}`).click();
  await api.remakeFirst(idleTicket);
  for (const digit of helperPin) await line.getByRole('button', { name: `Digit ${digit}` }).click();
  await id(line, 'unlock').click();
  await id(line, 'pin-sheet').waitFor({ state: 'detached' });
  await id(line, `start-${idleTicket}-2`).waitFor();
  await eventually(() => id(line, `start-${idleTicket}-2`).isEnabled(), true, 'the ticket can be acted on again');
  await sleep(800);
  check((await line.locator(`[data-testid^="ready-${idleTicket}"]`).count()) === 0 && (await id(line, 'refusal').count()) === 0, 'nothing was started, and the board just shows the ticket as it is now');

  say('== The sound can be turned off on this screen');
  await id(line, 'sound').click();
  check((await id(line, 'sound').getAttribute('aria-pressed')) === 'false', 'the switch says that it is off');
  const heardOff = await tones();
  const quiet = `${Number(ticket) + 4}`;
  await api.posSendTicket(quiet, '3', [{ catalogId: 'itm_burger', qty: '1', hold: 'NONE' }]);
  await id(line, `ticket-${quiet}`).waitFor();
  await sleep(300);
  check((await tones()) === heardOff && (await id(line, `ticket-${quiet}`).innerText()).includes('New'), 'a new ticket is then marked, and not heard');
  await line.reload();
  await id(line, 'sound').waitFor();
  check((await id(line, 'sound').getAttribute('aria-pressed')) === 'false', 'the screen remembers it');
  await eventually(awake, 1, 'and stays on');
  await line.evaluate(() => window.heard.lock.release());
  await line.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await eventually(awake, 1, 'a page that comes back into view asks again to stay on');
  await id(line, 'lock-device').click();
  await id(line, `staff-${helper}`).waitFor();
  await eventually(awake, 0, 'a locked screen may go to sleep again');
  check((await id(line, `ticket-${quiet}`).count()) === 0, 'Lock still puts the tickets away');
  await unlock(line, FIXTURES.grill);
  await id(line, `ticket-${quiet}`).waitFor();

  say('== The same line screen in Spanish, on a phone-sized browser');
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, locale: 'es-US' });
  await clockOff(phone, 20);
  const spanish = await phone.newPage();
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
  const waited = await id(spanish, `ticket-${later}`).locator('.elapsed').first().innerText();
  check(/^\d+ s$/.test(waited) || Number.parseInt(waited, 10) < 15, `a phone whose clock is 20 minutes fast does not add them to the wait (${waited})`);
  await shot(spanish, '08-spanish-phone');
  await measure(spanish, 'phone, Spanish');
  const rowHeight = () => id(spanish, `ticket-${later}`).evaluate((el) => Math.round(el.getBoundingClientRect().height));
  const atStart = await rowHeight();
  await empezar.click();
  const deshacer = id(spanish, `undo-${later}-1`);
  await deshacer.waitFor();
  check((await deshacer.innerText()).includes('Deshacer'), 'Undo reads Deshacer');
  check(await spanish.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Undo beside Ready still fits a phone');
  await shot(spanish, '08b-spanish-phone-undo');
  await measure(spanish, 'phone, Spanish, undo offered');
  const atReady = await rowHeight();
  check(atReady === atStart, `the ticket keeps its height from Empezar to Listo (${atStart}, ${atReady})`);
  await deshacer.click();
  await empezar.waitFor();
  check((await id(spanish, 'toast').innerText()).includes('Inicio deshecho'), 'the undo is confirmed in Spanish');

  say('== A double tap on Report a mistake, where a choice comes up under the finger');
  await sleep(1000);
  await empezar.click();
  await id(spanish, `each-${later}-1`).click();
  const report = id(spanish, `mistake-${later}-1`);
  const dropped = id(spanish, 'mistake-choice-dropped');
  await sleep(1000);
  await report.click();
  await dropped.waitFor();
  await sleep(500);
  const choice = await dropped.boundingBox();
  await spanish.keyboard.press('Escape');
  await dropped.waitFor({ state: 'detached' });
  // The button is brought to the height at which the sheet shows its first choice.
  await report.evaluate((el, y) => {
    document.body.style.paddingBlock = '1000px';
    const box = el.getBoundingClientRect();
    window.scrollBy(0, box.top + box.height / 2 - y);
  }, choice.y + choice.height / 2);
  await sleep(1000);
  const button = await report.boundingBox();
  const finger = [Math.max(button.x, choice.x) + 24, choice.y + choice.height / 2];
  check(finger[0] < button.x + button.width && Math.abs(button.y + button.height / 2 - finger[1]) < 4, 'the button is where the choice will be');
  const reported = sentBy(spanish);
  await spanish.touchscreen.tap(...finger);
  await sleep(150);
  await spanish.touchscreen.tap(...finger);
  await sleep(350);
  await spanish.touchscreen.tap(...finger);
  await dropped.waitFor();
  await sleep(1000);
  check(reported.length === 0 && (await dropped.isVisible()), `the second tap chooses nothing: the sheet waits for an answer (${reported.join()})`);
  await spanish.keyboard.press('Escape');
  await dropped.waitFor({ state: 'detached' });
  await report.focus();
  await spanish.keyboard.press('Enter');
  await dropped.waitFor();
  await spanish.keyboard.press('Enter');
  await sleep(1000);
  check(reported.length === 0 && (await dropped.isVisible()), `nor does a second Enter (${reported.join()})`);
  await spanish.keyboard.press('Escape');
  await dropped.waitFor({ state: 'detached' });
  await spanish.evaluate(() => {
    document.body.style.paddingBlock = '';
    window.scrollTo(0, 0);
  });
  await sleep(1000);
  await id(spanish, `undo-${later}-1`).click();
  await empezar.waitFor();

  say('== The same screens in dark mode');
  await line.emulateMedia({ colorScheme: 'dark' });
  await pass.emulateMedia({ colorScheme: 'dark' });
  await shot(line, '09-line-dark');
  await shot(pass, '10-pass-dark');
  await measure(line, 'line, dark');
  await measure(pass, 'pass, dark');

  say('== An order that is late');
  const calm = id(pass, `readiness-${quiet}`);
  check((await calm.getAttribute('class')).includes('tone-neutral'), 'food being made is calm at first');
  await pass.route('**/board', async (route) => {
    const response = await route.fetch();
    const board = await response.json();
    for (const order of board.orders) if (order.displayReference === quiet) order.firstReleasedAt = new Date(Date.now() - board.targetTicketMinutes * 60_000 - 1000).toISOString();
    await route.fulfill({ response, json: board });
  });
  await pass.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await eventually(async () => (await calm.getAttribute('class')).includes('tone-warning'), true, 'past the target time it turns amber');
  check((await id(pass, `readiness-${idleTicket}`).getAttribute('class')).includes('tone-neutral'), 'and the orders beside it, which are not late, stay calm');
  await pass.emulateMedia({ colorScheme: 'light' });
  await shot(pass, '14-pass-late');
  await measure(pass, 'pass, one order late');

  say('== A manager closes it: nobody handed it off');
  await pass.unroute('**/board');
  await api.closeAsCooked(quiet);
  // The list of finished tickets is still open from before.
  check((await id(pass, 'handed-off-toggle').getAttribute('aria-expanded')) === 'true', 'the finished tickets are shown');
  const closed = id(pass, `ticket-${quiet}`);
  await eventually(async () => (await calm.innerText()).trim(), 'Closed by a manager', 'the ticket says who finished it');
  check((await id(pass, `handoffs-${quiet}`).innerText()).trim().startsWith('Closed by a manager at '), 'with the time, and who did it');
  check(!/handed off/i.test(await closed.innerText()), 'and nothing on it says it was handed off');
  check((await id(pass, `undo-handoff-${quiet}`).count()) === 0, 'there is no Hand off to undo');
  check((await id(pass, `readiness-${ticket}`).innerText()).trim() === 'Handed off', 'a ticket that was handed off still says so');
  await closed.scrollIntoViewIfNeeded();
  await shot(pass, '15-pass-closed-by-a-manager');
  await measure(pass, 'pass, closed by a manager');

  say('== The pass sends one burger again');
  await id(line, 'sound').click();
  check((await id(line, 'sound').getAttribute('aria-pressed')) === 'true', 'the sound is on again on the line screen');
  await sleep(500);
  // Only a manager, or somebody a manager lets, may open a replacement.
  await id(pass, 'lock-device').click();
  await unlock(pass, FIXTURES.manager);
  await id(pass, 'handed-off-toggle').click();
  await id(pass, `replacement-${ticket}`).waitFor();
  const heard = { line: await tones(), pass: await pass.evaluate(() => window.heard.tones) };
  await id(pass, `replacement-${ticket}`).click();
  await id(pass, 'replacement-qty-Burger').getByRole('button', { name: /^More/ }).click();
  await id(pass, 'reason').fill('Sent back by guest');
  await id(pass, 'sheet-confirm').click();
  await id(line, `ticket-${ticket}`).waitFor();
  await eventually(tones, heard.line + 2, 'the station hears it');
  check((await id(line, `ticket-${ticket}`).innerText()).includes('New'), 'and sees it marked as new');
  await eventually(async () => (await id(pass, `readiness-${ticket}`).innerText()).trim(), 'Being made', 'the pass that sent it sees it being made');
  await sleep(500);
  check((await pass.evaluate(() => window.heard.tones)) === heard.pass, 'without a sound');
  check(!(await id(pass, `ticket-${ticket}`).innerText()).includes('New'), 'and without calling it new');
});
