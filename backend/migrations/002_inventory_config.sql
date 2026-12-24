-- Ingredients, conversions, recipes, POS connections, menu and mappings.

CREATE TABLE ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses (id),
  location_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  base_unit text NOT NULL,
  dimension text NOT NULL CHECK (dimension IN ('mass', 'volume', 'count')),
  display_precision integer NOT NULL DEFAULT 3 CHECK (display_precision BETWEEN 0 AND 6),
  low_stock_threshold numeric(18, 6),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);
CREATE UNIQUE INDEX ingredients_name_unique ON ingredients (location_id, lower(name)) WHERE active;

-- Versioned conversions into the ingredient's base unit. Pack and cross-dimension factors are
-- ingredient-specific; cross-dimension rows must carry an approver.
CREATE TABLE unit_conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  from_unit text NOT NULL CHECK (length(from_unit) BETWEEN 1 AND 40),
  kind text NOT NULL CHECK (kind IN ('pack', 'cross_dimension')),
  base_per_unit numeric(18, 6) NOT NULL CHECK (base_per_unit > 0),
  version integer NOT NULL,
  approved_by uuid REFERENCES users (id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ingredient_id, from_unit, version),
  CHECK (kind <> 'cross_dimension' OR approved_by IS NOT NULL),
  FOREIGN KEY (business_id, location_id, ingredient_id) REFERENCES ingredients (business_id, location_id, id)
);

CREATE TABLE recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  current_version_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);

CREATE TABLE recipe_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  recipe_id uuid NOT NULL,
  version_number integer NOT NULL,
  content_hash text NOT NULL,
  published_by uuid NOT NULL REFERENCES users (id),
  published_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipe_id, version_number),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, recipe_id) REFERENCES recipes (business_id, location_id, id)
);

CREATE TABLE recipe_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  recipe_version_id uuid NOT NULL,
  ingredient_id uuid NOT NULL,
  base_qty numeric(18, 6) NOT NULL CHECK (base_qty > 0),
  entered_qty numeric(18, 6) NOT NULL,
  entered_unit text NOT NULL,
  conversion_id uuid REFERENCES unit_conversions (id),
  UNIQUE (recipe_version_id, ingredient_id),
  FOREIGN KEY (business_id, location_id, recipe_version_id) REFERENCES recipe_versions (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, ingredient_id) REFERENCES ingredients (business_id, location_id, id)
);

CREATE TABLE pos_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  provider text NOT NULL,
  display_name text NOT NULL,
  endpoint_id text NOT NULL UNIQUE,
  external_merchant_id text NOT NULL,
  external_location_id text,
  external_location_name text,
  status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'mapped', 'verified', 'degraded', 'invalid', 'disconnected')),
  secret_ref text NOT NULL,
  capability_version integer NOT NULL DEFAULT 1,
  last_event_at timestamptz,
  last_applied_at timestamptz,
  last_reconciled_at timestamptz,
  last_error text,
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id) REFERENCES locations (business_id, id)
);
-- One active mapping per provider account/location pair: an external location cannot feed two RELAY locations.
CREATE UNIQUE INDEX pos_connections_external ON pos_connections (provider, external_merchant_id, external_location_id)
  WHERE status <> 'disconnected' AND external_location_id IS NOT NULL;
CREATE UNIQUE INDEX pos_connections_one_active ON pos_connections (location_id) WHERE status <> 'disconnected';

-- Provider credentials are stored encrypted; the key lives outside the database (and its backups).
CREATE TABLE provider_secrets (
  business_id uuid NOT NULL REFERENCES businesses (id),
  ref text PRIMARY KEY,
  ciphertext text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE menu_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  external_item_id text NOT NULL,
  external_variation_id text NOT NULL DEFAULT '',
  name text NOT NULL,
  variation_name text,
  quantity_kind text NOT NULL DEFAULT 'count' CHECK (quantity_kind IN ('count', 'weighed')),
  source_revision text,
  active boolean NOT NULL DEFAULT true,
  recipe_id uuid,
  station_ids uuid[] NOT NULL DEFAULT '{}',
  routing_version integer NOT NULL DEFAULT 0,
  mapping_updated_at timestamptz,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, external_item_id, external_variation_id),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, connection_id) REFERENCES pos_connections (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, recipe_id) REFERENCES recipes (business_id, location_id, id)
);

CREATE TABLE menu_modifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  external_modifier_id text NOT NULL,
  name text NOT NULL,
  group_name text,
  active boolean NOT NULL DEFAULT true,
  imported_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connection_id, external_modifier_id),
  UNIQUE (business_id, location_id, id),
  FOREIGN KEY (business_id, location_id, connection_id) REFERENCES pos_connections (business_id, location_id, id)
);

-- Modifier rules belong to an immutable recipe version. effect 'none' is an explicit decision
-- that the modifier has no stock effect; a modifier without any rule is unmapped.
CREATE TABLE recipe_modifier_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL,
  location_id uuid NOT NULL,
  recipe_version_id uuid NOT NULL,
  external_modifier_id text NOT NULL,
  effect text NOT NULL CHECK (effect IN ('none', 'adjust')),
  ingredient_id uuid,
  delta_base_qty numeric(18, 6),
  CHECK ((effect = 'none' AND ingredient_id IS NULL AND delta_base_qty IS NULL)
      OR (effect = 'adjust' AND ingredient_id IS NOT NULL AND delta_base_qty IS NOT NULL AND delta_base_qty <> 0)),
  FOREIGN KEY (business_id, location_id, recipe_version_id) REFERENCES recipe_versions (business_id, location_id, id)
);
CREATE UNIQUE INDEX recipe_modifier_rules_unique ON recipe_modifier_rules (recipe_version_id, external_modifier_id, coalesce(ingredient_id, '00000000-0000-0000-0000-000000000000'));

-- Published recipe content is immutable.
CREATE FUNCTION relay_reject_change() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION 'relay: % on % is not permitted (immutable record)', TG_OP, TG_TABLE_NAME USING ERRCODE = 'RL001'; END $$;

CREATE TRIGGER recipe_versions_immutable BEFORE UPDATE OR DELETE ON recipe_versions FOR EACH ROW EXECUTE FUNCTION relay_reject_change();
CREATE TRIGGER recipe_components_immutable BEFORE UPDATE OR DELETE ON recipe_components FOR EACH ROW EXECUTE FUNCTION relay_reject_change();
CREATE TRIGGER recipe_modifier_rules_immutable BEFORE UPDATE OR DELETE ON recipe_modifier_rules FOR EACH ROW EXECUTE FUNCTION relay_reject_change();
