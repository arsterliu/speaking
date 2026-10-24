CREATE TABLE speaking.course_versions (
  id uuid PRIMARY KEY,
  course_key text NOT NULL,
  engine_version text NOT NULL,
  content_hash text NOT NULL UNIQUE,
  definition jsonb NOT NULL,
  metadata jsonb NOT NULL,
  owner_tenant_id uuid REFERENCES speaking.tenants(id),
  reviewed_by uuid NOT NULL REFERENCES speaking.accounts(id),
  review_note text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION speaking.immutable_course_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Published course versions are immutable'; END; $$;
CREATE TRIGGER course_version_immutable BEFORE UPDATE OR DELETE ON speaking.course_versions
  FOR EACH ROW EXECUTE FUNCTION speaking.immutable_course_version();
CREATE TABLE speaking.tenant_courses (
  tenant_id uuid NOT NULL REFERENCES speaking.tenants(id),
  version_id uuid NOT NULL REFERENCES speaking.course_versions(id),
  status text NOT NULL CHECK (status IN ('active','withdrawn')),
  PRIMARY KEY (tenant_id,version_id)
);
CREATE TABLE speaking.learning_tasks (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES speaking.tenants(id),
  class_id uuid NOT NULL,
  version_id uuid NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','withdrawn')),
  due_at timestamptz,
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,id,class_id,version_id),
  FOREIGN KEY (tenant_id,class_id) REFERENCES speaking.classes(tenant_id,id),
  FOREIGN KEY (tenant_id,version_id) REFERENCES speaking.tenant_courses(tenant_id,version_id)
);
CREATE TABLE speaking.task_recipients (
  tenant_id uuid NOT NULL,
  task_id uuid NOT NULL,
  student_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,task_id,student_id),
  FOREIGN KEY (tenant_id,task_id) REFERENCES speaking.learning_tasks(tenant_id,id),
  FOREIGN KEY (tenant_id,student_id) REFERENCES speaking.student_profiles(tenant_id,membership_id)
);
CREATE TABLE speaking.learning_sessions (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  task_id uuid NOT NULL,
  class_id uuid NOT NULL,
  version_id uuid NOT NULL,
  student_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('starting','active','completed','stopped','failed')),
  start_request uuid NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  state jsonb,
  public_view jsonb,
  lease_id uuid,
  lease_until timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,student_id,start_request),
  FOREIGN KEY (tenant_id,task_id,class_id,version_id) REFERENCES speaking.learning_tasks(tenant_id,id,class_id,version_id),
  FOREIGN KEY (tenant_id,task_id,student_id) REFERENCES speaking.task_recipients(tenant_id,task_id,student_id)
);
CREATE UNIQUE INDEX one_open_learning_session ON speaking.learning_sessions(tenant_id,task_id,student_id) WHERE status IN ('starting','active');
CREATE INDEX learning_history ON speaking.learning_sessions(tenant_id,student_id,started_at DESC);
CREATE TABLE speaking.learning_requests (
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  status text NOT NULL CHECK (status IN ('pending','completed','unknown')),
  PRIMARY KEY (tenant_id,session_id,request_id),
  FOREIGN KEY (tenant_id,session_id) REFERENCES speaking.learning_sessions(tenant_id,id)
);
CREATE TABLE speaking.learning_media (
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  id uuid NOT NULL,
  revision integer NOT NULL,
  mime_type text NOT NULL,
  bytes bytea NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id,session_id,id),
  FOREIGN KEY (tenant_id,session_id) REFERENCES speaking.learning_sessions(tenant_id,id)
);
