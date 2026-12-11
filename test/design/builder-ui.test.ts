import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCondition, complete, conditionText, parseCondition, type FieldInfo } from '../../web/src/conditions.js';
import { describeProblems } from '../../web/src/problems.js';
import { validateGraph } from '../../src/runtime/definition.js';
import { workflowSources } from '../../src/data/workflow-data.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';

const fields = new Map<string, FieldInfo>([
  ['c_approve.decision', { path: 'c_approve.decision', type: 'string', label: 'ผลการพิจารณา', options: [{ value: 'approved', label: 'อนุมัติ' }, { value: 'rework', label: 'ส่งกลับแก้ไข' }] }],
  ['b_design.route_length_m', { path: 'b_design.route_length_m', type: 'number', label: 'ระยะ' }],
  ['b_design.needs_permit', { path: 'b_design.needs_permit', type: 'boolean', label: 'ต้องขออนุญาต' }],
]);

test('condition form: reads simple JSON Logic, writes it back typed, words it in Thai', () => {
  const rework = { '==': [{ var: 'c_approve.decision' }, 'rework'] };
  assert.deepEqual(parseCondition(rework), { join: 'and', rows: [{ path: 'c_approve.decision', op: '==', value: 'rework' }] });
  assert.equal(conditionText(rework, fields), 'ผลการพิจารณา = ส่งกลับแก้ไข');
  assert.equal(conditionText(rework), 'c_approve.decision = rework');

  // Numbers typed in a text box are stored as numbers; yes/no as booleans.
  const form = { join: 'or' as const, rows: [
    { path: 'b_design.route_length_m', op: '>=' as const, value: '1500' },
    { path: 'b_design.needs_permit', op: '==' as const, value: true },
    { path: 'b_design.notes', op: 'filled' as const, value: '' as const },
  ] };
  assert.ok(complete(form));
  const built = buildCondition(form, fields);
  assert.deepEqual(built, { or: [
    { '>=': [{ var: 'b_design.route_length_m' }, 1500] },
    { '==': [{ var: 'b_design.needs_permit' }, true] },
    { '!!': [{ var: 'b_design.notes' }] },
  ] });
  assert.deepEqual(parseCondition(built)!.rows.map((r) => r.value), [1500, true, '']);
  assert.equal(conditionText(built, fields), 'ระยะ ≥ 1500 หรือ ต้องขออนุญาต = ใช่ หรือ b_design.notes มีค่า');

  // Incomplete rows are not used; shapes the form cannot show go to the JSON box.
  assert.equal(complete({ join: 'and', rows: [{ path: 'c_approve.decision', op: '==', value: '' }] }), false);
  assert.equal(parseCondition({ '==': [{ var: 'a' }, { var: 'b' }] }), null);
  assert.equal(parseCondition({ if: [true, 1, 2] }), null);
  assert.deepEqual(parseCondition(undefined), { join: 'and', rows: [] });
  assert.equal(buildCondition({ join: 'and', rows: [] }), undefined);
});

test('builder problems: server findings become Thai and point at the step or path', () => {
  const graph: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'a_request', type: 'task', assignee: 'team_a' },
      { id: 'decide', type: 'exclusive' },
      { id: 'loose', type: 'task' },
      { id: 'end', type: 'end' },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'a_request' },
      { id: 'e2', from: 'a_request', to: 'decide' },
      { id: 'e3', from: 'decide', to: 'end' },
      { id: 'e4', from: 'decide', to: 'a_request' },
    ],
  };
  let messages: string[] = [];
  try { validateGraph(graph); } catch (e) { messages = (e as Error).message.split('\n'); }
  const found = describeProblems(messages, graph.nodes.map((n) => n.id), graph.edges.map((e) => e.id));
  // The heading line is dropped and every finding of this graph is translated and tied to a target.
  assert.ok(found.length >= 4, JSON.stringify(found));
  for (const p of found) {
    assert.match(p.text, /[฀-๿]/, `not in Thai: ${p.original}`);
    assert.ok(p.nodeId || p.edgeId, `no target: ${p.original}`);
  }
  assert.ok(found.some((p) => p.nodeId === 'loose' && /ทางตัน/.test(p.text)));
  assert.ok(found.some((p) => p.nodeId === 'loose' && /ไปไม่ถึง/.test(p.text)));
  assert.ok(found.some((p) => p.nodeId === 'decide' && /ค่าเริ่มต้น/.test(p.text)));
  assert.ok(found.some((p) => p.edgeId === 'e3' && /ยังไม่มีเงื่อนไข/.test(p.text)));

  // Wording it does not know is kept, still tied to the step it names.
  const [other] = describeProblems(['node "loose" did something new'], ['loose']);
  assert.deepEqual(other, { text: 'node "loose" did something new', original: 'node "loose" did something new', nodeId: 'loose' });
  const [mapping] = describeProblems(['node "req" mapping rule 2 (x.y): "req.nothing" is not produced by any earlier step'], ['req']);
  assert.equal(mapping!.nodeId, 'req');
});

test('data sources carry a screen field\'s label and choices for the condition form', () => {
  const graph: WorkflowGraph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'c', type: 'task' }, { id: 'end', type: 'end' }],
    edges: [{ id: 'e1', from: 'start', to: 'c' }, { id: 'e2', from: 'c', to: 'end' }],
  };
  const screens = new Map([['c', {
    nodeId: 'c',
    fields: [
      { path: 'c.decision', component: 'core.select', label: { th: 'ผล' }, config: { options: [{ value: 'ok', label: 'ผ่าน' }, { value: 'no', label: { th: 'ไม่ผ่าน' } }] } },
      { path: 'c.kind', component: 'core.text', label: { th: 'ชนิด' } },
      { path: 'c.size', component: 'core.number', label: { th: 'ขนาด' } },
    ],
    dataSchema: { type: 'object', properties: { c: { type: 'object', properties: { decision: { type: 'string' }, kind: { type: 'string', enum: ['x', 'y'] }, size: { type: 'number' } } } } },
  }]]) as never;
  const src = workflowSources(graph, screens, new Map());
  assert.deepEqual(src.find((s) => s.path === 'c.decision'), { path: 'c.decision', type: 'string', from: 'c', via: 'screen', label: 'ผล', options: [{ value: 'ok', label: 'ผ่าน' }, { value: 'no', label: 'ไม่ผ่าน' }] });
  assert.deepEqual(src.find((s) => s.path === 'c.kind')!.options, [{ value: 'x', label: 'x' }, { value: 'y', label: 'y' }]);
  assert.equal(src.find((s) => s.path === 'c.size')!.options, undefined);
});
