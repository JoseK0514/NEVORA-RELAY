// Identity, sessions, device enrollment and scope resolution.
// Named local accounts; opaque server-side sessions; devices are enrolled separately and revocable.
// Effective scope = (staff grant at the location) ∩ (device ceiling), computed here for every request.
import { randomUUID } from 'node:crypto';
import type { Config } from '../config.ts';
import { direct, type Pool, retrying, type Tx, withTx } from '../db/pool.ts';
import { type DeviceMode, effectivePermissions, intersectStations, PERMISSIONS, type Permission, type Role, type Scope } from '../domain/permissions.ts';
import { isTimeZone } from '../domain/timezone.ts';
import { conflict, forbidden, locked, notFound, pinRequired, tooMany, unauthorized, unprocessable } from '../errors.ts';
import { hashSecret, hashToken, newRecoveryCode, newToken, normalizeCode, verifySecret } from './crypto.ts';
import { runLocationTx } from './location-tx.ts';
import type { Language, Mail, Mailer } from './mail.ts';

export interface AuthDeps {
  pool: Pool;
  config: Config;
  onCommitted?: ((locationId: string, businessId: string, epoch: number, sequence: number) => Promise<void>) | null;
  /** Null where mail cannot be sent: everything that needs it is then refused, and clients leave it out. */
  mail?: Mailer | null;
  /** Told when a message could not be handed over. Never gets the address or the code. */
  onMailFailed?: ((kind: Mail['kind'], error: Error) => void) | null;
}

/** Chosen by the person when signing in on a device of their own. */
export interface SignInOn {
  remember?: boolean;
  deviceLabel?: string;
}

export interface DeviceInfo {
  id: string;
  businessId: string;
  locationId: string;
  label: string;
  mode: DeviceMode;
  stationIds: string[];
}

export interface SessionInfo {
  sessionId: string;
  userId: string;
  userName: string;
  email: string;
  kind: 'password' | 'pin';
  device: DeviceInfo | null;
  expiresAt: string;
  /** This device is remembered until then. */
  trustedUntil: string | null;
  emailConfirmed: boolean;
  hasPassword: boolean;
  /** Left alone: tickets can still be read here, and acting takes a PIN. */
  pinRequired: boolean;
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const PIN = /^\d{4,8}$/;
const CUTOFF = /^([01]\d|2[0-3]):[0-5]\d$/;

export function cleanEmail(email: string): string {
  const e = email.trim().toLowerCase();
  if (!EMAIL.test(e)) throw unprocessable('INVALID_EMAIL', 'Enter a valid email address.');
  return e;
}

export function checkPassword(pw: string): void {
  if (pw.length < 10) throw unprocessable('WEAK_PASSWORD', 'Use a password of at least 10 characters.');
  if (pw.length > 200) throw unprocessable('WEAK_PASSWORD', 'That password is too long.');
}

function checkPin(pin: string): void {
  if (!PIN.test(pin)) throw unprocessable('INVALID_PIN', 'A PIN is 4 to 8 digits.');
  if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) {
    throw unprocessable('INVALID_PIN', 'Choose a PIN that is harder to guess.');
  }
}

// ---- Rate limiting (persisted so a restart does not reset it) ----

/** How long failures are remembered: after this long without one, the next failure counts as the first. */
const THROTTLE_MEMORY = `interval '15 minutes'`;

export async function throttleCheck(db: Tx, key: string): Promise<void> {
  const r = await db.maybeOne('SELECT extract(epoch FROM (blocked_until - now()))::int AS wait FROM auth_throttle WHERE key = $1 AND blocked_until > now()', [key]);
  if (r) throw tooMany(Math.max(1, r.wait));
}

export async function throttleFail(db: Tx, key: string): Promise<void> {
  // The wait is worked out from the same count that is stored, so forgotten failures cannot block anyone.
  await db.query(
    `INSERT INTO auth_throttle AS t (key, failures) VALUES ($1, 1)
     ON CONFLICT (key) DO UPDATE SET (failures, blocked_until, updated_at) = (
       SELECT n, CASE WHEN n >= 5 THEN now() + make_interval(secs => least(900, 30 * power(2, least(n, 20) - 5))::int) END, now()
       FROM (SELECT CASE WHEN t.updated_at < now() - ${THROTTLE_MEMORY} THEN 1 ELSE t.failures + 1 END AS n) f)`,
    [key],
  );
}

/** Forgotten counts are of no use, and some have an address in their name. */
export async function throttleTidy(db: Tx): Promise<void> {
  await db.query(`DELETE FROM auth_throttle WHERE updated_at < now() - interval '1 day' AND (blocked_until IS NULL OR blocked_until < now())`);
}

export async function throttleClear(db: Tx, key: string): Promise<void> {
  await db.query('DELETE FROM auth_throttle WHERE key = $1', [key]);
}

/** Every way of proving an account's password counts against the same limit. */
export const passwordKey = (email: string) => `signin:${email}`;

export const codeHash = (code: string) => hashToken(normalizeCode(code));

export const accountDeleted = () => unauthorized('ACCOUNT_DELETED', 'This account was deleted.');

/** Hands a message over without waiting for it: how long that takes must not show in the answer. */
export function post(deps: AuthDeps, mail: Mail): void {
  deps.mail?.send(mail).catch((error: Error) => deps.onMailFailed?.(mail.kind, error));
}

// ---- Sessions ----

export async function createSession(
  db: Tx,
  config: Config,
  userId: string,
  kind: 'password' | 'pin',
  deviceId: string | null,
  on: SignInOn = {},
): Promise<{ token: string; sessionId: string; expiresAt: string }> {
  const token = newToken(kind === 'pin' ? 'rls' : 'rlp');
  const trusted = kind === 'password' && on.remember === true;
  const label =
    kind === 'password'
      ? (on.deviceLabel ?? '')
          .replace(/\p{Cc}/gu, ' ')
          .trim()
          .slice(0, 60)
      : '';
  const r = await db.one<{ id: string; expires_at: string }>(
    `INSERT INTO sessions (token_hash, user_id, device_id, kind, expires_at, trusted, device_label) VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5), $6, $7) RETURNING id, expires_at`,
    [hashToken(token), userId, deviceId, kind, trusted ? config.trustedDeviceDays * 24 : config.sessionTtlHours, trusted, label || null],
  );
  return { token, sessionId: r.id, expiresAt: r.expires_at };
}

export async function signUp(
  deps: AuthDeps,
  input: { email: string; password: string; displayName: string } & SignInOn,
): Promise<{ token: string; expiresAt: string; recoveryCode: string }> {
  const email = cleanEmail(input.email);
  checkPassword(input.password);
  const name = input.displayName.trim();
  if (!name) throw unprocessable('INVALID_NAME', 'Enter your name.');
  const db = direct(deps.pool);
  await throttleCheck(direct(deps.pool), `signup:${email}`);
  const exists = await db.maybeOne('SELECT 1 FROM users WHERE email = $1', [email]);
  if (exists) {
    await throttleFail(direct(deps.pool), `signup:${email}`);
    throw conflict('EMAIL_IN_USE', 'An account with this email already exists. Sign in instead.');
  }
  const hash = await hashSecret(input.password);
  const recoveryCode = newRecoveryCode();
  const u = await db.maybeOne<{ id: string }>(
    `INSERT INTO users (identity_subject, email, display_name, password_hash, recovery_code_hash, recovery_code_created_at) VALUES ($1, $1, $2, $3, $4, now())
     ON CONFLICT DO NOTHING RETURNING id`,
    [email, name, hash, codeHash(recoveryCode)],
  );
  // Two taps at once: the other one made it.
  if (!u) throw conflict('EMAIL_IN_USE', 'An account with this email already exists. Sign in instead.');
  const s = await createSession(db, deps.config, u.id, 'password', null, input);
  return { token: s.token, expiresAt: s.expiresAt, recoveryCode };
}

export async function signIn(deps: AuthDeps, input: { email: string; password: string } & SignInOn): Promise<{ token: string; expiresAt: string }> {
  const email = input.email.trim().toLowerCase();
  const key = passwordKey(email);
  await throttleCheck(direct(deps.pool), key);
  const db = direct(deps.pool);
  const u = await db.maybeOne(`SELECT id, password_hash, status FROM users WHERE email = $1 AND identity_issuer = 'local'`, [email]);
  const ok = await verifySecret(input.password, u?.password_hash ?? null);
  if (!u || !ok || u.status !== 'active') {
    await throttleFail(direct(deps.pool), key);
    // One message for unknown account and wrong password.
    throw unauthorized('INVALID_CREDENTIALS', 'That email and password do not match an account.');
  }
  await throttleClear(direct(deps.pool), key);
  const s = await withTx(deps.pool, { businessId: null }, async (tx) => {
    // The password may have been replaced while this one was being checked. Holding on to the row until
    // the sign-in is stored lets whoever replaces it end this sign-in too.
    const still = await tx.maybeOne(`SELECT 1 FROM users WHERE id = $1 AND password_hash = $2 AND status = 'active' FOR SHARE`, [u.id, u.password_hash]);
    return still ? createSession(tx, deps.config, u.id, 'password', null, input) : null;
  });
  if (!s) throw unauthorized('INVALID_CREDENTIALS', 'That email and password do not match an account.');
  return { token: s.token, expiresAt: s.expiresAt };
}

export async function signOut(deps: AuthDeps, sessionId: string): Promise<void> {
  await direct(deps.pool).query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'signed_out' WHERE id = $1 AND revoked_at IS NULL`, [sessionId]);
}

/** Lock a shared device: the staff session ends; the device stays paired for the next person. */
export async function lockSession(deps: AuthDeps, session: SessionInfo): Promise<void> {
  await direct(deps.pool).query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'locked' WHERE id = $1 AND revoked_at IS NULL`, [session.sessionId]);
}

async function loadDevice(db: Tx, by: { credentialHash?: string; deviceId?: string }): Promise<(DeviceInfo & { status: string }) | null> {
  const d = await db.maybeOne('SELECT * FROM auth_device($1, $2)', [by.credentialHash ?? null, by.deviceId ?? null]);
  if (!d) return null;
  return { id: d.id, businessId: d.business_id, locationId: d.location_id, label: d.label, mode: d.mode, stationIds: d.station_ids ?? [], status: d.status };
}

/** Screens on the kitchen wall keep showing their tickets when left alone; a manager's device locks. */
const staysReadable = (mode: DeviceMode) => mode !== 'manager';

/**
 * `watching` marks a request that only reads what the kitchen screens show. A station or pass
 * device that was left alone, or whose sign-in ran out, still answers those; anything else asks
 * for a PIN. The session is not ended for that, so the tickets stay on the screen meanwhile.
 */
export async function resolveSession(deps: AuthDeps, token: string | null, opts: { watching?: boolean } = {}): Promise<SessionInfo> {
  if (!token) throw unauthorized('AUTH_REQUIRED', 'Sign in to continue.');
  const db = direct(deps.pool);
  const s = await db.maybeOne(
    `SELECT s.id, s.user_id, s.device_id, s.kind, s.expires_at, s.locked_at, s.revoked_at, s.revoked_reason, s.expires_at < now() AS expired,
            s.last_active_at < now() - make_interval(mins => $2) AS idle, s.last_active_at < now() - interval '20 seconds' AS stale,
            s.trusted, u.display_name, u.email, u.status AS user_status, u.email_confirmed_at IS NOT NULL AS email_confirmed, u.password_hash IS NOT NULL AS has_password
     FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1`,
    [hashToken(token), deps.config.idleLockMinutes],
  );
  if (!s) throw unauthorized('SESSION_INVALID', 'Sign in again.');
  if (s.revoked_at) {
    if (s.revoked_reason === 'locked') throw locked();
    // Whoever asked for that and never got the answer finds out here.
    if (s.revoked_reason === 'account_deleted' && !s.device_id) throw accountDeleted();
    throw unauthorized('SESSION_REVOKED', 'Your access changed. Sign in again.');
  }
  if ((s.expired && s.kind !== 'pin') || s.user_status !== 'active') throw unauthorized('SESSION_EXPIRED', 'Your session ended. Sign in again.');
  let device: DeviceInfo | null = null;
  if (s.device_id) {
    const d = await loadDevice(db, { deviceId: s.device_id });
    if (d?.status !== 'active') throw unauthorized('DEVICE_REVOKED', 'This device is no longer paired with the restaurant.');
    device = d;
  }
  const info = (pinRequired: boolean): SessionInfo => ({
    sessionId: s.id,
    userId: s.user_id,
    userName: s.display_name,
    email: s.email,
    kind: s.kind,
    device,
    expiresAt: s.expires_at,
    trustedUntil: s.trusted ? s.expires_at : null,
    emailConfirmed: s.email_confirmed,
    hasPassword: s.has_password,
    pinRequired,
  });
  const leftAlone = s.kind === 'pin' && (s.idle || s.expired);
  if (leftAlone && !s.locked_at && device && staysReadable(device.mode)) {
    if (!opts.watching) throw pinRequired();
    // Reading does not count as somebody being there: only a PIN ends this.
    return info(true);
  }
  if (s.kind === 'pin' && (s.locked_at || leftAlone)) {
    // Any other shared device locks itself; the next action needs a fresh unlock.
    await db.query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'locked' WHERE id = $1 AND revoked_at IS NULL`, [s.id]);
    throw locked();
  }
  if (s.stale) await db.query('UPDATE sessions SET last_active_at = now() WHERE id = $1', [s.id]);
  return info(false);
}

/**
 * Cheap liveness check used by long-lived streams. `closed` means the person is still signed in but
 * has nothing at this place any more: they were removed from it, or a demo restaurant was replaced.
 * `idle` means a kitchen screen was left alone: its tickets keep coming, and acting takes a PIN.
 */
export async function sessionStillValid(deps: AuthDeps, sessionId: string, membershipId: string, locationId: string): Promise<'ok' | 'idle' | 'revoked' | 'locked' | 'closed'> {
  const r = await direct(deps.pool).maybeOne(
    `SELECT s.revoked_at, s.revoked_reason, s.expires_at < now() AS expired, s.kind, s.last_active_at < now() - make_interval(mins => $2) AS idle,
            (SELECT d.status FROM auth_device(NULL, s.device_id) d) AS device_status, (SELECT d.mode FROM auth_device(NULL, s.device_id) d) AS device_mode, s.device_id, s.user_id
     FROM sessions s WHERE s.id = $1`,
    [sessionId, deps.config.idleLockMinutes],
  );
  if (!r) return 'revoked';
  if (r.revoked_at) return r.revoked_reason === 'locked' ? 'locked' : 'revoked';
  const readable = r.kind === 'pin' && r.device_mode && staysReadable(r.device_mode);
  if ((r.expired && !readable) || (r.device_id && r.device_status !== 'active')) return 'revoked';
  const m = await direct(deps.pool).maybeOne('SELECT status, auth_has_location(membership_id, $3) AS here FROM auth_memberships($1) WHERE membership_id = $2', [
    r.user_id,
    membershipId,
    locationId,
  ]);
  // A shared device belongs to one place, so there the session ends with it.
  if (m?.status !== 'active' || !m.here) return r.device_id ? 'revoked' : 'closed';
  return readable && (r.idle || r.expired) ? 'idle' : 'ok';
}

export async function resolveScope(deps: AuthDeps, session: SessionInfo, locationId: string, requestId: string): Promise<Scope> {
  const db = direct(deps.pool);
  const loc = await db.maybeOne('SELECT business_id, status FROM auth_location($1)', [locationId]);
  // Scoped denial: a location in another business is indistinguishable from one that does not exist.
  if (!loc) throw notFound('Location');
  const m = await db.maybeOne('SELECT membership_id, role, status FROM auth_memberships($1) WHERE business_id = $2', [session.userId, loc.business_id]);
  if (m?.status !== 'active') throw notFound('Location');
  if (session.device && session.device.locationId !== locationId) throw notFound('Location');
  const role = m.role as Role;
  const grant = await withTx(
    deps.pool,
    { businessId: loc.business_id, locationId },
    (tx) =>
      tx.maybeOne(
        `SELECT permissions, station_ids FROM location_grants
         WHERE membership_id = $1 AND location_id = $2 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
        [m.membership_id, locationId],
      ),
    { readOnly: true },
  );
  if (!grant && role !== 'owner') throw notFound('Location');
  if (!session.device && (role === 'kitchen' || role === 'expediter')) {
    throw forbidden('DEVICE_REQUIRED', 'Kitchen staff sign in on a device paired with the restaurant.');
  }
  const granted: Permission[] = role === 'owner' ? [...PERMISSIONS] : (grant.permissions as Permission[]);
  const permissions = effectivePermissions(granted, role, session.device);
  const grantStations: string[] | null = role === 'owner' ? null : (grant.station_ids ?? null);
  const deviceStations = session.device && session.device.mode === 'station' ? session.device.stationIds : null;
  return {
    requestId,
    sessionId: session.sessionId,
    userId: session.userId,
    userName: session.userName,
    businessId: loc.business_id,
    locationId,
    membershipId: m.membership_id,
    role,
    deviceId: session.device?.id ?? null,
    pinRequired: session.pinRequired,
    permissions,
    stationIds: intersectStations(grantStations, deviceStations),
  };
}

// ---- Business creation (the first step of a fresh restaurant) ----

export async function createBusiness(
  deps: AuthDeps,
  session: SessionInfo,
  input: { businessName: string; locationName: string; timezone: string; serviceDayCutoff?: string },
): Promise<{ businessId: string; locationId: string }> {
  const { businessId, locationId } = await insertRestaurant(deps, session, input);
  return { businessId, locationId };
}

/** A demo restaurant starts hidden (suspended) and is made active once it is complete; see demo.ts. */
export async function insertRestaurant(
  deps: AuthDeps,
  session: SessionInfo,
  input: { businessName: string; locationName: string; timezone: string; serviceDayCutoff?: string },
  opts: { demo?: boolean } = {},
): Promise<{ businessId: string; locationId: string; membershipId: string }> {
  if (session.device) throw forbidden('PERMISSION_DENIED', 'Create a restaurant from your own sign-in, not a shared device.');
  const businessName = input.businessName.trim();
  const locationName = input.locationName.trim();
  if (!businessName || !locationName) throw unprocessable('INVALID_NAME', 'Enter a restaurant name and a location name.');
  if (!isTimeZone(input.timezone)) throw unprocessable('INVALID_TIMEZONE', `“${input.timezone}” is not a recognized time zone.`);
  const cutoff = input.serviceDayCutoff ?? '04:00';
  if (!CUTOFF.test(cutoff)) throw unprocessable('INVALID_CUTOFF', 'Service day cutoff is a time such as 04:00.');
  const businessId = randomUUID();
  const { locationId, membershipId } = await withTx(deps.pool, { businessId }, async (tx) => {
    // An account that is being deleted at this moment gets no new restaurant: nobody could open it.
    if (!(await tx.maybeOne(`SELECT 1 FROM users WHERE id = $1 AND status = 'active' FOR KEY SHARE`, [session.userId]))) throw accountDeleted();
    await tx.query('INSERT INTO businesses (id, display_name, synthetic, demo_for, status) VALUES ($1, $2, true, $3, $4)', [
      businessId,
      businessName,
      opts.demo ? session.userId : null,
      opts.demo ? 'suspended' : 'active',
    ]);
    const loc = await tx.one<{ id: string }>('INSERT INTO locations (business_id, name, timezone, service_day_cutoff) VALUES ($1, $2, $3, $4) RETURNING id', [
      businessId,
      locationName,
      input.timezone,
      cutoff,
    ]);
    await tx.query('INSERT INTO location_runtime (business_id, location_id, writer_id) VALUES ($1, $2, $3)', [businessId, loc.id, deps.config.writerId]);
    const m = await tx.one<{ id: string }>(`INSERT INTO memberships (business_id, user_id, role) VALUES ($1, $2, 'owner') RETURNING id`, [businessId, session.userId]);
    await tx.query('INSERT INTO location_grants (business_id, membership_id, location_id, permissions, created_by) VALUES ($1, $2, $3, $4, $5)', [
      businessId,
      m.id,
      loc.id,
      [...PERMISSIONS],
      session.userId,
    ]);
    await tx.query(
      `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_label, action, object_type, object_id, detail) VALUES ($1::uuid, $2, $3, $4, 'business.created', 'business', $1::text, $5)`,
      [businessId, loc.id, session.userId, session.userName, JSON.stringify({ businessName, locationName, timezone: input.timezone, serviceDayCutoff: cutoff })],
    );
    return { locationId: loc.id, membershipId: m.id };
  });
  if (deps.onCommitted) await deps.onCommitted(locationId, businessId, 1, 0);
  return { businessId, locationId, membershipId };
}

/**
 * Another location of the same restaurant. It starts empty, with its own stations, menu, stock,
 * tickets, devices and team; only the owner, who sees every location, has access until they
 * invite someone there.
 */
export async function createLocation(
  deps: AuthDeps,
  session: SessionInfo,
  businessId: string,
  input: { locationName: string; timezone: string; serviceDayCutoff?: string },
): Promise<{ businessId: string; locationId: string }> {
  const m = await direct(deps.pool).maybeOne('SELECT membership_id, role, status FROM auth_memberships($1) WHERE business_id = $2', [session.userId, businessId]);
  if (m?.status !== 'active') throw notFound('Restaurant');
  if (session.device || m.role !== 'owner') throw forbidden('PERMISSION_DENIED', 'Only the owner can add a location, from their own sign-in.');
  const name = input.locationName.trim();
  if (!name) throw unprocessable('INVALID_NAME', 'Enter a name for the location.');
  if (!isTimeZone(input.timezone)) throw unprocessable('INVALID_TIMEZONE', `“${input.timezone}” is not a recognized time zone.`);
  const cutoff = input.serviceDayCutoff ?? '04:00';
  if (!CUTOFF.test(cutoff)) throw unprocessable('INVALID_CUTOFF', 'Service day cutoff is a time such as 04:00.');
  const locationId = await withTx(deps.pool, { businessId }, async (tx) => {
    // Two taps at once make one location: the second waits here and then finds the name taken.
    const owner = await tx.maybeOne(`SELECT id FROM memberships WHERE id = $1 AND status = 'active' AND role = 'owner' FOR UPDATE`, [m.membership_id]);
    if (!owner) throw notFound('Restaurant');
    const b = await tx.one<{ demo: boolean }>('SELECT demo_for IS NOT NULL AS demo FROM businesses WHERE id = $1', [businessId]);
    if (b.demo) throw conflict('DEMO_HAS_ONE_LOCATION', 'The demo restaurant has one location. Add locations in your own restaurant.');
    const dup = await tx.maybeOne(`SELECT 1 FROM locations WHERE status = 'active' AND lower(name) = lower($1)`, [name]);
    if (dup) throw conflict('LOCATION_EXISTS', `A location named “${name}” already exists.`);
    const loc = await tx.one<{ id: string }>('INSERT INTO locations (business_id, name, timezone, service_day_cutoff) VALUES ($1, $2, $3, $4) RETURNING id', [
      businessId,
      name,
      input.timezone,
      cutoff,
    ]);
    await tx.query('INSERT INTO location_runtime (business_id, location_id, writer_id) VALUES ($1, $2, $3)', [businessId, loc.id, deps.config.writerId]);
    await tx.query('INSERT INTO location_grants (business_id, membership_id, location_id, permissions, created_by) VALUES ($1, $2, $3, $4, $5)', [
      businessId,
      m.membership_id,
      loc.id,
      [...PERMISSIONS],
      session.userId,
    ]);
    await tx.query(
      `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_label, action, object_type, object_id, detail) VALUES ($1, $2::uuid, $3, $4, 'location.created', 'location', $2::text, $5)`,
      [businessId, loc.id, session.userId, session.userName, JSON.stringify({ locationName: name, timezone: input.timezone, serviceDayCutoff: cutoff })],
    );
    return loc.id;
  });
  if (deps.onCommitted) await deps.onCommitted(locationId, businessId, 1, 0);
  return { businessId, locationId };
}

// ---- Passwords ----

/**
 * Whoever calls this holds the person's row with NO KEY UPDATE and not with UPDATE: that one would also
 * stop an owner from storing a password code for them, while this waits for the codes the owner holds.
 *
 * A new password ends every other password sign-in of that account, and every code that could replace
 * it, the recovery code too: somebody who knew the old password may have made it. Whoever may have a
 * recovery code is given the next one here, to be shown with the answer. Unlocked kitchen screens are
 * left alone.
 */
export async function storePassword(tx: Tx, userId: string, passwordHash: string, keepSession: string | null): Promise<{ recoveryCode: string | null }> {
  const { may } = await tx.one<{ may: boolean }>('SELECT auth_may_have_recovery_code($1) AS may', [userId]);
  const recoveryCode = may ? newRecoveryCode() : null;
  await tx.query(
    `UPDATE users SET password_hash = $2, recovery_code_hash = $3, recovery_code_created_at = CASE WHEN $3::text IS NULL THEN NULL ELSE now() END, recovery_code_saved_at = NULL WHERE id = $1`,
    [userId, passwordHash, recoveryCode && codeHash(recoveryCode)],
  );
  await tx.query('SELECT auth_end_password_resets($1)', [userId]);
  await tx.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = 'password_changed' WHERE user_id = $1 AND kind = 'password' AND revoked_at IS NULL AND id IS DISTINCT FROM $2::uuid`,
    [userId, keepSession],
  );
  return { recoveryCode };
}

export const passwordChanged = () => conflict('PASSWORD_CHANGED', 'Your password was changed a moment ago. Try again with the new one.');

export async function changePassword(
  deps: AuthDeps,
  session: SessionInfo,
  input: { currentPassword: string; newPassword: string },
  language: Language = 'en',
): Promise<{ changed: true; recoveryCode: string | null }> {
  if (session.device || session.kind !== 'password') throw forbidden('PERMISSION_DENIED', 'Change your password from your own sign-in, not a shared device.');
  checkPassword(input.newPassword);
  const db = direct(deps.pool);
  const key = passwordKey(session.email);
  await throttleCheck(db, key);
  const u = await db.one('SELECT password_hash FROM users WHERE id = $1', [session.userId]);
  if (u.password_hash === null) throw conflict('NO_PASSWORD', 'This account has no password yet. Create one first.');
  if (!(await verifySecret(input.currentPassword, u.password_hash))) {
    await throttleFail(db, key);
    throw unprocessable('WRONG_PASSWORD', 'Your current password is not right.');
  }
  await throttleClear(db, key);
  if (input.newPassword === input.currentPassword) throw unprocessable('SAME_PASSWORD', 'Choose a password different from the current one.');
  const passwordHash = await hashSecret(input.newPassword);
  const done = await withTx(deps.pool, { businessId: null }, async (tx) => {
    // The password must still be the one just checked: it may have been replaced meanwhile.
    if (!(await tx.maybeOne('SELECT 1 FROM users WHERE id = $1 AND password_hash = $2 FOR NO KEY UPDATE', [session.userId, u.password_hash]))) throw passwordChanged();
    const { recoveryCode } = await storePassword(tx, session.userId, passwordHash, session.sessionId);
    if (recoveryCode) await auditForOwner(tx, session.userId, session.userName, 'access.recovery_code.created');
    return { changed: true as const, recoveryCode };
  });
  if (session.emailConfirmed) post(deps, { to: session.email, kind: 'password_changed', language });
  return done;
}

/** Uses a code the owner handed over (`access.createPasswordReset`) to choose a new password. */
export async function resetPassword(deps: AuthDeps, input: { code: string; password: string } & SignInOn, clientKey: string): Promise<{ token: string; expiresAt: string }> {
  const db = direct(deps.pool);
  const throttle = `redeem:${clientKey}`;
  await throttleCheck(db, throttle);
  const ref = await db.maybeOne('SELECT id, business_id, location_id FROM auth_password_reset($1)', [hashToken(normalizeCode(input.code))]);
  if (!ref) {
    await throttleFail(db, throttle);
    throw notFound('Code');
  }
  checkPassword(input.password);
  const passwordHash = await hashSecret(input.password);
  const s = await retrying(() =>
    withTx(deps.pool, { businessId: ref.business_id, locationId: ref.location_id }, async (tx) => {
      // The person first and then the code, in the order in which a new password takes them.
      await tx.query('SELECT 1 FROM users WHERE id = (SELECT user_id FROM password_resets WHERE id = $1) FOR NO KEY UPDATE', [ref.id]);
      const r = await tx.one(
        `SELECT r.*, r.expires_at < now() AS expired, m.status AS member_status, u.email, u.display_name FROM password_resets r JOIN memberships m ON m.id = r.membership_id JOIN users u ON u.id = r.user_id
       WHERE r.id = $1 FOR UPDATE OF r`,
        [ref.id],
      );
      if (r.redeemed_at) throw conflict('CODE_USED', 'This code was already used. Ask the owner for a new one.');
      if (r.revoked_at || r.expired || r.member_status !== 'active' || !(await makerStillMay(tx, r.created_by, r.location_id, 'business.manage')))
        throw conflict('CODE_EXPIRED', 'This code no longer works. Ask the owner for a new one.');
      // Checked again: they may have joined another restaurant since the code was made.
      if ((await tx.one('SELECT auth_account_elsewhere($1, $2) AS elsewhere', [r.user_id, r.business_id])).elsewhere)
        throw conflict('ACCOUNT_NOT_YOURS', 'This account is not used only here, so this code cannot change its password.');
      await tx.query('UPDATE password_resets SET redeemed_at = now() WHERE id = $1', [r.id]);
      await storePassword(tx, r.user_id, passwordHash, null);
      await throttleClear(tx, passwordKey(r.email));
      await tx.query(
        `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_label, action, object_type, object_id, detail) VALUES ($1,$2,$3,$4,'access.password_reset.used','membership',$5,'{}')`,
        [r.business_id, r.location_id, r.user_id, r.display_name, r.membership_id],
      );
      return createSession(tx, deps.config, r.user_id, 'password', null, input);
    }),
  );
  await throttleClear(db, throttle);
  return { token: s.token, expiresAt: s.expiresAt };
}

// ---- The owner's recovery code ----

/** Written in every restaurant this person owns, so that whoever reads its audit log sees it. */
export async function auditForOwner(tx: Tx, userId: string, userName: string, action: string): Promise<void> {
  const owned = (await tx.query(`SELECT business_id FROM auth_memberships($1) WHERE status = 'active' AND role = 'owner'`, [userId])).rows;
  for (const { business_id } of owned) {
    await tx.query(`SELECT set_config('relay.business_id', $1, true), set_config('relay.location_id', '', true)`, [business_id]);
    await tx.query(
      `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_label, action, object_type, object_id, detail)
       SELECT l.business_id, l.id, $2::uuid, $3, $4, 'user', $2::text, '{}' FROM locations l WHERE l.business_id = $1 AND l.status = 'active'`,
      [business_id, userId, userName, action],
    );
  }
}

const ownersOnly = () => forbidden('OWNERS_ONLY', 'Recovery codes are for owners. If you forget your password, ask the owner for a password code.');

/** Its owner says that this code is written down. Until then Relay goes on reminding them. */
export async function confirmRecoveryCode(deps: AuthDeps, session: SessionInfo, input: { code: string }): Promise<{ saved: boolean; createdAt: string | null }> {
  if (session.device || session.kind !== 'password') throw forbidden('PERMISSION_DENIED', 'Do this from your own sign-in, not a shared device.');
  const r = await direct(deps.pool).maybeOne(
    'UPDATE users SET recovery_code_saved_at = now() WHERE id = $1 AND recovery_code_hash = $2 RETURNING recovery_code_created_at AS "createdAt"',
    [session.userId, codeHash(input.code)],
  );
  return { saved: r !== null, createdAt: r?.createdAt ?? null };
}

/**
 * An owner who forgot the password chooses a new one with their email and recovery code. The code
 * works once; the answer carries the next one. Its tries are counted apart from those at sign-in:
 * whoever forgot a password has usually used those up. They are counted per address and not per
 * email, or anybody who knows the email could shut its owner out; the code is far too long to guess.
 * Success does not clear the count, because everybody can make codes of their own that work.
 */
export async function recoverAccount(
  deps: AuthDeps,
  input: { email: string; code: string; password: string } & SignInOn,
  clientKey: string,
): Promise<{ token: string; expiresAt: string; recoveryCode: string }> {
  const db = direct(deps.pool);
  const email = input.email.trim().toLowerCase();
  const throttle = `redeem:${clientKey}`;
  await throttleCheck(db, throttle);
  const given = codeHash(input.code);
  const refuse = async (): Promise<never> => {
    await throttleFail(db, throttle);
    // One message for an unknown account, a wrong code and a used one.
    throw unprocessable('INVALID_RECOVERY_CODE', 'That email and recovery code do not match.');
  };
  const known = await db.maybeOne(
    `SELECT auth_may_have_recovery_code(id) AS may FROM users WHERE email = $1 AND identity_issuer = 'local' AND status = 'active' AND recovery_code_hash = $2`,
    [email, given],
  );
  if (!known) return refuse();
  // Somebody who joined a restaurant as a manager after making the account still has its code.
  if (!known.may) throw ownersOnly();
  checkPassword(input.password);
  const passwordHash = await hashSecret(input.password);
  const s = await withTx(deps.pool, { businessId: null }, async (tx) => {
    // Of two uses at once, the second waits here and then finds the code replaced.
    const u = await tx.maybeOne<{ id: string; display_name: string }>(
      `SELECT id, display_name FROM users WHERE email = $1 AND identity_issuer = 'local' AND status = 'active' AND recovery_code_hash = $2 FOR NO KEY UPDATE`,
      [email, given],
    );
    if (!u) return null;
    const { recoveryCode } = await storePassword(tx, u.id, passwordHash, null);
    if (!recoveryCode) throw ownersOnly();
    await auditForOwner(tx, u.id, u.display_name, 'access.recovery_code.used');
    await throttleClear(tx, passwordKey(email));
    return { ...(await createSession(tx, deps.config, u.id, 'password', null, input)), recoveryCode };
  });
  if (!s) return refuse();
  return { token: s.token, expiresAt: s.expiresAt, recoveryCode: s.recoveryCode };
}

// ---- Invitations (local redemption; nothing is sent) ----

/**
 * Tells open screens that access here changed: a code was used, or the place was closed. That has
 * already happened, so a failure here must not undo or fail it: a screen that misses the news finds
 * out on its next load, or when its stream is next checked.
 */
export async function announceAccess(deps: AuthDeps, businessId: string, locationId: string, payload: Record<string, unknown>): Promise<void> {
  try {
    const actor = { userId: null, deviceId: null, label: 'Relay', requestId: null };
    await runLocationTx(deps, { businessId, locationId, actor, allowInRecovery: true }, async (ctx) => {
      ctx.emit({ type: 'access.changed', audience: 'management', payload });
    });
  } catch {
    // See above.
  }
}

export async function redeemInvitation(
  deps: AuthDeps,
  input: { code: string; password: string; pin?: string; newPassword?: boolean } & SignInOn,
  clientKey: string,
): Promise<{ token: string | null; expiresAt: string | null; requiresDevice: boolean; role: Role; displayName: string }> {
  const throttle = `redeem:${clientKey}`;
  await throttleCheck(direct(deps.pool), throttle);
  const codeHash = hashToken(normalizeCode(input.code));
  const ref = await direct(deps.pool).maybeOne('SELECT id, business_id, location_id FROM auth_invitation($1)', [codeHash]);
  if (!ref) {
    await throttleFail(direct(deps.pool), throttle);
    throw notFound('Invitation');
  }
  checkPassword(input.password);
  if (input.pin !== undefined) checkPin(input.pin);
  const passwordHash = await hashSecret(input.password);
  const pinHash = input.pin !== undefined ? await hashSecret(input.pin) : null;
  const out = await retrying(() =>
    withTx(deps.pool, { businessId: ref.business_id, locationId: ref.location_id }, async (tx) => {
      const inv = await tx.one('SELECT * FROM invitations WHERE id = $1 FOR UPDATE', [ref.id]);
      if (inv.redeemed_at) throw conflict('INVITATION_USED', 'This invitation was already used.');
      if (inv.revoked_at) throw conflict('INVITATION_REVOKED', 'This invitation was withdrawn. Ask for a new one.');
      if (new Date(inv.expires_at).getTime() < Date.now()) throw conflict('INVITATION_EXPIRED', 'This invitation expired. Ask for a new one.');
      if (!(await makerStillMay(tx, inv.created_by, inv.location_id, 'team.manage'))) throw conflict('INVITATION_REVOKED', 'This invitation was withdrawn. Ask for a new one.');
      const role = inv.role as Role;
      if ((role === 'kitchen' || role === 'expediter') && !pinHash) throw unprocessable('PIN_REQUIRED', 'Choose a PIN to unlock kitchen devices.');
      // Kept until the sign-in below is stored, so that a password changed meanwhile ends that sign-in too.
      let user = await tx.maybeOne('SELECT id, password_hash FROM users WHERE email = $1 FOR NO KEY UPDATE', [inv.email]);
      if (user) {
        // An existing account joins with its own password. A guess here is a guess at that account, so
        // it counts together with the guesses at sign-in.
        const key = passwordKey(inv.email);
        if (input.newPassword) {
          // Only for someone this restaurant knows: an invitation from a stranger never touches an account.
          if (!(await tx.maybeOne('SELECT 1 FROM memberships WHERE user_id = $1', [user.id])))
            throw conflict('ACCOUNT_IN_USE', 'This email already has a RELAY account, so it needs its current password.');
          // Someone who worked here before and no longer has access anywhere may choose a new one: the
          // account opens nothing. So may kitchen and pass staff, who only ever type a PIN, when whoever
          // invited them manages the team everywhere they work. Otherwise a manager of one location
          // could give themselves another location's PIN with an invitation.
          const open = await tx.one<{ open: boolean }>(
            `SELECT auth_account_elsewhere($1, $2) OR EXISTS (SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active'
             AND (role NOT IN ('kitchen', 'expediter') OR NOT auth_manages_everywhere($3, id))) AS open`,
            [user.id, inv.business_id, inv.created_by],
          );
          if (open.open) throw conflict('ACCOUNT_IN_USE', 'This account is still in use, so it needs its current password. If you forgot it, ask the owner for a password code.');
          await storePassword(tx, user.id, passwordHash, null);
          // Joining somebody else's restaurant: no recovery code, and nobody is shown one.
          await tx.query('UPDATE users SET recovery_code_hash = NULL, recovery_code_created_at = NULL, recovery_code_saved_at = NULL WHERE id = $1', [user.id]);
        } else {
          await throttleCheck(tx, key);
          if (user.password_hash === null)
            throw conflict(
              'NO_PASSWORD',
              'This email has a RELAY account without a password. Sign in with a code sent to it, create a password under My account, then accept the invitation.',
            );
          if (!(await verifySecret(input.password, user.password_hash))) {
            // Returned, not thrown: the failure must be saved. The invitation stays locked until it is,
            // so guesses sent at the same moment are counted one by one.
            await throttleFail(tx, key);
            return null;
          }
        }
        await throttleClear(tx, key);
      } else {
        user = await tx.one('INSERT INTO users (identity_subject, email, display_name, password_hash) VALUES ($1, $1, $2, $3) RETURNING id', [
          inv.email,
          inv.display_name,
          passwordHash,
        ]);
      }
      const existing = await tx.maybeOne('SELECT id, role, status FROM memberships WHERE user_id = $1', [user.id]);
      // One person has one role in a restaurant, whichever of its locations they work at.
      if (
        existing &&
        existing.status === 'active' &&
        existing.role !== role &&
        (await tx.one('SELECT auth_works_elsewhere($1, $2) AS elsewhere', [existing.id, inv.location_id])).elsewhere
      )
        throw conflict('ROLE_DIFFERS', 'This person has a different role at another location. Ask for an invitation with the same role.');
      let membershipId: string;
      if (existing) {
        if (existing.status === 'active' && existing.role === 'owner') throw conflict('ALREADY_MEMBER', 'This account already owns this restaurant.');
        await tx.query(`UPDATE memberships SET role = $2, status = 'active', revoked_at = NULL, pin_hash = coalesce($3, pin_hash), version = version + 1 WHERE id = $1`, [
          existing.id,
          role,
          pinHash,
        ]);
        await tx.query('UPDATE location_grants SET revoked_at = now() WHERE membership_id = $1 AND location_id = $2 AND revoked_at IS NULL', [existing.id, inv.location_id]);
        membershipId = existing.id;
      } else {
        const m = await tx.one<{ id: string }>('INSERT INTO memberships (business_id, user_id, role, pin_hash) VALUES ($1, $2, $3, $4) RETURNING id', [
          inv.business_id,
          user.id,
          role,
          pinHash,
        ]);
        membershipId = m.id;
      }
      await tx.query(
        `INSERT INTO location_grants (business_id, membership_id, location_id, permissions, station_ids, reason, expires_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [inv.business_id, membershipId, inv.location_id, inv.permissions, inv.station_ids, inv.grant_reason, inv.grant_expires_at, inv.created_by],
      );
      await tx.query('UPDATE invitations SET redeemed_at = now(), redeemed_by = $2 WHERE id = $1', [inv.id, user.id]);
      await tx.query(
        `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_label, action, object_type, object_id, detail) VALUES ($1,$2,$3,$4,'access.invitation.redeemed','invitation',$5,$6)`,
        [inv.business_id, inv.location_id, user.id, inv.display_name, inv.id, JSON.stringify({ role, membershipId })],
      );
      // Kitchen and pass staff work on a paired device, with their PIN.
      const s = role === 'kitchen' || role === 'expediter' ? null : await createSession(tx, deps.config, user.id, 'password', null, input);
      return { userId: user.id as string, role, displayName: inv.display_name as string, businessId: inv.business_id as string, locationId: inv.location_id as string, s };
    }),
  );
  if (!out) throw unauthorized('INVALID_CREDENTIALS', 'This email already has an account. Enter its current password to accept.');
  await announceAccess(deps, out.businessId, out.locationId, { area: 'grants', userId: out.userId });
  await throttleClear(direct(deps.pool), throttle);
  return { token: out.s?.token ?? null, expiresAt: out.s?.expiresAt ?? null, requiresDevice: !out.s, role: out.role, displayName: out.displayName };
}

// ---- Device enrollment and staff unlock ----

/** What a code opens. A code that was used or ran out still says so, and the step it opens says why it fails. */
export type CodeKind = 'pairing' | 'invitation' | 'password' | 'recovery' | 'unknown';

/**
 * One place to type any code Relay gives out. Looking uses nothing up and names nobody. A miss counts
 * against the limits of the places where codes are used, so this is no second way to guess one.
 */
export async function kindOfCode(deps: AuthDeps, input: { code: string }, clientKey: string): Promise<{ kind: CodeKind }> {
  const db = direct(deps.pool);
  const limits = [`redeem:${clientKey}`, `enroll:${clientKey}`];
  for (const key of limits) await throttleCheck(db, key);
  // Told by its length alone: whether a recovery code is right depends on the email that goes with it.
  if (normalizeCode(input.code).length === 16) return { kind: 'recovery' };
  const hash = codeHash(input.code);
  const found = await db.one<{ pairing: boolean; invitation: boolean; password: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM auth_enrollment($1)) AS pairing, EXISTS (SELECT 1 FROM auth_invitation($1)) AS invitation,
            EXISTS (SELECT 1 FROM auth_password_reset($1)) AS password`,
    [hash],
  );
  if (found.pairing) return { kind: 'pairing' };
  if (found.invitation) return { kind: 'invitation' };
  if (found.password) return { kind: 'password' };
  for (const key of limits) await throttleFail(db, key);
  return { kind: 'unknown' };
}

export async function enrollDevice(
  deps: AuthDeps,
  input: { code: string },
  clientKey: string,
): Promise<{ deviceToken: string; device: DeviceInfo; locationName: string; businessName: string }> {
  const throttle = `enroll:${clientKey}`;
  await throttleCheck(direct(deps.pool), throttle);
  const ref = await direct(deps.pool).maybeOne('SELECT id, business_id, location_id FROM auth_enrollment($1)', [hashToken(normalizeCode(input.code))]);
  if (!ref) {
    await throttleFail(direct(deps.pool), throttle);
    throw notFound('Pairing code');
  }
  const deviceToken = newToken('rld');
  const out = await retrying(() =>
    withTx(deps.pool, { businessId: ref.business_id, locationId: ref.location_id }, async (tx) => {
      const e = await tx.one('SELECT * FROM device_enrollments WHERE id = $1 FOR UPDATE', [ref.id]);
      // Single use and short-lived: a second redemption of the same code is refused.
      if (e.redeemed_at) throw conflict('PAIRING_CODE_USED', 'This pairing code was already used. Create a new one.');
      if (new Date(e.expires_at).getTime() < Date.now() || !(await makerStillMay(tx, e.created_by, e.location_id, 'devices.manage')))
        throw conflict('PAIRING_CODE_EXPIRED', 'This pairing code expired. Create a new one.');
      const d = await tx.one<{ id: string }>(
        `INSERT INTO devices (business_id, location_id, label, mode, station_ids, credential_hash, enrolled_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [e.business_id, e.location_id, e.label, e.mode, e.station_ids, hashToken(deviceToken), e.created_by],
      );
      await tx.query('UPDATE device_enrollments SET redeemed_at = now(), device_id = $2 WHERE id = $1', [e.id, d.id]);
      await tx.query(
        `INSERT INTO audit_events (business_id, location_id, actor_device_id, actor_label, action, object_type, object_id, detail) VALUES ($1,$2,$3::uuid,$4,'access.device.enrolled','device',$3::text,$5)`,
        [e.business_id, e.location_id, d.id, e.label, JSON.stringify({ mode: e.mode, stationIds: e.station_ids })],
      );
      const names = await tx.one('SELECT l.name AS location_name, b.display_name AS business_name FROM locations l JOIN businesses b ON b.id = l.business_id WHERE l.id = $1', [
        e.location_id,
      ]);
      const device: DeviceInfo = { id: d.id, businessId: e.business_id, locationId: e.location_id, label: e.label, mode: e.mode, stationIds: e.station_ids ?? [] };
      return { device, locationName: names.location_name as string, businessName: names.business_name as string };
    }),
  );
  await announceAccess(deps, out.device.businessId, out.device.locationId, { area: 'devices', deviceId: out.device.id });
  await throttleClear(direct(deps.pool), throttle);
  return { deviceToken, ...out };
}

/** An invitation or a code is worth what its maker may do now, and not what they could do when they made it. */
async function makerStillMay(tx: Tx, userId: string, locationId: string, permission: Permission): Promise<boolean> {
  const r = await tx.one<{ may: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM memberships m
       LEFT JOIN location_grants g ON g.membership_id = m.id AND g.location_id = $2 AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
       WHERE m.user_id = $1 AND m.status = 'active' AND (m.role = 'owner' OR $3 = ANY (g.permissions))) AS may`,
    [userId, locationId, permission],
  );
  return r.may;
}

async function deviceFromToken(deps: AuthDeps, deviceToken: string | null): Promise<DeviceInfo> {
  if (!deviceToken) throw unauthorized('DEVICE_NOT_PAIRED', 'This device is not paired with a restaurant.');
  const d = await loadDevice(direct(deps.pool), { credentialHash: hashToken(deviceToken) });
  if (!d) throw unauthorized('DEVICE_NOT_PAIRED', 'This device is not paired with a restaurant.');
  if (d.status !== 'active') throw unauthorized('DEVICE_REVOKED', 'This device is no longer paired with the restaurant.');
  return d;
}

export interface DeviceStaff {
  membershipId: string;
  displayName: string;
  role: Role;
}

/** Only people whose own grant leaves them something to do on this particular device may use it. */
function usableOnDevice(m: { role: Role; permissions: string[] | null; station_ids: string[] | null }, device: DeviceInfo): boolean {
  const perms = effectivePermissions(m.role === 'owner' ? [...PERMISSIONS] : ((m.permissions ?? []) as Permission[]), m.role, device);
  if (perms.size === 0) return false;
  if (device.mode !== 'station') return true;
  const st = intersectStations(m.role === 'owner' ? null : (m.station_ids ?? null), device.stationIds);
  return st === null || st.length > 0;
}

export async function deviceContext(
  deps: AuthDeps,
  deviceToken: string | null,
): Promise<{
  device: DeviceInfo;
  businessName: string;
  locationName: string;
  stations: Array<{ id: string; label: string }>;
  staff: DeviceStaff[];
  /** People whose own PIN may remove this device's pairing from its lock screen. */
  canUnpair: DeviceStaff[];
}> {
  const device = await deviceFromToken(deps, deviceToken);
  return withTx(
    deps.pool,
    { businessId: device.businessId, locationId: device.locationId },
    async (tx) => {
      const names = await tx.one('SELECT l.name AS location_name, b.display_name AS business_name FROM locations l JOIN businesses b ON b.id = l.business_id WHERE l.id = $1', [
        device.locationId,
      ]);
      const stations = await tx.query(
        `SELECT id, label FROM stations WHERE location_id = $1 AND status = 'active' AND ($2::uuid[] = '{}' OR id = ANY($2::uuid[])) ORDER BY sort_order`,
        [device.locationId, device.stationIds],
      );
      const rows = await tx.query(
        `SELECT m.id AS membership_id, u.display_name, m.role, g.permissions, g.station_ids
         FROM memberships m JOIN users u ON u.id = m.user_id
         LEFT JOIN location_grants g ON g.membership_id = m.id AND g.location_id = $1 AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
         WHERE m.status = 'active' AND m.pin_hash IS NOT NULL AND u.status = 'active' AND (g.id IS NOT NULL OR m.role = 'owner')
         ORDER BY u.display_name`,
        [device.locationId],
      );
      const staff = rows.rows
        .filter((r) => usableOnDevice(r, device))
        .map((r) => ({ membershipId: r.membership_id as string, displayName: r.display_name as string, role: r.role as Role }));
      const canUnpair = rows.rows
        .filter((r) => managesDevices(r))
        .map((r) => ({ membershipId: r.membership_id as string, displayName: r.display_name as string, role: r.role as Role }));
      return {
        device,
        businessName: names.business_name,
        locationName: names.location_name,
        stations: stations.rows.map((s) => ({ id: s.id, label: s.label })),
        staff,
        canUnpair,
      };
    },
    { readOnly: true },
  );
}

/** The permission that lets someone remove a device from the Devices screen, judged on their own grant. */
function managesDevices(m: { role: Role; permissions: string[] | null }): boolean {
  return m.role === 'owner' || (m.permissions ?? []).includes('devices.manage');
}

/**
 * Removes this device's pairing from its own lock screen. A paired tablet sits where anyone can
 * reach it, so this takes the PIN of someone who may manage devices, and it revokes the device
 * on the server too: the Devices list never shows a tablet that has already forgotten its key.
 */
export async function unpairDevice(deps: AuthDeps, deviceToken: string | null, input: { membershipId: string; pin: string }): Promise<{ deviceId: string; sessionsEnded: number }> {
  const device = await deviceFromToken(deps, deviceToken);
  const key = `unpair:${device.id}:${input.membershipId}`;
  await throttleCheck(direct(deps.pool), key);
  const scope = { businessId: device.businessId, locationId: device.locationId };
  const m = await withTx(
    deps.pool,
    scope,
    (tx) =>
      tx.maybeOne(
        `SELECT m.id, m.user_id, m.pin_hash, m.role, g.permissions, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id
         LEFT JOIN location_grants g ON g.membership_id = m.id AND g.location_id = $2 AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
         WHERE m.id = $1 AND m.status = 'active' AND u.status = 'active' AND (m.role = 'owner' OR g.id IS NOT NULL)`,
        [input.membershipId, device.locationId],
      ),
    { readOnly: true },
  );
  const ok = await verifySecret(input.pin, m?.pin_hash ?? null);
  if (!m || !ok) {
    await throttleFail(direct(deps.pool), key);
    throw unauthorized('INVALID_PIN', 'That PIN is not right.');
  }
  await throttleClear(direct(deps.pool), key);
  if (!managesDevices(m as never)) throw forbidden('PERMISSION_DENIED', 'Only someone who manages devices can remove this pairing. Ask an owner or manager.');
  return withTx(deps.pool, scope, async (tx) => {
    await tx.query(`UPDATE devices SET status = 'revoked', revoked_at = coalesce(revoked_at, now()) WHERE id = $1`, [device.id]);
    const ended = await tx.query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'device_revoked' WHERE device_id = $1 AND revoked_at IS NULL RETURNING id`, [device.id]);
    await tx.query(
      `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_device_id, actor_label, action, object_type, object_id, detail)
       VALUES ($1,$2,$3,$4::uuid,$5,'access.device.revoked','device',$4::text,$6)`,
      [
        device.businessId,
        device.locationId,
        m.user_id,
        device.id,
        m.display_name,
        JSON.stringify({ label: device.label, sessionsEnded: ended.rowCount, from: 'device_lock_screen' }),
      ],
    );
    return { deviceId: device.id, sessionsEnded: ended.rowCount ?? 0 };
  });
}

export async function unlockDevice(deps: AuthDeps, deviceToken: string | null, input: { membershipId: string; pin: string }): Promise<{ token: string; expiresAt: string }> {
  const device = await deviceFromToken(deps, deviceToken);
  const key = `unlock:${device.id}:${input.membershipId}`;
  await throttleCheck(direct(deps.pool), key);
  const m = await withTx(
    deps.pool,
    { businessId: device.businessId, locationId: device.locationId },
    (tx) =>
      tx.maybeOne(
        `SELECT m.id, m.user_id, m.pin_hash, m.role, g.permissions, g.station_ids FROM memberships m
         LEFT JOIN location_grants g ON g.membership_id = m.id AND g.location_id = $2 AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
         WHERE m.id = $1 AND m.status = 'active' AND (m.role = 'owner' OR g.id IS NOT NULL)`,
        [input.membershipId, device.locationId],
      ),
    { readOnly: true },
  );
  const ok = await verifySecret(input.pin, m?.pin_hash ?? null);
  if (!m || !ok) {
    await throttleFail(direct(deps.pool), key);
    throw unauthorized('INVALID_PIN', 'That PIN is not right.');
  }
  await throttleClear(direct(deps.pool), key);
  // The device list only offers eligible staff; the unlock itself enforces the same rule.
  if (!usableOnDevice(m as never, device)) throw forbidden('NOT_ON_THIS_DEVICE', 'You are not assigned to this device. Ask a manager to update your stations.');
  // One unlocked person per shared device: switching staff ends the previous session. The device's row
  // is taken first, so that two PINs at the same moment come one after the other.
  const s = await retrying(() =>
    withTx(deps.pool, { businessId: device.businessId, locationId: device.locationId }, async (tx) => {
      const paired = await tx.query(`UPDATE devices SET last_seen_at = now() WHERE id = $1 AND status = 'active'`, [device.id]);
      if (paired.rowCount === 0) throw unauthorized('DEVICE_REVOKED', 'This device is no longer paired with the restaurant.');
      // The PIN or the access may have changed since it was compared. From here on it cannot, until this is stored.
      const same = await tx.maybeOne(
        `SELECT m.pin_hash FROM memberships m WHERE m.id = $1 AND m.status = 'active' AND (m.role = 'owner' OR EXISTS (SELECT 1 FROM location_grants g
         WHERE g.membership_id = m.id AND g.location_id = $2 AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()))) FOR SHARE OF m`,
        [m.id, device.locationId],
      );
      if (!same || same.pin_hash !== m.pin_hash) throw unauthorized('INVALID_PIN', 'That PIN is not right.');
      await tx.query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'locked' WHERE device_id = $1 AND revoked_at IS NULL`, [device.id]);
      return createSession(tx, deps.config, m.user_id, 'pin', device.id);
    }),
  );
  return { token: s.token, expiresAt: s.expiresAt };
}

// ---- Session overview for the client ----

export async function sessionOverview(deps: AuthDeps, session: SessionInfo): Promise<Record<string, unknown>> {
  const db = direct(deps.pool);
  const memberships = (await db.query('SELECT * FROM auth_memberships($1)', [session.userId])).rows.filter((m) => m.status === 'active');
  const businesses: Array<{ demo: boolean } & Record<string, unknown>> = [];
  for (const m of memberships) {
    if (session.device && session.device.businessId !== m.business_id) continue;
    const locations = await withTx(
      deps.pool,
      { businessId: m.business_id },
      async (tx) => {
        const rows = await tx.query(
          `SELECT l.id, l.name, l.timezone, to_char(l.service_day_cutoff, 'HH24:MI') AS cutoff, l.target_ticket_minutes, r.authority_epoch, r.status AS runtime_status, g.permissions, g.station_ids,
                  b.demo_for IS NOT NULL AS demo
           FROM locations l JOIN businesses b ON b.id = l.business_id JOIN location_runtime r ON r.location_id = l.id
           LEFT JOIN location_grants g ON g.location_id = l.id AND g.membership_id = $1 AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
           WHERE l.status = 'active' ORDER BY l.created_at`,
          [m.membership_id],
        );
        return rows.rows;
      },
      { readOnly: true },
    );
    const role = m.role as Role;
    const visible = locations
      .filter((l) => (role === 'owner' || l.permissions) && (!session.device || session.device.locationId === l.id))
      .filter(() => session.device || (role !== 'kitchen' && role !== 'expediter'))
      .map((l) => {
        const perms = effectivePermissions(role === 'owner' ? [...PERMISSIONS] : l.permissions, role, session.device);
        const deviceStations = session.device && session.device.mode === 'station' ? session.device.stationIds : null;
        return {
          id: l.id,
          name: l.name,
          timezone: l.timezone,
          serviceDayCutoff: l.cutoff,
          targetTicketMinutes: l.target_ticket_minutes,
          authorityEpoch: l.authority_epoch,
          status: l.runtime_status,
          permissions: [...perms].sort(),
          stationIds: intersectStations(role === 'owner' ? null : (l.station_ids ?? null), deviceStations),
        };
      });
    if (visible.length === 0) continue;
    businesses.push({
      id: m.business_id,
      name: m.business_name,
      synthetic: m.synthetic,
      demo: locations[0]?.demo === true,
      role,
      membershipId: m.membership_id,
      locations: visible,
    });
  }
  const code = session.device
    ? null
    : await db.one(
        'SELECT recovery_code_created_at AS at, CASE WHEN auth_may_have_recovery_code(id) THEN recovery_code_saved_at IS NOT NULL END AS saved FROM users WHERE id = $1',
        [session.userId],
      );
  // A person's own restaurants come first: a client that opens the first one never lands in the demo by accident.
  businesses.sort((a, b) => Number(a.demo) - Number(b.demo));
  return {
    user: {
      id: session.userId,
      displayName: session.userName,
      email: session.device ? null : session.email,
      recoveryCodeCreatedAt: code?.at ?? null,
      recoveryCodeSaved: code?.saved ?? null,
      emailConfirmed: session.device ? null : session.emailConfirmed,
      hasPassword: session.device ? null : session.hasPassword,
    },
    sessionKind: session.kind,
    expiresAt: session.expiresAt,
    trustedUntil: session.trustedUntil,
    device: session.device
      ? { id: session.device.id, label: session.device.label, mode: session.device.mode, locationId: session.device.locationId, stationIds: session.device.stationIds }
      : null,
    businesses,
    // They work somewhere, on a paired kitchen screen: without this their own phone looks like a new owner's.
    kitchenStaff: !session.device && memberships.some((m) => m.role === 'kitchen' || m.role === 'expediter'),
    environment: { name: deps.config.env, label: deps.config.environmentLabel, synthetic: true, simulatedPos: true },
    idleLockSeconds: deps.config.idleLockMinutes * 60,
    // This kitchen screen was left alone: it shows its tickets, and acting takes a PIN.
    pinRequired: session.pinRequired,
    serverTime: new Date().toISOString(),
  };
}

export { checkPin };
