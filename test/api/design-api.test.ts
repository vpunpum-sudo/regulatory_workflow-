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
import { engineeringGraph } from '../ui/fixtures.js';
import { newField, rebuildSchema, type ScreenBody } from '../../src/ui/designer.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let server: Server;
let base: string;
let token: (user: string) => Promise<string>;
const users: Record<string, string[]> = { dana: ['workflow_designer'], dino: ['workflow_designer'], erin: ['change_approver'], bob: ['task_worker'] };

async function call(user: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(user)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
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

test('Builder API: create, lock, save, validate, submit, review, list, export/import', async () => {
  assert.equal((await call('bob', 'GET', '/api/artifacts')).status, 403);
  const broken = { graph: { nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], edges: [] } };
  const created = await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'engineering', name: 'งานติดตั้ง', ownerTeam: 'platform', body: broken });
  assert.equal(created.status, 200);
  const id = created.body.id;

  assert.match((await call('dana', 'POST', `/api/versions/${id}/validate`)).body.problems.join('\n'), /no outgoing edge/);
  assert.equal((await call('dana', 'POST', `/api/versions/${id}/submit`, { title: 'v1' })).status, 422);

  const view = (await call('dino', 'GET', `/api/versions/${id}`)).body;
  assert.equal(view.lock.username, 'dana', 'shows who is editing');
  assert.equal((await call('dino', 'PUT', `/api/versions/${id}`, { body: { graph: engineeringGraph }, rowVersion: view.rowVersion })).status, 409);
  const saved = await call('dana', 'PUT', `/api/versions/${id}`, { body: { graph: engineeringGraph }, rowVersion: view.rowVersion });
  assert.equal(saved.status, 200);
  assert.equal((await call('dana', 'PUT', `/api/versions/${id}`, { body: { graph: engineeringGraph }, rowVersion: view.rowVersion })).status, 409, 'stale row version');
  // The list offers the latest version's task steps, so a new screen can be created for one of them.
  const listed = ((await call('dana', 'GET', '/api/artifacts?kind=workflow')).body as any[]).find((r) => r.key === 'engineering');
  assert.deepEqual(listed.taskNodes, engineeringGraph.nodes.filter((n) => n.type === 'task').map((n) => n.id).sort());
  assert.deepEqual((await call('dana', 'POST', `/api/versions/${id}/validate`)).body.problems, []);

  const cr = (await call('dana', 'POST', `/api/versions/${id}/submit`, { title: 'งานติดตั้ง v1' })).body.changeRequestId;
  const open = (await call('erin', 'GET', '/api/change-requests')).body;
  assert.deepEqual(open.map((c: any) => [c.title, c.requested_by, c.key, c.version]), [['งานติดตั้ง v1', 'dana', 'engineering', 1]]);
  assert.equal((await call('dana', 'POST', `/api/change-requests/${cr}/review`, { decision: 'approve' })).status, 403);
  const pub = await call('erin', 'POST', `/api/change-requests/${cr}/review`, { decision: 'approve', comment: 'ok' });
  assert.equal(pub.status, 200);
  assert.ok(pub.body.definitionId);

  const list = (await call('dana', 'GET', '/api/artifacts?kind=workflow')).body;
  assert.deepEqual(list.map((x: any) => [x.key, x.published_version, x.latest.status]), [['engineering', 1, 'published']]);

  const file = (await call('dana', 'GET', `/api/versions/${id}/export`)).body;
  const imported = await call('dana', 'POST', '/api/artifacts/import', { file: { ...file, key: 'engineering_copy' }, ownerTeam: 'platform' });
  assert.equal(imported.status, 200);
  assert.equal(imported.body.status, 'draft');
  const draft = await call('dino', 'POST', '/api/artifacts/workflow/engineering/drafts');
  assert.equal(draft.body.version, 2);
  assert.equal((await call('dana', 'POST', '/api/artifacts/workflow/engineering/drafts')).status, 409, 'one open draft at a time');
});

test('Screen Designer API: teams, a designed screen publishes, its fields are offered to later screens', async () => {
  assert.deepEqual((await call('dana', 'GET', '/api/teams')).body.map((t: any) => t.key), ['platform']);
  assert.equal((await call('bob', 'GET', '/api/screen-fields')).status, 403);

  let body: ScreenBody = { nodeId: 'p_req', dataSchema: { type: 'object', properties: {} }, fields: [], actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['platform'] }] };
  body = { ...body, fields: [newField(body, 'core.number', 'จำนวน', ['platform'])] };
  body = { ...body, dataSchema: rebuildSchema(body) };
  const created = await call('dana', 'POST', '/api/artifacts', { kind: 'screen', key: 'scr_designed', name: 'ออกแบบ', ownerTeam: 'platform', body });
  assert.equal(created.status, 200);
  assert.deepEqual((await call('dana', 'POST', `/api/versions/${created.body.id}/validate`)).body.problems, []);
  assert.deepEqual((await call('dana', 'GET', '/api/screen-fields')).body, [], 'drafts are not offered');

  const cr = (await call('dana', 'POST', `/api/versions/${created.body.id}/submit`, { title: 'หน้าจอ' })).body.changeRequestId;
  assert.equal((await call('erin', 'POST', `/api/change-requests/${cr}/review`, { decision: 'approve' })).status, 200);
  const offered = (await call('dana', 'GET', '/api/screen-fields')).body;
  assert.deepEqual(offered.map((f: any) => [f.screen, f.path, f.component, f.schema]), [['scr_designed', 'p_req.field_1', 'core.number', { type: 'number' }]]);
});
