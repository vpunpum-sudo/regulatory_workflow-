-- Phase 5 (Scenario E): component registration goes through the same review as other changes.
-- A registration holds the manifest and the result of the contract test run when it was submitted.
-- Approving it (by someone else) publishes the manifest: the registry loads published rows.
-- Also: the AI Service gets its own identity role, which may read but never edit or publish (AT-26).

ALTER TABLE iam.user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE iam.user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('platform_admin', 'workflow_designer', 'change_approver', 'task_worker', 'ai_service'));

CREATE TABLE design.components (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL,
  version       text NOT NULL,
  manifest      jsonb NOT NULL,
  status        text NOT NULL CHECK (status IN ('in_review', 'published', 'rejected')),
  contract      jsonb NOT NULL,           -- contract test problems at submission (empty = passed)
  submitted_by  uuid NOT NULL REFERENCES iam.users(id),
  submitted_at  timestamptz NOT NULL DEFAULT now(),
  reviewed_by   uuid REFERENCES iam.users(id),
  reviewed_at   timestamptz,
  review_note   text,
  UNIQUE (key, version)
);
-- Published versions never change.
CREATE FUNCTION design.components_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'in_review' THEN RAISE EXCEPTION 'component % % is % and cannot change', OLD.key, OLD.version, OLD.status; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER components_immutable BEFORE UPDATE OR DELETE ON design.components FOR EACH ROW EXECUTE FUNCTION design.components_immutable();
