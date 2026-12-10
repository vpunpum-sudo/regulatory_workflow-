-- Phase 4: Integration Gateway (FR-INT-01/03/07/08/09/10/13). Dev/Test: Mock API and local Test API only.
CREATE SCHEMA IF NOT EXISTS integ;

-- Hosts a connector may call (SSRF guard). Managed by platform admins.
CREATE TABLE integ.egress_allowlist (
  host        text PRIMARY KEY,           -- "host" or "host:port", lower case
  note        text,
  added_by    uuid REFERENCES iam.users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Secrets: envelope encryption. The value is encrypted with a random data key (DEK, AES-256-GCM);
-- the DEK is encrypted with the key-encryption key (KEK) that only the server process holds.
CREATE TABLE integ.secrets (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL UNIQUE,
  owner_team_id uuid NOT NULL REFERENCES iam.teams(id),
  kek_id        text NOT NULL,
  wrapped_dek   bytea NOT NULL,
  ciphertext    bytea NOT NULL,
  expires_at    timestamptz,
  created_by    uuid REFERENCES iam.users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  rotated_at    timestamptz
);

CREATE TABLE integ.connectors (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key           text NOT NULL UNIQUE,
  name          text NOT NULL,
  config        jsonb NOT NULL,           -- base URL, auth, mode, operations, fixtures (validated by the service)
  owner_team_id uuid NOT NULL REFERENCES iam.teams(id),
  row_version   integer NOT NULL DEFAULT 1,
  updated_by    uuid REFERENCES iam.users(id),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Every call, with secrets and sensitive fields masked.
CREATE TABLE integ.call_log (
  id            bigserial PRIMARY KEY,
  connector_key text NOT NULL,
  operation     text NOT NULL,
  mode          text NOT NULL CHECK (mode IN ('live', 'mock')),
  instance_id   uuid,
  node_id       text,
  attempt       integer,
  method        text NOT NULL,
  url           text NOT NULL,
  request       jsonb,
  status        integer,
  response      jsonb,
  error         text,
  duration_ms   integer NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX call_log_connector ON integ.call_log (connector_key, id DESC);
CREATE INDEX call_log_instance ON integ.call_log (instance_id, id);
