-- F2: tienda en línea (catálogo público) y pedidos para recoger en sucursal.
BEGIN;

ALTER TABLE products ADD COLUMN online boolean NOT NULL DEFAULT true, ADD COLUMN image_url text;
ALTER TABLE customers
  ADD COLUMN email text,
  ADD COLUMN source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','online','whatsapp')),
  ADD COLUMN consent_orders boolean NOT NULL DEFAULT false,
  ADD COLUMN consent_marketing boolean NOT NULL DEFAULT false,
  ADD COLUMN consent_at timestamptz;

CREATE TABLE online_settings (
  business_id uuid PRIMARY KEY REFERENCES businesses(id),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,39}$'),
  accepting boolean NOT NULL DEFAULT true,
  auto_confirm boolean NOT NULL DEFAULT false,
  public_name text,
  description text,
  pickup_note text,
  phone text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  customer_id uuid REFERENCES customers(id),
  code text NOT NULL,
  public_token text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','confirmed','preparing','ready','delivered','cancelled')),
  source text NOT NULL DEFAULT 'web' CHECK (source IN ('web','whatsapp','manual')),
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  note text,
  total numeric(12,2) NOT NULL,
  client_key text,
  stock_discounted boolean NOT NULL DEFAULT false,
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX orders_code_uq ON orders (business_id, code);
CREATE UNIQUE INDEX orders_client_key_uq ON orders (business_id, client_key) WHERE client_key IS NOT NULL;
CREATE INDEX orders_list_idx ON orders (business_id, status, created_at DESC);
CREATE INDEX orders_customer_idx ON orders (customer_id);

CREATE TABLE order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id),
  name text NOT NULL,
  qty integer NOT NULL CHECK (qty > 0),
  price numeric(12,2) NOT NULL,
  cost numeric(12,2) NOT NULL DEFAULT 0
);
CREATE INDEX ON order_items (order_id);

CREATE TABLE order_events (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL,
  user_id uuid REFERENCES users(id),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON order_events (order_id);

-- Un pedido entregado genera UNA venta (y solo una).
ALTER TABLE sales ADD COLUMN order_id uuid UNIQUE REFERENCES orders(id);

ALTER TABLE inventory_movements DROP CONSTRAINT inventory_movements_kind_check;
ALTER TABLE inventory_movements ADD CONSTRAINT inventory_movements_kind_check
  CHECK (kind IN ('initial','sale','adjust','purchase','transfer_out','transfer_in','online_order','online_order_void'));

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
