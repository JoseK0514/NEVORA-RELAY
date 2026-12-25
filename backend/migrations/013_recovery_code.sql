-- An owner has nobody to ask for a password code. So the account keeps one code of its own, which its
-- owner writes down: it chooses a new password together with the email. Only its hash is kept.
ALTER TABLE users
  ADD COLUMN recovery_code_hash text,
  ADD COLUMN recovery_code_created_at timestamptz,
  ADD CONSTRAINT recovery_code_has_a_date CHECK ((recovery_code_hash IS NULL) = (recovery_code_created_at IS NULL));
