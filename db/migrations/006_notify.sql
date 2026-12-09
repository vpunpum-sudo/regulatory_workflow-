-- Phase 2: notifications (FR-NOTIF). The engine writes events; the notifier turns selected events
-- into e-mails through an outbox, outside the engine's transactions (ADR-001: side effects are
-- never run inside a transaction). Messages carry ids and labels only, never instance data.

CREATE SCHEMA notify;

-- Events already turned into outbox rows (an anti-join, not a cursor: bigserial ids can commit
-- out of order, so "id > last seen" could skip an event).
CREATE TABLE notify.planned (
  event_id    bigint PRIMARY KEY REFERENCES rt.events(id),
  recipients  int NOT NULL,
  planned_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notify.outbox (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id         bigint NOT NULL REFERENCES rt.events(id),
  kind             text NOT NULL,
  recipient        text NOT NULL,
  subject          text NOT NULL,
  body             text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'failed')),
  attempts         int NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  locked_until     timestamptz,
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  sent_at          timestamptz,
  UNIQUE (event_id, recipient)
);
CREATE INDEX outbox_due ON notify.outbox (next_attempt_at) WHERE status IN ('pending', 'sending');

CREATE INDEX events_notify ON rt.events (id) WHERE type IN ('task.created', 'task.sla_breached', 'task.escalated');
