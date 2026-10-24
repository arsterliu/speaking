CREATE TABLE speaking.course_issues (
  id uuid PRIMARY KEY,
  publication_id uuid NOT NULL REFERENCES speaking.course_publications(id),
  origin_tenant_id uuid REFERENCES speaking.tenants(id),
  handler_tenant_id uuid REFERENCES speaking.tenants(id),
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  activity_id text,
  category text NOT NULL CHECK(category IN ('material','goals','interaction','feedback')),
  title text NOT NULL,
  reproduction text NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK(state IN ('open','in_progress','awaiting_verification','resolved','no_change')),
  version integer NOT NULL DEFAULT 1,
  claimed_by uuid REFERENCES speaking.accounts(id),
  needs_evidence boolean NOT NULL DEFAULT false,
  resolution_kind text CHECK(resolution_kind IN ('revision','explanation')),
  resolution_note text,
  replacement_publication_id uuid REFERENCES speaking.course_publications(id),
  revision_draft_id uuid REFERENCES speaking.authoring_drafts(id),
  revision_job_id uuid REFERENCES speaking.authoring_jobs(id),
  verified_by uuid REFERENCES speaking.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX course_issue_queue ON speaking.course_issues(handler_tenant_id,state,updated_at);
CREATE INDEX course_issue_origin ON speaking.course_issues(origin_tenant_id,updated_at);
CREATE FUNCTION speaking.fixed_course_issue_scope() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(OLD.publication_id,OLD.origin_tenant_id,OLD.handler_tenant_id,OLD.created_by,OLD.activity_id,OLD.category,OLD.title,OLD.reproduction)
    IS DISTINCT FROM ROW(NEW.publication_id,NEW.origin_tenant_id,NEW.handler_tenant_id,NEW.created_by,NEW.activity_id,NEW.category,NEW.title,NEW.reproduction)
    THEN RAISE EXCEPTION 'Issue context and routing are immutable'; END IF;
  RETURN NEW;
END; $$;
CREATE TRIGGER course_issue_scope_fixed BEFORE UPDATE ON speaking.course_issues FOR EACH ROW EXECUTE FUNCTION speaking.fixed_course_issue_scope();
CREATE TABLE speaking.course_issue_events (
  id uuid PRIMARY KEY,
  issue_id uuid NOT NULL REFERENCES speaking.course_issues(id),
  actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  request_id uuid NOT NULL,
  fingerprint text NOT NULL,
  action text NOT NULL,
  version integer NOT NULL,
  side text NOT NULL CHECK(side IN ('reporter','handler')),
  note text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(actor_id,request_id),
  UNIQUE(issue_id,version)
);
CREATE TRIGGER course_issue_event_immutable BEFORE UPDATE OR DELETE ON speaking.course_issue_events FOR EACH ROW EXECUTE FUNCTION speaking.immutable_course_version();
CREATE TABLE speaking.course_issue_reads (
  issue_id uuid NOT NULL REFERENCES speaking.course_issues(id),
  actor_id uuid NOT NULL REFERENCES speaking.accounts(id),
  version integer NOT NULL,
  PRIMARY KEY(issue_id,actor_id)
);
CREATE TABLE speaking.course_revision_links (
  id uuid PRIMARY KEY,
  issue_id uuid NOT NULL REFERENCES speaking.course_issues(id),
  base_publication_id uuid NOT NULL REFERENCES speaking.course_publications(id),
  draft_id uuid REFERENCES speaking.authoring_drafts(id),
  job_id uuid REFERENCES speaking.authoring_jobs(id),
  created_by uuid NOT NULL REFERENCES speaking.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK((draft_id IS NULL)<>(job_id IS NULL))
);
CREATE TRIGGER course_revision_link_immutable BEFORE UPDATE OR DELETE ON speaking.course_revision_links FOR EACH ROW EXECUTE FUNCTION speaking.immutable_course_version();
