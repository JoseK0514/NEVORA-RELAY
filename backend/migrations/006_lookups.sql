-- Additional narrow lookups used before a tenant context exists.

CREATE FUNCTION auth_location(p_location uuid)
RETURNS TABLE (business_id uuid, location_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT l.business_id, l.id, l.status FROM locations l JOIN businesses b ON b.id = l.business_id
   WHERE l.id = p_location AND b.status = 'active' $$;

REVOKE ALL ON FUNCTION auth_location(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_location(uuid) TO relay_app;

CREATE INDEX location_events_order ON location_events (location_id, order_id) WHERE order_id IS NOT NULL;

-- Locations the worker maintains (event retention). Identifiers only; no tenant content.
CREATE FUNCTION integration_active_locations()
RETURNS TABLE (business_id uuid, location_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT l.business_id, l.id FROM locations l JOIN businesses b ON b.id = l.business_id
   WHERE l.status = 'active' AND b.status = 'active' $$;

-- Event retention. The runtime role cannot delete history directly; this narrow function removes
-- only replay rows below the given floor for the caller's own tenant scope and records the new
-- floor, so an older cursor is told to reload a snapshot instead of silently missing events.
CREATE FUNCTION relay_prune_events(p_location uuid, p_floor bigint)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$
DECLARE
  n bigint;
BEGIN
  IF p_location IS DISTINCT FROM relay_location() THEN
    RAISE EXCEPTION 'location scope mismatch' USING ERRCODE = '42501';
  END IF;
  DELETE FROM location_events e WHERE e.location_id = p_location AND e.business_id = relay_business() AND e.sequence <= p_floor;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE location_runtime SET min_retained_sequence = greatest(min_retained_sequence, p_floor)
   WHERE location_id = p_location AND business_id = relay_business();
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION integration_active_locations(), relay_prune_events(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION integration_active_locations(), relay_prune_events(uuid, bigint) TO relay_app;
