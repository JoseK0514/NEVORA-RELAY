-- A hand off tapped by mistake can be taken back for a short time. The record stays, marked as
-- undone, and the order can then be handed off again: one standing hand off per run.
ALTER TABLE handoffs ADD COLUMN undone_at timestamptz, ADD COLUMN undone_by uuid;
-- A manager closed a ticket nobody tapped. Nobody knows when that food left, so it never counts
-- towards ticket times.
ALTER TABLE handoffs ADD COLUMN closed_by_manager boolean NOT NULL DEFAULT false;
ALTER TABLE handoffs DROP CONSTRAINT handoffs_run_id_key;
CREATE UNIQUE INDEX handoffs_one_standing ON handoffs (run_id) WHERE undone_at IS NULL;
GRANT UPDATE (undone_at, undone_by) ON handoffs TO relay_app;

-- What everything else reads: hand offs that stand.
CREATE VIEW standing_handoffs WITH (security_invoker = true) AS SELECT * FROM handoffs WHERE undone_at IS NULL;
GRANT SELECT ON standing_handoffs TO relay_app;

-- What a manager said when closing an untapped ticket.
ALTER TABLE fulfillment_runs ADD COLUMN closed_outcome text CHECK (closed_outcome IN ('cooked', 'not_cooked')),
  ADD COLUMN closed_by uuid;

-- One problem per dish without a recipe, instead of one per order line. The newest problem of each
-- dish stays open under the dish's own key; the others are closed as part of it.
WITH open_coverage AS (
  SELECT e.id, l.menu_item_id, row_number() OVER (PARTITION BY e.location_id, l.menu_item_id ORDER BY (e.type = 'MISSING_RECIPE') DESC, e.created_at DESC, e.id) AS n
  FROM operational_exceptions e JOIN order_lines l ON l.id::text = e.source_id AND l.location_id = e.location_id
  WHERE e.status = 'open' AND e.type IN ('MISSING_RECIPE', 'UNMAPPED_MODIFIER') AND l.menu_item_id IS NOT NULL
)
UPDATE operational_exceptions e SET
  dedupe_key = CASE WHEN o.n = 1 THEN 'coverage-item:' || o.menu_item_id ELSE e.dedupe_key END,
  source_type = CASE WHEN o.n = 1 THEN 'menu_item' ELSE e.source_type END,
  source_id = CASE WHEN o.n = 1 THEN o.menu_item_id::text ELSE e.source_id END,
  status = CASE WHEN o.n = 1 THEN 'open' ELSE 'resolved' END,
  resolution = CASE WHEN o.n = 1 THEN NULL ELSE 'fixed' END,
  resolution_note = CASE WHEN o.n = 1 THEN NULL ELSE 'Now listed once for the dish.' END,
  resolved_at = CASE WHEN o.n = 1 THEN NULL ELSE now() END
FROM open_coverage o WHERE o.id = e.id;

-- Managers may set a new PIN for kitchen staff and remove someone who left. Existing managers get
-- it too; an owner can take it away again under Team.
UPDATE location_grants g SET permissions = array_append(g.permissions, 'team.kitchen')
FROM memberships m WHERE m.id = g.membership_id AND m.role = 'manager' AND g.revoked_at IS NULL AND NOT ('team.kitchen' = ANY (g.permissions));
UPDATE invitations SET permissions = array_append(permissions, 'team.kitchen')
WHERE role = 'manager' AND redeemed_at IS NULL AND revoked_at IS NULL AND NOT ('team.kitchen' = ANY (permissions));

-- A way back in for someone who signs in with a password and forgot it: the owner makes a code and
-- gives it to them in person. Shown once, stored only as a hash, used once.
CREATE TABLE password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users (id),
  code_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  revoked_at timestamptz,
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id),
  FOREIGN KEY (business_id, membership_id) REFERENCES memberships (business_id, id)
);
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON password_resets
  USING (business_id = relay_business() AND (relay_location() IS NULL OR location_id = relay_location()))
  WITH CHECK (business_id = relay_business() AND (relay_location() IS NULL OR location_id = relay_location()));
GRANT SELECT, INSERT, UPDATE ON password_resets TO relay_app;

CREATE FUNCTION auth_password_reset(p_code_hash text)
RETURNS TABLE (id uuid, business_id uuid, location_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT r.id, r.business_id, r.location_id FROM password_resets r WHERE r.code_hash = p_code_hash $$;

-- Where else an account is in use. A restaurant may only help with the password of an account that
-- is its own staff's and nobody else's; a person's own demo restaurant does not count.
CREATE FUNCTION auth_account_elsewhere(p_user uuid, p_business uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM memberships m JOIN businesses b ON b.id = m.business_id
     WHERE m.user_id = p_user AND m.status = 'active' AND m.business_id <> p_business AND b.demo_for IS DISTINCT FROM p_user) $$;

-- A restaurant can have several locations. Someone who is removed from one keeps the others.
CREATE FUNCTION auth_works_elsewhere(p_membership uuid, p_location uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM location_grants g JOIN locations l ON l.id = g.location_id
     WHERE g.membership_id = p_membership AND g.location_id <> p_location AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now()) AND l.status = 'active') $$;

-- Whether a person has anything at a location at this moment.
CREATE FUNCTION auth_has_location(p_membership uuid, p_location uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM memberships m WHERE m.id = p_membership AND m.status = 'active' AND (m.role = 'owner'
     OR EXISTS (SELECT 1 FROM location_grants g WHERE g.membership_id = m.id AND g.location_id = p_location AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())))) $$;

REVOKE ALL ON FUNCTION auth_password_reset(text), auth_account_elsewhere(uuid, uuid), auth_works_elsewhere(uuid, uuid), auth_has_location(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_password_reset(text), auth_account_elsewhere(uuid, uuid), auth_works_elsewhere(uuid, uuid), auth_has_location(uuid, uuid) TO relay_app;
