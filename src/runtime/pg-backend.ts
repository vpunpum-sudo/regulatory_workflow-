import type { Db, Tx } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError, pgCode } from '../engine/errors.js';
import { onceForKey } from '../engine/idempotency.js';
import type { ExecutionBackend, ExecutionWorker, HandlerRegistry } from './backend.js';
import { BusinessCalendar, THAI_OFFICE_HOURS } from './calendar.js';
import { systemClock, type Clock } from './clock.js';
import { incoming, nextEdges, node as nodeOf, validateGraph } from './definition.js';
import type {
  CommandOptions,
  HistoryEvent,
  IncidentView,
  InstanceView,
  TaskView,
  WorkflowGraph,
  WorkflowNode,
} from './types.js';

type Row = Record<string, any>;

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

/** Instance row locked for the rest of the transaction, with its graph. */
interface LockedInstance {
  id: string;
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
  private async slaDue(tx: Tx, n: Extract<WorkflowNode, { type: 'task' }>, now: Date): Promise<Date | null> {
    if (n.slaMs === undefined) return null;
    if (n.slaCalendar !== 'business') return new Date(now.getTime() + n.slaMs);
    const { rows } = await tx.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day FROM rt.holidays WHERE day BETWEEN ($1::timestamptz)::date - 1 AND ($1::timestamptz)::date + 730`,
      [now],
    );
    return this.calendar.withHolidays(rows.map((r) => r.day as string)).addWorkingTime(now, n.slaMs);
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
        const def = await tx.query('SELECT graph, status FROM rt.definitions WHERE id = $1', [definitionId]);
        if (!def.rowCount) throw new NotFoundError(`definition ${definitionId} not found`);
        let ins;
        try {
          ins = await tx.query(
            'INSERT INTO rt.instances (definition_id, business_key, data) VALUES ($1, $2, $3) RETURNING id',
            [definitionId, opts.businessKey ?? null, JSON.stringify({ input })],
          );
        } catch (err) {
          if (pgCode(err) === 'WF002') throw new ConflictError((err as Error).message);
          throw err;
        }
        const instanceId: string = ins.rows[0]!.id;
        const inst = await this.lock(tx, instanceId);
        await this.event(tx, instanceId, 'instance.started', null, actor, { definitionId });
        const start = inst.graph.nodes.find((n) => n.type === 'start')!;
        const token = await this.newToken(tx, instanceId, start.id);
        await this.leave(tx, inst, token, start, actor);
        return this.view(tx, instanceId);
      }),
    );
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
        await this.setData(tx, inst, task.node_id, output);
        await this.leave(tx, inst, await this.token(tx, task.token_id), nodeOf(inst.graph, task.node_id), actor);
        return toTask(task);
      }),
    );
  }

  async cancel(instanceId: string, actor: string, reason: string) {
    return withTransaction(this.db, async (tx) => {
      const inst = await this.lock(tx, instanceId);
      if (inst.status !== 'running' && inst.status !== 'suspended') {
        throw new ConflictError(`instance ${instanceId} is ${inst.status}`);
      }
      await this.finish(tx, instanceId, 'cancelled', null);
      await this.event(tx, instanceId, 'instance.cancelled', null, actor, { reason });
      return this.view(tx, instanceId);
    });
  }

  async suspend(instanceId: string, actor: string, reason: string) {
    return this.transition(instanceId, 'running', 'suspended', 'instance.suspended', actor, { reason });
  }

  async resume(instanceId: string, actor: string) {
    return this.transition(instanceId, 'suspended', 'running', 'instance.resumed', actor, {});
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
    const res = await this.db.query('SELECT * FROM rt.tasks WHERE id = $1', [taskId]);
    if (!res.rowCount) throw new NotFoundError(`task ${taskId} not found`);
    return toTask(res.rows[0]!);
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
    const res = await this.db.query('SELECT * FROM rt.incidents WHERE instance_id = $1 ORDER BY created_at', [instanceId]);
    return res.rows.map((r) => ({ id: r.id, nodeId: r.node_id, message: r.message, status: r.status }));
  }

  // ---------------------------------------------------------------- execution internals

  /** Lock the instance row; every command takes this lock before touching tokens or tasks. */
  async lock(tx: Tx, instanceId: string): Promise<LockedInstance> {
    const res = await tx.query(
      `SELECT i.id, i.status, i.data, d.graph FROM rt.instances i
         JOIN rt.definitions d ON d.id = i.definition_id
        WHERE i.id = $1 FOR UPDATE OF i`,
      [instanceId],
    );
    if (!res.rowCount) throw new NotFoundError(`instance ${instanceId} not found`);
    const r = res.rows[0]!;
    return { id: r.id, status: r.status, data: r.data, graph: r.graph };
  }

  async token(tx: Tx, tokenId: string): Promise<{ id: string; nodeId: string; status: string }> {
    const res = await tx.query('SELECT id, node_id, status FROM rt.tokens WHERE id = $1', [tokenId]);
    if (!res.rowCount) throw new NotFoundError(`token ${tokenId} not found`);
    return { id: res.rows[0]!.id, nodeId: res.rows[0]!.node_id, status: res.rows[0]!.status };
  }

  /** Store a step's output under its node id and keep the in-memory copy in step. */
  async setData(tx: Tx, inst: LockedInstance, nodeId: string, output: Record<string, unknown>) {
    inst.data = { ...inst.data, [nodeId]: output };
    await tx.query('UPDATE rt.instances SET data = $2, row_version = row_version + 1 WHERE id = $1', [
      inst.id,
      JSON.stringify(inst.data),
    ]);
  }

  /** Consume `token` at `from` and move execution along the outgoing edges. */
  async leave(tx: Tx, inst: LockedInstance, token: { id: string }, from: WorkflowNode, actor: string): Promise<void> {
    await tx.query(`UPDATE rt.tokens SET status = 'consumed', ended_at = now() WHERE id = $1`, [token.id]);
    const edges = nextEdges(inst.graph, from, inst.data);
    for (const edge of edges) {
      if (inst.status !== 'running') return; // an end node reached on an earlier edge terminated the instance
      await this.event(tx, inst.id, 'edge.taken', from.id, actor, { edge: edge.id, to: edge.to });
      const next = nodeOf(inst.graph, edge.to);
      await this.enter(tx, inst, await this.newToken(tx, inst.id, next.id), next, actor);
    }
  }

  private async enter(tx: Tx, inst: LockedInstance, token: { id: string }, n: WorkflowNode, actor: string) {
    const now = this.clock.now();
    switch (n.type) {
      case 'task': {
        const dueAt = await this.slaDue(tx, n, now);
        const res = await tx.query(
          'INSERT INTO rt.tasks (instance_id, token_id, node_id, due_at, assignee_team) VALUES ($1, $2, $3, $4, $5) RETURNING id',
          [inst.id, token.id, n.id, dueAt, n.assignee ?? null],
        );
        const taskId = res.rows[0]!.id;
        await this.event(tx, inst.id, 'task.created', n.id, actor, { taskId, assignee: n.assignee ?? null });
        if (dueAt) await this.job(tx, inst.id, token.id, taskId, n.id, 'sla', dueAt, 1);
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

  private async arriveAtJoin(tx: Tx, inst: LockedInstance, token: { id: string }, n: WorkflowNode & { type: 'join' }, actor: string) {
    const fired = await tx.query('SELECT 1 FROM rt.join_fired WHERE instance_id = $1 AND node_id = $2', [inst.id, n.id]);
    if (fired.rowCount) {
      await tx.query(`UPDATE rt.tokens SET status = 'consumed', ended_at = now() WHERE id = $1`, [token.id]);
      await this.event(tx, inst.id, 'join.late_token', n.id, actor, {});
      return;
    }
    await tx.query(`UPDATE rt.tokens SET status = 'waiting' WHERE id = $1`, [token.id]);
    const required = n.policy === 'all' ? incoming(inst.graph, n.id).length : n.n!;
    const waiting = await tx.query(
      `SELECT id FROM rt.tokens WHERE instance_id = $1 AND node_id = $2 AND status = 'waiting' ORDER BY created_at, id`,
      [inst.id, n.id],
    );
    await this.event(tx, inst.id, 'join.arrived', n.id, actor, { arrived: waiting.rowCount, required });
    if ((waiting.rowCount ?? 0) < required) return;
    await tx.query('INSERT INTO rt.join_fired (instance_id, node_id) VALUES ($1, $2)', [inst.id, n.id]);
    await tx.query(
      `UPDATE rt.tokens SET status = 'consumed', ended_at = now() WHERE instance_id = $1 AND node_id = $2 AND status = 'waiting'`,
      [inst.id, n.id],
    );
    await this.event(tx, inst.id, 'join.fired', n.id, actor, { tokens: waiting.rowCount });
    await this.leave(tx, inst, token, n, actor);
  }

  private async finish(tx: Tx, instanceId: string, status: 'completed' | 'cancelled' | 'failed', outcome: string | null) {
    await tx.query(`UPDATE rt.instances SET status = $2, outcome = $3, ended_at = now(), row_version = row_version + 1 WHERE id = $1`, [
      instanceId,
      status,
      outcome,
    ]);
    // Terminate everything still in flight.
    await tx.query(`UPDATE rt.tokens SET status = 'cancelled', ended_at = now() WHERE instance_id = $1 AND status IN ('active', 'waiting')`, [instanceId]);
    await tx.query(`UPDATE rt.tasks SET status = 'cancelled', row_version = row_version + 1 WHERE instance_id = $1 AND status = 'open'`, [instanceId]);
    await tx.query(`UPDATE rt.jobs SET status = 'cancelled' WHERE instance_id = $1 AND status IN ('pending', 'running')`, [instanceId]);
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

  private async newToken(tx: Tx, instanceId: string, nodeId: string) {
    const res = await tx.query(`INSERT INTO rt.tokens (instance_id, node_id, status) VALUES ($1, $2, 'active') RETURNING id`, [instanceId, nodeId]);
    return { id: res.rows[0]!.id as string };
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
        } else if (job.kind === 'sla') {
          const res = await tx.query(
            `UPDATE rt.tasks SET sla_state = 'breached' WHERE id = $1 AND status = 'open' AND sla_state = 'ok'`,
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
    const handler = this.handlers[n.handler];

    let output: Record<string, unknown> | undefined;
    let error: string | undefined;
    if (!handler) {
      error = `no handler registered for "${n.handler}"`;
    } else {
      const ac = new AbortController();
      const timeoutMs = n.timeoutMs ?? 30_000;
      let timer: NodeJS.Timeout | undefined;
      try {
        output =
          (await Promise.race([
            handler(def.rows[0]!.data, {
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
        await tx.query(`UPDATE rt.jobs SET status = 'succeeded', locked_until = NULL WHERE id = $1`, [job.id]);
        await this.backend.event(tx, inst.id, 'service.succeeded', n.id, 'system', { attempt: job.attempts });
        await this.backend.setData(tx, inst, n.id, output ?? {});
        await this.backend.leave(tx, inst, await this.backend.token(tx, job.token_id), n, 'system');
      } else if (job.attempts >= job.max_attempts) {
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
