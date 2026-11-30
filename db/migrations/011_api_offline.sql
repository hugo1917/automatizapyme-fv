BEGIN;
-- Entrega E · F7 (API pública) y U8 (ventas sin internet).

-- Ventas hechas sin internet: clave de idempotencia y marca "revisar" cuando al sincronizar ya no alcanzó el inventario
ALTER TABLE sales ADD COLUMN client_key text, ADD COLUMN needs_review boolean NOT NULL DEFAULT false, ADD COLUMN review_note text, ADD COLUMN reviewed_at timestamptz;
CREATE UNIQUE INDEX sales_client_key_uq ON sales (business_id, client_key) WHERE client_key IS NOT NULL;
CREATE INDEX sales_review_idx ON sales (business_id) WHERE needs_review AND reviewed_at IS NULL;

-- Llaves de API: solo se guarda el hash (SHA-256) y el prefijo visible
CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  prefix text NOT NULL UNIQUE,
  key_hash text NOT NULL,
  scopes text[] NOT NULL,
  branch_ids uuid[],                         -- NULL = todas las sucursales
  rate_limit integer NOT NULL DEFAULT 60 CHECK (rate_limit BETWEEN 1 AND 10000),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON api_keys (business_id, created_at DESC);
CREATE TABLE api_usage (
  business_id uuid NOT NULL REFERENCES businesses(id),
  key_id uuid NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  day date NOT NULL,
  requests integer NOT NULL DEFAULT 0,
  errors integer NOT NULL DEFAULT 0,
  PRIMARY KEY (key_id, day)
);
CREATE TABLE api_idempotency (
  business_id uuid NOT NULL REFERENCES businesses(id),
  key_id uuid NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  idem_key text NOT NULL,
  request_hash text NOT NULL,
  status integer, response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, idem_key)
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
