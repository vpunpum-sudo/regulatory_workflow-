-- POC-1 (Phase 1): token-based runtime with parallel split/join, durable timers, jobs with
-- retry and lease-based crash recovery. Lives in its own schema `rt` so the original
-- prototype (public schema, 001_core.sql) keeps working unchanged.
-- See docs/poc/POC-1-engine.md and docs/adr/ADR-001-workflow-engine.md.

CREATE SCHEMA rt;

CREATE TABLE rt.definitions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL,
  version       integer NOT NULL CHECK (version > 0),
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  graph         jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz,
  UNIQUE (key, version),
  CHECK ((status = 'published') = (published_at IS NOT NULL))
);

CREATE FUNCTION rt.forbid_published_definition_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'published' THEN
      RAISE EXCEPTION 'definition % is published and cannot be deleted', OLD.id USING ERRCODE = 'WF001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'published' AND (
       NEW.graph IS DISTINCT FROM OLD.graph OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.key IS DISTINCT FROM OLD.key OR NEW.version IS DISTINCT FROM OLD.version
    OR NEW.published_at IS DISTINCT FROM OLD.published_at) THEN
    RAISE EXCEPTION 'definition % is published and cannot be modified', OLD.id USING ERRCODE = 'WF001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER definitions_immutable
  BEFORE UPDATE OR DELETE ON rt.definitions
  FOR EACH ROW EXECUTE FUNCTION rt.forbid_published_definition_change();

CREATE TABLE rt.instances (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  definition_id  uuid NOT NULL REFERENCES rt.definitions(id),
  business_key   text,
  status         text NOT NULL DEFAULT 'running'
                 CHECK (status IN ('running', 'suspended', 'completed', 'cancelled', 'failed')),
  data           jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome        text,
  row_version    integer NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  ended_at       timestamptz
);

CREATE FUNCTION rt.require_published_definition() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM rt.definitions WHERE id = NEW.definition_id AND status = 'published') THEN
    RAISE EXCEPTION 'definition % is not published', NEW.definition_id USING ERRCODE = 'WF002';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER instances_published_only
  BEFORE INSERT ON rt.instances
  FOR EACH ROW EXECUTE FUNCTION rt.require_published_definition();

-- A token marks where execution is. Parallel split creates several; a join consumes them.
CREATE TABLE rt.tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id  uuid NOT NULL REFERENCES rt.instances(id),
  node_id      text NOT NULL,
  status       text NOT NULL CHECK (status IN ('active', 'waiting', 'consumed', 'cancelled')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  ended_at     timestamptz
);
CREATE INDEX tokens_instance_idx ON rt.tokens (instance_id, node_id) WHERE status IN ('active', 'waiting');

-- Each join fires at most once per instance in this POC (no loops through joins).
CREATE TABLE rt.join_fired (
  instance_id  uuid NOT NULL REFERENCES rt.instances(id),
  node_id      text NOT NULL,
  fired_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, node_id)
);

CREATE TABLE rt.tasks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id   uuid NOT NULL REFERENCES rt.instances(id),
  token_id      uuid NOT NULL REFERENCES rt.tokens(id),
  node_id       text NOT NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'completed', 'cancelled')),
  sla_state     text NOT NULL DEFAULT 'ok' CHECK (sla_state IN ('ok', 'breached')),
  due_at        timestamptz,
  output        jsonb,
  completed_by  text,
  row_version   integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  completed_at  timestamptz
);
CREATE UNIQUE INDEX tasks_one_open_per_token ON rt.tasks (token_id) WHERE status = 'open';
CREATE INDEX tasks_instance_idx ON rt.tasks (instance_id);

-- Jobs are both the outbox (service calls) and durable timers (timer nodes, SLA checks).
CREATE TABLE rt.jobs (
  id            bigserial PRIMARY KEY,
  instance_id   uuid NOT NULL REFERENCES rt.instances(id),
  token_id      uuid REFERENCES rt.tokens(id),
  task_id       uuid REFERENCES rt.tasks(id),
  node_id       text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('service', 'timer', 'sla')),
  status        text NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'running', 'succeeded', 'dead', 'cancelled')),
  attempts      integer NOT NULL DEFAULT 0,
  max_attempts  integer NOT NULL DEFAULT 1 CHECK (max_attempts > 0),
  run_at        timestamptz NOT NULL,
  locked_by     text,
  locked_until  timestamptz,
  last_error    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_due_idx ON rt.jobs (run_at) WHERE status = 'pending';
CREATE INDEX jobs_lease_idx ON rt.jobs (locked_until) WHERE status = 'running';

CREATE TABLE rt.incidents (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id  uuid NOT NULL REFERENCES rt.instances(id),
  job_id       bigint REFERENCES rt.jobs(id),
  node_id      text NOT NULL,
  message      text NOT NULL,
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rt.events (
  id           bigserial PRIMARY KEY,
  instance_id  uuid NOT NULL REFERENCES rt.instances(id),
  type         text NOT NULL,
  node_id      text,
  actor        text NOT NULL,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_instance_idx ON rt.events (instance_id, id);

CREATE FUNCTION rt.forbid_event_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'events are append-only' USING ERRCODE = 'WF003';
END;
$$;

CREATE TRIGGER events_append_only
  BEFORE UPDATE OR DELETE ON rt.events
  FOR EACH ROW EXECUTE FUNCTION rt.forbid_event_change();
