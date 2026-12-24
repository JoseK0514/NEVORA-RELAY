// Explicit migration runner. It is never invoked implicitly by API or worker start.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { REPO_ROOT } from '../config.ts';

const DIR = join(REPO_ROOT, 'backend', 'migrations');

export async function migrate(ownerUrl: string): Promise<{ applied: string[]; alreadyApplied: number }> {
  const dbName = new URL(ownerUrl).pathname.slice(1);
  if (!/^relay_(dev|test_[a-z0-9_]{4,40})$/.test(dbName)) throw new Error(`Refusing to migrate "${dbName}": not a local RELAY database.`);
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Map((await client.query('SELECT name, checksum FROM schema_migrations')).rows.map((r) => [r.name as string, r.checksum as string]));
    const files = readdirSync(DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const f of files) {
      const sql = readFileSync(join(DIR, f), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const prior = done.get(f);
      if (prior) {
        if (prior !== checksum) throw new Error(`Migration ${f} changed after it was applied. Add a new migration instead of editing history.`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [f, checksum]);
        await client.query('COMMIT');
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${f} failed: ${(e as Error).message}`);
      }
      applied.push(f);
    }
    return { applied, alreadyApplied: files.length - applied.length };
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)').catch(() => {});
    await client.end();
  }
}

/** The recovery authority registry lives in its own database, outside the operational restore scope. */
export async function migrateControl(controlUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: controlUrl });
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS authority_registry (
      location_id uuid PRIMARY KEY,
      business_id uuid NOT NULL,
      last_issued_epoch integer NOT NULL CHECK (last_issued_epoch >= 1),
      writer_id text NOT NULL,
      -- Highest location sequence the authority acknowledged to clients, recorded outside the operational database.
      acknowledged_sequence bigint NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now()
    )`);
    await client.query(`CREATE TABLE IF NOT EXISTS epoch_issuances (
      id bigserial PRIMARY KEY,
      location_id uuid NOT NULL,
      epoch integer NOT NULL,
      reason text NOT NULL,
      fencing_evidence text,
      issued_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (location_id, epoch)
    )`);
  } finally {
    await client.end();
  }
}
