/**
 * Phase 6 item 2 (OWASP ASVS L2, automated part):
 * - deny by default: every route of the full API, walked from the route table: no token → 401;
 *   a signed-in user with no role reaches only the few routes meant for everyone; no route ever 500s
 * - security headers on every answer; no CORS grant to other origins
 * - rate limits per user, per address for failed sign-ins and for open (webhook) routes
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { composeApi } from '../../src/api/compose.js';
import { createApi, type ApiServer } from '../../src/api/server.js';
import { DisabledProvider } from '../../src/ai/recorded-provider.js';
import type { Db } from '../../src/db/pool.js';
import { MemoryStore } from '../../src/files/s3.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let key: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let jwks: ReturnType<typeof createLocalJWKSet>;
const servers: ApiServer[] = [];

async function start(rateLimit?: { perUser?: number; authFailuresPerIp?: number; openPerIp?: number }) {
  const { deps } = composeApi(db, {
    store: new MemoryStore(), keyring: null, provider: new DisabledProvider(), rateLimit,
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: jwks }),
  });
  const server = createApi(deps);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  servers.push(server);
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}
const token = (u: string, roles: string[], groups: string[] = []) => new SignJWT({ preferred_username: u, groups, roles })
  .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api')
  .setIssuedAt().setExpirationTime('5m').sign(key);

before(async () => {
  db = await freshDb();
  const kp = await generateKeyPair('RS256');
  key = kp.privateKey;
  jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: 'k', alg: 'RS256' }] });
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'Org');
  await dir.ensureTeam('team_x', 'X', 'org');
});
after(async () => {
  for (const s of servers) await new Promise((r) => s.close(r));
  await db.end();
});

// Routes any signed-in person may read: who am I, my tasks, team and org unit names, the component palette,
// workflows I may start (filtered to none here), and whether the AI is on.
const FOR_EVERYONE = new Set(['GET /api/me', 'GET /api/teams', 'GET /api/org-units', 'GET /api/tasks', 'GET /api/components', 'GET /api/workflows', 'GET /api/ai/status', 'GET /api/events']);
const fill = (path: string) => path.replace(/:(\w+)/g, (_, n: string) => (/id$/i.test(n) ? '00000000-0000-4000-8000-000000000000' : n === 'kind' ? 'workflow' : 'x_key'));

test('deny by default: every route answers 401 without a token, and only everyone-routes answer 200 to a user with no role', async () => {
  const { server, base } = await start();
  const table = server.routeTable;
  assert.ok(table.length > 80, `the full API has ${table.length} routes`);
  const nobody = await token('nobody', [], ['/org/team_x']);
  const allowed: string[] = [];
  const problems: string[] = [];
  for (const r of table) {
    const url = `${base}${fill(r.path)}`;
    const body = r.method === 'POST' || r.method === 'PUT' ? JSON.stringify({}) : undefined;
    const headers = { 'content-type': 'application/json' };
    const anon = await fetch(url, { method: r.method, headers, body });
    await anon.arrayBuffer();
    if (r.open) {
      // The one public route: liveness for the host and the keep-awake ping. It must say nothing but ok.
      if (r.method === 'GET' && r.path === '/api/health') {
        const res = await fetch(url);
        if (res.status !== 200 || JSON.stringify(await res.json()) !== '{"ok":true}') problems.push('GET /api/health must answer only {"ok":true}');
        continue;
      }
      if (![401, 404, 422].includes(anon.status)) problems.push(`${r.method} ${r.path} (open) without a signature → ${anon.status}`);
      continue;
    }
    if (anon.status !== 401) problems.push(`${r.method} ${r.path} without a token → ${anon.status}`);
    // The event stream never ends: look at the status, then hang up.
    const ac = new AbortController();
    const res = await fetch(url, { method: r.method, headers: { ...headers, authorization: `Bearer ${nobody}` }, body, signal: ac.signal });
    if (r.path === '/api/events') ac.abort(); else await res.arrayBuffer();
    if (res.status >= 500) problems.push(`${r.method} ${r.path} → ${res.status}`);
    if (res.status < 300) allowed.push(`${r.method} ${r.path}`);
  }
  assert.deepEqual(problems, []);
  assert.deepEqual(allowed.filter((a) => !FOR_EVERYONE.has(a)), [], 'a user with no role reached these');
});

test('security headers on JSON answers and errors; no CORS grant to another origin', async () => {
  const { base } = await start();
  for (const res of [await fetch(`${base}/api/me`), await fetch(`${base}/api/nothing`, { headers: { authorization: `Bearer ${await token('a', [])}` } })]) {
    await res.arrayBuffer();
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'; frame-ancestors 'none'/);
    assert.match(res.headers.get('strict-transport-security') ?? '', /max-age=31536000/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  }
  const pre = await fetch(`${base}/api/me`, { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'GET' } });
  await pre.arrayBuffer();
  assert.equal(pre.headers.get('access-control-allow-origin'), null, 'no preflight is granted');
  // Bearer tokens only: a cookie is not a credential, so a forged cross-site request carries none (CSRF).
  const cookie = await fetch(`${base}/api/me`, { headers: { cookie: `token=${await token('a', ['platform_admin'])}` } });
  assert.equal(cookie.status, 401);
});

test('rate limits: per user, failed sign-ins per address, open routes per address', async () => {
  const { base } = await start({ perUser: 5, authFailuresPerIp: 3, openPerIp: 4 });
  const t = await token('busy', []);
  const codes: number[] = [];
  for (let i = 0; i < 7; i++) codes.push((await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${t}` } }).then(async (r) => (await r.arrayBuffer(), r))).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429]);
  const other = await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${await token('calm', [])}` } });
  assert.equal(other.status, 200, 'another user is not affected');

  const hook = async () => (await fetch(`${base}/api/hooks/none/evt`, { method: 'POST', body: '{}' }).then(async (r) => (await r.arrayBuffer(), r))).status;
  const hooks = [await hook(), await hook(), await hook(), await hook(), await hook()];
  assert.equal(hooks[4], 429, `open route limited: ${hooks.join()}`);

  const bad = async () => (await fetch(`${base}/api/me`, { headers: { authorization: 'Bearer not.a.token' } }).then(async (r) => (await r.arrayBuffer(), r)));
  const fails = [await bad(), await bad(), await bad(), await bad()];
  assert.deepEqual(fails.map((r) => r.status), [401, 401, 401, 429]);
  assert.equal(fails[3]!.headers.get('retry-after'), '60');
  const goodAfter = await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${await token('calm', [])}` } });
  assert.equal(goodAfter.status, 429, 'the address is blocked for the rest of the minute, valid token or not');
});
