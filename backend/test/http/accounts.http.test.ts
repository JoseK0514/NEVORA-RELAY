// The person's own account over HTTP, as the apps use it: codes by email, remembered devices, signing out
// elsewhere, and the end of an account. docs/architecture/accounts.md is the contract.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type MailKind, serveMailbox } from '../../src/app/mail.ts';
import { burgerRestaurant, createStack, type HttpResult, type Restaurant, type Stack, sendTicket, staffOnDevice } from '../helpers/stack.ts';

describe('Accounts', () => {
  let s: Stack;
  const A = '/api/v1/auth';
  const code = (x: HttpResult) => x.body?.error?.code as string | undefined;
  const post = (path: string, body: unknown = {}, who: { token?: string; device?: string } = {}, headers?: Record<string, string>) =>
    s.http('POST', `${A}/${path}`, { ...who, body, ...(headers ? { headers } : {}) });
  const ok = (x: HttpResult) => {
    assert.equal(x.status, 200, JSON.stringify(x.body));
    return x.body;
  };
  const session = (token: string) => s.http('GET', '/api/v1/session', { token });
  const signIn = (email: string, password: string, more = {}) => post('signin', { email, password, ...more });
  const mail = (to: string, kind?: MailKind) => s.runtime.mailbox.messages(to).filter((m) => !kind || m.kind === kind);
  const lastCode = (to: string, kind: MailKind) => mail(to, kind)[0]?.code as string;
  const forget = () => s.sql('DELETE FROM auth_throttle');
  const wrong = (right: string) => (right === '000000' ? '000001' : '000000');
  let n = 0;
  const address = (name = 'person') => `${name}${++n}@example.test`;

  /** Asks for a code and gives what using it takes. */
  const ask = async (path: string, kind: MailKind, to: string, body: unknown = {}, who = {}) => {
    const c = ok(await post(path, body, who));
    return { challengeId: c.challengeId as string, code: lastCode(to, kind) };
  };
  const confirm = async (who: { token: string }, email: string) => ok(await post('email/confirm/use', await ask('email/confirm', 'confirm', email, {}, who), who));
  const person = async (confirmed = true) => {
    const email = address();
    const password = 'a-persons-password';
    const token = ok(await post('signup', { email, password, displayName: 'Pia Person' })).token as string;
    if (confirmed) await confirm({ token }, email);
    return { email, password, token };
  };
  const invite = async (r: Restaurant, email: string, role: string) =>
    (await s.cmd(r.owner, r.locationId, 'access.invite', { displayName: 'Mia Manager', email, role })).result.shownOnce.code as string;
  const manager = async (r: Restaurant, email = address('manager')) => {
    const token = ok(await post('invitations/redeem', { code: await invite(r, email, 'manager'), password: 'managers-password' })).token as string;
    const members = (await s.get(r.owner, `/api/v1/locations/${r.locationId}/team`)).members as any[];
    return { email, token, membershipId: members.find((m) => m.email === email).membershipId as string };
  };

  before(async () => {
    s = await createStack();
  });
  beforeEach(() => forget());
  after(() => s.close());

  it('confirming an address takes the code that was sent to it, once, within ten minutes and five tries', async () => {
    const p = await person(false);
    const who = { token: p.token };
    assert.equal(ok(await session(p.token)).user.emailConfirmed, false);
    assert.equal(ok(await session(p.token)).user.hasPassword, true);
    const first = await ask('email/confirm', 'confirm', p.email, {}, who);
    assert.match(first.code, /^\d{6}$/);
    assert.equal(code(await post('email/confirm', {}, who)), 'RATE_LIMITED', 'not again at once');
    assert.equal(code(await post('email/confirm/use', { ...first, code: wrong(first.code) }, who)), 'INVALID_CODE');
    // The code is stored only as a hash that needs the server's key.
    const [row] = await s.sql('SELECT * FROM account_codes WHERE id = $1', [first.challengeId]);
    assert.match(row.code_hash, /^[0-9a-f]{64}$/);
    assert.ok(!Object.values(row).includes(first.code));
    assert.equal(row.wrong_tries, 1);

    await forget();
    const second = await ask('email/confirm', 'confirm', p.email, {}, who);
    const other = await person(false);
    assert.equal(code(await post('email/confirm/use', second, { token: other.token })), 'CODE_EXPIRED', 'somebody else cannot use it');
    // The one from before still works, also with the space people type.
    assert.deepEqual(ok(await post('email/confirm/use', { ...first, code: `${first.code.slice(0, 3)} ${first.code.slice(3)}` }, who)), { email: p.email, emailConfirmed: true });
    assert.equal(code(await post('email/confirm/use', first, who)), 'CODE_EXPIRED', 'once');
    assert.equal(ok(await session(p.token)).user.emailConfirmed, true);
    assert.equal(code(await post('email/confirm', {}, who)), 'EMAIL_CONFIRMED');

    const late = await person(false);
    const lateWho = { token: late.token };
    const third = await ask('email/confirm', 'confirm', late.email, {}, lateWho);
    const tries = await Promise.all(Array.from({ length: 8 }, () => post('email/confirm/use', { ...third, code: wrong(third.code) }, lateWho)));
    assert.equal(tries.filter((x) => code(x) === 'INVALID_CODE').length, 5, 'five tries, also when they arrive together');
    assert.equal(code(await post('email/confirm/use', third, lateWho)), 'CODE_EXPIRED', 'and then not even the right one');
    await forget();
    const fourth = await ask('email/confirm', 'confirm', late.email, {}, lateWho);
    await s.sql(`UPDATE account_codes SET expires_at = now() - interval '1 second' WHERE id = $1`, [fourth.challengeId]);
    assert.equal(code(await post('email/confirm/use', fourth, lateWho)), 'CODE_EXPIRED');
  });

  it('signing in with a code opens the same account, and asking says nothing about who has one', async () => {
    const r = await burgerRestaurant(s, 'Code Bistro');
    await confirm(r.owner, r.email);
    const before = ok(await session(r.owner.token));
    const c = await ask('email-code', 'signin', r.email, { email: ` ${r.email.toUpperCase()} ` });
    const both = await Promise.all([post('email-code/use', c), post('email-code/use', c)]);
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 409], 'one code, one sign-in');
    const now = ok(await session(both.find((x) => x.status === 200)!.body.token));
    assert.equal(now.user.id, before.user.id);
    assert.equal(now.businesses[0].locations[0].id, r.locationId);
    assert.deepEqual(now.businesses, before.businesses);

    await forget();
    const unconfirmed = await person(false);
    const nobody = address('nobody');
    const answers = [];
    for (const email of [r.email, unconfirmed.email, nobody])
      for (const path of ['email-code', 'password/email']) {
        const x = await post(path, { email });
        assert.match(x.body.challengeId, /^[0-9a-f-]{36}$/);
        const used = await post(`${path}/use`, { challengeId: x.body.challengeId, code: '12', ...(path === 'email-code' ? {} : { password: 'some-new-password' }) });
        answers.push(JSON.stringify([x.status, { ...x.body, challengeId: '' }, used.status, code(used), (await post(path, { email })).status]));
      }
    assert.equal(new Set(answers).size, 1, answers.join('\n'));
    assert.equal(mail(nobody).length, 0, 'nothing is sent to an address without an account');
    assert.deepEqual(
      mail(unconfirmed.email).map((m) => [m.kind, m.code]),
      [
        ['not_confirmed', null],
        ['not_confirmed', null],
      ],
    );
  });

  it('a new password by email ends every other way in and gives an owner the next recovery code', async () => {
    const r = await burgerRestaurant(s, 'Reset Bistro');
    await confirm(r.owner, r.email);
    const kept = ok(await signIn(r.email, r.password, { remember: true })).token;
    const oldRecovery = ok(await post('recovery-code', { password: r.password }, r.owner)).recoveryCode as string;
    const c = await ask('password/email', 'reset', r.email, { email: r.email });
    assert.equal(code(await post('password/email/use', { ...c, password: 'short' })), 'WEAK_PASSWORD');
    assert.equal(code(await post('email-code/use', c)), 'CODE_EXPIRED', 'a code is good for one purpose');
    const done = ok(await post('password/email/use', { ...c, password: 'owners-new-password' }));
    assert.match(done.recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    assert.equal((await session(kept)).status, 401);
    assert.equal((await session(r.owner.token)).status, 401);
    assert.equal((await signIn(r.email, r.password)).status, 401);
    assert.equal((await post('recovery-code/use', { email: r.email, code: oldRecovery, password: 'another-password' })).status, 422);
    assert.equal(ok(await session(done.token)).businesses.length, 1);
    assert.equal(mail(r.email, 'password_changed').length, 1, 'and they are told');
    const audit = await s.sql(`SELECT action FROM audit_events WHERE business_id = $1 AND action LIKE 'access.password.%'`, [r.businessId]);
    assert.ok(audit.some((a) => a.action === 'access.password.reset_by_email'));

    // A manager gets no recovery code: the owner helps them.
    const m = await manager({ ...r, owner: { token: done.token } });
    await confirm(m, m.email);
    assert.equal(
      ok(await post('password/email/use', { ...(await ask('password/email', 'reset', m.email, { email: m.email })), password: 'managers-next-password' })).recoveryCode,
      null,
    );
  });

  it('an account made with a code has no password until one is created, and stays the same account', async () => {
    const email = address('fresh');
    const c = await ask('signup/code', 'signup', email, { email, displayName: 'Fran Fresh' });
    const made = ok(await post('signup/code/use', c));
    const who = { token: made.token as string };
    const before = ok(await session(who.token)).user;
    assert.deepEqual([before.emailConfirmed, before.hasPassword, before.displayName], [true, false, 'Fran Fresh']);
    assert.match(made.recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    assert.equal((await signIn(email, 'anything-at-all')).status, 401);
    assert.equal(code(await post('password', { currentPassword: 'x', newPassword: 'a-first-password' }, who)), 'NO_PASSWORD');
    assert.equal(code(await post('password/create', { newPassword: 'a-first-password', proof: { password: 'guess' } }, who)), 'NO_PASSWORD');
    const proof = await ask('proof-code', 'proof', email, {}, who);
    assert.equal(code(await post('password/create', { newPassword: 'short', proof }, who)), 'WEAK_PASSWORD');
    ok(await post('password/create', { newPassword: 'a-first-password', proof }, who));
    assert.equal(code(await post('password/create', { newPassword: 'a-second-password', proof }, who)), 'HAS_PASSWORD');
    assert.equal((await session(who.token)).status, 200, 'still signed in here');
    const after = ok(await session(ok(await signIn(email, 'a-first-password')).token)).user;
    assert.equal(after.id, before.id);
    assert.equal(after.hasPassword, true);

    // The address now has an account: whoever asks again gets the same answer, and the mailbox gets no code.
    await forget();
    const again = await post('signup/code', { email, displayName: 'Somebody Else' });
    assert.equal(again.status, 200);
    assert.equal(mail(email)[0]?.kind, 'signup_exists');
    assert.equal(mail(email)[0]?.code, null);

    // Two codes for one address make one account.
    const twice = address('twice');
    const one = await ask('signup/code', 'signup', twice, { email: twice, displayName: 'Tia' });
    await forget();
    const two = await ask('signup/code', 'signup', twice, { email: twice, displayName: 'Tia' });
    const results = await Promise.all([post('signup/code/use', one), post('signup/code/use', two)]);
    assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
    assert.equal(results.map(code).find(Boolean), 'EMAIL_IN_USE');
  });

  it('a new address takes over only once its code came back, and the old one is told', async () => {
    const p = await person();
    const who = { token: p.token };
    const next = address('moved');
    assert.equal(code(await post('email/change', { email: next, proof: { password: 'not-this-one' } }, who)), 'WRONG_PASSWORD');
    assert.equal(code(await post('email/change', { email: p.email, proof: { password: p.password } }, who)), 'SAME_EMAIL');
    const old = await ask('email-code', 'signin', p.email, { email: p.email });
    const c = await ask('email/change', 'change', next, { email: next, proof: { password: p.password } }, who);
    assert.equal(ok(await session(p.token)).user.email, p.email, 'nothing changed yet');
    assert.deepEqual(ok(await post('email/confirm/use', c, who)), { email: next, emailConfirmed: true });
    assert.equal(mail(p.email, 'email_changed').length, 1);
    assert.equal(code(await post('email-code/use', old)), 'CODE_EXPIRED', 'a code on its way to the old address opens nothing');
    assert.equal((await signIn(p.email, p.password)).status, 401);
    ok(await signIn(next, p.password));

    const other = await person();
    const taken = ok(await post('email/change', { email: other.email, proof: { password: p.password } }, who));
    assert.equal(mail(other.email)[0]?.kind, 'signup_exists');
    assert.equal(code(await post('email/confirm/use', { challengeId: taken.challengeId, code: '123456' }, who)), 'INVALID_CODE');
  });

  it('a remembered device stays for thirty days, is listed, and can be ended from another one', async () => {
    const p = await person();
    const phone = ok(await signIn(p.email, p.password, { remember: true, deviceLabel: '  Pia\u0000’s iPhone ' }));
    const days = (at: string) => (new Date(at).getTime() - Date.now()) / 86_400_000;
    assert.ok(days(phone.expiresAt) > 29.9 && days(phone.expiresAt) <= 30);
    assert.equal(ok(await session(phone.token)).trustedUntil, phone.expiresAt);
    assert.equal(ok(await session(p.token)).trustedUntil, null);
    assert.ok(days(ok(await signIn(p.email, p.password, { deviceLabel: 'Chrome' })).expiresAt) < 0.51);
    const list = ok(await s.http('GET', `${A}/sessions`, { token: phone.token })).sessions as any[];
    assert.deepEqual(
      list.map((x) => [x.deviceLabel, x.current, x.trusted]),
      [
        ['Pia ’s iPhone', true, true],
        ['Chrome', false, false],
        [null, false, false],
      ],
    );
    const stranger = await person();
    assert.equal((await post('sessions/end', { sessionId: list[1].id }, { token: stranger.token })).status, 404);
    assert.deepEqual(ok(await post('sessions/end', { sessionId: list[1].id }, { token: phone.token })), { ended: 1 });
    ok(await signIn(p.email, p.password));
    assert.deepEqual(ok(await post('sessions/end-others', {}, { token: phone.token })), { ended: 2 });
    assert.equal((await session(p.token)).status, 401);
    assert.equal((await session(phone.token)).status, 200);
    // Asking for it does not make a shared or an expired sign-in last.
    await s.sql(`UPDATE sessions SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE email = $1)`, [p.email]);
    assert.equal(code(await session(phone.token)), 'SESSION_EXPIRED');
  });

  it('signing out elsewhere and account changes leave kitchen screens alone, and those screens cannot make them', async () => {
    const r = await burgerRestaurant(s, 'Kitchen Bistro');
    const cook = await staffOnDevice(
      s,
      r,
      { name: 'Gary Grill', role: 'kitchen', stationIds: [r.stations.grill!] },
      { label: 'Grill tablet', mode: 'station', stationIds: [r.stations.grill!] },
    );
    const now = ok(await s.http('GET', '/api/v1/session', cook));
    assert.deepEqual([now.user.emailConfirmed, now.user.hasPassword, now.trustedUntil], [null, null, null]);
    const missing = '00000000-0000-4000-8000-000000000000';
    for (const [path, body] of [
      ['email/confirm', {}],
      ['proof-code', {}],
      ['sessions/end-others', {}],
      ['sessions/end', { sessionId: missing }],
      ['password/create', { newPassword: 'cooks-new-password', proof: { password: 'x' } }],
      ['email/change', { email: 'x@example.test', proof: { password: 'x' } }],
      ['account/delete', { proof: { password: 'kitchen-staff-password' }, restaurants: [] }],
    ] as const)
      assert.equal(code(await post(path, body, cook)), 'PERMISSION_DENIED', path);
    for (const path of ['sessions', 'account/deletion']) assert.equal((await s.http('GET', `${A}/${path}`, cook)).status, 403, path);
    const own = (await s.sql(`SELECT u.email FROM users u JOIN sessions x ON x.user_id = u.id WHERE x.kind = 'pin' AND u.display_name = 'Gary Grill'`))[0].email as string;
    const phone = { token: ok(await signIn(own, 'kitchen-staff-password')).token as string };
    assert.equal(
      ok(await s.http('GET', `${A}/sessions`, phone)).sessions.some((x: any) => x.deviceLabel === 'Grill tablet'),
      false,
    );
    ok(await post('sessions/end-others', {}, phone));
    assert.equal((await s.http('GET', '/api/v1/session', cook)).status, 200, 'the grill keeps running');
  });

  it('a person who only works somewhere deletes their account; the restaurant goes on without their name', async () => {
    const r = await burgerRestaurant(s, 'Leaving Bistro');
    const m = await manager(r);
    await confirm(m, m.email);
    await sendTicket(s, r, { ticket: '0077', items: [{ catalogId: 'itm_burger', qty: '1' }] });
    await s.drain();
    const preview = ok(await s.http('GET', `${A}/account/deletion`, m));
    assert.deepEqual(preview.restaurants, [{ businessId: r.businessId, name: 'Leaving Bistro', role: 'manager', openTickets: 0, pairedDevices: 0, locations: 1, canHandTo: [] }]);
    assert.equal(ok(await s.http('GET', `${A}/account/deletion`, r.owner)).restaurants[0].openTickets, 1);
    assert.equal(code(await post('account/delete', { proof: { password: 'wrong-password' }, restaurants: [] }, m)), 'WRONG_PASSWORD');
    assert.equal(
      code(await post('account/delete', { proof: { password: 'managers-password' }, restaurants: [{ businessId: r.businessId, action: 'close' }] }, m)),
      'RESTAURANTS_CHANGED',
    );
    const proof = await ask('proof-code', 'proof', m.email, {}, m);
    const twice = await Promise.all([post('account/delete', { proof, restaurants: [] }, m), post('account/delete', { proof, restaurants: [] }, m)]);
    assert.equal(twice.filter((x) => x.status === 200).length, 1);
    assert.equal(code(await session(m.token)), 'ACCOUNT_DELETED');
    assert.equal(mail(m.email, 'account_deleted').length, 1);
    const team = (await s.get(r.owner, `/api/v1/locations/${r.locationId}/team`)) as any;
    assert.ok(!JSON.stringify(team).includes(m.email));
    // Nothing that identifies them is left outside the audit log.
    for (const [table, where] of [
      ['users', 'u::text LIKE $1'],
      ['invitations', 'u::text LIKE $1'],
      ['account_codes', 'u::text LIKE $1'],
      ['auth_throttle', 'u::text LIKE $1'],
      ['command_receipts', 'u::text LIKE $1'],
      ['location_events', 'u::text LIKE $1'],
    ])
      assert.deepEqual(await s.sql(`SELECT u::text FROM ${table} u WHERE ${where}`, [`%${m.email}%`]), [], table);
    assert.equal((await signIn(m.email, 'managers-password')).status, 401);
    // The address is free, and the new account has nothing to do with the old one.
    const fresh = ok(await post('signup', { email: m.email, password: 'a-fresh-password', displayName: 'Mia again' }));
    assert.equal(ok(await session(fresh.token)).businesses.length, 0);
  });

  it('an owner hands the restaurant over or closes it, and nothing happens by halves', async () => {
    const r = await burgerRestaurant(s, 'Handed Bistro');
    const second = ok(
      await s.http('POST', '/api/v1/businesses', {
        ...r.owner,
        body: { businessName: 'Closing Cafe', locationName: 'Main', timezone: 'America/New_York', serviceDayCutoff: '04:00' },
      }),
    );
    const cook = await staffOnDevice(
      s,
      r,
      { name: 'Gina Grill', role: 'kitchen', stationIds: [r.stations.grill!] },
      { label: 'Grill tablet', mode: 'station', stationIds: [r.stations.grill!] },
    );
    const m = await manager(r);
    await confirm(m, m.email);
    const preview = ok(await s.http('GET', `${A}/account/deletion`, r.owner));
    const handed = preview.restaurants.find((x: any) => x.businessId === r.businessId);
    assert.deepEqual(handed.canHandTo, [{ membershipId: m.membershipId, displayName: 'Mia Manager' }]);
    assert.equal(handed.pairedDevices, 1);
    const go = (restaurants: unknown[]) => post('account/delete', { proof: { password: r.password }, restaurants }, r.owner);
    const hand = { businessId: r.businessId, action: 'hand_over', membershipId: m.membershipId };
    const close = { businessId: second.businessId, action: 'close' };
    for (const wrongly of [[], [hand], [hand, hand], [{ ...hand, membershipId: second.businessId }, close]])
      assert.equal(code(await go(wrongly)), 'RESTAURANTS_CHANGED', JSON.stringify(wrongly));
    assert.equal((await session(r.owner.token)).status, 200, 'and until it is right, nothing changed');
    assert.equal((await s.sql('SELECT status FROM businesses WHERE id = $1', [second.businessId]))[0].status, 'active');

    ok(await go([hand, close]));
    assert.equal(code(await session(r.owner.token)), 'ACCOUNT_DELETED');
    const now = ok(await session(m.token));
    assert.equal(now.businesses.find((b: any) => b.id === r.businessId).role, 'owner');
    ok(await post('recovery-code', { password: 'managers-password' }, m));
    assert.equal(mail(m.email, 'now_owner').length, 1);
    assert.match(mail(m.email, 'now_owner')[0]!.text, /Handed Bistro/);
    assert.equal((await s.http('GET', `/api/v1/locations/${r.locationId}/board`, cook)).status, 200, 'the kitchen goes on');
    await s.cmd({ token: m.token }, r.locationId, 'access.invite', { displayName: 'Next', email: address('next'), role: 'manager' });
    assert.equal((await s.sql('SELECT status FROM businesses WHERE id = $1', [second.businessId]))[0].status, 'suspended');
    const audit = await s.sql(`SELECT action, actor_label FROM audit_events WHERE action IN ('business.handed_over', 'business.closed') ORDER BY action`);
    assert.deepEqual(audit, [
      { action: 'business.closed', actor_label: 'Olivia Owner' },
      { action: 'business.handed_over', actor_label: 'Olivia Owner' },
    ]);
  });

  it('closing a restaurant stops its screens and its team, and its records stay', async () => {
    const r = await burgerRestaurant(s, 'Closed Bistro');
    const cook = await staffOnDevice(s, r, { name: 'Eli Expediter', role: 'expediter' }, { label: 'Pass tablet', mode: 'expediter' });
    const m = await manager(r);
    await sendTicket(s, r, { ticket: '0088', items: [{ catalogId: 'itm_burger', qty: '1' }] });
    await s.drain();
    const stream = await s.sse(cook, r.locationId);
    const orders = await s.sql('SELECT count(*)::int AS n FROM commercial_orders WHERE business_id = $1', [r.businessId]);
    ok(await post('account/delete', { proof: { password: r.password }, restaurants: [{ businessId: r.businessId, action: 'close' }] }, r.owner));
    assert.equal((await s.http('GET', `/api/v1/locations/${r.locationId}/board`, cook)).status, 401);
    assert.notEqual((await s.http('GET', `/api/v1/locations/${r.locationId}/board`, m)).status, 200);
    assert.equal(ok(await session(m.token)).businesses.length, 0, 'the manager still has their own account');
    await Promise.race([stream.closed, new Promise((_, reject) => setTimeout(() => reject(new Error('the screen kept its stream')), 6000))]);
    assert.deepEqual(await s.sql('SELECT count(*)::int AS n FROM commercial_orders WHERE business_id = $1', [r.businessId]), orders);
    assert.equal((await s.sql('SELECT status FROM pos_connections WHERE business_id = $1', [r.businessId]))[0].status, 'disconnected');
    ok(await signIn(m.email, 'managers-password'));
  });

  it('a demo restaurant ends with the account that opened it', async () => {
    const p = await person(false);
    const who = { token: p.token };
    const made = await s.http('POST', '/api/v1/demo-restaurant', { ...who, body: { timezone: 'America/New_York' } });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.deepEqual(ok(await s.http('GET', `${A}/account/deletion`, who)).restaurants, []);
    ok(await post('account/delete', { proof: { password: p.password }, restaurants: [] }, who));
    assert.equal((await s.sql(`SELECT count(*)::int AS n FROM businesses WHERE demo_for IS NOT NULL AND status = 'active'`))[0].n, 0);
  });

  it('deleting while the kitchen works and the team changes ends one way or the other, never stuck', async () => {
    for (let round = 0; round < 4; round++) {
      const r = await burgerRestaurant(s, `Race Bistro ${round}`);
      const m = await manager(r);
      const later = (i: number) => new Promise((resolve) => setTimeout(resolve, i * 9 + round * 5));
      const busy = Array.from({ length: 6 }, async (_, i) => {
        await later(i);
        return s.tryCmd(r.owner, r.locationId, 'access.invite', { displayName: `New ${i}`, email: address('new'), role: 'manager' });
      });
      const signins = Array.from({ length: 6 }, async (_, i) => {
        await later(i);
        return signIn(r.email, r.password);
      });
      const removal = later(round).then(() => s.tryCmd(r.owner, r.locationId, 'access.revokeMembership', { membershipId: m.membershipId }));
      const done = await post(
        'account/delete',
        { proof: { password: r.password }, restaurants: [{ businessId: r.businessId, action: 'hand_over', membershipId: m.membershipId }] },
        r.owner,
      );
      const all = [...(await Promise.all(busy)), ...(await Promise.all(signins)), await removal];
      assert.ok(
        all.every((x) => x.status < 500),
        JSON.stringify(all.filter((x) => x.status >= 500).map((x) => x.body)),
      );
      if (done.status === 200) {
        assert.equal(ok(await session(m.token)).businesses[0].role, 'owner');
        for (const x of all.filter((y) => y.body?.token)) assert.equal((await session(x.body.token)).status, 401, 'signed in to an account that is gone');
      } else {
        assert.equal(code(done), 'RESTAURANTS_CHANGED');
        assert.equal((await session(r.owner.token)).status, 200);
      }
      await forget();
    }
  });

  it('messages are in the language of the person, and the mailbox answers only to this machine', async () => {
    const p = await person(false);
    ok(await post('email/confirm', {}, { token: p.token }, { 'accept-language': 'es-MX,es;q=0.9' }));
    const m = mail(p.email, 'confirm')[0]!;
    assert.equal(m.subject, 'Confirma tu correo para Relay');
    assert.ok(m.text.includes(m.code!));
    const server = await serveMailbox(s.runtime.mailbox, 0);
    try {
      const { port, address: on } = server.address() as AddressInfo;
      assert.equal(on, '127.0.0.1');
      const at = `http://127.0.0.1:${port}`;
      const seen = (await (await fetch(`${at}/messages?to=${p.email}`)).json()) as any;
      assert.deepEqual(Object.keys(seen.messages[0]).sort(), ['at', 'code', 'kind', 'subject', 'text', 'to']);
      assert.match(await (await fetch(at)).text(), /Relay test mailbox/);
      assert.equal((await fetch(at, { headers: { origin: 'https://example.test' } })).status, 403);
      const { request } = await import('node:http');
      const rebound = await new Promise((resolve) => request({ host: '127.0.0.1', port, headers: { host: 'evil.example.test' } }, (res) => resolve(res.statusCode)).end());
      assert.equal(rebound, 403);
    } finally {
      server.close();
    }
  });
});
