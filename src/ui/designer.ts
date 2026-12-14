/**
 * Screen Designer model (UI_UX_SPEC S4). Pure functions shared by the web designer and the tests:
 * the designer edits fields; the data schema of the screen's own node is derived from the fields,
 * and schema nodes of data from earlier steps are kept as they were imported.
 */
import { schemaAt } from './screen.js';
import { EMAIL_PATTERN, NATIONAL_ID_PATTERN, PHONE_PATTERN, URL_PATTERN } from './formats.js';
import { featuresSchema, pointSchema, type GeometryType } from './geo.js';
import type { ComponentManifest } from './registry.js';
import { STATIC_COMPONENTS, type FieldDef, type ScreenDefinition } from './types.js';

export type ScreenBody = Omit<ScreenDefinition, 'key' | 'version'>;

/**
 * JSON Schema of the value a component writes, given its configuration. Core components derive
 * it here; other components (extensions) use the outputSchema of their manifest.
 */
export function schemaForComponent(component: string, config: Record<string, unknown> = {}, manifest?: Pick<ComponentManifest, 'outputSchema'>): Record<string, unknown> {
  switch (component) {
    case 'core.number':
      return { type: 'number', ...num('minimum', config.min), ...num('maximum', config.max) };
    case 'core.date':
      return { type: 'string', format: 'date' };
    case 'core.datetime':
      return { type: 'string', format: 'date-time' };
    case 'core.checkbox':
      return { type: 'boolean' };
    case 'core.heading':
    case 'core.divider':
    case 'core.help':
    case 'core.section':
    case 'core.image':
      return { type: 'null', 'x-kind': 'static' };
    case 'core.chart':
      return { type: 'array', items: { type: 'object' } };
    case 'core.select':
    case 'core.radio': {
      // Reference-backed options change over time: the server adds the current codes when it runs.
      if (typeof config.reference === 'string') return { type: 'string' };
      const values = ((config.options as Array<{ value: string }> | undefined) ?? []).map((o) => o.value);
      return values.length ? { type: 'string', enum: values } : { type: 'string' };
    }
    case 'core.multiselect': {
      const values = typeof config.reference === 'string' ? [] : ((config.options as Array<{ value: string }> | undefined) ?? []).map((o) => o.value);
      return { type: 'array', uniqueItems: true, ...num('minItems', config.minSelected), ...num('maxItems', config.maxSelected), items: values.length ? { type: 'string', enum: values } : { type: 'string' } };
    }
    case 'core.table': {
      type Col = { key: string; type?: string; min?: number; max?: number; options?: Array<{ value: string }>; required?: boolean };
      const cols = (config.columns as Col[] | undefined) ?? [];
      const colSchema = (c: Col): Record<string, unknown> =>
        c.type === 'number' ? { type: 'number', ...num('minimum', c.min), ...num('maximum', c.max) }
          : c.type === 'date' ? { type: 'string', format: 'date' }
            : c.type === 'checkbox' ? { type: 'boolean' }
              : c.type === 'select' && c.options?.length ? { type: 'string', enum: c.options.map((o) => o.value) }
                : { type: 'string' };
      const required = cols.filter((c) => c.required).map((c) => c.key);
      return {
        type: 'array',
        ...(typeof config.minRows === 'number' ? { minItems: config.minRows } : {}),
        ...(typeof config.maxRows === 'number' ? { maxItems: config.maxRows } : {}),
        items: { type: 'object', properties: Object.fromEntries(cols.map((c) => [c.key, colSchema(c)])), ...(required.length ? { required } : {}), additionalProperties: false },
      };
    }
    case 'core.computed':
      return { type: 'number' };
    case 'doc.file':
      return { type: 'array', items: { type: 'string' } };
    case 'eng.map_point':
      return pointSchema();
    case 'eng.map_draw':
      return featuresSchema(config.geometryTypes as GeometryType[] | undefined, config.maxFeatures as number | undefined);
    case 'core.team_picker':
      return { type: 'string', pattern: '^[a-z][a-z0-9_]{0,62}$' };
    case 'core.signature':
      return { type: 'string', pattern: '^data:image/png;base64,[A-Za-z0-9+/=]+$', maxLength: 150000 };
    case 'core.email':
      return { type: 'string', format: 'email', maxLength: 254 };
    case 'core.phone':
      return { type: 'string', pattern: PHONE_PATTERN };
    case 'core.url':
      return { type: 'string', format: 'uri', pattern: URL_PATTERN, maxLength: 2048 };
    case 'core.national_id':
      return { type: 'string', pattern: NATIONAL_ID_PATTERN, format: 'thai-national-id' };
    case 'core.textarea':
    case 'core.text':
      return { type: 'string', ...num('minLength', config.minLength), ...num('maxLength', config.maxLength), ...(typeof config.pattern === 'string' && config.pattern ? { pattern: config.pattern } : {}) };
    default:
      return manifest?.outputSchema ?? { type: 'string' };
  }
}

const num = (k: string, v: unknown) => (typeof v === 'number' ? { [k]: v } : {});

/** Schema keywords that come from a component's configuration: the designer owns them on own fields. */
const DERIVED = ['enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'minItems', 'maxItems', 'items', 'format'];

const isOwn = (nodeId: string, path: string) => path.startsWith(`${nodeId}.`);

/**
 * Rebuilds `dataSchema` from the fields. Own fields get the component's schema, keeping extra
 * constraints already in the schema (minLength, pattern, minimum…) unless the type changed.
 * Fields of other steps keep their imported schema node (`external`, else the current schema).
 */
export function rebuildSchema(body: ScreenBody, external: Record<string, Record<string, unknown>> = {}): Record<string, unknown> {
  const root: Record<string, unknown> = { type: 'object', properties: {} };
  for (const f of body.fields) {
    const current = schemaAt(body.dataSchema, f.path);
    let node: Record<string, unknown>;
    if (isOwn(body.nodeId, f.path)) {
      const generated = schemaForComponent(f.component, f.config);
      node = current && current.type === generated.type ? { ...current, ...generated } : generated;
      for (const k of DERIVED) if (generated[k] === undefined) delete node[k];
    } else {
      node = external[f.path] ?? current ?? { type: 'string' };
    }
    let cur = root;
    const parts = f.path.split('.');
    for (const part of parts.slice(0, -1)) {
      const props = cur.properties as Record<string, Record<string, unknown>>;
      props[part] ??= { type: 'object', properties: {} };
      cur = props[part]!;
    }
    (cur.properties as Record<string, unknown>)[parts.at(-1)!] = node;
  }
  return root;
}

/** A path name that is free under the node, e.g. "a_request.field_3". */
export function freePath(body: ScreenBody, base = 'field'): string {
  const taken = new Set(body.fields.map((f) => f.path));
  for (let i = 1; ; i++) {
    const p = `${body.nodeId}.${base}_${i}`;
    if (!taken.has(p)) return p;
  }
}

/** A new chart starts on the first table of the screen: its first text column by its first number column. */
function chartDefaults(body: ScreenBody): Record<string, unknown> {
  const table = body.fields.find((f) => f.component === 'core.table');
  const cols = (table?.config?.columns as Array<{ key: string; type?: string }> | undefined) ?? [];
  return {
    source: table?.path ?? `${body.nodeId}.items`,
    category: cols.find((c) => c.type !== 'number')?.key ?? 'item',
    value: cols.find((c) => c.type === 'number')?.key ?? 'qty',
  };
}

/** New field for the palette: editable for `roles`, half width on desktop. */
export function newField(body: ScreenBody, component: string, label: string, roles: string[]): FieldDef {
  const config = component === 'core.select' || component === 'core.radio' || component === 'core.multiselect' ? { options: [{ value: 'option_1', label: 'ตัวเลือก 1' }] }
    : component === 'core.table' ? { columns: [{ key: 'item', label: 'รายการ', type: 'text' }, { key: 'qty', label: 'จำนวน', type: 'number' }] }
      : component === 'core.computed' ? { expression: { '+': [0, 0] } }
        : component === 'core.chart' ? chartDefaults(body)
          : undefined;
  const staticSpan = STATIC_COMPONENTS.has(component);
  return {
    path: freePath(body, staticSpan ? component.replace('core.', '') : 'field'),
    component,
    label: { th: label },
    ...(config ? { config } : {}),
    access: Object.fromEntries(roles.map((r) => [r, 'edit' as const])),
    layout: staticSpan ? { desktop: { span: 12 } } : { desktop: { span: 6 }, tablet: { span: 12 } },
  };
}

/** Renames a field's path (own namespace only); returns null if the new path is taken, nests in another field, or is invalid. */
export function renameField(body: ScreenBody, from: string, name: string): ScreenBody | null {
  // A name may group fields: "customer.name" (up to three levels).
  if (!/^[a-z][a-z0-9_]{0,62}(\.[a-z][a-z0-9_]{0,62}){0,2}$/.test(name)) return null;
  const to = `${body.nodeId}.${name}`;
  if (to === from) return body;
  // Taken, or a field would sit inside another field's value.
  if (body.fields.some((f) => f.path !== from && (f.path === to || f.path.startsWith(`${to}.`) || to.startsWith(`${f.path}.`)))) return null;
  return { ...body, fields: body.fields.map((f) => (f.path === from ? { ...f, path: to } : f)) };
}

/** Moves a field one place up (-1) or down (+1); the grid places cells in this order. */
export function moveField(body: ScreenBody, path: string, by: -1 | 1): ScreenBody {
  const i = body.fields.findIndex((f) => f.path === path);
  const j = i + by;
  if (i < 0 || j < 0 || j >= body.fields.length) return body;
  const fields = [...body.fields];
  [fields[i], fields[j]] = [fields[j]!, fields[i]!];
  return { ...body, fields };
}

/** Fields that other screens write (their own node), for "add data from an earlier step". */
export function ownFieldsOf(screenKey: string, body: ScreenBody) {
  return body.fields
    .filter((f) => isOwn(body.nodeId, f.path))
    .map((f) => ({ screen: screenKey, path: f.path, component: f.component, label: f.label, config: f.config, ...(f.dictionaryKey ? { dictionaryKey: f.dictionaryKey } : {}), schema: schemaAt(body.dataSchema, f.path) ?? { type: 'string' } }));
}

/**
 * Fields offered by "add data from an earlier step". A screen is a template: the values entered on
 * it are stored under the step that uses it, so a screen used by `task_1` offers `task_1.field_1`,
 * not the template's own path (which is `.field_1` for a screen saved without a step). A screen
 * used by no step offers its own fields only if it names a step; one used by several offers each.
 */
export function offeredFields(
  screens: Array<{ key: string; body: ScreenBody }>,
  workflows: Array<{ screens?: Record<string, string> }>,
) {
  const usedAt = new Map<string, Set<string>>();
  for (const w of workflows) for (const [nodeId, key] of Object.entries(w.screens ?? {})) usedAt.set(key, (usedAt.get(key) ?? new Set()).add(nodeId));
  return screens.flatMap(({ key, body }) => {
    const nodes = usedAt.get(key);
    if (nodes?.size) return [...nodes].flatMap((n) => ownFieldsOf(key, screenForNode(body, n)));
    return body.nodeId ? ownFieldsOf(key, body) : [];
  });
}

/**
 * The screen as used at another step: its own fields (under its nodeId) move under `nodeId`, with
 * the conditions and expressions that read them (JSON Logic vars). A screen is a template, so one screen can serve
 * several task steps, each writing its own output. A screen saved without a step ("") is rebased
 * the same way: its own fields are the ones under "".
 */
export function screenForNode<T extends ScreenBody>(screen: T, nodeId: string): T {
  const from = screen.nodeId ?? '';
  if (from === nodeId) return screen;
  const move = (p: string) => (p.startsWith(`${from}.`) ? `${nodeId}.${p.slice(from.length + 1)}` : p);
  // Only data references move: JSON Logic {"var": "path"} or {"var": ["path", default]}.
  const ref = (v: unknown): unknown =>
    typeof v === 'string' ? move(v) : Array.isArray(v) && typeof v[0] === 'string' ? [move(v[0]), ...v.slice(1).map(deep)] : deep(v);
  const deep = (x: unknown): unknown =>
    Array.isArray(x) ? x.map(deep)
      : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === 'var' ? ref(v) : deep(v)])) : x;
  const props = (screen.dataSchema?.properties ?? {}) as Record<string, unknown>;
  const { [from]: own, ...rest } = props;
  return {
    ...screen,
    nodeId,
    dataSchema: { ...screen.dataSchema, properties: own === undefined ? rest : { ...rest, [nodeId]: own } },
    fields: screen.fields.map((f) => ({
      ...f,
      path: move(f.path),
      ...(f.config ? { config: deep(f.config) as Record<string, unknown> } : {}),
      ...(f.visibleWhen ? { visibleWhen: deep(f.visibleWhen) as FieldDef['visibleWhen'] } : {}),
      ...(typeof f.required === 'object' ? { required: deep(f.required) as FieldDef['required'] } : {}),
    })),
  };
}

/** Moves `{ var: "from.x" }` paths in a JSON Logic expression to `{ var: "to.x" }`. */
function rebaseVars(e: unknown, from: string, to: string): unknown {
  if (Array.isArray(e)) return e.map((x) => rebaseVars(x, from, to));
  if (!e || typeof e !== 'object') return e;
  return Object.fromEntries(Object.entries(e).map(([k, v]) => {
    if (k === 'var') {
      const move = (p: unknown) => (typeof p === 'string' && (p === from || p.startsWith(`${from}.`)) ? `${to}${p.slice(from.length)}` : p);
      return [k, Array.isArray(v) ? [move(v[0]), ...v.slice(1)] : move(v)];
    }
    return [k, rebaseVars(v, from, to)];
  }));
}

/**
 * Screen / section template (FR-UI-10): copies the own fields of another screen into this one.
 * Paths, conditions and computed expressions move from the source step to this step; access is
 * reset to edit for `roles` (the teams of this screen), since teams differ between workflows.
 * Fields of earlier steps are not copied (they depend on the source workflow), nor fields whose
 * path is already taken here.
 */
export function fromTemplate(target: ScreenBody, source: ScreenBody, roles: string[]): { body: ScreenBody; added: string[]; skipped: string[] } {
  const added: string[] = [];
  const skipped: string[] = [];
  const fields = [...target.fields];
  const clash = (p: string) => fields.some((f) => f.path === p || f.path.startsWith(`${p}.`) || p.startsWith(`${f.path}.`));
  for (const f of source.fields) {
    if (!isOwn(source.nodeId, f.path)) continue;
    const path = `${target.nodeId}${f.path.slice(source.nodeId.length)}`;
    if (clash(path)) { skipped.push(path); continue; }
    const move = <T>(x: T): T => rebaseVars(x, source.nodeId, target.nodeId) as T;
    fields.push({
      ...f,
      path,
      ...(f.config ? { config: move(f.config) } : {}),
      ...(f.visibleWhen !== undefined ? { visibleWhen: move(f.visibleWhen) } : {}),
      ...(typeof f.required === 'object' ? { required: move(f.required) } : {}),
      access: Object.fromEntries(roles.map((r) => [r, f.component === 'core.computed' ? 'read' as const : 'edit' as const])),
    });
    added.push(path);
  }
  return { body: { ...target, fields }, added, skipped };
}
