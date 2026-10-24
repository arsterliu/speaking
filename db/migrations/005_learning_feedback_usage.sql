CREATE TABLE speaking.service_periods (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES speaking.tenants(id),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  enabled boolean NOT NULL DEFAULT true,
  practice_limit integer NOT NULL CHECK (practice_limit BETWEEN 0 AND 1000000),
  assessment_limit integer NOT NULL CHECK (assessment_limit BETWEEN 0 AND 1000000),
  call_limit integer NOT NULL CHECK (call_limit BETWEEN 0 AND 10000000),
  UNIQUE (tenant_id,id)
);
CREATE TABLE speaking.service_reservations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  period_id uuid NOT NULL,
  session_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('practice','assessment','call')),
  operation_key text NOT NULL,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','consumed','unknown')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,kind,operation_key),
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,period_id) REFERENCES speaking.service_periods(tenant_id,id),
  FOREIGN KEY (tenant_id,session_id) REFERENCES speaking.learning_sessions(tenant_id,id)
);
CREATE INDEX service_period_usage ON speaking.service_reservations(tenant_id,period_id,kind);
CREATE TABLE speaking.provider_usage (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  reservation_id uuid NOT NULL,
  provider text NOT NULL,
  stage text NOT NULL,
  model text NOT NULL,
  status text NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown','responded')),
  metrics jsonb NOT NULL DEFAULT '{}',
  reserved_cny numeric(14,8),
  estimated_cny numeric(14,8),
  price_basis text,
  actual_cny numeric(14,8) CHECK (actual_cny >= 0),
  bill_reference text,
  reconciled_by uuid REFERENCES speaking.accounts(id),
  reconciled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (reservation_id),
  FOREIGN KEY (tenant_id,reservation_id) REFERENCES speaking.service_reservations(tenant_id,id),
  FOREIGN KEY (tenant_id,session_id) REFERENCES speaking.learning_sessions(tenant_id,id)
);
CREATE INDEX provider_usage_history ON speaking.provider_usage(tenant_id,created_at DESC);
CREATE TABLE speaking.learning_assessments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  attempt_id text NOT NULL,
  reference_text text NOT NULL,
  original_text text NOT NULL,
  score_version text NOT NULL,
  fingerprint text NOT NULL,
  reservation_id uuid NOT NULL,
  usage_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','succeeded','unassessable','unknown')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  UNIQUE (tenant_id,session_id,attempt_id),
  FOREIGN KEY (tenant_id,session_id) REFERENCES speaking.learning_sessions(tenant_id,id),
  FOREIGN KEY (tenant_id,reservation_id) REFERENCES speaking.service_reservations(tenant_id,id),
  FOREIGN KEY (tenant_id,usage_id) REFERENCES speaking.provider_usage(tenant_id,id)
);
