-- Keep a content-free session tombstone so usage reservations remain immutable.
ALTER TABLE speaking.learning_sessions ADD COLUMN content_deleted_at timestamptz;
ALTER TABLE speaking.learning_sessions ADD COLUMN content_delete_reason text
  CHECK (content_delete_reason IN ('retention_expired', 'institution_request'));
CREATE INDEX learning_retention_candidates ON speaking.learning_sessions(started_at, tenant_id)
  WHERE content_deleted_at IS NULL;

ALTER TABLE speaking.audit_events DROP CONSTRAINT audit_actor_required;
ALTER TABLE speaking.audit_events ADD CONSTRAINT audit_actor_required CHECK (
  actor_id IS NOT NULL OR action = 'account.deployment_password_reset'
  OR (action = 'learning.content_deleted' AND tenant_id IS NOT NULL
    AND COALESCE(details->>'reason', '') = 'retention_expired')
);
