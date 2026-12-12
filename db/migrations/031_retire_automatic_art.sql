-- Stop application workers before upgrading. Keep completed jobs and provenance.
SET LOCAL lock_timeout = '5s';
LOCK TABLE speaking.course_art_jobs, speaking.curriculum_art_settings,
  speaking.authoring_drafts IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM speaking.course_art_jobs WHERE automatic AND status='running') THEN
    RAISE EXCEPTION 'Stop and reconcile running automatic artwork jobs before migration'
      USING ERRCODE='55006';
  END IF;
END $$;
UPDATE speaking.course_art_jobs SET status='failed',
  message='自动生图已退役，请明确选择手动生成。', updated_at=now()
  WHERE automatic AND status='queued';
ALTER TABLE speaking.course_art_jobs ADD CONSTRAINT manual_art_dispatch_only
  CHECK (NOT automatic OR status NOT IN ('queued','running'));
DROP INDEX speaking.course_art_auto_once;
DROP INDEX speaking.authoring_drafts_curriculum_art;
ALTER TABLE speaking.authoring_drafts DROP COLUMN art_checked_at;
ALTER TABLE speaking.curriculum_art_settings DROP COLUMN enabled;
ALTER TABLE speaking.course_art_jobs DROP COLUMN automatic_disabled;
