import { Ajv } from 'ajv';
import { ValidationError } from '../engine/errors.js';
import type { ScreenBody } from '../design/artifacts.js';
import type { FieldAccess, FieldDef } from '../ui/types.js';

/**
 * Change Set for a screen (Phase 5). Same idea as the workflow Change Set: the AI returns
 * operations, the platform applies them to a copy of the draft and runs the same screen
 * validation as manual editing. Objects are closed and maps are written as lists, so the schema
 * also works as a structured output format.
 */

export interface FieldSpec {
  path: string;
  component: string;
  label_th: string;
  label_en?: string;
  dictionaryKey?: string;
  /** Component configuration as JSON text. */
  config?: string;
  /** JSON Schema for the value at `path`, as JSON text; added to the screen's dataSchema. */
  schema?: string;
  access: Array<{ role: string; mode: FieldAccess }>;
  required?: boolean;
  span: number;
}

export type ScreenOp =
  | { op: 'add_field'; field: FieldSpec; after?: string }
  | { op: 'remove_field'; path: string }
  | { op: 'update_field'; path: string; set: Partial<Pick<FieldSpec, 'component' | 'label_th' | 'label_en' | 'required' | 'span' | 'config' | 'dictionaryKey'>> }
  | { op: 'set_access'; path: string; role: string; mode: FieldAccess };

export interface ScreenChangeSet {
  summary: string;
  ops: ScreenOp[];
  assumptions: string[];
  questions: string[];
}

const obj = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', properties, required, additionalProperties: false });
const path = { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}(\\.[a-z][a-z0-9_]{0,62}){0,4}$' };
const mode = { type: 'string', enum: ['edit', 'read', 'hidden'] };
const span = { type: 'integer', minimum: 1, maximum: 12 };
const fieldProps = {
  path,
  component: { type: 'string' },
  label_th: { type: 'string' },
  label_en: { type: 'string' },
  dictionaryKey: { type: 'string' },
  config: { type: 'string' },
  schema: { type: 'string' },
  access: { type: 'array', items: obj({ role: { type: 'string' }, mode }, ['role', 'mode']) },
  required: { type: 'boolean' },
  span,
};
const { path: _p, access: _a, schema: _s, ...settable } = fieldProps;

export const screenChangeSetSchema = obj(
  {
    summary: { type: 'string' },
    ops: {
      type: 'array',
      items: {
        anyOf: [
          obj({ op: { type: 'string', const: 'add_field' }, field: obj(fieldProps, ['path', 'component', 'label_th', 'access', 'span']), after: path }, ['op', 'field']),
          obj({ op: { type: 'string', const: 'remove_field' }, path }, ['op', 'path']),
          obj({ op: { type: 'string', const: 'update_field' }, path, set: obj(settable, []) }, ['op', 'path', 'set']),
          obj({ op: { type: 'string', const: 'set_access' }, path, role: { type: 'string' }, mode }, ['op', 'path', 'role', 'mode']),
        ],
      },
    },
    assumptions: { type: 'array', items: { type: 'string' } },
    questions: { type: 'array', items: { type: 'string' } },
  },
  ['summary', 'ops', 'assumptions', 'questions'],
);

const check = new Ajv({ allErrors: true, strict: true }).compile<ScreenChangeSet>(screenChangeSetSchema);

export function checkScreenChangeSet(value: unknown): string[] {
  if (check(value)) return [];
  return (check.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'invalid'}`);
}

function json(text: string, where: string, problems: string[]): unknown {
  try {
    return JSON.parse(text);
  } catch {
    problems.push(`${where} is not valid JSON`);
    return undefined;
  }
}

/** Puts `schema` at `path` inside a JSON Schema object, creating the object levels on the way. */
function putSchema(root: Record<string, unknown>, path: string, schema: unknown) {
  let cur = root;
  const keys = path.split('.');
  keys.forEach((k, i) => {
    cur.type ??= 'object';
    const props = ((cur.properties ??= {}) as Record<string, Record<string, unknown>>);
    if (i === keys.length - 1) props[k] = schema as Record<string, unknown>;
    else cur = (props[k] ??= { type: 'object' });
  });
}

/**
 * Applies a well-formed screen Change Set to a copy of the body. Throws ValidationError listing
 * every problem. Screen rules (registry, access, dataSchema) are checked afterwards by the caller,
 * with the same validation the designer uses.
 */
export function applyScreenChangeSet(base: ScreenBody, cs: ScreenChangeSet): ScreenBody {
  const schemaProblems = checkScreenChangeSet(cs);
  if (schemaProblems.length) throw new ValidationError(`change set is malformed:\n- ${schemaProblems.join('\n- ')}`);
  const s: ScreenBody = structuredClone(base);
  const problems: string[] = [];
  cs.ops.forEach((op, i) => {
    const at = `op ${i + 1} (${op.op})`;
    const idx = (p: string) => s.fields.findIndex((f) => f.path === p);
    switch (op.op) {
      case 'add_field': {
        const f = op.field;
        if (idx(f.path) >= 0) { problems.push(`${at}: field "${f.path}" already exists`); break; }
        const field: FieldDef = {
          path: f.path,
          component: f.component,
          label: { th: f.label_th, ...(f.label_en ? { en: f.label_en } : {}) },
          access: Object.fromEntries(f.access.map((a) => [a.role, a.mode])),
          layout: { desktop: { span: f.span } },
          ...(f.dictionaryKey ? { dictionaryKey: f.dictionaryKey } : {}),
          ...(f.required !== undefined ? { required: f.required } : {}),
        };
        if (f.config !== undefined) field.config = json(f.config, `${at}: config`, problems) as Record<string, unknown>;
        if (f.schema !== undefined) {
          const sch = json(f.schema, `${at}: schema`, problems);
          if (sch !== undefined) putSchema(s.dataSchema, f.path, sch);
        }
        const after = op.after === undefined ? s.fields.length - 1 : idx(op.after);
        if (op.after !== undefined && after < 0) { problems.push(`${at}: field "${op.after}" does not exist`); break; }
        s.fields.splice(after + 1, 0, field);
        break;
      }
      case 'remove_field': {
        const k = idx(op.path);
        if (k < 0) problems.push(`${at}: field "${op.path}" does not exist`);
        else s.fields.splice(k, 1);
        break;
      }
      case 'update_field': {
        const k = idx(op.path);
        if (k < 0) { problems.push(`${at}: field "${op.path}" does not exist`); break; }
        const f = { ...s.fields[k]! };
        const { label_th, label_en, span: sp, config, ...rest } = op.set;
        Object.assign(f, rest);
        if (label_th !== undefined || label_en !== undefined) f.label = { ...f.label, ...(label_th !== undefined ? { th: label_th } : {}), ...(label_en !== undefined ? { en: label_en } : {}) };
        if (sp !== undefined) f.layout = { ...f.layout, desktop: { ...f.layout.desktop, span: sp } };
        if (config !== undefined) f.config = json(config, `${at}: config`, problems) as Record<string, unknown>;
        s.fields[k] = f;
        break;
      }
      case 'set_access': {
        const k = idx(op.path);
        if (k < 0) { problems.push(`${at}: field "${op.path}" does not exist`); break; }
        s.fields[k] = { ...s.fields[k]!, access: { ...s.fields[k]!.access, [op.role]: op.mode } };
        break;
      }
    }
  });
  if (problems.length) throw new ValidationError(`change set does not apply:\n- ${problems.join('\n- ')}`);
  return s;
}

/** Plain-text review lines (Thai), one per changed field. */
export function describeScreenDiff(before: ScreenBody, after: ScreenBody): string[] {
  const b = new Map(before.fields.map((f) => [f.path, f]));
  const a = new Map(after.fields.map((f) => [f.path, f]));
  const out: string[] = [];
  for (const f of after.fields) if (!b.has(f.path)) out.push(`+ เพิ่มช่อง ${f.path} (${f.component})`);
  for (const f of before.fields) if (!a.has(f.path)) out.push(`- ลบช่อง ${f.path}`);
  for (const f of after.fields) {
    const old = b.get(f.path);
    if (!old) continue;
    const keys = [...new Set([...Object.keys(old), ...Object.keys(f)])]
      .filter((k) => JSON.stringify((old as unknown as Record<string, unknown>)[k]) !== JSON.stringify((f as unknown as Record<string, unknown>)[k])).sort();
    if (keys.length) out.push(`~ แก้ไขช่อง ${f.path}: ${keys.join(', ')}`);
  }
  if (JSON.stringify(before.dataSchema) !== JSON.stringify(after.dataSchema)) out.push('~ แก้ไข dataSchema');
  return out;
}
