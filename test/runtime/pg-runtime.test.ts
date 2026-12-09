import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { Db } from '../../src/db/pool.js';
import type { HandlerRegistry } from '../../src/runtime/backend.js';
import { ManualClock, systemClock } from '../../src/runtime/clock.js';
import { PgExecutionBackend, PgExecutionWorker } from '../../src/runtime/pg-backend.js';
import { freshDb } from '../helpers.js';
import { conformance, serviceGraph, timerGraph, type Harness } from './conformance.js';

let db: Db;
const clock = new ManualClock();
const handlers: HandlerRegistry = {};
let harness: Harness;

before(async () => {
  db = await freshDb();
  const backend = new PgExecutionBackend(db, clock);
  const worker = new PgExecutionWorker(db, backend, handlers, { id: 'test-worker', leaseMs: 60_000 }, clock);
  harness = {
    backend,
    handlers,
    advance: (ms) => clock.advance(ms),
    drain: async () => {
      for (let i = 0; i < 100; i++) if ((await worker.runOnce()) === 0) return;
      throw new Error('worker did not settle');
    },
  };
});
after(async () => {
  await db.end();
});

conformance('PostgreSQL (approach A)', () => harness);

describe('PostgreSQL backend: database guards', () => {
  test('published definitions and history events cannot be changed in the database', async () => {
    const { definitionId } = await harness.backend.publish('guard', timerGraph);
    await assert.rejects(db.query(`UPDATE rt.definitions SET graph = '{}' WHERE id = $1`, [definitionId]), (e: any) => e.code === 'WF001');
    await assert.rejects(db.query(`DELETE FROM rt.definitions WHERE id = $1`, [definitionId]), (e: any) => e.code === 'WF001');
    const inst = await harness.backend.start(definitionId, {}, 'u');
    await assert.rejects(db.query(`UPDATE rt.events SET actor = 'x' WHERE instance_id = $1`, [inst.id]), (e: any) => e.code === 'WF003');
    await assert.rejects(db.query(`DELETE FROM rt.events WHERE instance_id = $1`, [inst.id]), (e: any) => e.code === 'WF003');
  });
});

describe('PostgreSQL backend: crash recovery', () => {
  before(async () => {
    await db.query(`CREATE TABLE IF NOT EXISTS poc_external_calls (id serial PRIMARY KEY, idempotency_key text NOT NULL, worker text NOT NULL)`);
    await db.query(`CREATE TABLE IF NOT EXISTS poc_external_effects (idempotency_key text PRIMARY KEY, created_at timestamptz DEFAULT now())`);
    // Park work left by earlier suites so each recovery test sees only its own job.
    await db.query(`UPDATE rt.jobs SET status = 'cancelled' WHERE status IN ('pending', 'running')`);
  });

  test('a worker that lost its lease cannot complete the job (fencing)', async () => {
    const backend = new PgExecutionBackend(db, clock);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const regs: HandlerRegistry = {
      fenced: async (_i, ctx) => {
        calls++;
        await db.query('INSERT INTO poc_external_effects (idempotency_key) VALUES ($1) ON CONFLICT DO NOTHING', [ctx.idempotencyKey]);
        if (calls === 1) await gate; // worker A hangs past its lease
        return { by: ctx.attempt };
      },
    };
    const a = new PgExecutionWorker(db, backend, regs, { id: 'A', leaseMs: 1_000 }, clock);
    const b = new PgExecutionWorker(db, backend, regs, { id: 'B', leaseMs: 1_000 }, clock);
    const { definitionId } = await backend.publish('fence', serviceGraph('fenced'));
    const inst = await backend.start(definitionId, {}, 'u');

    const aRun = a.runOnce(); // claims and hangs
    while (calls < 1) await new Promise((r) => setTimeout(r, 10));
    clock.advance(1_001); // A's lease expires
    assert.equal(await b.runOnce(), 1); // B reclaims and completes
    release();
    await aRun; // A finishes late; its completion must be discarded

    const view = await backend.getInstance(inst.id);
    assert.deepEqual(view.activeNodes, ['after']);
    assert.deepEqual(view.data.call, { by: 2 });
    const hist = await backend.history(inst.id);
    assert.equal(hist.filter((e) => e.type === 'service.succeeded').length, 1);
    assert.equal((await backend.listTasks(inst.id)).filter((t) => t.nodeId === 'after').length, 1);
    const effects = await db.query(`SELECT count(*)::int AS n FROM poc_external_effects WHERE idempotency_key LIKE 'rt-job-%'`);
    assert.equal(effects.rows[0]!.n, 1, 'both attempts used the same idempotency key');
  });

  test('worker process killed mid-call (SIGKILL): another worker finishes the step once', async () => {
    const backend = new PgExecutionBackend(db, systemClock);
    const { definitionId } = await backend.publish('crash', serviceGraph('external'));
    const inst = await backend.start(definitionId, {}, 'u');
    const job = await db.query(`SELECT id FROM rt.jobs WHERE instance_id = $1`, [inst.id]);
    const ikey = `rt-job-${job.rows[0]!.id}`;

    const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./crash-worker.ts', import.meta.url))], {
      env: { ...process.env, LEASE_MS: '1000' },
      stdio: 'inherit',
    });
    const exited = new Promise((r) => child.once('exit', r));
    // Wait until the child has started the external call, then kill it.
    for (let i = 0; ; i++) {
      const r = await db.query('SELECT 1 FROM poc_external_calls WHERE idempotency_key = $1', [ikey]);
      if (r.rowCount) break;
      if (i > 300) throw new Error('child never claimed the job');
      await new Promise((r) => setTimeout(r, 20));
    }
    child.kill('SIGKILL');
    await exited;

    const stuck = await db.query(`SELECT status, locked_by, attempts FROM rt.jobs WHERE id = $1`, [job.rows[0]!.id]);
    assert.deepEqual(stuck.rows[0], { status: 'running', locked_by: 'crashing-worker', attempts: 1 });

    // A healthy worker: nothing to do until the dead worker's lease expires.
    const healthy = new PgExecutionWorker(
      db,
      backend,
      {
        external: async (_i, ctx) => {
          await db.query('INSERT INTO poc_external_calls (idempotency_key, worker) VALUES ($1, $2)', [ctx.idempotencyKey, 'healthy']);
          await db.query('INSERT INTO poc_external_effects (idempotency_key) VALUES ($1) ON CONFLICT DO NOTHING', [ctx.idempotencyKey]);
          return { sent: true };
        },
      },
      { id: 'healthy-worker', leaseMs: 1000 },
    );
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(await healthy.runOnce(), 1);

    const view = await backend.getInstance(inst.id);
    assert.deepEqual(view.activeNodes, ['after']);
    assert.deepEqual(view.data.call, { sent: true });
    const calls = await db.query('SELECT worker FROM poc_external_calls WHERE idempotency_key = $1 ORDER BY id', [ikey]);
    assert.deepEqual(calls.rows.map((r) => r.worker), ['crashing', 'healthy'], 'the call was retried with the same key');
    const effects = await db.query('SELECT count(*)::int AS n FROM poc_external_effects WHERE idempotency_key = $1', [ikey]);
    assert.equal(effects.rows[0]!.n, 1, 'external effect happened once');
    const final = await db.query('SELECT status, attempts FROM rt.jobs WHERE id = $1', [job.rows[0]!.id]);
    assert.deepEqual(final.rows[0], { status: 'succeeded', attempts: 2 });
  });

  test('a timer that fell due while no worker was running fires when a worker comes back', async () => {
    const backend = new PgExecutionBackend(db, clock);
    const { definitionId } = await backend.publish('downtime', timerGraph);
    const inst = await backend.start(definitionId, {}, 'u');
    clock.advance(24 * 3_600_000); // a day of downtime
    const fresh = new PgExecutionWorker(db, backend, {}, { id: 'restarted' }, clock);
    while ((await fresh.runOnce()) > 0);
    assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['after']);
  });
});
