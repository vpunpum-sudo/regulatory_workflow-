-- Archiving a workflow or screen (reversible): it is hidden from the pickers for new work and cannot
-- be edited, but its published versions, releases and running tasks are untouched. A hard delete is
-- allowed only for an artifact that was never published (see ArtifactService.remove).

ALTER TABLE design.artifacts ADD COLUMN archived_at timestamptz;
ALTER TABLE design.artifacts ADD COLUMN archived_by uuid REFERENCES iam.users(id);
