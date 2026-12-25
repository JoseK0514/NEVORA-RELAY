// Concrete reasons a run cannot be handed off yet, in the words staff see on the expediter screen.
import type { Tx } from '../db/pool.ts';

export async function blockedReasons(tx: Tx, runId: string): Promise<string[]> {
  const reasons: string[] = [];
  const changes = await tx.query(
    `SELECT c.summary FROM order_changes c JOIN fulfillment_runs r ON r.order_id = c.order_id WHERE r.id = $1 AND c.status = 'open' ORDER BY c.created_at`,
    [runId],
  );
  for (const c of changes.rows) reasons.push(c.summary);
  const blocked = await tx.query(
    `SELECT l.name FROM order_lines l JOIN fulfillment_runs r ON r.order_id = l.order_id WHERE r.id = $1 AND l.blocked_reason IS NOT NULL AND NOT l.canceled ORDER BY l.name`,
    [runId],
  );
  for (const l of blocked.rows) reasons.push(`${l.name} is not routed to a station`);
  const waiting = await tx.query(
    `SELECT s.label, a.snapshot->>'itemName' AS item, count(*)::int AS n, bool_or(t.state = 'preparing') AS cooking
     FROM fulfillment_requirements q
     JOIN preparation_attempts a ON a.id = q.current_attempt_id
     JOIN station_tasks t ON t.attempt_id = a.id AND t.required AND t.state IN ('queued', 'preparing')
     JOIN stations s ON s.id = t.station_id
     WHERE q.run_id = $1 AND q.status = 'required'
     GROUP BY s.label, s.sort_order, a.snapshot->>'itemName' ORDER BY s.sort_order, s.label`,
    [runId],
  );
  for (const w of waiting.rows) reasons.push(`Waiting for ${w.label} · ${w.n} ${w.item}`);
  return reasons;
}
