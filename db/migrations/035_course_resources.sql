-- Existing rows remain readable without any cloud credentials. Uploading is
-- never part of a schema migration.
CREATE TABLE speaking.course_resources (
  id uuid PRIMARY KEY,
  owner_tenant_id uuid REFERENCES speaking.tenants(id),
  kind text NOT NULL CHECK (kind IN ('original','preview','avatar','background','speech')),
  object_key text NOT NULL UNIQUE,
  mime_type text NOT NULL,
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 52428800),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','ready','deleting')),
  speech_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind='speech')=(speech_key IS NOT NULL)),
  CHECK (speech_key IS NULL OR speech_key ~ '^[a-f0-9]{64}$')
);
CREATE UNIQUE INDEX course_resource_speech ON speaking.course_resources(speech_key)
  WHERE state='ready' AND speech_key IS NOT NULL;
CREATE INDEX course_resource_cleanup ON speaking.course_resources(state,created_at);
ALTER TABLE speaking.material_files
  ADD COLUMN resource_id uuid REFERENCES speaking.course_resources(id),
  ADD CONSTRAINT material_file_one_source CHECK (bytes IS NULL OR resource_id IS NULL);
ALTER TABLE speaking.material_previews
  ALTER COLUMN bytes DROP NOT NULL,
  ADD COLUMN resource_id uuid REFERENCES speaking.course_resources(id),
  ADD CONSTRAINT material_preview_one_source CHECK ((bytes IS NULL) <> (resource_id IS NULL));
ALTER TABLE speaking.course_art_assets ADD COLUMN resource_id uuid REFERENCES speaking.course_resources(id);
CREATE INDEX material_files_resource ON speaking.material_files(resource_id);
CREATE INDEX material_previews_resource ON speaking.material_previews(resource_id);
CREATE INDEX course_art_resource ON speaking.course_art_assets(resource_id);
