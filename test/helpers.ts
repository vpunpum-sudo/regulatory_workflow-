import { createPool, type Db } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import type { WorkflowGraph } from '../src/engine/types.js';

/** Fresh pool against an empty, freshly migrated public schema. */
export async function freshDb(): Promise<Db> {
  const db = createPool();
  const { rows } = await db.query<{ name: string }>('SELECT current_database() AS name');
  if (!rows[0]?.name.endsWith('_test')) {
    await db.end();
    throw new Error(`refusing to wipe database "${rows[0]?.name}": tests only run on a database whose name ends in _test`);
  }
  await db.query('DROP SCHEMA IF EXISTS rt, iam, audit, design, work, notify, files, integ CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  return db;
}

/** Mock regulatory flow: submit dossier -> review -> approved / sent back for rework. */
export const reviewGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'prepare', type: 'task', label: 'Prepare dossier', role: 'applicant' },
    { id: 'review', type: 'task', label: 'Regulatory review', role: 'reviewer' },
    { id: 'done', type: 'end', outcome: 'approved' },
  ],
  edges: [
    { from: 'start', to: 'prepare' },
    { from: 'prepare', to: 'review', on: 'approved' },
    { from: 'prepare', to: 'prepare', on: 'rejected' },
    { from: 'review', to: 'done', on: 'approved' },
    { from: 'review', to: 'prepare', on: 'rejected' },
  ],
};
