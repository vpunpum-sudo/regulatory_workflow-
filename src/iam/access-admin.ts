import { withTransaction, type Db, type Tx } from '../db/pool.js';
import { ConflictError, ValidationError } from '../engine/errors.js';
import { ROLES, type Role } from './directory.js';

/**
 * Who may sign in, and with which teams and roles (central-IdP deployments, AUTH_MODE=oidc).
 * The IdP proves who a person is; this list decides whether they may enter. Revoking also
 * deactivates the user, so a sign-in already in progress stops at the next token check.
 */
export interface AccessRow {
  email: string | null;
  userId: string | null;
  name: string | null;
  allowed: boolean;
  bootstrap: boolean;
  active: boolean;
  note: string | null;
  lastLogin: string | null;
  roles: string[];
  teams: string[];
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const normalizeEmail = (v: string): string => {
  const e = v.trim().toLowerCase();
  if (e.length > 254 || !EMAIL.test(e)) throw new ValidationError('e-mail is not valid');
  return e;
};

/** Placeholder subject of a user created before their first sign-in; replaced by the IdP's "sub" at that sign-in. */
export const pendingSubject = (email: string): string => `pending:${email.toLowerCase()}`;

/**
 * Makes sure an allowed e-mail has a user row, so teams and roles can be set and team notifications
 * reach the person before they ever sign in. A person who already has a user row is left alone.
 */
export async function ensurePendingUser(tx: Tx | Db, email: string): Promise<void> {
  const e = email.toLowerCase();
  await tx.query(
    `INSERT INTO iam.users (subject, username, email)
     SELECT $1, $2, $2 WHERE NOT EXISTS (SELECT 1 FROM iam.users WHERE lower(email) = $2)
     ON CONFLICT (subject) DO NOTHING`, [pendingSubject(e), e]);
}

export class AccessAdmin {
  private readonly bootstrap: ReadonlySet<string>;
  constructor(private readonly db: Db, bootstrapAdmins: readonly string[] = []) {
    this.bootstrap = new Set(bootstrapAdmins.map((e) => e.toLowerCase()));
  }

  async isAllowed(email: string | null): Promise<boolean> {
    if (!email) return false;
    const e = email.toLowerCase();
    if (this.bootstrap.has(e)) return true;
    return (await this.db.query('SELECT 1 FROM iam.allowed_users WHERE email = $1', [e])).rowCount! > 0;
  }

  async list(): Promise<AccessRow[]> {
    const { rows } = await this.db.query(
      `SELECT lower(coalesce(u.email, a.email)) AS email, u.id AS "userId", u.display_name AS name,
              a.email IS NOT NULL AS allowed, coalesce(u.active, true) AS active, a.note,
              u.last_login_at AS "lastLogin",
              coalesce((SELECT array_agg(r.role ORDER BY r.role) FROM iam.user_roles r WHERE r.user_id = u.id), '{}') AS roles,
              coalesce((SELECT array_agg(t.key ORDER BY t.key) FROM iam.team_members m JOIN iam.teams t ON t.id = m.team_id WHERE m.user_id = u.id), '{}') AS teams
         FROM iam.allowed_users a FULL JOIN iam.users u ON lower(u.email) = a.email
        ORDER BY 1`);
    return rows.map((r) => ({ ...r, bootstrap: r.email ? this.bootstrap.has(r.email) : false }));
  }

  async allow(actorId: string, email: string, note: string | null): Promise<string> {
    const e = normalizeEmail(email);
    await withTransaction(this.db, async (tx) => {
      await tx.query(
        `INSERT INTO iam.allowed_users (email, note, added_by) VALUES ($1, $2, $3)
         ON CONFLICT (email) DO UPDATE SET note = EXCLUDED.note`, [e, note, actorId]);
      await tx.query('UPDATE iam.users SET active = true WHERE lower(email) = $1', [e]);
      await ensurePendingUser(tx, e);
    });
    return e;
  }

  async revoke(actorId: string, email: string): Promise<string> {
    const e = normalizeEmail(email);
    if (this.bootstrap.has(e)) throw new ConflictError('a bootstrap administrator cannot be revoked here (BOOTSTRAP_ADMINS)');
    const self = await this.db.query('SELECT 1 FROM iam.users WHERE id = $1 AND lower(email) = $2', [actorId, e]);
    if (self.rowCount) throw new ConflictError('you cannot revoke your own access');
    await withTransaction(this.db, async (tx) => {
      await tx.query('DELETE FROM iam.allowed_users WHERE email = $1', [e]);
      await tx.query('UPDATE iam.users SET active = false WHERE lower(email) = $1', [e]);
    });
    return e;
  }

  async setRoles(actorId: string, userId: string, roles: string[]): Promise<Role[]> {
    const wanted = [...new Set(roles)].sort();
    const bad = wanted.filter((r) => !(ROLES as readonly string[]).includes(r));
    if (bad.length) throw new ValidationError(`unknown role: ${bad.join(', ')}`);
    if (actorId === userId && !wanted.includes('platform_admin')) throw new ConflictError('you cannot remove your own platform_admin role');
    await withTransaction(this.db, async (tx) => {
      if (!(await tx.query('SELECT 1 FROM iam.users WHERE id = $1', [userId])).rowCount) throw new ValidationError('unknown user');
      await tx.query('DELETE FROM iam.user_roles WHERE user_id = $1 AND NOT (role = ANY($2))', [userId, wanted]);
      for (const r of wanted) await tx.query('INSERT INTO iam.user_roles (user_id, role) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, r]);
    });
    return wanted as Role[];
  }

  async setTeams(userId: string, teams: string[]): Promise<string[]> {
    const wanted = [...new Set(teams)].sort();
    await withTransaction(this.db, async (tx) => {
      if (!(await tx.query('SELECT 1 FROM iam.users WHERE id = $1', [userId])).rowCount) throw new ValidationError('unknown user');
      const known = await tx.query<{ id: string; key: string; active: boolean; member: boolean }>(
        `SELECT t.id, t.key, t.active, EXISTS (SELECT 1 FROM iam.team_members m WHERE m.team_id = t.id AND m.user_id = $2) AS member
           FROM iam.teams t WHERE t.key = ANY($1)`, [wanted, userId]);
      const missing = wanted.filter((k) => !known.rows.some((t) => t.key === k));
      if (missing.length) throw new ValidationError(`unknown team: ${missing.join(', ')}`);
      // Someone already in a deactivated team keeps it; nobody new joins one.
      const closed = known.rows.filter((t) => !t.active && !t.member).map((t) => t.key).sort();
      if (closed.length) throw new ValidationError(`team deactivated: ${closed.join(', ')}`);
      await tx.query('DELETE FROM iam.team_members WHERE user_id = $1 AND NOT (team_id = ANY($2))', [userId, known.rows.map((t) => t.id)]);
      for (const t of known.rows) await tx.query('INSERT INTO iam.team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.id, userId]);
    });
    return wanted;
  }
}
