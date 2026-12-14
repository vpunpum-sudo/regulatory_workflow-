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
