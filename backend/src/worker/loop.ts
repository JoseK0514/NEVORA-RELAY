// Background worker: runs leased jobs, schedules periodic reconciliation and trims old events.
// All state is in PostgreSQL, so the process can stop at any point and resume without loss.
import pg from 'pg';
import { throttleTidy } from '../app/auth.ts';
import { type IntegrationDeps, runNextJob, scheduleReconciliations } from '../app/integration.ts';
import { direct, withTx } from '../db/pool.ts';

export interface WorkerHandle {
  stop(): Promise<void>;
}

/** Keep the newest `retain` events per location; older cursors receive reset.required and reload a snapshot. */
export async function pruneEvents(deps: IntegrationDeps, retain: number): Promise<number> {
  const rows = (await direct(deps.pool).query('SELECT * FROM integration_active_locations()')).rows;
  let pruned = 0;
  for (const r of rows) {
    pruned += await withTx(deps.pool, { businessId: r.business_id, locationId: r.location_id }, async (tx) => {
      const rt = await tx.one('SELECT last_sequence, min_retained_sequence FROM location_runtime WHERE location_id = $1 FOR UPDATE', [r.location_id]);
      const floor = Number(rt.last_sequence) - retain;
      if (floor <= Number(rt.min_retained_sequence)) return 0;
      const del = await tx.query('SELECT relay_prune_events($1, $2) AS n', [r.location_id, floor]);
      return Number(del.rows[0]?.n ?? 0);
    });
  }
  return pruned;
}

/** Codes sent by email, with the address and name they were for, go a day after they stopped working; so do counted tries. */
export async function pruneCodes(deps: IntegrationDeps): Promise<number> {
  await throttleTidy(direct(deps.pool));
  return (await direct(deps.pool).query(`DELETE FROM account_codes WHERE expires_at < now() - interval '1 day'`)).rowCount ?? 0;
}

export function startWorker(
  deps: IntegrationDeps,
  opts: { reconcileEveryMs?: number; idleMs?: number; log?: (msg: string, extra?: Record<string, unknown>) => void } = {},
): WorkerHandle {
  const log = opts.log ?? (() => {});
  const reconcileEvery = opts.reconcileEveryMs ?? 60_000;
  let stopped = false;
  let wakeResolve: (() => void) | null = null;
  const wake = () => wakeResolve?.();
  let listener: pg.Client | null = null;

  const listen = async () => {
    if (stopped) return;
    const c = new pg.Client({ connectionString: deps.config.database.app });
    c.on('notification', wake);
    const retry = () => {
      if (listener === c) listener = null;
      c.removeAllListeners();
      c.end().catch(() => {});
      if (!stopped) setTimeout(() => listen().catch(() => {}), 1000).unref();
    };
    c.on('error', retry);
    c.on('end', retry);
    try {
      await c.connect();
      await c.query('LISTEN relay_jobs');
      listener = c;
    } catch {
      retry();
    }
  };

  const loop = (async () => {
    await listen();
    let lastSlot = '';
    let lastPrune = 0;
    while (!stopped) {
      try {
        const slot = String(Math.floor(Date.now() / reconcileEvery));
        if (slot !== lastSlot) {
          lastSlot = slot;
          const n = await scheduleReconciliations(deps, slot);
          if (n > 0) log('reconciliation scheduled', { connections: n });
        }
        if (Date.now() - lastPrune > 300_000) {
          lastPrune = Date.now();
          const n = await pruneEvents(deps, deps.config.eventRetention);
          if (n > 0) log('events pruned', { rows: n });
          await pruneCodes(deps);
        }
        const r = await runNextJob(deps);
        if (r) {
          log('job finished', { id: r.id, type: r.type, outcome: r.outcome, detail: r.detail });
          continue;
        }
      } catch (err) {
        log('worker loop error', { message: (err as Error).message });
      }
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, opts.idleMs ?? 1000);
        wakeResolve = () => {
          clearTimeout(t);
          resolve();
        };
      });
      wakeResolve = null;
    }
  })();

  return {
    async stop() {
      stopped = true;
      wake();
      await loop.catch(() => {});
      const l = listener;
      listener = null;
      if (l) {
        l.removeAllListeners();
        await l.end().catch(() => {});
      }
    },
  };
}
