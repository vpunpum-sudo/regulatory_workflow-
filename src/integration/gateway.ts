/**
 * Integration Gateway (ARCHITECTURE §6): the only way a workflow reaches another system.
 *
 * Every call: Egress Allow-list (live mode), rate limit, timeout, auth from an encrypted secret,
 * an Idempotency-Key header, and a call log with secrets and sensitive fields masked. Redirects
 * are not followed, so an allowed host cannot send the call somewhere else.
 *
 * A service step uses it with handler `integration:<connector>.<operation>`. The worker retries
 * timeouts, network errors, 429 and 5xx; other failures are final (an incident).
 */
import { randomUUID } from 'node:crypto';
import { run } from '../data/expression.js';
import { buildInput, getPath } from '../data/mapping.js';
import type { Db } from '../db/pool.js';
import type { HandlerContext, ServiceHandler } from '../runtime/backend.js';
import type { ConnectorConfig, Fixture, Operation } from './config.js';
import { sign } from './inbound.js';
import type { Keyring } from './secrets.js';

export class IntegrationError extends Error {
  constructor(message: string, readonly retryable: boolean, readonly status?: number) {
    super(message);
    this.name = 'IntegrationError';
  }
}

export interface CallContext {
  idempotencyKey?: string;
  signal?: AbortSignal;
  instanceId?: string;
  nodeId?: string;
  attempt?: number;
}

const MASK = '••••';
const SENSITIVE = /pass(word)?|secret|token|authorization|api[-_]?key|cookie|credential/i;
const LOG_LIMIT = 8_000;

/** Copy with sensitive keys and known secret values masked. */
export function redact(v: unknown, extraKeys: Set<string>, secrets: string[]): unknown {
  if (typeof v === 'string') return secrets.some((s) => s && v.includes(s)) ? MASK : v;
  if (Array.isArray(v)) return v.map((x) => redact(x, extraKeys, secrets));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, SENSITIVE.test(k) || extraKeys.has(k) ? MASK : redact(x, extraKeys, secrets)]));
  }
  return v;
}

const clip = (v: unknown) => {
  const s = JSON.stringify(v ?? null);
  return s.length > LOG_LIMIT ? { truncated: true, preview: s.slice(0, LOG_LIMIT) } : v ?? null;
};

/** URL with sensitive query parameters masked. */
function maskUrl(raw: string, extra: Set<string>, secrets: string[]): string {
  if (!raw) return raw;
  const u = new URL(raw);
  for (const k of [...u.searchParams.keys()]) if (SENSITIVE.test(k) || extra.has(k)) u.searchParams.set(k, MASK);
  return String(redact(u.toString(), extra, secrets));
}

/** `host:port` (port only when given) of a URL, lower case. */
const hostOf = (u: URL) => (u.port ? `${u.hostname}:${u.port}` : u.hostname).toLowerCase();

export class IntegrationGateway {
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private readonly tokens = new Map<string, { token: string; expires: number }>();
  private readonly windows = new Map<string, number[]>();
  private readonly mockOnly: boolean;

  constructor(
    private readonly db: Db,
    private readonly keyring: Keyring | null,
    /** mockOnly (simulation): every connector answers from its fixtures; nothing leaves the process. */
    opts: { fetch?: typeof fetch; now?: () => number; mockOnly?: boolean } = {},
  ) {
    this.fetch = opts.fetch ?? fetch;
    this.now = opts.now ?? Date.now;
    this.mockOnly = opts.mockOnly ?? false;
  }

  /** Service handler for `connector.operation`, or undefined when the name is not of that form. */
  handler(name: string): ServiceHandler | undefined {
    const m = /^([a-z][a-z0-9_]{0,62})\.([a-z][a-z0-9_]{0,62})$/.exec(name);
    if (!m) return undefined;
    return (input, ctx: HandlerContext) => this.call(m[1]!, m[2]!, input, ctx);
  }

  async call(connectorKey: string, opKey: string, input: Record<string, unknown>, ctx: CallContext = {}): Promise<Record<string, unknown>> {
    const row = (await this.db.query<{ config: ConnectorConfig }>('SELECT config FROM integ.connectors WHERE key = $1', [connectorKey])).rows[0];
    if (!row) throw new IntegrationError(`connector "${connectorKey}" does not exist`, false);
    const c = row.config;
    const op = c.operations[opKey];
    if (!op) throw new IntegrationError(`connector "${connectorKey}" has no operation "${opKey}"`, false);

    const started = this.now();
    const secrets: string[] = [];
    const extra = new Set(c.sensitiveFields ?? []);
    let url = '';
    let request: Record<string, unknown> = {};
    const log = async (out: { status?: number; body?: unknown; error?: string }) => {
      await this.db.query(
        `INSERT INTO integ.call_log (connector_key, operation, mode, instance_id, node_id, attempt, method, url, request, status, response, error, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [connectorKey, opKey, this.mockOnly ? 'mock' : c.mode, ctx.instanceId ?? null, ctx.nodeId ?? null, ctx.attempt ?? null, op.method,
          maskUrl(url, extra, secrets), JSON.stringify(clip(redact(request, extra, secrets))), out.status ?? null,
          out.body === undefined ? null : JSON.stringify(clip(redact(out.body, extra, secrets))), out.error ? String(redact(out.error, extra, secrets)) : null,
          Math.max(0, Math.round(this.now() - started))],
      );
    };

    try {
      const req = this.render(c, op, input);
      url = req.url;
      request = { query: req.query, body: req.body, headers: { ...op.headers } };
      this.rateLimit(connectorKey, c.rateLimitPerMinute);
      const res = c.mode === 'mock' || this.mockOnly
        ? await this.mock(c.fixtures ?? [], opKey, input, ctx.signal)
        : await this.live(connectorKey, c, op, req, ctx, secrets);
      await log({ status: res.status, body: res.body });
      if (res.status === 429 || res.status >= 500) throw new IntegrationError(`${connectorKey}.${opKey}: HTTP ${res.status}`, true, res.status);
      if (res.status >= 300) throw new IntegrationError(`${connectorKey}.${opKey}: HTTP ${res.status}`, false, res.status);
      const raw = { status: res.status, body: res.body };
      return op.response ? buildInput(op.response, raw) : raw;
    } catch (err) {
      const e = err instanceof IntegrationError ? err
        : (err as Error).name === 'MappingError' || (err as Error).name === 'ValidationError' ? new IntegrationError((err as Error).message, false)
          : new IntegrationError(`${connectorKey}.${opKey}: ${(err as Error).message}`, true);
      if (e.status === undefined) await log({ error: e.message });
      throw e;
    }
  }

  private render(c: ConnectorConfig, op: Operation, input: Record<string, unknown>) {
    const path = op.path.replace(/\{([a-z][a-z0-9_.]*)\}/g, (_, name: string) => {
      const v = getPath(input, name);
      if (v === undefined || v === null || typeof v === 'object') throw new IntegrationError(`path value "${name}" is missing`, false);
      return encodeURIComponent(String(v));
    });
    const url = new URL(c.baseUrl.replace(/\/+$/, '') + path);
    const query = op.query ? buildInput(op.query, input) : {};
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
    const hasBody = op.method !== 'GET' && op.method !== 'DELETE';
    const body = hasBody ? (op.body ? buildInput(op.body, input) : input) : undefined;
    return { url: url.toString(), query, body };
  }

  private rateLimit(key: string, perMinute?: number) {
    if (!perMinute) return;
    const now = this.now();
    const recent = (this.windows.get(key) ?? []).filter((t) => t > now - 60_000);
    if (recent.length >= perMinute) throw new IntegrationError(`${key}: rate limit of ${perMinute} calls a minute reached`, true, 429);
    recent.push(now);
    this.windows.set(key, recent);
  }

  private async mock(fixtures: Fixture[], opKey: string, input: Record<string, unknown>, signal?: AbortSignal) {
    const f = fixtures.find((x) => x.operation === opKey && (x.when === undefined || Boolean(run(x.when, { input }))));
    if (!f) throw new IntegrationError(`mock: no fixture matches operation "${opKey}"`, false);
    if (f.delayMs) {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, f.delayMs);
        signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')); }, { once: true });
      });
    }
    if (f.error) throw new IntegrationError(`mock: ${f.error}`, true);
    return { status: f.status ?? 200, body: f.body ?? null };
  }

  private async allowed(raw: string): Promise<void> {
    const u = new URL(raw);
    const host = hostOf(u);
    const { rowCount } = await this.db.query('SELECT 1 FROM integ.egress_allowlist WHERE host = $1 OR host = $2', [host, u.hostname.toLowerCase()]);
    if (!rowCount) throw new IntegrationError(`egress to "${host}" is not on the allow-list`, false);
  }

  /** A secret's value, for server-side use only (auth headers, webhook signatures). */
  async secret(name: string): Promise<string> {
    if (!this.keyring) throw new IntegrationError('secrets are unavailable: INTEGRATION_KEK is not set', false);
    const r = (await this.db.query('SELECT kek_id, wrapped_dek, ciphertext, expires_at FROM integ.secrets WHERE key = $1', [name])).rows[0];
    if (!r) throw new IntegrationError(`secret "${name}" does not exist`, false);
    if (r.expires_at && new Date(r.expires_at).getTime() <= this.now()) throw new IntegrationError(`secret "${name}" has expired`, false);
    return this.keyring.decrypt(name, { kekId: r.kek_id, wrappedDek: r.wrapped_dek, ciphertext: r.ciphertext });
  }

  private async authHeaders(key: string, c: ConnectorConfig, secrets: string[], signal: AbortSignal, bodyText: string, deliveryId?: string): Promise<Record<string, string>> {
    const a = c.auth;
    if (a.type === 'none') return {};
    const value = await this.secret(a.secret);
    secrets.push(value);
    if (a.type === 'hmac') {
      const ts = String(Math.floor(this.now() / 1000));
      return { 'x-timestamp': ts, 'x-signature': sign(value, ts, bodyText), 'x-delivery-id': deliveryId ?? randomUUID() };
    }
    if (a.type === 'api_key') return { [a.header ?? 'X-API-Key']: value };
    if (a.type === 'basic') {
      const b64 = Buffer.from(value).toString('base64');
      secrets.push(b64);
      return { authorization: `Basic ${b64}` };
    }
    const cached = this.tokens.get(key);
    if (cached && cached.expires > this.now() + 5_000) {
      secrets.push(cached.token);
      return { authorization: `Bearer ${cached.token}` };
    }
    await this.allowed(a.tokenUrl);
    const res = await this.fetch(a.tokenUrl, {
      method: 'POST',
      redirect: 'manual',
      signal,
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: a.clientId, client_secret: value, ...(a.scope ? { scope: a.scope } : {}) }),
    });
    const body = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
    if (!res.ok || typeof body.access_token !== 'string') {
      throw new IntegrationError(`${key}: token request failed (HTTP ${res.status})`, res.status >= 500 || res.status === 429);
    }
    secrets.push(body.access_token);
    this.tokens.set(key, { token: body.access_token, expires: this.now() + (Number(body.expires_in) || 300) * 1000 });
    return { authorization: `Bearer ${body.access_token}` };
  }

  private async live(key: string, c: ConnectorConfig, op: Operation, req: { url: string; body?: unknown }, ctx: CallContext, secrets: string[]) {
    await this.allowed(req.url);
    const timeoutMs = op.timeoutMs ?? c.timeoutMs ?? 10_000;
    const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(ctx.signal ? [ctx.signal] : [])]);
    const bodyText = req.body === undefined ? '' : JSON.stringify(req.body);
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...op.headers,
      ...(await this.authHeaders(key, c, secrets, signal, bodyText, ctx.idempotencyKey)),
      ...(ctx.idempotencyKey ? { 'idempotency-key': ctx.idempotencyKey } : {}),
      ...(req.body !== undefined ? { 'content-type': 'application/json' } : {}),
    };
    let res: Response;
    try {
      res = await this.fetch(req.url, { method: op.method, headers, redirect: 'manual', signal, body: req.body === undefined ? undefined : bodyText });
    } catch (err) {
      const name = (err as Error).name;
      throw new IntegrationError(name === 'TimeoutError' || name === 'AbortError' ? `${key}: timed out after ${timeoutMs} ms` : `${key}: ${(err as Error).message}`, true);
    }
    if (res.status >= 300 && res.status < 400) return { status: res.status, body: { redirect: 'not followed' } };
    const text = await res.text();
    let body: unknown = text;
    try { body = text ? JSON.parse(text) : null; } catch { /* keep the text */ }
    if (res.status === 401) this.tokens.delete(key);
    return { status: res.status, body };
  }
}
