/** /api/health stays {"ok":true}; with ?db=1 it also reaches the database and fails when the database is gone. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createApi } from '../../src/api/server.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { createLocalJWKSet } from 'jose';

const db = (ok: boolean) => ({ query: async () => { if (!ok) throw new Error('db down'); return { rows: [], rowCount: 1 }; } }) as never;
async function get(ok: boolean, path: string) {
  const server = createApi({ db: db(ok), verifier: new OidcVerifier({ issuer: 'http://idp.test', audience: 'a', keys: createLocalJWKSet({ keys: [] }) }) } as never);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
    return { status: res.status, body: await res.text() };
  } finally { await new Promise((r) => server.close(r)); }
}

test('plain health ignores the database; ?db=1 needs it', async () => {
  assert.deepEqual(await get(false, '/api/health'), { status: 200, body: '{"ok":true}' });
  assert.deepEqual(await get(true, '/api/health?db=1'), { status: 200, body: '{"ok":true}' });
  assert.notEqual((await get(false, '/api/health?db=1')).status, 200);
});
