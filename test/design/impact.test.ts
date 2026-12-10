import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeImpact, certainUpstream, type Design } from '../../src/design/impact.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { scenarioAGraph, scenarioAScreens, scenarioBGraph, scenarioBScreens } from '../../scenarios/definitions.js';
import type { FieldDef } from '../../src/ui/types.js';

const designOf = (graph: WorkflowGraph, screens: Record<string, { nodeId: string; fields: unknown }>): Design => ({
  graph,
  screens: new Map(Object.values(screens).map((s) => [s.nodeId, s as { nodeId: string; fields: FieldDef[] }])),
  screenKeys: Object.fromEntries(Object.entries(screens).map(([k, s]) => [s.nodeId, k])),
});

/** Scenario D: A → B → C becomes A → C (team C takes over team B's review). */
const scenarioD: WorkflowGraph = {
  ...scenarioAGraph,
  nodes: scenarioAGraph.nodes.filter((n) => n.id !== 'b_review'),
  edges: [
    ...scenarioAGraph.edges.filter((e) => e.from !== 'b_review' && e.to !== 'b_review'),
    { id: 'e2d', from: 'a_request', to: 'c_approve' },
  ],
};

test('certain upstream: sequence, return edges and a join that waits for all branches', () => {
  const a = certainUpstream(scenarioAGraph);
  assert.deepEqual([...a.get('c_approve')!].sort(), ['a_request', 'b_review', 'start']);
  assert.deepEqual([...a.get('a_request')!], ['start'], 'the send-back from C does not make C certain at A');
  const b = certainUpstream(scenarioBGraph);
  assert.deepEqual([...b.get('c_decide')!].sort(), ['a_info', 'd_survey', 'join', 'split', 'start']);
  assert.deepEqual([...b.get('a_info')!].sort(), ['split', 'start'], 'parallel branches do not see each other');
});

test('Scenario D: what moving A→B to A→C breaks, what C needs from A, and which screens stay as they are', () => {
  // C's screen in this test shows only part of A's data, so C needs the rest that B used to check.
  const cScreen = scenarioAScreens.scr_a_approve!;
  const lean = { ...cScreen, fields: cScreen.fields.filter((f) => !['a_request.detail', 'a_request.quotes'].includes(f.path)) };
  const screens = { ...scenarioAScreens, scr_a_approve: lean };
  const r = analyzeImpact(designOf(scenarioAGraph, screens), designOf(scenarioD, screens));

  assert.deepEqual(r.changes.sort(), ['+ เพิ่มเส้นทาง e2d: a_request → c_approve', '- ลบขั้นตอน b_review (task)', '- ลบเส้นทาง e2: a_request → b_review', '- ลบเส้นทาง e3: b_review → c_approve'].sort());
  const broken = r.items.filter((i) => i.severity === 'broken');
  assert.deepEqual(broken.map((i) => [i.where, i.nodeId, i.screen, i.path]), [['screen', 'c_approve', 'scr_a_approve', 'b_review.recommendation']]);
  assert.match(broken[0]!.message, /ไม่มีขั้นตอนใดสร้างข้อมูลนี้แล้ว/);
  const add = r.items.filter((i) => i.severity === 'suggestion');
  assert.deepEqual(add.map((i) => [i.nodeId, i.path, i.from]), [['c_approve', 'a_request.detail', 'b_review'], ['c_approve', 'a_request.quotes', 'b_review']]);
  assert.deepEqual(r.screens, [
    { nodeId: 'a_request', screen: 'scr_a_request', status: 'unchanged' },
    { nodeId: 'b_review', screen: 'scr_a_review', status: 'removed' },
    { nodeId: 'c_approve', screen: 'scr_a_approve', status: 'affected' },
  ]);
  assert.deepEqual(r.upstream.c_approve, { before: ['a_request', 'b_review'], after: ['a_request'] });
});

test('a mapping that carries data across a removed step is reported, with a replacement candidate', () => {
  const graph: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'a', type: 'task', assignee: 'team_a', mapping: [{ target: 'customer.phone', expr: { var: 'a.phone' } }] },
      { id: 'b', type: 'task', assignee: 'team_b', mapping: [{ target: 'site.length_m', expr: { var: 'b.length_m' } }] },
      { id: 'svc', type: 'service', handler: 'x', input: [{ target: 'len', expr: { var: 'site.length_m' } }, { target: 'tel', expr: { var: 'customer.phone' } }] },
      { id: 'end', type: 'end' },
    ],
    edges: [{ id: 'e1', from: 'start', to: 'a' }, { id: 'e2', from: 'a', to: 'b' }, { id: 'e3', from: 'b', to: 'svc' }, { id: 'e4', from: 'svc', to: 'end' }],
  };
  const field = (path: string, dictionaryKey?: string) => ({ path, component: 'core.number', label: { th: path }, access: {}, layout: { desktop: { span: 6 } }, ...(dictionaryKey ? { dictionaryKey } : {}) }) as FieldDef;
  const screens = { s_a: { nodeId: 'a', fields: [field('a.phone'), field('a.length_m')] }, s_b: { nodeId: 'b', fields: [field('b.length_m')] } };
  const after: WorkflowGraph = {
    nodes: graph.nodes.filter((n) => n.id !== 'b'),
    edges: [{ id: 'e1', from: 'start', to: 'a' }, { id: 'e2b', from: 'a', to: 'svc' }, { id: 'e4', from: 'svc', to: 'end' }],
  };
  const r = analyzeImpact(designOf(graph, screens), designOf(after, { s_a: screens.s_a }));
  assert.deepEqual(r.items.map((i) => [i.severity, i.where, i.nodeId, i.path]), [['broken', 'input', 'svc', 'site.length_m']]);

  // Moving svc before b keeps b's mapping in the design but b no longer runs first.
  const reordered: WorkflowGraph = { ...graph, edges: [{ id: 'e1', from: 'start', to: 'a' }, { id: 'e2', from: 'a', to: 'svc' }, { id: 'e3', from: 'svc', to: 'b' }, { id: 'e4', from: 'b', to: 'end' }] };
  const r2 = analyzeImpact(designOf(graph, screens), designOf(reordered, screens));
  assert.deepEqual(r2.items.map((i) => [i.nodeId, i.path]), [['svc', 'site.length_m']]);
  assert.match(r2.items[0]!.message, /ขั้นตอน b ไม่ได้ทำก่อนถึงขั้นตอนนี้ทุกครั้ง/);
});

test('problems that existed before the change are not blamed on it; a new workflow is checked whole', () => {
  const r = analyzeImpact(designOf(scenarioAGraph, scenarioAScreens), designOf(scenarioAGraph, scenarioAScreens));
  assert.deepEqual(r.items, []);
  assert.deepEqual(r.changes, []);
  assert.ok(r.screens.every((s) => s.status === 'unchanged'));
  const fresh = analyzeImpact(null, designOf(scenarioBGraph, scenarioBScreens));
  assert.deepEqual(fresh.items, [], 'Scenario B reads only data that is certain');
  assert.ok(fresh.screens.every((s) => s.status === 'added'));
});

test('a field taken off a screen is reported where later screens still show it', () => {
  const before = designOf(scenarioAGraph, scenarioAScreens);
  const req = scenarioAScreens.scr_a_request!;
  const after = designOf(scenarioAGraph, { ...scenarioAScreens, scr_a_request: { ...req, fields: req.fields.filter((f) => f.path !== 'a_request.detail') } });
  const r = analyzeImpact(before, after);
  assert.deepEqual(r.items.map((i) => [i.screen, i.path]), [['scr_a_review', 'a_request.detail'], ['scr_a_approve', 'a_request.detail']]);
  assert.equal(r.items[0]!.message, 'หน้าจอของขั้นตอน b_review อ่าน a_request.detail แต่หน้าจอของขั้นตอน a_request ไม่มีช่องนี้แล้ว');
  assert.deepEqual(Object.fromEntries(r.screens.map((s) => [s.screen, s.status])), { scr_a_request: 'affected', scr_a_review: 'affected', scr_a_approve: 'affected' });
});
