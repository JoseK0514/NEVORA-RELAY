// Stock journal, balances and reservations. All functions run inside a location transaction.
// Balance rows are always locked in sorted ingredient-id order.

import { formatQty, fromDb, type Micro } from '../domain/decimal.ts';
import { conflict } from '../errors.ts';
import { openException, resolveExceptionByKey } from './exceptions.ts';
import type { LocationCtx } from './location-tx.ts';

/** As a person writes it: 4 and 1.5, never 4.000000. */
const plain = (v: Micro): string => formatQty(v).replace(/\.?0+$/, '');

export interface Balance {
  ingredientId: string;
  name: string;
  onHand: Micro;
  reserved: Micro;
  dirty: boolean;
}

export type Balances = Map<string, Balance>;

/** The transaction's shared set of locked balances; flushed automatically before commit. */
export function txBalances(ctx: LocationCtx): Balances {
  let b = ctx.bag.get('balances') as Balances | undefined;
  if (!b) {
    b = new Map();
    ctx.bag.set('balances', b);
  }
  const balances = b;
  ctx.defer('flush-balances', () => flushBalances(ctx, balances));
  return balances;
}

export async function lockBalances(ctx: LocationCtx, ingredientIds: string[], into: Balances = txBalances(ctx)): Promise<Balances> {
  const missing = [...new Set(ingredientIds)].filter((id) => !into.has(id)).sort();
  if (missing.length === 0) return into;
  const { rows } = await ctx.tx.query(
    `SELECT b.ingredient_id, b.on_hand, b.reserved, i.name
     FROM stock_balances b JOIN ingredients i ON i.id = b.ingredient_id
     WHERE b.location_id = $1 AND b.ingredient_id = ANY($2::uuid[])
     ORDER BY b.ingredient_id FOR UPDATE OF b`,
    [ctx.locationId, missing],
  );
  for (const r of rows) {
    into.set(r.ingredient_id, { ingredientId: r.ingredient_id, name: r.name, onHand: fromDb(r.on_hand), reserved: fromDb(r.reserved), dirty: false });
  }
  for (const id of missing) if (!into.has(id)) throw conflict('INGREDIENT_NOT_FOUND', 'An ingredient referenced by this action no longer exists.');
  return into;
}

function bal(balances: Balances, id: string): Balance {
  const b = balances.get(id);
  if (!b) throw new Error(`balance for ${id} was not locked`);
  return b;
}

export interface MovementInput {
  ingredientId: string;
  signedQty: Micro;
  kind: 'opening' | 'receipt' | 'consumption' | 'spoilage' | 'count_adjustment' | 'correction' | 'recovery_adjustment';
  effectKey: string;
  sourceType: string;
  sourceId?: string | null;
  orderId?: string | null;
  attemptId?: string | null;
  correctsMovementId?: string | null;
  enteredQty?: Micro | null;
  enteredUnit?: string | null;
  conversionId?: string | null;
  reason?: string | null;
}

export async function postMovement(ctx: LocationCtx, balances: Balances, m: MovementInput): Promise<{ id: string; sequence: number }> {
  const b = bal(balances, m.ingredientId);
  b.onHand += m.signedQty;
  b.dirty = true;
  const sequence = ctx.nextSeq();
  const r = await ctx.tx.maybeOne<{ id: string }>(
    `INSERT INTO stock_movements (business_id, location_id, ingredient_id, signed_qty, kind, effect_key, source_type, source_id, order_id, attempt_id,
       corrects_movement_id, entered_qty, entered_unit, conversion_id, actor_user_id, actor_device_id, reason, on_hand_after, location_sequence, authority_epoch)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
     ON CONFLICT (business_id, location_id, effect_key) DO NOTHING RETURNING id`,
    [
      ctx.businessId,
      ctx.locationId,
      m.ingredientId,
      formatQty(m.signedQty),
      m.kind,
      m.effectKey,
      m.sourceType,
      m.sourceId ?? null,
      m.orderId ?? null,
      m.attemptId ?? null,
      m.correctsMovementId ?? null,
      m.enteredQty != null ? formatQty(m.enteredQty) : null,
      m.enteredUnit ?? null,
      m.conversionId ?? null,
      ctx.actor.userId,
      ctx.actor.deviceId,
      m.reason ?? null,
      formatQty(b.onHand),
      sequence,
      ctx.epoch,
    ],
  );
  // The database uniqueness constraint is the last line of defense for effect identity.
  if (!r) throw conflict('DUPLICATE_EFFECT', 'This stock effect was already recorded.', { effectKey: m.effectKey });
  return { id: r.id, sequence };
}

export async function reserve(ctx: LocationCtx, balances: Balances, attemptId: string, ingredientId: string, qty: Micro): Promise<void> {
  if (qty <= 0n) return;
  const b = bal(balances, ingredientId);
  await ctx.tx.query(
    `INSERT INTO stock_reservations (business_id, location_id, attempt_id, ingredient_id, initial_qty, remaining_qty)
     VALUES ($1, $2, $3, $4, $5, $5)
     ON CONFLICT (attempt_id, ingredient_id) DO UPDATE
       SET initial_qty = EXCLUDED.initial_qty, remaining_qty = EXCLUDED.remaining_qty, state = 'active', closed_at = NULL, version = stock_reservations.version + 1
       WHERE stock_reservations.state = 'released'`,
    [ctx.businessId, ctx.locationId, attemptId, ingredientId, formatQty(qty)],
  );
  b.reserved += qty;
  b.dirty = true;
}

/** Release whatever is still reserved for an unstarted (or replaced) attempt. Never touches on-hand. */
export async function releaseReservations(ctx: LocationCtx, balances: Balances, attemptId: string): Promise<void> {
  const { rows } = await ctx.tx.query(
    `SELECT id, ingredient_id, remaining_qty FROM stock_reservations WHERE attempt_id = $1 AND state = 'active' ORDER BY ingredient_id FOR UPDATE`,
    [attemptId],
  );
  if (rows.length === 0) return;
  await lockBalances(
    ctx,
    rows.map((r) => r.ingredient_id),
    balances,
  );
  for (const r of rows) {
    const b = bal(balances, r.ingredient_id);
    b.reserved -= fromDb(r.remaining_qty);
    b.dirty = true;
  }
  await ctx.tx.query(`UPDATE stock_reservations SET state = 'released', remaining_qty = 0, version = version + 1, closed_at = now() WHERE attempt_id = $1 AND state = 'active'`, [
    attemptId,
  ]);
}

/**
 * First start of preparation: convert the attempt's reservations into consumption movements.
 * One movement per attempt/ingredient, guarded by the reservation state and a unique effect key.
 */
export async function consumeReservations(ctx: LocationCtx, balances: Balances, attempt: { id: string; orderId: string; startUndos?: number }): Promise<number> {
  const { rows } = await ctx.tx.query(
    `SELECT id, ingredient_id, remaining_qty FROM stock_reservations WHERE attempt_id = $1 AND state = 'active' ORDER BY ingredient_id FOR UPDATE`,
    [attempt.id],
  );
  await lockBalances(
    ctx,
    rows.map((r) => r.ingredient_id),
    balances,
  );
  ctx.fault('after-kitchen-before-stock');
  for (const r of rows) {
    const qty = fromDb(r.remaining_qty);
    const b = bal(balances, r.ingredient_id);
    b.reserved -= qty;
    await postMovement(ctx, balances, {
      ingredientId: r.ingredient_id,
      signedQty: -qty,
      kind: 'consumption',
      // A Start that follows an undone Start is a new effect; the first keeps its original key.
      effectKey: attempt.startUndos ? `consume:${attempt.id}:${r.ingredient_id}:${attempt.startUndos}` : `consume:${attempt.id}:${r.ingredient_id}`,
      sourceType: 'attempt',
      sourceId: attempt.id,
      orderId: attempt.orderId,
      attemptId: attempt.id,
    });
  }
  await ctx.tx.query(`UPDATE stock_reservations SET state = 'consumed', remaining_qty = 0, version = version + 1, closed_at = now() WHERE attempt_id = $1 AND state = 'active'`, [
    attempt.id,
  ]);
  return rows.length;
}

/** A finished count of this ingredient whose expected amount already included the entry at `sequence`. */
export async function countAfter(ctx: LocationCtx, ingredientId: string, sequence: number | string): Promise<string | null> {
  const r = await ctx.tx.maybeOne<{ id: string }>(
    `SELECT id FROM stock_counts WHERE location_id = $1 AND ingredient_id = $2 AND status = 'finalized' AND cutoff_sequence >= $3 ORDER BY cutoff_sequence DESC LIMIT 1`,
    [ctx.locationId, ingredientId, sequence],
  );
  return r?.id ?? null;
}

/**
 * A Start taken back: return what it used and hold it for the portion again. The journal is never
 * edited, so each use gets a linked entry of the same kind with the opposite sign, and the day's
 * usage sums to what was really used.
 */
export async function restoreConsumption(ctx: LocationCtx, balances: Balances, attempt: { id: string; orderId: string }): Promise<number> {
  const { rows } = await ctx.tx.query(
    `SELECT r.id, r.ingredient_id, m.id AS movement_id, m.signed_qty, m.location_sequence
     FROM stock_reservations r
     JOIN LATERAL (
       SELECT m.id, m.signed_qty, m.location_sequence FROM stock_movements m
       WHERE m.attempt_id = r.attempt_id AND m.ingredient_id = r.ingredient_id AND m.kind = 'consumption' AND m.signed_qty < 0
         AND NOT EXISTS (SELECT 1 FROM stock_movements c WHERE c.corrects_movement_id = m.id)
       ORDER BY m.location_sequence DESC LIMIT 1
     ) m ON true
     WHERE r.attempt_id = $1 AND r.state = 'consumed' ORDER BY r.ingredient_id FOR UPDATE OF r`,
    [attempt.id],
  );
  await lockBalances(
    ctx,
    rows.map((r) => r.ingredient_id),
    balances,
  );
  for (const r of rows) {
    const qty = -fromDb(r.signed_qty);
    await postMovement(ctx, balances, {
      ingredientId: r.ingredient_id,
      signedQty: qty,
      kind: 'consumption',
      effectKey: `undo-consume:${r.movement_id}`,
      sourceType: 'attempt',
      sourceId: attempt.id,
      orderId: attempt.orderId,
      attemptId: attempt.id,
      correctsMovementId: r.movement_id,
      reason: 'Start undone',
    });
    // A count taken since then already found this on the shelf, so it is not put back a second time.
    const counted = await countAfter(ctx, r.ingredient_id, r.location_sequence);
    if (counted) {
      await postMovement(ctx, balances, {
        ingredientId: r.ingredient_id,
        signedQty: -qty,
        kind: 'count_adjustment',
        effectKey: `undo-counted:${r.movement_id}`,
        sourceType: 'count',
        sourceId: counted,
        reason: 'Start undone: the count already included this',
      });
    }
    const b = bal(balances, r.ingredient_id);
    b.reserved += qty;
    b.dirty = true;
    await ctx.tx.query(`UPDATE stock_reservations SET state = 'active', remaining_qty = $2, version = version + 1, closed_at = NULL WHERE id = $1`, [r.id, formatQty(qty)]);
  }
  return rows.length;
}

/** Persist touched balances and raise/clear the negative-stock exception. Call once at the end of a handler. */
export async function flushBalances(ctx: LocationCtx, balances: Balances): Promise<void> {
  const touched: string[] = [];
  for (const b of [...balances.values()].sort((x, y) => (x.ingredientId < y.ingredientId ? -1 : 1))) {
    if (!b.dirty) continue;
    await ctx.tx.query('UPDATE stock_balances SET on_hand = $3, reserved = $4, version = version + 1 WHERE location_id = $1 AND ingredient_id = $2', [
      ctx.locationId,
      b.ingredientId,
      formatQty(b.onHand),
      formatQty(b.reserved < 0n ? 0n : b.reserved),
    ]);
    b.dirty = false;
    touched.push(b.ingredientId);
    const available = b.onHand - b.reserved;
    const key = `negative-stock:${b.ingredientId}`;
    if (b.onHand < 0n || available < 0n) {
      // Negative stock never rejects an accepted restaurant order; it alerts a manager.
      await openException(ctx, {
        type: 'NEGATIVE_STOCK',
        dedupeKey: key,
        summary:
          b.onHand < 0n ? `${b.name} on-hand is below zero (${plain(b.onHand)}). Count or receive stock.` : `Open orders need ${plain(-available)} more ${b.name} than you have.`,
        sourceType: 'ingredient',
        sourceId: b.ingredientId,
        detail: { onHand: formatQty(b.onHand), reserved: formatQty(b.reserved), available: formatQty(available) },
      });
    } else {
      await resolveExceptionByKey(ctx, key, 'cleared', 'Balance returned to zero or above.');
    }
  }
  if (touched.length > 0) ctx.emit({ type: 'inventory.balance.changed', audience: 'management', payload: { ingredientIds: touched } });
}
