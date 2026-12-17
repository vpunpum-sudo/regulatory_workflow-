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
  /** The screen field's Thai label, for pickers in the Builder. */
  label?: string;
  /** The values a screen field offers (a select's options or the schema's enum), for condition pickers. */
  options?: Array<{ value: string | number | boolean; label: string }>;
}

/** A field's fixed choices: its select options, else its schema enum. */
function fieldOptions(config: Record<string, unknown> | undefined, schema: { enum?: unknown[] } | null | undefined): DataSource['options'] {
  const scalar = (v: unknown): v is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof v);
  const raw = Array.isArray(config?.options) ? config!.options as unknown[] : null;
  if (raw) {
    const opts = raw.flatMap((o) => {
      if (scalar(o)) return [{ value: o, label: String(o) }];
      const r = o as { value?: unknown; label?: unknown };
      if (!r || !scalar(r.value)) return [];
      const label = typeof r.label === 'string' ? r.label : (r.label as { th?: string } | undefined)?.th ?? String(r.value);
      return [{ value: r.value, label }];
    });
    if (opts.length) return opts;
  }
  const en = Array.isArray(schema?.enum) ? schema!.enum.filter(scalar) : [];
  return en.length ? en.map((v) => ({ value: v, label: String(v) })) : undefined;
}

type Screens = Map<string, Pick<ScreenDefinition, 'nodeId' | 'fields' | 'dataSchema'>>;

/** Every path a mapping may read, with its type. */
export function workflowSources(graph: WorkflowGraph, screens: Screens, dictionary: Map<string, DataType>): DataSource[] {
  const out: DataSource[] = [{ path: 'input', type: 'object', from: 'input', via: 'start' }];
  for (const n of graph.nodes) {
    if (n.type !== 'task' && n.type !== 'service' && n.type !== 'wait' && n.type !== 'subflow') continue;
    const screen = screens.get(n.id);
    let typed = false;
    for (const f of screen?.fields ?? []) {
      if (f.path.split('.')[0] !== n.id) continue; // read-only fields from earlier steps
      const node = schemaAt(screen!.dataSchema, f.path);
      const t = node && dataTypeOf(node);
      if (t) {
        const options = fieldOptions(f.config, node as { enum?: unknown[] });
        out.push({ path: f.path, type: t, from: n.id, via: 'screen', ...(f.label?.th ? { label: f.label.th } : {}), ...(options ? { options } : {}) });
        typed = true;
      }
    }
    if (!typed && n.type === 'task' && n.kind === 'approval') {
      // An approval without a designed screen asks for a decision and a comment.
      out.push({ path: `${n.id}.decision`, type: 'string', from: n.id, via: 'screen', label: 'ผลการพิจารณา', options: [{ value: 'approved', label: 'อนุมัติ' }, { value: 'rejected', label: 'ไม่อนุมัติ' }] });
      out.push({ path: `${n.id}.comment`, type: 'string', from: n.id, via: 'screen', label: 'ความเห็น' });
    } else if (!typed) out.push({ path: n.id, type: 'object', from: n.id, via: 'output' });
  }
  // Targets written by any mapping; a rule's type is its own, the dictionary's or what its expression gives.
  const base = new Map(out.map((s) => [s.path, s.type]));
  for (const n of graph.nodes) {
    if (n.type !== 'task' && n.type !== 'service' && n.type !== 'wait' && n.type !== 'subflow') continue;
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
    if ((n.type === 'service' || n.type === 'subflow') && n.input) problems.push(...mappingProblems(`node "${n.id}" input`, n.input, { sources: types, input: true }));
    if ((n.type === 'task' || n.type === 'service' || n.type === 'wait' || n.type === 'subflow') && n.mapping) {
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
    nodes: graph.nodes.map((n) => (n.type === 'task' || n.type === 'service' || n.type === 'wait' || n.type === 'subflow') && n.mapping ? { ...n, mapping: typed(n.mapping) } : n),
  };
}
