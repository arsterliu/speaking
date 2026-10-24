-- A trusted deployment action has no browser actor; keep that distinction in audit.
ALTER TABLE speaking.audit_events ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE speaking.audit_events ADD CONSTRAINT audit_actor_required
  CHECK (actor_id IS NOT NULL OR action = 'account.deployment_password_reset');

CREATE TABLE speaking.classes (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES speaking.tenants(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE TABLE speaking.class_teachers (
  tenant_id uuid NOT NULL,
  class_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, class_id, membership_id),
  FOREIGN KEY (tenant_id, class_id) REFERENCES speaking.classes(tenant_id,id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES speaking.memberships(tenant_id,id)
);
CREATE TABLE speaking.student_profiles (
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  student_number text CHECK (student_number IS NULL OR length(btrim(student_number)) BETWEEN 1 AND 32),
  grade text NOT NULL DEFAULT '' CHECK (length(grade) <= 40),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,membership_id),
  UNIQUE (tenant_id,student_number),
  FOREIGN KEY (tenant_id,membership_id) REFERENCES speaking.memberships(tenant_id,id)
);
CREATE TABLE speaking.class_enrollments (
  tenant_id uuid NOT NULL,
  class_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','removed')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id,class_id,membership_id),
  FOREIGN KEY (tenant_id,class_id) REFERENCES speaking.classes(tenant_id,id),
  FOREIGN KEY (tenant_id,membership_id) REFERENCES speaking.student_profiles(tenant_id,membership_id)
);
CREATE TABLE speaking.recording_authorizations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  student_membership_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose = 'speech_practice'),
  notice_version text NOT NULL,
  source text NOT NULL CHECK (source IN ('guardian','adult_self')),
  evidence_reference text NOT NULL CHECK (length(btrim(evidence_reference)) BETWEEN 1 AND 160),
  granted_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','superseded')),
  recorded_by uuid NOT NULL REFERENCES speaking.accounts(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  revoked_by uuid REFERENCES speaking.accounts(id),
  revoked_at timestamptz,
  revoke_reason text CHECK (revoke_reason IN ('learner_request','guardian_request','record_correction')),
  FOREIGN KEY (tenant_id,student_membership_id) REFERENCES speaking.student_profiles(tenant_id,membership_id),
  UNIQUE (tenant_id,id),
  CHECK (expires_at > granted_at)
);
CREATE UNIQUE INDEX one_active_recording_authorization ON speaking.recording_authorizations (tenant_id,student_membership_id,purpose) WHERE status = 'active';
CREATE TABLE speaking.student_stations (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  class_id uuid NOT NULL,
  student_membership_id uuid NOT NULL,
  teacher_membership_id uuid NOT NULL,
  authorization_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id,class_id) REFERENCES speaking.classes(tenant_id,id),
  FOREIGN KEY (tenant_id,student_membership_id) REFERENCES speaking.student_profiles(tenant_id,membership_id),
  FOREIGN KEY (tenant_id,teacher_membership_id) REFERENCES speaking.memberships(tenant_id,id),
  FOREIGN KEY (tenant_id,authorization_id) REFERENCES speaking.recording_authorizations(tenant_id,id)
);
CREATE INDEX stations_by_tenant ON speaking.student_stations(tenant_id,status);
CREATE INDEX classes_by_tenant ON speaking.classes(tenant_id,status);
CREATE INDEX enrollments_by_student ON speaking.class_enrollments(tenant_id,membership_id,status);
CREATE INDEX assignments_by_teacher ON speaking.class_teachers(tenant_id,membership_id,status);

-- Re-enabling a member, class or service must never revive an old shared-device token.
CREATE FUNCTION speaking.invalidate_student_stations() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'memberships' THEN
    UPDATE speaking.student_stations SET status = 'revoked' WHERE tenant_id = OLD.tenant_id AND (teacher_membership_id = OLD.id OR student_membership_id = OLD.id);
  ELSIF TG_TABLE_NAME = 'membership_roles' THEN
    UPDATE speaking.student_stations SET status = 'revoked' WHERE tenant_id = OLD.tenant_id AND (teacher_membership_id = OLD.membership_id OR student_membership_id = OLD.membership_id);
  ELSIF TG_TABLE_NAME = 'class_teachers' THEN
    UPDATE speaking.student_stations SET status = 'revoked' WHERE tenant_id = OLD.tenant_id AND class_id = OLD.class_id AND teacher_membership_id = OLD.membership_id;
  ELSIF TG_TABLE_NAME = 'class_enrollments' THEN
    UPDATE speaking.student_stations SET status = 'revoked' WHERE tenant_id = OLD.tenant_id AND class_id = OLD.class_id AND student_membership_id = OLD.membership_id;
  ELSIF TG_TABLE_NAME = 'classes' THEN
    UPDATE speaking.student_stations SET status = 'revoked' WHERE tenant_id = OLD.tenant_id AND class_id = OLD.id;
  ELSIF TG_TABLE_NAME = 'tenants' THEN
    UPDATE speaking.student_stations SET status = 'revoked' WHERE tenant_id = OLD.id;
  ELSIF TG_TABLE_NAME = 'recording_authorizations' THEN
    UPDATE speaking.student_stations SET status = 'revoked' WHERE tenant_id = OLD.tenant_id AND authorization_id = OLD.id;
  ELSIF TG_TABLE_NAME = 'accounts' THEN
    UPDATE speaking.student_stations SET status = 'revoked' WHERE teacher_membership_id IN (SELECT id FROM speaking.memberships WHERE user_id = OLD.id) OR student_membership_id IN (SELECT id FROM speaking.memberships WHERE user_id = OLD.id);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER member_stations AFTER UPDATE OF status ON speaking.memberships FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION speaking.invalidate_student_stations();
CREATE TRIGGER role_stations AFTER DELETE ON speaking.membership_roles FOR EACH ROW EXECUTE FUNCTION speaking.invalidate_student_stations();
CREATE TRIGGER teacher_stations AFTER UPDATE OF status OR DELETE ON speaking.class_teachers FOR EACH ROW EXECUTE FUNCTION speaking.invalidate_student_stations();
CREATE TRIGGER enrollment_stations AFTER UPDATE OF status OR DELETE ON speaking.class_enrollments FOR EACH ROW EXECUTE FUNCTION speaking.invalidate_student_stations();
CREATE TRIGGER class_stations AFTER UPDATE OF status ON speaking.classes FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION speaking.invalidate_student_stations();
CREATE TRIGGER tenant_stations AFTER UPDATE OF status, service_until ON speaking.tenants FOR EACH ROW EXECUTE FUNCTION speaking.invalidate_student_stations();
CREATE TRIGGER authorization_stations AFTER UPDATE OF status ON speaking.recording_authorizations FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION speaking.invalidate_student_stations();
CREATE TRIGGER account_stations AFTER UPDATE OF status ON speaking.accounts FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION speaking.invalidate_student_stations();
