// Read-only SQL, executed only with the three trial runtime identities.
// The normal readiness check independently verifies migration hashes and tenant policies.
import { acceptanceConfig } from '../../backend/src/acceptance/config.ts';
import { makePool } from '../../backend/src/db/pool.ts';

const privileges = {
  relay_app: `
    has_table_privilege('public.schema_migrations', 'SELECT')
    AND NOT has_table_privilege('public.schema_migrations', 'INSERT,UPDATE,DELETE,TRUNCATE')
    AND NOT has_schema_privilege('simpos', 'USAGE,CREATE')`,
  relay_sim: `
    has_schema_privilege('simpos', 'USAGE') AND has_schema_privilege('simpos', 'CREATE')
    AND NOT has_schema_privilege('public', 'USAGE')`,
  relay_registry: `
    has_table_privilege('public.authority_registry', 'SELECT')
    AND has_column_privilege('public.authority_registry', 'acknowledged_sequence', 'UPDATE')
    AND NOT has_column_privilege('public.authority_registry', 'writer_id', 'UPDATE')
    AND NOT has_table_privilege('public.authority_registry', 'DELETE,TRUNCATE,TRIGGER')
    AND NOT has_table_privilege('public.epoch_issuances', 'INSERT,UPDATE,DELETE,TRUNCATE')
    AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid = 'public.authority_registry'::regclass
      AND tgname = 'trial_acknowledgement_only' AND tgenabled IN ('O','A'))`,
};

export async function checkGrants(env) {
  const { app, sim, control } = acceptanceConfig(env).database;
  for (const [role, url] of Object.entries({ relay_app: app, relay_sim: sim, relay_registry: control })) {
    const pool = makePool(url, 1);
    try {
      const { rows } = await pool.query(`
        SELECT current_user = $1 AND session_user = current_user AND current_database() = $2
          AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication)
          AND NOT EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid)
          AND NOT has_database_privilege(current_database(), 'CREATE,TEMP')
          AND NOT has_schema_privilege('public','CREATE')
          AND NOT EXISTS (SELECT FROM pg_database d WHERE d.datname <> current_database()
            AND starts_with(d.datname, 'relay_') AND d.datallowconn AND has_database_privilege(d.oid, 'CONNECT'))
          AND (${privileges[role]}) AS restricted
        FROM pg_roles r WHERE r.rolname = current_user`, [role, new URL(url).pathname.slice(1)]);
      if (rows[0]?.restricted !== true) throw new Error('Unexpected trial database permissions.');
    } finally {
      await pool.end();
    }
  }
}
