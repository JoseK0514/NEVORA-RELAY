// Puts right what was waiting for a menu item to be set up: orders whose item had no station go to
// the kitchen, and portions nobody has started take the recipe the dish has now.
import type { CanonicalOrderSnapshot } from '../contracts/provider.ts';
import type { LocationCtx } from './location-tx.ts';
import { applyOrderRevision } from './order-apply.ts';

/** The orders tried again. `always` names an order to include however old it is. */
export async function retryWaitingOrders(ctx: LocationCtx, menuItemIds: string[], always: string | null = null): Promise<string[]> {
  if (menuItemIds.length === 0) return [];
  const orders = (
    await ctx.tx.query<{ id: string; connection_id: string; normalized_snapshot: CanonicalOrderSnapshot }>(
      `SELECT o.id, o.connection_id, r.normalized_snapshot FROM commercial_orders o JOIN order_revisions r ON r.id = o.current_revision_id
       WHERE o.location_id = $1 AND NOT o.recovery_required AND o.commercial_state <> 'canceled' AND (
         -- An item waiting for a station. An order from another day is not brought back by itself.
         (EXISTS (SELECT 1 FROM order_lines l JOIN menu_items m ON m.connection_id = o.connection_id AND m.external_item_id = l.external_item_id AND m.external_variation_id = l.external_variation_id
                  WHERE l.order_id = o.id AND l.blocked_reason IS NOT NULL AND NOT l.canceled AND m.id = ANY($2::uuid[]) AND cardinality(m.station_ids) > 0)
          AND (o.placed_at > now() - interval '18 hours' OR o.id = $3::uuid))
         OR EXISTS (SELECT 1 FROM fulfillment_runs f JOIN preparation_attempts a ON a.run_id = f.id JOIN work_units w ON w.id = a.work_unit_id JOIN order_lines l ON l.id = w.order_line_id
                    WHERE f.order_id = o.id AND f.state IN ('active', 'ready') AND a.state = 'queued' AND a.coverage <> 'complete' AND l.menu_item_id = ANY($2::uuid[])))
       ORDER BY o.placed_at, o.id`,
      [ctx.locationId, menuItemIds, always],
    )
  ).rows;
  for (const o of orders) {
    const result = await applyOrderRevision(ctx, o.connection_id, o.normalized_snapshot, 'reprocess', { onlyItems: menuItemIds });
    ctx.audit('orders.reprocessed', 'order', o.id, { status: result.status, after: 'menu_item_set_up' });
  }
  return orders.map((o) => o.id);
}
