// Passwords, a second location, and a kitchen screen that was left alone, over HTTP as the apps use them.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { burgerRestaurant, createStack, type HttpResult, type Restaurant, type Stack, sendTicket, staffOnDevice } from '../helpers/stack.ts';

describe('Passwords, locations and screens left alone', () => {
  let s: Stack;
  let r: Restaurant;
  const code = (x: HttpResult) => x.body?.error?.code as string | undefined;
  const signIn = (email: string, password: string) => s.http('POST', '/api/v1/auth/signin', { body: { email, password } });
  const invite = async (restaurant: Restaurant, email: string, role: string, locationId = restaurant.locationId) =>
    (await s.cmd(restaurant.owner, locationId, 'access.invite', { displayName: 'Mia Manager', email, role })).result.shownOnce.code as string;
  const redeem = (body: Record<string, unknown>) => s.http('POST', '/api/v1/auth/invitations/redeem', { body });
  const members = async (locationId: string) => (await s.get(r.owner, `/api/v1/locations/${locationId}/team`)).members as any[];
  const L = (id: string) => `/api/v1/locations/${id}`;
  /** Every request in these tests comes from one address; the tries of one test are not held against the next. */
  const forget = () => s.sql(`DELETE FROM auth_throttle WHERE key LIKE 'redeem:%'`);

  before(async () => {
    s = await createStack();
    r = await burgerRestaurant(s, 'Access Bistro');
  });
  beforeEach(() => forget());
  after(async () => {
    await s.close();
  });

  it('a signed-in person changes their password; other sign-ins end and this one stays', async () => {
    const other = await signIn(r.email, r.password);
    assert.equal(other.status, 200);
    const change = (currentPassword: string, newPassword: string) => s.http('POST', '/api/v1/auth/password', { ...r.owner, body: { currentPassword, newPassword } });
    assert.equal(code(await change('not-the-password', 'a-new-long-password')), 'WRONG_PASSWORD');
    assert.equal((await change(r.password, 'short')).status, 422);
    assert.equal(code(await change(r.password, r.password)), 'SAME_PASSWORD');
    assert.equal((await change(r.password, 'a-new-long-password')).status, 200);
    assert.equal((await s.http('GET', '/api/v1/session', r.owner)).status, 200, 'still signed in here');
    assert.equal((await s.http('GET', '/api/v1/session', { token: other.body.token })).status, 401, 'signed out elsewhere');
    assert.equal((await signIn(r.email, r.password)).status, 401);
    r.password = 'a-new-long-password';
    assert.equal((await signIn(r.email, r.password)).status, 200);
  });

  it('one box takes any code: it says what the code opens, uses nothing up and is no way to guess', async () => {
    const kind = (c: string) => s.http('POST', '/api/v1/auth/code/kind', { body: { code: c } });
    const pairing = (await s.cmd(r.owner, r.locationId, 'access.createEnrollment', { label: 'One box', mode: 'station', stationIds: [r.stations.grill!] })).result.shownOnce
      .code as string;
    const email = 'one.box@example.test';
    const invitation = await invite(r, email, 'manager');
    assert.deepEqual((await kind(pairing)).body, { kind: 'pairing' });
    assert.deepEqual((await kind(invitation.toLowerCase().replaceAll('-', ' '))).body, { kind: 'invitation' }, 'typed as people type it, and nobody is named');
    assert.deepEqual((await kind('K7M2-9QXD-4TRW-B6HN')).body, { kind: 'recovery' });
    assert.equal((await redeem({ code: invitation, password: 'one-box-first-password' })).status, 200, 'looking used nothing up');
    assert.deepEqual((await kind(invitation)).body, { kind: 'invitation' }, 'a used code still opens the step that says so');
    const membershipId = (await members(r.locationId)).find((m) => m.email === email).membershipId;
    const reset = (await s.cmd(r.owner, r.locationId, 'access.createPasswordReset', { membershipId })).result.shownOnce.code as string;
    assert.deepEqual((await kind(reset)).body, { kind: 'password' });

    // Misses count where codes are used, for pairing too, and hits do not forgive them.
    await s.sql(`DELETE FROM auth_throttle WHERE key LIKE 'enroll:%'`);
    for (let i = 0; i < 5; i++) {
      assert.deepEqual((await kind(`AAAA-BBBB-CC${i}2`)).body, { kind: 'unknown' });
      if (i < 4) assert.equal((await kind(pairing)).status, 200);
    }
    assert.equal((await kind(pairing)).status, 429);
    assert.equal((await redeem({ code: 'AAAA-BBBB-CCCC', password: 'one-box-first-password' })).status, 429);
    assert.equal((await s.http('POST', '/api/v1/auth/devices/enroll', { body: { code: pairing } })).status, 429);
    await s.sql(`DELETE FROM auth_throttle WHERE key LIKE 'enroll:%'`);
    await forget();
    assert.equal((await s.http('POST', '/api/v1/auth/devices/enroll', { body: { code: pairing } })).status, 200);
  });

  it('a manager who forgot their password gets a code from the owner, once, for one hour', async () => {
    const email = 'mia.reset@example.test';
    const joined = await redeem({ code: await invite(r, email, 'manager'), password: 'managers-first-password' });
    const mia = { token: joined.body.token as string };
    const membershipId = (await members(r.locationId)).find((m) => m.email === email).membershipId;
    const make = async () => (await s.cmd(r.owner, r.locationId, 'access.createPasswordReset', { membershipId })).result.shownOnce.code as string;
    const use = (c: string, password: string) => s.http('POST', '/api/v1/auth/password/reset', { body: { code: c, password } });

    assert.equal(code(await s.tryCmd(mia, r.locationId, 'access.createPasswordReset', { membershipId })), 'PERMISSION_DENIED');
    const first = await make();
    const second = await make();
    assert.equal((await use(first, 'managers-second-password')).status, 409, 'a newer code replaces the one before');
    assert.equal((await use(second, 'short')).status, 422, 'and a password that is too short does not use it up');
    const done = await use(second, 'managers-second-password');
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal((await s.http('GET', '/api/v1/session', { token: done.body.token })).status, 200);
    assert.equal((await s.http('GET', '/api/v1/session', mia)).status, 401, 'whoever was signed in with the old one is out');
    assert.equal(code(await use(second, 'managers-third-password')), 'CODE_USED');
    assert.equal((await signIn(email, 'managers-first-password')).status, 401);

    const late = await make();
    await s.sql(`UPDATE password_resets SET expires_at = now() - interval '1 second' WHERE membership_id = $1 AND redeemed_at IS NULL`, [membershipId]);
    assert.equal(code(await use(late, 'managers-third-password')), 'CODE_EXPIRED');
    assert.equal((await use('WRONG-CODE-0000', 'managers-third-password')).status, 404);
    // A password somebody chose themselves is not replaced by a code made before it.
    const unused = await make();
    const signedIn = { token: (await signIn(email, 'managers-second-password')).body.token as string };
    assert.equal(
      (await s.http('POST', '/api/v1/auth/password', { ...signedIn, body: { currentPassword: 'managers-second-password', newPassword: 'managers-own-choice' } })).status,
      200,
    );
    assert.equal(code(await use(unused, 'managers-third-password')), 'CODE_EXPIRED');
    assert.equal((await signIn(email, 'managers-own-choice')).status, 200);
    // The code itself is never stored or listed.
    assert.ok(!JSON.stringify(await s.sql('SELECT * FROM password_resets')).includes(late));
    assert.ok(!JSON.stringify(await s.get(r.owner, `${L(r.locationId)}/audit?limit=50`)).includes(late));
  });

  it('an owner who forgot the password gets back in with the recovery code, once, and is given the next one', async () => {
    const o = await burgerRestaurant(s, 'Recovery Bistro');
    const make = (password: string, who: { token: string } = o.owner) => s.http('POST', '/api/v1/auth/recovery-code', { ...who, body: { password } });
    const use = (email: string, c: string, password: string) => s.http('POST', '/api/v1/auth/recovery-code/use', { body: { email, code: c, password } });
    const madeAt = async (token: string) => (await s.http('GET', '/api/v1/session', { token })).body.user.recoveryCodeCreatedAt as string | null;

    // One comes with the account, and a new one takes its place.
    const account = await s.http('POST', '/api/v1/auth/signup', { body: { email: 'fresh.owner@example.test', password: 'the-first-password', displayName: 'Fresh Owner' } });
    assert.match(account.body.recoveryCode, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/);
    assert.ok(await madeAt(account.body.token));
    assert.equal(code(await make('not-the-password')), 'WRONG_PASSWORD', 'being signed in is not enough to make one');
    const first = (await make(o.password)).body.recoveryCode as string;
    const second = (await make(o.password)).body.recoveryCode as string;

    const before = { token: (await signIn(o.email, o.password)).body.token as string };
    assert.equal(code(await use(o.email, first, 'owners-second-password')), 'INVALID_RECOVERY_CODE', 'a newer code replaces the one before');
    assert.equal(code(await use('fresh.owner@example.test', second, 'owners-second-password')), 'INVALID_RECOVERY_CODE', 'and works only with its own email');
    assert.equal(code(await use('nobody@example.test', second, 'owners-second-password')), 'INVALID_RECOVERY_CODE', 'an unknown account is answered the same way');
    assert.equal((await use(o.email, second, 'short')).status, 422, 'a password that is too short does not use it up');

    await forget();
    // Forgetting a password usually ends in too many tries at sign-in; the code still works then.
    for (let i = 0; i < 5; i++) await signIn(o.email, 'some-wrong-guess');
    assert.equal(code(await signIn(o.email, o.password)), 'RATE_LIMITED');
    const typed = ` ${second.toLowerCase().replaceAll('-', ' ')} `;
    const both = await Promise.all([use(o.email.toUpperCase(), typed, 'owners-second-password'), use(o.email, second, 'owners-other-password')]);
    assert.deepEqual(both.map((x) => x.status).sort(), [200, 422], 'two uses at once: one of them works');
    const done = both.find((x) => x.status === 200) as HttpResult;
    const chosen = both[0]?.status === 200 ? 'owners-second-password' : 'owners-other-password';
    assert.equal((await s.http('GET', '/api/v1/session', { token: done.body.token })).status, 200);
    assert.equal((await s.http('GET', '/api/v1/session', before)).status, 401, 'signed out everywhere else');
    assert.equal((await signIn(o.email, chosen)).status, 200, 'the wait at sign-in is over too');
    assert.equal((await signIn(o.email, o.password)).status, 401);
    assert.equal(code(await use(o.email, second, 'owners-third-password')), 'INVALID_RECOVERY_CODE', 'it works once');

    await forget();
    // A new password always comes with a new code: somebody who knew the old one may have made the last.
    const now = { token: done.body.token as string };
    const changed = await s.http('POST', '/api/v1/auth/password', { ...now, body: { currentPassword: chosen, newPassword: 'owners-own-choice' } });
    assert.equal(changed.status, 200);
    assert.equal(code(await use(o.email, done.body.recoveryCode, 'a-thiefs-password')), 'INVALID_RECOVERY_CODE', 'the code from before stops working');
    const next = changed.body.recoveryCode as string;
    // It counts as saved only once its owner says so.
    const saved = async () => (await s.http('GET', '/api/v1/session', now)).body.user.recoveryCodeSaved;
    const confirm = async (c: string) => (await s.http('POST', '/api/v1/auth/recovery-code/saved', { ...now, body: { code: c } })).body.saved;
    assert.deepEqual([await saved(), await confirm(second), await saved(), await confirm(next), await saved()], [false, false, false, true, true]);
    assert.equal((await use(o.email, next, 'owners-last-password')).status, 200, 'the code that came with the answer works');

    // Neither stored nor listed; that it was used can be read by the restaurant.
    const again = { token: (await signIn(o.email, 'owners-last-password')).body.token as string };
    const audit = await s.get(again, `${L(o.locationId)}/audit?limit=50`);
    assert.ok(JSON.stringify(audit).includes('access.recovery_code.used'));
    assert.ok(JSON.stringify(audit).includes('access.recovery_code.created'));
    const kept = JSON.stringify([audit, await s.sql('SELECT * FROM users'), await s.sql('SELECT * FROM audit_events')]);
    for (const c of [first, second, next]) assert.ok(!kept.includes(c) && !kept.includes(c.replaceAll('-', '')));
    assert.ok(!JSON.stringify(await s.get(r.owner, `${L(r.locationId)}/audit?limit=50`)).includes('recovery_code.used'), 'and by no other restaurant');
  });

  it('recovery codes are for owners, and guessing one is slowed down', async () => {
    const email = 'manny.nocode@example.test';
    const joined = await redeem({ code: await invite(r, email, 'manager'), password: 'managers-first-password' });
    const manager = { token: joined.body.token as string };
    assert.equal(code(await s.http('POST', '/api/v1/auth/recovery-code', { ...manager, body: { password: 'managers-first-password' } })), 'OWNERS_ONLY');
    const guess = () => s.http('POST', '/api/v1/auth/recovery-code/use', { body: { email: r.email, code: 'AAAA-BBBB-CCCC-DDDD', password: 'somebody-elses-password' } });
    for (let i = 0; i < 5; i++) await guess();
    assert.equal((await guess()).status, 429);
    assert.equal((await signIn(r.email, r.password)).status, 200, 'the owner can still sign in');
    const counted = await s.sql(`SELECT key FROM auth_throttle WHERE key LIKE '%' || $1`, [r.email]);
    assert.deepEqual(counted, [], 'nothing is counted against the email: that would let anybody shut its owner out');
    // A code of one's own that works does not wipe out the count.
    await s.sql(`UPDATE auth_throttle SET blocked_until = NULL WHERE key LIKE 'redeem:%'`);
    const own = await s.http('POST', '/api/v1/auth/signup', { body: { email: 'guesser@example.test', password: 'the-first-password', displayName: 'Guesser' } });
    assert.equal(
      (await s.http('POST', '/api/v1/auth/recovery-code/use', { body: { email: 'guesser@example.test', code: own.body.recoveryCode, password: 'the-second-password' } })).status,
      200,
    );
    await guess();
    assert.equal((await guess()).status, 429);
  });

  it('a manager keeps no way around the owner: neither a code from before joining, nor one through the demo', async () => {
    const email = 'early.manager@example.test';
    const account = await s.http('POST', '/api/v1/auth/signup', { body: { email, password: 'an-early-password', displayName: 'Early Manager' } });
    const early = { token: account.body.token as string };
    assert.equal((await redeem({ code: await invite(r, email, 'manager'), password: 'an-early-password' })).status, 200);
    const use = (c: string) => s.http('POST', '/api/v1/auth/recovery-code/use', { body: { email, code: c, password: 'a-thiefs-password' } });
    const make = (who: { token: string }, password: string) => s.http('POST', '/api/v1/auth/recovery-code', { ...who, body: { password } });
    assert.equal(code(await use(account.body.recoveryCode)), 'OWNERS_ONLY');
    assert.equal((await s.http('POST', '/api/v1/demo-restaurant', { ...early, body: { timezone: 'America/New_York' } })).status, 200);
    assert.equal(code(await make(early, 'an-early-password')), 'OWNERS_ONLY', 'owning a demo restaurant does not count');
    assert.equal((await s.http('GET', '/api/v1/session', early)).body.user.recoveryCodeSaved, null, 'and the screens do not offer one');
    // The owner's code replaces the password, and leaves no recovery code behind.
    const membershipId = (await members(r.locationId)).find((m) => m.email === email).membershipId;
    const reset = (await s.cmd(r.owner, r.locationId, 'access.createPasswordReset', { membershipId })).result.shownOnce.code as string;
    const back = await s.http('POST', '/api/v1/auth/password/reset', { body: { code: reset, password: 'chosen-after-reset' } });
    assert.equal(back.status, 200);
    const changed = await s.http('POST', '/api/v1/auth/password', { token: back.body.token, body: { currentPassword: 'chosen-after-reset', newPassword: 'chosen-once-more' } });
    assert.deepEqual(changed.body, { changed: true, recoveryCode: null });
    assert.deepEqual(await s.sql('SELECT recovery_code_hash, recovery_code_created_at FROM users WHERE email = $1', [email]), [
      { recovery_code_hash: null, recovery_code_created_at: null },
    ]);
  });

  it('a password code made while the manager changes the password holds up neither of them', async () => {
    const email = 'busy.manager@example.test';
    let password = 'manager-password-start';
    assert.equal((await redeem({ code: await invite(r, email, 'manager'), password })).status, 200);
    const membershipId = (await members(r.locationId)).find((m) => m.email === email).membershipId;
    const make = () => s.tryCmd(r.owner, r.locationId, 'access.createPasswordReset', { membershipId });
    // Holds the person where a password change does. The owner's new code must get past that.
    const token = (await signIn(email, password)).body.token as string;
    assert.equal((await make()).status, 200);
    for (let round = 0; round < 30; round++) {
      const next = `manager-password-${round}`;
      const change = s.http('POST', '/api/v1/auth/password', { token, body: { currentPassword: password, newPassword: next } });
      await new Promise((resolve) => setTimeout(resolve, 60 + (round % 10) * 6));
      const made = await Promise.all([make(), make(), make()]);
      const changed = await change;
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      assert.deepEqual(
        made.map((m) => m.status),
        [200, 200, 200],
      );
      password = next;
    }
  });

  it('a sign-in or a password change on its way does not outlive a recovery', async () => {
    const o = await burgerRestaurant(s, 'Race Bistro');
    let password = o.password;
    let next = (await s.http('POST', '/api/v1/auth/recovery-code', { ...o.owner, body: { password } })).body.recoveryCode as string;
    for (let round = 0; round < 6; round++) {
      const old = password;
      password = `recovered-password-${round}`;
      const session = { token: (await signIn(o.email, old)).body.token as string };
      const late = Array.from({ length: 8 }, async (_, i) => {
        await new Promise((resolve) => setTimeout(resolve, i * 12));
        return signIn(o.email, old);
      });
      const thief = (async () => {
        await new Promise((resolve) => setTimeout(resolve, round * 10));
        return s.http('POST', '/api/v1/auth/password', { ...session, body: { currentPassword: old, newPassword: 'the-thiefs-password' } });
      })();
      const back = await s.http('POST', '/api/v1/auth/recovery-code/use', { body: { email: o.email, code: next, password } });
      const others = await Promise.all(late);
      const stolen = await thief;
      if (back.status !== 200) {
        // The change came first and replaced the code. That order cannot be told apart from an owner's own change.
        assert.equal(stolen.status, 200, JSON.stringify(back.body));
        assert.equal(code(back), 'INVALID_RECOVERY_CODE');
        password = 'the-thiefs-password';
        next = stolen.body.recoveryCode;
      } else {
        assert.notEqual(stolen.status, 200, 'a change that was checked against the old password is not stored after the new one');
        next = back.body.recoveryCode;
        assert.equal((await s.http('GET', '/api/v1/session', { token: back.body.token })).status, 200);
      }
      for (const x of others.filter((y) => y.status === 200)) {
        assert.equal((await s.http('GET', '/api/v1/session', { token: x.body.token })).status, 401, 'signed in with the old password, and still in');
      }
      await s.sql('DELETE FROM auth_throttle');
      assert.equal((await signIn(o.email, password)).status, 200);
    }
  });

  it('an owner cannot reach an account that also belongs to another restaurant', async () => {
    const other = await burgerRestaurant(s, 'Other Bistro');
    const membership = async (email: string) => (await members(r.locationId)).find((m) => m.email === email).membershipId;
    // Someone who owns a restaurant of their own and helps out here.
    const joined = await redeem({ code: await invite(r, other.email, 'manager'), password: other.password });
    assert.equal(joined.status, 200, JSON.stringify(joined.body));
    const refused = await s.tryCmd(r.owner, r.locationId, 'access.createPasswordReset', { membershipId: await membership(other.email) });
    assert.equal(code(refused), 'ACCOUNT_NOT_YOURS');
    await s.cmd(r.owner, r.locationId, 'access.revokeMember', { membershipId: await membership(other.email), reason: 'Finished helping' });
    // Invited back, "I forgot my password" does not open the other restaurant either.
    const again = await redeem({ code: await invite(r, other.email, 'manager'), password: 'taken-over-password', newPassword: true });
    assert.equal(code(again), 'ACCOUNT_IN_USE');
    assert.equal((await signIn(other.email, other.password)).status, 200);
    // Nor does an invitation to someone with an account this restaurant has never seen.
    const stranger = 'stranger@example.test';
    await s.http('POST', '/api/v1/auth/signup', { body: { email: stranger, password: 'strangers-own-password', displayName: 'Stranger' } });
    assert.equal(code(await redeem({ code: await invite(r, stranger, 'manager'), password: 'taken-over-password', newPassword: true })), 'ACCOUNT_IN_USE');
    assert.equal((await signIn(stranger, 'strangers-own-password')).status, 200);
  });

  it('someone who left and comes back can choose a new password with their new invitation', async () => {
    const email = 'back.again@example.test';
    await redeem({ code: await invite(r, email, 'manager'), password: 'the-first-password' });
    const membershipId = (await members(r.locationId)).find((m) => m.email === email).membershipId;
    await s.cmd(r.owner, r.locationId, 'access.revokeMember', { membershipId, reason: 'Left for the winter' });
    const c = await invite(r, email, 'manager');
    assert.notEqual((await redeem({ code: c, password: 'a-forgotten-guess' })).status, 200);
    const back = await redeem({ code: c, password: 'the-second-password', newPassword: true });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal((await signIn(email, 'the-second-password')).status, 200);
    assert.equal((await signIn(email, 'the-first-password')).status, 401);
  });

  it('the owner adds a second location; it starts empty and each keeps its own team', async () => {
    const add = (auth: { token: string }, body: Record<string, unknown>) => s.http('POST', `/api/v1/businesses/${r.businessId}/locations`, { ...auth, body });
    const good = { locationName: 'Harbor', timezone: 'America/Chicago', serviceDayCutoff: '03:00' };
    assert.equal(code(await add(r.owner, { ...good, timezone: 'Mars/Base' })), 'INVALID_TIMEZONE');
    assert.equal(code(await add(r.owner, { ...good, locationName: ' main ' })), 'LOCATION_EXISTS');
    const twice = await Promise.all([add(r.owner, good), add(r.owner, good)]);
    assert.deepEqual(twice.map((x) => x.status).sort(), [200, 409], 'two taps make one location');
    const harbor = twice.find((x) => x.status === 200)!.body.locationId as string;

    const session = await s.get(r.owner, '/api/v1/session');
    const mine = session.businesses.find((b: any) => (b.businessId ?? b.id) === r.businessId);
    assert.equal(mine.locations.length, 2);
    const board = await s.get(r.owner, `${L(harbor)}/board`);
    assert.deepEqual([board.stations.length, board.orders.length], [0, 0]);
    assert.equal((await s.get(r.owner, `${L(harbor)}/inventory`)).ingredients.length, 0);
    assert.equal((await members(harbor)).length, 1, 'only the owner');

    // A manager of one location sees that one, then both once invited, and can be removed from one.
    const email = 'two.places@example.test';
    const first = await redeem({ code: await invite(r, email, 'manager'), password: 'two-places-password' });
    const mia = { token: first.body.token as string };
    assert.equal((await add(mia, { ...good, locationName: 'Mine' })).status, 403);
    assert.equal((await s.http('GET', `${L(harbor)}/board`, mia)).status, 404);
    assert.equal(code(await s.tryCmd(r.owner, harbor, 'access.invite', { displayName: 'Mia', email, role: 'kitchen' })), 'ROLE_DIFFERS');
    assert.equal((await redeem({ code: await invite(r, email, 'manager', harbor), password: 'two-places-password' })).status, 200);
    assert.equal((await s.http('GET', `${L(harbor)}/board`, mia)).status, 200);
    assert.equal((await s.http('GET', `${L(r.locationId)}/board`, mia)).status, 200);

    const membershipId = (await members(r.locationId)).find((m) => m.email === email).membershipId;
    const stream = await s.sse(mia, r.locationId);
    await stream.waitFor((e) => e.event === 'stream.open');
    const removed = await s.cmd(r.owner, r.locationId, 'access.revokeMember', { membershipId, reason: 'Moved to Harbor' });
    assert.equal(removed.result.stillAtAnotherLocation, true);
    await stream.waitFor((e) => e.event === 'location.closed');
    assert.equal((await s.http('GET', `${L(r.locationId)}/board`, mia)).status, 404);
    assert.equal((await s.http('GET', `${L(harbor)}/board`, mia)).status, 200, 'the other location is not affected');
    assert.equal(
      (await members(r.locationId)).some((m) => m.email === email),
      false,
    );
    assert.equal(
      (await members(harbor)).some((m) => m.email === email),
      true,
    );

    // Even a manager with full team access looks after people where they work, not elsewhere.
    const full = await redeem({
      code: (
        await s.cmd(r.owner, r.locationId, 'access.invite', {
          displayName: 'Full Manager',
          email: 'full@example.test',
          role: 'manager',
          permissions: ['team.manage', 'kitchen.view'],
        })
      ).result.shownOnce.code,
      password: 'full-managers-password',
    });
    const boss = { token: full.body.token as string };
    assert.equal(code(await s.tryCmd(boss, r.locationId, 'access.setPin', { membershipId, pin: '4827' })), 'NOT_FOUND');
    assert.equal(code(await s.tryCmd(boss, r.locationId, 'access.updateGrant', { membershipId, permissions: ['kitchen.view'] })), 'NOT_FOUND');
    assert.equal(code(await s.tryCmd(r.owner, r.locationId, 'access.revokeMember', { membershipId, reason: 'Not here any more' })), 'NOT_FOUND');

    // Nor can they get into a cook's account with an invitation of their own.
    await redeem({ code: await invite(r, 'cook.main@example.test', 'kitchen'), password: 'main-cooks-password', pin: '593715' });
    const HARBOR_BOSS = {
      ...{ displayName: 'Harbor Boss', email: 'harbor.boss@example.test', role: 'manager' },
      permissions: ['team.manage', 'kitchen.view', 'kitchen.work'],
    };
    const hb = await redeem({ code: (await s.cmd(r.owner, harbor, 'access.invite', HARBOR_BOSS)).result.shownOnce.code, password: 'harbor-boss-password' });
    const theirs = await s.cmd({ token: hb.body.token }, harbor, 'access.invite', { displayName: 'Cook', email: 'cook.main@example.test', role: 'kitchen' });
    const taken = await redeem({ code: theirs.result.shownOnce.code, password: 'a-password-of-mine', pin: '640281', newPassword: true });
    assert.deepEqual([taken.status, taken.body.error?.code], [409, 'ACCOUNT_IN_USE']);

    // On their own phone a cook has nothing to manage, and Relay says where they work instead.
    const own = (await signIn('cook.main@example.test', 'main-cooks-password')).body.token as string;
    const phone = (await s.http('GET', '/api/v1/session', { token: own })).body;
    assert.deepEqual([phone.businesses, phone.kitchenStaff], [[], true]);
    assert.equal((await s.http('GET', '/api/v1/session', r.owner)).body.kitchenStaff, false);

    // A cook only ever typed a PIN. Invited to a second kitchen, they may choose a new password.
    const cook = 'cook.two@example.test';
    await redeem({ code: await invite(r, cook, 'kitchen'), password: 'cooks-first-password', pin: '482715' });
    const c = await invite(r, cook, 'kitchen', harbor);
    const both = await redeem({ code: c, password: 'cooks-second-password', pin: '482715', newPassword: true });
    assert.equal(both.status, 200, JSON.stringify(both.body));

    // Their PIN opens the screens of both kitchens. A manager of one cannot choose it.
    const main = await redeem({ code: await invite(r, 'main.manager@example.test', 'manager'), password: 'main-managers-password' });
    const manager = { token: main.body.token as string };
    const seen = (await s.get(manager, `${L(r.locationId)}/team`)).members as any[];
    const inBoth = (await members(r.locationId)).find((m) => m.email === cook).membershipId;
    const onlyHere = (await members(r.locationId)).find((m) => m.email === 'cook.main@example.test').membershipId;
    assert.deepEqual([seen.find((m) => m.membershipId === inBoth).canSetPin, seen.find((m) => m.membershipId === onlyHere).canSetPin], [false, true]);
    assert.equal(code(await s.tryCmd(manager, r.locationId, 'access.setPin', { membershipId: inBoth, pin: '739264' })), 'WORKS_ELSEWHERE');
    assert.equal(code(await s.tryCmd(boss, r.locationId, 'access.setPin', { membershipId: inBoth, pin: '739264' })), 'WORKS_ELSEWHERE');
    assert.equal((await s.tryCmd(manager, r.locationId, 'access.setPin', { membershipId: onlyHere, pin: '739264' })).status, 200);
    assert.equal((await s.tryCmd(r.owner, r.locationId, 'access.setPin', { membershipId: inBoth, pin: '739264' })).status, 200, 'the owner looks after both');
    // Somebody who manages both kitchens can.
    assert.equal((await redeem({ code: await invite(r, 'main.manager@example.test', 'manager', harbor), password: 'main-managers-password' })).status, 200);
    assert.equal((await s.tryCmd(manager, r.locationId, 'access.setPin', { membershipId: inBoth, pin: '482715' })).status, 200);

    const stranger = await burgerRestaurant(s, 'Nosy Bistro');
    assert.equal((await add(stranger.owner, { ...good, locationName: 'Not mine' })).status, 404);
  });

  it('one person at a time on a shared screen, also when PINs arrive at the same moment', async () => {
    const eva = await staffOnDevice(s, r, { name: 'Eva Early', role: 'expediter', pin: '593716' }, { label: 'Pass at once', mode: 'expediter' });
    const context = await s.http('GET', '/api/v1/auth/device', { device: eva.deviceToken });
    const membershipId = context.body.staff.find((m: any) => m.displayName === 'Eva Early').membershipId;
    const tries = await Promise.all(
      Array.from({ length: 6 }, () => s.http('POST', '/api/v1/auth/device/unlock', { device: eva.deviceToken, body: { membershipId, pin: '593716' } })),
    );
    assert.deepEqual(new Set(tries.map((x) => x.status)), new Set([200]));
    const open = await s.sql(`SELECT id FROM sessions WHERE device_id = $1 AND revoked_at IS NULL`, [eva.deviceId]);
    assert.equal(open.length, 1);
  });

  it('a kitchen screen left alone keeps receiving tickets, and says that acting takes a PIN', async () => {
    const gia = await staffOnDevice(
      s,
      r,
      { name: 'Gia Grill', role: 'kitchen', stationIds: [r.stations.grill!] },
      { label: 'Grill iPad', mode: 'station', stationIds: [r.stations.grill!] },
    );
    const board = await s.get(gia, `${L(r.locationId)}/board`);
    assert.equal(board.pinRequired, false);
    const stream = await s.sse(gia, r.locationId, board.cursor);
    await stream.waitFor((e) => e.event === 'stream.open');
    await s.sql(`UPDATE sessions SET last_active_at = now() - interval '3 hours' WHERE device_id = $1 AND revoked_at IS NULL`, [gia.deviceId]);
    await stream.waitFor((e) => e.event === 'session.idle');
    await sendTicket(s, r, { ticket: '0901', table: '4', items: [{ catalogId: 'itm_burger', qty: '1' }] });
    await s.drain();
    await stream.waitFor((e) => e.event === 'kitchen.order.changed');
    await new Promise((done) => setTimeout(done, 1200));
    assert.equal(stream.events.filter((e) => e.event === 'session.idle').length, 1, 'said once, not with every heartbeat');
    const now = await s.get(gia, `${L(r.locationId)}/board`);
    assert.deepEqual([now.pinRequired, now.orders.length], [true, 1]);
    const task = now.orders[0].portions[0].tasks[0];
    const start = await s.tryCmd(gia, r.locationId, 'kitchen.startTask', {
      taskId: task.id,
      expectedOrderVersion: now.orders[0].version,
      expectedRunVersion: now.orders[0].run.version,
      expectedAttemptVersion: 1,
    });
    assert.equal(code(start), 'PIN_REQUIRED');
    // The lock button still puts the tickets away.
    const lock = await s.http('POST', '/api/v1/auth/lock', gia);
    assert.ok(lock.status < 300, JSON.stringify(lock.body));
    assert.equal((await s.http('GET', `${L(r.locationId)}/board`, gia)).status, 423);
  });

  it('the server writes its own sentences in Spanish for whoever reads Spanish, and leaves names alone', async () => {
    const spanish = { headers: { 'accept-language': 'es-PR,es;q=0.9,en;q=0.5' } };
    const refused = await s.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: 'not-the-password' }, ...spanish });
    assert.equal(code(refused), 'INVALID_CREDENTIALS', 'the code stays the same');
    assert.equal(refused.body.error.message, 'Ese correo y esa contraseña no corresponden a ninguna cuenta.');
    const malformed = await s.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: 'x', nonsense: true }, ...spanish });
    assert.equal(malformed.body.error.message, 'Algo de lo que escribiste no es válido. Revísalo e intenta de nuevo.');

    const setup = (options: object) => s.http('GET', `${L(r.locationId)}/setup`, { ...r.owner, ...options });
    const steps = (x: HttpResult) => x.body.parts.flatMap((p: any) => p.steps) as { key: string; title: string; detail: string }[];
    const [es, en] = [steps(await setup(spanish)), steps(await setup({}))];
    assert.equal(es.find((x) => x.key === 'team')!.title, 'Invitar al personal');
    assert.equal(en.find((x) => x.key === 'team')!.title, 'Invite staff');
    for (const [i, step] of es.entries()) assert.notEqual(step.title, en[i]!.title, step.key);

    await sendTicket(s, r, { ticket: '0902', table: '5', items: [{ catalogId: 'itm_burger', qty: '1' }] });
    const orderId = (await s.get(r.owner, `${L(r.locationId)}/orders`)).orders[0].id;
    const history = async (options: object) => (await s.http('GET', `${L(r.locationId)}/orders/${orderId}`, { ...r.owner, ...options })).body;
    const [detail, before] = [await history(spanish), await history({})];
    assert.equal(detail.timeline[0].text, 'Orden recibida del punto de venta');
    assert.deepEqual(detail.order.summary ?? null, before.order.summary ?? null);
    assert.deepEqual(detail.order.displayReference, before.order.displayReference);
  });
});
