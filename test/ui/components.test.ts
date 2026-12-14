import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScreenRenderer, checkForm, formatDate, chartBars, formatDateTime, fromThaiLocal, rowMatches, toThaiLocal } from '../../src/ui/renderer.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { applySubmission, project, validateScreen } from '../../src/ui/screen.js';
import { withReferenceOptions } from '../../src/data/checks.js';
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

test('date and time: stored with the Thai offset, shown in Thai time, checked by the server', () => {
  assert.equal(fromThaiLocal('2026-12-31T09:30'), '2026-12-31T09:30:00+07:00');
  assert.equal(fromThaiLocal(''), '');
  assert.equal(toThaiLocal('2026-12-31T02:30:00Z'), '2026-12-31T09:30');
  assert.equal(toThaiLocal(fromThaiLocal('2027-01-01T00:05')), '2027-01-01T00:05');
  assert.equal(formatDateTime('2026-12-31T09:30:00+07:00'), '31 ธันวาคม 2569 เวลา 09:30 น.');
  assert.equal(formatDateTime('2026-12-31T20:00:00Z', 'gregorian'), '1 มกราคม 2027 เวลา 03:00 น.');
  assert.equal(formatDateTime('2026-12-31'), '—');

  const b: ScreenBody = {
    nodeId: 'v', dataSchema: {},
    fields: [{ path: 'v.at', component: 'core.datetime', label: { th: 'วันเวลานัดสำรวจ', en: 'Survey appointment' }, config: { calendar: 'buddhist' }, access: { team_a: 'edit', team_b: 'read' }, required: true, layout: d }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }],
  };
  const s: ScreenDefinition = { ...b, dataSchema: rebuildSchema(b), key: 'scr_v', version: 1 };
  validateScreen(s, registry);
  assert.ok(applySubmission(s, 'team_a', {}, { v: { at: '2026-12-31T09:30:00+07:00' } }).ok);
  assert.deepEqual(applySubmission(s, 'team_a', {}, { v: { at: '2026-12-31' } }).errors.map((e) => e.code), ['invalid']);
  const read = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_b', { v: { at: '2026-12-31T09:30:00+07:00' } }), registry }));
  assert.match(read, /31 ธันวาคม 2569 เวลา 09:30 น\./);
  const edit = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_a', { v: { at: '2026-12-31T09:30:00+07:00' } }), registry }));
  assert.match(edit, /type="datetime-local"[^>]*value="2026-12-31T09:30"/);
  assert.match(edit, /type="hidden" name="v.at" value="2026-12-31T09:30:00\+07:00"/);
});

test('table search: every word must match some column; the value keeps every row', () => {
  const cols = [{ key: 'name' }, { key: 'price' }];
  assert.ok(rowMatches({ name: 'สาย FO 24 core', price: 1000 }, cols, 'fo 1000'));
  assert.ok(rowMatches({ name: 'ตู้' }, cols, '  '));
  assert.ok(!rowMatches({ name: 'ตู้', price: 500 }, cols, 'สาย'));
  const b: ScreenBody = { ...body, fields: body.fields.map((f) => f.path === 'q.items' ? { ...f, config: { ...f.config, searchable: true } } : f) };
  const s: ScreenDefinition = { ...b, dataSchema: rebuildSchema(b), key: 'scr_q', version: 2 };
  validateScreen(s, registry);
  const rows = [{ name: 'สาย', price: 1000 }, { name: 'ตู้', price: 500 }];
  const html = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_a', { q: { items: rows } }), registry }));
  assert.match(html, /type="search"[^>]*placeholder="ค้นหาในตาราง"/);
  assert.ok(html.includes(`name="q.items" value="${JSON.stringify(rows).replace(/"/g, '&quot;')}"`), 'the hidden value keeps every row');
  assert.doesNotMatch(renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(screen, 'team_a', {}), registry })), /type="search"/);
});

test('bar chart: shows a table that is on screen, grouped and summed, and is never written', () => {
  assert.deepEqual(chartBars([{ name: 'สาย', price: 1000 }, { name: 'ตู้', price: 500 }, { name: 'สาย', price: 200 }, { name: 'x', price: 'n/a' }], 'name', 'price'),
    [{ label: 'สาย', total: 1200 }, { label: 'ตู้', total: 500 }]);
  const chart = { path: 'q.items_chart', component: 'core.chart', label: { th: 'ราคาตามรายการ' }, config: { source: 'q.items', category: 'name', value: 'price', unit: 'บาท' }, access: { team_a: 'read', team_b: 'read', team_c: 'read' } as Record<string, 'read'>, layout: d };
  const b: ScreenBody = { ...body, fields: [...body.fields, chart] };
  const s: ScreenDefinition = { ...b, dataSchema: rebuildSchema(b), key: 'scr_q', version: 3 };
  validateScreen(s, registry);
  const data = { q: { items: [{ name: 'สาย', price: 1000 }, { name: 'ตู้', price: 500 }] } };
  const html = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_b', data), registry }));
  assert.match(html, /role="img" aria-label="ราคาตามรายการ: สาย 1,000 บาท, ตู้ 500 บาท"/);
  // team_c may see the chart field but not the table: the chart gets no rows.
  assert.equal(project(s, 'team_c', data).fields.find((f) => f.path === 'q.items_chart')?.value, undefined);
  assert.ok(!JSON.stringify(project(s, 'team_c', data)).includes('สาย'));
  const r = applySubmission(s, 'team_a', {}, { q: { items_chart: [] } });
  assert.deepEqual(r.errors.filter((e) => e.path === 'q.items_chart').map((e) => e.code), ['forbidden']);
});

test('formatted inputs: browser check and server agree (email, phone, URL, national ID, textarea)', () => {
  const b: ScreenBody = {
    nodeId: 'p', dataSchema: {},
    fields: ['textarea', 'email', 'phone', 'url', 'national_id'].map((k) => ({ path: `p.${k}`, component: `core.${k}`, label: { th: k }, ...(k === 'textarea' ? { config: { maxLength: 5 } } : {}), access: { team_a: 'edit' as const, team_b: 'read' as const }, layout: d })),
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }],
  };
  const s: ScreenDefinition = { ...b, dataSchema: rebuildSchema(b), key: 'scr_p', version: 1 };
  assert.doesNotThrow(() => validateScreen(s, registry));
  const good = { p: { textarea: 'a\nb', email: 'a@b.th', phone: '0812345678', url: 'https://x.go.th/a', national_id: '1101700230678' } };
  const bad = { p: { textarea: 'toolong', email: 'a@b', phone: '081-234', url: 'javascript:alert(1)', national_id: '1101700230679' } };
  assert.ok(applySubmission(s, 'team_a', {}, good).ok);
  const server = applySubmission(s, 'team_a', {}, bad).errors.map((e) => e.path).sort();
  assert.deepEqual(server, ['p.email', 'p.national_id', 'p.phone', 'p.textarea', 'p.url']);
  const proj = project(s, 'team_a', {});
  assert.deepEqual(checkForm(proj, good), []);
  assert.deepEqual(checkForm(proj, bad).map((e) => e.path).sort(), server);
  // Read mode groups the national ID; the edit mode uses the right input types.
  assert.match(renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_b', good), registry })), /1-1017-00230-67-8/);
  const edit = renderToStaticMarkup(createElement(ScreenRenderer, { projection: proj, registry, locale: 'en' }));
  for (const t of ['type="email"', 'type="tel"', 'type="url"', 'inputMode="numeric"', '<textarea']) assert.ok(edit.includes(t), t);
  assert.match(renderToStaticMarkup(createElement('div', null, checkForm(proj, bad, 'en')[0]!.message)), /./);
});

test('multi-select: schema, limits, reference options and rendering', () => {
  const b: ScreenBody = {
    nodeId: 'm', dataSchema: {},
    fields: [{ path: 'm.tags', component: 'core.multiselect', label: { th: 'แท็ก', en: 'Tags' }, config: { options: [{ value: 'a', label: 'เอ' }, { value: 'b', label: 'บี' }, { value: 'c', label: 'ซี' }], minSelected: 1, maxSelected: 2 }, access: { team_a: 'edit', team_b: 'read' }, layout: d }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }],
  };
  const s: ScreenDefinition = { ...b, dataSchema: rebuildSchema(b), key: 'scr_m', version: 1 };
  assert.doesNotThrow(() => validateScreen(s, registry));
  assert.ok(applySubmission(s, 'team_a', {}, { m: { tags: ['a', 'c'] } }).ok);
  for (const bad of [[], ['a', 'b', 'c'], ['z'], ['a', 'a']]) assert.ok(!applySubmission(s, 'team_a', {}, { m: { tags: bad } }).ok, JSON.stringify(bad));
  const proj = project(s, 'team_a', {});
  assert.deepEqual(checkForm(proj, { m: { tags: [] } }).length, 1);
  assert.deepEqual(checkForm(proj, { m: { tags: ['a', 'b', 'c'] } }, 'en').map((e) => e.message), ['Select at most 2']);
  assert.match(renderToStaticMarkup(createElement(ScreenRenderer, { projection: proj, registry })), /type="checkbox"[^>]*name="m.tags" value="b"/);
  assert.match(renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_b', { m: { tags: ['a', 'c'] } }), registry })), /เอ, ซี/);
  // Reference-backed: the server swaps in the current codes as the allowed items.
  const ref = { ...b, fields: [{ ...b.fields[0]!, config: { reference: 'tags' } }] };
  const rs = withReferenceOptions({ ...ref, dataSchema: rebuildSchema(ref), key: 'scr_r', version: 1 }, new Map([['tags', [{ value: 'x', label: 'X' }]]]));
  assert.ok(applySubmission(rs, 'team_a', {}, { m: { tags: ['x'] } }).ok);
  assert.ok(!applySubmission(rs, 'team_a', {}, { m: { tags: ['y'] } }).ok);
});

test('layout components: heading, divider, help and a collapsible section hold no data and group the fields after them', () => {
  const acc = { team_a: 'edit' as const, team_b: 'read' as const };
  const b: ScreenBody = {
    nodeId: 'l', dataSchema: {},
    fields: [
      { path: 'l.h', component: 'core.heading', label: { th: 'ข้อมูลทั่วไป', en: 'General' }, access: acc, layout: { desktop: { span: 12 } } },
      { path: 'l.name', component: 'core.text', label: { th: 'ชื่อ' }, access: acc, layout: d },
      { path: 'l.sec', component: 'core.section', label: { th: 'รายละเอียดเพิ่มเติม', en: 'More details' }, config: { collapsible: true, collapsed: true }, access: acc, layout: { desktop: { span: 12 } } },
      { path: 'l.hint', component: 'core.help', label: { th: 'กรอกเฉพาะถ้ามี' }, config: { tone: 'warning' }, access: acc, layout: { desktop: { span: 12 } } },
      { path: 'l.note', component: 'core.text', label: { th: 'หมายเหตุ' }, access: acc, layout: d },
      { path: 'l.hr', component: 'core.divider', label: { th: 'เส้น' }, access: acc, layout: { desktop: { span: 12 } } },
    ],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }],
  };
  const s: ScreenDefinition = { ...b, dataSchema: rebuildSchema(b), key: 'scr_l', version: 1 };
  assert.doesNotThrow(() => validateScreen(s, registry));
  // Only the real inputs are editable and stored; a submitted value for a layout field is refused.
  const proj = project(s, 'team_a', {});
  assert.deepEqual(proj.fields.filter((f) => f.mode === 'edit').map((f) => f.path), ['l.name', 'l.note']);
  assert.ok(applySubmission(s, 'team_a', {}, { l: { name: 'x', note: 'y' } }).ok);
  assert.ok(!applySubmission(s, 'team_a', {}, { l: { name: 'x', h: 'hack' } }).ok);
  const html = renderToStaticMarkup(createElement(ScreenRenderer, { projection: proj, registry, locale: 'en' }));
  assert.match(html, /<h3[^>]*>General<\/h3>/);
  assert.match(html, /<details><summary>.*More details.*<\/summary><div class="wf-screen wf-nested">.*name="l.note"/s);
  assert.doesNotMatch(html, /<details open/);
  assert.match(html, /wf-help-warning/);
  assert.match(html, /<hr class="wf-divider"/);
});

test('repeating group: typed columns (date, select, checkbox), required columns, cards display', () => {
  const b: ScreenBody = {
    nodeId: 'r', dataSchema: {},
    fields: [{ path: 'r.people', component: 'core.table', label: { th: 'ผู้เกี่ยวข้อง', en: 'People' }, access: { team_a: 'edit', team_b: 'read' }, layout: d,
      config: { display: 'cards', columns: [
        { key: 'name', label: 'ชื่อ', required: true },
        { key: 'role', label: 'บทบาท', type: 'select', options: [{ value: 'owner', label: 'เจ้าของ' }, { value: 'agent', label: 'ตัวแทน' }] },
        { key: 'born', label: 'วันเกิด', type: 'date' },
        { key: 'ok', label: 'ยืนยัน', type: 'checkbox' },
      ] } }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }],
  };
  const s: ScreenDefinition = { ...b, dataSchema: rebuildSchema(b), key: 'scr_r2', version: 1 };
  assert.doesNotThrow(() => validateScreen(s, registry));
  const row = { name: 'สมชาย', role: 'agent', born: '1990-05-01', ok: true };
  assert.ok(applySubmission(s, 'team_a', {}, { r: { people: [row] } }).ok);
  for (const bad of [{ ...row, role: 'x' }, { ...row, born: '01/05/1990' }, { ...row, ok: 'yes' }, { role: 'owner' }]) assert.ok(!applySubmission(s, 'team_a', {}, { r: { people: [bad] } }).ok, JSON.stringify(bad));
  assert.deepEqual(checkForm(project(s, 'team_a', {}), { r: { people: [{ role: 'owner' }] } }, 'en').map((e) => e.message), ['Fill in the required columns in every row']);
  const edit = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_a', { r: { people: [row] } }), registry }));
  assert.match(edit, /wf-cards/); assert.match(edit, /type="date"/); assert.match(edit, /<option value="agent" selected/);
  const read = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_b', { r: { people: [row] } }), registry }));
  assert.match(read, /ตัวแทน/); assert.match(read, /1 พฤษภาคม 2533/); assert.match(read, /✓/);
});

test('team picker, signature and image', () => {
  const acc = { team_a: 'edit' as const, team_b: 'read' as const };
  const b: ScreenBody = {
    nodeId: 'z', dataSchema: {},
    fields: [
      { path: 'z.team', component: 'core.team_picker', label: { th: 'ทีมรับ' }, access: acc, layout: d },
      { path: 'z.sig', component: 'core.signature', label: { th: 'ลายเซ็น' }, access: acc, layout: d },
      { path: 'z.pic', component: 'core.image', label: { th: 'แผนผัง' }, config: { url: 'https://example.go.th/a.png', alt: 'แผนผังสถานที่' }, access: acc, layout: { desktop: { span: 12 } } },
    ],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }],
  };
  const s: ScreenDefinition = { ...b, dataSchema: rebuildSchema(b), key: 'scr_z', version: 1 };
  assert.doesNotThrow(() => validateScreen(s, registry));
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  assert.ok(applySubmission(s, 'team_a', {}, { z: { team: 'licensing', sig: png } }).ok);
  for (const bad of [{ team: 'Bad Team' }, { sig: 'data:text/html;base64,AAAA' }, { sig: 'https://x.test/s.png' }]) assert.ok(!applySubmission(s, 'team_a', {}, { z: bad }).ok, JSON.stringify(bad));
  const edit = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_a', {}), registry, teams: [{ key: 'licensing', name: 'ทีมใบอนุญาต' }] }));
  assert.match(edit, /<option value="licensing">ทีมใบอนุญาต/); assert.match(edit, /<canvas/); assert.match(edit, /<img[^>]*src="https:\/\/example.go.th\/a.png"[^>]*alt="แผนผังสถานที่"/);
  const read = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(s, 'team_b', { z: { team: 'licensing', sig: png } }), registry, teams: [{ key: 'licensing', name: 'ทีมใบอนุญาต' }] }));
  assert.match(read, /ทีมใบอนุญาต/); assert.match(read, /<img[^>]*src="data:image\/png;base64,iVBORw0KGgo="/); assert.doesNotMatch(read, /<canvas|<select/);
  // A non-https image address is never rendered.
  const evil = { ...s, fields: s.fields.map((f) => (f.component === 'core.image' ? { ...f, config: { url: 'javascript:alert(1)' } } : f)) };
  assert.doesNotMatch(renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(evil, 'team_a', {}), registry })), /javascript:/);
});

test('a clear button is shown to the role, never submits, and is marked in the projection', () => {
  const b: ScreenBody = {
    nodeId: 'c', dataSchema: {},
    fields: [{ path: 'c.name', component: 'core.text', label: { th: 'ชื่อ' }, access: { team_a: 'edit' }, layout: d }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }, { id: 'clear', kind: 'clear', label: { th: 'ล้างข้อมูล', en: 'Clear' }, roles: ['team_a'] }],
  };
  const s: ScreenDefinition = { ...b, dataSchema: rebuildSchema(b), key: 'scr_c', version: 1 };
  const proj = project(s, 'team_a', {});
  assert.deepEqual(proj.actions.map((a) => [a.id, a.kind]), [['submit', undefined], ['clear', 'clear']]);
  const html = renderToStaticMarkup(createElement(ScreenRenderer, { projection: proj, registry, locale: 'en' }));
  assert.match(html, /<button type="submit" value="submit" name="action">ส่ง<\/button>/);
  assert.match(html, /<button type="button" class="wf-clear" data-action="clear">Clear<\/button>/);
  assert.equal(project(s, 'team_b', {}).actions.length, 0);
});
