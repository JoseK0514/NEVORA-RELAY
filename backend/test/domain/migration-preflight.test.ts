// Isolated reproduction of the schema version still on the private QA branches.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { dropDatabase, ensureCluster, ensureDatabase, urls } from '../../../scripts/lib/pg.mjs';
import { REPO_ROOT } from '../../src/config.ts';
import { migrate } from '../../src/db/migrate.ts';
import { makePool } from '../../src/db/pool.ts';
import { verifyMigrations } from '../../src/db/restore-check.ts';

test('reject unknown or missing history before writes, then upgrade 012 exactly once under two runners', async () => {
  ensureCluster();
  const name = `relay_test_${randomBytes(5).toString('hex')}`;
  assert.ok(ensureDatabase(name));
  const url = urls(name).owner;
  const owner = makePool(url, 1);
  try {
    const dir = join(REPO_ROOT, 'backend', 'migrations');
    const files = readdirSync(dir)
      .filter((file) => file.endsWith('.sql'))
      .sort();
    await owner.query('CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const file of files.slice(0, 12)) {
      const sql = readFileSync(join(dir, file), 'utf8');
      await owner.query(sql);
      await owner.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1,$2)', [file, createHash('sha256').update(sql).digest('hex')]);
    }
    await owner.query("INSERT INTO users(identity_subject,email,display_name) VALUES ('sample','demo@example.test','Test cook')");
    const history = async () => (await owner.query('SELECT name, checksum FROM schema_migrations ORDER BY name')).rows;
    const prefix = await history();
    const rejectWithoutChanges = async () => {
      const before = await history();
      await assert.rejects(migrate(url), /migration/i);
      assert.deepEqual(await history(), before);
      assert.equal(
        (await owner.query("SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND table_name='users' AND column_name='recovery_code_hash'"))
          .rows[0].n,
        0,
      );
    };
    await owner.query("INSERT INTO schema_migrations (name, checksum) VALUES ('999_other_release.sql','unknown')");
    await rejectWithoutChanges();
    await owner.query("DELETE FROM schema_migrations WHERE name='999_other_release.sql'");
    await owner.query('DELETE FROM schema_migrations WHERE name=$1', [prefix[6].name]);
    await rejectWithoutChanges();
    await owner.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1,$2)', [prefix[6].name, prefix[6].checksum]);
    await owner.query("UPDATE schema_migrations SET checksum='' WHERE name=$1", [prefix[11].name]);
    await rejectWithoutChanges();
    await owner.query('UPDATE schema_migrations SET checksum=$1 WHERE name=$2', [prefix[11].checksum, prefix[11].name]);
    const results = await Promise.all([migrate(url), migrate(url)]);
    assert.deepEqual(
      results.flatMap((r) => r.applied),
      files.slice(12),
    );
    assert.deepEqual(
      results.map((r) => r.alreadyApplied).sort((a, b) => a - b),
      [12, files.length],
    );
    await verifyMigrations(owner);
    assert.equal((await owner.query('SELECT display_name FROM users')).rows[0].display_name, 'Test cook');
  } finally {
    await owner.end();
    dropDatabase(name);
  }
});
