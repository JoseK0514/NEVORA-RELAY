-- A PIN opens the shared devices of every location somebody works at. So whoever sets one for somebody
-- else must look after them at all of those: here, with any of the permissions given. The owner does.
CREATE FUNCTION auth_looks_after_everywhere(p_manager uuid, p_membership uuid, p_permissions text[])
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT EXISTS (SELECT 1 FROM memberships t JOIN memberships m ON m.business_id = t.business_id WHERE t.id = p_membership AND m.user_id = p_manager AND m.status = 'active'
     AND (m.role = 'owner' OR NOT EXISTS (
       SELECT 1 FROM location_grants g WHERE g.membership_id = t.id AND g.revoked_at IS NULL AND (g.expires_at IS NULL OR g.expires_at > now())
         AND NOT EXISTS (SELECT 1 FROM location_grants h WHERE h.membership_id = m.id AND h.location_id = g.location_id AND h.revoked_at IS NULL
           AND (h.expires_at IS NULL OR h.expires_at > now()) AND h.permissions && p_permissions)))) $$;
REVOKE ALL ON FUNCTION auth_looks_after_everywhere(uuid, uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_looks_after_everywhere(uuid, uuid, text[]) TO relay_app;

-- A new password also ends the codes that could still replace it, whichever restaurant made them.
CREATE FUNCTION auth_end_password_resets(p_user uuid)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = public AS
$$ UPDATE password_resets SET revoked_at = now() WHERE user_id = p_user AND redeemed_at IS NULL AND revoked_at IS NULL $$;
REVOKE ALL ON FUNCTION auth_end_password_resets(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_end_password_resets(uuid) TO relay_app;
