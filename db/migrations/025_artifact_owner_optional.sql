-- Editing a workflow or screen needs only the workflow_designer role; an owner team is no longer
-- required. Existing artifacts keep their owner team (it is only informational now), new ones may
-- have none. The org unit stays: it is the data boundary between org units (AT-31), taken from the
-- creator's own org unit when no team is given.

ALTER TABLE design.artifacts ALTER COLUMN owner_team_id DROP NOT NULL;
