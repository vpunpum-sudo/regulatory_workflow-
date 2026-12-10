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
import { scenarioAGraph } from '../../scenarios/definitions.js';
import { MigrationService } from '../../src/design/migration.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let backend: PgExecutionBackend;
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
  backend = new PgExecutionBackend(db);
  const registry = new ComponentRegistry();
  const artifacts = new ArtifactService(db, backend, registry);
  server = createApi({
    db, backend, artifacts, migrations: new MigrationService(db, backend), inbox: new TaskInbox(db, backend, new TaskScreenService(backend, registry)),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

const scenarioD = {
  ...scenarioAGraph,
  nodes: scenarioAGraph.nodes.filter((n) => n.id !== 'b_review'),
  edges: [...scenarioAGraph.edges.filter((e) => e.from !== 'b_review' && e.to !== 'b_review'), { id: 'e2d', from: 'a_request', to: 'c_approve' }],
};
const openNode = async (id: string) => (await backend.listTasks(id)).find((t) => t.status === 'open')?.nodeId;
const subject = { subject: 'เครื่องพิมพ์', amount_thb: 100 };

test('migration: plan, simulate, approve by someone else, move one instance at a time (AT-22)', async () => {
  const v1 = (await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'purchase', name: 'ขอซื้อ', ownerTeam: 'platform', body: { graph: scenarioAGraph } })).body;
  await publish(v1.id);
  const def1 = (await db.query(`SELECT runtime_definition_id AS id FROM design.releases WHERE release_no = 1`)).rows[0].id;
  const atReview = await backend.start(def1, {}, 'alice');
  await backend.completeTask((await backend.listTasks(atReview.id))[0]!.id, 'alice', subject);
  const atRequest = await backend.start(def1, {}, 'alice');
  const stuck = await backend.start(def1, {}, 'alice');
  await backend.completeTask((await backend.listTasks(stuck.id))[0]!.id, 'alice', subject);
  assert.equal(await openNode(atReview.id), 'b_review');

  const d = (await call('dana', 'POST', '/api/artifacts/workflow/purchase/drafts')).body;
  await call('dana', 'PUT', `/api/versions/${d.id}`, { body: { graph: scenarioD }, rowVersion: d.rowVersion });
  await publish(d.id);

  // A plan that does not place work waiting at b_review: shown at once, and per instance on simulation.
  const bare = await call('dana', 'POST', '/api/migrations', { workflow: 'purchase', fromRelease: 1, toRelease: 2 });
  assert.equal(bare.status, 200);
  assert.match(bare.body.problems.join('\n'), /ขั้นตอน b_review ไม่มีใน Release 2/);
  const sim0 = (await call('dana', 'GET', `/api/migrations/${bare.body.plan.id}/simulate`)).body;
  const byId = (s: any, id: string) => s.instances.find((i: any) => i.instanceId === id);
  assert.match(byId(sim0, atReview.id).problems.join(), /b_review ไม่มีในเวอร์ชันใหม่/);
  assert.deepEqual(byId(sim0, atRequest.id).problems, []);

  assert.equal((await call('dana', 'POST', '/api/migrations', { workflow: 'purchase', fromRelease: 1, toRelease: 2, nodeMap: { b_review: 'nope' } })).status, 422);
  const plan = (await call('dana', 'POST', '/api/migrations', {
    workflow: 'purchase', fromRelease: 1, toRelease: 2, nodeMap: { b_review: 'c_approve' },
    transform: [{ target: 'request.subject', expr: { var: 'a_request.subject' } }], note: 'ทีม C รับงานตรวจแทนทีม B',
  })).body.plan;
  const sim = (await call('erin', 'GET', `/api/migrations/${plan.id}/simulate`)).body;
  assert.deepEqual(sim.problems, []);
  assert.deepEqual(byId(sim, atReview.id).moves, [{ from: 'b_review', to: 'c_approve', kind: 'task' }]);
  assert.deepEqual(byId(sim, atReview.id).writes, [{ path: 'request.subject', old: null, value: 'เครื่องพิมพ์' }]);
  assert.equal(await openNode(atReview.id), 'b_review', 'simulation changes nothing');

  assert.equal((await call('dana', 'POST', `/api/migrations/${plan.id}/instances/${atReview.id}`)).status, 409, 'not approved yet');
  assert.equal((await call('dana', 'POST', `/api/migrations/${plan.id}/review`, { decision: 'approve' })).status, 403, 'not by its author');
  assert.equal((await call('erin', 'POST', `/api/migrations/${plan.id}/review`, { decision: 'approve' })).body.status, 'approved');
  assert.equal((await call('bob', 'POST', `/api/migrations/${plan.id}/instances/${atReview.id}`)).status, 403);

  const moved = await call('dana', 'POST', `/api/migrations/${plan.id}/instances/${atReview.id}`);
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.migrated, true);
  assert.equal(await openNode(atReview.id), 'c_approve');
  assert.equal((await backend.listTasks(atReview.id)).find((t) => t.status === 'open')!.assigneeTeam, 'team_c', 'the moved step belongs to the new step\'s team');
  const def2 = (await db.query(`SELECT runtime_definition_id AS id FROM design.releases WHERE release_no = 2`)).rows[0].id;
  assert.equal((await db.query('SELECT definition_id FROM rt.instances WHERE id = $1', [atReview.id])).rows[0].definition_id, def2);
  assert.equal((await db.query('SELECT definition_id FROM rt.instances WHERE id = $1', [stuck.id])).rows[0].definition_id, def1, 'only that one instance moved');
  const ev = (await backend.history(atReview.id)).find((e) => e.type === 'instance.migrated')!;
  assert.deepEqual([ev.actor, ev.data.planId, ev.data.paths], ['sub-dana', plan.id, ['request.subject']]);
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM audit.log WHERE action = 'migration.instance' AND resource_id = $1`, [atReview.id])).rows[0].n, 1);
  assert.equal((await call('dana', 'POST', `/api/migrations/${plan.id}/instances/${atReview.id}`)).status, 409, 'already moved');

  // The moved work finishes on the new release.
  const c = (await backend.listTasks(atReview.id)).find((t) => t.status === 'open')!;
  await backend.completeTask(c.id, 'carol', { decision: 'approved' });
  assert.equal((await backend.getInstance(atReview.id)).status, 'completed');

  const list = (await call('erin', 'GET', '/api/migrations?workflow=purchase')).body;
  assert.deepEqual(list.map((x: any) => [x.status, x.migrated]), [['approved', 1], ['proposed', 0]]);
});
