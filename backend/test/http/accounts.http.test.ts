// The person's own account over HTTP, as the apps use it: codes by email, remembered devices, signing out
// elsewhere, and the end of an account. docs/architecture/accounts.md is the contract.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type MailKind, serveMailbox } from '../../src/app/mail.ts';
import { pruneCodes } from '../../src/worker/loop.ts';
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
    // A restaurant made before the password: it must be the same one afterwards.
    ok(await s.http('POST', '/api/v1/businesses', { token: who.token, body: { businessName: 'Fresh Start', locationName: 'Main', timezone: 'America/New_York' } }));
    const restaurants = ok(await session(who.token)).businesses;
    assert.equal(restaurants.length, 1);
    const proof = await ask('proof-code', 'proof', email, {}, who);
    assert.equal(code(await post('password/create', { newPassword: 'short', proof }, who)), 'WEAK_PASSWORD');
    ok(await post('password/create', { newPassword: 'a-first-password', proof }, who));
    assert.equal(code(await post('password/create', { newPassword: 'a-second-password', proof }, who)), 'HAS_PASSWORD');
    assert.equal((await session(who.token)).status, 200, 'still signed in here');
    const byPassword = ok(await session(ok(await signIn(email, 'a-first-password')).token));
    const after = byPassword.user;
    assert.equal(after.id, before.id);
    assert.deepEqual(byPassword.businesses, restaurants, 'the same restaurants and roles, and none added');
    assert.equal(after.hasPassword, true);

    // The address now has an account: whoever asks again gets the same answer, and the mailbox gets no code.
    await forget();
    const again = await post('signup/code', { email, displayName: 'Somebody Else' });
    assert.equal(again.status, 200);
    assert.equal(mail(email)[0]?.kind, 'signup_exists');
    assert.equal(mail(email)[0]?.code, null);

    // A proof is good for one thing, and a name that cannot be stored is a wrong request.
    const used = await ask('proof-code', 'proof', email, {}, who);
    const recoveries = await Promise.all([post('recovery-code', { proof: used }, who), post('recovery-code', { proof: used }, who)]);
    assert.deepEqual(recoveries.map((x) => code(x) ?? x.status).sort(), [200, 'CODE_EXPIRED']);
    assert.equal((await post('signup/code', { email: address(), displayName: 'A\u0000B' })).status, 400);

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
    // Things they did, and something another person did to their access.
    assert.equal((await s.http('GET', `/api/v1/locations/${r.locationId}/exports/audit`, m)).status, 200);
    await s.cmd(r.owner, r.locationId, 'access.createPasswordReset', { membershipId: m.membershipId });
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
    assert.deepEqual(twice.map((x) => code(x) ?? x.status).sort(), [200, 'ACCOUNT_DELETED']);
    assert.equal(code(await session(m.token)), 'ACCOUNT_DELETED');
    assert.equal(mail(m.email, 'account_deleted').length, 1);
    const team = (await s.get(r.owner, `/api/v1/locations/${r.locationId}/team`)) as any;
    assert.ok(!JSON.stringify(team).includes(m.email));
    // The record of changes still says what happened, without the name.
    const record = await s.sql(`SELECT action, actor_label, detail FROM audit_events WHERE actor_user_id = (SELECT user_id FROM memberships WHERE id = $1) ORDER BY committed_at`, [
      m.membershipId,
    ]);
    assert.ok(record.some((e) => e.action === 'export.created') && record.some((e) => e.action === 'access.member.left'));
    assert.deepEqual([...new Set(record.map((e) => e.actor_label))], ['Deleted account']);
    const reset = (await s.sql(`SELECT actor_label, detail FROM audit_events WHERE action = 'access.password_reset.created' AND object_id = $1`, [m.membershipId]))[0];
    assert.deepEqual([reset.actor_label === 'Deleted account', reset.detail.member], [false, 'Deleted account'], 'the owner is still named');
    // Something of theirs that is saved a moment later does not bring the name back.
    await s.sql(
      `INSERT INTO audit_events (business_id, actor_user_id, actor_label, action) SELECT business_id, user_id, 'Mia Manager', 'test.late' FROM memberships WHERE id = $1`,
      [m.membershipId],
    );
    assert.equal((await s.sql(`SELECT actor_label FROM audit_events WHERE action = 'test.late' AND business_id = $1`, [r.businessId]))[0].actor_label, 'Deleted account');
    // Nothing that identifies them is left anywhere in this restaurant.
    const columns = await s.sql(`SELECT c.table_name AS t FROM information_schema.columns c JOIN information_schema.tables b USING (table_schema, table_name)
      WHERE c.table_schema = 'public' AND b.table_type = 'BASE TABLE' AND c.column_name = 'business_id'`);
    assert.ok(columns.length > 20);
    for (const { t } of columns)
      assert.deepEqual(
        await s.sql(`SELECT u::text FROM ${t} u WHERE business_id = $1 AND (u::text LIKE $2 OR u::text LIKE '%Mia Manager%')`, [r.businessId, `%${m.email}%`]),
        [],
        t,
      );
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
      { action: 'business.closed', actor_label: 'Deleted account' },
      { action: 'business.handed_over', actor_label: 'Deleted account' },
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
    const pairing = (await s.cmd(r.owner, r.locationId, 'access.createEnrollment', { label: 'Late tablet', mode: 'expediter' })).result.shownOnce.code as string;
    const open = await invite(r, address('late'), 'manager');
    ok(await post('account/delete', { proof: { password: r.password }, restaurants: [{ businessId: r.businessId, action: 'close' }] }, r.owner));
    assert.equal((await s.http('GET', `/api/v1/locations/${r.locationId}/board`, cook)).status, 401);
    assert.notEqual((await s.http('GET', `/api/v1/locations/${r.locationId}/board`, m)).status, 200);
    assert.equal(ok(await session(m.token)).businesses.length, 0, 'the manager still has their own account');
    await Promise.race([stream.closed, new Promise((_, reject) => setTimeout(() => reject(new Error('the screen kept its stream')), 6000))]);
    assert.deepEqual(await s.sql('SELECT count(*)::int AS n FROM commercial_orders WHERE business_id = $1', [r.businessId]), orders);
    assert.equal((await s.sql('SELECT status FROM pos_connections WHERE business_id = $1', [r.businessId]))[0].status, 'disconnected');
    assert.deepEqual(await s.sql('SELECT ref FROM provider_secrets WHERE business_id = $1', [r.businessId]), [], 'and the key to its POS is gone');
    ok(await signIn(m.email, 'managers-password'));
    assert.notEqual((await post('devices/enroll', { code: pairing })).status, 200, 'a pairing code from before pairs nothing');
    assert.notEqual((await post('invitations/redeem', { code: open, password: 'a-late-password' })).status, 200);
    const [left] = await s.sql(
      `SELECT (SELECT count(*) FROM memberships WHERE business_id = $1 AND status = 'active')::int AS members, (SELECT count(*) FROM devices WHERE business_id = $1 AND status = 'active')::int AS devices,
              (SELECT count(*) FROM location_grants WHERE business_id = $1 AND revoked_at IS NULL)::int AS grants,
              (SELECT count(*) FROM invitations WHERE business_id = $1 AND redeemed_at IS NULL AND revoked_at IS NULL)::int AS invitations`,
      [r.businessId],
    );
    assert.deepEqual(left, { members: 0, devices: 0, grants: 0, invitations: 0 });
    // The manager starts somewhere else, and the owner there can help with a forgotten password.
    const elsewhere = await burgerRestaurant(s, 'Next Bistro');
    ok(await post('invitations/redeem', { code: await invite(elsewhere, m.email, 'manager'), password: 'managers-password' }));
    const there = (await s.get(elsewhere.owner, `/api/v1/locations/${elsewhere.locationId}/team`)).members.find((x: any) => x.email === m.email);
    await s.cmd(elsewhere.owner, elsewhere.locationId, 'access.createPasswordReset', { membershipId: there.membershipId });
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

  it('deleting while the team changes ends one way or the other, with exactly one owner, never stuck', async () => {
    let handedOver = 0;
    let removed = 0;
    const p = await person(false);
    const began = Date.now();
    ok(await signIn(p.email, p.password));
    const onePassword = Date.now() - began;
    for (let round = 0; round < 10; round++) {
      const r = await burgerRestaurant(s, `Race Bistro ${round}`);
      const m = await manager(r);
      const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const signins = Array.from({ length: 5 }, async (_, i) => {
        await later(i * 15);
        return signIn(r.email, r.password);
      });
      const invites = Array.from({ length: 4 }, async (_, i) => {
        await later(i * 15);
        return s.tryCmd(r.owner, r.locationId, 'access.invite', { displayName: `New ${i}`, email: address('new'), role: 'manager' });
      });
      // The deletion checks the password first, which takes about as long as a sign-in here: the removal lands before, during and after it.
      const removal = later(round * 0.25 * onePassword).then(() =>
        s.tryCmd(r.owner, r.locationId, 'access.revokeMember', { membershipId: m.membershipId, reason: 'Left the restaurant' }),
      );
      const done = await post(
        'account/delete',
        { proof: { password: r.password }, restaurants: [{ businessId: r.businessId, action: 'hand_over', membershipId: m.membershipId }] },
        r.owner,
      );
      const gone = await removal;
      const others = [...(await Promise.all(signins)), ...(await Promise.all(invites))];
      assert.deepEqual(
        [...others, gone].filter((x) => x.status >= 500).map((x) => x.body),
        [],
      );
      const owners = await s.sql(
        `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1 AND m.role = 'owner' AND m.status = 'active' AND u.status = 'active'`,
        [r.businessId],
      );
      if (done.status === 200) {
        handedOver++;
        assert.notEqual(gone.status, 200, 'the new owner cannot have been removed as a manager');
        assert.deepEqual(owners, [{ email: m.email }]);
        for (const x of others.filter((y) => y.body?.token)) assert.equal((await session(x.body.token)).status, 401, 'signed in to an account that is gone');
      } else {
        removed++;
        assert.equal(code(done), 'RESTAURANTS_CHANGED');
        assert.equal(gone.status, 200, JSON.stringify(gone.body));
        assert.deepEqual(owners, [{ email: r.email }]);
        assert.equal((await session(r.owner.token)).status, 200);
      }
      await forget();
    }
    assert.ok(handedOver > 0 && removed > 0, `both orders have to occur: ${handedOver} handed over, ${removed} removed first`);
  });

  it('nobody who left comes back through something they opened before', async () => {
    const open = async (r: Restaurant, who: { token: string }, name: string) => {
      const invitation = (await s.cmd(who, r.locationId, 'access.invite', { displayName: 'Second Self', email: address(name), role: 'expediter' })).result.shownOnce.code as string;
      const pairing = (await s.cmd(who, r.locationId, 'access.createEnrollment', { label: 'Pocket tablet', mode: 'expediter' })).result.shownOnce.code as string;
      return async () => [
        code(await post('invitations/redeem', { code: invitation, password: 'a-second-password', pin: '739264' })),
        (await post('devices/enroll', { code: pairing })).status !== 200,
      ];
    };
    const r = await burgerRestaurant(s, 'Backdoor Bistro');
    const boss = await manager(r);
    const all = (await s.get(r.owner, `/api/v1/locations/${r.locationId}/team`)).members.find((x: any) => x.membershipId === boss.membershipId).permissions as string[];
    await s.cmd(r.owner, r.locationId, 'access.updateGrant', { membershipId: boss.membershipId, permissions: [...new Set([...all, 'team.manage', 'devices.manage'])] });
    const theirs = await open(r, boss, 'removed');
    const kept = await invite(r, address('kept'), 'manager');
    await s.cmd(r.owner, r.locationId, 'access.revokeMember', { membershipId: boss.membershipId, reason: 'Left the team' });
    assert.deepEqual(await theirs(), ['INVITATION_REVOKED', true], 'a manager who was removed');
    ok(await post('invitations/redeem', { code: kept, password: 'managers-password' }));

    const next = await manager(r);
    const owners = await open(r, r.owner, 'handed');
    ok(
      await post('account/delete', { proof: { password: r.password }, restaurants: [{ businessId: r.businessId, action: 'hand_over', membershipId: next.membershipId }] }, r.owner),
    );
    assert.deepEqual(await owners(), ['INVITATION_REVOKED', true], 'an owner who handed the restaurant over');
  });

  it('an invitation or a code is worth no more than its maker may do when it is used', async () => {
    const r = await burgerRestaurant(s, 'Less Bistro');
    const made = async (who: { token: string }) => ({
      invitation: (await s.cmd(who, r.locationId, 'access.invite', { displayName: 'Second Self', email: address('less'), role: 'expediter' })).result.shownOnce.code as string,
      pairing: (await s.cmd(who, r.locationId, 'access.createEnrollment', { label: 'Pocket tablet', mode: 'expediter' })).result.shownOnce.code as string,
    });
    const used = async (x: { invitation: string; pairing: string }) => [
      code(await post('invitations/redeem', { code: x.invitation, password: 'a-second-password', pin: '739264' })),
      code(await post('devices/enroll', { code: x.pairing })),
    ];
    const boss = await manager(r);
    const has = (await s.get(r.owner, `/api/v1/locations/${r.locationId}/team`)).members.find((x: any) => x.membershipId === boss.membershipId).permissions as string[];
    const full = [...new Set([...has, 'team.manage', 'devices.manage'])];
    const allow = (permissions: string[]) => s.cmd(r.owner, r.locationId, 'access.updateGrant', { membershipId: boss.membershipId, permissions });
    await allow(full);
    const before = await made(boss);
    await allow(['orders.view']);
    const [noted] = await s.sql(`SELECT detail FROM audit_events WHERE action = 'access.grant.updated' AND object_id = $1 ORDER BY committed_at DESC LIMIT 1`, [boss.membershipId]);
    assert.equal(noted.detail.invitationsEnded, 1, 'the change record says so');
    assert.deepEqual(await used(before), ['INVITATION_REVOKED', 'PAIRING_CODE_EXPIRED'], 'allowed less than before');
    await allow(full);
    assert.deepEqual(await used(before), ['INVITATION_REVOKED', 'PAIRING_CODE_EXPIRED'], 'and what ended stays ended');
    const late = await made(boss);
    await s.sql(`UPDATE location_grants SET expires_at = now() - interval '1 minute' WHERE membership_id = $1 AND revoked_at IS NULL`, [boss.membershipId]);
    assert.deepEqual(await used(late), ['INVITATION_REVOKED', 'PAIRING_CODE_EXPIRED'], 'access that ran out');
  });

  it('an invitation made while its maker deletes their account opens nothing', async () => {
    const r = await burgerRestaurant(s, 'Hurried Bistro');
    const boss = await manager(r);
    const all = (await s.get(r.owner, `/api/v1/locations/${r.locationId}/team`)).members.find((x: any) => x.membershipId === boss.membershipId).permissions as string[];
    await s.cmd(r.owner, r.locationId, 'access.updateGrant', { membershipId: boss.membershipId, permissions: [...new Set([...all, 'team.manage'])] });
    const [gone, ...sent] = await Promise.all([
      post('account/delete', { proof: { password: 'managers-password' }, restaurants: [] }, boss),
      ...Array.from({ length: 12 }, () => s.tryCmd(boss, r.locationId, 'access.invite', { displayName: 'Second Self', email: address('hurry'), role: 'expediter' })),
    ]);
    ok(gone);
    for (const made of sent.filter((x) => x.status === 200))
      assert.equal(code(await post('invitations/redeem', { code: made.body.result.shownOnce.code, password: 'a-second-password', pin: '739264' })), 'INVITATION_REVOKED');
  });

  it('screens can be paired while the person who made their codes deletes their account', async () => {
    const r = await burgerRestaurant(s, 'Pairing Bistro');
    const next = await manager(r);
    const codes: string[] = [];
    for (let i = 0; i < 10; i++) codes.push((await s.cmd(r.owner, r.locationId, 'access.createEnrollment', { label: `Tablet ${i}`, mode: 'expediter' })).result.shownOnce.code);
    const [gone, ...paired] = await Promise.all([
      post('account/delete', { proof: { password: r.password }, restaurants: [{ businessId: r.businessId, action: 'hand_over', membershipId: next.membershipId }] }, r.owner),
      ...codes.map((c) => post('devices/enroll', { code: c })),
    ]);
    ok(gone);
    assert.deepEqual(
      paired.filter((x) => x.status !== 200 && code(x) !== 'PAIRING_CODE_EXPIRED').map((x) => x.body),
      [],
    );
  });

  it('a PIN typed at the moment of a hand-over never opens a screen as the owner', async () => {
    for (const wait of [0, 15, 30, 45]) {
      const r = await burgerRestaurant(s, `Moment Bistro ${wait}`);
      const mia = await staffOnDevice(s, r, { name: 'Mia Next', role: 'manager', pin: '739264' }, { label: 'Office tablet', mode: 'manager' });
      const unlocks = Array.from({ length: 4 }, async (_, i) => {
        await new Promise((resolve) => setTimeout(resolve, wait + i * 4));
        return post('device/unlock', { membershipId: mia.membershipId, pin: '739264' }, { device: mia.deviceToken });
      });
      ok(
        await post(
          'account/delete',
          { proof: { password: r.password }, restaurants: [{ businessId: r.businessId, action: 'hand_over', membershipId: mia.membershipId }] },
          r.owner,
        ),
      );
      for (const x of await Promise.all(unlocks)) {
        assert.ok(x.status < 500, JSON.stringify(x.body));
        if (x.status === 200) assert.notEqual((await session(x.body.token)).status, 200);
      }
    }
  });

  it('a new owner’s old PIN opens no shared screen, and what it had opened ends', async () => {
    const r = await burgerRestaurant(s, 'New Owner Bistro');
    const mia = await staffOnDevice(s, r, { name: 'Mia Next', role: 'manager', pin: '739264' }, { label: 'Office tablet', mode: 'manager' });
    ok(
      await post('account/delete', { proof: { password: r.password }, restaurants: [{ businessId: r.businessId, action: 'hand_over', membershipId: mia.membershipId }] }, r.owner),
    );
    assert.notEqual((await s.http('GET', '/api/v1/session', mia)).status, 200);
    assert.notEqual((await post('device/unlock', { membershipId: mia.membershipId, pin: '739264' }, { device: mia.deviceToken })).status, 200);
  });

  it('an email and name somebody only asked with are deleted a day after the code ended', async () => {
    const email = address('unfinished');
    ok(await post('signup/code', { email, displayName: 'Una Unfinished' }));
    const kept = () => s.sql('SELECT display_name FROM account_codes WHERE email = $1', [email]);
    await pruneCodes(s.runtime.integration);
    assert.equal((await kept()).length, 1);
    await s.sql(`UPDATE account_codes SET expires_at = now() - interval '25 hours' WHERE email = $1`, [email]);
    await pruneCodes(s.runtime.integration);
    assert.deepEqual(await kept(), []);
  });

  it('one person signed in cannot make Relay write to any number of strangers', async () => {
    const p = await person();
    await forget();
    let sent = 0;
    for (let i = 0; i < 25; i++) {
      const email = address('stranger');
      const r = await post('email/change', { email, proof: { password: p.password } }, { token: p.token });
      assert.ok(r.status === 200 || (r.status === 429 && r.body.error.retryAfterSeconds > 0), JSON.stringify(r.body));
      sent += mail(email).length;
    }
    assert.equal(sent, 20);
    // Many accounts at one place are counted together where nobody has confirmed the address yet.
    let wrote = 0;
    for (let i = 0; i < 65; i++) {
      const q = await person(false);
      if ((await post('email/confirm', {}, { token: q.token })).status === 200) wrote++;
    }
    assert.equal(wrote, 40, 'sixty in an hour, with the twenty before');
  });

  it('a restaurant made while its account is deleted is never left without anybody', async () => {
    for (let i = 0; i < 40; i++) {
      const p = await person(false);
      const making = new Promise((resolve) => setTimeout(resolve, 30 + (i % 20) * 1.5)).then(() =>
        s.http('POST', '/api/v1/businesses', { token: p.token, body: { businessName: 'Orphan', locationName: 'Main', timezone: 'America/New_York' } }),
      );
      const [gone, made] = await Promise.all([post('account/delete', { proof: { password: p.password }, restaurants: [] }, { token: p.token }), making]);
      if (gone.status === 200) assert.equal(code(made), 'ACCOUNT_DELETED');
      else assert.deepEqual([code(gone), made.status], ['RESTAURANTS_CHANGED', 200]);
    }
    // The same, with the order forced: the restaurant waits for the deletion, and then finds nobody.
    const p = await person(false);
    const hold = await s.owner.connect();
    await hold.query('BEGIN');
    await hold.query('SELECT 1 FROM users WHERE email = $1 FOR UPDATE', [p.email]);
    const making = s.http('POST', '/api/v1/businesses', { token: p.token, body: { businessName: 'Orphan', locationName: 'Main', timezone: 'America/New_York' } });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await hold.query('SELECT auth_end_person(id) FROM users WHERE email = $1', [p.email]);
    await hold.query('COMMIT');
    hold.release();
    assert.equal(code(await making), 'ACCOUNT_DELETED');
    const orphans = await s.sql(
      `SELECT 1 FROM businesses b JOIN memberships m ON m.business_id = b.id JOIN users u ON u.id = m.user_id WHERE b.status = 'active' AND m.status = 'active' AND u.status = 'deleted'`,
    );
    assert.deepEqual(orphans, []);
  });

  it('an account made with somebody else’s address cannot touch what belongs to that person', async () => {
    const r = await burgerRestaurant(s, 'Invited Bistro');
    const email = address('invited');
    const invitation = await invite(r, email, 'manager');
    const stranger = ok(await post('signup', { email, password: 'a-strangers-password', displayName: 'Stranger' }));
    ok(await post('account/delete', { proof: { password: 'a-strangers-password' }, restaurants: [] }, { token: stranger.token }));
    ok(await post('invitations/redeem', { code: invitation, password: 'the-real-password' }));

    // A manager who moved to another address, and somebody who takes the one from before.
    const m = await manager(r);
    await confirm(m, m.email);
    const next = address('moved');
    ok(await post('email/confirm/use', await ask('email/change', 'change', next, { email: next, proof: { password: 'managers-password' } }, m), m));
    const taker = ok(await post('signup', { email: m.email, password: 'a-strangers-password', displayName: 'Taker' }));
    ok(await post('account/delete', { proof: { password: 'a-strangers-password' }, restaurants: [] }, { token: taker.token }));
    assert.equal((await s.sql('SELECT display_name FROM invitations WHERE email = $1', [m.email]))[0].display_name, 'Mia Manager');

    // Nobody can take the empty address of an account before it is deleted.
    const p = await person(false);
    const id = ok(await session(p.token)).user.id as string;
    ok(await post('signup', { email: `deleted-${id}@deleted.invalid`, password: 'a-strangers-password', displayName: 'Blocker' }));
    ok(await post('account/delete', { proof: { password: p.password }, restaurants: [] }, { token: p.token }));
  });

  it('nothing with an earlier name or address stays behind, and the wait for the next message does', async () => {
    const r = await burgerRestaurant(s, 'Traces Bistro');
    const first = address('first');
    await invite(r, first, 'manager');
    const m = await manager(r, first);
    await confirm(m, first);
    const second = address('second');
    ok(await post('email/confirm/use', await ask('email/change', 'change', second, { email: second, proof: { password: 'managers-password' } }, m), m));
    ok(await post('account/delete', { proof: { password: 'managers-password' }, restaurants: [] }, m));
    const tables = await s.sql(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'audit_events'`);
    for (const { name } of tables)
      for (const email of [first, second]) assert.deepEqual(await s.sql(`SELECT t::text FROM ${name} t WHERE t::text LIKE $1`, [`%${email}%`]), [], `${email} in ${name}`);
    assert.deepEqual(await s.sql(`SELECT 1 FROM invitations WHERE display_name = 'Mia Manager' AND business_id = $1`, [r.businessId]), []);
    const [left] = await s.sql(`SELECT actor_label FROM audit_events WHERE business_id = $1 AND action = 'access.member.left'`, [r.businessId]);
    assert.equal(left.actor_label, 'Deleted account', 'the owner can see that somebody left');

    await forget();
    const target = address('target');
    const again = async () => {
      const token = ok(await post('signup', { email: target, password: 'a-strangers-password', displayName: 'S' })).token as string;
      const asked = await post('email/confirm', {}, { token });
      ok(await post('account/delete', { proof: { password: 'a-strangers-password' }, restaurants: [] }, { token }));
      return asked.status;
    };
    assert.deepEqual([await again(), await again()], [200, 429], 'an account that comes and goes does not send message after message');
  });

  it('a code the last owner made does not open the new owner’s account', async () => {
    const r = await burgerRestaurant(s, 'Handover Bistro');
    const m = await manager(r);
    const other = await manager(r);
    const make = async (membershipId: string) => (await s.cmd(r.owner, r.locationId, 'access.createPasswordReset', { membershipId })).result.shownOnce.code as string;
    const codes = [await make(m.membershipId), await make(other.membershipId)];
    ok(await post('account/delete', { proof: { password: r.password }, restaurants: [{ businessId: r.businessId, action: 'hand_over', membershipId: m.membershipId }] }, r.owner));
    for (const c of codes) assert.equal((await post('password/reset', { code: c, password: 'the-old-owners-choice' })).status, 409);
    assert.equal((await session(m.token)).status, 200);
  });

  it('waits grow for one address, and a busy place never holds up somebody signed in', async () => {
    const email = address('often');
    const waits = [];
    for (let i = 0; i < 5; i++) {
      assert.equal((await post('email-code', { email })).status, 200);
      const refused = await post('email-code', { email });
      waits.push(refused.body.error.retryAfterSeconds);
      await s.sql(`UPDATE auth_throttle SET blocked_until = now() - interval '1 second' WHERE key LIKE 'mail:%'`);
    }
    assert.deepEqual(waits, [30, 30, 30, 120, 240]);
    const p = await person();
    await forget();
    let passed = 0;
    for (let i = 0; i < 65; i++) if ((await post('email-code', { email: address('crowd') })).status === 200) passed++;
    assert.ok(passed >= 60 && passed < 65, `${passed} let through`);
    ok(await post('proof-code', {}, { token: p.token }));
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
      const { request } = await import('node:http');
      const odd = await new Promise((resolve) => request({ host: '127.0.0.1', port, path: '//' }, (res) => resolve(res.statusCode)).end());
      assert.equal(odd, 400, 'and an address that is none does not stop the server');
      assert.equal((await fetch(at, { headers: { origin: 'https://example.test' } })).status, 403);
      const rebound = await new Promise((resolve) => request({ host: '127.0.0.1', port, headers: { host: 'evil.example.test' } }, (res) => resolve(res.statusCode)).end());
      assert.equal(rebound, 403);
    } finally {
      server.close();
    }
  });
});
