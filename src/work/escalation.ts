import type { Db } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import type { WorkflowGraph } from '../runtime/types.js';

type Outcome = 'escalated' | 'no_rule' | 'task_closed' | 'already_there' | 'unknown_team';

/**
 * Escalation on SLA breach (FR-SLA). Reads task.sla_breached events; when the task node has
 * `escalateTo` and the task is still open, moves it to that team's queue (dropping any claim),
 * records the routing as source "escalation", appends a task.escalated event (which the notifier
 * turns into e-mail to the new team) and writes the audit log. Each event is handled once.
 * Same runOnce() contract as the execution worker, so WorkerRunner can drive it.
 */
export class Escalator {
  constructor(private readonly db: Db, private readonly batchSize = 50) {}

  async runOnce(): Promise<number> {
    return withTransaction(this.db, async (tx) => {
      const events = await tx.query(
        `SELECT e.id, e.instance_id, e.node_id, e.data, d.graph
           FROM rt.events e
           JOIN rt.instances i ON i.id = e.instance_id
           JOIN rt.definitions d ON d.id = i.definition_id
          WHERE e.type = 'task.sla_breached'
            AND NOT EXISTS (SELECT 1 FROM work.escalations x WHERE x.event_id = e.id)
          ORDER BY e.id LIMIT $1
          FOR UPDATE OF e SKIP LOCKED`,
        [this.batchSize],
      );
      for (const e of events.rows) {
        const taskId: string = e.data.taskId;
        const node = (e.graph as WorkflowGraph).nodes.find((n) => n.id === e.node_id);
        const target = node?.type === 'task' ? node.escalateTo : undefined;
        const t = await tx.query(
          `SELECT t.status, coalesce(r.team_key, t.assignee_team) AS team
             FROM rt.tasks t LEFT JOIN work.routing r ON r.task_id = t.id WHERE t.id = $1 FOR UPDATE OF t`,
          [taskId],
        );
        const task = t.rows[0]!;
        let outcome: Outcome;
        if (!target) outcome = 'no_rule';
        else if (task.status !== 'open') outcome = 'task_closed';
        else if (task.team === target) outcome = 'already_there';
        else if (!(await tx.query('SELECT 1 FROM iam.teams WHERE key = $1', [target])).rowCount) outcome = 'unknown_team';
        else {
          outcome = 'escalated';
          const reason = 'เกิน SLA: ส่งต่ออัตโนมัติ';
          await tx.query('DELETE FROM work.claims WHERE task_id = $1', [taskId]);
          await tx.query(
            `INSERT INTO work.routing (task_id, team_key, routed_by, reason, source) VALUES ($1, $2, NULL, $3, 'escalation')
             ON CONFLICT (task_id) DO UPDATE SET team_key = EXCLUDED.team_key, routed_by = NULL, reason = EXCLUDED.reason,
                                                 source = 'escalation', routed_at = now()`,
            [taskId, target, reason],
          );
          await tx.query(
            `INSERT INTO rt.events (instance_id, type, node_id, actor, data) VALUES ($1, 'task.escalated', $2, 'system', $3)`,
            [e.instance_id, e.node_id, JSON.stringify({ taskId, fromTeam: task.team, toTeam: target })],
          );
          await tx.query(
            `INSERT INTO audit.log (actor_subject, action, resource_type, resource_id, decision, reason, data)
             VALUES ('system', 'task.escalate', 'task', $1, 'info', $2, $3)`,
            [taskId, reason, JSON.stringify({ from: task.team, to: target })],
          );
        }
        if (outcome === 'unknown_team') {
          await tx.query(
            `INSERT INTO audit.log (actor_subject, action, resource_type, resource_id, decision, reason, data)
             VALUES ('system', 'task.escalate', 'task', $1, 'deny', 'unknown team', $2)`,
            [taskId, JSON.stringify({ to: target })],
          );
        }
        await tx.query(
          'INSERT INTO work.escalations (event_id, task_id, outcome, from_team, to_team) VALUES ($1, $2, $3, $4, $5)',
          [e.id, taskId, outcome, task.team, target ?? null],
        );
      }
      return events.rowCount ?? 0;
    });
  }
}
