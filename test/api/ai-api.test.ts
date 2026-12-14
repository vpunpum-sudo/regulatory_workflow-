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
import { AiAssistant } from '../../src/ai/assistant.js';
import { RecordedProvider, type Recording } from '../../src/ai/recorded-provider.js';
import { OpsService } from '../../src/ops/service.js';
import { templateOfSystem } from '../../src/ai/eval.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let server: Server;
let base: string;
let artifacts: ArtifactService;
let token: (user: string) => Promise<string>;
const users: Record<string, string[]> = {
  dana: ['workflow_designer'],
  erin: ['change_approver'],
  sam: ['workflow_designer', 'change_approver'],
  bob: ['task_worker'],
  olga: ['process_owner'],
};

const T = 'workflow-change@2';
const SKIP_B = 'ตัดทีม B ออก ให้งานจากทีม A ไปทีม C เลย';
const recordings: Recording[] = [
  {
    template: T, request: SKIP_B,
    outputs: [{
      summary: 'ส่งงานจากทีม A ไปทีม C โดยตรง',
      ops: [
        { op: 'remove_edge', id: 'e3' },
        { op: 'remove_node', id: 'b_review' },
        { op: 'update_edge', id: 'e2', set: { to: 'c_approve' } },
      ],
      assumptions: ['ทีม C ไม่เห็นความเห็นของทีม B อีกต่อไป'],
      questions: [],
    }],
  },
  {
    // AT-27: every answer is wrong, in a different way each time.
    template: T, request: 'ลบจุดเริ่มต้นของงาน',
    outputs: [
      { summary: 'x', ops: [{ op: 'remove_node', id: 'start' }], assumptions: [], questions: [] },
      { summary: 'x', ops: [{ op: 'publish', id: 'v1' }], assumptions: [], questions: [] },
      { summary: 'x', ops: [{ op: 'update_node', id: 'ghost', set: { label: 'x' } }], assumptions: [], questions: [] },
    ],
  },
  {
    template: T, request: 'เปลี่ยนชื่อขั้นตอนอนุมัติเป็น อนุมัติขั้นสุดท้าย',
    outputs: [{ summary: 'เปลี่ยนชื่อ', ops: [{ op: 'update_node', id: 'c_approve', set: { label: 'อนุมัติขั้นสุดท้าย' } }], assumptions: [], questions: [] }],
  },
];
const SAMPLE = { subject: 'เครื่องพิมพ์สำนักงาน', amount_thb: 12000, needed_by: '2026-07-01', priority: 'normal', items: [{ name: 'เครื่องพิมพ์', qty: 1, price: 12000 }] };
const goodCase = {
  name: 'ทีม B อนุมัติ แล้วทีม C อนุมัติ',
  steps: [
    { do: 'complete', node: 'a_request', as: 'team_a', data: { a_request: SAMPLE } },
    { do: 'complete', node: 'b_review', as: 'team_b', data: { b_review: { recommendation: 'approve' } } },
    { do: 'complete', node: 'c_approve', as: 'team_c', data: { c_approve: { decision: 'approved' } } },
  ],
  expect: { status: 'completed', outcome: 'approved' },
};
recordings.push({
  template: 'sim-cases@1', request: 'Suggest simulation cases for this workflow',
  outputs: [
    { summary: 'x', assumptions: [], questions: [], cases: [{ name: 'bad', body: '{"name":"bad","steps":[{"do":"fly"}]}' }] },
    { summary: 'ทดสอบเส้นทางหลักของการขอซื้อ', assumptions: ['ใช้ข้อมูลสมมติ'], questions: [], cases: [{ name: goodCase.name, body: JSON.stringify(goodCase) }] },
  ],
});
const OAS = {
  openapi: '3.0.0', info: { title: 'Permit API' }, servers: [{ url: 'https://permits.example.org' }],
  paths: {
    '/permits/{permitId}': { get: { operationId: 'getPermitById', summary: 'Look up a permit by id', responses: { 200: { content: { 'application/json': { example: { id: 'P-1' } } } } } } },
    '/admin/reset': { post: { operationId: 'adminReset', summary: 'Reset everything', responses: { 204: {} } } },
  },
};
recordings.push({
  template: 'connector-names@1', request: 'ใช้แค่ดูสถานะใบอนุญาต ไม่เอาของแอดมิน',
  outputs: [
    { summary: 'x', assumptions: [], questions: [], operations: [{ from: 'ghost', key: 'x', keep: true }] },
    { summary: 'เก็บเฉพาะการดูใบอนุญาต', assumptions: ['ตัดงานของแอดมินออก'], questions: [], operations: [
      { from: 'get_permit_by_id', key: 'get_permit_status', keep: true }, { from: 'admin_reset', key: 'admin_reset', keep: false }] },
  ],
});
recordings.push({
  template: 'process-insights@1', request: 'ขั้นตอนไหนช้าที่สุด',
  outputs: [
    { summary: 'x', assumptions: [], questions: [], findings: [{ nodeId: 'ghost', issue: 'ช้า', evidence: 'เฉลี่ย 7200 วินาที', suggestion: 'เพิ่มคน' }] },
    { summary: 'ขั้นอนุมัติของทีม C รอนานที่สุด', assumptions: [], questions: [], findings: [{ nodeId: 'c_approve', issue: 'งานค้างรอทีม C', evidence: 'เฉลี่ย 7200 วินาที, ค้าง 3 งาน', suggestion: 'เพิ่มผู้อนุมัติหรือกำหนดเตือนก่อนครบกำหนด' }] },
  ],
});
const provider = new RecordedProvider(recordings, templateOfSystem);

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
  artifacts = new ArtifactService(db, backend, registry);
  const simulation = new SimulationService(db, artifacts, new Simulator(db, registry));
  server = createApi({
    db, backend, artifacts, simulation,
    assistant: new AiAssistant(db, artifacts, simulation, { provider, monthlyTokenBudget: 1_000_000 }),
    ops: new OpsService(db, backend),
    inbox: new TaskInbox(db, backend, new TaskScreenService(backend, registry)),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  for (const [key, body] of Object.entries(scenarioAScreens)) {
    await publish((await call('dana', 'POST', '/api/artifacts', { kind: 'screen', key, name: key, ownerTeam: 'platform', body })).body.id);
  }
  const screens = { a_request: 'scr_a_request', b_review: 'scr_a_review', c_approve: 'scr_a_approve' };
  const v1 = (await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'purchase', name: 'ขอซื้อ', ownerTeam: 'platform', body: { graph: scenarioAGraph, screens } })).body;
  await publish(v1.id);
  const request = { subject: 'เครื่องพิมพ์สำนักงาน', amount_thb: 12000, needed_by: '2026-07-01', priority: 'normal', items: [{ name: 'เครื่องพิมพ์', qty: 1, price: 12000 }] };
  await call('dana', 'PUT', '/api/workflows/purchase/sim-cases', { case: {
    name: 'อนุมัติรอบเดียว',
    steps: [
      { do: 'complete', node: 'a_request', as: 'team_a', data: { a_request: request } },
      { do: 'complete', node: 'b_review', as: 'team_b', data: { b_review: { recommendation: 'approve' } } },
      { do: 'complete', node: 'c_approve', as: 'team_c', data: { c_approve: { decision: 'approved' } } },
    ],
    expect: { status: 'completed', outcome: 'approved' },
  } });
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

test('a proposal is checked, shows impact and regression, and never touches the draft by itself (AT-26)', async () => {
  const d = (await call('dana', 'POST', '/api/artifacts/workflow/purchase/drafts')).body;
  assert.equal((await call('bob', 'POST', `/api/versions/${d.id}/ai/proposals`, { request: SKIP_B })).status, 403);

  const pr = await call('dana', 'POST', `/api/versions/${d.id}/ai/proposals`, { request: SKIP_B });
  assert.equal(pr.status, 200, JSON.stringify(pr.body));
  const p = pr.body;
  assert.equal(p.status, 'proposed', JSON.stringify(p.problems));
  assert.equal(p.template, T);
  assert.equal(p.provider, 'recorded');
  assert.deepEqual(p.review, [
    '- ลบขั้นตอน b_review (task)',
    '- ลบเส้นทาง e3: b_review → c_approve',
    '~ แก้ไขเส้นทาง e2: to',
    '- เลิกผูกหน้าจอ scr_a_review กับขั้นตอน b_review',
  ]);
  assert.deepEqual(p.assumptions, ['ทีม C ไม่เห็นความเห็นของทีม B อีกต่อไป']);
  assert.equal(p.impact[0].key, 'purchase');
  assert.ok(p.impact[0].report.changes.length > 0);
  assert.deepEqual(p.regression, [{ workflow: 'purchase', total: 1, passed: 0, failed: ['อนุมัติรอบเดียว'] }], 'the saved case shows team B is gone');

  // Nothing changed yet: the draft is as it was, and nothing was stored as a simulation run.
  const still = (await call('dana', 'GET', `/api/versions/${d.id}`)).body;
  assert.equal(still.rowVersion, d.rowVersion);
  assert.ok(still.body.graph.nodes.some((n: any) => n.id === 'b_review'));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM design.sim_runs')).rows[0].n, 0);

  // There is no route by which the assistant submits or publishes.
  assert.equal((await call('dana', 'POST', `/api/ai/proposals/${p.id}/publish`)).status, 404);

  // A person applies it: the draft takes the body; it stays a draft; the review is marked AI-assisted.
  // Applying needs the edit lock like any save, so dana (who opened the draft) hands it over first.
  await call('dana', 'DELETE', `/api/versions/${d.id}/lock`);
  const applied = await call('sam', 'POST', `/api/ai/proposals/${p.id}/apply`);
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.equal(applied.body.status, 'draft');
  assert.ok(!applied.body.body.graph.nodes.some((n: any) => n.id === 'b_review'));
  assert.deepEqual(applied.body.body.screens, { a_request: 'scr_a_request', c_approve: 'scr_a_approve' });
  assert.equal((await call('sam', 'POST', `/api/ai/proposals/${p.id}/apply`)).status, 409);

  const cr = await call('sam', 'POST', `/api/versions/${d.id}/submit`, { title: 'ตัดทีม B' });
  assert.equal(cr.status, 200, JSON.stringify(cr.body));
  const src = await db.query('SELECT source FROM design.change_requests WHERE id = $1', [cr.body.changeRequestId]);
  assert.equal(src.rows[0].source, 'ai');
  // With self-approval turned off (platform setting), the person who applied it cannot approve it.
  await db.query(`UPDATE iam.platform_settings SET value = 'false' WHERE key = 'allow_self_approval'`);
  assert.equal((await call('sam', 'POST', `/api/change-requests/${cr.body.changeRequestId}/review`, { decision: 'approve' })).status, 403);
  assert.equal((await call('erin', 'POST', `/api/change-requests/${cr.body.changeRequestId}/review`, { decision: 'approve' })).status, 200);
  await db.query(`UPDATE iam.platform_settings SET value = 'true' WHERE key = 'allow_self_approval'`);

  const audit = await db.query(`SELECT action FROM audit.log WHERE action LIKE 'ai.%' ORDER BY id`);
  assert.deepEqual(audit.rows.map((r) => r.action), ['ai.propose', 'ai.apply']);
});

test('an answer that stays invalid is rejected after the validator loop (AT-27)', async () => {
  const d = (await call('dana', 'POST', '/api/artifacts/workflow/purchase/drafts')).body;
  const before = provider.calls.length;
  const p = (await call('dana', 'POST', `/api/versions/${d.id}/ai/proposals`, { request: 'ลบจุดเริ่มต้นของงาน' })).body;
  assert.equal(p.status, 'invalid');
  assert.equal(p.attempts, 3);
  assert.equal(provider.calls.length - before, 3);
  assert.match(p.problems.join('\n'), /node "ghost" does not exist/);
  // Each retry carries the rejected answer and the problems back to the model.
  const third = provider.calls.at(-1)!;
  assert.equal(third.history?.length, 4);
  assert.match(third.prompt, /<problems>[\s\S]*must match|<problems>[\s\S]*must be equal/);
  assert.equal((await call('dana', 'POST', `/api/ai/proposals/${p.id}/apply`)).status, 409);
  const usage = await db.query('SELECT attempt, outcome FROM design.ai_usage WHERE proposal_id = $1 ORDER BY attempt', [p.id]);
  assert.deepEqual(usage.rows.map((r) => r.outcome), ['invalid', 'invalid', 'invalid']);
  assert.equal((await call('dana', 'GET', `/api/versions/${d.id}`)).body.rowVersion, d.rowVersion);
});

test('when the AI is unavailable or over budget, manual editing goes on (AT-24)', async () => {
  const draft = (await db.query(`SELECT v.id, v.row_version FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
    WHERE a.key = 'purchase' AND v.status = 'draft' ORDER BY v.version DESC LIMIT 1`)).rows[0];
  const p = (await call('dana', 'POST', `/api/versions/${draft.id}/ai/proposals`, { request: 'คำขอที่ไม่มีคำตอบบันทึกไว้' })).body;
  assert.equal(p.status, 'unavailable');
  assert.match(p.problems[0], /AI ใช้งานไม่ได้ขณะนี้ แก้ไขด้วยตนเองได้ตามปกติ/);

  const v = (await call('dana', 'GET', `/api/versions/${draft.id}`)).body;
  await call('dana', 'POST', `/api/versions/${draft.id}/lock`);
  const nodes = v.body.graph.nodes.map((n: any) => (n.id === 'c_approve' ? { ...n, label: 'อนุมัติ (แก้เอง)' } : n));
  const saved = await call('dana', 'PUT', `/api/versions/${draft.id}`, { body: { ...v.body, graph: { ...v.body.graph, nodes } }, rowVersion: v.rowVersion });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  // A proposal made before a manual save no longer applies.
  const stale = (await call('dana', 'POST', `/api/versions/${draft.id}/ai/proposals`, { request: 'เปลี่ยนชื่อขั้นตอนอนุมัติเป็น อนุมัติขั้นสุดท้าย' })).body;
  assert.equal(stale.status, 'proposed');
  const again = (await call('dana', 'GET', `/api/versions/${draft.id}`)).body;
  const changed = again.body.graph.nodes.map((n: any) => (n.id === 'a_request' ? { ...n, label: 'ยื่นคำขอซื้อ' } : n));
  await call('dana', 'PUT', `/api/versions/${draft.id}`, { body: { ...again.body, graph: { ...again.body.graph, nodes: changed } }, rowVersion: again.rowVersion });
  assert.equal((await call('dana', 'POST', `/api/ai/proposals/${stale.id}/apply`)).status, 409);
  assert.equal((await call('dana', 'POST', `/api/ai/proposals/${stale.id}/discard`)).status, 200);

  // Budget: a tight monthly budget stops calls before they are made.
  const status = (await call('dana', 'GET', '/api/ai/status')).body;
  assert.equal(status.provider, 'recorded');
  assert.ok(status.budget.used > 0);
  const tight = new AiAssistant(db, artifacts, null, { provider, monthlyTokenBudget: status.budget.used });
  const dana = await new Directory(db).signIn({ subject: 'sub-dana', username: 'dana', email: null, name: null, groups: ['/org/platform'], roles: ['workflow_designer'] });
  const calls = provider.calls.length;
  const over = await tight.propose(dana.principal, draft.id, 'เปลี่ยนชื่อขั้นตอนอนุมัติเป็น อนุมัติขั้นสุดท้าย');
  assert.equal(over.status, 'budget_exceeded');
  assert.equal(provider.calls.length, calls, 'no provider call over budget');

  // Per-person quota: dana is at her own limit even though the shared budget has room.
  const danaUsed = await tight.usedThisMonth(dana.principal.userId);
  assert.ok(danaUsed > 0);
  const personal = new AiAssistant(db, artifacts, null, { provider, monthlyTokenBudget: 10_000_000, userMonthlyTokenBudget: danaUsed });
  const callsBefore = provider.calls.length;
  const capped = await personal.propose(dana.principal, draft.id, 'เปลี่ยนชื่อขั้นตอนอนุมัติเป็น อนุมัติขั้นสุดท้าย');
  assert.equal(capped.status, 'budget_exceeded');
  assert.match(capped.problems[0]!, /ส่วนตัว/);
  assert.equal(provider.calls.length, callsBefore, 'no provider call over the personal quota');
  assert.equal((await personal.status(dana.principal)).userBudget!.used, danaUsed);

  const list = (await call('dana', 'GET', `/api/versions/${draft.id}/ai/proposals`)).body;
  assert.deepEqual(list.map((x: any) => x.status), ['budget_exceeded', 'budget_exceeded', 'discarded', 'unavailable', 'invalid']);
  assert.equal(list[0].createdBy, 'dana');
});

test('the AI suggests simulation cases as drafts: validated, run in the sandbox, never saved (FR-AI-07)', async () => {
  const d = (await db.query(`SELECT v.id FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id WHERE a.key = 'purchase' AND v.status <> 'draft' ORDER BY v.version ASC LIMIT 1`)).rows[0];
  assert.equal((await call('bob', 'POST', `/api/versions/${d.id}/ai/test-cases`, {})).status, 403);
  const before = (await call('dana', 'GET', '/api/workflows/purchase/sim-cases')).body.length;
  const r = await call('dana', 'POST', `/api/versions/${d.id}/ai/test-cases`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'suggested', JSON.stringify(r.body.problems));
  assert.equal(r.body.attempts, 2, 'the first answer was rejected by the validator, the second accepted');
  assert.equal(r.body.cases.length, 1);
  assert.equal(r.body.cases[0].passed, true, JSON.stringify(r.body.cases[0]));
  assert.equal((await call('dana', 'GET', '/api/workflows/purchase/sim-cases')).body.length, before, 'nothing is saved');
  // A person keeps one by saving it through the normal case API.
  assert.equal((await call('dana', 'PUT', '/api/workflows/purchase/sim-cases', { case: r.body.cases[0].body })).status, 200);
});

test('text inside the draft is redacted before it reaches the model', async () => {
  const d = (await db.query(`SELECT v.id, v.row_version FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id WHERE a.key = 'purchase' AND v.status = 'draft'`)).rows[0];
  const cur = (await call('dana', 'GET', `/api/versions/${d.id}`)).body;
  const nodes = cur.body.graph.nodes.map((n: any) => (n.id === 'c_approve' ? { ...n, label: 'อนุมัติ แจ้ง somchai@example.com' } : n));
  assert.equal((await call('dana', 'PUT', `/api/versions/${d.id}`, { body: { ...cur.body, graph: { ...cur.body.graph, nodes } }, rowVersion: cur.rowVersion })).status, 200);
  const calls = provider.calls.length;
  await call('dana', 'POST', `/api/versions/${d.id}/ai/proposals`, { request: 'เปลี่ยนชื่อขั้นตอนอนุมัติเป็น อนุมัติขั้นสุดท้าย' });
  const sent = provider.calls.slice(calls).map((c) => c.prompt).join('\n');
  assert.ok(sent.includes('<current_graph>') && sent.includes('[EMAIL]'));
  assert.ok(!sent.includes('somchai@example.com'));
});

test('the AI picks and names operations on an OpenAPI draft; the draft is checked and nothing is saved', async () => {
  assert.equal((await call('bob', 'POST', '/api/ai/connector-draft', { spec: OAS, request: 'x' })).status, 403);
  const r = await call('dana', 'POST', '/api/ai/connector-draft', { spec: OAS, request: 'ใช้แค่ดูสถานะใบอนุญาต ไม่เอาของแอดมิน' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, 'suggested', JSON.stringify(r.body.problems));
  assert.equal(r.body.attempts, 2, 'the first answer named an operation that does not exist');
  assert.deepEqual(Object.keys(r.body.draft.config.operations), ['get_permit_status']);
  assert.deepEqual(r.body.draft.config.fixtures.map((f: any) => f.operation), ['get_permit_status']);
  assert.equal(r.body.draft.config.mode, 'mock');
  assert.deepEqual(r.body.draft.problems, []);
  const sent = provider.calls.slice(-2).map((c) => c.prompt).join('\n');
  assert.ok(sent.includes('Look up a permit by id') && !sent.includes('P-1'), 'summaries go to the model, examples do not');
  assert.equal((await call('dana', 'POST', '/api/ai/connector-draft', { spec: { swagger: '2.0' }, request: 'x' })).status, 422);
});

test('the AI points at bottlenecks from aggregate timings only; advice, nothing changed (FR-AI-06)', async () => {
  // Access follows ops.read: a designer cannot read a workflow's operations.
  assert.equal((await call('dana', 'POST', '/api/ai/process-insights', { workflow: 'purchase' })).status, 403);
  assert.equal((await call('olga', 'POST', '/api/ai/process-insights', { workflow: 'nope' })).status, 404);
  // No finished or waiting work yet: nothing to analyse, and the model is not called.
  const calls = provider.calls.length;
  const empty = await call('olga', 'POST', '/api/ai/process-insights', { workflow: 'purchase' });
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.equal(empty.body.status, 'no_data');
  assert.equal(provider.calls.length, calls);

  const olga = await new Directory(db).signIn({ subject: 'sub-olga', username: 'olga', email: null, name: null, groups: ['/org/platform'], roles: ['process_owner'] });
  const stats = (await new OpsService(db, new PgExecutionBackend(db)).workflowStats(olga.principal, 'purchase'));
  assert.ok(stats.graph && stats.graph.nodes.some((n) => n.id === 'c_approve'));
  const fed = { ...stats, steps: [{ nodeId: 'c_approve', completed: 4, avgSeconds: 7200, maxSeconds: 20000 }], waiting: [{ nodeId: 'c_approve', team: 'team_c', count: 3, unclaimed: 3, warning: 1, breached: 0, avgWaitSeconds: 7200, maxWaitSeconds: 9000 }] };
  const ai = new AiAssistant(db, artifacts, null, { provider, monthlyTokenBudget: 10_000_000 });
  const r = await ai.insights(olga.principal, fed, 'ขั้นตอนไหนช้าที่สุด');
  assert.equal(r.status, 'suggested', JSON.stringify(r.problems));
  assert.equal(r.attempts, 2, 'the answer naming a step that does not exist was rejected');
  assert.equal(r.findings[0]!.nodeId, 'c_approve');
  const sent = provider.calls[provider.calls.length - 2]!.prompt;
  assert.ok(sent.includes('<waiting_now>') && !/instance|business_key|@/.test(sent.replace(/<\/?[a-z_]+>/g, '')), 'only aggregates and step labels are sent');
  const audit = (await db.query(`SELECT data FROM audit.log WHERE action = 'ai.process_insights' ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.equal(audit.data.findings, 1);
});
