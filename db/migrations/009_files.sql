-- File attachments (Phase 3): bytes live in S3-compatible object storage (SeaweedFS in Dev/Test);
-- this table holds metadata and who may see them. A file is uploaded against an open task and one
-- doc.file field of its screen; it becomes part of the instance when the task is completed with it.
CREATE SCHEMA files;

CREATE TABLE files.objects (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id   uuid NOT NULL REFERENCES rt.instances(id),
  task_id       uuid NOT NULL REFERENCES rt.tasks(id),
  field_path    text NOT NULL,
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  content_type  text NOT NULL,
  size_bytes    integer NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL,
  storage_key   text NOT NULL UNIQUE,
  uploaded_by   uuid NOT NULL REFERENCES iam.users(id),
  uploaded_at   timestamptz NOT NULL DEFAULT now(),
  attached_at   timestamptz
);
CREATE INDEX objects_task_idx ON files.objects (task_id);
CREATE INDEX objects_instance_idx ON files.objects (instance_id);
