-- Phase 5: saved simulation cases per workflow (the regression suite) and their results.
-- Simulations themselves run in a rolled-back transaction and leave nothing in rt.*.

CREATE TABLE design.sim_cases (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_artifact_id  uuid NOT NULL REFERENCES design.artifacts(id),
  name                  text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  body                  jsonb NOT NULL,
  created_by            uuid NOT NULL REFERENCES iam.users(id),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_artifact_id, name)
);

CREATE TABLE design.sim_runs (
  id          bigserial PRIMARY KEY,
  case_id     uuid NOT NULL REFERENCES design.sim_cases(id) ON DELETE CASCADE,
  version_id  uuid NOT NULL REFERENCES design.artifact_versions(id),
  passed      boolean NOT NULL,
  report      jsonb NOT NULL,
  ran_by      uuid NOT NULL REFERENCES iam.users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sim_runs_version ON design.sim_runs (version_id, case_id, id DESC);
