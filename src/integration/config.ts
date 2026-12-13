/**
 * Connector configuration (ARCHITECTURE §6): base URL, auth with a secret reference, operations
 * (request template + response mapping) and Mock fixtures. Values are built with mapping rules
 * (JSON Logic), the same language as the rest of the platform.
 */
import { Ajv } from 'ajv';
import { mappingProblems, type MappingRule } from '../data/mapping.js';
import { typeOf } from '../data/expression.js';

export type Auth =
  | { type: 'none' }
  | { type: 'api_key'; secret: string; header?: string }
  | { type: 'basic'; secret: string }
  /** Outbound signed webhook (FR-INT-02): x-signature = HMAC-SHA256(secret, `<x-timestamp>.<body>`), same scheme as inbound webhooks. */
  | { type: 'hmac'; secret: string }
  | { type: 'oauth2_cc'; secret: string; tokenUrl: string; clientId: string; scope?: string };

export interface Operation {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path below the base URL; `{name}` is filled from the input (URL-encoded). */
  path: string;
  query?: MappingRule[];
  /** Fixed extra headers (no secrets: those come from auth). */
  headers?: Record<string, string>;
  /** Builds the JSON body from the input. Without it, a POST/PUT/PATCH sends the input itself. */
  body?: MappingRule[];
  /** Shapes the result from `{ status, body }`. Without it, the result is `{ status, body }`. */
  response?: MappingRule[];
  timeoutMs?: number;
}

export interface Fixture {
  operation: string;
  /** JSON Logic over `{ input }`; the first fixture that matches answers. */
  when?: unknown;
  status?: number;
  body?: unknown;
  delayMs?: number;
  /** A network-level failure instead of a response. */
  error?: string;
}

/**
 * Inbound webhook event (FR-INT-02): `deliver` continues instances waiting at a wait node for
 * `<connector>.<event>` whose key equals `correlate` evaluated on `{ body }`; `start` starts the
 * latest release of `workflow` with `input` built from `{ body }` (Inbound API for other systems).
 */
export type InboundEvent =
  | { action: 'deliver'; correlate: unknown }
  | { action: 'start'; workflow: string; input?: MappingRule[]; businessKey?: unknown };

export interface ConnectorConfig {
  baseUrl: string;
  /** mock: answers come from fixtures and nothing leaves the server. */
  mode: 'live' | 'mock';
  auth: Auth;
  timeoutMs?: number;
  rateLimitPerMinute?: number;
  /** Extra field names masked in the call log. */
  sensitiveFields?: string[];
  operations: Record<string, Operation>;
  fixtures?: Fixture[];
  /** Webhooks this system sends us, signed with HMAC-SHA256 using `secret`. */
  inbound?: { secret: string; toleranceSec?: number; events: Record<string, InboundEvent> };
}

const KEY = '^[a-z][a-z0-9_]{0,62}$';
const rules = { type: 'array', items: { type: 'object' } };
const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['baseUrl', 'mode', 'auth', 'operations'],
  properties: {
    baseUrl: { type: 'string', minLength: 1, maxLength: 500 },
    mode: { enum: ['live', 'mock'] },
    auth: {
      type: 'object',
      required: ['type'],
      properties: {
        type: { enum: ['none', 'api_key', 'basic', 'oauth2_cc', 'hmac'] },
        secret: { type: 'string', pattern: KEY },
        header: { type: 'string', pattern: '^[A-Za-z0-9-]{1,64}$' },
        tokenUrl: { type: 'string', maxLength: 500 },
        clientId: { type: 'string', minLength: 1, maxLength: 200 },
        scope: { type: 'string', maxLength: 500 },
      },
      additionalProperties: false,
    },
    timeoutMs: { type: 'integer', minimum: 100, maximum: 60_000 },
    rateLimitPerMinute: { type: 'integer', minimum: 1, maximum: 10_000 },
    sensitiveFields: { type: 'array', items: { type: 'string', maxLength: 100 }, maxItems: 100 },
    operations: {
      type: 'object',
      propertyNames: { pattern: KEY },
      minProperties: 1,
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['method', 'path'],
        properties: {
          method: { enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
          path: { type: 'string', pattern: '^/[^\\s?#]*$', maxLength: 500 },
          query: rules,
          headers: { type: 'object', additionalProperties: { type: 'string', maxLength: 500 } },
          body: rules,
          response: rules,
          timeoutMs: { type: 'integer', minimum: 100, maximum: 60_000 },
        },
      },
    },
    fixtures: {
      type: 'array',
      maxItems: 200,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['operation'],
        properties: {
          operation: { type: 'string', pattern: KEY },
          when: {},
          status: { type: 'integer', minimum: 100, maximum: 599 },
          body: {},
          delayMs: { type: 'integer', minimum: 0, maximum: 30_000 },
          error: { type: 'string', maxLength: 500 },
        },
      },
    },
  },
};
const inboundSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['secret', 'events'],
  properties: {
    secret: { type: 'string', pattern: KEY },
    toleranceSec: { type: 'integer', minimum: 30, maximum: 3600 },
    events: {
      type: 'object',
      propertyNames: { pattern: KEY },
      minProperties: 1,
      additionalProperties: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: { enum: ['deliver', 'start'] },
          correlate: {},
          workflow: { type: 'string', pattern: KEY },
          input: rules,
          businessKey: {},
        },
      },
    },
  },
};
(schema.properties as Record<string, unknown>).inbound = inboundSchema;

const ajv = new Ajv({ allErrors: true, strict: true, strictRequired: false });
const validate = ajv.compile(schema);

/** HTTP(S) URL without credentials, query or fragment. */
export function urlProblem(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return 'is not a URL'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'must be http or https';
  if (u.username || u.password) return 'must not contain credentials';
  if (u.search || u.hash) return 'must not contain a query or fragment';
  return null;
}

/** Problems with a connector configuration; empty when it is valid. */
export function connectorProblems(config: unknown): string[] {
  if (!validate(config)) return (validate.errors ?? []).map((e) => `config${e.instancePath} ${e.message}`);
  const c = config as unknown as ConnectorConfig;
  const problems: string[] = [];
  const bad = urlProblem(c.baseUrl);
  if (bad) problems.push(`baseUrl ${bad}`);
  const a = c.auth as Record<string, unknown>;
  if (c.auth.type !== 'none' && typeof a.secret !== 'string') problems.push(`auth ${c.auth.type} needs a secret`);
  if (c.auth.type === 'oauth2_cc') {
    if (typeof a.tokenUrl !== 'string' || urlProblem(a.tokenUrl)) problems.push('auth oauth2_cc needs a tokenUrl (http/https)');
    if (typeof a.clientId !== 'string') problems.push('auth oauth2_cc needs a clientId');
  }
  for (const [k, op] of Object.entries(c.operations)) {
    for (const part of ['query', 'body', 'response'] as const) {
      if (op[part]) problems.push(...mappingProblems(`operation "${k}" ${part}`, op[part], { sources: null, input: true }));
    }
    for (const h of Object.keys(op.headers ?? {})) {
      if (/^(authorization|cookie|x-api-key|x-signature|x-timestamp|x-delivery-id)$/i.test(h)) problems.push(`operation "${k}": header "${h}" must come from auth, not be written in the config`);
    }
  }
  for (const [k, ev] of Object.entries(c.inbound?.events ?? {})) {
    const e = ev as Record<string, unknown>;
    if (e.action === 'deliver') {
      if (e.correlate === undefined) problems.push(`inbound event "${k}": deliver needs correlate`);
      else problems.push(...typeOf(e.correlate, null).problems.map((m) => `inbound event "${k}": ${m}`));
    } else {
      if (typeof e.workflow !== 'string') problems.push(`inbound event "${k}": start needs workflow`);
      if (e.input) problems.push(...mappingProblems(`inbound event "${k}" input`, e.input, { sources: null, input: true }));
      if (e.businessKey !== undefined) problems.push(...typeOf(e.businessKey, null).problems.map((m) => `inbound event "${k}": ${m}`));
    }
  }
  (c.fixtures ?? []).forEach((f, i) => {
    if (!c.operations[f.operation]) problems.push(`fixture ${i + 1}: operation "${f.operation}" does not exist`);
    if (f.when !== undefined) problems.push(...typeOf(f.when, null).problems.map((m) => `fixture ${i + 1}: ${m}`));
    if (f.status === undefined && f.error === undefined) problems.push(`fixture ${i + 1}: needs a status or an error`);
  });
  return problems;
}
