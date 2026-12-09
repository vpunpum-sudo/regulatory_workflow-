import type { ChangeSet } from '../../src/ai/changeset.js';

export { engineeringGraph as baseGraph } from '../ui/fixtures.js';

/** "If team C rejects, send the work back to team B." */
export const addRejectLoop: ChangeSet = {
  summary: 'เพิ่มการตีกลับไปทีม B เมื่อทีม C ไม่อนุมัติ',
  ops: [
    { op: 'add_node', node: { id: 'c_decision', type: 'exclusive', label: 'ผลการอนุมัติ' } },
    { op: 'remove_edge', id: 'e4' },
    { op: 'add_edge', edge: { id: 'e4a', from: 'c_approve', to: 'c_decision' } },
    { op: 'add_edge', edge: { id: 'e5', from: 'c_decision', to: 'b_design', condition: '{"==":[{"var":"c_approve.decision"},"rejected"]}' } },
    { op: 'add_edge', edge: { id: 'e6', from: 'c_decision', to: 'end', default: true } },
  ],
  assumptions: ['ทีม C บันทึกผลใน c_approve.decision เป็น approved หรือ rejected'],
  questions: [],
};

/** "Add a 3-day SLA to team B and notify the customer automatically when approved." */
export const addSlaAndNotify: ChangeSet = {
  summary: 'Add a 3-day SLA for design and an automatic customer notification',
  ops: [
    { op: 'update_node', id: 'b_design', set: { slaMs: 259_200_000 } },
    { op: 'add_node', node: { id: 'notify_customer', type: 'service', handler: 'notify.email', maxAttempts: 3 } },
    { op: 'update_edge', id: 'e4', set: { to: 'notify_customer' } },
    { op: 'add_edge', edge: { id: 'e7', from: 'notify_customer', to: 'end' } },
  ],
  assumptions: ['3 days = 3 x 24 hours, calendar time'],
  questions: [],
};

export const invalidCases: Array<{ name: string; value: unknown; expect: RegExp }> = [
  { name: 'unknown operation', value: { ...addRejectLoop, ops: [{ op: 'publish', id: 'x' }] }, expect: /malformed|must match/ },
  { name: 'extra property (AI tries to publish)', value: { ...addRejectLoop, publish: true }, expect: /additional properties/ },
  { name: 'unknown node type', value: { ...addRejectLoop, ops: [{ op: 'add_node', node: { id: 'x', type: 'script' } }] }, expect: /must match|equal to one of/ },
  { name: 'update of a missing node', value: { ...addRejectLoop, ops: [{ op: 'update_node', id: 'ghost', set: { label: 'x' } }] }, expect: /node "ghost" does not exist/ },
  { name: 'duplicate node id', value: { ...addRejectLoop, ops: [{ op: 'add_node', node: { id: 'b_design', type: 'task' } }] }, expect: /already exists/ },
  { name: 'condition is not JSON', value: { ...addRejectLoop, ops: [{ op: 'update_edge', id: 'e2', set: { condition: '{var: x}' } }] }, expect: /not valid JSON/ },
  { name: 'removing a node leaves dangling edges', value: { ...addRejectLoop, ops: [{ op: 'remove_node', id: 'b_design' }] }, expect: /unknown (source|target) "b_design"/ },
  { name: 'unreachable new node', value: { ...addRejectLoop, ops: [{ op: 'add_node', node: { id: 'orphan', type: 'task' } }, { op: 'add_edge', edge: { id: 'eo', from: 'orphan', to: 'end' } }] }, expect: /not reachable|unreachable/ },
  { name: 'decision without default edge', value: { ...addRejectLoop, ops: addRejectLoop.ops.filter((o) => !(o.op === 'add_edge' && o.edge.id === 'e6')) }, expect: /not a valid workflow/ },
];
