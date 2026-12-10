import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Db } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import { Directory, type Principal } from '../iam/directory.js';
import { AuthenticationError, bearerToken, type TokenVerifier } from '../iam/oidc.js';
import { ForbiddenError, Policy } from '../iam/policy.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import { SubmissionRejected } from '../ui/task-screens.js';
import { ownFieldsOf } from '../ui/designer.js';
import type { TaskInbox } from '../work/inbox.js';
import type { ArtifactService, ArtifactKind, ExportedVersion } from '../design/artifacts.js';
import { describeDiff, diffGraphs } from '../ai/changeset.js';
import { MAX_UPLOAD_BYTES, type FileService } from '../files/service.js';
import type { IntegrationService } from '../integration/service.js';
import { SignatureError, type InboundWebhooks } from '../integration/inbound.js';
import type { MigrationService } from '../design/migration.js';
import type { SimulationService } from '../sim/service.js';
import type { AiAssistant } from '../ai/assistant.js';
import type { ComponentService } from '../design/components.js';
import type { DataService } from '../data/service.js';
import type { OpsService } from '../ops/service.js';
import type { AuditService } from '../audit/service.js';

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
  /** Operations: dashboard, instances, exception queue (Process Owner, platform admin). */
  ops?: OpsService;
  /** Audit log viewer and hash-chain check (auditor, platform admin). */
  audit?: AuditService;
  /** How long a verified token's principal is reused before claims are synced again. */
  principalTtlMs?: number;
}

type Handler = (ctx: { p: Principal; params: Record<string, string>; body: any; query: URLSearchParams; headers: IncomingMessage["headers"] }) => Promise<unknown>;

/** A non-JSON answer (file download). */
class Binary {
  constructor(readonly bytes: Buffer, readonly contentType: string, readonly filename: string) {}
}

const MAX_BODY = 1_000_000;
const MAX_HOOK_BYTES = 256_000;

export function createApi(deps: ApiDeps): Server {
  const directory = new Directory(deps.db);
  const policy = new Policy(deps.db);
  const cache = new Map<string, { p: Principal; until: number }>();
  const ttl = deps.principalTtlMs ?? 60_000;

  const routes: Array<[string, RegExp, Handler, boolean, boolean]> = [];
  /** raw: the body is passed as bytes. open: no user sign-in (the handler must authenticate the caller itself). */
  const route = (method: string, path: string, h: Handler, raw = false, open = false) =>
    routes.push([method, new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), h, raw, open]);

  route('GET', '/api/teams', async () => (await deps.db.query('SELECT key, name FROM iam.teams ORDER BY key')).rows);
  route('GET', '/api/me', async ({ p }) => ({ userId: p.userId, username: p.username, roles: [...p.roles].sort(), teams: [...p.teams].sort() }));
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
    const attaching = deps.files ? await deps.files.checkSubmission(p, params.id!, body.data) : [];
    const t = await deps.inbox.complete(p, params.id!, body.data);
    await deps.files?.markAttached(attaching);
    return { taskId: t.id, status: t.status };
  });
  if (deps.files) {
    const files = deps.files;
    // Upload: raw bytes in the body, ?field=<doc.file path>&name=<file name>.
    route('POST', '/api/tasks/:id/files', async ({ p, params, body, query }) =>
      files.upload(p, params.id!, query.get('field') ?? '', query.get('name') ?? 'file', body as Buffer), true);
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
        WHERE a.kind = 'workflow' ORDER BY a.key, r.release_no DESC`,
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

  const a = deps.artifacts;
  if (a) {
    const kind = (v: string | undefined): ArtifactKind => {
      if (v !== 'workflow' && v !== 'screen') throw new ValidationError('kind must be workflow or screen');
      return v;
    };
    route('GET', '/api/artifacts', async ({ p, query }) => {
      await policy.enforce(p, 'workflow.read', { type: 'artifact' });
      const { rows } = await deps.db.query(
        `SELECT a.kind, a.key, a.name, t.key AS owner_team,
                (SELECT max(version) FROM design.artifact_versions v WHERE v.artifact_id = a.id AND v.status = 'published') AS published_version,
                (SELECT row_to_json(x) FROM (SELECT v.id, v.version, v.status FROM design.artifact_versions v
                   WHERE v.artifact_id = a.id ORDER BY v.version DESC LIMIT 1) x) AS latest
           FROM design.artifacts a JOIN iam.teams t ON t.id = a.owner_team_id
          WHERE ($1::text IS NULL OR a.kind = $1) ORDER BY a.kind, a.key`,
        [query.get('kind')],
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
      return rows.flatMap((r) => ownFieldsOf(r.key, r.body));
    });
    route('POST', '/api/artifacts', async ({ p, body }) => a.create(p, kind(body?.kind), str(body, 'key'), str(body, 'name'), str(body, 'ownerTeam'), obj(body, 'body') as never));
    route('POST', '/api/artifacts/import', async ({ p, body }) => a.import(p, obj(body, 'file') as unknown as ExportedVersion, str(body, 'ownerTeam')));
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
    route('POST', '/api/versions/:id/validate', async ({ p, params }) => {
      const v = await a.get(params.id!);
      await policy.enforce(p, 'workflow.read', { type: v.kind, id: v.key });
      return { problems: await a.validate(params.id!) };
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

  const ai = deps.assistant;
  if (ai) {
    route('GET', '/api/ai/status', async ({ p }) => ai.status(p));
    route('GET', '/api/versions/:id/ai/proposals', async ({ p, params }) => ai.list(p, params.id!));
    route('POST', '/api/versions/:id/ai/proposals', async ({ p, params, body }) => ai.propose(p, params.id!, str(body, 'request')));
    route('POST', '/api/ai/proposals/:id/apply', async ({ p, params }) => ai.apply(p, params.id!));
    route('POST', '/api/ai/proposals/:id/discard', async ({ p, params }) => (await ai.discard(p, params.id!), { ok: true }));
  }

  const ops = deps.ops;
  if (ops) {
    route('GET', '/api/ops/dashboard', async ({ p }) => ops.dashboard(p));
    route('GET', '/api/ops/instances', async ({ p, query }) => ops.instances(p, {
      workflow: query.get('workflow') ?? undefined, status: query.get('status') ?? undefined, limit: Number(query.get('limit') ?? 50),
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
      let raw = false;
      let open = false;
      let params: Record<string, string> = {};
      let pathKnown = false;
      for (const [m, re, h, isRaw, isOpen] of routes) {
        const match = re.exec(url.pathname);
        if (!match) continue;
        pathKnown = true;
        if (m === req.method) {
          handler = h;
          raw = isRaw;
          open = isOpen;
          params = { ...match.groups };
          break;
        }
      }
      if (!handler) return send(res, pathKnown ? 405 : 404, { error: pathKnown ? 'method not allowed' : 'not found' });
      const p = open ? (undefined as unknown as Principal) : await principal(req);
      const body = open && raw ? await readBytes(req, MAX_HOOK_BYTES) : raw ? await readBytes(req, MAX_UPLOAD_BYTES) : req.method === 'POST' || req.method === 'PUT' ? await readJson(req) : undefined;
      const out = await handler({ p, params, body, query: url.searchParams, headers: req.headers });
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
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(JSON.stringify(body));
}
