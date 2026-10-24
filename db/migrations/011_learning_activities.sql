-- Keep legacy task/session identifiers, runtime hashes and reservations intact.
ALTER TABLE speaking.learning_tasks ADD COLUMN publication_id uuid REFERENCES speaking.course_publications(id);
ALTER TABLE speaking.learning_tasks ADD COLUMN assignment_snapshot jsonb;
ALTER TABLE speaking.learning_tasks ADD COLUMN assign_request uuid;
ALTER TABLE speaking.learning_tasks ADD COLUMN assign_hash text;
ALTER TABLE speaking.learning_tasks ADD COLUMN source_task_id uuid;
ALTER TABLE speaking.learning_tasks ADD CONSTRAINT learning_task_source FOREIGN KEY (tenant_id,source_task_id) REFERENCES speaking.learning_tasks(tenant_id,id);
ALTER TABLE speaking.learning_tasks ADD CONSTRAINT learning_task_class UNIQUE (tenant_id,id,class_id);
CREATE UNIQUE INDEX learning_assignment_request ON speaking.learning_tasks(tenant_id,created_by,assign_request) WHERE assign_request IS NOT NULL;

CREATE TABLE speaking.publication_activity_versions (
  publication_id uuid NOT NULL REFERENCES speaking.course_publications(id),
  activity_id text NOT NULL,
  version_id uuid NOT NULL UNIQUE REFERENCES speaking.course_versions(id),
  PRIMARY KEY(publication_id,activity_id)
);
CREATE TRIGGER publication_activity_immutable BEFORE UPDATE OR DELETE ON speaking.publication_activity_versions
  FOR EACH ROW EXECUTE FUNCTION speaking.immutable_course_version();

CREATE TABLE speaking.learning_task_activities (
  tenant_id uuid NOT NULL,
  task_id uuid NOT NULL,
  class_id uuid NOT NULL,
  activity_id text NOT NULL,
  version_id uuid NOT NULL,
  position integer NOT NULL CHECK(position>=0),
  title text NOT NULL,
  minutes integer,
  prerequisites jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY(tenant_id,task_id,activity_id),
  UNIQUE(tenant_id,task_id,class_id,activity_id,version_id),
  UNIQUE(tenant_id,task_id,position),
  FOREIGN KEY(tenant_id,task_id,class_id) REFERENCES speaking.learning_tasks(tenant_id,id,class_id),
  FOREIGN KEY(tenant_id,version_id) REFERENCES speaking.tenant_courses(tenant_id,version_id)
);
INSERT INTO speaking.learning_task_activities(tenant_id,task_id,class_id,activity_id,version_id,position,title)
  SELECT t.tenant_id,t.id,t.class_id,'legacy',t.version_id,0,v.metadata->>'title' FROM speaking.learning_tasks t JOIN speaking.course_versions v ON v.id=t.version_id;
CREATE TRIGGER task_activity_immutable BEFORE UPDATE OR DELETE ON speaking.learning_task_activities
  FOR EACH ROW EXECUTE FUNCTION speaking.immutable_course_version();
ALTER TABLE speaking.learning_sessions ADD COLUMN activity_id text NOT NULL DEFAULT 'legacy';
ALTER TABLE speaking.learning_sessions DROP CONSTRAINT learning_sessions_tenant_id_task_id_class_id_version_id_fkey;
ALTER TABLE speaking.learning_sessions ADD CONSTRAINT learning_session_activity FOREIGN KEY(tenant_id,task_id,class_id,activity_id,version_id)
  REFERENCES speaking.learning_task_activities(tenant_id,task_id,class_id,activity_id,version_id);
DROP INDEX speaking.one_open_learning_session;
CREATE UNIQUE INDEX one_open_learning_session ON speaking.learning_sessions(tenant_id,task_id,student_id,activity_id) WHERE status IN ('starting','active');
CREATE FUNCTION speaking.fixed_learning_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(OLD.tenant_id,OLD.class_id,OLD.version_id,OLD.publication_id,OLD.assignment_snapshot,OLD.source_task_id,OLD.assign_request,OLD.assign_hash)
    IS DISTINCT FROM ROW(NEW.tenant_id,NEW.class_id,NEW.version_id,NEW.publication_id,NEW.assignment_snapshot,NEW.source_task_id,NEW.assign_request,NEW.assign_hash)
    THEN RAISE EXCEPTION 'Assignment scope and version are immutable'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER learning_assignment_fixed BEFORE UPDATE ON speaking.learning_tasks FOR EACH ROW EXECUTE FUNCTION speaking.fixed_learning_assignment();
