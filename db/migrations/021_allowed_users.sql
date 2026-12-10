-- Sign-in allow list for deployments that use a central identity provider (AUTH_MODE=oidc).
-- A person with a valid token from the central IdP can enter only if the platform administrator
-- has allowed their e-mail here (or it is a bootstrap administrator). Teams and roles stay in iam.*.

CREATE TABLE iam.allowed_users (
  email     text PRIMARY KEY CHECK (email = lower(email) AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'),
  note      text,
  added_by  uuid REFERENCES iam.users(id),
  added_at  timestamptz NOT NULL DEFAULT now()
);
