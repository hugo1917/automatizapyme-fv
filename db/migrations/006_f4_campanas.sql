-- F4: campañas por WhatsApp con plantillas aprobadas, audiencia con consentimiento, grupo de control y medición.
BEGIN;

ALTER TABLE consent_log DROP CONSTRAINT consent_log_source_check;
ALTER TABLE consent_log ADD CONSTRAINT consent_log_source_check CHECK (source IN ('web','staff','import','whatsapp'));

-- Plantillas: WhatsApp exige que Meta las apruebe antes de escribirle primero a un cliente.
CREATE TABLE whatsapp_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  meta_name text NOT NULL UNIQUE,
  language text NOT NULL DEFAULT 'es_MX',
  category text NOT NULL CHECK (category IN ('marketing','utility')),
  body text NOT NULL,
  variables text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','rejected','paused')),
  reject_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE campaign_settings (
  business_id uuid PRIMARY KEY REFERENCES businesses(id),
  daily_cap integer NOT NULL DEFAULT 250 CHECK (daily_cap BETWEEN 1 AND 100000),
  frequency_days integer NOT NULL DEFAULT 7 CHECK (frequency_days BETWEEN 0 AND 365),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id uuid NOT NULL REFERENCES businesses(id),
  name text NOT NULL,
  template_id uuid NOT NULL REFERENCES whatsapp_templates(id),
  segments text[] NOT NULL,
  coupon_id uuid REFERENCES coupons(id),
  holdout_pct integer NOT NULL DEFAULT 10 CHECK (holdout_pct BETWEEN 0 AND 50),
  frequency_days integer NOT NULL DEFAULT 7 CHECK (frequency_days BETWEEN 0 AND 365),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','sending','done','cancelled')),
  scheduled_at timestamptz,
  resume_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  audience_count integer,
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE campaign_messages (
  id bigserial PRIMARY KEY,
  business_id uuid NOT NULL REFERENCES businesses(id),
  campaign_id uuid NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  customer_id uuid NOT NULL REFERENCES customers(id),
  phone text NOT NULL,
  params jsonb NOT NULL DEFAULT '[]',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','delivered','read','failed','skipped','holdout')),
  error text,
  provider_id text,
  locked_until timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  replied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON campaign_messages (campaign_id, status);
CREATE INDEX ON campaign_messages (provider_id) WHERE provider_id IS NOT NULL;
CREATE INDEX ON campaign_messages (phone);
CREATE INDEX ON campaign_messages (customer_id, created_at);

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
