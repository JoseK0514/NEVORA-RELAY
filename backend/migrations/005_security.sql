-- Default-deny row policies for the non-owner runtime role, narrow cross-tenant lookups and wakeups.

DO $$
DECLARE
  t record;
  has_location boolean;
  predicate text;
BEGIN
  FOR t IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'business_id' AND tb.table_type = 'BASE TABLE'
      AND c.table_name NOT IN ('jobs')
  LOOP
    SELECT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = t.table_name AND column_name = 'location_id'
    ) INTO has_location;
    predicate := 'business_id = relay_business()';
    IF has_location THEN
      predicate := predicate || ' AND (relay_location() IS NULL OR location_id IS NULL OR location_id = relay_location())';
    END IF;
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t.table_name);
    EXECUTE format('CREATE POLICY tenant_scope ON %I USING (%s) WITH CHECK (%s)', t.table_name, predicate, predicate);
  END LOOP;
END $$;

ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON businesses USING (id = relay_business()) WITH CHECK (id = relay_business());

-- Runtime privileges: no ownership, no DDL, no DELETE on operational history.
GRANT USAGE ON SCHEMA public TO relay_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO relay_app;
GRANT DELETE ON auth_throttle TO relay_app;
REVOKE UPDATE ON stock_movements, audit_events, location_events, order_revisions, recipe_versions,
  recipe_components, recipe_modifier_rules, handoffs, command_receipts, order_change_decisions,
  inventory_dispositions, recovery_decisions FROM relay_app;
REVOKE INSERT, UPDATE ON order_change_decisions FROM relay_app;
GRANT INSERT ON order_change_decisions TO relay_app;
GRANT UPDATE (status) ON order_change_decisions TO relay_app;

-- Narrow cross-tenant lookups needed before a tenant context exists.
CREATE FUNCTION auth_memberships(p_user uuid)
RETURNS TABLE (membership_id uuid, business_id uuid, business_name text, synthetic boolean, role text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT m.id, m.business_id, b.display_name, b.synthetic, m.role, m.status
   FROM memberships m JOIN businesses b ON b.id = m.business_id
   WHERE m.user_id = p_user AND b.status = 'active' $$;

CREATE FUNCTION auth_device(p_credential_hash text, p_device_id uuid)
RETURNS TABLE (id uuid, business_id uuid, location_id uuid, label text, mode text, station_ids uuid[], status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT d.id, d.business_id, d.location_id, d.label, d.mode, d.station_ids, d.status
   FROM devices d
   WHERE (p_credential_hash IS NOT NULL AND d.credential_hash = p_credential_hash)
      OR (p_credential_hash IS NULL AND d.id = p_device_id) $$;

CREATE FUNCTION auth_invitation(p_code_hash text)
RETURNS TABLE (id uuid, business_id uuid, location_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT i.id, i.business_id, i.location_id FROM invitations i WHERE i.code_hash = p_code_hash $$;

CREATE FUNCTION auth_enrollment(p_code_hash text)
RETURNS TABLE (id uuid, business_id uuid, location_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT e.id, e.business_id, e.location_id FROM device_enrollments e WHERE e.code_hash = p_code_hash $$;

CREATE FUNCTION integration_endpoint(p_endpoint text)
RETURNS TABLE (connection_id uuid, business_id uuid, location_id uuid, provider text, status text, secret_ref text, external_merchant_id text, external_location_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT c.id, c.business_id, c.location_id, c.provider, c.status, c.secret_ref, c.external_merchant_id, c.external_location_id
   FROM pos_connections c WHERE c.endpoint_id = p_endpoint $$;

CREATE FUNCTION integration_active_connections()
RETURNS TABLE (connection_id uuid, business_id uuid, location_id uuid, provider text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT c.id, c.business_id, c.location_id, c.provider FROM pos_connections c
   WHERE c.status IN ('mapped', 'verified', 'degraded') $$;

REVOKE ALL ON FUNCTION auth_memberships(uuid), auth_device(text, uuid), auth_invitation(text),
  auth_enrollment(text), integration_endpoint(text), integration_active_connections() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_memberships(uuid), auth_device(text, uuid), auth_invitation(text),
  auth_enrollment(text), integration_endpoint(text), integration_active_connections() TO relay_app;

-- Wakeups only; the durable tables stay authoritative.
CREATE FUNCTION relay_notify_event() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN PERFORM pg_notify('relay_events', NEW.location_id::text); RETURN NULL; END $$;
CREATE TRIGGER location_events_notify AFTER INSERT ON location_events FOR EACH ROW EXECUTE FUNCTION relay_notify_event();

CREATE FUNCTION relay_notify_job() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN PERFORM pg_notify('relay_jobs', ''); RETURN NULL; END $$;
CREATE TRIGGER jobs_notify AFTER INSERT ON jobs FOR EACH STATEMENT EXECUTE FUNCTION relay_notify_job();

-- The synthetic POS owns its own state in a schema the RELAY runtime role cannot read.
-- The simulated provider keeps its own state in the simpos schema, created with the database
-- (scripts/lib/pg.mjs) and owned by relay_sim. The RELAY runtime role has no access to it.

