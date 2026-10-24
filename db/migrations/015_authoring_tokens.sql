-- A stable course budget survives revisions, retries and publication updates.
ALTER TABLE speaking.authoring_policy ADD COLUMN default_token_budget integer NOT NULL DEFAULT 500000 CHECK(default_token_budget BETWEEN 1 AND 1000000000);
CREATE TABLE speaking.authoring_token_budgets (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK(kind IN ('course','plan','test')),
  owner_tenant_id uuid REFERENCES speaking.tenants(id),
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  token_limit integer NOT NULL CHECK(token_limit BETWEEN 1 AND 1000000000),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE speaking.authoring_drafts ADD COLUMN budget_id uuid REFERENCES speaking.authoring_token_budgets(id);
ALTER TABLE speaking.authoring_jobs ADD COLUMN budget_id uuid REFERENCES speaking.authoring_token_budgets(id);
ALTER TABLE speaking.authoring_plans ADD COLUMN budget_id uuid REFERENCES speaking.authoring_token_budgets(id);
ALTER TABLE speaking.authoring_calls ADD COLUMN budget_id uuid REFERENCES speaking.authoring_token_budgets(id), ADD COLUMN token_total bigint CHECK(token_total>=0), ADD COLUMN token_source text CHECK(token_source IN ('provider','reconciled'));
INSERT INTO speaking.authoring_token_budgets(id,kind,owner_tenant_id,created_by,token_limit)
 SELECT id,'course',owner_tenant_id,created_by,500000 FROM speaking.authoring_drafts;
UPDATE speaking.authoring_drafts SET budget_id=id;
UPDATE speaking.authoring_jobs SET budget_id=target_draft_id WHERE target_draft_id IS NOT NULL;
INSERT INTO speaking.authoring_token_budgets(id,kind,owner_tenant_id,created_by,token_limit)
 SELECT id,'course',owner_tenant_id,created_by,500000 FROM speaking.authoring_jobs WHERE budget_id IS NULL;
UPDATE speaking.authoring_jobs SET budget_id=id WHERE budget_id IS NULL;
INSERT INTO speaking.authoring_token_budgets(id,kind,owner_tenant_id,created_by,token_limit)
 SELECT id,'plan',owner_tenant_id,created_by,500000 FROM speaking.authoring_plans;
UPDATE speaking.authoring_plans SET budget_id=id;
UPDATE speaking.authoring_calls c SET budget_id=j.budget_id FROM speaking.authoring_jobs j WHERE c.job_id=j.id;
UPDATE speaking.authoring_calls c SET budget_id=p.budget_id FROM speaking.authoring_plan_jobs j JOIN speaking.authoring_plans p ON p.id=j.plan_id WHERE c.plan_job_id=j.id;
INSERT INTO speaking.authoring_token_budgets(id,kind,owner_tenant_id,created_by,token_limit)
 SELECT id,'test',tenant_id,actor_id,500000 FROM speaking.authoring_calls WHERE budget_id IS NULL;
UPDATE speaking.authoring_calls SET budget_id=id WHERE budget_id IS NULL;
UPDATE speaking.authoring_calls SET token_total=(tokens->>'input')::bigint+(tokens->>'output')::bigint,token_source='provider'
 WHERE jsonb_typeof(tokens->'input')='number' AND jsonb_typeof(tokens->'output')='number'
 AND (tokens->>'input') ~ '^[0-9]+$' AND (tokens->>'output') ~ '^[0-9]+$';
ALTER TABLE speaking.authoring_jobs ALTER COLUMN budget_id SET NOT NULL;
ALTER TABLE speaking.authoring_plans ALTER COLUMN budget_id SET NOT NULL;
ALTER TABLE speaking.authoring_calls ALTER COLUMN budget_id SET NOT NULL;
-- Legacy currency columns are retained for historical records only.
ALTER TABLE speaking.authoring_calls ALTER COLUMN reserved_cny SET DEFAULT 0;
CREATE INDEX authoring_calls_budget ON speaking.authoring_calls(budget_id);
