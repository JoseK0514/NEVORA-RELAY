-- Commercial order projection and kitchen fulfillment.

CREATE TABLE commercial_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  external_order_id text NOT NULL,
  display_reference text NOT NULL,
  service_type text NOT NULL DEFAULT 'dine_in',
  table_ref text,
  pickup_ref text,
  commercial_state text NOT NULL DEFAULT 'open' CHECK (commercial_state IN ('open', 'completed', 'canceled')),
  payment_state text NOT NULL DEFAULT 'unpaid' CHECK (payment_state IN ('unpaid', 'paid', 'partially_refunded', 'refunded')),
  current_revision_id uuid,
  current_revision_no bigint NOT NULL DEFAULT 0,
  current_run_id uuid,
  kitchen_state text NOT NULL DEFAULT 'none' CHECK (kitchen_state IN ('none', 'held', 'active', 'ready', 'handed_off', 'canceled')),
  recovery_required boolean NOT NULL DEFAULT false,
  material_hash text NOT NULL DEFAULT '',
  version bigint NOT NULL DEFAULT 1,
  service_day date NOT NULL,
  placed_at timestamptz NOT NULL,
  first_released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, external_order_id),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, connection_id) REFERENCES pos_connections (business_id, location_id, id)
);
CREATE INDEX commercial_orders_day ON commercial_orders (location_id, service_day, placed_at DESC);

CREATE TABLE order_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_id uuid NOT NULL,
  provider_revision bigint NOT NULL,
  snapshot_hash text NOT NULL,
  normalized_snapshot jsonb NOT NULL,
  source text NOT NULL CHECK (source IN ('webhook', 'reconciliation', 'reprocess')),
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, provider_revision),
  FOREIGN KEY (business_id, location_id, order_id) REFERENCES commercial_orders (business_id, location_id, id)
);

CREATE TABLE order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_id uuid NOT NULL,
  external_line_id text NOT NULL,
  external_item_id text NOT NULL,
  external_variation_id text NOT NULL DEFAULT '',
  menu_item_id uuid,
  name text NOT NULL,
  ordered_qty numeric(18, 6) NOT NULL CHECK (ordered_qty >= 0),
  released_qty numeric(18, 6) NOT NULL DEFAULT 0 CHECK (released_qty >= 0),
  hold_state text NOT NULL DEFAULT 'none' CHECK (hold_state IN ('none', 'held', 'scheduled')),
  scheduled_for timestamptz,
  canceled boolean NOT NULL DEFAULT false,
  modifiers jsonb NOT NULL DEFAULT '[]',
  note text,
  prep_signature text NOT NULL,
  blocked_reason text,
  source_revision_id uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, external_line_id),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, order_id) REFERENCES commercial_orders (business_id, location_id, id)
);

CREATE TABLE fulfillment_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_id uuid NOT NULL,
  generation integer NOT NULL CHECK (generation >= 1),
  kind text NOT NULL CHECK (kind IN ('original', 'replacement')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'ready', 'handed_off', 'canceled')),
  version bigint NOT NULL DEFAULT 1,
  reason text,
  opened_by uuid,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  UNIQUE (order_id, generation),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, order_id) REFERENCES commercial_orders (business_id, location_id, id)
);
-- Pilot rule: at most one open fulfillment run per order.
CREATE UNIQUE INDEX fulfillment_runs_one_open ON fulfillment_runs (order_id) WHERE state IN ('active', 'ready');

-- A released portion of an order line under a frozen snapshot.
CREATE TABLE work_units (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_id uuid NOT NULL,
  order_line_id uuid NOT NULL,
  run_id uuid NOT NULL,
  portion_no integer NOT NULL,
  qty numeric(18, 6) NOT NULL CHECK (qty > 0),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'canceled')),
  parent_split_id uuid,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, order_line_id) REFERENCES order_lines (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, run_id) REFERENCES fulfillment_runs (business_id, location_id, id)
);
CREATE INDEX work_units_line ON work_units (order_line_id);

CREATE TABLE preparation_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_id uuid NOT NULL,
  run_id uuid NOT NULL,
  work_unit_id uuid NOT NULL,
  attempt_number integer NOT NULL,
  qty numeric(18, 6) NOT NULL CHECK (qty > 0),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'preparing', 'ready', 'handed_off', 'canceled')),
  -- Frozen at creation: item name, modifiers, note, recipe version, components, routing, coverage.
  snapshot jsonb NOT NULL,
  prep_signature text NOT NULL,
  coverage text NOT NULL CHECK (coverage IN ('complete', 'missing_recipe', 'unmapped_modifier')),
  consumed boolean NOT NULL DEFAULT false,
  -- Set by an authorized retain decision: the signature/quantity the prepared item was accepted against.
  accepted_signature text,
  qty_exempt boolean NOT NULL DEFAULT false,
  remake_of_id uuid,
  remake_reason text,
  disposition text CHECK (disposition IN ('waste', 'comped', 'staff_meal', 'served_anyway', 'unclassified')),
  canceled_reason text,
  version bigint NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  ready_at timestamptz,
  closed_at timestamptz,
  UNIQUE (work_unit_id, attempt_number),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, run_id) REFERENCES fulfillment_runs (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, work_unit_id) REFERENCES work_units (business_id, location_id, id)
);
CREATE INDEX preparation_attempts_run ON preparation_attempts (run_id);
CREATE INDEX preparation_attempts_open ON preparation_attempts (location_id, state) WHERE state IN ('queued', 'preparing', 'ready');

CREATE TABLE fulfillment_requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  run_id uuid NOT NULL,
  work_unit_id uuid NOT NULL,
  current_attempt_id uuid NOT NULL,
  required_qty numeric(18, 6) NOT NULL CHECK (required_qty > 0),
  status text NOT NULL DEFAULT 'required' CHECK (status IN ('required', 'canceled')),
  version bigint NOT NULL DEFAULT 1,
  UNIQUE (run_id, work_unit_id),
  FOREIGN KEY (business_id, location_id, run_id) REFERENCES fulfillment_runs (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, work_unit_id) REFERENCES work_units (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, current_attempt_id) REFERENCES preparation_attempts (business_id, location_id, id)
);

CREATE TABLE station_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  station_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'preparing', 'ready', 'canceled')),
  required boolean NOT NULL DEFAULT true,
  version bigint NOT NULL DEFAULT 1,
  started_by uuid,
  started_at timestamptz,
  ready_by uuid,
  ready_at timestamptz,
  UNIQUE (attempt_id, station_id),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, attempt_id) REFERENCES preparation_attempts (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, station_id) REFERENCES stations (business_id, location_id, id)
);
CREATE INDEX station_tasks_board ON station_tasks (location_id, station_id, state);

-- A material POS change that needs an authorized decision before readiness/handoff.
CREATE TABLE order_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_id uuid NOT NULL,
  run_id uuid,
  attempt_id uuid,
  order_line_id uuid,
  source_revision_id uuid NOT NULL,
  source_revision_no bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('modifier_changed', 'quantity_reduced', 'line_canceled', 'late_change_after_handoff')),
  summary text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  FOREIGN KEY (business_id, location_id, order_id) REFERENCES commercial_orders (business_id, location_id, id)
);
CREATE INDEX order_changes_open ON order_changes (location_id, order_id) WHERE status = 'open';

CREATE TABLE order_change_decisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_id uuid NOT NULL,
  change_id uuid NOT NULL REFERENCES order_changes (id),
  source_revision_no bigint NOT NULL,
  affected_attempt_id uuid,
  decision text NOT NULL CHECK (decision IN ('retain', 'cancel', 'replace', 'dismiss', 'open_replacement_run')),
  disposition text,
  replacement_attempt_id uuid,
  actor_user_id uuid NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (business_id, location_id, order_id) REFERENCES commercial_orders (business_id, location_id, id)
);

CREATE TABLE handoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  order_id uuid NOT NULL,
  run_id uuid NOT NULL,
  order_version bigint NOT NULL,
  run_version bigint NOT NULL,
  actor_user_id uuid NOT NULL,
  actor_device_id uuid,
  committed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id),
  FOREIGN KEY (business_id, location_id, run_id) REFERENCES fulfillment_runs (business_id, location_id, id)
);

CREATE TABLE inventory_dispositions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  attempt_id uuid NOT NULL,
  classification text NOT NULL CHECK (classification IN ('waste', 'comped', 'staff_meal', 'served_anyway')),
  qty numeric(18, 6) NOT NULL CHECK (qty > 0),
  actor_user_id uuid NOT NULL,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (attempt_id),
  FOREIGN KEY (business_id, location_id, attempt_id) REFERENCES preparation_attempts (business_id, location_id, id)
);
