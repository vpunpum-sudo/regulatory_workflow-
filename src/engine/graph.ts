import { ValidationError } from './errors.js';
import type { Decision, WorkflowGraph, WorkflowNode } from './types.js';

export function validateGraph(graph: WorkflowGraph): void {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new ValidationError('graph must have nodes and edges arrays');
  }
  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (!node.id) throw new ValidationError('every node needs an id');
    if (ids.has(node.id)) throw new ValidationError(`duplicate node id "${node.id}"`);
    if (!['start', 'task', 'end'].includes(node.type)) {
      throw new ValidationError(`node "${node.id}" has unknown type "${node.type}"`);
    }
    ids.add(node.id);
  }
  const starts = graph.nodes.filter((n) => n.type === 'start');
  if (starts.length !== 1) throw new ValidationError('graph needs exactly one start node');
  if (!graph.nodes.some((n) => n.type === 'end')) throw new ValidationError('graph needs an end node');
  for (const edge of graph.edges) {
    if (!ids.has(edge.from)) throw new ValidationError(`edge from unknown node "${edge.from}"`);
    if (!ids.has(edge.to)) throw new ValidationError(`edge to unknown node "${edge.to}"`);
    if (edge.to === starts[0]!.id) throw new ValidationError('edges cannot lead back to the start node');
    if (edge.on !== undefined && edge.on !== 'approved' && edge.on !== 'rejected') {
      throw new ValidationError(`edge ${edge.from}->${edge.to} has unknown decision "${edge.on}"`);
    }
  }
  for (const node of graph.nodes) {
    if (node.type !== 'end' && !graph.edges.some((e) => e.from === node.id)) {
      throw new ValidationError(`node "${node.id}" has no outgoing edge`);
    }
  }
}

export function startNode(graph: WorkflowGraph): WorkflowNode {
  const node = graph.nodes.find((n) => n.type === 'start');
  if (!node) throw new ValidationError('graph has no start node');
  return node;
}

/** Nodes reached from `fromId`; with a decision, only edges for that decision (or unconditional). */
export function nextNodes(graph: WorkflowGraph, fromId: string, decision?: Decision): WorkflowNode[] {
  return graph.edges
    .filter((e) => e.from === fromId && (e.on === undefined || e.on === decision))
    .map((e) => {
      const node = graph.nodes.find((n) => n.id === e.to);
      if (!node) throw new ValidationError(`edge to unknown node "${e.to}"`);
      return node;
    });
}
