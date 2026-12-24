// The location transaction: every operational change at a location commits through here.
// Lock order is always: location_runtime row → affected order/run/attempt rows → ingredient
// balances sorted by id. Domain effects, reservations, journal, balances, audit, command receipt
// and ordered events commit together or not at all. No provider/network call happens inside.

import { isRetryable, type Pool, type Tx, withTx } from '../db/pool.ts';
import { conflict, RelayError, unavailable } from '../errors.ts';

export interface Actor {
  userId: string | null;
  deviceId: string | null;
  label: string;
  requestId: string | null;
}

export interface PendingEvent {
  type: string;
  /** null = location-wide audience (expediter/management); otherwise the stations that may see the content. */
  stationIds?: string[] | null;
  audience?: 'kitchen' | 'management';
  orderId?: string | null;
  payload?: Record<string, unknown>;
}

export interface LocationCtx {
  tx: Tx;
  businessId: string;
  locationId: string;
  epoch: number;
  actor: Actor;
  commandId: string | null;
  now: string;
  /** Allocate the next location sequence (shared by events and stock movements). */
  nextSeq(): number;
  currentSeq(): number;
  emit(e: PendingEvent): void;
  audit(action: string, objectType: string, objectId: string | null, detail?: Record<string, unknown>, reason?: string | null): void;
  /** Test-only fault injection point; a no-op unless a fault hook is installed. */
  fault(point: string): void;
  /** Run once after the handler and before events/audit are written (keyed, in registration order). */
  defer(key: string, fn: () => Promise<void>): void;
  /** Per-transaction scratch space for helpers (locked balances, dirty orders). */
  bag: Map<string, unknown>;
}

export interface LocationTxResult<T> {
  value: T;
  epoch: number;
  lastSequence: number;
  committedAt: string;
}

export interface LocationTxDeps {
  pool: Pool;
  /** Optional hook called at named points inside the transaction; throwing forces a rollback. */
  faultHook?: ((point: string) => void) | null;
  /** Called after commit with the highest committed sequence (recovery authority acknowledgment). */
  onCommitted?: ((locationId: string, businessId: string, epoch: number, sequence: number) => Promise<void>) | null;
}

export interface LocationTxOptions {
  businessId: string;
  locationId: string;
  actor: Actor;
  commandId?: string | null;
  /** Rejects with AUTHORITY_EPOCH_MISMATCH when the caller's epoch is stale. */
  expectedEpoch?: number | null;
  /** Recovery commands run while the location is in recovery; everything else is refused. */
  allowInRecovery?: boolean;
}

const MAX_ATTEMPTS = 4;

export async function runLocationTx<T>(deps: LocationTxDeps, opts: LocationTxOptions, fn: (ctx: LocationCtx) => Promise<T>): Promise<LocationTxResult<T>> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const out = await withTx(deps.pool, { businessId: opts.businessId, locationId: opts.locationId }, async (tx) => {
        const rt = await tx.maybeOne('SELECT authority_mode, authority_epoch, status, last_sequence, writer_id FROM location_runtime WHERE location_id = $1 FOR UPDATE', [
          opts.locationId,
        ]);
        if (!rt) throw new RelayError(404, 'NOT_FOUND', 'Location was not found.');
        if (opts.expectedEpoch != null && opts.expectedEpoch !== rt.authority_epoch) {
          throw conflict('AUTHORITY_EPOCH_MISMATCH', 'This device is out of date with the location authority. Reload before acting.', {
            currentAuthorityEpoch: rt.authority_epoch,
          });
        }
        if (rt.status === 'recovery' && !opts.allowInRecovery) {
          throw unavailable('LOCATION_IN_RECOVERY', 'This location is in recovery. A manager must reconcile uncertain work before service resumes.');
        }
        let seq: number = rt.last_sequence;
        const events: Array<PendingEvent & { sequence: number }> = [];
        const audits: Array<[string, string, string | null, Record<string, unknown>, string | null]> = [];
        const deferred = new Map<string, () => Promise<void>>();
        const nowRow = await tx.one<{ now: string }>('SELECT clock_timestamp() AS now');
        const ctx: LocationCtx = {
          tx,
          businessId: opts.businessId,
          locationId: opts.locationId,
          epoch: rt.authority_epoch,
          actor: opts.actor,
          commandId: opts.commandId ?? null,
          now: nowRow.now,
          nextSeq: () => ++seq,
          currentSeq: () => seq,
          emit: (e) => {
            events.push({ ...e, sequence: ++seq });
          },
          audit: (action, objectType, objectId, detail = {}, reason = null) => {
            audits.push([action, objectType, objectId, detail, reason]);
          },
          fault: (point) => deps.faultHook?.(point),
          defer: (key, f) => {
            if (!deferred.has(key)) deferred.set(key, f);
          },
          bag: new Map(),
        };
        const value = await fn(ctx);
        // Deferred steps may register further steps (e.g. balance flush raising an exception event).
        for (let pass = 0; pass < 5 && deferred.size > 0; pass++) {
          const batch = [...deferred.entries()];
          deferred.clear();
          for (const [, f] of batch) await f();
        }
        for (const e of events) {
          await tx.query(
            `INSERT INTO location_events (business_id, location_id, authority_epoch, sequence, event_type, station_ids, audience, order_id, command_id, payload)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
              opts.businessId,
              opts.locationId,
              rt.authority_epoch,
              e.sequence,
              e.type,
              e.stationIds ?? null,
              e.audience ?? 'kitchen',
              e.orderId ?? null,
              opts.commandId ?? null,
              JSON.stringify(e.payload ?? {}),
            ],
          );
        }
        for (const [action, objectType, objectId, detail, reason] of audits) {
          await tx.query(
            `INSERT INTO audit_events (business_id, location_id, actor_user_id, actor_device_id, actor_label, action, object_type, object_id, reason, detail, request_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              opts.businessId,
              opts.locationId,
              opts.actor.userId,
              opts.actor.deviceId,
              opts.actor.label,
              action,
              objectType,
              objectId,
              reason,
              JSON.stringify(detail),
              opts.actor.requestId,
            ],
          );
        }
        if (seq !== rt.last_sequence) {
          await tx.query('UPDATE location_runtime SET last_sequence = $2, version = version + 1 WHERE location_id = $1', [opts.locationId, seq]);
        }
        ctx.fault('before-commit');
        return { value, epoch: rt.authority_epoch as number, lastSequence: seq, committedAt: nowRow.now };
      });
      if (deps.onCommitted) await deps.onCommitted(opts.locationId, opts.businessId, out.epoch, out.lastSequence);
      return out;
    } catch (err) {
      lastErr = err;
      // Bounded retry of serialization/deadlock failures; every retry re-runs all checks from scratch.
      if (isRetryable(err) && attempt < MAX_ATTEMPTS) {
        await new Promise((r) => setTimeout(r, 15 * attempt + Math.floor(Math.random() * 20)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

export function cursorOf(locationId: string, epoch: number, sequence: number): string {
  return `${locationId}:${epoch}:${sequence}`;
}

export function parseCursor(cursor: string): { locationId: string; epoch: number; sequence: number } | null {
  const m = cursor.match(/^([0-9a-f-]{36}):(\d+):(\d+)$/);
  if (!m) return null;
  return { locationId: m[1] as string, epoch: Number(m[2]), sequence: Number(m[3]) };
}
