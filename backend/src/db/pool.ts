// Connection pools and scoped transactions. Tenant context is transaction-local
// (set_config(..., true)), so a pooled connection can never carry a previous scope.
import pg from 'pg';

// Keep numeric as exact strings (the default) and timestamps as ISO strings.
pg.types.setTypeParser(1184, (v: string) => new Date(v).toISOString());
pg.types.setTypeParser(1082, (v: string) => v); // date stays a calendar string
pg.types.setTypeParser(20, (v: string) => Number(v)); // bigint sequences/versions stay well below 2^53

export type Row = Record<string, any>;

export interface Tx {
  query<T extends Row = any>(text: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
  one<T extends Row = any>(text: string, params?: unknown[]): Promise<T>;
  maybeOne<T extends Row = any>(text: string, params?: unknown[]): Promise<T | null>;
}

export type Pool = pg.Pool;

export function makePool(connectionString: string, max = 10): Pool {
  const pool = new pg.Pool({ connectionString, max, idleTimeoutMillis: 30_000 });
  pool.on('error', () => {
    /* idle client errors are surfaced on next use */
  });
  return pool;
}

function wrap(client: pg.PoolClient | pg.Pool): Tx {
  const query = async <T extends Row>(text: string, params?: unknown[]) => {
    const r = await client.query(text, params as any[]);
    return { rows: r.rows as T[], rowCount: r.rowCount ?? 0 };
  };
  return {
    query,
    async one<T extends Row>(text: string, params?: unknown[]) {
      const r = await query<T>(text, params);
      if (r.rows.length !== 1) throw new Error(`Expected exactly one row, got ${r.rows.length}`);
      return r.rows[0] as T;
    },
    async maybeOne<T extends Row>(text: string, params?: unknown[]) {
      const r = await query<T>(text, params);
      return (r.rows[0] as T | undefined) ?? null;
    },
  };
}

export interface TenantContext {
  businessId: string | null;
  locationId?: string | null;
}

export interface TxOptions {
  readOnly?: boolean;
  /** REPEATABLE READ gives a query one consistent snapshot (board + cursor). */
  snapshot?: boolean;
}

export async function withTx<T>(pool: Pool, ctx: TenantContext, fn: (tx: Tx) => Promise<T>, opts: TxOptions = {}): Promise<T> {
  const client = await pool.connect();
  let done = false;
  try {
    const mode = `${opts.snapshot ? 'ISOLATION LEVEL REPEATABLE READ' : ''} ${opts.readOnly ? 'READ ONLY' : ''}`.trim();
    await client.query(`BEGIN ${mode}`);
    await client.query("SELECT set_config('relay.business_id', $1, true), set_config('relay.location_id', $2, true)", [ctx.businessId ?? '', ctx.locationId ?? '']);
    const result = await fn(wrap(client));
    await client.query('COMMIT');
    done = true;
    return result;
  } catch (err) {
    if (!done) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* connection is discarded below */
      }
    }
    throw err;
  } finally {
    client.release(done ? undefined : true);
  }
}

/** Transaction-less access for system tables that carry no tenant content (sessions, jobs). */
export function direct(pool: Pool): Tx {
  return wrap(pool);
}

export function isRetryable(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === '40001' || code === '40P01';
}

/** Two people at the same moment can each hold what the other needs. The database then stops one of them, who starts over. */
export async function retrying<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (err) {
      if (!isRetryable(err) || attempt >= 4) throw err;
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt * (1 + Math.random())));
    }
  }
}
