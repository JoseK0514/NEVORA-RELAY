-- Accounts: confirmed addresses, codes by email, remembered devices, and an end to an account.

-- An address that was typed proves nothing. It counts for signing in or for a new password only once a
-- code sent to it has come back. Accounts from before stay as they are: nobody is locked out.
ALTER TABLE users
  ADD COLUMN email_confirmed_at timestamptz,
  ADD COLUMN deleted_at timestamptz,
  DROP CONSTRAINT users_status_check,
  ADD CONSTRAINT users_status_check CHECK (status IN ('active', 'disabled', 'deleted')),
  ADD CONSTRAINT users_deleted_is_empty CHECK (
    (status = 'deleted') = (deleted_at IS NOT NULL)
    AND (status <> 'deleted' OR (password_hash IS NULL AND recovery_code_hash IS NULL AND email_confirmed_at IS NULL)));

-- A remembered device is one sign-in that lasts longer, which its owner can see and end.
ALTER TABLE sessions
  ADD COLUMN device_label text CHECK (length(device_label) BETWEEN 1 AND 60),
  ADD COLUMN trusted boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT sessions_trust_is_personal CHECK (NOT trusted OR (kind = 'password' AND device_id IS NULL));

-- One row for every code asked for, also for an address without an account, so that nobody can tell the
-- two apart. `code_hash` is null when no code was sent. Never the code itself.
CREATE TABLE account_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose text NOT NULL CHECK (purpose IN ('signin', 'reset', 'confirm', 'change', 'signup', 'proof')),
  email text NOT NULL CHECK (email = lower(email)),
  user_id uuid REFERENCES users (id),
  display_name text CHECK (length(display_name) BETWEEN 1 AND 120),
  code_hash text,
  wrong_tries integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz
);
CREATE INDEX account_codes_user ON account_codes (user_id) WHERE ended_at IS NULL;
CREATE INDEX account_codes_expiry ON account_codes (expires_at);
GRANT SELECT, INSERT, UPDATE, DELETE ON account_codes TO relay_app;

-- The rows an account's end changes, in every restaurant the person was ever in, also closed ones. They are
-- taken in the order in which joining a restaurant takes them: invitations, memberships, then the person.
CREATE FUNCTION auth_hold_person(p_user uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS
$$ BEGIN
  PERFORM 1 FROM invitations i WHERE i.redeemed_by = p_user OR i.email = (SELECT u.email FROM users u WHERE u.id = p_user) ORDER BY i.id FOR UPDATE;
  PERFORM 1 FROM memberships m WHERE m.user_id = p_user ORDER BY m.id FOR UPDATE;
  PERFORM 1 FROM users u WHERE u.id = p_user FOR UPDATE;
END $$;

-- Ends an account and removes what identifies the person. The row stays, empty, because a restaurant's own
-- records point at it.
CREATE FUNCTION auth_end_person(p_user uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = public AS
$$ DECLARE
  was text;
  empty_address text := 'deleted-' || p_user::text || '@deleted.invalid';
BEGIN
  SELECT u.email INTO STRICT was FROM users u WHERE u.id = p_user AND u.status = 'active';
  UPDATE invitations SET revoked_at = coalesce(revoked_at, CASE WHEN redeemed_at IS NULL THEN now() END), email = empty_address, display_name = 'Deleted account'
    WHERE redeemed_by = p_user OR email = was;
  UPDATE location_grants SET revoked_at = now() WHERE revoked_at IS NULL AND membership_id IN (SELECT m.id FROM memberships m WHERE m.user_id = p_user);
  UPDATE memberships SET status = 'revoked', revoked_at = coalesce(revoked_at, now()), pin_hash = NULL, version = version + 1 WHERE user_id = p_user;
  UPDATE password_resets SET revoked_at = now() WHERE user_id = p_user AND redeemed_at IS NULL AND revoked_at IS NULL;
  DELETE FROM account_codes WHERE user_id = p_user OR email = was;
  DELETE FROM auth_throttle WHERE right(key, length(was) + 1) = ':' || was;
  UPDATE sessions SET revoked_at = coalesce(revoked_at, now()), revoked_reason = 'account_deleted', device_label = NULL WHERE user_id = p_user;
  UPDATE users SET status = 'deleted', deleted_at = now(), email = empty_address, identity_subject = empty_address, display_name = 'Deleted account', password_hash = NULL,
    email_confirmed_at = NULL, recovery_code_hash = NULL, recovery_code_created_at = NULL, recovery_code_saved_at = NULL WHERE id = p_user;
END $$;

REVOKE ALL ON FUNCTION auth_hold_person(uuid), auth_end_person(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_hold_person(uuid), auth_end_person(uuid) TO relay_app;
