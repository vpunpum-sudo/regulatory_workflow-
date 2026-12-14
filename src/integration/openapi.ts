/**
 * OpenAPI 3 document → draft connector (FR-AI-04, MVP: OpenAPI). A pure conversion with no network
 * and no model: it only reads the document it is given. The draft is always in mock mode, with
 * fixtures made from the document's own examples (or placeholders), and is never saved by this code;
 * a person reviews it, fills in the secret and switches to live on their own.
 */
import { redact } from '../ai/redact.js';
import { connectorProblems, type ConnectorConfig, type Fixture, type Operation } from './config.js';

export interface OpenApiDraft {
  title: string;
  config: ConnectorConfig;
  /** The document's one-line description of each operation (by operation key), for readers and for the AI naming step. */
  summaries: Record<string, string>;
  /** Things a person must decide or check before the connector is useful. */
  warnings: string[];
  /** Problems found by the normal connector validation (empty when the draft can be saved). */
  problems: string[];
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
const MAX_OPERATIONS = 100;
const NAME = /^[a-z][a-z0-9_]{0,62}$/;

type Json = Record<string, unknown>;
/** Masks personal data in every string of an example. */
const maskStrings = (v: unknown): unknown =>
  typeof v === 'string' ? redact(v).text
    : Array.isArray(v) ? v.map(maskStrings)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskStrings(x)]))
        : v;

const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined);

/** `getPetById` → `get_pet_by_id`, `List Items` → `list_items`. */
export function snake(raw: string): string {
  const s = raw
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();
  return /^[a-z]/.test(s) ? s.slice(0, 63) : `op_${s}`.slice(0, 63);
}

/** Follows a local `#/...` reference; anything else is left alone. */
function deref(doc: Json, v: unknown, depth = 0): unknown {
  const o = obj(v);
  if (o && typeof o.$ref === 'string' && o.$ref.startsWith('#/') && depth < 8) {
    let at: unknown = doc;
    for (const part of o.$ref.slice(2).split('/')) at = obj(at)?.[part.replace(/~1/g, '/').replace(/~0/g, '~')];
    return deref(doc, at, depth + 1);
  }
  return v;
}

/** A small placeholder value for a JSON Schema, used only when the document has no example. */
function sample(doc: Json, schema: unknown, depth = 0): unknown {
  const s = obj(deref(doc, schema));
  if (!s || depth > 4) return null;
  if (s.example !== undefined) return s.example;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  switch (s.type) {
    case 'string': return s.format === 'date' ? '2026-01-01' : s.format === 'date-time' ? '2026-01-01T00:00:00Z' : 'sample';
    case 'integer': case 'number': return 0;
    case 'boolean': return true;
    case 'array': return [sample(doc, s.items, depth + 1)];
    default: {
      const props = obj(s.properties);
      if (!props) return {};
      return Object.fromEntries(Object.entries(props).slice(0, 20).map(([k, v]) => [k, sample(doc, v, depth + 1)]));
    }
  }
}

function exampleOf(doc: Json, response: unknown): unknown {
  const content = obj(obj(deref(doc, response))?.content);
  const json = obj(content?.['application/json']) ?? obj(Object.values(content ?? {})[0]);
  if (!json) return undefined;
  if (json.example !== undefined) return json.example;
  const first = Object.values(obj(json.examples) ?? {})[0];
  const ex = obj(deref(doc, first));
  if (ex && ex.value !== undefined) return ex.value;
  return json.schema === undefined ? undefined : sample(doc, json.schema);
}

export function draftFromOpenApi(spec: unknown): OpenApiDraft {
  let doc = spec;
  if (typeof doc === 'string') {
    try { doc = JSON.parse(doc); } catch { throw new Error('the document must be JSON (YAML is not supported yet)'); }
  }
  const root = obj(doc);
  if (!root || typeof root.openapi !== 'string' || !root.openapi.startsWith('3.')) throw new Error('only OpenAPI 3.x documents are supported');
  const paths = obj(root.paths);
  if (!paths || !Object.keys(paths).length) throw new Error('the document has no paths');

  const warnings: string[] = [];
  const title = String(obj(root.info)?.title ?? 'API').slice(0, 200);

  let baseUrl = 'https://example.invalid';
  const server = typeof obj((root.servers as unknown[] | undefined)?.[0])?.url === 'string' ? (obj((root.servers as unknown[])[0])!.url as string) : null;
  if (server && /^https?:\/\/[^\s?#@]+$/.test(server) && !server.includes('{')) baseUrl = server.replace(/\/+$/, '');
  else warnings.push(`servers: no usable http(s) server URL, so baseUrl is a placeholder (${baseUrl}). Set the real address before going live.`);

  const schemes = obj(obj(root.components)?.securitySchemes) ?? {};
  if (Object.keys(schemes).length) {
    warnings.push(`security: the document describes ${Object.keys(schemes).join(', ')}. The draft has no auth; add a secret and the matching auth type yourself.`);
  }

  const operations: Record<string, Operation> = {};
  const summaries: Record<string, string> = {};
  const fixtures: Fixture[] = [];
  let seen = 0;
  for (const [path, item] of Object.entries(paths)) {
    const pathItem = obj(deref(root, item));
    if (!pathItem) continue;
    for (const method of METHODS) {
      const op = obj(deref(root, pathItem[method]));
      if (!op) continue;
      if (++seen > MAX_OPERATIONS) { warnings.push(`only the first ${MAX_OPERATIONS} operations were read`); break; }
      const label = `${method.toUpperCase()} ${path}`;
      if (!/^\/[^\s?#]*$/.test(path)) { warnings.push(`${label}: path is not supported, skipped`); continue; }

      let key = snake(typeof op.operationId === 'string' ? op.operationId : `${method}_${path}`);
      for (let n = 2; operations[key]; n++) key = `${key.slice(0, 58)}_${n}`;
      if (!NAME.test(key)) { warnings.push(`${label}: could not make an operation name, skipped`); continue; }

      const params = [...((pathItem.parameters as unknown[]) ?? []), ...((op.parameters as unknown[]) ?? [])].map((x) => obj(deref(root, x))).filter((x): x is Json => !!x);
      // Path placeholders are filled from the input by name, so they may be renamed freely.
      const newPath = path.replace(/\{([^}]+)\}/g, (_, name: string) => `{${snake(name)}}`);
      const query: Operation['query'] = [];
      for (const prm of params) {
        if (prm.in !== 'query' || typeof prm.name !== 'string') continue;
        if (!/^[a-z][a-z0-9_]*$/.test(prm.name)) { warnings.push(`${label}: query parameter "${prm.name}" needs a lower-case name here, skipped`); continue; }
        query.push({ target: prm.name, expr: { var: prm.name }, ...(prm.required ? { required: true } : {}) });
      }
      const operation: Operation = { method: method.toUpperCase() as Operation['method'], path: newPath };
      if (query.length) operation.query = query;
      operations[key] = operation;
      const text = typeof op.summary === 'string' ? op.summary : typeof op.description === 'string' ? op.description : '';
      if (text) summaries[key] = text.replace(/\s+/g, ' ').trim().slice(0, 200);

      const responses = obj(op.responses) ?? {};
      const ok = Object.keys(responses).filter((c) => /^2\d\d$/.test(c)).sort()[0];
      if (ok) {
        const body = exampleOf(root, responses[ok]);
        const fx: Fixture = { operation: key, status: Number(ok) };
        if (body !== undefined) fx.body = maskStrings(body);
        fixtures.push(fx);
      } else {
        fixtures.push({ operation: key, status: 200, body: {} });
        warnings.push(`${label}: no 2xx response in the document, the fixture answers 200 with {}`);
      }
    }
  }
  if (!Object.keys(operations).length) throw new Error('no usable operations were found');

  const config: ConnectorConfig = { baseUrl, mode: 'mock', auth: { type: 'none' }, operations, fixtures };
  return { title, config, summaries, warnings, problems: connectorProblems(config) };
}
