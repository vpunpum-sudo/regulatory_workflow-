import { withTransaction, type Db, type Tx } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';

/**
 * Teams as data (platform admin): create, rename, deactivate and reactivate from the web UI, so a new
 * installation does not need teams seeded by hand. The key is fixed once created because workflow
 * graphs, tasks and escalation rules refer to it. A team that anything refers to is deactivated,
 * never deleted; only an unused team (for example one created by mistake) can be deleted.
 */
export interface TeamRow {
  key: string;
  name: string;
  orgUnit: string;
  orgUnitName: string;
  active: boolean;
  members: number;
  /** Workflows and screens owned by the team, plus workflow versions that assign work to it. */
  workflows: number;
  createdAt: string;
}

export const TEAM_KEY = /^[a-z][a-z0-9_]{0,62}$/;

export function teamKey(v: unknown): string {
  const k = typeof v === 'string' ? v.trim() : '';
  if (!TEAM_KEY.test(k)) throw new ValidationError('key must start with a-z and use only a-z, 0-9 or _ (at most 63)');
  return k;
}

export function teamName(v: unknown): string {
  const n = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  if (!n) throw new ValidationError('name is required');
  if (n.length > 120) throw new ValidationError('name must be at most 120 characters');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(n)) throw new ValidationError('name must not contain control characters');
  return n;
}

/** Workflows and screens the team owns, or whose graph (any version) assigns or escalates work to it. */
const USED_BY = `SELECT count(*)::int FROM design.artifacts a
  WHERE a.owner_team_id = t.id
     OR (a.kind = 'workflow' AND EXISTS (
          SELECT 1 FROM design.artifact_versions v, jsonb_array_elements(coalesce(v.body->'graph'->'nodes', '[]'::jsonb)) n
           WHERE v.artifact_id = a.id AND (n->>'assignee' = t.key OR n->>'escalateTo' = t.key)))`;

export class TeamAdmin {
  constructor(private readonly db: Db) {}

  async list(): Promise<TeamRow[]> {
    const { rows } = await this.db.query<TeamRow>(
      `SELECT t.key, t.name, o.key AS "orgUnit", o.name AS "orgUnitName", t.active, t.created_at AS "createdAt",
              (SELECT count(*)::int FROM iam.team_members m WHERE m.team_id = t.id) AS members,
              (${USED_BY}) AS workflows
         FROM iam.teams t JOIN iam.org_units o ON o.id = t.org_unit_id
        ORDER BY o.key, t.key`);
    return rows;
  }

  async create(key: unknown, name: unknown, orgUnit: unknown): Promise<{ key: string; name: string; orgUnit: string }> {
    const k = teamKey(key);
    const n = teamName(name);
    const org = typeof orgUnit === 'string' ? orgUnit.trim() : '';
    return withTransaction(this.db, async (tx) => {
      const unit = await tx.query<{ id: string }>('SELECT id FROM iam.org_units WHERE key = $1', [org]);
      if (!unit.rowCount) throw new ValidationError(`unknown org unit "${org}"`);
      const existing = await tx.query<{ active: boolean; org: string }>(
        'SELECT t.active, o.key AS org FROM iam.teams t JOIN iam.org_units o ON o.id = t.org_unit_id WHERE t.key = $1', [k]);
      if (existing.rowCount) {
        const e = existing.rows[0]!;
        if (e.org !== org) throw new ConflictError(`team "${k}" belongs to another org unit; teams do not move between units`);
        throw new ConflictError(e.active ? `team "${k}" already exists` : `team "${k}" already exists but is deactivated; reactivate it instead`);
      }
      await this.assertNameFree(tx, unit.rows[0]!.id, n, null);
      await tx.query('INSERT INTO iam.teams (key, name, org_unit_id) VALUES ($1, $2, $3)', [k, n, unit.rows[0]!.id]);
      return { key: k, name: n, orgUnit: org };
    });
  }

  /** Rename and/or (de)activate. Returns what changed, for the audit log. */
  async update(key: string, patch: { name?: unknown; active?: unknown }): Promise<{ key: string; before: { name: string; active: boolean }; after: { name: string; active: boolean } }> {
    if (patch.name === undefined && patch.active === undefined) throw new ValidationError('nothing to change: give name and/or active');
    if (patch.active !== undefined && typeof patch.active !== 'boolean') throw new ValidationError('active must be true or false');
    const name = patch.name === undefined ? undefined : teamName(patch.name);
    return withTransaction(this.db, async (tx) => {
      const cur = await tx.query<{ id: string; name: string; active: boolean; org_unit_id: string }>(
        'SELECT id, name, active, org_unit_id FROM iam.teams WHERE key = $1 FOR UPDATE', [key]);
      if (!cur.rowCount) throw new NotFoundError(`team "${key}" not found`);
      const t = cur.rows[0]!;
      if (name !== undefined && name !== t.name) await this.assertNameFree(tx, t.org_unit_id, name, t.id);
      const after = { name: name ?? t.name, active: (patch.active as boolean | undefined) ?? t.active };
      await tx.query('UPDATE iam.teams SET name = $2, active = $3, updated_at = now() WHERE id = $1', [t.id, after.name, after.active]);
      return { key, before: { name: t.name, active: t.active }, after };
    });
  }

  /** Deletes a team nothing refers to. Anything in use answers 409 and must be deactivated instead. */
  async remove(key: string): Promise<{ key: string; name: string }> {
    return withTransaction(this.db, async (tx) => {
      const cur = await tx.query<{ id: string; name: string; members: number; workflows: number; tasks: number }>(
        `SELECT t.id, t.name,
                (SELECT count(*)::int FROM iam.team_members m WHERE m.team_id = t.id) AS members,
                (${USED_BY}) AS workflows,
                (SELECT count(*)::int FROM rt.tasks k WHERE k.assignee_team = t.key) AS tasks
           FROM iam.teams t WHERE t.key = $1 FOR UPDATE`, [key]);
      if (!cur.rowCount) throw new NotFoundError(`team "${key}" not found`);
      const t = cur.rows[0]!;
      const uses = [t.members && `${t.members} member(s)`, t.workflows && `${t.workflows} workflow(s) or screen(s)`, t.tasks && `${t.tasks} task(s)`].filter(Boolean);
      if (uses.length) throw new ConflictError(`team "${key}" is in use (${uses.join(', ')}); deactivate it instead`);
      try {
        await tx.query('SAVEPOINT del');
        await tx.query('DELETE FROM iam.teams WHERE id = $1', [t.id]);
      } catch (e) {
        // Other owners (data dictionary, reference data, connectors, schedules, events, re-routed tasks).
        if ((e as { code?: string }).code === '23503') {
          await tx.query('ROLLBACK TO SAVEPOINT del');
          throw new ConflictError(`team "${key}" is in use (${(e as { table?: string }).table ?? 'other data'}); deactivate it instead`);
        }
        throw e;
      }
      return { key, name: t.name };
    });
  }

  private async assertNameFree(tx: Tx, orgUnitId: string, name: string, exceptId: string | null): Promise<void> {
    const dup = await tx.query(
      'SELECT key FROM iam.teams WHERE org_unit_id = $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3)', [orgUnitId, name, exceptId]);
    if (dup.rowCount) throw new ConflictError(`another team in this org unit is already named "${name}"`);
  }
}

