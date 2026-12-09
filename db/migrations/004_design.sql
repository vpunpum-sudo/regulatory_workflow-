-- Phase 2: design-time artifacts with versions, draft locks, change requests with review,
-- and releases that pin exact versions (DATABASE_SCHEMA §3, FR-VER, FR-WF-16).

CREATE SCHEMA design;

CREATE TABLE design.artifacts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind           text NOT NULL CHECK (kind IN ('workflow', 'screen')),
  key            text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name           text NOT NULL,
  owner_team_id  uuid NOT NULL REFERENCES iam.teams(id),
  org_unit_id    uuid NOT NULL REFERENCES iam.org_units(id),
  created_by     uuid NOT NULL REFERENCES iam.users(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, key)
);

CREATE TABLE design.artifact_versions (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id          uuid NOT NULL REFERENCES design.artifacts(id),
  version              integer NOT NULL CHECK (version > 0),
  status               text NOT NULL DEFAULT 'draft'
                       CHECK (status IN ('draft', 'in_review', 'published', 'rejected', 'archived')),
  body                 jsonb NOT NULL,
  checksum             text NOT NULL,
  based_on_version_id  uuid REFERENCES design.artifact_versions(id),
  row_version          integer NOT NULL DEFAULT 1,
  created_by           uuid NOT NULL REFERENCES iam.users(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  published_at         timestamptz,
  published_by         uuid REFERENCES iam.users(id),
  UNIQUE (artifact_id, version),
  CHECK ((status IN ('published', 'archived')) = (published_at IS NOT NULL))
);
-- At most one version being worked on (draft or in review) per artifact.
CREATE UNIQUE INDEX one_open_version ON design.artifact_versions (artifact_id) WHERE status IN ('draft', 'in_review');

-- Published content never changes; the only way out of "published" is "archived".
CREATE FUNCTION design.guard_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status IN ('published', 'archived') THEN
      RAISE EXCEPTION 'version % is published and cannot be deleted', OLD.id USING ERRCODE = 'WF001';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status IN ('published', 'archived') AND (
       NEW.body IS DISTINCT FROM OLD.body OR NEW.checksum IS DISTINCT FROM OLD.checksum
    OR NEW.version IS DISTINCT FROM OLD.version OR NEW.artifact_id IS DISTINCT FROM OLD.artifact_id
    OR NEW.published_at IS DISTINCT FROM OLD.published_at OR NEW.published_by IS DISTINCT FROM OLD.published_by
    OR NOT (NEW.status = OLD.status OR (OLD.status = 'published' AND NEW.status = 'archived'))) THEN
    RAISE EXCEPTION 'version % is published and cannot be modified', OLD.id USING ERRCODE = 'WF001';
  END IF;
  IF OLD.status = 'in_review' AND NEW.body IS DISTINCT FROM OLD.body THEN
    RAISE EXCEPTION 'version % is in review; its content cannot change', OLD.id USING ERRCODE = 'WF001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER artifact_versions_guard BEFORE UPDATE OR DELETE ON design.artifact_versions
  FOR EACH ROW EXECUTE FUNCTION design.guard_version();

CREATE TABLE design.draft_locks (
  artifact_id  uuid PRIMARY KEY REFERENCES design.artifacts(id),
  locked_by    uuid NOT NULL REFERENCES iam.users(id),
  expires_at   timestamptz NOT NULL
);

CREATE TABLE design.change_requests (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_version_id  uuid NOT NULL REFERENCES design.artifact_versions(id),
  title                text NOT NULL,
  source               text NOT NULL CHECK (source IN ('human', 'ai')),
  requested_by         uuid NOT NULL REFERENCES iam.users(id),
  status               text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'rejected', 'published')),
  created_at           timestamptz NOT NULL DEFAULT now(),
  closed_at            timestamptz
);

CREATE TABLE design.change_reviews (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  change_request_id  uuid NOT NULL REFERENCES design.change_requests(id),
  reviewer_id        uuid NOT NULL REFERENCES iam.users(id),
  decision           text NOT NULL CHECK (decision IN ('approve', 'reject')),
  comment            text,
  decided_at         timestamptz NOT NULL DEFAULT now()
);

-- Separation of duties enforced by the database as well as by the policy layer.
CREATE FUNCTION design.reviewer_is_not_requester() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM design.change_requests c WHERE c.id = NEW.change_request_id AND c.requested_by = NEW.reviewer_id) THEN
    RAISE EXCEPTION 'reviewer cannot review their own change request' USING ERRCODE = 'WF004';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER change_reviews_sod BEFORE INSERT OR UPDATE ON design.change_reviews
  FOR EACH ROW EXECUTE FUNCTION design.reviewer_is_not_requester();

CREATE TABLE design.releases (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_artifact_id   uuid NOT NULL REFERENCES design.artifacts(id),
  release_no             integer NOT NULL,
  change_request_id      uuid NOT NULL REFERENCES design.change_requests(id),
  runtime_definition_id  uuid NOT NULL REFERENCES rt.definitions(id),
  published_by           uuid NOT NULL REFERENCES iam.users(id),
  published_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_artifact_id, release_no)
);

CREATE TABLE design.release_items (
  release_id           uuid NOT NULL REFERENCES design.releases(id),
  artifact_version_id  uuid NOT NULL REFERENCES design.artifact_versions(id),
  node_id              text NOT NULL DEFAULT '',  -- for screens: the task node the screen is bound to
  PRIMARY KEY (release_id, artifact_version_id, node_id)
);

CREATE FUNCTION design.forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'releases are immutable' USING ERRCODE = 'WF001';
END;
$$;
CREATE TRIGGER releases_immutable BEFORE UPDATE OR DELETE ON design.releases FOR EACH ROW EXECUTE FUNCTION design.forbid_change();
CREATE TRIGGER release_items_immutable BEFORE UPDATE OR DELETE ON design.release_items FOR EACH ROW EXECUTE FUNCTION design.forbid_change();
