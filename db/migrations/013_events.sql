-- Phase 4: event wait node and inbound webhooks (FR-INT-02).

-- A token parked at a wait node until an event with this name and correlation key arrives.
CREATE TABLE rt.event_waits (
  token_id        uuid PRIMARY KEY REFERENCES rt.tokens(id) ON DELETE CASCADE,
  instance_id     uuid NOT NULL REFERENCES rt.instances(id) ON DELETE CASCADE,
  node_id         text NOT NULL,
  event           text NOT NULL,
  correlation_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX event_waits_lookup ON rt.event_waits (event, correlation_key);

-- Inbound webhook deliveries: the delivery id is unique per connector (replay protection),
-- and the stored result is returned again for a repeated delivery.
CREATE TABLE integ.webhook_deliveries (
  id            bigserial PRIMARY KEY,
  connector_key text NOT NULL,
  event         text NOT NULL,
  delivery_id   text NOT NULL,
  result        jsonb,
  error         text,
  received_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (connector_key, delivery_id)
);

-- Scheduled integration (FR-INT-05): start a workflow or call a connector operation on a schedule.
CREATE TABLE integ.schedules (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL UNIQUE,
  name          text NOT NULL,
  spec          jsonb NOT NULL,           -- what to run and when (validated by the service)
  owner_team_id uuid NOT NULL REFERENCES iam.teams(id),
  enabled       boolean NOT NULL DEFAULT true,
  next_run_at   timestamptz NOT NULL,
  last_run_at   timestamptz,
  last_result   jsonb,
  last_error    text,
  updated_by    uuid REFERENCES iam.users(id),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX schedules_due ON integ.schedules (next_run_at) WHERE enabled;
