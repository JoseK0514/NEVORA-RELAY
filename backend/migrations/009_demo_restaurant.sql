-- The demo restaurant: a separate business with sample orders, for showing Relay and for training
-- staff. It belongs to one person, holds only its own stock and history, and can never be joined to
-- a real POS; a real restaurant can never receive sample orders. The database enforces both.
ALTER TABLE businesses ADD COLUMN demo_for uuid REFERENCES users (id);
CREATE UNIQUE INDEX businesses_one_active_demo ON businesses (demo_for) WHERE demo_for IS NOT NULL AND status = 'active';

CREATE FUNCTION relay_demo_feed_guard() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN
  IF (NEW.provider = 'sample') <> (SELECT b.demo_for IS NOT NULL FROM businesses b WHERE b.id = NEW.business_id) THEN
    RAISE EXCEPTION 'sample orders belong only to a demo restaurant, and a demo restaurant takes only sample orders' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pos_connections_demo_feed BEFORE INSERT OR UPDATE OF provider, business_id ON pos_connections
  FOR EACH ROW EXECUTE FUNCTION relay_demo_feed_guard();

-- Finding a person's own demo restaurant happens before any business is in scope.
CREATE FUNCTION auth_demo_restaurant(p_user uuid)
RETURNS TABLE (business_id uuid, location_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT b.id, l.id FROM businesses b JOIN locations l ON l.business_id = b.id
   WHERE b.demo_for = p_user AND b.status = 'active' AND l.status = 'active' ORDER BY l.created_at LIMIT 1 $$;
REVOKE ALL ON FUNCTION auth_demo_restaurant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_demo_restaurant(uuid) TO relay_app;
