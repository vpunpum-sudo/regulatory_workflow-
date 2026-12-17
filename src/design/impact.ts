/**
 * Impact analysis (Phase 5, AT-20): what a change to a workflow, or to a screen it uses, breaks or
 * asks for, before anyone approves it. Deterministic and pure: the same two designs always give the
 * same report. No AI is involved; the AI path uses this report as one more check.
 *
 * The question asked at every step is "which data is certain to exist here?". A step's data exists
 * when the step is certain to have run before: on every path from start (paths through a join that
 * waits for all branches count every branch). Return edges are left out: data that only arrives
 * after a send-back is not certain.
 */
import { diffGraphs, describeDiff, type GraphDiff } from '../ai/changeset.js';
import { sourcesOf } from '../data/expression.js';
import type { WorkflowGraph, WorkflowNode } from '../runtime/types.js';
import type { FieldDef } from '../ui/types.js';

export interface ScreenLike {
  nodeId: string;
  fields: FieldDef[];
}

export interface Design {
  graph: WorkflowGraph;
  /** Node id → screen shown at that node. */
  screens: Map<string, ScreenLike>;
  /** Node id → screen artifact key, for the report. */
  screenKeys?: Record<string, string>;
}

export type ImpactWhere = 'screen' | 'mapping' | 'input' | 'condition' | 'projection';

export interface ImpactItem {
  severity: 'broken' | 'suggestion';
  where: ImpactWhere;
  nodeId: string;
  screen?: string;
  path: string;
  message: string;
  /** Paths certain to exist at that step that could replace a broken read (same name or dictionary key). */
  candidates?: string[];
  /** For a suggestion to add a field: the step whose screen showed it. */
  from?: string;
}

export interface ScreenImpact {
  nodeId: string;
  screen: string;
  status: 'unchanged' | 'affected' | 'added' | 'removed';
}

export interface ImpactReport {
  diff: GraphDiff;
  /** The graph change in words (the same lines the reviewer already sees). */
  changes: string[];
  /** Problems this change causes, and what to add. Problems that existed before are not repeated. */
  items: ImpactItem[];
  screens: ScreenImpact[];
  /** Per step, the steps whose data is certain to exist there, before and after. */
  upstream: Record<string, { before: string[]; after: string[] }>;
}

const WORK = new Set(['task', 'service', 'wait', 'subflow']);

/** For each node, the nodes certain to have completed before it (not counting itself). */
export function certainUpstream(graph: WorkflowGraph): Map<string, Set<string>> {
  const ids = graph.nodes.map((n) => n.id);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const preds = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const e of graph.edges) if (!e.return && preds.has(e.to) && byId.has(e.from)) preds.get(e.to)!.push(e.from);
  const all = new Set(ids);
  const start = graph.nodes.find((n) => n.type === 'start')?.id;
  const out = new Map<string, Set<string>>(ids.map((id) => [id, id === start ? new Set<string>() : new Set(all)]));
  for (let changed = true, rounds = 0; changed && rounds < ids.length + 2; rounds++) {
    changed = false;
    for (const id of ids) {
      if (id === start) continue;
      const ps = preds.get(id)!;
      const node = byId.get(id)!;
      const sets = ps.map((p) => new Set([...out.get(p)!, p]));
      let next: Set<string>;
      if (!sets.length) next = new Set(); // unreachable: nothing is certain
      else if (node.type === 'join' && (node as { policy?: string }).policy !== 'n_of_m') next = new Set(sets.flatMap((s) => [...s]));
      else next = sets.reduce((a, s) => new Set([...a].filter((x) => s.has(x))));
      const cur = out.get(id)!;
      if (next.size !== cur.size || [...next].some((x) => !cur.has(x))) { out.set(id, next); changed = true; }
    }
  }
  return out;
}

interface Read { where: ImpactWhere; nodeId: string; path: string; field?: FieldDef; key: string }

/** Every path the design reads, and where. */
function reads(d: Design): Read[] {
  const out: Read[] = [];
  const add = (where: ImpactWhere, nodeId: string, paths: Iterable<string>, field?: FieldDef, tag = '') => {
    for (const path of paths) out.push({ where, nodeId, path, field, key: `${where}|${nodeId}|${path}|${tag}` });
  };
  for (const n of d.graph.nodes) {
    const screen = d.screens.get(n.id);
    for (const f of screen?.fields ?? []) {
      if (f.path.split('.')[0] !== n.id) add('screen', n.id, [f.path], f, 'field');
      const extra = [f.visibleWhen, typeof f.required === 'object' ? f.required : undefined, f.config?.expression];
      add('screen', n.id, extra.flatMap((x) => (x === undefined ? [] : sourcesOf(x))), f, `rule:${f.path}`);
    }
    if (n.type === 'service' && Array.isArray(n.input)) add('input', n.id, n.input.flatMap((r) => sourcesOf(r.expr)));
    if (WORK.has(n.type) && Array.isArray((n as { mapping?: unknown[] }).mapping)) {
      add('mapping', n.id, ((n as { mapping: Array<{ expr: unknown }> }).mapping).flatMap((r) => sourcesOf(r.expr)));
    }
  }
  for (const e of d.graph.edges) if (e.condition !== undefined) add('condition', e.from, sourcesOf(e.condition), undefined, e.id);
  for (const p of d.graph.projection ?? []) add('projection', '', [p]);
  return out;
}

/** Who writes a path: the node it is named after, or the steps whose mapping targets it. */
function producers(d: Design, path: string): string[] {
  const graph = d.graph;
  const head = path.split('.')[0]!;
  if (head === 'input') return ['input'];
  if (graph.nodes.some((n) => n.id === head)) {
    // A step with a screen produces only the fields on it; other steps produce their whole output.
    const own = d.screens.get(head)?.fields.filter((f) => f.path.split('.')[0] === head);
    const near = (a: string, b: string) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
    return !own || path === head || own.some((f) => near(f.path, path)) ? [head] : [];
  }
  const out: string[] = [];
  for (const n of graph.nodes) {
    const rules = (n as { mapping?: Array<{ target?: string }> }).mapping;
    if (Array.isArray(rules) && rules.some((r) => typeof r.target === 'string' && (r.target === path || path.startsWith(`${r.target}.`) || r.target.startsWith(`${path}.`)))) out.push(n.id);
  }
  return out;
}

/** Is the path certain to exist when it is read at this node? */
function available(d: Design, up: Map<string, Set<string>>, r: Read): boolean {
  const ps = producers(d, r.path);
  if (ps.includes('input')) return true;
  if (r.where === 'projection') return ps.length > 0;
  // A step's own output is there for its mapping and its outgoing conditions (and its own screen).
  const here = new Set(up.get(r.nodeId) ?? []);
  if (r.where === 'mapping' || r.where === 'condition' || r.where === 'screen') here.add(r.nodeId);
  return ps.some((p) => here.has(p));
}

/** Paths certain to exist at a node, from screens (fields of earlier steps) and mappings. */
function pathsAt(d: Design, up: Map<string, Set<string>>, nodeId: string): Array<{ path: string; field?: FieldDef }> {
  const here = up.get(nodeId) ?? new Set();
  const out: Array<{ path: string; field?: FieldDef }> = [];
  for (const id of here) {
    for (const f of d.screens.get(id)?.fields ?? []) if (f.path.split('.')[0] === id) out.push({ path: f.path, field: f });
    const n = d.graph.nodes.find((x) => x.id === id) as { mapping?: Array<{ target?: string }> } | undefined;
    for (const r of n?.mapping ?? []) if (typeof r.target === 'string') out.push({ path: r.target });
  }
  return out;
}

const leaf = (p: string) => p.split('.').at(-1)!;

const WHERE_TH: Record<ImpactWhere, string> = {
  screen: 'หน้าจอ', mapping: 'Mapping', input: 'ข้อมูลส่งเข้า Service', condition: 'เงื่อนไขเส้นทาง', projection: 'Projection',
};

/** Screens bound to nodes the graph no longer has are not part of the design. */
function bound(d: Design): Design {
  const ids = new Set(d.graph.nodes.map((n) => n.id));
  return { ...d, screens: new Map([...d.screens].filter(([id]) => ids.has(id))) };
}

export function analyzeImpact(beforeDesign: Design | null, afterDesign: Design): ImpactReport {
  const prev = bound(beforeDesign ?? { graph: { nodes: [], edges: [] }, screens: new Map() });
  const after = bound(afterDesign);
  const upB = certainUpstream(prev.graph);
  const upA = certainUpstream(after.graph);
  const diff = diffGraphs(prev.graph, after.graph);
  const screenKey = (d: Design, id: string) => d.screenKeys?.[id] ?? id;

  // Broken reads: missing after the change but fine before (or new reads that are missing).
  const okBefore = new Set(reads(prev).filter((r) => available(prev, upB, r)).map((r) => r.key));
  const existedBefore = new Set(reads(prev).map((r) => r.key));
  const items: ImpactItem[] = [];
  const seen = new Set<string>();
  for (const r of reads(after)) {
    if (available(after, upA, r)) continue;
    if (existedBefore.has(r.key) && !okBefore.has(r.key)) continue; // already broken before: not this change's doing
    const id = `${r.where}|${r.nodeId}|${r.path}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const ps = producers(after, r.path);
    const at = r.where === 'projection' ? '' : `${r.where === 'screen' ? '' : ' '}ของขั้นตอน ${r.nodeId}`;
    const head = r.path.split('.')[0]!;
    const why = ps.length > 0 ? `ขั้นตอน ${ps.join(', ')} ไม่ได้ทำก่อนถึงขั้นตอนนี้ทุกครั้ง`
      : after.screens.has(head) ? `หน้าจอของขั้นตอน ${head} ไม่มีช่องนี้แล้ว`
        : 'ไม่มีขั้นตอนใดสร้างข้อมูลนี้แล้ว';
    const candidates = r.where === 'projection' ? [] : pathsAt(after, upA, r.nodeId)
      .filter((c) => c.path !== r.path && (leaf(c.path) === leaf(r.path) || (r.field?.dictionaryKey && c.field?.dictionaryKey === r.field.dictionaryKey)))
      .map((c) => c.path);
    items.push({
      severity: 'broken', where: r.where, nodeId: r.nodeId, path: r.path,
      ...(r.where === 'screen' ? { screen: screenKey(after, r.nodeId) } : {}),
      message: `${WHERE_TH[r.where]}${at} อ่าน ${r.path} แต่${why}`,
      ...(candidates.length ? { candidates: [...new Set(candidates)] } : {}),
    });
  }

  // A step that a node used to come after, and no longer does: what its screen showed may now be
  // missing from the node's screen (Scenario D: C takes over B's review, so C needs what B saw).
  for (const n of after.graph.nodes) {
    const screen = after.screens.get(n.id);
    if (!screen || !upB.has(n.id)) continue;
    const lost = [...upB.get(n.id)!].filter((id) => !upA.get(n.id)?.has(id) && id !== n.id);
    const shown = new Set(screen.fields.map((f) => f.path));
    for (const gone of lost) {
      for (const f of prev.screens.get(gone)?.fields ?? []) {
        if (f.path.split('.')[0] === gone || shown.has(f.path)) continue;
        if (!available(after, upA, { where: 'screen', nodeId: n.id, path: f.path, key: '' })) continue;
        items.push({
          severity: 'suggestion', where: 'screen', nodeId: n.id, screen: screenKey(after, n.id), path: f.path, from: gone,
          message: `หน้าจอที่ขั้นตอน ${n.id} ควรเพิ่มช่อง ${f.path} (${f.label.th}) ซึ่งขั้นตอน ${gone} เคยเห็นก่อนส่งต่อ`,
        });
      }
    }
  }

  const affected = new Set(items.filter((i) => i.where === 'screen').map((i) => i.nodeId));
  const screens: ScreenImpact[] = [];
  for (const [id] of after.screens) {
    const was = prev.screens.get(id);
    const now = after.screens.get(id)!;
    const status = !was ? 'added' : affected.has(id) || JSON.stringify(was) !== JSON.stringify(now) ? 'affected' : 'unchanged';
    screens.push({ nodeId: id, screen: screenKey(after, id), status });
  }
  for (const [id] of prev.screens) if (!after.screens.has(id)) screens.push({ nodeId: id, screen: screenKey(prev, id), status: 'removed' });
  screens.sort((a, b) => a.nodeId.localeCompare(b.nodeId));

  const upstream: ImpactReport['upstream'] = {};
  const work = (g: WorkflowGraph) => g.nodes.filter((n: WorkflowNode) => WORK.has(n.type)).map((n) => n.id);
  for (const id of new Set([...work(prev.graph), ...work(after.graph)])) {
    const only = (s?: Set<string>) => [...(s ?? [])].filter((x) => WORK.has(after.graph.nodes.find((n) => n.id === x)?.type ?? prev.graph.nodes.find((n) => n.id === x)?.type ?? '')).sort();
    upstream[id] = { before: only(upB.get(id)), after: only(upA.get(id)) };
  }
  return { diff, changes: describeDiff(diff), items, screens, upstream };
}
