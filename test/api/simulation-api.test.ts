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
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { freshDb } from '../helpers.js';
import { scenarioAGraph, scenarioAScreens } from '../../scenarios/definitions.js';
import { SimulationService } from '../../src/sim/service.js';
import { Simulator } from '../../src/sim/simulator.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let server: Server;
let base: string;
let token: (user: string) => Promise<string>;
const users: Record<string, string[]> = { dana: ['workflow_designer'], erin: ['change_approver'], bob: ['task_worker'] };

async function call(user: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(user)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}
async function publish(versionId: string) {
  const cr = await call('dana', 'POST', `/api/versions/${versionId}/submit`, { title: 'publish' });
  assert.equal(cr.status, 200, JSON.stringify(cr.body));
  assert.equal((await call('erin', 'POST', `/api/change-requests/${cr.body.changeRequestId}/review`, { decision: 'approve' })).status, 200);
}

before(async () => {
  db = await freshDb();
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  token = (u) => new SignJWT({ preferred_username: u, groups: ['/org/platform'], roles: users[u]! })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'Org');
  await dir.ensureTeam('platform', 'Platform', 'org');
  const backend = new PgExecutionBackend(db);
  const registry = new ComponentRegistry();
  const artifacts = new ArtifactService(db, backend, registry);
  server = createApi({
    db, backend, artifacts, simulation: new SimulationService(db, artifacts, new Simulator(db, registry)), inbox: new TaskInbox(db, backend, new TaskScreenService(backend, registry)),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

const request = {
  subject: 'เครื่องพิมพ์สำนักงาน', amount_thb: 12000, needed_by: '2026-07-01', priority: 'normal',
  items: [{ name: 'เครื่องพิมพ์', qty: 1, price: 12000 }],
};
const happy = {
  name: 'อนุมัติรอบเดียว',
  steps: [
    { do: 'complete', node: 'a_request', as: 'team_a', data: { a_request: request } },
    { do: 'complete', node: 'b_review', as: 'team_b', data: { b_review: { recommendation: 'approve' } } },
    { do: 'expect', openTasks: ['c_approve'] },
    { do: 'complete', node: 'c_approve', as: 'team_c', data: { c_approve: { decision: 'approved' } } },
  ],
  expect: { status: 'completed', outcome: 'approved', data: { 'a_request.total': 12000 } },
};
const rework = {
  name: 'ส่งกลับให้ทีม A',
  steps: [
    { do: 'complete', node: 'a_request', as: 'team_a', data: { a_request: request } },
    { do: 'complete', node: 'b_review', as: 'team_b', data: { b_review: { recommendation: 'reject' } } },
    { do: 'complete', node: 'c_approve', as: 'team_c', data: { c_approve: { decision: 'rework' } } },
  ],
  expect: { status: 'running', openTasks: ['a_request'] },
};

test('regression suite: saved cases guard a workflow change and a screen change before review', async () => {
  for (const [key, body] of Object.entries(scenarioAScreens)) {
    await publish((await call('dana', 'POST', '/api/artifacts', { kind: 'screen', key, name: key, ownerTeam: 'platform', body })).body.id);
  }
  const screens = { a_request: 'scr_a_request', b_review: 'scr_a_review', c_approve: 'scr_a_approve' };
  const v1 = (await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'purchase', name: 'ขอซื้อ', ownerTeam: 'platform', body: { graph: scenarioAGraph, screens } })).body;
  await publish(v1.id);

  assert.equal((await call('bob', 'PUT', '/api/workflows/purchase/sim-cases', { case: happy })).status, 403);
  assert.match((await call('dana', 'PUT', '/api/workflows/purchase/sim-cases', { case: { name: 'x', steps: [{ do: 'fly' }] } })).body.message, /do must be/);
  for (const c of [happy, rework]) assert.equal((await call('dana', 'PUT', '/api/workflows/purchase/sim-cases', { case: c })).status, 200);
  assert.deepEqual((await call('erin', 'GET', '/api/workflows/purchase/sim-cases')).body.map((c: any) => c.name), ['ส่งกลับให้ทีม A', 'อนุมัติรอบเดียว']);

  const base = (await call('dana', 'POST', `/api/versions/${v1.id}/regression`)).body;
  assert.deepEqual(base.map((s: any) => [s.workflow, s.passed, s.total]), [['purchase', 2, 2]], JSON.stringify(base));

  // Scenario D as a draft: the saved "approve" case now fails where team B used to review.
  const d = (await call('dana', 'POST', '/api/artifacts/workflow/purchase/drafts')).body;
  const graph = {
    ...scenarioAGraph,
    nodes: scenarioAGraph.nodes.filter((n) => n.id !== 'b_review'),
    edges: [...scenarioAGraph.edges.filter((e) => e.from !== 'b_review' && e.to !== 'b_review'), { id: 'e2d', from: 'a_request', to: 'c_approve' }],
  };
  await call('dana', 'PUT', `/api/versions/${d.id}`, { body: { graph, screens: { a_request: 'scr_a_request', c_approve: 'scr_a_approve' } }, rowVersion: d.rowVersion });
  const dRun = (await call('dana', 'POST', `/api/versions/${d.id}/regression`)).body[0];
  assert.equal(dRun.passed, 0);
  const step = dRun.results.find((r: any) => r.case === 'อนุมัติรอบเดียว').report.steps[1];
  assert.deepEqual([step.step, step.message], ['team_b ทำ b_review', 'ไม่มีงานที่เปิดอยู่ที่ขั้นตอน b_review']);

  // A screen draft that makes "detail" required: the suite of every workflow using it is run with it.
  const sd = (await call('dana', 'POST', '/api/artifacts/screen/scr_a_request/drafts')).body;
  const fields = sd.body.fields.map((f: any) => (f.path === 'a_request.detail' ? { ...f, required: true } : f));
  await call('dana', 'PUT', `/api/versions/${sd.id}`, { body: { ...sd.body, fields }, rowVersion: sd.rowVersion });
  const sRun = (await call('erin', 'POST', `/api/versions/${sd.id}/regression`)).body;
  assert.deepEqual(sRun.map((s: any) => [s.workflow, s.passed, s.total]), [['purchase', 0, 2]]);
  const latest = (await call('erin', 'GET', `/api/versions/${sd.id}/regression`)).body;
  assert.equal(latest.length, 2);
  assert.match(latest[0].failed, /team_a ทำ a_request: ระบบไม่รับข้อมูล: a_request.detail \(required\)/);

  const one = (await call('dana', 'POST', `/api/versions/${v1.id}/simulate`, { case: { name: 'ลอง', steps: [{ do: 'complete', node: 'a_request', as: 'team_a', data: { a_request: { subject: 'ab' } } }] } })).body;
  assert.equal(one.passed, false, 'the screen rules apply in simulation');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM rt.instances')).rows[0].n, 0, 'no simulated work is kept');
});
