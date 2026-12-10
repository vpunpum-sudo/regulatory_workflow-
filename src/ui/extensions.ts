import type { ComponentManifest } from './registry.js';

/**
 * Extension components whose code ships in this build (Scenario E). Shipping the code does not
 * make a component usable: its manifest must be registered, pass the contract test, be approved by
 * someone else and be published (src/design/components.ts). Until then it is not in the registry,
 * so no screen can use it. Components from outside the bundle (iframe sandbox) are FULL scope (D15).
 */

/** BOQ calculator: route length in metres, shown with the estimated cost at a configured price per metre. */
export const boqCalculator: ComponentManifest = {
  key: 'ext.boq_calculator',
  version: '1.0.0',
  name: { th: 'คำนวณ BOQ', en: 'BOQ calculator' },
  kind: 'ui',
  category: 'extension',
  binds: ['number'],
  configSchema: { type: 'object', properties: { pricePerMetre: { type: 'number', minimum: 0 } }, additionalProperties: false },
  outputSchema: { type: 'number', minimum: 0 },
  validation: { rules: ['number', 'min'] },
  permissions: { requires: ['field.read', 'field.write'], dataClassMax: 'internal' },
  compatibility: { platform: '>=1.0 <2.0', renderer: '>=1.0', devices: ['desktop'] },
  lifecycle: { status: 'published', deprecatedAt: null, replacement: null },
  errors: [],
  security: { network: [], secrets: [], sandbox: 'first-party' },
  events: ['change', 'validate'],
  examples: { config: { pricePerMetre: 120 }, valid: [0, 1250.5], invalid: [-1, '1250'] },
};

/** Keys whose implementation is in this build, so a registration of anything else is refused. */
export const BUILT_IN_EXTENSIONS: Record<string, ComponentManifest> = { [boqCalculator.key]: boqCalculator };
