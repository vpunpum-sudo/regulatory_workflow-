-- Phase 5: AI Assistant. A proposal is a Change Set made by the AI for one draft. It is checked
-- (schema, graph/screen rules, impact, regression) before a person sees it, and only a person can
-- apply it to the draft. Applying never submits or publishes: the draft then goes through the same
-- review as any other change, marked as AI-assisted.
-- ai_usage keeps every provider call (tokens, outcome) for the token budget and for audit.

CREATE TABLE design.ai_proposals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id       uuid NOT NULL REFERENCES design.artifact_versions(id),
  base_checksum    text NOT NULL,
  request          text NOT NULL,             -- after redaction
  template         text NOT NULL,             -- prompt template id@version
  provider         text NOT NULL,
  status           text NOT NULL CHECK (status IN ('proposed', 'needs_clarification', 'invalid', 'unavailable', 'budget_exceeded', 'applied', 'discarded')),
  attempts         int NOT NULL DEFAULT 0,
  change_set       jsonb,
  result           jsonb NOT NULL,            -- review lines, problems, impact, regression
  created_by       uuid NOT NULL REFERENCES iam.users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid REFERENCES iam.users(id),
  decided_at       timestamptz
);
CREATE INDEX ai_proposals_version ON design.ai_proposals (version_id, created_at DESC);

CREATE TABLE design.ai_usage (
  id             bigserial PRIMARY KEY,
  proposal_id    uuid REFERENCES design.ai_proposals(id) ON DELETE SET NULL,
  actor          uuid NOT NULL REFERENCES iam.users(id),
  provider       text NOT NULL,
  model          text,
  template       text NOT NULL,
  attempt        int NOT NULL,
  input_tokens   int NOT NULL DEFAULT 0,
  output_tokens  int NOT NULL DEFAULT 0,
  outcome        text NOT NULL,
  redactions     jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_month ON design.ai_usage (created_at);
