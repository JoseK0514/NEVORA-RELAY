-- José's decision of 26 December 2026: the change record of a restaurant does not keep the name of somebody
-- who deleted their account. What was done, when, on which device, and the id that ties one person's changes
-- together all stay. The app's own role still cannot change this table: only the end of an account does.

CREATE INDEX audit_events_actor ON audit_events (actor_user_id) WHERE actor_user_id IS NOT NULL;
CREATE INDEX audit_events_member ON audit_events (object_id) WHERE object_type = 'membership';

-- Not for the app to call: ending an account does.
CREATE FUNCTION auth_forget_name(p_user uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS
$$ BEGIN
  UPDATE audit_events SET actor_label = 'Deleted account' WHERE actor_user_id = p_user AND actor_label IS DISTINCT FROM 'Deleted account';
  -- What others changed about this person's access has the name too.
  UPDATE audit_events SET detail = jsonb_set(detail, '{member}', '"Deleted account"')
    WHERE object_type = 'membership' AND object_id IN (SELECT m.id::text FROM memberships m WHERE m.user_id = p_user) AND detail ? 'member';
END $$;
REVOKE ALL ON FUNCTION auth_forget_name(uuid) FROM PUBLIC;

-- As in 015, and the name goes from the change record.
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
  PERFORM auth_forget_name(p_user);
  UPDATE users SET status = 'deleted', deleted_at = now(), email = empty_address, identity_subject = empty_address, display_name = 'Deleted account', password_hash = NULL,
    email_confirmed_at = NULL, former_emails = '{}', recovery_code_hash = NULL, recovery_code_created_at = NULL, recovery_code_saved_at = NULL WHERE id = p_user;
END $$;

-- Something the person did at the same moment may be saved after the account ended. It waits for the
-- end of the account here, or the end of the account waits for it, so it never brings the name back.
CREATE FUNCTION audit_events_name()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS
$$ DECLARE
  how text;
BEGIN
  SELECT u.status INTO how FROM users u WHERE u.id = NEW.actor_user_id FOR KEY SHARE;
  IF how = 'deleted' THEN NEW.actor_label := 'Deleted account'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION audit_events_name() FROM PUBLIC;
CREATE TRIGGER audit_events_name BEFORE INSERT ON audit_events FOR EACH ROW WHEN (NEW.actor_user_id IS NOT NULL) EXECUTE FUNCTION audit_events_name();

-- Accounts that ended before this.
SELECT auth_forget_name(u.id) FROM users u WHERE u.status = 'deleted';
