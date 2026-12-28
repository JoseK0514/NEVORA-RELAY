#!/usr/bin/env node
// A person's own account against the real server (relay_test_webaccount): signing in with an emailed
// code, staying signed in, every way back in, the email, a first password, where one is signed in, an
// invitation for somebody who was here before, and the end of the account.
//
//   npm run build:development && npm run e2e:account
//
// The codes are read from the server's test mailbox by this run, never by a page. Nothing is mailed.
import { join } from 'node:path';
import { API, check, codeFor, eventually, focusOf, http, id, mailTo, measure, openKitchenScreen, OWNER, ownerServer, PHONE as PHONE_SCREEN, run, say, sleep, TABLET as TABLET_SCREEN, text, watch } from './lib.mjs';

// Long enough to see the countdown, short enough to wait for.
process.env.RELAY_MAIL_RESEND_SECONDS ??= '3';

const HARBOR = { email: 'owner@harbor.example.test', password: 'relay-demo-2026' };
const TABLET = { ...TABLET_SCREEN, locale: 'en-US', timezoneId: 'America/New_York' };
const PHONE = { ...PHONE_SCREEN, locale: 'en-US', timezoneId: 'America/New_York' };
const same = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), `${what}: ${JSON.stringify(want)}${JSON.stringify(got) === JSON.stringify(want) ? '' : `, but got ${JSON.stringify(got)}`}`);
const kept = (page) => page.evaluate(() => [sessionStorage.getItem('relay.owner') !== null, localStorage.getItem('relay.owner') !== null]);
const signedIn = (page) => id(page, 'tab-setup').waitFor();

await run({ name: 'account', database: 'relay_test_webaccount' }, async (browser, out) => {
  // A code that opens an account is not kept in a picture.
  const shot = async (page, name) => {
    await sleep(450);
    await page.screenshot({ path: join(out, `${name}.png`), mask: [page.locator('[data-secret]'), id(page, 'invite-code')], maskColor: '#8a8a8e' });
  };
  const look = async (page, name) => {
    await shot(page, name);
    await measure(page, name);
    await page.emulateMedia({ colorScheme: 'dark' });
    await measure(page, `${name}, dark`);
    await page.emulateMedia({ colorScheme: 'light' });
  };
  const open = async (screen, who, path = '') => {
    const page = await (await browser.newContext(screen)).newPage();
    watch(page, who);
    await page.goto(`${OWNER}${path}`);
    return page;
  };
  const withPassword = async (page, { email, password }, { stay = false } = {}) => {
    await id(page, 'signin-email').fill(email);
    await id(page, 'signin-password').fill(password);
    if (stay) await id(page, 'signin-remember').check();
    await id(page, 'signin-submit').click();
  };
  const go = (page, path) => page.goto(`${OWNER}${path}`);
  const count = async (email) => (await mailTo(email)).length;
  const signUp = async (displayName, email, password) => (await http('POST', `${API}/auth/signup`, { body: { displayName, email, password } })).token;

  say('== An address nobody confirmed gets no code, and the page does not tell');
  const page = await open(PHONE, 'owner');
  await id(page, 'signin-email').waitFor();
  check(!(await id(page, 'signin-remember').isChecked()), 'staying signed in is off until somebody chooses it');
  await look(page, 'sign-in');
  await id(page, 'signin-email').fill(HARBOR.email);
  await id(page, 'go-email-code').click();
  await id(page, 'code').waitFor();
  const neutral = (await text(page, 'code-step')).replace(HARBOR.email, 'X');
  same(await focusOf(page), 'code', 'with the address typed already, one press leads to the code, ready to type');
  same([await id(page, 'code').getAttribute('inputmode'), await id(page, 'code').getAttribute('autocomplete')], ['numeric', 'one-time-code'], 'the field asks for digits and for the code from the message');
  await eventually(async () => (await mailTo(HARBOR.email))[0]?.kind, 'not_confirmed', 'the message to the address itself says why there is no code');
  await look(page, 'code-step');
  await id(page, 'code-other').click();
  await id(page, 'email-code-address').fill('nobody@harbor.example.test');
  await look(page, 'email-code');
  await id(page, 'email-code-send').click();
  await id(page, 'code').waitFor();
  same((await text(page, 'code-step')).replace('nobody@harbor.example.test', 'X').replace(/ in \d:\d\d/, ''), neutral.replace(/ in \d:\d\d/, ''), 'the same words for an address without an account');
  await id(page, 'code').pressSequentially('000000');
  await id(page, 'code-error').waitFor();
  same(await text(page, 'code-error'), 'That code isn’t right. Use the one in the newest message.', 'six digits send themselves, and what is wrong is said at the field');
  same([await id(page, 'code').getAttribute('aria-invalid'), await page.locator('[role="alert"]').filter({ has: id(page, 'code-error') }).count(), await focusOf(page)], ['true', 1, 'code'], 'it is announced, and the keyboard stays');
  await look(page, 'code-refused');

  say('== Signed in with the password, for this tab only; then the email is confirmed');
  await go(page, '/');
  await withPassword(page, HARBOR);
  await signedIn(page);
  same(await kept(page), [true, false], 'kept in the tab, and not in the browser');
  await go(page, '/setup');
  check((await text(page, 'more-email')).includes('Not confirmed yet'), 'Setup says that the email is not confirmed');
  await id(page, 'more-email').scrollIntoViewIfNeeded();
  await shot(page, 'my-account');
  await id(page, 'more-email').click();
  await id(page, 'email-status').waitFor();
  await look(page, 'email');
  let before = await count(HARBOR.email);
  await id(page, 'email-confirm').click();
  await id(page, 'code').waitFor();
  await look(page, 'email-code-sent');
  const again = id(page, 'code-again');
  check((await again.isDisabled()) && /Send a new code in 0:0\d/.test(await again.innerText()), 'another code can be asked for after a countdown');
  await again.and(page.locator(':enabled')).waitFor();
  const first = await codeFor(HARBOR.email, before);
  before = await count(HARBOR.email);
  await again.click();
  await id(page, 'code-again-note').filter({ hasText: 'A new code is on its way. Use the newest one.' }).waitFor();
  const newest = await codeFor(HARBOR.email, before);
  if (first !== newest) {
    await id(page, 'code').fill(first);
    await id(page, 'code-error').waitFor();
    check(true, 'the one before is refused, with what to do');
  }
  // As it is copied from a message, with a space in it.
  await id(page, 'code').fill(`${newest.slice(0, 3)} ${newest.slice(3)}`);
  await id(page, 'email-status').filter({ hasText: /^Confirmed$/ }).waitFor();
  check((await id(page, 'code').count()) === 0, 'a pasted code sends itself, and the address is confirmed');

  say('== The email changes once a code has come back from the new address');
  await id(page, 'email-change').click();
  await id(page, 'email-new').fill('olivia@harbor.example.test');
  await id(page, 'email-proof').fill('not-the-password');
  await id(page, 'email-send').click();
  await id(page, 'refusal').waitFor();
  check((await text(page, 'refusal')).includes('current password'), 'an open screen is not enough: a wrong password is refused');
  await id(page, 'refusal').getByRole('button').click();
  same(await id(page, 'email-new').inputValue(), 'olivia@harbor.example.test', 'and nothing typed is lost');
  await id(page, 'email-proof').fill(HARBOR.password);
  await look(page, 'email-change');
  await id(page, 'email-send').click();
  await id(page, 'code').fill(await codeFor('olivia@harbor.example.test'));
  await eventually(() => text(page, 'email-address'), 'olivia@harbor.example.test', 'the new address');
  HARBOR.email = 'olivia@harbor.example.test';

  say('== Signing out clears the browser, and an emailed code signs in again, to stay');
  const signOut = async (on) => {
    await go(on, '/setup');
    await id(on, 'sign-out').click();
    await id(on, 'confirm-yes').click();
    await id(on, 'signin-email').waitFor();
  };
  await signOut(page);
  same(await page.evaluate(() => [Object.keys(sessionStorage), Object.keys(localStorage)].flat().filter((key) => key.startsWith('relay.owner'))), [], 'nothing of the owner is left in the browser');
  await id(page, 'signin-email').fill(HARBOR.email);
  await id(page, 'signin-remember').check();
  before = await count(HARBOR.email);
  await id(page, 'go-email-code').click();
  await id(page, 'code').waitFor();
  const code = await codeFor(HARBOR.email, before);
  // A phone may drop the page while the message is read.
  await page.reload();
  await id(page, 'code').waitFor();
  check(true, 'after a reload it still waits for the same code');
  await id(page, 'code').pressSequentially(code);
  await signedIn(page);
  same(await kept(page), [false, true], 'kept in the browser because it was asked to');
  const second = await page.context().newPage();
  watch(second, 'another tab');
  await go(second, '/today');
  await signedIn(second);
  check(true, 'another tab is signed in too');
  await signOut(second);
  same(await kept(second), [false, false], 'signing out clears both places');
  await page.reload();
  await id(page, 'signin-email').waitFor();
  check(true, 'and the first tab is signed out with it');
  await second.close();

  say('== Every way back in is on one page, and a code by email sets a new password');
  await id(page, 'go-forgot').click();
  await id(page, 'go-new-password').waitFor();
  same((await id(page, 'go-new-password').count()) + (await id(page, 'go-recovery-code').count()) + (await id(page, 'go-password-code').count()), 3, 'the emailed code, the recovery code and the code from the owner');
  await look(page, 'forgot-password');
  await id(page, 'go-new-password').click();
  await id(page, 'new-password-address').fill(HARBOR.email);
  before = await count(HARBOR.email);
  await id(page, 'new-password-ask').click();
  await id(page, 'new-password').fill('relay-emailed-2026');
  await id(page, 'code').fill('000000');
  await id(page, 'new-password-submit').click();
  await id(page, 'code-error').waitFor();
  same(await id(page, 'new-password').inputValue(), 'relay-emailed-2026', 'a wrong code is said at the code, and the new password stays');
  await look(page, 'new-password');
  await id(page, 'code').fill(await codeFor(HARBOR.email, before));
  await id(page, 'new-password-submit').click();
  await id(page, 'save-recovery-code').waitFor();
  await look(page, 'new-recovery-code');
  await id(page, 'recovery-saved').click();
  await signedIn(page);
  HARBOR.password = 'relay-emailed-2026';
  check(true, 'signed in with the new password, after the next recovery code');

  say('== A server that cannot send mail: nothing that needs it is offered');
  const quiet = await (await browser.newContext(PHONE)).newPage();
  watch(quiet, 'no mail');
  await quiet.route('**/api/v1/meta', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), email: { available: false } } });
  });
  await go(quiet, '/');
  await id(quiet, 'go-forgot').waitFor();
  same(await id(quiet, 'go-email-code').count(), 0, 'codes by email on the sign-in page');
  await id(quiet, 'go-forgot').click();
  await id(quiet, 'go-recovery-code').waitFor();
  same([await id(quiet, 'go-new-password').count(), await id(quiet, 'go-password-code').count()], [0, 1], 'and among the ways back in, where the others stay');
  await measure(quiet, 'ways back in without mail');
  await go(quiet, '/email-code');
  await id(quiet, 'signin-email').waitFor();
  await withPassword(quiet, HARBOR);
  await signedIn(quiet);
  await go(quiet, '/setup');
  same(await id(quiet, 'more-email').evaluate((el) => el.tagName), 'DIV', 'the email is shown, with nothing to open');
  await quiet.context().close();

  say('== A trial server: no new restaurants, so none is offered');
  const trial = await (await browser.newContext(PHONE)).newPage();
  watch(trial, 'trial');
  await trial.route('**/api/v1/meta', async (route) => {
    const response = await route.fetch();
    const meta = await response.json();
    await route.fulfill({ response, json: { ...meta, environment: { ...meta.environment, name: 'acceptance' } } });
  });
  for (const path of ['/', '/sign-up']) {
    await go(trial, path);
    await id(trial, 'signin-email').waitFor();
    same([await id(trial, 'go-signup').count(), await id(trial, 'go-invitation').count()], [0, 1], `at ${path}, setting up a restaurant is not offered and an invitation code is`);
  }
  await measure(trial, 'signing in on a trial server');
  await trial.context().close();

  say('== Where one is signed in: one ends, then all the others, and the kitchen goes on');
  const desk = await open(TABLET, 'desk');
  await withPassword(desk, HARBOR, { stay: true });
  await signedIn(desk);
  const line = await openKitchenScreen(browser, desk, { name: 'Olivia Owner', label: 'Account line', stations: ['Grill'], pin: '2468' });
  const lost = await open(PHONE, 'a lost phone');
  await withPassword(lost, HARBOR);
  await signedIn(lost);
  await go(desk, '/setup');
  await id(desk, 'more-sign-ins').click();
  await id(desk, 'sign-in-current').waitFor();
  const current = await text(desk, 'sign-in-current');
  check(current.includes('This browser') && /Stays signed in until [A-Z][a-z]{2} \d/.test(current), 'this browser comes first, with how long it stays');
  const others = await id(desk, 'sign-in-other').count();
  await look(desk, 'sign-ins');
  await id(desk, 'end-sign-in').first().click();
  await id(desk, 'confirm-yes').click();
  await eventually(() => id(desk, 'sign-in-other').count(), others - 1, 'one fewer after ending the one used last');
  // Nobody touches that phone: it notices by itself.
  await id(lost, 'access-notice').waitFor();
  check((await text(lost, 'access-notice')).includes('Your access ended'), 'that phone is signed out');
  await withPassword(lost, HARBOR);
  await signedIn(lost);
  await desk.reload();
  await id(desk, 'end-others').click();
  const asking = await text(desk, 'confirm');
  check(asking.includes('This ends ') && asking.includes('You stay signed in here, and kitchen devices stay paired.'), `it says what ends and what does not: ${asking}`);
  await look(desk, 'end-others');
  await id(desk, 'confirm-yes').click();
  await eventually(() => id(desk, 'sign-in-other').count(), 0, 'other sign-ins left');
  // Nobody touches that phone: it notices by itself.
  await id(lost, 'access-notice').waitFor();
  await line.reload();
  await id(line, 'board-title').waitFor();
  // Its name comes with its first answer from the server; until then the title is a grey bar.
  await eventually(async () => (await text(line, 'board-title')).includes('Grill'), true, 'the kitchen screen is still paired and open');
  await lost.context().close();

  say('== An invitation for somebody who was here before');
  const harbor = await (await ownerServer(HARBOR)).at('Harbor Street Grill');
  await signUp('Priya Partner', 'priya@harbor.example.test', 'relay-priya-2026');
  const invited = await harbor.command('access.invite', { displayName: 'Priya Partner', email: 'priya@harbor.example.test', role: 'manager', permissions: ['inventory.view', 'kitchen.view'] });
  const guest = await open(PHONE, 'guest', '/invitation');
  const label = () => guest.locator('.o-field').filter({ has: id(guest, 'invite-password') }).locator('label').innerText();
  const choose = (name) => id(guest, 'invite-known').getByText(name, { exact: true }).click();
  await id(guest, 'invite-code').fill(invited.shownOnce.code);
  same(await label(), 'Choose a password', 'somebody new chooses a password');
  const order = await guest.evaluate(() => {
    const [choice, password] = ['invite-known', 'invite-password'].map((name) => document.querySelector(`[data-testid="${name}"]`));
    return Boolean(choice.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  check(order, 'the question about an earlier account comes before the password');
  await id(guest, 'invite-password').fill('relay-another-2026');
  await look(guest, 'invitation');
  await id(guest, 'invite-submit').click();
  await id(guest, 'signin-refusal').waitFor();
  check((await text(guest, 'signin-refusal')).includes('already have a Relay account'), 'an address with an account is named as one');
  await choose('Yes, but I forgot my password');
  same([await label(), await id(guest, 'invite-password').getAttribute('autocomplete')], ['Choose a new password', 'new-password'], 'the field says what it is for now');
  await choose('Yes, and I know my password');
  same([await label(), await id(guest, 'invite-password').getAttribute('autocomplete'), await id(guest, 'invite-password').inputValue(), (await id(guest, 'invite-code').inputValue()) === invited.shownOnce.code], ['Your Relay password', 'current-password', 'relay-another-2026', true], 'and nothing typed was lost');
  await id(guest, 'invite-password').fill('relay-priya-2026');
  await look(guest, 'invitation-returning');
  await id(guest, 'invite-submit').click();
  await signedIn(guest);
  check(true, 'accepted with the password they had');
  await guest.context().close();

  say('== An account without a password and without a restaurant');
  const nora = 'nora.new@example.test';
  const challenge = await http('POST', `${API}/auth/signup/code`, { body: { displayName: 'Nora New', email: nora } });
  await http('POST', `${API}/auth/signup/code/use`, { body: { challengeId: challenge.challengeId, code: await codeFor(nora) } });
  const phone = await open(PHONE, 'nora', '/email-code');
  await id(phone, 'email-code-address').fill(nora);
  before = await count(nora);
  await id(phone, 'email-code-send').click();
  await id(phone, 'code').fill(await codeFor(nora, before));
  await id(phone, 'go-account').click();
  await id(phone, 'account').waitFor();
  same(await id(phone, 'more-pin').count(), 0, 'a PIN, which belongs to a kitchen');
  await look(phone, 'account-without-restaurant');
  await id(phone, 'more-password').click();
  await eventually(() => phone.locator('h1').innerText(), 'Create a password', 'the first password is created, not changed', 1000);
  await id(phone, 'password-new').fill('relay-nora-2026');
  await id(phone, 'password-again').fill('relay-nora-2026');
  before = await count(nora);
  await id(phone, 'password-proof-ask').click();
  await id(phone, 'password-proof-code').fill(await codeFor(nora, before));
  await look(phone, 'create-password');
  await id(phone, 'password-save').click();
  await id(phone, 'code-done').click();
  await id(phone, 'password-saved').waitFor();
  await id(phone, 'back').click();
  same((await text(phone, 'more-password')).trim(), 'Change password', 'from now on it is changed');
  await http('POST', `${API}/auth/signin`, { body: { email: nora, password: 'relay-nora-2026' } });
  check(true, 'and it signs in to the same account');
  await id(phone, 'more-delete-account').click();
  await id(phone, 'delete-proof-other').click();
  before = await count(nora);
  await id(phone, 'delete-proof-ask').click();
  await id(phone, 'delete-proof-code').fill(await codeFor(nora, before));
  await sleep(600);
  same(await id(phone, 'delete-go').isEnabled(), true, 'the last digit of this code sends nothing');
  await id(phone, 'delete-go').click();
  await id(phone, 'confirm-yes').click();
  await id(phone, 'access-notice').filter({ hasText: 'Your account is deleted.' }).waitFor();
  await look(phone, 'account-deleted');
  await phone.context().close();

  say('== Deleting an account with restaurants: one is handed over, one is closed, and the answer gets lost');
  const owner = { email: 'mateo@example.test', password: 'relay-mateo-2026' };
  const token = await signUp('Mateo Ruiz', owner.email, owner.password);
  for (const businessName of ['Synthetic Bistro', 'Synthetic Cantina']) await http('POST', `${API}/businesses`, { token, body: { businessName, locationName: 'Main', timezone: 'America/New_York' } });
  const mine = await ownerServer(owner);
  const bistro = await mine.at('Synthetic Bistro');
  const manager = { email: 'sam.shift@example.test', password: 'relay-sam-2026' };
  const joins = await bistro.command('access.invite', { displayName: 'Sam Shift', email: manager.email, role: 'manager', permissions: ['kitchen.view'] });
  await http('POST', `${API}/auth/invitations/redeem`, { body: { code: joins.shownOnce.code, password: manager.password } });
  const leaving = await open(TABLET, 'mateo');
  await withPassword(leaving, owner, { stay: true });
  await signedIn(leaving);
  await go(leaving, '/setup/delete-account');
  await id(leaving, 'fate-Synthetic Bistro').waitFor();
  await id(leaving, 'delete-proof').fill(owner.password);
  check(await id(leaving, 'delete-go').isDisabled(), 'nothing is chosen beforehand, and both restaurants need an answer');
  await id(leaving, 'fate-Synthetic Bistro').getByText('Hand it over to Sam Shift').click();
  await id(leaving, 'fate-Synthetic Cantina').getByText('Close it', { exact: true }).click();
  await look(leaving, 'delete-account');
  await id(leaving, 'delete-go').click();
  const last = await text(leaving, 'confirm');
  check(last.includes('Synthetic Cantina closes for good. Synthetic Bistro goes to the new owner.') && last.includes('This can’t be undone.'), `the last question names what happens: ${last}`);
  await look(leaving, 'delete-confirm');
  await leaving.route('**/auth/account/delete', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await id(leaving, 'confirm-yes').click();
  await id(leaving, 'access-notice').filter({ hasText: 'Your account is deleted.' }).waitFor();
  same(await leaving.evaluate(() => [Object.keys(sessionStorage), Object.keys(localStorage)].flat().filter((key) => key.startsWith('relay.'))), [], 'though the answer was lost, it is done, and the browser holds nothing of it');
  const now = await (await ownerServer(manager)).session();
  same(now.businesses.map((b) => [b.name, b.role]), [['Synthetic Bistro', 'owner']], 'the manager owns what was handed over');
  await leaving.context().close();
});
