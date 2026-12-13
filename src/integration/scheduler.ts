/**
 * Scheduled integration (FR-INT-05). A schedule starts the latest release of a workflow, or calls
 * a connector operation, every N minutes or daily at a time (Asia/Bangkok, UTC+7, no DST).
 *
 * The worker runs due schedules once each: the row is locked (SKIP LOCKED, so several workers
 * share the work), its next time is set first, and a workflow start carries the idempotency key
 * `schedule:<key>:<due time>`, so a crash between start and commit cannot start it twice.
 * Missed runs (worker down) are not caught up one by one: the next run is computed from now.
 */
import { Ajv } from 'ajv';
import { run } from '../data/expression.js';
import { buildInput, type MappingRule } from '../data/mapping.js';
import { withTransaction, type Db } from '../db/pool.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import type { Clock } from '../runtime/clock.js';
import { systemClock } from '../runtime/clock.js';
import type { IntegrationGateway } from './gateway.js';

export interface ScheduleSpec {
  everyMinutes?: number;
  /** HH:MM, Bangkok time. */
  dailyAt?: string;
  action: 'start' | 'call';
  workflow?: string;
  connector?: string;
  operation?: string;
  /** Input built from `{ now }` (ISO time of the due run). */
  input?: MappingRule[];
}

const KEY = '^[a-z][a-z0-9_]{0,62}$';
const ajv = new Ajv({ allErrors: true, strict: true, strictRequired: false });
const validate = ajv.compile({
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    everyMinutes: { type: 'integer', minimum: 1, maximum: 10_080 },
    dailyAt: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' },
    action: { enum: ['start', 'call'] },
    workflow: { type: 'string', pattern: KEY },
    connector: { type: 'string', pattern: KEY },
    operation: { type: 'string', pattern: KEY },
    input: { type: 'array', items: { type: 'object' } },
  },
});

export function scheduleProblems(spec: unknown): string[] {
  if (!validate(spec)) return (validate.errors ?? []).map((e) => `spec${e.instancePath} ${e.message}`);
  const s = spec as ScheduleSpec;
  const problems: string[] = [];
  if ((s.everyMinutes === undefined) === (s.dailyAt === undefined)) problems.push('give exactly one of everyMinutes or dailyAt');
  if (s.action === 'start' && !s.workflow) problems.push('action start needs workflow');
  if (s.action === 'call' && (!s.connector || !s.operation)) problems.push('action call needs connector and operation');
  return problems;
}

const BKK_MS = 7 * 3_600_000;

/** The first run time strictly after `after`. */
export function nextRun(spec: ScheduleSpec, after: Date): Date {
  if (spec.everyMinutes) return new Date(after.getTime() + spec.everyMinutes * 60_000);
  const [h, m] = spec.dailyAt!.split(':').map(Number) as [number, number];
  const local = new Date(after.getTime() + BKK_MS);
  let t = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), h, m) - BKK_MS;
  if (t <= after.getTime()) t += 86_400_000;
  return new Date(t);
}

export class Scheduler {
  constructor(
    private readonly db: Db,
    private readonly backend: ExecutionBackend,
    private readonly gateway: IntegrationGateway,
    private readonly clock: Clock = systemClock,
    private readonly batchSize = 20,
  ) {}

  async runOnce(): Promise<number> {
    const now = this.clock.now();
    const due = await withTransaction(this.db, async (tx) => {
      const { rows } = await tx.query<{ id: string; key: string; spec: ScheduleSpec; next_run_at: Date }>(
        `SELECT id, key, spec, next_run_at FROM integ.schedules WHERE enabled AND next_run_at <= $1
          ORDER BY next_run_at LIMIT $2 FOR UPDATE SKIP LOCKED`, [now, this.batchSize]);
      for (const r of rows) {
        await tx.query('UPDATE integ.schedules SET next_run_at = $2, last_run_at = $3 WHERE id = $1', [r.id, nextRun(r.spec, now), now]);
      }
      return rows;
    });
    for (const r of due) {
      let result: unknown = null;
      let error: string | null = null;
      try {
        const input = r.spec.input ? buildInput(r.spec.input, { now: r.next_run_at.toISOString() }) : {};
        if (r.spec.action === 'start') {
          const rel = await this.db.query<{ runtime_definition_id: string }>(
            `SELECT r.runtime_definition_id FROM design.releases r JOIN design.artifacts a ON a.id = r.workflow_artifact_id
              WHERE a.kind = 'workflow' AND a.archived_at IS NULL AND a.key = $1 ORDER BY r.release_no DESC LIMIT 1`, [r.spec.workflow]);
          if (!rel.rowCount) throw new Error(`workflow "${r.spec.workflow}" has no release, or it is archived`);
          const inst = await this.backend.start(rel.rows[0]!.runtime_definition_id, input, `schedule:${r.key}`, {
            idempotencyKey: `schedule:${r.key}:${r.next_run_at.toISOString()}`,
          });
          result = { instanceId: inst.id };
        } else {
          result = await this.gateway.call(r.spec.connector!, r.spec.operation!, input, { idempotencyKey: `schedule:${r.key}:${r.next_run_at.toISOString()}` });
        }
      } catch (err) {
        error = (err as Error).message;
      }
      await this.db.query('UPDATE integ.schedules SET last_result = $2, last_error = $3 WHERE id = $1', [r.id, JSON.stringify(result), error]);
    }
    return due.length;
  }
}

