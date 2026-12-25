// Acceptance B over HTTP: access and devices, the provider delivery pipeline, the live stream,
// service restart with pending work, setup resumed mid-way and the isolated recovery drill.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { canDump, copyDatabase, dropDatabase, dumpDatabase, restoreDatabase } from '../../../scripts/lib/pg.mjs';
import { signSimWebhook } from '../../src/adapters/simulated.ts';
import { beginRecovery, openRegistry } from '../../src/app/recovery.ts';
import { pruneEvents } from '../../src/worker/loop.ts';
import {
  boardOrder,
  burgerRestaurant,
  createStack,
  posAction,
  type Restaurant,
  type SseEvent,
  type Stack,
  sendTicket,
  staffOnDevice,
  stockOf,
  taskCommand,
} from '../helpers/stack.ts';

const burger = (qty: string, hold: 'NONE' | 'HOLD' = 'NONE') => ({ catalogId: 'itm_burger', qty, hold, mods: [] });
const L = (r: Restaurant) => `/api/v1/locations/${r.locationId}`;
const code = (res: { body: any }) => res.body?.error?.code as string;

describe('Access, devices and sessions', () => {
  let s: Stack;
  let r: Restaurant;
  before(async () => {
    s = await createStack();
    r = await burgerRestaurant(s, 'Access Bistro');
  });
  after(async () => {
    await s.close();
  });

  it('requires a session, and refuses a wrong password without saying which part was wrong', async () => {
    assert.equal((await s.http('GET', `${L(r)}/board`)).status, 401);
    assert.equal((await s.http('GET', `${L(r)}/board`, { token: 'not-a-real-token' })).status, 401);
    const wrong = await s.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: 'wrong-password-123' } });
    const unknown = await s.http('POST', '/api/v1/auth/signin', { body: { email: 'nobody@example.test', password: 'wrong-password-123' } });
    assert.equal(wrong.status, 401);
    assert.equal(code(wrong), 'INVALID_CREDENTIALS');
    assert.equal(unknown.status, 401);
    assert.equal(wrong.body.error.message, unknown.body.error.message, 'unknown email and wrong password look the same');
  });

  it('slows down repeated wrong passwords and keeps the block even for the right password', async () => {
    const other = await burgerRestaurant(s, 'Throttle Bistro');
    let last = await s.http('POST', '/api/v1/auth/signin', { body: { email: other.email, password: 'x'.repeat(12) } });
    for (let i = 0; i < 6 && last.status !== 429; i++) last = await s.http('POST', '/api/v1/auth/signin', { body: { email: other.email, password: 'x'.repeat(12) } });
    assert.equal(last.status, 429);
    assert.equal(code(last), 'RATE_LIMITED');
    assert.ok(last.body.error.retryAfterSeconds >= 1);
    const right = await s.http('POST', '/api/v1/auth/signin', { body: { email: other.email, password: other.password } });
    assert.equal(right.status, 429, 'the block applies to the account, not to the guess');
    // The session the owner already had keeps working.
    assert.equal((await s.http('GET', '/api/v1/session', other.owner)).status, 200);
  });

  it('one typo long after a block does not block again, but guessing on right after one does', async () => {
    const other = await burgerRestaurant(s, 'Typo Bistro');
    const signIn = (password: string) => s.http('POST', '/api/v1/auth/signin', { body: { email: other.email, password } });
    for (let i = 0; i < 6; i++) await signIn('x'.repeat(12));
    assert.equal((await signIn(other.password)).status, 429);

    // The block is over, but the guesses are recent: the next wrong one blocks again.
    const key = `signin:${other.email}`;
    await s.sql(`UPDATE auth_throttle SET blocked_until = now() - interval '1 second' WHERE key = $1`, [key]);
    assert.equal((await signIn('x'.repeat(12))).status, 401);
    assert.equal((await signIn(other.password)).status, 429);

    await s.sql(`UPDATE auth_throttle SET updated_at = now() - interval '1 day', blocked_until = now() - interval '23 hours' WHERE key = $1`, [key]);
    assert.equal((await signIn('x'.repeat(12))).status, 401);
    const right = await signIn(other.password);
    assert.equal(right.status, 200, code(right));
  });

  it('guessing an account’s password through an invitation counts together with guessing at sign-in', async () => {
    const victim = await burgerRestaurant(s, 'Victim Bistro');
    const invite = async (email: string) => (await s.cmd(r.owner, r.locationId, 'access.invite', { displayName: 'Vic', email, role: 'manager' })).result.shownOnce.code as string;
    const redeem = (c: string, password: string) => s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: c, password, pin: '4827' } });
    const signIn = (password: string) => s.http('POST', '/api/v1/auth/signin', { body: { email: victim.email, password } });
    const c = await invite(victim.email);

    // Two guesses at sign-in and three through the invitation are five guesses at one password.
    for (let i = 0; i < 2; i++) assert.equal((await signIn(`wrong-password-${i}`)).status, 401);
    for (let i = 0; i < 3; i++) {
      const wrong = await redeem(c, `wrong-password-${i}`);
      assert.equal(wrong.status, 401);
      assert.equal(code(wrong), 'INVALID_CREDENTIALS');
    }
    const blocked = await redeem(c, victim.password);
    assert.equal(blocked.status, 429, 'the right password does not skip the wait');
    assert.equal(code(blocked), 'RATE_LIMITED');
    assert.equal((await signIn(victim.password)).status, 429, 'sign-in waits too');
    for (let i = 0; i < 20; i++) assert.equal((await redeem(c, `more-guesses-${i}`)).status, 429);

    // Guesses sent at the same moment are counted one by one.
    await s.sql('DELETE FROM auth_throttle');
    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => redeem(c, `burst-guess-${i}`)));
    assert.equal(burst.filter((x) => x.status === 401).length, 5);
    assert.equal(burst.filter((x) => x.status === 429).length, 7);

    // After the wait the invitation still works, and the right password clears the count.
    await s.sql(`UPDATE auth_throttle SET blocked_until = now() - interval '1 second'`);
    assert.equal((await redeem(c, victim.password)).status, 200);
    assert.equal((await s.sql('SELECT 1 FROM auth_throttle WHERE key = $1', [`signin:${victim.email}`])).length, 0);

    // Someone without an account yet has no password to guess, so nobody can block them from joining.
    const newcomer = `new.${randomBytes(4).toString('hex')}@example.test`;
    for (let i = 0; i < 6; i++) await s.http('POST', '/api/v1/auth/signin', { body: { email: newcomer, password: 'wrong-password-123' } });
    assert.equal((await redeem(await invite(newcomer), 'a-brand-new-password')).status, 200);
  });

  it('an invitation works once, can be withdrawn, and expires', async () => {
    const invite = async (name: string) =>
      (
        await s.cmd(r.owner, r.locationId, 'access.invite', {
          displayName: name,
          email: `${randomBytes(4).toString('hex')}@example.test`,
          role: 'kitchen',
          stationIds: [r.stations.grill],
        })
      ).result;
    const redeem = (c: string) => s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: c, password: 'kitchen-staff-password', pin: '4827' } });

    const a = await invite('Once Only');
    // Kitchen staff work only on paired devices, which a PIN unlocks: an invitation is not accepted without one, and stays usable.
    const noPin = await s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: a.shownOnce.code, password: 'kitchen-staff-password' } });
    assert.equal(noPin.status, 422);
    assert.equal(code(noPin), 'PIN_REQUIRED');
    const first = await redeem(a.shownOnce.code);
    assert.equal(first.status, 200);
    assert.equal(first.body.token ?? null, null, 'kitchen staff get no password session: they work on a paired device');
    assert.equal(code(await redeem(a.shownOnce.code)), 'INVITATION_USED');

    const b = await invite('Withdrawn');
    await s.cmd(r.owner, r.locationId, 'access.revokeInvitation', { invitationId: b.invitationId });
    assert.equal(code(await redeem(b.shownOnce.code)), 'INVITATION_REVOKED');

    const c = await invite('Too Late');
    await s.sql(`UPDATE invitations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [c.invitationId]);
    assert.equal(code(await redeem(c.shownOnce.code)), 'INVITATION_EXPIRED');

    const bogus = await redeem('NOT-A-REAL-CODE');
    assert.ok(bogus.status === 404 || bogus.status === 401 || bogus.status === 409, `a made-up code is refused (${bogus.status})`);
    // The code itself is never stored or returned again.
    const stored = await s.sql('SELECT * FROM invitations WHERE id = $1', [a.invitationId]);
    assert.ok(!JSON.stringify(stored).includes(a.shownOnce.code), 'only a hash of the code is kept');
    const replay = await s.http('GET', `${L(r)}/team`, r.owner);
    assert.ok(!JSON.stringify(replay.body).includes(a.shownOnce.code));
  });

  it('a pairing code works once and expires; a paired device offers only the staff allowed on it', async () => {
    const enr = (await s.cmd(r.owner, r.locationId, 'access.createEnrollment', { label: 'Grill tablet 2', mode: 'station', stationIds: [r.stations.grill] })).result;
    const first = await s.http('POST', '/api/v1/auth/devices/enroll', { body: { code: enr.shownOnce.code } });
    assert.equal(first.status, 200);
    assert.equal(code(await s.http('POST', '/api/v1/auth/devices/enroll', { body: { code: enr.shownOnce.code } })), 'PAIRING_CODE_USED');

    const late = (await s.cmd(r.owner, r.locationId, 'access.createEnrollment', { label: 'Late tablet', mode: 'station', stationIds: [r.stations.grill] })).result;
    await s.sql(`UPDATE device_enrollments SET expires_at = now() - interval '1 minute' WHERE id = $1`, [late.enrollmentId]);
    assert.equal(code(await s.http('POST', '/api/v1/auth/devices/enroll', { body: { code: late.shownOnce.code } })), 'PAIRING_CODE_EXPIRED');

    // Ana works Assembly only: a Grill-only tablet does not offer her, and her PIN does not open it.
    const ana = await staffOnDevice(
      s,
      r,
      { name: 'Ana Assembly', role: 'kitchen', stationIds: [r.stations.assembly!] },
      { label: 'Assembly tablet', mode: 'station', stationIds: [r.stations.assembly!] },
    );
    const grillDevice = first.body.deviceToken as string;
    const offered = await s.http('GET', '/api/v1/auth/device', { device: grillDevice });
    assert.ok(!offered.body.staff.some((p: any) => p.displayName === 'Ana Assembly'), 'the Grill tablet does not list Assembly staff');
    const forced = await s.http('POST', '/api/v1/auth/device/unlock', { device: grillDevice, body: { membershipId: ana.membershipId, pin: ana.pin } });
    assert.equal(forced.status, 403, 'her correct PIN does not open a tablet for stations she is not assigned to');
    assert.equal(code(forced), 'NOT_ON_THIS_DEVICE');
  });

  it('every action is limited to what both the person and the device allow', async () => {
    await sendTicket(s, r, { ticket: '0301', table: '1', items: [burger('1')] });
    await s.drain();
    const gary = await staffOnDevice(
      s,
      r,
      { name: 'Gary Grill', role: 'kitchen', stationIds: [r.stations.grill!] },
      { label: 'Grill tablet', mode: 'station', stationIds: [r.stations.grill!] },
    );
    const board = await s.get(gary, `${L(r)}/board`);
    const o = board.orders.find((x: any) => x.displayReference === '0301');
    assert.ok(o, 'the grill cook sees the ticket');
    assert.ok(
      o.portions.every((p: any) => p.tasks.every((t: any) => t.mine === (t.stationId === r.stations.grill))),
      'only Grill tasks are marked as theirs',
    );
    // A cook cannot work another station, hand off, see inventory or manage anything.
    assert.equal(code(await taskCommand(s, gary, r.locationId, 'kitchen.startTask', o, o.portions[0], r.stations.assembly!)), 'STATION_NOT_ASSIGNED');
    assert.equal(
      code(await s.tryCmd(gary, r.locationId, 'kitchen.handoff', { runId: o.run.id, expectedOrderVersion: o.version, expectedRunVersion: o.run.version })),
      'PERMISSION_DENIED',
    );
    for (const path of ['/inventory', '/team', '/devices', '/audit', '/orders', '/integration', '/integration/provider-locations', '/exports/orders']) {
      assert.equal((await s.http('GET', `${L(r)}${path}`, gary)).status, 403, `${path} is not for a station session`);
    }
    // Even the owner, unlocked on a station tablet, gets only what a station tablet may do.
    const ownerPin = '9051';
    await s.cmd(r.owner, r.locationId, 'access.setPin', { pin: ownerPin });
    const ctx = await s.http('GET', '/api/v1/auth/device', { device: gary.deviceToken });
    const ownerOnDevice = ctx.body.staff.find((p: any) => p.role === 'owner');
    assert.ok(ownerOnDevice, 'the owner can unlock any device at their restaurant');
    const unlocked = await s.http('POST', '/api/v1/auth/device/unlock', { device: gary.deviceToken, body: { membershipId: ownerOnDevice.membershipId, pin: ownerPin } });
    assert.equal(unlocked.status, 200);
    const onTablet = { token: unlocked.body.token as string, device: gary.deviceToken };
    assert.equal((await s.http('GET', `${L(r)}/inventory`, onTablet)).status, 403, 'the device ceiling applies to the owner too');
    assert.equal(code(await s.tryCmd(onTablet, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '1', unit: 'kg' })), 'PERMISSION_DENIED');
    // A kitchen role cannot sign in with a password to get a wider session.
    const direct = await s.http('POST', '/api/v1/auth/signin', { body: { email: 'gary@example.test', password: 'kitchen-staff-password' } });
    assert.notEqual(direct.status, 200);
  });

  it('a PIN cannot be changed on a shared kitchen screen, only on a manager’s own', async () => {
    const unlock = (m: { deviceToken: string; membershipId: string }, pin: string) =>
      s.http('POST', '/api/v1/auth/device/unlock', { device: m.deviceToken, body: { membershipId: m.membershipId, pin } });
    const station = await staffOnDevice(
      s,
      r,
      { name: 'Mia Manager', role: 'manager', stationIds: null },
      { label: 'Shared grill', mode: 'station', stationIds: [r.stations.grill!] },
    );
    const pass = await staffOnDevice(s, r, { name: 'Max Manager', role: 'manager', stationIds: null }, { label: 'Shared pass', mode: 'expediter' });
    for (const m of [station, pass]) {
      const refused = await s.tryCmd(m, r.locationId, 'access.setPin', { pin: '9173' });
      assert.equal(refused.status, 403);
      assert.equal(code(refused), 'PERMISSION_DENIED');
      assert.equal((await s.tryCmd(m, r.locationId, 'access.setPin', { membershipId: station.membershipId, pin: '9173' })).status, 403, 'nor someone else’s');
      const unpair = await s.http('POST', '/api/v1/auth/device/unpair', { device: m.deviceToken, body: { membershipId: m.membershipId, pin: '9173' } });
      assert.notEqual(unpair.status, 200, 'the PIN that was tried opens nothing');
      assert.equal((await unlock(m, m.pin)).status, 200, 'the old PIN still works');
    }

    // A manager’s device and a person’s own sign-in change PINs as before, their own and a colleague’s.
    const office = await staffOnDevice(s, r, { name: 'Mo Manager', role: 'manager', stationIds: null }, { label: 'Office iPad', mode: 'manager' });
    await s.cmd(office, r.locationId, 'access.setPin', { pin: '9173' });
    assert.equal((await unlock(office, '9173')).status, 200);
    await s.cmd(r.owner, r.locationId, 'access.setPin', { membershipId: pass.membershipId, pin: '8264' });
    const open = (await unlock(pass, '8264')).body.token as string;
    assert.equal((await s.http('GET', '/api/v1/session', { token: open, device: pass.deviceToken })).status, 200);

    // A new PIN signs the person out of the shared device they were using, and nobody else.
    await s.cmd(r.owner, r.locationId, 'access.setPin', { membershipId: pass.membershipId, pin: '7391' });
    assert.equal((await s.http('GET', '/api/v1/session', { token: open, device: pass.deviceToken })).status, 423, 'the device is locked');
    assert.equal((await s.http('GET', '/api/v1/session', { token: r.owner.token })).status, 200);
    assert.notEqual((await unlock(pass, '8264')).status, 200);
    assert.equal((await unlock(pass, '7391')).status, 200);
  });

  it('removing a person ends their access here at once, and leaves their other restaurant alone', async () => {
    const other = await burgerRestaurant(s, 'Second Bistro');
    const inv = await s.cmd(r.owner, r.locationId, 'access.invite', { displayName: 'Bo Both', email: other.email, role: 'manager' });
    const joined = await s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: inv.result.shownOnce.code, password: other.password, pin: '4827' } });
    assert.equal(joined.status, 200);
    const both = other.owner;
    const [m] = await s.sql('SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1 AND m.business_id = $2', [other.email, r.businessId]);
    // The same person on a shared screen of each restaurant.
    const onDevice = async (auth: { token: string }, locationId: string, membershipId: string, pin: string) => {
      const enr = await s.cmd(auth, locationId, 'access.createEnrollment', { label: 'Pass', mode: 'expediter' });
      const device = (await s.http('POST', '/api/v1/auth/devices/enroll', { body: { code: enr.result.shownOnce.code } })).body.deviceToken as string;
      const res = await s.http('POST', '/api/v1/auth/device/unlock', { device, body: { membershipId, pin } });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return { token: res.body.token as string };
    };
    const [home] = await s.sql('SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1 AND m.business_id = $2', [other.email, other.businessId]);
    await s.cmd(other.owner, other.locationId, 'access.setPin', { pin: '4827' });
    const here = await onDevice(r.owner, r.locationId, m.id, '4827');
    const there = await onDevice(other.owner, other.locationId, home.id, '4827');
    const streams = { own: await s.sse(both, r.locationId), device: await s.sse(here, r.locationId), elsewhere: await s.sse(both, other.locationId) };
    for (const x of Object.values(streams)) await x.waitFor((e) => e.event === 'stream.open');

    await s.cmd(r.owner, r.locationId, 'access.revokeMember', { membershipId: m.id, reason: 'Left' });
    assert.equal((await s.http('GET', `${L(r)}/board`, both)).status, 404);
    assert.equal((await s.tryCmd(both, r.locationId, 'config.createStation', { label: 'Mine' })).status, 404);
    assert.equal((await s.sse(both, r.locationId)).status, 404);
    assert.equal((await s.http('GET', `${L(r)}/board`, here)).status, 401);
    await streams.own.waitFor((e) => e.event === 'location.closed', 3000);
    await streams.own.closed;
    assert.ok(!streams.own.events.some((e) => e.event === 'session.revoked'), 'their own sign-in did not end');
    await streams.device.waitFor((e) => e.event === 'session.revoked', 3000);
    await streams.device.closed;

    assert.equal((await s.http('GET', `${L(other)}/board`, both)).status, 200);
    assert.equal((await s.http('GET', `${L(other)}/board`, there)).status, 200, 'also on the shared screen there');
    const session = await s.get(both, '/api/v1/session');
    assert.deepEqual(
      session.businesses.map((b: any) => b.id ?? b.businessId),
      [other.businessId],
    );
    const beats = streams.elsewhere.events.length;
    await streams.elsewhere.waitFor((e) => e.event === 'heartbeat' && streams.elsewhere.events.indexOf(e) >= beats, 3000);
    streams.elsewhere.close();

    // With no other restaurant left, the sign-in itself ends.
    const email = `only.${randomBytes(4).toString('hex')}@example.test`;
    const only = await s.cmd(r.owner, r.locationId, 'access.invite', { displayName: 'Una Only', email, role: 'manager' });
    const una = {
      token: (await s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: only.result.shownOnce.code, password: 'manager-password-1', pin: '4827' } })).body
        .token as string,
    };
    const [um] = await s.sql('SELECT m.id FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1', [email]);
    const last = await s.sse(una, r.locationId);
    await last.waitFor((e) => e.event === 'stream.open');
    await s.cmd(r.owner, r.locationId, 'access.revokeMember', { membershipId: um.id, reason: 'Left' });
    assert.equal((await s.http('GET', '/api/v1/session', una)).status, 401);
    await last.waitFor((e) => e.event === 'session.revoked', 3000);
  });

  it('the audit log can be read page by page over the API', async () => {
    const all = (await s.get(r.owner, `${L(r)}/audit?limit=200`)).events.map((e: any) => e.id);
    const seen: string[] = [];
    let before = '';
    for (;;) {
      const page = await s.get(r.owner, `${L(r)}/audit?limit=7${before && `&before=${encodeURIComponent(before)}`}`);
      seen.push(...page.events.map((e: any) => e.id));
      if (!page.nextBefore || seen.length >= all.length) break;
      before = page.nextBefore;
    }
    assert.deepEqual(seen.slice(0, all.length), all);
    const bad = await s.http('GET', `${L(r)}/audit?before=yesterday`, r.owner);
    assert.equal(bad.status, 422);
    assert.equal(code(bad), 'INVALID_CURSOR');
  });

  it('a pairing is removed from the lock screen only with the PIN of someone who manages devices, and the server forgets the device too', async () => {
    const fay = await staffOnDevice(
      s,
      r,
      { name: 'Fay Fryer', role: 'kitchen', stationIds: [r.stations.assembly!] },
      { label: 'Spare tablet', mode: 'station', stationIds: [r.stations.assembly!] },
    );
    const ownerPin = '9051';
    await s.cmd(r.owner, r.locationId, 'access.setPin', { pin: ownerPin });
    const ctx = await s.http('GET', '/api/v1/auth/device', { device: fay.deviceToken });
    const owner = ctx.body.canUnpair.find((p: any) => p.role === 'owner');
    assert.ok(owner, 'the owner is offered');
    assert.ok(!ctx.body.canUnpair.some((p: any) => p.membershipId === fay.membershipId), 'a cook is not offered');
    const unpair = (membershipId: string, pin: string, paired = true) =>
      s.http('POST', '/api/v1/auth/device/unpair', { ...(paired ? { device: fay.deviceToken } : {}), body: { membershipId, pin } });

    // The cook's own correct PIN is not enough, a wrong PIN is refused, and no device key means no device.
    const byCook = await unpair(fay.membershipId, fay.pin);
    assert.equal(byCook.status, 403);
    assert.equal(code(byCook), 'PERMISSION_DENIED');
    assert.equal(code(await unpair(owner.membershipId, '0000')), 'INVALID_PIN');
    assert.equal(code(await unpair(owner.membershipId, ownerPin, false)), 'DEVICE_NOT_PAIRED');
    assert.equal((await s.http('GET', `${L(r)}/board`, fay)).status, 200, 'the tablet still works after the refusals');

    const done = await unpair(owner.membershipId, ownerPin);
    assert.equal(done.status, 200);
    assert.equal(done.body.sessionsEnded, 1, 'the cook who was unlocked on it is signed out');
    assert.equal((await s.http('GET', `${L(r)}/board`, fay)).status, 401);
    assert.equal(code(await s.http('GET', '/api/v1/auth/device', { device: fay.deviceToken })), 'DEVICE_REVOKED');
    const listed = (await s.get(r.owner, `${L(r)}/devices`)).devices.find((d: any) => d.id === fay.deviceId);
    assert.equal(listed.status, 'revoked', 'the Devices list shows it as removed');
    const audit = (await s.get(r.owner, `${L(r)}/audit`)).events.find((e: any) => e.action === 'access.device.revoked');
    assert.ok(audit, 'the removal is in the audit log');
    await s.sql('DELETE FROM auth_throttle');
  });

  it('wrong PINs are throttled; lock, idle lock, sign-out and revocation all take effect immediately', async () => {
    const eli = await staffOnDevice(s, r, { name: 'Eli Expediter', role: 'expediter' }, { label: 'Pass tablet', mode: 'expediter' });
    assert.equal((await s.http('GET', `${L(r)}/board`, eli)).status, 200);

    // Lock: the session stops working until the PIN is entered again.
    assert.equal((await s.http('POST', '/api/v1/auth/lock', eli)).status, 200);
    const lockedRead = await s.http('GET', `${L(r)}/board`, eli);
    assert.equal(lockedRead.status, 423);
    assert.equal(code(lockedRead), 'SESSION_LOCKED');
    const again = await s.http('POST', '/api/v1/auth/device/unlock', { device: eli.deviceToken, body: { membershipId: eli.membershipId, pin: eli.pin } });
    assert.equal(again.status, 200);
    const fresh = { token: again.body.token as string, device: eli.deviceToken };

    // Idle: a kitchen screen left alone keeps showing its tickets, and doing anything takes a PIN.
    await s.sql(`UPDATE sessions SET last_active_at = now() - interval '3 hours' WHERE device_id = $1 AND revoked_at IS NULL`, [eli.deviceId]);
    const act = () => s.tryCmd(fresh, r.locationId, 'kitchen.handoff', { runId: randomUUID(), expectedOrderVersion: 1, expectedRunVersion: 1 });
    for (let i = 0; i < 2; i++) {
      const left = await s.http('GET', `${L(r)}/board`, fresh);
      assert.deepEqual([left.status, left.body.pinRequired], [200, true], 'reading does not count as somebody being there');
      assert.deepEqual([(await act()).status, code(await act())], [423, 'PIN_REQUIRED']);
    }
    assert.equal(code(await s.http('GET', `${L(r)}/orders`, fresh)), 'PIN_REQUIRED', 'only the tickets on the screen stay readable');
    assert.equal((await s.get(fresh, '/api/v1/session')).pinRequired, true);
    // The PIN ends it, and the unlocked session before it.
    const back = await s.http('POST', '/api/v1/auth/device/unlock', { device: eli.deviceToken, body: { membershipId: eli.membershipId, pin: eli.pin } });
    const woken = { token: back.body.token as string, device: eli.deviceToken };
    assert.equal((await s.get(woken, `${L(r)}/board`)).pinRequired, false);
    assert.equal((await s.http('GET', `${L(r)}/board`, fresh)).status, 423);
    // The sign-in of a whole day running out is the same: the tickets do not vanish in the middle of service.
    await s.sql(`UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE device_id = $1 AND revoked_at IS NULL`, [eli.deviceId]);
    assert.equal((await s.get(woken, `${L(r)}/board`)).pinRequired, true);
    assert.equal(code(await s.tryCmd(woken, r.locationId, 'kitchen.handoff', { runId: randomUUID(), expectedOrderVersion: 1, expectedRunVersion: 1 })), 'PIN_REQUIRED');

    // A manager's shared device shows stock, sales and people, so that one still locks.
    const mia = await staffOnDevice(s, r, { name: 'Mia Manager', role: 'manager' }, { label: 'Office iPad', mode: 'manager' });
    await s.sql(`UPDATE sessions SET last_active_at = now() - interval '3 hours' WHERE device_id = $1 AND revoked_at IS NULL`, [mia.deviceId]);
    assert.equal(code(await s.http('GET', `${L(r)}/board`, mia)), 'SESSION_LOCKED');

    // Wrong PINs: refused, then slowed down — and the right PIN does not skip the wait.
    let last = await s.http('POST', '/api/v1/auth/device/unlock', { device: eli.deviceToken, body: { membershipId: eli.membershipId, pin: '0000' } });
    assert.equal(last.status, 401);
    for (let i = 0; i < 6 && last.status !== 429; i++) {
      last = await s.http('POST', '/api/v1/auth/device/unlock', { device: eli.deviceToken, body: { membershipId: eli.membershipId, pin: '0000' } });
    }
    assert.equal(last.status, 429);
    assert.equal((await s.http('POST', '/api/v1/auth/device/unlock', { device: eli.deviceToken, body: { membershipId: eli.membershipId, pin: eli.pin } })).status, 429);
    await s.sql('DELETE FROM auth_throttle');

    // Revoking the device ends its sessions and its live stream at once.
    const live = await s.http('POST', '/api/v1/auth/device/unlock', { device: eli.deviceToken, body: { membershipId: eli.membershipId, pin: eli.pin } });
    const session = { token: live.body.token as string, device: eli.deviceToken };
    const stream = await s.sse(session, r.locationId);
    await stream.waitFor((e) => e.event === 'stream.open');
    await s.cmd(r.owner, r.locationId, 'access.revokeDevice', { deviceId: eli.deviceId });
    await stream.waitFor((e) => e.event === 'session.revoked', 3000);
    await stream.closed;
    assert.equal((await s.http('GET', `${L(r)}/board`, session)).status, 401);
    assert.equal((await s.http('GET', '/api/v1/auth/device', { device: eli.deviceToken })).status, 401);
    assert.equal((await s.http('POST', '/api/v1/auth/device/unlock', { device: eli.deviceToken, body: { membershipId: eli.membershipId, pin: eli.pin } })).status, 401);
    assert.equal((await s.sse(session, r.locationId)).status, 401, 'a revoked session cannot reopen the stream');

    // Removing a person ends their access everywhere; everyone else is unaffected.
    const fay = await staffOnDevice(
      s,
      r,
      { name: 'Fay Former', role: 'kitchen', stationIds: [r.stations.grill!] },
      { label: 'Spare tablet', mode: 'station', stationIds: [r.stations.grill!] },
    );
    assert.equal((await s.http('GET', `${L(r)}/board`, fay)).status, 200);
    await s.cmd(r.owner, r.locationId, 'access.revokeMember', { membershipId: fay.membershipId, reason: 'Left the company' });
    assert.equal((await s.http('GET', `${L(r)}/board`, fay)).status, 401);
    const after = await s.http('GET', '/api/v1/auth/device', { device: fay.deviceToken });
    assert.ok(!after.body.staff.some((p: any) => p.membershipId === fay.membershipId), 'a removed person is no longer offered on any device');
    assert.equal((await s.http('GET', `${L(r)}/board`, r.owner)).status, 200);

    // Sign out kills the token on the server, not just on the device.
    const signin = await s.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: r.password } });
    const temp = { token: signin.body.token as string };
    assert.equal((await s.http('POST', '/api/v1/auth/signout', temp)).status, 200);
    assert.equal((await s.http('GET', '/api/v1/session', temp)).status, 401);
  });

  it('another business cannot read, change or listen to this one', async () => {
    const other = await burgerRestaurant(s, 'Cedar Table');
    for (const path of ['/board', '/orders', '/inventory', '/team', '/devices', '/audit', '/setup', '/integration', '/exceptions', '/dev/simpos/state']) {
      const res = await s.http('GET', `${L(r)}${path}`, other.owner);
      assert.equal(res.status, 404, `${path} of another business reads as not found`);
    }
    assert.equal((await s.tryCmd(other.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '9', unit: 'kg' })).status, 404);
    assert.equal((await s.tryCmd(other.owner, other.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '9', unit: 'kg' })).status, 404);
    assert.equal((await s.sse(other.owner, r.locationId)).status, 404);
    assert.deepEqual(await stockOf(s, r.owner, r.locationId, r.ingredients.beef!), await stockOf(s, r.owner, r.locationId, r.ingredients.beef!));
    const mine = await s.get(other.owner, '/api/v1/session');
    assert.deepEqual(
      mine.businesses.map((b: any) => b.name),
      ['Cedar Table'],
      'a session lists only its own businesses',
    );
    // The client cannot choose its own role or business: unknown fields are rejected, not obeyed.
    const sneaky = await s.http('POST', `${L(r)}/commands`, {
      ...other.owner,
      body: {
        commandId: randomUUID(),
        type: 'inventory.receive',
        payload: { ingredientId: r.ingredients.beef, quantity: '9', unit: 'kg' },
        role: 'owner',
        businessId: r.businessId,
      },
    });
    assert.ok(sneaky.status === 400 || sneaky.status === 404, `extra authority fields are refused (${sneaky.status})`);
  });

  it('diagnostic access for support is limited, reasoned, expiring and audited', async () => {
    const noReason = await s.tryCmd(r.owner, r.locationId, 'access.invite', { displayName: 'Sam Support', email: 'sam.support@example.test', role: 'support' });
    assert.notEqual(noReason.status, 200, 'support access needs a reason');
    const tooMuch = await s.tryCmd(r.owner, r.locationId, 'access.invite', {
      displayName: 'Sam Support',
      email: 'sam.support@example.test',
      role: 'support',
      reason: 'Investigating a stuck ticket',
      accessHours: 2,
      permissions: ['diagnostics.view', 'inventory.correct'],
    });
    assert.notEqual(tooMuch.status, 200, 'support cannot be granted permissions outside the diagnostic set');
    const inv = await s.cmd(r.owner, r.locationId, 'access.invite', {
      displayName: 'Sam Support',
      email: 'sam.support@example.test',
      role: 'support',
      reason: 'Investigating a stuck ticket',
      accessHours: 2,
    });
    const redeemed = await s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: inv.result.shownOnce.code, password: 'support-person-password' } });
    assert.equal(redeemed.status, 200);
    const support = { token: redeemed.body.token as string };
    assert.equal((await s.http('GET', `${L(r)}/integration`, support)).status, 200, 'diagnostics are readable');
    assert.equal((await s.http('GET', `${L(r)}/inventory`, support)).status, 403);
    assert.equal((await s.http('GET', `${L(r)}/team`, support)).status, 403);
    assert.equal(code(await s.tryCmd(support, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '1', unit: 'kg' })), 'PERMISSION_DENIED');
    const team = await s.get(r.owner, `${L(r)}/team`);
    const row = team.members.find((m: any) => m.displayName === 'Sam Support');
    assert.equal(row.reason, 'Investigating a stuck ticket');
    assert.ok(row.expiresAt, 'the grant has an end time');
    // When the grant runs out, access ends without anyone having to remember to remove it.
    await s.sql(`UPDATE location_grants SET expires_at = now() - interval '1 minute' WHERE membership_id = $1`, [row.membershipId]);
    assert.notEqual((await s.http('GET', `${L(r)}/integration`, support)).status, 200);
    const audit = await s.get(r.owner, `${L(r)}/audit`);
    assert.ok(
      audit.events.some((e: any) => e.action === 'access.invitation.created' && e.reason === 'Investigating a stuck ticket'),
      'the grant and its reason are in the audit log',
    );
  });
});

describe('POS delivery pipeline', () => {
  let s: Stack;
  let r: Restaurant;
  const sim = (path: string, body?: unknown) => s.sim('POST', `/control/merchants/${r.merchantId}${path}`, body);
  const beef = () => stockOf(s, r.owner, r.locationId, r.ingredients.beef!);
  before(async () => {
    s = await createStack();
    r = await burgerRestaurant(s, 'Pipeline Bistro');
  });
  after(async () => {
    await s.close();
  });

  it('rejects unsigned or tampered deliveries, stores a valid one before acknowledging, and processes it later', async () => {
    const [conn] = await s.sql('SELECT endpoint_id FROM pos_connections WHERE id = $1', [r.connectionId]);
    const path = `/api/v1/ingress/${conn.endpoint_id}`;
    const inbox = async () => (await s.sql('SELECT count(*)::int AS n FROM provider_inbox WHERE connection_id = $1', [r.connectionId]))[0].n as number;
    const body = JSON.stringify({ id: 'evt_forged', type: 'order.updated', merchant_id: r.merchantId, location_id: r.simLocationId, order_id: 'ord_x', revision: 1 });
    const ts = String(Date.now());
    const before = await inbox();
    assert.equal((await s.http('POST', path, { raw: body, headers: { 'content-type': 'application/json' } })).status, 401);
    assert.equal(
      (
        await s.http('POST', path, {
          raw: body,
          headers: { 'content-type': 'application/json', 'x-sim-timestamp': ts, 'x-sim-signature': signSimWebhook('wrong-secret', ts, body) },
        })
      ).status,
      401,
    );
    assert.equal((await s.http('POST', `/api/v1/ingress/ep_does_not_exist`, { raw: body, headers: { 'content-type': 'application/json' } })).status, 401);
    assert.equal(await inbox(), before, 'nothing unauthenticated is stored');

    // A real delivery: acknowledged only after it is stored, applied by the worker afterwards.
    await sendTicket(s, r, { ticket: '0401', table: '2', items: [burger('1')] });
    assert.equal(await inbox(), before + 1, 'stored before the POS was told “received”');
    assert.equal(await boardOrder(s, r.owner, r.locationId, '0401'), null, 'not applied inside the webhook request');
    await s.drain();
    assert.ok(await boardOrder(s, r.owner, r.locationId, '0401'));
    const [row] = await s.sql('SELECT processing_state, raw_payload, digest FROM provider_inbox WHERE connection_id = $1 ORDER BY received_at DESC LIMIT 1', [r.connectionId]);
    assert.equal(row.processing_state, 'applied');
    assert.ok(row.raw_payload.length > 0 && row.digest.length === 64, 'the exact bytes that were signed are kept');
  });

  it('deliveries arriving out of order end at the newest revision; older ones are recognised as stale', async () => {
    await sim('/settings', { deliveryMode: 'hold' });
    const start = await beef();
    const t = await sendTicket(s, r, { ticket: '0402', table: '3', items: [burger('1', 'HOLD')] });
    await posAction(s, r, t.order.id, { action: 'fire_all' });
    await posAction(s, r, t.order.id, { action: 'set_qty', uid: 'li_1', qty: '3' });
    await sim('/flush', { order: 'reverse' });
    await s.drain();
    const o = await boardOrder(s, r.owner, r.locationId, '0402');
    assert.equal(o.portions.length, 3, 'the newest revision (3 burgers, released) is what the kitchen sees');
    const now = await beef();
    assert.equal((Number(now[1]) - Number(start[1])).toFixed(3), '0.450', 'reserved once for three burgers');
    const states = await s.sql(`SELECT processing_state, count(*)::int AS n FROM provider_inbox WHERE connection_id = $1 AND external_order_id = $2 GROUP BY 1 ORDER BY 1`, [
      r.connectionId,
      t.order.id,
    ]);
    assert.deepEqual(
      states.map((x) => [x.processing_state, x.n]),
      [
        ['applied', 1],
        ['stale', 2],
      ],
    );
    await sim('/settings', { deliveryMode: 'auto' });
  });

  it('a delivery that never arrives is recovered by reconciliation, and reconciling again changes nothing', async () => {
    await sim('/settings', { deliveryMode: 'hold' });
    const t = await sendTicket(s, r, { ticket: '0403', table: '4', items: [burger('2')] });
    await sim(`/events/${t.eventId}/skip`);
    await sim('/settings', { deliveryMode: 'auto' });
    await s.drain();
    assert.equal(await boardOrder(s, r.owner, r.locationId, '0403'), null, 'the kitchen never heard about it');

    const before = await beef();
    const rec = await s.cmd(r.owner, r.locationId, 'pos.reconcile', { connectionId: r.connectionId });
    await s.drain();
    const o = await boardOrder(s, r.owner, r.locationId, '0403');
    assert.ok(o, `reconciliation found the missed order (${JSON.stringify(rec.result)})`);
    assert.equal(o.portions.length, 2);
    const after = await beef();
    assert.equal((Number(after[1]) - Number(before[1])).toFixed(3), '0.300');

    await s.cmd(r.owner, r.locationId, 'pos.reconcile', { connectionId: r.connectionId });
    await s.drain();
    assert.deepEqual(await beef(), after, 'a second reconciliation finds nothing new');
    assert.equal((await boardOrder(s, r.owner, r.locationId, '0403')).portions.length, 2);
    const [cursor] = await s.sql('SELECT committed_cursor, last_success_at FROM reconciliation_cursors WHERE connection_id = $1', [r.connectionId]);
    assert.ok(cursor?.committed_cursor && cursor.committed_cursor !== '0' && cursor.last_success_at, 'the reconciliation position is stored and advanced');
    // The late original delivery, if it ever shows up, is a duplicate.
    await sim(`/events/${t.eventId}/deliver`);
    await s.drain();
    assert.deepEqual(await beef(), after);
  });

  it('an interrupted worker loses nothing: the job is retried, reclaimed after a crash, and applied exactly once', async () => {
    const before = await beef();
    s.faults.at = 'worker-before-apply';
    await sendTicket(s, r, { ticket: '0404', table: '5', items: [burger('1')] });
    await s.drain(); // first attempt fails and is rescheduled; with zero backoff the same drain retries it
    let o = await boardOrder(s, r.owner, r.locationId, '0404');
    assert.ok(o, 'applied on retry');
    const jobs = await s.sql(`SELECT state, attempts FROM jobs WHERE location_id = $1 AND type = 'ingest' ORDER BY created_at DESC LIMIT 1`, [r.locationId]);
    assert.equal(jobs[0].state, 'succeeded');
    assert.equal(jobs[0].attempts, 2, 'one failed attempt, one successful');
    assert.equal((Number((await beef())[1]) - Number(before[1])).toFixed(3), '0.150', 'reserved once');

    // A worker that dies while holding a job: its lease runs out and another worker takes over.
    await s.sim('POST', `/control/merchants/${r.merchantId}/settings`, { deliveryMode: 'auto' });
    await sendTicket(s, r, { ticket: '0405', table: '6', items: [burger('1')] });
    await s.sql(`UPDATE jobs SET state = 'leased', lease_token = $2, lease_until = now() - interval '1 second', attempts = 1 WHERE location_id = $1 AND state = 'pending'`, [
      r.locationId,
      randomUUID(),
    ]);
    await s.drain();
    o = await boardOrder(s, r.owner, r.locationId, '0405');
    assert.ok(o, 'the abandoned job was reclaimed');
    assert.equal(o.portions.length, 1);
  });

  it('work that keeps failing stops retrying, becomes reviewable, and can be fixed and reprocessed', async () => {
    const special = { catalogId: 'itm_special', qty: '1', hold: 'NONE', mods: [] };
    await sendTicket(s, r, { ticket: '0406', table: '7', items: [special] });
    await s.drain();
    const blocked = await boardOrder(s, r.owner, r.locationId, '0406');
    assert.equal(blocked.portions.length, 0, 'an item with no station creates no kitchen work');
    assert.equal(blocked.readiness, 'blocked', 'and the pass sees the order as blocked, with the reason');
    assert.deepEqual(blocked.blockedReasons, ['Chef special is not routed to a station']);
    let ex = await s.get(r.owner, `${L(r)}/exceptions?status=open`);
    const unrouted = ex.exceptions.find((e: any) => e.type === 'UNROUTED_ITEM' && e.orderReference === '0406');
    assert.ok(unrouted, 'the problem is visible to a person, with the order it belongs to');

    // Fix the cause (route the item), then reprocess the same stored order — no new POS event needed.
    await s.cmd(r.owner, r.locationId, 'config.mapMenuItem', { menuItemId: r.menu.itm_special, stationIds: [r.stations.grill] });
    await s.cmd(r.owner, r.locationId, 'orders.reprocess', { orderId: unrouted.orderId });
    await s.drain();
    const o = await boardOrder(s, r.owner, r.locationId, '0406');
    assert.equal(o.portions.length, 1, 'the ticket appears after fix-and-reprocess');
    assert.equal(o.blockedLines.length, 0);
    ex = await s.get(r.owner, `${L(r)}/exceptions?status=resolved`);
    const resolved = ex.exceptions.find((e: any) => e.id === unrouted.id);
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.resolution, 'fixed');
    assert.ok(resolved.resolvedAt, 'the resolution is kept as history');

    // A job that fails every time ends in review after a bounded number of attempts.
    const fail = async () => {
      s.faults.at = 'worker-before-apply';
      return s.runtime.integration;
    };
    await sendTicket(s, r, { ticket: '0407', table: '8', items: [burger('1')] });
    const [job] = await s.sql(`SELECT id, max_attempts FROM jobs WHERE location_id = $1 AND state = 'pending' ORDER BY created_at DESC LIMIT 1`, [r.locationId]);
    assert.ok(job.max_attempts >= 2 && job.max_attempts <= 20, 'retries are bounded');
    for (let i = 0; i < job.max_attempts; i++) {
      await fail();
      await s.sql(`UPDATE jobs SET next_run_at = now() WHERE id = $1 AND state = 'retry_wait'`, [job.id]);
      const { runNextJob } = await import('../../src/app/integration.ts');
      await runNextJob(s.runtime.integration, { backoffSeconds: 0 });
    }
    s.faults.at = null;
    const [stuck] = await s.sql('SELECT state, attempts, last_error FROM jobs WHERE id = $1', [job.id]);
    assert.equal(stuck.state, 'needs_review');
    assert.equal(stuck.attempts, job.max_attempts);
    assert.match(stuck.last_error, /injected fault/);
    assert.equal(await boardOrder(s, r.owner, r.locationId, '0407'), null);
    const integration = await s.get(r.owner, `${L(r)}/integration`);
    assert.ok(JSON.stringify(integration).includes(job.id), 'the failed work is listed for an operator');
    await s.cmd(r.owner, r.locationId, 'pos.retryJob', { jobId: job.id });
    await s.drain();
    assert.ok(await boardOrder(s, r.owner, r.locationId, '0407'), 'retried by a person, it applies');
  });

  describe('connecting a POS again', () => {
    let q: Restaurant;
    let merchant: { merchantId: string; apiKey: string; signingSecret: string };
    const menuOf = async () => (await s.get(q.owner, `${L(q)}/menu`)) as { items: any[]; modifiers: any[] };
    const burgerOf = async () => (await menuOf()).items.find((i) => i.externalItemId === 'itm_burger');
    const coverage = async () => (await s.get(q.owner, `${L(q)}/setup`)).coverage;
    const connect = async (creds: object = merchant) => (await s.cmd(q.owner, q.locationId, 'pos.connect', { provider: 'simulated', ...creds })).result;
    const map = (c: any, i = 0) => s.cmd(q.owner, q.locationId, 'pos.mapLocation', { connectionId: c.connectionId, externalLocationId: c.locations[i].externalLocationId });
    const importMenu = async (c: any) => (await s.cmd(q.owner, q.locationId, 'pos.importMenu', { connectionId: c.connectionId })).result;
    const disconnect = async () => {
      const id = (await s.get(q.owner, `${L(q)}/integration`)).connection.id as string;
      await s.cmd(q.owner, q.locationId, 'pos.disconnect', { connectionId: id, reason: 'Connecting again' });
      return id;
    };
    before(async () => {
      q = await burgerRestaurant(s, 'Reconnect Bistro');
      merchant = await s.sim('POST', '/control/merchants', { name: 'Same merchant' });
    });

    it('a different POS replaces the menu, and tickets from the old one can still be cooked', async () => {
      const size = (await menuOf()).items.length;
      const modifiers = (await menuOf()).modifiers.length;
      await sendTicket(s, q, { ticket: '0601', table: '1', items: [burger('1')] });
      await s.drain();
      await disconnect();
      const c = await connect();
      await map(c);
      assert.equal((await menuOf()).items.length, 0, 'the old items are not this menu, even before the new one is imported');
      assert.equal((await importMenu(c)).added, size);
      assert.equal((await menuOf()).items.length, size);
      assert.equal((await menuOf()).modifiers.length, modifiers);
      assert.deepEqual(await coverage(), { tracked: 0, total: size });
      assert.notEqual((await burgerOf()).id, q.menu.itm_burger);

      // Nothing was deleted, and the open ticket keeps its item, recipe and stations.
      const [kept] = await s.sql('SELECT recipe_id, connection_id, active FROM menu_items WHERE id = $1', [q.menu.itm_burger]);
      assert.deepEqual(kept, { recipe_id: q.recipeId, connection_id: q.connectionId, active: false });
      const old = await boardOrder(s, q.owner, q.locationId, '0601');
      assert.equal((await s.tryCmd(q.owner, q.locationId, 'orders.reprocess', { orderId: old.id })).status, 200);
      const again = await boardOrder(s, q.owner, q.locationId, '0601');
      assert.equal(again.portions.length, 1);
      const started = await taskCommand(s, q.owner, q.locationId, 'kitchen.startTask', again, again.portions[0], q.stations.grill!);
      assert.equal(started.status, 200, JSON.stringify(started.body));
    });

    it('the same POS goes on where it stopped: recipes, stations, tickets and unfinished work', async () => {
      const { id: burgerId } = await burgerOf();
      await s.cmd(q.owner, q.locationId, 'config.mapMenuItem', { menuItemId: burgerId, recipeId: q.recipeId, stationIds: [q.stations.grill, q.stations.assembly] });
      const before = await menuOf();
      const covered = await coverage();
      const t = await sendTicket(s, q, { ticket: '0602', table: '2', items: [burger('2')] });
      await s.drain();
      const orderId = (await boardOrder(s, q.owner, q.locationId, '0602')).id;
      // Received, but not read yet when the POS is disconnected.
      await sendTicket(s, q, { ticket: '0603', table: '3', items: [burger('1')] });
      const oldId = await disconnect();
      await s.drain();
      assert.equal(await boardOrder(s, q.owner, q.locationId, '0603'), null);
      const [stuck] = await s.sql(`SELECT id FROM jobs WHERE location_id = $1 AND state = 'needs_review'`, [q.locationId]);

      const c = await connect();
      await map(c);
      assert.equal((await importMenu(c)).added, 0);
      assert.deepEqual(await menuOf(), before, 'the same items, with their recipes and stations');
      assert.deepEqual(await coverage(), covered);

      // A late change reaches the ticket that is already in the kitchen; no second one is cooked.
      await posAction(s, q, t.order.id, { action: 'set_qty', uid: 'li_1', qty: '3' });
      await s.cmd(q.owner, q.locationId, 'pos.retryJob', { jobId: stuck.id });
      await s.drain();
      await s.cmd(q.owner, q.locationId, 'pos.reconcile', { connectionId: c.connectionId });
      await s.drain();
      const orders = await s.sql(`SELECT id, display_reference FROM commercial_orders WHERE location_id = $1 AND display_reference IN ('0602', '0603') ORDER BY 2`, [q.locationId]);
      assert.deepEqual(
        orders.map((o) => o.display_reference),
        ['0602', '0603'],
      );
      assert.equal(orders[0]!.id, orderId);
      assert.equal((await boardOrder(s, q.owner, q.locationId, '0602')).portions.filter((p: any) => p.state !== 'canceled').length, 3);
      assert.equal((await boardOrder(s, q.owner, q.locationId, '0603')).portions.length, 1, 'the unfinished delivery was applied after a retry');

      // The old address stays closed, even for a correctly signed delivery.
      const [ep] = await s.sql('SELECT endpoint_id FROM pos_connections WHERE id = $1', [oldId]);
      const body = JSON.stringify({
        id: 'evt_late',
        type: 'order.updated',
        merchant_id: merchant.merchantId,
        location_id: c.locations[0].externalLocationId,
        order_id: t.order.id,
      });
      const ts = String(Date.now());
      const headers = { 'content-type': 'application/json', 'x-sim-timestamp': ts, 'x-sim-signature': signSimWebhook(merchant.signingSecret, ts, body) };
      assert.equal((await s.http('POST', `/api/v1/ingress/${ep.endpoint_id}`, { raw: body, headers })).status, 401);
    });

    it('a menu imported before the location was chosen takes over what was set up, once', async () => {
      const size = (await menuOf()).items.length;
      await disconnect();
      const c = await connect();
      await importMenu(c);
      await map(c);
      assert.equal((await menuOf()).items.length, size);
      const item = await burgerOf();
      assert.deepEqual([item.recipeId, item.stationIds], [q.recipeId, [q.stations.grill, q.stations.assembly]]);

      // A later choice is not undone by the next import.
      await s.cmd(q.owner, q.locationId, 'config.mapMenuItem', { menuItemId: item.id, recipeId: null, stationIds: [q.stations.grill] });
      await importMenu(c);
      const after = await burgerOf();
      assert.deepEqual([after.id, after.recipeId, after.stationIds], [item.id, null, [q.stations.grill]]);
      await s.cmd(q.owner, q.locationId, 'config.mapMenuItem', { menuItemId: item.id, recipeId: q.recipeId });
    });

    it('another location of the same merchant is a different POS, and going back brings the set-up back', async () => {
      const { id } = await burgerOf();
      await disconnect();
      const patio = await connect();
      await map(patio, 1);
      await importMenu(patio);
      assert.deepEqual([(await burgerOf()).recipeId, (await burgerOf()).id === id], [null, false]);
      await disconnect();
      const main = await connect();
      await map(main);
      await importMenu(main);
      assert.deepEqual([(await burgerOf()).recipeId, (await burgerOf()).id], [q.recipeId, id]);
    });
  });

  it('an invalid POS connection is shown as invalid, not as connected, and recovers when fixed', async () => {
    await sim('/settings', { credentialsValid: false });
    const failed = await s.tryCmd(r.owner, r.locationId, 'pos.reconcile', { connectionId: r.connectionId });
    await s.drain();
    let status = (await s.get(r.owner, `${L(r)}/integration`)).connection;
    assert.ok(['invalid', 'degraded'].includes(status.status), `status shows the problem (${status.status}, reconcile HTTP ${failed.status})`);
    assert.ok(status.lastError, 'with the reason');
    await sim('/settings', { credentialsValid: true });
    if (status.status === 'invalid') {
      // Invalid credentials need a person to reconnect; nothing reconnects itself.
      const again = await s.tryCmd(r.owner, r.locationId, 'pos.reconcile', { connectionId: r.connectionId });
      assert.notEqual(again.status, 200);
    } else {
      await s.cmd(r.owner, r.locationId, 'pos.reconcile', { connectionId: r.connectionId });
      await s.drain();
      await sendTicket(s, r, { ticket: '0408', table: '9', items: [burger('1')] });
      await s.drain();
      status = (await s.get(r.owner, `${L(r)}/integration`)).connection;
      assert.equal(status.status, 'verified');
    }
  });
});

describe('Live stream', () => {
  let s: Stack;
  let r: Restaurant;
  before(async () => {
    s = await createStack();
    r = await burgerRestaurant(s, 'Stream Bistro');
  });
  after(async () => {
    await s.close();
  });

  const cursorOfEvent = (e: SseEvent): string | null =>
    e.event === 'stream.open' || e.event === 'cursor.advance' || e.event === 'heartbeat' ? e.data.cursor : (e.data.cursor ?? null);
  /** Every message must name, as its predecessor, the last cursor this client was told. */
  function assertContinuous(events: SseEvent[]): void {
    let known: string | null = null;
    for (const e of events) {
      if (e.event === 'stream.open') {
        known = e.data.cursor;
        continue;
      }
      if (e.event === 'heartbeat') {
        assert.equal(e.data.cursor, known, 'a heartbeat repeats the cursor the client already has');
        continue;
      }
      if (e.data?.previousCursor !== undefined) assert.equal(e.data.previousCursor, known, `${e.event} continues from the last cursor the client was told`);
      const c = cursorOfEvent(e);
      if (c) known = c;
    }
  }

  it('a manager stream announces a used pairing code, an accepted invitation, a new ingredient and a new pack size', async () => {
    const stream = await s.sse(r.owner, r.locationId);
    await stream.waitFor((e) => e.event === 'stream.open');
    const says = (what: string, pred: (d: any) => boolean) =>
      stream.waitFor((e) => pred(e.data?.payload ?? e.data ?? {}), 5000).catch(() => assert.fail(`no event for ${what}: ${JSON.stringify(stream.events.slice(-6))}`));

    const enr = await s.cmd(r.owner, r.locationId, 'access.createEnrollment', { label: 'New tablet', mode: 'station', stationIds: [r.stations.grill!] });
    const paired = await s.http('POST', '/api/v1/auth/devices/enroll', { body: { code: enr.result.shownOnce.code } });
    assert.equal(paired.status, 200);
    await says('a paired device', (d) => d.area === 'devices' && d.deviceId === paired.body.device.id);

    const inv = await s.cmd(r.owner, r.locationId, 'access.invite', {
      displayName: 'New Cook',
      email: 'new.cook.events@example.test',
      role: 'kitchen',
      stationIds: [r.stations.grill!],
    });
    const redeemed = await s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: inv.result.shownOnce.code, password: 'kitchen-staff-password', pin: '4827' } });
    assert.equal(redeemed.status, 200);
    await says('an accepted invitation', (d) => d.area === 'grants' && typeof d.userId === 'string');

    const added = await s.cmd(r.owner, r.locationId, 'inventory.createIngredient', { name: 'Pickles for events', baseUnit: 'kg' });
    const about = (d: any) => (d.ingredientIds ?? []).includes(added.result.ingredientId);
    await says('a new ingredient with no opening amount', about);
    const before = stream.events.length;
    await s.cmd(r.owner, r.locationId, 'inventory.setConversion', { ingredientId: added.result.ingredientId, fromUnit: 'jar', basePerUnit: '0.7' });
    await stream.waitFor((e) => stream.events.indexOf(e) >= before && about(e.data?.payload ?? e.data ?? {}), 5000);
    assertContinuous(stream.events);
    stream.close();
  });

  it('a station stream carries only its own work, with unbroken continuity across everything it is not shown', async () => {
    const gary = await staffOnDevice(
      s,
      r,
      { name: 'Gary Grill', role: 'kitchen', stationIds: [r.stations.grill!] },
      { label: 'Grill tablet', mode: 'station', stationIds: [r.stations.grill!] },
    );
    const stream = await s.sse(gary, r.locationId);
    await stream.waitFor((e) => e.event === 'stream.open');
    await stream.waitFor((e) => e.event === 'heartbeat', 3000);

    // Management activity the grill is not shown, then a ticket it is.
    await s.cmd(r.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.buns, quantity: '5', unit: 'each' });
    await s.cmd(r.owner, r.locationId, 'config.createStation', { label: 'Fry' });
    await sendTicket(s, r, { ticket: '0501', table: '1', items: [burger('1')] });
    await s.drain();
    const ticket = await stream.waitFor((e) => e.data?.orderId !== undefined && e.data?.type !== undefined && e.event !== 'cursor.advance', 5000);
    await s.cmd(r.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.buns, quantity: '5', unit: 'each' });
    await stream.waitFor((e) => e.event === 'cursor.advance' && e.data.cursor > ticket.data.cursor, 5000).catch(() => null);
    await stream.waitFor((e) => e.event === 'heartbeat' && stream.events.indexOf(e) > stream.events.indexOf(ticket), 3000);

    const types = stream.events.map((e) => e.data?.type ?? e.event);
    assert.ok(!types.some((t) => String(t).startsWith('inventory.')), `no inventory events on a station device (${types.join(', ')})`);
    assert.ok(!JSON.stringify(stream.events).includes('"onHand"'), 'no stock figures leak into a station stream');
    assertContinuous(stream.events);
    stream.close();
  });

  it('reconnecting with the last cursor delivers exactly what was missed, once', async () => {
    const first = await s.sse(r.owner, r.locationId);
    const open = await first.waitFor((e) => e.event === 'stream.open');
    await s.cmd(r.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '1', unit: 'kg' });
    const seen = await first.waitFor((e) => e.data?.previousCursor !== undefined && e.data.cursor !== open.data.cursor, 4000);
    first.close();
    await first.closed;

    // Missed while disconnected.
    const a = await s.cmd(r.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '1', unit: 'kg' });
    const b = await s.cmd(r.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '1', unit: 'kg' });

    const second = await s.sse(r.owner, r.locationId, seen.data.cursor);
    const reopened = await second.waitFor((e) => e.event === 'stream.open');
    assert.equal(reopened.data.cursor, seen.data.cursor, 'the stream resumes from the cursor the client presented');
    await second.waitFor((e) => e.data?.cursor === b.eventCursor, 4000);
    const cursors = second.events.filter((e) => e.event !== 'stream.open' && e.event !== 'heartbeat').map((e) => e.data.cursor);
    assert.ok(cursors.includes(a.eventCursor) && cursors.includes(b.eventCursor), 'both missed changes arrive');
    assert.equal(new Set(cursors).size, cursors.length, 'nothing is delivered twice');
    assert.ok(!cursors.includes(seen.data.cursor), 'what was already seen is not sent again');
    assertContinuous(second.events);
    second.close();
  });

  it('an expired, foreign or malformed cursor is answered with “reload”, never with a silent gap', async () => {
    const stream = await s.sse(r.owner, r.locationId);
    const open = await stream.waitFor((e) => e.event === 'stream.open');
    stream.close();
    for (let i = 0; i < 6; i++) await s.cmd(r.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '1', unit: 'kg' });
    const pruned = await pruneEvents(s.runtime.integration, 2);
    assert.ok(pruned > 0, 'old events were pruned');

    const expired = await s.sse(r.owner, r.locationId, open.data.cursor);
    const reset = await expired.waitFor((e) => e.event === 'reset.required', 3000);
    assert.equal(reset.data.reason, 'cursor_expired');
    assert.ok(reset.data.cursor, 'the reply names the cursor to restart from after loading a snapshot');
    expired.close();

    const other = await burgerRestaurant(s, 'Other Stream');
    const foreignCursor = (await s.cmd(other.owner, other.locationId, 'inventory.receive', { ingredientId: other.ingredients.beef, quantity: '1', unit: 'kg' }))
      .eventCursor as string;
    for (const bad of [foreignCursor, 'garbage', `${r.locationId}:999:5`, `${r.locationId}:1:999999999`]) {
      const c = await s.sse(r.owner, r.locationId, bad);
      const e = await c.waitFor((x) => x.event === 'reset.required', 3000);
      assert.ok(['invalid_cursor', 'authority_changed', 'cursor_expired'].includes(e.data.reason), `${bad} → ${e.data.reason}`);
      c.close();
    }
  });
});

describe('Restart, resumed setup and recovery', () => {
  let s: Stack;
  before(async () => {
    s = await createStack();
  });
  after(async () => {
    await s.close();
  });

  it('a restaurant can be created in the zone a device reports, and not in a made-up one', async () => {
    const signup = await s.http('POST', '/api/v1/auth/signup', {
      body: { email: `owner.${randomBytes(3).toString('hex')}@example.test`, password: 'correct-horse-battery', displayName: 'Zoe Zone' },
    });
    const owner = { token: signup.body.token as string };
    const body = { businessName: 'Meridian Cafe', locationName: 'Main', serviceDayCutoff: '04:00' };
    const bad = await s.http('POST', '/api/v1/businesses', { ...owner, body: { ...body, timezone: 'Mars/Olympus' } });
    assert.equal(bad.status, 422);
    assert.equal(bad.body.error.code, 'INVALID_TIMEZONE');
    // "GMT" is what a device set to Greenwich time reports for itself.
    const gmt = await s.http('POST', '/api/v1/businesses', { ...owner, body: { ...body, timezone: 'GMT' } });
    assert.ok(gmt.status < 300, JSON.stringify(gmt.body));
    const loc = (await s.get(owner, '/api/v1/session')).businesses[0].locations[0];
    assert.equal(loc.timezone, 'GMT');
    const review = await s.http('GET', `/api/v1/locations/${gmt.body.locationId}/daily-review`, owner);
    assert.equal(review.status, 200, 'the service day can be worked out in that zone');
  });

  it('setup progress is kept by the server and continues after a restart and a new sign-in', async () => {
    const email = `owner.${randomBytes(3).toString('hex')}@example.test`;
    const password = 'correct-horse-battery';
    const signup = await s.http('POST', '/api/v1/auth/signup', { body: { email, password, displayName: 'Nora New' } });
    let owner = { token: signup.body.token as string };
    const none = await s.get(owner, '/api/v1/session');
    assert.deepEqual(none.businesses, [], 'a new account has no restaurant yet');
    const created = await s.http('POST', '/api/v1/businesses', {
      ...owner,
      body: { businessName: 'Half Done Diner', locationName: 'Main', timezone: 'America/Chicago', serviceDayCutoff: '03:30' },
    });
    const locationId = created.body.locationId as string;
    const setup = async () => s.get(owner, `/api/v1/locations/${locationId}/setup`);
    assert.equal((await setup()).nextStep, 'pos_connect');

    const connect = await s.cmd(owner, locationId, 'pos.connect', { provider: 'simulated' });
    assert.equal((await setup()).nextStep, 'pos_map');
    // The choice of POS location can be made later, from a fresh list asked of the POS.
    const choices = await s.get(owner, `/api/v1/locations/${locationId}/integration/provider-locations`);
    assert.equal(choices.connectionId, connect.result.connectionId);
    assert.equal(choices.mappedLocationId, null);
    assert.deepEqual(choices.locations, connect.result.locations);
    assert.ok(choices.locations.length > 1, 'the synthetic merchant has more than one location to choose from');
    await s.cmd(owner, locationId, 'pos.mapLocation', { connectionId: connect.result.connectionId, externalLocationId: choices.locations[0].externalLocationId });
    assert.equal((await s.get(owner, `/api/v1/locations/${locationId}/integration/provider-locations`)).mappedLocationId, choices.locations[0].externalLocationId);
    await s.cmd(owner, locationId, 'pos.importMenu', { connectionId: connect.result.connectionId });
    await s.cmd(owner, locationId, 'config.createStation', { label: 'Grill' });
    // Stations exist; the next thing is to send the menu to them. Stock comes later and is no
    // longer in the way: the imported menu carries the POS's own categories for routing.
    assert.equal((await setup()).nextStep, 'routing');
    const imported = await s.get(owner, `/api/v1/locations/${locationId}/menu`);
    assert.deepEqual(
      imported.categories.map((c: any) => [c.name, c.items, c.routed]),
      [
        ['Drinks', 1, 0],
        ['Mains', 2, 0],
        ['Sides', 2, 0],
        [null, 1, 0],
      ],
    );

    await s.restartApi();
    const again = await s.http('POST', '/api/v1/auth/signin', { body: { email, password } });
    owner = { token: again.body.token as string };
    const resumed = await setup();
    assert.equal(resumed.nextStep, 'routing', 'the same step is next after a restart and a new session');
    assert.equal(resumed.complete, false);
    assert.deepEqual(
      resumed.steps.filter((x: any) => x.done).map((x: any) => x.key),
      ['location', 'pos_connect', 'pos_map', 'menu', 'stations'],
    );
    const loc = (await s.get(owner, '/api/v1/session')).businesses[0].locations[0];
    assert.deepEqual([loc.timezone, loc.serviceDayCutoff], ['America/Chicago', '03:30']);

    // Routing category by category finishes that step in as many commands as there are categories.
    for (const c of imported.categories) await s.cmd(owner, locationId, 'config.routeCategory', { category: c.name, stationIds: [imported.stations[0].id] });
    const routed = await setup();
    assert.equal(routed.nextStep, 'device');
    assert.deepEqual([routed.kitchenLive, routed.coverage], [false, { tracked: 0, total: 6 }]);
  });

  it('a delivery accepted before a restart is still applied after it, once', async () => {
    const r = await burgerRestaurant(s, 'Restart Bistro');
    const before = await stockOf(s, r.owner, r.locationId, r.ingredients.beef!);
    await sendTicket(s, r, { ticket: '0601', table: '1', items: [burger('2')] });
    assert.equal(await boardOrder(s, r.owner, r.locationId, '0601'), null, 'accepted but not yet processed');
    await s.restartApi();
    assert.equal(await boardOrder(s, r.owner, r.locationId, '0601'), null);
    await s.drain();
    const o = await boardOrder(s, r.owner, r.locationId, '0601');
    assert.equal(o.portions.length, 2);
    await s.drain();
    const after = await stockOf(s, r.owner, r.locationId, r.ingredients.beef!);
    assert.equal((Number(after[1]) - Number(before[1])).toFixed(3), '0.300');
  });

  it('recovery drill: restore an older backup in isolation, fence the old writer, quarantine, reconcile on record, resume under a new epoch', async () => {
    // --- Normal service on the original system -------------------------------------------
    let a = await createStack();
    let restored: Stack | null = null;
    const restoredName = `relay_test_${randomBytes(5).toString('hex')}`;
    const backupName = `relay_test_${randomBytes(5).toString('hex')}`;
    // With a full PostgreSQL installation the backup is an online pg_dump. The project-local
    // PostgreSQL on macOS has no pg_dump, so there the backup is a copy taken during a short stop.
    const online = canDump() && process.env.RELAY_BACKUP_MODE !== 'copy';
    try {
      const r = await burgerRestaurant(a, 'Recovery Bistro');
      const t1 = await sendTicket(a, r, { ticket: '0701', table: '1', items: [burger('1')] });
      await a.drain();
      const before = await a.cmd(r.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.buns, quantity: '1', unit: 'each' });
      assert.equal(before.authority.epoch, 1);

      // --- Backup taken here ---------------------------------------------------------------
      let backup: Buffer | null = null;
      if (online) backup = dumpDatabase(a.database);
      else {
        await a.stop();
        copyDatabase(a.database, backupName);
        a = await createStack({ database: a.database, controlDatabase: a.controlDatabase });
      }

      // --- Service continues after the backup; these commits are acknowledged to clients ---
      const gary = await staffOnDevice(
        a,
        r,
        { name: 'Gary Grill', role: 'kitchen', stationIds: [r.stations.grill!] },
        { label: 'Grill tablet', mode: 'station', stationIds: [r.stations.grill!] },
      );
      const o = await boardOrder(a, gary, r.locationId, '0701');
      assert.equal((await taskCommand(a, gary, r.locationId, 'kitchen.startTask', o, o.portions[0], r.stations.grill!)).status, 200);
      const lost = await a.cmd(r.owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '2', unit: 'kg' });
      assert.deepEqual(await stockOf(a, r.owner, r.locationId, r.ingredients.beef!), ['6.850', '0.000', '6.850']);
      const lastAcknowledged = Number(String(lost.eventCursor).split(':')[2]);

      // --- Failure. The old writer is stopped and fenced; its database is not reused. ------
      await a.stop();

      // --- Restore into a new, isolated database. The registry is NOT part of the restore. -
      if (backup) restoreDatabase(restoredName, backup);
      else copyDatabase(backupName, restoredName);
      const registry = openRegistry(a.config.database.control);
      const known = await registry.read(r.locationId);
      assert.equal(known?.lastIssuedEpoch, 1);
      assert.equal(known?.acknowledgedSequence, lastAcknowledged, 'the registry remembers what the old writer acknowledged');

      await assert.rejects(
        beginRecovery(a.config.database.owner.replace(a.database, restoredName), registry, { locationId: r.locationId, fencingEvidence: 'short', reason: 'Drill' }),
        /evidence/,
        'recovery does not start without written fencing evidence',
      );
      const report = await beginRecovery(a.config.database.owner.replace(a.database, restoredName), registry, {
        locationId: r.locationId,
        fencingEvidence: 'Old API and worker stopped; database relay_test original detached from the runtime role (drill).',
        reason: 'Recovery drill: storage failure after backup',
      });
      await registry.close();
      assert.equal(report.oldEpoch, 1);
      assert.equal(report.newEpoch, 2, 'a new epoch is allocated by the separate authority');
      assert.ok(report.possiblyLostSequences > 0, 'the report says acknowledged work may be missing from the restored copy');
      assert.equal(report.acknowledgedSequence, lastAcknowledged);
      assert.ok(report.quarantinedOrders >= 1 && report.quarantinedBalances >= 2);

      // --- The restored system starts in recovery -----------------------------------------
      restored = await createStack({ database: restoredName, controlDatabase: a.controlDatabase });
      const s2 = restored;
      const signin = await s2.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: r.password } });
      const owner = { token: signin.body.token as string };
      const loc = `/api/v1/locations/${r.locationId}`;

      // The restored copy does not contain what happened after the backup — and says so.
      assert.deepEqual(await stockOf(s2, owner, r.locationId, r.ingredients.beef!), ['5.000', '0.150', '4.850']);
      const status = await s2.get(owner, `${loc}/recovery`);
      assert.equal(status.case.status, 'open');
      assert.equal(status.case.newEpoch, 2);
      assert.ok(status.orders.length >= 1 && status.balances.length >= 2, 'uncertain orders and balances are listed for reconciliation');

      // Normal work is refused while uncertain; nothing is guessed.
      const refused = await s2.tryCmd(owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.beef, quantity: '1', unit: 'kg' });
      assert.equal(refused.status, 503);
      assert.equal(code(refused), 'LOCATION_IN_RECOVERY');
      const resend = await s2.http('POST', `${loc}/dev/simpos/orders/${t1.order.id}/actions`, { ...owner, body: { action: 'set_table', table: '9' } });
      await s2.drain();
      assert.ok(resend.status === 200 || resend.status === 503);
      assert.deepEqual(await stockOf(s2, owner, r.locationId, r.ingredients.beef!), ['5.000', '0.150', '4.850'], 'POS deliveries change nothing during recovery');

      // A device still holding the old epoch is fenced: its command cannot land.
      const stale = await s2.tryCmd(owner, r.locationId, 'recovery.resume', { caseId: status.case.id, note: 'From an old screen' }, { authorityEpoch: 1 });
      assert.equal(stale.status, 409);
      assert.equal(code(stale), 'AUTHORITY_EPOCH_MISMATCH');
      assert.equal(stale.body.error.currentAuthorityEpoch, 2);
      // Service cannot resume while anything is unreconciled.
      const early = await s2.tryCmd(owner, r.locationId, 'recovery.resume', { caseId: status.case.id, note: 'Too early' });
      assert.equal(code(early), 'RECONCILIATION_INCOMPLETE');

      // --- Recorded reconciliation ---------------------------------------------------------
      for (const order of status.orders) {
        await s2.cmd(owner, r.locationId, 'recovery.decide', {
          caseId: status.case.id,
          subjectType: 'order',
          subjectId: order.id,
          decision: 'confirm_state',
          note: 'Checked against the POS and the pass',
        });
      }
      for (const b of status.balances) {
        if (b.ingredientId === r.ingredients.beef) {
          // The 2 kg delivery and one started burger happened after the backup: a physical count settles it.
          await s2.cmd(owner, r.locationId, 'recovery.decide', {
            caseId: status.case.id,
            subjectType: 'stock',
            subjectId: b.ingredientId,
            decision: 'set_counted',
            countedQuantity: '6.850',
            note: 'Counted in the walk-in',
          });
        } else {
          await s2.cmd(owner, r.locationId, 'recovery.decide', {
            caseId: status.case.id,
            subjectType: 'stock',
            subjectId: b.ingredientId,
            decision: 'accept_balance',
            note: 'Matches the shelf',
          });
        }
      }
      const twice = await s2.tryCmd(owner, r.locationId, 'recovery.decide', {
        caseId: status.case.id,
        subjectType: 'stock',
        subjectId: r.ingredients.beef,
        decision: 'accept_balance',
        note: 'Again',
      });
      assert.equal(code(twice), 'ALREADY_RECONCILED');

      const resumed = await s2.cmd(owner, r.locationId, 'recovery.resume', { caseId: status.case.id, note: 'All orders and balances reconciled' });
      assert.equal(resumed.result.authorityEpoch, 2);

      // --- Back in service under the new epoch --------------------------------------------
      assert.equal((await stockOf(s2, owner, r.locationId, r.ingredients.beef!))[0], '6.850');
      const after = await s2.cmd(owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.buns, quantity: '1', unit: 'each' });
      assert.equal(after.authority.epoch, 2);
      assert.ok(String(after.eventCursor).startsWith(`${r.locationId}:2:`), 'cursors carry the new epoch');
      // A client reconnecting with a cursor from the old epoch is told to reload.
      const old = await s2.sse(owner, r.locationId, lost.eventCursor);
      const reset = await old.waitFor((e) => e.event === 'reset.required', 3000);
      assert.equal(reset.data.reason, 'authority_changed');
      old.close();
      // A command sent with the old epoch is still refused after resuming.
      assert.equal(
        code(await s2.tryCmd(owner, r.locationId, 'inventory.receive', { ingredientId: r.ingredients.buns, quantity: '1', unit: 'each' }, { authorityEpoch: 1 })),
        'AUTHORITY_EPOCH_MISMATCH',
      );

      const done = await s2.get(owner, `${loc}/recovery`);
      assert.equal(done.case.status, 'resumed');
      const audit = await s2.get(owner, `${loc}/audit`);
      const actions = audit.events.map((e: any) => e.action);
      for (const needed of ['recovery.started', 'recovery.decision.recorded', 'recovery.resumed']) assert.ok(actions.includes(needed), `${needed} is in the audit log`);
      const moves = await s2.sql(`SELECT kind, signed_qty, reason FROM stock_movements WHERE ingredient_id = $1 AND kind = 'recovery_adjustment'`, [r.ingredients.beef]);
      assert.equal(moves.length, 1, 'the correction is one attributable journal entry');
      assert.equal(Number(moves[0].signed_qty), 1.85);
    } finally {
      if (restored) await restored.stop();
      // Stack `a` was stopped above; drop every database this drill created.
      for (const name of [restoredName, backupName, a.database, a.controlDatabase]) {
        try {
          dropDatabase(name);
        } catch {
          /* already gone */
        }
      }
    }
  });
});
