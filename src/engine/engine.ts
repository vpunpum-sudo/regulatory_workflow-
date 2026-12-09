import type { Db, Tx } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import {
  ConflictError,
  ImmutableVersionError,
  NotFoundError,
  ValidationError,
  pgCode,
} from './errors.js';
import { nextNodes, startNode, validateGraph } from './graph.js';
import { onceForKey } from './idempotency.js';
import type {
  CommandOptions,
  Decision,
  EventType,
  Task,
  Workflow,
  WorkflowEvent,
  WorkflowGraph,
  WorkflowInstance,
  WorkflowNode,
  WorkflowVersion,
} from './types.js';

type Row = Record<string, any>;

const toWorkflow = (r: Row): Workflow => ({ id: r.id, key: r.key, name: r.name });

const toVersion = (r: Row): WorkflowVersion => ({
  id: r.id,
  workflowId: r.workflow_id,
  version: r.version,
  status: r.status,
  graph: r.graph,
  publishedAt: r.published_at,
});

const toInstance = (r: Row): WorkflowInstance => ({
  id: r.id,
  versionId: r.version_id,
  subject: r.subject,
  status: r.status,
  outcome: r.outcome,
});

const toTask = (r: Row): Task => ({
  id: r.id,
  instanceId: r.instance_id,
  nodeId: r.node_id,
  status: r.status,
  rowVersion: r.row_version,
  payload: r.payload,
  submittedBy: r.submitted_by,
  decidedBy: r.decided_by,
});

const toEvent = (r: Row): WorkflowEvent => ({
  id: String(r.id),
  instanceId: r.instance_id,
  taskId: r.task_id,
  type: r.type,
  actor: r.actor,
  data: r.data,
  createdAt: r.created_at,
});

/** Translate the database's immutability errors into engine errors. */
async function guardVersion<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (pgCode(err) === 'WF001') throw new ImmutableVersionError((err as Error).message);
    if (pgCode(err) === 'WF002') throw new ConflictError((err as Error).message);
    throw err;
  }
}

/**
 * Workflow engine whose whole state (versions, instances, tasks, events, idempotency keys)
 * lives in Postgres. Every command runs in one transaction; concurrency is handled with
 * conditional updates and row locks rather than in-process state.
 */
export class WorkflowEngine {
  constructor(private readonly db: Db) {}

  // ---------- definitions & versions ----------

  async createWorkflow(key: string, name: string): Promise<Workflow> {
    const res = await this.db.query('INSERT INTO workflows (key, name) VALUES ($1, $2) RETURNING *', [key, name]);
    return toWorkflow(res.rows[0]!);
  }

  /** Create the next draft version of a workflow. */
  async createDraftVersion(workflowId: string, graph: WorkflowGraph): Promise<WorkflowVersion> {
    validateGraph(graph);
    return withTransaction(this.db, async (tx) => {
      const wf = await tx.query('SELECT id FROM workflows WHERE id = $1 FOR UPDATE', [workflowId]);
      if (!wf.rowCount) throw new NotFoundError(`workflow ${workflowId} not found`);
      const res = await tx.query(
        `INSERT INTO workflow_versions (workflow_id, version, graph)
         SELECT $1, COALESCE(MAX(version), 0) + 1, $2 FROM workflow_versions WHERE workflow_id = $1
         RETURNING *`,
        [workflowId, JSON.stringify(graph)],
      );
      return toVersion(res.rows[0]!);
    });
  }

  /** Replace a draft's graph. Published versions are rejected (here and by the database). */
  async updateDraftGraph(versionId: string, graph: WorkflowGraph): Promise<WorkflowVersion> {
    validateGraph(graph);
    return guardVersion(async () => {
      const res = await this.db.query(
        `UPDATE workflow_versions SET graph = $2 WHERE id = $1 AND status = 'draft' RETURNING *`,
        [versionId, JSON.stringify(graph)],
      );
      if (res.rowCount) return toVersion(res.rows[0]!);
      await this.getVersion(versionId); // throws NotFoundError if missing
      throw new ImmutableVersionError(`workflow version ${versionId} is published and cannot be modified`);
    });
  }

  async publishVersion(versionId: string): Promise<WorkflowVersion> {
    return withTransaction(this.db, async (tx) => {
      const cur = await tx.query('SELECT * FROM workflow_versions WHERE id = $1 FOR UPDATE', [versionId]);
      const row = cur.rows[0];
      if (!row) throw new NotFoundError(`workflow version ${versionId} not found`);
      if (row.status === 'published') throw new ImmutableVersionError(`workflow version ${versionId} is already published`);
      validateGraph(row.graph);
      const res = await tx.query(
        `UPDATE workflow_versions SET status = 'published', published_at = now() WHERE id = $1 RETURNING *`,
        [versionId],
      );
      return toVersion(res.rows[0]!);
    });
  }

  async getVersion(versionId: string): Promise<WorkflowVersion> {
    const res = await this.db.query('SELECT * FROM workflow_versions WHERE id = $1', [versionId]);
    if (!res.rowCount) throw new NotFoundError(`workflow version ${versionId} not found`);
    return toVersion(res.rows[0]!);
  }

  // ---------- runtime ----------

  /** Start an instance on a published version and open its first task(s). */
  async startInstance(
    versionId: string,
    subject: string,
    actor: string,
    opts: CommandOptions = {},
  ): Promise<WorkflowInstance> {
    return withTransaction(this.db, (tx) =>
      onceForKey(tx, opts.idempotencyKey, 'startInstance', { versionId, subject, actor }, async () => {
        const ver = await tx.query('SELECT * FROM workflow_versions WHERE id = $1', [versionId]);
        const version = ver.rows[0] ? toVersion(ver.rows[0]) : undefined;
        if (!version) throw new NotFoundError(`workflow version ${versionId} not found`);
        if (version.status !== 'published') throw new ConflictError(`workflow version ${versionId} is not published`);

        const ins = await guardVersion(() =>
          tx.query('INSERT INTO workflow_instances (version_id, subject) VALUES ($1, $2) RETURNING *', [versionId, subject]),
        );
        const instance = toInstance(ins.rows[0]!);
        await this.appendEvent(tx, instance.id, null, 'instance.started', actor, { versionId, subject });
        await this.enter(tx, instance.id, version.graph, nextNodes(version.graph, startNode(version.graph).id), actor);
        return this.loadInstance(tx, instance.id);
      }),
    );
  }

  /**
   * Submit an open task. Exactly one of any number of concurrent submits succeeds;
   * the others get ConflictError and write no event.
   */
  async submitTask(taskId: string, actor: string, payload: unknown, opts: CommandOptions = {}): Promise<Task> {
    return withTransaction(this.db, (tx) =>
      onceForKey(tx, opts.idempotencyKey, 'submitTask', { taskId, actor, payload }, async () => {
        const res = await tx.query(
          `UPDATE tasks t
              SET status = 'submitted', payload = $3, submitted_by = $2,
                  row_version = t.row_version + 1, updated_at = now()
             FROM workflow_instances i
            WHERE t.id = $1 AND t.status = 'open'
              AND i.id = t.instance_id AND i.status = 'running'
           RETURNING t.*`,
          [taskId, actor, JSON.stringify(payload ?? null)],
        );
        if (!res.rowCount) throw await this.taskConflict(tx, taskId, 'open');
        const task = toTask(res.rows[0]!);
        await this.appendEvent(tx, task.instanceId, task.id, 'task.submitted', actor, { nodeId: task.nodeId });
        return task;
      }),
    );
  }

  /** Approve or reject a submitted task and advance the instance along the matching edges. */
  async decideTask(
    taskId: string,
    actor: string,
    decision: Decision,
    opts: CommandOptions & { comment?: string } = {},
  ): Promise<Task> {
    if (decision !== 'approved' && decision !== 'rejected') throw new ValidationError(`unknown decision "${decision}"`);
    return withTransaction(this.db, (tx) =>
      onceForKey(tx, opts.idempotencyKey, 'decideTask', { taskId, actor, decision, comment: opts.comment }, async () => {
        // Lock the instance so parallel branches advance one at a time.
        const inst = await tx.query(
          `SELECT i.*, v.graph FROM workflow_instances i
             JOIN workflow_versions v ON v.id = i.version_id
             JOIN tasks t ON t.instance_id = i.id
            WHERE t.id = $1
            FOR UPDATE OF i`,
          [taskId],
        );
        const instRow = inst.rows[0];
        if (!instRow) throw new NotFoundError(`task ${taskId} not found`);
        if (instRow.status !== 'running') throw new ConflictError(`instance ${instRow.id} is ${instRow.status}`);

        const res = await tx.query(
          `UPDATE tasks SET status = $3, decided_by = $2, row_version = row_version + 1, updated_at = now()
            WHERE id = $1 AND status = 'submitted' RETURNING *`,
          [taskId, actor, decision],
        );
        if (!res.rowCount) throw await this.taskConflict(tx, taskId, 'submitted');
        const task = toTask(res.rows[0]!);
        await this.appendEvent(tx, task.instanceId, task.id, `task.${decision}` as const, actor, {
          nodeId: task.nodeId,
          ...(opts.comment !== undefined ? { comment: opts.comment } : {}),
        });
        const graph: WorkflowGraph = instRow.graph;
        await this.enter(tx, task.instanceId, graph, nextNodes(graph, task.nodeId, decision), actor);
        return task;
      }),
    );
  }

  // ---------- queries ----------

  async getInstance(instanceId: string): Promise<WorkflowInstance> {
    const client = await this.db.connect();
    try {
      return await this.loadInstance(client, instanceId);
    } finally {
      client.release();
    }
  }

  async listTasks(instanceId: string): Promise<Task[]> {
    const res = await this.db.query('SELECT * FROM tasks WHERE instance_id = $1 ORDER BY created_at, id', [instanceId]);
    return res.rows.map(toTask);
  }

  async listEvents(instanceId: string): Promise<WorkflowEvent[]> {
    const res = await this.db.query('SELECT * FROM events WHERE instance_id = $1 ORDER BY id', [instanceId]);
    return res.rows.map(toEvent);
  }

  // ---------- internals ----------

  /** Enter nodes: open tasks for task nodes, complete the instance on an end node. */
  private async enter(tx: Tx, instanceId: string, graph: WorkflowGraph, nodes: WorkflowNode[], actor: string) {
    if (nodes.length === 0) throw new ValidationError('no outgoing edge matches; the graph is incomplete');
    for (const node of nodes) {
      if (node.type === 'task') {
        const res = await tx.query(
          'INSERT INTO tasks (instance_id, node_id) VALUES ($1, $2) RETURNING id',
          [instanceId, node.id],
        );
        await this.appendEvent(tx, instanceId, res.rows[0]!.id, 'task.created', actor, { nodeId: node.id });
      } else if (node.type === 'end') {
        const done = await tx.query(
          `UPDATE workflow_instances SET status = 'completed', outcome = $2, completed_at = now()
            WHERE id = $1 AND status = 'running'`,
          [instanceId, node.outcome ?? node.id],
        );
        if (done.rowCount) {
          await tx.query(
            `UPDATE tasks SET status = 'cancelled', row_version = row_version + 1, updated_at = now()
              WHERE instance_id = $1 AND status IN ('open', 'submitted')`,
            [instanceId],
          );
          await this.appendEvent(tx, instanceId, null, 'instance.completed', actor, { outcome: node.outcome ?? node.id });
        }
        return;
      } else {
        throw new ValidationError(`cannot enter ${node.type} node "${node.id}"`);
      }
    }
  }

  private async appendEvent(
    tx: Tx,
    instanceId: string,
    taskId: string | null,
    type: EventType,
    actor: string,
    data: Record<string, unknown>,
  ) {
    await tx.query(
      'INSERT INTO events (instance_id, task_id, type, actor, data) VALUES ($1, $2, $3, $4, $5)',
      [instanceId, taskId, type, actor, JSON.stringify(data)],
    );
  }

  private async loadInstance(tx: Tx, instanceId: string): Promise<WorkflowInstance> {
    const res = await tx.query('SELECT * FROM workflow_instances WHERE id = $1', [instanceId]);
    if (!res.rowCount) throw new NotFoundError(`instance ${instanceId} not found`);
    return toInstance(res.rows[0]!);
  }

  private async taskConflict(tx: Tx, taskId: string, expected: string): Promise<Error> {
    const res = await tx.query(
      `SELECT t.status, i.status AS instance_status FROM tasks t
         JOIN workflow_instances i ON i.id = t.instance_id WHERE t.id = $1`,
      [taskId],
    );
    const row = res.rows[0];
    if (!row) return new NotFoundError(`task ${taskId} not found`);
    if (row.instance_status !== 'running') return new ConflictError(`instance for task ${taskId} is ${row.instance_status}`);
    return new ConflictError(`task ${taskId} is ${row.status}, expected ${expected}`);
  }
}
