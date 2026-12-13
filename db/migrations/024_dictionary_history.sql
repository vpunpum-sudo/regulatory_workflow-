-- Phase 4 follow-up (FR-DM-02): every version of a Data Dictionary entry is kept.
-- The live row in design.data_dictionary_fields is the latest version; this table is append-only
-- history so a designer can see who changed what, and when, and what an older version looked like.

CREATE TABLE design.data_dictionary_field_versions (
  field_key   text NOT NULL,
  version     integer NOT NULL,
  snapshot    jsonb NOT NULL,
  changed     text[] NOT NULL DEFAULT '{}',
  changed_by  uuid NOT NULL REFERENCES iam.users(id),
  changed_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (field_key, version)
);

-- Entries that already exist start their history at their current version.
INSERT INTO design.data_dictionary_field_versions (field_key, version, snapshot, changed, changed_by, changed_at)
SELECT f.key, f.row_version,
       jsonb_build_object('key', f.key, 'labelTh', f.label_th, 'labelEn', f.label_en, 'dataType', f.data_type,
                          'format', f.format, 'classification', f.classification, 'ownerTeam', t.key, 'description', f.description),
       '{}', f.updated_by, f.updated_at
  FROM design.data_dictionary_fields f JOIN iam.teams t ON t.id = f.owner_team_id;

-- History is never edited or removed.
CREATE FUNCTION design.reject_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'dictionary history is append-only'; END $$;
CREATE TRIGGER dictionary_versions_append_only BEFORE UPDATE OR DELETE ON design.data_dictionary_field_versions
  FOR EACH ROW EXECUTE FUNCTION design.reject_history_change();
