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
