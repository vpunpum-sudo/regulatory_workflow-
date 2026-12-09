import pg from 'pg';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export const DEFAULT_DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/workflow_test';

export function createPool(connectionString = process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL): Db {
  return new pg.Pool({ connectionString, max: 20 });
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
