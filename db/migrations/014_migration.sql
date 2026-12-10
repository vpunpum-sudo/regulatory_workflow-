-- Phase 5: moving running work from one release of a workflow to another, one instance at a time
-- (ARCHITECTURE: Plan → Validate → Simulation → approve → migrate each instance, event instance.migrated).

CREATE TABLE design.migration_plans (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_artifact_id  uuid NOT NULL REFERENCES design.artifacts(id),
  from_release_no       integer NOT NULL,
  to_release_no         integer NOT NULL,
  node_map              jsonb NOT NULL DEFAULT '{}'::jsonb,   -- node id in the old release → node id in the new one
  transform             jsonb NOT NULL DEFAULT '[]'::jsonb,   -- mapping rules applied to the instance data
  note                  text,
  status                text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'rejected')),
  created_by            uuid NOT NULL REFERENCES iam.users(id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  decided_by            uuid REFERENCES iam.users(id),
  decided_at            timestamptz,
  decision_comment      text,
  CHECK (from_release_no <> to_release_no)
);

-- The person who wrote a plan does not approve it (same rule as change requests).
CREATE FUNCTION design.plan_decider_is_not_author() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.decided_by IS NOT NULL AND NEW.decided_by = NEW.created_by THEN
    RAISE EXCEPTION 'the author of a migration plan cannot decide on it' USING ERRCODE = 'WF004';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER migration_plans_sod BEFORE INSERT OR UPDATE ON design.migration_plans
  FOR EACH ROW EXECUTE FUNCTION design.plan_decider_is_not_author();

CREATE TABLE design.migration_runs (
  id           bigserial PRIMARY KEY,
  plan_id      uuid NOT NULL REFERENCES design.migration_plans(id),
  instance_id  uuid NOT NULL REFERENCES rt.instances(id),
  moves        jsonb NOT NULL,
  actor_id     uuid NOT NULL REFERENCES iam.users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, instance_id)
);
