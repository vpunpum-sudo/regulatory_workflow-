import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createApi } from '../../src/api/server.js';
import type { Db } from '../../src/db/pool.js';
import { ArtifactService, type ScreenBody } from '../../src/design/artifacts.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { OutOfOfficeService } from '../../src/work/out-of-office.js';
import { freshDb } from '../helpers.js';
import { designScreen, engineeringGraph, requestScreen, sampleRequest } from '../ui/fixtures.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let server: Server;
let base: string;
let token: (user: string) => Promise<string>;
const users: Record<string, { groups: string[]; roles: string[] }> = {
  alice: { groups: ['/org/team_a'], roles: ['task_worker'] },
  bob: { groups: ['/org/team_b'], roles: ['task_worker'] },
  bea: { groups: ['/org/team_b'], roles: ['task_worker'] },
  carol: { groups: ['/org/team_c'], roles: ['task_worker'] },
  boss: { groups: ['/org/team_a'], roles: ['platform_admin'] },
  root: { groups: ['/org/platform'], roles: ['platform_admin'] },
  dana: { groups: ['/org/platform'], roles: ['workflow_designer'] },
  erin: { groups: ['/org/platform'], roles: ['change_approver'] },
};

async function call(user: string | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (user) headers.authorization = `Bearer ${await token(user)}`;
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
  const artifacts = new ArtifactService(db, backend, registry);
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
    db, backend, inbox: new TaskInbox(db, backend, screens), outOfOffice: new OutOfOfficeService(db),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

test('Scenario C through the API: queue, claim, delegate, screen permissions, comments, re-route', async () => {
  assert.equal((await call(null, 'GET', '/api/me')).status, 401);
  assert.equal((await fetch(`${base}/api/me`, { headers: { authorization: 'Bearer not.a.token' } })).status, 401);
  assert.equal((await call('alice', 'GET', '/api/nothing')).status, 404);
  const meBob = (await call('bob', 'GET', '/api/me')).body;
  assert.deepEqual({ ...meBob, userId: undefined }, { userId: undefined, username: 'bob', roles: ['task_worker'], teams: ['team_b'], orgUnits: ['engineering'] });

  const started = await call('alice', 'POST', '/api/workflows/engineering/instances', { input: {}, idempotencyKey: 'req-001' });
  assert.equal(started.status, 200);
  const again = await call('alice', 'POST', '/api/workflows/engineering/instances', { input: {}, idempotencyKey: 'req-001' });
  assert.equal(again.body.instanceId, started.body.instanceId, 'idempotent start');
  assert.equal((await call('dana', 'POST', '/api/workflows/engineering/instances', {})).status, 403, 'designers do not start work');

  // Team A
  const [a] = (await call('alice', 'GET', '/api/tasks?view=team')).body;
  assert.equal(a.nodeId, 'a_request');
  assert.deepEqual((await call('bob', 'GET', '/api/tasks?view=team')).body, [], 'other teams see nothing');
  assert.equal((await call('bob', 'POST', `/api/tasks/${a.taskId}/claim`)).status, 403);
  assert.equal(a.claimedBy, (await call('alice', 'GET', '/api/me')).body.userId, 'the creator holds the first task from the start');
  assert.equal((await call('alice', 'POST', `/api/tasks/${a.taskId}/claim`)).status, 200, 'claiming again is harmless');
  assert.equal((await call('alice', 'GET', '/api/tasks')).body.length, 1);
  assert.equal((await call('alice', 'POST', `/api/tasks/${a.taskId}/complete`, { data: { a_request: sampleRequest } })).status, 200);
  assert.equal((await call('alice', 'POST', `/api/tasks/${a.taskId}/complete`, { data: {} })).status, 409, 'already completed');

  // Team B
  const [b] = (await call('bob', 'GET', '/api/tasks?view=team')).body;
  assert.equal(b.nodeId, 'b_design');
  assert.equal((await call('bob', 'POST', `/api/tasks/${b.taskId}/claim`)).status, 200);
  assert.equal((await call('bea', 'POST', `/api/tasks/${b.taskId}/claim`)).status, 403, 'claimed by bob');
  const screen = (await call('bea', 'GET', `/api/tasks/${b.taskId}/screen`)).body;
  assert.ok(screen.fields.some((f: any) => f.path === 'a_request.customer.phone'), 'team B may read the phone number');
  assert.equal((await call('bob', 'POST', `/api/tasks/${b.taskId}/delegate`, { username: 'carol' })).status, 422, 'only within the team');
  assert.equal((await call('bob', 'POST', `/api/tasks/${b.taskId}/delegate`, { username: 'bea' })).status, 200);
  assert.equal((await call('bob', 'POST', `/api/tasks/${b.taskId}/complete`, { data: { b_design: {} } })).status, 403, 'bob handed it over');
  const tampered = await call('bea', 'POST', `/api/tasks/${b.taskId}/complete`, { data: { a_request: { customer: { name: 'x' } }, b_design: { route_length_m: 420, cable_type: 'FO-24' } } });
  assert.equal(tampered.status, 403, 'AT-04: a read-only field sent through the API is a permission denial');
  assert.deepEqual(tampered.body.fields.map((f: any) => [f.path, f.code]), [['a_request.customer.name', 'forbidden']]);
  const denied = await db.query(`SELECT reason, data FROM audit.log WHERE action = 'task.complete' AND decision = 'deny' AND resource_id = $1 AND data ? 'fields'`, [b.taskId]);
  assert.deepEqual(denied.rows.map((r) => [r.reason, r.data.fields]), [['field not writable for this team', ['a_request.customer.name']]]);
  const typo = await call('bea', 'POST', `/api/tasks/${b.taskId}/complete`, { data: { b_design: { route_length_m: -1, cable_type: 'FO-24' } } });
  assert.equal(typo.status, 422, 'an invalid value is still 422');
  assert.equal((await call('bea', 'POST', `/api/tasks/${b.taskId}/comments`, { body: 'ตรวจหน้างานแล้ว' })).status, 200);
  assert.equal((await call('bea', 'POST', `/api/tasks/${b.taskId}/complete`, { data: { b_design: { route_length_m: 420, cable_type: 'FO-24', needs_permit: false } } })).status, 200);

  // Team C task; admin re-routes it to team B with a reason
  const [c] = (await call('carol', 'GET', '/api/tasks?view=team')).body;
  assert.equal(c.nodeId, 'c_approve');
  assert.equal((await call('bob', 'GET', `/api/tasks/${c.taskId}/comments`)).status, 403);
  assert.equal((await call('carol', 'POST', `/api/tasks/${c.taskId}/reroute`, { team: 'team_b', reason: 'x' })).status, 403);
  assert.equal((await call('root', 'POST', `/api/tasks/${c.taskId}/reroute`, { team: 'team_b', reason: '' })).status, 422);
  assert.equal((await call('root', 'POST', `/api/tasks/${c.taskId}/reroute`, { team: 'team_b', reason: 'ทีม C ลาพักร้อน' })).status, 200);
  assert.deepEqual((await call('carol', 'GET', '/api/tasks?view=team')).body, []);
  assert.equal((await call('bob', 'GET', '/api/tasks?view=team')).body[0].taskId, c.taskId);

  const audit = await db.query(`SELECT action FROM audit.log WHERE resource_type = 'task' AND decision = 'info' ORDER BY id`);
  assert.deepEqual(audit.rows.map((r) => r.action), ['task.claim', 'task.claim', 'task.complete', 'task.claim', 'task.delegate', 'task.complete', 'task.reroute']);
});

test('the creator is claimed on the first task; a first task of another team stays in that queue', async () => {
  const mine = await call('alice', 'POST', '/api/workflows/engineering/instances', { input: {} });
  const [t] = (await call('alice', 'GET', '/api/tasks')).body.filter((x: any) => x.instanceId === mine.body.instanceId);
  assert.equal(t.nodeId, 'a_request', 'shows under "my work"');
  assert.equal((await call('alice', 'POST', `/api/tasks/${t.taskId}/complete`, { data: { a_request: sampleRequest } })).status, 200, 'no separate claim step');
  const origin = await db.query('SELECT u.username FROM work.instance_creators c JOIN iam.users u ON u.id = c.user_id WHERE c.instance_id = $1', [mine.body.instanceId]);
  assert.deepEqual(origin.rows, [{ username: 'alice' }]);
  // Bea is in team B, so the first task (team A) stays unclaimed in team A's queue.
  const again = await call('bea', 'POST', '/api/workflows/engineering/instances', { input: {}, idempotencyKey: 'dup' });
  const [u] = (await call('bea', 'GET', '/api/tasks?view=team')).body.filter((x: any) => x.instanceId === again.body.instanceId);
  assert.equal(u, undefined, 'team B does not see the team A task');
  assert.equal((await call('bea', 'GET', '/api/tasks')).body.filter((x: any) => x.instanceId === again.body.instanceId).length, 0);
  const [w] = (await call('alice', 'GET', '/api/tasks?view=team')).body.filter((x: any) => x.instanceId === again.body.instanceId);
  assert.equal(w.claimedBy, null, 'unclaimed, waiting in team A queue');
});

test('a platform admin who is a member of team A sees team A tasks without a separate task_worker role', async () => {
  const started = await call('alice', 'POST', '/api/workflows/engineering/instances', { input: {}, idempotencyKey: 'req-admin-queue' });
  const mine = (await call('boss', 'GET', '/api/tasks?view=team')).body.filter((x: any) => x.instanceId === started.body.instanceId);
  assert.equal(mine.length, 1, 'admin in team_a sees the team A task');
  assert.equal((await call('boss', 'GET', `/api/tasks/${mine[0].taskId}/screen`)).status, 200, 'and may open it');
  assert.deepEqual((await call('root', 'GET', '/api/tasks?view=team')).body, [], 'an admin outside the team sees nothing');
});

test('bad input is rejected with 422, not 500', async () => {
  const res = await fetch(`${base}/api/workflows/engineering/instances`, {
    method: 'POST', headers: { authorization: `Bearer ${await token('alice')}`, 'content-type': 'application/json' }, body: '{not json',
  });
  assert.equal(res.status, 422);
  assert.equal((await call('alice', 'POST', '/api/workflows/nope/instances', {})).status, 404);
  assert.equal((await call('alice', 'POST', '/api/workflows/engineering/instances', { input: [1] })).status, 422);
});

test('drafts: saved with relaxed validation, reopened for the claimant only, cleared on submit', async () => {
  const started = await call('alice', 'POST', '/api/workflows/engineering/instances', { input: {} });
  const [t] = (await call('alice', 'GET', '/api/tasks')).body.filter((x: any) => x.instanceId === started.body.instanceId);
  const url = `/api/tasks/${t.taskId}/draft`;
  const partial = { a_request: { customer: { name: 'ร่าง' } } };
  assert.equal((await call('alice', 'PUT', url, { data: 'x' })).status, 422);
  assert.equal((await call('bob', 'PUT', url, { data: partial })).status, 403, 'not their task');
  assert.equal((await call('alice', 'PUT', url, { data: { a_request: { nope: 1 } } })).status, 422, 'unknown fields are still refused');
  assert.equal((await call('alice', 'POST', `/api/tasks/${t.taskId}/complete`, { data: partial })).status, 422, 'submit still validates fully');
  const saved = await call('alice', 'PUT', url, { data: partial });
  assert.equal(saved.status, 200, 'an incomplete form can be kept as a draft');
  const screen = (await call('alice', 'GET', `/api/tasks/${t.taskId}/screen`)).body;
  assert.equal(screen.fields.find((f: any) => f.path === 'a_request.customer.name').value, 'ร่าง');
  assert.ok(screen.draft.savedAt);
  assert.equal((await call('alice', 'PUT', url, { data: { a_request: { customer: { name: 'ร่าง 2' } } } })).status, 200, 'one draft per task, replaced');
  assert.equal((await db.query('SELECT 1 FROM work.task_drafts WHERE task_id = $1', [t.taskId])).rowCount, 1);
  assert.equal((await call('alice', 'DELETE', url)).status, 200);
  assert.equal((await call('alice', 'GET', `/api/tasks/${t.taskId}/screen`)).body.draft, undefined, 'discarded');
  await call('alice', 'PUT', url, { data: partial });
  assert.equal((await call('alice', 'POST', `/api/tasks/${t.taskId}/complete`, { data: { a_request: sampleRequest } })).status, 200);
  assert.equal((await db.query('SELECT 1 FROM work.task_drafts WHERE task_id = $1', [t.taskId])).rowCount, 0, 'cleared on submit');
});

test('inbox items carry sent and accepted times, and the task has a flow position', async () => {
  const r = await call('alice', 'POST', '/api/workflows/engineering/instances', { input: {} });
  const t = (await call('alice', 'GET', '/api/tasks?view=team')).body.find((x: any) => x.instanceId === r.body.instanceId);
  assert.ok(t.createdAt, 'sent time');
  assert.ok(t.claimedAt, 'accepted time is recorded when the creator holds the task');
  assert.equal(t.claimedByName, 'alice');
  const flow = (await call('alice', 'GET', `/api/tasks/${t.taskId}/flow`)).body;
  assert.ok(flow.nodes.length > 0 && flow.active.includes(t.nodeId), 'the step the task sits at is marked active');
  assert.equal((await call('bob', 'GET', `/api/tasks/${t.taskId}/flow`)).status, 403, 'another team cannot read it');
  await call('alice', 'POST', `/api/tasks/${t.taskId}/release`);
  assert.equal((await call('alice', 'GET', '/api/tasks?view=team')).body.find((x: any) => x.taskId === t.taskId).claimedAt, null);
});

test('delete own work item: creator only, in own box, before forwarding, with a reason', async () => {
  const mk = async (u: string) => {
    const r = await call(u, 'POST', '/api/workflows/engineering/instances', { input: {} });
    return (await call(u, 'GET', '/api/tasks?view=team')).body.find((x: any) => x.instanceId === r.body.instanceId);
  };
  const t = await mk('alice');
  assert.equal(t.deleteBlock, null);
  assert.equal((await call('alice', 'POST', `/api/tasks/${t.taskId}/delete`, { reason: '  ' })).status, 422, 'a reason is mandatory');
  assert.equal((await call('alice', 'POST', `/api/tasks/${t.taskId}/delete`, {})).status, 422);
  await call('alice', 'POST', `/api/tasks/${t.taskId}/release`);
  assert.equal((await call('alice', 'GET', '/api/tasks?view=team')).body.find((x: any) => x.taskId === t.taskId).deleteBlock, 'not_in_box');
  assert.equal((await call('alice', 'POST', `/api/tasks/${t.taskId}/delete`, { reason: 'ซ้ำ' })).status, 409, 'not in my box');
  await call('alice', 'POST', `/api/tasks/${t.taskId}/claim`);
  assert.equal((await call('bob', 'POST', `/api/tasks/${t.taskId}/delete`, { reason: 'x' })).status, 403, 'another team cannot touch it');
  assert.equal((await call('root', 'POST', `/api/tasks/${t.taskId}/delete`, { reason: 'x' })).status, 409, 'an administrator is not the creator');
  await call('alice', 'PUT', `/api/tasks/${t.taskId}/draft`, { data: { a_request: { customer: { name: 'x' } } } });
  assert.equal((await call('alice', 'POST', `/api/tasks/${t.taskId}/delete`, { reason: 'สร้างซ้ำ' })).status, 200);
  assert.deepEqual((await call('alice', 'GET', '/api/tasks')).body.filter((x: any) => x.taskId === t.taskId), [], 'gone from every box');
  const inst = await db.query(`SELECT i.status, e.data FROM rt.instances i JOIN rt.events e ON e.instance_id = i.id AND e.type = 'instance.cancelled' WHERE i.id = $1`, [t.instanceId]);
  assert.equal(inst.rows[0].status, 'cancelled', 'soft delete: the history stays');
  const audit = await db.query(`SELECT data FROM audit.log WHERE action = 'task.delete' AND resource_id = $1`, [t.taskId]);
  assert.equal(audit.rows[0].data.reason, 'สร้างซ้ำ');
  assert.equal((await call('alice', 'POST', `/api/tasks/${t.taskId}/delete`, { reason: 'อีกครั้ง' })).status, 409, 'already gone');

  // Once forwarded, the creator can no longer delete: the next task is not theirs and a step is done.
  const u = await mk('alice');
  await call('alice', 'POST', `/api/tasks/${u.taskId}/complete`, { data: { a_request: sampleRequest } });
  const next = (await call('bob', 'GET', '/api/tasks?view=team')).body.find((x: any) => x.instanceId === u.instanceId);
  assert.equal(next.deleteBlock, 'not_creator');
  assert.equal((await call('bob', 'POST', `/api/tasks/${next.taskId}/delete`, { reason: 'x' })).status, 409);
  assert.equal((await call('alice', 'POST', `/api/tasks/${next.taskId}/delete`, { reason: 'x' })).status, 403, 'alice cannot even see the next team task');
});

test('bulk actions and out of office through the API', async () => {
  const mk = async () => {
    const r = await call('alice', 'POST', '/api/workflows/engineering/instances', { input: {} });
    return (await call('alice', 'GET', '/api/tasks?view=team')).body.find((x: any) => x.instanceId === r.body.instanceId).taskId as string;
  };
  const ids = [await mk(), await mk()];
  assert.equal((await call(null, 'POST', '/api/tasks/bulk', { action: 'release', taskIds: ids })).status, 401);
  assert.equal((await call('alice', 'POST', '/api/tasks/bulk', { action: 'release', taskIds: [] })).status, 422);
  const rel = await call('alice', 'POST', '/api/tasks/bulk', { action: 'release', taskIds: ids });
  assert.deepEqual(rel.body.map((x: any) => x.ok), [true, true]);
  assert.deepEqual((await call('bob', 'POST', '/api/tasks/bulk', { action: 'claim', taskIds: ids })).body.map((x: any) => x.ok), [false, false], 'other team: refused per task');
  assert.deepEqual((await call('alice', 'POST', '/api/tasks/bulk', { action: 'claim', taskIds: ids })).body.map((x: any) => x.ok), [true, true]);
  assert.deepEqual((await call('alice', 'POST', '/api/tasks/bulk', { action: 'reroute', taskIds: ids, team: 'team_b', reason: 'r' })).body.map((x: any) => x.ok), [false, false], 'workers cannot re-route');
  assert.deepEqual((await call('boss', 'POST', '/api/tasks/bulk', { action: 'reroute', taskIds: ids, team: 'team_b', reason: 'r' })).body.map((x: any) => x.ok), [true, true]);

  const soon = new Date(Date.now() + 3_600_000).toISOString();
  const later = new Date(Date.now() + 5 * 3_600_000).toISOString();
  assert.equal((await call('bob', 'PUT', '/api/out-of-office', { startsAt: soon, endsAt: later, delegate: 'bea' })).status, 200);
  const got = (await call('bea', 'GET', '/api/out-of-office')).body;
  assert.equal(got.mine, null);
  assert.deepEqual(got.team.map((x: any) => [x.username, x.delegate]), [['bob', 'bea']], 'a teammate sees who is away');
  assert.equal((await call('carol', 'GET', '/api/out-of-office')).body.team.length, 0);
  assert.equal((await call('bea', 'PUT', '/api/out-of-office', { startsAt: soon, endsAt: later, user: 'bob' })).status, 403, 'only administrators set it for others');
  assert.equal((await call('bob', 'DELETE', '/api/out-of-office')).status, 200);
  assert.equal((await call('bob', 'DELETE', '/api/out-of-office')).status, 404);
});
