-- Phase 2: task inbox (FR-TASK). Work management sits beside the engine: the engine creates and
-- completes tasks; claims, delegation, re-routing and comments live in schema "work".

ALTER TABLE rt.tasks ADD COLUMN assignee_team text;
CREATE INDEX tasks_open_team ON rt.tasks (assignee_team, due_at) WHERE status = 'open';

CREATE SCHEMA work;

-- Who is working on a task now. No row = in the team queue.
CREATE TABLE work.claims (
  task_id       uuid PRIMARY KEY REFERENCES rt.tasks(id),
  user_id       uuid NOT NULL REFERENCES iam.users(id),
  claimed_at    timestamptz NOT NULL DEFAULT now(),
  delegated_by  uuid REFERENCES iam.users(id)
);
CREATE INDEX claims_user ON work.claims (user_id);

-- Task moved to another team by an administrator.
CREATE TABLE work.routing (
  task_id      uuid PRIMARY KEY REFERENCES rt.tasks(id),
  team_key     text NOT NULL REFERENCES iam.teams(key),
  routed_by    uuid NOT NULL REFERENCES iam.users(id),
  reason       text NOT NULL,
  routed_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE work.comments (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id     uuid NOT NULL REFERENCES rt.tasks(id),
  author_id   uuid NOT NULL REFERENCES iam.users(id),
  body        text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comments_task ON work.comments (task_id, created_at);

-- Effective team = re-routed team, else the node's team.
CREATE VIEW work.open_tasks AS
SELECT t.id, t.instance_id, t.node_id, t.due_at, t.sla_state, t.created_at,
       coalesce(r.team_key, t.assignee_team) AS team_key,
       c.user_id AS claimed_by, c.claimed_at, c.delegated_by
  FROM rt.tasks t
  LEFT JOIN work.routing r ON r.task_id = t.id
  LEFT JOIN work.claims c ON c.task_id = t.id
 WHERE t.status = 'open';
