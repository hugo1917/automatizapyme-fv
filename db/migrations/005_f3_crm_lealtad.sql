-- F3: CRM (perfil, segmentos, consentimientos con evidencia, derechos ARCO), lealtad (puntos/sellos) y cupones.
BEGIN;

ALTER TABLE customers ADD COLUMN notes text, ADD COLUMN erased_at timestamptz;

-- Evidencia de cada consentimiento: quién, cuándo y por qué medio (la ley exige poder demostrarlo).
CREATE TABLE consent_log (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  kind text NOT NULL CHECK (kind IN ('orders','marketing')),
  value boolean NOT NULL,
  source text NOT NULL CHECK (source IN ('web','staff','import')),
  user_id uuid REFERENCES users(id),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON consent_log (customer_id);
INSERT INTO consent_log (business_id, customer_id, kind, value, source, created_at)
  SELECT business_id, id, 'orders', true, 'web', COALESCE(consent_at, now()) FROM customers WHERE consent_orders;
INSERT INTO consent_log (business_id, customer_id, kind, value, source, created_at)
  SELECT business_id, id, 'marketing', true, 'web', COALESCE(consent_at, now()) FROM customers WHERE consent_marketing;

CREATE TABLE loyalty_settings (
  business_id uuid PRIMARY KEY REFERENCES businesses(id),
  mode text NOT NULL DEFAULT 'points' CHECK (mode IN ('points','stamps')),
  pesos_per_point numeric(10,2) NOT NULL DEFAULT 10 CHECK (pesos_per_point > 0),
  min_purchase numeric(10,2) NOT NULL DEFAULT 0 CHECK (min_purchase >= 0),
  reward_cost integer NOT NULL DEFAULT 100 CHECK (reward_cost > 0),
  reward_value numeric(10,2) NOT NULL DEFAULT 50 CHECK (reward_value > 0),
  reward_days integer NOT NULL DEFAULT 30 CHECK (reward_days > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE coupons (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  code text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('percent','amount')),
  value numeric(10,2) NOT NULL CHECK (value > 0),
  min_purchase numeric(10,2) NOT NULL DEFAULT 0 CHECK (min_purchase >= 0),
  max_uses integer CHECK (max_uses IS NULL OR max_uses > 0),
  per_customer integer NOT NULL DEFAULT 1 CHECK (per_customer > 0),
  valid_from date,
  valid_to date,
  active boolean NOT NULL DEFAULT true,
  customer_id uuid REFERENCES customers(id),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','loyalty','campaign')),
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'percent' OR value <= 100)
);
CREATE UNIQUE INDEX coupons_code_uq ON coupons (business_id, upper(code));

CREATE TABLE loyalty_ledger (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  kind text NOT NULL CHECK (kind IN ('earn','redeem','adjust')),
  points integer NOT NULL CHECK (points <> 0),
  sale_id uuid REFERENCES sales(id),
  coupon_id uuid REFERENCES coupons(id),
  note text,
  user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON loyalty_ledger (customer_id);

-- Descuentos: se guardan en la venta y se reparten entre sus renglones, para que utilidad e ingresos cuadren.
ALTER TABLE sales ADD COLUMN discount numeric(12,2) NOT NULL DEFAULT 0, ADD COLUMN coupon_id uuid REFERENCES coupons(id);
ALTER TABLE sale_items ADD COLUMN discount numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN discount numeric(12,2) NOT NULL DEFAULT 0, ADD COLUMN coupon_id uuid REFERENCES coupons(id);
ALTER TABLE order_items ADD COLUMN discount numeric(12,2) NOT NULL DEFAULT 0;

CREATE TABLE coupon_redemptions (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  coupon_id uuid NOT NULL REFERENCES coupons(id),
  customer_id uuid REFERENCES customers(id),
  sale_id uuid REFERENCES sales(id),
  order_id uuid REFERENCES orders(id),
  amount numeric(12,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reverted_at timestamptz
);
CREATE INDEX ON coupon_redemptions (coupon_id);
CREATE INDEX ON coupon_redemptions (order_id);
CREATE INDEX ON sales (customer_id);

-- Los pedidos entregados ya existentes cuentan como compras del cliente.
UPDATE sales s SET customer_id = o.customer_id FROM orders o WHERE s.order_id = o.id AND s.customer_id IS NULL;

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
