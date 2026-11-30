-- F1: multisucursal. Inventario por sucursal con libro de movimientos; products.stock pasa a ser el total consolidado
-- (lo mantiene un trigger, así nunca se desfasa de la suma por sucursal).
BEGIN;

CREATE TABLE branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  address text,
  is_main boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX branches_one_main ON branches (business_id) WHERE is_main;
CREATE UNIQUE INDEX branches_name_uq ON branches (business_id, lower(name)) WHERE active;

CREATE TABLE user_branches (
  business_id uuid NOT NULL REFERENCES businesses(id),
  user_id uuid NOT NULL REFERENCES users(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  PRIMARY KEY (user_id, branch_id)
);

CREATE TABLE branch_inventory (
  business_id uuid NOT NULL REFERENCES businesses(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  product_id uuid NOT NULL REFERENCES products(id),
  stock integer NOT NULL DEFAULT 0 CHECK (stock >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (branch_id, product_id)
);
CREATE INDEX ON branch_inventory (product_id);

CREATE TABLE inventory_movements (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  product_id uuid NOT NULL REFERENCES products(id),
  qty_delta integer NOT NULL CHECK (qty_delta <> 0),
  kind text NOT NULL CHECK (kind IN ('initial','sale','adjust','purchase','transfer_out','transfer_in')),
  ref_type text,
  ref_id uuid,
  user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON inventory_movements (business_id, created_at);
CREATE INDEX ON inventory_movements (branch_id, product_id);

CREATE TABLE transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  from_branch_id uuid NOT NULL REFERENCES branches(id),
  to_branch_id uuid NOT NULL REFERENCES branches(id),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (from_branch_id <> to_branch_id)
);
CREATE TABLE transfer_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  transfer_id uuid NOT NULL REFERENCES transfers(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id),
  qty integer NOT NULL CHECK (qty > 0)
);
CREATE INDEX ON transfers (business_id, created_at);

ALTER TABLE sales ADD COLUMN branch_id uuid REFERENCES branches(id);
ALTER TABLE purchase_orders ADD COLUMN branch_id uuid REFERENCES branches(id);

-- Datos existentes: todo pasa a "Sucursal principal" sin perder ni una pieza ni una venta.
INSERT INTO branches (business_id, name, is_main) SELECT id, 'Sucursal principal', true FROM businesses;
INSERT INTO branch_inventory (business_id, branch_id, product_id, stock)
  SELECT p.business_id, b.id, p.id, p.stock FROM products p JOIN branches b ON b.business_id = p.business_id AND b.is_main;
INSERT INTO inventory_movements (business_id, branch_id, product_id, qty_delta, kind)
  SELECT business_id, branch_id, product_id, stock, 'initial' FROM branch_inventory WHERE stock <> 0;
UPDATE sales s SET branch_id = b.id FROM branches b WHERE b.business_id = s.business_id AND b.is_main;
UPDATE purchase_orders o SET branch_id = b.id FROM branches b WHERE b.business_id = o.business_id AND b.is_main;
ALTER TABLE sales ALTER COLUMN branch_id SET NOT NULL;
CREATE INDEX ON sales (branch_id, created_at);
INSERT INTO user_branches (business_id, user_id, branch_id)
  SELECT u.business_id, u.id, b.id FROM users u JOIN branches b ON b.business_id = u.business_id AND b.is_main WHERE u.role <> 'owner';

-- products.stock = suma de las sucursales, siempre.
CREATE FUNCTION sync_product_stock() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE pid uuid := COALESCE(NEW.product_id, OLD.product_id);
BEGIN
  UPDATE products SET stock = COALESCE((SELECT sum(stock) FROM branch_inventory WHERE product_id = pid), 0), updated_at = now() WHERE id = pid;
  RETURN NULL;
END $$;
CREATE TRIGGER branch_inventory_sync AFTER INSERT OR UPDATE OR DELETE ON branch_inventory
  FOR EACH ROW EXECUTE FUNCTION sync_product_stock();

-- RLS en las tablas nuevas (misma regla que en F0).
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
