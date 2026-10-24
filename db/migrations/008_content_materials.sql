-- Materials are independent of published courses. A shared source does not share
-- an institution's preparation, authorship, or learning records.
CREATE TABLE speaking.content_authors (
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,membership_id),
  FOREIGN KEY (tenant_id,membership_id) REFERENCES speaking.memberships(tenant_id,id)
);
CREATE TABLE speaking.materials (
  id uuid PRIMARY KEY,
  owner_tenant_id uuid REFERENCES speaking.tenants(id),
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('text','images','pdf')),
  visibility text NOT NULL CHECK (visibility IN ('platform_internal','platform_shared','tenant_private')),
  state text NOT NULL DEFAULT 'active' CHECK (state IN ('active','retired','revoked','deleted')),
  usage_note text NOT NULL,
  allow_adapt boolean NOT NULL DEFAULT true,
  allow_download boolean NOT NULL DEFAULT false,
  book_title text,
  latest_revision integer NOT NULL DEFAULT 1,
  public_revision integer,
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (created_by,request_id),
  UNIQUE (owner_tenant_id,id),
  CHECK ((owner_tenant_id IS NULL AND visibility IN ('platform_internal','platform_shared')) OR
    (owner_tenant_id IS NOT NULL AND visibility='tenant_private')),
  CHECK (visibility <> 'platform_shared' OR public_revision IS NOT NULL)
);
CREATE TABLE speaking.material_editors (
  tenant_id uuid NOT NULL,
  material_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,material_id,membership_id),
  FOREIGN KEY (tenant_id,material_id) REFERENCES speaking.materials(owner_tenant_id,id),
  FOREIGN KEY (tenant_id,membership_id) REFERENCES speaking.content_authors(tenant_id,membership_id) ON DELETE CASCADE
);
-- Initial deployment keeps blobs in a separate, bounded store table so existing
-- PostgreSQL backup/restore covers source files as well as metadata. Access stays
-- behind the service; a future object-store adapter can retain opaque blob IDs.
CREATE TABLE speaking.material_files (
  id uuid PRIMARY KEY,
  material_id uuid NOT NULL REFERENCES speaking.materials(id),
  upload_revision integer NOT NULL,
  ordinal integer NOT NULL,
  name text NOT NULL,
  mime_type text NOT NULL,
  expected_size integer NOT NULL CHECK (expected_size BETWEEN 1 AND 52428800),
  bytes bytea,
  sha256 text,
  UNIQUE (material_id,upload_revision,ordinal),
  CHECK (bytes IS NULL OR octet_length(bytes)=expected_size)
);
CREATE TABLE speaking.material_revisions (
  material_id uuid NOT NULL REFERENCES speaking.materials(id),
  revision integer NOT NULL,
  page_count integer NOT NULL DEFAULT 0 CHECK (page_count BETWEEN 0 AND 100),
  file_ids jsonb NOT NULL DEFAULT '[]',
  pages jsonb NOT NULL DEFAULT '[]',
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (material_id,revision)
);
CREATE TABLE speaking.material_previews (
  id uuid PRIMARY KEY,
  material_id uuid NOT NULL REFERENCES speaking.materials(id),
  bytes bytea NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 5242880)
);
CREATE TABLE speaking.material_jobs (
  id uuid PRIMARY KEY,
  material_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  request_id uuid NOT NULL,
  selected_pages jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('queued','running','succeeded','partial','failed','canceled','interrupted')),
  reason text,
  lease_id uuid,
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (actor_id,request_id),
  FOREIGN KEY (material_id,revision) REFERENCES speaking.material_revisions(material_id,revision)
);
CREATE UNIQUE INDEX material_one_job ON speaking.material_jobs(material_id) WHERE status IN ('queued','running');
CREATE INDEX material_job_queue ON speaking.material_jobs(status,created_at);
CREATE TABLE speaking.material_selections (
  id uuid PRIMARY KEY,
  owner_tenant_id uuid REFERENCES speaking.tenants(id),
  actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  material_id uuid NOT NULL,
  revision integer NOT NULL,
  page_numbers jsonb NOT NULL,
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (actor_id,request_id),
  FOREIGN KEY (material_id,revision) REFERENCES speaking.material_revisions(material_id,revision)
);
