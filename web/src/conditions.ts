/**
 * Branch conditions as a form: field, comparison, value. A condition is still stored as JSON Logic,
 * as the engine evaluates it; this reads the simple shapes the form can show and writes them back.
 * Anything else stays editable as JSON Logic in the advanced box.
 */

export type Scalar = string | number | boolean;
export type Op = '==' | '!=' | '>' | '>=' | '<' | '<=' | 'filled' | 'empty';
export interface Row { path: string; op: Op; value: Scalar | '' }
export interface Simple { join: 'and' | 'or'; rows: Row[] }

/** What the Builder knows about a data path: its type, label and fixed choices. */
export interface FieldInfo { path: string; type: string; label?: string; options?: Array<{ value: Scalar; label: string }> }

export const OPS: Array<{ op: Op; th: string; en: string; needsValue: boolean; types?: string[] }> = [
  { op: '==', th: 'เท่ากับ', en: 'equals', needsValue: true },
  { op: '!=', th: 'ไม่เท่ากับ', en: 'does not equal', needsValue: true },
  { op: '>', th: 'มากกว่า', en: 'greater than', needsValue: true, types: ['number', 'integer', 'date'] },
  { op: '>=', th: 'มากกว่าหรือเท่ากับ', en: 'greater than or equal to', needsValue: true, types: ['number', 'integer', 'date'] },
  { op: '<', th: 'น้อยกว่า', en: 'less than', needsValue: true, types: ['number', 'integer', 'date'] },
  { op: '<=', th: 'น้อยกว่าหรือเท่ากับ', en: 'less than or equal to', needsValue: true, types: ['number', 'integer', 'date'] },
  { op: 'filled', th: 'มีค่า', en: 'has a value', needsValue: false },
  { op: 'empty', th: 'ไม่มีค่า', en: 'has no value', needsValue: false },
];
const COMPARE = new Set(['==', '!=', '>', '>=', '<', '<=']);
const isScalar = (v: unknown): v is Scalar => ['string', 'number', 'boolean'].includes(typeof v);
const varPath = (x: unknown): string | null => {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
  const keys = Object.keys(x);
  const v = (x as { var?: unknown }).var;
  return keys.length === 1 && typeof v === 'string' && v ? v : null;
};

function parseRow(c: unknown): Row | null {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return null;
  const keys = Object.keys(c);
  if (keys.length !== 1) return null;
  const op = keys[0]!;
  const args = (c as Record<string, unknown>)[op];
  const list = Array.isArray(args) ? args : [args];
  if (COMPARE.has(op) && list.length === 2) {
    const path = varPath(list[0]);
    if (path && isScalar(list[1])) return { path, op: op as Op, value: list[1] };
    return null;
  }
  if ((op === '!!' || op === '!') && list.length === 1) {
    const path = varPath(list[0]);
    return path ? { path, op: op === '!!' ? 'filled' : 'empty', value: '' } : null;
  }
  return null;
}

/** The form's view of a condition, or null when it needs the advanced box. */
export function parseCondition(c: unknown): Simple | null {
  if (c === undefined) return { join: 'and', rows: [] };
  const one = parseRow(c);
  if (one) return { join: 'and', rows: [one] };
  if (c && typeof c === 'object' && !Array.isArray(c) && Object.keys(c).length === 1) {
    const join = Object.keys(c)[0];
    const items = (c as Record<string, unknown>)[join!];
    if ((join === 'and' || join === 'or') && Array.isArray(items) && items.length) {
      const rows = items.map(parseRow);
      if (rows.every((r): r is Row => r !== null)) return { join, rows };
    }
  }
  return null;
}

/** A typed value from what the form holds: numbers for number fields, true/false for yes/no. */
export function coerce(value: Scalar | '', type: string | undefined): Scalar | '' {
  if (value === '') return '';
  if (type === 'number' || type === 'integer') {
    const n = typeof value === 'number' ? value : Number(String(value).trim());
    return Number.isFinite(n) && String(value).trim() !== '' ? n : value;
  }
  if (type === 'boolean') return value === true || value === 'true';
  return value;
}

function buildRow(r: Row, fields?: Map<string, FieldInfo>): unknown {
  if (r.op === 'filled') return { '!!': [{ var: r.path }] };
  if (r.op === 'empty') return { '!': [{ var: r.path }] };
  return { [r.op]: [{ var: r.path }, coerce(r.value, fields?.get(r.path)?.type)] };
}

/** True when every row names a field and has the value its comparison needs. */
export function complete(s: Simple): boolean {
  return s.rows.length > 0 && s.rows.every((r) => r.path && (!OPS.find((o) => o.op === r.op)!.needsValue || r.value !== ''));
}

/** JSON Logic for the form, with values typed as their fields are; undefined for no rows. */
export function buildCondition(s: Simple, fields?: Map<string, FieldInfo>): unknown {
  if (!s.rows.length) return undefined;
  if (s.rows.length === 1) return buildRow(s.rows[0]!, fields);
  return { [s.join]: s.rows.map((r) => buildRow(r, fields)) };
}

/** Short Thai text of a condition, for the label on a path; null when it is not a simple one. */
export function conditionText(c: unknown, fields?: Map<string, FieldInfo>, tr: (th: string, en: string) => string = (th) => th): string | null {
  const s = parseCondition(c);
  if (!s || !s.rows.length) return null;
  const parts = s.rows.map((r) => {
    const f = fields?.get(r.path);
    const name = f?.label ?? r.path;
    const sym = { '==': '=', '!=': '≠', '>': '>', '>=': '≥', '<': '<', '<=': '≤' } as Record<string, string>;
    if (r.op === 'filled') return `${name} ${tr('มีค่า', 'has a value')}`;
    if (r.op === 'empty') return `${name} ${tr('ไม่มีค่า', 'has no value')}`;
    const shown = f?.options?.find((o) => o.value === r.value)?.label ?? (typeof r.value === 'boolean' ? (r.value ? tr('ใช่', 'Yes') : tr('ไม่ใช่', 'No')) : String(r.value));
    return `${name} ${sym[r.op]} ${shown}`;
  });
  return parts.join(s.join === 'and' ? tr(' และ ', ' and ') : tr(' หรือ ', ' or '));
}
