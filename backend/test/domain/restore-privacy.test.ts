import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { canDump, copyDatabase, dropDatabase, dumpDatabase, ensureCluster, ensureDatabase, restoreDatabase, urls } from '../../../scripts/lib/pg.mjs';
import { REPO_ROOT } from '../../src/config.ts';
import { migrate } from '../../src/db/migrate.ts';
import { makePool } from '../../src/db/pool.ts';
import { verifyDeletions, verifyMigrations } from '../../src/db/restore-check.ts';

test('upgrade a copy from 013, roll back, and reject a backup older than an account deletion', async (t) => {
  ensureCluster();
  const root = `relay_test_${randomBytes(5).toString('hex')}`;
  const before = `${root}_013`;
  const stale = `${root}_stale`;
  const restored = `${root}_copy`;
  const pools = [before, root, stale, restored].map((name) => makePool(urls(name).owner, 1));
  const [old, current, prior, copy] = pools;
  const backup = (target: string) => {
    if (canDump()) restoreDatabase(target, dumpDatabase(root));
    else copyDatabase(root, target);
  };
  t.diagnostic(canDump() ? 'pg_dump and pg_restore' : 'PostgreSQL template copy');
  try {
    assert.ok(ensureDatabase(before));
    const dir = join(REPO_ROOT, 'backend', 'migrations');
    const names = readdirSync(dir)
      .filter((file) => file.endsWith('.sql'))
      .sort();
    await old.query('CREATE TABLE schema_migrations (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const name of names.slice(0, 13)) {
      const sql = readFileSync(join(dir, name), 'utf8');
      await old.query(sql);
      await old.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1,$2)', [name, createHash('sha256').update(sql).digest('hex')]);
    }
    await old.query("INSERT INTO users(identity_subject,email,display_name) VALUES ('sample','example@example.test','Sample user')");
    await old.end();
    copyDatabase(before, root);
    await assert.rejects(verifyMigrations(current), /migration/);
    assert.deepEqual((await migrate(urls(root).owner)).applied, names.slice(13));
    await verifyMigrations(current);
    assert.deepEqual((await migrate(urls(root).owner)).applied, []);
    // Roll back by pointing a reader at the untouched pre-write copy.
    const fallback = makePool(urls(before).app, 1);
    try {
      assert.equal((await fallback.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n, 13);
      assert.equal((await fallback.query('SELECT display_name FROM users')).rows[0].display_name, 'Sample user');
    } finally {
      await fallback.end();
    }
    await current.end();
    backup(stale);
    const writer = makePool(urls(root).owner, 1);
    try {
      await writer.query('SELECT auth_end_person(id) FROM users');
      await assert.rejects(verifyDeletions(writer, prior), /deletion/);
    } finally {
      await writer.end();
    }
    backup(restored);
    const source = makePool(urls(root).owner, 1);
    try {
      assert.equal(await verifyDeletions(source, copy), 1);
      assert.equal((await copy.query('SELECT display_name FROM users')).rows[0].display_name, 'Deleted account');
      await copy.query("UPDATE schema_migrations SET checksum = 'changed' WHERE name LIKE '014%'");
      await assert.rejects(verifyMigrations(copy), /migration/);
    } finally {
      await source.end();
    }
  } finally {
    await Promise.all(pools.filter((p) => !p.ended).map((p) => p.end()));
    for (const name of [stale, restored, root, before]) dropDatabase(name);
  }
});
