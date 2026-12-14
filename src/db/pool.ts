import pg from 'pg';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export const DEFAULT_DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/workflow_test';

/**
 * Connections one process may hold. Supabase's session pooler allows only 15 clients per project in total
 * (API, worker, the realtime LISTEN connection and the previous instance during a deploy all count), and
 * past that every query fails with EMAXCONNSESSION (HTTP 500). The default stays well under that; set
 * DB_POOL_MAX for a database with more room. Requests beyond the limit wait in line instead of failing.
 */
export function poolMax(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.DB_POOL_MAX);
  return Number.isInteger(n) && n >= 2 && n <= 100 ? n : 8;
}

export function createPool(connectionString = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL): Db {
  return new pg.Pool({ connectionString, max: poolMax(), idleTimeoutMillis: 20_000 });
}

/** Run `fn` in a READ COMMITTED transaction; commit on success, roll back on any error. */
export async function withTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** True for "the pooler has no free client right now" (Supabase EMAXCONNSESSION / Postgres too_many_connections). */
export function isConnectionLimit(e: unknown): boolean {
  const x = e as { code?: string; message?: string } | null;
  return x?.code === '53300' || /EMAXCONNSESSION|too many (clients|connections)|max clients reached/i.test(x?.message ?? '');
}

/**
 * Waits until the database hands out a connection. During a deploy the old instance still holds its
 * connections, so the new one may find the pooler full for a while; it should wait for them to drain
 * rather than crash. Other errors (bad password, unreachable host) fail at once.
 */
export async function waitForConnection(
  db: Db, opts: { timeoutMs?: number; delayMs?: number; onWait?: (e: unknown) => void } = {},
): Promise<void> {
  const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
  let delay = opts.delayMs ?? 1_000;
  for (;;) {
    try { await db.query('SELECT 1'); return; } catch (e) {
      if (!isConnectionLimit(e) || Date.now() + delay > deadline) throw e;
      opts.onWait?.(e);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 10_000);
    }
  }
}
