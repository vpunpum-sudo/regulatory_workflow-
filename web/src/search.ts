import type { WorkflowNode } from '../../src/runtime/types.js';

/** The words a step can be found by: its id, name, team, handler, event, called workflow and its note. */
export function searchText(n: WorkflowNode, note = ''): string {
  const x = n as unknown as Record<string, unknown>;
  return [n.id, x.label, x.assignee, x.team, x.handler, x.event, x.workflow, x.outcome, note]
    .filter((v): v is string => typeof v === 'string' && v !== '')
    .join(' ')
    .toLowerCase();
}

/** Ids of the steps that contain every word of the query, in the diagram's order. An empty query finds nothing. */
export function searchSteps(nodes: WorkflowNode[], notes: Record<string, string>, query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return nodes.filter((n) => {
    const text = searchText(n, notes[n.id]);
    return words.every((w) => text.includes(w));
  }).map((n) => n.id);
}
