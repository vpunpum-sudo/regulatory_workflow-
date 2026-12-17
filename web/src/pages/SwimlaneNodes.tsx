import { BaseEdge, Handle, Position, getSmoothStepPath, type EdgeProps, type EdgeTypes, type NodeProps, type NodeTypes } from '@xyflow/react';
import { KindGlyph } from '../kind-glyph';
import type { Shape } from '../swimlane';

export interface ShapeData extends Record<string, unknown> {
  shape: Shape;
  kind: string;
  title: string;
  sub?: string;
  /** Progress of one item through the workflow (tracking view): finished, or where it is now. */
  state?: 'done' | 'current';
  /** Items waiting at this step (tracking view), and how many of them are late. */
  count?: number;
  late?: number;
  /** How long this item spent at the step (tracking view), already formatted; `slow` marks the slowest. */
  time?: string;
  slow?: boolean;
}
export interface LaneData extends Record<string, unknown> { name: string; empty?: boolean }

const SIDES = [
  { id: 't', pos: Position.Top },
  { id: 'r', pos: Position.Right },
  { id: 'b', pos: Position.Bottom },
  { id: 'l', pos: Position.Left },
] as const;

/** One handle per side; connections may start or end at any of them (loose mode). */
function Handles() {
  return <>{SIDES.map((s) => <Handle key={s.id} id={s.id} type="source" position={s.pos} className="sl-handle" />)}</>;
}

function ShapeNode({ data }: NodeProps) {
  const d = data as ShapeData;
  return (
    <div className={`sl-shape sl-${d.shape} sl-kind-${d.kind}${d.state ? ` sl-state-${d.state}` : ''}`} title={d.sub ? `${d.title} · ${d.sub}` : d.title}>
      {d.shape === 'diamond' && (
        <svg className="sl-diamond-bg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon points="50,2 98,50 50,98 2,50" />
        </svg>
      )}
      {d.shape === 'box' && <KindGlyph kind={d.kind} size={14} className="sl-glyph" />}
      <div className="sl-text">
        <span className="sl-title">{d.title}</span>
        {d.sub && <span className="sl-sub">{d.sub}</span>}
      </div>
      {d.count !== undefined && d.count > 0 && <span className={`sl-count${d.late ? ' late' : ''}`} title={d.late ? `${d.count} (${d.late} late)` : String(d.count)}>{d.count}</span>}
      {d.time && <span className={`sl-time${d.slow ? ' slow' : ''}`}>⏱ {d.time}</span>}
      {d.state === 'done' && <span className="sl-check" aria-hidden="true">✓</span>}
      <Handles />
    </div>
  );
}

function LaneNode({ data }: NodeProps) {
  const d = data as LaneData;
  return (
    <div className={`sl-lane${d.empty ? ' sl-lane-none' : ''}`}>
      <div className="sl-lane-head">{d.name}</div>
    </div>
  );
}

export interface GroupData extends Record<string, unknown> { name: string; color: string; selected?: boolean }

/** A named frame behind a set of steps. Only its title bar takes clicks, so the steps and paths under it stay usable. */
function GroupNode({ data }: NodeProps) {
  const d = data as GroupData;
  return (
    <div className={`wf-group wf-group-${d.color}${d.selected ? ' sel' : ''}`}>
      <div className="wf-group-head" title={d.name}>{d.name}</div>
    </div>
  );
}

export interface NoteData extends Record<string, unknown> { text: string }

/** A note beside a step, as on paper flowcharts. Clicking it selects the step. */
function NoteNode({ data }: NodeProps) {
  return <div className="sl-note">{(data as NoteData).text}</div>;
}

export const SWIMLANE_NODE_TYPES: NodeTypes = { shape: ShapeNode, lane: LaneNode, note: NoteNode, frame: GroupNode };

/**
 * Step-shaped path like React Flow's "smoothstep", with the two ends shifted along their side (`data.shift`)
 * so paths sharing a side run side by side instead of on top of each other.
 */
function LaneEdge(p: EdgeProps) {
  const shift = (p.data as { shift?: { s: number; t: number } } | undefined)?.shift ?? { s: 0, t: 0 };
  const move = (pos: Position, x: number, y: number, d: number) => (pos === Position.Left || pos === Position.Right ? { x, y: y + d } : { x: x + d, y });
  const a = move(p.sourcePosition, p.sourceX, p.sourceY, shift.s);
  const b = move(p.targetPosition, p.targetX, p.targetY, shift.t);
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX: a.x, sourceY: a.y, sourcePosition: p.sourcePosition, targetX: b.x, targetY: b.y, targetPosition: p.targetPosition,
    borderRadius: 8, offset: 24 + Math.abs(shift.s) + Math.abs(shift.t),
  });
  return <BaseEdge id={p.id} path={path} labelX={labelX} labelY={labelY} label={p.label} labelStyle={p.labelStyle} labelShowBg={p.labelShowBg}
    labelBgStyle={p.labelBgStyle} labelBgPadding={p.labelBgPadding} labelBgBorderRadius={p.labelBgBorderRadius}
    markerEnd={p.markerEnd} markerStart={p.markerStart} style={p.style} interactionWidth={p.interactionWidth} />;
}

export const SWIMLANE_EDGE_TYPES: EdgeTypes = { lane: LaneEdge };
