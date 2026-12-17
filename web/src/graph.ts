import { MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from '../../src/runtime/types.js';
import { conditionText, type FieldInfo } from './conditions.js';
import { pruneGroups, type Groups } from './groups.js';

export interface WorkflowBody {
  graph: WorkflowGraph;
  screens?: Record<string, string>;
  layout?: Record<string, { x: number; y: number }>;
  /** Notes shown beside steps on the diagram (and in exported pictures); not used when running. */
  notes?: Record<string, string>;
  /** Named frames around steps that belong together; drawn only, not used when running. */
  groups?: Groups;
}

export type FlowNode = Node<{ node: WorkflowNode; label: string }>;
export type FlowEdge = Edge<{ edge: WorkflowEdge }>;

/** An arrow at the target end, so the direction of every path is visible. */
export const EDGE_MARKER = { type: MarkerType.ArrowClosed, width: 18, height: 18 } as const;

/** What a step looks like and is called: its type, except that an approval is a human task with a decision. */
export type StepKind = WorkflowNode['type'] | 'approval';
export const kindOf = (n: WorkflowNode): StepKind => (n.type === 'task' && n.kind === 'approval' ? 'approval' : n.type);

export interface PaletteItem { key: StepKind; type: WorkflowNode['type']; th: string; en: string }
/** The shapes offered in the palette (FR-WF-12), in the order they are shown. */
export const PALETTE: PaletteItem[] = [
  { key: 'task', type: 'task', th: 'งานของคน', en: 'Human task' },
  { key: 'approval', type: 'task', th: 'อนุมัติ', en: 'Approval' },
  { key: 'service', type: 'service', th: 'งานอัตโนมัติ', en: 'Automatic task' },
  { key: 'notify', type: 'notify', th: 'แจ้งเตือน', en: 'Notification' },
  { key: 'timer', type: 'timer', th: 'รอเวลา', en: 'Timer' },
  { key: 'wait', type: 'wait', th: 'รอเหตุการณ์', en: 'Wait for event' },
  { key: 'subflow', type: 'subflow', th: 'เรียก Workflow ย่อย', en: 'Sub-workflow' },
  { key: 'exclusive', type: 'exclusive', th: 'ทางเลือก/รวมทาง', en: 'Decision / merge' },
  { key: 'parallel', type: 'parallel', th: 'แยกทำพร้อมกัน', en: 'Parallel split' },
  { key: 'join', type: 'join', th: 'รอรวม', en: 'Join' },
  { key: 'end', type: 'end', th: 'จบ', en: 'End' },
];

/** Starting values of a step added from the palette. */
export function newStep(item: PaletteItem, id: string): WorkflowNode {
  switch (item.key) {
    case 'approval': return { id, type: 'task', kind: 'approval' };
    case 'timer': return { id, type: 'timer', durationMs: 86_400_000 };
    case 'join': return { id, type: 'join', policy: 'all' };
    case 'service': return { id, type: 'service', handler: '' };
    case 'wait': return { id, type: 'wait', event: '', correlate: { var: 'input.ref' } };
    case 'notify': return { id, type: 'notify', team: '' };
    case 'subflow': return { id, type: 'subflow', workflow: '' };
    default: return { id, type: item.type } as WorkflowNode;
  }
}

export const nodeLabel = (n: WorkflowNode) => {
  const kind = PALETTE.find((t) => t.key === kindOf(n))?.th ?? (n.type === 'start' ? 'เริ่ม' : n.type);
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
    className: `wf-node wf-${kindOf(n)}`,
    deletable: n.type !== 'start',
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
  }));
  const edges = body.graph.edges.map((e) => ({ id: e.id, source: e.from, target: e.to, label: edgeLabel(e), markerEnd: EDGE_MARKER, data: { edge: e } }));
  return { nodes, edges };
}

export function fromFlow(nodes: FlowNode[], edges: FlowEdge[], screens?: Record<string, string>, projection?: string[], notes?: Record<string, string>, groups?: Groups): WorkflowBody {
  const ids = new Set(nodes.map((n) => n.id));
  const keptGroups = pruneGroups(groups, ids);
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
    ...(Object.keys(keptGroups).length ? { groups: keptGroups } : {}),
  };
}

export function relabel(e: FlowEdge): FlowEdge {
  return { ...e, label: e.data ? edgeLabel(e.data.edge) : undefined };
}

export function uniqueId(prefix: string, taken: Iterable<string>): string {
  const set = new Set(taken);
  for (let i = 1; ; i++) if (!set.has(`${prefix}_${i}`)) return `${prefix}_${i}`;
}
