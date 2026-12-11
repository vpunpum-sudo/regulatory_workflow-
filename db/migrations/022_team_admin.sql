-- Teams are managed by the platform administrator from the web UI (สิทธิ์ผู้ใช้ > ทีม).
-- A team that is referenced (members, workflows, tasks, data, connectors) is never deleted: it is
-- deactivated. A deactivated team keeps its members and running work but cannot be chosen for new
-- workflows, task re-routing or new memberships. The key never changes once created.

ALTER TABLE iam.teams ADD COLUMN active boolean NOT NULL DEFAULT true;
ALTER TABLE iam.teams ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE iam.teams ADD CONSTRAINT teams_name_readable CHECK (length(btrim(name)) BETWEEN 1 AND 120);
