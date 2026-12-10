/**
 * Simulation namespace (Phase 5). A simulation runs against the real schema, but on one database
 * connection inside one transaction that is always rolled back: nothing it writes is ever seen
 * by anyone else, and nothing remains afterwards. The runtime's own transactions become
 * savepoints inside it, so its commit/rollback logic still behaves as in production.
 *
 * Calls must be sequential (the simulator awaits each step), which is also what makes a run
 * deterministic together with the virtual clock.
 */
import type pg from 'pg';
import type { Db } from '../db/pool.js';

export class Sandbox {
  private n = 0;
  private closed = false;

  private constructor(private readonly client: pg.PoolClient) {}

  static async open(db: Db): Promise<Sandbox> {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // The simulator's definitions are its own; it never waits on real work's row locks for long.
      await client.query(`SET LOCAL lock_timeout = '5s'`);
    } catch (err) {
      client.release();
      throw err;
    }
    return new Sandbox(client);
  }

  /** A Db-shaped view of the sandbox, for the runtime and services. */
  get db(): Db {
    const self = this;
    const guarded = async (text: unknown, params?: unknown[]) => {
      const sp = `sim_q${++self.n}`;
      await self.client.query(`SAVEPOINT ${sp}`);
      try {
        const r = await self.client.query(text as string, params);
        await self.client.query(`RELEASE SAVEPOINT ${sp}`);
        return r;
      } catch (err) {
        await self.client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        await self.client.query(`RELEASE SAVEPOINT ${sp}`);
        throw err;
      }
    };
    const connect = async () => {
      const sp = `sim_t${++self.n}`;
      let open = false;
      const query = async (text: unknown, params?: unknown[]) => {
        const sql = typeof text === 'string' ? text.trim().toUpperCase() : '';
        if (sql === 'BEGIN') { await self.client.query(`SAVEPOINT ${sp}`); open = true; return { rows: [], rowCount: 0 }; }
        if (sql === 'COMMIT') { if (open) await self.client.query(`RELEASE SAVEPOINT ${sp}`); open = false; return { rows: [], rowCount: 0 }; }
        if (sql === 'ROLLBACK') {
          if (open) { await self.client.query(`ROLLBACK TO SAVEPOINT ${sp}`); await self.client.query(`RELEASE SAVEPOINT ${sp}`); }
          open = false;
          return { rows: [], rowCount: 0 };
        }
        return open ? self.client.query(text as string, params) : guarded(text, params);
      };
      return { query, release: () => undefined };
    };
    return { query: guarded, connect } as unknown as Db;
  }

  /** Discards everything the simulation wrote. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.client.query('ROLLBACK');
    } finally {
      this.client.release();
    }
  }
}
