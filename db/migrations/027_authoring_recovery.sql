ALTER TABLE speaking.authoring_connections ADD COLUMN timeout_seconds integer NOT NULL DEFAULT 600 CHECK(timeout_seconds BETWEEN 30 AND 3600);
ALTER TABLE speaking.authoring_calls ADD COLUMN deadline_at timestamptz,
  ADD COLUMN reserved_tokens integer NOT NULL DEFAULT 0 CHECK(reserved_tokens>=0);
-- Keep historical actual usage unknown. A reservation only bounds further work.
UPDATE speaking.authoring_calls SET reserved_tokens=CASE WHEN purpose='generate' THEN 50000 ELSE 20000 END WHERE token_total IS NULL;
UPDATE speaking.authoring_calls SET deadline_at=created_at+interval '3 minutes' WHERE status='running';
