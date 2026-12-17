-- Sub-workflow step (FR-WF-10): an instance started by another instance's step. The parent token
-- waits at the step until the child ends; the link is how the child's end finds it.
ALTER TABLE rt.instances
  ADD COLUMN parent_instance_id uuid REFERENCES rt.instances(id),
  ADD COLUMN parent_token_id    uuid REFERENCES rt.tokens(id);
CREATE INDEX instances_parent_idx ON rt.instances (parent_instance_id) WHERE parent_instance_id IS NOT NULL;
