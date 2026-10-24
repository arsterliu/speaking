-- Upload intent survives page closure. Queue creation and source pinning are
-- transactional; model requests continue through the existing plan worker.
CREATE TABLE speaking.material_course_preparations (
 id uuid PRIMARY KEY,
 material_id uuid NOT NULL REFERENCES speaking.materials(id),
 source_revision integer NOT NULL,
 owner_tenant_id uuid REFERENCES speaking.tenants(id),
 actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
 parse_job_id uuid REFERENCES speaking.material_jobs(id),
 plan_id uuid REFERENCES speaking.authoring_plans(id),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','parsing','planned','blocked')),
 reason text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(material_id,source_revision)
);
CREATE INDEX material_preparation_queue ON speaking.material_course_preparations(created_at) WHERE status IN ('pending','parsing');
