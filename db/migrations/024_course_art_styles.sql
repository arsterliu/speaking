ALTER TABLE speaking.course_art_settings
  ADD COLUMN style_id text NOT NULL DEFAULT 'warm-storybook-v1'
  CHECK(style_id IN ('warm-storybook-v1','clean-cartoon-v1','soft-watercolor-v1'));
