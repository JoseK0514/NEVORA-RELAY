-- How a line was cut into portions when it first went to the kitchen: by the portion or by weight.
-- Switching the dish later is for new orders, so an order in the kitchen is never cut again.
ALTER TABLE order_lines ADD COLUMN quantity_kind text CHECK (quantity_kind IN ('count', 'weighed'));
UPDATE order_lines l SET quantity_kind = CASE
    WHEN (SELECT count(*) FROM work_units w WHERE w.order_line_id = l.id) > 1 THEN 'count'
    ELSE coalesce((SELECT m.quantity_kind FROM menu_items m WHERE m.id = l.menu_item_id), 'count') END
  WHERE EXISTS (SELECT 1 FROM work_units w WHERE w.order_line_id = l.id);

-- Whether someone looks after the team everywhere a person works. Only then may their invitation
-- replace that person's password and PIN: those open every location the person has.
CREATE FUNCTION auth_manages_everywhere(p_manager uuid, p_membership uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM memberships t JOIN memberships m ON m.business_id = t.business_id WHERE t.id = p_membership AND m.user_id = p_manager AND m.status = 'active'
     AND (m.role = 'owner' OR NOT EXISTS (
       SELECT 1 FROM location_grants g WHERE g.membership_id = t.id AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
         AND NOT EXISTS (SELECT 1 FROM location_grants h WHERE h.membership_id = m.id AND h.location_id = g.location_id AND h.revoked_at IS NULL
           AND (h.expires_at IS NULL OR h.expires_at > now()) AND 'team.manage' = ANY(h.permissions))))) $$;
REVOKE ALL ON FUNCTION auth_manages_everywhere(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_manages_everywhere(uuid, uuid) TO relay_app;
