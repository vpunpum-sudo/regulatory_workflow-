/**
 * Data mapping (FR-DM-03/04/05/07/09): rules that write values into instance data, each
 * computed by an expression over the data earlier steps produced.
 *
 * - A step (task or service) may carry `mapping`: applied after its output is stored under the
 *   node id. Targets are dotted paths outside any node's own output, e.g. `customer.phone`.
 * - A service step may carry `input`: the handler then receives only the object those rules
 *   build, not the whole instance data.
 *
 * Checked at design time (operators, sources, types) and again at run time (types, required,
 * conflicts). Pure: the database side lives in the execution backend.
 */
import { ValidationError } from '../engine/errors.js';
import type { DataType } from './checks.js';
import { assignable, hasType, run, sourcesOf, typeOf } from './expression.js';

export type OnConflict = 'overwrite' | 'keep' | 'fail';

export interface MappingRule {
  /** Dotted path written, e.g. `customer.phone`. */
  target: string;
  /** JSON Logic expression evaluated against instance data. */
  expr: unknown;
  /** Type the value must have; defaults to the Data Dictionary type of the target. */
  type?: DataType;
  /** Fail the step when the value is missing (null). Otherwise a missing value writes nothing. */
  required?: boolean;
  /** When the target already holds a different value (FR-DM-09). Default overwrite. */
  onConflict?: OnConflict;
}

export const PATH = /^[a-z][a-z0-9_]{0,62}(\.[a-z][a-z0-9_]{0,62}){0,4}$/;

export function getPath(data: unknown, path: string): unknown {
  let cur = data;
  for (const k of path.split('.')) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

/** Copy of `data` with `value` at `path`, creating objects on the way. */
export function setPath(data: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const [head, ...rest] = path.split('.');
  if (!rest.length) return { ...data, [head!]: value };
  const child = data[head!];
  const obj = child && typeof child === 'object' && !Array.isArray(child) ? (child as Record<string, unknown>) : {};
  return { ...data, [head!]: setPath(obj, rest.join('.'), value) };
}

export interface MappingContext {
  /** Types of the data the rules may read, by dotted path; null skips source and type checks. */
  sources: Map<string, DataType> | null;
  /** Data Dictionary types, by key: a target that is a dictionary key takes its type. */
  dictionary?: Map<string, DataType>;
  /** Top-level keys no rule may write (node ids: each holds its step's own output). */
  reserved?: Set<string>;
  /** Input rules build the handler's input, so their targets are free names. */
  input?: boolean;
}

/** Design-time problems with a list of rules; `where` prefixes each message. */
export function mappingProblems(where: string, rules: unknown, ctx: MappingContext): string[] {
  if (!Array.isArray(rules)) return [`${where}: mapping must be a list of rules`];
  const problems: string[] = [];
  const seen = new Set<string>();
  rules.forEach((r: MappingRule, i) => {
    const at = `${where} rule ${i + 1}${r && typeof r.target === 'string' ? ` (${r.target})` : ''}`;
    if (!r || typeof r !== 'object') return problems.push(`${at}: must be an object`);
    if (typeof r.target !== 'string' || !PATH.test(r.target)) return problems.push(`${at}: target must be a dotted path of lower-case names`);
    if (seen.has(r.target)) problems.push(`${at}: target is written by an earlier rule`);
    seen.add(r.target);
    if (!ctx.input && ctx.reserved?.has(r.target.split('.')[0]!)) problems.push(`${at}: "${r.target.split('.')[0]}" holds a step's own output and cannot be a target`);
    if (r.onConflict !== undefined && !['overwrite', 'keep', 'fail'].includes(r.onConflict)) problems.push(`${at}: onConflict must be overwrite, keep or fail`);
    if (r.required !== undefined && typeof r.required !== 'boolean') problems.push(`${at}: required must be true or false`);
    if (r.expr === undefined) return problems.push(`${at}: expr is missing`);
    const { type, problems: ep } = typeOf(r.expr, ctx.sources);
    problems.push(...ep.map((m) => `${at}: ${m}`));
    const want = r.type ?? (ctx.input ? undefined : ctx.dictionary?.get(r.target));
    if (want && !assignable(type, want)) problems.push(`${at}: expression gives ${type}, but the target is ${want}`);
  });
  return problems;
}

export interface Write {
  path: string;
  old: unknown;
  value: unknown;
  sources: string[];
  expr: unknown;
}

/** A value that does not fit its rule; a ValidationError, so the API answers 400. */
export class MappingError extends ValidationError {
  constructor(message: string) {
    super(message);
    this.name = 'MappingError';
  }
}

/**
 * Apply rules to `data`. Rules see the data as earlier rules left it, so a rule may read what
 * a rule above it wrote. Returns the new data and the writes that changed something.
 */
export function applyMapping(
  rules: MappingRule[],
  data: Record<string, unknown>,
  dictionary?: Map<string, DataType>,
): { data: Record<string, unknown>; writes: Write[] } {
  let cur = data;
  const writes: Write[] = [];
  for (const r of rules) {
    const value = run(r.expr, cur);
    if (value === null) {
      if (r.required) throw new MappingError(`mapping "${r.target}": value is missing`);
      continue;
    }
    const type = r.type ?? dictionary?.get(r.target);
    if (type && !hasType(value, type)) throw new MappingError(`mapping "${r.target}": ${JSON.stringify(value).slice(0, 60)} is not ${type}`);
    const old = getPath(cur, r.target);
    if (old !== undefined && JSON.stringify(old) === JSON.stringify(value)) continue;
    if (old !== undefined && old !== null) {
      if (r.onConflict === 'keep') continue;
      if (r.onConflict === 'fail') throw new MappingError(`mapping "${r.target}": already holds a different value`);
    }
    cur = setPath(cur, r.target, value);
    writes.push({ path: r.target, old: old ?? null, value, sources: sourcesOf(r.expr), expr: r.expr });
  }
  return { data: cur, writes };
}

/** Object a service handler receives from its input rules. */
export function buildInput(rules: MappingRule[], data: Record<string, unknown>): Record<string, unknown> {
  return rules.reduce<Record<string, unknown>>((acc, r) => {
    const v = run(r.expr, data);
    if (v === null) {
      if (r.required) throw new MappingError(`input "${r.target}": value is missing`);
      return acc;
    }
    if (r.type && !hasType(v, r.type)) throw new MappingError(`input "${r.target}": ${JSON.stringify(v).slice(0, 60)} is not ${r.type}`);
    return setPath(acc, r.target, v);
  }, {});
}
