import type { Db } from '../db/pool.js';
import type { Principal } from './directory.js';

/**
 * Central policy check (ARCHITECTURE §8, R7). Every API endpoint asks here; nothing decides
 * access on its own. Deny by default. Decisions are written to the append-only audit log:
 * every deny, and every allow of a privileged action.
 */

export type Action =
  | 'workflow.read' | 'workflow.edit' | 'workflow.publish'
  | 'task.read' | 'task.claim' | 'task.complete' | 'task.reassign'
  | 'instance.start'
  | 'data.read' | 'data.manage'
  | 'integration.read' | 'integration.manage' | 'integration.admin'
  | 'ops.read' | 'ops.manage'
  | 'iam.manage' | 'audit.read';

export interface Resource {
  type: string;
  id?: string;
  /** Team that owns or is assigned the resource (tasks: assignee team; artifacts: owner team). */
  team?: string | null;
  /** User directly assigned (claimed task). */
  assigneeUserId?: string | null;
  /** User who authored the change being approved (separation of duties). */
  authorUserId?: string | null;
  /** Org unit (key) the resource belongs to: a workflow, screen or instance (ADR-008, AT-31). */
  orgUnit?: string | null;
}

/** Actions that stay inside the resource's org unit: one unit cannot change or run another's work. */
const ORG_SCOPED = new Set<Action>(['data.read', 'workflow.edit', 'workflow.publish', 'instance.start', 'ops.read', 'ops.manage']);

export interface Decision {
  allow: boolean;
  reason: string;
  /** Allowed only because the caller is platform_admin without the change_approver role (audited as adminOverride). */
  adminOverride?: boolean;
}

const PRIVILEGED = new Set<Action>(['workflow.publish', 'task.reassign', 'iam.manage', 'audit.read', 'integration.manage', 'integration.admin', 'ops.manage']);

/** Platform settings that change a decision (iam.platform_settings, migration 023). */
export interface PolicySettings {
  /** A change approver may approve a change they submitted themselves. Audited as selfApproved. */
  allowSelfApproval?: boolean;
}

export function decide(p: Principal, action: Action, r: Resource, settings: PolicySettings = {}): Decision {
  const has = (role: Parameters<Principal['roles']['has']>[0]) => p.roles.has(role);
  // The AI Service identity proposes; it never changes or publishes anything, whatever else it holds.
  if (has('ai_service') && action !== 'workflow.read') return { allow: false, reason: 'ai_service identity may only read' };
  if (has('platform_admin') && action !== 'workflow.publish') return { allow: true, reason: 'platform_admin' };
  // Publish is the one action admin does not skip: the author rule below still applies, but an admin needs no change_approver role.
  const adminPublish = has('platform_admin') && action === 'workflow.publish' && !has('change_approver');
  if (r.orgUnit && ORG_SCOPED.has(action) && !p.orgUnits.has(r.orgUnit) && !has('platform_admin')) {
    return { allow: false, reason: `outside org unit ${r.orgUnit}` };
  }
  switch (action) {
    case 'workflow.read':
      return has('workflow_designer') || has('change_approver')
        ? { allow: true, reason: 'designer or approver' } : { allow: false, reason: 'needs workflow_designer or change_approver' };
    case 'workflow.edit':
      return has('workflow_designer') ? { allow: true, reason: 'workflow_designer' } : { allow: false, reason: 'needs workflow_designer' };
    case 'workflow.publish':
      if (!has('change_approver') && !adminPublish) return { allow: false, reason: 'needs change_approver' };
      if (r.authorUserId && r.authorUserId === p.userId) {
        return settings.allowSelfApproval
          ? { allow: true, reason: 'change_approver, self-approval allowed by platform setting', adminOverride: adminPublish }
          : { allow: false, reason: 'separation of duties: author cannot approve own change' };
      }
      return adminPublish
        ? { allow: true, reason: 'platform_admin override, not the author', adminOverride: true }
        : { allow: true, reason: 'change_approver, not the author' };
    case 'task.read':
    case 'task.claim':
    case 'task.complete': {
      if (!has('task_worker')) return { allow: false, reason: 'needs task_worker' };
      if (r.assigneeUserId) {
        return r.assigneeUserId === p.userId
          ? { allow: true, reason: 'assigned to user' }
          : action === 'task.read' && r.team && p.teams.has(r.team)
            ? { allow: true, reason: 'member of assigned team' }
            : { allow: false, reason: 'task is claimed by another user' };
      }
      if (r.team && p.teams.has(r.team)) return { allow: true, reason: `member of ${r.team}` };
      return { allow: false, reason: r.team ? `not a member of ${r.team}` : 'task has no assignee team' };
    }
    case 'data.read':
      return has('workflow_designer') || has('change_approver')
        ? { allow: true, reason: 'designer or approver' } : { allow: false, reason: 'needs workflow_designer or change_approver' };
    case 'data.manage':
      // Shared data belongs to a team: a designer may change only what their team owns.
      if (!has('workflow_designer')) return { allow: false, reason: 'needs workflow_designer' };
      if (r.team && !p.teams.has(r.team)) return { allow: false, reason: `owned by ${r.team}` };
      return { allow: true, reason: r.team ? `workflow_designer in ${r.team}` : 'workflow_designer' };
    case 'integration.read':
      return has('workflow_designer') || has('change_approver')
        ? { allow: true, reason: 'designer or approver' } : { allow: false, reason: 'needs workflow_designer or change_approver' };
    case 'integration.manage':
      // Connectors and secrets belong to a team, like shared data.
      if (!has('workflow_designer')) return { allow: false, reason: 'needs workflow_designer' };
      if (r.team && !p.teams.has(r.team)) return { allow: false, reason: `owned by ${r.team}` };
      return { allow: true, reason: r.team ? `workflow_designer in ${r.team}` : 'workflow_designer' };
    case 'ops.read':
    case 'ops.manage':
      // Process Owner: dashboard and exceptions of the workflows their teams own (FR-EXC-04).
      if (!has('process_owner')) return { allow: false, reason: 'needs process_owner or platform_admin' };
      // A workflow with no owner team is operated by the process owners of its org unit.
      if (!r.team) return r.orgUnit && p.orgUnits.has(r.orgUnit) ? { allow: true, reason: `process_owner of ${r.orgUnit}` } : { allow: false, reason: 'workflow has no owner team' };
      return p.teams.has(r.team) ? { allow: true, reason: `process_owner of ${r.team}` } : { allow: false, reason: `owned by ${r.team}` };
    case 'instance.start':
      return has('task_worker') ? { allow: true, reason: 'task_worker' } : { allow: false, reason: 'needs task_worker' };
    case 'audit.read':
      // Auditor: reads the audit log and its hash chain, nothing else (REQUIREMENTS §1).
      return has('auditor') ? { allow: true, reason: 'auditor' } : { allow: false, reason: 'needs auditor or platform_admin' };
    case 'task.reassign':
    case 'integration.admin':
    case 'iam.manage':
      return { allow: false, reason: 'needs platform_admin' };
  }
}

export class Policy {
  constructor(private readonly db: Db) {}

  /** Decide and audit. Returns the decision; use `enforce` to throw on deny. */
  async check(p: Principal, action: Action, r: Resource): Promise<Decision> {
    const selfApproval = action === 'workflow.publish' && !!r.authorUserId && r.authorUserId === p.userId;
    const d = decide(p, action, r, selfApproval ? { allowSelfApproval: await selfApprovalAllowed(this.db) } : {});
    const selfApproved = selfApproval && d.allow;
    if (!d.allow || PRIVILEGED.has(action)) {
      await this.db.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, reason, data)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [p.userId, p.subject, action, r.type, r.id ?? null, d.allow ? 'allow' : 'deny', d.reason, { team: r.team ?? null, ...(r.orgUnit ? { orgUnit: r.orgUnit } : {}), ...(selfApproved ? { selfApproved: true } : {}), ...(d.allow && d.adminOverride ? { adminOverride: true } : {}) }],
      );
    }
    return d;
  }

  async enforce(p: Principal, action: Action, r: Resource): Promise<void> {
    const d = await this.check(p, action, r);
    if (!d.allow) throw new ForbiddenError(`${action} on ${r.type}${r.id ? ` ${r.id}` : ''} denied: ${d.reason}`);
  }
}

/** Whether a change approver may approve their own change (platform setting, default on). */
export async function selfApprovalAllowed(db: Db): Promise<boolean> {
  const { rows } = await db.query<{ allowed: boolean }>('SELECT iam.self_approval_allowed() AS allowed');
  return rows[0]?.allowed === true;
}

export async function setSelfApprovalAllowed(db: Db, by: string, allowed: boolean): Promise<void> {
  await db.query(
    `INSERT INTO iam.platform_settings (key, value, updated_by, updated_at) VALUES ('allow_self_approval', $1, $2, now())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [JSON.stringify(allowed), by],
  );
}

export class ForbiddenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ForbiddenError';
  }
}
