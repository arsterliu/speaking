-- Draft rehearsals use the student engine without creating learning records.
ALTER TABLE speaking.authoring_previews ADD COLUMN runtime_version text NOT NULL DEFAULT 'limited-text-v1';
ALTER TABLE speaking.authoring_previews ADD COLUMN public_view jsonb;
ALTER TABLE speaking.authoring_previews ADD COLUMN start_request uuid;
ALTER TABLE speaking.authoring_previews ADD COLUMN lease_id uuid;
ALTER TABLE speaking.authoring_previews ADD COLUMN lease_until timestamptz;
CREATE UNIQUE INDEX authoring_preview_start ON speaking.authoring_previews(draft_id,actor_id,start_request);
CREATE TABLE speaking.authoring_preview_requests (
  preview_id uuid NOT NULL REFERENCES speaking.authoring_previews(id), request_id uuid NOT NULL,
  fingerprint text NOT NULL, status text NOT NULL CHECK(status IN ('pending','completed','unknown')),
  PRIMARY KEY(preview_id,request_id)
);
CREATE TABLE speaking.authoring_preview_usage (
  id uuid PRIMARY KEY, preview_id uuid NOT NULL REFERENCES speaking.authoring_previews(id),
  stage text NOT NULL, status text NOT NULL CHECK(status IN ('pending','completed','unknown')),
  metrics jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz
);
CREATE TABLE speaking.authoring_preview_media (
  preview_id uuid PRIMARY KEY REFERENCES speaking.authoring_previews(id), id uuid NOT NULL,
  revision integer NOT NULL, mime_type text NOT NULL, bytes bytea NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE speaking.authoring_preview_feedback (
  preview_id uuid NOT NULL REFERENCES speaking.authoring_previews(id), attempt_id text NOT NULL,
  reference_text text NOT NULL, status text NOT NULL, result jsonb, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(preview_id,attempt_id)
);
