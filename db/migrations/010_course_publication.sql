CREATE TABLE speaking.content_workflow_permissions (
  id uuid PRIMARY KEY, tenant_id uuid REFERENCES speaking.tenants(id), actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  membership_id uuid, can_review boolean NOT NULL, can_publish boolean NOT NULL,
  UNIQUE NULLS NOT DISTINCT(tenant_id,actor_id),
  CHECK((tenant_id IS NULL)=(membership_id IS NULL)),
  FOREIGN KEY(tenant_id,membership_id) REFERENCES speaking.memberships(tenant_id,id)
);
CREATE TABLE speaking.authoring_draft_editors (
  draft_id uuid NOT NULL REFERENCES speaking.authoring_drafts(id), tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL, PRIMARY KEY(draft_id,membership_id),
  FOREIGN KEY(tenant_id,membership_id) REFERENCES speaking.memberships(tenant_id,id)
);
CREATE TABLE speaking.material_shared_revisions (
  material_id uuid NOT NULL REFERENCES speaking.materials(id), revision integer NOT NULL,
  shared_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(material_id,revision),
  FOREIGN KEY(material_id,revision) REFERENCES speaking.material_revisions(material_id,revision)
);
INSERT INTO speaking.material_shared_revisions(material_id,revision)
  SELECT id,public_revision FROM speaking.materials WHERE public_revision IS NOT NULL;
CREATE TABLE speaking.authoring_reviews (
  id uuid PRIMARY KEY, draft_id uuid NOT NULL, revision integer NOT NULL, owner_tenant_id uuid REFERENCES speaking.tenants(id),
  submitted_by uuid NOT NULL REFERENCES speaking.accounts(id), content_hash text NOT NULL,
  source_snapshot jsonb NOT NULL, previews_snapshot jsonb NOT NULL,
  state text NOT NULL CHECK(state IN ('pending','returned','withdrawn','approved','invalidated','published')),
  submission_note text NOT NULL, decision_note text, decided_by uuid REFERENCES speaking.accounts(id),
  submitted_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz,
  FOREIGN KEY(draft_id,revision) REFERENCES speaking.authoring_revisions(draft_id,revision)
);
CREATE UNIQUE INDEX one_pending_authoring_review ON speaking.authoring_reviews(draft_id) WHERE state='pending';
CREATE TABLE speaking.course_publications (
  id uuid PRIMARY KEY, draft_id uuid NOT NULL, revision integer NOT NULL, review_id uuid NOT NULL REFERENCES speaking.authoring_reviews(id),
  owner_tenant_id uuid REFERENCES speaking.tenants(id), selection_id uuid NOT NULL REFERENCES speaking.material_selections(id),
  visibility text NOT NULL CHECK(visibility IN ('platform_shared','tenant_private')),
  snapshot jsonb NOT NULL, content_hash text NOT NULL, published_by uuid NOT NULL REFERENCES speaking.accounts(id),
  published_at timestamptz NOT NULL DEFAULT now(), UNIQUE(draft_id,revision),
  CHECK((owner_tenant_id IS NULL)=(visibility='platform_shared')),
  FOREIGN KEY(draft_id,revision) REFERENCES speaking.authoring_revisions(draft_id,revision)
);
CREATE TRIGGER course_publication_immutable BEFORE UPDATE OR DELETE ON speaking.course_publications
  FOR EACH ROW EXECUTE FUNCTION speaking.immutable_course_version();
CREATE TABLE speaking.course_publication_state (
  publication_id uuid PRIMARY KEY REFERENCES speaking.course_publications(id),
  state text NOT NULL DEFAULT 'active' CHECK(state IN ('active','stopped','revoked')),
  version integer NOT NULL DEFAULT 1, reason text, changed_by uuid REFERENCES speaking.accounts(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE speaking.content_workflow_events (
  id uuid PRIMARY KEY, tenant_id uuid REFERENCES speaking.tenants(id), actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  request_id uuid NOT NULL, action text NOT NULL, fingerprint text NOT NULL, draft_id uuid REFERENCES speaking.authoring_drafts(id),
  publication_id uuid REFERENCES speaking.course_publications(id), details jsonb NOT NULL DEFAULT '{}', response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(actor_id,request_id)
);
