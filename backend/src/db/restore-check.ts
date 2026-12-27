// Read-only checks. Keep both databases fenced throughout restore and validation.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from '../config.ts';
import type { Pool } from './pool.ts';

export async function verifyMigrations(db: Pool) {
  const dir = join(REPO_ROOT, 'backend', 'migrations');
  const names = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const { rows } = await db.query('SELECT name, checksum FROM schema_migrations ORDER BY name');
  if (
    names.length !== rows.length ||
    names.some(
      (name, i) =>
        rows[i].name !== name ||
        rows[i].checksum !==
          createHash('sha256')
            .update(readFileSync(join(dir, name)))
            .digest('hex'),
    )
  ) {
    throw new Error('Database does not match the reviewed migration set.');
  }
}

// Never print names, addresses or identifiers. Require a current authoritative source.
// Replay the complete transaction history (including closures and transfers), not just a status bit.
export async function verifyDeletions(source: Pool, restored: Pool): Promise<number> {
  await verifyMigrations(source);
  await verifyMigrations(restored);
  const { rows } = await source.query("SELECT id FROM users WHERE status = 'deleted'");
  const ids = rows.map((row) => row.id);
  const valid = await restored.query(
    `SELECT count(*)::int AS n FROM users u
       WHERE id = ANY($1::uuid[]) AND status = 'deleted' AND deleted_at IS NOT NULL
         AND display_name = 'Deleted account' AND email LIKE 'deleted-%@deleted.invalid' AND identity_subject = email
         AND password_hash IS NULL AND recovery_code_hash IS NULL AND email_confirmed_at IS NULL AND former_emails = '{}'
         AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.user_id=u.id AND s.revoked_at IS NULL)
         AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id=u.id AND (m.status <> 'revoked' OR m.pin_hash IS NOT NULL))
         AND NOT EXISTS (SELECT 1 FROM audit_events a WHERE a.actor_user_id=u.id AND a.actor_label IS DISTINCT FROM 'Deleted account')
         AND NOT EXISTS (SELECT 1 FROM audit_events a JOIN memberships m ON m.id::text=a.object_id
           WHERE m.user_id=u.id AND a.object_type='membership' AND a.detail ? 'member' AND a.detail->>'member' IS DISTINCT FROM 'Deleted account')`,
    [ids],
  );
  if (valid.rows[0].n !== ids.length) throw new Error('Unverified account deletion. Keep the restored database offline and recover the missing transactions.');
  return ids.length;
}
