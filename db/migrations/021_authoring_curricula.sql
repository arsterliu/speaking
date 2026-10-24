-- A curriculum owns its plans and lessons; a material can be reused by many curricula.
CREATE TABLE speaking.authoring_curricula (
  id uuid PRIMARY KEY,
  owner_tenant_id uuid REFERENCES speaking.tenants(id),
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  material_id uuid NOT NULL REFERENCES speaking.materials(id),
  title text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE speaking.authoring_plans ADD COLUMN curriculum_id uuid REFERENCES speaking.authoring_curricula(id);
ALTER TABLE speaking.authoring_jobs ADD COLUMN curriculum_id uuid REFERENCES speaking.authoring_curricula(id);

-- Preserve the historical grouping within each author's workspace. Do not merge
-- different owners' records or change saved plans, revisions, jobs or batches.
INSERT INTO speaking.authoring_curricula(id,owner_tenant_id,created_by,material_id,title,created_at)
SELECT gen_random_uuid(),owner_tenant_id,created_by,material_id,title,created_at FROM (
  SELECT DISTINCT ON(owner_tenant_id,created_by,material_id) * FROM (
    SELECT owner_tenant_id,created_by,material_id,source_snapshot->>'title' AS title,created_at FROM speaking.authoring_plans
    UNION ALL
    SELECT j.owner_tenant_id,j.created_by,s.material_id,j.source_snapshot->>'title',j.created_at
    FROM speaking.authoring_jobs j JOIN speaking.material_selections s ON s.id=j.selection_id WHERE j.operation='create'
  ) sources ORDER BY owner_tenant_id,created_by,material_id,created_at
) historical;
UPDATE speaking.authoring_plans p SET curriculum_id=c.id FROM speaking.authoring_curricula c
WHERE c.owner_tenant_id IS NOT DISTINCT FROM p.owner_tenant_id AND c.created_by=p.created_by AND c.material_id=p.material_id;
UPDATE speaking.authoring_jobs j SET curriculum_id=c.id FROM speaking.material_selections s,speaking.authoring_curricula c
WHERE s.id=j.selection_id AND c.owner_tenant_id IS NOT DISTINCT FROM j.owner_tenant_id AND c.created_by=j.created_by AND c.material_id=s.material_id;
UPDATE speaking.authoring_jobs j SET curriculum_id=p.curriculum_id FROM speaking.authoring_batches b,speaking.authoring_plans p
WHERE j.batch_id=b.id AND b.plan_id=p.id;
ALTER TABLE speaking.authoring_plans ALTER COLUMN curriculum_id SET NOT NULL;
CREATE INDEX authoring_plans_curriculum ON speaking.authoring_plans(curriculum_id,created_at);
CREATE INDEX authoring_jobs_curriculum ON speaking.authoring_jobs(curriculum_id);
