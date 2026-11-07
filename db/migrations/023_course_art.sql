CREATE TABLE speaking.course_art_settings (
  draft_id uuid PRIMARY KEY REFERENCES speaking.authoring_drafts(id),
  avatar_kb integer NOT NULL DEFAULT 20 CHECK (avatar_kb BETWEEN 5 AND 100),
  background_kb integer NOT NULL DEFAULT 300 CHECK (background_kb BETWEEN 50 AND 2048)
);
CREATE TABLE speaking.course_art_assets (
  id uuid PRIMARY KEY,
  draft_id uuid NOT NULL REFERENCES speaking.authoring_drafts(id),
  slot_key text NOT NULL,
  fingerprint text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  bytes integer NOT NULL CHECK(bytes > 0),
  width integer NOT NULL,
  height integer NOT NULL,
  kind text NOT NULL CHECK(kind IN ('avatar','background')),
  origin text NOT NULL CHECK(origin IN ('upload','codex')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE speaking.course_art_slots (
  draft_id uuid NOT NULL REFERENCES speaking.authoring_drafts(id),
  slot_key text NOT NULL,
  fingerprint text NOT NULL,
  asset_id uuid REFERENCES speaking.course_art_assets(id),
  skipped boolean NOT NULL DEFAULT false,
  PRIMARY KEY(draft_id,slot_key)
);
CREATE TABLE speaking.course_art_jobs (
  id uuid PRIMARY KEY,
  draft_id uuid NOT NULL REFERENCES speaking.authoring_drafts(id),
  actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  tenant_id uuid REFERENCES speaking.tenants(id),
  revision integer NOT NULL,
  slot_key text NOT NULL,
  fingerprint text NOT NULL,
  status text NOT NULL CHECK(status IN ('queued','running','ready','failed','unknown')),
  asset_id uuid REFERENCES speaking.course_art_assets(id),
  message text,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX course_art_job_active ON speaking.course_art_jobs(draft_id,slot_key) WHERE status IN ('queued','running');
