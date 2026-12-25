// Bug hunt reproductions over HTTP. Every test states the RIGHT behaviour, so a failure is a fault.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import { burgerRestaurant, createStack, type Stack, staffOnDevice } from '../test/helpers/stack.ts';

const code = (res: { body: any }) => res.body?.error?.code as string;
const L = (id: string) => `/api/v1/locations/${id}`;

describe('hunt', () => {
  let s: Stack;
  before(async () => {
    s = await createStack();
  });
  after(async () => {
    await s.close();
  });

  it('W1 guessing an existing account password through an invitation is slowed down like sign-in', async () => {
    const victim = await burgerRestaurant(s, 'Victim');
    const attacker = await burgerRestaurant(s, 'Attacker');
    const inv = await s.cmd(attacker.owner, attacker.locationId, 'access.invite', { displayName: 'V', email: victim.email, role: 'manager' });
    const seen: string[] = [];
    for (let i = 0; i < 25; i++) {
      const r = await s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: inv.result.shownOnce.code, password: `wrong-password-${i}`, pin: '4827' } });
      seen.push(`${r.status}:${code(r)}`);
    }
    const right = await s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: inv.result.shownOnce.code, password: victim.password, pin: '4827' } });
    assert.ok(seen.some((x) => x.startsWith('429')), `25 wrong guesses all answered ${[...new Set(seen)]}; then the right one: ${right.status}, token ${typeof right.body.token}`);
  });

  it('W2 a shared station device cannot change the PIN of whoever unlocked it', async () => {
    const r = await burgerRestaurant(s, 'Pin');
    const m = await staffOnDevice(s, r, { name: 'Mia Manager', role: 'manager', stationIds: null }, { label: 'Grill tablet', mode: 'station', stationIds: [r.stations.grill!] });
    const res = await s.tryCmd(m, r.locationId, 'access.setPin', { pin: '9173' });
    const unpair = await s.http('POST', '/api/v1/auth/device/unlock', { device: m.deviceToken, body: { membershipId: m.membershipId, pin: '9173' } });
    assert.equal(res.status, 403, `setPin answered ${res.status}; unlocking with the new PIN: ${unpair.status}`);
  });

  it('W3 one typo long after a block does not block again', async () => {
    const r = await burgerRestaurant(s, 'Throttle');
    const wrong = () => s.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: 'x'.repeat(12) } });
    for (let i = 0; i < 6; i++) await wrong();
    await s.sql(`UPDATE auth_throttle SET updated_at = now() - interval '1 day', blocked_until = now() - interval '23 hours'`);
    await wrong();
    const right = await s.http('POST', '/api/v1/auth/signin', { body: { email: r.email, password: r.password } });
    assert.equal(right.status, 200, code(right));
  });

  it('W4 starting the demo over does not tell the owner’s other screens that they were signed out', async () => {
    const r = await s.http('POST', '/api/v1/auth/signup', { body: { email: `d.${randomBytes(4).toString('hex')}@example.test`, password: 'correct-horse-battery', displayName: 'Dana' } });
    const owner = { token: r.body.token as string };
    const open = (b = {}) => s.http('POST', '/api/v1/demo-restaurant', { ...owner, body: { timezone: 'America/New_York', ...b } });
    const first = (await open()).body;
    const stream = await s.sse(owner, first.locationId);
    await stream.waitFor((e) => e.event === 'stream.open');
    await open({ startOver: true });
    const ev = await stream.waitFor((e) => e.event === 'session.revoked', 3000).catch(() => null);
    stream.close();
    assert.equal((await s.http('GET', '/api/v1/session', owner)).status, 200, 'the session itself is fine');
    assert.equal(ev, null, `the other screen was sent ${JSON.stringify(ev?.data)}`);
  });

  it('W5 disconnecting and connecting the POS again does not double the menu', async () => {
    const r = await burgerRestaurant(s, 'Reconnect');
    const before = (await s.get(r.owner, `${L(r.locationId)}/menu`)).items.length;
    await s.cmd(r.owner, r.locationId, 'pos.disconnect', { connectionId: r.connectionId, reason: 'Wrong account' });
    const c = await s.cmd(r.owner, r.locationId, 'pos.connect', { provider: 'simulated' });
    await s.cmd(r.owner, r.locationId, 'pos.mapLocation', { connectionId: c.result.connectionId, externalLocationId: c.result.locations[0].externalLocationId });
    await s.cmd(r.owner, r.locationId, 'pos.importMenu', { connectionId: c.result.connectionId });
    const menu = await s.get(r.owner, `${L(r.locationId)}/menu`);
    const setup = await s.get(r.owner, `${L(r.locationId)}/setup`);
    assert.equal(menu.items.length, before, `menu ${before} -> ${menu.items.length}; coverage ${JSON.stringify(setup.coverage)}`);
  });

  it('W6 removing a person from one restaurant does not sign them out of another', async () => {
    const a = await burgerRestaurant(s, 'A');
    const b = await burgerRestaurant(s, 'B');
    const inv = await s.cmd(a.owner, a.locationId, 'access.invite', { displayName: 'B owner', email: b.email, role: 'manager' });
    const red = await s.http('POST', '/api/v1/auth/invitations/redeem', { body: { code: inv.result.shownOnce.code, password: b.password, pin: '4827' } });
    assert.equal(red.status, 200);
    const team = await s.get(a.owner, `${L(a.locationId)}/team`);
    const m = JSON.stringify(team).match(/"membershipId":"[^"]+"/g);
    const [row] = await s.sql('SELECT m.id FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.email=$1 AND m.business_id=$2', [b.email, a.businessId]);
    void m;
    await s.cmd(a.owner, a.locationId, 'access.revokeMember', { membershipId: row.id, reason: 'Left' });
    assert.equal((await s.http('GET', `${L(b.locationId)}/board`, b.owner)).status, 200, 'the owner of B is still signed in to B');
  });

  it('W7 changing the PIN lets nobody else in: a device unlocked by a manager can unlock a manager device afterwards', async () => {
    // Follow-on of W2, kept to show the reach.
    const r = await burgerRestaurant(s, 'Reach');
    const m = await staffOnDevice(s, r, { name: 'Max Manager', role: 'manager', stationIds: null }, { label: 'Pass', mode: 'expediter' });
    await s.tryCmd(m, r.locationId, 'access.setPin', { pin: '9173' });
    const un = await s.http('POST', '/api/v1/auth/device/unpair', { device: m.deviceToken, body: { membershipId: m.membershipId, pin: '9173' } });
    assert.notEqual(un.status, 200, `unpair with the PIN set from the shared device: ${un.status}`);
  });
});
