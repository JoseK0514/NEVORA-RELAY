// Operational exceptions: failed or unknown work is never silently discarded.
import type { LocationCtx } from './location-tx.ts';

export interface ExceptionInput {
  type: string;
  dedupeKey: string;
  summary: string;
  orderId?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  detail?: Record<string, unknown>;
  assignedRole?: 'manager' | 'expediter' | 'owner';
}

export async function openException(ctx: LocationCtx, e: ExceptionInput): Promise<string | null> {
  const r = await ctx.tx.maybeOne<{ id: string }>(
    `INSERT INTO operational_exceptions (business_id, location_id, type, dedupe_key, summary, order_id, source_type, source_id, detail, assigned_role)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (location_id, dedupe_key) WHERE status = 'open' DO UPDATE SET type = EXCLUDED.type, summary = EXCLUDED.summary, detail = EXCLUDED.detail
     RETURNING id, (xmax = 0) AS inserted`,
    [
      ctx.businessId,
      ctx.locationId,
      e.type,
      e.dedupeKey,
      e.summary,
      e.orderId ?? null,
      e.sourceType ?? null,
      e.sourceId ?? null,
      JSON.stringify(e.detail ?? {}),
      e.assignedRole ?? 'manager',
    ],
  );
  if (r && (r as any).inserted) {
    ctx.emit({ type: 'exception.opened', audience: 'management', orderId: e.orderId ?? null, payload: { exceptionId: r.id, exceptionType: e.type } });
  }
  return r?.id ?? null;
}

export async function resolveExceptionByKey(ctx: LocationCtx, dedupeKey: string, resolution: string, note: string): Promise<number> {
  const r = await ctx.tx.query(
    `UPDATE operational_exceptions SET status = 'resolved', resolution = $3, resolution_note = $4, resolved_by = $5, resolved_at = now()
     WHERE location_id = $1 AND dedupe_key = $2 AND status = 'open' RETURNING id`,
    [ctx.locationId, dedupeKey, resolution, note, ctx.actor.userId],
  );
  if (r.rowCount > 0) ctx.emit({ type: 'exception.resolved', audience: 'management', payload: { exceptionIds: r.rows.map((x) => x.id) } });
  return r.rowCount;
}
