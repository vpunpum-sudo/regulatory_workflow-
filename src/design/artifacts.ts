import { createHash } from 'node:crypto';
import { withTransaction, type Db, type Tx } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy } from '../iam/policy.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import { validateGraph } from '../runtime/definition.js';
import type { WorkflowGraph } from '../runtime/types.js';
import type { ComponentRegistry } from '../ui/registry.js';
import { validateScreen } from '../ui/screen.js';
import { ALL_TEAMS } from '../ui/types.js';
import { KEY_PATTERN, keyCandidates } from './keys.js';
import { sharedDataProblems } from '../data/checks.js';
import type { DataType } from '../data/checks.js';
import type { DataService } from '../data/service.js';
import type { IntegrationService } from '../integration/service.js';
import { type DataSource, withDictionaryTypes, workflowDataProblems, workflowSources } from '../data/workflow-data.js';
import type { ScreenDefinition } from '../ui/types.js';
import { screenForNode } from '../ui/designer.js';
import { analyzeImpact, type Design, type ImpactReport } from './impact.js';

/**
 * Design-time artifacts (Phase 2): workflows and screens are versioned. A version is edited as a
 * draft under a lock, submitted as a change request, reviewed by someone else, and published.
 * Publishing a workflow creates a release that pins the exact screen versions it uses and
 * registers the graph with the execution backend. Published versions never change.
 */

export type ArtifactKind = 'workflow' | 'screen';

export interface WorkflowBody {
  graph: WorkflowGraph;
  /** Task node id → screen artifact key. The release pins the screen's published version. */
  screens?: Record<string, string>;
}

export type ScreenBody = Omit<ScreenDefinition, 'key' | 'version'>;

export interface VersionView {
  id: string;
  artifactId: string;
  kind: ArtifactKind;
  key: string;
  version: number;
  status: 'draft' | 'in_review' | 'published' | 'rejected' | 'archived';
  body: WorkflowBody | ScreenBody;
  checksum: string;
  rowVersion: number;
  createdBy: string;
}

export interface ExportedVersion {
  format: 'workflow-platform/artifact@1';
  kind: ArtifactKind;
  key: string;
  name: string;
  version: number;
  checksum: string;
  body: unknown;
}

const LOCK_MS = 15 * 60_000;

export interface CopyResult {
  workflow: { key: string; versionId: string };
  screens: Array<{ from: string; key: string; versionId: string }>;
}

export function checksum(body: unknown): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(canon)
      : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]))
        : v;
  return `sha256:${createHash('sha256').update(JSON.stringify(canon(body))).digest('hex')}`;
}

export class ArtifactService {
  private readonly policy: Policy;

  constructor(
    private readonly db: Db,
    private readonly backend: ExecutionBackend,
    private readonly registry: ComponentRegistry,
    /** Data Dictionary and Reference Data; screens that link to them are checked against it. */
    private readonly data?: DataService,
    /** Connectors; service steps that call `integration:<connector>.<operation>` are checked against them. */
    private readonly integration?: IntegrationService,
  ) {
    this.policy = new Policy(db);
  }

  /**
   * Creates an artifact with version 1 as a draft, locked by its creator. Without a key one is made
   * from the name (see keys.ts); the key actually used is on the returned version.
   */
  async create(p: Principal, kind: ArtifactKind, key: string | null | undefined, name: string, ownerTeam: string | null | undefined, body: WorkflowBody | ScreenBody, orgUnit?: string | null): Promise<VersionView> {
    const given = key?.trim() || null;
    if (given && !KEY_PATTERN.test(given)) throw new ValidationError('key must start with a lower-case letter and use only a-z, 0-9 and _ (at most 63 characters)');
    const candidates = given ? [given] : keyCandidates(kind, name);
    const where = await this.placement(p, ownerTeam, orgUnit);
    await this.policy.enforce(p, 'workflow.edit', { type: kind, id: candidates[0], orgUnit: where.orgUnit });
    return withTransaction(this.db, async (tx) => {
      let artifactId: string | undefined;
      let used = candidates[0]!;
      for (const c of candidates) {
        const a = await tx.query<{ id: string }>(
          `INSERT INTO design.artifacts (kind, key, name, owner_team_id, org_unit_id, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (kind, key) DO NOTHING RETURNING id`,
          [kind, c, name, where.teamId, where.orgUnitId, p.userId],
        );
        if (a.rowCount) { artifactId = a.rows[0]!.id; used = c; break; }
      }
      if (!artifactId && given) {
        const old = await tx.query<{ archived_at: string | null }>('SELECT archived_at FROM design.artifacts WHERE kind = $1 AND key = $2', [kind, given]);
        if (old.rows[0]?.archived_at) throw new ConflictError(`${kind} "${given}" already exists and is archived; restore it or use another key`);
      }
      if (!artifactId) throw new ConflictError(given ? `${kind} "${given}" already exists` : `could not find a free key for ${kind} "${name}"; type one`);
      const v = await this.insertVersion(tx, artifactId, 1, body, null, p.userId);
      await this.lock(tx, artifactId, p.userId);
      await audit(tx, p, 'artifact.create', kind, v.id, { key: used, version: 1, ...(given ? {} : { keyGenerated: true }) });
      return v;
    });
  }

  /**
   * Rollback (AT-23): a new draft whose content is an earlier published version. It goes through
   * review like any change; the versions in between stay as they were.
   */
  async rollback(p: Principal, kind: ArtifactKind, key: string, toVersion: number): Promise<VersionView> {
    if (!Number.isInteger(toVersion) || toVersion < 1) throw new ValidationError('toVersion must be a version number');
    return this.newDraft(p, kind, key, toVersion);
  }

  /** Every version of an artifact, newest first, with its change request, release and live work. */
  async history(p: Principal, kind: ArtifactKind, key: string) {
    await this.policy.enforce(p, 'workflow.read', { type: kind, id: key });
    const { rows } = await this.db.query(
      `SELECT v.id, v.version, v.status, v.created_at, cu.username AS created_by, v.published_at, pu.username AS published_by,
              b.version AS based_on, c.title, c.source, r.release_no,
              (SELECT count(*)::int FROM rt.instances i WHERE i.definition_id = r.runtime_definition_id AND i.status IN ('running', 'suspended')) AS active_instances
         FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
         JOIN iam.users cu ON cu.id = v.created_by
         LEFT JOIN iam.users pu ON pu.id = v.published_by
         LEFT JOIN design.artifact_versions b ON b.id = v.based_on_version_id
         LEFT JOIN LATERAL (SELECT id, title, source FROM design.change_requests WHERE artifact_version_id = v.id ORDER BY created_at DESC LIMIT 1) c ON true
         LEFT JOIN design.releases r ON r.change_request_id = c.id
        WHERE a.kind = $1 AND a.key = $2 ORDER BY v.version DESC`,
      [kind, key]);
    if (!rows.length) throw new NotFoundError(`${kind} "${key}" not found`);
    return rows;
  }

  /** Starts a new draft from the latest published version, or from an earlier published one (rollback). */
  async newDraft(p: Principal, kind: ArtifactKind, key: string, fromVersion?: number): Promise<VersionView> {
    await this.policy.enforce(p, 'workflow.edit', { type: kind, id: key, orgUnit: await this.orgOf(kind, key) });
    await this.assertActive(kind, key);
    return withTransaction(this.db, async (tx) => {
      const latest = await tx.query<{ artifact_id: string; id: string; version: number; body: WorkflowBody | ScreenBody }>(
        `SELECT v.artifact_id, v.id, v.version, v.body FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
          WHERE a.kind = $1 AND a.key = $2 ORDER BY v.version DESC LIMIT 1 FOR UPDATE OF v`,
        [kind, key],
      );
      if (!latest.rowCount) throw new NotFoundError(`${kind} "${key}" not found`);
      const open = await tx.query(`SELECT 1 FROM design.artifact_versions WHERE artifact_id = $1 AND status IN ('draft', 'in_review')`, [latest.rows[0]!.artifact_id]);
      if (open.rowCount) throw new ConflictError(`${kind} "${key}" already has a draft or a version in review`);
      const pub = await tx.query<{ id: string; body: WorkflowBody | ScreenBody }>(
        fromVersion === undefined
          ? `SELECT id, body FROM design.artifact_versions WHERE artifact_id = $1 AND status = 'published' ORDER BY version DESC LIMIT 1`
          : `SELECT id, body FROM design.artifact_versions WHERE artifact_id = $1 AND version = $2 AND status IN ('published', 'archived')`,
        fromVersion === undefined ? [latest.rows[0]!.artifact_id] : [latest.rows[0]!.artifact_id, fromVersion],
      );
      if (fromVersion !== undefined && !pub.rowCount) throw new ValidationError(`version ${fromVersion} was never published; only published versions can be rolled back to`);
      const base = pub.rows[0] ?? latest.rows[0]!;
      await this.lock(tx, latest.rows[0]!.artifact_id, p.userId);
      const v = await this.insertVersion(tx, latest.rows[0]!.artifact_id, latest.rows[0]!.version + 1, base.body, base.id, p.userId);
      await audit(tx, p, fromVersion === undefined ? 'artifact.new_draft' : 'artifact.rollback', kind, v.id, { key, version: v.version, basedOn: base.id, ...(fromVersion !== undefined ? { toVersion: fromVersion } : {}) });
      return v;
    });
  }

  /** Takes or renews the edit lock of an artifact (FR-WF-16). */
  async acquireLock(p: Principal, versionId: string): Promise<void> {
    const v = await this.get(versionId);
    await this.policy.enforce(p, 'workflow.edit', { type: v.kind, id: v.key, orgUnit: await this.orgOf(v.kind, v.key) });
    await withTransaction(this.db, (tx) => this.lock(tx, v.artifactId, p.userId));
  }

  async releaseLock(p: Principal, versionId: string): Promise<void> {
    const v = await this.get(versionId);
    await this.db.query('DELETE FROM design.draft_locks WHERE artifact_id = $1 AND locked_by = $2', [v.artifactId, p.userId]);
  }

  /** Saves a draft. Needs the lock and the row version last read (optimistic concurrency). */
  async saveDraft(p: Principal, versionId: string, body: WorkflowBody | ScreenBody, expectedRowVersion: number): Promise<VersionView> {
    const current = await this.get(versionId);
    await this.policy.enforce(p, 'workflow.edit', { type: current.kind, id: current.key, orgUnit: await this.orgOf(current.kind, current.key) });
    await this.assertActive(current.kind, current.key);
    return withTransaction(this.db, async (tx) => {
      const lock = await tx.query<{ locked_by: string }>(
        'SELECT locked_by FROM design.draft_locks WHERE artifact_id = $1 AND expires_at > now()', [current.artifactId],
      );
      if (lock.rows[0]?.locked_by !== p.userId) throw new ConflictError('take the edit lock before saving; someone else may be editing');
      const r = await tx.query(
        `UPDATE design.artifact_versions SET body = $2, checksum = $3, row_version = row_version + 1, updated_at = now()
          WHERE id = $1 AND status = 'draft' AND row_version = $4`,
        [versionId, body, checksum(body), expectedRowVersion],
      );
      if (!r.rowCount) throw new ConflictError('the draft changed since it was read, or it is no longer a draft');
      await this.lock(tx, current.artifactId, p.userId);
      return this.get(versionId, tx);
    });
  }

  /** Design-time validation with the same rules the runtime and the AI path use. */
  async validate(versionId: string): Promise<string[]> {
    return this.validateView(await this.get(versionId));
  }

  /** Validation of a version with a candidate body in place (used for AI proposals before they touch the draft). */
  async validateBody(versionId: string, body: WorkflowBody | ScreenBody): Promise<string[]> {
    return this.validateView({ ...(await this.get(versionId)), body });
  }

  private async validateView(v: VersionView): Promise<string[]> {
    try {
      if (v.kind === 'workflow') {
        const body = v.body as WorkflowBody;
        validateGraph(body.graph);
        const problems: string[] = [];
        const screens = new Map<string, ScreenBody>();
        for (const [nodeId, screenKey] of Object.entries(body.screens ?? {})) {
          const node = body.graph.nodes.find((n) => n.id === nodeId);
          if (!node || node.type !== 'task') problems.push(`screen "${screenKey}" is bound to "${nodeId}", which is not a task node`);
          const pub = await this.publishedScreen(screenKey);
          if (!pub) problems.push(`screen "${screenKey}" has no published version`);
          else if (await this.isArchived('screen', screenKey)) problems.push(`screen "${screenKey}" is archived; restore it or choose another`);
          // A screen is a template: at this step its own fields write this step's output.
          else screens.set(nodeId, screenForNode(pub, nodeId));
        }
        problems.push(...workflowDataProblems(body.graph, screens, await this.dictionaryTypes()));
        const ops = this.integration ? await this.integration.operationNames() : null;
        for (const n of body.graph.nodes) {
          if (n.type === 'service' && ops && n.handler.startsWith('integration:') && !ops.has(n.handler.slice(12))) {
            problems.push(`service "${n.id}": connector operation "${n.handler.slice(12)}" does not exist`);
          }
        }
        if (problems.length) throw new ValidationError(problems.join('\n'));
      } else {
        const screen = { ...(v.body as ScreenBody), key: v.key, version: v.version };
        validateScreen(screen, this.registry);
        if (this.data) {
          const problems = sharedDataProblems(screen, await this.data.dictionary(), await this.data.datasetKeys());
          if (problems.length) throw new ValidationError(problems.join('\n'));
        }
      }
      return [];
    } catch (err) {
      if (err instanceof ValidationError) return err.message.split('\n').filter(Boolean);
      throw err;
    }
  }

  /** Submits a valid draft for review; content is frozen while in review. */
  async submit(p: Principal, versionId: string, title: string, source?: 'human' | 'ai'): Promise<string> {
    const v = await this.get(versionId);
    // A draft that took an AI proposal is reviewed as AI-assisted, whatever the caller says.
    const assisted = await this.db.query(`SELECT 1 FROM design.ai_proposals WHERE version_id = $1 AND status = 'applied' LIMIT 1`, [versionId]);
    source = assisted.rowCount ? 'ai' : (source ?? 'human');
    await this.policy.enforce(p, 'workflow.edit', { type: v.kind, id: v.key, orgUnit: await this.orgOf(v.kind, v.key) });
    await this.assertActive(v.kind, v.key);
    const problems = await this.validate(versionId);
    if (problems.length) throw new ValidationError(`cannot submit an invalid ${v.kind}:\n- ${problems.join('\n- ')}`);
    return withTransaction(this.db, async (tx) => {
      const r = await tx.query(`UPDATE design.artifact_versions SET status = 'in_review', updated_at = now() WHERE id = $1 AND status = 'draft'`, [versionId]);
      if (!r.rowCount) throw new ConflictError(`version is ${v.status}, not a draft`);
      const cr = await tx.query<{ id: string }>(
        `INSERT INTO design.change_requests (artifact_version_id, title, source, requested_by) VALUES ($1, $2, $3, $4) RETURNING id`,
        [versionId, title, source, p.userId],
      );
      await tx.query('DELETE FROM design.draft_locks WHERE artifact_id = $1', [v.artifactId]);
      await audit(tx, p, 'change.submit', v.kind, cr.rows[0]!.id, { versionId, source });
      return cr.rows[0]!.id;
    });
  }

  /**
   * Review by someone other than the requester (or by the requester when the platform allows
   * self-approval; then audited as selfApproved). Reject sends the version back as rejected.
   * Approve publishes: screens become usable; workflows get a release and a runtime definition.
   */
  async review(p: Principal, changeRequestId: string, decision: 'approve' | 'reject', comment?: string): Promise<{ releaseId?: string; definitionId?: string }> {
    const cr = await this.db.query<{ artifact_version_id: string; requested_by: string; status: string }>(
      'SELECT artifact_version_id, requested_by, status FROM design.change_requests WHERE id = $1', [changeRequestId],
    );
    if (!cr.rowCount) throw new NotFoundError(`change request ${changeRequestId} not found`);
    const v = await this.get(cr.rows[0]!.artifact_version_id);
    await this.policy.enforce(p, 'workflow.publish', { type: 'change_request', id: changeRequestId, authorUserId: cr.rows[0]!.requested_by, orgUnit: await this.orgOf(v.kind, v.key) });
    if (decision === 'approve') {
      await this.assertActive(v.kind, v.key);
      const problems = await this.validate(v.id);
      if (problems.length) throw new ValidationError(`cannot publish an invalid ${v.kind}:\n- ${problems.join('\n- ')}`);
    }

    // The runtime definition is registered first; if the design transaction below then fails,
    // an unused definition remains, which is harmless (no release points at it).
    let definitionId: string | undefined;
    if (decision === 'approve' && v.kind === 'workflow') {
      const graph = withDictionaryTypes((v.body as WorkflowBody).graph, await this.dictionaryTypes());
      definitionId = (await this.backend.publish(v.key, graph)).definitionId;
    }

    return withTransaction(this.db, async (tx) => {
      const locked = await tx.query<{ status: string }>('SELECT status FROM design.change_requests WHERE id = $1 FOR UPDATE', [changeRequestId]);
      if (locked.rows[0]!.status !== 'open') throw new ConflictError(`change request is already ${locked.rows[0]!.status}`);
      await tx.query('INSERT INTO design.change_reviews (change_request_id, reviewer_id, decision, comment) VALUES ($1, $2, $3, $4)',
        [changeRequestId, p.userId, decision, comment ?? null]);
      if (decision === 'reject') {
        await tx.query(`UPDATE design.artifact_versions SET status = 'rejected', updated_at = now() WHERE id = $1`, [v.id]);
        await tx.query(`UPDATE design.change_requests SET status = 'rejected', closed_at = now() WHERE id = $1`, [changeRequestId]);
        await audit(tx, p, 'change.reject', v.kind, changeRequestId, { versionId: v.id, comment });
        return {};
      }
      await tx.query(
        `UPDATE design.artifact_versions SET status = 'archived', updated_at = now()
          WHERE artifact_id = $1 AND status = 'published'`, [v.artifactId],
      );
      await tx.query(
        `UPDATE design.artifact_versions SET status = 'published', published_at = now(), published_by = $2, updated_at = now() WHERE id = $1`,
        [v.id, p.userId],
      );
      await tx.query(`UPDATE design.change_requests SET status = 'published', closed_at = now() WHERE id = $1`, [changeRequestId]);
      let releaseId: string | undefined;
      if (v.kind === 'workflow') {
        const no = await tx.query<{ n: number }>('SELECT coalesce(max(release_no), 0) + 1 AS n FROM design.releases WHERE workflow_artifact_id = $1', [v.artifactId]);
        const rel = await tx.query<{ id: string }>(
          `INSERT INTO design.releases (workflow_artifact_id, release_no, change_request_id, runtime_definition_id, published_by)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [v.artifactId, no.rows[0]!.n, changeRequestId, definitionId, p.userId],
        );
        releaseId = rel.rows[0]!.id;
        await tx.query('INSERT INTO design.release_items (release_id, artifact_version_id) VALUES ($1, $2)', [releaseId, v.id]);
        for (const [nodeId, screenKey] of Object.entries((v.body as WorkflowBody).screens ?? {})) {
          await tx.query(
            `INSERT INTO design.release_items (release_id, artifact_version_id, node_id)
             SELECT $1, v.id, $3 FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
              WHERE a.kind = 'screen' AND a.key = $2 AND v.status = 'published'`,
            [releaseId, screenKey, nodeId],
          );
        }
      }
      await audit(tx, p, 'change.publish', v.kind, changeRequestId, { versionId: v.id, releaseId, definitionId, ...(cr.rows[0]!.requested_by === p.userId ? { selfApproved: true } : {}) });
      return { releaseId, definitionId };
    });
  }

  private async publishedScreen(key: string): Promise<ScreenBody | undefined> {
    const pub = await this.db.query<{ body: ScreenBody }>(
      `SELECT v.body FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
        WHERE a.kind = 'screen' AND a.key = $1 AND v.status = 'published' ORDER BY v.version DESC LIMIT 1`,
      [key],
    );
    return pub.rows[0]?.body;
  }

  private async dictionaryTypes(): Promise<Map<string, DataType>> {
    if (!this.data) return new Map();
    return new Map([...(await this.data.dictionary()).values()].map((f) => [f.key, f.dataType]));
  }

  /** Data a workflow version's mappings may read, for the Mapping Editor. */
  async dataSources(p: Principal, versionId: string): Promise<DataSource[]> {
    const v = await this.get(versionId);
    await this.policy.enforce(p, 'workflow.read', { type: v.kind, id: v.key });
    if (v.kind !== 'workflow') throw new ValidationError('data sources belong to workflows');
    const body = v.body as WorkflowBody;
    const screens = new Map<string, ScreenBody>();
    for (const [nodeId, screenKey] of Object.entries(body.screens ?? {})) {
      const pub = await this.publishedScreen(screenKey);
      if (pub) screens.set(nodeId, screenForNode(pub, nodeId));
    }
    return workflowSources(body.graph, screens, await this.dictionaryTypes());
  }

  /**
   * What this version changes for the work built on it (AT-20). A workflow is compared with its
   * latest published version; a screen is compared, inside every published workflow that uses it,
   * with the screen version those workflows use now.
   */
  async impact(p: Principal, versionId: string, bodyOverride?: WorkflowBody | ScreenBody): Promise<{ kind: ArtifactKind; key: string; workflows: Array<{ key: string; report: ImpactReport }> }> {
    const stored = await this.get(versionId);
    await this.policy.enforce(p, 'workflow.read', { type: stored.kind, id: stored.key });
    const v = bodyOverride ? { ...stored, body: bodyOverride } : stored;
    if (v.kind === 'workflow') {
      const prev = await this.db.query<{ body: WorkflowBody }>(
        `SELECT body FROM design.artifact_versions WHERE artifact_id = $1 AND status IN ('published', 'archived') AND version < $2
          ORDER BY (status = 'published') DESC, version DESC LIMIT 1`,
        [v.artifactId, v.version]);
      const before = prev.rows[0] ? await this.design(prev.rows[0].body) : null;
      return { kind: v.kind, key: v.key, workflows: [{ key: v.key, report: analyzeImpact(before, await this.design(v.body as WorkflowBody)) }] };
    }
    const screen = v.body as ScreenBody;
    const workflows: Array<{ key: string; report: ImpactReport }> = [];
    for (const wf of await this.publishedWorkflowsUsing(v.key)) {
      const before = await this.design(wf.body);
      const after: Design = { ...before, screens: new Map(before.screens) };
      for (const [nodeId, key] of Object.entries(wf.body.screens ?? {})) if (key === v.key) after.screens.set(nodeId, screenForNode(screen, nodeId));
      workflows.push({ key: wf.key, report: analyzeImpact(before, after) });
    }
    return { kind: v.kind, key: v.key, workflows };
  }

  /**
   * What uses an artifact or a shared definition, from the current (latest published, else latest)
   * version of every workflow and screen. kind: screen, connector, dictionary, dataset or component.
   */
  async dependents(p: Principal, kind: string, key: string): Promise<Array<{ kind: ArtifactKind; key: string; version: number; status: string; via: string[] }>> {
    await this.policy.enforce(p, 'workflow.read', { type: kind, id: key });
    const { rows } = await this.db.query<{ kind: ArtifactKind; key: string; version: number; status: string; body: any }>(
      `SELECT DISTINCT ON (a.id) a.kind, a.key, v.version, v.status, v.body FROM design.artifacts a
         JOIN design.artifact_versions v ON v.artifact_id = a.id AND v.status <> 'rejected'
        ORDER BY a.id, (v.status = 'published') DESC, v.version DESC`);
    const out: Array<{ kind: ArtifactKind; key: string; version: number; status: string; via: string[] }> = [];
    for (const r of rows) {
      const via: string[] = [];
      if (r.kind === 'workflow') {
        const body = r.body as WorkflowBody;
        if (kind === 'screen') for (const [node, s] of Object.entries(body.screens ?? {})) if (s === key) via.push(`node ${node}`);
        for (const n of body.graph?.nodes ?? []) {
          if (kind === 'connector' && n.type === 'service' && n.handler.startsWith(`integration:${key}.`)) via.push(`service ${n.id}`);
          if (kind === 'connector' && n.type === 'wait' && n.event.startsWith(`${key}.`)) via.push(`wait ${n.id}`);
          const rules = (n as { mapping?: Array<{ target?: string }> }).mapping ?? [];
          if (kind === 'dictionary' && rules.some((m) => m.target === key)) via.push(`mapping ${n.id}`);
        }
        if (kind === 'dictionary' && body.graph?.projection?.includes(key)) via.push('projection');
      } else {
        for (const f of (r.body as ScreenBody).fields ?? []) {
          if (kind === 'dictionary' && f.dictionaryKey === key) via.push(`field ${f.path}`);
          if (kind === 'dataset' && f.config?.reference === key) via.push(`field ${f.path}`);
          if (kind === 'component' && f.component === key) via.push(`field ${f.path}`);
        }
      }
      if (via.length) out.push({ kind: r.kind, key: r.key, version: r.version, status: r.status, via });
    }
    return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key));
  }

  /**
   * What a simulation of a workflow version runs: its graph (with dictionary types) and its screens
   * (the published ones, or `screenOverride` for a screen key whose draft is being tested).
   */
  async simulationInput(workflowVersionId: string, screenOverride?: { key: string; body: ScreenBody; version: number }, bodyOverride?: WorkflowBody) {
    const v = await this.get(workflowVersionId);
    if (v.kind !== 'workflow') throw new ValidationError('only a workflow can be simulated');
    const body = bodyOverride ?? (v.body as WorkflowBody);
    const screens = new Map<string, ScreenDefinition>();
    for (const [nodeId, key] of Object.entries(body.screens ?? {})) {
      if (screenOverride?.key === key) { screens.set(nodeId, screenForNode({ ...screenOverride.body, key, version: screenOverride.version }, nodeId)); continue; }
      const pub = await this.db.query<{ body: ScreenBody; version: number }>(
        `SELECT v.body, v.version FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
          WHERE a.kind = 'screen' AND a.key = $1 AND v.status = 'published' ORDER BY v.version DESC LIMIT 1`, [key]);
      if (pub.rows[0]) screens.set(nodeId, screenForNode({ ...pub.rows[0].body, key, version: pub.rows[0].version }, nodeId));
    }
    return { key: v.key, graph: withDictionaryTypes(body.graph, await this.dictionaryTypes()), screens };
  }

  /** Published workflow versions, optionally only those that use a screen. */
  async publishedWorkflowVersions(screenKey?: string): Promise<Array<{ id: string; key: string }>> {
    const { rows } = await this.db.query<{ id: string; key: string; body: WorkflowBody }>(
      `SELECT v.id, a.key, v.body FROM design.artifacts a JOIN design.artifact_versions v ON v.artifact_id = a.id
        WHERE a.kind = 'workflow' AND v.status = 'published' ORDER BY a.key`);
    return rows.filter((r) => !screenKey || Object.values(r.body.screens ?? {}).includes(screenKey)).map((r) => ({ id: r.id, key: r.key }));
  }

  private async design(body: WorkflowBody): Promise<Design> {
    const screens = new Map<string, ScreenBody>();
    for (const [nodeId, key] of Object.entries(body.screens ?? {})) {
      const s = await this.publishedScreen(key);
      if (s) screens.set(nodeId, screenForNode(s, nodeId));
    }
    return { graph: body.graph, screens, screenKeys: body.screens };
  }

  private async publishedWorkflowsUsing(screenKey: string): Promise<Array<{ key: string; body: WorkflowBody }>> {
    const { rows } = await this.db.query<{ key: string; body: WorkflowBody }>(
      `SELECT a.key, v.body FROM design.artifacts a JOIN design.artifact_versions v ON v.artifact_id = a.id
        WHERE a.kind = 'workflow' AND v.status = 'published' ORDER BY a.key`);
    return rows.filter((r) => Object.values(r.body.screens ?? {}).includes(screenKey));
  }

  /** Screens pinned by the release behind a runtime definition, keyed by node id. */
  async screensForDefinition(definitionId: string): Promise<Map<string, ScreenDefinition>> {
    const { rows } = await this.db.query<{ node_id: string; key: string; version: number; body: ScreenBody }>(
      `SELECT i.node_id, a.key, v.version, v.body FROM design.releases r
         JOIN design.release_items i ON i.release_id = r.id
         JOIN design.artifact_versions v ON v.id = i.artifact_version_id
         JOIN design.artifacts a ON a.id = v.artifact_id
        WHERE r.runtime_definition_id = $1 AND a.kind = 'screen'`,
      [definitionId],
    );
    return new Map(rows.map((r) => [r.node_id, screenForNode({ ...r.body, key: r.key, version: r.version }, r.node_id)]));
  }

  async export(p: Principal, versionId: string): Promise<ExportedVersion> {
    const v = await this.get(versionId);
    await this.policy.enforce(p, 'workflow.read', { type: v.kind, id: v.key });
    const a = await this.db.query<{ name: string }>('SELECT name FROM design.artifacts WHERE id = $1', [v.artifactId]);
    return { format: 'workflow-platform/artifact@1', kind: v.kind, key: v.key, name: a.rows[0]!.name, version: v.version, checksum: v.checksum, body: v.body };
  }

  /** Imports an exported version as a new draft (new artifact, or next draft of an existing one). */
  async import(p: Principal, file: ExportedVersion, ownerTeam?: string | null): Promise<VersionView> {
    if (file?.format !== 'workflow-platform/artifact@1') throw new ValidationError('not an exported artifact file');
    if (checksum(file.body) !== file.checksum) throw new ValidationError('checksum does not match the content; the file was changed or damaged');
    const exists = await this.db.query('SELECT 1 FROM design.artifacts WHERE kind = $1 AND key = $2', [file.kind, file.key]);
    if (!exists.rowCount) return this.create(p, file.kind, file.key, file.name, ownerTeam, file.body as WorkflowBody);
    const draft = await this.newDraft(p, file.kind, file.key);
    return this.saveDraft(p, draft.id, file.body as WorkflowBody, draft.rowVersion);
  }

  /**
   * Copies a workflow, and the screens it uses, into another org unit as new drafts (AT-31). Teams
   * are replaced through `teamMap`; every team the workflow routes to must be mapped to a team of
   * the target unit. The copies go through review like any change; the source is not touched.
   */
  async copyWorkflow(p: Principal, input: { from: string; key?: string | null; name: string; ownerTeam?: string | null; teamMap: Record<string, string>; screenPrefix?: string }): Promise<CopyResult> {
    const { from, name, ownerTeam, teamMap } = input;
    const key = input.key?.trim() || await this.freeKey('workflow', name);
    const prefix = input.screenPrefix ?? key;
    if (!/^[a-z][a-z0-9_]{0,40}$/.test(prefix)) throw new ValidationError('screenPrefix must be lower-case letters, digits or _ (at most 41)');
    await this.policy.enforce(p, 'workflow.read', { type: 'workflow', id: from });
    const target = (await this.placement(p, ownerTeam)).orgUnit;
    await this.policy.enforce(p, 'workflow.edit', { type: 'workflow', id: key, orgUnit: target });
    const { body, version: fromVersion, sources, used } = await this.loadTemplate(from);
    const problems: string[] = [];
    for (const t of [...used].sort()) if (!teamMap[t]) problems.push(`team "${t}" is not mapped`);
    const targets = [...new Set(Object.values(teamMap))];
    const orgs = await this.db.query<{ key: string; org: string; active: boolean }>(
      'SELECT t.key, o.key AS org, t.active FROM iam.teams t JOIN iam.org_units o ON o.id = t.org_unit_id WHERE t.key = ANY($1)', [[...targets, ...(ownerTeam ? [ownerTeam] : [])]]);
    const orgOfTeam = new Map(orgs.rows.map((r) => [r.key, r.org]));
    for (const r of orgs.rows) if (!r.active && !problems.includes(`team "${r.key}" is deactivated`)) problems.push(`team "${r.key}" is deactivated`);
    for (const t of targets.sort()) {
      if (!orgOfTeam.has(t)) problems.push(`unknown team "${t}"`);
      else if (orgOfTeam.get(t) !== target) problems.push(`team "${t}" is not in org unit ${target}`);
    }
    if (problems.length) throw new ValidationError(`cannot copy "${from}":\n- ${problems.join('\n- ')}`);

    // Fail before creating anything if a target key is taken.
    const newKeys = Object.values(body.screens ?? {}).map((k) => `${prefix}_${k}`.slice(0, 63));
    const taken = await this.db.query<{ kind: string; key: string }>(
      `SELECT kind, key FROM design.artifacts WHERE (kind = 'workflow' AND key = $1) OR (kind = 'screen' AND key = ANY($2)) ORDER BY key`, [key, newKeys]);
    if (taken.rowCount) throw new ConflictError(`already exists: ${taken.rows.map((r) => `${r.kind} "${r.key}"`).join(', ')}`);

    const graph = {
      ...body.graph,
      nodes: body.graph.nodes.map((n) => n.type !== 'task' ? n : {
        ...n,
        ...(n.assignee ? { assignee: teamMap[n.assignee]! } : {}),
        ...(n.escalateTo ? { escalateTo: teamMap[n.escalateTo]! } : {}),
      }),
    } as WorkflowBody['graph'];
    const screens: Record<string, string> = {};
    const copied: CopyResult['screens'] = [];
    const made = new Map<string, string>();
    for (const sc of sources) {
      const newKey = `${prefix}_${sc.key}`.slice(0, 63);
      // A screen used at several steps is copied once.
      if (made.has(sc.key)) { screens[sc.nodeId] = made.get(sc.key)!; continue; }
      made.set(sc.key, newKey);
      const mapped: ScreenBody = {
        ...sc.body,
        fields: sc.body.fields.map((f) => ({ ...f, access: Object.fromEntries(Object.entries(f.access).map(([t, m]) => [t === ALL_TEAMS ? t : teamMap[t]!, m])) })),
        actions: (sc.body.actions ?? []).map((act) => ({ ...act, roles: act.roles.map((t) => (t === ALL_TEAMS ? t : teamMap[t]!)) })),
      };
      const v = await this.create(p, 'screen', newKey, sc.name, ownerTeam, mapped, target);
      copied.push({ from: sc.key, key: newKey, versionId: v.id });
      screens[sc.nodeId] = newKey;
    }
    const wf = await this.create(p, 'workflow', key, name, ownerTeam, { ...body, graph, ...(body.screens ? { screens } : {}) }, target);
    await audit(this.db, p, 'artifact.copy', 'workflow', wf.id, { from, fromVersion, key, orgUnit: target, teamMap, screens: copied.map((c) => c.key) });
    return { workflow: { key, versionId: wf.id }, screens: copied };
  }

  private async isArchived(kind: ArtifactKind, key: string): Promise<boolean> {
    const r = await this.db.query('SELECT 1 FROM design.artifacts WHERE kind = $1 AND key = $2 AND archived_at IS NOT NULL', [kind, key]);
    return !!r.rowCount;
  }

  private async assertActive(kind: ArtifactKind, key: string): Promise<void> {
    if (await this.isArchived(kind, key)) throw new ConflictError(`${kind} "${key}" is archived; restore it first`);
  }

  /** Active workflows whose versions in use bind the screen. */
  private async workflowsBindingScreen(screenKey: string, includeArchived = false): Promise<string[]> {
    const { rows } = await this.db.query<{ key: string }>(
      `SELECT DISTINCT a.key FROM design.artifacts a JOIN design.artifact_versions v ON v.artifact_id = a.id
        WHERE a.kind = 'workflow' AND ($2 OR a.archived_at IS NULL) AND v.status IN ('draft', 'in_review', 'published')
          AND EXISTS (SELECT 1 FROM jsonb_each_text(coalesce(v.body->'screens', '{}'::jsonb)) s WHERE s.value = $1) ORDER BY a.key`,
      [screenKey, includeArchived]);
    return rows.map((r) => r.key);
  }

  /**
   * Archives or restores a workflow or screen. Archived: hidden from the lists for new work, no new
   * drafts or releases, no new tasks started; published versions, releases and running tasks stay
   * as they are. Allowed for the platform admin and the process owner of the artifact's org unit.
   * A screen still bound by an active workflow cannot be archived.
   */
  async setArchived(p: Principal, kind: ArtifactKind, key: string, archived: boolean, reason?: string): Promise<{ kind: ArtifactKind; key: string; archived: boolean }> {
    const a = await this.db.query<{ id: string; archived_at: string | null; team: string | null; org: string }>(
      `SELECT a.id, a.archived_at, t.key AS team, o.key AS org FROM design.artifacts a LEFT JOIN iam.teams t ON t.id = a.owner_team_id
         JOIN iam.org_units o ON o.id = a.org_unit_id WHERE a.kind = $1 AND a.key = $2`, [kind, key]);
    if (!a.rowCount) throw new NotFoundError(`${kind} "${key}" not found`);
    const row = a.rows[0]!;
    await this.policy.enforce(p, 'ops.manage', { type: kind, id: key, team: row.team, orgUnit: row.org });
    if (!!row.archived_at === archived) return { kind, key, archived };
    if (archived && kind === 'screen') {
      const used = await this.workflowsBindingScreen(key);
      if (used.length) throw new ConflictError(`screen "${key}" is used by ${used.map((k) => `"${k}"`).join(', ')}; archive or change those first`);
    }
    return withTransaction(this.db, async (tx) => {
      await tx.query('UPDATE design.artifacts SET archived_at = $2, archived_by = $3 WHERE id = $1', [row.id, archived ? new Date() : null, archived ? p.userId : null]);
      // An open draft is dropped from editing: its lock is released so it can be picked up after a restore.
      if (archived) await tx.query('DELETE FROM design.draft_locks WHERE artifact_id = $1', [row.id]);
      await audit(tx, p, archived ? 'artifact.archive' : 'artifact.restore', kind, row.id, { key, ...(reason ? { reason } : {}) });
      return { kind, key, archived };
    });
  }

  /**
   * Deletes an artifact that was never published, with its drafts. Anything that was published (even
   * once) has releases and history and can only be archived. A screen bound by any workflow cannot go.
   */
  async remove(p: Principal, kind: ArtifactKind, key: string): Promise<{ kind: ArtifactKind; key: string }> {
    const a = await this.db.query<{ id: string; team: string | null; org: string }>(
      `SELECT a.id, t.key AS team, o.key AS org FROM design.artifacts a LEFT JOIN iam.teams t ON t.id = a.owner_team_id
         JOIN iam.org_units o ON o.id = a.org_unit_id WHERE a.kind = $1 AND a.key = $2`, [kind, key]);
    if (!a.rowCount) throw new NotFoundError(`${kind} "${key}" not found`);
    const row = a.rows[0]!;
    await this.policy.enforce(p, 'ops.manage', { type: kind, id: key, team: row.team, orgUnit: row.org });
    return withTransaction(this.db, async (tx) => {
      await tx.query('SELECT 1 FROM design.artifacts WHERE id = $1 FOR UPDATE', [row.id]);
      const st = await tx.query<{ published: number; in_review: number }>(
        `SELECT count(*) FILTER (WHERE published_at IS NOT NULL)::int AS published, count(*) FILTER (WHERE status = 'in_review')::int AS in_review
           FROM design.artifact_versions WHERE artifact_id = $1`, [row.id]);
      if (st.rows[0]!.published) throw new ConflictError(`${kind} "${key}" has been published; archive it instead of deleting`);
      if (st.rows[0]!.in_review) throw new ConflictError(`${kind} "${key}" has a version in review; reject it first`);
      if (kind === 'screen') {
        const used = await this.workflowsBindingScreen(key, true);
        if (used.length) throw new ConflictError(`screen "${key}" is used by ${used.map((k) => `"${k}"`).join(', ')}; remove it from those first`);
      }
      const vs = (await tx.query<{ id: string }>('SELECT id FROM design.artifact_versions WHERE artifact_id = $1', [row.id])).rows.map((r) => r.id);
      try {
        await tx.query('SAVEPOINT del');
        await tx.query('DELETE FROM design.draft_locks WHERE artifact_id = $1', [row.id]);
        await tx.query('DELETE FROM design.change_reviews WHERE change_request_id IN (SELECT id FROM design.change_requests WHERE artifact_version_id = ANY($1))', [vs]);
        await tx.query('DELETE FROM design.change_requests WHERE artifact_version_id = ANY($1)', [vs]);
        await tx.query('DELETE FROM design.ai_proposals WHERE version_id = ANY($1)', [vs]);
        await tx.query('DELETE FROM design.sim_cases WHERE workflow_artifact_id = $1', [row.id]);
        await tx.query('DELETE FROM design.artifact_versions WHERE artifact_id = $1', [row.id]);
        await tx.query('DELETE FROM design.artifacts WHERE id = $1', [row.id]);
      } catch (e) {
        if ((e as { code?: string }).code === '23503') {
          await tx.query('ROLLBACK TO SAVEPOINT del');
          throw new ConflictError(`${kind} "${key}" is referenced by other data; archive it instead of deleting`);
        }
        throw e;
      }
      await audit(tx, p, 'artifact.delete', kind, row.id, { key });
      return { kind, key };
    });
  }

  /** The first generated key for `name` that no artifact of this kind has yet. */
  private async freeKey(kind: ArtifactKind, name: string): Promise<string> {
    const candidates = keyCandidates(kind, name);
    const taken = await this.db.query<{ key: string }>('SELECT key FROM design.artifacts WHERE kind = $1 AND key = ANY($2)', [kind, candidates]);
    const set = new Set(taken.rows.map((r) => r.key));
    const free = candidates.find((c) => !set.has(c));
    if (!free) throw new ConflictError(`could not find a free key for ${kind} "${name}"; type one`);
    return free;
  }

  /** Teams a workflow and its screens name: what a copy must map (AT-31). */
  async templateTeams(p: Principal, from: string): Promise<{ key: string; version: number; teams: string[]; screens: string[] }> {
    await this.policy.enforce(p, 'workflow.read', { type: 'workflow', id: from });
    const t = await this.loadTemplate(from);
    return { key: from, version: t.version, teams: [...t.used].sort(), screens: t.sources.map((s) => s.key) };
  }

  private async loadTemplate(from: string) {
    const src = await this.db.query<{ body: WorkflowBody; version: number }>(
      `SELECT v.body, v.version FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
        WHERE a.kind = 'workflow' AND a.key = $1 AND v.status = 'published' ORDER BY v.version DESC LIMIT 1`, [from]);
    if (!src.rowCount) throw new NotFoundError(`workflow "${from}" has no published version`);
    const body = src.rows[0]!.body;
    // Screens of the source, published versions.
    const sources: Array<{ nodeId: string; key: string; name: string; body: ScreenBody }> = [];
    for (const [nodeId, screenKey] of Object.entries(body.screens ?? {})) {
      const pub = await this.db.query<{ body: ScreenBody; name: string }>(
        `SELECT v.body, a.name FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id
          WHERE a.kind = 'screen' AND a.key = $1 AND v.status = 'published' ORDER BY v.version DESC LIMIT 1`, [screenKey]);
      if (!pub.rowCount) throw new ValidationError(`screen "${screenKey}" has no published version`);
      sources.push({ nodeId, key: screenKey, name: pub.rows[0]!.name, body: pub.rows[0]!.body });
    }

    // Every team the workflow and its screens name (routing, escalation, field access, actions)
    // must map to a team of the target org unit.
    const used = new Set<string>();
    for (const n of body.graph.nodes) {
      if (n.type !== 'task') continue;
      if (n.assignee) used.add(n.assignee);
      if (n.escalateTo) used.add(n.escalateTo);
    }
    for (const sc of sources) {
      for (const f of sc.body.fields) for (const t of Object.keys(f.access)) if (t !== ALL_TEAMS) used.add(t);
      for (const act of sc.body.actions ?? []) for (const t of act.roles) if (t !== ALL_TEAMS) used.add(t);
    }
    return { body, version: src.rows[0]!.version, sources, used };
  }

  /**
   * Where a new artifact lives. An owner team is optional (it only records who looks after it); the
   * org unit is what scopes access: the team's, else the one given, else the creator's own (when they
   * are in one), else the platform's only org unit.
   */
  private async placement(p: Principal, ownerTeam?: string | null, orgUnit?: string | null): Promise<{ teamId: string | null; orgUnit: string; orgUnitId: string }> {
    if (ownerTeam) {
      const t = await this.db.query<{ id: string; org_unit_id: string; org: string; active: boolean }>(
        'SELECT t.id, t.org_unit_id, o.key AS org, t.active FROM iam.teams t JOIN iam.org_units o ON o.id = t.org_unit_id WHERE t.key = $1', [ownerTeam]);
      if (!t.rowCount) throw new ValidationError(`unknown team "${ownerTeam}"`);
      if (!t.rows[0]!.active) throw new ValidationError(`team "${ownerTeam}" is deactivated`);
      return { teamId: t.rows[0]!.id, orgUnit: t.rows[0]!.org, orgUnitId: t.rows[0]!.org_unit_id };
    }
    const units = await this.db.query<{ id: string; key: string }>('SELECT id, key FROM iam.org_units ORDER BY key');
    const mine = [...p.orgUnits].sort();
    const key = orgUnit || (mine.length === 1 ? mine[0] : mine.length === 0 && units.rowCount === 1 ? units.rows[0]!.key : null);
    if (!key) throw new ValidationError(mine.length > 1 ? 'you belong to several org units; say which one (orgUnit)' : 'no org unit to put this in; say which one (orgUnit)');
    const u = units.rows.find((r) => r.key === key);
    if (!u) throw new ValidationError(`unknown org unit "${key}"`);
    return { teamId: null, orgUnit: u.key, orgUnitId: u.id };
  }

  /** Org unit (key) of an artifact; null when it does not exist yet. */
  private async orgOf(kind: ArtifactKind, key: string): Promise<string | null> {
    const r = await this.db.query<{ org: string }>(
      'SELECT o.key AS org FROM design.artifacts a JOIN iam.org_units o ON o.id = a.org_unit_id WHERE a.kind = $1 AND a.key = $2', [kind, key]);
    return r.rows[0]?.org ?? null;
  }

  async get(versionId: string, q: Db | Tx = this.db): Promise<VersionView> {
    const { rows } = await q.query(
      `SELECT v.id, v.artifact_id, a.kind, a.key, v.version, v.status, v.body, v.checksum, v.row_version, v.created_by
         FROM design.artifact_versions v JOIN design.artifacts a ON a.id = v.artifact_id WHERE v.id = $1`,
      [versionId],
    );
    const r = rows[0];
    if (!r) throw new NotFoundError(`version ${versionId} not found`);
    return { id: r.id, artifactId: r.artifact_id, kind: r.kind, key: r.key, version: r.version, status: r.status, body: r.body, checksum: r.checksum, rowVersion: r.row_version, createdBy: r.created_by };
  }

  private async insertVersion(tx: Tx, artifactId: string, version: number, body: unknown, basedOn: string | null, userId: string): Promise<VersionView> {
    const r = await tx.query<{ id: string }>(
      `INSERT INTO design.artifact_versions (artifact_id, version, body, checksum, based_on_version_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [artifactId, version, body, checksum(body), basedOn, userId],
    );
    return this.get(r.rows[0]!.id, tx);
  }

  private async lock(tx: Tx, artifactId: string, userId: string): Promise<void> {
    const r = await tx.query(
      `INSERT INTO design.draft_locks (artifact_id, locked_by, expires_at) VALUES ($1, $2, now() + $3 * interval '1 millisecond')
       ON CONFLICT (artifact_id) DO UPDATE SET locked_by = EXCLUDED.locked_by, expires_at = EXCLUDED.expires_at
        WHERE design.draft_locks.locked_by = EXCLUDED.locked_by OR design.draft_locks.expires_at <= now()`,
      [artifactId, userId, LOCK_MS],
    );
    if (!r.rowCount) throw new ConflictError('someone else is editing this artifact');
  }
}

async function audit(tx: Db | Tx, p: Principal, action: string, type: string, id: string, data: Record<string, unknown>) {
  await tx.query(
    `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, $4, $5, 'info', $6)`,
    [p.userId, p.subject, action, type, id, data],
  );
}
