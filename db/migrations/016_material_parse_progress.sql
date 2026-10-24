ALTER TABLE speaking.material_revisions DROP CONSTRAINT material_revisions_page_count_check;
ALTER TABLE speaking.material_revisions ADD CONSTRAINT material_revisions_page_count_check CHECK(page_count BETWEEN 0 AND 500);
ALTER TABLE speaking.material_jobs
 ADD COLUMN target_pages jsonb,
 ADD COLUMN completed_pages jsonb NOT NULL DEFAULT '[]',
 ADD COLUMN failed_pages jsonb NOT NULL DEFAULT '[]',
 ADD COLUMN run_by uuid REFERENCES speaking.accounts(id);
-- Keep the original selected_pages immutable for request idempotency. Legacy
-- incomplete jobs cannot safely infer which carried-over pages were re-extracted.
UPDATE speaking.material_jobs j SET target_pages=CASE WHEN jsonb_array_length(j.selected_pages)>0 THEN j.selected_pages
 WHEN r.page_count>0 THEN (SELECT jsonb_agg(n ORDER BY n) FROM generate_series(1,r.page_count) n) ELSE NULL END
 FROM speaking.material_revisions r WHERE r.material_id=j.material_id AND r.revision=j.revision;
UPDATE speaking.material_jobs SET completed_pages=target_pages WHERE status='succeeded' AND target_pages IS NOT NULL;
