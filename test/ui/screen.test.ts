import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { ValidationError } from '../../src/engine/errors.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { ScreenRenderer } from '../../src/ui/renderer.js';
import { applySubmission, layoutFor, project, validateScreen } from '../../src/ui/screen.js';
import type { ScreenDefinition } from '../../src/ui/types.js';
import { designScreen, requestScreen, sampleRequest } from './fixtures.js';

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
    reg.register({ key: 'ext.boq_calculator', version: '1.0.0', name: { th: 'คำนวณ BOQ', en: 'BOQ' }, binds: ['number'], configSchema: { type: 'object' }, devices: ['desktop'] });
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
      'b_design.notes': 'edit',
    });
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

  test('renderer draws read-only values, inputs for editable fields, and no hidden data', () => {
    const html = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(designScreen, 'team_b', data), registry }));
    assert.match(html, /<div class="ro" id="f-a_request.customer.name" data-path="a_request.customer.name">บริษัท ตัวอย่าง จำกัด<\/div>/);
    assert.match(html, /<input id="f-b_design.route_length_m" type="number" required="" step="any" name="b_design.route_length_m"\/>/);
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
