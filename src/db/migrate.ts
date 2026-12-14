import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createPool, withTransaction, type Db } from './pool.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../db/migrations/', import.meta.url));

/** Names of the migration files not yet applied (nothing is changed), for a look before a release. */
export async function pendingMigrations(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const has = await db.query(`SELECT to_regclass('schema_migrations') AS t`);
  if (!has.rows[0]?.t) return files;
  const done = new Set((await db.query('SELECT name FROM schema_migrations')).rows.map((r: { name: string }) => r.name));
  return files.filter((f) => !done.has(f));
}

/** Apply every db/migrations/*.sql file not yet recorded in schema_migrations, in name order. */
export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const applied: string[] = [];
  for (const file of files) {
    const sql = await readFile(path.join(dir, file), 'utf8');
    const ran = await withTransaction(db, async (tx) => {
      // Serialize concurrent migrators.
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['schema_migrations']);
      const done = await tx.query('SELECT 1 FROM schema_migrations WHERE name = $1', [file]);
      if (done.rowCount) return false;
      await tx.query(sql);
      await tx.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      return true;
    });
    if (ran) applied.push(file);
  }
  return applied;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const db = createPool();
  (process.argv.includes('--list') ? pendingMigrations(db) : migrate(db))
    .then((applied) => console.log(process.argv.includes('--list') ? (applied.length ? `pending: ${applied.join(', ')}` : 'nothing pending') : applied.length ? `applied: ${applied.join(', ')}` : 'up to date'))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => db.end());
}
