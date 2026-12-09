-- Phase 4: central Data Dictionary and Reference Data (FR-DM-01, FR-DM-06, FR-DM-10).
-- Dictionary fields describe business data once (type, classification, owner); screen fields may link
-- to them. Reference datasets hold shared master data (e.g. districts) whose records have a validity
-- period, so a change takes effect from a date and history is kept.

-- Lets the exclusion constraint below compare uuid and text with GiST.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE design.data_dictionary_fields (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key             text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_]{0,62}(\.[a-z][a-z0-9_]{0,62}){0,3}$'),
  label_th        text NOT NULL CHECK (length(label_th) BETWEEN 1 AND 200),
  label_en        text,
  data_type       text NOT NULL CHECK (data_type IN ('string', 'number', 'integer', 'boolean', 'date', 'geojson-point', 'geojson-features', 'array', 'object')),
  format          text,
  classification  text NOT NULL CHECK (classification IN ('public', 'internal', 'confidential', 'personal')),
  owner_team_id   uuid NOT NULL REFERENCES iam.teams(id),
  description     text,
  row_version     integer NOT NULL DEFAULT 1,
  updated_by      uuid NOT NULL REFERENCES iam.users(id),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE design.reference_datasets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key             text NOT NULL UNIQUE CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- JSON Schema of a record's data; the record's label for dropdowns is data->>label_field.
  record_schema   jsonb NOT NULL,
  label_field     text NOT NULL DEFAULT 'name',
  classification  text NOT NULL CHECK (classification IN ('public', 'internal', 'confidential', 'personal')),
  owner_team_id   uuid NOT NULL REFERENCES iam.teams(id),
  created_by      uuid NOT NULL REFERENCES iam.users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE design.reference_records (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dataset_id   uuid NOT NULL REFERENCES design.reference_datasets(id),
  code         text NOT NULL CHECK (code ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$'),
  data         jsonb NOT NULL,
  valid_from   date NOT NULL,
  valid_to     date CHECK (valid_to IS NULL OR valid_to > valid_from),
  created_by   uuid NOT NULL REFERENCES iam.users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (dataset_id, code, valid_from),
  -- At most one version of a code is valid on any day.
  EXCLUDE USING gist (dataset_id WITH =, code WITH =, daterange(valid_from, valid_to) WITH &&)
);
