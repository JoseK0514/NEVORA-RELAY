// Team, grants and device enrollment. Permissions are granted explicitly per person and location;
// nobody receives access by default, and a grant can never exceed the role's ceiling or the grantor's own access.
import { Type } from '@sinclair/typebox';
import { type DeviceMode, PERMISSIONS, type Permission, pinPermissions, ROLE_CEILING, ROLE_DEFAULTS, type Role } from '../../domain/permissions.ts';
import { conflict, forbidden, notFound, unprocessable } from '../../errors.ts';
import { checkPin } from '../auth.ts';
import { hashSecret, hashToken, newCode, normalizeCode } from '../crypto.ts';
import { type CommandCtx, defineHandler, SHOWN_ONCE } from '../executor.ts';

const Id = Type.String({ format: 'uuid' });
const obj = <T extends Record<string, any>>(p: T) => Type.Object(p, { additionalProperties: false });
const PermissionList = Type.Array(Type.Union(PERMISSIONS.map((p) => Type.Literal(p))), { uniqueItems: true, maxItems: PERMISSIONS.length });
const StationList = Type.Union([Type.Array(Id, { uniqueItems: true, maxItems: 20 }), Type.Null()]);
const InviteRole = Type.Union([Type.Literal('manager'), Type.Literal('kitchen'), Type.Literal('expediter'), Type.Literal('support')]);

function checkGrant(ctx: CommandCtx, role: Role, permissions: Permission[]): void {
  const ceiling = new Set(ROLE_CEILING[role]);
  const over = permissions.filter((p) => !ceiling.has(p));
  if (over.length > 0) throw unprocessable('ROLE_CEILING_EXCEEDED', `A ${role} cannot hold: ${over.join(', ')}.`, { permissions: over });
  // No privilege escalation: you can only hand out access you hold yourself.
  const missing = permissions.filter((p) => !ctx.scope.permissions.has(p));
  if (missing.length > 0) throw forbidden('PERMISSION_DENIED', `You cannot grant access you do not have: ${missing.join(', ')}.`, { permissions: missing });
}

async function checkStations(ctx: CommandCtx, stationIds: string[] | null | undefined): Promise<void> {
  if (!stationIds || stationIds.length === 0) return;
  const ok = await ctx.tx.one<{ n: number }>(`SELECT count(*)::int AS n FROM stations WHERE id = ANY($1::uuid[]) AND location_id = $2 AND status = 'active'`, [
    stationIds,
    ctx.locationId,
  ]);
  if (ok.n !== stationIds.length) throw unprocessable('UNKNOWN_STATION', 'One of those stations does not exist at this location.');
}

export const invite = defineHandler({
  type: 'access.invite',
  schema: obj({
    displayName: Type.String({ minLength: 1, maxLength: 120 }),
    email: Type.String({ minLength: 3, maxLength: 254 }),
    role: InviteRole,
    permissions: Type.Optional(PermissionList),
    stationIds: Type.Optional(StationList),
    /** Required for support access: why, and for how long. */
    reason: Type.Optional(Type.String({ minLength: 10, maxLength: 300 })),
    accessHours: Type.Optional(Type.Integer({ minimum: 1, maximum: 72 })),
  }),
  permissions: ['team.manage'],
  async handle(ctx, p) {
    const role = p.role as Role;
    const displayName = p.displayName.trim();
    if (!displayName) throw unprocessable('INVALID_NAME', 'Enter the person’s name.');
    const email = p.email.trim().toLowerCase();
    if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email)) throw unprocessable('INVALID_EMAIL', 'Enter a valid email address.');
    const permissions = (p.permissions ?? ROLE_DEFAULTS[role]) as Permission[];
    if (role === 'support') {
      // Diagnostic access is limited, reasoned, expiring and audited — never standing access.
      if (!p.reason || !p.accessHours) throw unprocessable('SUPPORT_GRANT_INCOMPLETE', 'Support access needs a reason and an end time of at most 72 hours.');
      if (permissions.length === 0) permissions.push('diagnostics.view');
    } else if (permissions.length === 0) {
      throw unprocessable('NO_PERMISSIONS', 'Choose at least one thing this person may do.');
    }
    checkGrant(ctx, role, permissions);
    await checkStations(ctx, p.stationIds);
    const dup = await ctx.tx.maybeOne(
      `SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1 AND m.status = 'active'
         AND EXISTS (SELECT 1 FROM location_grants g WHERE g.membership_id = m.id AND g.location_id = $2 AND g.revoked_at IS NULL)`,
      [email, ctx.locationId],
    );
    if (dup) throw conflict('ALREADY_MEMBER', 'This person already has access to this location. Edit their access instead.');
    // One person has one role in a restaurant, whichever of its locations they work at.
    const other = await ctx.tx.maybeOne<{ role: string }>(
      `SELECT m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.email = $1 AND m.status = 'active' AND m.role <> $2 AND (m.role = 'owner' OR auth_works_elsewhere(m.id, $3))`,
      [email, role, ctx.locationId],
    );
    if (other) throw conflict('ROLE_DIFFERS', 'This person has a different role at another location. Invite them with the same role.', { role: other.role });
    await ctx.tx.query(`UPDATE invitations SET revoked_at = now() WHERE location_id = $1 AND email = $2 AND redeemed_at IS NULL AND revoked_at IS NULL`, [ctx.locationId, email]);
    const code = newCode();
    const row = await ctx.tx.one<{ id: string; expires_at: string }>(
      `INSERT INTO invitations (business_id, location_id, code_hash, display_name, email, role, permissions, station_ids, grant_reason, grant_expires_at, expires_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, CASE WHEN $10::int IS NULL THEN NULL ELSE now() + make_interval(hours => $10::int) END, now() + interval '72 hours', $11)
       RETURNING id, expires_at`,
      [
        ctx.businessId,
        ctx.locationId,
        hashToken(normalizeCode(code)),
        displayName,
        email,
        role,
        permissions,
        p.stationIds ?? null,
        p.reason ?? null,
        p.accessHours ?? null,
        ctx.scope.userId,
      ],
    );
    ctx.emit({ type: 'access.changed', audience: 'management', payload: { area: 'invitations' } });
    ctx.audit('access.invitation.created', 'invitation', row.id, { role, permissions, stationIds: p.stationIds ?? null, accessHours: p.accessHours ?? null }, p.reason ?? null);
    // Nothing is sent. The inviter passes the code on in person; it is shown once and stored only as a hash.
    return { invitationId: row.id, expiresAt: row.expires_at, [SHOWN_ONCE]: { code } };
  },
});

export const revokeInvitation = defineHandler({
  type: 'access.revokeInvitation',
  schema: obj({ invitationId: Id }),
  permissions: ['team.manage'],
  async handle(ctx, p) {
    const inv = await ctx.tx.maybeOne('SELECT id, redeemed_at, revoked_at FROM invitations WHERE id = $1 FOR UPDATE', [p.invitationId]);
    if (!inv) throw notFound('Invitation');
    if (inv.redeemed_at) throw conflict('INVITATION_USED', 'This invitation was already used. Remove the person’s access instead.');
    await ctx.tx.query('UPDATE invitations SET revoked_at = coalesce(revoked_at, now()) WHERE id = $1', [p.invitationId]);
    ctx.emit({ type: 'access.changed', audience: 'management', payload: { area: 'invitations' } });
    ctx.audit('access.invitation.revoked', 'invitation', p.invitationId);
    return { invitationId: p.invitationId };
  },
});

async function targetMember(ctx: CommandCtx, membershipId: string): Promise<Record<string, any>> {
  const m = await ctx.tx.maybeOne('SELECT m.id, m.user_id, m.role, m.status, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.id = $1 FOR UPDATE OF m', [
    membershipId,
  ]);
  if (!m) throw notFound('Team member');
  if (m.role === 'owner') throw forbidden('OWNER_PROTECTED', 'The owner’s access cannot be changed here.');
  if (m.id === ctx.scope.membershipId) throw forbidden('SELF_CHANGE', 'You cannot change your own access.');
  return m;
}

/**
 * People are looked after where they work: someone at another location of the restaurant is not
 * found here. A manager without full team access looks after kitchen and pass staff only.
 */
async function checkMayManage(ctx: CommandCtx, member: { id: string; role: string }): Promise<void> {
  const here = await ctx.tx.maybeOne('SELECT 1 FROM location_grants WHERE membership_id = $1 AND location_id = $2 AND revoked_at IS NULL', [member.id, ctx.locationId]);
  if (!here) throw notFound('Team member');
  if (ctx.scope.permissions.has('team.manage')) return;
  if (member.role !== 'kitchen' && member.role !== 'expediter') throw forbidden('PERMISSION_DENIED', 'You can do this for kitchen and pass staff only. Ask the owner.');
}

export const updateGrant = defineHandler({
  type: 'access.updateGrant',
  schema: obj({ membershipId: Id, permissions: PermissionList, stationIds: Type.Optional(StationList) }),
  permissions: ['team.manage'],
  async handle(ctx, p) {
    const m = await targetMember(ctx, p.membershipId);
    if (m.status !== 'active') throw conflict('MEMBER_REVOKED', 'This person no longer has access. Invite them again.');
    await checkMayManage(ctx, m as never);
    const permissions = p.permissions as Permission[];
    if (permissions.length === 0) throw unprocessable('NO_PERMISSIONS', 'Choose at least one permission, or remove the person’s access.');
    checkGrant(ctx, m.role, permissions);
    await checkStations(ctx, p.stationIds);
    const prior = await ctx.tx.maybeOne(
      'SELECT id, reason, expires_at, permissions FROM location_grants WHERE membership_id = $1 AND location_id = $2 AND revoked_at IS NULL FOR UPDATE',
      [p.membershipId, ctx.locationId],
    );
    if (prior) await ctx.tx.query('UPDATE location_grants SET revoked_at = now() WHERE id = $1', [prior.id]);
    await ctx.tx.query(
      `INSERT INTO location_grants (business_id, membership_id, location_id, permissions, station_ids, reason, expires_at, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [ctx.businessId, p.membershipId, ctx.locationId, permissions, p.stationIds ?? null, prior?.reason ?? null, prior?.expires_at ?? null, ctx.scope.userId],
    );
    // Invitations and codes made with more than they have now could hand it on.
    const less = ((prior?.permissions ?? []) as Permission[]).some((had) => !permissions.includes(had));
    const ended = less ? (await ctx.tx.one<{ n: number }>('SELECT auth_end_openings($1, $2, $3) AS n', [m.user_id, ctx.businessId, ctx.locationId])).n : 0;
    if (ended > 0) ctx.emit({ type: 'access.changed', audience: 'management', payload: { area: 'invitations' } });
    // Connected clients re-read their session; the new scope applies to their very next request.
    ctx.emit({ type: 'access.changed', payload: { area: 'grants', userId: m.user_id } });
    ctx.audit('access.grant.updated', 'membership', p.membershipId, {
      permissions,
      stationIds: p.stationIds ?? null,
      member: m.display_name,
      ...(less ? { invitationsEnded: ended } : {}),
    });
    return { membershipId: p.membershipId };
  },
});

export const revokeMember = defineHandler({
  type: 'access.revokeMember',
  schema: obj({ membershipId: Id, reason: Type.String({ minLength: 3, maxLength: 300 }) }),
  permissions: ['team.manage', 'team.kitchen'],
  async handle(ctx, p) {
    const m = await targetMember(ctx, p.membershipId);
    await checkMayManage(ctx, m as never);
    // What they opened for others ends with them, or they could come back in through it.
    const stillHere = (await ctx.tx.one('SELECT auth_works_elsewhere($1, $2) AS elsewhere', [p.membershipId, ctx.locationId])).elsewhere;
    const { n: invitationsEnded } = await ctx.tx.one<{ n: number }>('SELECT auth_end_openings($1, $2, $3) AS n', [m.user_id, ctx.businessId, stillHere ? ctx.locationId : null]);
    if (stillHere) {
      // They still work at another location of this restaurant: only this one ends. Their screens
      // here are signed out, and their own sign-in no longer opens this location.
      const left = await ctx.tx.query('UPDATE location_grants SET revoked_at = now() WHERE membership_id = $1 AND location_id = $2 AND revoked_at IS NULL RETURNING id', [
        p.membershipId,
        ctx.locationId,
      ]);
      if (left.rowCount === 0) throw notFound('Team member');
      const here = await ctx.tx.query(
        `UPDATE sessions s SET revoked_at = now(), revoked_reason = 'access_revoked' WHERE s.user_id = $1 AND s.revoked_at IS NULL
           AND EXISTS (SELECT 1 FROM devices d WHERE d.id = s.device_id AND d.location_id = $2) RETURNING s.id`,
        [m.user_id, ctx.locationId],
      );
      ctx.emit({ type: 'access.changed', payload: { area: 'grants', userId: m.user_id, revoked: true } });
      ctx.audit(
        'access.member.revoked',
        'membership',
        p.membershipId,
        { member: m.display_name, sessionsEnded: here.rowCount, invitationsEnded, stillAtAnotherLocation: true },
        p.reason,
      );
      return { membershipId: p.membershipId, sessionsEnded: here.rowCount, stillAtAnotherLocation: true };
    }
    await ctx.tx.query(`UPDATE memberships SET status = 'revoked', revoked_at = now(), pin_hash = NULL, version = version + 1 WHERE id = $1`, [p.membershipId]);
    await ctx.tx.query('UPDATE location_grants SET revoked_at = now() WHERE membership_id = $1 AND revoked_at IS NULL', [p.membershipId]);
    // Revocation is immediate: from this transaction on, no session of this person reaches this
    // restaurant. Sessions on its shared devices end. The person's own sign-in ends too, unless it
    // still opens another restaurant, which is not this one's to take away.
    const elsewhere = await ctx.tx.maybeOne(`SELECT 1 FROM auth_memberships($1) WHERE status = 'active' AND business_id <> $2 LIMIT 1`, [m.user_id, ctx.businessId]);
    const ended = await ctx.tx.query(
      `UPDATE sessions s SET revoked_at = now(), revoked_reason = 'access_revoked' WHERE s.user_id = $1 AND s.revoked_at IS NULL
         AND ($2 OR EXISTS (SELECT 1 FROM auth_device(NULL, s.device_id) d WHERE d.business_id = $3)) RETURNING s.id`,
      [m.user_id, elsewhere === null, ctx.businessId],
    );
    ctx.emit({ type: 'access.changed', payload: { area: 'grants', userId: m.user_id, revoked: true } });
    ctx.audit('access.member.revoked', 'membership', p.membershipId, { member: m.display_name, sessionsEnded: ended.rowCount, invitationsEnded }, p.reason);
    return { membershipId: p.membershipId, sessionsEnded: ended.rowCount, stillAtAnotherLocation: false };
  },
});

export const setPin = defineHandler({
  type: 'access.setPin',
  schema: obj({ membershipId: Type.Optional(Id), pin: Type.String({ minLength: 4, maxLength: 8 }) }),
  permissions: null,
  async handle(ctx, p) {
    // A PIN opens every shared device as its owner. Whoever picks up an unlocked kitchen screen must
    // not be able to choose it.
    if (ctx.scope.deviceId) {
      const d = await ctx.tx.maybeOne<{ mode: DeviceMode }>('SELECT mode FROM devices WHERE id = $1', [ctx.scope.deviceId]);
      if (d?.mode !== 'manager') throw forbidden('PERMISSION_DENIED', 'A PIN can’t be changed on a shared kitchen screen. Ask a manager to set a new one.');
    }
    const target = p.membershipId ?? ctx.scope.membershipId;
    if (target !== ctx.scope.membershipId) {
      if (!ctx.scope.permissions.has('team.manage') && !ctx.scope.permissions.has('team.kitchen'))
        throw forbidden('PERMISSION_DENIED', 'Only a manager can reset someone else’s PIN.');
      const m = await ctx.tx.maybeOne('SELECT id, role, status FROM memberships WHERE id = $1', [target]);
      if (!m) throw notFound('Team member');
      if (m.role === 'owner') throw forbidden('OWNER_PROTECTED', 'The owner sets their own PIN.');
      await checkMayManage(ctx, m as never);
      if (m.status !== 'active') throw conflict('MEMBER_REVOKED', 'This person no longer has access. Invite them again.');
      // The PIN is the person's at every location: it would open the others' screens as well.
      const theirs = await ctx.tx.one<{ all: boolean }>('SELECT auth_looks_after_everywhere($1, $2, $3) AS all', [ctx.scope.userId, target, pinPermissions(m.role)]);
      if (!theirs.all)
        throw forbidden('WORKS_ELSEWHERE', 'This person also works at a location you don’t manage, and their PIN opens the screens there too. Ask the owner to set it.');
    }
    checkPin(p.pin);
    await ctx.tx.query('UPDATE memberships SET pin_hash = $2, version = version + 1 WHERE id = $1', [target, await hashSecret(p.pin)]);
    // The old PIN stops working everywhere: whoever used it to unlock one of this restaurant's shared
    // devices is signed out there. The session making the change stays.
    const ended = await ctx.tx.query(
      `UPDATE sessions s SET revoked_at = now(), revoked_reason = 'locked' FROM memberships m
       WHERE m.id = $1 AND s.user_id = m.user_id AND s.kind = 'pin' AND s.revoked_at IS NULL AND s.id <> $2
         AND EXISTS (SELECT 1 FROM auth_device(NULL, s.device_id) d WHERE d.business_id = $3) RETURNING s.id`,
      [target, ctx.scope.sessionId, ctx.businessId],
    );
    ctx.emit({ type: 'access.changed', payload: { area: 'grants' } });
    ctx.audit('access.pin.set', 'membership', target, { self: target === ctx.scope.membershipId, sessionsEnded: ended.rowCount });
    return { membershipId: target };
  },
});

export const createEnrollment = defineHandler({
  type: 'access.createEnrollment',
  schema: obj({
    label: Type.String({ minLength: 1, maxLength: 60 }),
    mode: Type.Union([Type.Literal('station'), Type.Literal('expediter'), Type.Literal('manager')]),
    stationIds: Type.Optional(Type.Array(Id, { uniqueItems: true, maxItems: 20 })),
  }),
  permissions: ['devices.manage'],
  async handle(ctx, p) {
    const label = p.label.trim();
    if (!label) throw unprocessable('INVALID_NAME', 'Enter a name for the device.');
    const stationIds = p.mode === 'station' ? (p.stationIds ?? []) : [];
    if (p.mode === 'station' && stationIds.length === 0) throw unprocessable('STATION_REQUIRED', 'Choose the station this tablet works for.');
    await checkStations(ctx, stationIds);
    const code = newCode();
    const row = await ctx.tx.one<{ id: string; expires_at: string }>(
      `INSERT INTO device_enrollments (business_id, location_id, code_hash, label, mode, station_ids, expires_at, created_by)
       VALUES ($1,$2,$3,$4,$5,$6, now() + interval '15 minutes', $7) RETURNING id, expires_at`,
      [ctx.businessId, ctx.locationId, hashToken(normalizeCode(code)), label, p.mode, stationIds, ctx.scope.userId],
    );
    ctx.emit({ type: 'access.changed', audience: 'management', payload: { area: 'devices' } });
    ctx.audit('access.enrollment.created', 'device_enrollment', row.id, { label, mode: p.mode, stationIds });
    return { enrollmentId: row.id, expiresAt: row.expires_at, [SHOWN_ONCE]: { code } };
  },
});

export const revokeDevice = defineHandler({
  type: 'access.revokeDevice',
  schema: obj({ deviceId: Id }),
  permissions: ['devices.manage'],
  async handle(ctx, p) {
    const d = await ctx.tx.maybeOne('SELECT id, label, status FROM devices WHERE id = $1 FOR UPDATE', [p.deviceId]);
    if (!d) throw notFound('Device');
    await ctx.tx.query(`UPDATE devices SET status = 'revoked', revoked_at = coalesce(revoked_at, now()) WHERE id = $1`, [p.deviceId]);
    const ended = await ctx.tx.query(`UPDATE sessions SET revoked_at = now(), revoked_reason = 'device_revoked' WHERE device_id = $1 AND revoked_at IS NULL RETURNING id`, [
      p.deviceId,
    ]);
    ctx.emit({ type: 'access.changed', payload: { area: 'devices', deviceId: p.deviceId, revoked: true } });
    ctx.audit('access.device.revoked', 'device', p.deviceId, { label: d.label, sessionsEnded: ended.rowCount });
    return { deviceId: p.deviceId, sessionsEnded: ended.rowCount };
  },
});

/**
 * A way back in for someone who signs in with a password and forgot it. Only the owner makes the
 * code, and gives it to them in person; nothing is sent. The password itself is chosen by the
 * person, who is signed out everywhere else when they use it.
 */
export const createPasswordReset = defineHandler({
  type: 'access.createPasswordReset',
  schema: obj({ membershipId: Id }),
  permissions: ['business.manage'],
  async handle(ctx, p) {
    const m = await targetMember(ctx, p.membershipId);
    if (m.status !== 'active') throw conflict('MEMBER_REVOKED', 'This person no longer has access. Invite them again.');
    await checkMayManage(ctx, m as never);
    if (m.role === 'kitchen' || m.role === 'expediter') throw unprocessable('USES_A_PIN', 'Kitchen and pass staff use a PIN. Set a new PIN instead.');
    const elsewhere = await ctx.tx.one<{ elsewhere: boolean }>('SELECT auth_account_elsewhere($1, $2) AS elsewhere', [m.user_id, ctx.businessId]);
    if (elsewhere.elsewhere) throw conflict('ACCOUNT_NOT_YOURS', 'This person’s account is not used only here, so its password cannot be changed from here.');
    await ctx.tx.query('UPDATE password_resets SET revoked_at = now() WHERE membership_id = $1 AND redeemed_at IS NULL AND revoked_at IS NULL', [p.membershipId]);
    const code = newCode();
    const row = await ctx.tx.one<{ id: string; expires_at: string }>(
      `INSERT INTO password_resets (business_id, location_id, membership_id, user_id, code_hash, expires_at, created_by)
       VALUES ($1,$2,$3,$4,$5, now() + interval '1 hour', $6) RETURNING id, expires_at`,
      [ctx.businessId, ctx.locationId, p.membershipId, m.user_id, hashToken(normalizeCode(code)), ctx.scope.userId],
    );
    ctx.audit('access.password_reset.created', 'membership', p.membershipId, { member: m.display_name });
    return { membershipId: p.membershipId, expiresAt: row.expires_at, [SHOWN_ONCE]: { code } };
  },
});

export const accessHandlers = [invite, revokeInvitation, updateGrant, revokeMember, setPin, createPasswordReset, createEnrollment, revokeDevice];
