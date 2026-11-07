CREATE TABLE speaking.curriculum_art_settings (
  curriculum_id uuid PRIMARY KEY REFERENCES speaking.authoring_curricula(id),
  enabled boolean NOT NULL DEFAULT false,
  style_id text NOT NULL DEFAULT 'warm-storybook-v1'
    CHECK(style_id IN ('warm-storybook-v1','clean-cartoon-v1','soft-watercolor-v1')),
  avatar_kb integer NOT NULL DEFAULT 20 CHECK(avatar_kb BETWEEN 5 AND 100),
  background_kb integer NOT NULL DEFAULT 300 CHECK(background_kb BETWEEN 50 AND 2048),
  version integer NOT NULL DEFAULT 1,
  actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE speaking.authoring_drafts ADD COLUMN curriculum_id uuid REFERENCES speaking.authoring_curricula(id);
ALTER TABLE speaking.authoring_drafts ADD COLUMN art_checked_at timestamptz;
UPDATE speaking.authoring_drafts d SET curriculum_id=j.curriculum_id
FROM speaking.authoring_jobs j WHERE j.target_draft_id=d.id AND j.operation='create';
INSERT INTO speaking.curriculum_art_settings(curriculum_id,actor_id,style_id,avatar_kb,background_kb)
SELECT c.id,c.created_by,
  coalesce((SELECT s.style_id FROM speaking.authoring_drafts d JOIN speaking.course_art_settings s ON s.draft_id=d.id WHERE d.curriculum_id=c.id ORDER BY d.updated_at DESC,d.id LIMIT 1),'warm-storybook-v1'),
  greatest(20,coalesce((SELECT max(s.avatar_kb) FROM speaking.authoring_drafts d JOIN speaking.course_art_settings s ON s.draft_id=d.id WHERE d.curriculum_id=c.id),20)),
  greatest(300,coalesce((SELECT max(s.background_kb) FROM speaking.authoring_drafts d JOIN speaking.course_art_settings s ON s.draft_id=d.id WHERE d.curriculum_id=c.id),300))
FROM speaking.authoring_curricula c;
-- Preserve reviewed versions before any later change to the parent settings.
INSERT INTO speaking.course_art_settings(draft_id,style_id,avatar_kb,background_kb)
SELECT d.id,'warm-storybook-v1',20,300 FROM speaking.authoring_drafts d
JOIN speaking.curriculum_art_settings s ON s.curriculum_id=d.curriculum_id
WHERE d.approval IN ('pending','approved','published') ON CONFLICT(draft_id) DO NOTHING;
ALTER TABLE speaking.course_art_jobs ADD COLUMN automatic boolean NOT NULL DEFAULT false;
ALTER TABLE speaking.course_art_jobs ADD COLUMN automatic_disabled boolean NOT NULL DEFAULT false;
ALTER TABLE speaking.course_art_jobs ADD COLUMN provider_started_at timestamptz;
CREATE UNIQUE INDEX course_art_auto_once ON speaking.course_art_jobs(draft_id,fingerprint) WHERE automatic;
CREATE INDEX authoring_drafts_curriculum_art ON speaking.authoring_drafts(curriculum_id,art_checked_at);
