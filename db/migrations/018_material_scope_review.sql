ALTER TABLE speaking.material_course_preparations
 ADD COLUMN review_pages boolean NOT NULL DEFAULT false,
 ADD COLUMN excluded_pages jsonb NOT NULL DEFAULT '[]';
ALTER TABLE speaking.material_course_preparations DROP CONSTRAINT material_course_preparations_status_check;
ALTER TABLE speaking.material_course_preparations ADD CONSTRAINT material_course_preparations_status_check
 CHECK(status IN ('pending','parsing','awaiting_pages','planned','blocked'));
