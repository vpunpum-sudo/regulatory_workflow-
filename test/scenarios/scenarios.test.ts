import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Db } from '../../src/db/pool.js';
import { ArtifactService, type ExportedVersion } from '../../src/design/artifacts.js';
import { Directory, type Principal } from '../../src/iam/directory.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { scenarioAGraph } from '../../scenarios/definitions.js';
import { freshDb } from '../helpers.js';

let db: Db;
let backend: PgExecutionBackend;
let artifacts: ArtifactService;
let inbox: TaskInbox;
const who: Record<string, Principal> = {};
const file = (key: string) => JSON.parse(readFileSync(`scenarios/files/${key}.json`, 'utf8')) as ExportedVersion;

before(async () => {
  db = await freshDb();
  const dir = new Directory(db);
  await dir.ensureOrgUnit('engineering', 'ฝ่ายวิศวกรรม');
  for (const t of ['team_a', 'team_b', 'team_c', 'team_d', 'platform']) await dir.ensureTeam(t, t, 'engineering');
  const users: [string, string, string][] = [
    ['alice', 'team_a', 'task_worker'], ['bob', 'team_b', 'task_worker'], ['carol', 'team_c', 'task_worker'],
    ['dave', 'team_d', 'task_worker'], ['dana', 'platform', 'workflow_designer'], ['erin', 'platform', 'change_approver'],
  ];
  for (const [u, t, r] of users) {
    who[u] = (await dir.signIn({ subject: `sub-${u}`, username: u, email: null, name: null, groups: [`/org/${t}`], roles: [r] })).principal;
  }
  backend = new PgExecutionBackend(db);
  const registry = new ComponentRegistry();
  artifacts = new ArtifactService(db, backend, registry);
  inbox = new TaskInbox(db, backend, new TaskScreenService(backend, registry, (id) => artifacts.screensForDefinition(id)));

  const publish = async (versionId: string, title: string) => artifacts.review(who.erin!, await artifacts.submit(who.dana!, versionId, title), 'approve');
  for (const key of ['scr_a_request', 'scr_a_review', 'scr_a_approve', 'scr_b_info', 'scr_b_survey', 'scr_b_decide']) {
    await publish((await artifacts.import(who.dana!, file(key), 'platform')).id, key);
  }
  const a = await artifacts.create(who.dana!, 'workflow', 'scenario_a', 'Scenario A', 'platform', {
    graph: scenarioAGraph, screens: { a_request: 'scr_a_request', b_review: 'scr_a_review', c_approve: 'scr_a_approve' },
  });
  assert.deepEqual(await artifacts.validate(a.id), []);
  await publish(a.id, 'scenario A');
  const b = await artifacts.import(who.dana!, file('scenario_b'), 'platform');
  assert.deepEqual(await artifacts.validate(b.id), []);
  await publish(b.id, 'scenario B');
});
after(() => db.end());

async function startWorkflow(key: string) {
  const rel = await db.query(
    `SELECT r.runtime_definition_id AS id FROM design.releases r JOIN design.artifacts a ON a.id = r.workflow_artifact_id WHERE a.key = $1 ORDER BY release_no DESC LIMIT 1`, [key]);
  return (await backend.start(rel.rows[0]!.id, {}, 'tester')).id;
}
async function work(user: string, instanceId: string, nodeId: string, data: Record<string, unknown>) {
  const p = who[user]!;
  const item = (await inbox.team(p)).find((t) => t.instanceId === instanceId && t.nodeId === nodeId);
  assert.ok(item, `${user} sees ${nodeId} in the team queue`);
  await inbox.claim(p, item.taskId);
  await inbox.complete(p, item.taskId, data);
  return item.taskId;
}
const openNodes = async (id: string) => (await backend.listTasks(id)).filter((t) => t.status === 'open').map((t) => t.nodeId).sort();

test('Scenario A (AT-10): A → B → C, with C returning it to A once', async () => {
  const id = await startWorkflow('scenario_a');
  await work('alice', id, 'a_request', { a_request: { subject: 'ขอซื้อเครื่องมือวัด', detail: 'ข้อมูลสังเคราะห์', amount_thb: 45000, needed_by: '2026-12-31', priority: 'normal', items: [{ name: 'เครื่องวัดระยะ', qty: 1, price: 42000 }, { name: 'ขาตั้ง', qty: 2, price: 1500 }] } });
  await work('bob', id, 'b_review', { b_review: { recommendation: 'approve', note: 'ครบถ้วน' } });

  const c = (await inbox.team(who.carol!)).find((t) => t.instanceId === id)!;
  const screen = await inbox.open(who.carol!, c.taskId);
  const shown = Object.fromEntries(screen.fields.map((f) => [f.path, f.value]));
  assert.equal(shown['a_request.subject'], 'ขอซื้อเครื่องมือวัด');
  assert.equal(shown['b_review.recommendation'], 'approve');

  await work('carol', id, 'c_approve', { c_approve: { decision: 'rework', comment: 'ขอใบเสนอราคา 3 ราย' } });
  assert.deepEqual(await openNodes(id), ['a_request'], 'returned to team A');
  await work('alice', id, 'a_request', { a_request: { subject: 'ขอซื้อเครื่องมือวัด', detail: 'แนบใบเสนอราคาแล้ว', amount_thb: 42000, needed_by: '2026-12-31', priority: 'normal', items: [{ name: 'เครื่องวัดระยะ', qty: 1, price: 42000 }, { name: 'ขาตั้ง', qty: 0, price: 1500 }] } });
  await work('bob', id, 'b_review', { b_review: { recommendation: 'approve' } });
  await work('carol', id, 'c_approve', { c_approve: { decision: 'approved' } });
  const inst = await backend.getInstance(id);
  assert.equal(inst.status, 'completed');
  assert.equal((inst.data.a_request as any).amount_thb, 42000);
  assert.equal((inst.data.a_request as any).total, 42000, 'computed on the server from the items');
});

test('Scenario A rejects bad input on the server', async () => {
  const id = await startWorkflow('scenario_a');
  const item = (await inbox.team(who.alice!)).find((t) => t.instanceId === id)!;
  await inbox.claim(who.alice!, item.taskId);
  await assert.rejects(inbox.complete(who.alice!, item.taskId, { a_request: { subject: 'x', amount_thb: -1 } }), /submission rejected/);
});

test('Scenario B (AT-07): A and D in parallel; C starts only after both and sees both data sets', async () => {
  const id = await startWorkflow('scenario_b');
  assert.deepEqual(await openNodes(id), ['a_info', 'd_survey']);
  const dTask = (await backend.listTasks(id)).find((t) => t.nodeId === 'd_survey')!;
  assert.ok(dTask.dueAt, 'business-hours SLA set on the survey task');

  await work('dave', id, 'd_survey', { d_survey: { distance_m: 350, obstacles: 'ต้องข้ามถนน' } });
  assert.deepEqual(await openNodes(id), ['a_info'], 'C has not started after only D');
  assert.equal((await inbox.team(who.carol!)).filter((t) => t.instanceId === id).length, 0);

  await work('alice', id, 'a_info', { a_info: { customer: 'บริษัท ตัวอย่าง จำกัด', service: 'fiber' } });
  assert.deepEqual(await openNodes(id), ['c_decide']);

  const c = (await inbox.team(who.carol!)).find((t) => t.instanceId === id)!;
  const shown = Object.fromEntries((await inbox.open(who.carol!, c.taskId)).fields.map((f) => [f.path, f.value]));
  assert.equal(shown['a_info.customer'], 'บริษัท ตัวอย่าง จำกัด');
  assert.equal(shown['d_survey.distance_m'], 350);

  // team members of A and D cannot touch C's task
  await assert.rejects(inbox.claim(who.alice!, c.taskId), /not a member/);
  await work('carol', id, 'c_decide', { c_decide: { decision: 'approved' } });
  assert.equal((await backend.getInstance(id)).status, 'completed');
});

test('a task without a bound screen gets a plain submit screen', async () => {
  const g = { nodes: [{ id: 'start', type: 'start' }, { id: 'ack', type: 'task', assignee: 'team_c' }, { id: 'end', type: 'end' }],
    edges: [{ id: 'e1', from: 'start', to: 'ack' }, { id: 'e2', from: 'ack', to: 'end' }] } as never;
  const v = await artifacts.create(who.dana!, 'workflow', 'plain_demo', 'plain', 'platform', { graph: g });
  await artifacts.review(who.erin!, await artifacts.submit(who.dana!, v.id, 'plain'), 'approve');
  const id = await startWorkflow('plain_demo');
  const item = (await inbox.team(who.carol!)).find((t) => t.instanceId === id)!;
  const screen = await inbox.open(who.carol!, item.taskId);
  assert.deepEqual(screen.fields, []);
  assert.deepEqual(screen.actions.map((a) => a.id), ['submit']);
  await inbox.claim(who.carol!, item.taskId);
  await inbox.complete(who.carol!, item.taskId, {});
  assert.equal((await backend.getInstance(id)).status, 'completed');
});
