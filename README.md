# Regulatory Workflow

Workflow engine for regulatory submissions. All engine state (workflow versions, instances,
tasks, events and idempotency keys) is stored in PostgreSQL; the engine keeps nothing in memory.

## Layout

- `db/migrations/001_core.sql`: schema, plus database-level guards:
  published versions are immutable, instances only run on published versions, events are append-only.
- `src/engine/engine.ts`: `WorkflowEngine` (createWorkflow, createDraftVersion, updateDraftGraph,
  publishVersion, startInstance, submitTask, decideTask, and queries).
- `src/engine/types.ts`, `graph.ts`, `errors.ts`, `idempotency.ts`
- `src/db/pool.ts`, `src/db/migrate.ts`
- `test/pg.test.ts`: runs against a real PostgreSQL database.

## Guarantees

- **Concurrent commands**: every command is one transaction and changes task state with a
  conditional `UPDATE ... WHERE status = '<expected>'`. Of N concurrent submits of the same task,
  one succeeds and the rest get `ConflictError` without writing an event.
- **Idempotency**: pass `{ idempotencyKey }`. The key is inserted in the same transaction as the
  effect, so concurrent duplicates wait and then return the stored response. A failed command
  leaves no key behind. Reusing a key for a different request raises `IdempotencyKeyReuseError`.
- **Published versions**: rejected by the engine (`ImmutableVersionError`) and by a trigger (`WF001`).

## Running

Requires Node 22+ and PostgreSQL 16.

```sh
npm install
export DATABASE_URL=postgres://postgres:postgres@localhost:5432/workflow_test
npm run migrate     # apply migrations
npm run typecheck
npm test            # drops and recreates the public schema; refuses unless the DB name ends in _test
```

## Dev/Test environment

`docker compose up -d --wait` starts PostgreSQL, Keycloak (OIDC), S3-compatible storage and a mail catcher
for local development only. See [`docs/dev-environment.md`](docs/dev-environment.md).

## Project specification

The platform specification (Thai, V0.2) is in [`docs/spec/`](docs/spec/): start with
[`PROJECT_OVERVIEW.md`](docs/spec/PROJECT_OVERVIEW.md). Rules for developers and AI agents are in
[`docs/spec/AGENTS.md`](docs/spec/AGENTS.md); the progress log is [`docs/PROGRESS.md`](docs/PROGRESS.md).
Architecture decisions are in [`docs/adr/`](docs/adr/).

## Runtime POC (Phase 1)

`src/runtime/` is the POC-1 execution engine (approach A, ADR-001): token-based execution with
parallel split/join, durable timers, service steps with retry/timeout, and lease-based crash recovery,
behind the `ExecutionBackend` interface. Its schema is `rt` (`db/migrations/002_runtime_poc.sql`).
Results: [`docs/poc/POC-1-engine.md`](docs/poc/POC-1-engine.md). The original prototype in
`src/engine/` is unchanged.

`src/ui/` is POC-2: task screens built from metadata (JSON Schema, per-role field access, responsive
12-column grid), with the server projecting what each role may see and validating every submission.
Results: [`docs/poc/POC-2-dynamic-ui.md`](docs/poc/POC-2-dynamic-ui.md).

`src/ai/` is POC-3: the AI Gateway turns a change request into a validated Change Set and a diff for
human review; only `approveAndPublish` by a human publishes. Results and how to run the live eval
(needs Anthropic credentials, not stored here): [`docs/poc/POC-3-ai-changeset.md`](docs/poc/POC-3-ai-changeset.md).
