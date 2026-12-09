import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScreenRenderer, checkForm, formatDate } from '../../src/ui/renderer.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { applySubmission, project, validateScreen } from '../../src/ui/screen.js';
import { rebuildSchema, type ScreenBody } from '../../src/ui/designer.js';
import type { ScreenDefinition } from '../../src/ui/types.js';

const registry = new ComponentRegistry();
const d = { desktop: { span: 6 } };
const body: ScreenBody = {
  nodeId: 'q',
  dataSchema: {},
  fields: [
    { path: 'q.due', component: 'core.date', label: { th: 'วันครบกำหนด', en: 'Due date' }, config: { calendar: 'buddhist' }, access: { team_a: 'edit', team_b: 'read' }, required: true, layout: d },
    { path: 'q.kind', component: 'core.radio', label: { th: 'ประเภท', en: 'Kind' }, config: { options: [{ value: 'new', label: 'ติดตั้งใหม่' }, { value: 'fix', label: 'ซ่อม' }] }, access: { team_a: 'edit', team_b: 'read' }, required: true, layout: d },
    { path: 'q.items', component: 'core.table', label: { th: 'รายการ' }, config: { columns: [{ key: 'name', label: 'ชื่อ', type: 'text' }, { key: 'price', label: 'ราคา', type: 'number' }], minRows: 1, maxRows: 10 }, access: { team_a: 'edit', team_b: 'read' }, layout: { desktop: { span: 12 } } },
    { path: 'q.vat', component: 'core.number', label: { th: 'VAT (%)' }, access: { team_a: 'edit', team_b: 'read' }, layout: d },
    { path: 'q.total', component: 'core.computed', label: { th: 'รวมสุทธิ', en: 'Total' },
      config: { expression: { '*': [{ reduce: [{ var: 'q.items' }, { '+': [{ var: 'accumulator' }, { var: 'current.price' }] }, 0] }, { '+': [1, { '/': [{ var: 'q.vat' }, 100] }] }] }, decimals: 2, unit: 'บาท' },
      access: { team_a: 'read', team_b: 'read' }, layout: d },
  ],
  actions: [{ id: 'submit', label: { th: 'ส่ง', en: 'Submit' }, roles: ['team_a'] }],
};
const screen: ScreenDefinition = { ...body, dataSchema: rebuildSchema(body), key: 'scr_q', version: 1 };

test('new components validate in a screen and their schema comes from their configuration', () => {
  assert.doesNotThrow(() => validateScreen(screen, registry));
  const items = (screen.dataSchema as any).properties.q.properties.items;
  assert.deepEqual([items.minItems, items.maxItems, items.items.properties.price], [1, 10, { type: 'number' }]);
  assert.deepEqual((screen.dataSchema as any).properties.q.properties.kind.enum, ['new', 'fix']);
});

test('computed fields are calculated by the server and cannot be submitted', () => {
  const submitted = { q: { due: '2026-12-31', kind: 'new', vat: 7, items: [{ name: 'สาย', price: 1000 }, { name: 'ตู้', price: 500 }] } };
  const ok = applySubmission(screen, 'team_a', {}, submitted);
  assert.ok(ok.ok, JSON.stringify(ok.errors));
  assert.equal((ok.output as any).total, 1605);
  const forged = applySubmission(screen, 'team_a', {}, { q: { ...submitted.q, total: 1 } });
  assert.deepEqual(forged.errors.map((e) => [e.path, e.code]), [['q.total', 'forbidden']]);
  const bad = applySubmission(screen, 'team_a', {}, { q: { ...submitted.q, kind: 'other', items: [] } });
  assert.deepEqual(bad.errors.map((e) => e.path).sort(), ['q.items', 'q.kind']);
  // The projection shows the computed value to readers.
  assert.equal(project(screen, 'team_b', ok.data).fields.find((f) => f.path === 'q.total')!.value, 1605);
});

test('renderer: Buddhist-era dates, radio options, table rows, computed value, locale', () => {
  assert.equal(formatDate('2026-12-31'), '31 ธันวาคม 2569');
  assert.equal(formatDate('2026-12-31', 'gregorian'), '31 ธันวาคม 2026');
  assert.equal(formatDate('nope'), '—');
  const data = { q: { due: '2026-12-31', kind: 'fix', vat: 7, items: [{ name: 'สาย', price: 1000 }] } };
  const read = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(screen, 'team_b', data), registry }));
  assert.match(read, /31 ธันวาคม 2569/);
  assert.match(read, />ซ่อม</);
  assert.match(read, /<td>สาย<\/td><td>1000<\/td>/);
  assert.match(read, /1,070 บาท/);
  const edit = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(screen, 'team_a', {}), registry, locale: 'en' }));
  assert.match(edit, /type="radio"[^>]*name="q.kind" value="new"/);
  assert.match(edit, /Due date/);
  assert.match(edit, /\+ Add row/);
  assert.match(edit, />Submit</);
  const errors = checkForm(project(screen, 'team_a', {}), {});
  assert.deepEqual(errors.map((e) => e.path), ['q.due', 'q.kind', 'q.items']);
  const shown = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(screen, 'team_a', {}), registry, errors }));
  assert.match(shown, /wf-invalid/);
  assert.match(shown, /role="alert">ต้องกรอก</);
});
