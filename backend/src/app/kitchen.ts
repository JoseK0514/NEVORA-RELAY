// Kitchen fulfillment primitives shared by POS intake and kitchen commands.
// Commercial order → fulfillment run → requirement → work unit (portion) → attempt → station tasks.
import { createHash } from 'node:crypto';
import { formatQty, fromDb, isWhole, type Micro, mulQty, ONE, wholeUnits } from '../domain/decimal.ts';
import { conflict } from '../errors.ts';
import { openException, resolveExceptionByKey } from './exceptions.ts';
import type { LocationCtx } from './location-tx.ts';
import { consumeReservations, lockBalances, releaseReservations, reserve, restoreConsumption, txBalances } from './stock.ts';

export interface LineModifier {
  externalModifierId: string;
  name: string;
  quantity: string;
}

export interface LineRow {
  id: string;
  order_id: string;
  external_item_id: string;
  external_variation_id: string;
  menu_item_id: string | null;
  name: string;
  modifiers: LineModifier[];
  note: string | null;
  prep_signature: string;
}

export function prepSignature(l: { externalItemId: string; externalVariationId: string; modifiers: LineModifier[]; note: string | null; weighedQty?: string | null }): string {
  const mods = [...l.modifiers].map((m) => [m.externalModifierId, m.quantity]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
  return createHash('sha256')
    .update(JSON.stringify([l.externalItemId, l.externalVariationId, mods, l.note ?? '', l.weighedQty ?? null]))
    .digest('hex')
    .slice(0, 32);
}

/** Count items become unit-size portions so each can be started and readied independently. */
export function portionsFor(qty: Micro, quantityKind: string): Micro[] {
  if (qty <= 0n) return [];
  if (quantityKind === 'count' && isWhole(qty) && wholeUnits(qty) <= 200) return Array.from({ length: wholeUnits(qty) }, () => ONE);
  return [qty];
}

export interface Frozen {
  snapshot: Record<string, unknown>;
  coverage: 'complete' | 'missing_recipe' | 'unmapped_modifier';
  stationIds: string[];
  components: Array<{ ingredientId: string; total: Micro }>;
  quantityKind: string;
}

/** Freeze the recipe, modifier rules, routing and quantities that apply to this portion right now. */
export async function freeze(ctx: LocationCtx, line: LineRow, qty: Micro, revisionNo: number): Promise<Frozen> {
  const item = line.menu_item_id
    ? await ctx.tx.maybeOne('SELECT id, name, variation_name, recipe_id, station_ids, routing_version, quantity_kind FROM menu_items WHERE id = $1', [line.menu_item_id])
    : null;
  const stationIds: string[] = item?.station_ids ?? [];
  const perIngredient = new Map<string, { name: string; baseUnit: string; perPortion: Micro; fromModifier: boolean }>();
  let recipe: Record<string, unknown> | null = null;
  const unmapped: string[] = [];
  let coverage: Frozen['coverage'] = 'complete';
  if (item?.recipe_id) {
    const rv = await ctx.tx.maybeOne(`SELECT v.id, v.version_number, r.name FROM recipes r JOIN recipe_versions v ON v.id = r.current_version_id WHERE r.id = $1`, [
      item.recipe_id,
    ]);
    if (rv) {
      recipe = { recipeId: item.recipe_id, recipeVersionId: rv.id, versionNumber: rv.version_number, name: rv.name };
      const comps = await ctx.tx.query(
        `SELECT c.ingredient_id, c.base_qty, i.name, i.base_unit FROM recipe_components c JOIN ingredients i ON i.id = c.ingredient_id
         WHERE c.recipe_version_id = $1 ORDER BY i.name`,
        [rv.id],
      );
      for (const c of comps.rows) perIngredient.set(c.ingredient_id, { name: c.name, baseUnit: c.base_unit, perPortion: fromDb(c.base_qty), fromModifier: false });
      const rules = await ctx.tx.query(
        `SELECT m.external_modifier_id, m.effect, m.ingredient_id, m.delta_base_qty, i.name, i.base_unit
         FROM recipe_modifier_rules m LEFT JOIN ingredients i ON i.id = m.ingredient_id WHERE m.recipe_version_id = $1`,
        [rv.id],
      );
      for (const mod of line.modifiers) {
        const applicable = rules.rows.filter((r) => r.external_modifier_id === mod.externalModifierId);
        if (applicable.length === 0) {
          unmapped.push(mod.externalModifierId);
          continue;
        }
        for (const r of applicable) {
          if (r.effect !== 'adjust') continue;
          const delta = mulQty(fromDb(r.delta_base_qty), fromDb(mod.quantity));
          const cur = perIngredient.get(r.ingredient_id) ?? { name: r.name, baseUnit: r.base_unit, perPortion: 0n, fromModifier: true };
          cur.perPortion += delta;
          perIngredient.set(r.ingredient_id, cur);
        }
      }
      if (unmapped.length > 0) coverage = 'unmapped_modifier';
    }
  }
  if (!recipe) coverage = 'missing_recipe';
  const components: Frozen['components'] = [];
  const snapComponents: Array<Record<string, unknown>> = [];
  for (const [ingredientId, c] of [...perIngredient.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const per = c.perPortion < 0n ? 0n : c.perPortion;
    const total = mulQty(per, qty);
    if (total <= 0n) continue;
    components.push({ ingredientId, total });
    snapComponents.push({ ingredientId, ingredientName: c.name, baseUnit: c.baseUnit, qtyPerUnit: formatQty(per), total: formatQty(total) });
  }
  return {
    snapshot: {
      itemName: item?.name ?? line.name,
      variationName: item?.variation_name ?? null,
      menuItemId: item?.id ?? null,
      modifiers: line.modifiers,
      note: line.note,
      recipe,
      components: snapComponents,
      routing: { version: item?.routing_version ?? 0, stationIds },
      unmappedModifiers: unmapped,
      sourceRevisionNo: revisionNo,
    },
    coverage,
    stationIds,
    components,
    quantityKind: item?.quantity_kind ?? 'count',
  };
}

/** Orders touched in this transaction get one consolidated board event and a version bump at the end. */
export function touchOrder(ctx: LocationCtx, orderId: string, opts: { bump?: boolean } = {}): void {
  let m = ctx.bag.get('orders') as Map<string, boolean> | undefined;
  if (!m) {
    m = new Map();
    ctx.bag.set('orders', m);
  }
  const orders = m;
  orders.set(orderId, (orders.get(orderId) ?? false) || (opts.bump ?? false));
  ctx.defer('flush-orders', async () => {
    for (const [id, bump] of orders) {
      if (bump) await ctx.tx.query('UPDATE commercial_orders SET version = version + 1, updated_at = now() WHERE id = $1', [id]);
      const st = await ctx.tx.query('SELECT DISTINCT station_id FROM station_tasks WHERE order_id = $1', [id]);
      ctx.emit({ type: 'kitchen.order.changed', orderId: id, stationIds: st.rows.map((r) => r.station_id), payload: { orderId: id } });
    }
    orders.clear();
  });
}

const coverageKey = (menuItemId: string) => `coverage-item:${menuItemId}`;

/** One problem per dish, however many orders have it: a busy hour of one dish is one thing to fix. */
async function coverageException(ctx: LocationCtx, line: LineRow, frozen: Frozen): Promise<void> {
  // Without a menu item there is no station either: that is the "not routed" problem.
  if (frozen.coverage === 'complete' || !line.menu_item_id) return;
  await openCoverage(ctx, line.menu_item_id, line.name, frozen.coverage, (frozen.snapshot.unmappedModifiers as string[]) ?? [], line.order_id);
}

async function openCoverage(ctx: LocationCtx, menuItemId: string, name: string, coverage: string, modifiers: string[], orderId: string | null): Promise<void> {
  const open = await ctx.tx.maybeOne<{ detail: { unmappedModifiers?: string[] } }>(
    `SELECT detail FROM operational_exceptions WHERE location_id = $1 AND dedupe_key = $2 AND status = 'open'`,
    [ctx.locationId, coverageKey(menuItemId)],
  );
  await openException(ctx, {
    type: coverage === 'missing_recipe' ? 'MISSING_RECIPE' : 'UNMAPPED_MODIFIER',
    dedupeKey: coverageKey(menuItemId),
    orderId,
    sourceType: 'menu_item',
    sourceId: menuItemId,
    summary:
      coverage === 'missing_recipe'
        ? `${name} has no published recipe. Kitchen work continues; its stock estimate is incomplete.`
        : `${name} has a modifier with no recipe rule. Kitchen work continues; its stock estimate is incomplete.`,
    detail: { menuItemId, unmappedModifiers: [...new Set([...(open?.detail.unmappedModifiers ?? []), ...modifiers])].sort() },
  });
}

/**
 * After a recipe was added or changed: the dish's problem clears itself as soon as nothing is
 * missing any more. A modifier that still has no rule keeps it open, for that modifier only.
 */
export async function settleCoverage(ctx: LocationCtx, menuItemIds: string[]): Promise<void> {
  for (const id of menuItemIds) {
    const e = await ctx.tx.maybeOne<{ type: string; detail: { unmappedModifiers?: string[] }; name: string; version: string | null }>(
      `SELECT e.type, e.detail, m.name, r.current_version_id AS version FROM operational_exceptions e JOIN menu_items m ON m.id = $3 LEFT JOIN recipes r ON r.id = m.recipe_id
       WHERE e.location_id = $1 AND e.dedupe_key = $2 AND e.status = 'open'`,
      [ctx.locationId, coverageKey(id), id],
    );
    if (!e?.version) continue;
    const known = await ctx.tx.query<{ external_modifier_id: string }>('SELECT DISTINCT external_modifier_id FROM recipe_modifier_rules WHERE recipe_version_id = $1', [e.version]);
    const left = (e.detail.unmappedModifiers ?? []).filter((m) => !known.rows.some((k) => k.external_modifier_id === m));
    if (left.length === 0) await resolveExceptionByKey(ctx, coverageKey(id), 'fixed', 'The recipe was added.');
    else
      await ctx.tx.query(`UPDATE operational_exceptions SET type = 'UNMAPPED_MODIFIER', summary = $3, detail = $4 WHERE location_id = $1 AND dedupe_key = $2 AND status = 'open'`, [
        ctx.locationId,
        coverageKey(id),
        `${e.name} has a modifier with no recipe rule. Kitchen work continues; its stock estimate is incomplete.`,
        JSON.stringify({ menuItemId: id, unmappedModifiers: left }),
      ]);
  }
}

export interface NewAttempt {
  orderId: string;
  runId: string;
  workUnitId: string;
  attemptNumber: number;
  qty: Micro;
  line: LineRow;
  revisionNo: number;
  remakeOfId?: string | null;
  remakeReason?: string | null;
  /** The portion this one stands in for: the same item goes to the stations that one was at. */
  insteadOf?: Placed;
}

/** What a portion is and where it is now. */
export interface Placed {
  menuItemId: string | null;
  stations: Array<{ id: string; open: boolean }>;
}

export async function placeOf(ctx: LocationCtx, attemptId: string): Promise<Placed> {
  const a = await ctx.tx.one<{ item: string | null }>(`SELECT snapshot->>'menuItemId' AS item FROM preparation_attempts WHERE id = $1`, [attemptId]);
  const s = await ctx.tx.query<{ id: string; open: boolean }>(
    `SELECT s.id, s.status = 'active' AS open FROM station_tasks t JOIN stations s ON s.id = t.station_id WHERE t.attempt_id = $1 AND t.state <> 'canceled' ORDER BY s.id`,
    [attemptId],
  );
  return { menuItemId: a.item, stations: s.rows };
}

/**
 * A ticket in the kitchen stays at its stations: changing a dish's stations is for new orders. It
 * goes where the menu says when the item is another one, one of its stations closed, or a person
 * asked for the order to be tried again. Never to nowhere: without a station of its own in the
 * menu it stays where it is.
 */
function keepStations(frozen: Frozen, was: Placed, stations: 'keep' | 'menu'): Frozen {
  const stationIds = was.stations.filter((s) => s.open).map((s) => s.id);
  const stay = stations === 'keep' && was.menuItemId === frozen.snapshot.menuItemId && stationIds.length === was.stations.length;
  if (stationIds.length === 0 || (frozen.stationIds.length > 0 && !stay)) return frozen;
  const routing = { ...(frozen.snapshot.routing as Record<string, unknown>), stationIds };
  return { ...frozen, stationIds, snapshot: { ...frozen.snapshot, routing } };
}

export async function createAttempt(ctx: LocationCtx, a: NewAttempt): Promise<string> {
  const fresh = await freeze(ctx, a.line, a.qty, a.revisionNo);
  const frozen = a.insteadOf ? keepStations(fresh, a.insteadOf, 'keep') : fresh;
  // A portion without a station would be on nobody's screen, and its order could never be finished.
  if (frozen.stationIds.length === 0) throw conflict('ITEM_NOT_ROUTED', `${a.line.name} has no station now. Choose its station first, then try again.`);
  const row = await ctx.tx.one<{ id: string }>(
    `INSERT INTO preparation_attempts (business_id, location_id, order_id, run_id, work_unit_id, attempt_number, qty, snapshot, prep_signature, coverage, remake_of_id, remake_reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [
      ctx.businessId,
      ctx.locationId,
      a.orderId,
      a.runId,
      a.workUnitId,
      a.attemptNumber,
      formatQty(a.qty),
      JSON.stringify(frozen.snapshot),
      a.line.prep_signature,
      frozen.coverage,
      a.remakeOfId ?? null,
      a.remakeReason ?? null,
    ],
  );
  for (const stationId of frozen.stationIds) {
    await ctx.tx.query(`INSERT INTO station_tasks (business_id, location_id, order_id, attempt_id, station_id) VALUES ($1,$2,$3,$4,$5)`, [
      ctx.businessId,
      ctx.locationId,
      a.orderId,
      row.id,
      stationId,
    ]);
  }
  const balances = await lockBalances(
    ctx,
    frozen.components.map((c) => c.ingredientId),
  );
  for (const c of frozen.components) await reserve(ctx, balances, row.id, c.ingredientId, c.total);
  await coverageException(ctx, a.line, frozen);
  touchOrder(ctx, a.orderId);
  return row.id;
}

/** Create a released portion with its requirement and first attempt. */
export async function createPortion(
  ctx: LocationCtx,
  p: { orderId: string; runId: string; line: LineRow; qty: Micro; revisionNo: number; remakeOfId?: string | null; remakeReason?: string | null },
): Promise<string> {
  const n = await ctx.tx.one<{ n: number }>('SELECT coalesce(max(portion_no), 0) + 1 AS n FROM work_units WHERE order_line_id = $1', [p.line.id]);
  const wu = await ctx.tx.one<{ id: string }>(
    `INSERT INTO work_units (business_id, location_id, order_id, order_line_id, run_id, portion_no, qty) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [ctx.businessId, ctx.locationId, p.orderId, p.line.id, p.runId, n.n, formatQty(p.qty)],
  );
  const attemptId = await createAttempt(ctx, {
    orderId: p.orderId,
    runId: p.runId,
    workUnitId: wu.id,
    attemptNumber: 1,
    qty: p.qty,
    line: p.line,
    revisionNo: p.revisionNo,
    remakeOfId: p.remakeOfId,
    remakeReason: p.remakeReason,
  });
  await ctx.tx.query(`INSERT INTO fulfillment_requirements (business_id, location_id, run_id, work_unit_id, current_attempt_id, required_qty) VALUES ($1,$2,$3,$4,$5,$6)`, [
    ctx.businessId,
    ctx.locationId,
    p.runId,
    wu.id,
    attemptId,
    formatQty(p.qty),
  ]);
  await ctx.tx.query('UPDATE fulfillment_runs SET version = version + 1 WHERE id = $1', [p.runId]);
  return attemptId;
}

/** Replace the frozen snapshot, tasks and reservations of a still-queued attempt atomically. */
export async function refreezeQueuedAttempt(
  ctx: LocationCtx,
  attempt: { id: string; order_id: string; work_unit_id: string },
  line: LineRow,
  qty: Micro,
  revisionNo: number,
  stations: 'keep' | 'menu' = 'keep',
): Promise<void> {
  const balances = txBalances(ctx);
  await releaseReservations(ctx, balances, attempt.id);
  const frozen = keepStations(await freeze(ctx, line, qty, revisionNo), await placeOf(ctx, attempt.id), stations);
  await ctx.tx.query(
    `UPDATE preparation_attempts SET snapshot = $2, prep_signature = $3, coverage = $4, qty = $5, accepted_signature = NULL, version = version + 1 WHERE id = $1`,
    [attempt.id, JSON.stringify(frozen.snapshot), line.prep_signature, frozen.coverage, formatQty(qty)],
  );
  await ctx.tx.query('UPDATE work_units SET qty = $2, version = version + 1 WHERE id = $1', [attempt.work_unit_id, formatQty(qty)]);
  await ctx.tx.query('UPDATE fulfillment_requirements SET required_qty = $2, version = version + 1 WHERE current_attempt_id = $1', [attempt.id, formatQty(qty)]);
  await ctx.tx.query(`UPDATE station_tasks SET state = 'canceled', version = version + 1 WHERE attempt_id = $1 AND NOT (station_id = ANY($2::uuid[]))`, [
    attempt.id,
    frozen.stationIds,
  ]);
  for (const stationId of frozen.stationIds) {
    await ctx.tx.query(
      `INSERT INTO station_tasks (business_id, location_id, order_id, attempt_id, station_id) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (attempt_id, station_id) DO UPDATE SET state = 'queued', version = station_tasks.version + 1 WHERE station_tasks.state = 'canceled'`,
      [ctx.businessId, ctx.locationId, attempt.order_id, attempt.id, stationId],
    );
  }
  await lockBalances(
    ctx,
    frozen.components.map((c) => c.ingredientId),
  );
  for (const c of frozen.components) await reserve(ctx, balances, attempt.id, c.ingredientId, c.total);
  await coverageException(ctx, line, frozen);
  touchOrder(ctx, attempt.order_id);
}

/**
 * Cancel an attempt. Queued work releases its reservation. Prepared work keeps its consumption:
 * food is never silently put back, and the disposition only classifies what was already consumed.
 */
export async function cancelAttempt(
  ctx: LocationCtx,
  attempt: { id: string; order_id: string; state: string; qty: string; work_unit_id: string },
  opts: { reason: string; disposition?: string | null; keepRequirement?: boolean },
): Promise<void> {
  if (attempt.state === 'canceled' || attempt.state === 'handed_off') throw conflict('ATTEMPT_CLOSED', 'This portion is already closed.');
  const started = attempt.state !== 'queued';
  if (!started) {
    await releaseReservations(ctx, txBalances(ctx), attempt.id);
  } else {
    const disposition = opts.disposition ?? 'unclassified';
    if (disposition !== 'unclassified') {
      await ctx.tx.query(`INSERT INTO inventory_dispositions (business_id, location_id, attempt_id, classification, qty, actor_user_id, reason) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
        ctx.businessId,
        ctx.locationId,
        attempt.id,
        disposition,
        attempt.qty,
        ctx.actor.userId,
        opts.reason,
      ]);
    }
  }
  await ctx.tx.query(`UPDATE preparation_attempts SET state = 'canceled', disposition = $2, canceled_reason = $3, closed_at = now(), version = version + 1 WHERE id = $1`, [
    attempt.id,
    started ? (opts.disposition ?? 'unclassified') : null,
    opts.reason,
  ]);
  await ctx.tx.query(`UPDATE station_tasks SET state = 'canceled', version = version + 1 WHERE attempt_id = $1 AND state <> 'canceled'`, [attempt.id]);
  if (!opts.keepRequirement) {
    await ctx.tx.query(`UPDATE fulfillment_requirements SET status = 'canceled', version = version + 1 WHERE current_attempt_id = $1`, [attempt.id]);
    await ctx.tx.query(`UPDATE work_units SET state = 'canceled', version = version + 1 WHERE id = $1`, [attempt.work_unit_id]);
  }
  touchOrder(ctx, attempt.order_id);
}

/** First required station start: queued → preparing, consuming the full frozen recipe exactly once. */
export async function beginPreparation(ctx: LocationCtx, attempt: { id: string; order_id: string }): Promise<number> {
  const r = await ctx.tx.query(
    `UPDATE preparation_attempts SET state = 'preparing', consumed = true, started_at = now(), version = version + 1
     WHERE id = $1 AND state = 'queued' AND consumed = false RETURNING id, start_undos`,
    [attempt.id],
  );
  if (r.rowCount !== 1) throw conflict('ATTEMPT_NOT_QUEUED', 'This portion already started.');
  return consumeReservations(ctx, txBalances(ctx), { id: attempt.id, orderId: attempt.order_id, startUndos: r.rows[0].start_undos });
}

/** How long after tapping Start, Ready or Hand off the same person is offered to take it back. */
export const UNDO_START_SECONDS = 30;

/**
 * The reverse of beginPreparation, for a Start tapped by mistake: the portion is waiting again,
 * what it used is back on the shelf and held for it.
 */
export async function revertPreparation(ctx: LocationCtx, attempt: { id: string; order_id: string }): Promise<number> {
  const r = await ctx.tx.query(
    `UPDATE preparation_attempts SET state = 'queued', consumed = false, started_at = NULL, start_undos = start_undos + 1, version = version + 1
     WHERE id = $1 AND state = 'preparing' AND consumed = true RETURNING id`,
    [attempt.id],
  );
  if (r.rowCount !== 1) throw conflict('ATTEMPT_NOT_PREPARING', 'This portion is no longer being prepared.');
  return restoreConsumption(ctx, txBalances(ctx), { id: attempt.id, orderId: attempt.order_id });
}

export interface RunStatus {
  state: string;
  required: number;
  ready: number;
  openChanges: number;
}

/** Derive run state from its requirements. Ready only when every required attempt is ready, no change is unresolved and no released item is without a station. */
export async function recomputeRun(ctx: LocationCtx, runId: string): Promise<RunStatus> {
  const r = await ctx.tx.one(
    `SELECT r.id, r.state, r.order_id,
       (SELECT count(*)::int FROM fulfillment_requirements q WHERE q.run_id = r.id AND q.status = 'required') AS required,
       (SELECT count(*)::int FROM fulfillment_requirements q JOIN preparation_attempts a ON a.id = q.current_attempt_id
          WHERE q.run_id = r.id AND q.status = 'required' AND a.state = 'ready') AS ready,
       (SELECT count(*)::int FROM order_changes c WHERE c.order_id = r.order_id AND c.status = 'open') AS open_changes,
       (SELECT count(*)::int FROM order_lines l WHERE l.order_id = r.order_id AND l.blocked_reason IS NOT NULL AND NOT l.canceled) AS blocked
     FROM fulfillment_runs r WHERE r.id = $1 FOR UPDATE OF r`,
    [runId],
  );
  let state: string = r.state;
  if (state === 'active' || state === 'ready') {
    if (r.required === 0 && r.open_changes === 0) state = 'canceled';
    else if (r.required > 0 && r.ready === r.required && r.open_changes === 0 && r.blocked === 0) state = 'ready';
    else state = 'active';
  }
  if (state !== r.state) {
    await ctx.tx.query(`UPDATE fulfillment_runs SET state = $2, version = version + 1, closed_at = CASE WHEN $2 = 'canceled' THEN now() ELSE closed_at END WHERE id = $1`, [
      runId,
      state,
    ]);
  }
  await ctx.tx.query(`UPDATE commercial_orders SET kitchen_state = $2 WHERE id = $1 AND kitchen_state <> $2`, [r.order_id, state]);
  touchOrder(ctx, r.order_id);
  return { state, required: r.required, ready: r.ready, openChanges: r.open_changes };
}

export async function openRun(ctx: LocationCtx, orderId: string, kind: 'original' | 'replacement', reason: string | null): Promise<string> {
  const g = await ctx.tx.one<{ g: number }>('SELECT coalesce(max(generation), 0) + 1 AS g FROM fulfillment_runs WHERE order_id = $1', [orderId]);
  const run = await ctx.tx.one<{ id: string }>(
    `INSERT INTO fulfillment_runs (business_id, location_id, order_id, generation, kind, reason, opened_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [ctx.businessId, ctx.locationId, orderId, g.g, kind, reason, ctx.actor.userId],
  );
  await ctx.tx.query(`UPDATE commercial_orders SET current_run_id = $2, kitchen_state = 'active', first_released_at = coalesce(first_released_at, now()) WHERE id = $1`, [
    orderId,
    run.id,
  ]);
  return run.id;
}
