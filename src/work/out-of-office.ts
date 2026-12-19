import { withTransaction, type Db } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy } from '../iam/policy.js';

/**
 * Out of office. A user (or an administrator for them) records a period away and, optionally, a
 * colleague to cover. While the period is running, every open task the user holds is handed to the
 * colleague (when that colleague is an active task worker of the task's team and not away
 * themselves) or returned to the team queue. Same runOnce() contract as the other workers, so
 * WorkerRunner can drive it; setting an absence that has already started also hands over at once.
 */

export interface OutOfOffice {
  username: string;
  startsAt: Date;
  endsAt: Date;
  delegate: string | null;
  note: string | null;
  /** The period is running now. */
  active: boolean;
}

const MAX_NOTE = 500;
const SELECT = `SELECT u.username, o.starts_at, o.ends_at, o.note, d.username AS delegate,
                       (o.starts_at <= now() AND o.ends_at > now()) AS active
                  FROM work.out_of_office o JOIN iam.users u ON u.id = o.user_id LEFT JOIN iam.users d ON d.id = o.delegate_id`;
const ORDER = 'ORDER BY o.starts_at';

export class OutOfOfficeService {
  private readonly policy: Policy;
  constructor(private readonly db: Db) { this.policy = new Policy(db); }

  async get(p: Principal, username?: string): Promise<OutOfOffice | null> {
    const target = await this.target(p, username);
    const { rows } = await this.db.query(`${SELECT} WHERE o.user_id = $1 ${ORDER}`, [target.id]);
    return rows[0] ? toOoo(rows[0]) : null;
  }

  /** Absences of the people in the caller's teams, so colleagues can see who is away. */
  async team(p: Principal): Promise<OutOfOffice[]> {
    const { rows } = await this.db.query(
      `${SELECT} WHERE o.ends_at > now() AND EXISTS (
          SELECT 1 FROM iam.team_members m JOIN iam.teams t ON t.id = m.team_id
           WHERE m.user_id = o.user_id AND t.key = ANY($1)) ${ORDER}`,
      [[...p.teams]],
    );
    return rows.map(toOoo);
  }

  async set(p: Principal, input: { startsAt: string; endsAt: string; delegate?: string | null; note?: string | null; username?: string }): Promise<OutOfOffice> {
    const target = await this.target(p, input.username);
    const startsAt = parseTime(input.startsAt, 'startsAt');
    const endsAt = parseTime(input.endsAt, 'endsAt');
    if (endsAt <= startsAt) throw new ValidationError('the end must be after the start');
    if (endsAt.getTime() <= Date.now()) throw new ValidationError('the end must be in the future');
    const note = input.note?.trim() || null;
    if (note && note.length > MAX_NOTE) throw new ValidationError('the note is too long');
    let delegateId: string | null = null;
    const delegate = input.delegate?.trim();
    if (delegate) {
      if (delegate === target.username) throw new ValidationError('choose someone other than the person who is away');
      const d = await this.db.query<{ id: string }>(
        `SELECT u.id FROM iam.users u JOIN iam.user_roles r ON r.user_id = u.id AND r.role = 'task_worker'
          WHERE u.username = $1 AND u.active
            AND EXISTS (SELECT 1 FROM iam.team_members a JOIN iam.team_members b ON b.team_id = a.team_id
                         WHERE a.user_id = u.id AND b.user_id = $2)`,
        [delegate, target.id]);
      if (!d.rowCount) throw new ValidationError(`${delegate} is not an active task worker in a team of ${target.username}`);
      delegateId = d.rows[0]!.id;
    }
    await this.db.query(
      `INSERT INTO work.out_of_office (user_id, starts_at, ends_at, delegate_id, note, set_by) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id) DO UPDATE SET starts_at = EXCLUDED.starts_at, ends_at = EXCLUDED.ends_at,
         delegate_id = EXCLUDED.delegate_id, note = EXCLUDED.note, set_by = EXCLUDED.set_by, created_at = now()`,
      [target.id, startsAt, endsAt, delegateId, note, p.userId]);
    await this.audit(p, 'ooo.set', target.id, { user: target.username, startsAt, endsAt, delegate: delegate || null });
    await this.runOnce();
    const out = await this.get(p, target.username);
    return out!;
  }

  async cancel(p: Principal, username?: string): Promise<void> {
    const target = await this.target(p, username);
    const r = await this.db.query('DELETE FROM work.out_of_office WHERE user_id = $1', [target.id]);
    if (!r.rowCount) throw new NotFoundError('no absence is recorded');
    await this.audit(p, 'ooo.cancel', target.id, { user: target.username });
  }

  /** Is this user away right now? (Used to stop an absent user from accepting new work.) */
  async isAway(userId: string): Promise<boolean> {
    const r = await this.db.query('SELECT 1 FROM work.out_of_office WHERE user_id = $1 AND starts_at <= now() AND ends_at > now()', [userId]);
    return !!r.rowCount;
  }

  /** Hand over what absent users hold, and drop absences that have ended. Returns the number of tasks moved. */
  async runOnce(): Promise<number> {
    return withTransaction(this.db, async (tx) => {
      await tx.query(`DELETE FROM work.out_of_office WHERE ends_at <= now() - interval '7 days'`);
      const held = await tx.query<{ task_id: string; user_id: string; username: string; team_key: string; delegate_id: string | null; delegate_name: string | null; delegate_ok: boolean }>(
        `SELECT c.task_id, c.user_id, u.username, o.team_key, a.delegate_id, du.username AS delegate_name,
                (a.delegate_id IS NOT NULL AND du.active
                  AND EXISTS (SELECT 1 FROM iam.user_roles r WHERE r.user_id = a.delegate_id AND r.role = 'task_worker')
                  AND EXISTS (SELECT 1 FROM iam.team_members m JOIN iam.teams tm ON tm.id = m.team_id
                               WHERE m.user_id = a.delegate_id AND tm.key = o.team_key)
                  AND NOT EXISTS (SELECT 1 FROM work.out_of_office x WHERE x.user_id = a.delegate_id AND x.starts_at <= now() AND x.ends_at > now())
                ) AS delegate_ok
           FROM work.claims c
           JOIN work.out_of_office a ON a.user_id = c.user_id AND a.starts_at <= now() AND a.ends_at > now()
           JOIN work.open_tasks o ON o.id = c.task_id
           JOIN iam.users u ON u.id = c.user_id
           LEFT JOIN iam.users du ON du.id = a.delegate_id
          ORDER BY c.task_id
          FOR UPDATE OF c SKIP LOCKED`,
      );
      for (const h of held.rows) {
        if (h.delegate_ok) {
          await tx.query('UPDATE work.claims SET user_id = $2, delegated_by = $3, claimed_at = now() WHERE task_id = $1', [h.task_id, h.delegate_id, h.user_id]);
        } else {
          await tx.query('DELETE FROM work.claims WHERE task_id = $1', [h.task_id]);
        }
        await tx.query('DELETE FROM work.task_drafts WHERE task_id = $1', [h.task_id]);
        await tx.query(
          `INSERT INTO audit.log (actor_subject, action, resource_type, resource_id, decision, reason, data)
           VALUES ('system', 'task.ooo_handover', 'task', $1, 'info', 'out of office', $2)`,
          [h.task_id, JSON.stringify({ from: h.username, to: h.delegate_ok ? h.delegate_name : null, team: h.team_key })]);
      }
      return held.rowCount ?? 0;
    });
  }

  /** Yourself, or another user when you hold task.reassign (administrators). */
  private async target(p: Principal, username?: string): Promise<{ id: string; username: string }> {
    if (!username || username === p.username) {
      if (!p.roles.has('task_worker') && !p.roles.has('platform_admin')) throw new ConflictError('only task workers can set an absence');
      return { id: p.userId, username: p.username };
    }
    await this.policy.enforce(p, 'task.reassign', { type: 'user', id: username });
    const r = await this.db.query<{ id: string; username: string }>('SELECT id, username FROM iam.users WHERE username = $1 AND active', [username]);
    if (!r.rowCount) throw new NotFoundError(`user ${username} not found`);
    return r.rows[0]!;
  }

  private async audit(p: Principal, action: string, id: string, data: Record<string, unknown>) {
    await this.db.query(
      `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, 'user', $4, 'info', $5)`,
      [p.userId, p.subject, action, id, JSON.stringify(data)]);
  }
}

function parseTime(v: unknown, name: string): Date {
  const d = typeof v === 'string' ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) throw new ValidationError(`${name} must be a date and time`);
  return d;
}

function toOoo(r: any): OutOfOffice {
  return { username: r.username, startsAt: r.starts_at, endsAt: r.ends_at, delegate: r.delegate ?? null, note: r.note ?? null, active: r.active };
}
