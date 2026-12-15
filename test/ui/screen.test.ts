import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ValidationError } from '../../src/engine/errors.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { ScreenRenderer, checkForm } from '../../src/ui/renderer.js';
import { applySubmission, layoutFor, project, validateScreen } from '../../src/ui/screen.js';
import type { ScreenDefinition } from '../../src/ui/types.js';
import { boqManifest, designScreen, requestScreen, sampleRequest } from './fixtures.js';

const registry = new ComponentRegistry();
const data = { a_request: sampleRequest };

describe('POC-2 screen definitions (design time)', () => {
  test('the Scenario C screens are valid', () => {
    validateScreen(requestScreen, registry);
    validateScreen(designScreen, registry);
  });

  test('invalid screens are rejected with every problem listed', () => {
    const bad: ScreenDefinition = {
      ...designScreen,
      fields: [
        { ...designScreen.fields[0]!, component: 'core.unknown' },
        { ...designScreen.fields[3]!, component: 'core.checkbox' }, // number bound to a checkbox
        { ...designScreen.fields[1]!, access: { team_b: 'edit' } }, // B editing A's data
        { ...designScreen.fields[5]!, layout: { desktop: { span: 13 } } },
        { ...designScreen.fields[4]!, config: { options: 'FO-12' } },
        { ...designScreen.fields[6]!, path: 'b_design.does_not_exist' },
      ],
    };
    assert.throws(() => validateScreen(bad, registry), (err: Error) => {
      assert.ok(err instanceof ValidationError);
      for (const needle of ['unknown component', 'cannot bind to number', 'only fields under "b_design."', 'span must be 1-12', 'config invalid', 'not in dataSchema']) {
        assert.ok(err.message.includes(needle), `expected "${needle}" in:\n${err.message}`);
      }
      return true;
    });
  });

  test('a screen using a component that is not registered yet becomes valid once it is (Scenario E)', () => {
    const reg = new ComponentRegistry();
    const screen: ScreenDefinition = {
      ...designScreen,
      key: 'scr_boq',
      fields: [{ path: 'b_design.route_length_m', component: 'ext.boq_calculator', label: { th: 'BOQ' }, access: { team_b: 'edit' }, layout: { desktop: { span: 12 } } }],
    };
    assert.throws(() => validateScreen(screen, reg), /unknown component/);
    reg.register(boqManifest);
    validateScreen(screen, reg);
    validateScreen(designScreen, reg); // existing screens are unaffected
  });
});

describe('POC-2 server-side projection and permissions', () => {
  test('team B sees A data read-only and its own fields editable; conditional field starts hidden', () => {
    const p = project(designScreen, 'team_b', data);
    const modes = Object.fromEntries(p.fields.map((f) => [f.path, f.mode]));
    assert.deepEqual(modes, {
      'a_request.customer.name': 'read',
      'a_request.customer.phone': 'read',
      'a_request.location': 'read',
      'b_design.route_length_m': 'edit',
      'b_design.cable_type': 'edit',
      'b_design.needs_permit': 'edit',
      'b_design.permit_no': 'edit',
      'b_design.notes': 'edit',
    });
    assert.deepEqual(p.fields.filter((f) => f.hidden).map((f) => f.path), ['b_design.permit_no']);
    assert.deepEqual(p.actions.map((a) => a.id), ['submit']);
  });

  test('hidden fields and their values never leave the server', () => {
    const p = project(designScreen, 'team_c', data);
    assert.ok(!p.fields.some((f) => f.path === 'a_request.customer.phone'));
    assert.ok(!JSON.stringify(p).includes(sampleRequest.customer.phone));
    assert.ok(p.fields.every((f) => f.mode === 'read'));
    assert.deepEqual(p.actions, []);
    const stranger = project(designScreen, 'team_x', data);
    assert.deepEqual(stranger.fields, []);
  });

  test('a field hidden by a condition on fields already on screen is sent without its value, to show live', () => {
    const stored = { ...data, b_design: { needs_permit: false, permit_no: 'P-OLD' } };
    const permit = project(designScreen, 'team_b', stored).fields.find((f) => f.path === 'b_design.permit_no');
    assert.ok(permit);
    assert.equal(permit.hidden, true);
    assert.equal(permit.value, undefined);
    assert.deepEqual(permit.visibleWhen, { '==': [{ var: 'b_design.needs_permit' }, true] });
    assert.ok(!JSON.stringify(project(designScreen, 'team_b', stored)).includes('P-OLD'));
  });

  test('a condition that reads data the role cannot see stays on the server', () => {
    const screen: ScreenDefinition = {
      ...designScreen,
      fields: designScreen.fields.map((f) => f.path === 'b_design.notes'
        ? { ...f, visibleWhen: { '==': [{ var: 'a_request.customer.phone' }, '021234567'] } }
        : f),
    };
    const b = project(screen, 'team_b', data).fields.find((f) => f.path === 'b_design.notes');
    assert.ok(b?.visibleWhen && !b.hidden, 'team B sees the phone, so the condition can run in its browser');
    const c = project(screen, 'team_c', data);
    const notes = c.fields.find((f) => f.path === 'b_design.notes');
    assert.ok(notes, 'the server still decides for team C');
    assert.equal(notes.visibleWhen, undefined, 'team C does not see the phone, so the condition is not sent');
    assert.ok(!JSON.stringify(c).includes('021234567'));
    const other = project(screen, 'team_c', { a_request: { ...sampleRequest, customer: { ...sampleRequest.customer, phone: '029999999' } } });
    assert.equal(other.fields.find((f) => f.path === 'b_design.notes'), undefined);
  });

  test('the browser check skips a field while its live condition does not hold', () => {
    const p = project(designScreen, 'team_b', data);
    const base = { b_design: { route_length_m: 10, cable_type: 'FO-12' } };
    assert.deepEqual(checkForm(p, { b_design: { ...base.b_design, needs_permit: false } }), []);
    assert.deepEqual(checkForm(p, { b_design: { ...base.b_design, needs_permit: true } }).map((e) => e.path), ['b_design.permit_no']);
  });

  test('conditional visibility follows the data', () => {
    const shown = project(designScreen, 'team_b', { ...data, b_design: { needs_permit: true } });
    const permit = shown.fields.find((f) => f.path === 'b_design.permit_no');
    assert.ok(permit);
    assert.equal(permit.required, true);
  });
});

describe('POC-2 submission validation', () => {
  const good = { b_design: { route_length_m: 420, cable_type: 'FO-24', needs_permit: false } };

  test('a valid submission returns only the node output', () => {
    const r = applySubmission(designScreen, 'team_b', data, good);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.output, good.b_design);
    assert.deepEqual(r.data.a_request, sampleRequest);
  });

  test('writing another team\'s data or unknown fields is rejected', () => {
    const r = applySubmission(designScreen, 'team_b', data, {
      ...good,
      a_request: { customer: { name: 'tampered' } },
      b_design: { ...good.b_design, approved: true },
    });
    assert.equal(r.ok, false);
    assert.deepEqual(r.errors.map((e) => [e.path, e.code]).sort(), [
      ['a_request.customer.name', 'forbidden'],
      ['b_design.approved', 'unknown_field'],
    ]);
  });

  test('read-only roles cannot submit their read-only fields', () => {
    const r = applySubmission(designScreen, 'team_c', data, good);
    assert.ok(r.errors.every((e) => e.code === 'forbidden'));
    assert.equal(r.errors.length, 3);
  });

  test('required and conditional required fields, and schema rules, are enforced', () => {
    const missing = applySubmission(designScreen, 'team_b', data, { b_design: { needs_permit: true } });
    assert.deepEqual(missing.errors.map((e) => e.path).sort(), ['b_design.cable_type', 'b_design.permit_no', 'b_design.route_length_m']);
    const invalid = applySubmission(designScreen, 'team_b', data, { b_design: { route_length_m: -5, cable_type: 'COPPER' } });
    assert.deepEqual(invalid.errors.filter((e) => e.code === 'invalid').map((e) => e.path).sort(), ['b_design.cable_type', 'b_design.route_length_m']);
  });

  test('a field hidden by its condition cannot be written', () => {
    const r = applySubmission(designScreen, 'team_b', data, { b_design: { ...good.b_design, permit_no: 'P-1' } });
    assert.deepEqual(r.errors.map((e) => [e.path, e.code]), [['b_design.permit_no', 'forbidden']]);
  });
});

describe('POC-2 responsive layout and renderer', () => {
  test('grid placement per device', () => {
    const fields = designScreen.fields.filter((f) => f.path.startsWith('b_design') && f.path !== 'b_design.permit_no');
    assert.deepEqual(layoutFor(fields, 'desktop'), [
      { col: 1, span: 4 }, { col: 5, span: 4 }, { col: 9, span: 4 }, { col: 1, span: 12 },
    ]);
    assert.deepEqual(layoutFor(fields, 'tablet'), [
      { col: 1, span: 6 }, { col: 7, span: 6 }, { col: 1, span: 12 }, { col: 1, span: 12 },
    ]);
    assert.ok(layoutFor(fields, 'mobile').every((c) => c.col === 1 && c.span === 12));
  });

  test('a field marked "new row" starts at column 1 even when the row has room', () => {
    const base = designScreen.fields.filter((f) => f.path.startsWith('b_design') && f.path !== 'b_design.permit_no').slice(0, 3);
    const fields = base.map((f, i) => ({ ...f, layout: { desktop: { span: 4, ...(i === 1 ? { newRow: true } : {}) } } }));
    assert.deepEqual(layoutFor(fields, 'desktop'), [{ col: 1, span: 4 }, { col: 1, span: 4 }, { col: 5, span: 4 }]);
    validateScreen({ ...designScreen, fields: designScreen.fields.map((f) => (f.path === fields[1]!.path ? fields[1]! : f)) }, registry);
  });

  test('renderer draws read-only values, inputs for editable fields, and no hidden data', () => {
    const html = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(designScreen, 'team_b', data), registry }));
    assert.match(html, /<div class="ro" id="f-a_request.customer.name" data-path="a_request.customer.name">บริษัท ตัวอย่าง จำกัด<\/div>/);
    assert.match(html, /<input id="f-b_design.route_length_m" type="number" required="" min="0" step="any" name="b_design.route_length_m"\/>/);
    assert.match(html, /<select id="f-b_design.cable_type"/);
    assert.match(html, /--d-span:4;--t-col:1;--t-span:6;--m-col:1;--m-span:12/);
    const forC = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(designScreen, 'team_c', data), registry }));
    assert.ok(!forC.includes(sampleRequest.customer.phone));
    assert.ok(!forC.includes('<input'));
  });

  test('a component that does not support phones shows a notice there when editable', () => {
    const html = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(requestScreen, 'team_a', {}), registry }));
    assert.match(html, /ใช้งานได้บนแท็บเล็ตหรือคอมพิวเตอร์เท่านั้น/);
  });
});

describe('a map drawn at one step is shown read-only at the next', () => {
  const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[100.5, 13.7], [100.51, 13.7], [100.51, 13.71], [100.5, 13.7]]] }, properties: null }] };
  const next: ScreenDefinition = {
    key: 'scr_a', version: 1, nodeId: 'task_2',
    dataSchema: { type: 'object', properties: { task_1: { type: 'object', properties: { field_11: { type: 'object' } } } } },
    fields: [{ path: 'task_1.field_11', component: 'eng.map_draw', label: { th: 'แผนที่' }, access: { team_a: 'read' }, layout: { desktop: { span: 12 } } }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }],
  };
  test('the value of the earlier step reaches the projection and the page', () => {
    const p = project(next, 'team_a', { task_1: { field_11: fc } });
    assert.equal(p.fields[0]!.mode, 'read');
    assert.deepEqual(p.fields[0]!.value, fc);
    assert.match(renderToStaticMarkup(createElement(ScreenRenderer, { projection: p, registry })), /รูปปิด 1|พื้นที่/);
  });
  test('a path without the step name finds nothing (the bug this guards against)', () => {
    const wrong = { ...next, fields: [{ ...next.fields[0]!, path: '.field_11' }] };
    assert.equal(project(wrong, 'team_a', { task_1: { field_11: fc } }).fields[0]!.value, undefined);
  });
});
