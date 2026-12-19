-- Local provenance for a transferred revision. No provider job is queued.
ALTER TABLE speaking.authoring_jobs DROP CONSTRAINT authoring_jobs_operation_check;
ALTER TABLE speaking.authoring_jobs ADD CHECK(operation IN ('create','revise','import'));
ALTER TABLE speaking.authoring_curricula ADD COLUMN package_source uuid,
  ADD COLUMN package_state jsonb NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX curriculum_package_source ON speaking.authoring_curricula(owner_tenant_id, package_source)
  NULLS NOT DISTINCT WHERE package_source IS NOT NULL;
ALTER TABLE speaking.course_art_assets ADD COLUMN archived boolean NOT NULL DEFAULT false;
