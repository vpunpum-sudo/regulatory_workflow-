-- Out of office: while a user is away, work they hold is handed to a chosen colleague of the same team,
-- or goes back to the team queue when no colleague is named. One row per user (their current or next
-- absence); changing it replaces the row, cancelling deletes it. The hand-over itself is recorded in
-- work.claims (delegated_by = the absent user) and in the audit log.
CREATE TABLE work.out_of_office (
  user_id       uuid PRIMARY KEY REFERENCES iam.users(id),
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  delegate_id   uuid REFERENCES iam.users(id),
  note          text CHECK (note IS NULL OR length(note) <= 500),
  set_by        uuid REFERENCES iam.users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  CHECK (delegate_id IS NULL OR delegate_id <> user_id)
);
CREATE INDEX out_of_office_window ON work.out_of_office (starts_at, ends_at);

-- Open browsers refetch when an absence changes.
CREATE TRIGGER wf_notify AFTER INSERT OR UPDATE OR DELETE ON work.out_of_office
  FOR EACH ROW EXECUTE FUNCTION public.wf_notify_change('work');
