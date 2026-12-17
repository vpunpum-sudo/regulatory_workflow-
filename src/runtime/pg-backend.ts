import type { Db, Tx } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError, pgCode } from '../engine/errors.js';
import { onceForKey } from '../engine/idempotency.js';
import { MappingError, applyMapping, buildInput, getPath } from '../data/mapping.js';
import { run } from '../data/expression.js';
import type { ExecutionBackend, ExecutionWorker, HandlerRegistry, MigrationResult, MigrationSpec, ServiceHandler } from './backend.js';
import { BusinessCalendar, THAI_OFFICE_HOURS } from './calendar.js';
import { systemClock, type Clock } from './clock.js';
import { incoming, nextEdges, node as nodeOf, validateGraph } from './definition.js';
import type {
  CommandOptions,
  HistoryEvent,
  IncidentAction,
  IncidentView,
  InstanceView,
  TaskView,
  WorkflowGraph,
  WorkflowNode,
} from './types.js';

type Row = Record<string, any>;

const toIncident = (r: Row): IncidentView => ({
  id: r.id,
  instanceId: r.instance_id,
  nodeId: r.node_id,
  message: r.message,
  status: r.status,
  jobId: r.job_id === null ? null : String(r.job_id),
  attempts: r.attempts ?? null,
  createdAt: r.created_at,
  resolution: r.resolution,
  resolvedBy: r.resolved_by,
  reason: r.reason,
  resolvedAt: r.resolved_at,
});
const INCIDENT_SELECT = 'SELECT n.*, j.attempts FROM rt.incidents n LEFT JOIN rt.jobs j ON j.id = n.job_id';

const toTask = (r: Row): TaskView => ({
  id: r.id,
  instanceId: r.instance_id,
  nodeId: r.node_id,
  status: r.status,
  slaState: r.sla_state,
  output: r.output,
  completedBy: r.completed_by,
  assigneeTeam: r.assignee_team ?? null,
  dueAt: r.due_at ?? null,
});

/** Where a token is in the nesting of parallel splits. */
interface Lineage {
  forkPath: string[];
  branchPath: string[];
}
/** How many workflows may be called inside one another. */
const MAX_SUBFLOW_DEPTH = 8;
const ROOT: Lineage = { forkPath: [], branchPath: [] };
type Token = { id: string; nodeId?: string; status?: string } & Lineage;
const DEFAULT_MAX_VISITS = 20;

/** Instance row locked for the rest of the transaction, with its graph. */
interface LockedInstance {
  id: string;
  definitionId: string;
  status: string;
  data: Record<string, unknown>;
  graph: WorkflowGraph;
}

/**
 * PostgreSQL implementation of the execution backend (ADR-001, approach A).
 *
 * Rules every command follows:
 * - one transaction per command;
 * - the instance row is locked first (`FOR UPDATE`), so commands on one instance are serialized
 *   and a join can never fire twice;
 * - state changes, history events and new jobs are written in the same transaction (outbox);
 * - side effects on external systems never run inside a transaction: they are jobs that a worker
 *   runs later with an idempotency key.
 */
export class PgExecutionBackend implements ExecutionBackend {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock = systemClock,
    private readonly calendar: BusinessCalendar = new BusinessCalendar(THAI_OFFICE_HOURS),
  ) {}

  /** SLA deadline: wall clock, or working time with the holidays stored in rt.holidays. */
  /** When the task's SLA is due, and when to warn before it (FR-ENG-08). */
  private async slaTimes(tx: Tx, n: Extract<WorkflowNode, { type: 'task' }>, now: Date): Promise<{ due: Date; warn: Date | null } | null> {
    if (n.slaMs === undefined) return null;
    const warnMs = Math.min(n.slaWarnMs ?? Math.round(n.slaMs / 5), n.slaMs);
    if (n.slaCalendar !== 'business') {
      return { due: new Date(now.getTime() + n.slaMs), warn: warnMs > 0 ? new Date(now.getTime() + n.slaMs - warnMs) : null };
    }
    const { rows } = await tx.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day FROM rt.holidays WHERE day BETWEEN ($1::timestamptz)::date - 1 AND ($1::timestamptz)::date + 730`,
      [now],
    );
    const cal = this.calendar.withHolidays(rows.map((r) => r.day as string));
    return { due: cal.addWorkingTime(now, n.slaMs), warn: warnMs > 0 ? cal.addWorkingTime(now, n.slaMs - warnMs) : null };
  }

  async publish(key: string, graph: WorkflowGraph) {
    validateGraph(graph);
    return withTransaction(this.db, async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rt.definitions:${key}`]);
      const res = await tx.query(
        `INSERT INTO rt.definitions (key, version, graph, status, published_at)
         SELECT $1, COALESCE(MAX(version), 0) + 1, $2, 'published', now() FROM rt.definitions WHERE key = $1
         RETURNING id, version`,
        [key, JSON.stringify(graph)],
      );
      return { definitionId: res.rows[0]!.id as string, version: res.rows[0]!.version as number };
    });
  }

  async start(
    definitionId: string,
    input: Record<string, unknown>,
    actor: string,
    opts: CommandOptions & { businessKey?: string } = {},
  ): Promise<InstanceView> {
    return withTransaction(this.db, (tx) =>
      onceForKey(tx, opts.idempotencyKey, 'rt.start', { definitionId, input, actor, bk: opts.businessKey }, async () => {
        const instanceId = await this.startIn(tx, definitionId, input, actor, { businessKey: opts.businessKey });
        return this.view(tx, instanceId);
      }),
    );
  }

  /** Creates an instance and moves its first token off the start node, inside the caller's transaction. */
  private async startIn(
    tx: Tx,
    definitionId: string,
    input: Record<string, unknown>,
    actor: string,
    link: { businessKey?: string; parent?: { instanceId: string; tokenId: string } } = {},
  ): Promise<string> {
    const def = await tx.query('SELECT graph, status FROM rt.definitions WHERE id = $1', [definitionId]);
    if (!def.rowCount) throw new NotFoundError(`definition ${definitionId} not found`);
    let ins;
    try {
      ins = await tx.query(
        'INSERT INTO rt.instances (definition_id, business_key, data, parent_instance_id, parent_token_id) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [definitionId, link.businessKey ?? null, JSON.stringify({ input }), link.parent?.instanceId ?? null, link.parent?.tokenId ?? null],
      );
    } catch (err) {
      if (pgCode(err) === 'WF002') throw new ConflictError((err as Error).message);
      throw err;
    }
    const instanceId: string = ins.rows[0]!.id;
    const inst = await this.lock(tx, instanceId);
    await this.event(tx, instanceId, 'instance.started', null, actor, { definitionId, ...(link.parent ? { parent: link.parent.instanceId } : {}) });
    await this.project(tx, inst);
    const start = inst.graph.nodes.find((n) => n.type === 'start')!;
    const token = await this.newToken(tx, instanceId, start.id);
    await this.leave(tx, inst, token, start, actor);
    return instanceId;
  }

  async completeTask(taskId: string, actor: string, output: Record<string, unknown>, opts: CommandOptions = {}) {
    return withTransaction(this.db, (tx) =>
      onceForKey(tx, opts.idempotencyKey, 'rt.completeTask', { taskId, actor, output }, async () => {
        const t = await tx.query('SELECT instance_id FROM rt.tasks WHERE id = $1', [taskId]);
        if (!t.rowCount) throw new NotFoundError(`task ${taskId} not found`);
        const inst = await this.lock(tx, t.rows[0]!.instance_id);
        if (inst.status !== 'running') throw new ConflictError(`instance ${inst.id} is ${inst.status}`);
        const res = await tx.query(
          `UPDATE rt.tasks SET status = 'completed', output = $3, completed_by = $2, completed_at = now(),
                  row_version = row_version + 1
            WHERE id = $1 AND status = 'open' RETURNING *`,
          [taskId, actor, JSON.stringify(output)],
        );
        if (!res.rowCount) {
          const cur = await tx.query('SELECT status FROM rt.tasks WHERE id = $1', [taskId]);
          throw new ConflictError(`task ${taskId} is ${cur.rows[0]!.status}, expected open`);
        }
        const task = res.rows[0]!;
        await tx.query(`UPDATE rt.jobs SET status = 'cancelled' WHERE task_id = $1 AND status = 'pending'`, [taskId]);
        await this.event(tx, inst.id, 'task.completed', task.node_id, actor, { taskId });
        await this.setData(tx, inst, task.node_id, output, actor);
        await this.leave(tx, inst, await this.token(tx, task.token_id), nodeOf(inst.graph, task.node_id), actor);
        return toTask(task);
      }),
    );
  }

  async deliverEvent(event: string, key: string, payload: Record<string, unknown>, actor: string, opts: CommandOptions = {}): Promise<string[]> {
    return withTransaction(this.db, (tx) =>
      onceForKey(tx, opts.idempotencyKey, 'rt.deliverEvent', { event, key, payload }, async () => {
        const waits = await tx.query<{ token_id: string; instance_id: string; node_id: string }>(
          `SELECT w.token_id, w.instance_id, w.node_id FROM rt.event_waits w JOIN rt.tokens t ON t.id = w.token_id
            WHERE w.event = $1 AND w.correlation_key = $2 AND t.status = 'waiting' ORDER BY w.instance_id, w.created_at`,
          [event, key],
        );
        const delivered: string[] = [];
        for (const w of waits.rows) {
          const inst = await this.lock(tx, w.instance_id);
          if (inst.status !== 'running') continue; // suspended instances keep waiting
          const gone = await tx.query('DELETE FROM rt.event_waits WHERE token_id = $1 RETURNING 1', [w.token_id]);
          if (!gone.rowCount) continue;
          await this.event(tx, inst.id, 'event.received', w.node_id, actor, { event, key });
          await this.setData(tx, inst, w.node_id, payload, actor);
          await this.leave(tx, inst, await this.token(tx, w.token_id), nodeOf(inst.graph, w.node_id), actor);
          delivered.push(inst.id);
        }
        return delivered;
      }),
    );
  }

  async migrate(instanceId: string, plan: MigrationSpec, actor: string, opts: { dryRun?: boolean; ref?: Record<string, unknown> } = {}): Promise<MigrationResult> {
    return withTransaction(this.db, async (tx) => {
      const inst = await this.lock(tx, instanceId);
      const result: MigrationResult = { instanceId, fromDefinitionId: inst.definitionId, toDefinitionId: plan.toDefinitionId, moves: [], writes: [], problems: [], migrated: false };
      const problems = result.problems;
      const target = await tx.query<{ key: string; status: string; graph: WorkflowGraph }>('SELECT key, status, graph FROM rt.definitions WHERE id = $1', [plan.toDefinitionId]);
      const from = await tx.query<{ key: string }>('SELECT key FROM rt.definitions WHERE id = $1', [inst.definitionId]);
      const to = target.rows[0];
      if (!to || to.status !== 'published') problems.push('ไม่พบเวอร์ชันปลายทางที่เผยแพร่แล้ว');
      else if (to.key !== from.rows[0]!.key) problems.push('เวอร์ชันปลายทางเป็นของ Workflow อื่น');
      if (plan.toDefinitionId === inst.definitionId) problems.push('งานนี้อยู่บนเวอร์ชันปลายทางแล้ว');
      if (inst.status !== 'running' && inst.status !== 'suspended') problems.push(`งานนี้${inst.status === 'completed' ? 'เสร็จแล้ว' : `อยู่ในสถานะ ${inst.status}`}`);
      if (problems.length || !to) return result;

      const tokens = await tx.query<{ id: string; node_id: string; status: string; fork_path: string[] }>(
        `SELECT id, node_id, status, fork_path FROM rt.tokens WHERE instance_id = $1 AND status IN ('active', 'waiting') ORDER BY created_at`, [instanceId]);
      const jobs = await tx.query<{ node_id: string; kind: string }>(
        `SELECT node_id, kind FROM rt.jobs WHERE instance_id = $1 AND status IN ('pending', 'running') AND kind <> 'sla'`, [instanceId]);
      for (const j of jobs.rows) problems.push(`ขั้นตอน ${j.node_id} กำลังทำงานอัตโนมัติ (${j.kind}) รอให้เสร็จก่อน`);
      for (const t of tokens.rows) {
        const old = inst.graph.nodes.find((n) => n.id === t.node_id);
        const toId = plan.nodeMap?.[t.node_id] ?? t.node_id;
        const next = to.graph.nodes.find((n) => n.id === toId);
        if (t.fork_path.length) { problems.push(`ขั้นตอน ${t.node_id} อยู่ในสาขาขนาน ยังย้ายทีละรายการไม่ได้`); continue; }
        if (!old || (old.type !== 'task' && old.type !== 'wait')) { problems.push(`ขั้นตอน ${t.node_id} ไม่ใช่งานของคนหรือการรอเหตุการณ์`); continue; }
        if (!next) { problems.push(`ขั้นตอน ${t.node_id} ไม่มีในเวอร์ชันใหม่ ต้องระบุใน Node Map ว่าย้ายไปที่ใด`); continue; }
        if (next.type !== old.type) { problems.push(`ขั้นตอน ${t.node_id} (${old.type}) ย้ายไป ${toId} (${next.type}) ไม่ได้ ชนิดต่างกัน`); continue; }
        if (old.type === 'wait' && next.type === 'wait' && old.event !== next.event) { problems.push(`ขั้นตอน ${t.node_id} รอเหตุการณ์ ${old.event} แต่ ${toId} รอ ${next.event}`); continue; }
        result.moves.push({ from: t.node_id, to: toId, kind: old.type });
      }
      if (!tokens.rowCount) problems.push('งานนี้ไม่มีขั้นตอนที่ค้างอยู่');
      let data = inst.data;
      if (plan.transform?.length) {
        try {
          const r = applyMapping(plan.transform as never, inst.data);
          data = r.data;
          result.writes = r.writes.map((w) => ({ path: w.path, old: w.old, value: w.value }));
        } catch (err) {
          if (!(err instanceof MappingError)) throw err;
          problems.push(`แปลงข้อมูลไม่ได้: ${err.message}`);
        }
      }
      if (problems.length || opts.dryRun) return result;

      for (const t of tokens.rows) {
        const toId = plan.nodeMap?.[t.node_id] ?? t.node_id;
        if (toId === t.node_id) continue;
        await tx.query('UPDATE rt.tokens SET node_id = $2 WHERE id = $1', [t.id, toId]);
        const next = to.graph.nodes.find((n) => n.id === toId);
        const team = next?.type === 'task' ? next.assignee : null;
        await tx.query(`UPDATE rt.tasks SET node_id = $2, assignee_team = coalesce($3, assignee_team) WHERE token_id = $1 AND status = 'open'`, [t.id, toId, team]);
        await tx.query(`UPDATE rt.jobs SET node_id = $2 WHERE token_id = $1 AND status = 'pending'`, [t.id, toId]);
        await tx.query('UPDATE rt.event_waits SET node_id = $2 WHERE token_id = $1', [t.id, toId]);
      }
      for (const w of result.writes) {
        await tx.query(
          `INSERT INTO rt.instance_data_history (instance_id, path, old_value, new_value, node_id, actor) VALUES ($1, $2, $3, $4, 'migration', $5)`,
          [instanceId, w.path, JSON.stringify(w.old), JSON.stringify(w.value), actor]);
      }
      await tx.query('UPDATE rt.instances SET definition_id = $2, data = $3, row_version = row_version + 1 WHERE id = $1',
        [instanceId, plan.toDefinitionId, JSON.stringify(data)]);
      await this.event(tx, instanceId, 'instance.migrated', null, actor, {
        fromDefinitionId: inst.definitionId, toDefinitionId: plan.toDefinitionId, moves: result.moves, paths: result.writes.map((w) => w.path), ...(opts.ref ?? {}),
      });
      await this.project(tx, { ...inst, definitionId: plan.toDefinitionId, data, graph: to.graph });
      result.migrated = true;
      return result;
    });
  }

  async cancel(instanceId: string, actor: string, reason: string) {
    return withTransaction(this.db, async (tx) => {
      const inst = await this.lock(tx, instanceId);
      if (inst.status !== 'running' && inst.status !== 'suspended') {
        throw new ConflictError(`instance ${instanceId} is ${inst.status}`);
      }
      await this.finish(tx, instanceId, 'cancelled', null);
      await this.closeIncidents(tx, instanceId, actor, reason);
      await this.event(tx, instanceId, 'instance.cancelled', null, actor, { reason });
      return this.view(tx, instanceId);
    });
  }

  async suspend(instanceId: string, actor: string, reason: string) {
    return this.transition(instanceId, 'running', 'suspended', 'instance.suspended', actor, { reason });
  }

  async resume(instanceId: string, actor: string, reason?: string) {
    return this.transition(instanceId, 'suspended', 'running', 'instance.resumed', actor, reason ? { reason } : {});
  }

  async getInstance(instanceId: string) {
    const client = await this.db.connect();
    try {
      return await this.view(client, instanceId);
    } finally {
      client.release();
    }
  }

  async getTask(taskId: string) {
    const res = await this.db.query(
      `SELECT t.*, d.graph FROM rt.tasks t JOIN rt.instances i ON i.id = t.instance_id JOIN rt.definitions d ON d.id = i.definition_id WHERE t.id = $1`,
      [taskId],
    );
    if (!res.rowCount) throw new NotFoundError(`task ${taskId} not found`);
    const { graph, ...row } = res.rows[0]!;
    const n = (graph as WorkflowGraph).nodes.find((x) => x.id === row.node_id);
    return { ...toTask(row), ...(n?.type === 'task' && n.kind ? { kind: n.kind } : {}) };
  }

  async listTasks(instanceId: string) {
    const res = await this.db.query('SELECT * FROM rt.tasks WHERE instance_id = $1 ORDER BY created_at, id', [instanceId]);
    return res.rows.map(toTask);
  }

  async history(instanceId: string): Promise<HistoryEvent[]> {
    const res = await this.db.query('SELECT * FROM rt.events WHERE instance_id = $1 ORDER BY id', [instanceId]);
    return res.rows.map((r) => ({ id: String(r.id), type: r.type, nodeId: r.node_id, actor: r.actor, data: r.data, at: r.created_at }));
  }

  async listIncidents(instanceId: string): Promise<IncidentView[]> {
    const res = await this.db.query(`${INCIDENT_SELECT} WHERE n.instance_id = $1 ORDER BY n.created_at`, [instanceId]);
    return res.rows.map(toIncident);
  }

  async getIncident(incidentId: string): Promise<IncidentView> {
    const res = await this.db.query(`${INCIDENT_SELECT} WHERE n.id = $1`, [incidentId]);
    if (!res.rowCount) throw new NotFoundError(`incident ${incidentId} not found`);
    return toIncident(res.rows[0]!);
  }

  async resolveIncident(incidentId: string, action: IncidentAction, actor: string, reason: string, output: Record<string, unknown> = {}) {
    if (!reason.trim()) throw new ValidationError('a reason is required');
    if (!['retry', 'skip', 'cancel'].includes(action)) throw new ValidationError(`unknown incident action "${action}"`);
    await withTransaction(this.db, async (tx) => {
      const found = await tx.query('SELECT instance_id FROM rt.incidents WHERE id = $1', [incidentId]);
      if (!found.rowCount) throw new NotFoundError(`incident ${incidentId} not found`);
      const inst = await this.lock(tx, found.rows[0]!.instance_id);
      const inc = (await tx.query('SELECT * FROM rt.incidents WHERE id = $1 FOR UPDATE', [incidentId])).rows[0]!;
      if (inc.status !== 'open') throw new ConflictError(`incident ${incidentId} is already ${inc.status}`);
      const job = inc.job_id === null ? null : (await tx.query('SELECT * FROM rt.jobs WHERE id = $1', [inc.job_id])).rows[0]!;
      if (action === 'cancel') {
        if (inst.status !== 'running' && inst.status !== 'suspended') throw new ConflictError(`instance ${inst.id} is ${inst.status}`);
        await this.finish(tx, inst.id, 'cancelled', null);
        await this.closeIncidents(tx, inst.id, actor, reason);
        await this.event(tx, inst.id, 'instance.cancelled', null, actor, { reason, incidentId });
      } else if (job) {
        if (inst.status !== 'running') throw new ConflictError(`instance ${inst.id} is ${inst.status}; resume it first`);
        if (job.status !== 'dead') throw new ConflictError(`the failed step is ${job.status}`);
        if (action === 'retry') {
          await tx.query(
            `UPDATE rt.jobs SET status = 'pending', attempts = 0, run_at = $2, locked_by = NULL, locked_until = NULL WHERE id = $1`,
            [job.id, this.clock.now()],
          );
          await this.event(tx, inst.id, 'incident.retried', inc.node_id, actor, { incidentId, reason });
        } else {
          const n = nodeOf(inst.graph, inc.node_id);
          await tx.query(`UPDATE rt.jobs SET status = 'cancelled' WHERE id = $1`, [job.id]);
          await this.event(tx, inst.id, 'incident.skipped', n.id, actor, { incidentId, reason, paths: Object.keys(output) });
          try {
            await this.setData(tx, inst, n.id, output, actor);
          } catch (err) {
            if (err instanceof MappingError) throw new ValidationError(`manual values do not fit the step's mapping: ${err.message}`);
            throw err;
          }
          await this.leave(tx, inst, await this.token(tx, job.token_id), n, actor);
        }
      } else {
        // Loop guard: the instance was suspended before entering the node. Retry means a person
        // judged the loop legitimate: the visit count starts again and the node is entered.
        if (action === 'skip') throw new ConflictError('a loop-guard incident cannot be skipped; retry or cancel');
        if (inst.status !== 'suspended' || !inc.context) throw new ConflictError(`instance ${inst.id} is ${inst.status}`);
        const n = nodeOf(inst.graph, inc.node_id);
        await tx.query(`UPDATE rt.instances SET status = 'running', row_version = row_version + 1 WHERE id = $1`, [inst.id]);
        inst.status = 'running';
        await tx.query('UPDATE rt.node_visits SET visits = 1 WHERE instance_id = $1 AND node_id = $2', [inst.id, n.id]);
        await this.event(tx, inst.id, 'incident.retried', n.id, actor, { incidentId, reason });
        await this.enter(tx, inst, await this.newToken(tx, inst.id, n.id, inc.context as Lineage), n, actor);
      }
      if (action !== 'cancel') {
        await tx.query(
          `UPDATE rt.incidents SET status = 'resolved', resolution = $2, resolved_by = $3, reason = $4, resolved_at = $5 WHERE id = $1`,
          [incidentId, action, actor, reason, this.clock.now()],
        );
      }
    });
    return this.getIncident(incidentId);
  }

  /** A cancelled instance leaves no incident open. */
  private async closeIncidents(tx: Tx, instanceId: string, actor: string, reason: string) {
    await tx.query(
      `UPDATE rt.incidents SET status = 'resolved', resolution = 'cancel', resolved_by = $2, reason = $3, resolved_at = $4
        WHERE instance_id = $1 AND status = 'open'`,
      [instanceId, actor, reason, this.clock.now()],
    );
  }

  // ---------------------------------------------------------------- execution internals

  /** Lock the instance row; every command takes this lock before touching tokens or tasks. */
  async lock(tx: Tx, instanceId: string): Promise<LockedInstance> {
    const res = await tx.query(
      `SELECT i.id, i.definition_id, i.status, i.data, d.graph FROM rt.instances i
         JOIN rt.definitions d ON d.id = i.definition_id
        WHERE i.id = $1 FOR UPDATE OF i`,
      [instanceId],
    );
    if (!res.rowCount) throw new NotFoundError(`instance ${instanceId} not found`);
    const r = res.rows[0]!;
    return { id: r.id, definitionId: r.definition_id, status: r.status, data: r.data, graph: r.graph };
  }

  async token(tx: Tx, tokenId: string): Promise<Token> {
    const res = await tx.query('SELECT id, node_id, status, fork_path, branch_path FROM rt.tokens WHERE id = $1', [tokenId]);
    if (!res.rowCount) throw new NotFoundError(`token ${tokenId} not found`);
    const r = res.rows[0]!;
    return { id: r.id, nodeId: r.node_id, status: r.status, forkPath: r.fork_path, branchPath: r.branch_path };
  }

  /**
   * Store a step's output under its node id, then apply the step's mapping (Phase 4): mapped
   * values are written with history and lineage, and projected paths are refreshed. A mapping
   * that fails throws MappingError and the whole command rolls back.
   */
  async setData(tx: Tx, inst: LockedInstance, nodeId: string, output: Record<string, unknown>, actor = 'system') {
    inst.data = { ...inst.data, [nodeId]: output };
    const n = inst.graph.nodes.find((x) => x.id === nodeId);
    const rules = n && (n.type === 'task' || n.type === 'service' || n.type === 'wait' || n.type === 'subflow') ? n.mapping : undefined;
    if (rules?.length) {
      const { data, writes } = applyMapping(rules, inst.data);
      inst.data = data;
      for (const w of writes) {
        await tx.query(
          `INSERT INTO rt.instance_data_history (instance_id, path, old_value, new_value, node_id, actor) VALUES ($1, $2, $3, $4, $5, $6)`,
          [inst.id, w.path, JSON.stringify(w.old), JSON.stringify(w.value), nodeId, actor],
        );
        await tx.query(
          `INSERT INTO rt.data_lineage (instance_id, path, node_id, definition_id, sources, expression) VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (instance_id, path) DO UPDATE SET node_id = $3, definition_id = $4, sources = $5, expression = $6, updated_at = now()`,
          [inst.id, w.path, nodeId, inst.definitionId, w.sources, JSON.stringify(w.expr)],
        );
      }
      if (writes.length) await this.event(tx, inst.id, 'data.mapped', nodeId, actor, { paths: writes.map((w) => w.path) });
    }
    await tx.query('UPDATE rt.instances SET data = $2, row_version = row_version + 1 WHERE id = $1', [
      inst.id,
      JSON.stringify(inst.data),
    ]);
    await this.project(tx, inst);
  }

  /** Refresh the typed search columns of the graph's projected paths. */
  async project(tx: Tx, inst: LockedInstance) {
    for (const path of inst.graph.projection ?? []) {
      const v = getPath(inst.data, path);
      if (v === undefined || v === null) {
        await tx.query('DELETE FROM rt.instance_fields WHERE instance_id = $1 AND path = $2', [inst.id, path]);
        continue;
      }
      const text = typeof v === 'object' ? JSON.stringify(v) : String(v);
      const num = typeof v === 'number' && Number.isFinite(v) ? v : null;
      const date = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
      await tx.query(
        `INSERT INTO rt.instance_fields (instance_id, path, value_text, value_num, value_date) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (instance_id, path) DO UPDATE SET value_text = $3, value_num = $4, value_date = $5`,
        [inst.id, path, text, num, date],
      );
    }
  }

  /** Consume `token` at `from` and move execution along the outgoing edges. */
  async leave(tx: Tx, inst: LockedInstance, token: Token, from: WorkflowNode, actor: string): Promise<void> {
    await tx.query(`UPDATE rt.tokens SET status = 'consumed', ended_at = now() WHERE id = $1`, [token.id]);
    let edges = nextEdges(inst.graph, from, inst.data);
    const same: Lineage = { forkPath: token.forkPath, branchPath: token.branchPath };
    let lineage = (_e: { id: string }): Lineage => same;

    if (from.type === 'parallel') {
      const innermost = token.forkPath.at(-1);
      const reentry = innermost
        ? (await tx.query('SELECT split_node FROM rt.forks WHERE id = $1', [innermost])).rows[0]?.split_node === from.id
        : false;
      if (reentry) {
        // A branch returned with keep_siblings comes back through its split: re-run only that branch.
        const branch = token.branchPath.at(-1);
        edges = edges.filter((e) => e.id === branch);
        await this.event(tx, inst.id, 'parallel.branch_rerun', from.id, actor, { edge: branch });
      } else {
        const fork = (await tx.query('INSERT INTO rt.forks (instance_id, split_node) VALUES ($1, $2) RETURNING id', [inst.id, from.id])).rows[0]!.id as string;
        lineage = (e) => ({ forkPath: [...token.forkPath, fork], branchPath: [...token.branchPath, e.id] });
      }
    }

    for (const edge of edges) {
      if (inst.status !== 'running') return; // an end node reached on an earlier edge terminated the instance
      let next = lineage(edge);
      if (edge.return && token.forkPath.length && (edge.onReturn ?? 'cancel_siblings') === 'cancel_siblings') {
        next = await this.leaveFork(tx, inst, token, from, actor);
      } else if (edge.return && token.forkPath.length) {
        await this.event(tx, inst.id, 'return.siblings_kept', from.id, actor, { fork: token.forkPath.at(-1) });
      }
      await this.event(tx, inst.id, 'edge.taken', from.id, actor, { edge: edge.id, to: edge.to });
      const node = nodeOf(inst.graph, edge.to);
      if (!(await this.visit(tx, inst, node, actor, next))) return;
      await this.enter(tx, inst, await this.newToken(tx, inst.id, node.id, next), node, actor);
    }
  }

  /** Return with cancel_siblings: cancel every other token of the innermost fork, then step out of it. */
  private async leaveFork(tx: Tx, inst: LockedInstance, token: Token, from: WorkflowNode, actor: string): Promise<Lineage> {
    const fork = token.forkPath.at(-1)!;
    const cancelled = await tx.query(
      `UPDATE rt.tokens SET status = 'cancelled', ended_at = now()
        WHERE instance_id = $1 AND status IN ('active', 'waiting') AND $2 = ANY(fork_path) RETURNING id`,
      [inst.id, fork],
    );
    const ids = cancelled.rows.map((r) => r.id);
    if (ids.length) {
      await tx.query(`UPDATE rt.tasks SET status = 'cancelled', row_version = row_version + 1 WHERE token_id = ANY($1) AND status = 'open'`, [ids]);
      await tx.query(`UPDATE rt.jobs SET status = 'cancelled' WHERE token_id = ANY($1) AND status = 'pending'`, [ids]);
    }
    await this.event(tx, inst.id, 'return.siblings_cancelled', from.id, actor, { fork, tokens: ids.length });
    return { forkPath: token.forkPath.slice(0, -1), branchPath: token.branchPath.slice(0, -1) };
  }

  /** Loop guard. Returns false (and suspends the instance with an incident) when a node is entered too often. */
  private async visit(tx: Tx, inst: LockedInstance, n: WorkflowNode, actor: string, lineage: Lineage): Promise<boolean> {
    const { rows } = await tx.query(
      `INSERT INTO rt.node_visits (instance_id, node_id, visits) VALUES ($1, $2, 1)
       ON CONFLICT (instance_id, node_id) DO UPDATE SET visits = rt.node_visits.visits + 1 RETURNING visits`,
      [inst.id, n.id],
    );
    const max = (n.type === 'task' ? n.maxVisits : undefined) ?? DEFAULT_MAX_VISITS;
    if (rows[0]!.visits <= max) return true;
    const message = `loop guard: node "${n.id}" entered more than ${max} times`;
    // Where the token would have gone, so that a person can let it through (resolveIncident retry).
    await tx.query('INSERT INTO rt.incidents (instance_id, node_id, message, context) VALUES ($1, $2, $3, $4)', [inst.id, n.id, message, lineage]);
    await tx.query(`UPDATE rt.instances SET status = 'suspended', row_version = row_version + 1 WHERE id = $1`, [inst.id]);
    inst.status = 'suspended';
    await this.event(tx, inst.id, 'loop.guard_tripped', n.id, actor, { max });
    return false;
  }

  private async enter(tx: Tx, inst: LockedInstance, token: Token, n: WorkflowNode, actor: string) {
    const now = this.clock.now();
    switch (n.type) {
      case 'task': {
        const sla = await this.slaTimes(tx, n, now);
        const dueAt = sla?.due ?? null;
        const res = await tx.query(
          'INSERT INTO rt.tasks (instance_id, token_id, node_id, due_at, assignee_team) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [inst.id, token.id, n.id, dueAt, n.assignee ?? null],
        );
        const taskId = res.rows[0]!.id;
        await this.event(tx, inst.id, 'task.created', n.id, actor, { taskId, assignee: n.assignee ?? null });
        if (sla) {
          if (sla.warn) await this.job(tx, inst.id, token.id, taskId, n.id, 'sla_warn', sla.warn, 1);
          await this.job(tx, inst.id, token.id, taskId, n.id, 'sla', sla.due, 1);
        }
        return;
      }
      case 'service':
        await this.job(tx, inst.id, token.id, null, n.id, 'service', now, n.maxAttempts ?? 3);
        await this.event(tx, inst.id, 'service.scheduled', n.id, actor, {});
        return;
      case 'timer': {
        const at = new Date(now.getTime() + n.durationMs);
        await tx.query(`UPDATE rt.tokens SET status = 'waiting' WHERE id = $1`, [token.id]);
        await this.job(tx, inst.id, token.id, null, n.id, 'timer', at, 1);
        await this.event(tx, inst.id, 'timer.scheduled', n.id, actor, { dueAt: at.toISOString() });
        return;
      }
      case 'wait': {
        const key = run(n.correlate, inst.data);
        if (key === null || typeof key === 'object') throw new ValidationError(`wait "${n.id}": correlation key is missing`);
        await tx.query(`UPDATE rt.tokens SET status = 'waiting' WHERE id = $1`, [token.id]);
        await tx.query('INSERT INTO rt.event_waits (token_id, instance_id, node_id, event, correlation_key) VALUES ($1, $2, $3, $4, $5)',
          [token.id, inst.id, n.id, n.event, String(key)]);
        await this.event(tx, inst.id, 'event.waiting', n.id, actor, { event: n.event, key: String(key) });
        return;
      }
      case 'notify':
        // The notifier turns this event into e-mails outside the transaction; the flow does not wait.
        await this.event(tx, inst.id, 'notification.sent', n.id, actor, { team: n.team, ...(n.subject ? { subject: n.subject } : {}), ...(n.message ? { message: n.message } : {}) });
        return this.leave(tx, inst, token, n, actor);
      case 'subflow':
        return this.enterSubflow(tx, inst, token, n, actor);
      case 'exclusive':
      case 'parallel':
        return this.leave(tx, inst, token, n, actor);
      case 'join':
        return this.arriveAtJoin(tx, inst, token, n, actor);
      case 'end':
        await tx.query(`UPDATE rt.tokens SET status = 'consumed', ended_at = now() WHERE id = $1`, [token.id]);
        await this.finish(tx, inst.id, 'completed', n.outcome ?? n.id);
        inst.status = 'completed';
        await this.event(tx, inst.id, 'instance.completed', n.id, actor, { outcome: n.outcome ?? n.id });
        return;
      case 'start':
        throw new ValidationError(`cannot enter start node "${n.id}"`);
    }
  }

  /** Starts the called workflow and parks the token until it ends. A call that cannot start suspends the instance with an incident. */
  private async enterSubflow(tx: Tx, inst: LockedInstance, token: Token, n: Extract<WorkflowNode, { type: 'subflow' }>, actor: string) {
    const fail = async (message: string) => {
      await tx.query(`UPDATE rt.tokens SET status = 'cancelled', ended_at = now() WHERE id = $1`, [token.id]);
      await this.subflowIncident(tx, inst, n, message, { forkPath: token.forkPath, branchPath: token.branchPath }, actor);
    };
    const def = await tx.query(
      `SELECT id, version FROM rt.definitions WHERE key = $1 AND status = 'published' AND ($2::int IS NULL OR version = $2)
        ORDER BY version DESC LIMIT 1`,
      [n.workflow, n.version ?? null],
    );
    const depth = await tx.query(
      `WITH RECURSIVE up AS (SELECT parent_instance_id AS id FROM rt.instances WHERE id = $1
         UNION ALL SELECT i.parent_instance_id FROM rt.instances i JOIN up ON i.id = up.id WHERE up.id IS NOT NULL)
       SELECT count(id)::int AS n FROM up`,
      [inst.id],
    );
    if (depth.rows[0]!.n >= MAX_SUBFLOW_DEPTH) return fail(`sub-workflow "${n.id}": workflows are called inside each other more than ${MAX_SUBFLOW_DEPTH} levels deep (a workflow that calls itself?)`);
    if (!def.rowCount) return fail(`sub-workflow "${n.id}": no published workflow "${n.workflow}"${n.version ? ` version ${n.version}` : ''}`);
    let input: Record<string, unknown> = {};
    if (n.input) {
      try {
        input = buildInput(n.input, inst.data);
      } catch (err) {
        return fail(`sub-workflow "${n.id}": ${(err as Error).message}`);
      }
    }
    await tx.query(`UPDATE rt.tokens SET status = 'waiting' WHERE id = $1`, [token.id]);
    await this.event(tx, inst.id, 'subflow.started', n.id, actor, { workflow: n.workflow, version: def.rows[0]!.version });
    await this.startIn(tx, def.rows[0]!.id, input, actor, { parent: { instanceId: inst.id, tokenId: token.id } });
    // A call that ended inside startIn already moved this instance on; carry the caller's copy forward.
    const now = await this.lock(tx, inst.id);
    inst.data = now.data;
    inst.status = now.status;
  }

  private async subflowIncident(tx: Tx, inst: LockedInstance, n: WorkflowNode, message: string, lineage: Lineage, actor: string) {
    // Where the token would have gone, so that a person can start the call again (resolveIncident retry).
    await tx.query('INSERT INTO rt.incidents (instance_id, node_id, message, context) VALUES ($1, $2, $3, $4)', [inst.id, n.id, message, lineage]);
    await tx.query(`UPDATE rt.instances SET status = 'suspended', row_version = row_version + 1 WHERE id = $1`, [inst.id]);
    inst.status = 'suspended';
    await this.event(tx, inst.id, 'subflow.failed', n.id, actor, { message });
  }

  /** A called instance has ended: let the parent step carry on (or raise an incident when the call did not complete). */
  private async childEnded(tx: Tx, childId: string, status: 'completed' | 'cancelled' | 'failed', outcome: string | null) {
    const link = await tx.query('SELECT parent_instance_id, parent_token_id, data FROM rt.instances WHERE id = $1', [childId]);
    const { parent_instance_id: parentId, parent_token_id: tokenId, data } = link.rows[0] ?? {};
    if (!parentId) return;
    const parent = await this.lock(tx, parentId);
    if (parent.status !== 'running') return; // like a waiting event: a suspended or ended parent does not move
    const token = await this.token(tx, tokenId);
    if (token.status !== 'waiting') return;
    const n = nodeOf(parent.graph, token.nodeId!);
    if (n.type !== 'subflow') return;
    if (status === 'completed') {
      await this.event(tx, parent.id, 'subflow.completed', n.id, 'system', { instanceId: childId, outcome });
      await this.setData(tx, parent, n.id, { outcome, instanceId: childId, data }, 'system');
      await this.leave(tx, parent, token, n, 'system');
    } else {
      await tx.query(`UPDATE rt.tokens SET status = 'cancelled', ended_at = now() WHERE id = $1`, [token.id]);
      await this.subflowIncident(tx, parent, n, `sub-workflow "${n.id}" ended as ${status}`, { forkPath: token.forkPath, branchPath: token.branchPath }, 'system');
    }
  }

  private async arriveAtJoin(tx: Tx, inst: LockedInstance, token: Token, n: WorkflowNode & { type: 'join' }, actor: string) {
    // Tokens of one split execution meet at the join; a loop that re-runs the split is a new fork.
    const forkKey = token.forkPath.at(-1) ?? '';
    const fired = await tx.query('SELECT 1 FROM rt.join_fired WHERE instance_id = $1 AND node_id = $2 AND fork_key = $3', [inst.id, n.id, forkKey]);
    if (fired.rowCount) {
      await tx.query(`UPDATE rt.tokens SET status = 'consumed', ended_at = now() WHERE id = $1`, [token.id]);
      await this.event(tx, inst.id, 'join.late_token', n.id, actor, {});
      return;
    }
    await tx.query(`UPDATE rt.tokens SET status = 'waiting' WHERE id = $1`, [token.id]);
    const required = n.policy === 'all' ? incoming(inst.graph, n.id).length : n.n!;
    const waiting = await tx.query(
      `SELECT id FROM rt.tokens WHERE instance_id = $1 AND node_id = $2 AND status = 'waiting'
          AND coalesce(fork_path[array_length(fork_path, 1)]::text, '') = $3 ORDER BY created_at, id`,
      [inst.id, n.id, forkKey],
    );
    await this.event(tx, inst.id, 'join.arrived', n.id, actor, { arrived: waiting.rowCount, required });
    if ((waiting.rowCount ?? 0) < required) return;
    await tx.query('INSERT INTO rt.join_fired (instance_id, node_id, fork_key) VALUES ($1, $2, $3)', [inst.id, n.id, forkKey]);
    await tx.query(`UPDATE rt.tokens SET status = 'consumed', ended_at = now() WHERE id = ANY($1)`, [waiting.rows.map((r) => r.id)]);
    await this.event(tx, inst.id, 'join.fired', n.id, actor, { tokens: waiting.rowCount });
    await this.leave(tx, inst, { id: token.id, forkPath: token.forkPath.slice(0, -1), branchPath: token.branchPath.slice(0, -1) }, n, actor);
  }

  private async finish(tx: Tx, instanceId: string, status: 'completed' | 'cancelled' | 'failed', outcome: string | null, cascade = false) {
    await tx.query(`UPDATE rt.instances SET status = $2, outcome = $3, ended_at = now(), row_version = row_version + 1 WHERE id = $1`, [
      instanceId,
      status,
      outcome,
    ]);
    // Terminate everything still in flight.
    await tx.query(`UPDATE rt.tokens SET status = 'cancelled', ended_at = now() WHERE instance_id = $1 AND status IN ('active', 'waiting')`, [instanceId]);
    await tx.query(`UPDATE rt.tasks SET status = 'cancelled', row_version = row_version + 1 WHERE instance_id = $1 AND status = 'open'`, [instanceId]);
    await tx.query(`UPDATE rt.jobs SET status = 'cancelled' WHERE instance_id = $1 AND status IN ('pending', 'running')`, [instanceId]);
    // Called workflows end with the step that called them.
    const children = await tx.query(`SELECT id FROM rt.instances WHERE parent_instance_id = $1 AND status IN ('running', 'suspended') ORDER BY id`, [instanceId]);
    for (const c of children.rows) {
      await this.finish(tx, c.id, 'cancelled', null, true);
      await this.event(tx, c.id, 'instance.cancelled', null, 'system', { reason: 'the calling workflow ended' });
    }
    if (!cascade) await this.childEnded(tx, instanceId, status, outcome);
  }

  private async transition(instanceId: string, from: string, to: string, type: string, actor: string, data: Record<string, unknown>) {
    return withTransaction(this.db, async (tx) => {
      const inst = await this.lock(tx, instanceId);
      if (inst.status !== from) throw new ConflictError(`instance ${instanceId} is ${inst.status}, expected ${from}`);
      await tx.query('UPDATE rt.instances SET status = $2, row_version = row_version + 1 WHERE id = $1', [instanceId, to]);
      await this.event(tx, instanceId, type, null, actor, data);
      return this.view(tx, instanceId);
    });
  }

  private async newToken(tx: Tx, instanceId: string, nodeId: string, lineage: Lineage = ROOT): Promise<Token> {
    const res = await tx.query(
      `INSERT INTO rt.tokens (instance_id, node_id, status, fork_path, branch_path) VALUES ($1, $2, 'active', $3, $4) RETURNING id`,
      [instanceId, nodeId, lineage.forkPath, lineage.branchPath],
    );
    return { id: res.rows[0]!.id as string, forkPath: lineage.forkPath, branchPath: lineage.branchPath };
  }

  private async job(tx: Tx, instanceId: string, tokenId: string, taskId: string | null, nodeId: string, kind: string, runAt: Date, maxAttempts: number) {
    await tx.query(
      `INSERT INTO rt.jobs (instance_id, token_id, task_id, node_id, kind, run_at, max_attempts) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [instanceId, tokenId, taskId, nodeId, kind, runAt, maxAttempts],
    );
  }

  async event(tx: Tx, instanceId: string, type: string, nodeId: string | null, actor: string, data: Record<string, unknown>) {
    await tx.query('INSERT INTO rt.events (instance_id, type, node_id, actor, data) VALUES ($1, $2, $3, $4, $5)', [
      instanceId,
      type,
      nodeId,
      actor,
      JSON.stringify(data),
    ]);
  }

  private async view(tx: Tx | Db, instanceId: string): Promise<InstanceView> {
    const res = await tx.query('SELECT * FROM rt.instances WHERE id = $1', [instanceId]);
    if (!res.rowCount) throw new NotFoundError(`instance ${instanceId} not found`);
    const r = res.rows[0]!;
    const toks = await tx.query(
      `SELECT DISTINCT node_id FROM rt.tokens WHERE instance_id = $1 AND status IN ('active', 'waiting') ORDER BY node_id`,
      [instanceId],
    );
    return {
      id: r.id,
      definitionId: r.definition_id,
      businessKey: r.business_key,
      status: r.status,
      outcome: r.outcome,
      data: r.data,
      activeNodes: toks.rows.map((t) => t.node_id),
    };
  }
}

export interface WorkerOptions {
  /** Identifies this worker in job leases. */
  id: string;
  /** How long a claimed job stays reserved; a crashed worker's job is reclaimed after this. */
  leaseMs?: number;
  batchSize?: number;
  /** Resolves handlers named `integration:<connector>.<operation>` (Integration Gateway). */
  integration?: { handler(name: string): ServiceHandler | undefined };
}

/**
 * Runs due jobs: timers, SLA checks and service steps.
 *
 * Crash recovery: a job is claimed with a lease (`locked_until`). If the worker dies, the lease
 * expires and another worker reclaims the job. Completion is fenced on (locked_by, attempts), so a
 * worker that lost its lease cannot also complete the job. The service handler may therefore run
 * more than once; it receives a stable idempotency key so the external effect happens once.
 */
export class PgExecutionWorker implements ExecutionWorker {
  private readonly leaseMs: number;
  private readonly batchSize: number;

  constructor(
    private readonly db: Db,
    private readonly backend: PgExecutionBackend,
    private readonly handlers: HandlerRegistry,
    private readonly opts: WorkerOptions,
    private readonly clock: Clock = systemClock,
  ) {
    this.leaseMs = opts.leaseMs ?? 30_000;
    this.batchSize = opts.batchSize ?? 10;
  }

  async runOnce(): Promise<number> {
    const now = this.clock.now();
    const claimed = await this.db.query(
      `UPDATE rt.jobs j
          SET status = 'running', locked_by = $2, locked_until = $3, attempts = j.attempts + 1
        WHERE j.id IN (
          SELECT j2.id FROM rt.jobs j2 JOIN rt.instances i ON i.id = j2.instance_id
           WHERE i.status = 'running'
             AND ((j2.status = 'pending' AND j2.run_at <= $1) OR (j2.status = 'running' AND j2.locked_until < $1))
           ORDER BY j2.run_at, j2.id
           LIMIT $4
           FOR UPDATE OF j2 SKIP LOCKED)
        RETURNING j.*`,
      [now, this.opts.id, new Date(now.getTime() + this.leaseMs), this.batchSize],
    );
    for (const job of claimed.rows) {
      await this.process(job);
    }
    return claimed.rowCount ?? 0;
  }

  private async process(job: Row) {
    if (job.kind === 'service') return this.runService(job);
    await withTransaction(this.db, async (tx) => {
      const inst = await this.backend.lock(tx, job.instance_id);
      if (!(await this.fence(tx, job))) return;
      if (inst.status === 'running') {
        if (job.kind === 'timer') {
          const token = await this.backend.token(tx, job.token_id);
          if (token.status === 'waiting') {
            await this.backend.event(tx, inst.id, 'timer.fired', job.node_id, 'system', {});
            await this.backend.leave(tx, inst, token, nodeOf(inst.graph, job.node_id), 'system');
          }
        } else if (job.kind === 'sla_warn') {
          const res = await tx.query(
            `UPDATE rt.tasks SET sla_state = 'warning' WHERE id = $1 AND status = 'open' AND sla_state = 'ok' RETURNING due_at`,
            [job.task_id],
          );
          if (res.rowCount) await this.backend.event(tx, inst.id, 'task.sla_warning', job.node_id, 'system', { taskId: job.task_id, dueAt: res.rows[0]!.due_at });
        } else if (job.kind === 'sla') {
          const res = await tx.query(
            `UPDATE rt.tasks SET sla_state = 'breached' WHERE id = $1 AND status = 'open' AND sla_state IN ('ok', 'warning')`,
            [job.task_id],
          );
          if (res.rowCount) await this.backend.event(tx, inst.id, 'task.sla_breached', job.node_id, 'system', { taskId: job.task_id });
        }
      }
      await tx.query(`UPDATE rt.jobs SET status = 'succeeded', locked_until = NULL WHERE id = $1`, [job.id]);
    });
  }

  private async runService(job: Row) {
    const def = await this.db.query(
      `SELECT d.graph, i.data FROM rt.instances i JOIN rt.definitions d ON d.id = i.definition_id WHERE i.id = $1`,
      [job.instance_id],
    );
    const graph: WorkflowGraph = def.rows[0]!.graph;
    const n = nodeOf(graph, job.node_id);
    if (n.type !== 'service') throw new ValidationError(`job ${job.id} points at non-service node ${n.id}`);
    const handler = this.handlers[n.handler] ?? (n.handler.startsWith('integration:') ? this.opts.integration?.handler(n.handler.slice(12)) : undefined);

    let output: Record<string, unknown> | undefined;
    let error: string | undefined;
    // A mapping error is in the design, not the moment: retrying cannot fix it.
    let final = false;
    let input: Record<string, unknown> = def.rows[0]!.data;
    if (n.input) {
      try {
        input = buildInput(n.input, input);
      } catch (err) {
        error = (err as Error).message;
        final = true;
      }
    }
    if (error !== undefined) {
      // fall through to the failure handling below
    } else if (!handler) {
      error = `no handler registered for "${n.handler}"`;
    } else {
      const ac = new AbortController();
      const timeoutMs = n.timeoutMs ?? 30_000;
      let timer: NodeJS.Timeout | undefined;
      try {
        output =
          (await Promise.race([
            handler(input, {
              idempotencyKey: `rt-job-${job.id}`,
              attempt: job.attempts,
              instanceId: job.instance_id,
              nodeId: n.id,
              signal: ac.signal,
            }),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                ac.abort();
                reject(new Error(`timed out after ${timeoutMs} ms`));
              }, timeoutMs);
            }),
          ])) ?? {};
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
        // A handler marks a failure that retrying cannot fix (e.g. HTTP 400, a missing secret).
        if ((err as { retryable?: unknown })?.retryable === false) final = true;
      } finally {
        clearTimeout(timer);
      }
    }

    await withTransaction(this.db, async (tx) => {
      const inst = await this.backend.lock(tx, job.instance_id);
      if (!(await this.fence(tx, job))) return; // lease lost: another worker owns this job now
      if (inst.status !== 'running') {
        // Suspended or ended while the handler ran: put the job back (suspended) or drop it.
        await tx.query(`UPDATE rt.jobs SET status = $2, locked_until = NULL WHERE id = $1`, [
          job.id,
          inst.status === 'suspended' ? 'pending' : 'cancelled',
        ]);
        return;
      }
      if (error === undefined) {
        try {
          await tx.query('SAVEPOINT mapping');
          await this.backend.setData(tx, inst, n.id, output ?? {});
          await tx.query('RELEASE SAVEPOINT mapping');
        } catch (err) {
          if (!(err instanceof MappingError)) throw err;
          await tx.query('ROLLBACK TO SAVEPOINT mapping');
          error = err.message;
          final = true;
        }
      }
      if (error === undefined) {
        await tx.query(`UPDATE rt.jobs SET status = 'succeeded', locked_until = NULL WHERE id = $1`, [job.id]);
        await this.backend.event(tx, inst.id, 'service.succeeded', n.id, 'system', { attempt: job.attempts });
        await this.backend.leave(tx, inst, await this.backend.token(tx, job.token_id), n, 'system');
      } else if (final || job.attempts >= job.max_attempts) {
        await tx.query(`UPDATE rt.jobs SET status = 'dead', last_error = $2, locked_until = NULL WHERE id = $1`, [job.id, error]);
        await tx.query('INSERT INTO rt.incidents (instance_id, job_id, node_id, message) VALUES ($1, $2, $3, $4)', [
          inst.id,
          job.id,
          n.id,
          error,
        ]);
        await this.backend.event(tx, inst.id, 'service.failed', n.id, 'system', { attempt: job.attempts, error });
      } else {
        const delay = (n.backoffMs ?? 1000) * 2 ** (job.attempts - 1);
        const runAt = new Date(this.clock.now().getTime() + delay);
        await tx.query(
          `UPDATE rt.jobs SET status = 'pending', last_error = $2, run_at = $3, locked_by = NULL, locked_until = NULL WHERE id = $1`,
          [job.id, error, runAt],
        );
        await this.backend.event(tx, inst.id, 'service.retry_scheduled', n.id, 'system', { attempt: job.attempts, error, runAt });
      }
    });
  }

  /** True if this worker still owns the job (same lease holder and attempt). */
  private async fence(tx: Tx, job: Row): Promise<boolean> {
    const res = await tx.query(
      `SELECT 1 FROM rt.jobs WHERE id = $1 AND status = 'running' AND locked_by = $2 AND attempts = $3 FOR UPDATE`,
      [job.id, job.locked_by, job.attempts],
    );
    return (res.rowCount ?? 0) > 0;
  }
}
