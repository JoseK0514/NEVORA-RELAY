// POS connection commands. Provider calls happen in `prepare`, before the location transaction;
// the transaction only records what was learned. Connected, mapped and verified are distinct states.
import { randomBytes } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { type CanonicalOrderSnapshot, ProviderAuthError, type ProviderMenuSnapshot, ProviderUnavailableError } from '../../contracts/provider.ts';
import { withTx } from '../../db/pool.ts';
import type { Scope } from '../../domain/permissions.ts';
import { conflict, notFound, RelayError, unprocessable } from '../../errors.ts';
import { sealSecret } from '../crypto.ts';
import { isDemo } from '../demo.ts';
import { openException, resolveExceptionByKey } from '../exceptions.ts';
import { type AppDeps, type CommandCtx, defineHandler } from '../executor.ts';
import { enqueueJob, loadCredentials } from '../integration.ts';
import { applyOrderRevision } from '../order-apply.ts';

const Id = Type.String({ format: 'uuid' });
const obj = <T extends Record<string, any>>(p: T) => Type.Object(p, { additionalProperties: false });

function providerFailure(e: unknown): never {
  if (e instanceof ProviderAuthError) throw unprocessable('PROVIDER_AUTH_FAILED', 'The POS rejected these credentials. Nothing was saved.');
  if (e instanceof ProviderUnavailableError) throw new RelayError(503, 'PROVIDER_UNAVAILABLE', 'The POS could not be reached. Try again.', {}, true);
  throw e;
}

async function scopedConnection(deps: AppDeps, scope: Scope, connectionId: string) {
  return withTx(deps.pool, { businessId: scope.businessId, locationId: scope.locationId }, async (tx) => {
    const row = await tx.maybeOne('SELECT * FROM pos_connections WHERE id = $1', [connectionId]);
    if (!row) throw notFound('POS connection');
    if (row.status === 'disconnected') throw conflict('CONNECTION_DISCONNECTED', 'This POS connection was disconnected.');
    const adapter = deps.services.adapters[row.provider];
    if (!adapter) throw unprocessable('PROVIDER_UNSUPPORTED', `No adapter is installed for “${row.provider}”.`);
    const creds = await loadCredentials(tx, deps.config, row.secret_ref);
    return {
      row,
      adapter,
      conn: {
        connectionId,
        externalMerchantId: row.external_merchant_id as string,
        externalLocationId: row.external_location_id as string | null,
        credentials: { apiKey: creds.apiKey },
      },
    };
  });
}

/**
 * The provider's locations for this location's connection, so a manager can choose which one
 * this kitchen serves. Asked from the provider each time; nothing is stored.
 */
export async function providerLocations(
  deps: AppDeps,
  scope: Scope,
): Promise<{ connectionId: string | null; mappedLocationId: string | null; locations: Array<{ externalLocationId: string; name: string }> }> {
  const row = await withTx(deps.pool, { businessId: scope.businessId, locationId: scope.locationId }, (tx) =>
    tx.maybeOne<{ id: string }>(`SELECT id FROM pos_connections WHERE location_id = $1 AND status <> 'disconnected'`, [scope.locationId]),
  );
  if (!row) return { connectionId: null, mappedLocationId: null, locations: [] };
  const { adapter, conn } = await scopedConnection(deps, scope, row.id);
  try {
    return { connectionId: row.id, mappedLocationId: conn.externalLocationId, locations: await adapter.listLocations(conn) };
  } catch (e) {
    providerFailure(e);
  }
}

/**
 * The menu and orders at this location follow the POS location, not the connection that brought them.
 *
 * When the same POS location is connected again, what earlier connections left here moves to the new
 * one: items keep their recipe and stations, an order that changes later is found instead of cooked
 * twice, and unfinished intake work can be retried. When it is another POS location, the earlier
 * items stay for the orders made from them, but no longer count as this kitchen's menu.
 *
 * Runs under the location lock, once the new connection knows its POS location. Repeating it changes
 * nothing. Returns whether the menu changed.
 */
async function continueFromEarlier(ctx: CommandCtx, connectionId: string): Promise<boolean> {
  const earlier = await ctx.tx.query<{ id: string }>(
    `SELECT o.id FROM pos_connections o JOIN pos_connections c ON c.id = $1
     WHERE o.location_id = $2 AND o.id <> c.id AND o.status = 'disconnected' AND o.provider = c.provider
       AND o.external_merchant_id = c.external_merchant_id AND o.external_location_id = c.external_location_id
     ORDER BY o.created_at DESC`,
    [connectionId, ctx.locationId],
  );
  let changed = 0;
  // Newest first, so that the most recent recipe and stations win where two connections had the same item.
  for (const from of earlier.rows) {
    const p = [from.id, connectionId];
    const move = async (table: string, same: string) =>
      (
        await ctx.tx.query(
          `UPDATE ${table} o SET connection_id = $2 WHERE o.connection_id = $1 AND NOT EXISTS (SELECT 1 FROM ${table} n WHERE n.connection_id = $2 AND ${same})`,
          p,
        )
      ).rowCount ?? 0;
    changed += await move('menu_items', 'n.external_item_id = o.external_item_id AND n.external_variation_id = o.external_variation_id');
    changed += await move('menu_modifiers', 'n.external_modifier_id = o.external_modifier_id');
    await move('commercial_orders', 'n.external_order_id = o.external_order_id');
    await move('provider_inbox', 'n.provider_event_id = o.provider_event_id');
    await move('reconciliation_cursors', 'n.resource_type = o.resource_type');
    // An item imported a second time starts empty: it takes over what was set up on the first one.
    // Only from items still in use, so this happens once and never undoes a later choice.
    await ctx.tx.query(
      `UPDATE menu_items n SET recipe_id = o.recipe_id, station_ids = o.station_ids, quantity_kind = o.quantity_kind, routing_version = n.routing_version + 1, mapping_updated_at = now()
       FROM menu_items o WHERE o.connection_id = $1 AND n.connection_id = $2 AND n.external_item_id = o.external_item_id AND n.external_variation_id = o.external_variation_id
         AND o.active AND o.mapping_updated_at IS NOT NULL AND n.mapping_updated_at IS NULL`,
      p,
    );
  }
  for (const table of ['menu_items', 'menu_modifiers'])
    changed += (await ctx.tx.query(`UPDATE ${table} SET active = false WHERE location_id = $1 AND connection_id <> $2 AND active`, [ctx.locationId, connectionId])).rowCount ?? 0;
  return changed > 0;
}

export const connect = defineHandler({
  type: 'pos.connect',
  schema: obj({
    provider: Type.Literal('simulated'),
    /** Omit all three to have the development simulator create a fresh synthetic merchant. */
    merchantId: Type.Optional(Type.String({ minLength: 3, maxLength: 60 })),
    apiKey: Type.Optional(Type.String({ minLength: 8, maxLength: 200 })),
    signingSecret: Type.Optional(Type.String({ minLength: 8, maxLength: 200 })),
  }),
  permissions: ['pos.manage'],
  async prepare(deps, scope, p) {
    const adapter = deps.services.adapters[p.provider];
    if (!adapter) throw unprocessable('PROVIDER_UNSUPPORTED', `No adapter is installed for “${p.provider}”.`);
    const endpointId = `ep_${randomBytes(18).toString('base64url')}`;
    const webhookUrl = `${deps.config.apiBaseUrl}/api/v1/ingress/${endpointId}`;
    let creds: { merchantId: string; apiKey: string; signingSecret: string };
    if (p.merchantId && p.apiKey && p.signingSecret) {
      creds = { merchantId: p.merchantId, apiKey: p.apiKey, signingSecret: p.signingSecret };
    } else if (!p.merchantId && !p.apiKey && !p.signingSecret) {
      if (!deps.services.simulator) throw unprocessable('SIMULATOR_UNAVAILABLE', 'The Simulated POS is only available in a development environment.');
      try {
        creds = await deps.services.simulator.provision(`Synthetic restaurant ${scope.businessId.slice(0, 8)}`, webhookUrl);
      } catch (e) {
        throw new RelayError(503, 'PROVIDER_UNAVAILABLE', `The Simulated POS is not running: ${(e as Error).message}`, {}, true);
      }
    } else {
      throw unprocessable('INCOMPLETE_CREDENTIALS', 'Enter the merchant ID, API key and signing secret together.');
    }
    // Credentials are proven against the provider before anything is stored.
    let locations: Array<{ externalLocationId: string; name: string }>;
    try {
      locations = await adapter.listLocations({ connectionId: 'pending', externalMerchantId: creds.merchantId, externalLocationId: null, credentials: { apiKey: creds.apiKey } });
    } catch (e) {
      providerFailure(e);
    }
    if (p.merchantId && deps.services.simulator) await deps.services.simulator.registerWebhook(creds.merchantId, webhookUrl).catch(() => {});
    return { endpointId, creds, locations, capabilityVersion: adapter.capabilities().interfaceVersion };
  },
  async handle(ctx, p, prep) {
    if (await isDemo(ctx)) throw conflict('DEMO_RESTAURANT', 'A POS can’t be connected to the demo restaurant. Set up your own restaurant first.');
    const active = await ctx.tx.maybeOne(`SELECT id FROM pos_connections WHERE location_id = $1 AND status <> 'disconnected'`, [ctx.locationId]);
    if (active) throw conflict('CONNECTION_EXISTS', 'This location already has a POS connection. Disconnect it first.');
    const secretRef = `sec_${randomBytes(12).toString('hex')}`;
    await ctx.tx.query('INSERT INTO provider_secrets (business_id, ref, ciphertext) VALUES ($1, $2, $3)', [
      ctx.businessId,
      secretRef,
      sealSecret(ctx.deps.config.secretStoreKey, JSON.stringify({ apiKey: prep.creds.apiKey, signingSecret: prep.creds.signingSecret })),
    ]);
    const row = await ctx.tx.one<{ id: string }>(
      `INSERT INTO pos_connections (business_id, location_id, provider, display_name, endpoint_id, external_merchant_id, secret_ref, capability_version)
       VALUES ($1,$2,$3,'Simulated POS',$4,$5,$6,$7) RETURNING id`,
      [ctx.businessId, ctx.locationId, p.provider, prep.endpointId, prep.creds.merchantId, secretRef, prep.capabilityVersion],
    );
    ctx.emit({ type: 'integration.changed', audience: 'management', payload: { connectionId: row.id } });
    ctx.audit('pos.connected', 'pos_connection', row.id, { provider: p.provider, externalMerchantId: prep.creds.merchantId });
    return { connectionId: row.id, status: 'connected', locations: prep.locations };
  },
});

export const mapLocation = defineHandler({
  type: 'pos.mapLocation',
  schema: obj({ connectionId: Id, externalLocationId: Type.String({ minLength: 1, maxLength: 120 }) }),
  permissions: ['pos.manage'],
  async prepare(deps, scope, p) {
    const { adapter, conn } = await scopedConnection(deps, scope, p.connectionId);
    try {
      const locations = await adapter.listLocations(conn);
      const match = locations.find((l) => l.externalLocationId === p.externalLocationId);
      if (!match) throw unprocessable('UNKNOWN_PROVIDER_LOCATION', 'That POS location does not belong to this merchant.');
      return match;
    } catch (e) {
      providerFailure(e);
    }
  },
  async handle(ctx, p, match) {
    const row = await ctx.tx.maybeOne('SELECT id, status, external_location_id FROM pos_connections WHERE id = $1 FOR UPDATE', [p.connectionId]);
    if (!row) throw notFound('POS connection');
    if (row.status === 'disconnected') throw conflict('CONNECTION_DISCONNECTED', 'This POS connection was disconnected.');
    if (row.external_location_id && row.external_location_id !== p.externalLocationId) {
      const orders = await ctx.tx.maybeOne('SELECT 1 FROM commercial_orders WHERE connection_id = $1 LIMIT 1', [p.connectionId]);
      if (orders) throw conflict('MAPPING_IN_USE', 'Orders were already received for the current mapping. Disconnect and reconnect to map a different POS location.');
    }
    try {
      // "Mapped" means the pairing is recorded. It becomes "verified" only when an order has actually arrived through it.
      await ctx.tx.query(`UPDATE pos_connections SET external_location_id = $2, external_location_name = $3, status = 'mapped', last_error = NULL WHERE id = $1`, [
        p.connectionId,
        p.externalLocationId,
        match.name,
      ]);
    } catch (e) {
      if ((e as { code?: string }).code === '23505') throw conflict('PROVIDER_LOCATION_TAKEN', 'That POS location is already connected to another RELAY location.');
      throw e;
    }
    if (await continueFromEarlier(ctx, p.connectionId)) ctx.emit({ type: 'config.changed', audience: 'management', payload: { area: 'menu' } });
    ctx.emit({ type: 'integration.changed', audience: 'management', payload: { connectionId: p.connectionId } });
    ctx.audit('pos.location.mapped', 'pos_connection', p.connectionId, { externalLocationId: p.externalLocationId, name: match.name });
    return { connectionId: p.connectionId, status: 'mapped', externalLocationName: match.name };
  },
});

export const importMenu = defineHandler({
  type: 'pos.importMenu',
  schema: obj({ connectionId: Id }),
  permissions: ['pos.manage', 'config.manage'],
  async prepare(deps, scope, p): Promise<ProviderMenuSnapshot> {
    const { adapter, conn } = await scopedConnection(deps, scope, p.connectionId);
    try {
      return await adapter.fetchMenu(conn);
    } catch (e) {
      providerFailure(e);
    }
  },
  async handle(ctx, p, menu) {
    const conn = await ctx.tx.maybeOne('SELECT status, external_location_id FROM pos_connections WHERE id = $1 FOR UPDATE', [p.connectionId]);
    if (!conn) throw notFound('POS connection');
    // Disconnected while the menu was being fetched: its items must not come back into the menu.
    if (conn.status === 'disconnected') throw conflict('CONNECTION_DISCONNECTED', 'This POS connection was disconnected.');
    // Also here, for a location that was connected again before earlier items were carried over.
    if (conn.external_location_id) await continueFromEarlier(ctx, p.connectionId);
    let added = 0;
    for (const i of menu.items) {
      const r = await ctx.tx.one<{ inserted: boolean }>(
        `INSERT INTO menu_items (business_id, location_id, connection_id, external_item_id, external_variation_id, name, variation_name, quantity_kind, source_revision, category)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         ON CONFLICT (connection_id, external_item_id, external_variation_id) DO UPDATE SET name = EXCLUDED.name, variation_name = EXCLUDED.variation_name, source_revision = EXCLUDED.source_revision,
           category = EXCLUDED.category, active = true
         RETURNING (xmax = 0) AS inserted`,
        [ctx.businessId, ctx.locationId, p.connectionId, i.externalItemId, i.externalVariationId, i.name, i.variationName, i.quantityKind, menu.revision, i.category ?? null],
      );
      if (r.inserted) added++;
    }
    for (const m of menu.modifiers) {
      await ctx.tx.query(
        `INSERT INTO menu_modifiers (business_id, location_id, connection_id, external_modifier_id, name, group_name) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (connection_id, external_modifier_id) DO UPDATE SET name = EXCLUDED.name, group_name = EXCLUDED.group_name, active = true`,
        [ctx.businessId, ctx.locationId, p.connectionId, m.externalModifierId, m.name, m.groupName],
      );
    }
    // Items the POS no longer lists stay for history but stop being offered for mapping.
    await ctx.tx.query('UPDATE menu_items SET active = false WHERE connection_id = $1 AND source_revision IS DISTINCT FROM $2', [p.connectionId, menu.revision]);
    ctx.emit({ type: 'config.changed', audience: 'management', payload: { area: 'menu' } });
    ctx.audit('pos.menu.imported', 'pos_connection', p.connectionId, { items: menu.items.length, modifiers: menu.modifiers.length, added });
    return { connectionId: p.connectionId, items: menu.items.length, modifiers: menu.modifiers.length, added };
  },
});

export const disconnect = defineHandler({
  type: 'pos.disconnect',
  schema: obj({ connectionId: Id, reason: Type.String({ minLength: 3, maxLength: 300 }) }),
  permissions: ['pos.manage'],
  async handle(ctx, p) {
    const row = await ctx.tx.maybeOne('SELECT id, status FROM pos_connections WHERE id = $1 FOR UPDATE', [p.connectionId]);
    if (!row) throw notFound('POS connection');
    if (await isDemo(ctx)) throw conflict('DEMO_RESTAURANT', 'The demo restaurant keeps its sample orders. Start it over if you want a fresh one.');
    // New events stop being accepted. Orders and history already received stay exactly as they are.
    await ctx.tx.query(`UPDATE pos_connections SET status = 'disconnected' WHERE id = $1`, [p.connectionId]);
    await resolveExceptionByKey(ctx, `connection-degraded:${p.connectionId}`, 'disconnected', p.reason);
    ctx.emit({ type: 'integration.changed', audience: 'management', payload: { connectionId: p.connectionId } });
    ctx.audit('pos.disconnected', 'pos_connection', p.connectionId, {}, p.reason);
    return { connectionId: p.connectionId, status: 'disconnected' };
  },
});

export const reconcile = defineHandler({
  type: 'pos.reconcile',
  schema: obj({ connectionId: Id }),
  permissions: ['pos.manage', 'exceptions.manage'],
  async handle(ctx, p) {
    const row = await ctx.tx.maybeOne('SELECT id, status FROM pos_connections WHERE id = $1 FOR UPDATE', [p.connectionId]);
    if (!row) throw notFound('POS connection');
    if (!['mapped', 'verified', 'degraded'].includes(row.status)) throw conflict('CONNECTION_NOT_READY', 'Choose the POS location for this connection first.');
    await enqueueJob(ctx.tx, {
      businessId: ctx.businessId,
      locationId: ctx.locationId,
      type: 'reconcile',
      dedupeKey: `reconcile:${p.connectionId}:cmd:${ctx.commandId}`,
      payload: { connectionId: p.connectionId },
      maxAttempts: 3,
    });
    ctx.audit('pos.reconcile.requested', 'pos_connection', p.connectionId);
    return { connectionId: p.connectionId, queued: true };
  },
});

export const retryJob = defineHandler({
  type: 'pos.retryJob',
  schema: obj({ jobId: Id }),
  permissions: ['exceptions.manage'],
  async handle(ctx, p) {
    // Fix and reprocess: failed intake work is retried from its stored payload after the cause is fixed.
    const job = await ctx.tx.maybeOne('SELECT id, state, type, payload FROM jobs WHERE id = $1 AND business_id = $2 AND location_id = $3 FOR UPDATE', [
      p.jobId,
      ctx.businessId,
      ctx.locationId,
    ]);
    if (!job) throw notFound('Job');
    if (job.state !== 'needs_review') throw conflict('JOB_NOT_FAILED', 'This work is not waiting for review.');
    await ctx.tx.query(`UPDATE jobs SET state = 'pending', attempts = 0, next_run_at = now(), finished_at = NULL WHERE id = $1`, [p.jobId]);
    if (job.type === 'ingest') await ctx.tx.query(`UPDATE provider_inbox SET processing_state = 'pending', outcome = NULL WHERE id = $1`, [job.payload.inboxId]);
    // A previous manual disposition stays in history. Restore a visible follow-up on retry.
    const prior = await ctx.tx.maybeOne(
      "SELECT status, detail FROM operational_exceptions WHERE location_id = $1 AND business_id = $2 AND dedupe_key = $3 ORDER BY (status = 'open') DESC, created_at DESC LIMIT 1",
      [ctx.locationId, ctx.businessId, `job:${job.id}`],
    );
    if (prior?.status !== 'open')
      await openException(ctx, {
        type: job.type === 'ingest' ? 'ORDER_INTAKE_FAILED' : 'RECONCILIATION_FAILED',
        dedupeKey: `job:${job.id}`,
        sourceType: 'job',
        sourceId: job.id,
        detail: { reference: prior?.detail?.reference },
        summary: job.type === 'ingest' ? 'Waiting for the POS order update.' : 'Waiting for the check for missed tickets.',
      });
    ctx.emit({ type: 'integration.changed', audience: 'management', payload: { jobId: job.id } });
    ctx.audit('pos.job.retried', 'job', p.jobId, { type: job.type });
    return { jobId: p.jobId, state: 'pending' };
  },
});

export const reprocessOrder = defineHandler({
  type: 'orders.reprocess',
  schema: obj({ orderId: Id }),
  permissions: ['exceptions.manage', 'kitchen.resolve'],
  async handle(ctx, p) {
    const order = await ctx.tx.maybeOne(
      'SELECT o.id, o.connection_id, r.normalized_snapshot FROM commercial_orders o JOIN order_revisions r ON r.id = o.current_revision_id WHERE o.id = $1',
      [p.orderId],
    );
    if (!order) throw notFound('Order');
    // Re-derive kitchen work from the stored current revision after a mapping, recipe or routing fix.
    const result = await applyOrderRevision(ctx, order.connection_id, order.normalized_snapshot as CanonicalOrderSnapshot, 'reprocess');
    ctx.audit('orders.reprocessed', 'order', p.orderId, { status: result.status });
    return { orderId: p.orderId, status: result.status };
  },
});

export const integrationHandlers = [connect, mapLocation, importMenu, disconnect, reconcile, retryJob, reprocessOrder];
