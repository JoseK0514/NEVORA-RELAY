// Command executor: authorize → validate → (optional provider prepare, outside any transaction)
// → location transaction with receipt lookup → handler → receipt. An identical authorized replay
// returns the original outcome; a reused ID with different content is rejected.
import { createHash } from 'node:crypto';
import { FormatRegistry, type Static, type TSchema } from '@sinclair/typebox';
import { TypeCompiler } from '@sinclair/typebox/compiler';
import type { Config } from '../config.ts';
import type { PosAdapter } from '../contracts/provider.ts';
import { type Pool, withTx } from '../db/pool.ts';
import { QuantityError } from '../domain/decimal.ts';
import type { Permission, Scope } from '../domain/permissions.ts';
import { UnitError } from '../domain/units.ts';
import { badRequest, conflict, forbidden, notFound, RelayError, unauthorized, unprocessable } from '../errors.ts';
import { cursorOf, type LocationCtx, type LocationTxDeps, runLocationTx } from './location-tx.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
if (!FormatRegistry.Has('uuid')) FormatRegistry.Set('uuid', (v) => UUID.test(v));

export interface AppDeps extends LocationTxDeps {
  pool: Pool;
  config: Config;
  services: Services;
}

/** Ports to the outside world, resolved outside transactions. Filled in by the composition root. */
export interface Services {
  adapters: Record<string, PosAdapter>;
  /** Development and verification only. Absent in any other environment. */
  simulator?: {
    provision(name: string, webhookUrl: string): Promise<{ merchantId: string; apiKey: string; signingSecret: string }>;
    registerWebhook(merchantId: string, webhookUrl: string): Promise<void>;
  };
}

export interface CommandCtx extends LocationCtx {
  scope: Scope;
  deps: AppDeps;
}

export interface HandlerDef<S extends TSchema = TSchema, P = unknown> {
  type: string;
  schema: S;
  /** Any one of these permissions authorizes the command; null means any active member of the location. */
  permissions: Permission[] | null;
  allowInRecovery?: boolean;
  /** Network/provider work. Runs before the transaction and never holds it open. */
  prepare?: (deps: AppDeps, scope: Scope, payload: Static<S>) => Promise<P>;
  handle: (ctx: CommandCtx, payload: Static<S>, prepared: P) => Promise<Record<string, unknown>>;
}

/**
 * A handler may return one-time secrets (a pairing or invitation code) under this key. They are
 * returned to the first caller only and never stored in the receipt, so a replay cannot reveal them.
 */
export const SHOWN_ONCE = 'shownOnce';

export function defineHandler<S extends TSchema, P = undefined>(h: HandlerDef<S, P>): HandlerDef<S, P> {
  return h;
}

const registry = new Map<string, { def: HandlerDef<any, any>; check: ReturnType<typeof TypeCompiler.Compile> }>();

export function registerHandlers(defs: Array<HandlerDef<any, any>>): void {
  for (const def of defs) {
    if (registry.has(def.type)) throw new Error(`duplicate handler ${def.type}`);
    registry.set(def.type, { def, check: TypeCompiler.Compile(def.schema) });
  }
}

export function commandTypes(): string[] {
  return [...registry.keys()].sort();
}

export function commandSchemas(): Array<{ type: string; schema: TSchema; permissions: Permission[] | null }> {
  return [...registry.values()].map((r) => ({ type: r.def.type, schema: r.def.schema, permissions: r.def.permissions }));
}

export interface CommandEnvelope {
  commandId: string;
  type: string;
  authorityEpoch?: number | null;
  payload: unknown;
}

export interface CommandReceipt {
  commandId: string;
  type: string;
  status: 'APPLIED';
  replayed: boolean;
  authority: { mode: string; epoch: number };
  committedAt: string;
  eventCursor: string;
  result: Record<string, unknown>;
}

export function requestHash(type: string, payload: unknown): string {
  const canonical = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object') {
      return Object.fromEntries(
        Object.keys(v as object)
          .sort()
          .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return createHash('sha256')
    .update(JSON.stringify(canonical({ type, payload })))
    .digest('hex');
}

const COMMAND_ID = /^[A-Za-z0-9_.:-]{8,80}$/;

export async function executeCommand(deps: AppDeps, scope: Scope, env: CommandEnvelope): Promise<CommandReceipt> {
  if (typeof env.commandId !== 'string' || !COMMAND_ID.test(env.commandId)) throw badRequest('INVALID_COMMAND_ID', 'commandId must be 8-80 URL-safe characters.');
  const entry = registry.get(env.type);
  if (!entry) throw badRequest('UNKNOWN_COMMAND', `Unknown command type "${env.type}".`);
  const { def, check } = entry;
  if (!check.Check(env.payload)) {
    const first = [...check.Errors(env.payload)][0];
    throw badRequest('INVALID_PAYLOAD', `Invalid ${env.type} payload${first ? `: ${first.path || '/'} ${first.message}` : '.'}`);
  }
  if (def.permissions && !def.permissions.some((p) => scope.permissions.has(p))) {
    throw forbidden('PERMISSION_DENIED', 'Your access does not allow this action at this location.', { required: def.permissions });
  }
  const hash = requestHash(env.type, env.payload);
  // A replay must not repeat provider work; check for a committed receipt before preparing.
  const prior = await findReceipt(deps, scope, env.commandId);
  if (prior) return replay(prior, hash, scope);
  const prepared = def.prepare ? await def.prepare(deps, scope, env.payload as never) : undefined;

  const out = await runLocationTx(
    deps,
    {
      businessId: scope.businessId,
      locationId: scope.locationId,
      actor: { userId: scope.userId, deviceId: scope.deviceId, label: scope.userName, requestId: scope.requestId },
      commandId: env.commandId,
      expectedEpoch: env.authorityEpoch ?? null,
      allowInRecovery: def.allowInRecovery ?? false,
    },
    async (lctx) => {
      // Re-verify current authority inside the transaction: session, membership and device may have been revoked.
      const live = await lctx.tx.maybeOne(
        `SELECT m.status AS membership_status, s.revoked_at, s.locked_at, s.expires_at < now() AS expired,
                (SELECT d.status FROM devices d WHERE d.id = s.device_id) AS device_status, auth_has_location(m.id, $3) AS here
         FROM sessions s JOIN memberships m ON m.user_id = s.user_id AND m.id = $2 WHERE s.id = $1`,
        [scope.sessionId, scope.membershipId, scope.locationId],
      );
      if (live && !live.revoked_at && !live.expired && !scope.deviceId && (live.membership_status !== 'active' || !live.here)) {
        // Removed from this place a moment ago, but still signed in: the same answer as the next request gets.
        throw notFound('Location');
      }
      if (!live || live.revoked_at || live.expired || live.membership_status !== 'active' || !live.here || (scope.deviceId && live.device_status !== 'active')) {
        throw unauthorized('SESSION_REVOKED', 'Your access changed. Sign in again.');
      }
      if (live.locked_at) throw new RelayError(423, 'SESSION_LOCKED', 'This device is locked. Unlock to continue.');
      const existing = await lctx.tx.maybeOne('SELECT * FROM command_receipts WHERE location_id = $1 AND command_id = $2', [scope.locationId, env.commandId]);
      if (existing) return { replayRow: existing };
      const ctx: CommandCtx = Object.assign(lctx, { scope, deps });
      let result: Record<string, unknown>;
      try {
        result = await def.handle(ctx, env.payload as never, prepared as never);
      } catch (err) {
        // Invalid quantities and units are user input problems, not server faults.
        if (err instanceof QuantityError) throw unprocessable('INVALID_QUANTITY', err.message);
        if (err instanceof UnitError) throw unprocessable(err.code, err.message);
        throw err;
      }
      ctx.fault('after-handler');
      // Receipt, effects and events commit together; it is written last so it records the final sequence.
      const { [SHOWN_ONCE]: shownOnce, ...stored } = result;
      if (shownOnce !== undefined) stored.shownOnceWithheld = true;
      ctx.defer('receipt', () => insertReceipt(ctx, env.type, hash, stored));
      return { result };
    },
  );

  if ('replayRow' in out.value && out.value.replayRow) return replay(out.value.replayRow, hash, scope);
  const receipt: CommandReceipt = {
    commandId: env.commandId,
    type: env.type,
    status: 'APPLIED',
    replayed: false,
    authority: { mode: 'central', epoch: out.epoch },
    committedAt: out.committedAt,
    eventCursor: cursorOf(scope.locationId, out.epoch, out.lastSequence),
    result: out.value.result ?? {},
  };
  return receipt;
}

async function insertReceipt(ctx: CommandCtx, type: string, hash: string, result: Record<string, unknown>): Promise<void> {
  await ctx.tx.query(
    // committed_at is the same instant the first caller is told, so a replay is identical to the original.
    `INSERT INTO command_receipts (business_id, location_id, command_id, command_type, request_hash, actor_user_id, actor_device_id, status, result, authority_epoch, event_sequence, committed_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'APPLIED',$8,$9,$10,$11)`,
    [ctx.businessId, ctx.locationId, ctx.commandId, type, hash, ctx.scope.userId, ctx.scope.deviceId, JSON.stringify(result), ctx.epoch, ctx.currentSeq(), ctx.now],
  );
}

async function findReceipt(deps: AppDeps, scope: Scope, commandId: string): Promise<Record<string, any> | null> {
  return withTx(deps.pool, { businessId: scope.businessId, locationId: scope.locationId }, (tx) =>
    tx.maybeOne('SELECT * FROM command_receipts WHERE location_id = $1 AND command_id = $2', [scope.locationId, commandId]),
  );
}

function replay(row: Record<string, any>, hash: string, scope: Scope): CommandReceipt {
  if (row.request_hash !== hash) {
    throw conflict('IDEMPOTENCY_KEY_REUSED', 'This command ID was already used for a different request. Nothing was changed.', { commandId: row.command_id });
  }
  return receiptFromRow(row, scope.locationId, true);
}

export function receiptFromRow(row: Record<string, any>, locationId: string, replayed: boolean): CommandReceipt {
  return {
    commandId: row.command_id,
    type: row.command_type,
    status: 'APPLIED',
    replayed,
    authority: { mode: 'central', epoch: row.authority_epoch },
    committedAt: row.committed_at,
    eventCursor: cursorOf(locationId, row.authority_epoch, row.event_sequence ?? 0),
    result: row.result,
  };
}
