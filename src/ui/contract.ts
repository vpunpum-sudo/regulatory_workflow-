/**
 * Contract test of a UI component (COMPONENT_SPEC §3–4, "Sandbox Tested"). The same checks run for
 * every core component in CI and for a new component before it is published (Scenario E):
 *
 * 1. the manifest is valid (shape, schemas, example configuration);
 * 2. the value schema for the example configuration binds to a type the component declares;
 * 3. the example values the component may write pass that schema, and the invalid ones fail;
 * 4. on a one-field screen: the screen validates, the field projects as edit / read per role,
 *    each valid value is accepted by the server and stored as given, each invalid one is refused,
 *    and a role with read access cannot write it (read-only components cannot be written at all);
 * 5. the renderer draws the field in edit and in read mode, in Thai and English, without
 *    throwing; read mode has no form inputs.
 */
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { addUiFormats } from './formats.js';
import { schemaForComponent } from './designer.js';
import { ComponentRegistry, coreComponents, manifestProblems, type ComponentManifest } from './registry.js';
import { ScreenRenderer } from './renderer.js';
import { applySubmission, getPath, project, validateScreen } from './screen.js';
import type { ScreenDefinition } from './types.js';

const ajv = new Ajv({ allErrors: true, strict: true });
addFormats.default(ajv);
addUiFormats(ajv);
ajv.addKeyword({ keyword: 'x-kind', schemaType: 'string' });

const isReadOnly = (c: ComponentManifest) => !c.permissions.requires.includes('field.write');

/** A one-field screen: role "writer" may edit the field (unless the component is read-only), "reader" may read it. */
export function contractScreen(c: ComponentManifest): ScreenDefinition {
  const schema = schemaForComponent(c.key, c.examples.config, c);
  return {
    key: `contract_${c.key.replace('.', '_')}`,
    version: 1,
    nodeId: 'n',
    dataSchema: { type: 'object', properties: { n: { type: 'object', properties: { v: schema } } } },
    fields: [{ path: 'n.v', component: c.key, label: { th: `ทดสอบ ${c.name.th}`, en: `Test ${c.name.en}` }, config: c.examples.config,
      access: { writer: isReadOnly(c) ? 'read' : 'edit', reader: 'read' }, layout: { desktop: { span: 12 } } }],
    actions: [{ id: 'submit', label: { th: 'ส่ง', en: 'Submit' }, roles: ['writer'] }],
  };
}

/** Runs the contract of one component against `registry` (which must hold it). Empty when it passes. */
export function contractProblems(c: ComponentManifest, registry: ComponentRegistry = new ComponentRegistry()): string[] {
  const problems = manifestProblems(c);
  if (problems.length) return problems;
  if (registry.get(c.key) !== c) return [`${c.key} is not the registered manifest`];

  // 2–3. value schema and examples
  const schema = schemaForComponent(c.key, c.examples.config, c);
  const kind = (schema['x-kind'] as string | undefined) ?? (schema.type as string | undefined);
  if (!kind || !c.binds.includes(kind)) problems.push(`value schema kind "${kind}" is not in binds [${c.binds.join(', ')}]`);
  const check = ajv.compile(schema);
  c.examples.valid.forEach((v, i) => { if (!check(v)) problems.push(`examples.valid[${i}] fails the value schema: ${ajv.errorsText(check.errors)}`); });
  c.examples.invalid.forEach((v, i) => { if (check(v)) problems.push(`examples.invalid[${i}] passes the value schema`); });

  // 4. screen, projection, server-side submission
  const screen = contractScreen(c);
  try {
    validateScreen(screen, registry);
  } catch (err) {
    return [...problems, `one-field screen does not validate: ${(err as Error).message}`];
  }
  const modes = ['writer', 'reader'].map((r) => project(screen, r, {}).fields[0]?.mode);
  const expected = [isReadOnly(c) ? 'read' : 'edit', 'read'];
  if (modes.join() !== expected.join()) problems.push(`projected modes ${modes.join('/')}, expected ${expected.join('/')}`);
  for (const [i, v] of c.examples.valid.entries()) {
    const r = applySubmission(screen, 'writer', {}, { n: { v } });
    if (isReadOnly(c)) {
      if (r.ok || !r.errors.some((e) => e.code === 'forbidden')) problems.push(`examples.valid[${i}]: a read-only component accepted a submitted value`);
    } else if (!r.ok) {
      problems.push(`examples.valid[${i}] refused by the server: ${r.errors.map((e) => `${e.path} ${e.code}`).join(', ')}`);
    } else if (JSON.stringify(getPath(r.data, 'n.v')) !== JSON.stringify(v)) {
      problems.push(`examples.valid[${i}] was not stored as submitted`);
    }
  }
  if (!isReadOnly(c)) {
    c.examples.invalid.forEach((v, i) => {
      if (applySubmission(screen, 'writer', {}, { n: { v } }).ok) problems.push(`examples.invalid[${i}] accepted by the server`);
    });
    const v = c.examples.valid[0];
    const r = applySubmission(screen, 'reader', {}, { n: { v } });
    if (r.ok || !r.errors.some((e) => e.code === 'forbidden')) problems.push('a role with read access could write the field');
  }

  // 5. rendering
  const value = c.examples.valid[0];
  const data = isReadOnly(c) ? {} : { n: { v: value } };
  for (const locale of ['th', 'en'] as const) {
    for (const role of ['writer', 'reader']) {
      let html: string;
      try {
        html = renderToStaticMarkup(createElement(ScreenRenderer, { projection: project(screen, role, data), registry, locale }));
      } catch (err) {
        problems.push(`render (${role}, ${locale}) threw: ${(err as Error).message}`);
        continue;
      }
      const label = locale === 'th' ? `ทดสอบ ${c.name.th}` : `Test ${c.name.en}`;
      if (!html.includes(label)) problems.push(`render (${role}, ${locale}) does not show the label`);
      if (!html.includes('data-path="n.v"')) problems.push(`render (${role}, ${locale}) does not mark the field with data-path`);
      if (role === 'reader' && /<(input|select|textarea)\b/.test(html)) problems.push(`render (reader, ${locale}) has form inputs in read mode`);
    }
  }
  return problems;
}

/** Contract results for every core component, keyed by component. */
export function coreContract(): Record<string, string[]> {
  const registry = new ComponentRegistry();
  return Object.fromEntries(coreComponents.map((c) => [c.key, contractProblems(c, registry)]));
}
