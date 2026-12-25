// Inventory commands. Quantities arrive as decimal strings with a unit, are converted to the
// ingredient's base unit exactly, and every change is an append-only journal movement.
import { Type } from '@sinclair/typebox';
import { formatQty, fromDb, type Micro, parseQty } from '../../domain/decimal.ts';
import { BASE_UNITS, type Dimension, dimensionOf, type PackConversion, plainAmount, STANDARD_UNITS, toBase } from '../../domain/units.ts';
import { conflict, notFound, unprocessable } from '../../errors.ts';
import { type CommandCtx, defineHandler } from '../executor.ts';
import { countAfter, lockBalances, postMovement } from '../stock.ts';

const Id = Type.String({ format: 'uuid' });
const Qty = Type.String({ minLength: 1, maxLength: 24 });
const Unit = Type.String({ minLength: 1, maxLength: 40 });
const Reason = Type.String({ minLength: 3, maxLength: 300 });
const obj = <T extends Record<string, any>>(p: T) => Type.Object(p, { additionalProperties: false });

interface Ingredient {
  id: string;
  name: string;
  baseUnit: string;
  dimension: Dimension;
  conversions: PackConversion[];
}

export async function loadIngredient(ctx: CommandCtx, ingredientId: string): Promise<Ingredient> {
  const i = await ctx.tx.maybeOne('SELECT id, name, base_unit, dimension, active FROM ingredients WHERE id = $1', [ingredientId]);
  if (!i) throw notFound('Ingredient');
  // The newest active version of each named conversion applies to new entries; old movements keep theirs.
  const conv = await ctx.tx.query(
    `SELECT DISTINCT ON (from_unit) id, from_unit, kind, base_per_unit FROM unit_conversions WHERE ingredient_id = $1 AND active ORDER BY from_unit, version DESC`,
    [ingredientId],
  );
  return {
    id: i.id,
    name: i.name,
    baseUnit: i.base_unit,
    dimension: i.dimension,
    conversions: conv.rows.map((c) => ({ id: c.id, fromUnit: c.from_unit, kind: c.kind, basePerUnit: fromDb(c.base_per_unit) })),
  };
}

export function convert(ing: Ingredient, quantity: string, unit: string, opts: { allowZero?: boolean } = {}): { base: Micro; entered: Micro; conversionId: string | null } {
  const entered = parseQty(quantity, { allowZero: opts.allowZero ?? false });
  const { base, conversionId } = toBase(entered, unit, ing, ing.conversions);
  if (base === 0n && !(opts.allowZero ?? false)) throw unprocessable('INVALID_QUANTITY', 'That quantity is too small to record in this ingredient’s base unit.');
  return { base, entered, conversionId };
}

async function balanceView(ctx: CommandCtx, ingredientId: string): Promise<Record<string, string>> {
  const b = (await lockBalances(ctx, [ingredientId])).get(ingredientId);
  if (!b) throw notFound('Ingredient');
  return { ingredientId, onHand: formatQty(b.onHand), reserved: formatQty(b.reserved), available: formatQty(b.onHand - b.reserved) };
}

export const createIngredient = defineHandler({
  type: 'inventory.createIngredient',
  schema: obj({
    name: Type.String({ minLength: 1, maxLength: 120 }),
    baseUnit: Unit,
    lowStockThreshold: Type.Optional(Type.Union([Qty, Type.Null()])),
    openingQuantity: Type.Optional(Qty),
    openingUnit: Type.Optional(Unit),
  }),
  permissions: ['inventory.manage'],
  async handle(ctx, p) {
    const dimension = dimensionOf(p.baseUnit);
    if (!dimension || !STANDARD_UNITS[p.baseUnit]) {
      throw unprocessable('INVALID_UNIT', `"${p.baseUnit}" is not a supported base unit. Use one of: ${Object.values(BASE_UNITS).flat().join(', ')}.`);
    }
    const name = p.name.trim();
    if (!name) throw unprocessable('INVALID_NAME', 'Enter a name for the ingredient.');
    const dup = await ctx.tx.maybeOne('SELECT 1 FROM ingredients WHERE location_id = $1 AND lower(name) = lower($2) AND active', [ctx.locationId, name]);
    if (dup) throw conflict('INGREDIENT_EXISTS', `An ingredient named “${name}” already exists at this location.`);
    const threshold = p.lowStockThreshold != null ? formatQty(parseQty(p.lowStockThreshold)) : null;
    const row = await ctx.tx.one<{ id: string }>(
      `INSERT INTO ingredients (business_id, location_id, name, base_unit, dimension, low_stock_threshold) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [ctx.businessId, ctx.locationId, name, p.baseUnit, dimension, threshold],
    );
    await ctx.tx.query('INSERT INTO stock_balances (business_id, location_id, ingredient_id) VALUES ($1,$2,$3)', [ctx.businessId, ctx.locationId, row.id]);
    let movementId: string | null = null;
    if (p.openingQuantity !== undefined) {
      const ing: Ingredient = { id: row.id, name, baseUnit: p.baseUnit, dimension, conversions: [] };
      const q = convert(ing, p.openingQuantity, p.openingUnit ?? p.baseUnit, { allowZero: true });
      if (q.base > 0n) {
        const balances = await lockBalances(ctx, [row.id]);
        const m = await postMovement(ctx, balances, {
          ingredientId: row.id,
          signedQty: q.base,
          kind: 'opening',
          effectKey: `opening:${row.id}`,
          sourceType: 'opening_count',
          sourceId: row.id,
          enteredQty: q.entered,
          enteredUnit: p.openingUnit ?? p.baseUnit,
          reason: 'Opening count',
        });
        movementId = m.id;
      }
    }
    // An opening amount is a stock movement, which announces itself.
    if (!movementId) ctx.emit({ type: 'inventory.balance.changed', audience: 'management', payload: { ingredientIds: [row.id] } });
    ctx.audit('inventory.ingredient.created', 'ingredient', row.id, { name, baseUnit: p.baseUnit, openingQuantity: p.openingQuantity ?? null });
    return { ingredientId: row.id, movementId };
  },
});

export const updateIngredient = defineHandler({
  type: 'inventory.updateIngredient',
  schema: obj({
    ingredientId: Id,
    name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
    lowStockThreshold: Type.Optional(Type.Union([Qty, Type.Null()])),
    active: Type.Optional(Type.Boolean()),
  }),
  permissions: ['inventory.manage'],
  async handle(ctx, p) {
    const ing = await loadIngredient(ctx, p.ingredientId);
    if (p.active === false) {
      const used = await ctx.tx.maybeOne(`SELECT 1 FROM stock_reservations WHERE ingredient_id = $1 AND state = 'active' LIMIT 1`, [p.ingredientId]);
      if (used) throw conflict('INGREDIENT_IN_USE', `${ing.name} is reserved for open tickets and cannot be archived yet.`);
    }
    const name = p.name === undefined ? null : p.name.trim();
    if (name === '') throw unprocessable('INVALID_NAME', 'Enter a name for the ingredient.');
    if (name !== null || p.active) {
      // Two ingredients in use never share a name. That holds for a new name and for one brought back.
      const dup = await ctx.tx.maybeOne(
        `SELECT 1 FROM ingredients o JOIN ingredients i ON i.id = $2 WHERE o.location_id = $1 AND o.id <> i.id AND o.active AND coalesce($4, i.active) AND lower(o.name) = lower(coalesce($3, i.name))`,
        [ctx.locationId, p.ingredientId, name, p.active ?? null],
      );
      if (dup) throw conflict('INGREDIENT_EXISTS', `An ingredient named “${name ?? ing.name}” already exists at this location.`);
    }
    await ctx.tx.query(
      `UPDATE ingredients SET name = coalesce($2, name), low_stock_threshold = CASE WHEN $3 THEN $4::numeric ELSE low_stock_threshold END, active = coalesce($5, active) WHERE id = $1`,
      [p.ingredientId, name, 'lowStockThreshold' in p, p.lowStockThreshold != null ? formatQty(parseQty(p.lowStockThreshold)) : null, p.active ?? null],
    );
    ctx.emit({ type: 'inventory.balance.changed', audience: 'management', payload: { ingredientIds: [p.ingredientId] } });
    ctx.audit('inventory.ingredient.updated', 'ingredient', p.ingredientId, { name, lowStockThreshold: p.lowStockThreshold ?? null, active: p.active ?? null });
    return { ingredientId: p.ingredientId };
  },
});

export const setConversion = defineHandler({
  type: 'inventory.setConversion',
  schema: obj({ ingredientId: Id, fromUnit: Unit, basePerUnit: Qty }),
  permissions: ['inventory.manage'],
  async handle(ctx, p) {
    const ing = await loadIngredient(ctx, p.ingredientId);
    const fromUnit = p.fromUnit.trim().toLowerCase();
    if (!fromUnit) throw unprocessable('INVALID_UNIT', 'Enter a name for the pack, like “case” or “bag”.');
    if (fromUnit === ing.baseUnit) throw unprocessable('INVALID_UNIT', 'A conversion from the base unit to itself is not needed.');
    const std = STANDARD_UNITS[fromUnit];
    if (std && std.dimension === ing.dimension) {
      throw unprocessable('INVALID_UNIT', `${fromUnit} already converts to ${ing.baseUnit} exactly. Pack conversions are for names like “case” or “bag”.`);
    }
    // A standard unit of another dimension (e.g. litres for a mass-tracked ingredient) is a
    // cross-dimension factor: ingredient-specific and explicitly approved, never assumed.
    const kind = std ? 'cross_dimension' : 'pack';
    if (kind === 'cross_dimension' && !ctx.scope.permissions.has('inventory.correct')) {
      throw unprocessable('APPROVAL_REQUIRED', 'A conversion between weight, volume and count needs a manager’s approval.');
    }
    const factor = parseQty(p.basePerUnit, { allowZero: false });
    const v = await ctx.tx.one<{ n: number }>('SELECT coalesce(max(version), 0) + 1 AS n FROM unit_conversions WHERE ingredient_id = $1 AND from_unit = $2', [
      p.ingredientId,
      fromUnit,
    ]);
    const row = await ctx.tx.one<{ id: string }>(
      `INSERT INTO unit_conversions (business_id, location_id, ingredient_id, from_unit, kind, base_per_unit, version, approved_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [ctx.businessId, ctx.locationId, p.ingredientId, fromUnit, kind, formatQty(factor), v.n, kind === 'cross_dimension' ? ctx.scope.userId : null],
    );
    ctx.emit({ type: 'inventory.balance.changed', audience: 'management', payload: { ingredientIds: [p.ingredientId] } });
    ctx.audit('inventory.conversion.set', 'unit_conversion', row.id, { ingredientId: p.ingredientId, fromUnit, basePerUnit: formatQty(factor), kind, version: v.n });
    return { conversionId: row.id, version: v.n, kind };
  },
});

/** What the stock history says about a count: "Count: 4.2 kg counted, 4.35 kg expected". */
function countReason(label: string, counted: Micro, expected: Micro, unit: string): string {
  const plain = (v: Micro) => plainAmount(formatQty(v), unit);
  return `${label}: ${plain(counted)} counted, ${plain(expected)} expected`;
}

export const receive = defineHandler({
  type: 'inventory.receive',
  schema: obj({ ingredientId: Id, quantity: Qty, unit: Unit, note: Type.Optional(Type.String({ maxLength: 300 })) }),
  permissions: ['inventory.manage'],
  async handle(ctx, p) {
    const ing = await loadIngredient(ctx, p.ingredientId);
    const q = convert(ing, p.quantity, p.unit);
    const balances = await lockBalances(ctx, [ing.id]);
    const m = await postMovement(ctx, balances, {
      ingredientId: ing.id,
      signedQty: q.base,
      kind: 'receipt',
      effectKey: `receipt:${ctx.commandId}`,
      sourceType: 'receipt',
      sourceId: ctx.commandId,
      enteredQty: q.entered,
      enteredUnit: p.unit,
      conversionId: q.conversionId,
      reason: p.note ?? null,
    });
    ctx.audit('inventory.received', 'ingredient', ing.id, { quantity: p.quantity, unit: p.unit, baseQuantity: formatQty(q.base), movementId: m.id });
    return { movementId: m.id, baseQuantity: formatQty(q.base), ...(await balanceView(ctx, ing.id)) };
  },
});

export const recordSpoilage = defineHandler({
  type: 'inventory.recordSpoilage',
  schema: obj({ ingredientId: Id, quantity: Qty, unit: Unit, reason: Reason }),
  permissions: ['inventory.manage'],
  async handle(ctx, p) {
    const ing = await loadIngredient(ctx, p.ingredientId);
    const q = convert(ing, p.quantity, p.unit);
    const balances = await lockBalances(ctx, [ing.id]);
    // Raw-ingredient spoilage is a stock movement. Prepared-food waste is a disposition on the
    // attempt and never deducts ingredients a second time.
    const m = await postMovement(ctx, balances, {
      ingredientId: ing.id,
      signedQty: -q.base,
      kind: 'spoilage',
      effectKey: `spoilage:${ctx.commandId}`,
      sourceType: 'spoilage',
      sourceId: ctx.commandId,
      enteredQty: q.entered,
      enteredUnit: p.unit,
      conversionId: q.conversionId,
      reason: p.reason,
    });
    ctx.audit('inventory.spoilage.recorded', 'ingredient', ing.id, { quantity: p.quantity, unit: p.unit, baseQuantity: formatQty(q.base), movementId: m.id }, p.reason);
    return { movementId: m.id, baseQuantity: formatQty(q.base), ...(await balanceView(ctx, ing.id)) };
  },
});

export const correctMovement = defineHandler({
  type: 'inventory.correctMovement',
  schema: obj({ movementId: Id, reason: Reason }),
  permissions: ['inventory.correct'],
  async handle(ctx, p) {
    const orig = await ctx.tx.maybeOne('SELECT * FROM stock_movements WHERE id = $1', [p.movementId]);
    if (!orig) throw notFound('Stock movement');
    if (!['receipt', 'spoilage', 'opening'].includes(orig.kind)) {
      throw unprocessable('NOT_CORRECTABLE', 'Only receipts, spoilage and opening counts can be reversed. Use a count to correct anything else.');
    }
    const balances = await lockBalances(ctx, [orig.ingredient_id]);
    const already = await ctx.tx.maybeOne('SELECT id FROM stock_movements WHERE corrects_movement_id = $1', [p.movementId]);
    if (already) throw conflict('ALREADY_CORRECTED', 'This entry was already reversed.', { correctionMovementId: already.id });
    // The count replaced the books' amount with what was on the shelf; reversing an entry from
    // before it would move the amount away from what was counted.
    if (await countAfter(ctx, orig.ingredient_id, orig.location_sequence)) {
      throw conflict('COUNTED_SINCE', 'This ingredient was counted after this entry, so the count already put the amount right. If it is still wrong, count it again.');
    }
    // History is never edited: the reversal is a new linked movement.
    const m = await postMovement(ctx, balances, {
      ingredientId: orig.ingredient_id,
      signedQty: -fromDb(orig.signed_qty),
      kind: 'correction',
      effectKey: `correct:${p.movementId}`,
      sourceType: 'correction',
      sourceId: p.movementId,
      correctsMovementId: p.movementId,
      reason: p.reason,
    });
    ctx.audit('inventory.movement.corrected', 'stock_movement', p.movementId, { correctionMovementId: m.id, ingredientId: orig.ingredient_id }, p.reason);
    return { movementId: m.id, correctsMovementId: p.movementId, ...(await balanceView(ctx, orig.ingredient_id)) };
  },
});

export const openCount = defineHandler({
  type: 'inventory.openCount',
  schema: obj({ ingredientId: Id }),
  permissions: ['inventory.manage'],
  async handle(ctx, p) {
    const ing = await loadIngredient(ctx, p.ingredientId);
    const balances = await lockBalances(ctx, [ing.id]);
    const open = await ctx.tx.maybeOne(`SELECT id FROM stock_counts WHERE ingredient_id = $1 AND status = 'open'`, [ing.id]);
    if (open) throw conflict('COUNT_ALREADY_OPEN', `A count for ${ing.name} is already open.`, { countId: open.id });
    const b = balances.get(ing.id);
    // The cutoff pins the expected quantity to an exact point in the location's ledger sequence.
    const row = await ctx.tx.one<{ id: string }>(
      `INSERT INTO stock_counts (business_id, location_id, ingredient_id, cutoff_sequence, expected_at_cutoff, opened_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [ctx.businessId, ctx.locationId, ing.id, ctx.currentSeq(), formatQty(b?.onHand ?? 0n), ctx.scope.userId],
    );
    ctx.emit({ type: 'inventory.count.changed', audience: 'management', payload: { countId: row.id, ingredientId: ing.id } });
    ctx.audit('inventory.count.opened', 'stock_count', row.id, { ingredientId: ing.id, expectedAtCutoff: formatQty(b?.onHand ?? 0n), cutoffSequence: ctx.currentSeq() });
    return { countId: row.id, ingredientId: ing.id, expectedAtCutoff: formatQty(b?.onHand ?? 0n), cutoffSequence: ctx.currentSeq() };
  },
});

async function lockCount(ctx: CommandCtx, countId: string): Promise<Record<string, any>> {
  const pre = await ctx.tx.maybeOne('SELECT ingredient_id FROM stock_counts WHERE id = $1', [countId]);
  if (!pre) throw notFound('Count');
  await lockBalances(ctx, [pre.ingredient_id]);
  return ctx.tx.one('SELECT * FROM stock_counts WHERE id = $1 FOR UPDATE', [countId]);
}

export const recordCount = defineHandler({
  type: 'inventory.recordCount',
  schema: obj({
    countId: Id,
    observedQuantity: Qty,
    unit: Unit,
    /** confirmed = counted as of the cutoff; ambiguous = stock moved during the count and the counter cannot say which side of the cutoff it fell on. */
    timing: Type.Union([Type.Literal('confirmed'), Type.Literal('ambiguous')]),
  }),
  permissions: ['inventory.manage'],
  async handle(ctx, p) {
    const count = await lockCount(ctx, p.countId);
    if (count.status !== 'open') throw conflict('COUNT_CLOSED', 'This count is already closed.', { status: count.status });
    const ing = await loadIngredient(ctx, count.ingredient_id);
    const q = convert(ing, p.observedQuantity, p.unit, { allowZero: true });
    await ctx.tx.query('UPDATE stock_counts SET observed_qty = $2, timing = $3 WHERE id = $1', [p.countId, formatQty(q.base), p.timing]);
    ctx.emit({ type: 'inventory.count.changed', audience: 'management', payload: { countId: p.countId, ingredientId: ing.id } });
    ctx.audit('inventory.count.recorded', 'stock_count', p.countId, { observed: formatQty(q.base), timing: p.timing });
    return { countId: p.countId, observedQuantity: formatQty(q.base), timing: p.timing };
  },
});

export const finalizeCount = defineHandler({
  type: 'inventory.finalizeCount',
  schema: obj({ countId: Id }),
  permissions: ['inventory.correct'],
  async handle(ctx, p) {
    const count = await lockCount(ctx, p.countId);
    // A count is finalized once. Finalizing again posts nothing.
    if (count.status !== 'open')
      throw conflict('COUNT_ALREADY_FINALIZED', `This count is already ${count.status === 'needs_recount' ? 'marked for recount' : count.status}.`, { status: count.status });
    if (count.observed_qty === null) throw unprocessable('COUNT_NOT_RECORDED', 'Enter the counted quantity before finalizing.');
    const ing = await loadIngredient(ctx, count.ingredient_id);
    const balances = await lockBalances(ctx, [ing.id]);
    const needsRecount = async (reason: string) => {
      await ctx.tx.query(`UPDATE stock_counts SET status = 'needs_recount', status_reason = $2, finalized_by = $3, finalized_at = now() WHERE id = $1`, [
        p.countId,
        reason,
        ctx.scope.userId,
      ]);
      ctx.emit({ type: 'inventory.count.changed', audience: 'management', payload: { countId: p.countId, ingredientId: ing.id } });
      ctx.audit('inventory.count.needs_recount', 'stock_count', p.countId, { ingredientId: ing.id }, reason);
      return { countId: p.countId, status: 'needs_recount', statusReason: reason, adjustment: null, ...(await balanceView(ctx, ing.id)) };
    };
    if (count.timing === 'ambiguous') {
      // Ambiguous timing never produces a guessed adjustment.
      return needsRecount('Stock moved during the count and its timing could not be confirmed. Count again.');
    }
    const rewrite = await ctx.tx.maybeOne(
      `SELECT 1 FROM stock_movements WHERE ingredient_id = $1 AND location_sequence > $2 AND kind IN ('correction', 'count_adjustment', 'recovery_adjustment') LIMIT 1`,
      [ing.id, count.cutoff_sequence],
    );
    if (rewrite) return needsRecount('An earlier entry for this ingredient was corrected during the count. Count again.');
    // Observed minus the frozen expected-at-cutoff, applied to the current balance: later
    // receipts and consumption stay in place and open reservations are untouched.
    // A Start from before the cutoff that was taken back during the count never left the shelf.
    const undone = await ctx.tx.one<{ qty: string }>(
      `SELECT coalesce(sum(m.signed_qty), 0)::numeric(18, 6) AS qty FROM stock_movements m JOIN stock_movements o ON o.id = m.corrects_movement_id
       WHERE m.ingredient_id = $1 AND m.kind = 'consumption' AND m.location_sequence > $2 AND o.location_sequence <= $2`,
      [ing.id, count.cutoff_sequence],
    );
    const expected = fromDb(count.expected_at_cutoff) + fromDb(undone.qty);
    const adjustment = fromDb(count.observed_qty) - expected;
    let movementId: string | null = null;
    if (adjustment !== 0n) {
      const m = await postMovement(ctx, balances, {
        ingredientId: ing.id,
        signedQty: adjustment,
        kind: 'count_adjustment',
        effectKey: `count:${p.countId}`,
        sourceType: 'count',
        sourceId: p.countId,
        reason: countReason('Count', fromDb(count.observed_qty), expected, ing.baseUnit),
      });
      movementId = m.id;
    }
    await ctx.tx.query(`UPDATE stock_counts SET status = 'finalized', adjustment_qty = $2, adjustment_movement_id = $3, finalized_by = $4, finalized_at = now() WHERE id = $1`, [
      p.countId,
      formatQty(adjustment),
      movementId,
      ctx.scope.userId,
    ]);
    ctx.emit({ type: 'inventory.count.changed', audience: 'management', payload: { countId: p.countId, ingredientId: ing.id } });
    ctx.audit('inventory.count.finalized', 'stock_count', p.countId, { ingredientId: ing.id, adjustment: formatQty(adjustment), movementId });
    return { countId: p.countId, status: 'finalized', adjustment: formatQty(adjustment), movementId, ...(await balanceView(ctx, ing.id)) };
  },
});

/**
 * A count in one step: the counted quantity replaces the books' quantity now. The count, the
 * expected quantity and the adjustment are recorded exactly as a three-step count records them;
 * the difference is that the cutoff is this moment, inside one transaction, so nothing can move
 * between the expected quantity being read and the adjustment being written. Stock held for open
 * tickets is untouched.
 */
export const countNow = defineHandler({
  type: 'inventory.countNow',
  schema: obj({ ingredientId: Id, observedQuantity: Qty, unit: Unit }),
  permissions: ['inventory.correct'],
  async handle(ctx, p) {
    const ing = await loadIngredient(ctx, p.ingredientId);
    const balances = await lockBalances(ctx, [ing.id]);
    const counted = await countOnce(ctx, balances, ing, p.observedQuantity, p.unit, 'Count');
    return { ...counted, ...(await balanceView(ctx, ing.id)) };
  },
});

/**
 * One list of counts in one step: the opening count of setup, or a full count of the shelf.
 * Every line is recorded as its own count with its own journal entry, and either all of them
 * are applied or none is.
 */
export const countMany = defineHandler({
  type: 'inventory.countMany',
  schema: obj({
    counts: Type.Array(obj({ ingredientId: Id, observedQuantity: Qty, unit: Unit }), { minItems: 1, maxItems: 300 }),
    opening: Type.Optional(Type.Boolean()),
  }),
  permissions: ['inventory.correct'],
  async handle(ctx, p) {
    const ids = p.counts.map((c) => c.ingredientId);
    if (new Set(ids).size !== ids.length) throw unprocessable('DUPLICATE_INGREDIENT', 'An ingredient is in the list twice. Count each ingredient once.');
    const ingredients = [];
    for (const c of p.counts) ingredients.push(await loadIngredient(ctx, c.ingredientId));
    const balances = await lockBalances(ctx, ids);
    const results = [];
    for (const [i, c] of p.counts.entries()) {
      const ing = ingredients[i] as Ingredient;
      const counted = await countOnce(ctx, balances, ing, c.observedQuantity, c.unit, p.opening ? 'Opening count' : 'Count');
      results.push({ ingredientId: ing.id, ...counted });
    }
    return { counted: results.length, adjusted: results.filter((r) => r.movementId !== null).length, counts: results };
  },
});

/** Records what was counted for one ingredient and applies the difference. Balances are locked by the caller. */
async function countOnce(ctx: CommandCtx, balances: Awaited<ReturnType<typeof lockBalances>>, ing: Ingredient, observedQuantity: string, unit: string, label: string) {
  const open = await ctx.tx.maybeOne(`SELECT id FROM stock_counts WHERE ingredient_id = $1 AND status = 'open'`, [ing.id]);
  if (open) throw conflict('COUNT_ALREADY_OPEN', `A count for ${ing.name} is already open. Finish or cancel it first.`, { countId: open.id, ingredientId: ing.id });
  const observed = convert(ing, observedQuantity, unit, { allowZero: true }).base;
  const expected = balances.get(ing.id)?.onHand ?? 0n;
  const adjustment = observed - expected;
  const count = await ctx.tx.one<{ id: string }>(
    `INSERT INTO stock_counts (business_id, location_id, ingredient_id, cutoff_sequence, expected_at_cutoff, observed_qty, timing, opened_by)
     VALUES ($1,$2,$3,$4,$5,$6,'confirmed',$7) RETURNING id`,
    [ctx.businessId, ctx.locationId, ing.id, ctx.currentSeq(), formatQty(expected), formatQty(observed), ctx.scope.userId],
  );
  let movementId: string | null = null;
  if (adjustment !== 0n) {
    const m = await postMovement(ctx, balances, {
      ingredientId: ing.id,
      signedQty: adjustment,
      kind: 'count_adjustment',
      effectKey: `count:${count.id}`,
      sourceType: 'count',
      sourceId: count.id,
      reason: countReason(label, observed, expected, ing.baseUnit),
    });
    movementId = m.id;
  }
  await ctx.tx.query(`UPDATE stock_counts SET status = 'finalized', adjustment_qty = $2, adjustment_movement_id = $3, finalized_by = $4, finalized_at = now() WHERE id = $1`, [
    count.id,
    formatQty(adjustment),
    movementId,
    ctx.scope.userId,
  ]);
  ctx.emit({ type: 'inventory.count.changed', audience: 'management', payload: { countId: count.id, ingredientId: ing.id } });
  ctx.audit('inventory.count.finalized', 'stock_count', count.id, { ingredientId: ing.id, adjustment: formatQty(adjustment), movementId, oneStep: true });
  return { countId: count.id, status: 'finalized', expectedQuantity: formatQty(expected), observedQuantity: formatQty(observed), adjustment: formatQty(adjustment), movementId };
}

export const voidCount = defineHandler({
  type: 'inventory.voidCount',
  schema: obj({ countId: Id, reason: Reason }),
  permissions: ['inventory.manage'],
  async handle(ctx, p) {
    const count = await lockCount(ctx, p.countId);
    if (count.status !== 'open') throw conflict('COUNT_CLOSED', 'This count is already closed.', { status: count.status });
    await ctx.tx.query(`UPDATE stock_counts SET status = 'void', status_reason = $2, finalized_by = $3, finalized_at = now() WHERE id = $1`, [
      p.countId,
      p.reason,
      ctx.scope.userId,
    ]);
    ctx.emit({ type: 'inventory.count.changed', audience: 'management', payload: { countId: p.countId, ingredientId: count.ingredient_id } });
    ctx.audit('inventory.count.voided', 'stock_count', p.countId, {}, p.reason);
    return { countId: p.countId, status: 'void' };
  },
});

export const inventoryHandlers = [
  createIngredient,
  updateIngredient,
  setConversion,
  receive,
  recordSpoilage,
  correctMovement,
  openCount,
  recordCount,
  finalizeCount,
  countNow,
  countMany,
  voidCount,
];
