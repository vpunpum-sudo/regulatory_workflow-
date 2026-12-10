import { createHash } from 'node:crypto';
import { Ajv } from 'ajv';
import { ValidationError } from '../engine/errors.js';
import { validateGraph } from '../runtime/definition.js';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from '../runtime/types.js';
import type { DataType } from '../data/checks.js';
import type { MappingRule } from '../data/mapping.js';

/**
 * POC-3: the AI never edits a workflow directly. It returns a Change Set: a list of operations
 * against a named base graph. The platform validates the Change Set (schema), applies it to a copy
 * of the base, validates the resulting graph with the same rules as manual editing, and shows a
 * diff to a human. Only a human approval publishes, as a new version.
 */

export type NodeType = WorkflowNode['type'];

/** Node as the AI writes it: one flat shape for every type, so the schema works for structured outputs. */
export interface NodeSpec {
  id: string;
  type: NodeType;
  label?: string;
  assignee?: string;
  slaMs?: number;
  handler?: string;
  maxAttempts?: number;
  backoffMs?: number;
  timeoutMs?: number;
  durationMs?: number;
  policy?: 'all' | 'n_of_m';
  n?: number;
  outcome?: string;
}

/** Edge as the AI writes it. The JSON Logic condition is JSON text, parsed when the Change Set is applied. */
export interface EdgeSpec {
  id: string;
  from: string;
  to: string;
  condition?: string;
  default?: boolean;
}

export type ChangeOp =
  | { op: 'add_node'; node: NodeSpec }
  | { op: 'remove_node'; id: string }
  | { op: 'update_node'; id: string; set: Omit<NodeSpec, 'id'> | Partial<Omit<NodeSpec, 'id'>> }
  | { op: 'add_edge'; edge: EdgeSpec }
  | { op: 'remove_edge'; id: string }
  | { op: 'update_edge'; id: string; set: Partial<Omit<EdgeSpec, 'id'>> }
  | { op: 'add_mapping'; node: string; rule: MappingSpec }
  | { op: 'remove_mapping'; node: string; target: string };

/** Data mapping rule as the AI writes it: the JSON Logic expression is JSON text. */
export interface MappingSpec {
  target: string;
  expr: string;
  type?: DataType;
  required?: boolean;
  onConflict?: 'overwrite' | 'keep' | 'fail';
}

export interface ChangeSet {
  /** One-line summary for the reviewer, in the requester's language. */
  summary: string;
  ops: ChangeOp[];
  /** What the AI assumed where the request was unclear. Shown to the reviewer. */
  assumptions: string[];
  /** Questions the AI could not settle; a non-empty list means the request needs a human answer first. */
  questions: string[];
}

const id = { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' };
const nodeProps = {
  type: { type: 'string', enum: ['start', 'end', 'task', 'service', 'timer', 'wait', 'exclusive', 'parallel', 'join'] },
  label: { type: 'string' },
  assignee: { type: 'string' },
  slaMs: { type: 'integer', minimum: 1 },
  handler: { type: 'string' },
  maxAttempts: { type: 'integer', minimum: 1 },
  backoffMs: { type: 'integer', minimum: 0 },
  timeoutMs: { type: 'integer', minimum: 1 },
  durationMs: { type: 'integer', minimum: 1 },
  policy: { type: 'string', enum: ['all', 'n_of_m'] },
  n: { type: 'integer', minimum: 1 },
  outcome: { type: 'string' },
};
const edgeProps = { from: id, to: id, condition: { type: 'string' }, default: { type: 'boolean' } };
const mappingProps = {
  target: { type: 'string' },
  expr: { type: 'string' },
  type: { type: 'string', enum: ['string', 'number', 'integer', 'boolean', 'date', 'geojson-point', 'geojson-features', 'array', 'object'] },
  required: { type: 'boolean' },
  onConflict: { type: 'string', enum: ['overwrite', 'keep', 'fail'] },
};
const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });

/**
 * JSON Schema of a Change Set. Used twice: Ajv validates every Change Set, and the same schema is
 * sent to the model as its structured output format (anyOf, no oneOf; closed objects).
 */
export const changeSetSchema = obj(
  {
    summary: { type: 'string' },
    ops: {
      type: 'array',
      items: {
        anyOf: [
          obj({ op: { type: 'string', const: 'add_node' }, node: obj({ id, ...nodeProps }, ['id', 'type']) }, ['op', 'node']),
          obj({ op: { type: 'string', const: 'remove_node' }, id }, ['op', 'id']),
          obj({ op: { type: 'string', const: 'update_node' }, id, set: obj(nodeProps, []) }, ['op', 'id', 'set']),
          obj({ op: { type: 'string', const: 'add_edge' }, edge: obj({ id, ...edgeProps }, ['id', 'from', 'to']) }, ['op', 'edge']),
          obj({ op: { type: 'string', const: 'remove_edge' }, id }, ['op', 'id']),
          obj({ op: { type: 'string', const: 'update_edge' }, id, set: obj(edgeProps, []) }, ['op', 'id', 'set']),
          obj({ op: { type: 'string', const: 'add_mapping' }, node: id, rule: obj(mappingProps, ['target', 'expr']) }, ['op', 'node', 'rule']),
          obj({ op: { type: 'string', const: 'remove_mapping' }, node: id, target: { type: 'string' } }, ['op', 'node', 'target']),
        ],
      },
    },
    assumptions: { type: 'array', items: { type: 'string' } },
    questions: { type: 'array', items: { type: 'string' } },
  },
  ['summary', 'ops', 'assumptions', 'questions'],
);

/**
 * The schema as sent to the model. Structured outputs do not enforce numeric bounds, so they are
 * left out there; Ajv still enforces them on the answer.
 */
export function modelSchema(schema: unknown = changeSetSchema): unknown {
  if (Array.isArray(schema)) return schema.map((s) => modelSchema(s));
  if (schema && typeof schema === 'object') {
    return Object.fromEntries(Object.entries(schema).filter(([k]) => k !== 'minimum' && k !== 'maximum').map(([k, v]) => [k, modelSchema(v)]));
  }
  return schema;
}

const ajv = new Ajv({ allErrors: true, strict: true });
const checkSchema = ajv.compile<ChangeSet>(changeSetSchema);

/** Schema check. Returns readable problems; an empty list means the Change Set is well formed. */
export function checkChangeSet(value: unknown): string[] {
  if (checkSchema(value)) return [];
  return (checkSchema.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`);
}

/** Stable hash of a graph, so a proposal can be tied to the exact base it was made against. */
export function graphHash(graph: WorkflowGraph): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canon)
      : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
        : v;
  return createHash('sha256').update(JSON.stringify(canon(graph))).digest('hex');
}

function toEdge(spec: EdgeSpec, problems: string[], where: string): WorkflowEdge {
  const { condition, ...rest } = spec;
  const edge: WorkflowEdge = { ...rest };
  if (condition !== undefined) {
    try {
      edge.condition = JSON.parse(condition) as WorkflowEdge['condition'];
    } catch {
      problems.push(`${where}: condition is not valid JSON`);
    }
  }
  return edge;
}

/**
 * Applies a well-formed Change Set to a copy of the base graph, then runs graph validation.
 * Throws ValidationError listing every problem; the base graph is never modified.
 */
export function applyChangeSet(base: WorkflowGraph, cs: ChangeSet): WorkflowGraph {
  const schemaProblems = checkChangeSet(cs);
  if (schemaProblems.length) throw new ValidationError(`change set is malformed:\n- ${schemaProblems.join('\n- ')}`);
  const g: WorkflowGraph = structuredClone(base);
  const problems: string[] = [];
  cs.ops.forEach((op, i) => {
    const at = `op ${i + 1} (${op.op})`;
    const nIdx = (nid: string) => g.nodes.findIndex((n) => n.id === nid);
    const eIdx = (eid: string) => g.edges.findIndex((e) => e.id === eid);
    switch (op.op) {
      case 'add_node':
        if (nIdx(op.node.id) >= 0) problems.push(`${at}: node "${op.node.id}" already exists`);
        else g.nodes.push(op.node as WorkflowNode);
        break;
      case 'remove_node':
        if (nIdx(op.id) < 0) problems.push(`${at}: node "${op.id}" does not exist`);
        else g.nodes.splice(nIdx(op.id), 1);
        break;
      case 'update_node': {
        const k = nIdx(op.id);
        if (k < 0) problems.push(`${at}: node "${op.id}" does not exist`);
        else g.nodes[k] = { ...g.nodes[k], ...op.set } as WorkflowNode;
        break;
      }
      case 'add_edge':
        if (eIdx(op.edge.id) >= 0) problems.push(`${at}: edge "${op.edge.id}" already exists`);
        else g.edges.push(toEdge(op.edge, problems, at));
        break;
      case 'remove_edge':
        if (eIdx(op.id) < 0) problems.push(`${at}: edge "${op.id}" does not exist`);
        else g.edges.splice(eIdx(op.id), 1);
        break;
      case 'update_edge': {
        const k = eIdx(op.id);
        if (k < 0) problems.push(`${at}: edge "${op.id}" does not exist`);
        else {
          const { condition, ...rest } = op.set;
          const edge: WorkflowEdge = { ...g.edges[k]!, ...rest };
          if (condition !== undefined) edge.condition = toEdge({ id: op.id, from: edge.from, to: edge.to, condition }, problems, at).condition;
          g.edges[k] = edge;
        }
        break;
      }
      case 'add_mapping':
      case 'remove_mapping': {
        const k = nIdx(op.node);
        const n = g.nodes[k];
        if (!n) { problems.push(`${at}: node "${op.node}" does not exist`); break; }
        if (n.type !== 'task' && n.type !== 'service' && n.type !== 'wait') { problems.push(`${at}: node "${op.node}" is a ${n.type}; only task, service and wait steps carry mapping`); break; }
        const rules = [...(n.mapping ?? [])];
        if (op.op === 'remove_mapping') {
          const i = rules.findIndex((r) => r.target === op.target);
          if (i < 0) { problems.push(`${at}: node "${op.node}" has no mapping to "${op.target}"`); break; }
          rules.splice(i, 1);
        } else {
          if (rules.some((r) => r.target === op.rule.target)) { problems.push(`${at}: node "${op.node}" already maps "${op.rule.target}"`); break; }
          let expr: unknown;
          try { expr = JSON.parse(op.rule.expr); } catch { problems.push(`${at}: expr is not valid JSON`); break; }
          const { expr: _text, ...rest } = op.rule;
          rules.push({ ...rest, expr } as MappingRule);
        }
        g.nodes[k] = { ...n, mapping: rules.length ? rules : undefined } as WorkflowNode;
        if (!rules.length) delete (g.nodes[k] as { mapping?: unknown }).mapping;
        break;
      }
    }
  });
  if (problems.length) throw new ValidationError(`change set does not apply:\n- ${problems.join('\n- ')}`);
  try {
    validateGraph(g);
  } catch (err) {
    if (err instanceof ValidationError) throw new ValidationError(`result is not a valid workflow:\n${err.message}`);
    throw err;
  }
  return g;
}

export interface GraphDiff {
  addedNodes: WorkflowNode[];
  removedNodes: WorkflowNode[];
  changedNodes: Array<{ id: string; before: WorkflowNode; after: WorkflowNode }>;
  addedEdges: WorkflowEdge[];
  removedEdges: WorkflowEdge[];
  changedEdges: Array<{ id: string; before: WorkflowEdge; after: WorkflowEdge }>;
}

/** What changes between two graphs, by id. This is what the reviewer approves. */
export function diffGraphs(before: WorkflowGraph, after: WorkflowGraph): GraphDiff {
  const same = (a: unknown, b: unknown) => graphHash({ nodes: [a], edges: [] } as never) === graphHash({ nodes: [b], edges: [] } as never);
  const side = <T extends { id: string }>(xs: T[], ys: T[]) => {
    const bx = new Map(xs.map((x) => [x.id, x]));
    const by = new Map(ys.map((y) => [y.id, y]));
    return {
      added: ys.filter((y) => !bx.has(y.id)),
      removed: xs.filter((x) => !by.has(x.id)),
      changed: ys.filter((y) => bx.has(y.id) && !same(bx.get(y.id), y)).map((y) => ({ id: y.id, before: bx.get(y.id)!, after: y })),
    };
  };
  const n = side(before.nodes, after.nodes);
  const e = side(before.edges, after.edges);
  return { addedNodes: n.added, removedNodes: n.removed, changedNodes: n.changed, addedEdges: e.added, removedEdges: e.removed, changedEdges: e.changed };
}

/** Plain-text review summary (Thai), one line per change. */
export function describeDiff(d: GraphDiff): string[] {
  return [
    ...d.addedNodes.map((x) => `+ เพิ่มขั้นตอน ${x.id} (${x.type})`),
    ...d.removedNodes.map((x) => `- ลบขั้นตอน ${x.id} (${x.type})`),
    ...d.changedNodes.map((x) => `~ แก้ไขขั้นตอน ${x.id}: ${changedKeys(x.before, x.after).join(', ')}`),
    ...d.addedEdges.map((x) => `+ เพิ่มเส้นทาง ${x.id}: ${x.from} → ${x.to}${x.condition !== undefined ? ' (มีเงื่อนไข)' : ''}`),
    ...d.removedEdges.map((x) => `- ลบเส้นทาง ${x.id}: ${x.from} → ${x.to}`),
    ...d.changedEdges.map((x) => `~ แก้ไขเส้นทาง ${x.id}: ${changedKeys(x.before, x.after).join(', ')}`),
  ];
}

function changedKeys(a: object, b: object): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => JSON.stringify((a as Record<string, unknown>)[k]) !== JSON.stringify((b as Record<string, unknown>)[k])).sort();
}
