/**
 * AT-31: a second org unit takes an existing workflow as a template. The platform admin adds the
 * unit and its teams (data, not code); its designer copies the workflow with a team mapping; its
 * own approver publishes it. Work and run data stay inside each unit.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createApi } from '../../src/api/server.js';
import type { Db } from '../../src/db/pool.js';
import { DataService } from '../../src/data/service.js';
import { ArtifactService, type ScreenBody } from '../../src/design/artifacts.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { freshDb } from '../helpers.js';
import { designScreen, engineeringGraph, requestScreen, sampleRequest } from '../ui/fixtures.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let server: Server;
let base: string;
let token: (user: string) => Promise<string>;
const users: Record<string, { groups: string[]; roles: string[] }> = {
  root: { groups: ['/org/platform'], roles: ['platform_admin'] },
  alice: { groups: ['/org/team_a'], roles: ['task_worker'] },
  bob: { groups: ['/org/team_b'], roles: ['task_worker'] },
  dana: { groups: ['/org/platform'], roles: ['workflow_designer'] },
  erin: { groups: ['/org/platform'], roles: ['change_approver'] },
  // Second unit (synthetic)
  nina: { groups: ['/org/north_a'], roles: ['task_worker'] },
  noah: { groups: ['/org/north_b'], roles: ['task_worker'] },
  ned: { groups: ['/org/north_platform'], roles: ['workflow_designer'] },
  nell: { groups: ['/org/north_platform'], roles: ['change_approver'] },
};

async function call(user: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { authorization: `Bearer ${await token(user)}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}

before(async () => {
  db = await freshDb();
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  token = (u) =>
    new SignJWT({ preferred_username: u, groups: users[u]!.groups, roles: users[u]!.roles })
      .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api')
      .setIssuedAt().setExpirationTime('5m').sign(privateKey);

  const dir = new Directory(db);
  await dir.ensureOrgUnit('engineering', 'ฝ่ายวิศวกรรม');
  for (const t of ['team_a', 'team_b', 'team_c', 'platform']) await dir.ensureTeam(t, t, 'engineering');
  const signIn = async (u: string) => (await dir.signIn({ subject: `sub-${u}`, username: u, email: null, name: null, ...users[u]! })).principal;

  const backend = new PgExecutionBackend(db);
  const registry = new ComponentRegistry();
  const data = new DataService(db);
  const artifacts = new ArtifactService(db, backend, registry, data);
  const dana = await signIn('dana');
  const erin = await signIn('erin');
  const body = (s: typeof designScreen): ScreenBody => { const { key: _k, version: _v, ...r } = s; return r; };
  for (const [key, s] of [['scr_request', requestScreen], ['scr_design', designScreen]] as const) {
    const v = await artifacts.create(dana, 'screen', key, key, 'platform', body(s));
    await artifacts.review(erin, await artifacts.submit(dana, v.id, key), 'approve');
  }
  const wf = await artifacts.create(dana, 'workflow', 'engineering', 'งานติดตั้ง', 'platform', { graph: engineeringGraph, screens: { a_request: 'scr_request', b_design: 'scr_design' } });
  await artifacts.review(erin, await artifacts.submit(dana, wf.id, 'v1'), 'approve');

  const screens = new TaskScreenService(backend, registry, (id) => artifacts.screensForDefinition(id));
  server = createApi({
    db, backend, inbox: new TaskInbox(db, backend, screens), artifacts, data,
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

const NORTH_MAP = { team_a: 'north_a', team_b: 'north_b', team_c: 'north_c', platform: 'north_platform' };

test('AT-31: a second org unit uses the workflow as a template, without code, and data does not cross units', async () => {
  // 1. The platform admin adds the unit and its teams through the API.
  assert.equal((await call('dana', 'POST', '/api/admin/org-units', { key: 'north', name: 'x' })).status, 403, 'only the platform admin');
  assert.equal((await call('root', 'POST', '/api/admin/org-units', { key: 'north', name: 'สาขาภาคเหนือ (สังเคราะห์)' })).status, 200);
  for (const t of Object.values(NORTH_MAP)) assert.equal((await call('root', 'POST', '/api/admin/teams', { key: t, name: t, orgUnit: 'north' })).status, 200);
  assert.equal((await call('root', 'POST', '/api/admin/teams', { key: 'team_a', name: 'x', orgUnit: 'north' })).status, 409, 'teams do not move between units');
  assert.deepEqual((await call('ned', 'GET', '/api/me')).body.orgUnits, ['north']);

  // 2. The north designer copies the workflow; every team must be mapped to a north team.
  const copy = (who: string, teamMap: Record<string, string>) => call(who, 'POST', '/api/artifacts/copy',
    { from: 'engineering', key: 'north_engineering', name: 'งานติดตั้ง (ภาคเหนือ)', ownerTeam: 'north_platform', teamMap, screenPrefix: 'north' });
  const missing = await copy('ned', { team_a: 'north_a' });
  assert.equal(missing.status, 422);
  assert.match(missing.body.message ?? missing.body.error ?? JSON.stringify(missing.body), /team "team_b" is not mapped/);
  const wrongUnit = await copy('ned', { ...NORTH_MAP, team_b: 'team_b' });
  assert.equal(wrongUnit.status, 422);
  assert.match(JSON.stringify(wrongUnit.body), /team \\"team_b\\" is not in org unit north/);
  assert.equal((await copy('dana', NORTH_MAP)).status, 403, 'an engineering designer cannot create in the north unit');
  const done = await copy('ned', NORTH_MAP);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(done.body.screens.map((s: any) => s.key).sort(), ['north_scr_design', 'north_scr_request']);
  assert.equal((await copy('ned', NORTH_MAP)).status, 409, 'a second copy under the same keys is refused');

  // The copy routes to north teams, field access names north teams, and the source is untouched.
  const wf = (await call('ned', 'GET', `/api/versions/${done.body.workflow.versionId}`)).body;
  assert.deepEqual(wf.body.graph.nodes.filter((n: any) => n.type === 'task').map((n: any) => n.assignee), ['north_a', 'north_b', 'north_c']);
  assert.deepEqual(wf.body.screens, { a_request: 'north_scr_request', b_design: 'north_scr_design' });
  const scr = (await call('ned', 'GET', `/api/versions/${done.body.screens.find((s: any) => s.key === 'north_scr_request').versionId}`)).body;
  assert.ok(scr.body.fields.every((f: any) => Object.keys(f.access).every((t) => t.startsWith('north_'))));
  const src = await db.query(`SELECT count(*)::int AS n FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id WHERE a.key IN ('engineering', 'scr_request', 'scr_design')`);
  assert.equal(src.rows[0].n, 3, 'the source has no new version');
  assert.equal((await call('ned', 'POST', '/api/artifacts/workflow/engineering/drafts')).status, 403, 'north cannot edit the engineering workflow');

  // 3. Normal review: the engineering approver may not publish for north; the north approver does.
  const ids = [...done.body.screens.map((s: any) => s.versionId), done.body.workflow.versionId];
  for (const id of ids) {
    const cr = await call('ned', 'POST', `/api/versions/${id}/submit`, { title: 'นำ Template มาใช้' });
    assert.equal(cr.status, 200, JSON.stringify(cr.body));
    assert.equal((await call('erin', 'POST', `/api/change-requests/${cr.body.changeRequestId}/review`, { decision: 'approve' })).status, 403);
    assert.equal((await call('nell', 'POST', `/api/change-requests/${cr.body.changeRequestId}/review`, { decision: 'approve' })).status, 200);
  }

  // 4. Each unit sees and starts only its own workflows.
  assert.deepEqual((await call('nina', 'GET', '/api/workflows')).body.map((w: any) => w.key), ['north_engineering']);
  assert.deepEqual((await call('alice', 'GET', '/api/workflows')).body.map((w: any) => w.key), ['engineering']);
  assert.equal((await call('alice', 'POST', '/api/workflows/north_engineering/instances', {})).status, 403);
  assert.equal((await call('nina', 'POST', '/api/workflows/engineering/instances', {})).status, 403);
  const north = await call('nina', 'POST', '/api/workflows/north_engineering/instances', {});
  assert.equal(north.status, 200);
  const eng = await call('alice', 'POST', '/api/workflows/engineering/instances', {});
  assert.equal(eng.status, 200);

  // 5. Tasks stay in their unit: the same node goes to north_a, not team_a.
  const [n] = (await call('nina', 'GET', '/api/tasks?view=team')).body;
  assert.equal(n.nodeId, 'a_request');
  assert.equal((await call('nina', 'GET', '/api/tasks?view=team')).body.length, 1);
  assert.equal((await call('alice', 'GET', '/api/tasks?view=team')).body.length, 1, 'alice sees only the engineering task');
  assert.equal((await call('alice', 'POST', `/api/tasks/${n.taskId}/claim`)).status, 403);
  assert.equal((await call('nina', 'POST', `/api/tasks/${n.taskId}/claim`)).status, 200);
  assert.equal((await call('nina', 'POST', `/api/tasks/${n.taskId}/complete`, { data: { a_request: sampleRequest } })).status, 200);
  assert.equal((await call('bob', 'GET', '/api/tasks?view=team')).body.length, 0, 'team B does not get the north work');
  const [nb] = (await call('noah', 'GET', '/api/tasks?view=team')).body;
  assert.equal(nb.nodeId, 'b_design');
  const view = (await call('noah', 'GET', `/api/tasks/${nb.taskId}/screen`)).body;
  assert.ok(view.fields.some((f: any) => f.path === 'a_request.customer.name'), 'north_b reads what north_a wrote, as team_b did in the template');

  // 6. Run data: the engineering designer cannot read north run data; the north designer can.
  assert.equal((await call('dana', 'GET', `/api/instances/${north.body.instanceId}/data`)).status, 403);
  assert.equal((await call('ned', 'GET', `/api/instances/${north.body.instanceId}/data`)).status, 200);
  assert.equal((await call('ned', 'GET', `/api/instances/${eng.body.instanceId}/data`)).status, 403);

  // Every deny was audited with the unit as the reason.
  const denies = await db.query(`SELECT count(*)::int AS n FROM audit.log WHERE decision = 'deny' AND reason LIKE 'outside org unit %'`);
  assert.ok(denies.rows[0].n >= 6);
  const copied = await db.query(`SELECT data FROM audit.log WHERE action = 'artifact.copy'`);
  assert.equal(copied.rows[0].data.from, 'engineering');
});
