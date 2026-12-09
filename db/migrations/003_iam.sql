-- Phase 2: identity, organization and audit (ADR-005, ADR-008, REQUIREMENTS FR-SEC).
-- Users come from the OIDC provider (just-in-time on first login); the IdP's groups and realm
-- roles are the source of truth and are synced on every login. One tenant, org units as data scope.

CREATE SCHEMA iam;
CREATE SCHEMA audit;

CREATE TABLE iam.org_units (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name        text NOT NULL,
  parent_id   uuid REFERENCES iam.org_units(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE iam.teams (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key          text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name         text NOT NULL,
  org_unit_id  uuid NOT NULL REFERENCES iam.org_units(id),
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE iam.users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject        text NOT NULL UNIQUE,          -- OIDC "sub"
  username       text NOT NULL,
  email          text,
  display_name   text,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_login_at  timestamptz
);

CREATE TABLE iam.team_members (
  team_id  uuid NOT NULL REFERENCES iam.teams(id) ON DELETE CASCADE,
  user_id  uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user ON iam.team_members (user_id);

CREATE TABLE iam.user_roles (
  user_id  uuid NOT NULL REFERENCES iam.users(id) ON DELETE CASCADE,
  role     text NOT NULL CHECK (role IN ('platform_admin', 'workflow_designer', 'change_approver', 'task_worker')),
  PRIMARY KEY (user_id, role)
);

-- Append-only audit trail of security-relevant decisions and changes.
CREATE TABLE audit.log (
  id             bigserial PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  actor_id       uuid,
  actor_subject  text,
  action         text NOT NULL,
  resource_type  text NOT NULL,
  resource_id    text,
  org_unit_id    uuid,
  decision       text NOT NULL CHECK (decision IN ('allow', 'deny', 'info')),
  reason         text,
  data           jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_actor ON audit.log (actor_id, at);
CREATE INDEX audit_log_resource ON audit.log (resource_type, resource_id, at);

CREATE FUNCTION audit.forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit log is append-only' USING ERRCODE = 'WF003';
END;
$$;
CREATE TRIGGER log_append_only BEFORE UPDATE OR DELETE ON audit.log
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();
CREATE TRIGGER log_no_truncate BEFORE TRUNCATE ON audit.log
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();
