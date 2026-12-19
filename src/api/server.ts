import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { RateLimiter, SharedRateLimiter } from './rate-limit.js';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Db } from '../db/pool.js';
import type { ApiMetrics } from '../obs/metrics.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import { Directory, type Principal } from '../iam/directory.js';
import { AccessAdmin } from '../iam/access-admin.js';
import { TeamAdmin } from '../iam/team-admin.js';
import { AuthenticationError, bearerToken, type TokenVerifier } from '../iam/oidc.js';
import { ForbiddenError, Policy, selfApprovalAllowed, setSelfApprovalAllowed } from '../iam/policy.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import { SubmissionRejected } from '../ui/task-screens.js';
import { offeredFields } from '../ui/designer.js';
import type { BulkAction, TaskInbox } from '../work/inbox.js';
import type { OutOfOfficeService } from '../work/out-of-office.js';
import type { ArtifactService, ArtifactKind, ExportedVersion } from '../design/artifacts.js';
import { describeDiff, diffGraphs } from '../ai/changeset.js';
import { MAX_UPLOAD_BYTES, ScanUnavailable, type FileService } from '../files/service.js';
import type { IntegrationService } from '../integration/service.js';
import { SignatureError, type InboundWebhooks } from '../integration/inbound.js';
import type { MigrationService } from '../design/migration.js';
import type { SimulationService } from '../sim/service.js';
import type { AiAssistant } from '../ai/assistant.js';
import type { AiAdmin } from '../ai/admin.js';
import type { ComponentService } from '../design/components.js';
import type { DataService } from '../data/service.js';
import type { OpsService } from '../ops/service.js';
import type { AuditService } from '../audit/service.js';
import { TOPICS, type RealtimeHub, type Topic } from './realtime.js';
import { decide } from '../iam/policy.js';

/**
 * HTTP API (Phase 2). Every request carries an OIDC bearer token; the principal is synced from
 * its claims and every action goes through the central policy. JSON in, JSON out.
 * Errors: 401 unauthenticated, 403 forbidden, 404 not found, 409 conflict, 422 invalid input.
 */

export interface ApiDeps {
  db: Db;
  verifier: TokenVerifier;
  /** Where the token is in the request; default is "Authorization: Bearer". Cloudflare Access uses a header of its own. */
  tokenFrom?: (headers: IncomingMessage['headers']) => string;
  /** E-mail addresses that always hold platform_admin (first administrator of a new installation). */
  bootstrapAdmins?: readonly string[];
  /**
   * Central-IdP deployments (AUTH_MODE=oidc): a valid token is not enough, the e-mail must be on the
   * allow list (iam.allowed_users) or be a bootstrap administrator. Managed on /api/admin/access.
   */
  requireAllowlist?: boolean;
  inbox: TaskInbox;
  /** Out of office (hand-over of held work while a user is away); without it the /api/out-of-office routes answer 404. */
  outOfOffice?: OutOfOfficeService;
  backend: ExecutionBackend;
  artifacts?: ArtifactService;
  /** File attachments (doc.file); without it the file routes answer 404. */
  files?: FileService;
  /** Data Dictionary and Reference Data; without it the /api/data routes answer 404. */
  data?: DataService;
  integration?: IntegrationService;
  webhooks?: InboundWebhooks;
  migrations?: MigrationService;
  simulation?: SimulationService;
  /** Component registration (Scenario E). */
  components?: ComponentService;
  /** AI Assistant; without it the /api/ai routes answer 404 and manual editing is unaffected. */
  assistant?: AiAssistant;
  /** AI agent settings page (platform admin): /api/admin/ai. */
  aiAdmin?: AiAdmin;
  /** Operations: dashboard, instances, exception queue (Process Owner, platform admin). */
  ops?: OpsService;
  /** Audit log viewer and hash-chain check (auditor, platform admin). */
  audit?: AuditService;
  /** Push of "something changed" to open browsers (GET /api/events); without it the route answers 404 and pages poll. */
  realtime?: RealtimeHub;
  /** Requests per minute (ASVS V11/V13): per signed-in user, failed sign-ins per address, open routes per address. */
  rateLimit?: { perUser?: number; authFailuresPerIp?: number; openPerIp?: number };
  /** How long a verified token's principal is reused before claims are synced again. */
  principalTtlMs?: number;
  /** Request counters and latency for /metrics (see src/obs/metrics.ts). */
  metrics?: ApiMetrics;
  /** One JSON log line per request on stdout: id, method, route, status, ms, user id. No bodies, tokens or query strings. */
  accessLog?: boolean;
  /**
   * Shared secret of the proxy in front of the API (the Worker in src/worker/static.ts sends it as `x-proxy-secret` together
   * with the visitor's address in `x-client-ip`). Only a request that carries the right secret may name its own client address
   * for rate limiting; without it every visitor behind the proxy would share the proxy's address and one person's failed
   * sign-ins could lock everyone out. Without a secret the connection's address is always used.
   */
  trustedProxySecret?: string;
}

type Handler = (ctx: { p: Principal; params: Record<string, string>; body: any; query: URLSearchParams; headers: IncomingMessage["headers"] }) => Promise<unknown>;

/** A non-JSON answer (file download). */
class Binary {
  constructor(readonly bytes: Buffer, readonly contentType: string, readonly filename: string) {}
}

/** An answer the handler writes itself: an open event stream. */
class Stream {
  constructor(readonly start: (res: ServerResponse, headers: Record<string, string>) => boolean) {}
}

const MAX_BODY = 1_000_000;
const MAX_HOOK_BYTES = 256_000;

/** The address used for per-address rate limits: the connection's, or the one a trusted proxy reports (see ApiDeps.trustedProxySecret). */
export function clientIp(req: Pick<IncomingMessage, 'headers' | 'socket'>, secret?: string): string {
  const direct = req.socket.remoteAddress ?? '?';
  const given = req.headers['x-proxy-secret'];
  const reported = req.headers['x-client-ip'];
  if (secret && typeof given === 'string' && typeof reported === 'string' && given.length === secret.length
      && timingSafeEqual(Buffer.from(given), Buffer.from(secret)) && /^[0-9a-fA-F:.]{3,45}$/.test(reported.trim())) {
    return reported.trim();
  }
  return direct;
}

export interface ApiServer extends Server { routeTable: Array<{ method: string; path: string; open: boolean }> }

export function createApi(deps: ApiDeps): ApiServer {
  const directory = new Directory(deps.db, deps.bootstrapAdmins);
  const auditInfo = (p: Principal, action: string, type: string, id: string, data: Record<string, unknown>) => deps.db.query(
    `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, $4, $5, 'info', $6)`,
    [p.userId, p.subject, action, type, id, data]);
  const policy = new Policy(deps.db);
  const access = new AccessAdmin(deps.db, deps.bootstrapAdmins);
  const teams = new TeamAdmin(deps.db);
  const deniedLogged = new Map<string, number>();
  const cache = new Map<string, { p: Principal; until: number }>();
  const ttl = deps.principalTtlMs ?? 60_000;

  const ooo = () => { if (!deps.outOfOffice) throw new NotFoundError('out of office is not enabled'); return deps.outOfOffice; };
  const routes: Array<[string, RegExp, Handler, boolean, boolean, string]> = [];
  /** raw: the body is passed as bytes. open: no user sign-in (the handler must authenticate the caller itself). */
  const route = (method: string, path: string, h: Handler, raw = false, open = false) =>
    routes.push([method, new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), h, raw, open, path]);
  const limits = {
    perUser: new RateLimiter(deps.rateLimit?.perUser ?? 600),
    // Per address and low traffic: counted in the database so a restart or a second instance cannot reset them.
    authFailures: new SharedRateLimiter(deps.db, 'auth-failures', deps.rateLimit?.authFailuresPerIp ?? 30),
    open: new SharedRateLimiter(deps.db, 'open', deps.rateLimit?.openPerIp ?? 300),
  };

  // Teams that can be chosen for new work; deactivated teams are listed only on /api/admin/teams.
  route('GET', '/api/teams', async () => (await deps.db.query(
    'SELECT t.key, t.name, o.key AS "orgUnit" FROM iam.teams t JOIN iam.org_units o ON o.id = t.org_unit_id WHERE t.active ORDER BY t.key')).rows);
  // Liveness for the host and the keep-awake ping (no sign-in, says nothing about data).
  // Plain: the process is up. With ?db=1 it also asks the database (one cheap query), so an uptime check sees a lost database too.
  route('GET', '/api/health', async ({ query }) => { if (query.get('db') === '1') await deps.db.query('SELECT 1'); return { ok: true }; }, false, true);
  // Push channel: one long-lived response that says which topics changed, never what changed. The page
  // refetches through the normal routes, so team and role rules apply exactly as before.
  route('GET', '/api/events', async ({ p }) => {
    const hub = deps.realtime;
    if (!hub) throw new NotFoundError('realtime is not enabled');
    const may: Record<Topic, boolean> = {
      work: true, teams: true,
      reviews: decide(p, 'workflow.read', { type: 'change_request' }).allow,
      design: decide(p, 'workflow.read', { type: 'workflow' }).allow,
      access: decide(p, 'iam.manage', { type: 'access' }).allow,
    };
    const topics = new Set(TOPICS.filter((t) => may[t]));
    return new Stream((res, headers) => hub.attach(res, p.userId, topics, headers));
  });
  route('GET', '/api/me', async ({ p }) => ({ userId: p.userId, username: p.username, roles: [...p.roles].sort(), teams: [...p.teams].sort(), orgUnits: [...p.orgUnits].sort() }));
  // Org structure is data (AT-31): the platform admin adds an org unit and its teams; people join a
  // team through the IdP group "/org/<team>".
  route('GET', '/api/org-units', async () => (await deps.db.query(
    `SELECT o.key, o.name, p.key AS parent FROM iam.org_units o LEFT JOIN iam.org_units p ON p.id = o.parent_id ORDER BY o.key`)).rows);
  route('POST', '/api/admin/org-units', async ({ p, body }) => {
    const key = str(body, 'key');
    await policy.enforce(p, 'iam.manage', { type: 'org_unit', id: key });
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(key)) throw new ValidationError('key must be lower-case letters, digits or _');
    const parent = opt(body, 'parent');
    if (parent && !(await deps.db.query('SELECT 1 FROM iam.org_units WHERE key = $1', [parent])).rowCount) throw new ValidationError(`unknown org unit "${parent}"`);
    await directory.ensureOrgUnit(key, str(body, 'name'), parent ?? undefined);
    await auditInfo(p, 'iam.org_unit.save', 'org_unit', key, { name: str(body, 'name'), parent });
    return { key };
  });
  // Teams (platform admin): create, rename, deactivate/reactivate; delete only when nothing uses the team.
  route('GET', '/api/admin/teams', async ({ p }) => {
    await policy.enforce(p, 'iam.manage', { type: 'team' });
    return teams.list();
  });
  route('POST', '/api/admin/teams', async ({ p, body }) => {
    await policy.enforce(p, 'iam.manage', { type: 'team', id: typeof body?.key === 'string' ? body.key : undefined });
    const t = await teams.create(body?.key, body?.name, body?.orgUnit);
    await auditInfo(p, 'iam.team.create', 'team', t.key, { name: t.name, orgUnit: t.orgUnit });
    return { key: t.key };
  });
  route('PATCH', '/api/admin/teams/:key', async ({ p, params, body }) => {
    await policy.enforce(p, 'iam.manage', { type: 'team', id: params.key });
    const r = await teams.update(params.key!, { name: body?.name, active: body?.active });
    cache.clear();
    if (r.before.name !== r.after.name) await auditInfo(p, 'iam.team.rename', 'team', r.key, { from: r.before.name, to: r.after.name });
    if (r.before.active !== r.after.active) await auditInfo(p, r.after.active ? 'iam.team.reactivate' : 'iam.team.deactivate', 'team', r.key, { name: r.after.name });
    return { key: r.key, ...r.after };
  });
  route('DELETE', '/api/admin/teams/:key', async ({ p, params }) => {
    await policy.enforce(p, 'iam.manage', { type: 'team', id: params.key });
    const r = await teams.remove(params.key!);
    cache.clear();
    await auditInfo(p, 'iam.team.delete', 'team', r.key, { name: r.name });
    return { key: r.key };
  });
  // Access control (platform admin): who may sign in, and their roles and teams. Changes apply at once.
  route('GET', '/api/admin/access', async ({ p }) => {
    await policy.enforce(p, 'iam.manage', { type: 'access' });
    return access.list();
  });
  route('POST', '/api/admin/access', async ({ p, body }) => {
    await policy.enforce(p, 'iam.manage', { type: 'access' });
    const email = await access.allow(p.userId, str(body, 'email'), opt(body, 'note'));
    cache.clear();
    await auditInfo(p, 'iam.access.allow', 'access', email, { note: opt(body, 'note') });
    return { email };
  });
  route('DELETE', '/api/admin/access/:email', async ({ p, params }) => {
    await policy.enforce(p, 'iam.manage', { type: 'access' });
    const email = await access.revoke(p.userId, decodeURIComponent(params.email!));
    cache.clear();
    await auditInfo(p, 'iam.access.revoke', 'access', email, {});
    return { email };
  });
  // Platform settings (platform admin). allowSelfApproval: an approver may approve their own change.
  route('GET', '/api/admin/settings', async ({ p }) => {
    await policy.enforce(p, 'iam.manage', { type: 'settings' });
    return { allowSelfApproval: await selfApprovalAllowed(deps.db) };
  });
  route('PUT', '/api/admin/settings', async ({ p, body }) => {
    await policy.enforce(p, 'iam.manage', { type: 'settings', id: 'allow_self_approval' });
    if (typeof body?.allowSelfApproval !== 'boolean') throw new ValidationError('allowSelfApproval must be true or false');
    await setSelfApprovalAllowed(deps.db, p.userId, body.allowSelfApproval);
    await auditInfo(p, 'iam.settings.update', 'settings', 'allow_self_approval', { allowSelfApproval: body.allowSelfApproval });
    return { allowSelfApproval: body.allowSelfApproval };
  });
  route('PUT', '/api/admin/users/:id/roles', async ({ p, params, body }) => {
    await policy.enforce(p, 'iam.manage', { type: 'user', id: params.id });
    const roles = await access.setRoles(p.userId, params.id!, strArray(body, 'roles'));
    cache.clear();
    await auditInfo(p, 'iam.user.roles', 'user', params.id!, { roles });
    return { roles };
  });
  route('PUT', '/api/admin/users/:id/teams', async ({ p, params, body }) => {
    await policy.enforce(p, 'iam.manage', { type: 'user', id: params.id });
    const teams = await access.setTeams(params.id!, strArray(body, 'teams'));
    cache.clear();
    await auditInfo(p, 'iam.user.teams', 'user', params.id!, { teams });
    return { teams };
  });
  route('GET', '/api/tasks', async ({ p, query }) => (query.get('view') === 'team' ? deps.inbox.team(p) : deps.inbox.mine(p)));
  route('GET', '/api/tasks/:id/screen', async ({ p, params }) => deps.inbox.open(p, params.id!));
  route('GET', '/api/tasks/:id/flow', async ({ p, params }) => deps.inbox.flow(p, params.id!));
  // Select-many in the task queue: the same checks as the single-task routes, answered per task.
  route('POST', '/api/tasks/bulk', async ({ p, body }) => deps.inbox.bulk(p, str(body, 'action') as BulkAction, strArray(body, 'taskIds'),
    { username: opt(body, 'username') ?? undefined, team: opt(body, 'team') ?? undefined, reason: opt(body, 'reason') ?? undefined }));
  route('GET', '/api/out-of-office', async ({ p, query }) => ({ mine: await ooo().get(p, query.get('user') ?? undefined), team: await ooo().team(p) }));
  route('PUT', '/api/out-of-office', async ({ p, body }) => ooo().set(p, {
    startsAt: str(body, 'startsAt'), endsAt: str(body, 'endsAt'), delegate: opt(body, 'delegate'), note: opt(body, 'note'), username: opt(body, 'user') ?? undefined }));
  route('DELETE', '/api/out-of-office', async ({ p, query }) => (await ooo().cancel(p, query.get('user') ?? undefined), { ok: true }));
  route('POST', '/api/tasks/:id/claim', async ({ p, params }) => (await deps.inbox.claim(p, params.id!), { ok: true }));
  route('POST', '/api/tasks/:id/release', async ({ p, params }) => (await deps.inbox.release(p, params.id!), { ok: true }));
  route('POST', '/api/tasks/:id/delegate', async ({ p, params, body }) => (await deps.inbox.delegate(p, params.id!, str(body, 'username')), { ok: true }));
  route('POST', '/api/tasks/:id/reroute', async ({ p, params, body }) => (await deps.inbox.reroute(p, params.id!, str(body, 'team'), str(body, 'reason')), { ok: true }));
  route('GET', '/api/tasks/:id/comments', async ({ p, params }) => deps.inbox.comments(p, params.id!));
  route('POST', '/api/tasks/:id/comments', async ({ p, params, body }) => (await deps.inbox.addComment(p, params.id!, str(body, 'body')), { ok: true }));
  route('POST', '/api/tasks/:id/delete', async ({ p, params, body }) => (await deps.inbox.deleteWork(p, params.id!, str(body, 'reason')), { ok: true }));
  route('PUT', '/api/tasks/:id/draft', async ({ p, params, body }) => {
    if (!body || typeof body.data !== 'object' || body.data === null || Array.isArray(body.data)) throw new ValidationError('body.data must be an object');
    return deps.inbox.saveDraft(p, params.id!, body.data);
  });
  route('DELETE', '/api/tasks/:id/draft', async ({ p, params }) => (await deps.inbox.discardDraft(p, params.id!), { ok: true }));
  route('POST', '/api/tasks/:id/complete', async ({ p, params, body }) => {
    if (!body || typeof body.data !== 'object' || Array.isArray(body.data)) throw new ValidationError('body.data must be an object');
    const attaching = deps.files ? await deps.files.checkSubmission(p, params.id!, body.data) : [];
    const t = await deps.inbox.complete(p, params.id!, body.data);
    await deps.files?.markAttached(attaching);
    return { taskId: t.id, status: t.status };
  });
  if (deps.files) {
    const files = deps.files;
    // Upload: raw bytes in the body, ?field=<doc.file path>&name=<file name>.
    route('POST', '/api/tasks/:id/files', async ({ p, params, body, query }) =>
      files.upload(p, params.id!, query.get('field') ?? '', query.get('name') ?? 'file', body as Buffer, query.get('replaces') ?? undefined), true);
    route('GET', '/api/tasks/:id/files', async ({ p, params }) => files.list(p, params.id!));
    route('GET', '/api/tasks/:id/files/:fileId/annotations', async ({ p, params }) => files.annotations(p, params.id!, params.fileId!));
    route('PUT', '/api/tasks/:id/files/:fileId/annotations', async ({ p, params, body }) =>
      files.saveAnnotations(p, params.id!, params.fileId!, body?.layer, typeof body?.baseVersion === 'number' ? body.baseVersion : 0));
    route('GET', '/api/tasks/:id/files/:fileId', async ({ p, params }) => {
      const f = await files.read(p, params.id!, params.fileId!);
      return new Binary(f.bytes, f.meta.contentType, f.meta.name);
    });
  }
  if (deps.data) {
    const data = deps.data;
    route('GET', '/api/data/fields', async ({ p }) => data.fields(p));
    route('PUT', '/api/data/fields/:key', async ({ p, params, body }) => data.putField(p, {
      key: decodeURIComponent(params.key!), labelTh: str(body, 'labelTh'), labelEn: opt(body, 'labelEn'), dataType: str(body, 'dataType') as never,
      format: opt(body, 'format'), classification: str(body, 'classification') as never, ownerTeam: str(body, 'ownerTeam'), description: opt(body, 'description'),
    }));
    route('GET', '/api/data/fields/:key/history', async ({ p, params }) => data.fieldHistory(p, decodeURIComponent(params.key!)));
    route('GET', '/api/data/fields/:key/usage', async ({ p, params, query }) => data.fieldUsage(p, decodeURIComponent(params.key!), query.get('dataType') ?? undefined));
    route('GET', '/api/data/datasets', async ({ p }) => data.datasets(p));
    route('POST', '/api/data/datasets', async ({ p, body }) => data.createDataset(p, {
      key: str(body, 'key'), name: str(body, 'name'), recordSchema: obj(body, 'recordSchema'), labelField: opt(body, 'labelField') ?? 'name',
      classification: str(body, 'classification') as never, ownerTeam: str(body, 'ownerTeam'),
    }));
    route('GET', '/api/data/datasets/:key/records', async ({ p, params, query }) =>
      data.records(p, params.key!, { on: query.get('on') ?? undefined, all: query.get('all') === 'true' }));
    route('GET', '/api/instances/:id/data', async ({ p, params }) => data.instanceData(p, params.id!));
    route('GET', '/api/data/search', async ({ p, query }) => data.search(p, {
      workflow: query.get('workflow') ?? '', path: query.get('path') ?? '',
      eq: query.get('eq') ?? undefined, from: query.get('from') ?? undefined, to: query.get('to') ?? undefined,
    }));
    route('GET', '/api/data/datasets/:key/usage', async ({ p, params }) => data.datasetUsage(p, params.key!));
    route('PUT', '/api/data/datasets/:key/archive', async ({ p, params, body }) => data.setDatasetArchived(p, params.key!, body?.archived !== false));
    route('DELETE', '/api/data/datasets/:key', async ({ p, params }) => data.deleteDataset(p, params.key!));
    route('DELETE', '/api/data/datasets/:key/records/:code', async ({ p, params }) => data.deleteRecord(p, params.key!, decodeURIComponent(params.code!)));
    route('PUT', '/api/data/datasets/:key/records/:code', async ({ p, params, body }) =>
      data.putRecord(p, params.key!, decodeURIComponent(params.code!), body?.data === null ? null : obj(body, 'data'), opt(body, 'validFrom') ?? undefined));
  }
  const hooks = deps.webhooks;
  if (hooks) {
    // Signed by the sending system (HMAC), not by a user token.
    route('POST', '/api/hooks/:connector/:event', async ({ params, body, headers }) =>
      hooks.receive(params.connector!, params.event!, headers, body as Buffer), true, true);
  }
  const integ = deps.integration;
  if (integ) {
    route('GET', '/api/integration/connectors', async ({ p }) => integ.connectors(p));
    route('PUT', '/api/integration/connectors/:key', async ({ p, params, body }) => integ.putConnector(p, params.key!, {
      name: str(body, 'name'), ownerTeam: str(body, 'ownerTeam'), config: body?.config,
      rowVersion: typeof body?.rowVersion === 'number' ? body.rowVersion : undefined,
    }));
    route('POST', '/api/integration/connectors/import-openapi', async ({ p, body }) => integ.draftFromOpenApi(p, body?.spec));
    route('POST', '/api/integration/connectors/:key/test', async ({ p, params, body }) => {
      const input = body?.input ?? {};
      if (typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('body.input must be an object');
      return integ.testCall(p, params.key!, str(body, 'operation'), input);
    });
    route('GET', '/api/integration/calls', async ({ p, query }) => integ.callLog(p, {
      connector: query.get('connector') ?? undefined, instanceId: query.get('instanceId') ?? undefined,
    }));
    route('GET', '/api/integration/secrets', async ({ p }) => integ.secrets(p));
    route('PUT', '/api/integration/secrets/:key', async ({ p, params, body }) => integ.putSecret(p, params.key!, {
      value: str(body, 'value'), ownerTeam: str(body, 'ownerTeam'), expiresAt: opt(body, 'expiresAt'),
    }));
    route('GET', '/api/integration/schedules', async ({ p }) => integ.schedules(p));
    route('PUT', '/api/integration/schedules/:key', async ({ p, params, body }) => integ.putSchedule(p, params.key!, {
      name: str(body, 'name'), ownerTeam: str(body, 'ownerTeam'), spec: body?.spec, enabled: body?.enabled !== false,
    }));
    route('GET', '/api/integration/egress', async ({ p }) => integ.allowlist(p));
    route('POST', '/api/integration/egress', async ({ p, body }) => integ.allowHost(p, str(body, 'host'), opt(body, 'note') ?? undefined));
    route('DELETE', '/api/integration/egress/:host', async ({ p, params }) => (await integ.removeHost(p, decodeURIComponent(params.host!)), { ok: true }));
  }
  // Published workflows with the team of their first task, so the inbox can offer "start new work".
  route('GET', '/api/workflows', async ({ p }) => {
    await policy.enforce(p, 'instance.start', { type: 'workflow' });
    const { rows } = await deps.db.query(
      `SELECT DISTINCT ON (a.key) a.key, a.name, r.release_no, d.graph
         FROM design.releases r JOIN design.artifacts a ON a.id = r.workflow_artifact_id
         JOIN rt.definitions d ON d.id = r.runtime_definition_id
         JOIN iam.org_units o ON o.id = a.org_unit_id
        WHERE a.kind = 'workflow' AND a.archived_at IS NULL AND ($1 OR o.key = ANY($2)) ORDER BY a.key, r.release_no DESC`,
      // Only the workflows of the user's own org units (AT-31); the platform admin sees all.
      [p.roles.has('platform_admin'), [...p.orgUnits]],
    );
    return rows.map((r) => {
      // Teams of the first human tasks, looking through gateways (a parallel start has several).
      const g = r.graph as { nodes: { id: string; type: string; assignee?: string }[]; edges: { from: string; to: string }[] };
      const teams = new Set<string>();
      const seen = new Set<string>();
      const queue = g.nodes.filter((n) => n.type === 'start').map((n) => n.id);
      while (queue.length) {
        const id = queue.shift()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const n = g.nodes.find((x) => x.id === id);
        if (n?.type === 'task') { if (n.assignee) teams.add(n.assignee); continue; }
        if (n && ['start', 'exclusive', 'parallel', 'join'].includes(n.type)) queue.push(...g.edges.filter((e) => e.from === id).map((e) => e.to));
      }
      return { key: r.key, name: r.name, release: r.release_no, startTeams: [...teams].sort() };
    });
  });
  route('POST', '/api/workflows/:key/instances', async ({ p, params, body }) => {
    const org = await deps.db.query<{ org: string }>(
      `SELECT o.key AS org FROM design.artifacts a JOIN iam.org_units o ON o.id = a.org_unit_id WHERE a.kind = 'workflow' AND a.key = $1`, [params.key]);
    await policy.enforce(p, 'instance.start', { type: 'workflow', id: params.key, orgUnit: org.rows[0]?.org ?? null });
    const rel = await deps.db.query<{ runtime_definition_id: string; archived_at: string | null }>(
      `SELECT r.runtime_definition_id, a.archived_at FROM design.releases r JOIN design.artifacts a ON a.id = r.workflow_artifact_id
        WHERE a.kind = 'workflow' AND a.key = $1 ORDER BY r.release_no DESC LIMIT 1`, [params.key],
    );
    if (!rel.rowCount) throw new NotFoundError(`workflow "${params.key}" has no release`);
    if (rel.rows[0]!.archived_at) throw new ConflictError(`workflow "${params.key}" is archived; new work cannot be started`);
    const input = body?.input ?? {};
    if (typeof input !== 'object' || Array.isArray(input)) throw new ValidationError('body.input must be an object');
    const inst = await deps.backend.start(rel.rows[0]!.runtime_definition_id, input, p.username, {
      idempotencyKey: typeof body?.idempotencyKey === 'string' ? `${p.userId}:${body.idempotencyKey}` : undefined,
    });
    const claimed = await deps.inbox.claimOnStart(p, inst.id);
    return { instanceId: inst.id, status: inst.status, claimedTaskIds: claimed };
  });

  const a = deps.artifacts;
  if (a) {
    const kind = (v: string | undefined): ArtifactKind => {
      if (v !== 'workflow' && v !== 'screen') throw new ValidationError('kind must be workflow or screen');
      return v;
    };
    // Archived ones are left out unless ?archived=include (the design list shows them on request).
    route('GET', '/api/artifacts', async ({ p, query }) => {
      await policy.enforce(p, 'workflow.read', { type: 'artifact' });
      const { rows } = await deps.db.query(
        `SELECT a.kind, a.key, a.name, t.key AS owner_team, (a.archived_at IS NOT NULL) AS archived,
                EXISTS (SELECT 1 FROM design.artifact_versions v WHERE v.artifact_id = a.id AND v.published_at IS NOT NULL) AS ever_published,
                (SELECT max(version) FROM design.artifact_versions v WHERE v.artifact_id = a.id AND v.status = 'published') AS published_version,
                (SELECT row_to_json(x) FROM (SELECT v.id, v.version, v.status FROM design.artifact_versions v
                   WHERE v.artifact_id = a.id ORDER BY v.version DESC LIMIT 1) x) AS latest,
                -- Task steps of the latest workflow version, offered when a new screen is created for a step.
                CASE WHEN a.kind = 'workflow' THEN coalesce((SELECT array_agg(n->>'id' ORDER BY n->>'id') FROM design.artifact_versions v,
                   jsonb_array_elements(coalesce(v.body->'graph'->'nodes', '[]'::jsonb)) n
                   WHERE v.id = (SELECT v2.id FROM design.artifact_versions v2 WHERE v2.artifact_id = a.id ORDER BY v2.version DESC LIMIT 1)
                     AND n->>'type' = 'task'), '{}') END AS "taskNodes"
           FROM design.artifacts a LEFT JOIN iam.teams t ON t.id = a.owner_team_id
          WHERE ($1::text IS NULL OR a.kind = $1) AND ($2 OR a.archived_at IS NULL) ORDER BY a.kind, a.key`,
        [query.get('kind'), query.get('archived') === 'include'],
      );
      return rows;
    });
    // Fields that published screens write, offered by the Screen Designer as data from earlier steps.
    route('GET', '/api/screen-fields', async ({ p }) => {
      await policy.enforce(p, 'workflow.read', { type: 'artifact' });
      const { rows } = await deps.db.query(
        `SELECT DISTINCT ON (a.key) a.key, v.body FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
          WHERE a.kind = 'screen' AND v.status = 'published' ORDER BY a.key, v.version DESC`,
      );
      const wfs = await deps.db.query(
        `SELECT DISTINCT ON (a.key) v.body FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
          WHERE a.kind = 'workflow' AND v.status = 'published' ORDER BY a.key, v.version DESC`);
      return offeredFields(rows, wfs.rows.map((r) => r.body));
    });
    route('POST', '/api/artifacts', async ({ p, body }) => a.create(p, kind(body?.kind), opt(body, 'key'), str(body, 'name'), opt(body, 'ownerTeam'), obj(body, 'body') as never, opt(body, 'orgUnit')));
    route('GET', '/api/artifacts/workflow/:key/template', async ({ p, params }) => a.templateTeams(p, params.key!));
    route('POST', '/api/artifacts/copy', async ({ p, body }) => {
      const map = obj(body, 'teamMap');
      const teamMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(map)) {
        if (typeof v !== 'string') throw new ValidationError(`teamMap.${k} must be a team key`);
        teamMap[k] = v;
      }
      return a.copyWorkflow(p, { from: str(body, 'from'), key: opt(body, 'key'), name: str(body, 'name'), ownerTeam: opt(body, 'ownerTeam'), teamMap, screenPrefix: opt(body, 'screenPrefix') ?? undefined });
    });
    route('POST', '/api/artifacts/import', async ({ p, body }) => a.import(p, obj(body, 'file') as unknown as ExportedVersion, opt(body, 'ownerTeam')));
    route('PATCH', '/api/artifacts/:kind/:key', async ({ p, params, body }) => {
      if (typeof body?.archived !== 'boolean') throw new ValidationError('archived must be true or false');
      return a.setArchived(p, kind(params.kind), params.key!, body.archived, opt(body, 'reason') ?? undefined);
    });
    route('DELETE', '/api/artifacts/:kind/:key', async ({ p, params }) => a.remove(p, kind(params.kind), params.key!));
    route('POST', '/api/artifacts/:kind/:key/drafts', async ({ p, params }) => a.newDraft(p, kind(params.kind), params.key!));
    route('POST', '/api/artifacts/:kind/:key/rollback', async ({ p, params, body }) => a.rollback(p, kind(params.kind), params.key!, Number(body?.toVersion)));
    route('GET', '/api/artifacts/:kind/:key/history', async ({ p, params }) => a.history(p, kind(params.kind), params.key!));
    route('GET', '/api/versions/:id', async ({ p, params }) => {
      const v = await a.get(params.id!);
      await policy.enforce(p, 'workflow.read', { type: v.kind, id: v.key });
      const lock = await deps.db.query(
        `SELECT u.username, l.expires_at FROM design.draft_locks l JOIN iam.users u ON u.id = l.locked_by
          WHERE l.artifact_id = $1 AND l.expires_at > now()`, [v.artifactId]);
      return { ...v, lock: lock.rows[0] ?? null };
    });
    route('PUT', '/api/versions/:id', async ({ p, params, body }) => {
      if (!Number.isInteger(body?.rowVersion)) throw new ValidationError('body.rowVersion is required');
      return a.saveDraft(p, params.id!, obj(body, 'body') as never, body.rowVersion);
    });
    route('GET', '/api/versions/:id/data-sources', async ({ p, params }) => a.dataSources(p, params.id!));
    route('POST', '/api/versions/:id/lock', async ({ p, params }) => (await a.acquireLock(p, params.id!), { ok: true }));
    route('DELETE', '/api/versions/:id/lock', async ({ p, params }) => (await a.releaseLock(p, params.id!), { ok: true }));
    route('POST', '/api/versions/:id/validate', async ({ p, params, body }) => {
      const v = await a.get(params.id!);
      await policy.enforce(p, 'workflow.read', { type: v.kind, id: v.key });
      // With a body: check the editor's unsaved candidate (live checks while designing); nothing is stored.
      const candidate = body && typeof body === 'object' && body.body !== undefined ? obj(body, 'body') : null;
      const g = candidate?.graph as { nodes?: unknown; edges?: unknown } | undefined;
      if (candidate && v.kind === 'workflow' && !(Array.isArray(g?.nodes) && Array.isArray(g?.edges))) throw new ValidationError('body.body.graph needs nodes and edges');
      return { problems: candidate ? await a.validateBody(params.id!, candidate as never) : await a.validate(params.id!) };
    });
    route('POST', '/api/versions/:id/submit', async ({ p, params, body }) => ({ changeRequestId: await a.submit(p, params.id!, str(body, 'title')) }));
    route('GET', '/api/versions/:id/impact', async ({ p, params }) => a.impact(p, params.id!));
    route('GET', '/api/dependents/:kind/:key', async ({ p, params }) => a.dependents(p, params.kind!, params.key!));
    route('GET', '/api/versions/:id/export', async ({ p, params }) => a.export(p, params.id!));
    route('GET', '/api/change-requests', async ({ p }) => {
      await policy.enforce(p, 'workflow.read', { type: 'change_request' });
      const { rows } = await deps.db.query(
        `SELECT c.id, c.title, c.source, c.status, c.created_at, u.username AS requested_by,
                a.kind, a.key, v.version, v.id AS version_id
           FROM design.change_requests c JOIN iam.users u ON u.id = c.requested_by
           JOIN design.artifact_versions v ON v.id = c.artifact_version_id JOIN design.artifacts a ON a.id = v.artifact_id
          WHERE c.status = 'open' ORDER BY c.created_at`);
      return rows;
    });
    route('GET', '/api/change-requests/:id/diff', async ({ p, params }) => {
      await policy.enforce(p, 'workflow.read', { type: 'change_request', id: params.id });
      const cr = await deps.db.query<{ artifact_version_id: string }>('SELECT artifact_version_id FROM design.change_requests WHERE id = $1', [params.id]);
      if (!cr.rowCount) throw new NotFoundError('change request not found');
      const v = await a.get(cr.rows[0]!.artifact_version_id);
      const prev = await deps.db.query<{ body: any }>(
        `SELECT body FROM design.artifact_versions WHERE artifact_id = $1 AND status IN ('published', 'archived') AND version < $2 ORDER BY version DESC LIMIT 1`,
        [v.artifactId, v.version]);
      if (v.kind !== 'workflow') return { lines: prev.rowCount ? ['~ แก้ไขหน้าจอ (ดูแบบเต็ม)'] : ['+ หน้าจอใหม่'] };
      const before = prev.rows[0]?.body?.graph ?? { nodes: [], edges: [] };
      return { lines: describeDiff(diffGraphs(before, (v.body as { graph: never }).graph)) };
    });
    route('POST', '/api/change-requests/:id/review', async ({ p, params, body }) => {
      const d = body?.decision;
      if (d !== 'approve' && d !== 'reject') throw new ValidationError('decision must be approve or reject');
      return a.review(p, params.id!, d, typeof body?.comment === 'string' ? body.comment : undefined);
    });
  }

  const mig = deps.migrations;
  if (mig) {
    route('GET', '/api/migrations', async ({ p, query }) => mig.plans(p, query.get('workflow') ?? undefined));
    route('POST', '/api/migrations', async ({ p, body }) => mig.create(p, {
      workflow: str(body, 'workflow'), fromRelease: Number(body?.fromRelease), toRelease: Number(body?.toRelease),
      nodeMap: body?.nodeMap ?? undefined, transform: body?.transform ?? undefined, note: opt(body, 'note') ?? undefined,
    }));
    route('GET', '/api/migrations/:id/simulate', async ({ p, params }) => mig.simulate(p, params.id!));
    route('POST', '/api/migrations/:id/review', async ({ p, params, body }) => {
      const d = body?.decision;
      if (d !== 'approve' && d !== 'reject') throw new ValidationError('decision must be approve or reject');
      return mig.review(p, params.id!, d, typeof body?.comment === 'string' ? body.comment : undefined);
    });
    route('POST', '/api/migrations/:id/instances/:instanceId', async ({ p, params }) => mig.migrate(p, params.id!, params.instanceId!));
  }

  const sims = deps.simulation;
  if (sims) {
    route('GET', '/api/workflows/:key/sim-cases', async ({ p, params }) => sims.cases(p, params.key!));
    route('PUT', '/api/workflows/:key/sim-cases', async ({ p, params, body }) => sims.putCase(p, params.key!, obj(body, 'case') as never));
    route('DELETE', '/api/workflows/:key/sim-cases/:name', async ({ p, params }) => (await sims.deleteCase(p, params.key!, decodeURIComponent(params.name!)), { ok: true }));
    route('POST', '/api/versions/:id/simulate', async ({ p, params, body }) => sims.run(p, params.id!, obj(body, 'case') as never));
    route('POST', '/api/versions/:id/regression', async ({ p, params }) => sims.regression(p, params.id!));
    route('GET', '/api/versions/:id/regression', async ({ p, params }) => sims.latest(p, params.id!));
  }

  const comps = deps.components;
  if (comps) {
    // Manifests are not secret: every signed-in user's renderer needs them (devices, lifecycle).
    route('GET', '/api/components', async () => comps.palette());
    route('GET', '/api/components/registrations', async ({ p }) => comps.list(p));
    route('POST', '/api/components', async ({ p, body }) => comps.register(p, obj(body, 'manifest') as never));
    route('POST', '/api/components/:id/review', async ({ p, params, body }) => {
      const d = body?.decision;
      if (d !== 'approve' && d !== 'reject') throw new ValidationError('decision must be approve or reject');
      return comps.review(p, params.id!, d, typeof body?.note === 'string' ? body.note : undefined);
    });
  }

  const aiAdmin = deps.aiAdmin;
  if (aiAdmin) {
    // Settings of the AI agent (platform admin): provider, model, budgets, usage, connection test. The API key is never part of any answer.
    route('GET', '/api/admin/ai', async ({ p }) => aiAdmin.view(p));
    route('PUT', '/api/admin/ai', async ({ p, body }) => aiAdmin.update(p, body));
    route('DELETE', '/api/admin/ai', async ({ p }) => aiAdmin.reset(p));
    // The API key is write-only: PUT seals it, nothing ever returns it (the view shows its source and last 4 characters).
    route('PUT', '/api/admin/ai/key', async ({ p, body }) => aiAdmin.setKey(p, body));
    route('DELETE', '/api/admin/ai/key', async ({ p }) => aiAdmin.removeKey(p));
    route('POST', '/api/admin/ai/test', async ({ p }) => aiAdmin.test(p));
  }

  const ai = deps.assistant;
  if (ai) {
    route('GET', '/api/ai/status', async ({ p }) => ai.status(p));
    route('GET', '/api/versions/:id/ai/proposals', async ({ p, params }) => ai.list(p, params.id!));
    route('POST', '/api/versions/:id/ai/proposals', async ({ p, params, body }) => ai.propose(p, params.id!, str(body, 'request')));
    route('POST', '/api/versions/:id/ai/test-cases', async ({ p, params, body }) => ai.suggestCases(p, params.id!, (body as { request?: string } | undefined)?.request));
    route('POST', '/api/ai/connector-draft', async ({ p, body }) => ai.suggestConnector(p, body?.spec, str(body, 'request')));
    route('POST', '/api/ai/proposals/:id/apply', async ({ p, params }) => ai.apply(p, params.id!));
    route('POST', '/api/ai/proposals/:id/discard', async ({ p, params }) => (await ai.discard(p, params.id!), { ok: true }));
  }

  const ops = deps.ops;
  if (ops) {
    route('GET', '/api/ops/dashboard', async ({ p }) => ops.dashboard(p));
    // FR-AI-06: advice on bottlenecks from the workflow's aggregate timings (ops.read); nothing is changed.
    const insightsAi = deps.assistant;
    if (insightsAi) {
      route('POST', '/api/ai/process-insights', async ({ p, body }) =>
        insightsAi.insights(p, await ops.workflowStats(p, str(body, 'workflow')), (body as { request?: string } | undefined)?.request));
    }
    route('GET', '/api/ops/instances', async ({ p, query }) => ops.instances(p, {
      workflow: query.get('workflow') ?? undefined, status: query.get('status') ?? undefined, q: query.get('q') ?? undefined, limit: Number(query.get('limit') ?? 50),
    }));
    route('GET', '/api/ops/instances/:id', async ({ p, params }) => ops.instance(p, params.id!));
    route('POST', '/api/ops/instances/:id/suspend', async ({ p, params, body }) => ops.suspend(p, params.id!, str(body, 'reason')));
    route('POST', '/api/ops/instances/:id/resume', async ({ p, params, body }) => ops.resume(p, params.id!, str(body, 'reason')));
    route('POST', '/api/ops/instances/:id/cancel', async ({ p, params, body }) => ops.cancel(p, params.id!, str(body, 'reason')));
    route('GET', '/api/ops/incidents', async ({ p, query }) => ops.incidents(p, {
      status: query.get('status') === 'resolved' ? 'resolved' : 'open', workflow: query.get('workflow') ?? undefined,
    }));
    route('GET', '/api/ops/incidents/:id', async ({ p, params }) => ops.incident(p, params.id!));
    route('POST', '/api/ops/incidents/:id/:action', async ({ p, params, body }) => {
      const action = params.action;
      if (action !== 'retry' && action !== 'skip' && action !== 'cancel') throw new ValidationError('action must be retry, skip or cancel');
      const output = body?.output === undefined ? undefined : obj(body, 'output');
      return ops.resolve(p, params.id!, action, str(body, 'reason'), output);
    });
  }

  const audit = deps.audit;
  if (audit) {
    route('GET', '/api/audit', async ({ p, query }) => audit.list(p, {
      resourceType: query.get('resourceType') ?? undefined, resourceId: query.get('resourceId') ?? undefined,
      actor: query.get('actor') ?? undefined, action: query.get('action') ?? undefined,
      before: query.get('before') ? Number(query.get('before')) : undefined, limit: Number(query.get('limit') ?? 100),
    }));
    route('GET', '/api/audit/verify', async ({ p }) => audit.verify(p));
  }

  async function principal(req: IncomingMessage): Promise<Principal> {
    const token = deps.tokenFrom ? deps.tokenFrom(req.headers) : bearerToken(req.headers.authorization);
    const key = createHash('sha256').update(token).digest('hex');
    const hit = cache.get(key);
    if (hit && hit.until > Date.now()) return hit.p;
    const claims = await deps.verifier.verify(token);
    if (deps.requireAllowlist && !(await access.isAllowed(claims.email))) {
      // One audit row per e-mail every ten minutes, so a stranger cannot fill the log.
      const who = (claims.email ?? claims.subject).toLowerCase();
      if ((deniedLogged.get(who) ?? 0) < Date.now() - 600_000) {
        if (deniedLogged.size > 10_000) deniedLogged.clear();
        deniedLogged.set(who, Date.now());
        await deps.db.query(
          `INSERT INTO audit.log (actor_subject, action, resource_type, resource_id, decision, reason, data)
           VALUES ($1, 'iam.sign_in', 'user', $1, 'deny', 'not on the allow list', $2)`, [claims.subject, { email: claims.email }]);
      }
      throw new ForbiddenError('this account is not allowed to use this system; ask an administrator to add your e-mail');
    }
    const { principal: p } = await directory.signIn(claims);
    if (cache.size > 10_000) cache.clear();
    cache.set(key, { p, until: Date.now() + ttl });
    return p;
  }

  const server = createServer(async (req, res) => {
    const ip = clientIp(req, deps.trustedProxySecret);
    // Every answer carries a request id, so a user's report can be matched to the log line.
    const incoming = req.headers['x-request-id'];
    const requestId = typeof incoming === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('x-request-id', requestId);
    const started = performance.now();
    const seen: { route: string; user: string | null } = { route: 'unmatched', user: null };
    deps.metrics && (deps.metrics.inFlight += 1);
    res.on('close', () => {
      const ms = performance.now() - started;
      if (deps.metrics) { deps.metrics.inFlight -= 1; deps.metrics.observe(req.method ?? '?', seen.route, res.statusCode, ms / 1000); }
      if (deps.accessLog) {
        console.log(JSON.stringify({ level: res.statusCode >= 500 ? 'error' : 'info', msg: 'request', requestId, method: req.method, route: seen.route, status: res.statusCode, ms: Math.round(ms), user: seen.user }));
      }
    });
    try {
      if (await limits.authFailures.blocked(ip, typeof req.headers.authorization === 'string')) return send(res, 429, { error: 'rate_limited', message: 'too many failed sign-ins' }, { 'retry-after': '60' });
      const url = new URL(req.url ?? '/', 'http://localhost');
      let handler: Handler | undefined;
      let raw = false;
      let open = false;
      let params: Record<string, string> = {};
      let pathKnown = false;
      for (const [m, re, h, isRaw, isOpen, path] of routes) {
        const match = re.exec(url.pathname);
        if (!match) continue;
        pathKnown = true;
        if (m === req.method) {
          seen.route = path;
          handler = h;
          raw = isRaw;
          open = isOpen;
          params = { ...match.groups };
          break;
        }
      }
      if (!handler) return send(res, pathKnown ? 405 : 404, { error: pathKnown ? 'method not allowed' : 'not found' });
      if (open && !(await limits.open.take(ip))) return send(res, 429, { error: 'rate_limited', message: 'too many requests' }, { 'retry-after': '60' });
      const p = open ? (undefined as unknown as Principal) : await principal(req);
      if (!open) seen.user = p.userId;
      if (!open && !limits.perUser.take(p.userId)) return send(res, 429, { error: 'rate_limited', message: 'too many requests' }, { 'retry-after': '60' });
      const body = open && raw ? await readBytes(req, MAX_HOOK_BYTES) : raw ? await readBytes(req, MAX_UPLOAD_BYTES) : req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH' ? await readJson(req) : undefined;
      const out = await handler({ p, params, body, query: url.searchParams, headers: req.headers });
      if (out instanceof Stream) {
        if (!out.start(res, { ...SECURITY_HEADERS, 'content-security-policy': "default-src 'none'; frame-ancestors 'none'" })) {
          return send(res, 429, { error: 'rate_limited', message: 'too many open event streams' }, { 'retry-after': '30' });
        }
        return;
      }
      if (out instanceof Binary) return sendBinary(res, out);
      send(res, 200, out);
    } catch (err) {
      const [status, code] =
        err instanceof AuthenticationError || err instanceof SignatureError ? [401, 'unauthenticated']
          : err instanceof ForbiddenError ? [403, 'forbidden']
            : err instanceof SubmissionRejected && err.errors.some((e) => e.code === 'forbidden') ? [403, 'forbidden']
            : err instanceof NotFoundError ? [404, 'not_found']
              : err instanceof ConflictError ? [409, 'conflict']
                : err instanceof SubmissionRejected ? [422, 'submission_rejected']
                  : err instanceof ValidationError ? [422, 'invalid']
                    : err instanceof ScanUnavailable ? [503, 'scan_unavailable']
                    : [500, 'internal'];
      if (status === 500) console.error(err);
      // A presented credential that fails counts against the address (guessing); a missing one does not.
      if (status === 401 && req.headers.authorization) await limits.authFailures.take(ip);
      send(res, status, {
        error: code,
        message: status === 500 ? 'internal error' : (err as Error).message,
        ...(err instanceof SubmissionRejected ? { fields: err.errors } : {}),
      }, status === 401 ? { 'www-authenticate': 'Bearer' } : {});
    }
  });
  /** The route table, for the deny-by-default test that walks every route. */
  return Object.assign(server, { routeTable: routes.map(([method, , , , open, path]) => ({ method, path, open })) });
}

/**
 * Limits for one of several identical API instances. Counters live in each instance's memory, so a client spread over
 * N instances could use N times the limit; giving each instance 1/N of it keeps the total near the intended value
 * (exact when requests are spread evenly, which a round-robin proxy does). `instances` comes from RATE_LIMIT_INSTANCES.
 */
export function perInstanceLimits(limits: NonNullable<ApiDeps['rateLimit']>, instances: number): NonNullable<ApiDeps['rateLimit']> {
  const n = Number.isInteger(instances) && instances >= 1 ? instances : 1;
  const share = (v: number | undefined) => (v === undefined ? undefined : Math.max(1, Math.ceil(v / n)));
  return { perUser: share(limits.perUser), authFailuresPerIp: share(limits.authFailuresPerIp), openPerIp: share(limits.openPerIp) };
}

/** Response headers on every answer (ASVS V14.4). The API serves JSON and files only, never pages. */
const SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

function obj(body: any, key: string): Record<string, unknown> {
  const v = body?.[key];
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ValidationError(`body.${key} must be an object`);
  return v;
}

function opt(body: any, key: string): string | null {
  return typeof body?.[key] === 'string' ? body[key] as string : null;
}

function str(body: any, key: string): string {
  const v = body?.[key];
  if (typeof v !== 'string' || !v.trim()) throw new ValidationError(`body.${key} is required`);
  return v;
}

async function readBytes(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new ValidationError('file too large');
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

function sendBinary(res: ServerResponse, b: Binary) {
  res.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': b.contentType,
    'content-length': String(b.bytes.length),
    'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(b.filename)}`,
    'cache-control': 'private, no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
  });
  res.end(b.bytes);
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
  res.writeHead(status, {
    ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; frame-ancestors 'none'", ...headers,
  });
  res.end(JSON.stringify(body));
}

function strArray(body: any, key: string): string[] {
  const v = body?.[key];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new ValidationError(`${key} must be a list of strings`);
  return v as string[];
}
