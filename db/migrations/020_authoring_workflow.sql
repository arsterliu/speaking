-- Validated process artifacts; original calls and token accounting stay immutable.
CREATE TABLE speaking.authoring_call_outputs (
  call_id uuid PRIMARY KEY REFERENCES speaking.authoring_calls(id),
  output jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE speaking.authoring_workflow_tests (
  id uuid PRIMARY KEY,
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  connection_id uuid NOT NULL REFERENCES speaking.authoring_connections(id),
  purpose text,
  config_snapshot jsonb NOT NULL,
  source_snapshot jsonb NOT NULL DEFAULT '{}',
  sample_version text NOT NULL DEFAULT 'platform-self-authored-v2',
  budget_id uuid NOT NULL REFERENCES speaking.authoring_token_budgets(id),
  vision boolean NOT NULL,
  status text NOT NULL DEFAULT 'queued',
  stage text NOT NULL DEFAULT 'understand',
  outputs jsonb NOT NULL DEFAULT '{}',
  active_call uuid REFERENCES speaking.authoring_calls(id),
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX authoring_workflow_tests_connection ON speaking.authoring_workflow_tests(connection_id,created_at DESC);
