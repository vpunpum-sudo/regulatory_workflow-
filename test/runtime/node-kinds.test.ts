import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { Directory } from '../../src/iam/directory.js';
import type { MailMessage, Mailer } from '../../src/notify/mailer.js';
import { Notifier } from '../../src/notify/notifier.js';
import { validateGraph } from '../../src/runtime/definition.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { freshDb } from '../helpers.js';

let db: Db;
let backend: PgExecutionBackend;
before(async () => {
  db = await freshDb();
  backend = new PgExecutionBackend(db);
});
after(() => db.end());

const line = (...nodes: WorkflowGraph['nodes']): WorkflowGraph => ({
  nodes: [{ id: 'start', type: 'start' }, ...nodes, { id: 'end', type: 'end', outcome: 'done' }],
  edges: [{ id: 'start', type: 'start' }, ...nodes, { id: 'end', type: 'end' }].slice(0, -1).map((n, i, all) => ({ id: `e${i}`, from: n.id, to: all[i + 1] ? all[i + 1]!.id : 'end' })),
});

test('approval: the plain screen asks for a decision that a gateway can route on', async () => {
  const graph: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'check', type: 'task', kind: 'approval', assignee: 'team_a', label: 'Approve' },
      { id: 'gate', type: 'exclusive' },
      { id: 'yes', type: 'end', outcome: 'approved' },
      { id: 'no', type: 'end', outcome: 'rejected' },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'check' },
      { id: 'e2', from: 'check', to: 'gate' },
      { id: 'e3', from: 'gate', to: 'yes', condition: { '==': [{ var: 'check.decision' }, 'approved'] } },
      { id: 'e4', from: 'gate', to: 'no', default: true },
    ],
  };
  const { definitionId } = await backend.publish('approval_flow', graph);
  const screens = new TaskScreenService(backend, new ComponentRegistry());
  for (const [decision, outcome] of [['approved', 'approved'], ['rejected', 'rejected']] as const) {
    const inst = await backend.start(definitionId, {}, 'u');
    const task = (await backend.listTasks(inst.id))[0]!;
    assert.equal((await backend.getTask(task.id)).kind, 'approval');
    const view = await screens.open(task.id, 'team_a');
    assert.deepEqual(view.fields.map((f) => f.path), ['check.decision', 'check.comment']);
    await assert.rejects(screens.submit(task.id, 'u', 'team_a', { check: { comment: 'no decision' } }), /decision/);
    await screens.submit(task.id, 'u', 'team_a', { check: { decision, comment: 'ok' } });
    const done = await backend.getInstance(inst.id);
    assert.equal(done.outcome, outcome);
  }
  assert.throws(() => validateGraph({ ...graph, nodes: graph.nodes.map((n) => (n.id === 'check' ? ({ ...n, kind: 'other' } as never) : n)) }), /kind must be "approval"/);
});

test('notification: e-mails the team once and the flow does not wait', async () => {
  const dir = new Directory(db);
  await dir.ensureOrgUnit('eng', 'Engineering');
  await dir.ensureTeam('team_n', 'Team N', 'eng');
  await dir.signIn({ subject: 'sub-n1', username: 'n1', email: 'n1@example.test', name: null, groups: ['/org/team_n'], roles: ['task_worker'] });
  const { definitionId } = await backend.publish('notify_flow', line({ id: 'tell', type: 'notify', team: 'team_n', subject: 'Heads up', message: 'Please look' }));
  const inst = await backend.start(definitionId, { secret: 'do-not-send' }, 'u');
  assert.equal(inst.status, 'completed', 'the flow went straight through');
  const sent: MailMessage[] = [];
  const mailer: Mailer = { send: async (m) => void sent.push(m) };
  const notifier = new Notifier(db, mailer, { appUrl: 'http://localhost:5173' });
  await notifier.runOnce();
  assert.deepEqual(sent.map((m) => m.to), ['n1@example.test']);
  assert.equal(sent[0]!.subject, 'Heads up');
  assert.match(sent[0]!.text, /Please look/);
  assert.doesNotMatch(sent[0]!.text, /do-not-send/);
  await notifier.runOnce();
  assert.equal(sent.length, 1, 'sent once');
  assert.throws(() => validateGraph(line({ id: 'tell', type: 'notify', team: '' } as never)), /needs a team key/);
});

test('sub-workflow: the parent waits, gets the outcome and data, and the call is pinned to a version', async () => {
  const child: WorkflowGraph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'work', type: 'task', assignee: 'team_a' }, { id: 'end', type: 'end', outcome: 'child_ok' }],
    edges: [{ id: 'c1', from: 'start', to: 'work' }, { id: 'c2', from: 'work', to: 'end' }],
  };
  const v1 = await backend.publish('child_flow', child);
  await backend.publish('child_flow', { ...child, nodes: child.nodes.map((n) => (n.id === 'end' ? { ...n, outcome: 'child_v2' } : n)) });
  const parent = line({
    id: 'call', type: 'subflow', workflow: 'child_flow', version: 1,
    input: [{ target: 'ref', expr: { var: 'input.ref' } }],
    mapping: [{ target: 'child_outcome', expr: { var: 'call.outcome' } }],
  });
  const { definitionId } = await backend.publish('parent_flow', parent);
  const inst = await backend.start(definitionId, { ref: 'R-1' }, 'u');
  assert.equal(inst.status, 'running');
  assert.deepEqual(inst.activeNodes, ['call']);
  const { rows } = await db.query('SELECT id, definition_id, data FROM rt.instances WHERE parent_instance_id = $1', [inst.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.definition_id, v1.definitionId, 'pinned to version 1');
  assert.deepEqual(rows[0]!.data.input, { ref: 'R-1' });

  const task = (await backend.listTasks(rows[0]!.id))[0]!;
  await backend.completeTask(task.id, 'u', { done: true });
  const after = await backend.getInstance(inst.id);
  assert.equal(after.status, 'completed');
  assert.equal(after.data.child_outcome, 'child_ok');
  assert.equal((after.data.call as { instanceId: string }).instanceId, rows[0]!.id);
});

test('sub-workflow: a call that finishes at once, a missing workflow, and cancelling the parent', async () => {
  const quick: WorkflowGraph = { nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end', outcome: 'quick' }], edges: [{ id: 'q1', from: 'start', to: 'end' }] };
  await backend.publish('quick_flow', quick);
  const fast = await backend.publish('fast_parent', line({ id: 'call', type: 'subflow', workflow: 'quick_flow' }));
  const done = await backend.start(fast.definitionId, {}, 'u');
  assert.equal(done.status, 'completed');
  assert.equal((done.data.call as { outcome: string }).outcome, 'quick');

  const missing = await backend.publish('missing_parent', line({ id: 'call', type: 'subflow', workflow: 'nope' }));
  const stuck = await backend.start(missing.definitionId, {}, 'u');
  assert.equal(stuck.status, 'suspended');
  const inc = (await db.query(`SELECT message FROM rt.incidents WHERE instance_id = $1`, [stuck.id])).rows[0]!;
  assert.match(inc.message, /no published workflow "nope"/);

  const slow: WorkflowGraph = { nodes: [{ id: 'start', type: 'start' }, { id: 'w', type: 'task' }, { id: 'end', type: 'end' }], edges: [{ id: 's1', from: 'start', to: 'w' }, { id: 's2', from: 'w', to: 'end' }] };
  await backend.publish('slow_flow', slow);
  const p = await backend.publish('slow_parent', line({ id: 'call', type: 'subflow', workflow: 'slow_flow' }));
  const running = await backend.start(p.definitionId, {}, 'u');
  const childId = (await db.query('SELECT id FROM rt.instances WHERE parent_instance_id = $1', [running.id])).rows[0]!.id as string;
  await backend.cancel(running.id, 'u', 'test');
  assert.equal((await backend.getInstance(childId)).status, 'cancelled', 'the called workflow ends with its caller');

  // A called workflow cancelled on its own sends the caller to an incident; retry calls it again.
  const again = await backend.start(p.definitionId, {}, 'u');
  const child2 = (await db.query('SELECT id FROM rt.instances WHERE parent_instance_id = $1', [again.id])).rows[0]!.id as string;
  await backend.cancel(child2, 'u', 'test');
  assert.equal((await backend.getInstance(again.id)).status, 'suspended');
  const open = (await db.query(`SELECT id FROM rt.incidents WHERE instance_id = $1 AND status = 'open'`, [again.id])).rows[0]!.id as string;
  await backend.resolveIncident(open, 'retry', 'u', 'call it again');
  const children = await db.query('SELECT status FROM rt.instances WHERE parent_instance_id = $1 ORDER BY created_at', [again.id]);
  assert.deepEqual(children.rows.map((r) => r.status), ['cancelled', 'running']);
});

test('sub-workflow: a workflow that calls itself stops at a depth limit instead of running away', async () => {
  const self = await backend.publish('loop_flow', line({ id: 'call', type: 'subflow', workflow: 'loop_flow' }));
  const inst = await backend.start(self.definitionId, {}, 'u');
  const { rows } = await db.query(`SELECT message FROM rt.incidents WHERE message LIKE '%levels deep%'`);
  assert.ok(rows.length >= 1);
  const stuck = await db.query(`SELECT count(*)::int AS n FROM rt.instances WHERE status = 'suspended' AND parent_instance_id IS NOT NULL`);
  assert.equal(stuck.rows[0]!.n, 1, 'the deepest call is the one that waits for a person');
  assert.equal((await backend.getInstance(inst.id)).status, 'running');
});
