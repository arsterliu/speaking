CREATE TABLE speaking.authoring_plans (
  id uuid PRIMARY KEY, owner_tenant_id uuid REFERENCES speaking.tenants(id),
  created_by uuid NOT NULL REFERENCES speaking.accounts(id), request_id uuid NOT NULL, fingerprint text NOT NULL,
  material_id uuid NOT NULL REFERENCES speaking.materials(id), source_snapshot jsonb NOT NULL,
  requirements jsonb NOT NULL, revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(created_by,request_id)
);
CREATE TABLE speaking.authoring_plan_jobs (
  id uuid PRIMARY KEY, plan_id uuid NOT NULL REFERENCES speaking.authoring_plans(id),
  actor_id uuid NOT NULL REFERENCES speaking.accounts(id), request_id uuid NOT NULL, fingerprint text NOT NULL,
  base_revision integer NOT NULL DEFAULT 0, feedback text NOT NULL DEFAULT '',
  config_snapshot jsonb NOT NULL, limits jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued', stage text NOT NULL DEFAULT 'scan', cursor integer NOT NULL DEFAULT 0,
  outputs jsonb NOT NULL DEFAULT '{}', reason text, claim_id uuid, lease_until timestamptz,
  active_call uuid REFERENCES speaking.authoring_calls(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_id,request_id)
);
CREATE INDEX authoring_plan_queue ON speaking.authoring_plan_jobs(status,created_at);
CREATE TABLE speaking.authoring_plan_revisions (
  plan_id uuid NOT NULL REFERENCES speaking.authoring_plans(id), revision integer NOT NULL,
  job_id uuid NOT NULL REFERENCES speaking.authoring_plan_jobs(id), proposal jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(plan_id,revision)
);
CREATE TABLE speaking.authoring_batches (
  id uuid PRIMARY KEY, plan_id uuid NOT NULL, plan_revision integer NOT NULL,
  owner_tenant_id uuid REFERENCES speaking.tenants(id), created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  request_id uuid NOT NULL, fingerprint text NOT NULL, plan_snapshot jsonb NOT NULL,
  requirements jsonb NOT NULL, config_snapshot jsonb NOT NULL, limits jsonb NOT NULL,
  state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','canceled')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(plan_id,plan_revision) REFERENCES speaking.authoring_plan_revisions(plan_id,revision),
  UNIQUE(created_by,request_id)
);
ALTER TABLE speaking.authoring_jobs ADD COLUMN batch_id uuid REFERENCES speaking.authoring_batches(id);
CREATE TABLE speaking.authoring_batch_courses (
  batch_id uuid NOT NULL REFERENCES speaking.authoring_batches(id), lesson_id text NOT NULL,
  ordinal integer NOT NULL, lesson jsonb NOT NULL, context_hash text NOT NULL,
  job_id uuid NOT NULL REFERENCES speaking.authoring_jobs(id),
  disposition text NOT NULL CHECK(disposition IN ('generated','reused','kept')),
  PRIMARY KEY(batch_id,lesson_id)
);
CREATE TABLE speaking.authoring_batch_operations (
  actor_id uuid NOT NULL REFERENCES speaking.accounts(id), request_id uuid NOT NULL,
  fingerprint text NOT NULL, response jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(actor_id,request_id)
);
ALTER TABLE speaking.authoring_calls ADD COLUMN plan_job_id uuid REFERENCES speaking.authoring_plan_jobs(id);
ALTER TABLE speaking.authoring_calls ADD COLUMN batch_id uuid REFERENCES speaking.authoring_batches(id);
ALTER TABLE speaking.authoring_calls ADD CONSTRAINT authoring_call_group CHECK(plan_job_id IS NULL OR batch_id IS NULL);
CREATE INDEX authoring_calls_plan ON speaking.authoring_calls(plan_job_id);
CREATE INDEX authoring_calls_batch ON speaking.authoring_calls(batch_id);
ALTER TABLE speaking.authoring_policy ADD COLUMN plan_max_calls integer NOT NULL DEFAULT 40 CHECK(plan_max_calls BETWEEN 2 AND 120);
ALTER TABLE speaking.authoring_policy ADD COLUMN plan_reservation numeric NOT NULL DEFAULT 4 CHECK(plan_reservation BETWEEN 0.01 AND 1000);
ALTER TABLE speaking.authoring_policy ADD COLUMN batch_max_courses integer NOT NULL DEFAULT 10 CHECK(batch_max_courses BETWEEN 1 AND 20);
ALTER TABLE speaking.authoring_policy ADD COLUMN batch_max_calls integer NOT NULL DEFAULT 60 CHECK(batch_max_calls BETWEEN 3 AND 200);
ALTER TABLE speaking.authoring_policy ADD COLUMN batch_reservation numeric NOT NULL DEFAULT 6 CHECK(batch_reservation BETWEEN 0.01 AND 1000);
ALTER TABLE speaking.authoring_policy ADD COLUMN batch_concurrency integer NOT NULL DEFAULT 2 CHECK(batch_concurrency BETWEEN 1 AND 4);
CREATE FUNCTION speaking.prevent_plan_revision_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Plan revisions are immutable'; END;
$$;
CREATE TRIGGER immutable_authoring_plan_revision BEFORE UPDATE OR DELETE ON speaking.authoring_plan_revisions
  FOR EACH ROW EXECUTE FUNCTION speaking.prevent_plan_revision_change();
