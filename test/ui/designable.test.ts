import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scenarioAScreens, scenarioBScreens, scenarioCScreens } from '../../scenarios/definitions.js';
import { schemaForComponent } from '../../src/ui/designer.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { schemaAt, validateScreen } from '../../src/ui/screen.js';
import type { ScreenDefinition } from '../../src/ui/types.js';
import { designScreen, requestScreen } from './fixtures.js';

/**
 * Phase 3 gate precondition: every Scenario A, B and C screen can be expressed in the Screen
 * Designer. Each field's data schema is exactly what the designer derives from the component and
 * its configuration, and a field from an earlier step is a copy of the field that step's screen owns.
 */
const screens: Record<string, Omit<ScreenDefinition, 'key' | 'version'>> = {
  ...scenarioAScreens, ...scenarioBScreens, ...scenarioCScreens, scr_request: requestScreen, scr_design: designScreen,
};
const owners = new Map(Object.values(screens).flatMap((s) => s.fields.filter((f) => f.path.startsWith(`${s.nodeId}.`)).map((f) => [f.path, f] as const)));
const registry = new ComponentRegistry();

for (const [key, s] of Object.entries(screens)) {
  test(`${key} is designable`, () => {
    validateScreen({ ...s, key, version: 1 }, registry);
    for (const f of s.fields) {
      assert.deepEqual(schemaAt(s.dataSchema, f.path), schemaForComponent(f.component, f.config, registry.get(f.component)), `${key} ${f.path}: schema`);
      const owner = owners.get(f.path);
      assert.ok(owner, `${key} ${f.path}: owned by a screen`);
      if (!f.path.startsWith(`${s.nodeId}.`)) {
        assert.deepEqual([f.component, f.config], [owner.component, owner.config], `${key} ${f.path}: same component and config as its owner`);
        assert.ok(!Object.values(f.access).includes('edit'), `${key} ${f.path}: read-only`);
      }
    }
  });
}
