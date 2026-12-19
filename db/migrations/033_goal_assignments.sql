-- One request may target several students. Practice results stay with the
-- original activity and session, using the same evidence as ordinary drills.
CREATE TABLE speaking.goal_assignments (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  task_id uuid NOT NULL,
  class_id uuid NOT NULL,
  student_id uuid NOT NULL,
  activity_id text NOT NULL,
  version_id uuid NOT NULL,
  source_session_id uuid NOT NULL,
  role_id text NOT NULL,
  goal_id text NOT NULL,
  variant_id text,
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  request_id uuid NOT NULL,
  request_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, created_by, request_id, student_id),
  FOREIGN KEY (tenant_id, task_id, student_id)
    REFERENCES speaking.task_recipients(tenant_id, task_id, student_id),
  FOREIGN KEY (tenant_id, task_id, class_id, activity_id, version_id)
    REFERENCES speaking.learning_task_activities(tenant_id, task_id, class_id, activity_id, version_id),
  FOREIGN KEY (tenant_id, source_session_id)
    REFERENCES speaking.learning_sessions(tenant_id, id)
);
CREATE INDEX goal_assignments_task_history
  ON speaking.goal_assignments(tenant_id, task_id, created_at DESC, id DESC);
CREATE INDEX goal_assignments_student_history
  ON speaking.goal_assignments(tenant_id, student_id, created_at DESC, id DESC);
