import { withTransaction, type Db, type Tx } from '../db/pool.js';
import { AuthenticationError, type IdentityClaims } from './oidc.js';

/**
 * The platform's view of a signed-in user. Built from the IdP's claims on every login:
 * the IdP decides groups and roles, the platform keeps a local copy for joins and audit.
 */

/** ai_service: the AI Service's own identity. It may read designs, never edit or publish them (AT-26). */
export const ROLES = ['platform_admin', 'workflow_designer', 'change_approver', 'task_worker', 'ai_service', 'process_owner', 'auditor'] as const;
export type Role = (typeof ROLES)[number];

export interface Principal {
  userId: string;
  subject: string;
  username: string;
  roles: ReadonlySet<Role>;
  /** Team keys the user belongs to. */
  teams: ReadonlySet<string>;
  /** Org units of those teams. */
  orgUnits: ReadonlySet<string>;
}

/** Group paths that name a team: "/org/<team_key>". Other groups are ignored. */
export function teamKeysFromGroups(groups: string[]): string[] {
  return [...new Set(groups.flatMap((g) => /^\/org\/([a-z][a-z0-9_]{0,62})$/.exec(g)?.[1] ?? []))].sort();
}

export class Directory {
  /** bootstrapAdmins: e-mail addresses that always hold platform_admin (first administrator of a new installation). */
  constructor(private readonly db: Db, private readonly bootstrapAdmins: readonly string[] = []) {}

  async ensureOrgUnit(key: string, name: string, parentKey?: string): Promise<string> {
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO iam.org_units (key, name, parent_id)
       VALUES ($1, $2, (SELECT id FROM iam.org_units WHERE key = $3))
       ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
      [key, name, parentKey ?? null],
    );
    return rows[0]!.id;
  }

  async ensureTeam(key: string, name: string, orgUnitKey: string): Promise<string> {
    const { rows } = await this.db.query<{ id: string }>(
      `INSERT INTO iam.teams (key, name, org_unit_id)
       VALUES ($1, $2, (SELECT id FROM iam.org_units WHERE key = $3))
       ON CONFLICT (key) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
      [key, name, orgUnitKey],
    );
    return rows[0]!.id;
  }

  /**
   * Just-in-time provisioning and sync on login. Teams must already exist in the platform; a
   * group for an unknown team is reported, not created, so the IdP cannot invent org structure.
   */
  async signIn(claims: IdentityClaims): Promise<{ principal: Principal; unknownTeams: string[] }> {
    const result = await withTransaction(this.db, async (tx) => {
      // A user the administrator allowed before their first sign-in is bound to the real IdP subject here.
      if (claims.email) {
        await tx.query(
          `UPDATE iam.users SET subject = $1 WHERE subject = $2
              AND NOT EXISTS (SELECT 1 FROM iam.users WHERE subject = $1)`,
          [claims.subject, `pending:${claims.email.toLowerCase()}`]);
      }
      const { rows } = await tx.query<{ id: string; active: boolean }>(
        `INSERT INTO iam.users (subject, username, email, display_name, last_login_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (subject) DO UPDATE SET username = EXCLUDED.username, email = EXCLUDED.email,
           display_name = EXCLUDED.display_name, last_login_at = now()
         RETURNING id, active`,
        [claims.subject, claims.username, claims.email, claims.name],
      );
      const user = rows[0]!;
      const wantedTeams = teamKeysFromGroups(claims.groups);
      let known: { rows: { id: string; key: string }[] } = { rows: [] };
      let roles: Role[] = [];
      if (!claims.managedLocally) {
        known = await tx.query<{ id: string; key: string }>('SELECT id, key FROM iam.teams WHERE key = ANY($1)', [wantedTeams]);
        await tx.query('DELETE FROM iam.team_members WHERE user_id = $1 AND NOT (team_id = ANY($2))', [user.id, known.rows.map((t) => t.id)]);
        for (const t of known.rows) {
          await tx.query('INSERT INTO iam.team_members (team_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [t.id, user.id]);
        }
        roles = claims.roles.filter((r): r is Role => (ROLES as readonly string[]).includes(r));
        await tx.query('DELETE FROM iam.user_roles WHERE user_id = $1 AND NOT (role = ANY($2))', [user.id, roles]);
        for (const r of roles) await tx.query('INSERT INTO iam.user_roles (user_id, role) VALUES ($1, $2) ON CONFLICT DO NOTHING', [user.id, r]);
      }
      if (claims.email && this.bootstrapAdmins.includes(claims.email.toLowerCase())) {
        await tx.query(`INSERT INTO iam.user_roles (user_id, role) VALUES ($1, 'platform_admin') ON CONFLICT DO NOTHING`, [user.id]);
      }
      const unknownTeams = claims.managedLocally ? [] : wantedTeams.filter((k) => !known.rows.some((t) => t.key === k));
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, reason, data)
         VALUES ($1, $2, 'iam.sign_in', 'user', $3, $4, $5, $6)`,
        [user.id, claims.subject, user.id, user.active ? 'allow' : 'deny', user.active ? null : 'user deactivated',
          { teams: known.rows.map((t) => t.key).sort(), roles, unknownTeams, managedLocally: claims.managedLocally === true }],
      );
      // The denied attempt is committed to the audit log before the error is raised.
      if (!user.active) return null;
      return { principal: await loadPrincipal(tx, user.id), unknownTeams };
    });
    if (!result) throw new AuthenticationError('user is deactivated');
    return result;
  }

  async deactivate(userId: string): Promise<void> {
    await this.db.query('UPDATE iam.users SET active = false WHERE id = $1', [userId]);
  }
}

async function loadPrincipal(tx: Tx | Db, userId: string): Promise<Principal> {
  const u = await tx.query<{ subject: string; username: string }>('SELECT subject, username FROM iam.users WHERE id = $1', [userId]);
  const roles = await tx.query<{ role: Role }>('SELECT role FROM iam.user_roles WHERE user_id = $1', [userId]);
  const teams = await tx.query<{ key: string; org: string }>(
    `SELECT t.key, o.key AS org FROM iam.team_members m JOIN iam.teams t ON t.id = m.team_id
       JOIN iam.org_units o ON o.id = t.org_unit_id WHERE m.user_id = $1`,
    [userId],
  );
  return {
    userId,
    subject: u.rows[0]!.subject,
    username: u.rows[0]!.username,
    roles: new Set(roles.rows.map((r) => r.role)),
    teams: new Set(teams.rows.map((t) => t.key)),
    orgUnits: new Set(teams.rows.map((t) => t.org)),
  };
}
