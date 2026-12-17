import jsonLogic from 'json-logic-js';
import { run, typeOf } from '../data/expression.js';
import { PATH, mappingProblems } from '../data/mapping.js';
import { ValidationError } from '../engine/errors.js';
import type { Condition, WorkflowEdge, WorkflowGraph, WorkflowNode } from './types.js';

const TEAM_KEY = /^[a-z][a-z0-9_]{0,62}$/;
const NODE_TYPES = new Set(['start', 'end', 'task', 'service', 'timer', 'wait', 'notify', 'subflow', 'exclusive', 'parallel', 'join']);

/**
 * Design-time validation of a graph. A graph that passes can be executed without the engine
 * meeting a structural dead end: every node is reachable, every non-end node has a way out,
 * exclusive gateways have a default, joins have enough incoming edges.
 */
export function validateGraph(graph: WorkflowGraph): void {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const n of graph.nodes) {
    if (!NODE_TYPES.has(n.type)) problems.push(`node "${n.id}": unknown type "${(n as { type: string }).type}"`);
    if (ids.has(n.id)) problems.push(`duplicate node id "${n.id}"`);
    ids.add(n.id);
  }
  const edgeIds = new Set<string>();
  for (const e of graph.edges) {
    if (edgeIds.has(e.id)) problems.push(`duplicate edge id "${e.id}"`);
    edgeIds.add(e.id);
    if (!ids.has(e.from)) problems.push(`edge "${e.id}": unknown source "${e.from}"`);
    if (!ids.has(e.to)) problems.push(`edge "${e.id}": unknown target "${e.to}"`);
    if (e.onReturn !== undefined) {
      if (!e.return) problems.push(`edge "${e.id}": onReturn needs return: true`);
      if (e.onReturn !== 'cancel_siblings' && e.onReturn !== 'keep_siblings') problems.push(`edge "${e.id}": onReturn must be "cancel_siblings" or "keep_siblings"`);
    }
  }
  const starts = graph.nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) problems.push(`expected exactly one start node, found ${starts.length}`);
  if (!graph.nodes.some((n) => n.type === 'end')) problems.push('no end node');

  for (const n of graph.nodes) {
    const out = outgoing(graph, n.id);
    const inc = graph.edges.filter((e) => e.to === n.id);
    if (n.type === 'end') {
      if (out.length) problems.push(`end node "${n.id}" has outgoing edges`);
    } else if (out.length === 0) {
      problems.push(`node "${n.id}" has no outgoing edge`);
    }
    if (n.type === 'start' && inc.length) problems.push(`start node "${n.id}" has incoming edges`);
    if (['start', 'task', 'service', 'timer', 'wait', 'notify', 'subflow', 'join'].includes(n.type) && out.length > 1) {
      problems.push(`node "${n.id}" (${n.type}) must have one outgoing edge; use an exclusive or parallel gateway`);
    }
    if (n.type === 'exclusive') {
      const defaults = out.filter((e) => e.default);
      if (defaults.length !== 1) problems.push(`exclusive gateway "${n.id}" needs exactly one default edge`);
      for (const e of out) {
        if (!e.default && e.condition === undefined) problems.push(`edge "${e.id}" from "${n.id}" needs a condition`);
      }
    }
    if (n.type === 'join') {
      if (inc.length < 2) problems.push(`join "${n.id}" needs at least two incoming edges`);
      if (n.policy === 'n_of_m' && !(Number.isInteger(n.n) && n.n! >= 1 && n.n! <= inc.length)) {
        problems.push(`join "${n.id}": n must be between 1 and ${inc.length}`);
      }
    }
    if (n.type === 'task') {
      if (n.slaMs !== undefined && !(Number.isInteger(n.slaMs) && n.slaMs > 0)) problems.push(`task "${n.id}": slaMs must be a positive integer`);
      if (n.slaWarnMs !== undefined) {
        if (!(Number.isInteger(n.slaWarnMs) && n.slaWarnMs >= 0)) problems.push(`task "${n.id}": slaWarnMs must be a non-negative integer`);
        else if (n.slaMs === undefined) problems.push(`task "${n.id}": slaWarnMs needs slaMs`);
        else if (n.slaWarnMs >= n.slaMs) problems.push(`task "${n.id}": slaWarnMs must be shorter than slaMs`);
      }
      if (n.slaCalendar !== undefined && n.slaCalendar !== 'elapsed' && n.slaCalendar !== 'business') {
        problems.push(`task "${n.id}": slaCalendar must be "elapsed" or "business"`);
      }
      if (n.maxVisits !== undefined && !(Number.isInteger(n.maxVisits) && n.maxVisits >= 1)) {
        problems.push(`task "${n.id}": maxVisits must be a positive integer`);
      }
      if (n.escalateTo !== undefined) {
        if (!/^[a-z][a-z0-9_]{0,62}$/.test(n.escalateTo)) problems.push(`task "${n.id}": escalateTo must be a team key`);
        if (n.slaMs === undefined) problems.push(`task "${n.id}": escalateTo needs slaMs`);
        if (n.escalateTo === n.assignee) problems.push(`task "${n.id}": escalateTo is the same team as assignee`);
      }
    }
    if (n.type === 'timer' && !(n.durationMs >= 0)) problems.push(`timer "${n.id}" needs durationMs >= 0`);
    if (n.type === 'wait') {
      if (typeof n.event !== 'string' || !/^[a-z][a-z0-9_]{0,62}\.[a-z][a-z0-9_]{0,62}$/.test(n.event)) problems.push(`wait "${n.id}": event must be "<connector>.<event>"`);
      if (n.correlate === undefined) problems.push(`wait "${n.id}" needs correlate (the key that matches its event)`);
      else problems.push(...typeOf(n.correlate, null).problems.map((m) => `wait "${n.id}": ${m}`));
    }
    if (n.type === 'task' && n.kind !== undefined && n.kind !== 'approval') problems.push(`task "${n.id}": kind must be "approval"`);
    if (n.type === 'notify') {
      if (typeof n.team !== 'string' || !TEAM_KEY.test(n.team)) problems.push(`notification "${n.id}" needs a team key`);
      for (const k of ['subject', 'message'] as const) {
        if (n[k] !== undefined && typeof n[k] !== 'string') problems.push(`notification "${n.id}": ${k} must be text`);
      }
    }
    if (n.type === 'subflow') {
      if (typeof n.workflow !== 'string' || !TEAM_KEY.test(n.workflow)) problems.push(`sub-workflow "${n.id}" needs the key of the workflow to call`);
      if (n.version !== undefined && !(Number.isInteger(n.version) && n.version >= 1)) problems.push(`sub-workflow "${n.id}": version must be a positive integer`);
      if (n.input !== undefined) problems.push(...mappingProblems(`node "${n.id}" input`, n.input, { sources: null, input: true }));
    }
    if (n.type === 'service' && !n.handler) problems.push(`service "${n.id}" needs a handler`);
    if ((n.type === 'task' || n.type === 'service' || n.type === 'wait' || n.type === 'subflow') && n.mapping !== undefined) {
      problems.push(...mappingProblems(`node "${n.id}" mapping`, n.mapping, { sources: null, reserved: ids }));
    }
    if (n.type === 'service' && n.input !== undefined) {
      problems.push(...mappingProblems(`node "${n.id}" input`, n.input, { sources: null, input: true }));
    }
  }

  // Every node must be reachable from the start node.
  if (starts.length === 1) {
    const seen = new Set<string>([starts[0]!.id]);
    const queue = [starts[0]!.id];
    while (queue.length) {
      for (const e of outgoing(graph, queue.shift()!)) {
        if (!seen.has(e.to)) {
          seen.add(e.to);
          queue.push(e.to);
        }
      }
    }
    for (const n of graph.nodes) if (!seen.has(n.id)) problems.push(`node "${n.id}" is unreachable`);
  }

  problems.push(...exclusiveIntoJoinProblems(graph));
  if (graph.projection !== undefined) {
    if (!Array.isArray(graph.projection)) problems.push('projection must be a list of data paths');
    else for (const p of graph.projection) if (typeof p !== 'string' || !PATH.test(p)) problems.push(`projection "${String(p)}" is not a data path`);
  }

  if (problems.length) throw new ValidationError(`invalid workflow graph:\n- ${problems.join('\n- ')}`);
}

/**
 * A join with policy "all" waits for a token on every incoming edge. If two of its incoming edges
 * lie on different branches of the same exclusive choice, only one of them can ever carry a token
 * and the instance waits forever. Found by the property-based test (Phase 2): such branches must
 * first meet in a merge (an exclusive gateway with a single default edge) before the join.
 *
 * For each incoming edge we walk backwards, stopping at parallel splits, joins and start, and
 * record every exclusive choice we pass with the branch (outgoing edge) we came from.
 */
function exclusiveIntoJoinProblems(graph: WorkflowGraph): string[] {
  const problems: string[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const choiceBranches = (edge: WorkflowEdge): Map<string, string> => {
    const found = new Map<string, string>();
    const seen = new Set<string>();
    const stack: WorkflowEdge[] = [edge];
    while (stack.length) {
      const e = stack.pop()!;
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      const src = byId.get(e.from);
      if (!src) continue;
      if (src.type === 'exclusive' && outgoing(graph, src.id).length > 1 && !found.has(src.id)) found.set(src.id, e.id);
      if (src.type === 'parallel' || src.type === 'join' || src.type === 'start') continue;
      stack.push(...incoming(graph, src.id));
    }
    return found;
  };
  for (const j of graph.nodes) {
    if (j.type !== 'join' || j.policy !== 'all') continue;
    const inc = incoming(graph, j.id).map((e) => ({ e, choices: choiceBranches(e) }));
    for (let a = 0; a < inc.length; a++) {
      for (let b = a + 1; b < inc.length; b++) {
        for (const [x, viaA] of inc[a]!.choices) {
          const viaB = inc[b]!.choices.get(x);
          if (viaB !== undefined && viaB !== viaA) {
            problems.push(`join "${j.id}" (all) waits on edges "${inc[a]!.e.id}" and "${inc[b]!.e.id}", which are alternative branches of exclusive "${x}"; merge them before the join`);
          }
        }
      }
    }
  }
  return problems;
}

export function outgoing(graph: WorkflowGraph, nodeId: string): WorkflowEdge[] {
  return graph.edges.filter((e) => e.from === nodeId);
}

export function incoming(graph: WorkflowGraph, nodeId: string): WorkflowEdge[] {
  return graph.edges.filter((e) => e.to === nodeId);
}

export function node(graph: WorkflowGraph, id: string): WorkflowNode {
  const n = graph.nodes.find((x) => x.id === id);
  if (!n) throw new ValidationError(`node "${id}" not in graph`);
  return n;
}

/** Conditions are pure: JSON Logic over instance data, no I/O, no clock. */
/** Value of a JSON Logic expression (computed fields); null when it cannot be evaluated. */
export function compute(expression: unknown, data: Record<string, unknown>): unknown {
  return run(expression, data);
}

export function evaluate(condition: Condition, data: Record<string, unknown>): boolean {
  return Boolean(jsonLogic.apply(condition as never, data));
}

/** Edges an execution leaving `from` follows. */
export function nextEdges(graph: WorkflowGraph, from: WorkflowNode, data: Record<string, unknown>): WorkflowEdge[] {
  const out = outgoing(graph, from.id);
  if (from.type === 'parallel') return out;
  if (from.type === 'exclusive') {
    const hit = out.find((e) => !e.default && e.condition !== undefined && evaluate(e.condition, data));
    return [hit ?? out.find((e) => e.default)!];
  }
  return out;
}
