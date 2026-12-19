/** Rate limits count visitors, not the proxy in front of the API: the address a proxy reports is believed only with its secret. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientIp } from '../../src/api/server.js';

const req = (headers: Record<string, string>, remote = '10.0.0.9') => ({ headers, socket: { remoteAddress: remote } }) as never;

test('without a configured secret the connection address is used, whatever headers say', () => {
  assert.equal(clientIp(req({ 'x-client-ip': '1.2.3.4', 'x-proxy-secret': 'abc' })), '10.0.0.9');
});
test('with the right secret the reported visitor address is used (IPv4 and IPv6)', () => {
  assert.equal(clientIp(req({ 'x-client-ip': '203.0.113.7', 'x-proxy-secret': 's3cret' }), 's3cret'), '203.0.113.7');
  assert.equal(clientIp(req({ 'x-client-ip': '2001:db8::1', 'x-proxy-secret': 's3cret' }), 's3cret'), '2001:db8::1');
});
test('wrong or missing secret, or a malformed address, falls back to the connection address', () => {
  assert.equal(clientIp(req({ 'x-client-ip': '203.0.113.7', 'x-proxy-secret': 'wrong!' }), 's3cret'), '10.0.0.9');
  assert.equal(clientIp(req({ 'x-client-ip': '203.0.113.7' }), 's3cret'), '10.0.0.9');
  assert.equal(clientIp(req({ 'x-client-ip': 'evil, 1.1.1.1', 'x-proxy-secret': 's3cret' }), 's3cret'), '10.0.0.9');
});

import { perInstanceLimits } from '../../src/api/server.js';
test('with N API instances each gets 1/N of every limit (rounded up, at least 1); bad values mean one instance', () => {
  assert.deepEqual(perInstanceLimits({ perUser: 600, authFailuresPerIp: 30, openPerIp: 300 }, 3), { perUser: 200, authFailuresPerIp: 10, openPerIp: 100 });
  assert.deepEqual(perInstanceLimits({ perUser: 10, authFailuresPerIp: 1 }, 4), { perUser: 3, authFailuresPerIp: 1, openPerIp: undefined });
  assert.deepEqual(perInstanceLimits({ perUser: 600 }, 0), { perUser: 600, authFailuresPerIp: undefined, openPerIp: undefined });
  assert.deepEqual(perInstanceLimits({ perUser: 600 }, Number.NaN), { perUser: 600, authFailuresPerIp: undefined, openPerIp: undefined });
});

import { SharedRateLimiter } from '../../src/api/rate-limit.js';
test('shared limiter: counts across instances through the database, falls back to memory when it fails', async () => {
  const rows = new Map<string, number>();
  const fakeDb = { query: async (sql: string, args: string[]) => {
    const k = args.join('|');
    if (sql.startsWith('INSERT')) { rows.set(k, (rows.get(k) ?? 0) + 1); return { rows: [{ n: rows.get(k) }] }; }
    if (sql.startsWith('SELECT')) return { rows: rows.has(k) ? [{ n: rows.get(k) }] : [] };
    return { rows: [] };
  } } as never;
  const a = new SharedRateLimiter(fakeDb, 's', 3);
  const b = new SharedRateLimiter(fakeDb, 's', 3); // another instance, same database
  assert.equal(await a.take('1.1.1.1'), true);
  assert.equal(await b.take('1.1.1.1'), true);
  assert.equal(await a.take('1.1.1.1'), true);
  assert.equal(await b.blocked('1.1.1.1'), true, 'the second instance sees the first one\'s failures');
  assert.equal(await b.take('1.1.1.1'), false);
  assert.equal(await b.blocked('9.9.9.9'), false);
  const broken = new SharedRateLimiter({ query: async () => { throw new Error('down'); } } as never, 's', 2);
  assert.equal(await broken.take('x'), true);
  assert.equal(await broken.take('x'), true);
  assert.equal(await broken.take('x'), false, 'memory fallback still limits');
});
