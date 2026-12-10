import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DataType } from '../../src/data/checks.js';
import { assignable, run, sourcesOf, typeOf } from '../../src/data/expression.js';
import { MappingError, applyMapping, buildInput, mappingProblems } from '../../src/data/mapping.js';
import { withDictionaryTypes, workflowDataProblems, workflowSources } from '../../src/data/workflow-data.js';
import { validateGraph } from '../../src/runtime/definition.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';

test('conversion functions: numbers, dates (incl. Buddhist Era), text', () => {
  assert.equal(run({ to_number: ['1,250.50'] }, {}), 1250.5);
  assert.equal(run({ to_number: ['abc'] }, {}), null);
  assert.equal(run({ to_integer: ['12.9'] }, {}), 12);
  assert.equal(run({ to_date: ['9/12/2569'] }, {}), '2026-12-09');
  assert.equal(run({ to_date: ['31/02/2026'] }, {}), null, 'no 31 February');
  assert.equal(run({ to_date: ['2026-12-09'] }, {}), '2026-12-09');
  assert.equal(run({ to_boolean: ['ใช่'] }, {}), true);
  assert.equal(run({ upper: [{ trim: ['  fiber '] }] }, {}), 'FIBER');
  assert.equal(run({ round: [2.345, 2] }, {}), 2.35);
  assert.equal(run({ coalesce: [{ var: 'a' }, '', { var: 'b' }] }, { b: 'x' }), 'x');
  assert.equal(run({ date_diff_days: ['2026-12-01', '2026-12-09'] }, {}), 8);
  assert.equal(run({ '/': [1, 0] }, {}), null, 'infinity is no value');
});

test('typeOf: operators, sources and arithmetic types are checked at design time', () => {
  const src = new Map<string, DataType>([['a.qty', 'integer'], ['a.price', 'number'], ['a.name', 'string'], ['a.items', 'array'], ['s', 'object']]);
  assert.deepEqual(typeOf({ '*': [{ var: 'a.qty' }, { var: 'a.price' }] }, src), { type: 'number', problems: [] });
  assert.deepEqual(typeOf({ '+': [{ var: 'a.qty' }, 1] }, src), { type: 'integer', problems: [] });
  assert.match(typeOf({ '+': [{ var: 'a.name' }, 1] }, src).problems[0]!, /needs numbers.*to_number/);
  assert.deepEqual(typeOf({ '+': [{ to_number: [{ var: 'a.name' }] }, 1] }, src).problems, []);
  assert.match(typeOf({ var: 'a.nope' }, src).problems[0]!, /not produced by any earlier step/);
  assert.deepEqual(typeOf({ var: ['a.nope', 0] }, src).problems, [], 'a default makes a missing path fine');
  assert.deepEqual(typeOf({ var: 's.anything.below' }, src), { type: 'unknown', problems: [] }, 'inside a whole object nothing can be checked');
  assert.match(typeOf({ log: [1] }, src).problems[0]!, /unknown operator "log"/);
  assert.equal(typeOf({ if: [{ var: 'a.qty' }, 'x', 'y'] }, src).type, 'string');
  assert.deepEqual(typeOf({ reduce: [{ var: 'a.items' }, { '+': [{ var: 'accumulator' }, { var: 'current.qty' }] }, 0] }, src).problems, []);
  assert.deepEqual(typeOf({ var: 'x.y' }, null).problems, [], 'without sources paths are not checked');
  assert.ok(assignable('integer', 'number') && assignable('date', 'string') && !assignable('string', 'number'));
  assert.deepEqual(sourcesOf({ cat: [{ var: 'a.name' }, ' ', { map: [{ var: 'a.items' }, { var: 'name' }] }] }).sort(), ['a.items', 'a.name']);
});

test('applyMapping: types, required values and conflict rules (FR-DM-09)', () => {
  const data = { a: { phone: ' 081-234-5678 ', amount: '1,200' }, customer: { phone: '0800000000' } };
  const { data: out, writes } = applyMapping([
    { target: 'request.amount', expr: { to_number: [{ var: 'a.amount' }] }, type: 'number' },
    { target: 'request.amount_vat', expr: { round: [{ '*': [{ var: 'request.amount' }, 1.07] }, 2] } },
    { target: 'customer.phone', expr: { trim: [{ var: 'a.phone' }] }, onConflict: 'keep' },
    { target: 'request.note', expr: { var: 'a.missing' } },
  ], data);
  assert.deepEqual(out.request, { amount: 1200, amount_vat: 1284 });
  assert.equal((out.customer as any).phone, '0800000000', 'keep leaves the earlier value');
  assert.deepEqual(writes.map((w) => [w.path, w.old, w.sources]), [['request.amount', null, ['a.amount']], ['request.amount_vat', null, ['request.amount']]]);
  assert.throws(() => applyMapping([{ target: 'customer.phone', expr: { var: 'a.phone' }, onConflict: 'fail' }], data), MappingError);
  assert.throws(() => applyMapping([{ target: 'x.n', expr: { var: 'a.phone' }, type: 'number' }], data), /is not number/);
  assert.throws(() => applyMapping([{ target: 'x.n', expr: { var: 'a.none' }, required: true }], data), /value is missing/);
  assert.throws(() => applyMapping([{ target: 'x.d', expr: { var: 'a.phone' } }], data, new Map([['x.d', 'date']])), /is not date/, 'the dictionary type applies');
  assert.equal(applyMapping([{ target: 'customer.phone', expr: '0800000000' }], data).writes.length, 0, 'same value, no write');
  assert.deepEqual(buildInput([{ target: 'phone', expr: { var: 'customer.phone' } }, { target: 'site.code', expr: 'BKK-01' }], data), { phone: '0800000000', site: { code: 'BKK-01' } });
});

const graph = (mapping: unknown, extra: Partial<WorkflowGraph> = {}): WorkflowGraph => ({
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'req', type: 'task', mapping: mapping as never },
    { id: 'svc', type: 'service', handler: 'dev.echo', input: [{ target: 'phone', expr: { var: 'customer.phone' } }] },
    { id: 'end', type: 'end' },
  ],
  edges: [{ id: 'e1', from: 'start', to: 'req' }, { id: 'e2', from: 'req', to: 'svc' }, { id: 'e3', from: 'svc', to: 'end' }],
  ...extra,
});
const screens = new Map([['req', {
  nodeId: 'req',
  fields: [{ path: 'req.phone', component: 'core.text', label: { th: 'โทร' } }, { path: 'req.distance', component: 'core.number', label: { th: 'ระยะ' } }],
  dataSchema: { type: 'object', properties: { req: { type: 'object', properties: { phone: { type: 'string' }, distance: { type: 'number' } } } } },
}]]) as never;
const dictionary = new Map<string, DataType>([['customer.phone', 'string'], ['design.route_length_m', 'number']]);

test('validateGraph: mapping structure; workflowDataProblems: sources, types, targets, projection', () => {
  assert.throws(() => validateGraph(graph([{ target: 'req.x', expr: 1 }])), /holds a step's own output/);
  assert.throws(() => validateGraph(graph([{ target: 'Bad', expr: 1 }])), /dotted path/);
  assert.throws(() => validateGraph(graph([{ target: 'a.b', expr: { eval: ['x'] } }])), /unknown operator "eval"/);
  assert.throws(() => validateGraph(graph([], { projection: ['not a path'] })), /not a data path/);
  const ok = graph([
    { target: 'customer.phone', expr: { var: 'req.phone' } },
    { target: 'design.route_length_m', expr: { var: 'req.distance' } },
  ], { projection: ['customer.phone', 'design.route_length_m'] });
  validateGraph(ok);
  assert.deepEqual(workflowDataProblems(ok, screens, dictionary), []);
  assert.deepEqual(workflowSources(ok, screens, dictionary).map((s) => `${s.path}:${s.type}:${s.via}`), [
    'input:object:start', 'req.phone:string:screen', 'req.distance:number:screen', 'svc:object:output',
    'customer.phone:string:mapping', 'design.route_length_m:number:mapping',
  ]);
  const bad = graph([
    { target: 'design.route_length_m', expr: { var: 'req.phone' } },
    { target: 'x.y', expr: { var: 'req.nothing' } },
  ], { projection: ['nowhere.at_all'] });
  assert.deepEqual(workflowDataProblems(bad, screens, dictionary), [
    'node "req" mapping rule 1 (design.route_length_m): expression gives string, but the target is number',
    'node "req" mapping rule 2 (x.y): "req.nothing" is not produced by any earlier step',
    'node "svc" input rule 1 (phone): "customer.phone" is not produced by any earlier step',
    'projection "nowhere.at_all": no step produces this path',
  ]);
  const typed = withDictionaryTypes(ok, dictionary).nodes.find((n) => n.id === 'req') as any;
  assert.deepEqual(typed.mapping.map((r: any) => r.type), ['string', 'number']);
});
