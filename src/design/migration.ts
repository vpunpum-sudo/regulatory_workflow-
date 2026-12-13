/**
 * Moving running work to another release of its workflow (Phase 5, AT-22). A designer writes a
 * plan (from release, to release, node map, data transform) and simulates it on every instance
 * that would move. Someone else approves it. Then instances move one at a time, each simulated
 * again inside its own transaction, with an `instance.migrated` event and an audit record.
 */
import { withTransaction, type Db } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy } from '../iam/policy.js';
import { mappingProblems, type MappingRule } from '../data/mapping.js';
import type { ExecutionBackend, MigrationResult } from '../runtime/backend.js';
import type { WorkflowGraph } from '../runtime/types.js';

export interface PlanInput {
  workflow: string;
  fromRelease: number;
  toRelease: number;
  nodeMap?: Record<string, string>;
  transform?: MappingRule[];
  note?: string;
}

export interface PlanView {
  id: string;
  workflow: string;
  fromRelease: number;
  toRelease: number;
  nodeMap: Record<string, string>;
  transform: MappingRule[];
  note: string | null;
  status: 'proposed' | 'approved' | 'rejected';
  createdBy: string;
  decidedBy: string | null;
  migrated: number;
}

interface Release { definitionId: string; graph: WorkflowGraph }

export class MigrationService {
  private readonly policy: Policy;

  constructor(private readonly db: Db, private readonly backend: ExecutionBackend) {
    this.policy = new Policy(db);
  }

  private async release(workflow: string, no: number): Promise<Release> {
    const { rows } = await this.db.query<{ runtime_definition_id: string; graph: WorkflowGraph }>(
      `SELECT r.runtime_definition_id, d.graph FROM design.releases r JOIN design.artifacts a ON a.id = r.workflow_artifact_id
         JOIN rt.definitions d ON d.id = r.runtime_definition_id
        WHERE a.kind = 'workflow' AND a.key = $1 AND r.release_no = $2`, [workflow, no]);
    if (!rows[0]) throw new NotFoundError(`workflow "${workflow}" has no release ${no}`);
    return { definitionId: rows[0].runtime_definition_id, graph: rows[0].graph };
  }

  /** Static checks of a plan: the map names real nodes of the right kind, the transform is well formed. */
  private async check(input: PlanInput): Promise<string[]> {
    const from = await this.release(input.workflow, input.fromRelease);
    const to = await this.release(input.workflow, input.toRelease);
    const problems: string[] = [];
    for (const [a, b] of Object.entries(input.nodeMap ?? {})) {
      const x = from.graph.nodes.find((n) => n.id === a);
      const y = to.graph.nodes.find((n) => n.id === b);
      if (!x) problems.push(`Node Map: ไม่มีขั้นตอน ${a} ใน Release ${input.fromRelease}`);
      if (!y) problems.push(`Node Map: ไม่มีขั้นตอน ${b} ใน Release ${input.toRelease}`);
      if (x && y && x.type !== y.type) problems.push(`Node Map: ${a} (${x.type}) กับ ${b} (${y.type}) เป็นคนละชนิด`);
    }
    // Steps where work can wait, that the new release does not have and the map does not place.
    for (const n of from.graph.nodes) {
      if (n.type !== 'task' && n.type !== 'wait') continue;
      if (!input.nodeMap?.[n.id] && !to.graph.nodes.some((m) => m.id === n.id)) {
        problems.push(`ขั้นตอน ${n.id} ไม่มีใน Release ${input.toRelease}: งานที่ค้างที่นี่จะย้ายไม่ได้จนกว่าจะระบุใน Node Map`);
      }
    }
    if (input.transform?.length) problems.push(...mappingProblems('transform', input.transform, { sources: null }));
    return problems;
  }

  async create(p: Principal, input: PlanInput): Promise<{ plan: PlanView; problems: string[] }> {
    await this.policy.enforce(p, 'workflow.edit', { type: 'workflow', id: input.workflow });
    if (!Number.isInteger(input.fromRelease) || !Number.isInteger(input.toRelease)) throw new ValidationError('fromRelease and toRelease must be release numbers');
    if (input.fromRelease === input.toRelease) throw new ValidationError('fromRelease and toRelease must differ');
    if (input.nodeMap && (typeof input.nodeMap !== 'object' || Object.values(input.nodeMap).some((v) => typeof v !== 'string'))) throw new ValidationError('nodeMap must map node ids to node ids');
    if (input.transform !== undefined && !Array.isArray(input.transform)) throw new ValidationError('transform must be a list of mapping rules');
    const problems = await this.check(input);
    // Only the transform's shape blocks saving; placement problems are shown and checked per instance.
    const shape = problems.filter((x) => x.startsWith('transform') || x.startsWith('Node Map'));
    if (shape.length) throw new ValidationError(shape.join('\n'));
    const id = await withTransaction(this.db, async (tx) => {
      const r = await tx.query<{ id: string }>(
        `INSERT INTO design.migration_plans (workflow_artifact_id, from_release_no, to_release_no, node_map, transform, note, created_by)
         SELECT a.id, $2, $3, $4, $5, $6, $7 FROM design.artifacts a WHERE a.kind = 'workflow' AND a.key = $1 RETURNING id`,
        [input.workflow, input.fromRelease, input.toRelease, JSON.stringify(input.nodeMap ?? {}), JSON.stringify(input.transform ?? []), input.note ?? null, p.userId]);
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, 'migration.plan', 'migration_plan', $3, 'info', $4)`,
        [p.userId, p.subject, r.rows[0]!.id, input]);
      return r.rows[0]!.id;
    });
    return { plan: await this.get(id), problems };
  }

  async get(id: string): Promise<PlanView> {
    const plans = await this.list(undefined, id);
    if (!plans[0]) throw new NotFoundError(`migration plan ${id} not found`);
    return plans[0];
  }

  async list(workflow?: string, id?: string): Promise<PlanView[]> {
    const { rows } = await this.db.query(
      `SELECT m.id, a.key AS workflow, m.from_release_no, m.to_release_no, m.node_map, m.transform, m.note, m.status,
              cu.username AS created_by, du.username AS decided_by,
              (SELECT count(*)::int FROM design.migration_runs r WHERE r.plan_id = m.id) AS migrated
         FROM design.migration_plans m JOIN design.artifacts a ON a.id = m.workflow_artifact_id
         JOIN iam.users cu ON cu.id = m.created_by LEFT JOIN iam.users du ON du.id = m.decided_by
        WHERE ($1::text IS NULL OR a.key = $1) AND ($2::uuid IS NULL OR m.id = $2) ORDER BY m.created_at DESC`,
      [workflow ?? null, id ?? null]);
    return rows.map((r) => ({
      id: r.id, workflow: r.workflow, fromRelease: r.from_release_no, toRelease: r.to_release_no, nodeMap: r.node_map, transform: r.transform,
      note: r.note, status: r.status, createdBy: r.created_by, decidedBy: r.decided_by, migrated: r.migrated,
    }));
  }

  async plans(p: Principal, workflow?: string): Promise<PlanView[]> {
    await this.policy.enforce(p, 'workflow.read', { type: 'migration_plan' });
    return this.list(workflow);
  }

  /** Dry run on every unfinished instance of the source release (the plan's simulation). */
  async simulate(p: Principal, id: string): Promise<{ plan: PlanView; problems: string[]; instances: Array<MigrationResult & { businessKey: string | null; status: string }> }> {
    await this.policy.enforce(p, 'workflow.read', { type: 'migration_plan', id });
    const plan = await this.get(id);
    const from = await this.release(plan.workflow, plan.fromRelease);
    const to = await this.release(plan.workflow, plan.toRelease);
    const { rows } = await this.db.query<{ id: string; business_key: string | null; status: string }>(
      `SELECT id, business_key, status FROM rt.instances WHERE definition_id = $1 AND status IN ('running', 'suspended') ORDER BY created_at`, [from.definitionId]);
    const instances = [];
    for (const r of rows) {
      const res = await this.backend.migrate(r.id, { toDefinitionId: to.definitionId, nodeMap: plan.nodeMap, transform: plan.transform }, p.subject, { dryRun: true });
      instances.push({ ...res, businessKey: r.business_key, status: r.status });
    }
    return { plan, problems: await this.check({ ...plan, note: plan.note ?? undefined }), instances };
  }

  async review(p: Principal, id: string, decision: 'approve' | 'reject', comment?: string): Promise<PlanView> {
    const plan = await this.get(id);
    const author = await this.db.query<{ created_by: string }>('SELECT created_by FROM design.migration_plans WHERE id = $1', [id]);
    await this.policy.enforce(p, 'workflow.publish', { type: 'migration_plan', id, authorUserId: author.rows[0]!.created_by });
    if (plan.status !== 'proposed') throw new ConflictError(`plan is already ${plan.status}`);
    await withTransaction(this.db, async (tx) => {
      const r = await tx.query(
        `UPDATE design.migration_plans SET status = $2, decided_by = $3, decided_at = now(), decision_comment = $4 WHERE id = $1 AND status = 'proposed'`,
        [id, decision === 'approve' ? 'approved' : 'rejected', p.userId, comment ?? null]);
      if (!r.rowCount) throw new ConflictError('plan was decided in the meantime');
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, 'migration_plan', $4, 'info', $5)`,
        [p.userId, p.subject, `migration.${decision}`, id, { comment, ...(author.rows[0]!.created_by === p.userId ? { selfApproved: true } : {}) }]);
    });
    return this.get(id);
  }

  /** Moves one instance under an approved plan. */
  async migrate(p: Principal, id: string, instanceId: string): Promise<MigrationResult> {
    await this.policy.enforce(p, 'workflow.edit', { type: 'migration_plan', id });
    const plan = await this.get(id);
    if (plan.status !== 'approved') throw new ConflictError('the plan must be approved before work is moved');
    const from = await this.release(plan.workflow, plan.fromRelease);
    const to = await this.release(plan.workflow, plan.toRelease);
    const inst = await this.db.query<{ definition_id: string }>('SELECT definition_id FROM rt.instances WHERE id = $1', [instanceId]);
    if (!inst.rowCount) throw new NotFoundError(`instance ${instanceId} not found`);
    if (inst.rows[0]!.definition_id !== from.definitionId) throw new ConflictError(`instance is not on release ${plan.fromRelease}`);
    const res = await this.backend.migrate(instanceId, { toDefinitionId: to.definitionId, nodeMap: plan.nodeMap, transform: plan.transform }, p.subject, { ref: { planId: id } });
    if (!res.migrated) throw new ValidationError(`cannot move this instance:\n- ${res.problems.join('\n- ')}`);
    // Work moved to another step goes back to that step's team queue.
    const moved = res.moves.filter((m) => m.from !== m.to).map((m) => m.to);
    if (moved.length) {
      const open = `SELECT id FROM rt.tasks WHERE instance_id = $1 AND status = 'open' AND node_id = ANY($2)`;
      await this.db.query(`DELETE FROM work.claims WHERE task_id IN (${open})`, [instanceId, moved]);
      await this.db.query(`DELETE FROM work.routing WHERE task_id IN (${open})`, [instanceId, moved]);
    }
    await this.db.query('INSERT INTO design.migration_runs (plan_id, instance_id, moves, actor_id) VALUES ($1, $2, $3, $4)', [id, instanceId, JSON.stringify(res.moves), p.userId]);
    await this.db.query(
      `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, 'migration.instance', 'instance', $3, 'info', $4)`,
      [p.userId, p.subject, instanceId, { planId: id, moves: res.moves, paths: res.writes.map((w) => w.path) }]);
    return res;
  }
}
