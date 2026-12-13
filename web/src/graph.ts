import { MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from '../../src/runtime/types';
import { conditionText, type FieldInfo } from './conditions';

export interface WorkflowBody {
  graph: WorkflowGraph;
  screens?: Record<string, string>;
  layout?: Record<string, { x: number; y: number }>;
  /** Notes shown beside steps on the diagram (and in exported pictures); not used when running. */
  notes?: Record<string, string>;
}

export type FlowNode = Node<{ node: WorkflowNode; label: string }>;
export type FlowEdge = Edge<{ edge: WorkflowEdge }>;

/** An arrow at the target end, so the direction of every path is visible. */
export const EDGE_MARKER = { type: MarkerType.ArrowClosed, width: 18, height: 18 } as const;

export const NODE_TYPES: Array<{ type: WorkflowNode['type']; th: string; en: string }> = [
  { type: 'task', th: 'งานของคน', en: 'Human task' },
  { type: 'service', th: 'งานอัตโนมัติ', en: 'Automatic task' },
  { type: 'timer', th: 'รอเวลา', en: 'Timer' },
  { type: 'wait', th: 'รอเหตุการณ์', en: 'Wait for event' },
  { type: 'exclusive', th: 'ทางเลือก/รวมทาง', en: 'Decision / merge' },
  { type: 'parallel', th: 'แยกทำพร้อมกัน', en: 'Parallel split' },
  { type: 'join', th: 'รอรวม', en: 'Join' },
  { type: 'end', th: 'จบ', en: 'End' },
];

export const nodeLabel = (n: WorkflowNode) => {
  const kind = NODE_TYPES.find((t) => t.type === n.type)?.th ?? (n.type === 'start' ? 'เริ่ม' : n.type);
  const title = (n as { label?: string }).label ?? n.id;
  const team = n.type === 'task' && n.assignee ? ` · ${n.assignee}` : '';
  return `${kind}: ${title}${team}`;
};

/** The text on a path: return, default, and the condition in words when the form can read it. */
export const edgeLabel = (e: WorkflowEdge, fields?: Map<string, FieldInfo>, tr: (th: string, en: string) => string = (th) => th) => {
  const cond = e.condition !== undefined ? (conditionText(e.condition, fields, tr) ?? tr('มีเงื่อนไข', 'Has a condition')) : null;
  const parts = [e.return ? (e.onReturn === 'keep_siblings' ? tr('ส่งกลับ (เก็บสาขาอื่น)', 'Send back (keep other branches)') : tr('ส่งกลับ', 'Send back')) : null, e.default ? tr('ค่าเริ่มต้น', 'Default') : cond ? `${tr('ถ้า', 'If')} ${cond}` : null];
  return parts.filter(Boolean).join(' · ') || undefined;
};

export function toFlow(body: WorkflowBody): { nodes: FlowNode[]; edges: FlowEdge[] } {
  const nodes = body.graph.nodes.map((n, i) => ({
    id: n.id,
    position: body.layout?.[n.id] ?? { x: 80 + (i % 4) * 240, y: 60 + Math.floor(i / 4) * 140 },
    data: { node: n, label: nodeLabel(n) },
    className: `wf-node wf-${n.type}`,
    deletable: n.type !== 'start',
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
  }));
  const edges = body.graph.edges.map((e) => ({ id: e.id, source: e.from, target: e.to, label: edgeLabel(e), markerEnd: EDGE_MARKER, data: { edge: e } }));
  return { nodes, edges };
}

export function fromFlow(nodes: FlowNode[], edges: FlowEdge[], screens?: Record<string, string>, projection?: string[], notes?: Record<string, string>): WorkflowBody {
  const ids = new Set(nodes.map((n) => n.id));
  const kept = Object.entries(notes ?? {}).filter(([id, t]) => ids.has(id) && t.trim());
  return {
    graph: {
      nodes: nodes.map((n) => n.data.node),
      edges: edges.map((e) => ({ ...(e.data?.edge ?? {}), id: e.id, from: e.source, to: e.target })),
      ...(projection?.length ? { projection } : {}),
    },
    ...(screens && Object.keys(screens).length ? { screens } : {}),
    layout: Object.fromEntries(nodes.map((n) => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }])),
    ...(kept.length ? { notes: Object.fromEntries(kept) } : {}),
  };
}

export function relabel(e: FlowEdge): FlowEdge {
  return { ...e, label: e.data ? edgeLabel(e.data.edge) : undefined };
}

export function uniqueId(prefix: string, taken: Iterable<string>): string {
  const set = new Set(taken);
  for (let i = 1; ; i++) if (!set.has(`${prefix}_${i}`)) return `${prefix}_${i}`;
}
