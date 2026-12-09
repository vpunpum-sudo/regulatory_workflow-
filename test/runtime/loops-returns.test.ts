import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { freshDb } from '../helpers.js';

let db: Db;
let backend: PgExecutionBackend;
before(async () => {
  db = await freshDb();
  backend = new PgExecutionBackend(db);
});
after(() => db.end());

/**
 * intake → split ─┬─ legal ─────┐
 *                 └─ tech ──────┴─ join → approve ─(ok)→ end
 *                                          └─(return)→ intake
 * tech may also return straight to intake from inside the parallel region.
 */
const graph = (techOnReturn?: 'cancel_siblings' | 'keep_siblings', returnTo = 'intake'): WorkflowGraph => ({
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'intake', type: 'task', assignee: 'team_a' },
    { id: 'split', type: 'parallel' },
    { id: 'legal', type: 'task', assignee: 'team_b' },
    { id: 'tech', type: 'task', assignee: 'team_c' },
    { id: 'join', type: 'join', policy: 'all' },
    { id: 'approve', type: 'task', assignee: 'team_c' },
    { id: 'end', type: 'end', outcome: 'approved' },
  ],
  edges: [
    { id: 'e_start', from: 'start', to: 'intake' },
    { id: 'e_split', from: 'intake', to: 'split' },
    { id: 'b_legal', from: 'split', to: 'legal' },
    { id: 'b_tech', from: 'split', to: 'tech' },
    { id: 'legal_done', from: 'legal', to: 'join' },
    { id: 'tech_ok', from: 'tech', to: 'join', default: true },
    { id: 'tech_back', from: 'tech', to: returnTo, return: true, ...(techOnReturn ? { onReturn: techOnReturn } : {}), condition: { '==': [{ var: 'tech.result' }, 'rework'] } },
    { id: 'join_out', from: 'join', to: 'approve' },
    { id: 'approve_ok', from: 'approve', to: 'end', default: true },
    { id: 'approve_back', from: 'approve', to: 'intake', return: true, condition: { '==': [{ var: 'approve.result' }, 'rework'] } },
  ],
});
// tech and approve decide with conditions, so they need an exclusive in between: model that with
// conditions on task edges is not allowed (one outgoing edge per task). Insert decision nodes.
function withDecisions(g: WorkflowGraph): WorkflowGraph {
  const nodes = [...g.nodes, { id: 'tech_dec', type: 'exclusive' as const }, { id: 'approve_dec', type: 'exclusive' as const }];
  const edges = g.edges.map((e) => {
    if (e.id === 'tech_ok' || e.id === 'tech_back') return { ...e, from: 'tech_dec' };
    if (e.id === 'approve_ok' || e.id === 'approve_back') return { ...e, from: 'approve_dec' };
    return e;
  });
  edges.push({ id: 'tech_to_dec', from: 'tech', to: 'tech_dec' }, { id: 'approve_to_dec', from: 'approve', to: 'approve_dec' });
  return { nodes, edges };
}

async function open(instanceId: string) {
  const tasks = await backend.listTasks(instanceId);
  return Object.fromEntries(tasks.filter((t) => t.status === 'open').map((t) => [t.nodeId, t.id]));
}
const run = async (g: WorkflowGraph) => {
  const { definitionId } = await backend.publish(`lr_${Math.random().toString(36).slice(2, 8)}`, g);
  return (await backend.start(definitionId, {}, 'tester')).id;
};
const types = async (id: string) => (await backend.history(id)).map((e) => e.type);

test('loop through a join: rework after approval runs the parallel region again and the join fires again', async () => {
  const id = await run(withDecisions(graph()));
  for (let round = 1; round <= 3; round++) {
    let t = await open(id);
    await backend.completeTask(t.intake!, 'a', {});
    t = await open(id);
    assert.deepEqual(Object.keys(t).sort(), ['legal', 'tech'], `round ${round}: both branches open`);
    await backend.completeTask(t.legal!, 'b', {});
    await backend.completeTask(t.tech!, 'c', { result: 'ok' });
    t = await open(id);
    assert.deepEqual(Object.keys(t), ['approve'], `round ${round}: join fired`);
    await backend.completeTask(t.approve!, 'c', { result: round < 3 ? 'rework' : 'ok' });
  }
  const inst = await backend.getInstance(id);
  assert.equal(inst.status, 'completed');
  assert.equal((await types(id)).filter((x) => x === 'join.fired').length, 3);
});

test('return inside a parallel branch with cancel_siblings (default) cancels the other branch', async () => {
  const id = await run(withDecisions(graph()));
  let t = await open(id);
  await backend.completeTask(t.intake!, 'a', {});
  t = await open(id);
  await backend.completeTask(t.tech!, 'c', { result: 'rework' });
  t = await open(id);
  assert.deepEqual(Object.keys(t), ['intake'], 'legal was cancelled; back at intake');
  const legal = (await backend.listTasks(id)).find((x) => x.nodeId === 'legal')!;
  assert.equal(legal.status, 'cancelled');
  assert.ok((await types(id)).includes('return.siblings_cancelled'));

  // second round completes normally: a fresh fork, the join does not count the old tokens
  await backend.completeTask(t.intake!, 'a', {});
  t = await open(id);
  assert.deepEqual(Object.keys(t).sort(), ['legal', 'tech']);
  await backend.completeTask(t.legal!, 'b', {});
  await backend.completeTask(t.tech!, 'c', { result: 'ok' });
  t = await open(id);
  await backend.completeTask(t.approve!, 'c', { result: 'ok' });
  assert.equal((await backend.getInstance(id)).status, 'completed');
});

test('cancel_siblings also cancels a sibling already waiting at the join', async () => {
  const id = await run(withDecisions(graph()));
  let t = await open(id);
  await backend.completeTask(t.intake!, 'a', {});
  t = await open(id);
  await backend.completeTask(t.legal!, 'b', {});
  await backend.completeTask(t.tech!, 'c', { result: 'rework' });
  const waiting = await db.query(`SELECT count(*)::int AS n FROM rt.tokens WHERE instance_id = $1 AND node_id = 'join' AND status = 'waiting'`, [id]);
  assert.equal(waiting.rows[0]!.n, 0);
});

test('keep_siblings: only the returned branch is re-run and the join uses the kept result', async () => {
  // tech returns to itself through a rework step inside its branch's path back to the split
  const g = withDecisions(graph('keep_siblings', 'split'));
  const id = await run(g);
  let t = await open(id);
  await backend.completeTask(t.intake!, 'a', {});
  t = await open(id);
  await backend.completeTask(t.legal!, 'b', { opinion: 'fine' });
  await backend.completeTask(t.tech!, 'c', { result: 'rework' });
  t = await open(id);
  assert.deepEqual(Object.keys(t), ['tech'], 'legal is not asked again');
  assert.ok((await types(id)).includes('return.siblings_kept'));
  assert.ok((await types(id)).includes('parallel.branch_rerun'));
  await backend.completeTask(t.tech!, 'c', { result: 'ok' });
  t = await open(id);
  assert.deepEqual(Object.keys(t), ['approve'], 'join fired with the kept legal result');
  const inst = await backend.getInstance(id);
  assert.deepEqual(inst.data.legal, { opinion: 'fine' });
  assert.equal((await backend.listTasks(id)).filter((x) => x.nodeId === 'legal').length, 1);
});

test('loop guard suspends the instance with an incident', async () => {
  const g: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'fix', type: 'task', maxVisits: 3 },
      { id: 'dec', type: 'exclusive' },
      { id: 'end', type: 'end' },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'fix' },
      { id: 'e2', from: 'fix', to: 'dec' },
      { id: 'again', from: 'dec', to: 'fix', return: true, condition: { '==': [{ var: 'fix.again' }, true] } },
      { id: 'done', from: 'dec', to: 'end', default: true },
    ],
  };
  const id = await run(g);
  for (let i = 0; i < 3; i++) await backend.completeTask((await open(id)).fix!, 'x', { again: true });
  const inst = await backend.getInstance(id);
  assert.equal(inst.status, 'suspended');
  const inc = await backend.listIncidents(id);
  assert.match(inc[0]!.message, /loop guard: node "fix" entered more than 3 times/);
  assert.ok((await types(id)).includes('loop.guard_tripped'));
});

test('default loop guard is 20 visits', async () => {
  const g: WorkflowGraph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'fix', type: 'task' }, { id: 'dec', type: 'exclusive' }, { id: 'end', type: 'end' }],
    edges: [
      { id: 'e1', from: 'start', to: 'fix' },
      { id: 'e2', from: 'fix', to: 'dec' },
      { id: 'again', from: 'dec', to: 'fix', condition: true },
      { id: 'done', from: 'dec', to: 'end', default: true },
    ],
  };
  const id = await run(g);
  let n = 0;
  while ((await backend.getInstance(id)).status === 'running') {
    await backend.completeTask((await open(id)).fix!, 'x', {});
    n++;
  }
  assert.equal(n, 20);
});

test('validation of onReturn and maxVisits', async () => {
  const g = withDecisions(graph());
  const node = (patch: Record<string, unknown>) =>
    backend.publish('bad', { ...g, nodes: g.nodes.map((x) => (x.id === 'tech' ? ({ ...x, ...patch } as never) : x)) });
  const edge = (id: string, patch: Record<string, unknown>) =>
    backend.publish('bad', { ...g, edges: g.edges.map((x) => (x.id === id ? { ...x, ...patch } : x)) });
  await assert.rejects(node({ maxVisits: 0 }), /maxVisits/);
  await assert.rejects(edge('tech_back', { onReturn: 'both' }), /onReturn must be/);
  await assert.rejects(edge('legal_done', { onReturn: 'keep_siblings' }), /onReturn needs return/);
});
