-- Phase 2: business calendar for SLA and escalation on SLA breach (FR-SLA).

-- Non-working days. The weekly pattern and hours live in code (BusinessCalendar); the
-- organization maintains holidays as data. Dev/Test seeds a sample only.
CREATE TABLE rt.holidays (
  day   date PRIMARY KEY,
  name  text NOT NULL
);

-- Escalation re-routes a task without a human actor.
ALTER TABLE work.routing ALTER COLUMN routed_by DROP NOT NULL;
ALTER TABLE work.routing ADD COLUMN source text NOT NULL DEFAULT 'admin' CHECK (source IN ('admin', 'escalation'));
ALTER TABLE work.routing ADD CONSTRAINT routing_actor CHECK (source = 'escalation' OR routed_by IS NOT NULL);

-- SLA-breach events the escalator has handled (anti-join, like notify.planned).
CREATE TABLE work.escalations (
  event_id    bigint PRIMARY KEY REFERENCES rt.events(id),
  task_id     uuid NOT NULL REFERENCES rt.tasks(id),
  outcome     text NOT NULL CHECK (outcome IN ('escalated', 'no_rule', 'task_closed', 'already_there', 'unknown_team')),
  from_team   text,
  to_team     text,
  handled_at  timestamptz NOT NULL DEFAULT now()
);
