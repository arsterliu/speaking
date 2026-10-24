CREATE TABLE speaking.authoring_connections (
  id uuid PRIMARY KEY, name text NOT NULL, protocol text NOT NULL CHECK(protocol IN ('openai-compatible','anthropic')),
  base_url text NOT NULL, model text NOT NULL, vision boolean NOT NULL DEFAULT false,
  credential jsonb NOT NULL, revoked boolean NOT NULL DEFAULT false, created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE speaking.authoring_bindings (
  purpose text PRIMARY KEY CHECK(purpose IN ('understand','generate','review')),
  connection_id uuid NOT NULL REFERENCES speaking.authoring_connections(id), activated_by uuid NOT NULL REFERENCES speaking.accounts(id),
  activated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE speaking.authoring_policy (
  id integer PRIMARY KEY CHECK(id=1), enabled boolean NOT NULL DEFAULT false,
  monthly_calls integer NOT NULL DEFAULT 100 CHECK(monthly_calls BETWEEN 1 AND 10000),
  monthly_reservation numeric NOT NULL DEFAULT 10 CHECK(monthly_reservation BETWEEN 0.01 AND 10000),
  call_reservation numeric NOT NULL DEFAULT 0.1 CHECK(call_reservation BETWEEN 0.001 AND 100),
  version integer NOT NULL DEFAULT 1
);
INSERT INTO speaking.authoring_policy(id) VALUES(1);
CREATE TABLE speaking.authoring_calls (
  id uuid PRIMARY KEY, connection_id uuid NOT NULL REFERENCES speaking.authoring_connections(id), purpose text NOT NULL,
  job_id uuid, tenant_id uuid REFERENCES speaking.tenants(id), actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  status text NOT NULL CHECK(status IN ('running','succeeded','invalid','unknown')),
  reserved_cny numeric NOT NULL, actual_cny numeric, tokens jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE TABLE speaking.authoring_validations (
  connection_id uuid NOT NULL REFERENCES speaking.authoring_connections(id), purpose text NOT NULL,
  call_id uuid NOT NULL REFERENCES speaking.authoring_calls(id), passed boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(connection_id,purpose)
);
CREATE TABLE speaking.authoring_jobs (
  id uuid PRIMARY KEY, owner_tenant_id uuid REFERENCES speaking.tenants(id), created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  request_id uuid NOT NULL, fingerprint text NOT NULL, selection_id uuid NOT NULL REFERENCES speaking.material_selections(id),
  source_snapshot jsonb NOT NULL, requirements jsonb NOT NULL, config_snapshot jsonb NOT NULL,
  operation text NOT NULL CHECK(operation IN ('create','revise')), target_draft_id uuid, base_revision integer, target_activity text,
  status text NOT NULL DEFAULT 'queued', stage text NOT NULL DEFAULT 'understand', outputs jsonb NOT NULL DEFAULT '{}',
  reason text, lease_until timestamptz, claim_id uuid, active_call uuid REFERENCES speaking.authoring_calls(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(created_by,request_id)
);
CREATE INDEX authoring_jobs_queue ON speaking.authoring_jobs(status,created_at);
CREATE TABLE speaking.authoring_drafts (
  id uuid PRIMARY KEY, owner_tenant_id uuid REFERENCES speaking.tenants(id), created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  selection_id uuid NOT NULL REFERENCES speaking.material_selections(id), revision integer NOT NULL DEFAULT 1,
  approval text NOT NULL DEFAULT 'unreviewed', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE speaking.authoring_revisions (
  draft_id uuid NOT NULL REFERENCES speaking.authoring_drafts(id), revision integer NOT NULL, job_id uuid NOT NULL REFERENCES speaking.authoring_jobs(id),
  proposal jsonb NOT NULL, review jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(draft_id,revision)
);
CREATE TABLE speaking.authoring_previews (
  id uuid PRIMARY KEY, draft_id uuid NOT NULL REFERENCES speaking.authoring_drafts(id), revision integer NOT NULL,
  activity_id text NOT NULL, actor_id uuid NOT NULL REFERENCES speaking.accounts(id), state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(draft_id,revision) REFERENCES speaking.authoring_revisions(draft_id,revision)
);

