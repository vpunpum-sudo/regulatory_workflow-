/**
 * Scenario A and B (DEVELOPMENT_PLAN Phase 2 gate, TEST_PLAN AT-01, AT-07, AT-10). Synthetic data only.
 *  A — sequential: team A files a request → team B reviews → team C approves (or returns it to A).
 *  B — parallel: team A (request details) and team D (site survey) work at the same time; team C
 *      starts only when both have submitted, and sees both data sets.
 * `npx tsx scripts/scenario-files.ts` writes the import files in scenarios/files/.
 */
import type { WorkflowGraph } from '../src/runtime/types.js';
import type { ScreenDefinition } from '../src/ui/types.js';
import { featuresSchema } from '../src/ui/geo.js';
import { designScreen, requestScreen } from '../test/ui/fixtures.js';

type ScreenBody = Omit<ScreenDefinition, 'key' | 'version'>;
const text = { type: 'string' };

// ---------------------------------------------------------------- Scenario A
const aSchema = {
  type: 'object',
  properties: {
    a_request: { type: 'object', properties: { subject: { type: 'string', minLength: 3 }, detail: text, amount_thb: { type: 'number', minimum: 0 },
      needed_by: { type: 'string', format: 'date' }, priority: { type: 'string', enum: ['normal', 'urgent'] },
      items: { type: 'array', minItems: 1, maxItems: 20, items: { type: 'object', properties: { name: { type: 'string' }, qty: { type: 'number', minimum: 0 }, price: { type: 'number', minimum: 0 } }, additionalProperties: false } },
      total: { type: 'number' }, quotes: { type: 'array', items: { type: 'string' } } } },
    b_review: { type: 'object', properties: { recommendation: { type: 'string', enum: ['approve', 'reject'] }, note: text } },
    c_approve: { type: 'object', properties: { decision: { type: 'string', enum: ['approved', 'rework'] }, comment: text } },
  },
};
const aRequestFields = (edit: boolean) => [
  { path: 'a_request.subject', component: 'core.text', label: { th: 'เรื่อง' }, config: { minLength: 3 }, access: edit ? { team_a: 'edit' } : { team_b: 'read', team_c: 'read' }, required: edit, layout: { desktop: { span: 12 } } },
  { path: 'a_request.detail', component: 'core.text', label: { th: 'รายละเอียด' }, config: { multiline: true }, access: edit ? { team_a: 'edit' } : { team_b: 'read', team_c: 'read' }, layout: { desktop: { span: 12 } } },
  { path: 'a_request.amount_thb', component: 'core.number', label: { th: 'งบประมาณ (บาท)' }, config: { min: 0 }, access: edit ? { team_a: 'edit' } : { team_b: 'read', team_c: 'read' }, required: edit, layout: { desktop: { span: 6 } } },
  { path: 'a_request.needed_by', component: 'core.date', label: { th: 'ต้องการภายในวันที่', en: 'Needed by' }, config: { calendar: 'buddhist' }, access: edit ? { team_a: 'edit' } : { team_b: 'read', team_c: 'read' }, required: edit, layout: { desktop: { span: 6 } } },
  { path: 'a_request.priority', component: 'core.radio', label: { th: 'ความเร่งด่วน', en: 'Priority' }, config: { options: [{ value: 'normal', label: 'ปกติ' }, { value: 'urgent', label: 'ด่วน' }], inline: true }, access: edit ? { team_a: 'edit' } : { team_b: 'read', team_c: 'read' }, required: edit, layout: { desktop: { span: 6 } } },
  { path: 'a_request.items', component: 'core.table', label: { th: 'รายการที่ขอซื้อ', en: 'Items' }, config: { columns: [{ key: 'name', label: 'รายการ', type: 'text' }, { key: 'qty', label: 'จำนวน', type: 'number', min: 0 }, { key: 'price', label: 'ราคาต่อหน่วย (บาท)', type: 'number', min: 0 }], minRows: 1, maxRows: 20 }, access: edit ? { team_a: 'edit' } : { team_b: 'read', team_c: 'read' }, layout: { desktop: { span: 12 } } },
  { path: 'a_request.total', component: 'core.computed', label: { th: 'รวมเป็นเงิน', en: 'Total' }, config: { expression: { reduce: [{ var: 'a_request.items' }, { '+': [{ var: 'accumulator' }, { '*': [{ var: 'current.qty' }, { var: 'current.price' }] }] }, 0] }, decimals: 2, unit: 'บาท' }, access: edit ? { team_a: 'read' } : { team_b: 'read', team_c: 'read' }, layout: { desktop: { span: 6 } } },
  { path: 'a_request.quotes', component: 'doc.file', label: { th: 'ใบเสนอราคา (PDF/รูปภาพ)' }, config: { accept: ['application/pdf', 'image/png', 'image/jpeg'], maxSizeMb: 10 }, access: edit ? { team_a: 'edit' } : { team_b: 'read', team_c: 'read' }, layout: { desktop: { span: 12 } } },
];

export const scenarioAScreens: Record<string, ScreenBody> = {
  scr_a_request: {
    nodeId: 'a_request',
    dataSchema: aSchema,
    fields: aRequestFields(true) as unknown as ScreenBody["fields"],
    actions: [{ id: 'submit', label: { th: 'ส่งให้ทีม B' }, roles: ['team_a'] }],
  },
  scr_a_review: {
    nodeId: 'b_review',
    dataSchema: aSchema,
    fields: [
      ...aRequestFields(false),
      { path: 'b_review.recommendation', component: 'core.select', label: { th: 'ความเห็น' }, config: { options: [{ value: 'approve', label: 'ควรอนุมัติ' }, { value: 'reject', label: 'ไม่ควรอนุมัติ' }] }, access: { team_b: 'edit', team_c: 'read' }, required: true, layout: { desktop: { span: 6 } } },
      { path: 'b_review.note', component: 'core.text', label: { th: 'หมายเหตุผู้ตรวจ' }, config: { multiline: true }, access: { team_b: 'edit', team_c: 'read' }, layout: { desktop: { span: 12 } } },
    ] as unknown as ScreenBody["fields"],
    actions: [{ id: 'submit', label: { th: 'ส่งให้ทีม C' }, roles: ['team_b'] }],
  },
  scr_a_approve: {
    nodeId: 'c_approve',
    dataSchema: aSchema,
    fields: [
      ...aRequestFields(false),
      { path: 'b_review.recommendation', component: 'core.select', label: { th: 'ความเห็นทีม B' }, config: { options: [{ value: 'approve', label: 'ควรอนุมัติ' }, { value: 'reject', label: 'ไม่ควรอนุมัติ' }] }, access: { team_c: 'read' }, layout: { desktop: { span: 6 } } },
      { path: 'c_approve.decision', component: 'core.select', label: { th: 'ผลการพิจารณา' }, config: { options: [{ value: 'approved', label: 'อนุมัติ' }, { value: 'rework', label: 'ส่งกลับให้ทีม A แก้ไข' }] }, access: { team_c: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
      { path: 'c_approve.comment', component: 'core.text', label: { th: 'ความเห็นผู้อนุมัติ' }, config: { multiline: true }, access: { team_c: 'edit' }, layout: { desktop: { span: 12 } } },
    ] as unknown as ScreenBody["fields"],
    actions: [{ id: 'submit', label: { th: 'บันทึกผลการพิจารณา' }, roles: ['team_c'] }],
  },
};

/** Scenario A as the Builder should end up with it (the E2E test draws it on the canvas). */
export const scenarioAGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'a_request', type: 'task', label: 'ยื่นคำขอ', assignee: 'team_a' },
    { id: 'b_review', type: 'task', label: 'ตรวจสอบ', assignee: 'team_b' },
    { id: 'c_approve', type: 'task', label: 'อนุมัติ', assignee: 'team_c' },
    { id: 'decide', type: 'exclusive' },
    { id: 'end', type: 'end', outcome: 'approved' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'a_request' },
    { id: 'e2', from: 'a_request', to: 'b_review' },
    { id: 'e3', from: 'b_review', to: 'c_approve' },
    { id: 'e4', from: 'c_approve', to: 'decide' },
    { id: 'e5', from: 'decide', to: 'end', default: true },
    { id: 'e6', from: 'decide', to: 'a_request', return: true, condition: { '==': [{ var: 'c_approve.decision' }, 'rework'] } },
  ],
};

// ---------------------------------------------------------------- Scenario B
const bSchema = {
  type: 'object',
  properties: {
    a_info: { type: 'object', properties: { customer: { type: 'string', minLength: 2 }, service: { type: 'string', enum: ['fiber', 'wireless'] } } },
    d_survey: { type: 'object', properties: { distance_m: { type: 'number', minimum: 0 }, obstacles: text, sketch: featuresSchema(['point', 'line', 'polygon'], 20) } },
    c_decide: { type: 'object', properties: { decision: { type: 'string', enum: ['approved', 'rejected'] } } },
  },
};
const aInfo = (edit: boolean) => [
  { path: 'a_info.customer', component: 'core.text', label: { th: 'ชื่อลูกค้า' }, config: { minLength: 2 }, access: edit ? { team_a: 'edit' } : { team_c: 'read' }, required: edit, layout: { desktop: { span: 6 } } },
  { path: 'a_info.service', component: 'core.select', label: { th: 'บริการ' }, config: { options: [{ value: 'fiber', label: 'ไฟเบอร์' }, { value: 'wireless', label: 'ไร้สาย' }] }, access: edit ? { team_a: 'edit' } : { team_c: 'read' }, required: edit, layout: { desktop: { span: 6 } } },
];
const dSurvey = (edit: boolean) => [
  { path: 'd_survey.distance_m', component: 'core.number', label: { th: 'ระยะจากจุดเชื่อม (ม.)' }, config: { min: 0 }, access: edit ? { team_d: 'edit' } : { team_c: 'read' }, required: edit, layout: { desktop: { span: 6 } } },
  { path: 'd_survey.obstacles', component: 'core.text', label: { th: 'อุปสรรคหน้างาน' }, config: { multiline: true }, access: edit ? { team_d: 'edit' } : { team_c: 'read' }, layout: { desktop: { span: 12 } } },
  { path: 'd_survey.sketch', component: 'eng.map_draw', label: { th: 'แนวเดินสายและพื้นที่หน้างาน' }, config: { geometryTypes: ['point', 'line', 'polygon'], maxFeatures: 20 }, access: edit ? { team_d: 'edit' } : { team_c: 'read' }, layout: { desktop: { span: 12 } } },
];

export const scenarioBScreens: Record<string, ScreenBody> = {
  scr_b_info: { nodeId: 'a_info', dataSchema: bSchema, fields: aInfo(true) as unknown as ScreenBody["fields"], actions: [{ id: 'submit', label: { th: 'ส่งข้อมูลลูกค้า' }, roles: ['team_a'] }] },
  scr_b_survey: { nodeId: 'd_survey', dataSchema: bSchema, fields: dSurvey(true) as unknown as ScreenBody["fields"], actions: [{ id: 'submit', label: { th: 'ส่งผลสำรวจ' }, roles: ['team_d'] }] },
  scr_b_decide: {
    nodeId: 'c_decide',
    dataSchema: bSchema,
    fields: [
      ...aInfo(false),
      ...dSurvey(false),
      { path: 'c_decide.decision', component: 'core.select', label: { th: 'ผลการพิจารณา' }, config: { options: [{ value: 'approved', label: 'อนุมัติ' }, { value: 'rejected', label: 'ไม่อนุมัติ' }] }, access: { team_c: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
    ] as unknown as ScreenBody["fields"],
    actions: [{ id: 'submit', label: { th: 'บันทึกผล' }, roles: ['team_c'] }],
  },
};

export const scenarioBGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'split', type: 'parallel' },
    { id: 'a_info', type: 'task', label: 'ข้อมูลลูกค้า', assignee: 'team_a', slaMs: 8 * 3_600_000, slaCalendar: 'business' },
    { id: 'd_survey', type: 'task', label: 'สำรวจหน้างาน', assignee: 'team_d', slaMs: 16 * 3_600_000, slaCalendar: 'business' },
    { id: 'join', type: 'join', policy: 'all' },
    { id: 'c_decide', type: 'task', label: 'พิจารณา', assignee: 'team_c' },
    { id: 'end', type: 'end', outcome: 'decided' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'split' },
    { id: 'e2', from: 'split', to: 'a_info' },
    { id: 'e3', from: 'split', to: 'd_survey' },
    { id: 'e4', from: 'a_info', to: 'join' },
    { id: 'e5', from: 'd_survey', to: 'join' },
    { id: 'e6', from: 'join', to: 'c_decide' },
    { id: 'e7', from: 'c_decide', to: 'end' },
  ],
};

export const scenarioBLayout = {
  start: { x: 0, y: 120 }, split: { x: 160, y: 120 }, a_info: { x: 340, y: 20 }, d_survey: { x: 340, y: 220 },
  join: { x: 560, y: 120 }, c_decide: { x: 720, y: 120 }, end: { x: 920, y: 120 },
};

// ---------------------------------------------------------------- Scenario C (reduced)
// Engineering request: team A sends customer and location, team B designs the route, team C
// approves or sends it back. The request and design screens are the POC-2 screens.
const cSchema = {
  ...designScreen.dataSchema,
  properties: {
    ...(designScreen.dataSchema.properties as Record<string, unknown>),
    c_approve: { type: 'object', properties: { decision: { type: 'string', enum: ['approved', 'rework'] }, comment: text } },
  },
};
const body = (s: ScreenDefinition): ScreenBody => ({ nodeId: s.nodeId, dataSchema: cSchema, fields: s.fields, actions: s.actions });
const forC = ({ required: _r, ...f }: ScreenDefinition['fields'][number]) => ({ ...f, access: { team_c: 'read' as const } });

export const scenarioCScreens: Record<string, ScreenBody> = {
  scr_c_request: body(requestScreen),
  scr_c_design: body(designScreen),
  scr_c_approve: {
    nodeId: 'c_approve',
    dataSchema: cSchema,
    fields: [
      ...designScreen.fields.filter((f) => f.path !== 'a_request.customer.phone' && f.path !== 'b_design.permit_no').map(forC),
      { path: 'c_approve.decision', component: 'core.select', label: { th: 'ผลการพิจารณา' }, config: { options: [{ value: 'approved', label: 'อนุมัติ' }, { value: 'rework', label: 'ส่งกลับให้ทีม B แก้ไข' }] }, access: { team_c: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
      { path: 'c_approve.comment', component: 'core.text', label: { th: 'ความเห็นผู้อนุมัติ' }, config: { multiline: true }, access: { team_c: 'edit' }, layout: { desktop: { span: 12 } } },
    ],
    actions: [{ id: 'submit', label: { th: 'บันทึกผลการพิจารณา' }, roles: ['team_c'] }],
  },
};

export const scenarioCGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'a_request', type: 'task', label: 'รับคำขอ', assignee: 'team_a' },
    { id: 'b_design', type: 'task', label: 'ออกแบบแนวสาย', assignee: 'team_b' },
    { id: 'c_approve', type: 'task', label: 'อนุมัติแบบ', assignee: 'team_c' },
    { id: 'decide', type: 'exclusive' },
    { id: 'end', type: 'end', outcome: 'approved' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'a_request' },
    { id: 'e2', from: 'a_request', to: 'b_design' },
    { id: 'e3', from: 'b_design', to: 'c_approve' },
    { id: 'e4', from: 'c_approve', to: 'decide' },
    { id: 'e5', from: 'decide', to: 'end', default: true },
    { id: 'e6', from: 'decide', to: 'b_design', return: true, condition: { '==': [{ var: 'c_approve.decision' }, 'rework'] } },
  ],
};
