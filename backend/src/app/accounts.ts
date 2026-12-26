// A person's own account: codes by email, confirming an address, a first password, where they are signed
// in, and the end of the account. docs/architecture/accounts.md is the contract.
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { direct, isRetryable, type Tx, withTx } from '../db/pool.ts';
import { PERMISSIONS } from '../domain/permissions.ts';
import { conflict, forbidden, notFound, tooMany, unprocessable } from '../errors.ts';
import {
  type AuthDeps,
  accountDeleted,
  announceAccess,
  auditForOwner,
  checkPassword,
  cleanEmail,
  codeHash,
  createSession,
  passwordChanged,
  passwordKey,
  post,
  type SessionInfo,
  type SignInOn,
  storePassword,
  throttleCheck,
  throttleClear,
  throttleFail,
  throttleTidy,
} from './auth.ts';
import { hashSecret, newRecoveryCode, verifySecret } from './crypto.ts';
import type { Language, MailKind } from './mail.ts';

type Purpose = 'signin' | 'reset' | 'confirm' | 'change' | 'signup' | 'proof';

export interface Challenge {
  challengeId: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
}

export interface CodeInput {
  challengeId: string;
  code: string;
}

/** How a signed-in person shows that it is still them. */
export type Proof = { password: string } | CodeInput;

interface CodeRow {
  id: string;
  purpose: Purpose;
  email: string;
  user_id: string | null;
  display_name: string | null;
}

const MINUTES = 10;
const WRONG_TRIES = 5;

const own = (session: SessionInfo) => {
  if (session.device || session.kind !== 'password') throw forbidden('PERMISSION_DENIED', 'Do this from your own sign-in, not a shared device.');
};

// ---- Codes ----

/** Six digits are quick to try out if the table ever leaks, so the hash needs the server's key as well. */
const secretOf = (deps: AuthDeps, challengeId: string, code: string) =>
  createHmac('sha256', deps.config.secretStoreKey).update(`account-code:${challengeId}:${code}`).digest('hex');

/** The address is not kept in readable form: this count stays when an account goes, so that nobody can start it again. */
const mailKey = (deps: AuthDeps, purpose: Purpose, email: string) => `mail:${purpose}:${createHmac('sha256', deps.config.secretStoreKey).update(`mail:${email}`).digest('hex')}`;

/** Counts what was asked for, whether or not a message went out: a refusal says nothing about the address. */
async function allowMail(db: Tx, key: string, pauseSeconds: number): Promise<void> {
  const r = await db.maybeOne<{ ok: boolean }>(
    `INSERT INTO auth_throttle AS t (key, failures, blocked_until) VALUES ($1, 1, now() + make_interval(secs => $2))
     ON CONFLICT (key) DO UPDATE SET (failures, blocked_until, updated_at) = (
       SELECT n, now() + make_interval(secs => CASE WHEN n <= 3 THEN $2 ELSE least(3600, 60 * power(2, least(n - 3, 12))::int) END), now()
       FROM (SELECT CASE WHEN t.updated_at < now() - interval '1 day' THEN 1 ELSE t.failures + 1 END AS n) f)
     WHERE t.blocked_until IS NULL OR t.blocked_until <= now() RETURNING true AS ok`,
    [key, pauseSeconds],
  );
  if (r) return;
  const wait = await db.maybeOne<{ wait: number }>('SELECT ceil(extract(epoch FROM (blocked_until - now())))::int AS wait FROM auth_throttle WHERE key = $1', [key]);
  throw tooMany(Math.max(1, wait?.wait ?? 1));
}

const FROM_ONE_PLACE = 60;
/** Enough for anybody who mistypes, and too few to write to strangers with. */
const FOR_ONE_PERSON = 20;

/** At most so many messages in an hour from one address on the network, or for one person. */
async function allowPlace(db: Tx, clientKey: string, most = FROM_ONE_PLACE): Promise<void> {
  const r = await db.one<{ n: number; wait: number }>(
    `INSERT INTO auth_throttle AS t (key, failures) VALUES ('mailfrom:' || $1 || ':' || floor(extract(epoch FROM now()) / 3600)::bigint, 1)
     ON CONFLICT (key) DO UPDATE SET failures = t.failures + 1, updated_at = now()
     RETURNING failures AS n, 3600 - (extract(epoch FROM now())::bigint % 3600)::int AS wait`,
    [clientKey],
  );
  if (r.n > most) throw tooMany(Math.max(1, r.wait));
}

interface Ask {
  purpose: Purpose;
  email: string;
  userId: string | null;
  displayName?: string;
  /** False when no code may be sent. The answer is the same, and `instead` says why to the address itself. */
  allowed: boolean;
  instead?: MailKind;
  /** What has to hold as well. Runs once the request is let through, so that a refusal does not use up a proof. */
  first?: () => Promise<unknown>;
}

/**
 * `from` is the address on the network. Somebody signed in has turns of their own, so that other people at the same place
 * do not hold them up; only messages to an address nobody has confirmed yet are counted for the place as well.
 */
async function ask(deps: AuthDeps, a: Ask, language: Language, from: string | null): Promise<Challenge> {
  if (!deps.mail) throw conflict('EMAIL_NOT_AVAILABLE', 'Relay cannot send email here. Use your password or a recovery code.');
  const db = direct(deps.pool);
  const person = a.purpose === 'confirm' || a.purpose === 'change' || a.purpose === 'proof' ? a.userId : null;
  if (person !== null) await allowPlace(db, `person:${person}`, FOR_ONE_PERSON);
  if (from !== null) await allowPlace(db, person === null ? from : `new:${from}`);
  await allowMail(db, mailKey(deps, a.purpose, a.email), deps.config.mailResendSeconds);
  await a.first?.();
  await throttleTidy(db);
  await db.query(`DELETE FROM account_codes WHERE expires_at < now() - interval '1 day'`);
  const row = await db.one<{ id: string }>(
    `INSERT INTO account_codes (purpose, email, user_id, display_name, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5)) RETURNING id`,
    [a.purpose, a.email, a.allowed ? a.userId : null, a.displayName ?? null, MINUTES],
  );
  const code = String(randomInt(1_000_000)).padStart(6, '0');
  await db.query('UPDATE account_codes SET code_hash = $2 WHERE id = $1', [row.id, a.allowed ? secretOf(deps, row.id, code) : null]);
  if (a.allowed) post(deps, { to: a.email, kind: a.purpose, language, code, minutes: MINUTES });
  else if (a.instead) post(deps, { to: a.email, kind: a.instead, language });
  return { challengeId: row.id, expiresInSeconds: MINUTES * 60, resendAfterSeconds: deps.config.mailResendSeconds };
}

const codeOver = () => conflict('CODE_EXPIRED', 'This code no longer works. Ask for a new one.');

/** Whether the code is right. A wrong try is stored before it is refused, one at a time. It is not used up yet. */
async function checkCode(deps: AuthDeps, input: CodeInput, purposes: Purpose[], userId: string | null): Promise<CodeRow> {
  const digits = input.code.replace(/\D/g, '');
  const found = await withTx(deps.pool, { businessId: null }, async (tx) => {
    const r = await tx.maybeOne(
      `SELECT id, purpose, email, user_id, display_name, code_hash, wrong_tries, ended_at IS NOT NULL OR expires_at < now() AS over FROM account_codes WHERE id = $1 FOR UPDATE`,
      [input.challengeId],
    );
    if (!r || r.over || r.wrong_tries >= WRONG_TRIES || !purposes.includes(r.purpose) || (userId !== null && r.user_id !== userId)) return 'over' as const;
    // The same work whether or not a code was sent.
    const given = Buffer.from(secretOf(deps, r.id, digits), 'hex');
    const right = timingSafeEqual(given, Buffer.from(r.code_hash ?? '0'.repeat(64), 'hex')) && r.code_hash !== null;
    if (right) return r as CodeRow;
    await tx.query('UPDATE account_codes SET wrong_tries = wrong_tries + 1 WHERE id = $1', [r.id]);
    return 'wrong' as const;
  });
  if (found === 'over') throw codeOver();
  if (found === 'wrong') throw unprocessable('INVALID_CODE', 'That code is not right. Check it and try again.');
  return found;
}

/** Uses the code up together with whatever it was for. Of two at once, one finds it gone. */
async function useCode(tx: Tx, row: CodeRow): Promise<void> {
  const r = await tx.maybeOne('UPDATE account_codes SET ended_at = now() WHERE id = $1 AND ended_at IS NULL AND expires_at > now() RETURNING id', [row.id]);
  if (!r) throw codeOver();
}

// ---- Signing in, a new password and a new account by email ----

const KNOWN = `SELECT id, email_confirmed_at IS NOT NULL AS confirmed FROM users WHERE email = $1 AND identity_issuer = 'local' AND status = 'active'`;

async function askAnybody(deps: AuthDeps, purpose: 'signin' | 'reset', input: { email: string }, language: Language, clientKey: string): Promise<Challenge> {
  const email = cleanEmail(input.email);
  const u = await direct(deps.pool).maybeOne<{ id: string; confirmed: boolean }>(KNOWN, [email]);
  return ask(deps, { purpose, email, userId: u?.id ?? null, allowed: u?.confirmed === true, ...(u ? { instead: 'not_confirmed' as const } : {}) }, language, clientKey);
}

export const askSignInCode = (deps: AuthDeps, input: { email: string }, language: Language, clientKey: string) => askAnybody(deps, 'signin', input, language, clientKey);
export const askResetCode = (deps: AuthDeps, input: { email: string }, language: Language, clientKey: string) => askAnybody(deps, 'reset', input, language, clientKey);

/** The person a code belongs to, held until the end of the transaction. The address must still be theirs, and confirmed. */
async function holdOwnerOf(tx: Tx, row: CodeRow): Promise<{ id: string; display_name: string; email: string }> {
  const u = await tx.maybeOne(`SELECT id, display_name, email FROM users WHERE id = $1 AND email = $2 AND status = 'active' AND email_confirmed_at IS NOT NULL FOR NO KEY UPDATE`, [
    row.user_id,
    row.email,
  ]);
  if (!u) throw codeOver();
  return u as { id: string; display_name: string; email: string };
}

export async function signInWithCode(deps: AuthDeps, input: CodeInput & SignInOn): Promise<{ token: string; expiresAt: string }> {
  const row = await checkCode(deps, input, ['signin'], null);
  const s = await withTx(deps.pool, { businessId: null }, async (tx) => {
    const u = await holdOwnerOf(tx, row);
    await useCode(tx, row);
    return createSession(tx, deps.config, u.id, 'password', null, input);
  });
  return { token: s.token, expiresAt: s.expiresAt };
}

export async function resetWithCode(
  deps: AuthDeps,
  input: CodeInput & { password: string } & SignInOn,
  language: Language,
): Promise<{ token: string; expiresAt: string; recoveryCode: string | null }> {
  const row = await checkCode(deps, input, ['reset'], null);
  checkPassword(input.password);
  const passwordHash = await hashSecret(input.password);
  const s = await withTx(deps.pool, { businessId: null }, async (tx) => {
    const u = await holdOwnerOf(tx, row);
    await useCode(tx, row);
    const { recoveryCode } = await storePassword(tx, u.id, passwordHash, null);
    await throttleClear(tx, passwordKey(u.email));
    await auditForOwner(tx, u.id, u.display_name, 'access.password.reset_by_email');
    return { ...(await createSession(tx, deps.config, u.id, 'password', null, input)), recoveryCode };
  });
  post(deps, { to: row.email, kind: 'password_changed', language });
  return { token: s.token, expiresAt: s.expiresAt, recoveryCode: s.recoveryCode };
}

/** A new account from an address that is confirmed first, without a password. */
export async function askSignUpCode(deps: AuthDeps, input: { email: string; displayName: string }, language: Language, clientKey: string): Promise<Challenge> {
  const email = cleanEmail(input.email);
  const displayName = input.displayName.trim();
  if (!displayName) throw unprocessable('INVALID_NAME', 'Enter your name.');
  const taken = await direct(deps.pool).maybeOne('SELECT 1 FROM users WHERE email = $1', [email]);
  return ask(deps, { purpose: 'signup', email, userId: null, displayName, allowed: !taken, instead: 'signup_exists' }, language, clientKey);
}

export async function signUpWithCode(deps: AuthDeps, input: CodeInput & SignInOn): Promise<{ token: string; expiresAt: string; recoveryCode: string }> {
  const row = await checkCode(deps, input, ['signup'], null);
  const recoveryCode = newRecoveryCode();
  const s = await withTx(deps.pool, { businessId: null }, async (tx) => {
    await useCode(tx, row);
    const u = await tx.maybeOne<{ id: string }>(
      `INSERT INTO users (identity_subject, email, display_name, email_confirmed_at, recovery_code_hash, recovery_code_created_at) VALUES ($1, $1, $2, now(), $3, now())
       ON CONFLICT DO NOTHING RETURNING id`,
      [row.email, row.display_name, codeHash(recoveryCode)],
    );
    if (!u) throw conflict('EMAIL_IN_USE', 'An account with this email already exists. Sign in instead.');
    return createSession(tx, deps.config, u.id, 'password', null, input);
  });
  return { token: s.token, expiresAt: s.expiresAt, recoveryCode };
}

// ---- Proof that it is still them ----

export async function askProofCode(deps: AuthDeps, session: SessionInfo, language: Language): Promise<Challenge> {
  own(session);
  if (!session.emailConfirmed) throw conflict('EMAIL_NOT_CONFIRMED', 'Confirm your email first, or use your password.');
  return ask(deps, { purpose: 'proof', email: session.email, userId: session.userId, allowed: true }, language, null);
}

/** Checks the proof now and gives what has to hold when the change is made. */
async function prove(deps: AuthDeps, session: SessionInfo, proof: Proof): Promise<(tx: Tx) => Promise<void>> {
  if ('password' in proof) {
    const db = direct(deps.pool);
    const key = passwordKey(session.email);
    await throttleCheck(db, key);
    const u = await db.one<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = $1', [session.userId]);
    if (u.password_hash === null) throw conflict('NO_PASSWORD', 'This account has no password. Use a code sent to your email.');
    if (!(await verifySecret(proof.password, u.password_hash))) {
      await throttleFail(db, key);
      throw unprocessable('WRONG_PASSWORD', 'That password is not right.');
    }
    await throttleClear(db, key);
    return async (tx) => {
      if (!(await tx.maybeOne('SELECT 1 FROM users WHERE id = $1 AND password_hash = $2 FOR NO KEY UPDATE', [session.userId, u.password_hash]))) throw passwordChanged();
    };
  }
  const row = await checkCode(deps, proof, ['proof'], session.userId);
  return async (tx) => {
    await holdOwnerOf(tx, row);
    await useCode(tx, row);
  };
}

/** A sign-in that ended while its request was on the way changes nothing any more. */
async function stillSignedIn(tx: Tx, session: SessionInfo): Promise<void> {
  if (!(await tx.maybeOne('SELECT 1 FROM sessions WHERE id = $1 AND revoked_at IS NULL FOR SHARE', [session.sessionId]))) throw passwordChanged();
}

// ---- The address ----

export async function askConfirmCode(deps: AuthDeps, session: SessionInfo, language: Language, from: string): Promise<Challenge> {
  own(session);
  if (session.emailConfirmed) throw conflict('EMAIL_CONFIRMED', 'Your email is already confirmed.');
  return ask(deps, { purpose: 'confirm', email: session.email, userId: session.userId, allowed: true }, language, from);
}

/** The new address takes over only once a code sent to it has come back. */
export async function askChangeCode(deps: AuthDeps, session: SessionInfo, input: { email: string; proof: Proof }, language: Language, from: string): Promise<Challenge> {
  own(session);
  const email = cleanEmail(input.email);
  if (email === session.email) throw unprocessable('SAME_EMAIL', 'That is already your email.');
  const holds = await prove(deps, session, input.proof);
  const first = () => withTx(deps.pool, { businessId: null }, holds);
  const taken = await direct(deps.pool).maybeOne('SELECT 1 FROM users WHERE email = $1', [email]);
  return ask(deps, { purpose: 'change', email, userId: session.userId, allowed: !taken, instead: 'signup_exists', first }, language, from);
}

export async function confirmEmail(deps: AuthDeps, session: SessionInfo, input: CodeInput, language: Language): Promise<{ email: string; emailConfirmed: true }> {
  own(session);
  const row = await checkCode(deps, input, ['confirm', 'change'], null);
  if (row.user_id !== session.userId) throw codeOver();
  const before = await withTx(deps.pool, { businessId: null }, async (tx) => {
    const u = await tx.one<{ email: string; confirmed: boolean }>('SELECT email, email_confirmed_at IS NOT NULL AS confirmed FROM users WHERE id = $1 FOR UPDATE', [
      session.userId,
    ]);
    await stillSignedIn(tx, session);
    await useCode(tx, row);
    if (row.purpose === 'confirm') {
      if (u.email !== row.email) throw codeOver();
      await tx.query('UPDATE users SET email_confirmed_at = coalesce(email_confirmed_at, now()) WHERE id = $1', [session.userId]);
      return u;
    }
    if (await tx.maybeOne('SELECT 1 FROM users WHERE email = $1 AND id <> $2', [row.email, session.userId])) throw conflict('EMAIL_IN_USE', 'Another account uses this email.');
    await tx.query(
      'UPDATE users SET email = $2, identity_subject = $2, email_confirmed_at = now(), former_emails = CASE WHEN email_confirmed_at IS NULL THEN former_emails ELSE array_append(array_remove(former_emails, email), email) END WHERE id = $1',
      [session.userId, row.email],
    );
    // Codes on their way to the old address open nothing any more.
    await tx.query('UPDATE account_codes SET ended_at = now() WHERE user_id = $1 AND ended_at IS NULL', [session.userId]);
    await auditForOwner(tx, session.userId, session.userName, 'access.email.changed');
    return u;
  }).catch((e) => {
    if ((e as { code?: string }).code === '23505') throw conflict('EMAIL_IN_USE', 'Another account uses this email.');
    throw e;
  });
  if (row.purpose === 'change' && before.confirmed) post(deps, { to: before.email, kind: 'email_changed', language });
  return { email: row.email, emailConfirmed: true };
}

// ---- A first password, and a recovery code with a proof ----

export async function createPassword(deps: AuthDeps, session: SessionInfo, input: { newPassword: string; proof: Proof }): Promise<{ changed: true; recoveryCode: string | null }> {
  own(session);
  if (session.hasPassword) throw conflict('HAS_PASSWORD', 'This account already has a password. Change it instead.');
  checkPassword(input.newPassword);
  const holds = await prove(deps, session, input.proof);
  const passwordHash = await hashSecret(input.newPassword);
  return withTx(deps.pool, { businessId: null }, async (tx) => {
    await holds(tx);
    if (!(await tx.maybeOne('SELECT 1 FROM users WHERE id = $1 AND password_hash IS NULL', [session.userId])))
      throw conflict('HAS_PASSWORD', 'This account already has a password. Change it instead.');
    const { recoveryCode } = await storePassword(tx, session.userId, passwordHash, session.sessionId);
    await auditForOwner(tx, session.userId, session.userName, 'access.password.created');
    return { changed: true as const, recoveryCode };
  });
}

const ownersOnly = () => forbidden('OWNERS_ONLY', 'Recovery codes are for owners. If you forget your password, ask the owner for a password code.');

/**
 * A new recovery code, shown once, in place of the one before. The person is asked to prove who they are: a
 * phone left open must not be enough to take an account over. A manager gets back in with a code from the
 * owner instead (`access.createPasswordReset`).
 */
export async function createRecoveryCode(deps: AuthDeps, session: SessionInfo, input: Proof): Promise<{ recoveryCode: string; createdAt: string }> {
  own(session);
  const holds = await prove(deps, session, input);
  const recoveryCode = newRecoveryCode();
  const createdAt = await withTx(deps.pool, { businessId: null }, async (tx) => {
    if (!(await tx.one('SELECT auth_may_have_recovery_code($1) AS may', [session.userId])).may) throw ownersOnly();
    await holds(tx);
    const r = await tx.one<{ at: string }>(
      'UPDATE users SET recovery_code_hash = $2, recovery_code_created_at = now(), recovery_code_saved_at = NULL WHERE id = $1 RETURNING recovery_code_created_at AS at',
      [session.userId, codeHash(recoveryCode)],
    );
    await auditForOwner(tx, session.userId, session.userName, 'access.recovery_code.created');
    return r.at;
  });
  return { recoveryCode, createdAt };
}

// ---- Where the person is signed in ----

export async function listSessions(deps: AuthDeps, session: SessionInfo): Promise<{ sessions: unknown[] }> {
  own(session);
  const r = await direct(deps.pool).query(
    `SELECT id, device_label AS "deviceLabel", id = $2 AS current, created_at AS "signedInAt", last_active_at AS "lastActiveAt", expires_at AS "expiresAt", trusted
     FROM sessions WHERE user_id = $1 AND kind = 'password' AND revoked_at IS NULL AND expires_at > now() ORDER BY id = $2 DESC, last_active_at DESC, id`,
    [session.userId, session.sessionId],
  );
  return { sessions: r.rows };
}

/** Kitchen devices are paired with the restaurant and not with a person: ending sign-ins never touches them. */
export async function endSession(deps: AuthDeps, session: SessionInfo, input: { sessionId: string }): Promise<{ ended: number }> {
  own(session);
  const r = await direct(deps.pool).query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = 'ended_by_person' WHERE id = $1 AND user_id = $2 AND kind = 'password' AND revoked_at IS NULL RETURNING id`,
    [input.sessionId, session.userId],
  );
  if (r.rowCount === 0) throw notFound('Sign-in');
  return { ended: r.rowCount };
}

export async function endOtherSessions(deps: AuthDeps, session: SessionInfo): Promise<{ ended: number }> {
  own(session);
  const r = await withTx(deps.pool, { businessId: null }, async (tx) => {
    // A sign-in that is being made at this moment holds the person's row: it is waited for, and ended too.
    await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [session.userId]);
    const ended = await tx.query(
      `UPDATE sessions SET revoked_at = now(), revoked_reason = 'ended_by_person' WHERE user_id = $1 AND kind = 'password' AND revoked_at IS NULL AND expires_at > now() AND id <> $2 RETURNING id`,
      [session.userId, session.sessionId],
    );
    await auditForOwner(tx, session.userId, session.userName, 'access.sessions.ended');
    return ended;
  });
  return { ended: r.rowCount };
}

// ---- The end of an account ----

export type RestaurantChoice = { businessId: string; action: 'close' } | { businessId: string; action: 'hand_over'; membershipId: string };

const place = (tx: Tx, businessId: string) => tx.query(`SELECT set_config('relay.business_id', $1, true), set_config('relay.location_id', '', true)`, [businessId]);

async function restaurantsOf(tx: Tx, userId: string): Promise<Array<{ businessId: string; name: string; role: string; membershipId: string; demo: boolean }>> {
  const rows = (
    await tx.query(`SELECT business_id, business_name, role, membership_id FROM auth_memberships($1) WHERE status = 'active' ORDER BY business_name, business_id`, [userId])
  ).rows;
  const out = [];
  for (const m of rows) {
    await place(tx, m.business_id);
    const { demo } = await tx.one<{ demo: boolean }>('SELECT demo_for IS NOT NULL AS demo FROM businesses WHERE id = $1', [m.business_id]);
    out.push({ businessId: m.business_id, name: m.business_name, role: m.role, membershipId: m.membership_id, demo });
  }
  return out;
}

export async function deletionPreview(deps: AuthDeps, session: SessionInfo): Promise<Record<string, unknown>> {
  own(session);
  const restaurants = await withTx(
    deps.pool,
    { businessId: null },
    async (tx) => {
      const out = [];
      for (const r of await restaurantsOf(tx, session.userId)) {
        if (r.demo) continue;
        await place(tx, r.businessId);
        const n = await tx.one(
          `SELECT (SELECT count(*) FROM commercial_orders WHERE kitchen_state IN ('held', 'active', 'ready'))::int AS "openTickets",
                  (SELECT count(*) FROM devices WHERE status = 'active')::int AS "pairedDevices", (SELECT count(*) FROM locations WHERE status = 'active')::int AS locations,
                  (SELECT count(*) FROM location_grants WHERE membership_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()))::int AS mine`,
          [r.membershipId],
        );
        // Another person's counts are not this person's to see once they only work there.
        const owner = r.role === 'owner';
        const managers = owner
          ? (
              await tx.query(
                `SELECT m.id AS "membershipId", u.display_name AS "displayName" FROM memberships m JOIN users u ON u.id = m.user_id
                 WHERE m.role = 'manager' AND m.status = 'active' AND u.status = 'active' ORDER BY lower(u.display_name), m.id`,
              )
            ).rows
          : [];
        out.push({
          businessId: r.businessId,
          name: r.name,
          role: r.role,
          ...(owner ? { openTickets: n.openTickets, pairedDevices: n.pairedDevices, locations: n.locations } : { openTickets: 0, pairedDevices: 0, locations: n.mine }),
          canHandTo: managers,
        });
      }
      return out;
    },
    { readOnly: true },
  );
  return { restaurants, hasPassword: session.hasPassword, emailConfirmed: session.emailConfirmed };
}

const restaurantsChanged = () => conflict('RESTAURANTS_CHANGED', 'Your restaurants changed in the meantime. Check what happens to each one and try again.');

/** Kitchen screens stop, nobody has access any more, and the POS connection ends. The records stay as they were. */
async function close(tx: Tx, businessId: string): Promise<void> {
  // In the order in which pairing and a PIN take them: codes, devices, then who is signed in there.
  await tx.query('UPDATE device_enrollments SET expires_at = least(expires_at, now()) WHERE business_id = $1 AND redeemed_at IS NULL', [businessId]);
  await tx.query(`UPDATE devices SET status = 'revoked', revoked_at = coalesce(revoked_at, now()) WHERE business_id = $1`, [businessId]);
  await tx.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = 'device_revoked' WHERE revoked_at IS NULL AND device_id IN (SELECT id FROM devices WHERE business_id = $1)`,
    [businessId],
  );
  await tx.query('UPDATE invitations SET revoked_at = now() WHERE business_id = $1 AND redeemed_at IS NULL AND revoked_at IS NULL', [businessId]);
  await tx.query('UPDATE password_resets SET revoked_at = now() WHERE business_id = $1 AND redeemed_at IS NULL AND revoked_at IS NULL', [businessId]);
  await tx.query('UPDATE location_grants SET revoked_at = now() WHERE business_id = $1 AND revoked_at IS NULL', [businessId]);
  await tx.query(`UPDATE memberships SET status = 'revoked', revoked_at = now(), pin_hash = NULL, version = version + 1 WHERE business_id = $1 AND status = 'active'`, [
    businessId,
  ]);
  await tx.query(`UPDATE pos_connections SET status = 'disconnected' WHERE business_id = $1`, [businessId]);
  await tx.query('DELETE FROM provider_secrets WHERE business_id = $1', [businessId]);
  await tx.query(`UPDATE businesses SET status = 'suspended' WHERE id = $1`, [businessId]);
}

async function handOver(tx: Tx, businessId: string, membershipId: string, by: string): Promise<{ email: string; confirmed: boolean }> {
  const to = await tx.maybeOne(
    `SELECT m.id, m.user_id, u.email, u.email_confirmed_at IS NOT NULL AS confirmed FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.id = $1 AND m.role = 'manager' AND m.status = 'active' AND u.status = 'active' FOR UPDATE OF m`,
    [membershipId],
  );
  if (!to) throw restaurantsChanged();
  // Another manager may have chosen this PIN. It must not open a shared screen as the owner, so they choose a new one.
  await tx.query(`UPDATE memberships SET role = 'owner', pin_hash = NULL, version = version + 1 WHERE id = $1`, [to.id]);
  await tx.query(
    `UPDATE sessions SET revoked_at = now(), revoked_reason = 'access_changed' WHERE user_id = $1 AND kind = 'pin' AND revoked_at IS NULL
       AND device_id IN (SELECT id FROM devices WHERE business_id = $2)`,
    [to.user_id, businessId],
  );
  await tx.query('UPDATE location_grants SET revoked_at = now() WHERE membership_id = $1 AND revoked_at IS NULL', [to.id]);
  await tx.query(
    `INSERT INTO location_grants (business_id, membership_id, location_id, permissions, created_by) SELECT business_id, $2, id, $3, $4 FROM locations WHERE business_id = $1 AND status = 'active'`,
    [businessId, to.id, [...PERMISSIONS], by],
  );
  return { email: to.email, confirmed: to.confirmed };
}

export async function deleteAccount(
  deps: AuthDeps,
  session: SessionInfo,
  input: { proof: Proof; restaurants: RestaurantChoice[] },
  language: Language,
): Promise<{ deleted: true }> {
  own(session);
  const holds = await prove(deps, session, input.proof);
  const act = () =>
    withTx(deps.pool, { businessId: null }, async (tx) => {
      // The places first, then the people, in the order in which everything else takes them.
      const all = await restaurantsOf(tx, session.userId);
      const mine = all.filter((r) => r.role === 'owner');
      const choices = new Map(input.restaurants.map((c) => [c.businessId, c]));
      const real = mine.filter((r) => !r.demo);
      if (choices.size !== real.length || choices.size !== input.restaurants.length || real.some((r) => !choices.has(r.businessId))) throw restaurantsChanged();
      const places: Array<{ businessId: string; locationId: string }> = [];
      for (const r of [...mine].sort((a, b) => a.businessId.localeCompare(b.businessId))) {
        await place(tx, r.businessId);
        const rows = await tx.query<{ location_id: string }>('SELECT location_id FROM location_runtime WHERE business_id = $1 ORDER BY location_id FOR UPDATE', [r.businessId]);
        places.push(...rows.rows.map((l) => ({ businessId: r.businessId, locationId: l.location_id })));
      }
      await tx.query('SELECT auth_hold_person($1)', [session.userId]);
      await stillSignedIn(tx, session);
      await holds(tx);
      // What was read before the places were held may have changed since.
      const which = (list: typeof all) => JSON.stringify(list.map((r) => [r.businessId, r.role]));
      if (which(await restaurantsOf(tx, session.userId)) !== which(all)) throw restaurantsChanged();
      const newOwners: Array<{ email: string; restaurant: string }> = [];
      for (const r of mine) {
        await place(tx, r.businessId);
        const choice = choices.get(r.businessId);
        const handed = choice?.action === 'hand_over';
        await tx.query(
          `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_label, action, object_type, object_id, detail)
           SELECT business_id, id, $2, $3, $4, 'business', $1::uuid::text, $5 FROM locations WHERE business_id = $1::uuid AND status = 'active'`,
          [
            r.businessId,
            session.userId,
            session.userName,
            handed ? 'business.handed_over' : 'business.closed',
            JSON.stringify(handed ? { membershipId: choice.membershipId } : {}),
          ],
        );
        if (handed) {
          const to = await handOver(tx, r.businessId, choice.membershipId, session.userId);
          if (to.confirmed) newOwners.push({ email: to.email, restaurant: r.name });
        } else await close(tx, r.businessId);
      }
      // Where they only worked, the owner can see why somebody is gone.
      for (const r of all.filter((x) => x.role !== 'owner')) {
        await place(tx, r.businessId);
        const rows = await tx.query<{ location_id: string }>(
          `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_label, action, object_type, object_id, detail)
           SELECT business_id, location_id, $2, $3, 'access.member.left', 'membership', $1::uuid::text, '{}' FROM location_grants WHERE membership_id = $1::uuid AND revoked_at IS NULL
           RETURNING location_id`,
          [r.membershipId, session.userId, session.userName],
        );
        places.push(...rows.rows.map((l) => ({ businessId: r.businessId, locationId: l.location_id })));
      }
      await tx.query('SELECT auth_end_person($1)', [session.userId]);
      return { places, newOwners };
    });
  let done: Awaited<ReturnType<typeof act>>;
  for (let attempt = 1; ; attempt++) {
    try {
      done = await act();
      break;
    } catch (e) {
      if (isRetryable(e) && attempt < 3) continue;
      // Sent twice at once: the other one did it.
      if (!(await direct(deps.pool).maybeOne(`SELECT 1 FROM users WHERE id = $1 AND status = 'active'`, [session.userId]))) throw accountDeleted();
      throw e;
    }
  }
  if (session.emailConfirmed) post(deps, { to: session.email, kind: 'account_deleted', language });
  for (const o of done.newOwners) post(deps, { to: o.email, kind: 'now_owner', language, restaurant: o.restaurant });
  for (const p of done.places) await announceAccess(deps, p.businessId, p.locationId, { area: 'grants', userId: session.userId, revoked: true });
  return { deleted: true };
}
