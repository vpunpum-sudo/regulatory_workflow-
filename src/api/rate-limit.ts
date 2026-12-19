import type { Db } from '../db/pool.js';

/** Fixed one-minute window per key, in this process's memory. */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; n: number }>();
  constructor(private readonly perMinute: number) {}
  private window(key: string) {
    const now = Date.now();
    let w = this.windows.get(key);
    if (!w || now - w.start >= 60_000) {
      if (this.windows.size > 50_000) this.windows.clear();
      w = { start: now, n: 0 };
      this.windows.set(key, w);
    }
    return w;
  }
  /** Count one request; false when the key is over its limit. */
  take(key: string): boolean {
    const w = this.window(key);
    w.n += 1;
    return w.n <= this.perMinute;
  }
  blocked(key: string): boolean {
    return this.window(key).n >= this.perMinute;
  }
}

/**
 * The same fixed one-minute window, but counted in the database (iam.rate_counters), so it survives a restart or deploy and
 * is shared by every API instance. Costs one small upsert per counted request, so it is used only where abuse matters and
 * traffic is low: failed sign-ins and open routes per address. If the database cannot be reached it falls back to the
 * in-memory counter (limits then hold per instance), never to "no limit" and never to refusing everyone.
 */
export class SharedRateLimiter {
  private readonly local: RateLimiter;
  private readonly blockedUntil = new Map<string, number>();
  private lastCleanup = 0;
  private warned = false;

  constructor(private readonly db: Pick<Db, 'query'> | undefined, private readonly scope: string, private readonly perMinute: number) {
    this.local = new RateLimiter(perMinute);
  }

  private fail(err: unknown) {
    if (this.warned) return;
    this.warned = true;
    console.error(JSON.stringify({ level: 'error', msg: `rate limit counter (${this.scope}) fell back to memory: ${(err as Error).message}` }));
  }

  /** Count one request; false when the key is over its limit. */
  async take(key: string): Promise<boolean> {
    const mine = this.local.take(key);
    if (!this.db) return mine;
    try {
      const { rows } = await this.db.query<{ n: number }>(
        `INSERT INTO iam.rate_counters AS c (scope, key, window_start, n) VALUES ($1, $2, now(), 1)
         ON CONFLICT (scope, key) DO UPDATE SET
           n = CASE WHEN c.window_start <= now() - interval '60 seconds' THEN 1 ELSE c.n + 1 END,
           window_start = CASE WHEN c.window_start <= now() - interval '60 seconds' THEN now() ELSE c.window_start END
         RETURNING n`, [this.scope, key]);
      const n = rows[0]?.n ?? 1;
      if (n >= this.perMinute) this.blockedUntil.set(key, Date.now() + 5_000);
      void this.cleanup();
      return n <= this.perMinute;
    } catch (err) {
      this.fail(err);
      return mine;
    }
  }

  /**
   * Whether the key is already at its limit. `probe` false answers from memory only; true also asks the database (an answer
   * is reused for 5 seconds), which the caller sets only for requests worth the query.
   */
  async blocked(key: string, probe = true): Promise<boolean> {
    if (this.local.blocked(key)) return true;
    if (!this.db) return false;
    const until = this.blockedUntil.get(key);
    if (until !== undefined && until > Date.now()) return true;
    if (!probe) return false;
    try {
      const { rows } = await this.db.query<{ n: number }>(
        `SELECT n FROM iam.rate_counters WHERE scope = $1 AND key = $2 AND window_start > now() - interval '60 seconds'`, [this.scope, key]);
      const yes = (rows[0]?.n ?? 0) >= this.perMinute;
      if (this.blockedUntil.size > 10_000) this.blockedUntil.clear();
      if (yes) this.blockedUntil.set(key, Date.now() + 5_000); else this.blockedUntil.delete(key);
      return yes;
    } catch (err) {
      this.fail(err);
      return false;
    }
  }

  /** Drop windows that ended long ago, at most every 5 minutes per process. */
  private async cleanup() {
    const now = Date.now();
    if (now - this.lastCleanup < 300_000) return;
    this.lastCleanup = now;
    await this.db?.query(`DELETE FROM iam.rate_counters WHERE window_start < now() - interval '10 minutes'`).catch(() => undefined);
  }
}
