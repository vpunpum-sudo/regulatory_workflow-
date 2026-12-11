import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createApi } from '../../src/api/server.js';
import type { Db } from '../../src/db/pool.js';
import { DataService } from '../../src/data/service.js';
import { ArtifactService } from '../../src/design/artifacts.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import type { HandlerRegistry } from '../../src/runtime/backend.js';
import { ManualClock } from '../../src/runtime/clock.js';
import { PgExecutionBackend, PgExecutionWorker } from '../../src/runtime/pg-backend.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let server: Server;
let base: string;
let backend: PgExecutionBackend;
let worker: PgExecutionWorker;
let token: (user: string) => Promise<string>;
const users: Record<string, [string[], string[]]> = {
  dana: [['workflow_designer'], ['/org/platform']],
  gus: [['workflow_designer'], ['/org/team_gis']],
  bob: [['task_worker'], ['/org/team_b']],
};
const calls: Record<string, unknown>[] = [];
const handlers: HandlerRegistry = {
  'mock.survey': async (input) => {
    calls.push(input);
    return { length_m: '1,250', status: 'ok' };
  },
};

async function call(user: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(user)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

const drain = async () => {
  for (let i = 0; i < 20; i++) if ((await worker.runOnce()) === 0) return;
};

before(async () => {
  db = await freshDb();
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  token = (u) => new SignJWT({ preferred_username: u, groups: users[u]![1], roles: users[u]![0] })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'Org');
  for (const t of ['platform', 'team_gis', 'team_b']) await dir.ensureTeam(t, t, 'org');
  const clock = new ManualClock();
  backend = new PgExecutionBackend(db, clock);
  worker = new PgExecutionWorker(db, backend, handlers, { id: 'w', leaseMs: 60_000 }, clock);
  const registry = new ComponentRegistry();
  const data = new DataService(db);
  server = createApi({
    db, backend, data, artifacts: new ArtifactService(db, backend, registry, data),
    inbox: new TaskInbox(db, backend, new TaskScreenService(backend, registry)),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const field = (key: string, dataType: string, classification: string) =>
    call('dana', 'PUT', `/api/data/fields/${key}`, { labelTh: key, dataType, classification, ownerTeam: 'platform' });
  assert.equal((await field('customer.phone', 'string', 'personal')).status, 200);
  assert.equal((await field('design.route_length_m', 'number', 'internal')).status, 200);
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    {
      id: 'req', type: 'task', assignee: 'team_b',
      mapping: [
        { target: 'customer.phone', expr: { trim: [{ var: 'req.phone' }] }, type: 'string', onConflict: 'fail' },
        { target: 'request.needed_by', expr: { to_date: [{ var: 'req.needed_by' }] }, type: 'date', required: true },
      ],
    },
    {
      id: 'survey', type: 'service', handler: 'mock.survey', maxAttempts: 3,
      input: [{ target: 'phone', expr: { var: 'customer.phone' }, required: true }],
      mapping: [{ target: 'design.route_length_m', expr: { to_number: [{ var: 'survey.length_m' }] }, type: 'number', required: true }],
    },
    { id: 'end', type: 'end' },
  ],
  edges: [{ id: 'e1', from: 'start', to: 'req' }, { id: 'e2', from: 'req', to: 'survey' }, { id: 'e3', from: 'survey', to: 'end' }],
  projection: ['customer.phone', 'request.needed_by', 'design.route_length_m'],
};

test('mapping at run time: values, handler input, history, lineage and projection', async () => {
  const { definitionId } = await backend.publish('mapped', graph);
  const inst = await backend.start(definitionId, {}, 'bob');
  const [task] = await backend.listTasks(inst.id);
  await assert.rejects(backend.completeTask(task!.id, 'bob', { phone: ' 081 ', needed_by: 'next week' }), /"request.needed_by": value is missing/,
    'a value that does not fit its rule rejects the completion');
  assert.equal((await backend.getTask(task!.id)).status, 'open', 'and nothing was stored');
  await backend.completeTask(task!.id, 'bob', { phone: ' 0812345678 ', needed_by: '20/12/2569' });
  await drain();

  const done = await backend.getInstance(inst.id);
  assert.equal(done.status, 'completed');
  assert.deepEqual(calls, [{ phone: '0812345678' }], 'the handler gets only its input mapping');
  assert.deepEqual(done.data.customer, { phone: '0812345678' });
  assert.deepEqual(done.data.request, { needed_by: '2026-12-20' });
  assert.deepEqual(done.data.design, { route_length_m: 1250 });

  const dana = (await call('dana', 'GET', `/api/instances/${inst.id}/data`)).body;
  assert.deepEqual(dana.lineage.map((l: any) => [l.path, l.nodeId, l.sources, l.workflow, l.version]), [
    ['customer.phone', 'req', ['req.phone'], 'mapped', 1],
    ['design.route_length_m', 'survey', ['survey.length_m'], 'mapped', 1],
    ['request.needed_by', 'req', ['req.needed_by'], 'mapped', 1],
  ]);
  assert.deepEqual(dana.history.map((h: any) => [h.path, h.old, h.value, h.actor]), [
    ['customer.phone', null, '0812345678', 'bob'],
    ['request.needed_by', null, '2026-12-20', 'bob'],
    ['design.route_length_m', null, 1250, 'system'],
  ]);
  const gus = (await call('gus', 'GET', `/api/instances/${inst.id}/data`)).body;
  assert.equal(gus.history[0].value, '•••', 'personal data is hidden outside its owner team (FR-DM-06)');
  assert.equal(gus.history[2].value, 1250);
  assert.equal((await call('bob', 'GET', `/api/instances/${inst.id}/data`)).status, 403);

  const byNumber = await call('gus', 'GET', '/api/data/search?workflow=mapped&path=design.route_length_m&from=1000&to=2000');
  assert.deepEqual(byNumber.body.map((r: any) => [r.instanceId, r.fields['design.route_length_m'], r.fields['customer.phone']]), [[inst.id, '1250', '•••']]);
  assert.equal((await call('gus', 'GET', '/api/data/search?workflow=mapped&path=design.route_length_m&from=2000')).body.length, 0);
  assert.equal((await call('dana', 'GET', '/api/data/search?workflow=mapped&path=request.needed_by&from=2026-12-01&to=2026-12-31')).body.length, 1);
  assert.equal((await call('dana', 'GET', '/api/data/search?workflow=mapped&path=customer.phone&eq=0812345678')).body.length, 1);
  assert.equal((await call('gus', 'GET', '/api/data/search?workflow=mapped&path=customer.phone&eq=0812345678')).status, 403,
    'searching by a field one may not see would reveal it');
});

test('a service result that does not fit its mapping becomes an incident without retries', async () => {
  const g: WorkflowGraph = {
    ...graph,
    nodes: graph.nodes.map((n) => n.id === 'survey' ? { ...n, mapping: [{ target: 'design.route_length_m', expr: { var: 'survey.status' }, type: 'number' }] } : n),
  };
  const { definitionId } = await backend.publish('mapped_bad', g);
  const inst = await backend.start(definitionId, {}, 'bob');
  const [task] = await backend.listTasks(inst.id);
  await backend.completeTask(task!.id, 'bob', { phone: '0899999999', needed_by: '2026-12-20' });
  await drain();
  const incidents = await backend.listIncidents(inst.id);
  assert.equal(incidents.length, 1);
  assert.match(incidents[0]!.message, /design.route_length_m.*is not number/);
  const view = await backend.getInstance(inst.id);
  assert.equal(view.status, 'running');
  assert.equal(view.data.survey, undefined, 'the result was not stored');
  const attempts = (await db.query(`SELECT attempts, status FROM rt.jobs WHERE instance_id = $1 AND node_id = 'survey'`, [inst.id])).rows;
  assert.deepEqual(attempts, [{ attempts: 1, status: 'dead' }]);
});

test('design time: workflow validation checks mappings; the editor gets typed sources', async () => {
  const body = {
    graph: {
      ...graph,
      nodes: graph.nodes.map((n) => n.id === 'req' ? { ...n, mapping: [...(n as any).mapping, { target: 'design.route_length_m', expr: { cat: ['ระยะ ', { var: 'req.phone' }] } }] } : n),
    },
  };
  const created = await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'mapped_design', name: 'Mapped', ownerTeam: 'platform', body });
  assert.equal(created.status, 200);
  const problems = (await call('dana', 'POST', `/api/versions/${created.body.id}/validate`)).body.problems;
  assert.ok(problems.some((m: string) => /rule 3 \(design.route_length_m\): .*string, but the target is number/.test(m)), problems.join('\n'));
  const sources = (await call('dana', 'GET', `/api/versions/${created.body.id}/data-sources`)).body;
  assert.ok(sources.some((s: any) => s.path === 'design.route_length_m' && s.type === 'number' && s.via === 'mapping'));
});

test('design time: the Builder can check an unsaved graph; nothing is stored', async () => {
  const created = await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'live_check', name: 'Live', ownerTeam: 'platform', body: { graph } });
  assert.equal(created.status, 200);
  const saved = (await call('dana', 'POST', `/api/versions/${created.body.id}/validate`)).body.problems;
  const loose = { graph: { ...graph, nodes: [...graph.nodes, { id: 'loose', type: 'task' }] } };
  const live = await call('dana', 'POST', `/api/versions/${created.body.id}/validate`, { body: loose });
  assert.equal(live.status, 200);
  assert.ok(live.body.problems.some((m: string) => /node "loose" is unreachable/.test(m)), live.body.problems.join('\n'));
  assert.deepEqual((await call('dana', 'POST', `/api/versions/${created.body.id}/validate`)).body.problems, saved, 'the draft is unchanged');
  assert.equal((await call('dana', 'POST', `/api/versions/${created.body.id}/validate`, { body: { graph: {} } })).status, 422);
  assert.equal((await call('bob', 'POST', `/api/versions/${created.body.id}/validate`, { body: loose })).status, 403);
});
