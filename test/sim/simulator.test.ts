import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { Simulator, type SimCase } from '../../src/sim/simulator.js';
import { Sandbox } from '../../src/sim/sandbox.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import type { ScreenDefinition } from '../../src/ui/types.js';
import { scenarioAGraph } from '../../scenarios/definitions.js';
import { freshDb } from '../helpers.js';

let db: Db;
let sim: Simulator;
const none = new Map<string, ScreenDefinition>();

before(async () => {
  db = await freshDb();
  sim = new Simulator(db, new ComponentRegistry());
});
after(async () => db.end());

const counts = async () => (await db.query(
  `SELECT (SELECT count(*)::int FROM rt.instances) AS i, (SELECT count(*)::int FROM rt.definitions) AS d, (SELECT count(*)::int FROM rt.events) AS e`)).rows[0];

const happy: SimCase = {
  name: 'อนุมัติรอบเดียว',
  steps: [
    { do: 'complete', node: 'a_request', as: 'team_a', data: { subject: 'เครื่องพิมพ์' } },
    { do: 'expect', openTasks: ['b_review'] },
    { do: 'complete', node: 'b_review', as: 'team_b', data: { recommendation: 'approve' } },
    { do: 'complete', node: 'c_approve', as: 'team_c', data: { decision: 'approved' } },
  ],
  expect: { status: 'completed', outcome: 'approved', visited: ['a_request', 'b_review', 'c_approve', 'end'], data: { 'a_request.subject': 'เครื่องพิมพ์' } },
};

test('Scenario A runs in the sandbox, passes its assertions, and leaves nothing behind; the same case gives the same report', async () => {
  const before = await counts();
  const r = await sim.run('purchase', scenarioAGraph, none, happy);
  assert.equal(r.passed, true, JSON.stringify(r.steps));
  assert.deepEqual([r.status, r.outcome, r.openTasks], ['completed', 'approved', []]);
  assert.ok(r.timeline.some((e) => e.type === 'task.completed' && e.actor === 'sim:team_b'));
  assert.deepEqual(await counts(), before, 'no instance, definition or event remains');
  assert.deepEqual(await sim.run('purchase', scenarioAGraph, none, happy), r, 'deterministic');
});

test('a wrong team, a failed assertion and the send-back path are reported step by step', async () => {
  const wrong = await sim.run('purchase', scenarioAGraph, none, { name: 'ผิดทีม', steps: [
    { do: 'complete', node: 'a_request', as: 'team_b' },
    { do: 'expect', status: 'completed' },
  ] });
  assert.equal(wrong.passed, false);
  assert.deepEqual(wrong.steps.map((s) => [s.ok, s.message]), [[false, 'ขั้นตอน a_request เป็นงานของ team_a ไม่ใช่ team_b'], [false, 'ข้าม (ขั้นก่อนหน้าไม่ผ่าน)']]);

  const rework = await sim.run('purchase', scenarioAGraph, none, { name: 'ส่งกลับแก้', steps: [
    { do: 'complete', node: 'a_request', as: 'team_a' },
    { do: 'complete', node: 'b_review', as: 'team_b' },
    { do: 'complete', node: 'c_approve', as: 'team_c', data: { decision: 'rework' } },
    { do: 'expect', openTasks: ['a_request'], status: 'running', notVisited: ['end'] },
    { do: 'expect', status: 'completed' },
  ] });
  assert.deepEqual(rework.steps.map((s) => s.ok), [true, true, true, true, false]);
  assert.equal(rework.steps[4]!.message, 'สถานะคือ running ไม่ใช่ completed');
});

const service: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'quote', type: 'service', handler: 'quote_api', maxAttempts: 3, backoffMs: 60_000 },
    { id: 'wait', type: 'timer', durationMs: 2 * 3_600_000 },
    { id: 'end', type: 'end', outcome: 'done' },
  ],
  edges: [{ id: 'e1', from: 'start', to: 'quote' }, { id: 'e2', from: 'quote', to: 'wait' }, { id: 'e3', from: 'wait', to: 'end' }],
};

test('mock answers, injected errors with retry, a final failure, and the virtual clock', async () => {
  const flaky = await sim.run('svc', service, none, {
    name: 'API ล่ม 2 ครั้งแล้วกลับมา',
    mocks: { quote_api: [{ error: 'unavailable', times: 2 }, { body: { price: 1250 } }] },
    steps: [{ do: 'expect', status: 'running', data: { 'quote.price': 1250 }, incidents: 0 }, { do: 'advance', hours: 2 }],
    expect: { status: 'completed', outcome: 'done' },
  });
  assert.equal(flaky.passed, true, JSON.stringify(flaky.steps));
  assert.equal(flaky.timeline.filter((e) => e.type === 'service.failed').length, 0);
  assert.equal(flaky.elapsedMinutes, 1 + 2 + 120, 'retries after 1 and 2 minutes (exponential backoff), then the 2 hour timer');

  const early = await sim.run('svc', service, none, {
    name: 'ยังไม่ครบเวลา', mocks: { quote_api: [{ body: {} }] }, steps: [{ do: 'advance', minutes: 119 }], expect: { status: 'completed' },
  });
  assert.equal(early.passed, false);

  const down = await sim.run('svc', service, none, {
    name: 'API ปฏิเสธ', mocks: { quote_api: [{ error: 'reject' }] }, steps: [], expect: { incidents: 1, status: 'running' },
  });
  assert.equal(down.passed, true, JSON.stringify(down.steps));
  assert.match(down.incidents[0]!, /quote: .*rejected \(simulated\)/);

  const missing = await sim.run('svc', service, none, { name: 'ไม่มี mock', steps: [], expect: { incidents: 1 } });
  assert.match(missing.incidents.join(), /no mock for "quote_api"/);
});

test('a live connector answers from its fixtures in simulation; nothing is sent and the call log is not kept', async () => {
  await db.query(`INSERT INTO iam.org_units (key, name) VALUES ('org', 'Org') ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO iam.teams (key, name, org_unit_id) SELECT 'platform', 'Platform', id FROM iam.org_units WHERE key = 'org' ON CONFLICT DO NOTHING`);
  await db.query(
    `INSERT INTO integ.connectors (key, name, config, owner_team_id) SELECT 'survey', 'Survey', $1, id FROM iam.teams WHERE key = 'platform'`,
    [JSON.stringify({
      baseUrl: 'https://survey.example.invalid', mode: 'live', auth: { type: 'none' },
      operations: { order: { method: 'POST', path: '/orders', response: [{ target: 'ref', expr: { var: 'body.ref' } }] } },
      fixtures: [{ operation: 'order', status: 201, body: { ref: 'SV-1' } }],
    })]);
  const graph: WorkflowGraph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'order', type: 'service', handler: 'integration:survey.order' }, { id: 'end', type: 'end' }],
    edges: [{ id: 'e1', from: 'start', to: 'order' }, { id: 'e2', from: 'order', to: 'end' }],
  };
  const r = await sim.run('survey', graph, none, { name: 'สั่งสำรวจ', steps: [], expect: { status: 'completed', data: { 'order.ref': 'SV-1' } } });
  assert.equal(r.passed, true, JSON.stringify(r.steps) + r.incidents.join());
  assert.equal((await db.query('SELECT count(*)::int AS n FROM integ.call_log')).rows[0].n, 0);
});

test('a bad case is refused before it runs; the sandbox survives SQL errors inside it', async () => {
  await assert.rejects(sim.run('x', service, none, { name: '', steps: [{ do: 'jump' }] } as never), /name is required[\s\S]*do must be/);
  const box = await Sandbox.open(db);
  await box.db.query(`INSERT INTO rt.holidays (day, name) VALUES ('2030-01-01', 'sim')`);
  await assert.rejects(box.db.query('SELECT * FROM no_such_table'));
  assert.equal((await box.db.query(`SELECT count(*)::int AS n FROM rt.holidays WHERE name = 'sim'`)).rows[0].n, 1, 'earlier writes survive a failed statement');
  await box.close();
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM rt.holidays WHERE name = 'sim'`)).rows[0].n, 0, 'and are gone after close');
});
