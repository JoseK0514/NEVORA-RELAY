-- As in 015, and the codes the person made are held too, before the person: using a code takes it in that order.
-- Pairing a device while its maker deleted their account could otherwise end in a deadlock.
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

-- Restaurants closed before 015 still had the key to their POS. A demo restaurant has none of its own.
DELETE FROM provider_secrets s USING businesses b WHERE b.id = s.business_id AND b.status = 'suspended' AND b.demo_for IS NULL;
