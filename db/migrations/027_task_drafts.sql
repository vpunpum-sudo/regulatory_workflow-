-- Work in progress on a task's screen, saved before the task is forwarded. One draft per task
-- (a task is one step of one work item), visible only to the person who saved it. The data is the
-- raw form payload; it is only checked for fields the user may not write, not for completeness.
CREATE TABLE work.task_drafts (
  task_id     uuid PRIMARY KEY REFERENCES rt.tasks(id),
  user_id     uuid NOT NULL REFERENCES iam.users(id),
  data        jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
