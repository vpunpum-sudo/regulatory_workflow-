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
    db, backend, artifacts, inbox: new TaskInbox(db, backend, new TaskScreenService(backend, registry)),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

test('impact API: Scenario D on a published Scenario A, a screen change, and what depends on what', async () => {
  for (const [key, body] of Object.entries(scenarioAScreens)) {
    await publish((await call('dana', 'POST', '/api/artifacts', { kind: 'screen', key, name: key, ownerTeam: 'platform', body })).body.id);
  }
  const screens = { a_request: 'scr_a_request', b_review: 'scr_a_review', c_approve: 'scr_a_approve' };
  const v1 = (await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'purchase', name: 'ขอซื้อ', ownerTeam: 'platform', body: { graph: scenarioAGraph, screens } })).body;
  const fresh = (await call('dana', 'GET', `/api/versions/${v1.id}/impact`)).body;
  assert.deepEqual(fresh.workflows[0].report.items, [], 'a new workflow that reads only certain data');
  await publish(v1.id);

  // Scenario D: A → C directly.
  const draft = (await call('dana', 'POST', '/api/artifacts/workflow/purchase/drafts')).body;
  const graph = {
    ...scenarioAGraph,
    nodes: scenarioAGraph.nodes.filter((n) => n.id !== 'b_review'),
    edges: [...scenarioAGraph.edges.filter((e) => e.from !== 'b_review' && e.to !== 'b_review'), { id: 'e2d', from: 'a_request', to: 'c_approve' }],
  };
  await call('dana', 'PUT', `/api/versions/${draft.id}`, { body: { graph, screens: { a_request: 'scr_a_request', c_approve: 'scr_a_approve' } }, rowVersion: draft.rowVersion });
  assert.equal((await call('bob', 'GET', `/api/versions/${draft.id}/impact`)).status, 403);
  const d = (await call('dana', 'GET', `/api/versions/${draft.id}/impact`)).body;
  assert.equal(d.kind, 'workflow');
  const r = d.workflows[0].report;
  assert.deepEqual(r.items.map((i: any) => [i.severity, i.screen, i.path]), [['broken', 'scr_a_approve', 'b_review.recommendation']]);
  assert.deepEqual(r.screens.map((s: any) => [s.screen, s.status]), [['scr_a_request', 'unchanged'], ['scr_a_review', 'removed'], ['scr_a_approve', 'affected']]);
  assert.ok(r.changes.includes('- ลบขั้นตอน b_review (task)'));

  // A screen change: taking "detail" off the request screen breaks the screens that show it later.
  const sd = (await call('dana', 'POST', '/api/artifacts/screen/scr_a_request/drafts')).body;
  const body = { ...sd.body, fields: sd.body.fields.filter((f: any) => f.path !== 'a_request.detail') };
  await call('dana', 'PUT', `/api/versions/${sd.id}`, { body, rowVersion: sd.rowVersion });
  const s = (await call('dana', 'GET', `/api/versions/${sd.id}/impact`)).body;
  assert.equal(s.kind, 'screen');
  assert.deepEqual(s.workflows.map((w: any) => [w.key, w.report.items.map((i: any) => `${i.screen}:${i.path}`)]),
    [['purchase', ['scr_a_review:a_request.detail', 'scr_a_approve:a_request.detail']]]);

  const deps = (await call('dana', 'GET', '/api/dependents/screen/scr_a_review')).body;
  assert.deepEqual(deps.map((x: any) => [x.kind, x.key, x.status, x.via]), [['workflow', 'purchase', 'published', ['node b_review']]]);
  const comp = (await call('dana', 'GET', '/api/dependents/component/core.table')).body;
  assert.deepEqual(comp.map((x: any) => x.key), ['scr_a_approve', 'scr_a_request', 'scr_a_review']);
});
