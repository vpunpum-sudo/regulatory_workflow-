import type { Db } from '../db/pool.js';
import type { Tx } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { systemClock, type Clock } from '../runtime/clock.js';
import type { WorkflowGraph } from '../runtime/types.js';
import type { Mailer } from './mailer.js';

type Row = Record<string, any>;

export interface NotifierOptions {
  /** Base URL of the web app, used in links. */
  appUrl: string;
  batchSize?: number;
  maxAttempts?: number;
  /** First retry delay; doubles per attempt. */
  retryMs?: number;
  leaseMs?: number;
}

export const NOTIFY_EVENTS = ['task.created', 'task.sla_warning', 'task.sla_breached', 'task.escalated', 'notification.sent'] as const;

/**
 * Turns task events into e-mails (FR-NOTIF) in two steps, each its own short transaction:
 * 1. plan: for each new event, resolve the task's effective team and write one outbox row per
 *    active member with an e-mail address;
 * 2. deliver: claim due outbox rows with a lease, send outside any transaction, then record the
 *    result. Failed sends are retried with backoff, then marked failed.
 * Implements the same runOnce() contract as the execution worker, so WorkerRunner can drive it.
 */
export class Notifier {
  private readonly batchSize: number;
  private readonly maxAttempts: number;
  private readonly retryMs: number;
  private readonly leaseMs: number;

  constructor(
    private readonly db: Db,
    private readonly mailer: Mailer,
    private readonly opts: NotifierOptions,
    private readonly clock: Clock = systemClock,
  ) {
    this.batchSize = opts.batchSize ?? 50;
    this.maxAttempts = opts.maxAttempts ?? 5;
    this.retryMs = opts.retryMs ?? 30_000;
    this.leaseMs = opts.leaseMs ?? 60_000;
  }

  async runOnce(): Promise<number> {
    const planned = await this.plan();
    const delivered = await this.deliver();
    return planned + delivered;
  }

  /** Step 1: events → outbox rows. Returns the number of events planned. */
  async plan(): Promise<number> {
    return withTransaction(this.db, async (tx) => {
      const events = await tx.query(
        `SELECT e.id, e.type, e.node_id, e.instance_id, e.data, d.graph, d.key AS definition_key
           FROM rt.events e
           JOIN rt.instances i ON i.id = e.instance_id
           JOIN rt.definitions d ON d.id = i.definition_id
          WHERE e.type = ANY($1)
            AND NOT EXISTS (SELECT 1 FROM notify.planned p WHERE p.event_id = e.id)
          ORDER BY e.id
          LIMIT $2
          FOR UPDATE OF e SKIP LOCKED`,
        [NOTIFY_EVENTS, this.batchSize],
      );
      for (const e of events.rows) {
        const taskId: string | undefined = e.data?.taskId;
        let recipients: Row[] = [];
        let team: string | null = null;
        if (e.type === 'notification.sent') {
          // A Notification step: the designer named the team; there is no task to check.
          team = e.data?.team ?? null;
          if (team) recipients = (await this.teamMembers(tx, team)).rows;
        } else if (taskId) {
          const t = await tx.query(
            `SELECT coalesce(r.team_key, t.assignee_team) AS team, t.status, t.due_at
               FROM rt.tasks t LEFT JOIN work.routing r ON r.task_id = t.id WHERE t.id = $1`,
            [taskId],
          );
          const task = t.rows[0];
          // A task closed before we got to it needs no message.
          if (e.type === 'task.escalated') team = e.data?.toTeam ?? task?.team;
          else if (e.type === 'task.sla_breached') {
            // If the escalator already moved the task, the breach notice still goes to the team that missed it.
            const x = await tx.query('SELECT from_team FROM work.escalations WHERE event_id = $1', [e.id]);
            team = x.rows[0]?.from_team ?? task?.team;
          } else team = task?.team;
          if (task?.status === 'open' && team) {
            recipients = (await this.teamMembers(tx, team)).rows;
          }
        }
        const msg = this.compose(e, team);
        for (const r of recipients) {
          await tx.query(
            `INSERT INTO notify.outbox (event_id, kind, recipient, subject, body, next_attempt_at)
             VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (event_id, recipient) DO NOTHING`,
            [e.id, e.type, r.email, msg.subject, msg.body, this.clock.now()],
          );
        }
        await tx.query('INSERT INTO notify.planned (event_id, recipients) VALUES ($1, $2)', [e.id, recipients.length]);
      }
      return events.rowCount ?? 0;
    });
  }

  private teamMembers(tx: Tx, team: string) {
    return tx.query(
      `SELECT DISTINCT u.email, coalesce(u.display_name, u.username) AS name
         FROM iam.teams tm JOIN iam.team_members m ON m.team_id = tm.id JOIN iam.users u ON u.id = m.user_id
        WHERE tm.key = $1 AND u.active AND u.email IS NOT NULL
        ORDER BY u.email`,
      [team],
    );
  }

  /** Step 2: send due outbox rows. Returns the number of send attempts. */
  async deliver(): Promise<number> {
    const now = this.clock.now();
    const claimed = await this.db.query(
      `UPDATE notify.outbox o SET status = 'sending', attempts = o.attempts + 1, locked_until = $2
        WHERE o.id IN (
          SELECT id FROM notify.outbox
           WHERE (status = 'pending' AND next_attempt_at <= $1) OR (status = 'sending' AND locked_until < $1)
           ORDER BY next_attempt_at, id LIMIT $3 FOR UPDATE SKIP LOCKED)
        RETURNING o.*`,
      [now, new Date(now.getTime() + this.leaseMs), this.batchSize],
    );
    for (const row of claimed.rows) {
      try {
        await this.mailer.send({ to: row.recipient, subject: row.subject, text: row.body, messageId: `<${row.id}@workflow.notify>` });
        await this.db.query(
          `UPDATE notify.outbox SET status = 'sent', sent_at = $2, locked_until = NULL, last_error = NULL
            WHERE id = $1 AND attempts = $3`,
          [row.id, this.clock.now(), row.attempts],
        );
      } catch (err) {
        const failed = row.attempts >= this.maxAttempts;
        await this.db.query(
          `UPDATE notify.outbox SET status = $2, next_attempt_at = $3, locked_until = NULL, last_error = $4
            WHERE id = $1 AND attempts = $5`,
          [
            row.id,
            failed ? 'failed' : 'pending',
            new Date(this.clock.now().getTime() + this.retryMs * 2 ** (row.attempts - 1)),
            String((err as Error).message ?? err).slice(0, 500),
            row.attempts,
          ],
        );
      }
    }
    return claimed.rowCount ?? 0;
  }

  /** Message text. Ids and labels only: no instance data leaves the platform by e-mail. */
  private compose(e: Row, team: string | null): { subject: string; body: string } {
    const graph = e.graph as WorkflowGraph;
    const n = graph.nodes.find((x) => x.id === e.node_id) as { label?: string } | undefined;
    const label = n?.label ?? e.node_id;
    const link = `${this.opts.appUrl.replace(/\/$/, '')}/#/inbox`;
    const ref = `Workflow: ${e.definition_key} · Instance: ${e.instance_id} · Task: ${e.data?.taskId ?? '-'}`;
    switch (e.type) {
      case 'notification.sent':
        return {
          subject: e.data?.subject || `[แจ้งเตือน] ${label}`,
          body: `${e.data?.message || `แจ้งเตือนจากขั้นตอน "${label}"`}\n\nเปิดระบบ: ${link}\n\nWorkflow: ${e.definition_key} · Instance: ${e.instance_id}\n`,
        };
      case 'task.created':
        return {
          subject: `[งานใหม่] ${label} (ทีม ${team ?? '-'})`,
          body: `มีงาน "${label}" เข้าคิวของทีม ${team ?? '-'}\n\nเปิดคิวงาน: ${link}\n\n${ref}\n`,
        };
      case 'task.sla_warning':
        return {
          subject: `[ใกล้ครบ SLA] ${label} (ทีม ${team ?? '-'})`,
          body: `งาน "${label}" ของทีม ${team ?? '-'} ใกล้ครบกำหนด SLA (${e.data?.dueAt ? new Date(e.data.dueAt).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }) : '-'}) กรุณาดำเนินการ\n\nเปิดคิวงาน: ${link}\n\n${ref}\n`,
        };
      case 'task.sla_breached':
        return {
          subject: `[เกิน SLA] ${label} (ทีม ${team ?? '-'})`,
          body: `งาน "${label}" ของทีม ${team ?? '-'} เกินกำหนด SLA แล้ว กรุณาดำเนินการ\n\nเปิดคิวงาน: ${link}\n\n${ref}\n`,
        };
      default:
        return {
          subject: `[ส่งต่อเนื่องจากเกิน SLA] ${label} (ทีม ${team ?? '-'})`,
          body: `งาน "${label}" เกิน SLA และถูกส่งต่อมาที่ทีม ${team ?? '-'}\nจากทีม ${e.data?.fromTeam ?? '-'}\n\nเปิดคิวงาน: ${link}\n\n${ref}\n`,
        };
    }
  }
}
