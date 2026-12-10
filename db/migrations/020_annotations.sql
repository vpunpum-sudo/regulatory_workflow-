-- Phase 6 (AT-35, COMPONENT_SPEC "Annotation, Drawing บนรูป/PDF", D07): annotations are a layer
-- kept beside the file; the file itself is never changed. Each save is a new version of the layer
-- of one task (the step where it was drawn); versions are immutable.

CREATE TABLE files.annotations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_id     uuid NOT NULL REFERENCES files.objects(id),
  task_id     uuid NOT NULL REFERENCES rt.tasks(id),
  version     integer NOT NULL CHECK (version > 0),
  layer       jsonb NOT NULL,
  author      uuid NOT NULL REFERENCES iam.users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (file_id, task_id, version)
);
CREATE INDEX annotations_file ON files.annotations (file_id);

CREATE FUNCTION files.forbid_annotation_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'annotation versions are immutable' USING ERRCODE = 'WF003';
END $$;
CREATE TRIGGER annotations_immutable BEFORE UPDATE OR DELETE ON files.annotations
  FOR EACH ROW EXECUTE FUNCTION files.forbid_annotation_change();
