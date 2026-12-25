// Puts right what was waiting for a menu item to be set up. Items without a station go to the
// kitchen, and portions nobody has started take the recipe the dish has now. Nothing else on those
// orders changes: not their stations, not their quantities, not what a person already settled.
import type { CanonicalOrderSnapshot } from '../contracts/provider.ts';
import { fromDb } from '../domain/decimal.ts';
import { recomputeRun, refreezeQueuedAttempt, touchOrder } from './kitchen.ts';
import type { LocationCtx } from './location-tx.ts';
import { applyOrderRevision } from './order-apply.ts';

/** The orders put right. `always` names an order to include however old it is. */
export async function retryWaitingOrders(ctx: LocationCtx, menuItemIds: string[], always: string | null = null): Promise<string[]> {
  if (menuItemIds.length === 0) return [];
  // An item waiting for a station. An order from another day is not brought back by itself.
  const waiting = (
    await ctx.tx.query<{ id: string; connection_id: string; normalized_snapshot: CanonicalOrderSnapshot }>(
      `SELECT o.id, o.connection_id, r.normalized_snapshot FROM commercial_orders o JOIN order_revisions r ON r.id = o.current_revision_id
       WHERE o.location_id = $1 AND NOT o.recovery_required AND o.commercial_state <> 'canceled' AND (o.placed_at > now() - interval '18 hours' OR o.id = $3::uuid)
         AND EXISTS (SELECT 1 FROM order_lines l JOIN menu_items m ON m.connection_id = o.connection_id AND m.external_item_id = l.external_item_id AND m.external_variation_id = l.external_variation_id
                     WHERE l.order_id = o.id AND l.blocked_reason IS NOT NULL AND NOT l.canceled AND m.id = ANY($2::uuid[]) AND cardinality(m.station_ids) > 0)
       ORDER BY o.placed_at, o.id`,
      [ctx.locationId, menuItemIds, always],
    )
  ).rows;
  const done = new Set<string>();
  for (const o of waiting) {
    await applyOrderRevision(ctx, o.connection_id, o.normalized_snapshot, 'reprocess', { waitingItems: menuItemIds });
    done.add(o.id);
  }

  const queued = (
    await ctx.tx.query(
      `SELECT a.id, a.order_id, a.work_unit_id, a.run_id, a.qty, o.current_revision_no, to_jsonb(l) AS line
       FROM fulfillment_requirements q JOIN preparation_attempts a ON a.id = q.current_attempt_id JOIN fulfillment_runs f ON f.id = a.run_id
         JOIN work_units w ON w.id = a.work_unit_id JOIN order_lines l ON l.id = w.order_line_id JOIN commercial_orders o ON o.id = a.order_id
       WHERE a.location_id = $1 AND q.status = 'required' AND f.state IN ('active', 'ready') AND a.state = 'queued' AND a.coverage <> 'complete'
         AND l.menu_item_id = ANY($2::uuid[]) AND NOT o.recovery_required ORDER BY o.placed_at, a.id FOR UPDATE OF a`,
      [ctx.locationId, menuItemIds],
    )
  ).rows;
  for (const a of queued) {
    await refreezeQueuedAttempt(ctx, a as never, a.line, fromDb(String(a.qty)), a.current_revision_no);
    touchOrder(ctx, a.order_id, { bump: true });
    done.add(a.order_id);
  }
  for (const runId of new Set(queued.map((a) => a.run_id as string))) await recomputeRun(ctx, runId);

  for (const id of done) ctx.audit('orders.reprocessed', 'order', id, { after: 'menu_item_set_up' });
  return [...done];
}
