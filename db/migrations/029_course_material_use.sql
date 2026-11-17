-- Permission to use selected material pages in one public course is independent
-- from listing the original material in the shared authoring library.
CREATE TABLE speaking.course_material_uses (
  draft_id uuid NOT NULL REFERENCES speaking.authoring_drafts(id),
  selection_id uuid NOT NULL REFERENCES speaking.material_selections(id),
  scope text NOT NULL CHECK (scope = 'platform_shared'),
  confirmed_by uuid NOT NULL REFERENCES speaking.accounts(id),
  confirmed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (draft_id, selection_id)
);
