-- RELAY access, tenancy and configuration.
-- Runs as the schema owner (relay_owner). The runtime role (relay_app) never owns tables.

CREATE FUNCTION relay_business() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('relay.business_id', true), '')::uuid $$;

CREATE FUNCTION relay_location() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('relay.location_id', true), '')::uuid $$;

-- Global identity tables (no tenant data; email is never authorization).
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_issuer text NOT NULL DEFAULT 'local',
  identity_subject text NOT NULL,
  email text NOT NULL CHECK (email = lower(email)),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  password_hash text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (identity_issuer, identity_subject),
  UNIQUE (email)
);

CREATE TABLE auth_throttle (
  key text PRIMARY KEY,
  failures integer NOT NULL DEFAULT 0,
  blocked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE businesses (
  id uuid PRIMARY KEY,
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  synthetic boolean NOT NULL DEFAULT true,
  policy_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  timezone text NOT NULL,
  service_day_cutoff time NOT NULL DEFAULT '04:00',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, id)
);

CREATE TABLE location_runtime (
  business_id uuid NOT NULL,
  location_id uuid PRIMARY KEY,
  authority_mode text NOT NULL DEFAULT 'central' CHECK (authority_mode IN ('central', 'hub')),
  authority_epoch integer NOT NULL DEFAULT 1 CHECK (authority_epoch >= 1),
  writer_id text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'recovery')),
  last_sequence bigint NOT NULL DEFAULT 0,
  min_retained_sequence bigint NOT NULL DEFAULT 0,
  version bigint NOT NULL DEFAULT 0,
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);

CREATE TABLE memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id),
  user_id uuid NOT NULL REFERENCES users (id),
  role text NOT NULL CHECK (role IN ('owner', 'manager', 'kitchen', 'expediter', 'support')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  pin_hash text,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (business_id, id),
  UNIQUE (business_id, user_id)
);

CREATE TABLE stations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  sort_order integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);
CREATE UNIQUE INDEX stations_label_unique ON stations (location_id, lower(label)) WHERE status = 'active';

CREATE TABLE location_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  location_id uuid NOT NULL,
  permissions text[] NOT NULL,
  station_ids uuid[],
  reason text,
  expires_at timestamptz,
  created_by uuid REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  FOREIGN KEY (business_id, membership_id) REFERENCES memberships (business_id, id),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);
CREATE UNIQUE INDEX location_grants_active ON location_grants (membership_id, location_id) WHERE revoked_at IS NULL;

CREATE TABLE invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  code_hash text NOT NULL UNIQUE,
  display_name text NOT NULL,
  email text NOT NULL CHECK (email = lower(email)),
  role text NOT NULL CHECK (role IN ('manager', 'kitchen', 'expediter', 'support')),
  permissions text[] NOT NULL,
  station_ids uuid[],
  grant_reason text,
  grant_expires_at timestamptz,
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  redeemed_by uuid REFERENCES users (id),
  revoked_at timestamptz,
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);

CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  mode text NOT NULL CHECK (mode IN ('station', 'expediter', 'manager')),
  station_ids uuid[] NOT NULL DEFAULT '{}',
  credential_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  enrolled_by uuid NOT NULL REFERENCES users (id),
  enrolled_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);

CREATE TABLE device_enrollments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  code_hash text NOT NULL UNIQUE,
  label text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('station', 'expediter', 'manager')),
  station_ids uuid[] NOT NULL DEFAULT '{}',
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  device_id uuid,
  created_by uuid NOT NULL REFERENCES users (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);

-- Sessions are global rows keyed by an opaque token hash. Scope is resolved per request.
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES users (id),
  device_id uuid,
  kind text NOT NULL CHECK (kind IN ('password', 'pin')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  locked_at timestamptz,
  revoked_at timestamptz,
  revoked_reason text
);
CREATE INDEX sessions_user ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_device ON sessions (device_id) WHERE revoked_at IS NULL;

CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id),
  location_id uuid,
  actor_user_id uuid,
  actor_device_id uuid,
  actor_label text,
  action text NOT NULL,
  object_type text,
  object_id text,
  reason text,
  detail jsonb NOT NULL DEFAULT '{}',
  request_id text,
  committed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_scope ON audit_events (business_id, location_id, committed_at DESC);
