import { useMemo } from 'react';
import { Background, ConnectionMode, Controls, ReactFlow } from '@xyflow/react';
import type { WorkflowEdge, WorkflowNode } from '../../../src/runtime/types';
import { useT } from '../locale';
import { NO_TEAM, layoutSwimlanes, sides, spreadPaths, yesNo } from '../swimlane';
import { SWIMLANE_EDGE_TYPES, SWIMLANE_NODE_TYPES, type ShapeData } from './SwimlaneNodes';
import { shapeData } from './Builder';

/**
 * The workflow in team lanes, read-only, for the tracking page: the steps an item has finished are
 * ticked, the step it is at now is highlighted, and the paths it took are drawn heavier. Drawn with
 * the same layout and shapes as the Designer's team-lane view.
 */

export interface FlowView {
  nodes: Array<{ id: string; type: string; label?: string; assignee?: string; outcome?: string; durationMs?: number }>;
  edges: Array<{ id: string; from: string; to: string; condition?: unknown; default?: boolean; return?: boolean }>;
  active: string[];
  done: string[];
  taken: string[];
}

/** Optional per-step numbers (the workflow overview): items waiting, and how many are late. */
export type StepCounts = Map<string, { count: number; late: number }>;

/** Optional per-step time spent by one item, already formatted; `slow` is the slowest step. */
export type StepTimes = Map<string, { text: string; slow?: boolean }>;

export function FlowProgress({ flow, counts, times, height = 420, onStep, picked }: { flow: Pick<FlowView, 'nodes' | 'edges'> & Partial<FlowView>; counts?: StepCounts; times?: StepTimes; height?: number; onStep?: (nodeId: string) => void; picked?: string | null }) {
  const tr = useT();
  const nodes = flow.nodes as unknown as WorkflowNode[];
  const edges = flow.edges as unknown as WorkflowEdge[];
  const layout = useMemo(() => layoutSwimlanes(nodes, edges), [flow.nodes, flow.edges]);
  const answers = useMemo(() => yesNo(edges, new Set(nodes.filter((n) => n.type === 'exclusive').map((n) => n.id))), [flow.edges]);
  const active = new Set(flow.active ?? []);
  const done = new Set(flow.done ?? []);
  const taken = new Set(flow.taken ?? []);
  const none = tr('ยังไม่ระบุทีม', 'No team set');

  const rfNodes = useMemo(() => {
    const bg = layout.lanes.map((l) => ({
      id: `lane:${l.key}`, type: 'lane', position: { x: l.x, y: 0 }, width: l.width, height: layout.height,
      data: { name: l.key === NO_TEAM ? none : l.key, empty: l.key === NO_TEAM }, draggable: false, selectable: false, zIndex: -1,
    }));
    const shapes = nodes.map((n) => {
      const p = layout.nodes.get(n.id)!;
      const state = active.has(n.id) ? 'current' : done.has(n.id) ? 'done' : undefined;
      const c = counts?.get(n.id);
      const tm = times?.get(n.id);
      const data: ShapeData = { ...shapeData(n, edges, answers, new Map(), tr), ...(state ? { state } : {}), ...(c ? { count: c.count, late: c.late } : {}), ...(tm ? { time: tm.text, slow: tm.slow } : {}) };
      return { id: n.id, type: 'shape', position: { x: p.x, y: p.y }, width: p.w, height: p.h, data, draggable: false,
        className: `sl-node${state === 'current' ? ' sl-current' : ''}${picked === n.id ? ' selected' : ''}` };
    });
    return [...bg, ...shapes];
  }, [layout, flow.active, flow.done, counts, times, picked, tr('th', 'en')]);

  const rfEdges = useMemo(() => {
    const all = [...layout.nodes.values()];
    const routed = edges.flatMap((e) => {
      const a = layout.nodes.get(e.from);
      const b = layout.nodes.get(e.to);
      return a && b ? [{ e, id: e.id, from: e.from, to: e.to, ...sides(a, b, layout.back.has(e.id), all) }] : [];
    });
    const shifts = spreadPaths(routed, layout.nodes);
    return routed.map(({ e, ...s }) => {
    const yn = answers.get(e.id);
    const cls = [yn ? `sl-${yn}` : '', e.return ? 'sl-return' : '', taken.has(e.id) ? 'sl-taken' : ''].filter(Boolean).join(' ');
    return { id: e.id, source: e.from, target: e.to, type: 'lane', sourceHandle: s.source, targetHandle: s.target, data: { shift: shifts.get(e.id) },
      className: cls, ...(yn ? { label: yn === 'yes' ? tr('ใช่', 'Yes') : tr('ไม่ใช่', 'No'), zIndex: 1 } : {}) };
    });
  }, [layout, flow.taken, tr('th', 'en')]);

  return (
    <div className="flow-progress" style={{ height }} aria-label={tr('ตำแหน่งของงานใน Flow', 'Where the item is in the flow')}>
      <ReactFlow key={`${layout.height}-${flow.nodes.length}`} className="swimlanes" nodes={rfNodes as never} edges={rfEdges as never} nodeTypes={SWIMLANE_NODE_TYPES} edgeTypes={SWIMLANE_EDGE_TYPES}
        connectionMode={ConnectionMode.Loose} nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}
        onNodeClick={onStep ? (_, n) => { if (!n.id.startsWith('lane:')) onStep(n.id); } : undefined}
        fitView fitViewOptions={{ padding: 0.06, maxZoom: 1 }} minZoom={0.2} proOptions={{ hideAttribution: true }}>
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
