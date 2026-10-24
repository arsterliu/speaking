ALTER TABLE speaking.course_publication_state
  ADD COLUMN course_id uuid REFERENCES speaking.authoring_drafts(id);

UPDATE speaking.course_publication_state s SET course_id=p.draft_id
  FROM speaking.course_publications p WHERE p.id=s.publication_id;
ALTER TABLE speaking.course_publication_state ALTER COLUMN course_id SET NOT NULL;

-- Preserve every publication snapshot; only retire older online versions.
WITH latest AS (
  SELECT DISTINCT ON (draft_id) draft_id,id,revision FROM speaking.course_publications
  ORDER BY draft_id,revision DESC
)
UPDATE speaking.course_publication_state s
  SET state='stopped',version=s.version+1,
      reason='已由正式版修订 ' || latest.revision::text || ' 替代，转为历史下线版本。',
      changed_by=NULL,updated_at=now()
  FROM speaking.course_publications p JOIN latest ON latest.draft_id=p.draft_id
  WHERE s.publication_id=p.id AND p.id<>latest.id AND s.state='active';

CREATE FUNCTION speaking.bind_publication_course() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE actual_course uuid;
BEGIN
  SELECT draft_id INTO actual_course FROM speaking.course_publications WHERE id=NEW.publication_id;
  IF actual_course IS NULL THEN
    RAISE EXCEPTION 'publication does not exist' USING ERRCODE='23503';
  END IF;
  IF NEW.course_id IS NOT NULL AND NEW.course_id<>actual_course THEN
    RAISE EXCEPTION 'publication course mismatch' USING ERRCODE='23514';
  END IF;
  NEW.course_id=actual_course;
  RETURN NEW;
END $$;
CREATE TRIGGER publication_course_binding BEFORE INSERT OR UPDATE OF publication_id,course_id
  ON speaking.course_publication_state FOR EACH ROW EXECUTE FUNCTION speaking.bind_publication_course();
CREATE UNIQUE INDEX one_live_publication_per_course
  ON speaking.course_publication_state(course_id) WHERE state='active';
