-- Phase 6 (AT-30, FR-SEC "Audit Log (Tamper-evident)"): a hash chain over the audit log.
--
-- The log stays append-only (trigger, migration 003). In addition every committed row is sealed
-- into audit.chain by a sealer (the worker, every few seconds):
--   hash(n) = sha256(hash(n-1) || digest(row))
-- so changing or deleting a sealed row, even with the triggers switched off, breaks the chain at
-- that row. Sealing runs after commit and outside application transactions, so it never makes an
-- application transaction wait. Rows are sealed in the order the sealer finds them (by id, plus
-- rows that committed late), which is the chain order.
-- To detect a rewrite of the whole chain, the head hash must also be kept outside the database
-- (WORM storage in production; see docs/phase6/03-audit-chain.md).

CREATE TABLE audit.chain (
  seq        bigint PRIMARY KEY,
  log_id     bigint NOT NULL UNIQUE REFERENCES audit.log(id),
  prev_hash  bytea NOT NULL,
  hash       bytea NOT NULL,
  sealed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER chain_append_only BEFORE UPDATE OR DELETE ON audit.chain
  FOR EACH ROW EXECUTE FUNCTION audit.forbid_change();
CREATE TRIGGER chain_no_truncate BEFORE TRUNCATE ON audit.chain
  FOR EACH STATEMENT EXECUTE FUNCTION audit.forbid_change();

-- What is hashed: every column, in a fixed order, as JSON text. Time as microseconds since the
-- epoch so the text does not depend on the session time zone.
CREATE FUNCTION audit.row_digest(l audit.log) RETURNS bytea
LANGUAGE sql IMMUTABLE AS $$
  SELECT sha256(convert_to(jsonb_build_array(
    l.id, (extract(epoch FROM l.at) * 1000000)::bigint, l.actor_id, l.actor_subject, l.action, l.resource_type,
    l.resource_id, l.org_unit_id, l.decision, l.reason, l.data)::text, 'UTF8'))
$$;

-- Seal up to max_rows committed rows that are not in the chain yet. One sealer at a time.
CREATE FUNCTION audit.seal(max_rows integer) RETURNS integer
LANGUAGE plpgsql AS $$
DECLARE
  prev bytea;
  next_seq bigint;
  r audit.log;
  n integer := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('audit.seal')) THEN
    RETURN 0;
  END IF;
  SELECT c.hash, c.seq + 1 INTO prev, next_seq FROM audit.chain c ORDER BY c.seq DESC LIMIT 1;
  IF prev IS NULL THEN
    prev := sha256(convert_to('workflow-platform audit chain genesis', 'UTF8'));
    next_seq := 1;
  END IF;
  FOR r IN
    SELECT l.* FROM audit.log l WHERE NOT EXISTS (SELECT 1 FROM audit.chain c WHERE c.log_id = l.id) ORDER BY l.id LIMIT max_rows
  LOOP
    INSERT INTO audit.chain (seq, log_id, prev_hash, hash) VALUES (next_seq, r.id, prev, sha256(prev || audit.row_digest(r)));
    SELECT hash INTO prev FROM audit.chain WHERE seq = next_seq;
    next_seq := next_seq + 1;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- Check the whole chain. Returns one row per problem; no rows means the chain holds.
--   changed:   the row's content no longer matches its hash
--   missing:   a sealed row is gone from the log
--   broken:    a link does not point at the previous hash, or a sequence number is missing
--   unsealed:  a row older than unsealed_after is not in the chain
CREATE FUNCTION audit.verify(unsealed_after interval DEFAULT interval '5 minutes')
RETURNS TABLE (seq bigint, log_id bigint, problem text)
LANGUAGE sql STABLE AS $$
  WITH c AS (
    SELECT c.*, lag(c.hash) OVER (ORDER BY c.seq) AS expected_prev, lag(c.seq) OVER (ORDER BY c.seq) AS prev_seq
      FROM audit.chain c
  )
  SELECT c.seq, c.log_id,
         CASE WHEN l.id IS NULL THEN 'missing'
              WHEN c.hash <> sha256(c.prev_hash || audit.row_digest(l)) THEN 'changed'
              ELSE 'broken' END
    FROM c LEFT JOIN audit.log l ON l.id = c.log_id
   WHERE l.id IS NULL
      OR c.hash <> sha256(c.prev_hash || audit.row_digest(l))
      OR (c.prev_seq IS NOT NULL AND (c.prev_seq <> c.seq - 1 OR c.prev_hash <> c.expected_prev))
      OR (c.prev_seq IS NULL AND (c.seq <> 1 OR c.prev_hash <> sha256(convert_to('workflow-platform audit chain genesis', 'UTF8'))))
  UNION ALL
  SELECT NULL, l.id, 'unsealed'
    FROM audit.log l
   WHERE l.at < now() - unsealed_after AND NOT EXISTS (SELECT 1 FROM audit.chain c WHERE c.log_id = l.id)
  ORDER BY 1 NULLS LAST, 2
$$;

ALTER TABLE iam.user_roles DROP CONSTRAINT user_roles_role_check;
ALTER TABLE iam.user_roles ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('platform_admin', 'workflow_designer', 'change_approver', 'task_worker', 'ai_service', 'process_owner', 'auditor'));
