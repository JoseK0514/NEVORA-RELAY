// Restaurant configuration: stations, versioned recipes, menu mapping and routing, location settings.
// Published recipe versions are immutable; open tickets keep the version they froze.
import { createHash } from 'node:crypto';
import { Type } from '@sinclair/typebox';
import { formatQty, parseQty } from '../../domain/decimal.ts';
import { isTimeZone } from '../../domain/timezone.ts';
import { toBase } from '../../domain/units.ts';
import { conflict, notFound, unprocessable } from '../../errors.ts';
import { resolveExceptionByKey } from '../exceptions.ts';
import { type CommandCtx, defineHandler } from '../executor.ts';
import { recomputeRun, settleCoverage, touchOrder } from '../kitchen.ts';
import { retryWaitingOrders } from '../retry.ts';
import { loadIngredient } from './inventory.ts';

const Id = Type.String({ format: 'uuid' });
const Qty = Type.String({ minLength: 1, maxLength: 24 });
const Unit = Type.String({ minLength: 1, maxLength: 40 });
const obj = <T extends Record<string, any>>(p: T) => Type.Object(p, { additionalProperties: false });

/** A station's name as it is stored. Two stations in use never share one, whatever the capitals. */
async function stationLabel(ctx: CommandCtx, entered: string, except: string | null): Promise<string> {
  const label = entered.trim();
  if (!label) throw unprocessable('INVALID_NAME', 'Enter a name for the station.');
  const dup = await ctx.tx.maybeOne(`SELECT 1 FROM stations WHERE location_id = $1 AND lower(label) = lower($2) AND status = 'active' AND id IS DISTINCT FROM $3::uuid`, [
    ctx.locationId,
    label,
    except,
  ]);
  if (dup) throw conflict('STATION_EXISTS', `A station named “${label}” already exists.`);
  return label;
}

export const createStation = defineHandler({
  type: 'config.createStation',
  schema: obj({ label: Type.String({ minLength: 1, maxLength: 60 }) }),
  permissions: ['config.manage'],
  async handle(ctx, p) {
    const label = await stationLabel(ctx, p.label, null);
    const row = await ctx.tx.one<{ id: string }>(
      `INSERT INTO stations (business_id, location_id, label, sort_order)
       VALUES ($1, $2, $3, (SELECT coalesce(max(sort_order), 0) + 1 FROM stations WHERE location_id = $2)) RETURNING id`,
      [ctx.businessId, ctx.locationId, label],
    );
    ctx.emit({ type: 'config.changed', payload: { area: 'stations' } });
    ctx.audit('config.station.created', 'station', row.id, { label });
    return { stationId: row.id };
  },
});

export const updateStation = defineHandler({
  type: 'config.updateStation',
  schema: obj({ stationId: Id, label: Type.Optional(Type.String({ minLength: 1, maxLength: 60 })), active: Type.Optional(Type.Boolean()) }),
  permissions: ['config.manage'],
  async handle(ctx, p) {
    const st = await ctx.tx.maybeOne('SELECT id, label, status FROM stations WHERE id = $1 FOR UPDATE', [p.stationId]);
    if (!st) throw notFound('Station');
    if (p.active === false) {
      const busy = await ctx.tx.maybeOne(`SELECT 1 FROM station_tasks WHERE station_id = $1 AND state IN ('queued', 'preparing') LIMIT 1`, [p.stationId]);
      if (busy) throw conflict('STATION_HAS_OPEN_WORK', `${st.label} still has open tickets. Finish them, or move them to another station first.`);
      const routed = await ctx.tx.maybeOne('SELECT name FROM menu_items WHERE location_id = $1 AND $2 = ANY(station_ids) AND active LIMIT 1', [ctx.locationId, p.stationId]);
      if (routed) throw conflict('STATION_IN_ROUTING', `${routed.name} still goes to ${st.label}. Move its work to another station first.`);
    }
    // Bringing a station back needs its name to be free again too.
    const label = p.label !== undefined || (p.active && st.status !== 'active') ? await stationLabel(ctx, p.label ?? st.label, p.stationId) : null;
    await ctx.tx.query(
      `UPDATE stations SET label = coalesce($2, label), status = CASE WHEN $3::boolean IS NULL THEN status WHEN $3 THEN 'active' ELSE 'archived' END WHERE id = $1`,
      [p.stationId, label, p.active ?? null],
    );
    ctx.emit({ type: 'config.changed', payload: { area: 'stations' } });
    ctx.audit('config.station.updated', 'station', p.stationId, { label: p.label === undefined ? null : label, active: p.active ?? null });
    return { stationId: p.stationId };
  },
});

/**
 * Moves everything a station still has to do to another station, for when one closes or breaks
 * down in the middle of service. Work already started keeps who started it and when; stock is not
 * touched. `futureOrders` also sends new orders there from now on.
 */
export const moveStationWork = defineHandler({
  type: 'config.moveStationWork',
  schema: obj({ fromStationId: Id, toStationId: Id, futureOrders: Type.Boolean() }),
  permissions: ['config.manage'],
  async handle(ctx, p) {
    if (p.fromStationId === p.toStationId) throw unprocessable('SAME_STATION', 'Choose a different station to move the work to.');
    const from = await ctx.tx.maybeOne('SELECT id, label FROM stations WHERE id = $1 FOR UPDATE', [p.fromStationId]);
    if (!from) throw notFound('Station');
    const to = await ctx.tx.maybeOne(`SELECT id, label FROM stations WHERE id = $1 AND status = 'active' FOR UPDATE`, [p.toStationId]);
    if (!to) throw unprocessable('UNKNOWN_STATION', 'One of those stations does not exist at this location.');
    const work = (
      await ctx.tx.query(
        `SELECT t.id, t.attempt_id, t.state, a.order_id, a.run_id, o.id AS other_id, o.state AS other_state
         FROM station_tasks t JOIN preparation_attempts a ON a.id = t.attempt_id
         LEFT JOIN station_tasks o ON o.attempt_id = t.attempt_id AND o.station_id = $2
         WHERE t.station_id = $1 AND t.state IN ('queued', 'preparing') ORDER BY a.order_id, t.id FOR UPDATE OF t, a`,
        [p.fromStationId, p.toStationId],
      )
    ).rows;
    for (const t of work) {
      if (t.other_id && t.other_state !== 'canceled') {
        // The other station already has a part in this portion, so it now does both. It is done only
        // when all of it is: a part that was ready is open again.
        if (t.other_state === 'queued' && t.state === 'preparing') {
          // The record of who started it and when goes along.
          await ctx.tx.query(
            `UPDATE station_tasks o SET state = 'preparing', started_by = t.started_by, started_at = t.started_at, version = o.version + 1 FROM station_tasks t WHERE o.id = $1 AND t.id = $2`,
            [t.other_id, t.id],
          );
          await ctx.tx.query('UPDATE station_tasks SET started_by = NULL, started_at = NULL WHERE id = $1', [t.id]);
        }
        await ctx.tx.query(`UPDATE station_tasks SET state = 'canceled', version = version + 1 WHERE id = $1`, [t.id]);
        if (t.other_state === 'ready')
          await ctx.tx.query(`UPDATE station_tasks o SET state = 'preparing', ready_by = NULL, ready_at = NULL, version = o.version + 1 WHERE o.id = $1`, [t.other_id]);
      } else {
        // A place there that was canceled earlier swaps with this one: a portion has one task per station.
        if (t.other_id) {
          await ctx.tx.query(
            `UPDATE station_tasks o SET state = t.state, started_by = t.started_by, started_at = t.started_at, ready_by = NULL, ready_at = NULL, version = o.version + 1
             FROM station_tasks t WHERE o.id = $1 AND t.id = $2`,
            [t.other_id, t.id],
          );
          await ctx.tx.query(`UPDATE station_tasks SET state = 'canceled', started_by = NULL, started_at = NULL, version = version + 1 WHERE id = $1`, [t.id]);
        } else await ctx.tx.query('UPDATE station_tasks SET station_id = $2, version = version + 1 WHERE id = $1', [t.id, p.toStationId]);
      }
      await ctx.tx.query('UPDATE preparation_attempts SET version = version + 1 WHERE id = $1', [t.attempt_id]);
    }
    for (const runId of new Set(work.map((t) => t.run_id as string))) await recomputeRun(ctx, runId);
    const orders = [...new Set(work.map((t) => t.order_id as string))];
    // The old station's screens have to drop the tickets, although no task names it any more.
    for (const id of orders) {
      touchOrder(ctx, id, { bump: true });
      ctx.emit({ type: 'kitchen.order.changed', orderId: id, stationIds: [p.fromStationId], payload: { orderId: id } });
    }
    let dishes = 0;
    if (p.futureOrders) {
      const r = await ctx.tx.query(
        `UPDATE menu_items SET station_ids = (SELECT coalesce(array_agg(DISTINCT s), '{}') FROM unnest(array_replace(station_ids, $2::uuid, $3::uuid)) s),
           routing_version = routing_version + 1, mapping_updated_at = now()
         WHERE location_id = $1 AND $2::uuid = ANY(station_ids) RETURNING id`,
        [ctx.locationId, p.fromStationId, p.toStationId],
      );
      dishes = r.rowCount;
      ctx.emit({ type: 'config.changed', audience: 'management', payload: { area: 'menu' } });
    }
    ctx.audit('config.station.work_moved', 'station', p.fromStationId, { from: from.label, to: to.label, portions: work.length, orders: orders.length, dishes });
    return { fromStationId: p.fromStationId, toStationId: p.toStationId, portions: work.length, orders: orders.length, dishes };
  },
});

const Component = obj({ ingredientId: Id, quantity: Qty, unit: Unit });
const ModifierRule = obj({
  externalModifierId: Type.String({ minLength: 1, maxLength: 120 }),
  /** none = the modifier is known and changes no ingredient; adjust = add or remove an ingredient amount. */
  effect: Type.Union([Type.Literal('none'), Type.Literal('adjust')]),
  ingredientId: Type.Optional(Id),
  quantity: Type.Optional(Qty),
  unit: Type.Optional(Unit),
  direction: Type.Optional(Type.Union([Type.Literal('add'), Type.Literal('remove')])),
});

export const publishRecipe = defineHandler({
  type: 'config.publishRecipe',
  schema: obj({
    recipeId: Type.Optional(Id),
    name: Type.String({ minLength: 1, maxLength: 120 }),
    components: Type.Array(Component, { minItems: 1, maxItems: 60 }),
    modifierRules: Type.Optional(Type.Array(ModifierRule, { maxItems: 200 })),
  }),
  permissions: ['recipes.manage'],
  async handle(ctx, p) {
    const name = p.name.trim();
    if (!name) throw unprocessable('INVALID_NAME', 'Enter a name for the recipe.');
    const comps: Array<{ ingredientId: string; base: string; entered: string; unit: string; conversionId: string | null }> = [];
    const seen = new Set<string>();
    for (const c of p.components) {
      if (seen.has(c.ingredientId)) throw unprocessable('DUPLICATE_INGREDIENT', 'Each ingredient can appear once in a recipe.');
      seen.add(c.ingredientId);
      const ing = await loadIngredient(ctx, c.ingredientId);
      const entered = parseQty(c.quantity, { allowZero: false });
      const { base, conversionId } = toBase(entered, c.unit, ing, ing.conversions);
      if (base <= 0n) throw unprocessable('INVALID_QUANTITY', `${ing.name}: that amount is too small to track in ${ing.baseUnit}.`);
      comps.push({ ingredientId: c.ingredientId, base: formatQty(base), entered: formatQty(entered), unit: c.unit, conversionId });
    }
    const rules: Array<{ externalModifierId: string; effect: string; ingredientId: string | null; delta: string | null }> = [];
    for (const r of p.modifierRules ?? []) {
      if (r.effect === 'none') {
        rules.push({ externalModifierId: r.externalModifierId, effect: 'none', ingredientId: null, delta: null });
        continue;
      }
      if (!r.ingredientId || !r.quantity || !r.unit || !r.direction)
        throw unprocessable('INVALID_MODIFIER_RULE', 'An adjusting modifier needs an ingredient, amount, unit and direction.');
      const ing = await loadIngredient(ctx, r.ingredientId);
      const { base } = toBase(parseQty(r.quantity, { allowZero: false }), r.unit, ing, ing.conversions);
      if (base <= 0n) throw unprocessable('INVALID_QUANTITY', `${ing.name}: that amount is too small to track in ${ing.baseUnit}.`);
      rules.push({ externalModifierId: r.externalModifierId, effect: 'adjust', ingredientId: r.ingredientId, delta: formatQty(r.direction === 'remove' ? -base : base) });
    }
    let recipeId = p.recipeId ?? null;
    if (recipeId) {
      const r = await ctx.tx.maybeOne('SELECT id FROM recipes WHERE id = $1 FOR UPDATE', [recipeId]);
      if (!r) throw notFound('Recipe');
      await ctx.tx.query('UPDATE recipes SET name = $2 WHERE id = $1', [recipeId, name]);
    } else {
      const r = await ctx.tx.one<{ id: string }>('INSERT INTO recipes (business_id, location_id, name) VALUES ($1,$2,$3) RETURNING id', [ctx.businessId, ctx.locationId, name]);
      recipeId = r.id;
    }
    const n = await ctx.tx.one<{ n: number }>('SELECT coalesce(max(version_number), 0) + 1 AS n FROM recipe_versions WHERE recipe_id = $1', [recipeId]);
    const contentHash = createHash('sha256').update(JSON.stringify({ comps, rules })).digest('hex');
    const v = await ctx.tx.one<{ id: string }>(
      `INSERT INTO recipe_versions (business_id, location_id, recipe_id, version_number, content_hash, published_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [ctx.businessId, ctx.locationId, recipeId, n.n, contentHash, ctx.scope.userId],
    );
    for (const c of comps) {
      await ctx.tx.query(
        `INSERT INTO recipe_components (business_id, location_id, recipe_version_id, ingredient_id, base_qty, entered_qty, entered_unit, conversion_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [ctx.businessId, ctx.locationId, v.id, c.ingredientId, c.base, c.entered, c.unit, c.conversionId],
      );
    }
    for (const r of rules) {
      await ctx.tx.query(
        `INSERT INTO recipe_modifier_rules (business_id, location_id, recipe_version_id, external_modifier_id, effect, ingredient_id, delta_base_qty) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [ctx.businessId, ctx.locationId, v.id, r.externalModifierId, r.effect, r.ingredientId, r.delta],
      );
    }
    // New demand freezes this version. Demand already released keeps the version it froze.
    await ctx.tx.query('UPDATE recipes SET current_version_id = $2 WHERE id = $1', [recipeId, v.id]);
    ctx.emit({ type: 'config.changed', audience: 'management', payload: { area: 'recipes', recipeId } });
    ctx.audit('config.recipe.published', 'recipe', recipeId, { versionNumber: n.n, recipeVersionId: v.id, components: comps.length, modifierRules: rules.length });
    // Dishes that were missing something this version adds: their problem clears itself.
    const dishes = (await ctx.tx.query<{ id: string }>('SELECT id FROM menu_items WHERE location_id = $1 AND recipe_id = $2 AND active', [ctx.locationId, recipeId])).rows;
    const ordersUpdated = await putRight(
      ctx,
      dishes.map((d) => d.id),
    );
    return { recipeId, recipeVersionId: v.id, versionNumber: n.n, ordersUpdated };
  },
});

/** After dishes were set up: their problems clear and the orders waiting for them go ahead. */
async function putRight(ctx: CommandCtx, menuItemIds: string[], always: string | null = null): Promise<number> {
  await settleCoverage(ctx, menuItemIds);
  return (await retryWaitingOrders(ctx, menuItemIds, always)).length;
}

async function checkStationIds(ctx: CommandCtx, stationIds: string[]): Promise<void> {
  const ok = await ctx.tx.one<{ n: number }>(`SELECT count(*)::int AS n FROM stations WHERE id = ANY($1::uuid[]) AND location_id = $2 AND status = 'active'`, [
    stationIds,
    ctx.locationId,
  ]);
  if (ok.n !== stationIds.length) throw unprocessable('UNKNOWN_STATION', 'One of those stations does not exist at this location.');
}

export const mapMenuItem = defineHandler({
  type: 'config.mapMenuItem',
  schema: obj({
    menuItemId: Id,
    recipeId: Type.Optional(Type.Union([Id, Type.Null()])),
    stationIds: Type.Optional(Type.Array(Id, { maxItems: 12, uniqueItems: true })),
    quantityKind: Type.Optional(Type.Union([Type.Literal('count'), Type.Literal('weighed')])),
  }),
  permissions: ['config.manage', 'recipes.manage'],
  async handle(ctx, p) {
    const item = await ctx.tx.maybeOne('SELECT * FROM menu_items WHERE id = $1 FOR UPDATE', [p.menuItemId]);
    if (!item) throw notFound('Menu item');
    if (p.recipeId) {
      const r = await ctx.tx.maybeOne('SELECT current_version_id FROM recipes WHERE id = $1', [p.recipeId]);
      if (!r) throw notFound('Recipe');
      if (!r.current_version_id) throw unprocessable('RECIPE_NOT_PUBLISHED', 'Publish this recipe before mapping it to a menu item.');
    }
    if (p.stationIds) await checkStationIds(ctx, p.stationIds);
    const routingChanged = p.stationIds !== undefined && JSON.stringify([...p.stationIds].sort()) !== JSON.stringify([...(item.station_ids as string[])].sort());
    await ctx.tx.query(
      `UPDATE menu_items SET recipe_id = CASE WHEN $2 THEN $3::uuid ELSE recipe_id END, station_ids = coalesce($4::uuid[], station_ids),
         routing_version = routing_version + $5, quantity_kind = coalesce($6, quantity_kind), mapping_updated_at = now() WHERE id = $1`,
      [p.menuItemId, 'recipeId' in p, p.recipeId ?? null, p.stationIds ?? null, routingChanged ? 1 : 0, p.quantityKind ?? null],
    );
    ctx.emit({ type: 'config.changed', audience: 'management', payload: { area: 'menu', menuItemId: p.menuItemId } });
    ctx.audit('config.menu_item.mapped', 'menu_item', p.menuItemId, { recipeId: p.recipeId, stationIds: p.stationIds, quantityKind: p.quantityKind });
    return { menuItemId: p.menuItemId, routingChanged, ordersUpdated: await putRight(ctx, [p.menuItemId]) };
  },
});

/**
 * Sends every item of one menu category to the same stations, instead of item by item. `category`
 * null means the items the POS filed under no category. Each item changes exactly as
 * `config.mapMenuItem` would change it, so tickets already in the kitchen keep their routing.
 */
export const routeCategory = defineHandler({
  type: 'config.routeCategory',
  schema: obj({ category: Type.Union([Type.String({ minLength: 1, maxLength: 120 }), Type.Null()]), stationIds: Type.Array(Id, { maxItems: 12, uniqueItems: true }) }),
  permissions: ['config.manage', 'recipes.manage'],
  async handle(ctx, p) {
    await checkStationIds(ctx, p.stationIds);
    const items = (
      await ctx.tx.query<{ id: string; station_ids: string[] }>(
        'SELECT id, station_ids FROM menu_items WHERE location_id = $1 AND active AND category IS NOT DISTINCT FROM $2 ORDER BY id FOR UPDATE',
        [ctx.locationId, p.category],
      )
    ).rows;
    if (items.length === 0) throw unprocessable('EMPTY_CATEGORY', 'No menu items are in that category.');
    const wanted = JSON.stringify([...p.stationIds].sort());
    const changed = items.filter((i) => JSON.stringify([...i.station_ids].sort()) !== wanted).map((i) => i.id);
    if (changed.length > 0) {
      await ctx.tx.query('UPDATE menu_items SET station_ids = $2::uuid[], routing_version = routing_version + 1, mapping_updated_at = now() WHERE id = ANY($1::uuid[])', [
        changed,
        p.stationIds,
      ]);
      ctx.emit({ type: 'config.changed', audience: 'management', payload: { area: 'menu' } });
    }
    ctx.audit('config.menu_category.routed', 'location', ctx.locationId, { category: p.category, stationIds: p.stationIds, items: items.length, changed: changed.length });
    return { category: p.category, items: items.length, changed: changed.length, ordersUpdated: await putRight(ctx, changed) };
  },
});

export const updateLocation = defineHandler({
  type: 'config.updateLocation',
  schema: obj({
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    timezone: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
    serviceDayCutoff: Type.Optional(Type.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })),
    // Minutes from reaching the kitchen to handoff before a ticket counts as late.
    targetTicketMinutes: Type.Optional(Type.Integer({ minimum: 1, maximum: 120 })),
  }),
  permissions: ['config.manage'],
  async handle(ctx, p) {
    const name = p.name?.trim();
    if (name === '') throw unprocessable('INVALID_NAME', 'Enter a name for the location.');
    if (p.timezone && !isTimeZone(p.timezone)) throw unprocessable('INVALID_TIMEZONE', `“${p.timezone}” is not a recognized time zone.`);
    await ctx.tx.query(
      `UPDATE locations SET name = coalesce($2, name), timezone = coalesce($3, timezone), service_day_cutoff = coalesce($4::time, service_day_cutoff),
         target_ticket_minutes = coalesce($5, target_ticket_minutes), version = version + 1 WHERE id = $1`,
      [ctx.locationId, name ?? null, p.timezone ?? null, p.serviceDayCutoff ?? null, p.targetTicketMinutes ?? null],
    );
    ctx.emit({ type: 'config.changed', payload: { area: 'location' } });
    ctx.audit('config.location.updated', 'location', ctx.locationId, {
      name,
      timezone: p.timezone,
      serviceDayCutoff: p.serviceDayCutoff,
      targetTicketMinutes: p.targetTicketMinutes,
    });
    return { locationId: ctx.locationId };
  },
});

export const resolveException = defineHandler({
  type: 'exceptions.resolve',
  schema: obj({
    exceptionId: Id,
    resolution: Type.Union([Type.Literal('fixed'), Type.Literal('dismissed'), Type.Literal('accepted')]),
    note: Type.String({ minLength: 3, maxLength: 300 }),
  }),
  permissions: ['exceptions.manage'],
  async handle(ctx, p) {
    const e = await ctx.tx.maybeOne('SELECT id, status, dedupe_key, type, order_id, source_type, source_id FROM operational_exceptions WHERE id = $1 FOR UPDATE', [p.exceptionId]);
    if (!e) throw notFound('Exception');
    if (e.status !== 'open') throw conflict('EXCEPTION_ALREADY_RESOLVED', 'This item was already resolved.');
    if (e.source_type === 'job') {
      // Only a worker can confirm delivery. A manager may record a disposition on parked work,
      // never hide an active retry, including from an older client with a stale sheet.
      const job = await ctx.tx.maybeOne('SELECT state FROM jobs WHERE id = $1 AND business_id = $2 AND location_id = $3 FOR UPDATE', [e.source_id, ctx.businessId, ctx.locationId]);
      if (p.resolution === 'fixed' || job?.state !== 'needs_review') {
        throw unprocessable('JOB_UNRESOLVED', 'Only the worker can confirm this update. Check Failed work for its status.');
      }
    }
    if (e.type === 'LATE_CHANGE_AFTER_HANDOFF') throw unprocessable('RESOLVE_ON_ORDER', 'Decide this on the order: acknowledge the change or send a replacement.');
    if (e.type === 'UNROUTED_ITEM' && p.resolution === 'fixed') {
      // Closed as fixed, the ticket would stay blocked with nothing left to say why. Choosing the
      // station closes this by itself. The location's lock keeps the line as it is read here.
      const blocked = await ctx.tx.maybeOne('SELECT 1 FROM order_lines WHERE id = $1 AND blocked_reason IS NOT NULL AND NOT canceled', [e.source_id]);
      if (blocked) throw unprocessable('ITEM_STILL_BLOCKED', 'The kitchen doesn’t have this item yet. Choose its station, or pick another outcome.');
    }
    await resolveExceptionByKey(ctx, e.dedupe_key, p.resolution, p.note);
    if (e.type === 'UNROUTED_ITEM' && e.order_id && p.resolution !== 'fixed') {
      // Served without the kitchen, or not needed: the item no longer keeps the ticket open.
      await ctx.tx.query('SELECT id FROM commercial_orders WHERE id = $1 FOR UPDATE', [e.order_id]);
      await ctx.tx.query('UPDATE order_lines SET blocked_reason = NULL WHERE id = $1', [e.source_id]);
      const run = await ctx.tx.maybeOne<{ id: string }>(`SELECT id FROM fulfillment_runs WHERE order_id = $1 AND state IN ('active', 'ready')`, [e.order_id]);
      if (run) await recomputeRun(ctx, run.id);
      touchOrder(ctx, e.order_id, { bump: true });
    }
    ctx.audit('exception.resolved', 'operational_exception', p.exceptionId, { resolution: p.resolution, exceptionType: e.type }, p.note);
    return { exceptionId: p.exceptionId, status: 'resolved' };
  },
});

/**
 * The whole answer to "this item has no station" in one step: choose the station, and every order
 * waiting for the item goes to the kitchen.
 */
export const routeItem = defineHandler({
  type: 'exceptions.routeItem',
  schema: obj({ exceptionId: Id, stationIds: Type.Array(Id, { minItems: 1, maxItems: 12, uniqueItems: true }) }),
  permissions: ['config.manage', 'recipes.manage'],
  async handle(ctx, p) {
    const e = await ctx.tx.maybeOne('SELECT id, status, type, order_id, source_id FROM operational_exceptions WHERE id = $1 FOR UPDATE', [p.exceptionId]);
    if (!e) throw notFound('Exception');
    if (e.status !== 'open') throw conflict('EXCEPTION_ALREADY_RESOLVED', 'This item was already resolved.');
    if (e.type !== 'UNROUTED_ITEM') throw unprocessable('NOT_A_ROUTING_PROBLEM', 'Only an item without a station can be sent to one.');
    await checkStationIds(ctx, p.stationIds);
    const item = await ctx.tx.maybeOne(
      `SELECT m.id, m.name, m.station_ids FROM order_lines l JOIN commercial_orders o ON o.id = l.order_id
         JOIN menu_items m ON m.connection_id = o.connection_id AND m.external_item_id = l.external_item_id AND m.external_variation_id = l.external_variation_id
       WHERE l.id = $1 FOR UPDATE OF m`,
      [e.source_id],
    );
    if (!item) throw conflict('ITEM_NOT_IN_MENU', 'This item is new in the POS. Refresh the menu first, then choose its station.');
    await ctx.tx.query('UPDATE menu_items SET station_ids = $2::uuid[], routing_version = routing_version + 1, mapping_updated_at = now() WHERE id = $1', [item.id, p.stationIds]);
    ctx.emit({ type: 'config.changed', audience: 'management', payload: { area: 'menu', menuItemId: item.id } });
    const ordersSent = await putRight(ctx, [item.id], e.order_id);
    ctx.audit('exception.item_routed', 'operational_exception', p.exceptionId, { menuItemId: item.id, stationIds: p.stationIds, ordersSent });
    const now = await ctx.tx.one<{ status: string }>('SELECT status FROM operational_exceptions WHERE id = $1', [p.exceptionId]);
    return { exceptionId: p.exceptionId, status: now.status, menuItemId: item.id, itemName: item.name, ordersSent };
  },
});

export const configHandlers = [createStation, updateStation, moveStationWork, publishRecipe, mapMenuItem, routeCategory, updateLocation, resolveException, routeItem];
