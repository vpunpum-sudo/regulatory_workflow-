import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { ArtifactService, checksum, type ScreenBody, type WorkflowBody } from '../../src/design/artifacts.js';
import { ConflictError, ValidationError } from '../../src/engine/errors.js';
import { Directory, type Principal } from '../../src/iam/directory.js';
import { ForbiddenError, selfApprovalAllowed, setSelfApprovalAllowed } from '../../src/iam/policy.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { SubmissionRejected, TaskScreenService } from '../../src/ui/task-screens.js';
import { freshDb } from '../helpers.js';
import { designScreen, engineeringGraph, requestScreen, sampleRequest } from '../ui/fixtures.js';

let db: Db;
let svc: ArtifactService;
let backend: PgExecutionBackend;
const people: Record<string, Principal> = {};

const screenBody = (s: typeof designScreen): ScreenBody => {
  const { key: _k, version: _v, ...rest } = s;
  return rest;
};

before(async () => {
  db = await freshDb();
  backend = new PgExecutionBackend(db);
  svc = new ArtifactService(db, backend, new ComponentRegistry());
  const dir = new Directory(db);
  await dir.ensureOrgUnit('engineering', 'ฝ่ายวิศวกรรม');
  for (const t of ['team_a', 'team_b', 'team_c', 'platform']) await dir.ensureTeam(t, t, 'engineering');
  const login = async (u: string, groups: string[], roles: string[]) =>
    (people[u] = (await dir.signIn({ subject: `sub-${u}`, username: u, email: null, name: null, groups, roles })).principal);
  await login('dana', ['/org/platform'], ['workflow_designer']);
  await login('dino', ['/org/platform'], ['workflow_designer']);
  await login('erin', ['/org/platform'], ['change_approver']);
  await login('both', ['/org/platform'], ['workflow_designer', 'change_approver']);
  await login('bob', ['/org/team_b'], ['task_worker']);
});
after(async () => { await db.end(); });

describe('Artifact lifecycle', () => {
  let screenVersion: string;

  test('a worker cannot create artifacts; a designer can', async () => {
    await assert.rejects(svc.create(people.bob!, 'screen', 'scr_x', 'x', 'platform', screenBody(designScreen)), ForbiddenError);
    const v = await svc.create(people.dana!, 'screen', 'scr_design', 'หน้าจอออกแบบ', 'platform', screenBody(designScreen));
    assert.equal(v.version, 1);
    assert.equal(v.status, 'draft');
    assert.equal(v.checksum, checksum(screenBody(designScreen)));
    screenVersion = v.id;
  });

  test('edit lock and optimistic concurrency protect a draft', async () => {
    const v = await svc.get(screenVersion);
    await assert.rejects(svc.saveDraft(people.dino!, v.id, v.body as ScreenBody, v.rowVersion), /lock/);
    await assert.rejects(svc.acquireLock(people.dino!, v.id), /someone else is editing/);
    const saved = await svc.saveDraft(people.dana!, v.id, { ...(v.body as ScreenBody), actions: [{ id: 'submit', label: { th: 'ส่งงาน' }, roles: ['team_b'] }] }, v.rowVersion);
    assert.equal(saved.rowVersion, v.rowVersion + 1);
    await assert.rejects(svc.saveDraft(people.dana!, v.id, v.body as ScreenBody, v.rowVersion), /changed since it was read/);
    await svc.releaseLock(people.dana!, v.id);
    await svc.acquireLock(people.dino!, v.id);
    await svc.releaseLock(people.dino!, v.id);
  });

  test('the author cannot approve their own change when self-approval is off (policy and database)', async () => {
    // Self-approval is a platform setting, on by default (migration 023). Off: AT-28 applies.
    assert.equal(await selfApprovalAllowed(db), true, 'on by default');
    await setSelfApprovalAllowed(db, people.erin!.userId, false);
    // "both" is designer and approver: may submit, may not approve what they submitted.
    const cr = await svc.submit(people.both!, screenVersion, 'หน้าจอออกแบบ v1');
    await assert.rejects(svc.review(people.both!, cr, 'approve'), /separation of duties/);
    await assert.rejects(
      db.query('INSERT INTO design.change_reviews (change_request_id, reviewer_id, decision) VALUES ($1, $2, $3)', [cr, people.both!.userId, 'approve']),
      /cannot review their own/,
    );
    await assert.rejects(svc.saveDraft(people.dana!, screenVersion, screenBody(designScreen), 99), /lock|no longer a draft/);
    await svc.review(people.erin!, cr, 'approve', 'ok');
    assert.equal((await svc.get(screenVersion)).status, 'published');
    await assert.rejects(svc.review(people.erin!, cr, 'approve'), ConflictError);
  });

  test('with self-approval on, an approver may approve their own change and it is audited as such', async () => {
    await setSelfApprovalAllowed(db, people.erin!.userId, true);
    const v = await svc.create(people.both!, 'screen', 'scr_self', 'อนุมัติตัวเอง', 'platform', screenBody(designScreen));
    await svc.releaseLock(people.both!, v.id);
    const cr = await svc.submit(people.both!, v.id, 'อนุมัติตัวเอง v1');
    await svc.review(people.both!, cr, 'approve');
    assert.equal((await svc.get(v.id)).status, 'published');
    const log = await db.query<{ action: string; decision: string; data: { selfApproved?: boolean } }>(
      `SELECT action, decision, data FROM audit.log WHERE resource_id = $1 AND action IN ('workflow.publish', 'change.publish') ORDER BY id`, [cr]);
    assert.deepEqual(log.rows.map((r) => [r.action, r.decision, r.data.selfApproved]), [
      ['workflow.publish', 'allow', true], ['change.publish', 'info', true],
    ]);
    // A designer without the approver role still cannot publish, setting or not.
    const d = await svc.create(people.dana!, 'screen', 'scr_self2', 'x', 'platform', screenBody(designScreen));
    await svc.releaseLock(people.dana!, d.id);
    await assert.rejects(svc.review(people.dana!, await svc.submit(people.dana!, d.id, 'x'), 'approve'), /needs change_approver/);
    await setSelfApprovalAllowed(db, people.erin!.userId, false);
  });

  test('published versions are immutable in the database', async () => {
    await assert.rejects(db.query(`UPDATE design.artifact_versions SET body = '{}' WHERE id = $1`, [screenVersion]), /cannot be modified/);
    await assert.rejects(db.query('DELETE FROM design.artifact_versions WHERE id = $1', [screenVersion]), /cannot be deleted/);
  });

  test('invalid content cannot be submitted', async () => {
    const bad: WorkflowBody = { graph: { nodes: [{ id: 'start', type: 'start' }], edges: [] } };
    const v = await svc.create(people.dana!, 'workflow', 'broken', 'Broken', 'platform', bad);
    await assert.rejects(svc.submit(people.dana!, v.id, 'x'), (e: unknown) => e instanceof ValidationError && /no end node/.test((e as Error).message));
  });
});

describe('One screen at several steps', () => {
  test('a screen saved without a step, used at two steps, writes each step\'s own output', async () => {
    const plain: ScreenBody = {
      nodeId: '',
      dataSchema: { type: 'object', properties: { '': { type: 'object', properties: { note: { type: 'string' }, ok: { type: 'boolean' } } } } },
      fields: [
        { path: '.ok', component: 'core.checkbox', label: { th: 'ผ่าน' }, access: { team_a: 'edit' }, layout: { desktop: { span: 6 } } },
        { path: '.note', component: 'core.text', label: { th: 'หมายเหตุ' }, access: { team_a: 'edit' }, required: { '==': [{ var: '.ok' }, false] }, layout: { desktop: { span: 6 } } },
      ],
      actions: [{ id: 'submit', label: { th: 'ส่งงาน' }, roles: ['team_a'] }],
    };
    const s = await svc.create(people.dana!, 'screen', 'test', 'test', 'platform', plain);
    await svc.review(people.erin!, await svc.submit(people.dana!, s.id, 'v1'), 'approve');
    const graph = {
      nodes: [{ id: 'start', type: 'start' }, { id: 'task_1', type: 'task', assignee: 'team_a' }, { id: 'task_2', type: 'task', assignee: 'team_a' }, { id: 'end', type: 'end' }],
      edges: [{ id: 'e1', from: 'start', to: 'task_1' }, { id: 'e2', from: 'task_1', to: 'task_2' }, { id: 'e3', from: 'task_2', to: 'end' }],
    } as WorkflowBody['graph'];
    const wf = await svc.create(people.dana!, 'workflow', 'reuse', 'ใช้หน้าจอซ้ำ', 'platform', { graph, screens: { task_1: 'test', task_2: 'test' } });
    assert.deepEqual(await svc.validate(wf.id), []);
    const { definitionId } = await svc.review(people.erin!, await svc.submit(people.dana!, wf.id, 'v1'), 'approve');
    const pinned = await svc.screensForDefinition(definitionId!);
    assert.deepEqual(pinned.get('task_2')!.fields.map((f) => f.path), ['task_2.ok', 'task_2.note']);
    assert.deepEqual(pinned.get('task_2')!.fields[1]!.required, { '==': [{ var: 'task_2.ok' }, false] });

    const screens = new TaskScreenService(backend, new ComponentRegistry(), (id) => svc.screensForDefinition(id));
    const inst = await backend.start(definitionId!, {}, 'alice');
    const t1 = (await backend.listTasks(inst.id)).find((t) => t.nodeId === 'task_1' && t.status === 'open')!;
    await screens.submit(t1.id, 'alice', 'team_a', { task_1: { ok: true } });
    const t2 = (await backend.listTasks(inst.id)).find((t) => t.nodeId === 'task_2' && t.status === 'open')!;
    await assert.rejects(screens.submit(t2.id, 'alice', 'team_a', { task_2: { ok: false } }), SubmissionRejected);
    await screens.submit(t2.id, 'alice', 'team_a', { task_2: { ok: false, note: 'ขาดเอกสาร' } });
    const data = (await backend.getInstance(inst.id)).data as Record<string, unknown>;
    assert.deepEqual([data.task_1, data.task_2], [{ ok: true }, { ok: false, note: 'ขาดเอกสาร' }]);
  });
});

describe('Screen permissions follow the step owner', () => {
  test('"*" (every team) gives the step\'s team its fields and buttons; a named team stays restricted', async () => {
    const body: ScreenBody = {
      nodeId: 'n',
      dataSchema: { type: 'object', properties: { n: { type: 'object', properties: { a: { type: 'string' }, secret: { type: 'string' } } } } },
      fields: [
        { path: 'n.a', component: 'core.text', label: { th: 'ก' }, access: { '*': 'edit' }, layout: { desktop: { span: 6 } } },
        { path: 'n.secret', component: 'core.text', label: { th: 'ลับ' }, access: { '*': 'read', team_c: 'edit' }, layout: { desktop: { span: 6 } } },
      ],
      actions: [{ id: 'submit', label: { th: 'ส่งงาน' }, roles: ['*'] }],
    };
    const s = await svc.create(people.dana!, 'screen', 'scr_all', 'ทุกทีม', 'platform', body);
    await svc.review(people.erin!, await svc.submit(people.dana!, s.id, 'v1'), 'approve');
    const graph = {
      nodes: [{ id: 'start', type: 'start' }, { id: 'n', type: 'task', assignee: 'team_b' }, { id: 'end', type: 'end' }],
      edges: [{ id: 'e1', from: 'start', to: 'n' }, { id: 'e2', from: 'n', to: 'end' }],
    } as WorkflowBody['graph'];
    const wf = await svc.create(people.dana!, 'workflow', 'all_teams', 'ทุกทีม', 'platform', { graph, screens: { n: 'scr_all' } });
    assert.deepEqual(await svc.validate(wf.id), [], 'no "no action for team" problem');
    const { definitionId } = await svc.review(people.erin!, await svc.submit(people.dana!, wf.id, 'v1'), 'approve');
    const screens = new TaskScreenService(backend, new ComponentRegistry(), (id) => svc.screensForDefinition(id));
    const inst = await backend.start(definitionId!, {}, 'alice');
    const t = (await backend.listTasks(inst.id)).find((x) => x.nodeId === 'n' && x.status === 'open')!;
    const view = await screens.open(t.id, 'team_b');
    assert.deepEqual(view.fields.map((f) => [f.path, f.mode]), [['n.a', 'edit'], ['n.secret', 'read']]);
    assert.deepEqual(view.actions.map((a) => a.id), ['submit']);
    await assert.rejects(screens.submit(t.id, 'bob', 'team_b', { n: { a: 'x', secret: 'y' } }), SubmissionRejected);
    await screens.submit(t.id, 'bob', 'team_b', { n: { a: 'x' } });
  });

  test('a screen designed for another team still opens for the step\'s team; one that names the team stays as designed', async () => {
    const legacy: ScreenBody = {
      nodeId: 'n',
      dataSchema: { type: 'object', properties: { n: { type: 'object', properties: { a: { type: 'string' } } } } },
      fields: [{ path: 'n.a', component: 'core.text', label: { th: 'ก' }, access: { team_a: 'edit' }, layout: { desktop: { span: 6 } } }],
      actions: [{ id: 'submit', label: { th: 'ส่งงาน' }, roles: ['team_a'] }],
    };
    const s = await svc.create(people.dana!, 'screen', 'scr_legacy', 'เดิม', 'platform', legacy);
    await svc.review(people.erin!, await svc.submit(people.dana!, s.id, 'v1'), 'approve');
    const graph = {
      nodes: [{ id: 'start', type: 'start' }, { id: 'n', type: 'task', assignee: 'platform' }, { id: 'end', type: 'end' }],
      edges: [{ id: 'e1', from: 'start', to: 'n' }, { id: 'e2', from: 'n', to: 'end' }],
    } as WorkflowBody['graph'];
    const wf = await svc.create(people.dana!, 'workflow', 'legacy_wf', 'เดิม', 'platform', { graph, screens: { n: 'scr_legacy' } });
    const { definitionId } = await svc.review(people.erin!, await svc.submit(people.dana!, wf.id, 'v1'), 'approve');
    const screens = new TaskScreenService(backend, new ComponentRegistry(), (id) => svc.screensForDefinition(id));
    const inst = await backend.start(definitionId!, {}, 'alice');
    const t = (await backend.listTasks(inst.id)).find((x) => x.nodeId === 'n' && x.status === 'open')!;
    const view = await screens.open(t.id, 'platform');
    assert.deepEqual(view.fields.map((f) => [f.path, f.mode]), [['n.a', 'edit']]);
    assert.deepEqual(view.actions.map((a) => a.id), ['submit']);
    // A screen that names the step's team keeps its own rules: this field is hidden from platform on purpose.
    const named: ScreenBody = { ...legacy, fields: [{ ...legacy.fields[0]!, access: { team_a: 'edit', platform: 'hidden' } }], actions: [{ id: 'submit', label: { th: 'ส่งงาน' }, roles: ['platform'] }] };
    const { withStepOwner } = await import('../../src/ui/screen.js');
    assert.deepEqual(withStepOwner({ ...named, key: 'k', version: 1 }, 'platform').fields[0]!.access, { team_a: 'edit', platform: 'hidden' });
  });
});

describe('Publishing a workflow with its screens', () => {
  test('release pins screen versions, registers the runtime definition, and task screens resolve from it', async () => {
    // screen for a_request
    const req = await svc.create(people.dana!, 'screen', 'scr_request', 'คำขอ', 'platform', screenBody(requestScreen));
    await svc.review(people.erin!, await svc.submit(people.dana!, req.id, 'คำขอ v1'), 'approve');

    const body: WorkflowBody = { graph: engineeringGraph, screens: { a_request: 'scr_request', b_design: 'scr_design', c_approve: 'scr_design' } };
    const wf = await svc.create(people.dana!, 'workflow', 'engineering', 'งานติดตั้ง', 'platform', body);
    // One screen may serve several steps, but the step's team must be able to act on it.
    assert.deepEqual(await svc.validate(wf.id), []);
    const fixed = await svc.saveDraft(people.dana!, wf.id, { ...body, screens: { a_request: 'scr_request', b_design: 'scr_design' } }, wf.rowVersion);
    const cr = await svc.submit(people.dana!, fixed.id, 'งานติดตั้ง v1');
    const { releaseId, definitionId } = await svc.review(people.erin!, cr, 'approve');
    assert.ok(releaseId && definitionId);

    const pinned = await svc.screensForDefinition(definitionId!);
    assert.deepEqual([...pinned.keys()].sort(), ['a_request', 'b_design']);
    assert.equal(pinned.get('b_design')!.version, 1);

    // A new screen version published later does not change the running release.
    const d2 = await svc.newDraft(people.dana!, 'screen', 'scr_design');
    assert.equal(d2.version, 2);
    await svc.saveDraft(people.dana!, d2.id, { ...(d2.body as ScreenBody), fields: (d2.body as ScreenBody).fields.slice(0, 3) }, d2.rowVersion);
    await svc.review(people.erin!, await svc.submit(people.dana!, d2.id, 'v2'), 'approve');
    assert.equal((await svc.screensForDefinition(definitionId!)).get('b_design')!.version, 1);
    assert.equal((await db.query(`SELECT status FROM design.artifact_versions WHERE id = (SELECT artifact_version_id FROM design.release_items WHERE release_id = $1 AND node_id = 'b_design')`, [releaseId])).rows[0].status, 'archived');

    // End to end: the engine runs the release, and screens come from it.
    const screens = new TaskScreenService(backend, new ComponentRegistry(), (id) => svc.screensForDefinition(id));
    const inst = await backend.start(definitionId!, {}, 'alice');
    const taskA = (await backend.listTasks(inst.id))[0]!;
    await screens.submit(taskA.id, 'alice', 'team_a', { a_request: sampleRequest });
    const taskB = (await backend.listTasks(inst.id)).find((t) => t.nodeId === 'b_design')!;
    await assert.rejects(screens.submit(taskB.id, 'bob', 'team_b', { a_request: { customer: { name: 'x' } } }), SubmissionRejected);
  });

  test('reject sends the change back; a new draft can follow', async () => {
    const d = await svc.newDraft(people.dana!, 'workflow', 'engineering');
    const cr = await svc.submit(people.dana!, d.id, 'v2');
    await svc.review(people.erin!, cr, 'reject', 'ยังไม่ต้องเปลี่ยน');
    assert.equal((await svc.get(d.id)).status, 'rejected');
    const d3 = await svc.newDraft(people.dana!, 'workflow', 'engineering');
    assert.equal(d3.version, 3);
  });

  test('work started on V1 finishes on V1 after V2 is published; rollback makes V3 = V1 and leaves V2 as it was (AT-21, AT-23)', async () => {
    const graph = (label: string) => ({
      nodes: [{ id: 'start', type: 'start' }, { id: 't', type: 'task', label, assignee: 'team_a' }, { id: 'end', type: 'end' }],
      edges: [{ id: 'e1', from: 'start', to: 't' }, { id: 'e2', from: 't', to: 'end' }],
    }) as WorkflowBody['graph'];
    const v1 = await svc.create(people.dana!, 'workflow', 'versions', 'เวอร์ชัน', 'platform', { graph: graph('รับเรื่อง') });
    const r1 = await svc.review(people.erin!, await svc.submit(people.dana!, v1.id, 'v1'), 'approve');
    const old = await backend.start(r1.definitionId!, {}, 'alice');

    const d2 = await svc.newDraft(people.dana!, 'workflow', 'versions');
    await svc.saveDraft(people.dana!, d2.id, { graph: graph('รับเรื่อง (ใหม่)') }, d2.rowVersion);
    const r2 = await svc.review(people.erin!, await svc.submit(people.dana!, d2.id, 'v2'), 'approve');
    assert.notEqual(r2.definitionId, r1.definitionId);
    const fresh = await backend.start(r2.definitionId!, {}, 'alice');
    const def = async (id: string) => (await db.query('SELECT definition_id FROM rt.instances WHERE id = $1', [id])).rows[0].definition_id;
    assert.equal(await def(old.id), r1.definitionId, 'the running instance stays on V1');
    assert.equal(await def(fresh.id), r2.definitionId);
    const t = (await backend.listTasks(old.id))[0]!;
    await backend.completeTask(t.id, 'alice', {});
    assert.equal((await backend.getInstance(old.id)).status, 'completed', 'and finishes on V1');

    // A version that was never published cannot be a rollback target.
    const d3 = await svc.newDraft(people.dana!, 'workflow', 'versions');
    await svc.review(people.erin!, await svc.submit(people.dana!, d3.id, 'v3'), 'reject', 'ไม่ใช้');
    await assert.rejects(svc.rollback(people.dana!, 'workflow', 'versions', 3), /never published/);

    const back = await svc.rollback(people.dana!, 'workflow', 'versions', 1);
    assert.equal(back.version, 4);
    assert.deepEqual(back.body, v1.body, 'V4 has V1\'s content');
    const cr = await svc.submit(people.dana!, back.id, 'ย้อนกลับเป็น v1');
    await assert.rejects(svc.review(people.dana!, cr, 'approve'), 'the author cannot approve their own rollback (AT-28)');
    const r4 = await svc.review(people.erin!, cr, 'approve');
    assert.ok(r4.releaseId);
    const v2 = await svc.get(d2.id);
    assert.equal(v2.status, 'archived');
    assert.equal(((v2.body as WorkflowBody).graph.nodes[1] as { label?: string }).label, 'รับเรื่อง (ใหม่)', 'V2 is unchanged');

    const h = await svc.history(people.dana!, 'workflow', 'versions');
    assert.deepEqual(h.map((x: any) => [x.version, x.status, x.release_no, x.based_on, x.active_instances]), [
      [4, 'published', 3, 1, 0], [3, 'rejected', null, 2, 0], [2, 'archived', 2, 1, 1], [1, 'archived', 1, null, 0],
    ]);
    const log = await db.query(`SELECT data FROM audit.log WHERE action = 'artifact.rollback' AND resource_id = $1`, [back.id]);
    assert.equal(log.rows[0].data.toVersion, 1);
  });

  test('export and import round-trip; a tampered file is refused', async () => {
    const pub = (await db.query(`SELECT v.id FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id WHERE a.key = 'scr_request' AND v.status = 'published'`)).rows[0].id;
    const file = await svc.export(people.erin!, pub);
    assert.equal(file.checksum, checksum(file.body));
    await assert.rejects(svc.import(people.dana!, { ...file, body: { ...(file.body as object), nodeId: 'c_approve' } }, 'platform'), /checksum/);
    const copy = await svc.import(people.dana!, { ...file, key: 'scr_request_copy' }, 'platform');
    assert.equal(copy.version, 1);
    const next = await svc.import(people.dana!, file, 'platform');
    assert.equal(next.version, 2);
    assert.equal(next.status, 'draft');
  });

  test('every change is in the audit log', async () => {
    const { rows } = await db.query(`SELECT action, count(*)::int AS n FROM audit.log WHERE action LIKE 'artifact.%' OR action LIKE 'change.%' GROUP BY action ORDER BY action`);
    const byAction = Object.fromEntries(rows.map((r) => [r.action, r.n]));
    assert.ok(byAction['artifact.create'] >= 4 && byAction['change.publish'] >= 4 && byAction['change.reject'] === 2 && byAction['artifact.rollback'] === 1, JSON.stringify(byAction));
  });
});
