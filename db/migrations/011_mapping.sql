-- Phase 4: data mapping results inside instances.
--   instance_data_history: every value a mapping wrote (FR-DM-08)
--   data_lineage:          where each mapped value currently comes from (FR-DM-07)
--   instance_fields:       projection of selected fields as typed columns for search (FR-DM-11)

CREATE TABLE rt.instance_data_history (
  id          bigserial PRIMARY KEY,
  instance_id uuid NOT NULL REFERENCES rt.instances(id) ON DELETE CASCADE,
  path        text NOT NULL,
  old_value   jsonb,
  new_value   jsonb,
  node_id     text NOT NULL,
  actor       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX instance_data_history_path ON rt.instance_data_history (instance_id, path, id);

CREATE TABLE rt.data_lineage (
  instance_id   uuid NOT NULL REFERENCES rt.instances(id) ON DELETE CASCADE,
  path          text NOT NULL,
  node_id       text NOT NULL,
  definition_id uuid NOT NULL REFERENCES rt.definitions(id),
  sources       text[] NOT NULL,
  expression    jsonb NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, path)
);

CREATE TABLE rt.instance_fields (
  instance_id uuid NOT NULL REFERENCES rt.instances(id) ON DELETE CASCADE,
  path        text NOT NULL,
  value_text  text,
  value_num   numeric,
  value_date  date,
  PRIMARY KEY (instance_id, path)
);
CREATE INDEX instance_fields_text ON rt.instance_fields (path, value_text);
CREATE INDEX instance_fields_num ON rt.instance_fields (path, value_num);
CREATE INDEX instance_fields_date ON rt.instance_fields (path, value_date);
