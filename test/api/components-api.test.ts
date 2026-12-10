import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createApi } from '../../src/api/server.js';
import type { Db } from '../../src/db/pool.js';
import { ArtifactService } from '../../src/design/artifacts.js';
import { ComponentService } from '../../src/design/components.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { boqCalculator } from '../../src/ui/extensions.js';
import { freshDb } from '../helpers.js';
import { scenarioAGraph, scenarioAScreens } from '../../scenarios/definitions.js';
import { SimulationService } from '../../src/sim/service.js';
import { Simulator } from '../../src/sim/simulator.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let server: Server;
let base: string;
let registry: ComponentRegistry;
let token: (user: string) => Promise<string>;
const users: Record<string, string[]> = {
  dana: ['workflow_designer'],
  erin: ['change_approver'],
  // The AI Service identity, even when it is (wrongly) also given approver and designer roles.
  'ai.assistant': ['ai_service', 'change_approver', 'workflow_designer'],
};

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
  const r = await call('erin', 'POST', `/api/change-requests/${cr.body.changeRequestId}/review`, { decision: 'approve' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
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
  registry = new ComponentRegistry();
  const artifacts = new ArtifactService(db, backend, registry);
  const simulation = new SimulationService(db, artifacts, new Simulator(db, registry));
  server = createApi({
    db, backend, artifacts, simulation,
    components: new ComponentService(db, registry, artifacts, simulation),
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

const request = { subject: 'เครื่องพิมพ์สำนักงาน', amount_thb: 12000, needed_by: '2026-07-01', priority: 'normal', items: [{ name: 'เครื่องพิมพ์', qty: 1, price: 12000 }] };

test('Scenario E: register ext.boq_calculator, review, publish; existing workflows pass regression unchanged (AT-25)', async () => {
  for (const [key, body] of Object.entries(scenarioAScreens)) {
    await publish((await call('dana', 'POST', '/api/artifacts', { kind: 'screen', key, name: key, ownerTeam: 'platform', body })).body.id);
  }
  const v1 = (await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'purchase', name: 'ขอซื้อ', ownerTeam: 'platform', body: { graph: scenarioAGraph, screens: { a_request: 'scr_a_request', b_review: 'scr_a_review', c_approve: 'scr_a_approve' } } })).body;
  await publish(v1.id);
  assert.equal((await call('dana', 'PUT', '/api/workflows/purchase/sim-cases', { case: {
    name: 'อนุมัติรอบเดียว',
    steps: [
      { do: 'complete', node: 'a_request', as: 'team_a', data: { a_request: request } },
      { do: 'complete', node: 'b_review', as: 'team_b', data: { b_review: { recommendation: 'approve' } } },
      { do: 'complete', node: 'c_approve', as: 'team_c', data: { c_approve: { decision: 'approved' } } },
    ],
    expect: { status: 'completed', outcome: 'approved' },
  } })).status, 200);
  const snapshot = async () => (await db.query(
    `SELECT a.key, v.version, v.status, v.checksum FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id ORDER BY a.key, v.version`)).rows;
  const releases = async () => (await db.query('SELECT id, runtime_definition_id FROM design.releases ORDER BY id')).rows;
  const before = { versions: await snapshot(), releases: await releases() };

  // Not usable before it is published: not in the palette, and a screen using it does not validate.
  assert.ok(!(await call('dana', 'GET', '/api/components')).body.some((c: any) => c.key === 'ext.boq_calculator'));

  // Registration checks: core keys and code that is not in the build are refused; a bad manifest is refused.
  assert.match((await call('dana', 'POST', '/api/components', { manifest: { ...boqCalculator, key: 'core.boq' } })).body.message, /only extension components/);
  assert.match((await call('dana', 'POST', '/api/components', { manifest: { ...boqCalculator, key: 'ext.unknown' } })).body.message, /no implementation of ext.unknown/);
  assert.match((await call('dana', 'POST', '/api/components', { manifest: { ...boqCalculator, examples: { ...boqCalculator.examples, valid: ['x'] } } })).body.message, /contract test failed/);
  assert.equal((await call('erin', 'POST', '/api/components', { manifest: boqCalculator })).status, 403);

  const reg = await call('dana', 'POST', '/api/components', { manifest: boqCalculator });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  assert.deepEqual([reg.body.status, reg.body.contract], ['in_review', []]);
  assert.equal((await call('dana', 'POST', '/api/components', { manifest: boqCalculator })).status, 409);
  // The AI Service identity cannot approve it, nor can the developer.
  assert.equal((await call('ai.assistant', 'POST', `/api/components/${reg.body.id}/review`, { decision: 'approve' })).status, 403);
  assert.equal((await call('dana', 'POST', `/api/components/${reg.body.id}/review`, { decision: 'approve' })).status, 403);

  const ok = await call('erin', 'POST', `/api/components/${reg.body.id}/review`, { decision: 'approve' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.component.status, 'published');
  assert.deepEqual(ok.body.regression, [{ workflow: 'purchase', total: 1, passed: 1, failed: [] }]);
  assert.ok((await call('dana', 'GET', '/api/components')).body.some((c: any) => c.key === 'ext.boq_calculator'));
  assert.equal(registry.get('ext.boq_calculator')?.version, '1.0.0');

  // Nothing that existed changed: versions, checksums and releases are as they were.
  assert.deepEqual(await snapshot(), before.versions);
  assert.deepEqual(await releases(), before.releases);

  // A new workflow uses it.
  const scr = await call('dana', 'POST', '/api/artifacts', { kind: 'screen', key: 'scr_boq', name: 'ประเมินราคา', ownerTeam: 'platform', body: {
    nodeId: 'estimate',
    dataSchema: { type: 'object', properties: { estimate: { type: 'object', properties: { route_m: { type: 'number', minimum: 0 } } } } },
    fields: [{ path: 'estimate.route_m', component: 'ext.boq_calculator', label: { th: 'ความยาวแนวสาย' }, config: { pricePerMetre: 120 }, access: { team_b: 'edit' }, required: true, layout: { desktop: { span: 12 } } }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_b'] }],
  } });
  assert.equal(scr.status, 200, JSON.stringify(scr.body));
  await publish(scr.body.id);
  const wf = await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'estimate', name: 'ประเมินราคา', ownerTeam: 'platform', body: {
    graph: { nodes: [{ id: 'start', type: 'start' }, { id: 'estimate', type: 'task', assignee: 'team_b' }, { id: 'end', type: 'end' }],
      edges: [{ id: 'e1', from: 'start', to: 'estimate' }, { id: 'e2', from: 'estimate', to: 'end' }] },
    screens: { estimate: 'scr_boq' },
  } });
  await publish(wf.body.id);
  const sim = await call('dana', 'POST', `/api/versions/${wf.body.id}/simulate`, { case: { name: 'BOQ', steps: [{ do: 'complete', node: 'estimate', as: 'team_b', data: { estimate: { route_m: 1250.5 } } }], expect: { status: 'completed', data: { 'estimate.route_m': 1250.5 } } } });
  assert.equal(sim.body.passed, true, JSON.stringify(sim.body.steps));
  const bad = await call('dana', 'POST', `/api/versions/${wf.body.id}/simulate`, { case: { name: 'ติดลบ', steps: [{ do: 'complete', node: 'estimate', as: 'team_b', data: { estimate: { route_m: -1 } } }] } });
  assert.equal(bad.body.passed, false);

  const audit = await db.query(`SELECT action FROM audit.log WHERE action LIKE 'component.%' ORDER BY id`);
  assert.deepEqual(audit.rows.map((r) => r.action), ['component.register', 'component.approve']);
  await assert.rejects(db.query(`UPDATE design.components SET version = '9.9.9' WHERE id = $1`, [reg.body.id]), /is published and cannot change/);
});

test('the AI Service identity can read designs but cannot edit, submit or publish (AT-26)', async () => {
  assert.equal((await call('ai.assistant', 'GET', '/api/artifacts')).status, 200);
  const d = (await call('dana', 'POST', '/api/artifacts/workflow/purchase/drafts')).body;
  assert.equal((await call('ai.assistant', 'POST', `/api/versions/${d.id}/lock`)).status, 403);
  assert.equal((await call('ai.assistant', 'POST', `/api/versions/${d.id}/submit`, { title: 'by AI' })).status, 403);
  const cr = await call('dana', 'POST', `/api/versions/${d.id}/submit`, { title: 'same content' });
  assert.equal(cr.status, 200, JSON.stringify(cr.body));
  const r = await call('ai.assistant', 'POST', `/api/change-requests/${cr.body.changeRequestId}/review`, { decision: 'approve' });
  assert.equal(r.status, 403);
  const denied = await db.query(`SELECT count(*)::int AS n FROM audit.log WHERE decision = 'deny' AND reason = 'ai_service identity may only read'`);
  assert.ok(denied.rows[0].n >= 3, 'each refusal is audited');
});
