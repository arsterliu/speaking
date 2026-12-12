ALTER TABLE speaking.learning_tasks ADD COLUMN retain_recordings boolean NOT NULL DEFAULT false;

CREATE TABLE speaking.student_recording_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  retention_days integer NOT NULL CHECK (retention_days BETWEEN 1 AND 30)
);
INSERT INTO speaking.student_recording_policy (retention_days) VALUES (14);

CREATE TABLE speaking.student_recordings (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  session_id uuid NOT NULL,
  attempt_id text NOT NULL,
  turn_revision integer NOT NULL CHECK (turn_revision > 0),
  mime_type text NOT NULL,
  byte_length integer NOT NULL CHECK (byte_length BETWEEN 1 AND 8388608),
  retention_days integer NOT NULL CHECK (retention_days BETWEEN 1 AND 30),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('pending', 'ready', 'deleting', 'deleted')),
  cleanup_at timestamptz,
  deleted_at timestamptz,
  FOREIGN KEY (tenant_id, session_id) REFERENCES speaking.learning_sessions(tenant_id,id),
  UNIQUE (session_id, attempt_id)
);
CREATE UNIQUE INDEX student_recordings_current ON speaking.student_recordings(session_id) WHERE status='ready';
CREATE INDEX student_recordings_cleanup ON speaking.student_recordings(status, cleanup_at, expires_at) WHERE status<>'deleted';
