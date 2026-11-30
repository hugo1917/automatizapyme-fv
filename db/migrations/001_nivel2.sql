-- Nivel 2: negocios, equipo con roles, proveedores, compras, fiado, cuentas por pagar,
-- módulos, auditoría y avisos. Conserva todos los datos del Nivel 1 (mismos ids).
BEGIN;

CREATE TABLE businesses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  legacy_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Cada usuario del Nivel 1 pasa a ser dueño de su propio negocio.
INSERT INTO businesses (name, legacy_user_id)
  SELECT COALESCE(NULLIF(split_part(email,'@',1),''), phone, 'Mi negocio'), id FROM users;

ALTER TABLE users
  ADD COLUMN name text,
  ADD COLUMN pin_hash text,
  ADD COLUMN role text NOT NULL DEFAULT 'owner' CHECK (role IN ('owner','cashier','warehouse')),
  ADD COLUMN active boolean NOT NULL DEFAULT true,
  ADD COLUMN business_id uuid REFERENCES businesses(id);
UPDATE users u SET business_id = b.id, name = b.name FROM businesses b WHERE b.legacy_user_id = u.id;
ALTER TABLE users ALTER COLUMN business_id SET NOT NULL;

CREATE TABLE customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  phone text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE products RENAME COLUMN user_id TO created_by;
ALTER TABLE products ADD COLUMN business_id uuid REFERENCES businesses(id);
UPDATE products p SET business_id = u.business_id FROM users u WHERE u.id = p.created_by;
ALTER TABLE products ALTER COLUMN business_id SET NOT NULL;

ALTER TABLE sales
  ADD COLUMN business_id uuid REFERENCES businesses(id),
  ADD COLUMN payment_type text NOT NULL DEFAULT 'cash' CHECK (payment_type IN ('cash','credit')),
  ADD COLUMN customer_id uuid REFERENCES customers(id);
UPDATE sales s SET business_id = u.business_id FROM users u WHERE u.id = s.user_id;
ALTER TABLE sales ALTER COLUMN business_id SET NOT NULL;

-- Costo al momento de la venta: base de la utilidad por producto.
ALTER TABLE sale_items ADD COLUMN cost numeric(12,2) NOT NULL DEFAULT 0;
UPDATE sale_items si SET cost = COALESCE(p.cost, 0) FROM products p WHERE p.id = si.product_id;

CREATE TABLE business_modules (
  business_id uuid NOT NULL REFERENCES businesses(id),
  module text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_id, module)
);

CREATE TABLE suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  contact_name text,
  phone text,
  lead_days integer NOT NULL DEFAULT 2 CHECK (lead_days >= 0),
  active boolean NOT NULL DEFAULT true
);
CREATE TABLE product_suppliers (
  product_id uuid NOT NULL REFERENCES products(id),
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  pack_size integer NOT NULL DEFAULT 1 CHECK (pack_size >= 1),
  unit_cost numeric(12,2),
  preferred boolean NOT NULL DEFAULT false,
  PRIMARY KEY (product_id, supplier_id)
);

CREATE TABLE purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','sent','received')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id),
  qty integer NOT NULL CHECK (qty > 0),
  unit_cost numeric(12,2) NOT NULL DEFAULT 0
);

-- Fiado: libro de movimientos. Saldo = cargos - abonos.
CREATE TABLE receivable_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  customer_id uuid NOT NULL REFERENCES customers(id),
  kind text NOT NULL CHECK (kind IN ('charge','payment')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  sale_id uuid REFERENCES sales(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Cuentas por pagar a proveedores.
CREATE TABLE supplier_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  supplier_id uuid NOT NULL REFERENCES suppliers(id),
  purchase_order_id uuid REFERENCES purchase_orders(id),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  due_date date NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE supplier_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id uuid NOT NULL REFERENCES supplier_bills(id),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  created_by uuid REFERENCES users(id),
  paid_at timestamptz NOT NULL DEFAULT now()
);

-- Quién hizo qué (ventas, ajustes, precios, compras...).
CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  user_id uuid REFERENCES users(id),
  action text NOT NULL,
  entity text NOT NULL,
  entity_id uuid,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Bandeja de avisos de WhatsApp.
CREATE TABLE notification_log (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  kind text NOT NULL,
  to_phone text NOT NULL,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  provider_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ON products (business_id);
CREATE INDEX ON sales (business_id, created_at);
CREATE INDEX ON sale_items (product_id);
CREATE INDEX ON receivable_entries (customer_id);
CREATE INDEX ON audit_log (business_id, created_at);
COMMIT;
