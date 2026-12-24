-- Stock journal, reservations, counts, durable ingress, jobs, events, exceptions.

CREATE TABLE stock_balances (
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  on_hand numeric(18, 6) NOT NULL DEFAULT 0,
  reserved numeric(18, 6) NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  quarantined boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (location_id, ingredient_id),
  FOREIGN KEY (business_id, location_id, ingredient_id) REFERENCES ingredients (business_id, location_id, id)
);

CREATE TABLE stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  signed_qty numeric(18, 6) NOT NULL CHECK (signed_qty <> 0),
  kind text NOT NULL CHECK (kind IN ('opening', 'receipt', 'consumption', 'spoilage', 'count_adjustment', 'correction', 'recovery_adjustment')),
  effect_key text NOT NULL,
  source_type text NOT NULL,
  source_id text,
  order_id uuid,
  attempt_id uuid,
  corrects_movement_id uuid REFERENCES stock_movements (id),
  entered_qty numeric(18, 6),
  entered_unit text,
  conversion_id uuid,
  actor_user_id uuid,
  actor_device_id uuid,
  reason text,
  on_hand_after numeric(18, 6) NOT NULL,
  location_sequence bigint NOT NULL,
  authority_epoch integer NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, location_id, effect_key),
  FOREIGN KEY (business_id, location_id, ingredient_id) REFERENCES ingredients (business_id, location_id, id)
);
CREATE INDEX stock_movements_history ON stock_movements (location_id, ingredient_id, location_sequence);
CREATE INDEX stock_movements_attempt ON stock_movements (attempt_id) WHERE attempt_id IS NOT NULL;
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON stock_movements FOR EACH ROW EXECUTE FUNCTION relay_reject_change();

CREATE TABLE stock_reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  initial_qty numeric(18, 6) NOT NULL CHECK (initial_qty > 0),
  remaining_qty numeric(18, 6) NOT NULL CHECK (remaining_qty >= 0),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'consumed', 'released')),
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CHECK (remaining_qty <= initial_qty),
  CHECK (state = 'active' OR remaining_qty = 0),
  UNIQUE (attempt_id, ingredient_id),
  FOREIGN KEY (business_id, location_id, attempt_id) REFERENCES preparation_attempts (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, ingredient_id) REFERENCES ingredients (business_id, location_id, id)
);
CREATE INDEX stock_reservations_active ON stock_reservations (location_id, ingredient_id) WHERE state = 'active';

CREATE TABLE stock_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'finalized', 'needs_recount', 'void')),
  cutoff_sequence bigint NOT NULL,
  cutoff_at timestamptz NOT NULL DEFAULT now(),
  expected_at_cutoff numeric(18, 6) NOT NULL,
  observed_qty numeric(18, 6),
  timing text CHECK (timing IN ('confirmed', 'ambiguous')),
  adjustment_qty numeric(18, 6),
  adjustment_movement_id uuid REFERENCES stock_movements (id),
  status_reason text,
  opened_by uuid NOT NULL,
  finalized_by uuid,
  finalized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, location_id, ingredient_id) REFERENCES ingredients (business_id, location_id, id)
);

CREATE TABLE provider_inbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  provider_event_id text NOT NULL,
  event_type text NOT NULL,
  external_order_id text,
  digest text NOT NULL,
  raw_payload text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processing_state text NOT NULL DEFAULT 'pending' CHECK (processing_state IN ('pending', 'applied', 'duplicate', 'stale', 'failed')),
  outcome text,
  processed_at timestamptz,
  UNIQUE (connection_id, provider_event_id),
  FOREIGN KEY (business_id, location_id, connection_id) REFERENCES pos_connections (business_id, location_id, id)
);

CREATE TABLE reconciliation_cursors (
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  resource_type text NOT NULL,
  committed_cursor text NOT NULL DEFAULT '0',
  last_success_at timestamptz,
  PRIMARY KEY (connection_id, resource_type),
  FOREIGN KEY (business_id, location_id, connection_id) REFERENCES pos_connections (business_id, location_id, id)
);

-- Jobs are a system table holding scope references only (no restaurant content).
CREATE TABLE jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  type text NOT NULL,
  dedupe_key text NOT NULL UNIQUE,
  payload jsonb NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'leased', 'succeeded', 'retry_wait', 'needs_review')),
  lease_token uuid,
  lease_until timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  next_run_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX jobs_claim ON jobs (next_run_at) WHERE state IN ('pending', 'retry_wait', 'leased');

CREATE TABLE command_receipts (
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  command_id text NOT NULL,
  command_type text NOT NULL,
  request_hash text NOT NULL,
  actor_user_id uuid NOT NULL,
  actor_device_id uuid,
  status text NOT NULL CHECK (status IN ('APPLIED', 'REJECTED')),
  result jsonb NOT NULL,
  authority_epoch integer NOT NULL,
  event_sequence bigint,
  committed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (location_id, command_id)
);

CREATE TABLE location_events (
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  authority_epoch integer NOT NULL,
  sequence bigint NOT NULL,
  event_id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  event_type text NOT NULL,
  schema_version integer NOT NULL DEFAULT 1,
  -- NULL station scope means location-wide (expediter and management audiences).
  station_ids uuid[],
  audience text NOT NULL DEFAULT 'kitchen' CHECK (audience IN ('kitchen', 'management')),
  order_id uuid,
  command_id text,
  payload jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (location_id, authority_epoch, sequence)
);

CREATE TABLE operational_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  type text NOT NULL,
  dedupe_key text NOT NULL,
  summary text NOT NULL,
  order_id uuid,
  source_type text,
  source_id text,
  detail jsonb NOT NULL DEFAULT '{}',
  assigned_role text NOT NULL DEFAULT 'manager',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolution text,
  resolution_note text,
  resolved_by uuid,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);
CREATE UNIQUE INDEX operational_exceptions_open ON operational_exceptions (location_id, dedupe_key) WHERE status = 'open';

CREATE TABLE exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  kind text NOT NULL,
  row_count integer NOT NULL,
  requested_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);

CREATE TABLE recovery_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  old_epoch integer NOT NULL,
  new_epoch integer NOT NULL,
  restored_sequence bigint NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resumed')),
  fencing_evidence text NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  resumed_by uuid,
  resumed_at timestamptz,
  resumption_note text,
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);

CREATE TABLE recovery_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  case_id uuid NOT NULL REFERENCES recovery_cases (id),
  subject_type text NOT NULL CHECK (subject_type IN ('order', 'stock')),
  subject_id uuid NOT NULL,
  decision text NOT NULL,
  note text NOT NULL,
  actor_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (case_id, subject_type, subject_id)
);
