-- Whoever leaves must not get back in through something they made before: an invitation to an address of
-- their own, a code that pairs a device, or a password code for somebody else.

-- `p_location` limits it to one location, for somebody who still works at another one of the restaurant.
CREATE FUNCTION auth_end_openings(p_user uuid, p_business uuid, p_location uuid)
RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS
$$ DECLARE
  n integer;
BEGIN
  UPDATE invitations SET revoked_at = now() WHERE created_by = p_user AND redeemed_at IS NULL AND revoked_at IS NULL
    AND (p_business IS NULL OR business_id = p_business) AND (p_location IS NULL OR location_id = p_location);
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE device_enrollments SET expires_at = least(expires_at, now()) WHERE created_by = p_user AND redeemed_at IS NULL
    AND (p_business IS NULL OR business_id = p_business) AND (p_location IS NULL OR location_id = p_location);
  UPDATE password_resets SET revoked_at = now() WHERE created_by = p_user AND redeemed_at IS NULL AND revoked_at IS NULL
    AND (p_business IS NULL OR business_id = p_business) AND (p_location IS NULL OR location_id = p_location);
  RETURN n;
END $$;

-- As in 014, and what the person made is held first, in the order in which using it takes it.
CREATE OR REPLACE FUNCTION auth_hold_person(p_user uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS
$$ BEGIN
  PERFORM 1 FROM invitations i WHERE i.id IN (SELECT auth_invitations_of(p_user)) OR (i.created_by = p_user AND i.redeemed_at IS NULL AND i.revoked_at IS NULL)
    ORDER BY i.id FOR UPDATE;
  PERFORM 1 FROM device_enrollments e WHERE e.created_by = p_user AND e.redeemed_at IS NULL ORDER BY e.id FOR UPDATE;
  PERFORM 1 FROM password_resets r WHERE r.created_by = p_user AND r.redeemed_at IS NULL AND r.revoked_at IS NULL ORDER BY r.id FOR UPDATE;
  PERFORM 1 FROM memberships m WHERE m.user_id = p_user ORDER BY m.id FOR UPDATE;
  PERFORM 1 FROM users u WHERE u.id = p_user FOR UPDATE;
END $$;

-- As in 014, and what the person opened for others ends with them.
CREATE OR REPLACE FUNCTION auth_end_person(p_user uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS
$$ DECLARE
  was text;
  empty_address text := 'deleted-' || gen_random_uuid()::text || '@deleted.invalid';
BEGIN
  SELECT u.email INTO STRICT was FROM users u WHERE u.id = p_user AND u.status = 'active';
  PERFORM auth_end_openings(p_user, NULL, NULL);
  UPDATE invitations SET revoked_at = coalesce(revoked_at, CASE WHEN redeemed_at IS NULL THEN now() END), email = empty_address, display_name = 'Deleted account'
    WHERE id IN (SELECT auth_invitations_of(p_user));
  UPDATE location_grants SET revoked_at = now() WHERE revoked_at IS NULL AND membership_id IN (SELECT m.id FROM memberships m WHERE m.user_id = p_user);
  UPDATE memberships SET status = 'revoked', revoked_at = coalesce(revoked_at, now()), pin_hash = NULL, version = version + 1 WHERE user_id = p_user;
  UPDATE password_resets SET revoked_at = now() WHERE user_id = p_user AND redeemed_at IS NULL AND revoked_at IS NULL;
  DELETE FROM account_codes WHERE user_id = p_user OR email = was;
  DELETE FROM auth_throttle WHERE right(key, length(was) + 1) = ':' || was;
  UPDATE sessions SET revoked_at = coalesce(revoked_at, now()), revoked_reason = 'account_deleted', device_label = NULL WHERE user_id = p_user;
  UPDATE users SET status = 'deleted', deleted_at = now(), email = empty_address, identity_subject = empty_address, display_name = 'Deleted account', password_hash = NULL,
    email_confirmed_at = NULL, former_emails = '{}', recovery_code_hash = NULL, recovery_code_created_at = NULL, recovery_code_saved_at = NULL WHERE id = p_user;
END $$;

REVOKE ALL ON FUNCTION auth_end_openings(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_end_openings(uuid, uuid, uuid) TO relay_app;

-- A closed restaurant has no more use for the key to its POS.
GRANT DELETE ON provider_secrets TO relay_app;
DELETE FROM provider_secrets s USING businesses b WHERE b.id = s.business_id AND b.status = 'suspended' AND b.demo_for IS NULL;
