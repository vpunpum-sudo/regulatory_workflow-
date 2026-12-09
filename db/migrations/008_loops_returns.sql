-- Phase 2: loops through joins, return-for-revision inside parallel branches, loop guard
-- (ARCHITECTURE §5.3, FR-ENG-06).

-- One row per parallel split execution. Tokens carry the stack of forks they are inside, and the
-- branch (outgoing edge of the split) they took in each, so that a join pairs the tokens of one
-- split execution and a loop that re-runs the split starts a new fork.
CREATE TABLE rt.forks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id uuid NOT NULL REFERENCES rt.instances(id),
  split_node  text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE rt.tokens ADD COLUMN fork_path uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE rt.tokens ADD COLUMN branch_path text[] NOT NULL DEFAULT '{}';

-- A join fires once per fork (not once per instance), so loops can pass through it again.
ALTER TABLE rt.join_fired ADD COLUMN fork_key text NOT NULL DEFAULT '';
ALTER TABLE rt.join_fired DROP CONSTRAINT join_fired_pkey;
ALTER TABLE rt.join_fired ADD PRIMARY KEY (instance_id, node_id, fork_key);

-- Loop guard: how many times each node was entered.
CREATE TABLE rt.node_visits (
  instance_id uuid NOT NULL REFERENCES rt.instances(id),
  node_id     text NOT NULL,
  visits      int NOT NULL,
  PRIMARY KEY (instance_id, node_id)
);
