/**
 * Child process used by recovery.test.ts: claims a service job, records that the external call
 * started, then hangs until the parent kills it with SIGKILL (simulated crash mid-call).
 */
import { createPool } from '../../src/db/pool.js';
import { PgExecutionBackend, PgExecutionWorker } from '../../src/runtime/pg-backend.js';

const db = createPool();
const backend = new PgExecutionBackend(db);
const worker = new PgExecutionWorker(
  db,
  backend,
  {
    external: async (_input, ctx) => {
      await db.query('INSERT INTO poc_external_calls (idempotency_key, worker) VALUES ($1, $2)', [ctx.idempotencyKey, 'crashing']);
      await new Promise(() => undefined); // never returns: the parent kills this process here
    },
  },
  { id: 'crashing-worker', leaseMs: Number(process.env.LEASE_MS ?? 1000) },
);

await worker.runOnce();
