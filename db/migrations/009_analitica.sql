-- Entrega C: analítica (hechos de venta, metas), pronóstico y sugerencias de precio.
-- Nota: viven en el esquema public (con RLS por negocio) con prefijo claro; separarlos en otro esquema después es un cambio mecánico.
BEGIN;
CREATE TABLE fact_sales_line (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  sale_id uuid NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  sale_item_id uuid NOT NULL UNIQUE REFERENCES sale_items(id) ON DELETE CASCADE,
  branch_id uuid NOT NULL REFERENCES branches(id),
  product_id uuid REFERENCES products(id),
  customer_id uuid REFERENCES customers(id),
  sale_date date NOT NULL,
  hour smallint NOT NULL,
  qty integer NOT NULL,          -- piezas que se quedaron (ya sin devoluciones)
  price numeric(12,2) NOT NULL,
  gross numeric(12,2) NOT NULL,  -- qty × precio
  discount numeric(12,2) NOT NULL,
  net numeric(12,2) NOT NULL,    -- lo realmente cobrado y no devuelto
  cost numeric(12,2) NOT NULL,   -- qty × costo
  source text NOT NULL DEFAULT 'pos',
  payment_type text NOT NULL
);
CREATE INDEX ON fact_sales_line (business_id, sale_date);
CREATE INDEX ON fact_sales_line (business_id, branch_id, sale_date);
CREATE INDEX ON fact_sales_line (business_id, product_id, sale_date);
CREATE INDEX ON fact_sales_line (sale_id);

CREATE TABLE branch_goals (
  business_id uuid NOT NULL REFERENCES businesses(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  month date NOT NULL,           -- primer día del mes
  sales_target numeric(12,2) NOT NULL DEFAULT 0,
  margin_target numeric(5,2),
  PRIMARY KEY (branch_id, month)
);
CREATE TABLE analytics_settings (
  business_id uuid PRIMARY KEY REFERENCES businesses(id),
  target_margin numeric(5,2) NOT NULL DEFAULT 20
);

CREATE TABLE forecast_runs (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  trained_at timestamptz NOT NULL DEFAULT now(),
  series integer NOT NULL,
  wape numeric(8,4),
  wape_base numeric(8,4)
);
CREATE TABLE forecasts (
  business_id uuid NOT NULL REFERENCES businesses(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  product_id uuid NOT NULL REFERENCES products(id),
  run_id bigint NOT NULL REFERENCES forecast_runs(id) ON DELETE CASCADE,
  method text NOT NULL,
  history_days integer NOT NULL,
  wape numeric(8,4), wape_base numeric(8,4), coverage_80 numeric(5,2),
  week_start date NOT NULL,
  daily jsonb NOT NULL,          -- [{date,yhat}] 7 días
  total numeric(12,2) NOT NULL, base_total numeric(12,2) NOT NULL, p10 numeric(12,2) NOT NULL, p90 numeric(12,2) NOT NULL,
  note text, explanation text NOT NULL,
  PRIMARY KEY (branch_id, product_id)
);
CREATE TABLE forecast_accuracy_weekly (
  business_id uuid NOT NULL REFERENCES businesses(id),
  branch_id uuid NOT NULL REFERENCES branches(id),
  product_id uuid NOT NULL REFERENCES products(id),
  week_start date NOT NULL,
  method text NOT NULL,
  err_method numeric(12,2) NOT NULL, err_base numeric(12,2) NOT NULL, actual numeric(12,2) NOT NULL,
  PRIMARY KEY (branch_id, product_id, week_start)
);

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
