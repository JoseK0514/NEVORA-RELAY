// Recovery authority. The registry of issued epochs and acknowledged sequences lives in a separate
// database, outside the operational restore scope, so a restored copy can never silently reuse an
// old epoch. Only this coordinator (run with the owner role, not the runtime role) issues epochs.
import { Type } from '@sinclair/typebox';
import pg from 'pg';
import { makePool } from '../db/pool.ts';
import { formatQty, fromDb, parseQty } from '../domain/decimal.ts';
import { conflict, notFound, unprocessable } from '../errors.ts';
import { defineHandler } from './executor.ts';
import { lockBalances, postMovement } from './stock.ts';

export interface Registry {
  acknowledge(locationId: string, businessId: string, epoch: number, sequence: number): Promise<void>;
  read(locationId: string): Promise<{ lastIssuedEpoch: number; acknowledgedSequence: number } | null>;
  issueEpoch(locationId: string, businessId: string, reason: string, fencingEvidence: string): Promise<number>;
  close(): Promise<void>;
}

export function openRegistry(controlUrl: string): Registry {
  const pool = makePool(controlUrl, 2);
  return {
    async acknowledge(locationId, businessId, epoch, sequence) {
      await pool.query(
        `INSERT INTO authority_registry (location_id, business_id, last_issued_epoch, writer_id, acknowledged_sequence) VALUES ($1, $2, $3, 'central', $4)
         ON CONFLICT (location_id) DO UPDATE SET acknowledged_sequence = greatest(authority_registry.acknowledged_sequence, EXCLUDED.acknowledged_sequence),
           last_issued_epoch = greatest(authority_registry.last_issued_epoch, EXCLUDED.last_issued_epoch), updated_at = now()`,
        [locationId, businessId, epoch, sequence],
      );
    },
    async read(locationId) {
      const r = (await pool.query('SELECT last_issued_epoch, acknowledged_sequence FROM authority_registry WHERE location_id = $1', [locationId])).rows[0];
      return r ? { lastIssuedEpoch: r.last_issued_epoch, acknowledgedSequence: Number(r.acknowledged_sequence) } : null;
    },
    async issueEpoch(locationId, businessId, reason, fencingEvidence) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const cur = (await client.query('SELECT last_issued_epoch FROM authority_registry WHERE location_id = $1 FOR UPDATE', [locationId])).rows[0];
        const next = (cur?.last_issued_epoch ?? 1) + 1;
        await client.query(
          `INSERT INTO authority_registry (location_id, business_id, last_issued_epoch, writer_id) VALUES ($1, $2, $3, 'central')
           ON CONFLICT (location_id) DO UPDATE SET last_issued_epoch = EXCLUDED.last_issued_epoch, updated_at = now()`,
          [locationId, businessId, next],
        );
        await client.query('INSERT INTO epoch_issuances (location_id, epoch, reason, fencing_evidence) VALUES ($1, $2, $3, $4)', [locationId, next, reason, fencingEvidence]);
        await client.query('COMMIT');
        return next;
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

export interface RecoveryReport {
  caseId: string;
  locationId: string;
  oldEpoch: number;
  newEpoch: number;
  restoredSequence: number;
  acknowledgedSequence: number;
  /** Sequences the old authority acknowledged that are absent from the restored copy. */
  possiblyLostSequences: number;
  quarantinedOrders: number;
  quarantinedBalances: number;
}

/**
 * Begin recovery of a restored operational database. The old writer must already be stopped and
 * fenced (the evidence is recorded). A new epoch is issued by the registry, the location is placed
 * in recovery, and uncertain orders and balances are quarantined until a manager reconciles them.
 */
export async function beginRecovery(ownerUrl: string, registry: Registry, input: { locationId: string; fencingEvidence: string; reason: string }): Promise<RecoveryReport> {
  if (input.fencingEvidence.trim().length < 10) throw new Error('Recovery needs written evidence that the previous writer is stopped and fenced.');
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const rt = (await client.query('SELECT business_id, authority_epoch, last_sequence, status FROM location_runtime WHERE location_id = $1', [input.locationId])).rows[0];
    if (!rt) throw new Error('Location was not found in the restored database.');
    const reg = await registry.read(input.locationId);
    const acknowledged = reg?.acknowledgedSequence ?? 0;
    // The new epoch comes from the registry, never from the restored copy: it is always greater
    // than anything previously issued, even when the restored data predates an earlier recovery.
    const newEpoch = await registry.issueEpoch(input.locationId, rt.business_id, input.reason, input.fencingEvidence);
    await client.query('BEGIN');
    await client.query(`UPDATE location_runtime SET authority_epoch = $2, status = 'recovery', version = version + 1 WHERE location_id = $1`, [input.locationId, newEpoch]);
    const orders = await client.query(
      `UPDATE commercial_orders SET recovery_required = true, version = version + 1 WHERE location_id = $1 AND (kitchen_state IN ('active', 'ready', 'held') OR updated_at > now() - interval '12 hours') RETURNING id`,
      [input.locationId],
    );
    const balances = await client.query(`UPDATE stock_balances SET quarantined = true, version = version + 1 WHERE location_id = $1 RETURNING ingredient_id`, [input.locationId]);
    const rcase = (
      await client.query(
        `INSERT INTO recovery_cases (business_id, location_id, old_epoch, new_epoch, restored_sequence, fencing_evidence) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [rt.business_id, input.locationId, rt.authority_epoch, newEpoch, rt.last_sequence, `${input.fencingEvidence} | acknowledged_sequence=${acknowledged}`],
      )
    ).rows[0];
    await client.query(
      `INSERT INTO audit_events (business_id, location_id, actor_label, action, object_type, object_id, reason, detail) VALUES ($1, $2, 'Recovery authority', 'recovery.started', 'recovery_case', $3, $4, $5)`,
      [
        rt.business_id,
        input.locationId,
        rcase.id,
        input.reason,
        JSON.stringify({ oldEpoch: rt.authority_epoch, newEpoch, restoredSequence: Number(rt.last_sequence), acknowledgedSequence: acknowledged }),
      ],
    );
    await client.query('COMMIT');
    return {
      caseId: rcase.id,
      locationId: input.locationId,
      oldEpoch: rt.authority_epoch,
      newEpoch,
      restoredSequence: Number(rt.last_sequence),
      acknowledgedSequence: acknowledged,
      possiblyLostSequences: Math.max(0, acknowledged - Number(rt.last_sequence)),
      quarantinedOrders: orders.rowCount ?? 0,
      quarantinedBalances: balances.rowCount ?? 0,
    };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await client.end();
  }
}

const Id = Type.String({ format: 'uuid' });
const obj = <T extends Record<string, any>>(p: T) => Type.Object(p, { additionalProperties: false });

export const recoveryDecide = defineHandler({
  type: 'recovery.decide',
  schema: obj({
    caseId: Id,
    subjectType: Type.Union([Type.Literal('order'), Type.Literal('stock')]),
    subjectId: Id,
    /** order: confirm_state | stock: accept_balance or set_counted (with countedQuantity). */
    decision: Type.Union([Type.Literal('confirm_state'), Type.Literal('accept_balance'), Type.Literal('set_counted')]),
    countedQuantity: Type.Optional(Type.String({ maxLength: 24 })),
    note: Type.String({ minLength: 3, maxLength: 300 }),
  }),
  permissions: ['inventory.correct', 'exceptions.manage'],
  allowInRecovery: true,
  async handle(ctx, p) {
    const rcase = await ctx.tx.maybeOne('SELECT id, status FROM recovery_cases WHERE id = $1 FOR UPDATE', [p.caseId]);
    if (!rcase) throw notFound('Recovery case');
    if (rcase.status !== 'open') throw conflict('RECOVERY_CLOSED', 'This recovery was already completed.');
    if (p.subjectType === 'order') {
      if (p.decision !== 'confirm_state') throw unprocessable('DECISION_NOT_ALLOWED', 'An order is reconciled by confirming its current state against the POS and the pass.');
      const o = await ctx.tx.maybeOne('SELECT id FROM commercial_orders WHERE id = $1 AND recovery_required FOR UPDATE', [p.subjectId]);
      if (!o) throw notFound('Quarantined order');
    } else {
      const balances = await lockBalances(ctx, [p.subjectId]);
      const b = balances.get(p.subjectId);
      if (!b) throw notFound('Ingredient');
      if (p.decision === 'set_counted') {
        if (p.countedQuantity === undefined) throw unprocessable('COUNT_REQUIRED', 'Enter the counted quantity.');
        const counted = parseQty(p.countedQuantity);
        const delta = counted - b.onHand;
        // A recorded, attributable adjustment — never a silent rewrite of the balance.
        if (delta !== 0n) {
          await postMovement(ctx, balances, {
            ingredientId: p.subjectId,
            signedQty: delta,
            kind: 'recovery_adjustment',
            effectKey: `recovery:${p.caseId}:${p.subjectId}`,
            sourceType: 'recovery_case',
            sourceId: p.caseId,
            reason: p.note,
          });
        }
      } else if (p.decision !== 'accept_balance') {
        throw unprocessable('DECISION_NOT_ALLOWED', 'A balance is reconciled by accepting it or entering a counted quantity.');
      }
    }
    const dup = await ctx.tx.maybeOne('SELECT 1 FROM recovery_decisions WHERE case_id = $1 AND subject_type = $2 AND subject_id = $3', [p.caseId, p.subjectType, p.subjectId]);
    if (dup) throw conflict('ALREADY_RECONCILED', 'This item was already reconciled.');
    await ctx.tx.query(
      `INSERT INTO recovery_decisions (business_id, location_id, case_id, subject_type, subject_id, decision, note, actor_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [ctx.businessId, ctx.locationId, p.caseId, p.subjectType, p.subjectId, p.decision, p.note, ctx.scope.userId],
    );
    if (p.subjectType === 'order') await ctx.tx.query('UPDATE commercial_orders SET recovery_required = false, version = version + 1 WHERE id = $1', [p.subjectId]);
    else await ctx.tx.query('UPDATE stock_balances SET quarantined = false WHERE location_id = $1 AND ingredient_id = $2', [ctx.locationId, p.subjectId]);
    ctx.emit({ type: 'recovery.changed', payload: { caseId: p.caseId } });
    ctx.audit('recovery.decision.recorded', p.subjectType, p.subjectId, { caseId: p.caseId, decision: p.decision, countedQuantity: p.countedQuantity ?? null }, p.note);
    return { caseId: p.caseId, subjectType: p.subjectType, subjectId: p.subjectId };
  },
});

export const recoveryResume = defineHandler({
  type: 'recovery.resume',
  schema: obj({ caseId: Id, note: Type.String({ minLength: 3, maxLength: 300 }) }),
  permissions: ['business.manage', 'exceptions.manage'],
  allowInRecovery: true,
  async handle(ctx, p) {
    const rcase = await ctx.tx.maybeOne('SELECT id, status FROM recovery_cases WHERE id = $1 FOR UPDATE', [p.caseId]);
    if (!rcase) throw notFound('Recovery case');
    if (rcase.status !== 'open') throw conflict('RECOVERY_CLOSED', 'This recovery was already completed.');
    const left = await ctx.tx.one<{ orders: number; balances: number }>(
      `SELECT (SELECT count(*)::int FROM commercial_orders WHERE location_id = $1 AND recovery_required) AS orders, (SELECT count(*)::int FROM stock_balances WHERE location_id = $1 AND quarantined) AS balances`,
      [ctx.locationId],
    );
    // Service cannot resume while anything is still uncertain.
    if (left.orders > 0 || left.balances > 0)
      throw conflict('RECONCILIATION_INCOMPLETE', `${left.orders} orders and ${left.balances} stock balances still need a recorded decision.`, left);
    await ctx.tx.query(`UPDATE recovery_cases SET status = 'resumed', resumed_by = $2, resumed_at = now(), resumption_note = $3 WHERE id = $1`, [
      p.caseId,
      ctx.scope.userId,
      p.note,
    ]);
    await ctx.tx.query(`UPDATE location_runtime SET status = 'active' WHERE location_id = $1`, [ctx.locationId]);
    ctx.emit({ type: 'authority.changed', payload: { epoch: ctx.epoch, status: 'active' } });
    ctx.audit('recovery.resumed', 'recovery_case', p.caseId, { epoch: ctx.epoch }, p.note);
    return { caseId: p.caseId, status: 'resumed', authorityEpoch: ctx.epoch };
  },
});

export const recoveryHandlers = [recoveryDecide, recoveryResume];

export async function recoveryStatus(tx: import('../db/pool.ts').Tx, locationId: string): Promise<Record<string, unknown>> {
  const rcase = await tx.maybeOne(`SELECT * FROM recovery_cases WHERE location_id = $1 ORDER BY opened_at DESC LIMIT 1`, [locationId]);
  if (!rcase) return { case: null, orders: [], balances: [] };
  const orders = (
    await tx.query(`SELECT id, display_reference, kitchen_state, placed_at FROM commercial_orders WHERE location_id = $1 AND recovery_required ORDER BY placed_at`, [locationId])
  ).rows;
  const balances = (
    await tx.query(
      `SELECT i.id, i.name, i.base_unit, b.on_hand, b.reserved FROM stock_balances b JOIN ingredients i ON i.id = b.ingredient_id WHERE b.location_id = $1 AND b.quarantined ORDER BY lower(i.name)`,
      [locationId],
    )
  ).rows;
  const decisions = (
    await tx.query(
      `SELECT d.subject_type, d.subject_id, d.decision, d.note, u.display_name AS actor, d.created_at FROM recovery_decisions d LEFT JOIN users u ON u.id = d.actor_user_id WHERE d.case_id = $1 ORDER BY d.created_at`,
      [rcase.id],
    )
  ).rows;
  return {
    case: {
      id: rcase.id,
      status: rcase.status,
      oldEpoch: rcase.old_epoch,
      newEpoch: rcase.new_epoch,
      restoredSequence: rcase.restored_sequence,
      openedAt: rcase.opened_at,
      resumedAt: rcase.resumed_at,
      fencingEvidence: rcase.fencing_evidence,
    },
    orders: orders.map((o) => ({ id: o.id, displayReference: o.display_reference, kitchenState: o.kitchen_state, placedAt: o.placed_at })),
    balances: balances.map((b) => ({ ingredientId: b.id, name: b.name, baseUnit: b.base_unit, onHand: formatQty(fromDb(b.on_hand)), reserved: formatQty(fromDb(b.reserved)) })),
    decisions: decisions.map((d) => ({ subjectType: d.subject_type, subjectId: d.subject_id, decision: d.decision, note: d.note, actor: d.actor, at: d.created_at })),
  };
}
