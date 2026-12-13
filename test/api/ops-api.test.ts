/**
 * Operations API (Phase 6: AT-11, AT-14, AT-17): dashboard, SLA warning before breach, the
 * exception queue with retry / skip with manual values / cancel, and suspend / resume / cancel of
 * an instance with parallel work and a timer. Process Owners see only their teams' workflows.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createApi } from '../../src/api/server.js';
import type { Db } from '../../src/db/pool.js';
import { ArtifactService } from '../../src/design/artifacts.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { DataService } from '../../src/data/service.js';
import { OpsService } from '../../src/ops/service.js';
import { ManualClock } from '../../src/runtime/clock.js';
import { PgExecutionBackend, PgExecutionWorker } from '../../src/runtime/pg-backend.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
const HOUR = 3_600_000;
let db: Db;
let backend: PgExecutionBackend;
let worker: PgExecutionWorker;
let server: Server;
let base: string;
let token: (user: string) => Promise<string>;
const clock = new ManualClock(Date.UTC(2026, 11, 14, 2));
const users: Record<string, [string[], string]> = {
  dana: [['workflow_designer'], '/org/platform'],
  erin: [['change_approver'], '/org/platform'],
  olga: [['process_owner'], '/org/platform'],
  otto: [['process_owner'], '/org/team_b'],
  bob: [['task_worker'], '/org/team_b'],
  root: [['platform_admin'], '/org/platform'],
};
let failing = true;

async function call(user: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(user)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function publish(key: string, ownerTeam: string, graph: WorkflowGraph): Promise<string> {
  const v = await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key, name: key, ownerTeam, body: { graph } });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  const cr = await call('dana', 'POST', `/api/versions/${v.body.id}/submit`, { title: 'publish' });
  assert.equal(cr.status, 200, JSON.stringify(cr.body));
  assert.equal((await call('erin', 'POST', `/api/change-requests/${cr.body.changeRequestId}/review`, { decision: 'approve' })).status, 200);
  return (await db.query(
    `SELECT r.runtime_definition_id AS id FROM design.releases r JOIN design.artifacts a ON a.id = r.workflow_artifact_id WHERE a.key = $1`, [key])).rows[0].id;
}

const drain = async (stepMs = 1000) => {
  for (let i = 0; i < 20; i++) {
    clock.advance(stepMs);
    if ((await worker.runOnce()) === 0) return;
  }
};
const openTasks = async (id: string) => (await backend.listTasks(id)).filter((t) => t.status === 'open');

before(async () => {
  db = await freshDb();
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  token = (u) => new SignJWT({ preferred_username: u, groups: [users[u]![1]], roles: users[u]![0] })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'Org');
  await dir.ensureTeam('platform', 'Platform', 'org');
  await dir.ensureTeam('team_b', 'Team B', 'org');
  backend = new PgExecutionBackend(db, clock);
  worker = new PgExecutionWorker(db, backend, {
    pay: async () => {
      if (failing) throw new Error('HTTP 500 from the payment Mock');
      return { ref: 'PAY-1', amount: 1200 };
    },
  }, { id: 'w', leaseMs: 60_000 }, clock);
  const registry = new ComponentRegistry();
  server = createApi({
    db, backend, artifacts: new ArtifactService(db, backend, registry), ops: new OpsService(db, backend, new DataService(db)),
    inbox: new TaskInbox(db, backend, new TaskScreenService(backend, registry)),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

// request (platform, SLA 10 h, warn 2 h before) → pay (service, 2 attempts) → end
const payGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'request', type: 'task', label: 'ยื่นคำขอ', assignee: 'platform', slaMs: 10 * HOUR, slaWarnMs: 2 * HOUR },
    { id: 'pay', type: 'service', handler: 'pay', maxAttempts: 2, backoffMs: 1, mapping: [{ target: 'payment.amount', expr: { var: 'pay.amount' }, type: 'number' }] },
    { id: 'end', type: 'end' },
  ],
  edges: [{ id: 'e1', from: 'start', to: 'request' }, { id: 'e2', from: 'request', to: 'pay' }, { id: 'e3', from: 'pay', to: 'end' }],
};
// split → (review task, wait timer 1 h) → join → end
const parGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'split', type: 'parallel' },
    { id: 'review', type: 'task', assignee: 'team_b' },
    { id: 'cool_off', type: 'timer', durationMs: HOUR },
    { id: 'join', type: 'join', policy: 'all' },
    { id: 'end', type: 'end' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'split' }, { id: 'e2', from: 'split', to: 'review' }, { id: 'e3', from: 'split', to: 'cool_off' },
    { id: 'e4', from: 'review', to: 'join' }, { id: 'e5', from: 'cool_off', to: 'join' }, { id: 'e6', from: 'join', to: 'end' },
  ],
};

let payDef: string;
let parDef: string;

test('dashboard and SLA: warning before the due time, then breach; each Process Owner sees only their workflows (AT-11)', async () => {
  payDef = await publish('payment', 'platform', payGraph);
  parDef = await publish('parallel_review', 'team_b', parGraph);

  const inst = await backend.start(payDef, {}, 'alice');
  const [t] = await openTasks(inst.id);
  assert.equal(t!.slaState, 'ok');
  clock.advance(8 * HOUR - 60_000);
  await worker.runOnce();
  assert.equal((await openTasks(inst.id))[0]!.slaState, 'ok', 'not yet');
  clock.advance(120_000);
  await worker.runOnce();
  assert.equal((await openTasks(inst.id))[0]!.slaState, 'warning', '2 h before the due time');
  const dash = (await call('olga', 'GET', '/api/ops/dashboard')).body;
  assert.deepEqual(dash.workflows.map((w: any) => w.key), ['payment'], 'olga owns payment only');
  assert.deepEqual(dash.workflows[0].openTasks, { ok: 0, warning: 1, breached: 0 });
  assert.deepEqual(dash.teams, [{ team: 'platform', open: 1, unclaimed: 1, breached: 0 }]);
  clock.advance(2 * HOUR);
  await worker.runOnce();
  assert.equal((await openTasks(inst.id))[0]!.slaState, 'breached');
  assert.deepEqual((await backend.history(inst.id)).filter((e) => e.type.startsWith('task.sla')).map((e) => e.type), ['task.sla_warning', 'task.sla_breached']);
  assert.deepEqual((await call('olga', 'GET', '/api/ops/dashboard')).body.workflows[0].openTasks, { ok: 0, warning: 0, breached: 1 });

  assert.deepEqual((await call('otto', 'GET', '/api/ops/dashboard')).body.workflows.map((w: any) => w.key), ['parallel_review']);
  assert.deepEqual((await call('root', 'GET', '/api/ops/dashboard')).body.workflows.map((w: any) => w.key), ['parallel_review', 'payment']);
  assert.equal((await call('bob', 'GET', '/api/ops/dashboard')).status, 403, 'a worker has no operations view');
  assert.equal((await call('dana', 'GET', `/api/ops/instances/${inst.id}`)).status, 403);
  assert.equal((await call('otto', 'GET', `/api/ops/instances/${inst.id}`)).status, 403, 'not otto\'s workflow');
  const list = (await call('olga', 'GET', '/api/ops/instances?workflow=payment')).body;
  assert.deepEqual(list.map((i: any) => [i.id, i.status, i.at, i.sla]), [[inst.id, 'running', ['request'], 'breached']]);
  await backend.cancel(inst.id, 'test', 'clean up');
});

test('exception queue: retry, skip with manual values, cancel; every action needs a reason and is audited (AT-14)', async () => {
  const start = async () => {
    const inst = await backend.start(payDef, {}, 'alice');
    await backend.completeTask((await openTasks(inst.id))[0]!.id, 'alice', {});
    await drain();
    return inst.id;
  };
  failing = true;
  const [i1, i2, i3] = [await start(), await start(), await start()];
  const queue = (await call('olga', 'GET', '/api/ops/incidents')).body;
  assert.equal(queue.length, 3);
  assert.deepEqual([queue[0].workflow, queue[0].label, queue[0].attempts, queue[0].kind], ['payment', 'pay', 2, 'service']);
  assert.match(queue[0].message, /HTTP 500/);
  assert.deepEqual((await call('otto', 'GET', '/api/ops/incidents')).body, [], 'otto sees only his workflows');
  const inc = (id: string) => queue.find((q: any) => q.instanceId === id).id;

  // Retry: refused without a reason or for someone else's workflow; with the Mock fixed it completes.
  assert.equal((await call('otto', 'POST', `/api/ops/incidents/${inc(i1)}/retry`, { reason: 'x' })).status, 403);
  assert.equal((await call('olga', 'POST', `/api/ops/incidents/${inc(i1)}/retry`, { reason: ' ' })).status, 422);
  assert.equal((await call('olga', 'POST', `/api/ops/incidents/${inc(i1)}/retry`, { reason: 'x', output: {} })).status, 422, 'manual values only with skip');
  failing = false;
  const retried = await call('olga', 'POST', `/api/ops/incidents/${inc(i1)}/retry`, { reason: 'ระบบชำระเงินกลับมาแล้ว' });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
  assert.deepEqual([retried.body.status, retried.body.resolution, retried.body.resolvedBy], ['resolved', 'retry', 'olga']);
  await drain();
  assert.equal((await backend.getInstance(i1)).status, 'completed');
  assert.equal(((await backend.getInstance(i1)).data as any).payment.amount, 1200);
  assert.equal((await call('olga', 'POST', `/api/ops/incidents/${inc(i1)}/retry`, { reason: 'again' })).status, 409, 'already resolved');

  // Skip with manual values: they go through the step's mapping like an answer would.
  assert.equal((await call('olga', 'POST', `/api/ops/incidents/${inc(i2)}/skip`, { reason: 'x', output: { amount: 'abc' } })).status, 422, 'must fit the mapping');
  const skipped = await call('olga', 'POST', `/api/ops/incidents/${inc(i2)}/skip`, { reason: 'ชำระที่เคาน์เตอร์แล้ว ใบเสร็จ R-77', output: { ref: 'R-77', amount: 990 } });
  assert.equal(skipped.status, 200, JSON.stringify(skipped.body));
  const done2 = (await backend.getInstance(i2)) as any;
  assert.deepEqual([done2.status, done2.data.payment.amount, done2.data.pay.ref], ['completed', 990, 'R-77']);

  // Cancel: the instance ends, with the reason in its history.
  assert.equal((await call('olga', 'POST', `/api/ops/incidents/${inc(i3)}/cancel`, { reason: 'ผู้ขอยกเลิกคำขอ' })).status, 200);
  assert.equal((await backend.getInstance(i3)).status, 'cancelled');
  const view = (await call('olga', 'GET', `/api/ops/instances/${i3}`)).body;
  assert.deepEqual(view.timeline.filter((e: any) => e.type === 'instance.cancelled').map((e: any) => [e.actor, e.reason]), [['olga', 'ผู้ขอยกเลิกคำขอ']]);
  assert.deepEqual(view.incidents.map((x: any) => [x.status, x.resolution]), [['resolved', 'cancel']]);

  assert.deepEqual((await call('olga', 'GET', '/api/ops/incidents')).body, []);
  assert.equal((await call('olga', 'GET', '/api/ops/incidents?status=resolved')).body.length, 3);
  const audit = (await db.query(`SELECT action, reason FROM audit.log WHERE resource_type = 'incident' AND decision = 'info' ORDER BY id`)).rows;
  assert.deepEqual(audit.map((r) => [r.action, r.reason]), [
    ['incident.retry', 'ระบบชำระเงินกลับมาแล้ว'], ['incident.skip', 'ชำระที่เคาน์เตอร์แล้ว ใบเสร็จ R-77'], ['incident.cancel', 'ผู้ขอยกเลิกคำขอ'],
  ]);
  const denied = (await db.query(`SELECT count(*)::int AS n FROM audit.log WHERE action = 'ops.manage' AND decision = 'deny'`)).rows[0].n;
  assert.equal(denied, 1, 'otto\'s attempt is audited');
});

test('suspend, resume and cancel an instance with parallel work and a timer (AT-17)', async () => {
  const inst = await backend.start(parDef, {}, 'bob');
  const id = inst.id;
  assert.deepEqual((await backend.getInstance(id)).activeNodes, ['cool_off', 'review']);
  assert.equal((await call('otto', 'POST', `/api/ops/instances/${id}/suspend`, {})).status, 422, 'a reason is required');
  assert.equal((await call('otto', 'POST', `/api/ops/instances/${id}/suspend`, { reason: 'รอเอกสารจากผู้ขอ' })).status, 200);
  assert.equal((await call('otto', 'POST', `/api/ops/instances/${id}/suspend`, { reason: 'again' })).status, 409);
  const [review] = await openTasks(id);
  await assert.rejects(backend.completeTask(review!.id, 'bob', {}), /suspended/);
  clock.advance(2 * HOUR);
  assert.equal(await worker.runOnce(), 0, 'the timer does not fire while suspended');
  assert.deepEqual((await backend.getInstance(id)).activeNodes, ['cool_off', 'review']);

  assert.equal((await call('otto', 'POST', `/api/ops/instances/${id}/resume`, { reason: 'ได้เอกสารแล้ว' })).status, 200);
  await drain();
  assert.deepEqual((await backend.getInstance(id)).activeNodes, ['join', 'review'], 'the timer fired after resume; review still open');

  assert.equal((await call('otto', 'POST', `/api/ops/instances/${id}/cancel`, { reason: 'ผู้ขอถอนคำขอ' })).status, 200);
  const counts = async (table: string) =>
    (await db.query(`SELECT status, count(*)::int AS n FROM rt.${table} WHERE instance_id = $1 GROUP BY 1 ORDER BY 1`, [id])).rows.map((r) => `${r.status}:${r.n}`);
  assert.equal((await backend.getInstance(id)).status, 'cancelled');
  assert.deepEqual(await counts('tasks'), ['cancelled:1']);
  assert.ok(!(await counts('tokens')).some((s) => /^(active|waiting):/.test(s)), (await counts('tokens')).join());
  assert.ok(!(await counts('jobs')).some((s) => /^(pending|running):/.test(s)), (await counts('jobs')).join());
  const audit = (await db.query(`SELECT action, reason FROM audit.log WHERE resource_type = 'instance' AND resource_id = $1 ORDER BY id`, [id])).rows;
  assert.deepEqual(audit.map((r) => [r.action, r.reason]), [
    ['instance.suspend', 'รอเอกสารจากผู้ขอ'], ['instance.resume', 'ได้เอกสารแล้ว'], ['instance.cancel', 'ผู้ขอถอนคำขอ'],
  ]);
});

test('a loop-guard incident: a person lets the loop go on (retry) and the step opens again', async () => {
  const g: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'fix', type: 'task', assignee: 'platform', maxVisits: 1 },
      { id: 'check', type: 'exclusive' },
      { id: 'end', type: 'end' },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'fix' }, { id: 'e2', from: 'fix', to: 'check' },
      { id: 'ok', from: 'check', to: 'end', default: true },
      { id: 'again', from: 'check', to: 'fix', return: true, condition: { '==': [{ var: 'fix.again' }, true] } },
    ],
  };
  const def = (await backend.publish('loopy', g)).definitionId;
  const inst = await backend.start(def, {}, 'alice');
  await backend.completeTask((await openTasks(inst.id))[0]!.id, 'alice', { again: true });
  assert.equal((await backend.getInstance(inst.id)).status, 'suspended');
  const [incident] = await backend.listIncidents(inst.id);
  await assert.rejects(backend.resolveIncident(incident!.id, 'skip', 'root', 'x'), /cannot be skipped/);
  await backend.resolveIncident(incident!.id, 'retry', 'root', 'รอบที่สองถูกต้อง');
  assert.equal((await backend.getInstance(inst.id)).status, 'running');
  const [t] = await openTasks(inst.id);
  assert.equal(t!.nodeId, 'fix');
  await backend.completeTask(t!.id, 'alice', { again: false });
  assert.equal((await backend.getInstance(inst.id)).status, 'completed');
});

test('an item shows what it is about: business key, else the first values filled in at the start', async () => {
  const keyed = await backend.start(payDef, { company: 'ACME' }, 'alice', { businessKey: 'REQ-7' });
  const plain = await backend.start(payDef, { applicant: { name: 'Somchai' }, company: 'ACME Ltd', n: 3 }, 'alice');
  const bare = await backend.start(payDef, {}, 'alice');
  const list = (await call('root', 'GET', '/api/ops/instances?workflow=payment&status=running')).body as Array<{ id: string; title: string | null }>;
  const title = (id: string) => list.find((r) => r.id === id)?.title;
  assert.equal(title(keyed.id), 'REQ-7');
  assert.equal(title(plain.id), 'ACME Ltd · Somchai');
  assert.equal(title(bare.id), null);
  assert.equal((await call('root', 'GET', `/api/ops/instances/${plain.id}`)).body.title, 'ACME Ltd · Somchai');
});

test('an item comes with its flow: finished steps, where it is now, and the paths taken', async () => {
  const inst = await backend.start(payDef, {}, 'alice');
  const v = (await call('root', 'GET', `/api/ops/instances/${inst.id}`)).body;
  assert.deepEqual(v.flow.active, ['request']);
  assert.deepEqual(v.flow.done, ['start']);
  assert.deepEqual(v.flow.taken, ['e1']);
  assert.deepEqual(v.flow.nodes.map((n: { id: string }) => n.id), ['start', 'request', 'pay', 'end']);
  assert.equal(v.flow.nodes.find((n: { id: string }) => n.id === 'pay').mapping, undefined, 'no mappings in the picture');
});

test('dashboard shows where running items wait: per step and team, with age and late counts, and the flow to draw', async () => {
  await backend.start(payDef, {}, 'alice');
  clock.advance(1000);
  const d = (await call('root', 'GET', '/api/ops/dashboard')).body;
  const pay = d.workflows.find((w: { key: string }) => w.key === 'payment');
  const step = pay.waiting.find((x: { nodeId: string }) => x.nodeId === 'request');
  assert.equal(step.team, 'platform');
  assert.equal(step.label, 'ยื่นคำขอ');
  assert.ok(step.count >= 1 && step.unclaimed === step.count);
  assert.ok(step.maxWaitSeconds >= step.avgWaitSeconds);
  assert.deepEqual(pay.flow.nodes.map((n: { id: string }) => n.id), ['start', 'request', 'pay', 'end']);
  assert.equal(pay.flow.active.length, 0);
});

test('finished work can be listed and searched, and an item reports how long each step and the whole item took', async () => {
  failing = false;
  const done = await backend.start(payDef, {}, 'alice');
  const [task] = await openTasks(done.id);
  await db.query(`INSERT INTO work.claims (task_id, user_id) SELECT $1, id FROM iam.users LIMIT 1`, [task!.id]);
  await backend.completeTask(task!.id, 'alice', {});
  await drain();
  const open = await backend.start(payDef, {}, 'alice');
  await backend.start(payDef, {}, 'alice').then((i) => backend.cancel(i.id, 'test', 'not needed'));

  const ids = async (qs: string) => ((await call('olga', 'GET', `/api/ops/instances?workflow=payment${qs}`)).body as any[]).map((i) => i.id);
  assert.ok((await ids('&status=completed')).includes(done.id));
  assert.ok(!(await ids('&status=completed')).includes(open.id), 'a running item is not finished work');
  assert.deepEqual(await ids(`&status=running&q=${open.id.slice(0, 8)}`), [open.id], 'search by id');
  assert.deepEqual(await ids(`&status=completed&q=${open.id.slice(0, 8)}`), [], 'search stays inside the chosen status');
  assert.equal((await ids('&status=completed,cancelled')).length, (await ids('&status=completed')).length + (await ids('&status=cancelled')).length);
  assert.deepEqual(await ids('&q=%25'), [], 'a % in the search is text, not a wildcard');

  const row = ((await call('olga', 'GET', '/api/ops/instances?workflow=payment&status=completed')).body as any[]).find((i) => i.id === done.id);
  assert.ok(row.endedAt && row.totalSeconds >= 0);

  const v = (await call('olga', 'GET', `/api/ops/instances/${done.id}`)).body;
  assert.equal(v.timing.finished, true);
  assert.equal(v.timing.steps.length, 1);
  const s = v.timing.steps[0];
  assert.deepEqual([s.nodeId, s.open, s.visits], ['request', false, 1]);
  assert.ok(s.claimedAt && s.waitSeconds >= 0 && s.workSeconds >= 0 && s.completedAt);
  assert.equal(s.seconds, s.waitSeconds + s.workSeconds);

  const r = (await call('olga', 'GET', `/api/ops/instances/${open.id}`)).body;
  assert.deepEqual([r.timing.finished, r.timing.endedAt, r.timing.steps[0].open, r.timing.steps[0].waitSeconds], [false, null, true, null]);
  await backend.cancel(open.id, 'test', 'clean up');
});
