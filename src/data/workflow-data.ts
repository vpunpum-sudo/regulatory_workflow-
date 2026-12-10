/**
 * What data a workflow holds and where it comes from, for design-time checks of mappings and
 * for the Mapping Editor's list of sources. Pure: screens and dictionary are passed in.
 */
import type { WorkflowGraph } from '../runtime/types.js';
import { schemaAt } from '../ui/screen.js';
import type { ScreenDefinition } from '../ui/types.js';
import { dataTypeOf, type DataType } from './checks.js';
import { typeOf } from './expression.js';
import { mappingProblems, type MappingRule } from './mapping.js';

export interface DataSource {
  path: string;
  type: DataType;
  /** Node that produces the value, or "input" for data given at start. */
  from: string;
  /** How: a screen field, a mapping rule or the step's whole output. */
  via: 'start' | 'screen' | 'mapping' | 'output';
}

type Screens = Map<string, Pick<ScreenDefinition, 'nodeId' | 'fields' | 'dataSchema'>>;

/** Every path a mapping may read, with its type. */
export function workflowSources(graph: WorkflowGraph, screens: Screens, dictionary: Map<string, DataType>): DataSource[] {
  const out: DataSource[] = [{ path: 'input', type: 'object', from: 'input', via: 'start' }];
  for (const n of graph.nodes) {
    if (n.type !== 'task' && n.type !== 'service' && n.type !== 'wait') continue;
    const screen = screens.get(n.id);
    let typed = false;
    for (const f of screen?.fields ?? []) {
      if (f.path.split('.')[0] !== n.id) continue; // read-only fields from earlier steps
      const node = schemaAt(screen!.dataSchema, f.path);
      const t = node && dataTypeOf(node);
      if (t) { out.push({ path: f.path, type: t, from: n.id, via: 'screen' }); typed = true; }
    }
    if (!typed) out.push({ path: n.id, type: 'object', from: n.id, via: 'output' });
  }
  // Targets written by any mapping; a rule's type is its own, the dictionary's or what its expression gives.
  const base = new Map(out.map((s) => [s.path, s.type]));
  for (const n of graph.nodes) {
    if (n.type !== 'task' && n.type !== 'service' && n.type !== 'wait') continue;
    for (const r of Array.isArray(n.mapping) ? n.mapping : []) {
      if (typeof r?.target !== 'string') continue;
      const inferred = typeOf(r.expr, base).type;
      const t = r.type ?? dictionary.get(r.target) ?? (inferred === 'unknown' ? 'object' : inferred);
      out.push({ path: r.target, type: t, from: n.id, via: 'mapping' });
    }
  }
  return out;
}

/** Design-time problems with a workflow's mappings and projection. */
export function workflowDataProblems(graph: WorkflowGraph, screens: Screens, dictionary: Map<string, DataType>): string[] {
  const sources = workflowSources(graph, screens, dictionary);
  const types = new Map(sources.map((s) => [s.path, s.type]));
  const reserved = new Set(graph.nodes.map((n) => n.id));
  const problems: string[] = [];
  for (const n of graph.nodes) {
    if (n.type === 'service' && n.input) problems.push(...mappingProblems(`node "${n.id}" input`, n.input, { sources: types, input: true }));
    if ((n.type === 'task' || n.type === 'service' || n.type === 'wait') && n.mapping) {
      problems.push(...mappingProblems(`node "${n.id}" mapping`, n.mapping, { sources: types, dictionary, reserved }));
    }
  }
  for (const p of graph.projection ?? []) {
    if (!types.has(p)) problems.push(`projection "${p}": no step produces this path`);
  }
  return problems;
}

/** The graph a release runs: mapping rules without a type take their target's dictionary type. */
export function withDictionaryTypes(graph: WorkflowGraph, dictionary: Map<string, DataType>): WorkflowGraph {
  const typed = (rules: MappingRule[] | undefined) =>
    rules?.map((r) => (r.type || !dictionary.has(r.target) ? r : { ...r, type: dictionary.get(r.target)! }));
  return {
    ...graph,
    nodes: graph.nodes.map((n) => (n.type === 'task' || n.type === 'service' || n.type === 'wait') && n.mapping ? { ...n, mapping: typed(n.mapping) } : n),
  };
}
