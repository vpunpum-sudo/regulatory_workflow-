/**
 * Managing connectors, secrets and the egress allow-list, and reading the call log.
 * - designers and approvers read connectors and the call log;
 * - a designer of the owner team changes a connector or sets a secret;
 * - only platform admins change the allow-list;
 * - a secret value goes in and never comes out: lists show `••••` and the expiry date.
 */
import { draftFromOpenApi, type OpenApiDraft } from './openapi.js';
import { withTransaction, type Db, type Tx } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy } from '../iam/policy.js';
import { connectorProblems, type ConnectorConfig } from './config.js';
import type { IntegrationGateway } from './gateway.js';
import type { Keyring } from './secrets.js';
import { nextRun, scheduleProblems, type ScheduleSpec } from './scheduler.js';

const KEY = /^[a-z][a-z0-9_]{0,62}$/;
const HOST = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*(:\d{1,5})?$/;

export interface ConnectorView { key: string; name: string; ownerTeam: string; config: ConnectorConfig; rowVersion: number; updatedAt: string }

export class IntegrationService {
  private readonly policy: Policy;
  constructor(private readonly db: Db, private readonly keyring: Keyring | null, private readonly gateway: IntegrationGateway) {
    this.policy = new Policy(db);
  }

  // ------------------------------------------------------------ connectors

  async connectors(p: Principal): Promise<ConnectorView[]> {
    await this.policy.enforce(p, 'integration.read', { type: 'connector' });
    const { rows } = await this.db.query(
      `SELECT c.key, c.name, t.key AS owner_team, c.config, c.row_version, c.updated_at
         FROM integ.connectors c JOIN iam.teams t ON t.id = c.owner_team_id ORDER BY c.key`);
    return rows.map((r) => ({ key: r.key, name: r.name, ownerTeam: r.owner_team, config: r.config, rowVersion: r.row_version, updatedAt: r.updated_at }));
  }

  /** FR-AI-04: turns an OpenAPI 3 document into a draft connector (mock mode). Nothing is saved or called. */
  async draftFromOpenApi(p: Principal, spec: unknown): Promise<OpenApiDraft> {
    await this.policy.enforce(p, 'integration.read', { type: 'connector' });
    if (typeof spec === 'string' ? spec.length > 2_000_000 : JSON.stringify(spec ?? null).length > 2_000_000) throw new ValidationError('the document is larger than 2 MB');
    try { return draftFromOpenApi(spec); } catch (err) { throw new ValidationError((err as Error).message); }
  }

  /** `connector.operation` names that exist, for design-time checks of service steps. */
  async operationNames(): Promise<Set<string>> {
    const { rows } = await this.db.query<{ key: string; config: ConnectorConfig }>('SELECT key, config FROM integ.connectors');
    return new Set(rows.flatMap((r) => Object.keys(r.config.operations).map((o) => `${r.key}.${o}`)));
  }

  /** Create (rowVersion absent) or update (rowVersion of the version read). */
  async putConnector(p: Principal, key: string, c: { name: string; ownerTeam: string; config: unknown; rowVersion?: number }): Promise<ConnectorView> {
    if (!KEY.test(key)) throw new ValidationError('connector key must be lower-case letters, digits and _');
    if (typeof c.name !== 'string' || !c.name.trim()) throw new ValidationError('name is required');
    const problems = connectorProblems(c.config);
    if (problems.length) throw new ValidationError(`invalid connector:\n- ${problems.join('\n- ')}`);
    const config = c.config as ConnectorConfig;
    const auth = config.auth as { secret?: string };
    return withTransaction(this.db, async (tx) => {
      const cur = (await tx.query(
        `SELECT c.id, c.row_version, t.key AS owner_team FROM integ.connectors c JOIN iam.teams t ON t.id = c.owner_team_id WHERE c.key = $1 FOR UPDATE OF c`, [key])).rows[0];
      if (cur) await this.policy.enforce(p, 'integration.manage', { type: 'connector', id: key, team: cur.owner_team });
      await this.policy.enforce(p, 'integration.manage', { type: 'connector', id: key, team: c.ownerTeam });
      for (const name of [auth.secret, config.inbound?.secret]) {
        if (!name) continue;
        const s = (await tx.query(`SELECT t.key AS owner_team FROM integ.secrets s JOIN iam.teams t ON t.id = s.owner_team_id WHERE s.key = $1`, [name])).rows[0];
        if (!s) throw new ValidationError(`secret "${name}" does not exist`);
        if (s.owner_team !== c.ownerTeam) throw new ValidationError(`secret "${name}" belongs to ${s.owner_team}, not ${c.ownerTeam}`);
      }
      const team = await teamId(tx, c.ownerTeam);
      if (!cur) {
        if (c.rowVersion !== undefined) throw new NotFoundError(`connector ${key} not found`);
        await tx.query(`INSERT INTO integ.connectors (key, name, config, owner_team_id, updated_by) VALUES ($1, $2, $3, $4, $5)`,
          [key, c.name.trim(), JSON.stringify(config), team, p.userId]);
      } else {
        if (c.rowVersion !== cur.row_version) throw new ConflictError(`connector ${key} was changed by someone else (version ${cur.row_version})`);
        await tx.query(`UPDATE integ.connectors SET name = $2, config = $3, owner_team_id = $4, updated_by = $5, updated_at = now(), row_version = row_version + 1 WHERE id = $1`,
          [cur.id, c.name.trim(), JSON.stringify(config), team, p.userId]);
      }
      await audit(tx, p, cur ? 'connector.update' : 'connector.create', 'connector', key, { mode: config.mode, baseUrl: config.baseUrl });
      const r = (await tx.query(`SELECT c.key, c.name, t.key AS owner_team, c.config, c.row_version, c.updated_at FROM integ.connectors c JOIN iam.teams t ON t.id = c.owner_team_id WHERE c.key = $1`, [key])).rows[0];
      return { key: r.key, name: r.name, ownerTeam: r.owner_team, config: r.config, rowVersion: r.row_version, updatedAt: r.updated_at };
    });
  }

  /** Run one operation now, outside any workflow (the "test call" button). Logged like any call. */
  async testCall(p: Principal, key: string, operation: string, input: Record<string, unknown>) {
    const team = (await this.db.query(`SELECT t.key FROM integ.connectors c JOIN iam.teams t ON t.id = c.owner_team_id WHERE c.key = $1`, [key])).rows[0]?.key;
    if (!team) throw new NotFoundError(`connector ${key} not found`);
    await this.policy.enforce(p, 'integration.manage', { type: 'connector', id: key, team });
    try {
      return { ok: true, result: await this.gateway.call(key, operation, input, { idempotencyKey: `test-${p.userId}-${Date.now()}` }) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  async callLog(p: Principal, q: { connector?: string; instanceId?: string; limit?: number }) {
    await this.policy.enforce(p, 'integration.read', { type: 'call_log' });
    const { rows } = await this.db.query(
      `SELECT id, connector_key, operation, mode, instance_id, node_id, attempt, method, url, request, status, response, error, duration_ms, created_at
         FROM integ.call_log WHERE ($1::text IS NULL OR connector_key = $1) AND ($2::uuid IS NULL OR instance_id = $2)
        ORDER BY id DESC LIMIT $3`,
      [q.connector ?? null, q.instanceId ?? null, Math.min(q.limit ?? 50, 200)]);
    return rows.map((r) => ({
      id: Number(r.id), connector: r.connector_key, operation: r.operation, mode: r.mode, instanceId: r.instance_id, nodeId: r.node_id,
      attempt: r.attempt, method: r.method, url: r.url, request: r.request, status: r.status, response: r.response, error: r.error,
      durationMs: r.duration_ms, at: r.created_at,
    }));
  }

  // ------------------------------------------------------------ secrets

  async secrets(p: Principal) {
    await this.policy.enforce(p, 'integration.read', { type: 'secret' });
    const { rows } = await this.db.query(
      `SELECT s.key, t.key AS owner_team, s.expires_at, s.created_at, s.rotated_at FROM integ.secrets s JOIN iam.teams t ON t.id = s.owner_team_id ORDER BY s.key`);
    return rows.map((r) => ({ key: r.key, ownerTeam: r.owner_team, value: '••••', expiresAt: r.expires_at, createdAt: r.created_at, rotatedAt: r.rotated_at }));
  }

  /** Sets or rotates a secret. The value is encrypted at once and never returned. */
  async putSecret(p: Principal, key: string, s: { value: string; ownerTeam: string; expiresAt?: string | null }) {
    if (!KEY.test(key)) throw new ValidationError('secret key must be lower-case letters, digits and _');
    if (typeof s.value !== 'string' || !s.value || s.value.length > 4096) throw new ValidationError('value is required (at most 4096 characters)');
    if (!this.keyring) throw new ValidationError('secrets are unavailable: INTEGRATION_KEK is not set on the server');
    const expires = s.expiresAt ? new Date(s.expiresAt) : null;
    if (expires && Number.isNaN(expires.getTime())) throw new ValidationError('expiresAt must be a date');
    const sealed = this.keyring.encrypt(key, s.value);
    await withTransaction(this.db, async (tx) => {
      const cur = (await tx.query(`SELECT t.key AS owner_team FROM integ.secrets s JOIN iam.teams t ON t.id = s.owner_team_id WHERE s.key = $1 FOR UPDATE OF s`, [key])).rows[0];
      if (cur) await this.policy.enforce(p, 'integration.manage', { type: 'secret', id: key, team: cur.owner_team });
      await this.policy.enforce(p, 'integration.manage', { type: 'secret', id: key, team: s.ownerTeam });
      const team = await teamId(tx, s.ownerTeam);
      await tx.query(
        `INSERT INTO integ.secrets (key, owner_team_id, kek_id, wrapped_dek, ciphertext, expires_at, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (key) DO UPDATE SET owner_team_id = $2, kek_id = $3, wrapped_dek = $4, ciphertext = $5, expires_at = $6, rotated_at = now()`,
        [key, team, sealed.kekId, sealed.wrappedDek, sealed.ciphertext, expires, p.userId]);
      await audit(tx, p, cur ? 'secret.rotate' : 'secret.create', 'secret', key, { expiresAt: expires });
    });
    return { key, value: '••••', expiresAt: expires };
  }

  // ------------------------------------------------------------ schedules

  async schedules(p: Principal) {
    await this.policy.enforce(p, 'integration.read', { type: 'schedule' });
    const { rows } = await this.db.query(
      `SELECT s.key, s.name, t.key AS owner_team, s.spec, s.enabled, s.next_run_at, s.last_run_at, s.last_result, s.last_error
         FROM integ.schedules s JOIN iam.teams t ON t.id = s.owner_team_id ORDER BY s.key`);
    return rows.map((r) => ({
      key: r.key, name: r.name, ownerTeam: r.owner_team, spec: r.spec, enabled: r.enabled,
      nextRunAt: r.next_run_at, lastRunAt: r.last_run_at, lastResult: r.last_result, lastError: r.last_error,
    }));
  }

  async putSchedule(p: Principal, key: string, s: { name: string; ownerTeam: string; spec: unknown; enabled?: boolean }) {
    if (!KEY.test(key)) throw new ValidationError('schedule key must be lower-case letters, digits and _');
    if (typeof s.name !== 'string' || !s.name.trim()) throw new ValidationError('name is required');
    const problems = scheduleProblems(s.spec);
    if (problems.length) throw new ValidationError(`invalid schedule:\n- ${problems.join('\n- ')}`);
    const spec = s.spec as ScheduleSpec;
    return withTransaction(this.db, async (tx) => {
      const cur = (await tx.query(`SELECT t.key AS owner_team FROM integ.schedules s JOIN iam.teams t ON t.id = s.owner_team_id WHERE s.key = $1 FOR UPDATE OF s`, [key])).rows[0];
      if (cur) await this.policy.enforce(p, 'integration.manage', { type: 'schedule', id: key, team: cur.owner_team });
      await this.policy.enforce(p, 'integration.manage', { type: 'schedule', id: key, team: s.ownerTeam });
      if (spec.action === 'call') {
        const c = (await tx.query(`SELECT c.config, t.key AS owner_team FROM integ.connectors c JOIN iam.teams t ON t.id = c.owner_team_id WHERE c.key = $1`, [spec.connector])).rows[0];
        if (!c?.config.operations[spec.operation!]) throw new ValidationError(`connector operation "${spec.connector}.${spec.operation}" does not exist`);
        if (c.owner_team !== s.ownerTeam) throw new ValidationError(`connector "${spec.connector}" belongs to ${c.owner_team}, not ${s.ownerTeam}`);
      } else {
        const w = await tx.query(`SELECT 1 FROM design.artifacts WHERE kind = 'workflow' AND key = $1`, [spec.workflow]);
        if (!w.rowCount) throw new ValidationError(`workflow "${spec.workflow}" does not exist`);
      }
      const team = await teamId(tx, s.ownerTeam);
      const next = nextRun(spec, new Date());
      await tx.query(
        `INSERT INTO integ.schedules (key, name, spec, owner_team_id, enabled, next_run_at, updated_by) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (key) DO UPDATE SET name = $2, spec = $3, owner_team_id = $4, enabled = $5, next_run_at = $6, updated_by = $7, updated_at = now()`,
        [key, s.name.trim(), JSON.stringify(spec), team, s.enabled !== false, next, p.userId]);
      await audit(tx, p, cur ? 'schedule.update' : 'schedule.create', 'schedule', key, { spec, enabled: s.enabled !== false });
      return { key, nextRunAt: next };
    });
  }

  // ------------------------------------------------------------ egress allow-list

  async allowlist(p: Principal) {
    await this.policy.enforce(p, 'integration.read', { type: 'egress_allowlist' });
    return (await this.db.query('SELECT host, note, created_at FROM integ.egress_allowlist ORDER BY host')).rows
      .map((r) => ({ host: r.host, note: r.note, createdAt: r.created_at }));
  }

  async allowHost(p: Principal, host: string, note?: string) {
    await this.policy.enforce(p, 'integration.admin', { type: 'egress_allowlist', id: host });
    const h = String(host ?? '').trim().toLowerCase();
    if (!HOST.test(h)) throw new ValidationError('host must be a host name or host:port, without scheme or path');
    await withTransaction(this.db, async (tx) => {
      await tx.query('INSERT INTO integ.egress_allowlist (host, note, added_by) VALUES ($1, $2, $3) ON CONFLICT (host) DO UPDATE SET note = $2', [h, note ?? null, p.userId]);
      await audit(tx, p, 'egress.allow', 'egress_allowlist', h, { note });
    });
    return { host: h };
  }

  async removeHost(p: Principal, host: string) {
    await this.policy.enforce(p, 'integration.admin', { type: 'egress_allowlist', id: host });
    await withTransaction(this.db, async (tx) => {
      await tx.query('DELETE FROM integ.egress_allowlist WHERE host = $1', [host.toLowerCase()]);
      await audit(tx, p, 'egress.remove', 'egress_allowlist', host, {});
    });
  }
}

async function teamId(tx: Tx, key: string): Promise<string> {
  const r = await tx.query<{ id: string }>('SELECT id FROM iam.teams WHERE key = $1', [key]);
  if (!r.rowCount) throw new ValidationError(`team ${key} does not exist`);
  return r.rows[0]!.id;
}

async function audit(tx: Tx, p: Principal, action: string, type: string, id: string, data: Record<string, unknown>) {
  await tx.query(
    `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, $4, $5, 'info', $6)`,
    [p.userId, p.subject, action, type, id, data],
  );
}
