// Owner and manager read models. Everything is read from committed state inside one snapshot.
import type { PosAdapter } from '../../contracts/provider.ts';
import type { Tx } from '../../db/pool.ts';
import { pinPermissions, ROLE_CEILING, ROLE_DEFAULTS, type Role, type Scope } from '../../domain/permissions.ts';
import { plainAmount } from '../../domain/units.ts';
import { notFound, unprocessable } from '../../errors.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function assertUuid(v: string, what: string): string {
  if (!UUID.test(v)) throw notFound(what);
  return v;
}

const PAGE_TIME = /^([12]\d{3}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,6})?Z$/;

/** Where a list sorted by newest first, then id, goes on. The exact time (a JS date would cut it to
 *  milliseconds) and the id of the last row, so rows that share a time are neither skipped nor repeated. */
const pageCursor = (time: string, id: string) => `to_char(${time} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '_' || ${id}`;
const afterCursor = (time: string, id: string, t: string, i: string) =>
  `(${t}::timestamptz IS NULL OR ${time} < ${t}::timestamptz OR (${time} = ${t}::timestamptz AND ${id} > ${i}::uuid))`;

/** Reads a page cursor. The older form, a time without an id, still works for screens opened before. */
function readCursor(before: string | undefined): [time: string | null, id: string | null] {
  if (!before) return [null, null];
  const [time = '', id = null, more] = before.split('_');
  const seconds = PAGE_TIME.exec(time)?.[1];
  const real = seconds !== undefined && !Number.isNaN(Date.parse(`${seconds}Z`)) && new Date(`${seconds}Z`).toISOString().startsWith(seconds);
  if (!real || more !== undefined || (id !== null && !UUID.test(id))) throw unprocessable('INVALID_CURSOR', 'This list can’t be continued from here. Load it again.');
  return [time, id];
}

/**
 * Whether a balance is an estimate: recipes have used stock since the last count that settled it.
 * A count with no difference settles it too. An undone Start used nothing. `i` is the ingredient.
 */
const ESTIMATED = `EXISTS (SELECT 1 FROM stock_movements m WHERE m.location_id = i.location_id AND m.ingredient_id = i.id AND m.kind = 'consumption'
  AND m.location_sequence > coalesce((SELECT max(c.cutoff_sequence) FROM stock_counts c WHERE c.ingredient_id = i.id AND c.status = 'finalized'), 0)
  GROUP BY m.attempt_id HAVING sum(m.signed_qty) <> 0)`;

/** “New York”, from “America/New_York”: how a person says it. */
const zoneCity = (zone: string): string => (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ');

/** The service day a timestamp belongs to, using the location's time zone and cutoff. */
const SERVICE_DAY_NOW = `((now() AT TIME ZONE l.timezone) - l.service_day_cutoff::interval)::date`;

/** "1 item", "12 items". */
const some = (n: number | string, one: string) => `${n} ${one}${Number(n) === 1 ? '' : 's'}`;

export async function setupProgress(tx: Tx, scope: Scope): Promise<Record<string, unknown>> {
  const r = await tx.one(
    `SELECT l.name, l.timezone, to_char(l.service_day_cutoff, 'HH24:MI') AS cutoff,
       (SELECT status FROM pos_connections c WHERE c.location_id = l.id AND c.status <> 'disconnected') AS connection_status,
       (SELECT count(*)::int FROM menu_items m WHERE m.location_id = l.id AND m.active) AS menu_items,
       (SELECT count(*)::int FROM stations s WHERE s.location_id = l.id AND s.status = 'active') AS stations,
       (SELECT count(*)::int FROM ingredients i WHERE i.location_id = l.id AND i.active) AS ingredients,
       (SELECT count(*)::int FROM recipes x WHERE x.location_id = l.id AND x.current_version_id IS NOT NULL) AS recipes,
       (SELECT display_name FROM pos_connections c WHERE c.location_id = l.id AND c.status <> 'disconnected') AS connection_name,
       (SELECT count(*)::int FROM menu_items m WHERE m.location_id = l.id AND m.active AND m.recipe_id IS NOT NULL) AS tracked_items,
       (SELECT count(*)::int FROM commercial_orders o WHERE o.location_id = l.id) AS orders,
       (SELECT count(*)::int FROM ingredients i WHERE i.location_id = l.id AND i.active
          AND NOT EXISTS (SELECT 1 FROM stock_movements m WHERE m.ingredient_id = i.id)
          AND NOT EXISTS (SELECT 1 FROM stock_counts c WHERE c.ingredient_id = i.id AND c.status = 'finalized')) AS uncounted,
       (SELECT count(*)::int FROM menu_items m WHERE m.location_id = l.id AND m.active AND cardinality(m.station_ids) > 0) AS routed_items,
       (SELECT count(*)::int FROM location_grants g JOIN memberships mm ON mm.id = g.membership_id WHERE g.location_id = l.id AND g.revoked_at IS NULL AND mm.role <> 'owner' AND mm.status = 'active') AS staff,
       (SELECT count(*)::int FROM invitations i WHERE i.location_id = l.id AND i.redeemed_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) AS pending_invitations,
       (SELECT count(*)::int FROM devices d WHERE d.location_id = l.id AND d.status = 'active') AS devices
     FROM locations l WHERE l.id = $1`,
    [scope.locationId],
  );
  // Part 1 gets the kitchen screens working the same day. Part 2 is stock, and grows item by item
  // afterwards: an item without a recipe still flows through the kitchen and moves no stock.
  const kitchen = [
    { key: 'location', title: 'Restaurant and location', done: true, detail: `${r.name} · ${zoneCity(r.timezone)} time · day starts at ${r.cutoff}` },
    { key: 'pos_connect', title: 'Connect the POS', done: r.connection_status != null, detail: r.connection_status ? `${r.connection_name ?? 'POS'} connected` : 'Not connected' },
    {
      key: 'pos_map',
      title: 'Choose the POS location',
      done: ['mapped', 'verified', 'degraded'].includes(r.connection_status),
      detail:
        r.connection_status === 'verified'
          ? 'Mapped and verified by a received order'
          : ['mapped', 'degraded'].includes(r.connection_status)
            ? 'Mapped — not yet verified by an order'
            : 'Not mapped',
    },
    { key: 'menu', title: 'Import the menu', done: r.menu_items > 0, detail: some(r.menu_items, 'item') },
    { key: 'stations', title: 'Choose stations', done: r.stations > 0, detail: some(r.stations, 'station') },
    {
      key: 'routing',
      title: 'Send the menu to stations',
      done: r.menu_items > 0 && r.routed_items === r.menu_items,
      detail: `${r.routed_items} of ${r.menu_items} items ${Number(r.routed_items) === 1 ? 'has' : 'have'} a station`,
    },
    { key: 'device', title: 'Pair a kitchen screen', done: r.devices > 0, detail: some(r.devices, 'device') },
    { key: 'team', title: 'Invite staff', done: r.staff > 0 || r.pending_invitations > 0, detail: `${r.staff} staff · ${r.pending_invitations} pending` },
    { key: 'test_ticket', title: 'Send a test ticket', done: r.orders > 0, detail: r.orders > 0 ? 'A ticket has reached the kitchen' : 'No ticket received yet' },
  ];
  const stock = [
    {
      key: 'recipes',
      title: 'Recipes for your best sellers',
      done: r.tracked_items > 0,
      detail: `${r.tracked_items} of ${r.menu_items} items ${Number(r.tracked_items) === 1 ? 'tracks' : 'track'} stock`,
    },
    {
      key: 'opening_count',
      title: 'Opening count',
      done: r.ingredients > 0 && r.uncounted === 0,
      detail:
        r.ingredients === 0
          ? 'No ingredients yet'
          : r.uncounted === 0
            ? `${some(r.ingredients, 'ingredient')} counted`
            : `${r.uncounted} of ${r.ingredients} ingredients not counted yet`,
    },
  ];
  const parts = [
    { key: 'kitchen', title: 'The kitchen is live', steps: kitchen, done: kitchen.every((s) => s.done) },
    { key: 'stock', title: 'Every ingredient accounted for', steps: stock, done: stock.every((s) => s.done) },
  ];
  const steps = [...kitchen, ...stock];
  const next = steps.find((s) => !s.done) ?? null;
  return {
    parts,
    steps,
    kitchenLive: parts[0]?.done ?? false,
    complete: next === null,
    nextStep: next?.key ?? null,
    completedCount: steps.filter((s) => s.done).length,
    coverage: { tracked: r.tracked_items, total: r.menu_items },
  };
}

export async function overview(tx: Tx, scope: Scope): Promise<Record<string, unknown>> {
  const o = await tx.one(
    `SELECT
       (SELECT count(*)::int FROM commercial_orders o WHERE o.location_id = l.id AND o.kitchen_state = 'active') AS cooking,
       (SELECT count(*)::int FROM commercial_orders o WHERE o.location_id = l.id AND o.kitchen_state = 'ready') AS ready,
       (SELECT count(*)::int FROM commercial_orders o WHERE o.location_id = l.id AND o.kitchen_state = 'held' AND o.commercial_state = 'open' AND o.placed_at > now() - interval '18 hours') AS held,
       (SELECT count(DISTINCT c.order_id)::int FROM order_changes c WHERE c.location_id = l.id AND c.status = 'open') AS needs_decision,
       (SELECT count(*)::int FROM standing_handoffs h JOIN commercial_orders o ON o.id = h.order_id WHERE h.location_id = l.id AND o.service_day = ${SERVICE_DAY_NOW}) AS handed_off_today,
       (SELECT count(*)::int FROM commercial_orders o WHERE o.location_id = l.id AND o.service_day = ${SERVICE_DAY_NOW}) AS orders_today,
       (SELECT min(coalesce(o.first_released_at, o.placed_at)) FROM commercial_orders o WHERE o.location_id = l.id AND o.kitchen_state IN ('active', 'ready')) AS oldest_open_at,
       (SELECT count(*)::int FROM operational_exceptions e WHERE e.location_id = l.id AND e.status = 'open') AS open_exceptions,
       (SELECT count(*)::int FROM stock_balances b JOIN ingredients i ON i.id = b.ingredient_id WHERE b.location_id = l.id AND i.active AND (b.on_hand < 0 OR b.on_hand - b.reserved < 0)) AS negative_stock,
       (SELECT count(*)::int FROM stock_balances b JOIN ingredients i ON i.id = b.ingredient_id WHERE b.location_id = l.id AND i.active AND i.low_stock_threshold IS NOT NULL
          AND b.on_hand - b.reserved <= i.low_stock_threshold AND b.on_hand - b.reserved >= 0 AND b.on_hand >= 0) AS low_stock,
       (SELECT count(*)::int FROM preparation_attempts a WHERE a.location_id = l.id AND a.state IN ('queued', 'preparing', 'ready') AND a.coverage <> 'complete') AS incomplete_coverage,
       ${SERVICE_DAY_NOW} AS service_day, r.status AS runtime_status, r.authority_epoch
     FROM locations l JOIN location_runtime r ON r.location_id = l.id WHERE l.id = $1`,
    [scope.locationId],
  );
  const stations = (
    await tx.query(
      `SELECT s.id, s.label, count(t.id) FILTER (WHERE t.state = 'queued')::int AS queued, count(t.id) FILTER (WHERE t.state = 'preparing')::int AS preparing,
              min(a.created_at) FILTER (WHERE t.state IN ('queued', 'preparing')) AS oldest_at
       FROM stations s LEFT JOIN station_tasks t ON t.station_id = s.id AND t.state IN ('queued', 'preparing') LEFT JOIN preparation_attempts a ON a.id = t.attempt_id
       WHERE s.location_id = $1 AND s.status = 'active' GROUP BY s.id ORDER BY s.sort_order, s.label`,
      [scope.locationId],
    )
  ).rows.map((s) => ({ id: s.id, label: s.label, queued: s.queued, preparing: s.preparing, oldestAt: s.oldest_at }));
  const conn = await tx.maybeOne(
    `SELECT id, status, display_name, last_event_at, last_applied_at, last_error FROM pos_connections WHERE location_id = $1 AND status <> 'disconnected'`,
    [scope.locationId],
  );
  const attention = (
    await tx.query(`SELECT id, type, summary, order_id, created_at FROM operational_exceptions WHERE location_id = $1 AND status = 'open' ORDER BY created_at DESC LIMIT 5`, [
      scope.locationId,
    ])
  ).rows.map((e) => ({ id: e.id, type: e.type, summary: e.summary, orderId: e.order_id, createdAt: e.created_at }));
  return {
    serviceDay: o.service_day,
    kitchen: {
      cooking: o.cooking,
      ready: o.ready,
      held: o.held,
      needsDecision: o.needs_decision,
      handedOffToday: o.handed_off_today,
      ordersToday: o.orders_today,
      oldestOpenAt: o.oldest_open_at,
    },
    stations,
    inventory: { negative: o.negative_stock, low: o.low_stock, incompleteCoverage: o.incomplete_coverage },
    exceptions: { open: o.open_exceptions, latest: attention },
    integration: conn
      ? {
          connectionId: conn.id,
          status: conn.status,
          displayName: conn.display_name,
          lastEventAt: conn.last_event_at,
          lastAppliedAt: conn.last_applied_at,
          lastError: conn.last_error,
        }
      : null,
    authority: { status: o.runtime_status, epoch: o.authority_epoch },
  };
}

export async function ordersList(tx: Tx, scope: Scope, f: { q?: string; state?: string; serviceDay?: string; limit?: number; before?: string }): Promise<Record<string, unknown>> {
  if (f.serviceDay && !/^\d{4}-\d{2}-\d{2}$/.test(f.serviceDay)) throw unprocessable('INVALID_DATE', 'Service day is a date such as 2026-12-24.');
  const states = ['held', 'active', 'ready', 'handed_off', 'canceled', 'none'];
  if (f.state && f.state !== 'needs_decision' && !states.includes(f.state)) throw unprocessable('INVALID_FILTER', 'Unknown order state filter.');
  const limit = Math.min(100, Math.max(1, f.limit ?? 50));
  const rows = (
    await tx.query(
      `SELECT o.id, o.display_reference, o.external_order_id, o.service_type, o.table_ref, o.pickup_ref, o.kitchen_state, o.commercial_state, o.payment_state, o.placed_at, o.service_day,
              o.current_revision_no, ${pageCursor('o.placed_at', 'o.id')} AS cursor,
              (SELECT count(*)::int FROM fulfillment_runs r WHERE r.order_id = o.id) AS runs,
              (SELECT count(*)::int FROM fulfillment_runs r WHERE r.order_id = o.id AND r.kind = 'replacement') AS replacements,
              (SELECT count(*)::int FROM order_changes c WHERE c.order_id = o.id AND c.status = 'open') AS open_changes,
              (SELECT string_agg(trim(trailing '.' FROM trim(trailing '0' FROM l.ordered_qty::text)) || ' × ' || l.name, ', ' ORDER BY l.external_line_id) FROM order_lines l WHERE l.order_id = o.id AND NOT l.canceled) AS summary
       FROM commercial_orders o
       WHERE o.location_id = $1
         AND ($2::text IS NULL OR o.display_reference ILIKE '%' || $2 || '%' OR o.table_ref ILIKE '%' || $2 || '%' OR o.pickup_ref ILIKE '%' || $2 || '%' OR o.external_order_id ILIKE '%' || $2 || '%'
              OR EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id AND l.name ILIKE '%' || $2 || '%'))
         AND ($3::text IS NULL OR ($3 = 'needs_decision' AND EXISTS (SELECT 1 FROM order_changes c WHERE c.order_id = o.id AND c.status = 'open')) OR o.kitchen_state = $3)
         AND ($4::date IS NULL OR o.service_day = $4::date)
         AND ${afterCursor('o.placed_at', 'o.id', '$5', '$6')}
       ORDER BY o.placed_at DESC, o.id LIMIT $7`,
      [scope.locationId, f.q?.trim() ? f.q.trim().replace(/[%_\\]/g, (c) => `\\${c}`) : null, f.state ?? null, f.serviceDay ?? null, ...readCursor(f.before), limit + 1],
    )
  ).rows;
  const page = rows.slice(0, limit);
  return {
    orders: page.map((o) => ({
      id: o.id,
      displayReference: o.display_reference,
      externalOrderId: o.external_order_id,
      serviceType: o.service_type,
      tableRef: o.table_ref,
      pickupRef: o.pickup_ref,
      kitchenState: o.kitchen_state,
      commercialState: o.commercial_state,
      paymentState: o.payment_state,
      placedAt: o.placed_at,
      serviceDay: o.service_day,
      revisionNo: o.current_revision_no,
      runs: o.runs,
      replacements: o.replacements,
      openChanges: o.open_changes,
      summary: o.summary ?? '',
    })),
    nextBefore: rows.length > limit ? page[page.length - 1].cursor : null,
  };
}

export async function orderDetail(tx: Tx, scope: Scope, orderId: string): Promise<Record<string, unknown>> {
  assertUuid(orderId, 'Order');
  const o = await tx.maybeOne('SELECT * FROM commercial_orders WHERE id = $1 AND location_id = $2', [orderId, scope.locationId]);
  if (!o) throw notFound('Order');
  const lines = (await tx.query('SELECT * FROM order_lines WHERE order_id = $1 ORDER BY external_line_id', [orderId])).rows;
  const runs = (
    await tx.query(
      // Time in the kitchen: from reaching it to handoff, or to now while the run is still open.
      `SELECT r.*, u.display_name AS opened_by_name, h.committed_at AS handed_off_at, c.display_name AS closed_by_name,
              r.state IN ('active', 'ready') AND now() - r.opened_at > make_interval(mins => l.target_ticket_minutes) AS can_close,
              CASE WHEN h.closed_by_manager THEN NULL WHEN h.id IS NOT NULL OR r.state IN ('active', 'ready') THEN round(extract(epoch FROM (coalesce(h.committed_at, now()) - r.opened_at)))::int END AS seconds,
              CASE WHEN h.closed_by_manager THEN NULL WHEN h.id IS NOT NULL OR r.state IN ('active', 'ready') THEN coalesce(h.committed_at, now()) - r.opened_at > make_interval(mins => l.target_ticket_minutes) END AS late
       FROM fulfillment_runs r JOIN locations l ON l.id = r.location_id LEFT JOIN users u ON u.id = r.opened_by LEFT JOIN users c ON c.id = r.closed_by LEFT JOIN standing_handoffs h ON h.run_id = r.id
       WHERE r.order_id = $1 ORDER BY r.generation`,
      [orderId],
    )
  ).rows;
  const attempts = (
    await tx.query(
      `SELECT a.*, w.order_line_id, w.portion_no, (q.current_attempt_id = a.id AND q.status = 'required') AS current
       FROM preparation_attempts a JOIN work_units w ON w.id = a.work_unit_id LEFT JOIN fulfillment_requirements q ON q.work_unit_id = w.id AND q.run_id = a.run_id
       WHERE a.order_id = $1 ORDER BY w.order_line_id, w.portion_no, a.attempt_number`,
      [orderId],
    )
  ).rows;
  const tasks = (
    await tx.query(
      `SELECT t.*, s.label, us.display_name AS started_by_name, ur.display_name AS ready_by_name FROM station_tasks t JOIN stations s ON s.id = t.station_id
       LEFT JOIN users us ON us.id = t.started_by LEFT JOIN users ur ON ur.id = t.ready_by WHERE t.order_id = $1 ORDER BY s.sort_order`,
      [orderId],
    )
  ).rows;
  const movements = (
    await tx.query(
      `SELECT m.id, m.attempt_id, m.ingredient_id, i.name AS ingredient, i.base_unit, m.signed_qty, m.kind, m.on_hand_after, m.location_sequence, m.occurred_at, u.display_name AS actor
       FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id LEFT JOIN users u ON u.id = m.actor_user_id WHERE m.order_id = $1 ORDER BY m.location_sequence`,
      [orderId],
    )
  ).rows;
  const reservations = (
    await tx.query(
      `SELECT r.attempt_id, i.name AS ingredient, i.base_unit, r.initial_qty, r.remaining_qty, r.state FROM stock_reservations r JOIN ingredients i ON i.id = r.ingredient_id
       JOIN preparation_attempts a ON a.id = r.attempt_id WHERE a.order_id = $1 ORDER BY i.name`,
      [orderId],
    )
  ).rows;
  const changes = (await tx.query('SELECT * FROM order_changes WHERE order_id = $1 ORDER BY created_at', [orderId])).rows;
  const decisions = (
    await tx.query('SELECT d.*, u.display_name AS actor FROM order_change_decisions d LEFT JOIN users u ON u.id = d.actor_user_id WHERE d.order_id = $1 ORDER BY d.created_at', [
      orderId,
    ])
  ).rows;
  const handoffs = (
    await tx.query(
      'SELECT h.*, r.generation, r.kind, u.display_name AS actor, x.display_name AS undone_by_name FROM handoffs h JOIN fulfillment_runs r ON r.id = h.run_id LEFT JOIN users u ON u.id = h.actor_user_id LEFT JOIN users x ON x.id = h.undone_by WHERE h.order_id = $1 ORDER BY h.committed_at',
      [orderId],
    )
  ).rows;
  const revisions = (await tx.query('SELECT id, provider_revision, source, received_at FROM order_revisions WHERE order_id = $1 ORDER BY received_at', [orderId])).rows;
  const dispositions = (
    await tx.query(
      'SELECT d.attempt_id, d.classification, d.qty, d.reason, u.display_name AS actor, d.created_at FROM inventory_dispositions d JOIN preparation_attempts a ON a.id = d.attempt_id LEFT JOIN users u ON u.id = d.actor_user_id WHERE a.order_id = $1',
      [orderId],
    )
  ).rows;

  // A single ordered timeline linking POS revisions, kitchen actions, decisions and stock movements.
  const timeline: Array<{ at: string; kind: string; text: string; actor: string | null; refId: string | null }> = [];
  for (const [i, r] of revisions.entries())
    timeline.push({ at: r.received_at, kind: 'pos_revision', text: i === 0 ? 'Order received from the POS' : 'Order updated from the POS', actor: null, refId: r.id });
  for (const r of runs)
    timeline.push({
      at: r.opened_at,
      kind: 'run_opened',
      text: r.kind === 'replacement' ? `Replacement sent to the kitchen: ${r.reason}` : r.generation > 1 ? 'Later items sent to the kitchen' : 'Sent to the kitchen',
      actor: r.opened_by_name,
      refId: r.id,
    });
  for (const t of tasks) {
    const a = attempts.find((x) => x.id === t.attempt_id);
    const what = `${a?.snapshot.itemName ?? 'Portion'} #${a?.portion_no ?? ''}`.trim();
    if (t.started_at) timeline.push({ at: t.started_at, kind: 'task_started', text: `${t.label} started ${what}`, actor: t.started_by_name, refId: t.id });
    if (t.ready_at) timeline.push({ at: t.ready_at, kind: 'task_ready', text: `${t.label} marked ${what} ready`, actor: t.ready_by_name, refId: t.id });
  }
  for (const m of movements)
    timeline.push({
      at: m.occurred_at,
      kind: 'stock_movement',
      text: movementText(m),
      actor: m.actor,
      refId: m.id,
    });
  for (const c of changes) timeline.push({ at: c.created_at, kind: 'change_opened', text: c.summary, actor: null, refId: c.id });
  for (const d of decisions)
    timeline.push({
      at: d.created_at,
      kind: 'change_decided',
      text: decisionText(d),
      actor: d.actor,
      refId: d.change_id,
    });
  for (const h of handoffs.filter((x) => x.undone_at)) timeline.push({ at: h.undone_at, kind: 'handoff_undone', text: 'Hand off undone', actor: h.undone_by_name, refId: h.id });
  for (const r of runs.filter((x) => x.closed_outcome))
    timeline.push({
      at: r.closed_at,
      kind: 'ticket_closed',
      text: r.closed_outcome === 'cooked' ? 'Ticket closed: it was cooked' : 'Ticket closed: it was not cooked',
      actor: r.closed_by_name,
      refId: r.id,
    });
  for (const h of handoffs.filter((x) => !x.closed_by_manager))
    timeline.push({
      at: h.committed_at,
      kind: 'handoff',
      text: h.kind === 'replacement' ? 'Replacement handed off' : h.generation > 1 ? 'Later items handed off' : 'Order handed off',
      actor: h.actor,
      refId: h.id,
    });
  timeline.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  return {
    order: {
      id: o.id,
      displayReference: o.display_reference,
      externalOrderId: o.external_order_id,
      serviceType: o.service_type,
      tableRef: o.table_ref,
      pickupRef: o.pickup_ref,
      kitchenState: o.kitchen_state,
      commercialState: o.commercial_state,
      paymentState: o.payment_state,
      placedAt: o.placed_at,
      serviceDay: o.service_day,
      revisionNo: o.current_revision_no,
      version: o.version,
      recoveryRequired: o.recovery_required,
    },
    lines: lines.map((l) => ({
      id: l.id,
      name: l.name,
      orderedQuantity: l.ordered_qty,
      releasedQuantity: l.released_qty,
      hold: l.hold_state,
      scheduledFor: l.scheduled_for,
      canceled: l.canceled,
      modifiers: l.modifiers,
      note: l.note,
      blockedReason: l.blocked_reason,
    })),
    runs: runs.map((r) => ({
      id: r.id,
      generation: r.generation,
      kind: r.kind,
      state: r.state,
      version: r.version,
      reason: r.reason,
      openedAt: r.opened_at,
      openedBy: r.opened_by_name,
      handedOffAt: r.handed_off_at,
      seconds: r.seconds,
      late: r.late,
      // A late ticket nobody finished: a manager may close it with kitchen.closeTicket.
      canClose: r.can_close && scope.permissions.has('exceptions.manage') && o.recovery_required !== true,
      closedOutcome: r.closed_outcome,
      closedBy: r.closed_by_name,
      attempts: attempts
        .filter((a) => a.run_id === r.id)
        .map((a) => ({
          id: a.id,
          orderLineId: a.order_line_id,
          portionNo: a.portion_no,
          attemptNumber: a.attempt_number,
          current: a.current === true,
          state: a.state,
          version: a.version,
          quantity: a.qty,
          itemName: a.snapshot.itemName,
          modifiers: a.snapshot.modifiers ?? [],
          note: a.snapshot.note ?? null,
          recipe: a.snapshot.recipe ?? null,
          components: a.snapshot.components ?? [],
          coverage: a.coverage,
          consumed: a.consumed,
          remakeOfId: a.remake_of_id,
          remakeReason: a.remake_reason,
          disposition: a.disposition,
          canceledReason: a.canceled_reason,
          startedAt: a.started_at,
          readyAt: a.ready_at,
          tasks: tasks
            .filter((t) => t.attempt_id === a.id)
            .map((t) => ({
              id: t.id,
              stationId: t.station_id,
              stationLabel: t.label,
              state: t.state,
              startedAt: t.started_at,
              startedBy: t.started_by_name,
              readyAt: t.ready_at,
              readyBy: t.ready_by_name,
            })),
          reservations: reservations
            .filter((x) => x.attempt_id === a.id)
            .map((x) => ({ ingredient: x.ingredient, baseUnit: x.base_unit, initialQuantity: x.initial_qty, remainingQuantity: x.remaining_qty, state: x.state })),
          movements: movements
            .filter((m) => m.attempt_id === a.id)
            .map((m) => ({
              id: m.id,
              ingredientId: m.ingredient_id,
              ingredient: m.ingredient,
              baseUnit: m.base_unit,
              quantity: m.signed_qty,
              kind: m.kind,
              onHandAfter: m.on_hand_after,
              sequence: m.location_sequence,
              occurredAt: m.occurred_at,
              actor: m.actor,
            })),
          dispositionRecord:
            dispositions
              .filter((d) => d.attempt_id === a.id)
              .map((d) => ({ classification: d.classification, quantity: d.qty, reason: d.reason, actor: d.actor, at: d.created_at }))[0] ?? null,
        })),
    })),
    changes: changes.map((c) => ({
      id: c.id,
      kind: c.kind,
      summary: c.summary,
      status: c.status,
      attemptId: c.attempt_id,
      sourceRevisionNo: c.source_revision_no,
      createdAt: c.created_at,
      closedAt: c.closed_at,
      decisions: decisions
        .filter((d) => d.change_id === c.id)
        .map((d) => ({ decision: d.decision, disposition: d.disposition, reason: d.reason, actor: d.actor, status: d.status, at: d.created_at })),
    })),
    handoffs: handoffs.filter((h) => !h.undone_at).map((h) => ({ id: h.id, generation: h.generation, kind: h.kind, committedAt: h.committed_at, actor: h.actor })),
    timeline,
  };
}

/** One stock change in an order's timeline, in the words a manager would use. */
function movementText(m: Record<string, any>): string {
  const taken = String(m.signed_qty).startsWith('-');
  const what = `${plainAmount(String(m.signed_qty).replace(/^-/, ''), m.base_unit)} ${m.ingredient}`;
  // A consumption with a positive quantity is a Start that was taken back.
  if (m.kind === 'consumption') return taken ? `Used ${what}` : `Start undone: ${what} back in stock`;
  if (m.kind === 'spoilage') return `Waste recorded: ${what}`;
  return `Stock corrected: ${taken ? '−' : '+'}${what}`;
}

const DECISIONS: Record<string, string> = {
  retain: 'Kept as made',
  cancel: 'Item stopped',
  replace: 'Remade with the change',
  dismiss: 'Change acknowledged',
  open_replacement_run: 'Replacement sent',
};
const FOOD: Record<string, string> = { waste: 'thrown away', comped: 'comped to guest', staff_meal: 'staff meal', served_anyway: 'served anyway' };

function decisionText(d: Record<string, any>): string {
  const food = FOOD[d.disposition] ? ` (${FOOD[d.disposition]})` : '';
  return `${DECISIONS[d.decision] ?? 'Decided'}${food}: ${d.reason}${d.status === 'superseded' ? ' · replaced by a later change in the POS' : ''}`;
}

function stockStatus(onHand: number, reserved: number, threshold: string | null): 'negative' | 'low' | 'ok' {
  const available = onHand - reserved;
  if (onHand < 0 || available < 0) return 'negative';
  if (threshold !== null && available <= Number(threshold)) return 'low';
  return 'ok';
}

export async function inventoryList(tx: Tx, scope: Scope): Promise<Record<string, unknown>> {
  const rows = (
    await tx.query(
      `SELECT i.id, i.name, i.base_unit, i.dimension, i.low_stock_threshold, i.active, b.on_hand, b.reserved, (b.on_hand - b.reserved) AS available, b.quarantined,
              (SELECT c.id FROM stock_counts c WHERE c.ingredient_id = i.id AND c.status = 'open') AS open_count_id,
              (SELECT max(m.occurred_at) FROM stock_movements m WHERE m.ingredient_id = i.id) AS last_movement_at,
              ${ESTIMATED} AS estimated
       FROM ingredients i JOIN stock_balances b ON b.ingredient_id = i.id WHERE i.location_id = $1 AND i.active ORDER BY lower(i.name)`,
      [scope.locationId],
    )
  ).rows;
  const coverage = (
    await tx.query(
      `SELECT m.id, m.name, (m.recipe_id IS NULL) AS missing_recipe, (cardinality(m.station_ids) = 0) AS unrouted FROM menu_items m
       WHERE m.location_id = $1 AND m.active AND (m.recipe_id IS NULL OR cardinality(m.station_ids) = 0) ORDER BY m.name`,
      [scope.locationId],
    )
  ).rows;
  return {
    ingredients: rows.map((r) => ({
      id: r.id,
      name: r.name,
      baseUnit: r.base_unit,
      dimension: r.dimension,
      onHand: r.on_hand,
      reserved: r.reserved,
      available: r.available,
      lowStockThreshold: r.low_stock_threshold,
      status: stockStatus(Number(r.on_hand), Number(r.reserved), r.low_stock_threshold),
      quarantined: r.quarantined,
      openCountId: r.open_count_id,
      lastMovementAt: r.last_movement_at,
      estimated: r.estimated,
    })),
    missingCoverage: coverage.map((c) => ({ menuItemId: c.id, name: c.name, missingRecipe: c.missing_recipe, unrouted: c.unrouted })),
  };
}

export async function ingredientDetail(tx: Tx, scope: Scope, ingredientId: string, f: { beforeSequence?: number; limit?: number }): Promise<Record<string, unknown>> {
  assertUuid(ingredientId, 'Ingredient');
  const i = await tx.maybeOne(
    `SELECT i.*, b.on_hand, b.reserved, (b.on_hand - b.reserved) AS available, b.quarantined, ${ESTIMATED} AS estimated FROM ingredients i JOIN stock_balances b ON b.ingredient_id = i.id WHERE i.id = $1 AND i.location_id = $2`,
    [ingredientId, scope.locationId],
  );
  if (!i) throw notFound('Ingredient');
  // What this ingredient did today, by the restaurant's own service day. An undone Start is a
  // consumption with the opposite sign, so "used" is what was really used.
  const day = await tx.one(
    `SELECT round(coalesce(-sum(m.signed_qty) FILTER (WHERE m.kind = 'consumption'), 0), 3)::text AS used, round(coalesce(-sum(m.signed_qty) FILTER (WHERE m.kind = 'spoilage'), 0), 3)::text AS wasted
     FROM locations l LEFT JOIN stock_movements m ON m.location_id = l.id AND m.ingredient_id = $1
       AND m.occurred_at >= ((${SERVICE_DAY_NOW} + l.service_day_cutoff) AT TIME ZONE l.timezone)
       AND NOT (m.kind = 'spoilage' AND EXISTS (SELECT 1 FROM stock_movements c WHERE c.corrects_movement_id = m.id))
     WHERE l.id = $2 GROUP BY l.id`,
    [ingredientId, scope.locationId],
  );
  const limit = Math.min(200, Math.max(1, f.limit ?? 60));
  const movements = (
    await tx.query(
      `SELECT m.id, m.kind, m.signed_qty, m.on_hand_after, m.location_sequence, m.occurred_at, m.reason, m.entered_qty, m.entered_unit, m.order_id, m.attempt_id, m.corrects_movement_id, m.source_type,
              u.display_name AS actor, d.label AS device, o.display_reference, a.attempt_number, w.portion_no, a.snapshot->>'itemName' AS item_name,
              (SELECT c.id FROM stock_movements c WHERE c.corrects_movement_id = m.id) AS corrected_by
       FROM stock_movements m LEFT JOIN users u ON u.id = m.actor_user_id LEFT JOIN devices d ON d.id = m.actor_device_id LEFT JOIN commercial_orders o ON o.id = m.order_id
       LEFT JOIN preparation_attempts a ON a.id = m.attempt_id LEFT JOIN work_units w ON w.id = a.work_unit_id
       WHERE m.ingredient_id = $1 AND ($2::bigint IS NULL OR m.location_sequence < $2) ORDER BY m.location_sequence DESC LIMIT $3`,
      [ingredientId, f.beforeSequence ?? null, limit + 1],
    )
  ).rows;
  const page = movements.slice(0, limit);
  const reservations = (
    await tx.query(
      `SELECT r.id, r.remaining_qty, r.attempt_id, o.id AS order_id, o.display_reference, a.snapshot->>'itemName' AS item_name, w.portion_no, r.created_at
       FROM stock_reservations r JOIN preparation_attempts a ON a.id = r.attempt_id JOIN commercial_orders o ON o.id = a.order_id JOIN work_units w ON w.id = a.work_unit_id
       WHERE r.ingredient_id = $1 AND r.state = 'active' ORDER BY r.created_at`,
      [ingredientId],
    )
  ).rows;
  const conversions = (
    await tx.query(
      `SELECT DISTINCT ON (from_unit) id, from_unit, kind, base_per_unit, version FROM unit_conversions WHERE ingredient_id = $1 AND active ORDER BY from_unit, version DESC`,
      [ingredientId],
    )
  ).rows;
  const counts = (
    await tx.query(
      `SELECT c.id, c.status, c.cutoff_sequence, c.cutoff_at, c.expected_at_cutoff, c.observed_qty, c.timing, c.adjustment_qty, c.status_reason, c.finalized_at, uo.display_name AS opened_by, uf.display_name AS finalized_by
       FROM stock_counts c LEFT JOIN users uo ON uo.id = c.opened_by LEFT JOIN users uf ON uf.id = c.finalized_by WHERE c.ingredient_id = $1 ORDER BY c.created_at DESC LIMIT 10`,
      [ingredientId],
    )
  ).rows;
  const usedBy = (
    await tx.query(
      `SELECT DISTINCT r.id, r.name FROM recipes r JOIN recipe_components c ON c.recipe_version_id = r.current_version_id WHERE c.ingredient_id = $1 ORDER BY r.name`,
      [ingredientId],
    )
  ).rows;
  return {
    ingredient: {
      id: i.id,
      name: i.name,
      baseUnit: i.base_unit,
      dimension: i.dimension,
      lowStockThreshold: i.low_stock_threshold,
      active: i.active,
      onHand: i.on_hand,
      reserved: i.reserved,
      available: i.available,
      status: stockStatus(Number(i.on_hand), Number(i.reserved), i.low_stock_threshold),
      quarantined: i.quarantined,
      estimated: i.estimated,
      usedToday: day.used,
      wastedToday: day.wasted,
    },
    conversions: conversions.map((c) => ({ id: c.id, fromUnit: c.from_unit, kind: c.kind, basePerUnit: c.base_per_unit, version: c.version })),
    reservations: reservations.map((r) => ({
      id: r.id,
      quantity: r.remaining_qty,
      attemptId: r.attempt_id,
      orderId: r.order_id,
      orderReference: r.display_reference,
      itemName: r.item_name,
      portionNo: r.portion_no,
      createdAt: r.created_at,
    })),
    movements: page.map((m) => ({
      id: m.id,
      kind: m.kind,
      quantity: m.signed_qty,
      onHandAfter: m.on_hand_after,
      sequence: m.location_sequence,
      occurredAt: m.occurred_at,
      reason: m.reason,
      enteredQuantity: m.entered_qty,
      enteredUnit: m.entered_unit,
      actor: m.actor,
      device: m.device,
      orderId: m.order_id,
      orderReference: m.display_reference,
      attemptId: m.attempt_id,
      attemptNumber: m.attempt_number,
      portionNo: m.portion_no,
      itemName: m.item_name,
      correctsMovementId: m.corrects_movement_id,
      correctedByMovementId: m.corrected_by,
    })),
    nextBeforeSequence: movements.length > limit ? page[page.length - 1].location_sequence : null,
    counts: counts.map((c) => ({
      id: c.id,
      status: c.status,
      cutoffSequence: c.cutoff_sequence,
      cutoffAt: c.cutoff_at,
      expectedAtCutoff: c.expected_at_cutoff,
      observedQuantity: c.observed_qty,
      timing: c.timing,
      adjustment: c.adjustment_qty,
      statusReason: c.status_reason,
      openedBy: c.opened_by,
      finalizedBy: c.finalized_by,
      finalizedAt: c.finalized_at,
    })),
    usedByRecipes: usedBy.map((r) => ({ id: r.id, name: r.name })),
  };
}

export async function recipes(tx: Tx, scope: Scope): Promise<Record<string, unknown>> {
  const list = (
    await tx.query(
      `SELECT r.id, r.name, v.id AS version_id, v.version_number, v.published_at, u.display_name AS published_by,
              (SELECT count(*)::int FROM recipe_versions x WHERE x.recipe_id = r.id) AS versions,
              (SELECT coalesce(json_agg(json_build_object('ingredientId', c.ingredient_id, 'ingredient', i.name, 'baseUnit', i.base_unit, 'baseQuantity', c.base_qty::text, 'enteredQuantity', c.entered_qty::text, 'enteredUnit', c.entered_unit) ORDER BY i.name), '[]')
                 FROM recipe_components c JOIN ingredients i ON i.id = c.ingredient_id WHERE c.recipe_version_id = v.id) AS components,
              (SELECT coalesce(json_agg(json_build_object('externalModifierId', m.external_modifier_id, 'effect', m.effect, 'ingredientId', m.ingredient_id, 'ingredient', i.name, 'baseUnit', i.base_unit, 'deltaBaseQuantity', m.delta_base_qty::text,
                   'modifierName', (SELECT mm.name FROM menu_modifiers mm WHERE mm.location_id = r.location_id AND mm.external_modifier_id = m.external_modifier_id LIMIT 1)) ORDER BY m.external_modifier_id), '[]')
                 FROM recipe_modifier_rules m LEFT JOIN ingredients i ON i.id = m.ingredient_id WHERE m.recipe_version_id = v.id) AS modifier_rules,
              (SELECT coalesce(json_agg(json_build_object('menuItemId', mi.id, 'name', mi.name)), '[]') FROM menu_items mi WHERE mi.recipe_id = r.id AND mi.active) AS menu_items
       FROM recipes r LEFT JOIN recipe_versions v ON v.id = r.current_version_id LEFT JOIN users u ON u.id = v.published_by WHERE r.location_id = $1 ORDER BY lower(r.name)`,
      [scope.locationId],
    )
  ).rows;
  return {
    recipes: list.map((r) => ({
      id: r.id,
      name: r.name,
      currentVersionId: r.version_id,
      versionNumber: r.version_number,
      versions: r.versions,
      publishedAt: r.published_at,
      publishedBy: r.published_by,
      components: r.components,
      modifierRules: r.modifier_rules,
      menuItems: r.menu_items,
    })),
  };
}

export async function recipeVersions(tx: Tx, scope: Scope, recipeId: string): Promise<Record<string, unknown>> {
  assertUuid(recipeId, 'Recipe');
  const r = await tx.maybeOne('SELECT id, name, current_version_id FROM recipes WHERE id = $1 AND location_id = $2', [recipeId, scope.locationId]);
  if (!r) throw notFound('Recipe');
  const versions = (
    await tx.query(
      `SELECT v.id, v.version_number, v.published_at, u.display_name AS published_by,
              (SELECT coalesce(json_agg(json_build_object('ingredient', i.name, 'baseUnit', i.base_unit, 'baseQuantity', c.base_qty::text) ORDER BY i.name), '[]') FROM recipe_components c JOIN ingredients i ON i.id = c.ingredient_id WHERE c.recipe_version_id = v.id) AS components,
              (SELECT count(*)::int FROM preparation_attempts a WHERE a.snapshot->'recipe'->>'recipeVersionId' = v.id::text AND a.state IN ('queued', 'preparing', 'ready')) AS open_tickets
       FROM recipe_versions v LEFT JOIN users u ON u.id = v.published_by WHERE v.recipe_id = $1 ORDER BY v.version_number DESC`,
      [recipeId],
    )
  ).rows;
  return {
    recipe: { id: r.id, name: r.name },
    versions: versions.map((v) => ({
      id: v.id,
      versionNumber: v.version_number,
      current: v.id === r.current_version_id,
      publishedAt: v.published_at,
      publishedBy: v.published_by,
      components: v.components,
      openTickets: v.open_tickets,
    })),
  };
}

export async function menu(tx: Tx, scope: Scope): Promise<Record<string, unknown>> {
  const items = (
    await tx.query(
      `SELECT m.id, m.external_item_id, m.external_variation_id, m.name, m.variation_name, m.quantity_kind, m.recipe_id, r.name AS recipe_name, m.station_ids, m.category, m.routing_version, m.active
       FROM menu_items m LEFT JOIN recipes r ON r.id = m.recipe_id WHERE m.location_id = $1 AND m.active ORDER BY lower(m.name)`,
      [scope.locationId],
    )
  ).rows;
  const modifiers = (
    await tx.query('SELECT id, external_modifier_id, name, group_name FROM menu_modifiers WHERE location_id = $1 AND active ORDER BY group_name NULLS LAST, name', [
      scope.locationId,
    ])
  ).rows;
  const stationRows = (
    await tx.query(`SELECT id, label, sort_order, status FROM stations WHERE location_id = $1 AND status = 'active' ORDER BY sort_order, label`, [scope.locationId])
  ).rows;
  return {
    items: items.map((m) => ({
      id: m.id,
      externalItemId: m.external_item_id,
      externalVariationId: m.external_variation_id,
      name: m.name,
      variationName: m.variation_name,
      quantityKind: m.quantity_kind,
      category: m.category,
      recipeId: m.recipe_id,
      recipeName: m.recipe_name,
      stationIds: m.station_ids,
      routingVersion: m.routing_version,
      ready: m.recipe_id !== null && m.station_ids.length > 0,
    })),
    modifiers: modifiers.map((m) => ({ id: m.id, externalModifierId: m.external_modifier_id, name: m.name, groupName: m.group_name })),
    stations: stationRows.map((s) => ({ id: s.id, label: s.label, sortOrder: s.sort_order })),
    categories: menuCategories(items),
  };
}

/**
 * The menu's categories as the POS files them, for routing a whole category at once. `stationIds`
 * is the routing every item in the category shares, or null when its items differ. Items the POS
 * filed under no category come last, with a null name.
 */
function menuCategories(items: Array<{ category: string | null; station_ids: string[] }>): Array<Record<string, unknown>> {
  const groups = new Map<string | null, Array<{ station_ids: string[] }>>();
  for (const i of items) groups.set(i.category, [...(groups.get(i.category) ?? []), i]);
  const key = (ids: string[]) => [...ids].sort().join(',');
  return [...groups.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
    .map(([name, list]) => {
      const first = list[0]?.station_ids ?? [];
      const same = list.every((i) => key(i.station_ids) === key(first));
      return { name, items: list.length, routed: list.filter((i) => i.station_ids.length > 0).length, stationIds: same ? first : null };
    });
}

export async function team(tx: Tx, scope: Scope): Promise<Record<string, unknown>> {
  // A manager who looks after the kitchen staff sees those people and nothing about anyone else.
  const all = scope.permissions.has('team.manage');
  const isKitchen = (role: string) => role === 'kitchen' || role === 'expediter';
  const members = (
    await tx.query(
      `SELECT m.id, u.display_name, u.email, m.role, m.status, (m.pin_hash IS NOT NULL) AS has_pin,
              auth_looks_after_everywhere($2, m.id, CASE WHEN m.role IN ('kitchen', 'expediter') THEN $3::text[] ELSE $4::text[] END) AS looked_after, g.permissions, g.station_ids, g.reason, g.expires_at, g.created_at AS granted_at
       FROM memberships m JOIN users u ON u.id = m.user_id
       LEFT JOIN location_grants g ON g.membership_id = m.id AND g.location_id = $1 AND g.revoked_at IS NULL
       WHERE m.status = 'active' AND (m.role = 'owner' OR g.id IS NOT NULL) ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, lower(u.display_name)`,
      [scope.locationId, scope.userId, pinPermissions('kitchen'), pinPermissions('manager')],
    )
  ).rows;
  const invitations = (
    await tx.query(
      `SELECT i.id, i.display_name, i.email, i.role, i.permissions, i.station_ids, i.expires_at, i.grant_reason, i.grant_expires_at, u.display_name AS created_by, i.created_at
       FROM invitations i JOIN users u ON u.id = i.created_by WHERE i.location_id = $1 AND i.redeemed_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() ORDER BY i.created_at DESC`,
      [scope.locationId],
    )
  ).rows;
  return {
    // False: only the PINs and removal of the kitchen and pass staff listed.
    canManageAll: all,
    members: members
      .filter((m) => all || isKitchen(m.role))
      .map((m) => ({
        membershipId: m.id,
        displayName: m.display_name,
        email: all ? m.email : null,
        role: m.role,
        hasPin: m.has_pin,
        permissions: m.role === 'owner' ? null : m.permissions,
        stationIds: m.station_ids ?? null,
        reason: m.reason,
        expiresAt: m.expires_at,
        expired: m.expires_at !== null && new Date(m.expires_at).getTime() < Date.now(),
        isYou: m.id === scope.membershipId,
        canSetPin: m.id === scope.membershipId || (m.role !== 'owner' && m.looked_after),
        canRemove: m.id !== scope.membershipId && m.role !== 'owner',
        // Only the owner, and only for people who sign in with a password.
        canResetPassword: scope.permissions.has('business.manage') && m.id !== scope.membershipId && m.role !== 'owner' && !isKitchen(m.role),
      })),
    invitations: invitations
      .filter(() => all)
      .map((i) => ({
        id: i.id,
        displayName: i.display_name,
        email: i.email,
        role: i.role,
        permissions: i.permissions,
        stationIds: i.station_ids,
        expiresAt: i.expires_at,
        reason: i.grant_reason,
        accessEndsAt: i.grant_expires_at,
        createdBy: i.created_by,
        createdAt: i.created_at,
      })),
    // What this person may offer when inviting or changing access: the role's ceiling, limited to
    // what they hold themselves. The command handler enforces the same rule.
    roles: (['manager', 'kitchen', 'expediter', 'support'] as Role[])
      .filter(() => all)
      .map((role) => ({
        role,
        defaults: ROLE_DEFAULTS[role].filter((p) => scope.permissions.has(p)),
        allowed: ROLE_CEILING[role].filter((p) => scope.permissions.has(p)),
      })),
    stations: await activeStations(tx, scope.locationId),
  };
}

export async function devices(tx: Tx, scope: Scope): Promise<Record<string, unknown>> {
  const rows = (
    await tx.query(
      `SELECT d.id, d.label, d.mode, d.station_ids, d.status, d.enrolled_at, d.last_seen_at, d.revoked_at, u.display_name AS enrolled_by,
              (SELECT uu.display_name FROM sessions s JOIN users uu ON uu.id = s.user_id WHERE s.device_id = d.id AND s.revoked_at IS NULL AND s.expires_at > now() ORDER BY s.created_at DESC LIMIT 1) AS unlocked_by
       FROM devices d JOIN users u ON u.id = d.enrolled_by WHERE d.location_id = $1 ORDER BY (d.status = 'active') DESC, d.enrolled_at DESC`,
      [scope.locationId],
    )
  ).rows;
  const pending = (
    await tx.query(
      `SELECT id, label, mode, station_ids, expires_at FROM device_enrollments WHERE location_id = $1 AND redeemed_at IS NULL AND expires_at > now() ORDER BY created_at DESC`,
      [scope.locationId],
    )
  ).rows;
  return {
    devices: rows.map((d) => ({
      id: d.id,
      label: d.label,
      mode: d.mode,
      stationIds: d.station_ids,
      status: d.status,
      enrolledAt: d.enrolled_at,
      enrolledBy: d.enrolled_by,
      lastSeenAt: d.last_seen_at,
      revokedAt: d.revoked_at,
      unlockedBy: d.unlocked_by,
    })),
    pendingEnrollments: pending.map((e) => ({ id: e.id, label: e.label, mode: e.mode, stationIds: e.station_ids, expiresAt: e.expires_at })),
    stations: await activeStations(tx, scope.locationId),
  };
}

export async function integration(tx: Tx, scope: Scope, adapters: Record<string, PosAdapter>): Promise<Record<string, unknown>> {
  const c = await tx.maybeOne(`SELECT * FROM pos_connections WHERE location_id = $1 AND status <> 'disconnected'`, [scope.locationId]);
  if (!c) return { connection: null, capabilities: adapters.simulated?.capabilities() ?? null, recentEvents: [], failedWork: [] };
  const inbox = (
    await tx.query(
      `SELECT id, provider_event_id, event_type, external_order_id, processing_state, outcome, received_at, processed_at FROM provider_inbox WHERE connection_id = $1 ORDER BY received_at DESC LIMIT 25`,
      [c.id],
    )
  ).rows;
  const jobs = (
    await tx.query(
      `SELECT id, type, state, attempts, max_attempts, last_error, created_at, next_run_at FROM jobs WHERE business_id = $1 AND location_id = $2 AND (state IN ('needs_review', 'retry_wait')
        OR (state IN ('pending','leased') AND EXISTS (SELECT 1 FROM operational_exceptions e
          WHERE e.location_id = jobs.location_id AND e.dedupe_key = 'job:' || jobs.id::text AND e.status = 'open')))
        ORDER BY created_at DESC LIMIT 25`,
      [scope.businessId, scope.locationId],
    )
  ).rows;
  const cursor = await tx.maybeOne(`SELECT committed_cursor, last_success_at FROM reconciliation_cursors WHERE connection_id = $1 AND resource_type = 'orders'`, [c.id]);
  const counts = await tx.one(
    `SELECT count(*) FILTER (WHERE processing_state = 'applied')::int AS applied, count(*) FILTER (WHERE processing_state = 'duplicate')::int AS duplicate,
            count(*) FILTER (WHERE processing_state = 'stale')::int AS stale, count(*) FILTER (WHERE processing_state = 'failed')::int AS failed, count(*) FILTER (WHERE processing_state = 'pending')::int AS pending
     FROM provider_inbox WHERE connection_id = $1`,
    [c.id],
  );
  return {
    connection: {
      id: c.id,
      provider: c.provider,
      displayName: c.display_name,
      // connected → credentials work; mapped → paired with a POS location; verified → an order actually arrived through it.
      status: c.status,
      externalMerchantId: c.external_merchant_id,
      externalLocationId: c.external_location_id,
      externalLocationName: c.external_location_name,
      lastEventAt: c.last_event_at,
      lastAppliedAt: c.last_applied_at,
      lastReconciledAt: c.last_reconciled_at ?? cursor?.last_success_at ?? null,
      lastError: c.last_error,
      verifiedAt: c.verified_at,
      createdAt: c.created_at,
    },
    capabilities: adapters[c.provider]?.capabilities() ?? null,
    intake: counts,
    recentEvents: inbox.map((e) => ({
      id: e.id,
      providerEventId: e.provider_event_id,
      eventType: e.event_type,
      externalOrderId: e.external_order_id,
      state: e.processing_state,
      outcome: e.outcome,
      receivedAt: e.received_at,
      processedAt: e.processed_at,
    })),
    failedWork: jobs.map((j) => ({
      id: j.id,
      type: j.type,
      state: j.state,
      attempts: j.attempts,
      maxAttempts: j.max_attempts,
      lastError: j.last_error,
      createdAt: j.created_at,
      nextRunAt: j.next_run_at,
    })),
  };
}

export async function exceptions(tx: Tx, scope: Scope, f: { status?: string }): Promise<Record<string, unknown>> {
  const status = f.status === 'resolved' ? 'resolved' : 'open';
  const rows = (
    await tx.query(
      `SELECT e.id, e.type, e.summary, e.order_id, o.display_reference, e.source_type, e.source_id, j.state AS job_state, e.detail, e.assigned_role, e.status, e.resolution, e.resolution_note, e.resolved_at, e.created_at, u.display_name AS resolved_by,
              m.id AS menu_item_id, m.recipe_id, coalesce(m.name, l.name) AS item_name
       FROM operational_exceptions e LEFT JOIN commercial_orders o ON o.id = e.order_id LEFT JOIN users u ON u.id = e.resolved_by
         LEFT JOIN jobs j ON e.source_type = 'job' AND j.business_id = e.business_id AND j.location_id = e.location_id AND j.id::text = e.source_id
         LEFT JOIN order_lines l ON e.source_type = 'order_line' AND l.id::text = e.source_id
         LEFT JOIN menu_items m ON (e.source_type = 'menu_item' AND m.id::text = e.source_id)
           OR (l.id IS NOT NULL AND m.connection_id = o.connection_id AND m.external_item_id = l.external_item_id AND m.external_variation_id = l.external_variation_id)
       WHERE e.location_id = $1 AND e.status = $2 ORDER BY coalesce(e.resolved_at, e.created_at) DESC LIMIT 100`,
      [scope.locationId, status],
    )
  ).rows;
  return {
    exceptions: rows.map((e) => ({
      id: e.id,
      type: e.type,
      summary: e.summary,
      orderId: e.order_id,
      orderReference: e.display_reference ?? (e.source_type === 'job' ? (e.detail?.reference ?? null) : null),
      sourceType: e.source_type,
      sourceId: e.source_id,
      jobState: e.job_state,
      // The dish it is about, so a screen can offer the fix itself instead of describing where it is.
      // An item the menu does not have yet has a name and no menu item: refresh the menu first.
      itemName: e.item_name,
      menuItemId: e.menu_item_id,
      recipeId: e.recipe_id,
      assignedRole: e.assigned_role,
      status: e.status,
      resolution: e.resolution,
      resolutionNote: e.resolution_note,
      resolvedBy: e.resolved_by,
      resolvedAt: e.resolved_at,
      createdAt: e.created_at,
    })),
  };
}

export async function audit(tx: Tx, scope: Scope, f: { before?: string; limit?: number; action?: string }): Promise<Record<string, unknown>> {
  const limit = Math.min(200, Math.max(1, f.limit ?? 60));
  const rows = (
    await tx.query(
      `SELECT a.id, a.action, a.object_type, a.object_id, a.actor_label, a.reason, a.detail, a.committed_at, ${pageCursor('a.committed_at', 'a.id')} AS cursor, d.label AS device
       FROM audit_events a LEFT JOIN devices d ON d.id = a.actor_device_id
       WHERE a.business_id = $1 AND a.location_id = $2 AND ${afterCursor('a.committed_at', 'a.id', '$3', '$4')} AND ($5::text IS NULL OR a.action LIKE $5 || '%')
       ORDER BY a.committed_at DESC, a.id LIMIT $6`,
      [scope.businessId, scope.locationId, ...readCursor(f.before), f.action?.replace(/[%_\\]/g, '') || null, limit + 1],
    )
  ).rows;
  const page = rows.slice(0, limit);
  return {
    events: page.map((a) => ({
      id: a.id,
      action: a.action,
      objectType: a.object_type,
      objectId: a.object_id,
      actor: a.actor_label,
      device: a.device,
      reason: a.reason,
      detail: a.detail,
      at: a.committed_at,
    })),
    nextBefore: rows.length > limit ? page[page.length - 1].cursor : null,
  };
}

export async function dailyReview(tx: Tx, scope: Scope, serviceDay?: string): Promise<Record<string, unknown>> {
  if (serviceDay && !/^\d{4}-\d{2}-\d{2}$/.test(serviceDay)) throw unprocessable('INVALID_DATE', 'Service day is a date such as 2026-12-24.');
  const loc = await tx.one(
    `SELECT l.timezone, to_char(l.service_day_cutoff, 'HH24:MI') AS cutoff, l.target_ticket_minutes AS target, ${SERVICE_DAY_NOW} AS today FROM locations l WHERE l.id = $1`,
    [scope.locationId],
  );
  const day: string = serviceDay ?? loc.today;
  // The service day runs from the cutoff on that calendar date to the cutoff on the next, in the location's time zone.
  const window = await tx.one(`SELECT (($1::date + $2::time) AT TIME ZONE $3) AS start_at, (($1::date + 1 + $2::time) AT TIME ZONE $3) AS end_at`, [day, loc.cutoff, loc.timezone]);
  const p = [scope.locationId, window.start_at, window.end_at];
  const k = await tx.one(
    `SELECT
       (SELECT count(*)::int FROM commercial_orders o WHERE o.location_id = $1 AND o.service_day = $4::date) AS orders,
       (SELECT count(*)::int FROM commercial_orders o WHERE o.location_id = $1 AND o.service_day = $4::date AND o.commercial_state = 'canceled') AS canceled_orders,
       (SELECT count(*)::int FROM standing_handoffs h WHERE h.location_id = $1 AND h.committed_at >= $2 AND h.committed_at < $3) AS handoffs,
       (SELECT count(*)::int FROM fulfillment_runs r WHERE r.location_id = $1 AND r.kind = 'replacement' AND r.opened_at >= $2 AND r.opened_at < $3) AS replacement_runs,
       (SELECT round(avg(extract(epoch FROM (h.committed_at - r.opened_at))))::int FROM standing_handoffs h JOIN fulfillment_runs r ON r.id = h.run_id
          WHERE h.location_id = $1 AND NOT h.closed_by_manager AND h.committed_at >= $2 AND h.committed_at < $3) AS avg_ticket_seconds,
       (SELECT count(*)::int FROM standing_handoffs h JOIN fulfillment_runs r ON r.id = h.run_id
          WHERE h.location_id = $1 AND h.committed_at >= $2 AND h.committed_at < $3 AND NOT h.closed_by_manager AND h.committed_at - r.opened_at > make_interval(mins => $5)) AS late_handed_off,
       (SELECT count(*)::int FROM fulfillment_runs r
          WHERE r.location_id = $1 AND r.state IN ('active', 'ready') AND r.opened_at >= $2 AND r.opened_at < $3 AND now() - r.opened_at > make_interval(mins => $5)) AS late_open,
       (SELECT count(*)::int FROM preparation_attempts a WHERE a.location_id = $1 AND a.remake_of_id IS NOT NULL AND a.created_at >= $2 AND a.created_at < $3) AS remakes,
       (SELECT count(*)::int FROM preparation_attempts a WHERE a.location_id = $1 AND a.consumed AND a.started_at >= $2 AND a.started_at < $3) AS portions_started,
       (SELECT round(avg(extract(epoch FROM (a.ready_at - a.started_at))))::int FROM preparation_attempts a WHERE a.location_id = $1 AND a.ready_at IS NOT NULL AND a.started_at >= $2 AND a.started_at < $3) AS avg_prep_seconds,
       (SELECT count(*)::int FROM operational_exceptions e WHERE e.location_id = $1 AND e.created_at >= $2 AND e.created_at < $3) AS exceptions_opened,
       (SELECT count(*)::int FROM operational_exceptions e WHERE e.location_id = $1 AND e.status = 'open') AS exceptions_still_open`,
    [...p, day, loc.target],
  );
  const usage = (
    await tx.query(
      `SELECT i.id, i.name, i.base_unit,
              coalesce(-sum(m.signed_qty) FILTER (WHERE m.kind = 'consumption'), 0)::text AS consumed, coalesce(sum(m.signed_qty) FILTER (WHERE m.kind = 'receipt'), 0)::text AS received,
              coalesce(-sum(m.signed_qty) FILTER (WHERE m.kind = 'spoilage'), 0)::text AS spoiled, coalesce(sum(m.signed_qty) FILTER (WHERE m.kind IN ('count_adjustment', 'correction')), 0)::text AS adjusted
       FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id WHERE m.location_id = $1 AND m.occurred_at >= $2 AND m.occurred_at < $3 GROUP BY i.id ORDER BY lower(i.name)`,
      p,
    )
  ).rows;
  const dispositions = (
    await tx.query(
      `SELECT d.classification, count(*)::int AS portions FROM inventory_dispositions d WHERE d.location_id = $1 AND d.created_at >= $2 AND d.created_at < $3 GROUP BY d.classification ORDER BY d.classification`,
      p,
    )
  ).rows;
  const unclassified = await tx.one(
    `SELECT count(*)::int AS n FROM preparation_attempts a WHERE a.location_id = $1 AND a.state = 'canceled' AND a.consumed AND a.disposition = 'unclassified' AND a.closed_at >= $2 AND a.closed_at < $3`,
    p,
  );
  return {
    serviceDay: day,
    isToday: day === loc.today,
    window: { startAt: window.start_at, endAt: window.end_at, timezone: loc.timezone, cutoff: loc.cutoff },
    kitchen: {
      orders: k.orders,
      canceledOrders: k.canceled_orders,
      handoffs: k.handoffs,
      replacementRuns: k.replacement_runs,
      remakes: k.remakes,
      portionsStarted: k.portions_started,
      averagePrepSeconds: k.avg_prep_seconds,
      // A ticket's time runs from reaching the kitchen to handoff. Late means longer than the
      // restaurant's target; tickets still open and already past it count too.
      targetTicketMinutes: loc.target,
      averageTicketSeconds: k.avg_ticket_seconds,
      lateTickets: k.late_handed_off + k.late_open,
    },
    exceptions: { opened: k.exceptions_opened, stillOpen: k.exceptions_still_open },
    usage: usage.map((u) => ({ ingredientId: u.id, name: u.name, baseUnit: u.base_unit, consumed: u.consumed, received: u.received, spoiled: u.spoiled, adjusted: u.adjusted })),
    preparedFood: { dispositions: dispositions.map((d) => ({ classification: d.classification, portions: d.portions })), unclassified: unclassified.n },
  };
}

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Neutralize spreadsheet formulas in exported text.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function exportCsv(tx: Tx, scope: Scope, kind: string, serviceDay?: string): Promise<{ filename: string; csv: string; rows: number }> {
  const review = await dailyReview(tx, scope, serviceDay);
  const w = review.window as { startAt: string; endAt: string };
  const day = review.serviceDay as string;
  let header: string[];
  let rows: unknown[][];
  if (kind === 'stock-movements') {
    header = ['sequence', 'occurred_at', 'ingredient', 'kind', 'quantity', 'unit', 'on_hand_after', 'order_reference', 'item', 'actor', 'reason'];
    rows = (
      await tx.query(
        `SELECT m.location_sequence, m.occurred_at, i.name, m.kind, m.signed_qty, i.base_unit, m.on_hand_after, o.display_reference, a.snapshot->>'itemName', u.display_name, m.reason
         FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id LEFT JOIN commercial_orders o ON o.id = m.order_id LEFT JOIN preparation_attempts a ON a.id = m.attempt_id LEFT JOIN users u ON u.id = m.actor_user_id
         WHERE m.location_id = $1 AND m.occurred_at >= $2 AND m.occurred_at < $3 ORDER BY m.location_sequence`,
        [scope.locationId, w.startAt, w.endAt],
      )
    ).rows.map((r) => Object.values(r));
  } else if (kind === 'orders') {
    header = ['reference', 'placed_at', 'service_type', 'table', 'pickup', 'kitchen_state', 'commercial_state', 'payment_state', 'runs', 'handoffs', 'items'];
    rows = (
      await tx.query(
        `SELECT o.display_reference, o.placed_at, o.service_type, o.table_ref, o.pickup_ref, o.kitchen_state, o.commercial_state, o.payment_state,
                (SELECT count(*) FROM fulfillment_runs r WHERE r.order_id = o.id), (SELECT count(*) FROM standing_handoffs h WHERE h.order_id = o.id),
                (SELECT string_agg(l.ordered_qty::text || ' x ' || l.name, '; ') FROM order_lines l WHERE l.order_id = o.id)
         FROM commercial_orders o WHERE o.location_id = $1 AND o.service_day = $2::date ORDER BY o.placed_at`,
        [scope.locationId, day],
      )
    ).rows.map((r) => Object.values(r));
  } else if (kind === 'audit') {
    header = ['at', 'actor', 'action', 'object_type', 'object_id', 'reason'];
    rows = (
      await tx.query(
        `SELECT committed_at, actor_label, action, object_type, object_id, reason FROM audit_events WHERE business_id = $1 AND location_id = $2 AND committed_at >= $3 AND committed_at < $4 ORDER BY committed_at`,
        [scope.businessId, scope.locationId, w.startAt, w.endAt],
      )
    ).rows.map((r) => Object.values(r));
  } else {
    throw unprocessable('UNKNOWN_EXPORT', 'Export kind is one of: stock-movements, orders, audit.');
  }
  const csv = `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
  return { filename: `relay-${kind}-${day}.csv`, csv, rows: rows.length };
}

async function activeStations(tx: Tx, locationId: string): Promise<Array<{ id: string; label: string }>> {
  return (await tx.query(`SELECT id, label FROM stations WHERE location_id = $1 AND status = 'active' ORDER BY sort_order, label`, [locationId])).rows as Array<{
    id: string;
    label: string;
  }>;
}
