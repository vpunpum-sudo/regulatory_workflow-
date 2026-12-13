-- Realtime: tell the API that something changed so it can push "refetch" to open browsers.
-- The notification carries only a topic name, never a row, a team or an id; what a person may see is
-- still decided by the API when the browser refetches. Row-level triggers, so statements that touch no
-- row (an upsert that finds nothing to change) stay silent; an UPDATE that only moves a login time is
-- ignored; audit.log is left out on purpose (reading some pages writes an audit row, which would loop); Postgres merges identical notifications inside one transaction and delivers them at commit.
CREATE FUNCTION public.wf_notify_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (to_jsonb(OLD) - 'last_login_at') = (to_jsonb(NEW) - 'last_login_at') THEN RETURN NULL; END IF;
  PERFORM pg_notify('wf_change', TG_ARGV[0]);
  RETURN NULL;
END $$;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT * FROM (VALUES
    ('rt.tasks', 'work'), ('rt.instances', 'work'), ('rt.incidents', 'work'), ('work.claims', 'work'),
    ('work.comments', 'work'), ('work.routing', 'work'),
    ('design.change_requests', 'reviews'), ('design.change_reviews', 'reviews'),
    ('design.artifacts', 'design'), ('design.artifact_versions', 'design'), ('design.releases', 'design'),
    ('iam.teams', 'teams'), ('iam.org_units', 'teams'), ('iam.team_members', 'teams'),
    ('iam.users', 'access'), ('iam.user_roles', 'access'), ('iam.allowed_users', 'access'), ('iam.platform_settings', 'access')
  ) AS v(tbl, topic) LOOP
    EXECUTE format('CREATE TRIGGER wf_notify AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION public.wf_notify_change(%L)', t.tbl, t.topic);
  END LOOP;
END $$;
