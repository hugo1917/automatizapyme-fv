-- Entrega B: devoluciones, productos desactivables, índices de bitácora.
BEGIN;
ALTER TABLE sales ADD COLUMN returned numeric(12,2) NOT NULL DEFAULT 0, ADD COLUMN voided_at timestamptz;
ALTER TABLE sale_items ADD COLUMN returned_qty integer NOT NULL DEFAULT 0 CHECK (returned_qty >= 0);
ALTER TABLE products ADD COLUMN active boolean NOT NULL DEFAULT true;

CREATE TABLE sale_returns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  sale_id uuid NOT NULL REFERENCES sales(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  user_id uuid REFERENCES users(id),
  reason text NOT NULL,
  amount numeric(12,2) NOT NULL,
  credit_applied numeric(12,2) NOT NULL DEFAULT 0,
  is_full boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON sale_returns (sale_id);
CREATE INDEX ON sale_returns (business_id, created_at);
CREATE TABLE sale_return_items (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  return_id uuid NOT NULL REFERENCES sale_returns(id) ON DELETE CASCADE,
  sale_item_id uuid NOT NULL,
  product_id uuid NOT NULL REFERENCES products(id),
  qty integer NOT NULL CHECK (qty > 0),
  amount numeric(12,2) NOT NULL
);

ALTER TABLE inventory_movements DROP CONSTRAINT IF EXISTS inventory_movements_kind_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_kind_check CHECK (kind IN ('initial','sale','adjust','purchase','transfer_out','transfer_in','online_order','online_order_void','return'));
ALTER TABLE receivable_entries DROP CONSTRAINT IF EXISTS receivable_entries_kind_check;
ALTER TABLE receivable_entries ADD CONSTRAINT receivable_entries_kind_check CHECK (kind IN ('charge','payment','refund'));

CREATE INDEX ON audit_log (business_id, created_at DESC);
CREATE INDEX ON audit_log (business_id, user_id, created_at DESC);

DO $$ DECLARE t text; BEGIN
  FOR t IN SELECT DISTINCT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'business_id' LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (business_id = NULLIF(current_setting(''app.business_id'', true), '''')::uuid) WITH CHECK (business_id = NULLIF(current_setting(''app.business_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_runtime;
REVOKE ALL ON auth_throttle, schema_migrations FROM app_runtime;
COMMIT;
