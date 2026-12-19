-- Shared request counters for rate limits that must hold across API restarts and several API instances
-- (failed sign-ins per address, open routes per address; see src/api/rate-limit.ts). One row per (scope, key), a fixed
-- one-minute window. UNLOGGED: a crash may forget the counters, which only resets a limit, and it saves write-ahead log.
CREATE UNLOGGED TABLE iam.rate_counters (
  scope        text        NOT NULL,
  key          text        NOT NULL,
  window_start timestamptz NOT NULL DEFAULT now(),
  n            integer     NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, key)
);
CREATE INDEX rate_counters_window_idx ON iam.rate_counters (window_start);
