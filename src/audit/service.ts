/**
 * Audit log viewer and hash chain (Phase 6, AT-30; UI_UX_SPEC O4).
 * The worker seals committed rows into audit.chain (migration 019); verify() recomputes the
 * chain in the database and reports every row that was changed, removed or left unsealed.
 * Reading the audit log needs audit.read (auditor or platform admin), and is itself audited.
 */
import type { Db } from '../db/pool.js';
import type { Principal } from '../iam/directory.js';
import { Policy } from '../iam/policy.js';

export interface ChainProblem { seq: number | null; logId: number; problem: 'changed' | 'missing' | 'broken' | 'unsealed' }

/** Seals new audit rows into the chain; run by the worker (WorkerRunner). */
export class AuditSealer {
  constructor(private readonly db: Db, private readonly batch = 500) {}
  async runOnce(): Promise<number> {
    return (await this.db.query('SELECT audit.seal($1) AS n', [this.batch])).rows[0].n as number;
  }
}

export class AuditService {
  private readonly policy: Policy;
  constructor(private readonly db: Db) {
    this.policy = new Policy(db);
  }

  async list(p: Principal, f: { resourceType?: string; resourceId?: string; actor?: string; action?: string; before?: number; limit?: number } = {}) {
    await this.policy.enforce(p, 'audit.read', { type: 'audit' });
    const { rows } = await this.db.query(
      `SELECT l.id, l.at, l.actor_subject, u.username, l.action, l.resource_type, l.resource_id, l.decision, l.reason, l.data, c.seq
         FROM audit.log l LEFT JOIN iam.users u ON u.id = l.actor_id LEFT JOIN audit.chain c ON c.log_id = l.id
        WHERE ($1::text IS NULL OR l.resource_type = $1) AND ($2::text IS NULL OR l.resource_id = $2)
          AND ($3::text IS NULL OR u.username = $3) AND ($4::text IS NULL OR l.action LIKE $4 || '%')
          AND ($5::bigint IS NULL OR l.id < $5)
        ORDER BY l.id DESC LIMIT $6`,
      [f.resourceType ?? null, f.resourceId ?? null, f.actor ?? null, f.action ?? null, f.before ?? null, Math.min(f.limit ?? 100, 500)],
    );
    return rows.map((r) => ({
      id: Number(r.id), at: r.at, actor: r.username ?? r.actor_subject ?? 'system', action: r.action, resourceType: r.resource_type,
      resourceId: r.resource_id, decision: r.decision, reason: r.reason, data: r.data, sealed: r.seq !== null,
    }));
  }

  /** Recompute the chain. ok is false when any sealed row was changed or removed, or a row stayed unsealed too long. */
  async verify(p: Principal, unsealedAfterSeconds = 300) {
    await this.policy.enforce(p, 'audit.read', { type: 'audit' });
    return verifyChain(this.db, unsealedAfterSeconds);
  }
}

export async function verifyChain(db: Db, unsealedAfterSeconds = 300) {
  const problems = (await db.query(`SELECT seq, log_id, problem FROM audit.verify(make_interval(secs => $1))`, [unsealedAfterSeconds])).rows
    .map((r): ChainProblem => ({ seq: r.seq === null ? null : Number(r.seq), logId: Number(r.log_id), problem: r.problem }));
  const head = (await db.query(`SELECT seq, encode(hash, 'hex') AS hash, sealed_at FROM audit.chain ORDER BY seq DESC LIMIT 1`)).rows[0];
  const total = (await db.query('SELECT count(*)::int AS n FROM audit.log')).rows[0].n as number;
  return {
    ok: problems.length === 0,
    rows: total,
    sealed: head ? Number(head.seq) : 0,
    head: head ? { seq: Number(head.seq), hash: head.hash as string, sealedAt: head.sealed_at as Date } : null,
    problems,
  };
}
