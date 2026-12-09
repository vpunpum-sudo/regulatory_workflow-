import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { SubmissionRejected, TaskScreenService } from '../../src/ui/task-screens.js';
import { freshDb } from '../helpers.js';
import { designScreen, engineeringGraph, requestScreen, sampleRequest } from './fixtures.js';

let db: Db;
before(async () => {
  db = await freshDb();
});
after(async () => {
  await db.end();
});

test('Scenario C through screens and engine: tampering is stopped on the server, valid work moves on', async () => {
  const backend = new PgExecutionBackend(db);
  const screens = new TaskScreenService(backend, new ComponentRegistry());
  const { definitionId } = await backend.publish('engineering', engineeringGraph);
  screens.bind(definitionId, requestScreen);
  screens.bind(definitionId, designScreen);

  const inst = await backend.start(definitionId, {}, 'alice');
  const taskA = (await backend.listTasks(inst.id)).find((t) => t.nodeId === 'a_request')!;
  await screens.submit(taskA.id, 'alice', 'team_a', { a_request: sampleRequest });

  const taskB = (await backend.listTasks(inst.id)).find((t) => t.nodeId === 'b_design')!;
  const view = await screens.open(taskB.id, 'team_b');
  assert.equal(view.fields.find((f) => f.path === 'a_request.customer.name')?.value, sampleRequest.customer.name);

  // B tries to change A's customer name together with its own work.
  await assert.rejects(
    screens.submit(taskB.id, 'bob', 'team_b', {
      a_request: { customer: { name: 'tampered' } },
      b_design: { route_length_m: 420, cable_type: 'FO-24' },
    }),
    (err: unknown) => err instanceof SubmissionRejected && err.errors.some((e) => e.path === 'a_request.customer.name' && e.code === 'forbidden'),
  );
  assert.equal((await backend.getTask(taskB.id)).status, 'open', 'rejected submission left the task open');

  // Team C (not assigned here) cannot submit B's screen either.
  await assert.rejects(screens.submit(taskB.id, 'carol', 'team_c', { b_design: { route_length_m: 1 } }), SubmissionRejected);

  await screens.submit(taskB.id, 'bob', 'team_b', { b_design: { route_length_m: 420, cable_type: 'FO-24', needs_permit: false } });
  const after = await backend.getInstance(inst.id);
  assert.deepEqual(after.activeNodes, ['c_approve']);
  assert.equal((after.data.a_request as typeof sampleRequest).customer.name, sampleRequest.customer.name);
  assert.deepEqual(after.data.b_design, { route_length_m: 420, cable_type: 'FO-24', needs_permit: false });
});
