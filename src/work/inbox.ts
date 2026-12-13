import { withTransaction, type Db } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy, decide, type Action } from '../iam/policy.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import { SubmissionRejected, type TaskScreenService } from '../ui/task-screens.js';
import { getPath } from '../ui/screen.js';
import type { ScreenProjection } from '../ui/types.js';

const MAX_DRAFT_BYTES = 256 * 1024;

/**
 * Task inbox (FR-TASK): my tasks, team queue, claim / release, delegate within the team,
 * re-route to another team (administrators), comments, and completing through the task's screen.
 * Every operation asks the central policy; the engine is only told to complete a task.
 */

export interface InboxItem {
  taskId: string;
  instanceId: string;
  nodeId: string;
  team: string | null;
  claimedBy: string | null;
  dueAt: Date | null;
  slaState: 'ok' | 'warning' | 'breached';
  createdAt: Date;
  /** Key of the workflow definition and the step's label, for display. */
  workflowKey: string;
  label: string | null;
}

export interface Comment {
  id: string;
  author: string;
  body: string;
  at: Date;
}

interface TaskRow {
  id: string;
  instance_id: string;
  node_id: string;
  team_key: string | null;
  claimed_by: string | null;
  due_at: Date | null;
  sla_state: 'ok' | 'warning' | 'breached';
  created_at: Date;
  workflow_key: string;
  label: string | null;
}

const toItem = (r: TaskRow): InboxItem => ({
  taskId: r.id, instanceId: r.instance_id, nodeId: r.node_id, team: r.team_key, claimedBy: r.claimed_by,
  dueAt: r.due_at, slaState: r.sla_state, createdAt: r.created_at, workflowKey: r.workflow_key, label: r.label,
});

const OPEN = `SELECT o.*, d.key AS workflow_key,
         (SELECT n->>'label' FROM jsonb_array_elements(d.graph->'nodes') n WHERE n->>'id' = o.node_id) AS label
    FROM work.open_tasks o JOIN rt.instances i ON i.id = o.instance_id JOIN rt.definitions d ON d.id = i.definition_id`;

// Overdue first, then by due date, then oldest.
const ORDER = `ORDER BY (sla_state = 'breached') DESC, (sla_state = 'warning') DESC, due_at NULLS LAST, created_at`;

export class TaskInbox {
  private readonly policy: Policy;

  constructor(
    private readonly db: Db,
    private readonly backend: ExecutionBackend,
    private readonly screens: TaskScreenService,
  ) {
    this.policy = new Policy(db);
  }

  async mine(p: Principal): Promise<InboxItem[]> {
    const { rows } = await this.db.query<TaskRow>(`${OPEN} WHERE o.claimed_by = $1 ${ORDER}`, [p.userId]);
    return rows.map(toItem);
  }

  /** Open tasks of the user's teams, claimed or not. */
  async team(p: Principal): Promise<InboxItem[]> {
    if (!p.roles.has('task_worker')) return [];
    const { rows } = await this.db.query<TaskRow>(`${OPEN} WHERE o.team_key = ANY($1) ${ORDER}`, [[...p.teams]]);
    return rows.map(toItem);
  }

  /**
   * A new work item belongs to whoever started it: record the creator and claim the first open
   * task(s) for them, so the item appears under "my work" with no separate claim step. A first task
   * that goes to a team the creator is not in stays in that team's queue.
   */
  async claimOnStart(p: Principal, instanceId: string): Promise<string[]> {
    await this.db.query(
      'INSERT INTO work.instance_creators (instance_id, user_id) VALUES ($1, $2) ON CONFLICT (instance_id) DO NOTHING', [instanceId, p.userId]);
    const { rows } = await this.db.query<TaskRow>(`${OPEN} WHERE o.instance_id = $1 AND o.claimed_by IS NULL`, [instanceId]);
    const claimed: string[] = [];
    for (const t of rows) {
      const d = decide(p, 'task.claim', { type: 'task', id: t.id, team: t.team_key, assigneeUserId: null });
      if (!d.allow) continue;
      const r = await this.db.query('INSERT INTO work.claims (task_id, user_id) VALUES ($1, $2) ON CONFLICT (task_id) DO NOTHING', [t.id, p.userId]);
      if (!r.rowCount) continue;
      await this.audit(p, 'task.claim', t.id, { team: t.team_key, auto: 'creator' });
      claimed.push(t.id);
    }
    return claimed;
  }

  async claim(p: Principal, taskId: string): Promise<void> {
    const t = await this.authorize(p, 'task.claim', taskId);
    const r = await this.db.query(
      `INSERT INTO work.claims (task_id, user_id) VALUES ($1, $2)
       ON CONFLICT (task_id) DO UPDATE SET claimed_at = work.claims.claimed_at WHERE work.claims.user_id = EXCLUDED.user_id`,
      [taskId, p.userId],
    );
    if (!r.rowCount) throw new ConflictError('task was just claimed by someone else');
    await this.audit(p, 'task.claim', taskId, { team: t.team_key });
  }

  async release(p: Principal, taskId: string): Promise<void> {
    await this.authorize(p, 'task.claim', taskId);
    await this.db.query('DELETE FROM work.claims WHERE task_id = $1 AND user_id = $2', [taskId, p.userId]);
    await this.db.query('DELETE FROM work.task_drafts WHERE task_id = $1 AND user_id = $2', [taskId, p.userId]);
    await this.audit(p, 'task.release', taskId, {});
  }

  /** The claimant hands the task to another task worker of the same team. */
  async delegate(p: Principal, taskId: string, toUsername: string): Promise<void> {
    const t = await this.authorize(p, 'task.complete', taskId);
    if (t.claimed_by !== p.userId) throw new ConflictError('claim the task before delegating it');
    const target = await this.db.query<{ id: string }>(
      `SELECT u.id FROM iam.users u
         JOIN iam.team_members m ON m.user_id = u.id JOIN iam.teams tm ON tm.id = m.team_id AND tm.key = $2
         JOIN iam.user_roles r ON r.user_id = u.id AND r.role = 'task_worker'
        WHERE u.username = $1 AND u.active`,
      [toUsername, t.team_key],
    );
    if (!target.rowCount) throw new ValidationError(`${toUsername} is not an active task worker of ${t.team_key}`);
    await this.db.query('UPDATE work.claims SET user_id = $2, delegated_by = $3, claimed_at = now() WHERE task_id = $1 AND user_id = $3',
      [taskId, target.rows[0]!.id, p.userId]);
    await this.db.query('DELETE FROM work.task_drafts WHERE task_id = $1', [taskId]);
    await this.audit(p, 'task.delegate', taskId, { to: toUsername });
  }

  /** Administrators move a task to another team's queue (any claim is dropped). */
  async reroute(p: Principal, taskId: string, toTeam: string, reason: string): Promise<void> {
    const t = await this.load(taskId);
    await this.policy.enforce(p, 'task.reassign', { type: 'task', id: taskId, team: t.team_key });
    if (!reason.trim()) throw new ValidationError('a reason is required');
    await withTransaction(this.db, async (tx) => {
      const team = await tx.query<{ active: boolean }>('SELECT active FROM iam.teams WHERE key = $1', [toTeam]);
      if (!team.rowCount) throw new ValidationError(`unknown team "${toTeam}"`);
      if (!team.rows[0]!.active) throw new ValidationError(`team "${toTeam}" is deactivated`);
      await tx.query('DELETE FROM work.claims WHERE task_id = $1', [taskId]);
      await tx.query('DELETE FROM work.task_drafts WHERE task_id = $1', [taskId]);
      await tx.query(
        `INSERT INTO work.routing (task_id, team_key, routed_by, reason) VALUES ($1, $2, $3, $4)
         ON CONFLICT (task_id) DO UPDATE SET team_key = EXCLUDED.team_key, routed_by = EXCLUDED.routed_by, reason = EXCLUDED.reason, routed_at = now()`,
        [taskId, toTeam, p.userId, reason],
      );
    });
    await this.audit(p, 'task.reroute', taskId, { from: t.team_key, to: toTeam, reason });
  }

  async addComment(p: Principal, taskId: string, body: string): Promise<void> {
    await this.authorize(p, 'task.read', taskId);
    await this.db.query('INSERT INTO work.comments (task_id, author_id, body) VALUES ($1, $2, $3)', [taskId, p.userId, body]);
  }

  async comments(p: Principal, taskId: string): Promise<Comment[]> {
    await this.authorize(p, 'task.read', taskId);
    const { rows } = await this.db.query(
      `SELECT c.id, u.username AS author, c.body, c.created_at AS at FROM work.comments c JOIN iam.users u ON u.id = c.author_id
        WHERE c.task_id = $1 ORDER BY c.created_at, c.id`, [taskId],
    );
    return rows;
  }

  /** The task's screen as this user may see it; the claimant's own draft is laid over the values. */
  async open(p: Principal, taskId: string): Promise<ScreenProjection> {
    const t = await this.authorize(p, 'task.read', taskId);
    const projection = await this.screens.open(taskId, t.team_key!);
    if (t.claimed_by !== p.userId) return projection;
    const d = await this.db.query<{ data: Record<string, unknown>; updated_at: Date }>(
      'SELECT data, updated_at FROM work.task_drafts WHERE task_id = $1 AND user_id = $2', [taskId, p.userId]);
    if (!d.rows[0]) return projection;
    for (const f of projection.fields) {
      if (f.mode !== 'edit' || f.hidden) continue;
      const v = getPath(d.rows[0].data, f.path);
      if (v !== undefined) f.value = v;
    }
    projection.draft = { savedAt: d.rows[0].updated_at.toISOString() };
    return projection;
  }

  /** Keep what the claimant has typed so far, without validating completeness or forwarding. */
  async saveDraft(p: Principal, taskId: string, payload: Record<string, unknown>): Promise<{ savedAt: string }> {
    const t = await this.authorize(p, 'task.complete', taskId);
    if (t.claimed_by !== p.userId) throw new ConflictError('claim the task before saving a draft');
    if (JSON.stringify(payload).length > MAX_DRAFT_BYTES) throw new ValidationError('draft is too large');
    await this.screens.checkDraft(taskId, t.team_key!, payload);
    const r = await this.db.query<{ updated_at: Date }>(
      `INSERT INTO work.task_drafts (task_id, user_id, data) VALUES ($1, $2, $3)
       ON CONFLICT (task_id) DO UPDATE SET user_id = EXCLUDED.user_id, data = EXCLUDED.data, updated_at = now() RETURNING updated_at`,
      [taskId, p.userId, JSON.stringify(payload)],
    );
    return { savedAt: r.rows[0]!.updated_at.toISOString() };
  }

  async discardDraft(p: Principal, taskId: string): Promise<void> {
    await this.authorize(p, 'task.complete', taskId);
    await this.db.query('DELETE FROM work.task_drafts WHERE task_id = $1 AND user_id = $2', [taskId, p.userId]);
  }

  /** The screen of a task the user has claimed and may complete (for uploads before submitting). */
  async openClaimed(p: Principal, taskId: string): Promise<{ projection: ScreenProjection; instanceId: string }> {
    const t = await this.authorize(p, 'task.complete', taskId);
    if (t.claimed_by !== p.userId) throw new ConflictError('claim the task before attaching files');
    return { projection: await this.screens.open(taskId, t.team_key!), instanceId: t.instance_id };
  }

  /** The screen of a task the user may read, with its instance. */
  async openWithInstance(p: Principal, taskId: string): Promise<{ projection: ScreenProjection; instanceId: string; claimedBy: string | null }> {
    const t = await this.authorize(p, 'task.read', taskId);
    return { projection: await this.screens.open(taskId, t.team_key!), instanceId: t.instance_id, claimedBy: t.claimed_by };
  }

  /** Submit through the screen; only the claimant may complete. */
  async complete(p: Principal, taskId: string, payload: Record<string, unknown>) {
    const t = await this.authorize(p, 'task.complete', taskId);
    if (t.claimed_by !== p.userId) throw new ConflictError('claim the task before completing it');
    let task;
    try {
      task = await this.screens.submit(taskId, p.username, t.team_key!, payload);
    } catch (err) {
      // AT-04: writing a field this team may only read (or not see) is a permission denial, not a typo.
      const forbidden = err instanceof SubmissionRejected ? err.errors.filter((e) => e.code === 'forbidden').map((e) => e.path) : [];
      if (forbidden.length) {
        await this.db.query(
          `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, reason, data)
           VALUES ($1, $2, 'task.complete', 'task', $3, 'deny', 'field not writable for this team', $4)`,
          [p.userId, p.subject, taskId, { team: t.team_key, fields: forbidden }],
        );
      }
      throw err;
    }
    await this.db.query('DELETE FROM work.task_drafts WHERE task_id = $1', [taskId]);
    await this.audit(p, 'task.complete', taskId, {});
    return task;
  }

  private async load(taskId: string): Promise<TaskRow> {
    const { rows } = await this.db.query<TaskRow>('SELECT * FROM work.open_tasks WHERE id = $1', [taskId]);
    if (!rows[0]) {
      const any = await this.db.query('SELECT status FROM rt.tasks WHERE id = $1', [taskId]);
      if (any.rowCount) throw new ConflictError(`task ${taskId} is ${any.rows[0].status}`);
      throw new NotFoundError(`task ${taskId} not found`);
    }
    return rows[0];
  }

  private async authorize(p: Principal, action: Action, taskId: string): Promise<TaskRow> {
    const t = await this.load(taskId);
    await this.policy.enforce(p, action, { type: 'task', id: taskId, team: t.team_key, assigneeUserId: t.claimed_by });
    return t;
  }

  private async audit(p: Principal, action: string, taskId: string, data: Record<string, unknown>) {
    await this.db.query(
      `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, 'task', $4, 'info', $5)`,
      [p.userId, p.subject, action, taskId, data],
    );
  }
}
