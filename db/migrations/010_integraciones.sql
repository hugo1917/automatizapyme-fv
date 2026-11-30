BEGIN;
-- Entrega D · F6: IVA, cobros con link, datos fiscales y facturas (simuladas).

-- IVA por producto (los precios del negocio YA incluyen IVA) y claves del SAT
ALTER TABLE products
  ADD COLUMN tax_kind text NOT NULL DEFAULT 'iva16' CHECK (tax_kind IN ('iva16','iva8','iva0','exento')),
  ADD COLUMN sat_product_key text, ADD COLUMN sat_unit_key text;
-- La partida guarda el IVA que tenía el producto AL VENDER (cambiarlo después no reescribe la historia)
ALTER TABLE sale_items ADD COLUMN tax_kind text NOT NULL DEFAULT 'iva16' CHECK (tax_kind IN ('iva16','iva8','iva0','exento'));
CREATE FUNCTION sale_item_tax() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  IF NEW.product_id IS NOT NULL THEN
    SELECT tax_kind INTO NEW.tax_kind FROM products WHERE id = NEW.product_id;
  END IF;
  RETURN NEW;
END $f$;
CREATE TRIGGER sale_items_tax BEFORE INSERT ON sale_items FOR EACH ROW EXECUTE FUNCTION sale_item_tax();
ALTER TABLE orders ADD COLUMN paid_at timestamptz;

-- Cobros con link (nunca se guardan datos de tarjeta)
CREATE TABLE payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  order_id uuid REFERENCES orders(id),
  provider text NOT NULL,
  provider_id text NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'MXN',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','expired','refunded')),
  reference text NOT NULL,
  description text,
  url text NOT NULL,
  expires_at timestamptz NOT NULL,
  paid_at timestamptz, refunded_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_id)
);
CREATE INDEX ON payments (business_id, status, created_at DESC);
CREATE INDEX ON payments (order_id);
-- Un solo cobro vigente por pedido
CREATE UNIQUE INDEX payments_one_open_per_order ON payments (order_id) WHERE status IN ('pending','paid');
-- Avisos del proveedor ya recibidos (idempotencia) y rechazados
CREATE TABLE payment_events (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  provider text NOT NULL,
  event_id text NOT NULL,
  payment_id uuid REFERENCES payments(id),
  status text, amount numeric(12,2),
  outcome text NOT NULL CHECK (outcome IN ('applied','duplicate','ignored','rejected_amount','unknown_payment')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);

-- Datos fiscales
CREATE TABLE tax_profiles (
  business_id uuid PRIMARY KEY REFERENCES businesses(id),
  rfc text NOT NULL, legal_name text NOT NULL, regime text NOT NULL, zip text NOT NULL,
  series text NOT NULL DEFAULT 'A', next_folio integer NOT NULL DEFAULT 1 CHECK (next_folio > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Solo si el cliente los entrega, con su consentimiento
CREATE TABLE customer_fiscal (
  customer_id uuid PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  business_id uuid NOT NULL REFERENCES businesses(id),
  rfc text NOT NULL, legal_name text NOT NULL, regime text NOT NULL, cfdi_use text NOT NULL, zip text NOT NULL, email text,
  consent_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  sale_id uuid NOT NULL REFERENCES sales(id),
  customer_id uuid REFERENCES customers(id),
  status text NOT NULL CHECK (status IN ('draft','stamped','cancelled','error')),
  provider text NOT NULL,
  uuid text, series text, folio integer,
  subtotal numeric(12,2) NOT NULL, tax numeric(12,2) NOT NULL, total numeric(12,2) NOT NULL,
  payload jsonb NOT NULL,             -- emisor, receptor y conceptos (con ellos se rehace el PDF)
  xml text,
  provider_response jsonb,
  cancel_reason text, substitute_uuid text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(), stamped_at timestamptz, cancelled_at timestamptz,
  CHECK (subtotal + tax = total)
);
-- Una venta no se factura dos veces (una cancelada sí puede volver a facturarse)
CREATE UNIQUE INDEX invoices_one_live_per_sale ON invoices (sale_id) WHERE status IN ('draft','stamped');
CREATE INDEX ON invoices (business_id, created_at DESC);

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
