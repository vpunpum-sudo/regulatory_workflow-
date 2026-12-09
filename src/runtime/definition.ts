import jsonLogic from 'json-logic-js';
import { ValidationError } from '../engine/errors.js';
import type { Condition, WorkflowEdge, WorkflowGraph, WorkflowNode } from './types.js';

const NODE_TYPES = new Set(['start', 'end', 'task', 'service', 'timer', 'exclusive', 'parallel', 'join']);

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
    if (['start', 'task', 'service', 'timer', 'join'].includes(n.type) && out.length > 1) {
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
    if (n.type === 'timer' && !(n.durationMs >= 0)) problems.push(`timer "${n.id}" needs durationMs >= 0`);
    if (n.type === 'service' && !n.handler) problems.push(`service "${n.id}" needs a handler`);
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

  if (problems.length) throw new ValidationError(`invalid workflow graph:\n- ${problems.join('\n- ')}`);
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
