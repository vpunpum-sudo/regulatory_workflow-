import { test } from 'node:test';
import assert from 'node:assert/strict';
import { poolMax } from '../../src/db/pool.js';

test('pool size stays under the Supabase session-pooler limit of 15 by default', () => {
  assert.equal(poolMax({}), 8);
  assert.ok(poolMax({}) < 15);
});

test('DB_POOL_MAX overrides the default when it is a sensible whole number', () => {
  assert.equal(poolMax({ DB_POOL_MAX: '12' }), 12);
  assert.equal(poolMax({ DB_POOL_MAX: 'abc' }), 8);
  assert.equal(poolMax({ DB_POOL_MAX: '0' }), 8);
  assert.equal(poolMax({ DB_POOL_MAX: '1000' }), 8);
});

import { isConnectionLimit, waitForConnection } from '../../src/db/pool.js';

test('waitForConnection retries while the pooler is full, then succeeds', async () => {
  let calls = 0;
  const db = { query: async () => { if (++calls < 3) throw Object.assign(new Error('(EMAXCONNSESSION) max clients reached in session mode'), { code: 'XX000' }); } };
  await waitForConnection(db as never, { delayMs: 1 });
  assert.equal(calls, 3);
});

test('waitForConnection fails at once on other errors and gives up after the timeout', async () => {
  let calls = 0;
  const bad = { query: async () => { calls++; throw new Error('password authentication failed'); } };
  await assert.rejects(waitForConnection(bad as never, { delayMs: 1 }), /password/);
  assert.equal(calls, 1);
  const full = { query: async () => { throw new Error('(EMAXCONNSESSION) max clients reached'); } };
  await assert.rejects(waitForConnection(full as never, { delayMs: 1, timeoutMs: 20 }), /EMAXCONNSESSION/);
  assert.ok(isConnectionLimit({ code: '53300' }));
});
