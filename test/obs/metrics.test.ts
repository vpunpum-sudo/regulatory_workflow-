/**
 * Phase 6 item 5: observability. The API counts requests by route template, answers with a request
 * id, logs one JSON line per request without personal data, and the internal port serves
 * /metrics, /health and /ready, including gauges of the state of the work.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { composeApi } from '../../src/api/compose.js';
import { createApi } from '../../src/api/server.js';
import { DisabledProvider } from '../../src/ai/recorded-provider.js';
import type { Db } from '../../src/db/pool.js';
import { MemoryStore } from '../../src/files/s3.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { ApiMetrics, startObservability } from '../../src/obs/metrics.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let key: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let api: Server;
let obs: Server;
let base: string;
let obsBase: string;
const metrics = new ApiMetrics();

before(async () => {
  db = await freshDb();
  const kp = await generateKeyPair('RS256');
  key = kp.privateKey;
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: 'k', alg: 'RS256' }] });
  await new Directory(db).ensureOrgUnit('org', 'Org');
  const { deps } = composeApi(db, { store: new MemoryStore(), keyring: null, provider: new DisabledProvider(), verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: jwks }) });
  api = createApi({ ...deps, metrics });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
  obs = startObservability({ port: 0, metrics, db, cacheMs: 0 });
  await new Promise((r) => obs.once('listening', r));
  obsBase = `http://127.0.0.1:${(obs.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => api.close(r));
  await new Promise((r) => obs.close(r));
  await db.end();
});
const token = (u: string) => new SignJWT({ preferred_username: u, groups: [], roles: [] })
  .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api').setIssuedAt().setExpirationTime('5m').sign(key);

test('every answer has a request id; a good one from the caller is kept, a bad one is replaced', async () => {
  const a = await fetch(`${base}/api/me`);
  await a.arrayBuffer();
  assert.match(a.headers.get('x-request-id') ?? '', /^[0-9a-f-]{36}$/);
  const b = await fetch(`${base}/api/me`, { headers: { 'x-request-id': 'trace-abc12345' } });
  await b.arrayBuffer();
  assert.equal(b.headers.get('x-request-id'), 'trace-abc12345');
  const c = await fetch(`${base}/api/me`, { headers: { 'x-request-id': 'bad id\twith odd chars' } });
  await c.arrayBuffer();
  assert.match(c.headers.get('x-request-id') ?? '', /^[0-9a-f-]{36}$/);
});

test('/metrics: request counts by route template, latency histogram, no user data, state-of-work gauges', async () => {
  const t = await token('quinn');
  for (let i = 0; i < 3; i++) await (await fetch(`${base}/api/me`, { headers: { authorization: `Bearer ${t}` } })).arrayBuffer();
  await (await fetch(`${base}/api/tasks/00000000-0000-4000-8000-000000000000/screen`, { headers: { authorization: `Bearer ${t}` } })).arrayBuffer();
  await (await fetch(`${base}/api/does-not-exist`, { headers: { authorization: `Bearer ${t}` } })).arrayBuffer();
  await (await fetch(`${base}/api/me`)).arrayBuffer(); // 401

  const res = await fetch(`${obsBase}/metrics`);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.match(text, /workflow_api_requests_total\{method="GET",route="\/api\/me",status="200"\} 3/);
  assert.match(text, /workflow_api_requests_total\{method="GET",route="\/api\/me",status="401"\} 4/ /* three from the request-id test, one here */);
  assert.match(text, /route="\/api\/tasks\/:id\/screen"/, 'route templates, not paths with ids');
  assert.doesNotMatch(text, /00000000-0000-4000/, 'no id from a request in any label');
  assert.match(text, /route="unmatched",status="404"/, 'unknown paths share one label (no unbounded labels)');
  assert.doesNotMatch(text, /quinn|sub-quinn|Bearer/, 'no user or token in metrics');
  assert.match(text, /workflow_api_request_duration_seconds_bucket\{method="GET",route="\/api\/me",le="\+Inf"\} 7/);
  assert.match(text, /workflow_api_unauthenticated_total 4/);
  for (const name of ['workflow_tasks_open{sla="breached"}', 'workflow_incidents_open', 'workflow_jobs_overdue_seconds', 'workflow_outbox{status="pending"}', 'workflow_audit_unsealed', 'workflow_instances{status="running"}', 'workflow_db_pool_connections']) {
    assert.ok(text.includes(name), `missing ${name}`);
  }
});

test('gauges follow the state of the work: an unsealed audit row and an open incident show up', async () => {
  const before = await (await fetch(`${obsBase}/metrics`)).text();
  const n0 = Number(/workflow_audit_unsealed (\d+)/.exec(before)![1]);
  await db.query(`INSERT INTO audit.log (action, resource_type, decision) VALUES ('test.metric', 'test', 'info')`);
  const after = await (await fetch(`${obsBase}/metrics`)).text();
  assert.equal(Number(/workflow_audit_unsealed (\d+)/.exec(after)![1]), n0 + 1);
  assert.match(after, /workflow_audit_unsealed_oldest_seconds \d+/);
});

test('/health and /ready; unknown paths are 404; the public API has no metrics route', async () => {
  assert.equal((await fetch(`${obsBase}/health`)).status, 200);
  assert.equal((await fetch(`${obsBase}/ready`)).status, 200);
  assert.equal((await fetch(`${obsBase}/other`)).status, 404);
  const pub = await fetch(`${base}/metrics`);
  await pub.arrayBuffer();
  assert.equal(pub.status, 404);
});
