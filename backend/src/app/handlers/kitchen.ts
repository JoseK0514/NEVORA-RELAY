// Kitchen commands. Every one checks station scope, current versions and current requirement
// membership under row locks taken in a stable order: order → run → attempt → task → balances.
import { Type } from '@sinclair/typebox';
import { formatQty, fromDb, isWhole, type Micro, parseQty, wholeUnits } from '../../domain/decimal.ts';
import { canSeeStation } from '../../domain/permissions.ts';
import { conflict, forbidden, notFound, unprocessable } from '../../errors.ts';
import { resolveExceptionByKey } from '../exceptions.ts';
import { type CommandCtx, defineHandler } from '../executor.ts';
import {
  beginPreparation,
  cancelAttempt,
  createAttempt,
  createPortion,
  type LineRow,
  openRun,
  placeOf,
  portionsFor,
  recomputeRun,
  revertPreparation,
  touchOrder,
  UNDO_START_SECONDS,
} from '../kitchen.ts';
import { blockedReasons } from '../readiness.ts';

const Id = Type.String({ format: 'uuid' });
const Version = Type.Integer({ minimum: 1 });
const Reason = Type.String({ minLength: 3, maxLength: 300 });
const Disposition = Type.Union([Type.Literal('waste'), Type.Literal('comped'), Type.Literal('staff_meal'), Type.Literal('served_anyway')]);
const obj = <T extends Record<string, any>>(p: T) => Type.Object(p, { additionalProperties: false });

interface Graph {
  order: Record<string, any>;
  run: Record<string, any>;
  attempt: Record<string, any>;
  requirementCurrent: boolean;
}

async function lockOrder(ctx: CommandCtx, orderId: string, expectedOrderVersion: number): Promise<Record<string, any>> {
  const order = await ctx.tx.maybeOne('SELECT * FROM commercial_orders WHERE id = $1 FOR UPDATE', [orderId]);
  if (!order) throw notFound('Order');
  if (order.recovery_required) throw conflict('ORDER_IN_RECOVERY', 'This order is on hold until a manager reviews it.');
  if (order.version !== expectedOrderVersion) {
    throw conflict('ORDER_VERSION_CONFLICT', 'This order changed. Review the current ticket before acting.', { currentOrderVersion: order.version });
  }
  return order;
}

async function lockRun(ctx: CommandCtx, runId: string, expectedRunVersion: number): Promise<Record<string, any>> {
  const run = await ctx.tx.maybeOne('SELECT * FROM fulfillment_runs WHERE id = $1 FOR UPDATE', [runId]);
  if (!run) throw notFound('Fulfillment run');
  if (run.version !== expectedRunVersion) {
    throw conflict('RUN_VERSION_CONFLICT', 'This order’s kitchen work changed. Review the current ticket before acting.', { currentRunVersion: run.version });
  }
  return run;
}

async function lockGraph(ctx: CommandCtx, attemptId: string, v: { expectedOrderVersion: number; expectedRunVersion: number; expectedAttemptVersion: number }): Promise<Graph> {
  const ids = await ctx.tx.maybeOne('SELECT order_id, run_id FROM preparation_attempts WHERE id = $1', [attemptId]);
  if (!ids) throw notFound('Portion');
  const order = await lockOrder(ctx, ids.order_id, v.expectedOrderVersion);
  const run = await lockRun(ctx, ids.run_id, v.expectedRunVersion);
  const attempt = await ctx.tx.one('SELECT * FROM preparation_attempts WHERE id = $1 FOR UPDATE', [attemptId]);
  if (attempt.version !== v.expectedAttemptVersion) {
    throw conflict('ATTEMPT_VERSION_CONFLICT', 'This portion changed on another device. Review its current state before acting.', {
      currentAttemptVersion: attempt.version,
      attemptState: attempt.state,
    });
  }
  const req = await ctx.tx.maybeOne(`SELECT 1 FROM fulfillment_requirements WHERE current_attempt_id = $1 AND status = 'required'`, [attemptId]);
  return { order, run, attempt, requirementCurrent: !!req };
}

async function versions(ctx: CommandCtx, orderId: string, runId: string, attemptId?: string, opts: { bumped?: boolean } = {}): Promise<Record<string, unknown>> {
  // The order version goes up at the end of the transaction when the order was marked changed.
  const o = await ctx.tx.one('SELECT version FROM commercial_orders WHERE id = $1', [orderId]);
  const r = await ctx.tx.one('SELECT version, state FROM fulfillment_runs WHERE id = $1', [runId]);
  const out: Record<string, unknown> = { orderId, orderVersion: opts.bumped ? o.version + 1 : o.version, fulfillmentRunId: runId, runVersion: r.version, runState: r.state };
  if (attemptId) {
    const a = await ctx.tx.one('SELECT version, state FROM preparation_attempts WHERE id = $1', [attemptId]);
    out.attemptId = attemptId;
    out.attemptVersion = a.version;
    out.attemptState = a.state;
  }
  return out;
}

async function loadTask(ctx: CommandCtx, taskId: string): Promise<Record<string, any>> {
  const t = await ctx.tx.maybeOne('SELECT id, attempt_id, station_id FROM station_tasks WHERE id = $1', [taskId]);
  if (!t) throw notFound('Task');
  // Station scope is enforced before anything about the task is revealed.
  if (!canSeeStation(ctx.scope, t.station_id)) throw forbidden('STATION_NOT_ASSIGNED', 'This task belongs to a station you are not assigned to.');
  return t;
}

function requireOpen(g: Graph): void {
  if (g.run.state !== 'active' && g.run.state !== 'ready') throw conflict('RUN_CLOSED', 'This order was already handed off or canceled.', { runState: g.run.state });
  if (!g.requirementCurrent || g.attempt.state === 'canceled') throw conflict('ATTEMPT_NOT_CURRENT', 'This portion was canceled or replaced. Review the current ticket.');
}

const TaskCommand = obj({ taskId: Id, expectedOrderVersion: Version, expectedRunVersion: Version, expectedAttemptVersion: Version });

export const startTask = defineHandler({
  type: 'kitchen.startTask',
  schema: TaskCommand,
  permissions: ['kitchen.work'],
  async handle(ctx, p) {
    const t = await loadTask(ctx, p.taskId);
    const g = await lockGraph(ctx, t.attempt_id, p);
    requireOpen(g);
    const task = await ctx.tx.one('SELECT * FROM station_tasks WHERE id = $1 FOR UPDATE', [p.taskId]);
    if (task.state !== 'queued') throw conflict('TASK_ALREADY_STARTED', `This task is already ${task.state}.`, { taskState: task.state });
    let inventoryEffectRecorded = false;
    if (g.attempt.state === 'queued') {
      // First required station start: the whole frozen portion recipe is consumed exactly once.
      await beginPreparation(ctx, { id: g.attempt.id, order_id: g.order.id });
      inventoryEffectRecorded = true;
    } else {
      await ctx.tx.query('UPDATE preparation_attempts SET version = version + 1 WHERE id = $1', [g.attempt.id]);
    }
    await ctx.tx.query(`UPDATE station_tasks SET state = 'preparing', started_by = $2, started_at = now(), version = version + 1 WHERE id = $1`, [p.taskId, ctx.scope.userId]);
    await recomputeRun(ctx, g.run.id);
    ctx.audit('kitchen.task.started', 'station_task', p.taskId, { orderId: g.order.id, attemptId: g.attempt.id, stationId: t.station_id, inventoryEffectRecorded });
    return { ...(await versions(ctx, g.order.id, g.run.id, g.attempt.id)), taskId: p.taskId, taskState: 'preparing', inventoryEffectRecorded };
  },
});

/**
 * Takes back a Start tapped by mistake. Only the person who tapped it, only for a short time, and
 * only while no other station has touched the portion: after that the food is real, and the
 * honest record is a mistake (which keeps the stock used), not an undo.
 */
export const undoStart = defineHandler({
  type: 'kitchen.undoStart',
  schema: TaskCommand,
  permissions: ['kitchen.work'],
  async handle(ctx, p) {
    const t = await loadTask(ctx, p.taskId);
    const g = await lockGraph(ctx, t.attempt_id, p);
    requireOpen(g);
    const task = await ctx.tx.one(`SELECT *, (now() - started_at) > make_interval(secs => $2) AS undo_expired FROM station_tasks WHERE id = $1 FOR UPDATE`, [
      p.taskId,
      UNDO_START_SECONDS,
    ]);
    if (task.state !== 'preparing') {
      throw conflict('UNDO_NOT_AVAILABLE', task.state === 'queued' ? 'This task has not been started.' : 'This task is already ready. Recall it, or report a mistake.', {
        taskState: task.state,
      });
    }
    if (task.started_by !== ctx.scope.userId) throw forbidden('UNDO_NOT_YOURS', 'Only the person who tapped Start can undo it.');
    if (task.undo_expired) {
      throw conflict('UNDO_WINDOW_CLOSED', `Start can be undone for ${UNDO_START_SECONDS} seconds. If the food will not be served, report a mistake.`, { taskState: task.state });
    }
    const others = await ctx.tx.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM station_tasks WHERE attempt_id = $1 AND id <> $2 AND state <> 'queued' AND NOT (state = 'canceled' AND started_at IS NULL)`,
      [g.attempt.id, p.taskId],
    );
    if (others.n > 0)
      throw conflict('UNDO_OTHER_STATION_STARTED', 'Another station has already started this portion, so Start can no longer be undone.', { taskState: task.state });
    await ctx.tx.query(`UPDATE station_tasks SET state = 'queued', started_by = NULL, started_at = NULL, version = version + 1 WHERE id = $1`, [p.taskId]);
    // No other station has started, so this Start was the one that used the stock.
    await revertPreparation(ctx, { id: g.attempt.id, order_id: g.order.id });
    await recomputeRun(ctx, g.run.id);
    ctx.audit('kitchen.task.start_undone', 'station_task', p.taskId, { orderId: g.order.id, attemptId: g.attempt.id, stationId: t.station_id, inventoryEffectReversed: true });
    return { ...(await versions(ctx, g.order.id, g.run.id, g.attempt.id)), taskId: p.taskId, taskState: 'queued', inventoryEffectReversed: true };
  },
});

export const readyTask = defineHandler({
  type: 'kitchen.readyTask',
  schema: TaskCommand,
  permissions: ['kitchen.work'],
  async handle(ctx, p) {
    const t = await loadTask(ctx, p.taskId);
    const g = await lockGraph(ctx, t.attempt_id, p);
    requireOpen(g);
    const task = await ctx.tx.one('SELECT * FROM station_tasks WHERE id = $1 FOR UPDATE', [p.taskId]);
    if (task.state !== 'preparing') {
      throw conflict(
        task.state === 'queued' ? 'TASK_NOT_STARTED' : 'TASK_ALREADY_READY',
        task.state === 'queued' ? 'Start this task before marking it ready.' : 'This task is already ready.',
        { taskState: task.state },
      );
    }
    await ctx.tx.query(`UPDATE station_tasks SET state = 'ready', ready_by = $2, ready_at = now(), version = version + 1 WHERE id = $1`, [p.taskId, ctx.scope.userId]);
    const left = await ctx.tx.one<{ n: number }>(`SELECT count(*)::int AS n FROM station_tasks WHERE attempt_id = $1 AND required AND state IN ('queued', 'preparing')`, [
      g.attempt.id,
    ]);
    // The attempt is ready only when every required station is ready.
    await ctx.tx.query(
      `UPDATE preparation_attempts SET state = CASE WHEN $2 = 0 THEN 'ready' ELSE state END, ready_at = CASE WHEN $2 = 0 THEN now() ELSE ready_at END, version = version + 1 WHERE id = $1`,
      [g.attempt.id, left.n],
    );
    await recomputeRun(ctx, g.run.id);
    ctx.audit('kitchen.task.ready', 'station_task', p.taskId, { orderId: g.order.id, attemptId: g.attempt.id, stationId: t.station_id });
    return { ...(await versions(ctx, g.order.id, g.run.id, g.attempt.id)), taskId: p.taskId, taskState: 'ready' };
  },
});

export const recallTask = defineHandler({
  type: 'kitchen.recallTask',
  schema: TaskCommand,
  permissions: ['kitchen.work'],
  async handle(ctx, p) {
    const t = await loadTask(ctx, p.taskId);
    const g = await lockGraph(ctx, t.attempt_id, p);
    requireOpen(g);
    const task = await ctx.tx.one('SELECT * FROM station_tasks WHERE id = $1 FOR UPDATE', [p.taskId]);
    if (task.state !== 'ready') throw conflict('TASK_NOT_READY', 'Only a ready task can be recalled.', { taskState: task.state });
    // A recall reopens work. It consumes nothing; only a remake creates new consumption.
    await ctx.tx.query(`UPDATE station_tasks SET state = 'preparing', ready_by = NULL, ready_at = NULL, version = version + 1 WHERE id = $1`, [p.taskId]);
    await ctx.tx.query(`UPDATE preparation_attempts SET state = 'preparing', ready_at = NULL, version = version + 1 WHERE id = $1`, [g.attempt.id]);
    await recomputeRun(ctx, g.run.id);
    ctx.audit('kitchen.task.recalled', 'station_task', p.taskId, { orderId: g.order.id, attemptId: g.attempt.id });
    return { ...(await versions(ctx, g.order.id, g.run.id, g.attempt.id)), taskId: p.taskId, taskState: 'preparing' };
  },
});

async function recordHandoff(ctx: CommandCtx, order: Record<string, any>, run: Record<string, any>, closedByManager: boolean): Promise<string> {
  const h = await ctx.tx.maybeOne<{ id: string }>(
    `INSERT INTO handoffs (business_id, location_id, order_id, run_id, order_version, run_version, actor_user_id, actor_device_id, closed_by_manager)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (run_id) WHERE undone_at IS NULL DO NOTHING RETURNING id`,
    [ctx.businessId, ctx.locationId, order.id, run.id, order.version, run.version, ctx.scope.userId, ctx.scope.deviceId, closedByManager],
  );
  // One standing handoff per run, enforced by the database.
  if (!h) throw conflict('ALREADY_HANDED_OFF', 'This order was already handed off.');
  return h.id;
}

export const handoff = defineHandler({
  type: 'kitchen.handoff',
  schema: obj({ runId: Id, expectedOrderVersion: Version, expectedRunVersion: Version }),
  permissions: ['kitchen.handoff'],
  async handle(ctx, p) {
    const ids = await ctx.tx.maybeOne('SELECT order_id FROM fulfillment_runs WHERE id = $1', [p.runId]);
    if (!ids) throw notFound('Fulfillment run');
    const order = await lockOrder(ctx, ids.order_id, p.expectedOrderVersion);
    const run = await lockRun(ctx, p.runId, p.expectedRunVersion);
    if (run.state === 'handed_off') throw conflict('ALREADY_HANDED_OFF', 'This order was already handed off.', { runState: run.state });
    const status = await recomputeRun(ctx, p.runId);
    if (status.state !== 'ready') {
      const reasons = await blockedReasons(ctx.tx, p.runId);
      throw conflict('HANDOFF_BLOCKED', reasons[0] ?? 'This order is not ready for handoff.', { reasons, runState: status.state });
    }
    const handoffId = await recordHandoff(ctx, order, run, false);
    await ctx.tx.query(`UPDATE fulfillment_runs SET state = 'handed_off', closed_at = now(), version = version + 1 WHERE id = $1`, [p.runId]);
    await ctx.tx.query(
      `UPDATE preparation_attempts a SET state = 'handed_off', closed_at = now(), version = a.version + 1
       FROM fulfillment_requirements q WHERE q.current_attempt_id = a.id AND q.run_id = $1 AND q.status = 'required' AND a.state = 'ready'`,
      [p.runId],
    );
    await ctx.tx.query(`UPDATE commercial_orders SET kitchen_state = 'handed_off' WHERE id = $1`, [order.id]);
    touchOrder(ctx, order.id, { bump: true });
    ctx.audit('kitchen.handoff.committed', 'fulfillment_run', p.runId, { orderId: order.id, generation: run.generation, handoffId });
    return { orderId: order.id, fulfillmentRunId: p.runId, handoffId, orderVersion: order.version + 1, runState: 'handed_off', generation: run.generation };
  },
});

/**
 * Takes back a hand off tapped by mistake: the order is on the pass again, ready. Only the person
 * who tapped it, only for a short time, and only while nothing has happened to the order since.
 * Stock is not touched: handing off never moved any.
 */
export const undoHandoff = defineHandler({
  type: 'kitchen.undoHandoff',
  schema: obj({ runId: Id, expectedOrderVersion: Version, expectedRunVersion: Version }),
  permissions: ['kitchen.handoff'],
  async handle(ctx, p) {
    const ids = await ctx.tx.maybeOne('SELECT order_id FROM fulfillment_runs WHERE id = $1', [p.runId]);
    if (!ids) throw notFound('Fulfillment run');
    const order = await lockOrder(ctx, ids.order_id, p.expectedOrderVersion);
    const run = await lockRun(ctx, p.runId, p.expectedRunVersion);
    const h = await ctx.tx.maybeOne(
      `SELECT id, actor_user_id, closed_by_manager, (now() - committed_at) > make_interval(secs => $2) AS expired FROM handoffs WHERE run_id = $1 AND undone_at IS NULL FOR UPDATE`,
      [p.runId, UNDO_START_SECONDS],
    );
    if (!h || run.state !== 'handed_off' || h.closed_by_manager) throw conflict('UNDO_NOT_AVAILABLE', 'This order is not handed off.', { runState: run.state });
    if (h.actor_user_id !== ctx.scope.userId) throw forbidden('UNDO_NOT_YOURS', 'Only the person who tapped Hand off can undo it.');
    if (h.expired) throw conflict('UNDO_WINDOW_CLOSED', `Hand off can be undone for ${UNDO_START_SECONDS} seconds. If something is missing, send a replacement.`);
    const since = await ctx.tx.maybeOne(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM fulfillment_runs WHERE order_id = $1 AND generation > $2)
         OR EXISTS (SELECT 1 FROM order_changes WHERE order_id = $1 AND status = 'open' AND kind = 'late_change_after_handoff')`,
      [order.id, run.generation],
    );
    if (since) throw conflict('UNDO_ORDER_CHANGED', 'The order changed after it was handed off, so Hand off can no longer be undone. Review the change on the order.');
    await ctx.tx.query('UPDATE handoffs SET undone_at = now(), undone_by = $2 WHERE id = $1', [h.id, ctx.scope.userId]);
    await ctx.tx.query(`UPDATE fulfillment_runs SET state = 'ready', closed_at = NULL, version = version + 1 WHERE id = $1`, [p.runId]);
    await ctx.tx.query(
      `UPDATE preparation_attempts a SET state = 'ready', closed_at = NULL, version = a.version + 1
       FROM fulfillment_requirements q WHERE q.current_attempt_id = a.id AND q.run_id = $1 AND q.status = 'required' AND a.state = 'handed_off'`,
      [p.runId],
    );
    const status = await recomputeRun(ctx, p.runId);
    touchOrder(ctx, order.id, { bump: true });
    ctx.audit('kitchen.handoff.undone', 'fulfillment_run', p.runId, { orderId: order.id, generation: run.generation, handoffId: h.id });
    const now = await versions(ctx, order.id, p.runId, undefined, { bumped: true });
    return { ...now, runState: status.state };
  },
});

/**
 * Closes a late ticket nobody tapped, so it does not stay on the screens for ever. The person says
 * whether it was cooked. Cooked: every portion that was never started now uses its ingredients,
 * once, and the order counts as sent out. Not cooked: portions nobody started use nothing and give
 * back what was held for them. Either way, what was already deducted stays deducted.
 */
export const closeTicket = defineHandler({
  type: 'kitchen.closeTicket',
  schema: obj({
    runId: Id,
    outcome: Type.Union([Type.Literal('cooked'), Type.Literal('not_cooked')]),
    /** Not cooked, but some portions had been started: what happened to that food. */
    disposition: Type.Optional(Disposition),
    expectedOrderVersion: Version,
    expectedRunVersion: Version,
  }),
  // Held only by managers and owners, and never available on a station or pass device.
  permissions: ['exceptions.manage'],
  async handle(ctx, p) {
    const ids = await ctx.tx.maybeOne('SELECT order_id FROM fulfillment_runs WHERE id = $1', [p.runId]);
    if (!ids) throw notFound('Fulfillment run');
    const order = await lockOrder(ctx, ids.order_id, p.expectedOrderVersion);
    const run = await lockRun(ctx, p.runId, p.expectedRunVersion);
    if (run.state !== 'active' && run.state !== 'ready') throw conflict('RUN_CLOSED', 'This order was already handed off or canceled.', { runState: run.state });
    const loc = await ctx.tx.one<{ target: number; late: boolean }>(
      `SELECT target_ticket_minutes AS target, now() - $2::timestamptz > make_interval(mins => target_ticket_minutes) AS late FROM locations WHERE id = $1`,
      [ctx.locationId, run.opened_at],
    );
    if (!loc.late) throw unprocessable('TICKET_NOT_LATE', `This ticket is less than ${loc.target} minutes old. Finish it in the kitchen.`);

    const attempts = (
      await ctx.tx.query(
        `SELECT a.* FROM fulfillment_requirements q JOIN preparation_attempts a ON a.id = q.current_attempt_id
         WHERE q.run_id = $1 AND q.status = 'required' ORDER BY a.id FOR UPDATE OF a`,
        [p.runId],
      )
    ).rows;
    const untouched = attempts.filter((a) => a.state === 'queued');
    const reason = p.outcome === 'cooked' ? 'Closed by a manager: it was cooked.' : 'Closed by a manager: it was not cooked.';
    let deducted = 0;
    if (p.outcome === 'cooked') {
      for (const a of untouched) deducted += await beginPreparation(ctx, { id: a.id, order_id: order.id });
      await ctx.tx.query(`UPDATE preparation_attempts SET state = 'handed_off', closed_at = now(), version = version + 1 WHERE id = ANY($1::uuid[])`, [attempts.map((a) => a.id)]);
      // No name and no time: nobody tapped these, and the record must not say somebody did.
      await ctx.tx.query(`UPDATE station_tasks SET state = 'ready', version = version + 1 WHERE attempt_id = ANY($1::uuid[]) AND state IN ('queued', 'preparing')`, [
        attempts.map((a) => a.id),
      ]);
      await recordHandoff(ctx, order, run, true);
    } else {
      // The portions stay part of the run, so a later change in the POS is compared with them
      // instead of sending the whole order to the kitchen again.
      for (const a of attempts) await cancelAttempt(ctx, a as never, { reason, disposition: p.disposition, keepRequirement: true });
    }

    // Whatever was still waiting for a decision is answered by closing the ticket.
    const changes = await ctx.tx.query<{ id: string; attempt_id: string | null }>(
      `UPDATE order_changes SET status = 'resolved', closed_at = now() WHERE order_id = $1 AND status = 'open' RETURNING id, attempt_id`,
      [order.id],
    );
    for (const c of changes.rows) {
      await ctx.tx.query(
        `INSERT INTO order_change_decisions (business_id, location_id, order_id, change_id, source_revision_no, affected_attempt_id, decision, actor_user_id, reason)
         VALUES ($1,$2,$3,$4,$5,$6,'dismiss',$7,$8)`,
        [ctx.businessId, ctx.locationId, order.id, c.id, order.current_revision_no, c.attempt_id, ctx.scope.userId, reason],
      );
    }
    await resolveExceptionByKey(ctx, `late-change:${order.id}`, 'dismissed', reason);
    const unrouted = await ctx.tx.query<{ id: string; name: string }>(
      'UPDATE order_lines SET blocked_reason = NULL WHERE order_id = $1 AND blocked_reason IS NOT NULL RETURNING id, name',
      [order.id],
    );
    for (const l of unrouted.rows) await resolveExceptionByKey(ctx, `unrouted:${l.id}`, 'accepted', reason);

    const state = p.outcome === 'cooked' ? 'handed_off' : 'canceled';
    await ctx.tx.query(`UPDATE fulfillment_runs SET state = $2, closed_at = now(), closed_outcome = $3, closed_by = $4, version = version + 1 WHERE id = $1`, [
      p.runId,
      state,
      p.outcome,
      ctx.scope.userId,
    ]);
    await ctx.tx.query('UPDATE commercial_orders SET kitchen_state = $2 WHERE id = $1', [order.id, state]);
    touchOrder(ctx, order.id, { bump: true });
    ctx.audit('kitchen.ticket.closed', 'fulfillment_run', p.runId, {
      orderId: order.id,
      outcome: p.outcome,
      portions: attempts.length,
      neverStarted: untouched.length,
      stockMovements: deducted,
      // These never became a ticket, so nothing could be deducted for them.
      itemsWithoutStation: unrouted.rows.map((l) => l.name),
    });
    return {
      orderId: order.id,
      fulfillmentRunId: p.runId,
      outcome: p.outcome,
      runState: state,
      orderVersion: order.version + 1,
      portions: attempts.length,
      neverStarted: untouched.length,
    };
  },
});

async function lineOf(ctx: CommandCtx, workUnitId: string): Promise<LineRow & Record<string, any>> {
  return ctx.tx.one<LineRow & Record<string, any>>('SELECT l.* FROM order_lines l JOIN work_units w ON w.order_line_id = l.id WHERE w.id = $1', [workUnitId]);
}

async function replaceAttempt(ctx: CommandCtx, g: Graph, reason: string, disposition: string, deciding: string | null = null): Promise<string> {
  const line = await lineOf(ctx, g.attempt.work_unit_id);
  const own = parseQty(g.attempt.qty);
  const unit = await ctx.tx.one<{ kind: string; stands_in: boolean; others: string }>(
    `SELECT coalesce(l.quantity_kind, m.quantity_kind, 'count') AS kind,
       EXISTS (SELECT 1 FROM preparation_attempts f WHERE f.work_unit_id = w.id AND f.attempt_number = 1 AND f.remake_of_id IS NOT NULL) AS stands_in,
       (SELECT coalesce(sum(x.qty), 0) FROM fulfillment_requirements q JOIN work_units x ON x.id = q.work_unit_id JOIN fulfillment_runs r ON r.id = q.run_id
          JOIN preparation_attempts c ON c.id = q.current_attempt_id
        WHERE x.order_line_id = l.id AND x.id <> w.id AND q.status = 'required' AND (r.state = 'handed_off' OR r.closed_outcome IS NOT NULL OR (r.id = w.run_id AND NOT c.qty_exempt))
          AND NOT EXISTS (SELECT 1 FROM preparation_attempts f WHERE f.work_unit_id = x.id AND f.attempt_number = 1 AND f.remake_of_id IS NOT NULL)) AS others
     FROM work_units w JOIN order_lines l ON l.id = w.order_line_id LEFT JOIN menu_items m ON m.id = l.menu_item_id WHERE w.id = $1`,
    [g.attempt.work_unit_id],
  );
  // A weighed portion is cooked again at the weight the order has now, not the one it started with:
  // what is left of the line without its other portions. A unit is a unit.
  const rest = fromDb(line.released_qty) - fromDb(unit.others);
  const keeps = unit.stands_in || g.attempt.qty_exempt || (unit.kind === 'count' && own === 1_000_000n) || rest <= 0n;
  const qty = keeps ? own : rest;
  const insteadOf = await placeOf(ctx, g.attempt.id);
  // The old attempt stays in history with its consumption; the new one reserves and consumes on its own.
  await cancelAttempt(ctx, g.attempt as never, { reason, disposition, keepRequirement: true });
  const next = await ctx.tx.one<{ n: number }>('SELECT max(attempt_number) + 1 AS n FROM preparation_attempts WHERE work_unit_id = $1', [g.attempt.work_unit_id]);
  const newId = await createAttempt(ctx, {
    orderId: g.order.id,
    runId: g.run.id,
    workUnitId: g.attempt.work_unit_id,
    attemptNumber: next.n,
    qty,
    line,
    revisionNo: g.order.current_revision_no,
    remakeOfId: g.attempt.id,
    remakeReason: reason,
    insteadOf,
  });
  if (qty !== parseQty(g.attempt.qty)) {
    await ctx.tx.query('UPDATE work_units SET qty = $2, version = version + 1 WHERE id = $1', [g.attempt.work_unit_id, formatQty(qty)]);
    await ctx.tx.query('UPDATE fulfillment_requirements SET required_qty = $2 WHERE current_attempt_id = $1', [g.attempt.id, formatQty(qty)]);
  }
  await ctx.tx.query('UPDATE fulfillment_requirements SET current_attempt_id = $2, version = version + 1 WHERE current_attempt_id = $1', [g.attempt.id, newId]);
  // "Keep the extra portion" was decided for the portion, whoever cooks it again.
  if (g.attempt.qty_exempt) await ctx.tx.query('UPDATE preparation_attempts SET qty_exempt = true WHERE id = $1', [newId]);
  // The new portion is made from the order as it is now, so a changed item is answered by it. A
  // portion the POS took away still needs a person's decision, now about the new portion.
  await ctx.tx.query(
    `UPDATE order_changes SET status = 'superseded', closed_at = now() WHERE attempt_id = $1 AND status = 'open' AND kind = 'modifier_changed' AND id IS DISTINCT FROM $2`,
    [g.attempt.id, deciding],
  );
  await ctx.tx.query(`UPDATE order_changes SET attempt_id = $2 WHERE attempt_id = $1 AND status = 'open' AND kind <> 'modifier_changed'`, [g.attempt.id, newId]);
  await ctx.tx.query('UPDATE fulfillment_runs SET version = version + 1 WHERE id = $1', [g.run.id]);
  return newId;
}

export const remake = defineHandler({
  type: 'kitchen.remake',
  schema: obj({ attemptId: Id, reason: Reason, disposition: Disposition, expectedOrderVersion: Version, expectedRunVersion: Version, expectedAttemptVersion: Version }),
  permissions: ['kitchen.remake'],
  async handle(ctx, p) {
    const g = await lockGraph(ctx, p.attemptId, p);
    requireOpen(g);
    if (g.attempt.state === 'queued') throw unprocessable('NOTHING_TO_REMAKE', 'This portion has not started cooking, so there is nothing to remake.');
    const newId = await replaceAttempt(ctx, g, p.reason, p.disposition);
    await recomputeRun(ctx, g.run.id);
    touchOrder(ctx, g.order.id, { bump: true });
    ctx.audit('kitchen.remake.requested', 'preparation_attempt', p.attemptId, { orderId: g.order.id, replacementAttemptId: newId, disposition: p.disposition }, p.reason);
    return { ...(await versions(ctx, g.order.id, g.run.id, newId, { bumped: true })), replacedAttemptId: p.attemptId };
  },
});

/** The most pieces of a weighed item one replacement can send. */
const MAX_PIECES = 50;

const MISTAKE_REASON = { dropped: 'Dropped', made_wrong: 'Made wrong' } as const;

/**
 * A cook reports a mistake on a portion their own station has started. It is the remake the pass
 * can order, narrowed to what a cook is trusted with: only work their station began, only these
 * two reasons, and the spoiled portion is always recorded as waste. Stock follows the same rule
 * as any remake: the first portion stays used and the new one uses stock when it is started.
 */
export const reportMistake = defineHandler({
  type: 'kitchen.reportMistake',
  schema: obj({
    attemptId: Id,
    kind: Type.Union([Type.Literal('dropped'), Type.Literal('made_wrong')]),
    expectedOrderVersion: Version,
    expectedRunVersion: Version,
    expectedAttemptVersion: Version,
  }),
  permissions: ['kitchen.work'],
  async handle(ctx, p) {
    // Station scope is enforced before anything about the portion is revealed.
    // Canceled tasks count here, so a report on a portion that was already replaced is answered
    // with "this ticket changed" by the version checks below, not with "not found".
    const stations = (await ctx.tx.query<{ station_id: string }>('SELECT station_id FROM station_tasks WHERE attempt_id = $1', [p.attemptId])).rows;
    if (stations.length === 0) throw notFound('Portion');
    if (!stations.some((t) => canSeeStation(ctx.scope, t.station_id))) {
      throw forbidden('STATION_NOT_ASSIGNED', 'This portion belongs to a station you are not assigned to.');
    }
    const g = await lockGraph(ctx, p.attemptId, p);
    requireOpen(g);
    const tasks = (
      await ctx.tx.query<{ station_id: string; state: string }>(`SELECT station_id, state FROM station_tasks WHERE attempt_id = $1 AND state <> 'canceled' FOR UPDATE`, [
        p.attemptId,
      ])
    ).rows;
    const started = tasks.filter((t) => canSeeStation(ctx.scope, t.station_id) && (t.state === 'preparing' || t.state === 'ready'));
    if (started.length === 0) throw unprocessable('NOTHING_TO_REMAKE', 'Your station has not started this portion, so there is nothing to remake.');
    const reason = MISTAKE_REASON[p.kind];
    const newId = await replaceAttempt(ctx, g, reason, 'waste');
    await recomputeRun(ctx, g.run.id);
    touchOrder(ctx, g.order.id, { bump: true });
    ctx.audit(
      'kitchen.remake.requested',
      'preparation_attempt',
      p.attemptId,
      { orderId: g.order.id, replacementAttemptId: newId, disposition: 'waste', reportedAtStation: true, stationIds: started.map((t) => t.station_id) },
      reason,
    );
    return { ...(await versions(ctx, g.order.id, g.run.id, newId, { bumped: true })), replacedAttemptId: p.attemptId };
  },
});

export const resolveChange = defineHandler({
  type: 'kitchen.resolveChange',
  schema: obj({
    changeId: Id,
    decision: Type.Union([Type.Literal('retain'), Type.Literal('cancel'), Type.Literal('replace'), Type.Literal('dismiss')]),
    disposition: Type.Optional(Disposition),
    reason: Reason,
    expectedOrderVersion: Version,
  }),
  permissions: ['kitchen.resolve'],
  async handle(ctx, p) {
    const pre = await ctx.tx.maybeOne('SELECT order_id FROM order_changes WHERE id = $1', [p.changeId]);
    if (!pre) throw notFound('Order change');
    // The decision binds to the current POS revision: a stale screen cannot resolve a newer change.
    const order = await lockOrder(ctx, pre.order_id, p.expectedOrderVersion);
    const change = await ctx.tx.one('SELECT * FROM order_changes WHERE id = $1 FOR UPDATE', [p.changeId]);
    if (change.status !== 'open') {
      throw conflict(
        change.status === 'superseded' ? 'CHANGE_SUPERSEDED' : 'CHANGE_ALREADY_RESOLVED',
        change.status === 'superseded' ? 'A newer POS change replaced this one. Review the current change.' : 'This change was already resolved.',
      );
    }
    const allowed: Record<string, string[]> = {
      modifier_changed: ['retain', 'replace'],
      quantity_reduced: ['retain', 'cancel'],
      line_canceled: ['retain', 'cancel'],
      late_change_after_handoff: ['dismiss'],
    };
    if (!allowed[change.kind]?.includes(p.decision)) {
      throw unprocessable('DECISION_NOT_ALLOWED', `This change can be resolved with: ${allowed[change.kind]?.join(' or ')}.`, { allowed: allowed[change.kind] });
    }
    if ((p.decision === 'cancel' || p.decision === 'replace') && !p.disposition) {
      throw unprocessable('DISPOSITION_REQUIRED', 'Say what happened to the food that was already prepared.');
    }
    let replacementAttemptId: string | null = null;
    if (change.attempt_id) {
      const attempt = await ctx.tx.one('SELECT * FROM preparation_attempts WHERE id = $1 FOR UPDATE', [change.attempt_id]);
      const run = await ctx.tx.one('SELECT * FROM fulfillment_runs WHERE id = $1 FOR UPDATE', [attempt.run_id]);
      const g: Graph = { order, run, attempt, requirementCurrent: true };
      if (p.decision === 'retain') {
        if (change.kind === 'modifier_changed') {
          const line = await lineOf(ctx, attempt.work_unit_id);
          await ctx.tx.query('UPDATE preparation_attempts SET accepted_signature = $2, version = version + 1 WHERE id = $1', [attempt.id, line.prep_signature]);
        } else {
          await ctx.tx.query('UPDATE preparation_attempts SET qty_exempt = true, version = version + 1 WHERE id = $1', [attempt.id]);
        }
      } else if (p.decision === 'cancel') {
        await cancelAttempt(ctx, attempt as never, { reason: p.reason, disposition: p.disposition });
        await ctx.tx.query('UPDATE fulfillment_runs SET version = version + 1 WHERE id = $1', [run.id]);
      } else if (p.decision === 'replace') {
        replacementAttemptId = await replaceAttempt(ctx, g, p.reason, p.disposition as string, p.changeId);
      }
    }
    await ctx.tx.query(`UPDATE order_changes SET status = 'resolved', closed_at = now() WHERE id = $1`, [p.changeId]);
    await ctx.tx.query(
      `INSERT INTO order_change_decisions (business_id, location_id, order_id, change_id, source_revision_no, affected_attempt_id, decision, disposition, replacement_attempt_id, actor_user_id, reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        ctx.businessId,
        ctx.locationId,
        order.id,
        p.changeId,
        order.current_revision_no,
        change.attempt_id,
        p.decision,
        p.disposition ?? null,
        replacementAttemptId,
        ctx.scope.userId,
        p.reason,
      ],
    );
    if (change.kind === 'late_change_after_handoff') await resolveExceptionByKey(ctx, `late-change:${order.id}`, 'dismissed', p.reason);
    if (change.run_id) await recomputeRun(ctx, change.run_id);
    touchOrder(ctx, order.id, { bump: true });
    ctx.audit('kitchen.change.resolved', 'order_change', p.changeId, { orderId: order.id, decision: p.decision, disposition: p.disposition ?? null, kind: change.kind }, p.reason);
    return { orderId: order.id, changeId: p.changeId, decision: p.decision, replacementAttemptId, orderVersion: order.version + 1 };
  },
});

export const openReplacementRun = defineHandler({
  type: 'kitchen.openReplacementRun',
  schema: obj({
    orderId: Id,
    items: Type.Array(obj({ orderLineId: Id, quantity: Type.String() }), { minItems: 1, maxItems: 50 }),
    reason: Reason,
    expectedOrderVersion: Version,
  }),
  permissions: ['kitchen.remake'],
  async handle(ctx, p) {
    const order = await lockOrder(ctx, p.orderId, p.expectedOrderVersion);
    const runs = (await ctx.tx.query('SELECT id, state, generation, closed_outcome FROM fulfillment_runs WHERE order_id = $1 ORDER BY generation FOR UPDATE', [p.orderId])).rows;
    if (runs.some((r) => r.state === 'active' || r.state === 'ready')) {
      throw conflict('RUN_STILL_OPEN', 'This order still has kitchen work in progress. Use a remake on the ticket instead.');
    }
    if (!runs.some((r) => r.state === 'handed_off' || r.closed_outcome !== null))
      throw unprocessable('NOT_HANDED_OFF', 'A replacement is only for an order that was already handed off.');
    // The completed run stays immutable. This opens a new numbered run for replacement work only; it is never a second sale.
    const runId = await openRun(ctx, p.orderId, 'replacement', p.reason);
    let portions = 0;
    for (const item of p.items) {
      const line = await ctx.tx.maybeOne<LineRow & Record<string, any>>('SELECT * FROM order_lines WHERE id = $1 AND order_id = $2', [item.orderLineId, p.orderId]);
      if (!line) throw notFound('Order line');
      const qty = parseQty(item.quantity, { allowZero: false });
      const mi = line.menu_item_id ? await ctx.tx.maybeOne('SELECT quantity_kind, station_ids FROM menu_items WHERE id = $1', [line.menu_item_id]) : null;
      if (!mi || (mi.station_ids as string[]).length === 0) throw unprocessable('UNROUTED_ITEM', `${line.name} is not mapped to a station.`);
      const original = await ctx.tx.maybeOne<{ id: string }>(
        `SELECT a.id FROM preparation_attempts a JOIN work_units w ON w.id = a.work_unit_id WHERE w.order_line_id = $1 ORDER BY a.created_at DESC LIMIT 1`,
        [line.id],
      );
      // "1" of a weighed item is one piece, as heavy as the one on the order.
      let portionsOf: Micro[];
      const kind: string = line.quantity_kind ?? mi.quantity_kind;
      if (kind === 'weighed') {
        if (!isWhole(qty) || wholeUnits(qty) > MAX_PIECES) throw unprocessable('WHOLE_PIECES_ONLY', `Say how many pieces of ${line.name} to send, from 1 to ${MAX_PIECES}.`);
        const released = fromDb(line.released_qty);
        portionsOf = Array.from({ length: wholeUnits(qty) }, () => (released > 0n ? released : fromDb(line.ordered_qty)));
      } else portionsOf = portionsFor(qty, kind);
      for (const q of portionsOf) {
        await createPortion(ctx, { orderId: p.orderId, runId, line, qty: q, revisionNo: order.current_revision_no, remakeOfId: original?.id ?? null, remakeReason: p.reason });
        portions++;
      }
    }
    // An open late-change review for this order is answered by this decision.
    const late = await ctx.tx.query(
      `UPDATE order_changes SET status = 'resolved', closed_at = now() WHERE order_id = $1 AND status = 'open' AND kind = 'late_change_after_handoff' RETURNING id`,
      [p.orderId],
    );
    for (const c of late.rows) {
      await ctx.tx.query(
        `INSERT INTO order_change_decisions (business_id, location_id, order_id, change_id, source_revision_no, decision, actor_user_id, reason)
         VALUES ($1,$2,$3,$4,$5,'open_replacement_run',$6,$7)`,
        [ctx.businessId, ctx.locationId, p.orderId, c.id, order.current_revision_no, ctx.scope.userId, p.reason],
      );
    }
    await resolveExceptionByKey(ctx, `late-change:${p.orderId}`, 'replacement_run_opened', p.reason);
    await recomputeRun(ctx, runId);
    touchOrder(ctx, p.orderId, { bump: true });
    ctx.audit('kitchen.replacement_run.opened', 'fulfillment_run', runId, { orderId: p.orderId, portions }, p.reason);
    const run = await ctx.tx.one('SELECT generation, version FROM fulfillment_runs WHERE id = $1', [runId]);
    return { orderId: p.orderId, fulfillmentRunId: runId, generation: run.generation, runVersion: run.version, orderVersion: order.version + 1, portions };
  },
});

export const kitchenHandlers = [startTask, undoStart, readyTask, recallTask, handoff, undoHandoff, closeTicket, remake, reportMistake, resolveChange, openReplacementRun];
