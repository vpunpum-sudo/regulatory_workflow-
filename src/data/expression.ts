/**
 * The expression language of the platform: JSON Logic (D14) with a small set of added type
 * conversion and text functions. One language for conditions, computed fields and data mapping.
 *
 * Expressions are pure: no I/O, no clock, no random. Only the operators listed in OPERATORS are
 * accepted at design time, so a mapping cannot use an operator that a later JSON Logic release
 * (or another module) registers.
 */
import jsonLogic from 'json-logic-js';
import type { DataType } from './checks.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function toNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim().replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (typeof v === 'boolean') return v ? 1 : 0;
  return null;
}

function toDate(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (DATE.test(s)) return s;
  // d/m/yyyy, Buddhist Era years (> 2400) are converted to the Common Era.
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) {
    let y = Number(m[3]);
    if (y > 2400) y -= 543;
    const iso = `${y}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
    const d = new Date(`${iso}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** Added functions: name, what they return, implementation. */
const ADDED: Record<string, { returns: DataType; fn: (...a: unknown[]) => unknown }> = {
  to_number: { returns: 'number', fn: (v) => toNumber(v) },
  to_integer: { returns: 'integer', fn: (v) => { const n = toNumber(v); return n === null ? null : Math.trunc(n); } },
  to_string: { returns: 'string', fn: (v) => (v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : String(v)) },
  to_boolean: { returns: 'boolean', fn: (v) => (typeof v === 'string' ? ['true', '1', 'yes', 'y', 'ใช่'].includes(v.trim().toLowerCase()) : Boolean(v)) },
  to_date: { returns: 'date', fn: (v) => toDate(v) },
  upper: { returns: 'string', fn: (v) => (typeof v === 'string' ? v.toUpperCase() : null) },
  lower: { returns: 'string', fn: (v) => (typeof v === 'string' ? v.toLowerCase() : null) },
  trim: { returns: 'string', fn: (v) => (typeof v === 'string' ? v.trim() : null) },
  round: {
    returns: 'number',
    fn: (v, places) => {
      const n = toNumber(v);
      const p = Math.max(0, Math.min(10, Math.trunc(toNumber(places) ?? 0)));
      return n === null ? null : Math.round(n * 10 ** p) / 10 ** p;
    },
  },
  coalesce: { returns: 'string', fn: (...a) => a.find((x) => x !== null && x !== undefined && x !== '') ?? null },
  date_diff_days: {
    returns: 'integer',
    fn: (a, b) => {
      const x = toDate(a);
      const y = toDate(b);
      return x && y ? Math.round((Date.parse(`${y}T00:00:00Z`) - Date.parse(`${x}T00:00:00Z`)) / 86_400_000) : null;
    },
  },
};
for (const [name, { fn }] of Object.entries(ADDED)) jsonLogic.add_operation(name, fn);

type Kind = DataType | 'unknown';
const NUM = new Set(['+', '-', '*', '/', '%', 'min', 'max']);
const BOOL = new Set(['==', '===', '!=', '!==', '>', '>=', '<', '<=', '!', '!!', 'in', 'all', 'some', 'none']);
/** Every operator an expression may use. */
export const OPERATORS = new Set([
  'var', 'missing', 'missing_some', 'if', '?:', 'or', 'and', 'cat', 'substr', 'merge', 'map', 'filter', 'reduce',
  ...NUM, ...BOOL, ...Object.keys(ADDED),
]);

/** Run an expression; null when it cannot be evaluated or yields a non-finite number. */
export function run(expression: unknown, data: Record<string, unknown>): unknown {
  try {
    const v = jsonLogic.apply(expression as never, data);
    return typeof v === 'number' && !Number.isFinite(v) ? null : (v ?? null);
  } catch {
    return null;
  }
}

/** Source data paths an expression reads (`var` with a literal path), outside map/filter/reduce bodies. */
export function sourcesOf(expression: unknown): string[] {
  const out = new Set<string>();
  const walk = (e: unknown) => {
    if (Array.isArray(e)) return e.forEach(walk);
    if (!e || typeof e !== 'object') return;
    const [op, raw] = Object.entries(e)[0] ?? [];
    if (op === undefined) return;
    const args = Array.isArray(raw) ? raw : [raw];
    if (op === 'var') {
      if (typeof args[0] === 'string' && args[0] !== '') out.add(args[0]);
      return;
    }
    // Bodies of map/filter/reduce read the current item, not instance data.
    if (op === 'map' || op === 'filter' || op === 'reduce' || op === 'all' || op === 'some' || op === 'none') return walk(args[0]);
    args.forEach(walk);
  };
  walk(expression);
  return [...out];
}

/** Value type of a source path: exact match, else unknown when a known path lies below it (an object). */
function sourceType(path: string, sources: Map<string, DataType>): Kind | undefined {
  const t = sources.get(path);
  if (t) return t;
  for (const k of sources.keys()) if (k.startsWith(`${path}.`)) return 'object';
  // A path inside an object or array we only know as a whole cannot be checked further.
  const parts = path.split('.');
  for (let i = parts.length - 1; i > 0; i--) {
    const parent = sources.get(parts.slice(0, i).join('.'));
    if (parent === 'object' || parent === 'array' || parent?.startsWith('geojson')) return 'unknown';
  }
  return undefined;
}

export interface TypeResult { type: Kind; problems: string[] }

/**
 * Design-time check of an expression against the types of the data it reads. Finds unknown
 * operators, paths that no earlier step produces, and arithmetic on non-numbers (which needs
 * to_number). Returns the type the expression yields. With `sources` null, paths are not checked.
 */
export function typeOf(expression: unknown, sources: Map<string, DataType> | null): TypeResult {
  const problems: string[] = [];
  const t = (e: unknown, inItem: boolean): Kind => {
    if (e === null) return 'unknown';
    if (typeof e === 'string') return 'string';
    if (typeof e === 'number') return Number.isInteger(e) ? 'integer' : 'number';
    if (typeof e === 'boolean') return 'boolean';
    if (Array.isArray(e)) { e.forEach((x) => t(x, inItem)); return 'array'; }
    if (typeof e !== 'object') return 'unknown';
    const entries = Object.entries(e);
    if (entries.length !== 1) { problems.push(`expression ${JSON.stringify(e)}: an operation has exactly one key`); return 'unknown'; }
    const [op, raw] = entries[0]!;
    if (!OPERATORS.has(op)) { problems.push(`unknown operator "${op}"`); return 'unknown'; }
    const args = Array.isArray(raw) ? raw : [raw];
    if (op === 'var') {
      const p = args[0];
      if (inItem || p === '' || p === undefined) return 'unknown';
      if (typeof p !== 'string') { args.forEach((x) => t(x, inItem)); return 'unknown'; }
      if (!sources) return args.length > 1 ? t(args[1], inItem) : 'unknown';
      const st = sourceType(p, sources);
      if (st === undefined) {
        if (args.length < 2) problems.push(`"${p}" is not produced by any earlier step`);
        return args.length > 1 ? t(args[1], inItem) : 'unknown';
      }
      return st;
    }
    if (op === 'map' || op === 'filter' || op === 'reduce' || op === 'all' || op === 'some' || op === 'none') {
      const src = t(args[0], inItem);
      if (src !== 'array' && src !== 'unknown' && src !== 'geojson-features') problems.push(`"${op}" needs a list, got ${src}`);
      args.slice(1).forEach((x) => t(x, true));
      return op === 'map' || op === 'filter' ? 'array' : op === 'reduce' ? 'unknown' : 'boolean';
    }
    const kinds = args.map((x) => t(x, inItem));
    if (NUM.has(op)) {
      kinds.forEach((k, i) => {
        if (!['number', 'integer', 'unknown'].includes(k)) {
          problems.push(`"${op}" needs numbers, but argument ${i + 1} is ${k}; convert it with to_number`);
        }
      });
      return op !== '/' && kinds.every((k) => k === 'integer') ? 'integer' : 'number';
    }
    if (BOOL.has(op)) return 'boolean';
    if (op === 'cat' || op === 'substr') return 'string';
    if (op === 'merge' || op === 'missing' || op === 'missing_some') return 'array';
    if (op === 'if' || op === '?:' || op === 'or' || op === 'and' || op === 'coalesce') {
      // if: [c1, v1, c2, v2, ..., else]; the result is one of the values.
      const values = op === 'if' || op === '?:' ? kinds.filter((_, i) => i % 2 === 1 || i === kinds.length - 1) : kinds;
      const known = [...new Set(values.filter((k) => k !== 'unknown'))];
      if (known.length === 1) return known[0]!;
      if (known.every((k) => k === 'number' || k === 'integer') && known.length) return 'number';
      return 'unknown';
    }
    if (op === 'round') return args.length > 1 && args[1] !== 0 ? 'number' : 'integer';
    return ADDED[op]?.returns ?? 'unknown';
  };
  return { type: t(expression, false), problems };
}

/** Whether a value of type `from` may be written to a field of type `to`. */
export function assignable(from: Kind, to: DataType): boolean {
  if (from === 'unknown' || from === to) return true;
  if (to === 'number' && from === 'integer') return true;
  if (to === 'string' && from === 'date') return true;
  if (to === 'object' && (from === 'geojson-point' || from === 'geojson-features')) return true;
  return false;
}

/** Runtime check that a value has a Data Dictionary type. */
export function hasType(v: unknown, type: DataType): boolean {
  switch (type) {
    case 'string': return typeof v === 'string';
    case 'date': return typeof v === 'string' && DATE.test(v);
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'integer': return Number.isInteger(v);
    case 'boolean': return typeof v === 'boolean';
    case 'array': return Array.isArray(v);
    case 'object': return !!v && typeof v === 'object' && !Array.isArray(v);
    case 'geojson-point': return !!v && typeof v === 'object' && (v as { type?: unknown }).type === 'Point';
    case 'geojson-features': return !!v && typeof v === 'object' && (v as { type?: unknown }).type === 'FeatureCollection';
  }
}
