import type { ScreenBody, WorkflowBody } from '../../design/artifacts.js';

/**
 * The Golden Set's own frozen bases: Scenario C (reduced) and its design screen, synthetic data
 * only. They are copied here on purpose and must not follow later fixture changes, or old results
 * would stop being comparable.
 */

export const goldenWorkflow: WorkflowBody = {
  graph: {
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
  },
  screens: { a_request: 'scr_request', b_design: 'scr_design' },
};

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
      },
    },
    b_design: {
      type: 'object',
      properties: {
        route_length_m: { type: 'number', minimum: 0 },
        cable_type: { type: 'string', enum: ['FO-12', 'FO-24', 'FO-48'] },
        needs_permit: { type: 'boolean' },
        notes: { type: 'string', maxLength: 500 },
      },
    },
  },
};

export const goldenRequestScreen: ScreenBody = {
  nodeId: 'a_request',
  dataSchema,
  fields: [
    { path: 'a_request.customer.name', component: 'core.text', label: { th: 'ชื่อลูกค้า' }, access: { team_a: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
    { path: 'a_request.customer.phone', component: 'core.text', label: { th: 'เบอร์โทร' }, access: { team_a: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
  ],
  actions: [{ id: 'submit', label: { th: 'ส่งงาน' }, roles: ['team_a'] }],
};

export const goldenDesignScreen: ScreenBody = {
  nodeId: 'b_design',
  dataSchema,
  fields: [
    { path: 'a_request.customer.name', component: 'core.text', label: { th: 'ชื่อลูกค้า' }, access: { team_b: 'read', team_c: 'read' }, layout: { desktop: { span: 6 } } },
    { path: 'a_request.customer.phone', component: 'core.text', label: { th: 'เบอร์โทร' }, access: { team_b: 'read' }, layout: { desktop: { span: 6 } } },
    { path: 'b_design.route_length_m', component: 'core.number', label: { th: 'ความยาวแนวสาย (ม.)' }, access: { team_b: 'edit', team_c: 'read' }, required: true, layout: { desktop: { span: 4 } } },
    { path: 'b_design.cable_type', component: 'core.select', label: { th: 'ชนิดสาย' }, config: { options: [{ value: 'FO-12', label: 'FO 12 core' }, { value: 'FO-24', label: 'FO 24 core' }, { value: 'FO-48', label: 'FO 48 core' }] }, access: { team_b: 'edit', team_c: 'read' }, required: true, layout: { desktop: { span: 4 } } },
    { path: 'b_design.needs_permit', component: 'core.checkbox', label: { th: 'ต้องขออนุญาต' }, access: { team_b: 'edit', team_c: 'read' }, layout: { desktop: { span: 4 } } },
    { path: 'b_design.notes', component: 'core.text', label: { th: 'หมายเหตุ' }, access: { team_b: 'edit', team_c: 'read' }, layout: { desktop: { span: 12 } } },
  ],
  actions: [{ id: 'submit', label: { th: 'ส่งให้ทีม C' }, roles: ['team_b'] }],
};

/** Screens of the golden workflow, keyed by artifact key. */
export const goldenScreens: Record<string, ScreenBody> = { scr_request: goldenRequestScreen, scr_design: goldenDesignScreen };
