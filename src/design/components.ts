/**
 * Component registration (Scenario E, AT-25). A developer registers a manifest; the platform runs
 * the contract test in a sandbox registry (the live one is untouched); someone else reviews it;
 * approval publishes it into the live registry, where the Screen Designer palette offers it.
 * Published screens and releases are not touched: they keep the components they were built with,
 * and the regression suite of every published workflow is run to show that.
 */
import type { Db } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy } from '../iam/policy.js';
import { contractProblems } from '../ui/contract.js';
import { BUILT_IN_EXTENSIONS } from '../ui/extensions.js';
import { ComponentRegistry, coreComponents, manifestProblems, type ComponentManifest } from '../ui/registry.js';
import type { SimulationService } from '../sim/service.js';
import type { ArtifactService } from './artifacts.js';

export interface ComponentRow {
  id: string;
  key: string;
  version: string;
  status: 'in_review' | 'published' | 'rejected';
  manifest: ComponentManifest;
  contract: string[];
  submittedBy: string;
  submittedAt: string;
  reviewedBy: string | null;
  reviewNote: string | null;
}

export interface RegressionSummary { workflow: string; total: number; passed: number; failed: string[] }

export class ComponentService {
  private readonly policy: Policy;

  constructor(
    private readonly db: Db,
    private readonly registry: ComponentRegistry,
    private readonly artifacts?: ArtifactService,
    private readonly sims?: SimulationService,
  ) {
    this.policy = new Policy(db);
  }

  /** Loads published registrations into the live registry (at start-up). */
  async load(): Promise<string[]> {
    const { rows } = await this.db.query<{ manifest: ComponentManifest }>(`SELECT manifest FROM design.components WHERE status = 'published' ORDER BY submitted_at`);
    const loaded: string[] = [];
    for (const r of rows) {
      if (this.registry.get(r.manifest.key)) continue;
      this.registry.register(r.manifest);
      loaded.push(`${r.manifest.key}@${r.manifest.version}`);
    }
    return loaded;
  }

  /** What the designer palette offers (published, core and registered). */
  palette(): ComponentManifest[] {
    return this.registry.palette();
  }

  async list(p: Principal): Promise<ComponentRow[]> {
    await this.policy.enforce(p, 'workflow.read', { type: 'component' });
    const { rows } = await this.db.query(
      `SELECT c.*, s.username AS submitter, r.username AS reviewer FROM design.components c
         JOIN iam.users s ON s.id = c.submitted_by LEFT JOIN iam.users r ON r.id = c.reviewed_by
        ORDER BY c.submitted_at DESC`);
    return rows.map((r) => ({
      id: r.id, key: r.key, version: r.version, status: r.status, manifest: r.manifest, contract: r.contract,
      submittedBy: r.submitter, submittedAt: r.submitted_at, reviewedBy: r.reviewer, reviewNote: r.review_note,
    }));
  }

  /** Register: manifest checks and the contract test, run against a sandbox copy of the registry. */
  async register(p: Principal, manifest: ComponentManifest): Promise<ComponentRow> {
    await this.policy.enforce(p, 'workflow.edit', { type: 'component', id: String((manifest as { key?: unknown })?.key ?? '') });
    const shape = manifestProblems(manifest);
    if (shape.length) throw new ValidationError(`invalid manifest:\n- ${shape.join('\n- ')}`);
    if (!manifest.key.startsWith('ext.')) throw new ValidationError('only extension components (ext.*) can be registered; core components ship with the platform');
    if (!BUILT_IN_EXTENSIONS[manifest.key]) throw new ValidationError(`no implementation of ${manifest.key} is in this build; the component code must be reviewed and shipped first`);
    if (this.registry.get(manifest.key)) throw new ConflictError(`${manifest.key} is already published`);
    if (manifest.lifecycle.status !== 'published') throw new ValidationError('register the version that is to be published (lifecycle.status published)');

    const sandbox = new ComponentRegistry(coreComponents);
    sandbox.register(manifest);
    const contract = contractProblems(manifest, sandbox);
    if (contract.length) throw new ValidationError(`contract test failed:\n- ${contract.join('\n- ')}`);

    return withTransaction(this.db, async (tx) => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO design.components (key, version, manifest, status, contract, submitted_by) VALUES ($1, $2, $3, 'in_review', $4, $5)
         ON CONFLICT (key, version) DO NOTHING RETURNING id`,
        [manifest.key, manifest.version, JSON.stringify(manifest), JSON.stringify(contract), p.userId]);
      if (!r.rowCount) throw new ConflictError(`${manifest.key}@${manifest.version} is already registered`);
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, 'component.register', 'component', $3, 'info', $4)`,
        [p.userId, p.subject, r.rows[0]!.id, { key: manifest.key, version: manifest.version }]);
      return (await this.byId(r.rows[0]!.id, tx))!;
    });
  }

  /**
   * Review by someone other than the developer (SoD). Approve publishes into the live registry and
   * runs the regression suite of every published workflow, which must not change (AT-25).
   */
  async review(p: Principal, id: string, decision: 'approve' | 'reject', note?: string): Promise<{ component: ComponentRow; regression?: RegressionSummary[] }> {
    const row = await this.byId(id);
    if (!row) throw new NotFoundError(`component registration ${id} not found`);
    const submitter = await this.db.query<{ submitted_by: string }>('SELECT submitted_by FROM design.components WHERE id = $1', [id]);
    await this.policy.enforce(p, 'workflow.publish', { type: 'component', id: row.key, authorUserId: submitter.rows[0]!.submitted_by });
    if (row.status !== 'in_review') throw new ConflictError(`this registration is ${row.status}`);
    if (decision === 'reject' && !note) throw new ValidationError('give a reason to reject');
    await withTransaction(this.db, async (tx) => {
      await tx.query(`UPDATE design.components SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4 WHERE id = $1`,
        [id, decision === 'approve' ? 'published' : 'rejected', p.userId, note ?? null]);
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, 'component', $4, 'info', $5)`,
        [p.userId, p.subject, `component.${decision}`, id, { key: row.key, version: row.version, ...(submitter.rows[0]!.submitted_by === p.userId ? { selfApproved: true } : {}) }]);
    });
    if (decision === 'reject') return { component: (await this.byId(id))! };
    this.registry.register(row.manifest);
    return { component: (await this.byId(id))!, regression: await this.regressionAll(p) };
  }

  /** The regression suite of every published workflow, stored against each published version. */
  async regressionAll(p: Principal): Promise<RegressionSummary[]> {
    if (!this.artifacts || !this.sims) return [];
    const out: RegressionSummary[] = [];
    for (const wf of await this.artifacts.publishedWorkflowVersions()) {
      for (const s of await this.sims.regression(p, wf.id)) {
        out.push({ workflow: s.workflow, total: s.total, passed: s.passed, failed: s.results.filter((r) => !r.passed).map((r) => r.case) });
      }
    }
    return out;
  }

  private async byId(id: string, q: Pick<Db, 'query'> = this.db): Promise<ComponentRow | undefined> {
    const { rows } = await q.query(
      `SELECT c.*, s.username AS submitter, r.username AS reviewer FROM design.components c
         JOIN iam.users s ON s.id = c.submitted_by LEFT JOIN iam.users r ON r.id = c.reviewed_by WHERE c.id = $1`, [id]);
    const r = rows[0];
    return r && {
      id: r.id, key: r.key, version: r.version, status: r.status, manifest: r.manifest, contract: r.contract,
      submittedBy: r.submitter, submittedAt: r.submitted_at, reviewedBy: r.reviewer, reviewNote: r.review_note,
    };
  }
}
