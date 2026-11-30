-- F0: aislamiento por negocio con RLS, límite de intentos, cola de eventos (outbox).
BEGIN;

-- Solo este rol queda sujeto a RLS. La API cambia a él en cada petición de un negocio (SET LOCAL ROLE).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
DO $$ BEGIN EXECUTE format('GRANT app_runtime TO %I', current_user); END $$;

-- Tablas hijas: llevan su propio business_id (por defecto, el del contexto de la petición).
ALTER TABLE sale_items ADD COLUMN business_id uuid REFERENCES businesses(id);
UPDATE sale_items x SET business_id = s.business_id FROM sales s WHERE s.id = x.sale_id;
ALTER TABLE product_suppliers ADD COLUMN business_id uuid REFERENCES businesses(id);
UPDATE product_suppliers x SET business_id = p.business_id FROM products p WHERE p.id = x.product_id;
ALTER TABLE purchase_order_items ADD COLUMN business_id uuid REFERENCES businesses(id);
UPDATE purchase_order_items x SET business_id = o.business_id FROM purchase_orders o WHERE o.id = x.purchase_order_id;
ALTER TABLE supplier_payments ADD COLUMN business_id uuid REFERENCES businesses(id);
UPDATE supplier_payments x SET business_id = b.business_id FROM supplier_bills b WHERE b.id = x.bill_id;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['sale_items','product_suppliers','purchase_order_items','supplier_payments'] LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN business_id SET NOT NULL', t);
    EXECUTE format('ALTER TABLE %I ALTER COLUMN business_id SET DEFAULT NULLIF(current_setting(''app.business_id'', true), '''')::uuid', t);
    EXECUTE format('CREATE INDEX ON %I (business_id)', t);
  END LOOP;
END $$;

CREATE TABLE auth_throttle (
  key text PRIMARY KEY,
  failures integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outbox_events (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  processed_at timestamptz,
  dead boolean NOT NULL DEFAULT false,
  last_error text
);
CREATE INDEX outbox_pending_idx ON outbox_events (next_attempt_at) WHERE processed_at IS NULL AND NOT dead;

CREATE UNIQUE INDEX users_phone_uq ON users (phone) WHERE phone IS NOT NULL;

-- RLS en TODA tabla con business_id (si en el futuro alguna se omite, una prueba falla).
DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT DISTINCT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'business_id' LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (business_id = NULLIF(current_setting(''app.business_id'', true), '''')::uuid) WITH CHECK (business_id = NULLIF(current_setting(''app.business_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
ALTER TABLE businesses ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON businesses USING (id = NULLIF(current_setting('app.business_id', true), '')::uuid) WITH CHECK (id = NULLIF(current_setting('app.business_id', true), '')::uuid);

GRANT USAGE ON SCHEMA public TO app_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
REVOKE ALL ON auth_throttle, schema_migrations FROM app_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_runtime;
COMMIT;
