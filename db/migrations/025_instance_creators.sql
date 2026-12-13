-- Who started a work item. The creator is claimed on the first task automatically and is the only
-- person who may delete the item, and only while it is still in their own box (work.inbox delete).
CREATE TABLE work.instance_creators (
  instance_id  uuid PRIMARY KEY REFERENCES rt.instances(id),
  user_id      uuid NOT NULL REFERENCES iam.users(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX instance_creators_user ON work.instance_creators (user_id);
