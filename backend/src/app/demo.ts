// The demo restaurant: a ready kitchen with sample orders, for showing Relay to someone and for
// training staff before a POS is connected. It is its own business, so nothing done in it can touch
// a real restaurant's stock, tickets or records. It has no staff accounts, PINs or passwords of its
// own: the person who opens it is its owner and signs in as themselves.
import { randomBytes, randomUUID } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { SAMPLE_LOCATION, sampleOrder } from '../adapters/sample.ts';
import { direct, withTx } from '../db/pool.ts';
import { PERMISSIONS, type Scope } from '../domain/permissions.ts';
import { conflict, forbidden, RelayError } from '../errors.ts';
import { type AuthDeps, accountDeleted, announceAccess, insertRestaurant, type SessionInfo } from './auth.ts';
import { sealSecret } from './crypto.ts';
import { type AppDeps, defineHandler, executeCommand } from './executor.ts';
import { enqueueJob } from './integration.ts';
import { type LocationCtx, runLocationTx } from './location-tx.ts';

export const DEMO_NAMES = { business: 'Demo restaurant', location: 'Sample kitchen' };
/** Enough tickets to feel busy; past this the board only gets harder to learn from. */
export const MAX_OPEN_SAMPLE_ORDERS = 12;

export async function isDemo(ctx: Pick<LocationCtx, 'tx' | 'businessId'>): Promise<boolean> {
  return (await ctx.tx.one<{ demo: boolean }>('SELECT demo_for IS NOT NULL AS demo FROM businesses WHERE id = $1', [ctx.businessId])).demo;
}

export async function putSampleOrder(ctx: LocationCtx): Promise<{ orderNumber: string; externalOrderId: string }> {
  // The location row is locked, so two people tapping at once get two different numbers.
  const conn = await ctx.tx.maybeOne(`SELECT id, external_merchant_id FROM pos_connections WHERE location_id = $1 AND provider = 'sample' AND status <> 'disconnected'`, [
    ctx.locationId,
  ]);
  if (!conn) throw conflict('NOT_A_DEMO_RESTAURANT', 'Sample orders can only be sent in the demo restaurant.');
  const n = await ctx.tx.one<{ sent: number; open: number }>(
    `SELECT (SELECT count(*) FROM provider_inbox WHERE connection_id = $1)::int AS sent,
            ((SELECT count(*) FROM provider_inbox WHERE connection_id = $1 AND processing_state = 'pending')
              + (SELECT count(*) FROM commercial_orders WHERE connection_id = $1 AND kitchen_state IN ('held', 'active', 'ready')))::int AS open`,
    [conn.id],
  );
  if (n.open >= MAX_OPEN_SAMPLE_ORDERS) throw conflict('SAMPLE_ORDERS_FULL', `${MAX_OPEN_SAMPLE_ORDERS} sample orders are already open. Finish one before sending another.`);
  const order = sampleOrder(conn.external_merchant_id, n.sent + 1, new Date(ctx.now).toISOString());
  const eventId = `sample_event_${n.sent + 1}`;
  const body = JSON.stringify({ order });
  const inbox = await ctx.tx.one<{ id: string }>(
    `INSERT INTO provider_inbox (business_id, location_id, connection_id, provider_event_id, event_type, external_order_id, digest, raw_payload)
     VALUES ($1,$2,$3,$4,'order.created',$5, encode(sha256(convert_to($6, 'UTF8')), 'hex'), $6) RETURNING id`,
    [ctx.businessId, ctx.locationId, conn.id, eventId, order.externalOrderId, body],
  );
  await ctx.tx.query('UPDATE pos_connections SET last_event_at = now() WHERE id = $1', [conn.id]);
  await enqueueJob(ctx.tx, {
    businessId: ctx.businessId,
    locationId: ctx.locationId,
    type: 'ingest',
    dedupeKey: `ingest:${conn.id}:${eventId}`,
    payload: { inboxId: inbox.id },
  });
  return { orderNumber: order.displayReference, externalOrderId: order.externalOrderId };
}

export const sendSampleOrder = defineHandler({
  type: 'demo.sendOrder',
  schema: Type.Object({}, { additionalProperties: false }),
  permissions: ['config.manage', 'pos.manage'],
  async handle(ctx) {
    const sent = await putSampleOrder(ctx);
    ctx.audit('demo.order.sent', 'business', ctx.businessId, { orderNumber: sent.orderNumber });
    return { orderNumber: sent.orderNumber };
  },
});

export const demoHandlers = [sendSampleOrder];

/** Everything a kitchen needs before its first ticket, set up through the same commands an owner uses. */
async function furnish(deps: AppDeps, scope: Scope): Promise<void> {
  const run = async (type: string, payload: Record<string, unknown>) => (await executeCommand(deps, scope, { commandId: randomUUID(), type, payload })).result as any;

  const secretRef = `sec_${randomBytes(12).toString('hex')}`;
  const connectionId = await withTx(deps.pool, { businessId: scope.businessId, locationId: scope.locationId }, async (tx) => {
    // The sample feed has no credentials. The sealed value is random and opens nothing.
    await tx.query('INSERT INTO provider_secrets (business_id, ref, ciphertext) VALUES ($1, $2, $3)', [
      scope.businessId,
      secretRef,
      sealSecret(deps.config.secretStoreKey, JSON.stringify({ apiKey: '', signingSecret: randomBytes(24).toString('base64url') })),
    ]);
    const row = await tx.one<{ id: string }>(
      `INSERT INTO pos_connections (business_id, location_id, provider, display_name, endpoint_id, external_merchant_id, external_location_id, external_location_name, secret_ref, capability_version, status)
       VALUES ($1,$2,'sample','Sample orders',$3,$4,$5,$6,$7,1,'mapped') RETURNING id`,
      [
        scope.businessId,
        scope.locationId,
        `ep_${randomBytes(18).toString('base64url')}`,
        `sample_${scope.locationId}`,
        SAMPLE_LOCATION.externalLocationId,
        SAMPLE_LOCATION.name,
        secretRef,
      ],
    );
    return row.id;
  });
  await run('pos.importMenu', { connectionId });

  const station: Record<string, string> = {};
  for (const label of ['Grill', 'Fryer', 'Prep', 'Pickup']) station[label] = (await run('config.createStation', { label })).stationId;

  const ing: Record<string, string> = {};
  for (const [key, name, unit, opening, low] of [
    ['beef', 'Ground beef', 'kg', '6', '1'],
    ['chicken', 'Chicken breast', 'kg', '4', '1'],
    ['buns', 'Burger buns', 'each', '40', '10'],
    ['cheese', 'Cheddar slices', 'each', '40', '10'],
    ['lettuce', 'Romaine lettuce', 'kg', '3', '0.5'],
    ['potatoes', 'Potatoes', 'kg', '10', '2'],
    ['onions', 'Onions', 'kg', '5', '1'],
    ['soda', 'Soda cans', 'each', '48', '12'],
  ] as const) {
    ing[key] = (await run('inventory.createIngredient', { name, baseUnit: unit, lowStockThreshold: low, openingQuantity: opening, openingUnit: unit })).ingredientId;
  }
  const use = (key: string, quantity: string, unit: string) => ({ ingredientId: ing[key], quantity, unit });
  const well = { externalModifierId: 'smp_well_done', effect: 'none' };
  const adjust = (id: string, key: string, quantity: string, unit: string, direction: 'add' | 'remove') => ({
    externalModifierId: id,
    effect: 'adjust',
    ...use(key, quantity, unit),
    direction,
  });
  const menu = await withTx(deps.pool, { businessId: scope.businessId, locationId: scope.locationId }, (tx) => tx.query('SELECT id, external_item_id FROM menu_items'), {
    readOnly: true,
  });
  const menuItem = (ext: string) => menu.rows.find((m) => m.external_item_id === ext)?.id as string;
  for (const d of [
    {
      ext: 'smp_burger',
      name: 'Burger',
      stations: ['Grill', 'Prep'],
      components: [use('beef', '0.150', 'kg'), use('buns', '1', 'each')],
      modifierRules: [
        adjust('smp_cheese', 'cheese', '1', 'each', 'add'),
        adjust('smp_patty', 'beef', '0.150', 'kg', 'add'),
        adjust('smp_no_bun', 'buns', '1', 'each', 'remove'),
        well,
      ],
    },
    {
      ext: 'smp_chicken',
      name: 'Chicken sandwich',
      stations: ['Grill', 'Prep'],
      components: [use('chicken', '0.180', 'kg'), use('buns', '1', 'each')],
      modifierRules: [adjust('smp_cheese', 'cheese', '1', 'each', 'add'), adjust('smp_no_bun', 'buns', '1', 'each', 'remove'), well],
    },
    { ext: 'smp_salad', name: 'Caesar salad', stations: ['Prep'], components: [use('lettuce', '0.150', 'kg')] },
    { ext: 'smp_fries', name: 'Fries', stations: ['Fryer'], components: [use('potatoes', '0.200', 'kg')] },
    { ext: 'smp_rings', name: 'Onion rings', stations: ['Fryer'], components: [use('onions', '0.150', 'kg')] },
    { ext: 'smp_soda', name: 'Soda', stations: ['Pickup'], components: [use('soda', '1', 'each')] },
  ]) {
    const { recipeId } = await run('config.publishRecipe', { name: d.name, components: d.components, modifierRules: d.modifierRules ?? [] });
    await run('config.mapMenuItem', { menuItemId: menuItem(d.ext), recipeId, stationIds: d.stations.map((s) => station[s]) });
  }
  // Two tickets are waiting when the kitchen opens, so the first thing to see is work, not a blank board.
  await run('demo.sendOrder', {});
  await run('demo.sendOrder', {});
}

/** Ends a demo restaurant: its screens stop, its devices are unpaired, and its records stay as they were. */
async function retire(deps: AppDeps, session: SessionInfo, place: { businessId: string; locationId: string }): Promise<void> {
  const actor = { userId: session.userId, deviceId: null, label: session.userName, requestId: null };
  await runLocationTx(deps, { ...place, actor, allowInRecovery: true }, async (ctx) => {
    if (!(await isDemo(ctx))) throw forbidden('PERMISSION_DENIED', 'Only a demo restaurant can be started over.');
    // In the order in which pairing and a PIN take them: codes, devices, then who is signed in there.
    await ctx.tx.query('UPDATE device_enrollments SET expires_at = least(expires_at, now()) WHERE location_id = $1 AND redeemed_at IS NULL', [ctx.locationId]);
    await ctx.tx.query(`UPDATE devices SET status = 'revoked', revoked_at = coalesce(revoked_at, now()) WHERE location_id = $1`, [ctx.locationId]);
    await ctx.tx.query(
      `UPDATE sessions SET revoked_at = now(), revoked_reason = 'device_revoked' WHERE revoked_at IS NULL AND device_id IN (SELECT id FROM devices WHERE location_id = $1)`,
      [ctx.locationId],
    );
    await ctx.tx.query(`UPDATE pos_connections SET status = 'disconnected' WHERE location_id = $1`, [ctx.locationId]);
    await ctx.tx.query(`UPDATE businesses SET status = 'suspended' WHERE id = $1`, [ctx.businessId]);
    ctx.audit('demo.ended', 'business', ctx.businessId);
  });
}

/**
 * Opens the signed-in person's demo restaurant, making it the first time. `startOver` replaces it
 * with a fresh one. The new restaurant stays out of sight until it is complete, so a failure half
 * way leaves nothing broken behind and the current demo untouched.
 */
export async function openDemo(
  deps: AppDeps,
  authDeps: AuthDeps,
  session: SessionInfo,
  input: { timezone: string; startOver?: boolean },
): Promise<{ businessId: string; locationId: string; created: boolean }> {
  if (session.device) throw forbidden('PERMISSION_DENIED', 'Open the demo restaurant from your own sign-in, not a shared device.');
  const db = direct(deps.pool);
  const current = async () => {
    const r = await db.maybeOne<{ business_id: string; location_id: string }>('SELECT business_id, location_id FROM auth_demo_restaurant($1)', [session.userId]);
    return r ? { businessId: r.business_id, locationId: r.location_id } : null;
  };
  const existing = await current();
  if (existing && !input.startOver) return { ...existing, created: false };

  const made = await insertRestaurant(authDeps, session, { businessName: DEMO_NAMES.business, locationName: DEMO_NAMES.location, timezone: input.timezone }, { demo: true });
  const scope: Scope = {
    requestId: `demo_${randomUUID()}`,
    sessionId: session.sessionId,
    userId: session.userId,
    userName: session.userName,
    businessId: made.businessId,
    locationId: made.locationId,
    membershipId: made.membershipId,
    role: 'owner',
    deviceId: null,
    permissions: new Set(PERMISSIONS),
    stationIds: null,
  };
  await furnish(deps, scope);
  if (existing) await retire(deps, session, existing);
  try {
    await withTx(deps.pool, { businessId: made.businessId }, async (tx) => {
      if (!(await tx.maybeOne(`SELECT 1 FROM users WHERE id = $1 AND status = 'active' FOR KEY SHARE`, [session.userId]))) throw accountDeleted();
      await tx.query(`UPDATE businesses SET status = 'active' WHERE id = $1`, [made.businessId]);
    });
  } catch (e) {
    if ((e as { code?: string }).code !== '23505') throw e;
    // Two taps at once: the other one finished first, so both open the same demo restaurant.
    await retire(deps, session, made);
    const winner = await current();
    if (!winner) throw new RelayError(503, 'DEMO_NOT_READY', 'The demo restaurant is still being prepared. Try again.', {}, true);
    return { ...winner, created: false };
  }
  // Only now is there a new one to go to: other screens still on the old one leave it at once.
  if (existing) await announceAccess(authDeps, existing.businessId, existing.locationId, { area: 'demo' });
  return { businessId: made.businessId, locationId: made.locationId, created: true };
}
