-- Document versioning (Phase 3 follow-up): a new upload may replace an earlier file of the same
-- doc.file field. The earlier file stays (immutable bytes, own audit trail) and is linked as the
-- previous version, so a reader of the field can open every version.
ALTER TABLE files.objects
  ADD COLUMN replaces_id uuid REFERENCES files.objects(id),
  ADD COLUMN version_no  integer NOT NULL DEFAULT 1 CHECK (version_no >= 1);
CREATE INDEX objects_replaces_idx ON files.objects (replaces_id);
