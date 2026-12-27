// The live kitchen board: one consistent snapshot plus the cursor it corresponds to.
// Station-scoped sessions receive only their stations' work; the server never sends hidden tickets.
import type { Tx } from '../../db/pool.ts';
import { type Scope, seesWholeKitchen } from '../../domain/permissions.ts';
import { UNDO_START_SECONDS } from '../kitchen.ts';
import { cursorOf } from '../location-tx.ts';

const ALLOWED_DECISIONS: Record<string, string[]> = {
  modifier_changed: ['retain', 'replace'],
  quantity_reduced: ['retain', 'cancel'],
  line_canceled: ['retain', 'cancel'],
  late_change_after_handoff: ['dismiss', 'open_replacement_run'],
};

const modifiersOf = (list: any[] | null | undefined) => (list ?? []).map((m) => ({ name: String(m.name), quantity: trimQty(String(m.quantity ?? '1')) }));

function trimQty(v: string): string {
  return v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v;
}

export async function runtimeOf(tx: Tx, locationId: string): Promise<{ cursor: string; authority: { mode: string; epoch: number; status: string } }> {
  const rt = await tx.one('SELECT authority_mode, authority_epoch, status, last_sequence FROM location_runtime WHERE location_id = $1', [locationId]);
  return { cursor: cursorOf(locationId, rt.authority_epoch, rt.last_sequence), authority: { mode: rt.authority_mode, epoch: rt.authority_epoch, status: rt.status } };
}

/** The restaurant's target time for a ticket: screens use it to say which tickets are late. */
async function paceOf(tx: Tx, locationId: string): Promise<{ targetTicketMinutes: number }> {
  const l = await tx.one<{ target_ticket_minutes: number }>('SELECT target_ticket_minutes FROM locations WHERE id = $1', [locationId]);
  return { targetTicketMinutes: l.target_ticket_minutes };
}

export async function board(tx: Tx, scope: Scope): Promise<Record<string, unknown>> {
  const whole = seesWholeKitchen(scope);
  const visibleStations = scope.stationIds;
  const rt = { ...(await runtimeOf(tx, scope.locationId)), ...(await paceOf(tx, scope.locationId)) };
  // A screen that was left alone shows everything and offers nothing to take back.
  const mayWork = scope.permissions.has('kitchen.work') && !scope.pinRequired;
  const mayHandOff = scope.permissions.has('kitchen.handoff') && !scope.pinRequired;
  const pinRequired = scope.pinRequired === true;
  const stations = (
    await tx.query(
      `SELECT id, label, sort_order AS "sortOrder" FROM stations WHERE location_id = $1 AND status = 'active' AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[])) ORDER BY sort_order, label`,
      [scope.locationId, visibleStations],
    )
  ).rows;

  const orders = (
    await tx.query(
      `SELECT o.id, o.display_reference, o.service_type, o.table_ref, o.pickup_ref, o.version, o.kitchen_state, o.commercial_state, o.payment_state, o.placed_at,
              o.first_released_at, o.current_revision_no, o.recovery_required, o.updated_at
       FROM commercial_orders o
       WHERE o.location_id = $1 AND (
         o.kitchen_state IN ('active', 'ready')
         OR (o.kitchen_state = 'held' AND o.commercial_state = 'open' AND o.placed_at > now() - interval '18 hours')
         OR o.id IN (
           -- Only what is finished is ever cut short, the oldest first: a ticket with work in it is always here.
           SELECT h.id FROM commercial_orders h WHERE h.location_id = $1 AND h.kitchen_state = 'handed_off' AND h.updated_at > now() - interval '4 hours'
           ORDER BY h.updated_at DESC LIMIT 100)
         OR EXISTS (SELECT 1 FROM order_changes c WHERE c.order_id = o.id AND c.status = 'open')
         OR EXISTS (SELECT 1 FROM order_lines l WHERE l.order_id = o.id AND l.blocked_reason IS NOT NULL AND NOT l.canceled AND o.commercial_state = 'open' AND o.placed_at > now() - interval '18 hours'))
       ORDER BY coalesce(o.first_released_at, o.placed_at), o.placed_at`,
      [scope.locationId],
    )
  ).rows;
  const ids = orders.map((o) => o.id);
  if (ids.length === 0) return { ...rt, serverTime: new Date().toISOString(), wholeKitchen: whole, pinRequired, stations, orders: [] };

  const runs = (
    await tx.query(
      'SELECT DISTINCT ON (order_id) id, order_id, generation, kind, state, version, reason, closed_outcome FROM fulfillment_runs WHERE order_id = ANY($1::uuid[]) ORDER BY order_id, generation DESC',
      [ids],
    )
  ).rows;
  const runIds = runs.map((r) => r.id);
  const attempts = (
    await tx.query(
      `SELECT a.id, a.order_id, a.run_id, a.work_unit_id, a.attempt_number, a.version, a.state, a.qty, a.snapshot, a.coverage, a.remake_of_id, a.remake_reason, a.started_at, a.ready_at,
              w.order_line_id, w.portion_no,
              CASE WHEN NOT l.canceled AND l.prep_signature IS DISTINCT FROM a.prep_signature THEN jsonb_build_object('itemName', l.name, 'modifiers', l.modifiers, 'note', l.note) END AS line_now
       FROM fulfillment_requirements q JOIN preparation_attempts a ON a.id = q.current_attempt_id JOIN work_units w ON w.id = q.work_unit_id JOIN order_lines l ON l.id = w.order_line_id
       WHERE q.run_id = ANY($1::uuid[]) AND q.status = 'required' ORDER BY w.order_line_id, w.portion_no`,
      [runIds],
    )
  ).rows;
  const tasks = (
    await tx.query(
      `SELECT t.id, t.attempt_id, t.station_id, t.state, t.started_at, t.ready_at, u.display_name AS started_by, t.started_by AS started_by_id,
              -- Not when work of another station that had started was moved into this one.
              CASE WHEN t.state = 'preparing' AND t.started_at + make_interval(secs => $2) > now()
                AND NOT EXISTS (SELECT 1 FROM station_tasks x WHERE x.attempt_id = t.attempt_id AND x.state = 'canceled' AND x.started_at IS NOT NULL) THEN t.started_at + make_interval(secs => $2) END AS undo_until,
              t.ready_by AS ready_by_id, CASE WHEN t.state = 'ready' AND t.ready_at + make_interval(secs => $2) > now() THEN t.ready_at + make_interval(secs => $2) END AS undo_ready_until
       FROM station_tasks t LEFT JOIN users u ON u.id = t.started_by
       WHERE t.attempt_id = ANY($1::uuid[]) AND t.state <> 'canceled'`,
      [attempts.map((a) => a.id), UNDO_START_SECONDS],
    )
  ).rows;
  const changes = (
    await tx.query(
      `SELECT c.id, c.order_id, c.attempt_id, c.order_line_id, c.kind, c.summary, c.detail, c.source_revision_no, c.created_at, l.name AS line_name
       FROM order_changes c LEFT JOIN order_lines l ON l.id = c.order_line_id WHERE c.order_id = ANY($1::uuid[]) AND c.status = 'open' ORDER BY c.created_at`,
      [ids],
    )
  ).rows;
  const handoffs = (
    await tx.query(
      `SELECT h.order_id, h.run_id, r.generation, r.kind, h.committed_at, u.display_name AS by_name, h.closed_by_manager,
              CASE WHEN h.actor_user_id = $2 AND NOT h.closed_by_manager AND h.committed_at + make_interval(secs => $3) > now() THEN h.committed_at + make_interval(secs => $3) END AS undo_until
       FROM standing_handoffs h JOIN fulfillment_runs r ON r.id = h.run_id LEFT JOIN users u ON u.id = h.actor_user_id
       WHERE h.order_id = ANY($1::uuid[]) ORDER BY r.generation`,
      [ids, scope.userId, UNDO_START_SECONDS],
    )
  ).rows;
  const pendingLines = (
    await tx.query(
      `SELECT id, order_id, name, ordered_qty, released_qty, hold_state, scheduled_for, blocked_reason FROM order_lines
       WHERE order_id = ANY($1::uuid[]) AND NOT canceled AND (released_qty < ordered_qty OR blocked_reason IS NOT NULL)`,
      [ids],
    )
  ).rows;

  const stationLabel = new Map<string, string>();
  for (const s of (await tx.query('SELECT id, label, sort_order FROM stations WHERE location_id = $1', [scope.locationId])).rows) stationLabel.set(s.id, s.label);
  const canSee = (stationId: string) => visibleStations === null || visibleStations.includes(stationId);

  const out: Array<Record<string, unknown>> = [];
  for (const o of orders) {
    const run = runs.find((r) => r.order_id === o.id) ?? null;
    const orderChanges = changes.filter((c) => c.order_id === o.id);
    const portions: Array<Record<string, any>> = [];
    const waiting = new Map<string, { label: string; item: string; n: number }>();
    for (const a of attempts.filter((x) => run && x.run_id === run.id)) {
      const all = tasks.filter((t) => t.attempt_id === a.id);
      for (const t of all.filter((x) => x.state === 'queued' || x.state === 'preparing')) {
        const key = `${t.station_id}|${a.snapshot.itemName}`;
        const w = waiting.get(key) ?? { label: stationLabel.get(t.station_id) ?? 'Station', item: a.snapshot.itemName, n: 0 };
        w.n++;
        waiting.set(key, w);
      }
      const mine = all.filter((t) => canSee(t.station_id));
      if (mine.length === 0 && !whole) continue;
      portions.push({
        attemptId: a.id,
        workUnitId: a.work_unit_id,
        orderLineId: a.order_line_id,
        portionNo: a.portion_no,
        attemptNumber: a.attempt_number,
        version: a.version,
        state: a.state,
        quantity: trimQty(a.qty),
        itemName: a.snapshot.itemName,
        variationName: a.snapshot.variationName ?? null,
        modifiers: modifiersOf(a.snapshot.modifiers),
        note: a.snapshot.note ?? null,
        // What the order asks for now, when that is not what this portion is or was made with.
        orderNow: a.line_now ? { itemName: a.line_now.itemName, modifiers: modifiersOf(a.line_now.modifiers), note: a.line_now.note ?? null } : null,
        coverage: a.coverage,
        isRemake: a.remake_of_id !== null,
        remakeReason: a.remake_reason,
        hasOpenChange: orderChanges.some((c) => c.attempt_id === a.id),
        startedAt: a.started_at,
        readyAt: a.ready_at,
        // Other stations' progress is shown so a cook can see what the portion is waiting on.
        tasks: (whole ? all : all)
          .map((t) => ({
            id: t.id,
            stationId: t.station_id,
            stationLabel: stationLabel.get(t.station_id) ?? 'Station',
            state: t.state,
            startedAt: t.started_at,
            readyAt: t.ready_at,
            startedBy: t.started_by,
            mine: canSee(t.station_id),
            // Until when the person looking may take this Start back; null when they may not.
            // The same rules as kitchen.undoStart, which decides when the command arrives.
            undoStartUntil:
              mayWork && canSee(t.station_id) && t.started_by_id === scope.userId && t.undo_until && all.every((x) => x.id === t.id || x.state === 'queued') ? t.undo_until : null,
            // The same for Ready, which goes back with kitchen.recallTask.
            undoReadyUntil:
              mayWork && canSee(t.station_id) && t.ready_by_id === scope.userId && run && (run.state === 'active' || run.state === 'ready') ? (t.undo_ready_until ?? null) : null,
          }))
          .sort((x, y) => x.stationLabel.localeCompare(y.stationLabel)),
      });
    }
    if (!whole && portions.length === 0) continue;
    const lines = pendingLines.filter((l) => l.order_id === o.id);
    const blockedLines = lines.filter((l) => l.blocked_reason).map((l) => ({ orderLineId: l.id, name: l.name, reason: l.blocked_reason, quantity: trimQty(l.released_qty) }));
    const heldLines = lines
      .filter((l) => Number(l.released_qty) < Number(l.ordered_qty))
      .map((l) => ({
        orderLineId: l.id,
        name: l.name,
        heldQuantity: trimQty(String(Number(l.ordered_qty) - Number(l.released_qty))),
        hold: l.hold_state,
        scheduledFor: l.scheduled_for,
      }));
    const reasons: string[] = [];
    for (const c of orderChanges) reasons.push(c.summary);
    for (const b of blockedLines) reasons.push(`${b.name} is not routed to a station`);
    for (const w of waiting.values()) reasons.push(`Waiting for ${w.label} · ${w.n} ${w.item}`);
    let readiness: string;
    if (o.recovery_required) readiness = 'blocked';
    // A released item that cannot be routed is a problem to fix, not a POS hold.
    else if (run?.closed_outcome && orderChanges.length > 0) readiness = 'blocked';
    else if (!run || run.state === 'canceled') readiness = blockedLines.length > 0 ? 'blocked' : o.kitchen_state === 'held' ? 'held' : 'none';
    else if (run.state === 'handed_off') readiness = orderChanges.length > 0 ? 'blocked' : 'handed_off';
    else if (run.state === 'ready') readiness = 'ready';
    else readiness = orderChanges.length > 0 || blockedLines.length > 0 ? 'blocked' : 'waiting';
    if (o.recovery_required) reasons.unshift('Quarantined after recovery: a manager must reconcile this order');
    out.push({
      id: o.id,
      displayReference: o.display_reference,
      serviceType: o.service_type,
      tableRef: o.table_ref,
      pickupRef: o.pickup_ref,
      version: o.version,
      kitchenState: o.kitchen_state,
      commercialState: o.commercial_state,
      placedAt: o.placed_at,
      firstReleasedAt: o.first_released_at,
      revisionNo: o.current_revision_no,
      run: run
        ? {
            id: run.id,
            generation: run.generation,
            kind: run.kind,
            state: run.state,
            version: run.version,
            reason: run.reason,
            // Until when the person looking may take their Hand off back with kitchen.undoHandoff.
            undoHandoffUntil:
              mayHandOff && run.state === 'handed_off' && !orderChanges.some((c) => c.kind === 'late_change_after_handoff')
                ? (handoffs.find((h) => h.run_id === run.id)?.undo_until ?? null)
                : null,
          }
        : null,
      readiness,
      recoveryRequired: o.recovery_required === true,
      blockedReasons: whole ? reasons : [],
      changes: orderChanges
        .filter((c) => whole || portions.some((p) => p.attemptId === c.attempt_id))
        .map((c) => ({
          id: c.id,
          kind: c.kind,
          summary: c.summary,
          // The same facts as the sentence above, as data, so a device can say them in its own language.
          itemName: c.line_name ?? null,
          newModifiers: Array.isArray(c.detail?.modifiers) ? modifiersOf(c.detail.modifiers) : null,
          newNote: typeof c.detail?.note === 'string' && c.detail.note !== '' ? c.detail.note : null,
          // After the food left: every line that is not as it was then. A late change is about the whole order.
          lines: Array.isArray(c.detail?.lines)
            ? c.detail.lines.map((l: any) => ({
                orderLineId: l.orderLineId,
                itemName: l.itemName,
                change: l.change,
                quantity: trimQty(l.quantity),
                leftKitchen: trimQty(l.leftKitchen),
                modifiers: modifiersOf(l.modifiers),
                note: l.note ?? null,
              }))
            : null,
          attemptId: c.attempt_id,
          orderLineId: c.order_line_id,
          sourceRevisionNo: c.source_revision_no,
          createdAt: c.created_at,
          // A replacement waits until the ticket has no other work in it.
          allowedDecisions: (ALLOWED_DECISIONS[c.kind] ?? []).filter((d) => d !== 'open_replacement_run' || (run?.state !== 'active' && run?.state !== 'ready')),
        })),
      portions,
      heldLines: whole ? heldLines : [],
      blockedLines: whole ? blockedLines : [],
      handoffs: handoffs
        .filter((h) => h.order_id === o.id)
        .map((h) => ({ generation: h.generation, kind: h.kind, committedAt: h.committed_at, by: h.by_name, closedByManager: h.closed_by_manager })),
    });
  }
  return { ...rt, serverTime: new Date().toISOString(), wholeKitchen: whole, pinRequired, stations, orders: out };
}
