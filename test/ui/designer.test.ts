import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromTemplate, moveField, newField, offeredFields, ownFieldsOf, rebuildSchema, renameField, schemaForComponent, type ScreenBody } from '../../src/ui/designer.js';
import { validateScreen, schemaAt } from '../../src/ui/screen.js';
import { ComponentRegistry, coreComponents } from '../../src/ui/registry.js';

const registry = new ComponentRegistry();
const empty = (): ScreenBody => ({ nodeId: 'a_req', dataSchema: { type: 'object', properties: {} }, fields: [], actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }] });
const withSchema = (b: ScreenBody, ext: Record<string, Record<string, unknown>> = {}) => ({ ...b, dataSchema: rebuildSchema(b, ext) });

test('every core component gets a schema it can bind to, and the screen validates', () => {
  let b = empty();
  for (const c of coreComponents) b = { ...b, fields: [...b.fields, newField(b, c.key, c.name.th, ['team_a'])] };
  b = withSchema(b);
  assert.equal(b.fields.length, coreComponents.length);
  assert.doesNotThrow(() => validateScreen({ ...b, key: 's', version: 1 }, registry));
});

test('new fields get free paths and edit access for the given roles', () => {
  let b = empty();
  const f1 = newField(b, 'core.text', 'ชื่อ', ['team_a']);
  b = { ...b, fields: [f1] };
  const f2 = newField(b, 'core.text', 'ที่อยู่', ['team_a']);
  assert.equal(f1.path, 'a_req.field_1');
  assert.equal(f2.path, 'a_req.field_2');
  assert.deepEqual(f1.access, { team_a: 'edit' });
});

test('select options become an enum; constraints come from the config, other keywords survive while the type stays', () => {
  let b = empty();
  const f = { ...newField(b, 'core.select', 'ประเภท', ['team_a']), config: { options: [{ value: 'x', label: 'X' }, { value: 'y', label: 'Y' }] } };
  b = withSchema({ ...b, fields: [f] });
  assert.deepEqual(schemaAt(b.dataSchema, f.path)?.enum, ['x', 'y']);
  const t = newField(b, 'core.text', 'หมายเหตุ', ['team_a']);
  b = withSchema({ ...b, fields: [...b.fields, t] });
  (schemaAt(b.dataSchema, t.path) as Record<string, unknown>).description = 'คำอธิบาย';
  (schemaAt(b.dataSchema, t.path) as Record<string, unknown>).maxLength = 50; // not in the config: dropped
  b = withSchema(b);
  assert.deepEqual(schemaAt(b.dataSchema, t.path), { type: 'string', description: 'คำอธิบาย' });
  b = withSchema({ ...b, fields: b.fields.map((x) => (x.path === t.path ? { ...x, config: { minLength: 2, maxLength: 50, pattern: '^[0-9]+$' } } : x)) });
  assert.deepEqual(schemaAt(b.dataSchema, t.path), { type: 'string', description: 'คำอธิบาย', minLength: 2, maxLength: 50, pattern: '^[0-9]+$' });
  b = withSchema({ ...b, fields: b.fields.map((x) => (x.path === t.path ? { ...x, component: 'core.number' } : x)) });
  assert.deepEqual(schemaAt(b.dataSchema, t.path), { type: 'number' });
});

test('fields from earlier steps keep their imported schema and stay read-only valid', () => {
  const ext = { 'prev.amount': { type: 'number', minimum: 0 } };
  let b = empty();
  b = withSchema({ ...b, fields: [{ path: 'prev.amount', component: 'core.number', label: { th: 'จำนวน' }, access: { team_a: 'read' }, layout: { desktop: { span: 6 } } }] }, ext);
  assert.deepEqual(schemaAt(b.dataSchema, 'prev.amount'), { type: 'number', minimum: 0 });
  assert.doesNotThrow(() => validateScreen({ ...b, key: 's', version: 1 }, registry));
  // Editable access to another step's data is rejected by validation.
  const bad = { ...b, fields: [{ ...b.fields[0]!, access: { team_a: 'edit' as const } }] };
  assert.throws(() => validateScreen({ ...bad, key: 's', version: 1 }, registry), /only fields under "a_req\."/);
  // A rebuild without the import map keeps what the schema already holds.
  assert.deepEqual(schemaAt(rebuildSchema(b), 'prev.amount'), { type: 'number', minimum: 0 });
});

test('rename checks name and uniqueness; move swaps order within bounds', () => {
  let b = empty();
  b = { ...b, fields: [newField(b, 'core.text', 'a', [])] };
  b = { ...b, fields: [...b.fields, newField(b, 'core.text', 'b', [])] };
  assert.equal(renameField(b, 'a_req.field_1', 'Bad Name'), null);
  assert.equal(renameField(b, 'a_req.field_1', 'field_2'), null);
  const r = renameField(b, 'a_req.field_1', 'customer_name')!;
  assert.equal(r.fields[0]!.path, 'a_req.customer_name');
  const m = moveField(r, 'a_req.field_2', -1);
  assert.deepEqual(m.fields.map((f) => f.path), ['a_req.field_2', 'a_req.customer_name']);
  assert.equal(moveField(m, 'a_req.field_2', -1), m);
  // Grouped names: nested objects in the data, but never a field inside another field.
  const g = renameField(m, 'a_req.customer_name', 'customer.name')!;
  assert.equal(g.fields[1]!.path, 'a_req.customer.name');
  assert.deepEqual(rebuildSchema(g).properties, { a_req: { type: 'object', properties: { field_2: { type: 'string' }, customer: { type: 'object', properties: { name: { type: 'string' } } } } } });
  assert.equal(renameField(g, 'a_req.field_2', 'customer'), null);
  assert.equal(renameField(g, 'a_req.field_2', 'customer.name.first'), null);
  assert.equal(renameField(g, 'a_req.field_2', 'a.b.c.d'), null);
  assert.equal(renameField(g, 'a_req.field_2', 'customer.phone')!.fields[0]!.path, 'a_req.customer.phone');
});

test('ownFieldsOf lists only the screen node\'s own fields with their schema', () => {
  let b = empty();
  b = withSchema({ ...b, fields: [newField(b, 'core.date', 'วันที่', ['team_a']), { path: 'x.y', component: 'core.text', label: { th: 'y' }, access: {}, layout: { desktop: { span: 6 } } }] });
  const own = ownFieldsOf('scr', b);
  assert.equal(own.length, 1);
  assert.deepEqual(own[0]!.schema, schemaForComponent('core.date'));
});

test('a screen template copies the source step\'s own fields to this step, with conditions and access moved', async () => {
  const { designScreen } = await import('./fixtures.js');
  const target: ScreenBody = { nodeId: 'x_design', dataSchema: { type: 'object', properties: {} }, fields: [], actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_x'] }] };
  const first = fromTemplate(target, designScreen, ['team_x']);
  assert.deepEqual(first.added, ['x_design.route_length_m', 'x_design.cable_type', 'x_design.needs_permit', 'x_design.permit_no', 'x_design.notes']);
  assert.deepEqual(first.skipped, []);
  const permit = first.body.fields.find((f) => f.path === 'x_design.permit_no')!;
  assert.deepEqual(permit.visibleWhen, { '==': [{ var: 'x_design.needs_permit' }, true] });
  assert.deepEqual(permit.access, { team_x: 'edit' });
  assert.ok(!first.body.fields.some((f) => f.path.startsWith('a_request.')), 'fields of earlier steps are not copied');
  const b = withSchema(first.body);
  assert.doesNotThrow(() => validateScreen({ ...b, key: 'scr_x', version: 1 }, registry));
  // As a section: applying it again adds nothing and names what was skipped.
  const again = fromTemplate(b, designScreen, ['team_x']);
  assert.deepEqual(again.added, []);
  assert.equal(again.skipped.length, 5);
});

test('data offered from an earlier step is the path under the step that uses the screen, not the template\'s empty step', () => {
  // A screen saved without a step ("") has paths like ".field_1"; used at task_1 its values live at task_1.field_1.
  const base: ScreenBody = { nodeId: '', dataSchema: { type: 'object', properties: {} }, fields: [], actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }] };
  const withField = { ...base, fields: [newField(base, 'eng.map_draw', 'แผนที่', ['team_a'])] };
  const body = { ...withField, dataSchema: rebuildSchema(withField) };
  assert.match(body.fields[0]!.path, /^\.field_/);
  const screens = [{ key: 'test', body }];
  const used = offeredFields(screens, [{ screens: { task_1: 'test', task_2: 'other' } }]);
  assert.deepEqual(used.map((f) => f.path), [`task_1${body.fields[0]!.path}`]);
  assert.deepEqual(offeredFields(screens, []), [], 'a template used by no step offers nothing unusable');
  const named = [{ key: 'scr', body: { ...body, nodeId: 'p_req', fields: [{ ...body.fields[0]!, path: 'p_req.field_1' }] } }];
  assert.deepEqual(offeredFields(named, []).map((f) => f.path), ['p_req.field_1']);
});
