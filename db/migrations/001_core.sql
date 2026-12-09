-- Core schema for the workflow engine: definitions, versions, instances, tasks, events, idempotency.

CREATE TABLE workflows (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text NOT NULL UNIQUE,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workflow_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id   uuid NOT NULL REFERENCES workflows(id),
  version       integer NOT NULL CHECK (version > 0),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  graph         jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz,
  UNIQUE (workflow_id, version),
  CHECK ((status = 'published') = (published_at IS NOT NULL))
);

-- A published version is frozen: its graph cannot change, it cannot go back to draft,
-- and it cannot be deleted. Enforced in the database so no code path can bypass it.
CREATE FUNCTION forbid_published_version_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'published' THEN
      RAISE EXCEPTION 'workflow version % is published and cannot be deleted', OLD.id
        USING ERRCODE = 'WF001';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'published' AND (
       NEW.graph IS DISTINCT FROM OLD.graph
    OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.workflow_id IS DISTINCT FROM OLD.workflow_id
    OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.published_at IS DISTINCT FROM OLD.published_at
  ) THEN
    RAISE EXCEPTION 'workflow version % is published and cannot be modified', OLD.id
      USING ERRCODE = 'WF001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER workflow_versions_immutable
  BEFORE UPDATE OR DELETE ON workflow_versions
  FOR EACH ROW EXECUTE FUNCTION forbid_published_version_change();

CREATE TABLE workflow_instances (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id   uuid NOT NULL REFERENCES workflow_versions(id),
  subject      text NOT NULL,
  status       text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed')),
  outcome      text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

-- Instances may only run on published versions.
CREATE FUNCTION require_published_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM workflow_versions WHERE id = NEW.version_id AND status = 'published') THEN
    RAISE EXCEPTION 'workflow version % is not published', NEW.version_id
      USING ERRCODE = 'WF002';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER workflow_instances_published_only
  BEFORE INSERT ON workflow_instances
  FOR EACH ROW EXECUTE FUNCTION require_published_version();

CREATE TABLE tasks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id  uuid NOT NULL REFERENCES workflow_instances(id),
  node_id      text NOT NULL,
  status       text NOT NULL DEFAULT 'open'
               CHECK (status IN ('open', 'submitted', 'approved', 'rejected', 'cancelled')),
  row_version  integer NOT NULL DEFAULT 1,
  payload      jsonb,
  submitted_by text,
  decided_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX tasks_instance_idx ON tasks (instance_id);
-- At most one active task per node in an instance.
CREATE UNIQUE INDEX tasks_one_active_per_node
  ON tasks (instance_id, node_id) WHERE status IN ('open', 'submitted');

CREATE TABLE events (
  id           bigserial PRIMARY KEY,
  instance_id  uuid NOT NULL REFERENCES workflow_instances(id),
  task_id      uuid REFERENCES tasks(id),
  type         text NOT NULL,
  actor        text NOT NULL,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX events_instance_idx ON events (instance_id, id);

-- The event log is append-only.
CREATE FUNCTION forbid_event_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'events are append-only' USING ERRCODE = 'WF003';
END;
$$;

CREATE TRIGGER events_append_only
  BEFORE UPDATE OR DELETE ON events
  FOR EACH ROW EXECUTE FUNCTION forbid_event_change();

CREATE TABLE idempotency_keys (
  key           text PRIMARY KEY,
  operation     text NOT NULL,
  request_hash  text NOT NULL,
  response      jsonb,
  created_at    timestamptz NOT NULL DEFAULT now()
);
