// Provider delivery pipeline: authenticated ingress → durable inbox → leased jobs → adapter →
// canonical snapshot → location transaction. Reconciliation feeds the same apply path.
import { createHash, randomUUID } from 'node:crypto';
import { TypeCompiler } from '@sinclair/typebox/compiler';
import type { Config } from '../config.ts';
import {
  type CanonicalOrderSnapshot,
  type PosAdapter,
  ProviderAuthError,
  type ScopedConnection,
  CanonicalOrderSnapshot as SnapshotSchema,
  WebhookRejected,
} from '../contracts/provider.ts';
import { direct, type Pool, type Tx, withTx } from '../db/pool.ts';
import { RelayError, unauthorized } from '../errors.ts';
import { openSecret } from './crypto.ts';
import { openException, resolveExceptionByKey } from './exceptions.ts';
import { type LocationTxDeps, runLocationTx } from './location-tx.ts';
import { applyOrderRevision } from './order-apply.ts';

export interface IntegrationDeps extends LocationTxDeps {
  pool: Pool;
  config: Config;
  adapters: Record<string, PosAdapter>;
}

const snapshotCheck = TypeCompiler.Compile(SnapshotSchema);

export interface StoredCredentials {
  apiKey: string;
  signingSecret: string;
}

export class CredentialsGone extends Error {}

export async function loadCredentials(tx: Tx, config: Config, secretRef: string): Promise<StoredCredentials> {
  const row = await tx.maybeOne('SELECT ciphertext FROM provider_secrets WHERE ref = $1', [secretRef]);
  if (!row) throw new CredentialsGone('provider credentials are missing');
  return JSON.parse(openSecret(config.secretStoreKey, row.ciphertext)) as StoredCredentials;
}

export async function enqueueJob(
  tx: Tx,
  job: { businessId: string; locationId: string; type: string; dedupeKey: string; payload: Record<string, unknown>; delaySeconds?: number; maxAttempts?: number },
): Promise<boolean> {
  const r = await tx.query(
    `INSERT INTO jobs (business_id, location_id, type, dedupe_key, payload, next_run_at, max_attempts)
     VALUES ($1,$2,$3,$4,$5, now() + make_interval(secs => $6), $7) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [job.businessId, job.locationId, job.type, job.dedupeKey, JSON.stringify(job.payload), job.delaySeconds ?? 0, job.maxAttempts ?? 5],
  );
  return r.rowCount === 1;
}

/**
 * Webhook ingress. Authenticates the raw bytes, persists the event and its job in one transaction,
 * and only then acknowledges. No kitchen or stock work happens in the request.
 */
export async function acceptWebhook(
  deps: IntegrationDeps,
  endpointId: string,
  rawBody: Buffer,
  headers: Record<string, string | string[] | undefined>,
): Promise<{ accepted: true; duplicate: boolean }> {
  const ep = await direct(deps.pool).maybeOne('SELECT * FROM integration_endpoint($1)', [endpointId]);
  // Unknown endpoints and bad signatures answer identically.
  const reject = () => unauthorized('WEBHOOK_REJECTED', 'Webhook rejected.');
  if (!ep || ep.status === 'disconnected' || ep.status === 'invalid') throw reject();
  const adapter = deps.adapters[ep.provider];
  if (!adapter) throw reject();
  return withTx(deps.pool, { businessId: ep.business_id, locationId: ep.location_id }, async (tx) => {
    // The restaurant was closed a moment ago, and its key to the POS went with it.
    const creds = await loadCredentials(tx, deps.config, ep.secret_ref).catch((e) => {
      throw e instanceof CredentialsGone ? reject() : e;
    });
    let event: ReturnType<PosAdapter['verifyWebhook']>;
    try {
      event = adapter.verifyWebhook({ rawBody, headers }, creds.signingSecret);
    } catch (e) {
      if (e instanceof WebhookRejected) throw reject();
      throw e;
    }
    // The signed payload must belong to the merchant and location this endpoint was mapped to.
    if (event.externalMerchantId !== ep.external_merchant_id || (ep.external_location_id && event.externalLocationId !== ep.external_location_id)) throw reject();
    const digest = createHash('sha256').update(rawBody).digest('hex');
    const ins = await tx.maybeOne<{ id: string }>(
      `INSERT INTO provider_inbox (business_id, location_id, connection_id, provider_event_id, event_type, external_order_id, digest, raw_payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (connection_id, provider_event_id) DO NOTHING RETURNING id`,
      [ep.business_id, ep.location_id, ep.connection_id, event.providerEventId, event.eventType, event.externalOrderId, digest, rawBody.toString('utf8')],
    );
    await tx.query('UPDATE pos_connections SET last_event_at = now() WHERE id = $1', [ep.connection_id]);
    if (!ins) return { accepted: true as const, duplicate: true };
    await enqueueJob(tx, {
      businessId: ep.business_id,
      locationId: ep.location_id,
      type: 'ingest',
      dedupeKey: `ingest:${ep.connection_id}:${event.providerEventId}`,
      payload: { inboxId: ins.id },
    });
    return { accepted: true as const, duplicate: false };
  });
}

/** Nothing for a connection that was ended: there is nobody to ask, and its key may be gone. */
async function connectionFor(
  deps: IntegrationDeps,
  businessId: string,
  locationId: string,
  connectionId: string,
): Promise<{ row: Record<string, any>; conn: ScopedConnection; adapter: PosAdapter } | null> {
  return withTx(deps.pool, { businessId, locationId }, async (tx) => {
    const row = await tx.maybeOne('SELECT * FROM pos_connections WHERE id = $1', [connectionId]);
    if (!row) throw new Error('connection no longer exists');
    if (row.status === 'disconnected') return null;
    const adapter = deps.adapters[row.provider];
    if (!adapter) throw new Error(`no adapter for provider ${row.provider}`);
    const creds = await loadCredentials(tx, deps.config, row.secret_ref);
    return {
      row,
      adapter,
      conn: { connectionId, externalMerchantId: row.external_merchant_id, externalLocationId: row.external_location_id, credentials: { apiKey: creds.apiKey } },
    };
  });
}

const SYSTEM_ACTOR = { userId: null, deviceId: null, label: 'POS intake', requestId: null };

async function applySnapshot(
  deps: IntegrationDeps,
  c: { businessId: string; locationId: string; connectionId: string },
  snap: CanonicalOrderSnapshot,
  source: 'webhook' | 'reconciliation',
  mark?: (ctx: { tx: Tx }, status: string) => Promise<void>,
) {
  if (!snapshotCheck.Check(snap)) {
    const first = [...snapshotCheck.Errors(snap)][0];
    throw new PermanentJobError(`The provider order could not be normalized: ${first?.path ?? ''} ${first?.message ?? ''}`.trim());
  }
  return runLocationTx(deps, { businessId: c.businessId, locationId: c.locationId, actor: SYSTEM_ACTOR }, async (ctx) => {
    const conn = await ctx.tx.one('SELECT status, external_merchant_id, external_location_id FROM pos_connections WHERE id = $1 FOR UPDATE', [c.connectionId]);
    if (conn.status === 'disconnected') throw new PermanentJobError('The POS connection was disconnected.');
    if (snap.externalMerchantId !== conn.external_merchant_id || snap.externalLocationId !== conn.external_location_id) {
      throw new PermanentJobError('The order belongs to a different POS location than this connection is mapped to.');
    }
    const result = await applyOrderRevision(ctx, c.connectionId, snap, source);
    // The first order applied end to end proves the mapping; until then the connection is only "mapped".
    if (conn.status === 'mapped' || conn.status === 'degraded') {
      await ctx.tx.query(`UPDATE pos_connections SET status = 'verified', verified_at = coalesce(verified_at, now()), last_error = NULL WHERE id = $1`, [c.connectionId]);
      await resolveExceptionByKey(ctx, `connection-degraded:${c.connectionId}`, 'recovered', 'The POS connection is delivering orders again.');
      ctx.emit({ type: 'integration.changed', audience: 'management', payload: { connectionId: c.connectionId } });
    }
    if (mark) await mark(ctx, result.status);
    return result;
  });
}

/** A failure that retrying cannot fix; the job goes straight to review. */
export class PermanentJobError extends Error {}

async function ingest(deps: IntegrationDeps, job: JobRow): Promise<string> {
  const inbox = await withTx(deps.pool, { businessId: job.business_id, locationId: job.location_id }, (tx) =>
    tx.maybeOne('SELECT * FROM provider_inbox WHERE id = $1', [job.payload.inboxId]),
  );
  if (!inbox) throw new PermanentJobError('The inbox record for this job is missing.');
  if (inbox.processing_state !== 'pending' && inbox.processing_state !== 'failed') return `already ${inbox.processing_state}`;
  const conn = await withTx(deps.pool, { businessId: job.business_id, locationId: job.location_id }, (tx) =>
    tx.one('SELECT provider FROM pos_connections WHERE id = $1', [inbox.connection_id]),
  );
  const adapter = deps.adapters[conn.provider];
  if (!adapter) throw new PermanentJobError(`No adapter for provider ${conn.provider}.`);
  let snap: CanonicalOrderSnapshot;
  try {
    snap = adapter.normalizeOrder(JSON.parse(inbox.raw_payload).order);
  } catch (e) {
    throw new PermanentJobError(`The provider order could not be read: ${(e as Error).message}`);
  }
  deps.faultHook?.('worker-before-apply');
  const out = await applySnapshot(deps, { businessId: job.business_id, locationId: job.location_id, connectionId: inbox.connection_id }, snap, 'webhook', async (ctx, status) => {
    const state = status === 'APPLIED' ? 'applied' : status === 'DUPLICATE' ? 'duplicate' : status === 'STALE' ? 'stale' : 'failed';
    await ctx.tx.query('UPDATE provider_inbox SET processing_state = $2, outcome = $3, processed_at = now() WHERE id = $1', [inbox.id, state, status]);
  });
  if (out.value.status === 'AMBIGUOUS') throw new PermanentJobError('The POS sent conflicting versions of this order.');
  return out.value.status;
}

/** Pull orders changed since the committed cursor. Rediscovering a known revision creates nothing. */
export async function reconcileConnection(
  deps: IntegrationDeps,
  c: { businessId: string; locationId: string; connectionId: string },
): Promise<{ seen: number; applied: number; cursor: string }> {
  const connection = await connectionFor(deps, c.businessId, c.locationId, c.connectionId);
  if (!connection?.row.external_location_id || connection.row.status === 'invalid') throw new PermanentJobError('Reconnect the POS before checking for missed tickets.');
  const { conn, adapter } = connection;
  let cursor: string = await withTx(deps.pool, c, async (tx) => {
    const r = await tx.maybeOne(`SELECT committed_cursor FROM reconciliation_cursors WHERE connection_id = $1 AND resource_type = 'orders'`, [c.connectionId]);
    return r?.committed_cursor ?? '0';
  });
  let seen = 0;
  let applied = 0;
  for (let page = 0; page < 20; page++) {
    let result: Awaited<ReturnType<PosAdapter['listChangedOrders']>>;
    try {
      result = await adapter.listChangedOrders(conn, cursor);
    } catch (e) {
      await markDegraded(
        deps,
        c,
        e instanceof ProviderAuthError ? 'The POS rejected the stored credentials. Reconnect the POS.' : `The POS could not be reached: ${(e as Error).message}`,
        e instanceof ProviderAuthError,
      );
      throw e;
    }
    for (const snap of result.orders) {
      seen++;
      const out = await applySnapshot(deps, c, snap, 'reconciliation');
      if (out.value.status === 'AMBIGUOUS') throw new PermanentJobError('The POS sent conflicting versions of this order.');
      if (out.value.status === 'APPLIED') applied++;
    }
    // The cursor advances only after every order of the page is committed.
    cursor = result.nextCursor;
    await withTx(deps.pool, c, (tx) =>
      tx.query(
        `INSERT INTO reconciliation_cursors (business_id, location_id, connection_id, resource_type, committed_cursor, last_success_at) VALUES ($1,$2,$3,'orders',$4, now())
         ON CONFLICT (connection_id, resource_type) DO UPDATE SET committed_cursor = EXCLUDED.committed_cursor, last_success_at = now()`,
        [c.businessId, c.locationId, c.connectionId, cursor],
      ),
    );
    if (!result.hasMore) break;
  }
  await withTx(deps.pool, c, (tx) => tx.query('UPDATE pos_connections SET last_reconciled_at = now() WHERE id = $1', [c.connectionId]));
  return { seen, applied, cursor };
}

async function markDegraded(deps: IntegrationDeps, c: { businessId: string; locationId: string; connectionId: string }, message: string, invalid: boolean): Promise<void> {
  await runLocationTx(deps, { businessId: c.businessId, locationId: c.locationId, actor: SYSTEM_ACTOR, allowInRecovery: true }, async (ctx) => {
    const r = await ctx.tx.query(`UPDATE pos_connections SET status = $2, last_error = $3 WHERE id = $1 AND status IN ('mapped', 'verified', 'degraded') RETURNING id`, [
      c.connectionId,
      invalid ? 'invalid' : 'degraded',
      message,
    ]);
    if (r.rowCount === 0) return;
    await openException(ctx, {
      type: invalid ? 'POS_CONNECTION_INVALID' : 'POS_CONNECTION_DEGRADED',
      dedupeKey: `connection-degraded:${c.connectionId}`,
      summary: message,
      sourceType: 'pos_connection',
      sourceId: c.connectionId,
      assignedRole: 'manager',
    });
    ctx.emit({ type: 'integration.changed', audience: 'management', payload: { connectionId: c.connectionId } });
  });
}

// ---- Leased job worker ----

interface JobRow {
  id: string;
  business_id: string;
  location_id: string;
  type: string;
  payload: Record<string, any>;
  attempts: number;
  max_attempts: number;
  lease_token: string;
}

export interface WorkerOptions {
  leaseSeconds?: number;
  /** Base of the exponential backoff between retries. */
  backoffSeconds?: number;
}

/** Claim and run one due job. Returns null when nothing is runnable. */
export async function runNextJob(
  deps: IntegrationDeps,
  opts: WorkerOptions = {},
): Promise<{ id: string; type: string; outcome: 'succeeded' | 'retry_wait' | 'needs_review'; detail: string } | null> {
  const lease = randomUUID();
  const db = direct(deps.pool);
  // An expired lease makes the job claimable again, so a worker that died mid-job loses nothing.
  const job = await db.maybeOne<JobRow>(
    `UPDATE jobs SET state = 'leased', lease_token = $1, lease_until = now() + make_interval(secs => $2), attempts = attempts + 1
     WHERE id = (SELECT id FROM jobs WHERE (state IN ('pending', 'retry_wait') AND next_run_at <= now()) OR (state = 'leased' AND lease_until < now())
                 ORDER BY next_run_at, created_at FOR UPDATE SKIP LOCKED LIMIT 1)
     RETURNING id, business_id, location_id, type, payload, attempts, max_attempts, lease_token`,
    [lease, opts.leaseSeconds ?? 30],
  );
  if (!job) return null;
  const scope = { businessId: job.business_id, locationId: job.location_id, actor: SYSTEM_ACTOR, allowInRecovery: true };
  let detail: string;
  try {
    if (job.type === 'ingest') detail = await ingest(deps, job);
    else if (job.type === 'reconcile') {
      const r = await reconcileConnection(deps, { businessId: job.business_id, locationId: job.location_id, connectionId: job.payload.connectionId });
      detail = `seen ${r.seen}, applied ${r.applied}`;
    } else throw new PermanentJobError(`Unknown job type ${job.type}.`);
  } catch (err) {
    const message = (err instanceof RelayError ? `${err.code}: ${err.message}` : (err as Error).message).slice(0, 500);
    const permanent = err instanceof PermanentJobError || job.attempts >= job.max_attempts;
    if (!permanent) {
      const delay = Math.min(300, (opts.backoffSeconds ?? 2) * 2 ** (job.attempts - 1));
      await db.query(
        `UPDATE jobs SET state = 'retry_wait', next_run_at = now() + make_interval(secs => $3), last_error = $4, lease_token = NULL, lease_until = NULL WHERE id = $1 AND lease_token = $2`,
        [job.id, lease, delay, message],
      );
      return { id: job.id, type: job.type, outcome: 'retry_wait', detail: message };
    }
    // Exhausted or unfixable work is parked for a person with the reason; it is never dropped.
    // Fence both the inbox and exception with the same lease. If this transaction fails,
    // the lease expires and a replacement worker can finish it without losing the exception.
    const parked = await runLocationTx(deps, scope, async (ctx) => {
      const result = await ctx.tx.query(
        `UPDATE jobs SET state = 'needs_review', finished_at = now(), last_error = $3, lease_token = NULL, lease_until = NULL
         WHERE id = $1 AND lease_token = $2 RETURNING id`,
        [job.id, lease, message],
      );
      if (!result.rowCount) return false;
      let reference: string | undefined;
      if (job.type === 'ingest') {
        const inbox = await ctx.tx.maybeOne(
          `UPDATE provider_inbox SET processing_state = 'failed', outcome = $2, processed_at = now()
           WHERE id = $1 AND processing_state IN ('pending','failed') RETURNING raw_payload`,
          [job.payload.inboxId, message],
        );
        // A display reference helps the manager check the kitchen. Never attach a raw payload.
        try {
          const order = JSON.parse(inbox?.raw_payload ?? '{}')?.order;
          const ticket = order?.ticket ?? order?.displayReference;
          if (typeof ticket === 'string' && ticket.length <= 64) reference = ticket;
        } catch {
          // Unreadable intake must still be parked for review.
        }
      }
      await openException(ctx, {
        type: job.type === 'ingest' ? 'ORDER_INTAKE_FAILED' : 'RECONCILIATION_FAILED',
        dedupeKey: `job:${job.id}`,
        summary: job.type === 'ingest' ? `An order update from the POS could not be read: ${message}` : `The check for missed tickets failed: ${message}`,
        sourceType: 'job',
        sourceId: job.id,
        detail: { attempts: job.attempts, reference },
      });
      ctx.audit('pos.job.failed', 'job', job.id, { type: job.type, attempts: job.attempts });
      ctx.emit({ type: 'integration.changed', audience: 'management', payload: { jobId: job.id } });
      return true;
    });
    return parked.value ? { id: job.id, type: job.type, outcome: 'needs_review', detail: message } : null;
  }
  // Finalization is outside the provider-error catch. A crash here must replay the already
  // committed revision, never convert successful delivery into a fresh provider failure.
  const done = await runLocationTx(deps, scope, async (ctx) => {
    const result = await ctx.tx.query(
      `UPDATE jobs SET state = 'succeeded', finished_at = now(), lease_token = NULL, lease_until = NULL, last_error = NULL
       WHERE id = $1 AND lease_token = $2 RETURNING id`,
      [job.id, lease],
    );
    if (!result.rowCount) return false;
    const closed = await resolveExceptionByKey(ctx, `job:${job.id}`, 'reprocessed', `Worker confirmed: ${detail}`);
    if (closed) ctx.audit('pos.job.reprocessed', 'job', job.id, { type: job.type, outcome: detail });
    return true;
  });
  return done.value ? { id: job.id, type: job.type, outcome: 'succeeded', detail } : null;
}

/** Run jobs until none are due. Used by tests, the CLI and the worker loop. */
export async function drainJobs(deps: IntegrationDeps, opts: WorkerOptions = {}, limit = 500): Promise<number> {
  let n = 0;
  while (n < limit) {
    const r = await runNextJob(deps, opts);
    if (!r) break;
    n++;
  }
  return n;
}

/** Queue a reconciliation for every active connection (called on a timer by the worker). */
export async function scheduleReconciliations(deps: IntegrationDeps, slot: string): Promise<number> {
  const rows = (await direct(deps.pool).query('SELECT * FROM integration_active_connections()')).rows;
  let n = 0;
  for (const r of rows) {
    const queued = await withTx(deps.pool, { businessId: r.business_id, locationId: r.location_id }, (tx) =>
      enqueueJob(tx, {
        businessId: r.business_id,
        locationId: r.location_id,
        type: 'reconcile',
        dedupeKey: `reconcile:${r.connection_id}:${slot}`,
        payload: { connectionId: r.connection_id },
        maxAttempts: 3,
      }),
    );
    if (queued) n++;
  }
  return n;
}
