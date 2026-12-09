import { createHash } from 'node:crypto';
import { IdempotencyKeyReuseError } from './errors.js';
import type { Tx } from '../db/pool.js';

function hashRequest(operation: string, request: unknown): string {
  return createHash('sha256').update(operation).update('\0').update(JSON.stringify(request)).digest('hex');
}

/**
 * Run `fn` at most once per idempotency key, inside the caller's transaction.
 *
 * The key row is inserted first. A concurrent request with the same key blocks on that
 * uncommitted row; once the first transaction commits it sees the key, skips `fn` and
 * returns the stored response. If the first transaction rolls back, the waiter's insert
 * succeeds and it runs `fn` itself. Reusing a key for a different request is an error.
 */
export async function onceForKey<T>(
  tx: Tx,
  key: string | undefined,
  operation: string,
  request: unknown,
  fn: () => Promise<T>,
): Promise<T> {
  if (key === undefined) return fn();
  const requestHash = hashRequest(operation, request);
  const inserted = await tx.query(
    `INSERT INTO idempotency_keys (key, operation, request_hash) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO NOTHING`,
    [key, operation, requestHash],
  );
  if (inserted.rowCount === 0) {
    const existing = await tx.query<{ operation: string; request_hash: string; response: T }>(
      'SELECT operation, request_hash, response FROM idempotency_keys WHERE key = $1',
      [key],
    );
    const row = existing.rows[0];
    if (!row) throw new Error(`idempotency key ${key} vanished`);
    if (row.operation !== operation || row.request_hash !== requestHash) {
      throw new IdempotencyKeyReuseError(`idempotency key "${key}" was already used for a different request`);
    }
    return row.response;
  }
  const json = JSON.stringify((await fn()) ?? null);
  await tx.query('UPDATE idempotency_keys SET response = $2 WHERE key = $1', [key, json]);
  // Return the stored form so first calls and replays get identical values.
  return JSON.parse(json) as T;
}
