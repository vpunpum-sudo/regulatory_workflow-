import { Ajv, type ErrorObject } from 'ajv';
import addFormats from 'ajv-formats';
import { addUiFormats } from './formats.js';
import { sourcesOf } from '../data/expression.js';
import { ValidationError } from '../engine/errors.js';
import { compute, evaluate } from '../runtime/definition.js';
import type { ComponentRegistry } from './registry.js';
import { ALL_TEAMS, STATIC_COMPONENTS, type Cell, type Device, type FieldDef, type FieldError, type ScreenDefinition, type ScreenProjection } from './types.js';

const DEVICES: Device[] = ['desktop', 'tablet', 'mobile'];

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats.default(ajv);
addUiFormats(ajv);
ajv.addKeyword({ keyword: 'x-kind', schemaType: 'string' });

// ---------------------------------------------------------------- paths

export function getPath(data: unknown, path: string): unknown {
  let cur: unknown = data;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function setPath(data: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let cur = data;
  for (const part of parts.slice(0, -1)) {
    const next = cur[part];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) cur[part] = {};
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts.at(-1)!] = value;
}

/** The JSON Schema node that describes `path` inside `schema`, if any. */
export function schemaAt(schema: Record<string, unknown>, path: string): Record<string, unknown> | undefined {
  let cur: Record<string, unknown> | undefined = schema;
  for (const part of path.split('.')) {
    const props = cur?.properties as Record<string, Record<string, unknown>> | undefined;
    cur = props?.[part];
    if (!cur) return undefined;
  }
  return cur;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

// ---------------------------------------------------------------- design-time validation

/**
 * Check a screen definition before it can be published: every field binds to a known component
 * and a schema node of a compatible type, configs match the component's config schema, editable
 * fields write only into the screen's own node namespace, and layouts fit the 12-column grid.
 */
export function validateScreen(screen: ScreenDefinition, registry: ComponentRegistry): void {
  const problems: string[] = [];
  try {
    ajv.compile(screen.dataSchema);
  } catch (err) {
    problems.push(`dataSchema is not valid JSON Schema: ${(err as Error).message}`);
  }
  const seen = new Set<string>();
  for (const f of screen.fields) {
    if (seen.has(f.path)) problems.push(`field "${f.path}" appears twice`);
    seen.add(f.path);
    const comp = registry.get(f.component);
    const node = schemaAt(screen.dataSchema, f.path);
    if (!comp) problems.push(`field "${f.path}": unknown component "${f.component}"`);
    else if (comp.lifecycle.status === 'retired') problems.push(`field "${f.path}": component ${f.component} is retired${comp.lifecycle.replacement ? ` (use ${comp.lifecycle.replacement})` : ''}`);
    if (!node) problems.push(`field "${f.path}": not in dataSchema`);
    if (comp && node) {
      const kind = (node['x-kind'] as string | undefined) ?? (node.type as string | undefined);
      if (!kind || !comp.binds.includes(kind)) problems.push(`field "${f.path}": ${f.component} cannot bind to ${kind ?? 'untyped'} data`);
      const validConfig = ajv.validate(comp.configSchema, f.config ?? {});
      if (!validConfig) problems.push(`field "${f.path}": config invalid (${ajv.errorsText(ajv.errors)})`);
    }
    const editable = Object.values(f.access).includes('edit');
    if (editable && !f.path.startsWith(`${screen.nodeId}.`)) {
      problems.push(`field "${f.path}": only fields under "${screen.nodeId}." can be editable on this screen`);
    }
    for (const d of DEVICES) {
      const cell = f.layout[d];
      if (!cell) continue;
      if (!Number.isInteger(cell.span) || cell.span < 1 || cell.span > 12) problems.push(`field "${f.path}": ${d} span must be 1-12`);
      if (cell.col !== undefined && (cell.col < 1 || cell.col + cell.span - 1 > 12)) problems.push(`field "${f.path}": ${d} cell overflows the grid`);
    }
  }
  if (problems.length) throw new ValidationError(`invalid screen "${screen.key}":\n- ${problems.join('\n- ')}`);
}

// ---------------------------------------------------------------- layout

/** Resolve each field's grid placement for a device. Mobile defaults to full-width stacking. */
export function layoutFor(fields: FieldDef[], device: Device): Array<Cell & { col: number }> {
  let cursor = 1;
  return fields.map((f) => {
    const cell: Cell = f.layout[device] ?? (device === 'mobile' ? { span: 12 } : f.layout.tablet ?? f.layout.desktop);
    let col = cell.col ?? (cell.newRow ? 1 : cursor);
    if (col + cell.span - 1 > 12) col = 1; // wrap to the next row
    cursor = col + cell.span > 12 ? 1 : col + cell.span;
    return { col, span: cell.span };
  });
}

// ---------------------------------------------------------------- runtime

/** A button's team list names the role, or "*" (every team). */
export const allowsRole = (roles: string[], role: string) => roles.includes(role) || roles.includes(ALL_TEAMS);

/**
 * The team of a step always gets its screen. A screen that names no access for that team (it was
 * designed for another team, or before "*" existed) is opened to it: its own step's fields are
 * editable, the rest readable, and its buttons are the team's. A screen that names the team
 * anywhere, or "*", is used as designed, so deliberate restrictions stay.
 */
export function withStepOwner(screen: ScreenDefinition, team: string): ScreenDefinition {
  const named = (r: string) => screen.fields.some((f) => r in f.access) || screen.actions.some((a) => a.roles.includes(r));
  if (named(team) || named(ALL_TEAMS)) return screen;
  return {
    ...screen,
    fields: screen.fields.map((f) => ({ ...f, access: { ...f.access, [team]: f.path.startsWith(`${screen.nodeId}.`) ? 'edit' : 'read' } })),
    actions: screen.actions.map((a) => ({ ...a, roles: [...a.roles, team] })),
  };
}

function accessOf(f: FieldDef, role: string) {
  return f.access[role] ?? f.access[ALL_TEAMS] ?? 'hidden';
}

function isVisible(f: FieldDef, data: Record<string, unknown>) {
  return f.visibleWhen === undefined || evaluate(f.visibleWhen, data);
}

/** Client side of a live condition: is a projected field shown for the values now on screen? */
export function shownOn(f: Pick<ScreenProjection['fields'][number], 'visibleWhen'>, data: Record<string, unknown>): boolean {
  return f.visibleWhen === undefined || evaluate(f.visibleWhen, data);
}

/** A path is on screen when a field the role sees holds it or a value inside it. */
const covers = (fieldPath: string, path: string) => path === fieldPath || path.startsWith(`${fieldPath}.`);

/** Computed field (core.computed): JSON Logic over the data, rounded to config.decimals. Never taken from the client. */
export function computedValue(f: Pick<FieldDef, 'config'>, data: Record<string, unknown>): unknown {
  const v = compute(f.config?.expression, data);
  const d = f.config?.decimals;
  return typeof v === 'number' && typeof d === 'number' ? Number(v.toFixed(d)) : v;
}
const isComputed = (f: FieldDef) => f.component === 'core.computed';
/** Display-only components: shown from other data, never written by a user. */
const isDisplay = (f: FieldDef) => isComputed(f) || f.component === 'core.chart' || STATIC_COMPONENTS.has(f.component);

function isRequired(f: FieldDef, data: Record<string, unknown>) {
  return f.required === true || (typeof f.required === 'object' && evaluate(f.required, data));
}

/**
 * Server-side projection: only the fields `role` may see, with their values. Hidden fields and
 * their values never leave the server; the client cannot unhide them.
 */
export function project(screen: ScreenDefinition, role: string, data: Record<string, unknown>): ScreenProjection {
  const allowed = screen.fields.filter((f) => accessOf(f, role) !== 'hidden');
  const shownNow = allowed.filter((f) => isVisible(f, data));
  // A field hidden by its condition is still sent (without its value) when the condition reads only
  // paths already on screen; the browser then shows it as soon as the condition holds.
  const live = (f: FieldDef) => f.visibleWhen !== undefined && sourcesOf(f.visibleWhen).every((s) => shownNow.some((o) => o !== f && covers(o.path, s)));
  const visible = allowed.filter((f) => isVisible(f, data) || live(f));
  // A chart shows a table only when that table is on screen for this role (it never reveals more).
  const chartRows = (f: FieldDef) => {
    const source = f.config?.source;
    return typeof source === 'string' && shownNow.some((o) => o !== f && o.component === 'core.table' && o.path === source) ? getPath(data, source) : undefined;
  };
  const layouts = Object.fromEntries(DEVICES.map((d) => [d, layoutFor(visible, d)])) as Record<Device, Array<Cell & { col: number }>>;
  return {
    key: screen.key,
    version: screen.version,
    role,
    fields: visible.map((f, i) => {
      const hidden = !isVisible(f, data);
      return {
        path: f.path,
        component: f.component,
        label: f.label,
        config: f.config ?? {},
        mode: accessOf(f, role) === 'edit' && !isDisplay(f) ? 'edit' : 'read',
        required: accessOf(f, role) === 'edit' && !isDisplay(f) && isRequired(f, data),
        value: hidden ? undefined : isComputed(f) ? computedValue(f, data) : f.component === 'core.chart' ? chartRows(f) : getPath(data, f.path),
        layout: { desktop: layouts.desktop[i]!, tablet: layouts.tablet[i]!, mobile: layouts.mobile[i]! },
        ...(live(f) ? { visibleWhen: f.visibleWhen } : {}),
        ...(hidden ? { hidden: true } : {}),
      };
    }),
    actions: screen.actions.filter((a) => allowsRole(a.roles, role)).map((a) => ({ id: a.id, label: a.label, ...(a.kind === 'clear' ? { kind: 'clear' as const } : {}) })),
  };
}

export interface SubmissionResult {
  ok: boolean;
  errors: FieldError[];
  /** Instance data after the submission (only meaningful when ok). */
  data: Record<string, unknown>;
  /** The node's own output, to hand to the engine. */
  output: Record<string, unknown>;
}

/**
 * Validate a submission on the server. Rejects writes to fields the role may not edit (or that are
 * currently hidden), unknown fields, missing required values and schema violations.
 */
export function applySubmission(
  screen: ScreenDefinition,
  role: string,
  current: Record<string, unknown>,
  submitted: Record<string, unknown>,
): SubmissionResult {
  const errors: FieldError[] = [];
  const byPath = new Map(screen.fields.map((f) => [f.path, f]));
  const writes: Array<[FieldDef, unknown]> = [];

  const walk = (obj: Record<string, unknown>, prefix: string) => {
    for (const [k, v] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${k}` : k;
      const field = byPath.get(path);
      if (field) writes.push([field, v]);
      else if (isPlainObject(v)) walk(v, path);
      else errors.push({ path, code: 'unknown_field', message: `"${path}" is not a field of this screen` });
    }
  };
  walk(submitted, '');

  const data = structuredClone(current);
  for (const [f, v] of writes) {
    if (accessOf(f, role) !== 'edit' || isDisplay(f)) {
      errors.push({ path: f.path, code: 'forbidden', message: `role "${role}" may not change "${f.path}"` });
      continue;
    }
    setPath(data, f.path, v);
  }
  // Computed fields of this node are calculated on the server from the submitted data.
  for (const f of screen.fields) {
    if (isComputed(f) && f.path.startsWith(`${screen.nodeId}.`)) setPath(data, f.path, computedValue(f, data));
  }
  // Visibility and requiredness are evaluated on the data as it would be after the submission.
  for (const [f] of writes) {
    if (accessOf(f, role) === 'edit' && !isVisible(f, data)) {
      errors.push({ path: f.path, code: 'forbidden', message: `"${f.path}" is not shown in this state` });
    }
  }
  for (const f of screen.fields) {
    if (accessOf(f, role) === 'edit' && !isDisplay(f) && isVisible(f, data) && isRequired(f, data) && isEmpty(getPath(data, f.path))) {
      errors.push({ path: f.path, code: 'required', message: `"${f.label.th}" is required` });
    }
  }
  const validate = ajv.compile(screen.dataSchema);
  if (!validate(data)) {
    for (const e of validate.errors as ErrorObject[]) {
      const path = e.instancePath.split('/').filter(Boolean).join('.');
      errors.push({ path, code: 'invalid', message: `${path || '(root)'} ${e.message ?? 'is invalid'}` });
    }
  }
  const output = (getPath(data, screen.nodeId) as Record<string, unknown> | undefined) ?? {};
  return { ok: errors.length === 0, errors, data, output };
}
