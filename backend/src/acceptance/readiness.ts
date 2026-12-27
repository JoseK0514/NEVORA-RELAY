import type { Registry } from '../app/recovery.ts';
import { migrationFiles } from '../db/migration-history.ts';
import type { Pool } from '../db/pool.ts';
import { verifyMigrations } from '../db/restore-check.ts';

// Match migration 005. Jobs are a global worker queue. Restaurant rows must be
// filtered for this actual connection, even if its URL names the expected role.
async function verifyIsolation(pool: Pool) {
  const { rows } = await pool.query(`
    SELECT current_user = 'relay_app' AND session_user = current_user
      AND NOT has_schema_privilege('public', 'CREATE')
      AND NOT EXISTS (
        SELECT 1 FROM pg_roles r
        WHERE (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolname IN ('relay_owner','relay_sim'))
          AND pg_has_role(r.oid, 'MEMBER')
      )
      AND row_security_active('public.businesses'::regclass)
      AND row_security_active('public.commercial_orders'::regclass)
      AND row_security_active('public.stock_movements'::regclass)
      AND NOT EXISTS (
        SELECT 1 FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p') AND c.relname <> 'jobs'
          AND (c.relname = 'businesses' OR EXISTS (
            SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'business_id' AND NOT a.attisdropped
          ))
          AND (NOT row_security_active(c.oid) OR NOT EXISTS (
            SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_scope'
          ))
      ) AS isolated`);
  if (rows[0]?.isolated !== true) throw new Error('The trial database does not meet restaurant isolation requirements.');
}

// Pin the release files at startup. Each check reads the current databases without touching tenant data.
export function acceptanceProbe(pool: Pool, registry: Pick<Registry, 'read'>) {
  const files = migrationFiles();
  return async () => {
    const count = await verifyMigrations(pool, files);
    await verifyIsolation(pool);
    await registry.read('00000000-0000-0000-0000-000000000000');
    return count;
  };
}
