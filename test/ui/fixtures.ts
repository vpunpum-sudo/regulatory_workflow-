import type { WorkflowGraph } from '../../src/runtime/types.js';
import type { ScreenDefinition } from '../../src/ui/types.js';
import type { ComponentManifest } from '../../src/ui/registry.js';

/** Scenario C (reduced): A sends customer + location, B designs the route, C approves. Synthetic data only. */
export const engineeringGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'a_request', type: 'task', assignee: 'team_a' },
    { id: 'b_design', type: 'task', assignee: 'team_b' },
    { id: 'c_approve', type: 'task', assignee: 'team_c' },
    { id: 'end', type: 'end', outcome: 'approved' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'a_request' },
    { id: 'e2', from: 'a_request', to: 'b_design' },
    { id: 'e3', from: 'b_design', to: 'c_approve' },
    { id: 'e4', from: 'c_approve', to: 'end' },
  ],
};

const point = {
  'x-kind': 'geojson-point',
  type: 'object',
  properties: { type: { const: 'Point' }, coordinates: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 } },
  required: ['type', 'coordinates'],
};

/** Shared data schema slice for the screens below. */
const dataSchema = {
  type: 'object',
  properties: {
    a_request: {
      type: 'object',
      properties: {
        customer: {
          type: 'object',
          properties: {
            name: { type: 'string', minLength: 2 },
            phone: { type: 'string', pattern: '^0[0-9]{8,9}$' },
          },
        },
        location: point,
        documents: { type: 'array', items: { type: 'string' } },
      },
    },
    b_design: {
      type: 'object',
      properties: {
        route_length_m: { type: 'number', minimum: 0 },
        cable_type: { type: 'string', enum: ['FO-12', 'FO-24', 'FO-48'] },
        needs_permit: { type: 'boolean' },
        permit_no: { type: 'string' },
        notes: { type: 'string', maxLength: 500 },
      },
    },
  },
};

export const requestScreen: ScreenDefinition = {
  key: 'scr_request',
  version: 1,
  nodeId: 'a_request',
  dataSchema,
  fields: [
    { path: 'a_request.customer.name', component: 'core.text', label: { th: 'ชื่อลูกค้า' }, access: { team_a: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
    { path: 'a_request.customer.phone', component: 'core.text', label: { th: 'เบอร์โทร' }, access: { team_a: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
    { path: 'a_request.location', component: 'eng.map_point', label: { th: 'พิกัดติดตั้ง' }, access: { team_a: 'edit' }, required: true, layout: { desktop: { span: 12 } } },
    { path: 'a_request.documents', component: 'doc.file', label: { th: 'เอกสารแนบ' }, config: { accept: ['application/pdf'] }, access: { team_a: 'edit' }, layout: { desktop: { span: 12 } } },
  ],
  actions: [{ id: 'submit', label: { th: 'ส่งงาน' }, roles: ['team_a'] }],
};

export const designScreen: ScreenDefinition = {
  key: 'scr_design',
  version: 1,
  nodeId: 'b_design',
  dataSchema,
  fields: [
    // Team A's data, read-only for B and C. C may not see the phone number (personal data).
    { path: 'a_request.customer.name', component: 'core.text', label: { th: 'ชื่อลูกค้า' }, access: { team_b: 'read', team_c: 'read' }, layout: { desktop: { span: 6 }, tablet: { span: 6 } } },
    { path: 'a_request.customer.phone', component: 'core.text', label: { th: 'เบอร์โทร' }, access: { team_b: 'read' }, layout: { desktop: { span: 6 }, tablet: { span: 6 } } },
    { path: 'a_request.location', component: 'eng.map_point', label: { th: 'พิกัดติดตั้ง' }, access: { team_b: 'read', team_c: 'read' }, layout: { desktop: { span: 12 } } },
    // Team B's own work.
    { path: 'b_design.route_length_m', component: 'core.number', label: { th: 'ความยาวแนวสาย (ม.)' }, config: { unit: 'm' }, access: { team_b: 'edit', team_c: 'read' }, required: true, layout: { desktop: { span: 4 }, tablet: { span: 6 } } },
    { path: 'b_design.cable_type', component: 'core.select', label: { th: 'ชนิดสาย' }, config: { options: [{ value: 'FO-12', label: 'FO 12 core' }, { value: 'FO-24', label: 'FO 24 core' }, { value: 'FO-48', label: 'FO 48 core' }] }, access: { team_b: 'edit', team_c: 'read' }, required: true, layout: { desktop: { span: 4 }, tablet: { span: 6 } } },
    { path: 'b_design.needs_permit', component: 'core.checkbox', label: { th: 'ต้องขออนุญาต' }, access: { team_b: 'edit', team_c: 'read' }, layout: { desktop: { span: 4 }, tablet: { span: 12 } } },
    { path: 'b_design.permit_no', component: 'core.text', label: { th: 'เลขที่ใบอนุญาต' }, access: { team_b: 'edit', team_c: 'read' },
      visibleWhen: { '==': [{ var: 'b_design.needs_permit' }, true] }, required: true, layout: { desktop: { span: 6 } } },
    { path: 'b_design.notes', component: 'core.text', label: { th: 'หมายเหตุ' }, config: { multiline: true }, access: { team_b: 'edit', team_c: 'read' }, layout: { desktop: { span: 12 } } },
  ],
  actions: [
    { id: 'submit', label: { th: 'ส่งให้ทีม C' }, roles: ['team_b'] },
  ],
};

export const sampleRequest = {
  customer: { name: 'บริษัท ตัวอย่าง จำกัด', phone: '021234567' },
  location: { type: 'Point', coordinates: [100.5018, 13.7563] },
  documents: ['site-plan.pdf'],
};

/** Scenario E: an extension component built by the internal team, with a full manifest. */
export const boqManifest: ComponentManifest = {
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
