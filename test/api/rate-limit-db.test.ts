/** The database counter itself (iam.rate_counters): shared across limiter objects, and the window restarts after a minute. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { freshDb } from '../helpers.js';
import { SharedRateLimiter } from '../../src/api/rate-limit.js';

const db = await freshDb();
after(() => db.end());

test('failed-sign-in counter is shared by two limiters, blocks at the limit and restarts after the window', async () => {
  const a = new SharedRateLimiter(db, 'auth-failures', 3);
  const b = new SharedRateLimiter(db, 'auth-failures', 3);
  for (let i = 0; i < 2; i++) assert.equal(await a.take('203.0.113.7'), true);
  assert.equal(await b.take('203.0.113.7'), true);
  assert.equal(await b.take('203.0.113.7'), false);
  const c = new SharedRateLimiter(db, 'auth-failures', 3); // a fresh process after a restart
  assert.equal(await c.blocked('203.0.113.7'), true);
  assert.equal(await c.blocked('198.51.100.1'), false);
  await db.query(`UPDATE iam.rate_counters SET window_start = now() - interval '61 seconds'`);
  const d = new SharedRateLimiter(db, 'auth-failures', 3);
  assert.equal(await d.blocked('203.0.113.7'), false);
  assert.equal(await d.take('203.0.113.7'), true);
  const { rows } = await db.query('SELECT n FROM iam.rate_counters WHERE key = $1', ['203.0.113.7']);
  assert.equal(rows[0].n, 1);
});
