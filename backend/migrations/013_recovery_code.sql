-- An owner has nobody to ask for a password code. So the account keeps one code of its own, which its
-- owner writes down: it chooses a new password together with the email. Only its hash is kept.
-- `saved_at` is when its owner said that it is written down: a code that was made may never have been seen.
ALTER TABLE users
  ADD COLUMN recovery_code_hash text,
  ADD COLUMN recovery_code_created_at timestamptz,
  ADD COLUMN recovery_code_saved_at timestamptz,
  ADD CONSTRAINT recovery_code_has_a_date CHECK ((recovery_code_hash IS NULL) = (recovery_code_created_at IS NULL)),
  ADD CONSTRAINT recovery_code_saved_after_made CHECK (recovery_code_saved_at IS NULL OR recovery_code_hash IS NOT NULL);

-- Who may have one: an owner, and somebody who works nowhere yet. A manager gets back in with a code
-- from the owner, and must not keep a way around that. A person's own demo restaurant does not count.
CREATE FUNCTION auth_may_have_recovery_code(p_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS
$$ SELECT coalesce(bool_or(m.role = 'owner'), true) FROM memberships m JOIN businesses b ON b.id = m.business_id
   WHERE m.user_id = p_user AND m.status = 'active' AND b.status = 'active' AND b.demo_for IS DISTINCT FROM p_user $$;
REVOKE ALL ON FUNCTION auth_may_have_recovery_code(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_may_have_recovery_code(uuid) TO relay_app;
