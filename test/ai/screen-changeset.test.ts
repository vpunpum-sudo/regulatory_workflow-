import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChangeSet } from '../../src/ai/changeset.js';
import { applyScreenChangeSet, checkScreenChangeSet, describeScreenDiff, screenChangeSetSchema } from '../../src/ai/screen-changeset.js';
import { goldenDesignScreen, goldenWorkflow } from '../../src/ai/golden/bases.js';
import { modelSchema } from '../../src/ai/changeset.js';

const cs = (ops: unknown[]): never => ({ summary: "s", ops, assumptions: [], questions: [] }) as never;
const raw = (ops: unknown[]) => ({ summary: "s", ops, assumptions: [], questions: [] });

test('screen Change Set: add, update, access and remove; the base is never modified', () => {
  const before = structuredClone(goldenDesignScreen);
  const after = applyScreenChangeSet(goldenDesignScreen, cs([
    { op: 'add_field', after: 'b_design.route_length_m', field: { path: 'b_design.pole_count', component: 'core.number', label_th: 'จำนวนเสา', schema: '{"type":"integer","minimum":0}', access: [{ role: 'team_b', mode: 'edit' }], span: 4 } },
    { op: 'update_field', path: 'b_design.notes', set: { required: true, span: 6, label_en: 'Notes' } },
    { op: 'set_access', path: 'a_request.customer.phone', role: 'team_b', mode: 'hidden' },
    { op: 'remove_field', path: 'b_design.needs_permit' },
  ]));
  assert.deepEqual(goldenDesignScreen, before);
  assert.deepEqual(after.fields.map((f) => f.path).slice(2, 4), ['b_design.route_length_m', 'b_design.pole_count']);
  const notes = after.fields.find((f) => f.path === 'b_design.notes')!;
  assert.deepEqual([notes.required, notes.layout.desktop.span, notes.label], [true, 6, { th: 'หมายเหตุ', en: 'Notes' }]);
  assert.equal(after.fields.find((f) => f.path === 'a_request.customer.phone')!.access.team_b, 'hidden');
  assert.deepEqual((after.dataSchema as any).properties.b_design.properties.pole_count, { type: 'integer', minimum: 0 });
  assert.deepEqual(describeScreenDiff(goldenDesignScreen, after), [
    '+ เพิ่มช่อง b_design.pole_count (core.number)',
    '- ลบช่อง b_design.needs_permit',
    '~ แก้ไขช่อง a_request.customer.phone: access',
    '~ แก้ไขช่อง b_design.notes: label, layout, required',
    '~ แก้ไข dataSchema',
  ]);
});

test('screen Change Set: malformed or inapplicable answers are rejected', () => {
  assert.match(checkScreenChangeSet({ ...raw([]), publish: true }).join(), /additional properties/);
  assert.ok(checkScreenChangeSet(cs([{ op: 'add_field', field: { path: 'B.Bad', component: 'core.text', label_th: 'x', access: [], span: 13 } }])).length >= 2);
  assert.throws(() => applyScreenChangeSet(goldenDesignScreen, cs([{ op: 'remove_field', path: 'b_design.ghost' }])), /field "b_design.ghost" does not exist/);
  assert.throws(() => applyScreenChangeSet(goldenDesignScreen, cs([{ op: 'update_field', path: 'b_design.notes', set: { config: '{bad' } }])), /config is not valid JSON/);
  assert.throws(() => applyScreenChangeSet(goldenDesignScreen, cs([{ op: 'add_field', field: { path: 'b_design.notes', component: 'core.text', label_th: 'x', access: [], span: 4 } }])), /already exists/);
  // The schema sent to the model drops numeric bounds; Ajv still enforces them.
  assert.ok(!JSON.stringify(modelSchema(screenChangeSetSchema)).includes('maximum'));
});

test('workflow Change Set: mapping rules can be added and removed on steps only', () => {
  const g = applyChangeSet(goldenWorkflow.graph, cs([
    { op: 'add_mapping', node: 'a_request', rule: { target: 'customer.phone', expr: '{"var":"a_request.customer.phone"}', type: 'string', onConflict: 'keep' } },
  ]));
  const a = g.nodes.find((n) => n.id === 'a_request') as any;
  assert.deepEqual(a.mapping, [{ target: 'customer.phone', expr: { var: 'a_request.customer.phone' }, type: 'string', onConflict: 'keep' }]);
  const back = applyChangeSet(g, cs([{ op: 'remove_mapping', node: 'a_request', target: 'customer.phone' }]));
  assert.equal((back.nodes.find((n) => n.id === 'a_request') as any).mapping, undefined);
  assert.throws(() => applyChangeSet(goldenWorkflow.graph, cs([{ op: 'add_mapping', node: 'start', rule: { target: 'x.y', expr: '1' } }])), /only task, service and wait steps/);
  assert.throws(() => applyChangeSet(goldenWorkflow.graph, cs([{ op: 'remove_mapping', node: 'a_request', target: 'x.y' }])), /has no mapping to "x.y"/);
  assert.throws(() => applyChangeSet(goldenWorkflow.graph, cs([{ op: 'add_mapping', node: 'a_request', rule: { target: 'x.y', expr: '{oops' } }])), /expr is not valid JSON/);
});
