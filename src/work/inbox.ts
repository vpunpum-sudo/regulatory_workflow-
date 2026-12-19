import { withTransaction, type Db } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { ForbiddenError, Policy, decide, type Action } from '../iam/policy.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import { SubmissionRejected, type TaskScreenService } from '../ui/task-screens.js';
import { getPath } from '../ui/screen.js';
import { flowOf } from '../ops/service.js';
import type { WorkflowGraph } from '../runtime/types.js';
import type { ScreenProjection } from '../ui/types.js';

const MAX_DRAFT_BYTES = 256 * 1024;
const MAX_BULK = 100;
export const BULK_ACTIONS = ['claim', 'release', 'delegate', 'reroute'] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];
export interface BulkResult { taskId: string; ok: boolean; error?: string }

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
  /** When the step reached this team's queue (the work was sent). */
  createdAt: Date;
  /** When the current holder accepted it, and their username; null while it waits in the queue. */
  claimedAt: Date | null;
  claimedByName: string | null;
  /** Key of the workflow definition and the step's label, for display. */
  workflowKey: string;
  label: string | null;
  /** Why the viewer cannot delete this work item, or null when they can (see TaskInbox.deleteBlock). */
  deleteBlock: DeleteBlock | null;
}

/** not_creator: someone else started it. not_in_box: it is not claimed by the viewer. forwarded: a step was already submitted. */
export type DeleteBlock = 'not_creator' | 'not_in_box' | 'forwarded';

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
  claimed_at: Date | null;
  claimed_by_name: string | null;
  workflow_key: string;
  label: string | null;
}

const toItem = (r: TaskRow, deleteBlock: DeleteBlock | null): InboxItem => ({
  taskId: r.id, instanceId: r.instance_id, nodeId: r.node_id, team: r.team_key, claimedBy: r.claimed_by,
  dueAt: r.due_at, slaState: r.sla_state, createdAt: r.created_at, claimedAt: r.claimed_at ?? null, claimedByName: r.claimed_by_name ?? null, workflowKey: r.workflow_key, label: r.label, deleteBlock,
});

const OPEN = `SELECT o.*, d.key AS workflow_key, cu.username AS claimed_by_name,
         (SELECT n->>'label' FROM jsonb_array_elements(d.graph->'nodes') n WHERE n->>'id' = o.node_id) AS label
    FROM work.open_tasks o JOIN rt.instances i ON i.id = o.instance_id JOIN rt.definitions d ON d.id = i.definition_id
    LEFT JOIN iam.users cu ON cu.id = o.claimed_by`;

// Overdue first, then by due date, then oldest.
const ORDER = `ORDER BY (sla_state = 'breached') DESC, (sla_state = 'warning') DESC, due_at NULLS LAST, created_at`;

function deleteBlockOf(p: Principal, t: TaskRow, f: { creator: string | null; forwarded: boolean } | undefined): DeleteBlock | null {
  if (!f || f.creator !== p.userId) return 'not_creator';
  if (f.forwarded) return 'forwarded';
  return t.claimed_by === p.userId ? null : 'not_in_box';
}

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
    return this.withDeleteState(p, rows);
  }

  /** Open tasks of the user's teams, claimed or not. */
  async team(p: Principal): Promise<InboxItem[]> {
    // Platform admin covers every role (the policy allows it), so an admin who is in a team sees that team's queue too.
    if (!p.roles.has('task_worker') && !p.roles.has('platform_admin')) return [];
    if (p.roles.has('ai_service')) return [];
    const { rows } = await this.db.query<TaskRow>(`${OPEN} WHERE o.team_key = ANY($1) ${ORDER}`, [[...p.teams]]);
    return this.withDeleteState(p, rows);
  }

  private async withDeleteState(p: Principal, rows: TaskRow[]): Promise<InboxItem[]> {
    if (!rows.length) return [];
    const { rows: facts } = await this.db.query<{ instance_id: string; creator: string | null; forwarded: boolean }>(
      `SELECT i.id AS instance_id, c.user_id AS creator,
              EXISTS (SELECT 1 FROM rt.tasks t WHERE t.instance_id = i.id AND t.status = 'completed') AS forwarded
         FROM rt.instances i LEFT JOIN work.instance_creators c ON c.instance_id = i.id WHERE i.id = ANY($1)`,
      [[...new Set(rows.map((r) => r.instance_id))]],
    );
    const byInstance = new Map(facts.map((f) => [f.instance_id, f]));
    return rows.map((r) => toItem(r, deleteBlockOf(p, r, byInstance.get(r.instance_id))));
  }

  /**
   * The creator may delete a work item only while it still sits in their own box: they started it,
   * they hold the open task, and no step has been submitted forward yet. Deleting cancels the
   * instance (history and audit stay), and a reason is required.
   */
  async deleteWork(p: Principal, taskId: string, reason: string): Promise<void> {
    const t = await this.authorize(p, 'task.read', taskId);
    const why = reason.trim();
    const [item] = await this.withDeleteState(p, [t]);
    if (item!.deleteBlock) throw new ConflictError(`this work item cannot be deleted (${item!.deleteBlock})`);
    if (!why) throw new ValidationError('a reason is required');
    if (why.length > 1000) throw new ValidationError('the reason is too long');
    await this.backend.cancel(t.instance_id, p.username, `deleted by creator: ${why}`);
    await this.db.query('DELETE FROM work.task_drafts WHERE task_id = $1', [taskId]);
    await this.audit(p, 'task.delete', taskId, { instanceId: t.instance_id, node: t.node_id, reason: why });
  }

  /** Where this work item is in its workflow: the flow drawn for the instance (names and shapes only). */
  async flow(p: Principal, taskId: string) {
    const t = await this.authorize(p, 'task.read', taskId);
    const [inst, history, def] = await Promise.all([
      this.backend.getInstance(t.instance_id),
      this.backend.history(t.instance_id),
      this.db.query<{ graph: WorkflowGraph }>(
        'SELECT d.graph FROM rt.instances i JOIN rt.definitions d ON d.id = i.definition_id WHERE i.id = $1', [t.instance_id]),
    ]);
    return flowOf(def.rows[0]!.graph, inst.activeNodes, history);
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
    // Work handed over while the user is away would only bounce back, so say so instead of accepting it.
    const away = await this.db.query('SELECT 1 FROM work.out_of_office WHERE user_id = $1 AND starts_at <= now() AND ends_at > now()', [p.userId]);
    if (away.rowCount) throw new ConflictError('you are marked out of office; cancel the absence before accepting work');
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

  /**
   * Apply one action to several tasks (task queue, select-many). Each task goes through the same
   * single-task method, so the same permission checks and audit rows apply; one task failing does not
   * stop the rest, and the answer says which succeeded.
   */
  async bulk(p: Principal, action: BulkAction, taskIds: string[], opts: { username?: string; team?: string; reason?: string } = {}): Promise<BulkResult[]> {
    const ids = [...new Set(taskIds)];
    if (!ids.length) throw new ValidationError('select at least one task');
    if (ids.length > MAX_BULK) throw new ValidationError(`at most ${MAX_BULK} tasks at a time`);
    if (!BULK_ACTIONS.includes(action)) throw new ValidationError(`unknown action "${action}"`);
    if (action === 'delegate' && !opts.username?.trim()) throw new ValidationError('a username is required');
    if (action === 'reroute' && (!opts.team?.trim() || !opts.reason?.trim())) throw new ValidationError('a team and a reason are required');
    const results: BulkResult[] = [];
    for (const taskId of ids) {
      try {
        if (action === 'claim') await this.claim(p, taskId);
        else if (action === 'release') await this.release(p, taskId);
        else if (action === 'delegate') await this.delegate(p, taskId, opts.username!.trim());
        else await this.reroute(p, taskId, opts.team!.trim(), opts.reason!);
        results.push({ taskId, ok: true });
      } catch (err) {
        if (!(err instanceof ForbiddenError || err instanceof ConflictError || err instanceof NotFoundError || err instanceof ValidationError)) throw err;
        results.push({ taskId, ok: false, error: err.message });
      }
    }
    return results;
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
