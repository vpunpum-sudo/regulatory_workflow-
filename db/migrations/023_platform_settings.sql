-- Platform settings, changed by the platform administrator (สิทธิ์ผู้ใช้ > การตั้งค่าระบบ).
--
-- allow_self_approval: when true, a change approver may approve a change they submitted themselves
-- (change requests, migration plans, component registrations). The system owner asked for this so
-- that a one-person team can publish. Separation of duties is then a choice, not a hard rule: every
-- self-approval is still checked by the policy layer and written to the audit log marked
-- `selfApproved: true`. Turn it off to require a second person again; the database triggers below
-- follow the same setting.

CREATE TABLE iam.platform_settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_by  uuid REFERENCES iam.users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO iam.platform_settings (key, value) VALUES ('allow_self_approval', 'true');

CREATE FUNCTION iam.self_approval_allowed() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT value = 'true'::jsonb FROM iam.platform_settings WHERE key = 'allow_self_approval'), false);
$$;

CREATE OR REPLACE FUNCTION design.reviewer_is_not_requester() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT iam.self_approval_allowed()
     AND EXISTS (SELECT 1 FROM design.change_requests c WHERE c.id = NEW.change_request_id AND c.requested_by = NEW.reviewer_id) THEN
    RAISE EXCEPTION 'reviewer cannot review their own change request' USING ERRCODE = 'WF004';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION design.plan_decider_is_not_author() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT iam.self_approval_allowed() AND NEW.decided_by IS NOT NULL AND NEW.decided_by = NEW.created_by THEN
    RAISE EXCEPTION 'the author of a migration plan cannot decide on it' USING ERRCODE = 'WF004';
  END IF;
  RETURN NEW;
END;
$$;
