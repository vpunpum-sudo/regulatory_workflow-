import type { WorkflowEdge, WorkflowNode } from '../../src/runtime/types.js';

/**
 * Swimlane view of a workflow: one column per team, standard flowchart shapes, laid out top to bottom.
 * Nothing here is saved. Lanes come from the teams on the human steps (`assignee`); a step that is not
 * a human step sits in the lane of the step before it (a decision belongs to whoever just decided),
 * so the view always follows the workflow and a copy that renames teams still draws correctly.
 */

export type Shape = 'oval' | 'box' | 'diamond';

/** The lane of human steps that have no team yet. */
export const NO_TEAM = '';

export const SIZE: Record<Shape, { w: number; h: number }> = {
  oval: { w: 130, h: 50 },
  box: { w: 176, h: 66 },
  diamond: { w: 118, h: 92 },
};
export const LANE_HEADER = 44;
export const COL_W = 230;
export const ROW_H = 104;
/** Extra width of a lane that has notes, and the note box inside it. */
export const NOTE_COL = 176;
export const NOTE = { w: 160, h: 72 };

export function shapeOf(type: WorkflowNode['type']): Shape {
  if (type === 'start' || type === 'end') return 'oval';
  if (type === 'exclusive' || type === 'parallel' || type === 'join') return 'diamond';
  return 'box';
}

export interface Lane { key: string; x: number; width: number }
export interface Placed { lane: string; rank: number; x: number; y: number; w: number; h: number; shape: Shape }
export interface SwimlaneLayout {
  lanes: Lane[];
  height: number;
  nodes: Map<string, Placed>;
  /** Paths that go back up the page (loops and returns), drawn so the loop is easy to see. */
  back: Set<string>;
  /** Where the note of a step goes: in a column on the right of its lane, level with the step. */
  notes: Map<string, { x: number; y: number }>;
}

type E = Pick<WorkflowEdge, 'id' | 'from' | 'to' | 'return'>;

export function laneOf(nodes: WorkflowNode[], edges: E[]): Map<string, string> {
  const lane = new Map<string, string>();
  for (const n of nodes) if (n.type === 'task') lane.set(n.id, n.assignee || NO_TEAM);
  const into = new Map<string, string[]>();
  const out = new Map<string, string[]>();
  for (const e of edges) {
    if (e.return) continue;
    into.set(e.to, [...(into.get(e.to) ?? []), e.from]);
    out.set(e.from, [...(out.get(e.from) ?? []), e.to]);
  }
  const fill = (from: Map<string, string[]>) => {
    let changed = false;
    for (const n of nodes) {
      if (lane.has(n.id)) continue;
      const hit = (from.get(n.id) ?? []).find((id) => lane.has(id));
      if (hit !== undefined) { lane.set(n.id, lane.get(hit)!); changed = true; }
    }
    return changed;
  };
  // Steps take the lane of the step before them; only where there is none (the start, say), the one after.
  for (;;) {
    while (fill(into));
    if (!fill(out)) break;
  }
  const first = nodes.find((n) => lane.has(n.id));
  for (const n of nodes) if (!lane.has(n.id)) lane.set(n.id, first ? lane.get(first.id)! : NO_TEAM);
  return lane;
}

/** Row of each step: the longest way to it from the start, ignoring paths that loop back. */
export function ranks(nodes: WorkflowNode[], edges: E[]): { rank: Map<string, number>; back: Set<string> } {
  const ids = new Set(nodes.map((n) => n.id));
  const usable = edges.filter((e) => ids.has(e.from) && ids.has(e.to));
  const out = new Map<string, E[]>();
  for (const e of usable) out.set(e.from, [...(out.get(e.from) ?? []), e]);
  const back = new Set(usable.filter((e) => e.return || e.from === e.to).map((e) => e.id));
  const state = new Map<string, 1 | 2>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const e of out.get(id) ?? []) {
      if (back.has(e.id)) continue;
      const s = state.get(e.to);
      if (s === 1) back.add(e.id);
      else if (s === undefined) visit(e.to);
    }
    state.set(id, 2);
  };
  const order = [...nodes].sort((a, b) => Number(b.type === 'start') - Number(a.type === 'start'));
  for (const n of order) if (!state.has(n.id)) visit(n.id);

  const forward = usable.filter((e) => !back.has(e.id));
  const indeg = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of forward) indeg.set(e.to, indeg.get(e.to)! + 1);
  const rank = new Map(nodes.map((n) => [n.id, 0]));
  const queue = order.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of forward) {
      if (e.from !== id) continue;
      rank.set(e.to, Math.max(rank.get(e.to)!, rank.get(id)! + 1));
      indeg.set(e.to, indeg.get(e.to)! - 1);
      if (indeg.get(e.to) === 0) queue.push(e.to);
    }
  }
  return { rank, back };
}

export function layoutSwimlanes(nodes: WorkflowNode[], edges: E[], noted: Set<string> = new Set()): SwimlaneLayout {
  const lane = laneOf(nodes, edges);
  const { rank, back } = ranks(nodes, edges);
  // Lanes in the order the work first reaches them; steps without a team last.
  const byFlow = [...nodes].sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  const keys = [...new Set(byFlow.map((n) => lane.get(n.id)!))];
  keys.sort((a, b) => Number(a === NO_TEAM) - Number(b === NO_TEAM));

  // Steps of one lane on the same row sit side by side.
  const slot = new Map<string, number>();
  const count = new Map<string, number>();
  for (const n of byFlow) {
    const cell = `${lane.get(n.id)}\u0000${rank.get(n.id)}`;
    slot.set(n.id, count.get(cell) ?? 0);
    count.set(cell, (count.get(cell) ?? 0) + 1);
  }
  const lanes: Lane[] = [];
  let x = 0;
  for (const key of keys) {
    let cols = 1;
    for (const [cell, c] of count) if (cell.startsWith(`${key}\u0000`)) cols = Math.max(cols, c);
    const extra = byFlow.some((n) => noted.has(n.id) && lane.get(n.id) === key) ? NOTE_COL : 0;
    lanes.push({ key, x, width: cols * COL_W + extra });
    x += cols * COL_W + extra;
  }
  const laneX = new Map(lanes.map((l) => [l.key, l.x]));
  const placed = new Map<string, Placed>();
  let rows = 1;
  for (const n of nodes) {
    const shape = shapeOf(n.type);
    const { w, h } = SIZE[shape];
    const r = rank.get(n.id)!;
    rows = Math.max(rows, r + 1);
    placed.set(n.id, {
      lane: lane.get(n.id)!, rank: r, shape, w, h,
      x: laneX.get(lane.get(n.id)!)! + slot.get(n.id)! * COL_W + (COL_W - w) / 2,
      y: LANE_HEADER + 20 + r * ROW_H + (ROW_H - 20 - h) / 2,
    });
  }
  const notes = new Map<string, { x: number; y: number }>();
  const byKey = new Map(lanes.map((l) => [l.key, l]));
  for (const id of noted) {
    const p = placed.get(id);
    if (!p) continue;
    const l = byKey.get(p.lane)!;
    notes.set(id, { x: l.x + l.width - NOTE_COL + (NOTE_COL - NOTE.w) / 2, y: p.y + p.h / 2 - NOTE.h / 2 });
  }
  return { lanes, nodes: placed, back, notes, height: LANE_HEADER + 20 + rows * ROW_H + 20 };
}

/** Which lane a point (the centre of a dragged step) falls in, if any. */
export function laneAt(lanes: Lane[], x: number): Lane | undefined {
  return lanes.find((l) => x >= l.x && x < l.x + l.width);
}

export type Side = 't' | 'r' | 'b' | 'l';

/** True when a step other than the two ends sits in the horizontal strip a path would run along. */
function blocked(from: Placed, to: Placed, others: Iterable<Placed>): boolean {
  const cy = from.y + from.h / 2;
  const x0 = Math.min(from.x + from.w / 2, to.x + to.w / 2);
  const x1 = Math.max(from.x + from.w / 2, to.x + to.w / 2);
  for (const o of others) {
    if (o === from || o === to) continue;
    if (o.x < x1 && o.x + o.w > x0 && o.y < cy + 4 && o.y + o.h > cy - 4) return true;
  }
  return false;
}

/**
 * The sides a path leaves and enters by, so arrows read top to bottom and across lanes. Pass every placed
 * step as `all`, so a path never leaves sideways along a row where another step is in the way.
 */
export function sides(from: Placed, to: Placed, back: boolean, all: Iterable<Placed> = []): { source: Side; target: Side } {
  const fromCx = from.x + from.w / 2;
  const toCx = to.x + to.w / 2;
  if (back) {
    if (from.lane === to.lane && Math.abs(fromCx - toCx) < 1) return { source: 'r', target: 'r' };
    return toCx < fromCx ? { source: 'l', target: 'r' } : { source: 'r', target: 'l' };
  }
  if (from.rank === to.rank) return toCx < fromCx ? { source: 'l', target: 'r' } : { source: 'r', target: 'l' };
  if (Math.abs(fromCx - toCx) < 1) return { source: 'b', target: 't' };
  // Leaving by the side would run through a step on the same row: go down first, then come in from the
  // side of the target, which keeps the path clear of the row above it.
  if (to.rank > from.rank && blocked(from, to, all)) return { source: 'b', target: toCx < fromCx ? 'r' : 'l' };
  return { source: toCx < fromCx ? 'l' : 'r', target: 't' };
}

/**
 * Yes/No on the two ways out of a decision: the way with a condition is "ใช่", the other (default or
 * no condition) is "ไม่ใช่". With more ways out, each keeps its condition text.
 */
export function yesNo(edges: Array<Pick<WorkflowEdge, 'id' | 'from' | 'condition' | 'default' | 'return'>>, decisions: Set<string>): Map<string, 'yes' | 'no'> {
  const out = new Map<string, 'yes' | 'no'>();
  const byFrom = new Map<string, typeof edges>();
  for (const e of edges) if (decisions.has(e.from)) byFrom.set(e.from, [...(byFrom.get(e.from) ?? []), e]);
  for (const list of byFrom.values()) {
    if (list.length !== 2) continue;
    const withCond = list.filter((e) => e.condition !== undefined && !e.default);
    if (withCond.length !== 1) continue;
    for (const e of list) out.set(e.id, e === withCond[0] ? 'yes' : 'no');
  }
  return out;
}

/** "จัดวางอัตโนมัติ" for the free view: columns follow the flow left to right, branches stack downwards. */
export function layeredPositions(nodes: WorkflowNode[], edges: E[]): Record<string, { x: number; y: number }> {
  const { rank } = ranks(nodes, edges);
  const used = new Map<number, number>();
  const out: Record<string, { x: number; y: number }> = {};
  for (const n of [...nodes].sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)) {
    const r = rank.get(n.id)!;
    const row = used.get(r) ?? 0;
    used.set(r, row + 1);
    out[n.id] = { x: 80 + r * 220, y: 60 + row * 130 };
  }
  return out;
}

/** Gap between paths that would otherwise share one segment. */
export const LINE_GAP = 9;

/**
 * Paths that leave or enter one step by the same side would draw on top of each other as a single line.
 * Each gets a small shift along that side (in pixels), ordered so the paths do not cross each other:
 * on the way out the farther target runs nearer the step's outer edge, on the way in the farther source runs lower.
 */
export function spreadPaths(
  items: Array<{ id: string; from: string; to: string; source: Side; target: Side }>,
  nodes: Map<string, Placed>,
): Map<string, { s: number; t: number }> {
  const out = new Map(items.map((i) => [i.id, { s: 0, t: 0 }]));
  const groups = new Map<string, Array<{ id: string; key: number; end: 's' | 't' }>>();
  const cx = (id: string) => { const p = nodes.get(id); return p ? p.x + p.w / 2 : 0; };
  const cy = (id: string) => { const p = nodes.get(id); return p ? p.y + p.h / 2 : 0; };
  for (const i of items) {
    for (const end of ['s', 't'] as const) {
      const at = end === 's' ? i.from : i.to;
      const other = end === 's' ? i.to : i.from;
      const side = end === 's' ? i.source : i.target;
      const horizontal = side === 'l' || side === 'r';
      // Sideways: order by how far the other end is; up and down: by where it is across the page.
      let key: number;
      if (horizontal) {
        const far = Math.abs(cx(other) - cx(at));
        key = end === 's' ? -far : far;
        if (cy(other) < cy(at)) key = -key;
      } else key = cx(other);
      const g = `${at}\u0000${side}`;
      groups.set(g, [...(groups.get(g) ?? []), { id: i.id, key, end }]);
    }
  }
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.key - b.key || a.id.localeCompare(b.id));
    list.forEach((m, k) => { out.get(m.id)![m.end] = (k - (list.length - 1) / 2) * LINE_GAP; });
  }
  return out;
}
