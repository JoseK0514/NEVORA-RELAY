// The owner's day on one screen: six numbers, and the list behind each of them.
import type { Tx } from '../../db/pool.ts';
import type { Scope } from '../../domain/permissions.ts';

const trim = (v: string) => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v);

/**
 * Today, by the restaurant's own service day. A ticket's time runs from reaching the kitchen to
 * handoff; a ticket is late when that is longer than the restaurant's target, and a ticket still
 * open and already past the target counts as late now, not only once it is handed off.
 */
export async function today(tx: Tx, scope: Scope): Promise<Record<string, unknown>> {
  const loc = await tx.one(
    `SELECT l.timezone, l.target_ticket_minutes AS target, d.day::text AS day,
            ((d.day + l.service_day_cutoff) AT TIME ZONE l.timezone) AS start_at, ((d.day + 1 + l.service_day_cutoff) AT TIME ZONE l.timezone) AS end_at
     FROM locations l, LATERAL (SELECT ((now() AT TIME ZONE l.timezone) - l.service_day_cutoff::interval)::date AS day) d WHERE l.id = $1`,
    [scope.locationId],
  );
  const p = [scope.locationId, loc.start_at, loc.end_at];

  // One row per trip through the kitchen that belongs to today: handed off today, or still open.
  const tickets = (
    await tx.query(
      `SELECT r.id AS run_id, r.kind, r.state, r.opened_at, h.committed_at, coalesce(h.closed_by_manager, false) AS closed, o.id AS order_id, o.display_reference, o.service_type, o.table_ref, o.pickup_ref,
              -- Nobody knows when a ticket that a manager closed left the kitchen, so it has no time.
              CASE WHEN h.closed_by_manager THEN NULL ELSE round(extract(epoch FROM (coalesce(h.committed_at, now()) - r.opened_at)))::int END AS seconds,
              h.closed_by_manager IS NOT TRUE AND coalesce(h.committed_at, now()) - r.opened_at > make_interval(mins => $4) AS late
       FROM fulfillment_runs r JOIN commercial_orders o ON o.id = r.order_id LEFT JOIN standing_handoffs h ON h.run_id = r.id
       WHERE r.location_id = $1 AND ((h.committed_at >= $2 AND h.committed_at < $3 AND (NOT h.closed_by_manager OR r.opened_at >= $2)) OR (h.id IS NULL AND r.state IN ('active', 'ready') AND r.opened_at >= $2 AND r.opened_at < $3))
       ORDER BY r.opened_at DESC LIMIT 500`,
      [...p, loc.target],
    )
  ).rows;
  const done = tickets.filter((t) => t.committed_at !== null);
  const timed = done.filter((t) => t.seconds !== null);

  // Tickets nobody tapped, still open from an earlier day. They are not part of today's numbers.
  const old = (
    await tx.query(
      `SELECT r.id AS run_id, r.opened_at, o.id AS order_id, o.display_reference, o.service_type, o.table_ref, o.pickup_ref
       FROM fulfillment_runs r JOIN commercial_orders o ON o.id = r.order_id
       WHERE r.location_id = $1 AND r.state IN ('active', 'ready') AND r.opened_at < $2 ORDER BY r.opened_at LIMIT 200`,
      p.slice(0, 2),
    )
  ).rows;

  const remakes = (
    await tx.query(
      `SELECT a.id, a.remake_reason, a.created_at, a.snapshot->>'itemName' AS item, o.id AS order_id, o.display_reference
       FROM preparation_attempts a JOIN commercial_orders o ON o.id = a.order_id
       WHERE a.location_id = $1 AND a.remake_of_id IS NOT NULL AND a.created_at >= $2 AND a.created_at < $3 ORDER BY a.created_at DESC LIMIT 200`,
      p,
    )
  ).rows;

  const low = (
    await tx.query(
      `SELECT i.id, i.name, i.base_unit, b.on_hand::text AS on_hand, (b.on_hand - b.reserved)::text AS available, i.low_stock_threshold::text AS threshold,
              (b.on_hand < 0 OR b.on_hand - b.reserved < 0) AS negative
       FROM stock_balances b JOIN ingredients i ON i.id = b.ingredient_id
       WHERE b.location_id = $1 AND i.active AND (b.on_hand < 0 OR b.on_hand - b.reserved < 0 OR (i.low_stock_threshold IS NOT NULL AND b.on_hand - b.reserved <= i.low_stock_threshold))
       ORDER BY (b.on_hand < 0 OR b.on_hand - b.reserved < 0) DESC, lower(i.name)`,
      [scope.locationId],
    )
  ).rows;

  // Waste is food that was made and thrown away, and ingredients thrown away before being used.
  const waste = (
    await tx.query(
      `SELECT * FROM (
         SELECT 'prepared' AS kind, d.id::text AS id, a.snapshot->>'itemName' AS name, d.qty::text AS qty, NULL AS unit, d.reason, d.created_at AS at, u.display_name AS by_name,
                o.id AS order_id, o.display_reference, NULL::uuid AS ingredient_id
         FROM inventory_dispositions d JOIN preparation_attempts a ON a.id = d.attempt_id JOIN commercial_orders o ON o.id = a.order_id LEFT JOIN users u ON u.id = d.actor_user_id
         WHERE d.location_id = $1 AND d.classification = 'waste' AND d.created_at >= $2 AND d.created_at < $3
         UNION ALL
         SELECT 'ingredient', m.id::text, i.name, (-m.signed_qty)::text, i.base_unit, m.reason, m.occurred_at, u.display_name, NULL, NULL, i.id
         FROM stock_movements m JOIN ingredients i ON i.id = m.ingredient_id LEFT JOIN users u ON u.id = m.actor_user_id
         WHERE m.location_id = $1 AND m.kind = 'spoilage' AND m.signed_qty < 0 AND m.occurred_at >= $2 AND m.occurred_at < $3
           AND NOT EXISTS (SELECT 1 FROM stock_movements c WHERE c.corrects_movement_id = m.id)
       ) w ORDER BY at DESC LIMIT 200`,
      p,
    )
  ).rows;

  const also = await tx.one(
    `SELECT
       (SELECT count(DISTINCT c.order_id)::int FROM order_changes c WHERE c.location_id = $1 AND c.status = 'open') AS needs_decision,
       (SELECT count(*)::int FROM operational_exceptions e WHERE e.location_id = $1 AND e.status = 'open') AS open_exceptions,
       (SELECT count(*)::int FROM preparation_attempts a WHERE a.location_id = $1 AND a.state = 'canceled' AND a.consumed AND a.disposition = 'unclassified') AS unclassified,
       (SELECT r.status FROM location_runtime r WHERE r.location_id = $1) AS runtime_status,
       (SELECT count(*)::int FROM menu_items m WHERE m.location_id = $1 AND m.active) AS menu_items,
       (SELECT count(*)::int FROM menu_items m WHERE m.location_id = $1 AND m.active AND m.recipe_id IS NOT NULL) AS tracked_items`,
    [scope.locationId],
  );
  const conn = await tx.maybeOne(`SELECT status, display_name FROM pos_connections WHERE location_id = $1 AND status <> 'disconnected'`, [scope.locationId]);
  const seesStock = scope.permissions.has('inventory.view');

  return {
    serviceDay: loc.day,
    timezone: loc.timezone,
    targetTicketMinutes: loc.target,
    numbers: {
      ordersCompleted: new Set(done.map((t) => t.order_id)).size,
      averageTicketSeconds: timed.length ? Math.round(timed.reduce((sum, t) => sum + t.seconds, 0) / timed.length) : null,
      lateOrders: tickets.filter((t) => t.late).length,
      remakes: remakes.length,
      runningLow: low.length,
      wasted: waste.length,
    },
    // Shown only while they exist.
    attention: {
      // Still open and past the target at this moment; `lateOrders` above also counts those already sent out.
      lateNow: tickets.filter((t) => t.late && t.committed_at === null).length,
      oldTickets: old.length,
      needsDecision: also.needs_decision,
      openExceptions: also.open_exceptions,
      unclassifiedPortions: also.unclassified,
      inRecovery: also.runtime_status === 'recovery',
      pos: conn ? { status: conn.status, displayName: conn.display_name } : null,
    },
    // How much of the menu moves stock when it is sold: "10 of 42 items track stock".
    coverage: { tracked: also.tracked_items, total: also.menu_items },
    tickets: tickets.map((t) => ({
      runId: t.run_id,
      orderId: t.order_id,
      displayReference: t.display_reference,
      serviceType: t.service_type,
      tableRef: t.table_ref,
      pickupRef: t.pickup_ref,
      replacement: t.kind === 'replacement',
      openedAt: t.opened_at,
      handedOffAt: t.committed_at,
      seconds: t.seconds,
      late: t.late,
      closedByManager: t.closed,
    })),
    oldTickets: old.map((t) => ({
      runId: t.run_id,
      orderId: t.order_id,
      displayReference: t.display_reference,
      serviceType: t.service_type,
      tableRef: t.table_ref,
      pickupRef: t.pickup_ref,
      openedAt: t.opened_at,
    })),
    remakes: remakes.map((r) => ({ attemptId: r.id, orderId: r.order_id, displayReference: r.display_reference, itemName: r.item, reason: r.remake_reason, at: r.created_at })),
    low: seesStock
      ? low.map((i) => ({
          ingredientId: i.id,
          name: i.name,
          baseUnit: i.base_unit,
          onHand: trim(i.on_hand),
          available: trim(i.available),
          lowStockThreshold: i.threshold === null ? null : trim(i.threshold),
          status: i.negative ? 'negative' : 'low',
        }))
      : [],
    waste: waste.map((w) => ({
      id: w.id,
      kind: w.kind,
      name: w.name,
      quantity: trim(w.qty),
      unit: w.unit,
      reason: w.reason,
      at: w.at,
      by: w.by_name,
      orderId: w.order_id,
      displayReference: w.display_reference,
      ingredientId: w.ingredient_id,
    })),
  };
}
