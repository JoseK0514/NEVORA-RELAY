-- After the final migration, as the owner of the NEW, synthetic database only.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'relay_test_acceptance' OR current_user <> 'relay_owner'
    OR (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = current_database()) <> current_user
    OR (SELECT count(*) FROM public.schema_migrations) <> 17
    OR EXISTS (SELECT FROM public.businesses WHERE NOT synthetic)
  THEN
    RAISE EXCEPTION 'Select the dedicated synthetic operations database after migration';
  END IF;
END;
$$;

REVOKE ALL ON DATABASE relay_test_acceptance FROM PUBLIC, relay_app, relay_sim;
GRANT CONNECT ON DATABASE relay_test_acceptance TO relay_app, relay_sim;
REVOKE ALL ON SCHEMA public FROM PUBLIC, relay_sim;
REVOKE CREATE ON SCHEMA public FROM relay_app;
GRANT USAGE ON SCHEMA public TO relay_app;
-- Migration 005 grants broad access to pre-existing tables. The service only reads the ledger.
REVOKE ALL ON TABLE public.schema_migrations FROM PUBLIC, relay_app, relay_sim;
GRANT SELECT ON TABLE public.schema_migrations TO relay_app;

DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_roles r WHERE r.rolname IN ('relay_app', 'relay_sim')
      AND (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication
        OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid))
  ) OR has_schema_privilege('relay_app','simpos','USAGE')
    OR NOT has_schema_privilege('relay_sim','simpos','CREATE')
    OR has_schema_privilege('relay_sim','public','USAGE')
    OR has_schema_privilege('relay_app','public','CREATE')
    OR has_table_privilege('relay_app','public.schema_migrations','INSERT,UPDATE,DELETE,TRUNCATE')
  THEN
    RAISE EXCEPTION 'Review trial runtime grants and memberships';
  END IF;
END;
$$;
COMMIT;
