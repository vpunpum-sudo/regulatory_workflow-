import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Db } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import { Directory, type Principal } from '../iam/directory.js';
import { AuthenticationError, bearerToken, type TokenVerifier } from '../iam/oidc.js';
import { ForbiddenError, Policy } from '../iam/policy.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import { SubmissionRejected } from '../ui/task-screens.js';
import type { TaskInbox } from '../work/inbox.js';

/**
 * HTTP API (Phase 2). Every request carries an OIDC bearer token; the principal is synced from
 * its claims and every action goes through the central policy. JSON in, JSON out.
 * Errors: 401 unauthenticated, 403 forbidden, 404 not found, 409 conflict, 422 invalid input.
 */

export interface ApiDeps {
  db: Db;
  verifier: TokenVerifier;
  inbox: TaskInbox;
  backend: ExecutionBackend;
  /** How long a verified token's principal is reused before claims are synced again. */
  principalTtlMs?: number;
}

type Handler = (ctx: { p: Principal; params: Record<string, string>; body: any; query: URLSearchParams }) => Promise<unknown>;

const MAX_BODY = 1_000_000;

export function createApi(deps: ApiDeps): Server {
  const directory = new Directory(deps.db);
  const policy = new Policy(deps.db);
  const cache = new Map<string, { p: Principal; until: number }>();
  const ttl = deps.principalTtlMs ?? 60_000;

  const routes: Array<[string, RegExp, Handler]> = [];
  const route = (method: string, path: string, h: Handler) =>
    routes.push([method, new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), h]);

  route('GET', '/api/me', async ({ p }) => ({ username: p.username, roles: [...p.roles].sort(), teams: [...p.teams].sort() }));
  route('GET', '/api/tasks', async ({ p, query }) => (query.get('view') === 'team' ? deps.inbox.team(p) : deps.inbox.mine(p)));
  route('GET', '/api/tasks/:id/screen', async ({ p, params }) => deps.inbox.open(p, params.id!));
  route('POST', '/api/tasks/:id/claim', async ({ p, params }) => (await deps.inbox.claim(p, params.id!), { ok: true }));
  route('POST', '/api/tasks/:id/release', async ({ p, params }) => (await deps.inbox.release(p, params.id!), { ok: true }));
  route('POST', '/api/tasks/:id/delegate', async ({ p, params, body }) => (await deps.inbox.delegate(p, params.id!, str(body, 'username')), { ok: true }));
  route('POST', '/api/tasks/:id/reroute', async ({ p, params, body }) => (await deps.inbox.reroute(p, params.id!, str(body, 'team'), str(body, 'reason')), { ok: true }));
  route('GET', '/api/tasks/:id/comments', async ({ p, params }) => deps.inbox.comments(p, params.id!));
  route('POST', '/api/tasks/:id/comments', async ({ p, params, body }) => (await deps.inbox.addComment(p, params.id!, str(body, 'body')), { ok: true }));
  route('POST', '/api/tasks/:id/complete', async ({ p, params, body }) => {
    if (!body || typeof body.data !== 'object' || Array.isArray(body.data)) throw new ValidationError('body.data must be an object');
    const t = await deps.inbox.complete(p, params.id!, body.data);
    return { taskId: t.id, status: t.status };
  });
  route('POST', '/api/workflows/:key/instances', async ({ p, params, body }) => {
    await policy.enforce(p, 'instance.start', { type: 'workflow', id: params.key });
    const rel = await deps.db.query<{ runtime_definition_id: string }>(
      `SELECT r.runtime_definition_id FROM design.releases r JOIN design.artifacts a ON a.id = r.workflow_artifact_id
        WHERE a.kind = 'workflow' AND a.key = $1 ORDER BY r.release_no DESC LIMIT 1`, [params.key],
    );
    if (!rel.rowCount) throw new NotFoundError(`workflow "${params.key}" has no release`);
    const input = body?.input ?? {};
    if (typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('body.input must be an object');
    const inst = await deps.backend.start(rel.rows[0]!.runtime_definition_id, input, p.username, {
      idempotencyKey: typeof body?.idempotencyKey === 'string' ? `${p.userId}:${body.idempotencyKey}` : undefined,
    });
    return { instanceId: inst.id, status: inst.status };
  });

  async function principal(req: IncomingMessage): Promise<Principal> {
    const token = bearerToken(req.headers.authorization);
    const key = createHash('sha256').update(token).digest('hex');
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.p;
    const claims = await deps.verifier.verify(token);
    const { principal: p } = await directory.signIn(claims);
    if (cache.size > 10_000) cache.clear();
    cache.set(key, { p, until: Date.now() + ttl });
    return p;
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      let handler: Handler | undefined;
      let params: Record<string, string> = {};
      let pathKnown = false;
      for (const [m, re, h] of routes) {
        const match = re.exec(url.pathname);
        if (!match) continue;
        pathKnown = true;
        if (m === req.method) {
          handler = h;
          params = { ...match.groups };
          break;
        }
      }
      if (!handler) return send(res, pathKnown ? 405 : 404, { error: pathKnown ? 'method not allowed' : 'not found' });
      const p = await principal(req);
      const body = req.method === 'POST' ? await readJson(req) : undefined;
      send(res, 200, await handler({ p, params, body, query: url.searchParams }));
    } catch (err) {
      const [status, code] =
        err instanceof AuthenticationError ? [401, 'unauthenticated']
          : err instanceof ForbiddenError ? [403, 'forbidden']
            : err instanceof NotFoundError ? [404, 'not_found']
              : err instanceof ConflictError ? [409, 'conflict']
                : err instanceof SubmissionRejected ? [422, 'submission_rejected']
                  : err instanceof ValidationError ? [422, 'invalid']
                    : [500, 'internal'];
      if (status === 500) console.error(err);
      send(res, status, {
        error: code,
        message: status === 500 ? 'internal error' : (err as Error).message,
        ...(err instanceof SubmissionRejected ? { fields: err.errors } : {}),
      }, status === 401 ? { 'www-authenticate': 'Bearer' } : {});
    }
  });
}

function str(body: any, key: string): string {
  const v = body?.[key];
  if (typeof v !== 'string' || !v.trim()) throw new ValidationError(`body.${key} is required`);
  return v;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new ValidationError('request body too large');
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new ValidationError('content-type must be application/json');
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new ValidationError('invalid JSON');
  }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(JSON.stringify(body));
}
