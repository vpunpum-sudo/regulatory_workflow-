import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../src/db/pool.js';
import { WorkflowEngine } from '../src/engine/engine.js';
import {
  ConflictError,
  IdempotencyKeyReuseError,
  ImmutableVersionError,
  ValidationError,
} from '../src/engine/errors.js';
import { freshDb, reviewGraph } from './helpers.js';

let db: Db;
let engine: WorkflowEngine;

before(async () => {
  db = await freshDb();
  engine = new WorkflowEngine(db);
});
after(async () => {
  await db.end();
});

let n = 0;
async function publishedVersion() {
  const wf = await engine.createWorkflow(`wf-${++n}`, 'Product registration');
  const draft = await engine.createDraftVersion(wf.id, reviewGraph);
  return engine.publishVersion(draft.id);
}

async function openTask(instanceId: string, nodeId: string) {
  const task = (await engine.listTasks(instanceId)).find((t) => t.nodeId === nodeId && t.status === 'open');
  assert.ok(task, `open task at ${nodeId}`);
  return task;
}

describe('versions', () => {
  test('drafts get increasing version numbers and can be edited', async () => {
    const wf = await engine.createWorkflow('versions-1', 'V');
    const v1 = await engine.createDraftVersion(wf.id, reviewGraph);
    const v2 = await engine.createDraftVersion(wf.id, reviewGraph);
    assert.equal(v1.version, 1);
    assert.equal(v2.version, 2);
    const edited = await engine.updateDraftGraph(v1.id, {
      ...reviewGraph,
      nodes: reviewGraph.nodes.map((nd) => (nd.id === 'review' ? { ...nd, label: 'Senior review' } : nd)),
    });
    assert.equal(edited.graph.nodes.find((nd) => nd.id === 'review')?.label, 'Senior review');
  });

  test('published versions reject graph edits, in the engine and in the database', async () => {
    const v = await publishedVersion();
    await assert.rejects(engine.updateDraftGraph(v.id, reviewGraph), ImmutableVersionError);
    await assert.rejects(engine.publishVersion(v.id), ImmutableVersionError);
    await assert.rejects(
      db.query(`UPDATE workflow_versions SET graph = '{"nodes":[],"edges":[]}' WHERE id = $1`, [v.id]),
      (err: any) => err.code === 'WF001',
    );
    await assert.rejects(
      db.query(`UPDATE workflow_versions SET status = 'draft', published_at = NULL WHERE id = $1`, [v.id]),
      (err: any) => err.code === 'WF001',
    );
    await assert.rejects(db.query('DELETE FROM workflow_versions WHERE id = $1', [v.id]), (err: any) => err.code === 'WF001');
    assert.deepEqual((await engine.getVersion(v.id)).graph, reviewGraph);
  });

  test('invalid graphs are rejected', async () => {
    const wf = await engine.createWorkflow('versions-bad', 'Bad');
    await assert.rejects(
      engine.createDraftVersion(wf.id, { nodes: [{ id: 'a', type: 'task' }], edges: [] }),
      ValidationError,
    );
  });

  test('instances cannot start on a draft version', async () => {
    const wf = await engine.createWorkflow('versions-draft', 'Draft');
    const draft = await engine.createDraftVersion(wf.id, reviewGraph);
    await assert.rejects(engine.startInstance(draft.id, 'SUBJ', 'alice'), ConflictError);
    await assert.rejects(
      db.query('INSERT INTO workflow_instances (version_id, subject) VALUES ($1, $2)', [draft.id, 'x']),
      (err: any) => err.code === 'WF002',
    );
  });
});

describe('runtime', () => {
  let versionId: string;
  beforeEach(async () => {
    versionId = (await publishedVersion()).id;
  });

  test('happy path: prepare -> review -> approved, with a full event log', async () => {
    const inst = await engine.startInstance(versionId, 'DOSSIER-001', 'alice');
    assert.equal(inst.status, 'running');

    const prepare = await openTask(inst.id, 'prepare');
    await engine.submitTask(prepare.id, 'alice', { files: ['dossier.pdf'] });
    await engine.decideTask(prepare.id, 'alice', 'approved');

    const review = await openTask(inst.id, 'review');
    await engine.submitTask(review.id, 'bob', { findings: 'none' });
    await engine.decideTask(review.id, 'carol', 'approved', { comment: 'ok' });

    const done = await engine.getInstance(inst.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.outcome, 'approved');

    const types = (await engine.listEvents(inst.id)).map((e) => e.type);
    assert.deepEqual(types, [
      'instance.started',
      'task.created',
      'task.submitted',
      'task.approved',
      'task.created',
      'task.submitted',
      'task.approved',
      'instance.completed',
    ]);
  });

  test('rejection sends the dossier back for rework', async () => {
    const inst = await engine.startInstance(versionId, 'DOSSIER-002', 'alice');
    const prepare = await openTask(inst.id, 'prepare');
    await engine.submitTask(prepare.id, 'alice', {});
    await engine.decideTask(prepare.id, 'alice', 'approved');
    const review = await openTask(inst.id, 'review');
    await engine.submitTask(review.id, 'bob', {});
    await engine.decideTask(review.id, 'bob', 'rejected', { comment: 'missing stability data' });

    const rework = await openTask(inst.id, 'prepare');
    assert.notEqual(rework.id, prepare.id);
    assert.equal((await engine.getInstance(inst.id)).status, 'running');
  });

  test('concurrent submit of the same task: 1 succeeds, 9 rejected, a single event', async () => {
    const inst = await engine.startInstance(versionId, 'DOSSIER-003', 'alice');
    const task = await openTask(inst.id, 'prepare');

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => engine.submitTask(task.id, `user-${i}`, { attempt: i })),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    assert.equal(ok.length, 1);
    assert.equal(failed.length, 9);
    for (const f of failed) assert.ok(f.reason instanceof ConflictError, String(f.reason));

    const submitted = (await engine.listEvents(inst.id)).filter((e) => e.type === 'task.submitted');
    assert.equal(submitted.length, 1);
    const stored = (await engine.listTasks(inst.id)).find((t) => t.id === task.id)!;
    assert.equal(stored.status, 'submitted');
    assert.equal(stored.rowVersion, 2);
  });

  test('concurrent decisions on the same task: exactly one advances the instance', async () => {
    const inst = await engine.startInstance(versionId, 'DOSSIER-004', 'alice');
    const task = await openTask(inst.id, 'prepare');
    await engine.submitTask(task.id, 'alice', {});

    const results = await Promise.allSettled([
      engine.decideTask(task.id, 'r1', 'approved'),
      engine.decideTask(task.id, 'r2', 'rejected'),
      engine.decideTask(task.id, 'r3', 'approved'),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const decided = (await engine.listEvents(inst.id)).filter((e) => e.type === 'task.approved' || e.type === 'task.rejected');
    assert.equal(decided.length, 1);
    const active = (await engine.listTasks(inst.id)).filter((t) => t.status === 'open');
    assert.equal(active.length, 1);
  });

  test('idempotency key: 8 concurrent requests, one effect, same response', async () => {
    const inst = await engine.startInstance(versionId, 'DOSSIER-005', 'alice');
    const task = await openTask(inst.id, 'prepare');

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        engine.submitTask(task.id, 'alice', { files: ['a.pdf'] }, { idempotencyKey: `submit-${task.id}` }),
      ),
    );
    for (const r of results) assert.deepEqual(r, results[0]);
    const submitted = (await engine.listEvents(inst.id)).filter((e) => e.type === 'task.submitted');
    assert.equal(submitted.length, 1);
  });

  test('idempotent startInstance creates one instance', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => engine.startInstance(versionId, 'DOSSIER-006', 'alice', { idempotencyKey: 'start-006' })),
    );
    assert.equal(new Set(results.map((r) => r.id)).size, 1);
    const count = await db.query(`SELECT count(*)::int AS c FROM workflow_instances WHERE subject = 'DOSSIER-006'`);
    assert.equal(count.rows[0].c, 1);
  });

  test('reusing an idempotency key for a different request is rejected', async () => {
    const inst = await engine.startInstance(versionId, 'DOSSIER-007', 'alice');
    const task = await openTask(inst.id, 'prepare');
    await engine.submitTask(task.id, 'alice', { v: 1 }, { idempotencyKey: 'reuse-1' });
    await assert.rejects(engine.submitTask(task.id, 'alice', { v: 2 }, { idempotencyKey: 'reuse-1' }), IdempotencyKeyReuseError);
  });

  test('a failed command does not burn its idempotency key', async () => {
    const inst = await engine.startInstance(versionId, 'DOSSIER-008', 'alice');
    const task = await openTask(inst.id, 'prepare');
    await assert.rejects(engine.decideTask(task.id, 'bob', 'approved', { idempotencyKey: 'early' }), ConflictError);
    const row = await db.query(`SELECT 1 FROM idempotency_keys WHERE key = 'early'`);
    assert.equal(row.rowCount, 0);
  });

  test('events are append-only', async () => {
    const inst = await engine.startInstance(versionId, 'DOSSIER-009', 'alice');
    await assert.rejects(db.query(`UPDATE events SET actor = 'mallory' WHERE instance_id = $1`, [inst.id]), (e: any) => e.code === 'WF003');
    await assert.rejects(db.query('DELETE FROM events WHERE instance_id = $1', [inst.id]), (e: any) => e.code === 'WF003');
  });

  test('state survives a new engine and pool (nothing kept in memory)', async () => {
    const inst = await engine.startInstance(versionId, 'DOSSIER-010', 'alice');
    const task = await openTask(inst.id, 'prepare');
    await engine.submitTask(task.id, 'alice', { note: 'persisted' });

    const { createPool } = await import('../src/db/pool.js');
    const db2 = createPool();
    try {
      const engine2 = new WorkflowEngine(db2);
      const stored = (await engine2.listTasks(inst.id)).find((t) => t.id === task.id)!;
      assert.equal(stored.status, 'submitted');
      assert.deepEqual(stored.payload, { note: 'persisted' });
      await engine2.decideTask(task.id, 'bob', 'approved');
      assert.ok(await openTask(inst.id, 'review'));
    } finally {
      await db2.end();
    }
  });
});
