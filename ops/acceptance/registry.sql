-- After migration, as the independent administrator of the NEW synthetic registry.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'relay_test_acceptance_ctl'
    OR current_user NOT IN ('relay_registry_owner', 'relay_admin')
    OR EXISTS (
      SELECT FROM pg_roles r WHERE r.rolname = 'relay_registry'
        AND (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication
          OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid))
    )
  THEN
    RAISE EXCEPTION 'Select the isolated trial registry';
  END IF;
END;
$$;
ALTER DATABASE relay_test_acceptance_ctl OWNER TO CURRENT_USER;
ALTER TABLE public.authority_registry OWNER TO CURRENT_USER;
ALTER TABLE public.epoch_issuances OWNER TO CURRENT_USER;
REVOKE ALL ON DATABASE relay_test_acceptance_ctl FROM PUBLIC, relay_registry;
GRANT CONNECT ON DATABASE relay_test_acceptance_ctl TO relay_registry;
REVOKE ALL ON SCHEMA public FROM PUBLIC, relay_registry;
GRANT USAGE ON SCHEMA public TO relay_registry;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, relay_registry;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, relay_registry;
GRANT SELECT, INSERT (location_id, business_id, last_issued_epoch, writer_id, acknowledged_sequence),
  UPDATE (acknowledged_sequence, last_issued_epoch, updated_at)
  ON public.authority_registry TO relay_registry;

-- PostgreSQL checks the actual operation after INSERT ... ON CONFLICT.
-- Changing an epoch requires the independent recovery administrator.
CREATE OR REPLACE FUNCTION public.trial_acknowledgement_only() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF current_user = 'relay_registry' THEN
    IF NEW.writer_id <> 'central' OR NEW.acknowledged_sequence < 0
       OR (TG_OP = 'INSERT' AND NEW.last_issued_epoch <> 1)
       OR (TG_OP = 'UPDATE' AND
          (NEW.last_issued_epoch <> OLD.last_issued_epoch
           OR NEW.acknowledged_sequence < OLD.acknowledged_sequence)) THEN
      RAISE EXCEPTION 'Trial acknowledgement is outside the issued epoch or sequence' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER trial_acknowledgement_only AFTER INSERT OR UPDATE ON public.authority_registry
  FOR EACH ROW EXECUTE FUNCTION public.trial_acknowledgement_only();
DO $$
BEGIN
  IF has_schema_privilege('relay_registry','public','CREATE')
    OR has_table_privilege('relay_registry','public.epoch_issuances','INSERT,UPDATE,DELETE,TRUNCATE')
    OR has_table_privilege('relay_registry','public.authority_registry','DELETE,TRUNCATE,TRIGGER')
    OR has_column_privilege('relay_registry','public.authority_registry','writer_id','UPDATE')
    OR NOT has_column_privilege('relay_registry','public.authority_registry','acknowledged_sequence','UPDATE')
  THEN
    RAISE EXCEPTION 'Review trial recovery grants';
  END IF;
END;
$$;
COMMIT;
