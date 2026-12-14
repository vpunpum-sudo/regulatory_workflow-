import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { contractProblems, contractScreen } from '../../src/ui/contract.js';
import { ComponentRegistry, coreComponents, manifestProblems, type ComponentManifest } from '../../src/ui/registry.js';
import { validateScreen } from '../../src/ui/screen.js';
import { boqManifest } from './fixtures.js';

const registry = new ComponentRegistry();

describe('component contract: every core component', () => {
  for (const c of coreComponents) {
    test(`${c.key}@${c.version}`, () => {
      assert.deepEqual(contractProblems(c, registry), []);
    });
  }
  test('each component is on the Phase 3 list and offered by the palette', () => {
    assert.deepEqual(coreComponents.map((c) => c.key).sort(), [
      'core.chart', 'core.checkbox', 'core.computed', 'core.date', 'core.datetime', 'core.divider', 'core.email', 'core.heading', 'core.help', 'core.image', 'core.multiselect', 'core.national_id', 'core.number', 'core.phone', 'core.radio', 'core.section', 'core.select', 'core.signature', 'core.table', 'core.team_picker', 'core.text', 'core.textarea', 'core.url',
      'doc.file', 'eng.map_draw', 'eng.map_point',
    ]);
    assert.equal(registry.palette().length, coreComponents.length);
  });
});

describe('component contract: extensions (Scenario E)', () => {
  test('a new component with a full manifest passes the same contract', () => {
    const reg = new ComponentRegistry();
    reg.register(boqManifest);
    assert.deepEqual(contractProblems(boqManifest, reg), []);
  });

  test('the contract catches a manifest whose examples do not match what it writes', () => {
    const lying: ComponentManifest = { ...boqManifest, examples: { ...boqManifest.examples, valid: ['1250'], invalid: [12] } };
    const reg = new ComponentRegistry();
    reg.register(lying);
    const problems = contractProblems(lying, reg);
    assert.ok(problems.some((p) => /examples.valid\[0\] fails/.test(p)), problems.join('\n'));
    assert.ok(problems.some((p) => /examples.invalid\[0\] passes/.test(p)), problems.join('\n'));
  });

  test('register refuses invalid manifests', () => {
    const bad = (patch: Record<string, unknown>) => ({ ...boqManifest, ...patch }) as ComponentManifest;
    const cases: Array<[ComponentManifest, RegExp]> = [
      [bad({ key: 'BOQ' }), /\/key must match pattern/],
      [bad({ version: '1.0' }), /\/version must match pattern/],
      [bad({ lifecycle: undefined }), /must have required property 'lifecycle'/],
      [bad({ examples: { config: { pricePerMetre: -5 }, valid: [1], invalid: [-1] } }), /examples.config does not match configSchema/],
      [bad({ outputSchema: undefined }), /must declare outputSchema/],
      [bad({ security: { network: [], secrets: ['db_password'], sandbox: 'first-party' } }), /cannot hold secrets/],
      [bad({ lifecycle: { status: 'deprecated', deprecatedAt: null, replacement: null } }), /needs lifecycle.deprecatedAt/],
      [bad({ configSchema: { type: 'object', properties: { x: { type: 'nope' } } } }), /configSchema is not valid JSON Schema/],
    ];
    for (const [m, re] of cases) {
      assert.throws(() => new ComponentRegistry([m]), re, String(re));
      assert.ok(manifestProblems(m).length > 0);
    }
    assert.throws(() => new ComponentRegistry([...coreComponents, coreComponents[0]!]), /already registered/);
  });

  test('deprecated components leave the palette but keep working; retired ones fail validation', () => {
    const deprecated: ComponentManifest = { ...boqManifest, lifecycle: { status: 'deprecated', deprecatedAt: '2026-12-01', replacement: 'ext.boq_calculator_v2' } };
    const reg = new ComponentRegistry([...coreComponents, deprecated]);
    assert.ok(!reg.palette().some((c) => c.key === deprecated.key));
    assert.doesNotThrow(() => validateScreen(contractScreen(deprecated), reg));
    const retired: ComponentManifest = { ...deprecated, lifecycle: { ...deprecated.lifecycle, status: 'retired' } };
    const reg2 = new ComponentRegistry([...coreComponents, retired]);
    assert.throws(() => validateScreen(contractScreen(retired), reg2), /is retired \(use ext.boq_calculator_v2\)/);
  });
});
