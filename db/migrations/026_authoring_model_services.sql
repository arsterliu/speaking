ALTER TABLE speaking.authoring_connections DROP CONSTRAINT authoring_connections_protocol_check;
ALTER TABLE speaking.authoring_connections ADD CONSTRAINT authoring_connections_protocol_check CHECK(protocol IN ('openai-compatible','anthropic','codex'));
ALTER TABLE speaking.authoring_connections ADD COLUMN capability text NOT NULL DEFAULT 'text' CHECK(capability IN ('text','image'));
ALTER TABLE speaking.authoring_connections ADD CONSTRAINT authoring_connections_image_protocol CHECK(capability='text' OR protocol='codex');
ALTER TABLE speaking.authoring_bindings DROP CONSTRAINT authoring_bindings_purpose_check;
ALTER TABLE speaking.authoring_bindings ADD CONSTRAINT authoring_bindings_purpose_check CHECK(purpose IN ('understand','generate','review','image'));
ALTER TABLE speaking.authoring_policy ADD COLUMN image_model_required boolean NOT NULL DEFAULT false;
ALTER TABLE speaking.course_art_jobs ADD COLUMN connection_id uuid REFERENCES speaking.authoring_connections(id);
CREATE TABLE speaking.authoring_image_tests (
  id uuid PRIMARY KEY, connection_id uuid NOT NULL REFERENCES speaking.authoring_connections(id),
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  status text NOT NULL CHECK(status IN ('running','passed','failed','unknown')),
  created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz,
  lease_until timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
);
