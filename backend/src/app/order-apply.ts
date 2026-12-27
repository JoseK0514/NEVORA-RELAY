// Apply one canonical POS order revision to the commercial projection and derive kitchen work.
// Runs inside a location transaction. Idempotent by (connection, external order, revision):
// webhook redelivery, out-of-order delivery and reconciliation rediscovery create nothing new.
import { createHash } from 'node:crypto';
import type { CanonicalLine, CanonicalOrderSnapshot } from '../contracts/provider.ts';
import { formatQty, fromDb, type Micro, parseQty } from '../domain/decimal.ts';
import { openException, resolveExceptionByKey } from './exceptions.ts';
import { cancelAttempt, createPortion, type LineRow, openRun, portionsFor, prepSignature, recomputeRun, refreezeQueuedAttempt, touchOrder } from './kitchen.ts';
import type { LocationCtx } from './location-tx.ts';

export interface ApplyResult {
  status: 'APPLIED' | 'DUPLICATE' | 'STALE' | 'AMBIGUOUS';
  orderId: string;
  revisionNo: number;
  kitchenChanged: boolean;
}

/** True for a portion the order asked for; false for one sent to stand in for food already handed off. */
const IS_DEMAND = `(SELECT f.remake_of_id IS NULL FROM preparation_attempts f WHERE f.work_unit_id = w.id AND f.attempt_number = 1)`;

const min = (a: Micro, b: Micro): Micro => (a < b ? a : b);
const max = (a: Micro, b: Micro): Micro => (a > b ? a : b);

type Source = 'webhook' | 'reconciliation' | 'reprocess';

function hashOf(v: unknown): string {
  return createHash('sha256').update(JSON.stringify(v)).digest('hex');
}

function targetOf(l: { quantity: string; releasedQuantity: string; canceled: boolean }, orderCanceled: boolean): Micro {
  if (orderCanceled || l.canceled) return 0n;
  const q = parseQty(l.quantity);
  const r = parseQty(l.releasedQuantity);
  return r < q ? r : q;
}

function modifierText(mods: Array<{ name: string; quantity: string }>): string {
  if (mods.length === 0) return 'no modifiers';
  return mods.map((m) => (fromDb(m.quantity) === 1_000_000n ? m.name : `${m.name} ×${Number(m.quantity)}`)).join(', ');
}

/** What one line of an order is now, compared with what already left the kitchen. */
interface LateLine {
  orderLineId: string;
  itemName: string;
  change: 'added' | 'changed' | 'more' | 'fewer' | 'removed';
  quantity: string;
  leftKitchen: string;
  modifiers: LineRow['modifiers'];
  note: string | null;
}

function lateLine(line: LineRow, prior: Record<string, any> | null, target: Micro, gone: Micro): LateLine {
  const same = (a: LineRow['modifiers'], b: LineRow['modifiers']) => modifierText(a) === modifierText(b);
  const reworded = prior !== null && (prior.external_item_id !== line.external_item_id || (prior.note ?? null) !== (line.note ?? null) || !same(prior.modifiers, line.modifiers));
  const change = target === 0n ? 'removed' : gone === 0n ? 'added' : reworded ? 'changed' : target < gone ? 'fewer' : 'more';
  return { orderLineId: line.id, itemName: line.name, change, quantity: formatQty(target), leftKitchen: formatQty(gone), modifiers: line.modifiers, note: line.note };
}

async function supersedeChanges(ctx: LocationCtx, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await ctx.tx.query(`UPDATE order_changes SET status = 'superseded', closed_at = now() WHERE id = ANY($1::uuid[]) AND status = 'open'`, [ids]);
}

/** A later conflicting revision invalidates an earlier retain decision for the same attempt. */
async function invalidateRetain(ctx: LocationCtx, attemptId: string, kinds: string[]): Promise<void> {
  await ctx.tx.query(
    `UPDATE order_change_decisions d SET status = 'superseded'
     FROM order_changes c WHERE c.id = d.change_id AND d.affected_attempt_id = $1 AND d.decision = 'retain' AND d.status = 'applied' AND c.kind = ANY($2::text[])`,
    [attemptId, kinds],
  );
}

async function openChange(
  ctx: LocationCtx,
  c: {
    orderId: string;
    runId: string | null;
    attemptId: string | null;
    lineId: string | null;
    revisionId: string;
    revisionNo: number;
    kind: string;
    summary: string;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  await ctx.tx.query(
    `INSERT INTO order_changes (business_id, location_id, order_id, run_id, attempt_id, order_line_id, source_revision_id, source_revision_no, kind, summary, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [ctx.businessId, ctx.locationId, c.orderId, c.runId, c.attemptId, c.lineId, c.revisionId, c.revisionNo, c.kind, c.summary, JSON.stringify(c.detail ?? {})],
  );
}

export async function applyOrderRevision(
  ctx: LocationCtx,
  connectionId: string,
  snap: CanonicalOrderSnapshot,
  source: Source,
  /** Only what was waiting for a station and is one of these menu items; the rest of the order stays as it is. */
  opts: { waitingItems?: string[] } = {},
): Promise<ApplyResult> {
  const tx = ctx.tx;
  const loc = await tx.one('SELECT timezone, service_day_cutoff FROM locations WHERE id = $1', [ctx.locationId]);
  let order = await tx.maybeOne('SELECT * FROM commercial_orders WHERE connection_id = $1 AND external_order_id = $2 FOR UPDATE', [connectionId, snap.externalOrderId]);
  const contentHash = hashOf({ ...snap, updatedAt: null, warnings: null });

  if (order) {
    if (snap.revision < order.current_revision_no) return { status: 'STALE', orderId: order.id, revisionNo: order.current_revision_no, kitchenChanged: false };
    if (snap.revision === order.current_revision_no && source !== 'reprocess') {
      const cur = await tx.one('SELECT snapshot_hash FROM order_revisions WHERE id = $1', [order.current_revision_id]);
      if (cur.snapshot_hash === contentHash) return { status: 'DUPLICATE', orderId: order.id, revisionNo: order.current_revision_no, kitchenChanged: false };
      // Same revision number with different content: never guess which one is right.
      await openException(ctx, {
        type: 'AMBIGUOUS_REVISION',
        dedupeKey: `ambiguous-revision:${order.id}:${snap.revision}`,
        orderId: order.id,
        summary: `The POS sent two different versions of order ${order.display_reference}. Check it in the POS before acting on it.`,
        detail: { revision: snap.revision },
      });
      return { status: 'AMBIGUOUS', orderId: order.id, revisionNo: order.current_revision_no, kitchenChanged: false };
    }
  } else {
    order = await tx.one(
      `INSERT INTO commercial_orders (business_id, location_id, connection_id, external_order_id, display_reference, service_type, placed_at, service_day)
       VALUES ($1,$2,$3,$4,$5,$6,$7, (($7::timestamptz AT TIME ZONE $8) - $9::time::interval)::date) RETURNING *`,
      [ctx.businessId, ctx.locationId, connectionId, snap.externalOrderId, snap.displayReference, snap.serviceType, snap.placedAt, loc.timezone, loc.service_day_cutoff],
    );
  }
  const orderId: string = order.id;

  let revisionId: string = order.current_revision_id;
  if (source !== 'reprocess' || !revisionId) {
    const rev = await tx.one<{ id: string }>(
      `INSERT INTO order_revisions (business_id, location_id, order_id, provider_revision, snapshot_hash, normalized_snapshot, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [ctx.businessId, ctx.locationId, orderId, snap.revision, contentHash, JSON.stringify(snap), source],
    );
    revisionId = rev.id;
  }

  // Commercial projection. A missing field keeps the stored value; an explicit null clears it.
  await tx.query(
    `UPDATE commercial_orders SET display_reference = $2, service_type = $3,
       table_ref = CASE WHEN $4 THEN $5 ELSE table_ref END,
       pickup_ref = CASE WHEN $6 THEN $7 ELSE pickup_ref END,
       commercial_state = $8, payment_state = $9, current_revision_id = $10, current_revision_no = $11, updated_at = now()
     WHERE id = $1`,
    [
      orderId,
      snap.displayReference,
      snap.serviceType,
      'tableRef' in snap,
      snap.tableRef ?? null,
      'pickupRef' in snap,
      snap.pickupRef ?? null,
      snap.commercialState,
      snap.paymentState,
      revisionId,
      snap.revision,
    ],
  );

  const orderCanceled = snap.commercialState === 'canceled';
  const existing = new Map<string, any>((await tx.query('SELECT * FROM order_lines WHERE order_id = $1 FOR UPDATE', [orderId])).rows.map((r) => [r.external_line_id, r]));
  const conn = await tx.one('SELECT id FROM pos_connections WHERE id = $1', [connectionId]);
  const work: Array<{ line: LineRow & { blocked: boolean; quantityKind: string }; target: Micro; oldTarget: Micro; prior: Record<string, any> | null; snapLine: CanonicalLine }> =
    [];
  const seen = new Set<string>();
  const lines: CanonicalLine[] = [...snap.lines];
  // A line the provider no longer lists is treated as removed, visibly, rather than left running.
  for (const [extId, row] of existing) {
    if (!snap.lines.some((l) => l.externalLineId === extId)) {
      lines.push({
        externalLineId: extId,
        externalItemId: row.external_item_id,
        externalVariationId: row.external_variation_id,
        name: row.name,
        quantity: row.ordered_qty,
        releasedQuantity: '0',
        hold: 'none',
        canceled: true,
        modifiers: row.modifiers,
        note: row.note,
      });
    }
  }
  const material: Array<[string, string, string]> = [];
  for (const l of lines) {
    if (seen.has(l.externalLineId)) continue;
    seen.add(l.externalLineId);
    const prior = existing.get(l.externalLineId);
    const item = await tx.maybeOne('SELECT id, quantity_kind, station_ids FROM menu_items WHERE connection_id = $1 AND external_item_id = $2 AND external_variation_id = $3', [
      conn.id,
      l.externalItemId,
      l.externalVariationId ?? '',
    ]);
    const note = 'note' in l ? (l.note ?? null) : (prior?.note ?? null);
    const target = targetOf(l, orderCanceled);
    // Switching the dish between "by the portion" and "by weight" is for new orders.
    const sameItem = prior && prior.external_item_id === l.externalItemId && prior.external_variation_id === (l.externalVariationId ?? '');
    const cutAs: string | null = sameItem ? prior.quantity_kind : null;
    const quantityKind = cutAs ?? item?.quantity_kind ?? 'count';
    // Count items in whole units become unit portions; their signature ignores quantity.
    const unitPortions = quantityKind === 'count' && target % 1_000_000n === 0n;
    const signature = prepSignature({
      externalItemId: l.externalItemId,
      externalVariationId: l.externalVariationId ?? '',
      modifiers: l.modifiers,
      note,
      weighedQty: unitPortions || target === 0n ? null : formatQty(target),
    });
    const row = await tx.one(
      `INSERT INTO order_lines (business_id, location_id, order_id, external_line_id, external_item_id, external_variation_id, menu_item_id, name,
         ordered_qty, released_qty, hold_state, scheduled_for, canceled, modifiers, note, prep_signature, source_revision_id, quantity_kind)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       ON CONFLICT (order_id, external_line_id) DO UPDATE SET external_item_id = EXCLUDED.external_item_id, external_variation_id = EXCLUDED.external_variation_id,
         quantity_kind = EXCLUDED.quantity_kind, menu_item_id = EXCLUDED.menu_item_id, name = EXCLUDED.name, ordered_qty = EXCLUDED.ordered_qty,
         released_qty = EXCLUDED.released_qty, hold_state = EXCLUDED.hold_state, scheduled_for = EXCLUDED.scheduled_for, canceled = EXCLUDED.canceled,
         modifiers = EXCLUDED.modifiers, note = EXCLUDED.note, prep_signature = EXCLUDED.prep_signature, source_revision_id = EXCLUDED.source_revision_id, updated_at = now()
       RETURNING *`,
      [
        ctx.businessId,
        ctx.locationId,
        orderId,
        l.externalLineId,
        l.externalItemId,
        l.externalVariationId ?? '',
        item?.id ?? null,
        l.name,
        l.quantity,
        formatQty(target),
        l.hold,
        l.scheduledFor ?? null,
        l.canceled || orderCanceled,
        JSON.stringify(l.modifiers),
        note,
        signature,
        revisionId,
        cutAs,
      ],
    );
    const blocked = !item || (item.station_ids as string[]).length === 0;
    material.push([l.externalLineId, formatQty(target), signature]);
    work.push({ line: { ...row, blocked, quantityKind }, target, oldTarget: prior ? fromDb(prior.released_qty) : 0n, prior: prior ?? null, snapLine: l });
  }
  material.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const materialHash = hashOf(material);
  const materialChanged = materialHash !== order.material_hash;
  await tx.query('UPDATE commercial_orders SET material_hash = $2 WHERE id = $1', [orderId, materialHash]);
  await tx.query(`UPDATE pos_connections SET last_applied_at = now() WHERE id = $1`, [connectionId]);
  touchOrder(ctx, orderId, { bump: true });
  ctx.audit('order.revision.applied', 'order', orderId, { revision: snap.revision, source, externalOrderId: snap.externalOrderId });

  // A payment, refund or other non-material revision never prepares, unprepares or restores stock.
  if (!materialChanged && source !== 'reprocess') return { status: 'APPLIED', orderId, revisionNo: snap.revision, kitchenChanged: false };

  const runs = (await tx.query('SELECT id, state, generation, kind, closed_outcome FROM fulfillment_runs WHERE order_id = $1 ORDER BY generation', [orderId])).rows;
  const openNow = runs.find((r) => r.state === 'active' || r.state === 'ready') ?? null;
  let openRunId: string | null = openNow?.id ?? null;
  // A ticket a manager closed is finished too, whether it was cooked or not: a later change is
  // compared with it, and never sends the whole order to the kitchen again.
  const leftKitchen = runs.some((r) => r.state === 'handed_off');
  const handedOff = leftKitchen || runs.some((r) => r.closed_outcome !== null);

  // What already left the kitchen for each line. A replacement stands in for food that was handed
  // off, so it answers no part of the order: 2 burgers and 1 replacement are 3 cooked, not 4.
  const served = new Map<string, Micro>();
  if (handedOff) {
    const rows = await tx.query(
      `SELECT w.order_line_id, sum(w.qty) AS qty FROM fulfillment_requirements q JOIN fulfillment_runs r ON r.id = q.run_id JOIN work_units w ON w.id = q.work_unit_id
       WHERE r.order_id = $1 AND (r.state = 'handed_off' OR r.closed_outcome IS NOT NULL) AND q.status = 'required' AND ${IS_DEMAND} GROUP BY w.order_line_id`,
      [orderId],
    );
    for (const r of rows.rows) served.set(r.order_line_id, fromDb(r.qty));
  }

  const ensureRun = async (): Promise<string> => {
    if (!openRunId) openRunId = await openRun(ctx, orderId, 'original', null);
    return openRunId;
  };

  // Only a person's request to try the order again moves a waiting ticket to the menu's stations.
  const stations = source === 'reprocess' && !opts.waitingItems ? 'menu' : 'keep';
  const lateLines: LateLine[] = [];
  for (const w of work) {
    const { line } = w;
    if (opts.waitingItems && (w.prior?.blocked_reason == null || line.menu_item_id === null || !opts.waitingItems.includes(line.menu_item_id))) continue;
    const allPortions = openRunId
      ? (
          await tx.query(
            `SELECT a.id, a.state, a.qty, a.prep_signature, a.accepted_signature, a.qty_exempt, a.work_unit_id, a.order_id, a.coverage, w.portion_no, ${IS_DEMAND} AS demand
             FROM fulfillment_requirements q JOIN preparation_attempts a ON a.id = q.current_attempt_id JOIN work_units w ON w.id = q.work_unit_id
             WHERE q.run_id = $1 AND q.status = 'required' AND w.order_line_id = $2 ORDER BY w.portion_no`,
            [openRunId, line.id],
          )
        ).rows
      : [];
    const portions = allPortions.filter((p) => p.demand);

    // How much of this line the open run has to hold. Before the first handoff that is all of it.
    let target = w.target;
    if (handedOff) {
      const gone = served.get(line.id) ?? 0n;
      const known = gone + portions.filter((p) => !p.qty_exempt).reduce((sum, p) => sum + fromDb(p.qty), 0n);
      // Held at the POS until now: always part of the order, so it goes to the kitchen like any release.
      const held = w.prior && !w.prior.canceled ? fromDb(w.prior.ordered_qty) - w.oldTarget : 0n;
      const fired = min(max(w.target - w.oldTarget, 0n), max(held, 0n));
      // A ticket still being cooked takes additions; so does an item that was only waiting for a station.
      const takesAll = openNow?.kind === 'original' || w.prior?.blocked_reason != null;
      const goal = takesAll ? w.target : min(w.target, known + fired);
      const changed = w.prior ? w.oldTarget !== w.target || w.prior.prep_signature !== line.prep_signature : w.target > 0n;
      const contentChanged = gone > 0n && w.target > 0n && w.prior !== null && w.prior.prep_signature !== line.prep_signature;
      // What left the kitchen is never rewound: anything it does not match is for a person to decide.
      // Taking away or changing an item that was never cooked needs no decision.
      if (changed && (goal < w.target || (leftKitchen && (w.target < gone || contentChanged)))) lateLines.push(lateLine(line, w.prior, w.target, gone));
      target = max(goal - gone, 0n);
    }

    const unroutedKey = `unrouted:${line.id}`;
    // More of a weighed portion makes that portion larger, and a part of a portion can grow to a
    // whole one. Only what is left after that needs another ticket.
    const needsTicket = line.quantityKind === 'count' ? target > BigInt(portions.length) * 1_000_000n : target > 0n && portions.length === 0;
    if (!line.blocked || w.target === 0n) {
      await tx.query('UPDATE order_lines SET blocked_reason = NULL WHERE id = $1 AND blocked_reason IS NOT NULL', [line.id]);
      await resolveExceptionByKey(ctx, unroutedKey, 'fixed', line.blocked ? 'Removed from the order.' : 'Item is now routed.');
    } else if (needsTicket) {
      // Someone may have settled this item without the kitchen; only more of it, or a request to
      // try the order again, brings it back.
      const settled = await tx.maybeOne(
        `SELECT 1 FROM operational_exceptions WHERE location_id = $1 AND dedupe_key = $2 AND status = 'resolved' AND resolution IN ('accepted', 'dismissed')`,
        [ctx.locationId, unroutedKey],
      );
      if (!settled || source === 'reprocess' || w.target > w.oldTarget) {
        await tx.query(`UPDATE order_lines SET blocked_reason = 'unrouted' WHERE id = $1`, [line.id]);
        await openException(ctx, {
          type: 'UNROUTED_ITEM',
          dedupeKey: unroutedKey,
          orderId,
          sourceType: 'order_line',
          sourceId: line.id,
          assignedRole: 'expediter',
          summary: `${line.name} on order ${snap.displayReference} is not mapped to a station, so no ticket was created. Map it, then reprocess the order.`,
          detail: { externalItemId: line.external_item_id },
        });
      }
    }

    if (source === 'reprocess' && !line.blocked) {
      // A replacement that has not started takes the recipe and stations as they are now.
      for (const p of allPortions.filter((x) => !x.demand && x.state === 'queued' && x.coverage !== 'complete')) {
        await refreezeQueuedAttempt(ctx, p, line, fromDb(p.qty), snap.revision, stations);
      }
    }
    const openChanges = openRunId
      ? (await tx.query(`SELECT id, attempt_id, kind FROM order_changes WHERE order_id = $1 AND order_line_id = $2 AND status = 'open' ORDER BY created_at`, [orderId, line.id]))
          .rows
      : [];

    // A new target quantity invalidates earlier "keep it" decisions for this line.
    if (w.oldTarget !== w.target) {
      for (const p of portions.filter((x) => x.qty_exempt)) {
        await tx.query('UPDATE preparation_attempts SET qty_exempt = false, version = version + 1 WHERE id = $1', [p.id]);
        await invalidateRetain(ctx, p.id, ['quantity_reduced', 'line_canceled']);
        p.qty_exempt = false;
      }
    }

    // 1. Preparation content (item, modifiers, note; quantity too for weighed lines).
    for (const p of [...portions]) {
      const accepted = p.accepted_signature ?? p.prep_signature;
      const modChange = openChanges.find((c) => c.attempt_id === p.id && c.kind === 'modifier_changed');
      const reprocessStale = source === 'reprocess' && p.state === 'queued' && p.coverage !== 'complete';
      if (target === 0n) continue;
      if (accepted === line.prep_signature && !reprocessStale) {
        if (modChange) await supersedeChanges(ctx, [modChange.id]); // the change was reverted in the POS
        continue;
      }
      if (p.state === 'queued') {
        // Before preparation: replace the frozen snapshot and reservations atomically.
        // A whole portion stays whole. Any other takes what the line's other portions leave, so
        // together they are never more than was ordered; by the portion, at most one whole.
        const counted = line.quantityKind === 'count';
        const whole = (counted && fromDb(p.qty) === 1_000_000n) || p.qty_exempt;
        const others = portions.filter((x) => x !== p && !x.qty_exempt).reduce((sum, x) => sum + fromDb(x.qty), 0n);
        const rest = target - others;
        const qty = whole ? fromDb(p.qty) : counted ? min(rest, 1_000_000n) : rest;
        if (qty <= 0n) {
          await cancelAttempt(ctx, p, { reason: 'Quantity reduced in the POS before cooking started.' });
          portions.splice(portions.indexOf(p), 1);
          continue;
        }
        await refreezeQueuedAttempt(ctx, p, line, qty, snap.revision, stations);
        p.qty = formatQty(qty);
      } else if (accepted !== line.prep_signature) {
        // After preparation began: keep the consumption, require an authorized decision.
        if (modChange) await supersedeChanges(ctx, [modChange.id]);
        if (p.accepted_signature) {
          await tx.query('UPDATE preparation_attempts SET accepted_signature = NULL, version = version + 1 WHERE id = $1', [p.id]);
          await invalidateRetain(ctx, p.id, ['modifier_changed']);
        }
        await openChange(ctx, {
          orderId,
          runId: openRunId,
          attemptId: p.id,
          lineId: line.id,
          revisionId,
          revisionNo: snap.revision,
          kind: 'modifier_changed',
          summary: `${line.name} changed after cooking started: now ${modifierText(line.modifiers)}${line.note ? ` · “${line.note}”` : ''}. Review before handoff.`,
          detail: { modifiers: line.modifiers, note: line.note },
        });
      }
    }

    if (portions.length > 0) await tx.query('UPDATE order_lines SET quantity_kind = $2 WHERE id = $1 AND quantity_kind IS DISTINCT FROM $2', [line.id, line.quantityKind]);

    // 2. Quantity.
    const counted = portions.filter((p) => !p.qty_exempt);
    const activeQty = counted.reduce((s, p) => s + fromDb(p.qty), 0n);
    const qtyFlags = openChanges.filter((c) => c.kind === 'quantity_reduced' || c.kind === 'line_canceled');
    const isUnit = line.quantityKind === 'count' && counted.every((p) => fromDb(p.qty) === 1_000_000n);
    if (target > activeQty && (isUnit || counted.length === 0)) {
      // Added released quantity creates only the delta.
      await supersedeChanges(
        ctx,
        qtyFlags.map((c) => c.id),
      );
      if (!line.blocked) {
        const runId = await ensureRun();
        await tx.query('UPDATE order_lines SET quantity_kind = $2 WHERE id = $1', [line.id, line.quantityKind]);
        for (const q of portionsFor(target - activeQty, line.quantityKind)) await createPortion(ctx, { orderId, runId, line, qty: q, revisionNo: snap.revision });
      }
    } else if (target < activeQty && (isUnit || target === 0n)) {
      let need = activeQty - target;
      // Reductions remove unstarted demand first and release only that reservation.
      for (const p of counted.filter((x) => x.state === 'queued').reverse()) {
        if (need <= 0n) break;
        const left = fromDb(p.qty) - need;
        if (left > 0n) {
          await refreezeQueuedAttempt(ctx, p, line, left, snap.revision, stations);
          p.qty = formatQty(left);
          need = 0n;
          break;
        }
        await cancelAttempt(ctx, p, { reason: target === 0n ? 'Removed in the POS before cooking started.' : 'Quantity reduced in the POS before cooking started.' });
        need -= fromDb(p.qty);
      }
      // Whatever remains was already started: flag it for an authorized keep-or-cancel decision.
      const started = [...counted.filter((x) => x.state === 'preparing').reverse(), ...counted.filter((x) => x.state === 'ready').reverse()];
      const flagged = new Set(qtyFlags.map((c) => c.attempt_id));
      const keep: string[] = [];
      for (const p of started.filter((x) => flagged.has(x.id))) {
        if (need <= 0n) break;
        keep.push(p.id);
        need -= fromDb(p.qty);
      }
      await supersedeChanges(
        ctx,
        qtyFlags.filter((c) => !keep.includes(c.attempt_id)).map((c) => c.id),
      );
      for (const p of started.filter((x) => !flagged.has(x.id))) {
        if (need <= 0n) break;
        await openChange(ctx, {
          orderId,
          runId: openRunId,
          attemptId: p.id,
          lineId: line.id,
          revisionId,
          revisionNo: snap.revision,
          kind: target === 0n ? 'line_canceled' : 'quantity_reduced',
          summary:
            target === 0n
              ? `${line.name} was canceled in the POS after cooking started. Keep it for this order, or stop it and say what happened to the food.`
              : `The POS lowered the quantity of ${line.name} after cooking started. Keep the extra portion, or stop it and say what happened to the food.`,
        });
        need -= fromDb(p.qty);
      }
    } else if (target >= activeQty) {
      await supersedeChanges(
        ctx,
        qtyFlags.map((c) => c.id),
      );
    }
  }

  if (source === 'reprocess' && !opts.waitingItems) {
    // Portions that started before the mapping was fixed keep their original, incomplete estimate.
    const stale = await tx.query(
      `SELECT DISTINCT l.menu_item_id, l.name FROM preparation_attempts a JOIN work_units w ON w.id = a.work_unit_id JOIN order_lines l ON l.id = w.order_line_id
       WHERE a.order_id = $1 AND a.coverage <> 'complete' AND a.state IN ('preparing', 'ready') AND l.menu_item_id IS NOT NULL`,
      [orderId],
    );
    for (const s of stale.rows) {
      await openException(ctx, {
        type: 'INCOMPLETE_STOCK_ESTIMATE',
        dedupeKey: `estimate-item:${s.menu_item_id}`,
        orderId,
        sourceType: 'menu_item',
        sourceId: s.menu_item_id,
        summary: `${s.name} was started before its recipe was set up, so its stock use is incomplete. Count the ingredients to correct it.`,
      });
    }
  }

  if (lateLines.length > 0) {
    // The completed run is immutable. A late edit becomes a visible exception, never a rewind.
    const prev = await tx.query(`SELECT id, detail FROM order_changes WHERE order_id = $1 AND status = 'open' AND kind = 'late_change_after_handoff'`, [orderId]);
    // Nobody has decided about an earlier late change yet, so what it said about other lines still stands.
    const undecided = prev.rows.flatMap((r) => (r.detail?.lines ?? []) as LateLine[]).filter((l) => !lateLines.some((n) => n.orderLineId === l.orderLineId));
    await supersedeChanges(
      ctx,
      prev.rows.map((r) => r.id),
    );
    const summary = `Order ${snap.displayReference} changed in the POS after it was ${leftKitchen ? 'handed off' : 'closed'}. Acknowledge the change, or send a replacement.`;
    await openChange(ctx, {
      orderId,
      runId: openRunId,
      attemptId: null,
      lineId: null,
      revisionId,
      revisionNo: snap.revision,
      kind: 'late_change_after_handoff',
      summary,
      detail: { lines: [...undecided, ...lateLines] },
    });
    await openException(ctx, {
      type: 'LATE_CHANGE_AFTER_HANDOFF',
      dedupeKey: `late-change:${orderId}`,
      orderId,
      summary,
      assignedRole: 'expediter',
      detail: { revision: snap.revision },
    });
  }

  if (openRunId) {
    await recomputeRun(ctx, openRunId);
  } else if (!handedOff) {
    const waiting = work.some((w) => !w.snapLine.canceled && !orderCanceled && parseQty(w.snapLine.quantity) > 0n);
    await tx.query('UPDATE commercial_orders SET kitchen_state = $2 WHERE id = $1', [orderId, orderCanceled ? 'canceled' : waiting ? 'held' : 'none']);
  }
  return { status: 'APPLIED', orderId, revisionNo: snap.revision, kitchenChanged: materialChanged || openRunId !== null || !handedOff };
}
