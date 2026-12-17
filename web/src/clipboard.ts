import type { WorkflowEdge, WorkflowNode } from '../../src/runtime/types.js';
import { EDGE_MARKER, edgeLabel, kindOf, nodeLabel, uniqueId, type FlowEdge, type FlowNode } from './graph.js';

/** Steps copied from a diagram: with the paths between them, where they were, and what hangs on them. */
export interface Clip {
  nodes: Array<{ node: WorkflowNode; x: number; y: number; note?: string; screen?: string }>;
  edges: WorkflowEdge[];
}

/** Steps that cannot be copied: a workflow has exactly one start. */
export const copyable = (n: { data: { node: WorkflowNode } }) => n.data.node.type !== 'start';

/** The selected steps and the paths that run between two of them. A path to a step outside the selection is left behind. */
export function copySelection(nodes: FlowNode[], edges: FlowEdge[], ids: Set<string>, notes: Record<string, string>, screens: Record<string, string>): Clip {
  const picked = nodes.filter((n) => ids.has(n.id) && copyable(n));
  const keep = new Set(picked.map((n) => n.id));
  return {
    nodes: picked.map((n) => ({
      node: structuredClone(n.data.node), x: n.position.x, y: n.position.y,
      ...(notes[n.id] ? { note: notes[n.id] } : {}), ...(screens[n.id] ? { screen: screens[n.id] } : {}),
    })),
    edges: edges.filter((e) => keep.has(e.source) && keep.has(e.target)).map((e) => structuredClone({ ...(e.data?.edge ?? { id: e.id, from: e.source, to: e.target }), id: e.id, from: e.source, to: e.target })),
  };
}

/** `review_2` → `review`: a copy is numbered from the step's own name, not stacked as `review_2_1`. */
const baseOf = (id: string) => id.replace(/_\d+$/, '') || id;

export interface Pasted { nodes: FlowNode[]; edges: FlowEdge[]; notes: Record<string, string>; screens: Record<string, string> }

/** New steps and paths from a clip, with fresh ids that do not clash with `takenNodes` / `takenEdges`, moved by `offset`. */
export function pasteClip(clip: Clip, takenNodes: Iterable<string>, takenEdges: Iterable<string>, offset: { x: number; y: number }): Pasted {
  const nodeIds = new Set(takenNodes);
  const idMap = new Map<string, string>();
  const out: Pasted = { nodes: [], edges: [], notes: {}, screens: {} };
  for (const c of clip.nodes) {
    if (c.node.type === 'start') continue;
    const id = uniqueId(baseOf(c.node.id), nodeIds);
    nodeIds.add(id);
    idMap.set(c.node.id, id);
    const node = { ...structuredClone(c.node), id } as WorkflowNode;
    out.nodes.push({ id, position: { x: c.x + offset.x, y: c.y + offset.y }, data: { node, label: nodeLabel(node) }, className: `wf-node wf-${kindOf(node)}`, selected: true, sourcePosition: 'right', targetPosition: 'left' } as FlowNode);
    if (c.note) out.notes[id] = c.note;
    if (c.screen) out.screens[id] = c.screen;
  }
  const edgeIds = new Set(takenEdges);
  for (const e of clip.edges) {
    const from = idMap.get(e.from);
    const to = idMap.get(e.to);
    if (!from || !to) continue;
    const id = uniqueId('e', edgeIds);
    edgeIds.add(id);
    const edge = { ...structuredClone(e), id, from, to };
    out.edges.push({ id, source: from, target: to, label: edgeLabel(edge), markerEnd: EDGE_MARKER, data: { edge } } as FlowEdge);
  }
  return out;
}

const KEY = 'builder.clipboard';

/** Kept in the browser so a copy can be pasted into another workflow's draft too. */
export function saveClip(clip: Clip | null): void {
  try { if (clip) localStorage.setItem(KEY, JSON.stringify(clip)); else localStorage.removeItem(KEY); } catch { /* storage blocked: the copy lives only in this page */ }
}
export function loadClip(): Clip | null {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Clip | null;
    return c && Array.isArray(c.nodes) && c.nodes.length && Array.isArray(c.edges) ? c : null;
  } catch { return null; }
}
