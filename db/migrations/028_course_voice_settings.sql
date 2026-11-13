CREATE TABLE speaking.platform_speech_settings (
  id integer PRIMARY KEY CHECK(id=1), version integer NOT NULL DEFAULT 1,
  default_voice text NOT NULL, enabled_voice_ids jsonb NOT NULL,
  legacy_baseline jsonb NOT NULL, updated_by uuid REFERENCES speaking.accounts(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION speaking.fixed_speech_baseline() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.legacy_baseline IS DISTINCT FROM NEW.legacy_baseline THEN
    RAISE EXCEPTION 'Legacy speech baseline is immutable';
  END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER speech_baseline_immutable BEFORE UPDATE ON speaking.platform_speech_settings
  FOR EACH ROW EXECUTE FUNCTION speaking.fixed_speech_baseline();
CREATE TABLE speaking.authoring_revision_speech (
  draft_id uuid NOT NULL, revision integer NOT NULL,
  profile jsonb NOT NULL, settings jsonb NOT NULL, signature text NOT NULL,
  change_kind text NOT NULL CHECK(change_kind IN ('initial','content','voice','reopen')),
  created_by uuid NOT NULL REFERENCES speaking.accounts(id), created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(draft_id,revision),
  FOREIGN KEY(draft_id,revision) REFERENCES speaking.authoring_revisions(draft_id,revision)
);
CREATE TRIGGER revision_speech_immutable BEFORE UPDATE OR DELETE ON speaking.authoring_revision_speech
  FOR EACH ROW EXECUTE FUNCTION speaking.immutable_course_version();
CREATE TABLE speaking.speech_preview_requests (
  id uuid PRIMARY KEY, actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  tenant_id uuid REFERENCES speaking.tenants(id), draft_id uuid REFERENCES speaking.authoring_drafts(id),
  request_id uuid NOT NULL, fingerprint text NOT NULL, voice_id text NOT NULL, model text NOT NULL,
  service_fingerprint text NOT NULL, sample_version text NOT NULL,
  status text NOT NULL CHECK(status IN ('queued','running','ready','failed','unknown')),
  lease_until timestamptz, dispatched_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz, metrics jsonb NOT NULL DEFAULT '{}', error_code text,
  mime_type text, audio_bytes bytea CHECK(octet_length(audio_bytes)<=2097152), expires_at timestamptz,
  audio_source_id uuid REFERENCES speaking.speech_preview_requests(id) ON DELETE SET NULL,
  UNIQUE(actor_id,request_id)
);
CREATE INDEX speech_preview_cleanup ON speaking.speech_preview_requests(expires_at);
