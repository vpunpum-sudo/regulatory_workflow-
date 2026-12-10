-- Phase 6 (AT-11, AT-14, AT-17): operations.
-- * SLA warning before the due time (FR-ENG-08): a task goes ok → warning → breached.
-- * Incidents are resolved by a person with an action and a reason (FR-EXC-02): retry, skip with
--   manual values, or cancel the instance.
-- * Process Owner role (REQUIREMENTS §1): sees the dashboard and handles exceptions of the
--   workflows owned by their teams.

ALTER TABLE rt.tasks DROP CONSTRAINT tasks_sla_state_check;
ALTER TABLE rt.tasks ADD CONSTRAINT tasks_sla_state_check CHECK (sla_state IN ('ok', 'warning', 'breached'));

ALTER TABLE rt.jobs DROP CONSTRAINT jobs_kind_check;
ALTER TABLE rt.jobs ADD CONSTRAINT jobs_kind_check CHECK (kind IN ('service', 'timer', 'sla', 'sla_warn'));

ALTER TABLE rt.incidents
  ADD COLUMN resolution   text CHECK (resolution IN ('retry', 'skip', 'cancel')),
  ADD COLUMN resolved_by  text,
  ADD COLUMN reason       text,
  ADD COLUMN resolved_at  timestamptz,
  ADD COLUMN context      jsonb,      -- loop guard: the lineage of the token that was stopped
  ADD CONSTRAINT incident_resolved CHECK ((status = 'resolved') = (resolved_at IS NOT NULL));
CREATE INDEX incidents_open ON rt.incidents (created_at) WHERE status = 'open';

ALTER TABLE iam.user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE iam.user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('platform_admin', 'workflow_designer', 'change_approver', 'task_worker', 'ai_service', 'process_owner'));
