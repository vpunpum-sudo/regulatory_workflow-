import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { ExecutionWorker } from '../../src/runtime/backend.js';
import { WorkerRunner, prometheusText } from '../../src/runtime/worker-runner.js';
import type { Db } from '../../src/db/pool.js';
import { PgExecutionBackend, PgExecutionWorker } from '../../src/runtime/pg-backend.js';
import { freshDb } from '../helpers.js';
import { serviceGraph } from './conformance.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('WorkerRunner', () => {
  test('keeps polling while there is work and idles when there is none', async () => {
    let queue = 5;
    const worker: ExecutionWorker = { runOnce: async () => (queue > 0 ? (queue--, 1) : 0) };
    const r = new WorkerRunner(worker, { idleMs: 20 });
    r.start();
    await sleep(100);
    await r.stop();
    assert.equal(r.metrics.jobsHandled, 5);
    assert.ok(r.metrics.passes >= 6 && r.metrics.passes < 20, `passes ${r.metrics.passes}`);
    assert.equal(r.metrics.running, false);
  });

  test('stop waits for the pass in hand and starts no new one', async () => {
    let calls = 0;
    let finished = false;
    const worker: ExecutionWorker = {
      runOnce: async () => {
        calls++;
        await sleep(80);
        finished = true;
        return 1;
      },
    };
    const r = new WorkerRunner(worker, { idleMs: 10 });
    r.start();
    await sleep(10);
    await r.stop();
    assert.equal(finished, true, 'in-flight pass completed before stop resolved');
    assert.equal(calls, 1);
  });

  test('backs off exponentially on errors and recovers', async () => {
    let n = 0;
    const errors: string[] = [];
    const worker: ExecutionWorker = {
      runOnce: async () => {
        n++;
        if (n <= 3) throw new Error(`db down ${n}`);
        return 0;
      },
    };
    const r = new WorkerRunner(worker, { idleMs: 1_000, errorBackoffMs: 10, maxErrorBackoffMs: 40, onError: (e) => errors.push((e as Error).message) });
    const t0 = Date.now();
    r.start();
    while (n < 4) await sleep(5);
    const waited = Date.now() - t0;
    await r.stop();
    assert.deepEqual(errors, ['db down 1', 'db down 2', 'db down 3']);
    assert.ok(waited >= 10 + 20 + 40 - 5, `waited ${waited}ms`);
    assert.equal(r.metrics.consecutiveErrors, 0);
    assert.equal(r.metrics.errors, 3);
  });

  test('metrics in Prometheus text format', () => {
    const text = prometheusText({ passes: 3, jobsHandled: 2, errors: 1, consecutiveErrors: 0, lastPassAt: null, running: true }, { worker: 'w"1' });
    assert.match(text, /^workflow_worker_jobs_total\{worker="w_1"\} 2$/m);
    assert.match(text, /^workflow_worker_up\{worker="w_1"\} 1$/m);
  });
});

describe('Worker process', () => {
  let db: Db;
  before(async () => { db = await freshDb(); });
  after(async () => { await db.end(); });

  test('runs service steps in the background and stops cleanly on SIGTERM', async () => {
    const backend = new PgExecutionBackend(db);
    const { definitionId } = await backend.publish('worker-main', serviceGraph('dev.echo'));
    const inst = await backend.start(definitionId, { x: 1 }, 'u');

    const child = spawn(process.execPath, ['--import', 'tsx', 'src/runtime/worker-main.ts'], {
      env: { ...process.env, WORKER_ID: 'w-test', METRICS_PORT: '19464' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    try {
      for (let i = 0; i < 100 && (await backend.getInstance(inst.id)).activeNodes[0] !== 'after'; i++) await sleep(100);
      assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['after'], out);
      assert.deepEqual((await backend.getInstance(inst.id)).data.call, { echoed: ['input'] });
      const metrics = await (await fetch('http://127.0.0.1:19464/metrics')).text();
      assert.match(metrics, /workflow_worker_jobs_total\{worker="w-test"\} [1-9]/);
    } finally {
      child.kill('SIGTERM');
    }
    const [code] = await once(child, 'exit');
    assert.equal(code, 0, out);
    assert.match(out, /"msg":"stopped"/);
  });
});
