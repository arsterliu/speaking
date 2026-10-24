-- Keep the connection used by existing jobs/calls immutable. An edit creates
-- one successor; only the newest configuration is offered for new activation.
ALTER TABLE speaking.authoring_connections
  ADD COLUMN previous_id uuid UNIQUE REFERENCES speaking.authoring_connections(id);
