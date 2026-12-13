import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createApi } from '../../src/api/server.js';
import type { Db } from '../../src/db/pool.js';
import { DataService } from '../../src/data/service.js';
import { ArtifactService } from '../../src/design/artifacts.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { connectorProblems } from '../../src/integration/config.js';
import { IntegrationError, IntegrationGateway } from '../../src/integration/gateway.js';
import { sign } from '../../src/integration/inbound.js';
import { Keyring } from '../../src/integration/secrets.js';
import { IntegrationService } from '../../src/integration/service.js';
import { ManualClock } from '../../src/runtime/clock.js';
import { PgExecutionBackend, PgExecutionWorker } from '../../src/runtime/pg-backend.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { freshDb } from '../helpers.js';

// Synthetic values generated per run; nothing here is a real credential.
const API_KEY = `test-key-${randomBytes(8).toString('hex')}`;
const CLIENT_SECRET = `test-client-${randomBytes(8).toString('hex')}`;
const ISSUER = 'http://idp.test/realms/workflow-dev';

let db: Db;
let api: Server;
let base: string;
let testApi: Server;
let host: string;
let gateway: IntegrationGateway;
let backend: PgExecutionBackend;
let worker: PgExecutionWorker;
const clock = new ManualClock();
let token: (user: string) => Promise<string>;
const users: Record<string, [string[], string[]]> = {
  dana: [['workflow_designer'], ['/org/platform']],
  gus: [['workflow_designer'], ['/org/team_gis']],
  erin: [['change_approver'], ['/org/platform']],
  root: [['platform_admin'], ['/org/platform']],
};

/** Local Test API: what it received, and a switch for failures. */
const seen: Array<{ method: string; url: string; headers: IncomingMessage['headers']; body: string }> = [];
let tokenCalls = 0;
let failNext = 0;

async function call(user: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(user)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

before(async () => {
  db = await freshDb();
  testApi = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = req.url ?? '';
      if (url === '/oauth/token') {
        tokenCalls++;
        const form = new URLSearchParams(body);
        const ok = form.get('grant_type') === 'client_credentials' && form.get('client_id') === 'workflow' && form.get('client_secret') === CLIENT_SECRET;
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' }).end(JSON.stringify(ok ? { access_token: `tok-${tokenCalls}`, expires_in: 3600 } : { error: 'invalid_client' }));
        return;
      }
      seen.push({ method: req.method!, url, headers: req.headers, body });
      const authed = req.headers['x-api-key'] === API_KEY || req.headers.authorization === `Bearer tok-${tokenCalls}`
        || req.headers.authorization === `Basic ${Buffer.from(`svc:${API_KEY}`).toString('base64')}`;
      if (!authed) return void res.writeHead(401).end('{"error":"unauthorized"}');
      if (failNext > 0) { failNext--; return void res.writeHead(503).end('{"error":"busy"}'); }
      if (url.startsWith('/redirect')) return void res.writeHead(302, { location: 'http://169.254.169.254/' }).end();
      if (url.startsWith('/slow')) return void setTimeout(() => res.writeHead(200).end('{}'), 500);
      const m = /^\/sites\/([^/?]+)\/survey/.exec(url);
      if (m) {
        const site = decodeURIComponent(m[1]!);
        if (site === 'BAD') return void res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":"unknown site"}');
        res.writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ site, length_m: '1,250', obstacles: ['ถนน'], echo: JSON.parse(body || '{}') }));
        return;
      }
      res.writeHead(404).end('{}');
    });
  });
  await new Promise<void>((r) => testApi.listen(0, '127.0.0.1', r));
  host = `127.0.0.1:${(testApi.address() as AddressInfo).port}`;

  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  token = (u) => new SignJWT({ preferred_username: u, groups: users[u]![1], roles: users[u]![0] })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'Org');
  for (const t of ['platform', 'team_gis']) await dir.ensureTeam(t, t, 'org');
  const keyring = Keyring.fromBase64(randomBytes(32).toString('base64'));
  gateway = new IntegrationGateway(db, keyring);
  const integration = new IntegrationService(db, keyring, gateway);
  backend = new PgExecutionBackend(db, clock);
  worker = new PgExecutionWorker(db, backend, {}, { id: 'w', leaseMs: 60_000, integration: gateway }, clock);
  const registry = new ComponentRegistry();
  const data = new DataService(db);
  api = createApi({
    db, backend, data, integration, artifacts: new ArtifactService(db, backend, registry, data, integration),
    inbox: new TaskInbox(db, backend, new TaskScreenService(backend, registry)),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => api.close(r));
  await new Promise((r) => testApi.close(r));
  await db.end();
});

const survey = (overrides: Record<string, unknown> = {}) => ({
  baseUrl: `http://${host}`,
  mode: 'live',
  auth: { type: 'api_key', secret: 'survey_key' },
  timeoutMs: 2000,
  sensitiveFields: ['phone'],
  operations: {
    get_survey: {
      method: 'POST', path: '/sites/{site}/survey',
      query: [{ target: 'detail', expr: 'full' }],
      body: [{ target: 'phone', expr: { var: 'phone' } }, { target: 'password', expr: 'not-a-real-password' }],
      response: [{ target: 'length_m', expr: { to_number: [{ var: 'body.length_m' }] } }, { target: 'obstacles', expr: { var: 'body.obstacles' } }],
    },
    redirect: { method: 'GET', path: '/redirect' },
    slow: { method: 'GET', path: '/slow', timeoutMs: 100 },
  },
  ...overrides,
});

test('envelope encryption: values round-trip, are bound to their name and key, and fail when changed', () => {
  const k = Keyring.fromBase64(randomBytes(32).toString('base64'));
  const s = k.encrypt('a', 'value-1');
  assert.equal(k.decrypt('a', s), 'value-1');
  assert.ok(!s.ciphertext.toString('latin1').includes('value-1'));
  assert.throws(() => k.decrypt('b', s), 'a sealed value cannot be moved to another secret');
  const bad = { ...s, ciphertext: Buffer.from(s.ciphertext) };
  bad.ciphertext[bad.ciphertext.length - 1]! ^= 1;
  assert.throws(() => k.decrypt('a', bad));
  assert.throws(() => Keyring.fromBase64(randomBytes(32).toString('base64')).decrypt('a', s), /another key/);
  assert.throws(() => Keyring.fromBase64('c2hvcnQ='), /32 bytes/);
});

test('connector configuration is validated', () => {
  assert.deepEqual(connectorProblems(survey()), []);
  assert.match(connectorProblems(survey({ baseUrl: 'http://u:p@x.test' })).join(), /credentials/);
  assert.match(connectorProblems(survey({ baseUrl: 'file:///etc/passwd' })).join(), /http or https/);
  assert.match(connectorProblems(survey({ operations: { a: { method: 'GET', path: '/', headers: { Authorization: 'x' } } } })).join(), /must come from auth/);
  assert.match(connectorProblems(survey({ fixtures: [{ operation: 'nope', status: 200 }] })).join(), /does not exist/);
  assert.match(connectorProblems(survey({ auth: { type: 'oauth2_cc', secret: 's' } })).join(), /tokenUrl/);
  assert.match(connectorProblems({ ...survey(), extra: 1 }).join(), /additional/);
});

test('secrets: set by the owner team, never returned, stored encrypted', async () => {
  assert.equal((await call('gus', 'PUT', '/api/integration/secrets/survey_key', { value: API_KEY, ownerTeam: 'platform' })).status, 403);
  const put = await call('dana', 'PUT', '/api/integration/secrets/survey_key', { value: API_KEY, ownerTeam: 'platform', expiresAt: '2030-01-01' });
  assert.equal(put.status, 200);
  assert.equal(put.body.value, '••••');
  const list = await call('erin', 'GET', '/api/integration/secrets');
  assert.deepEqual(list.body.map((s: any) => [s.key, s.value]), [['survey_key', '••••']]);
  assert.ok(!JSON.stringify(list.body).includes(API_KEY));
  const raw = (await db.query('SELECT wrapped_dek, ciphertext FROM integ.secrets')).rows[0];
  assert.ok(!Buffer.concat([raw.wrapped_dek, raw.ciphertext]).toString('latin1').includes(API_KEY));
  const auditRows = (await db.query(`SELECT data FROM audit.log WHERE resource_type = 'secret'`)).rows;
  assert.ok(auditRows.length && !JSON.stringify(auditRows).includes(API_KEY), 'audited without the value');
});

test('live calls: allow-list, auth, idempotency key, masked call log; redirects and timeouts', async () => {
  assert.equal((await call('gus', 'PUT', '/api/integration/connectors/survey_api', { name: 'Survey', ownerTeam: 'team_gis', config: survey() })).status, 422,
    'a connector cannot use another team\'s secret');
  const created = await call('dana', 'PUT', '/api/integration/connectors/survey_api', { name: 'Survey (Test API)', ownerTeam: 'platform', config: survey() });
  assert.equal(created.status, 200, JSON.stringify(created.body));

  const blocked = await call('dana', 'POST', '/api/integration/connectors/survey_api/test', { operation: 'get_survey', input: { site: 'BKK 01', phone: '0812345678' } });
  assert.equal(blocked.body.ok, false);
  assert.match(blocked.body.error, /not on the allow-list/);
  assert.equal(seen.length, 0, 'nothing left the server');

  assert.equal((await call('dana', 'POST', '/api/integration/egress', { host })).status, 403, 'only platform admins change the allow-list');
  assert.equal((await call('root', 'POST', '/api/integration/egress', { host: 'http://evil.test/x' })).status, 422);
  assert.equal((await call('root', 'POST', '/api/integration/egress', { host, note: 'local Test API' })).status, 200);

  const ok = await call('dana', 'POST', '/api/integration/connectors/survey_api/test', { operation: 'get_survey', input: { site: 'BKK 01', phone: '0812345678' } });
  assert.deepEqual(ok.body, { ok: true, result: { length_m: 1250, obstacles: ['ถนน'] } });
  const req = seen.at(-1)!;
  assert.equal(req.url, '/sites/BKK%2001/survey?detail=full');
  assert.equal(req.headers['x-api-key'], API_KEY);
  assert.match(String(req.headers['idempotency-key']), /^test-/);
  assert.deepEqual(JSON.parse(req.body), { phone: '0812345678', password: 'not-a-real-password' });

  const [log] = (await call('erin', 'GET', '/api/integration/calls?connector=survey_api')).body;
  assert.equal(log.status, 200);
  assert.equal(log.mode, 'live');
  assert.deepEqual(log.request.body, { phone: '••••', password: '••••' }, 'sensitive fields are masked');
  assert.ok(!JSON.stringify(log).includes(API_KEY));

  const redirect = await call('dana', 'POST', '/api/integration/connectors/survey_api/test', { operation: 'redirect', input: {} });
  assert.match(redirect.body.error, /HTTP 302/, 'redirects are not followed');
  await assert.rejects(gateway.call('survey_api', 'slow', {}), (e: IntegrationError) => e.retryable && /timed out/.test(e.message));
  await assert.rejects(gateway.call('survey_api', 'get_survey', { site: 'BAD', phone: '1' }), (e: IntegrationError) => !e.retryable && e.status === 400);
  failNext = 1;
  await assert.rejects(gateway.call('survey_api', 'get_survey', { site: 'X', phone: '1' }), (e: IntegrationError) => e.retryable && e.status === 503);
  await assert.rejects(gateway.call('survey_api', 'get_survey', { phone: '1' }), /path value "site" is missing/);
});

test('OAuth2 client credentials and Basic auth; tokens are cached', async () => {
  await call('dana', 'PUT', '/api/integration/secrets/survey_oauth', { value: CLIENT_SECRET, ownerTeam: 'platform' });
  await call('dana', 'PUT', '/api/integration/secrets/survey_basic', { value: `svc:${API_KEY}`, ownerTeam: 'platform' });
  const oauth = survey({ auth: { type: 'oauth2_cc', secret: 'survey_oauth', tokenUrl: `http://${host}/oauth/token`, clientId: 'workflow', scope: 'survey.read' } });
  assert.equal((await call('dana', 'PUT', '/api/integration/connectors/survey_oauth', { name: 'Survey (OAuth2)', ownerTeam: 'platform', config: oauth })).status, 200);
  const before = tokenCalls;
  for (let i = 0; i < 2; i++) assert.equal((await gateway.call('survey_oauth', 'get_survey', { site: 'A', phone: '1' })).length_m, 1250);
  assert.equal(tokenCalls - before, 1, 'one token for both calls');
  assert.equal(seen.at(-1)!.headers.authorization, `Bearer tok-${tokenCalls}`);
  assert.equal((await call('dana', 'PUT', '/api/integration/connectors/survey_basic', { name: 'Survey (Basic)', ownerTeam: 'platform', config: survey({ auth: { type: 'basic', secret: 'survey_basic' } }) })).status, 200);
  assert.equal((await gateway.call('survey_basic', 'get_survey', { site: 'A', phone: '1' })).length_m, 1250);
  const logs = (await db.query(`SELECT url, request, response, error FROM integ.call_log`)).rows;
  assert.ok(!JSON.stringify(logs).includes(CLIENT_SECRET) && !JSON.stringify(logs).includes(Buffer.from(`svc:${API_KEY}`).toString('base64')));
});

test('outbound signed webhook (hmac auth): the receiver can verify the signature; mock mode sends nothing', async () => {
  const HOOK_SECRET = `whsec-${randomBytes(8).toString('hex')}`;
  const got: Array<{ headers: IncomingMessage['headers']; body: string }> = [];
  const receiver = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      got.push({ headers: req.headers, body });
      const ok = req.headers['x-signature'] === sign(HOOK_SECRET, String(req.headers['x-timestamp']), body);
      res.writeHead(ok ? 202 : 401, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', r));
  const recvHost = `127.0.0.1:${(receiver.address() as AddressInfo).port}`;
  try {
    assert.equal((await call('dana', 'PUT', '/api/integration/secrets/hook_secret', { value: HOOK_SECRET, ownerTeam: 'platform' })).status, 200);
    assert.equal((await call('root', 'POST', '/api/integration/egress', { host: recvHost, note: 'local webhook receiver' })).status, 200);
    const hook = {
      baseUrl: `http://${recvHost}`, mode: 'live', auth: { type: 'hmac', secret: 'hook_secret' }, timeoutMs: 2000,
      operations: { notify: { method: 'POST', path: '/events', body: [{ target: 'case', expr: { var: 'case' } }] } },
    };
    assert.equal((await call('dana', 'PUT', '/api/integration/connectors/hook_out', { name: 'Outbound webhook', ownerTeam: 'platform', config: hook })).status, 200);
    assert.deepEqual(await gateway.call('hook_out', 'notify', { case: 'C-1' }, { idempotencyKey: 'delivery-1' }), { status: 202, body: {} });
    assert.equal(got.length, 1);
    assert.equal(got[0]!.body, '{"case":"C-1"}');
    assert.equal(got[0]!.headers['x-delivery-id'], 'delivery-1', 'the idempotency key is the delivery id, so a retry is recognisable');
    assert.match(String(got[0]!.headers['x-signature']), /^sha256=[0-9a-f]{64}$/);
    // The signature, secret and body of a call never reach the call log as a secret.
    const logs = JSON.stringify((await db.query(`SELECT url, request, response, error FROM integ.call_log WHERE connector_key = 'hook_out'`)).rows);
    assert.ok(!logs.includes(HOOK_SECRET));
    // A wrong secret on the sender side is rejected by the receiver (401 is not retried).
    await call('dana', 'PUT', '/api/integration/secrets/hook_secret', { value: 'something-else', ownerTeam: 'platform' });
    await assert.rejects(gateway.call('hook_out', 'notify', { case: 'C-2' }), (e: IntegrationError) => e.status === 401 && !e.retryable);
    // Config checks: hmac needs a secret, and signing headers cannot be written by hand.
    assert.match(connectorProblems({ ...hook, auth: { type: 'hmac' } } as never).join(), /needs a secret/);
    assert.match(connectorProblems({ ...hook, operations: { n: { method: 'POST', path: '/e', headers: { 'X-Signature': 'x' } } } } as never).join(), /must come from auth/);
    // Mock mode: nothing is sent.
    const n = got.length;
    const mock = { ...hook, mode: 'mock', fixtures: [{ operation: 'notify', status: 202, body: {} }] };
    assert.equal((await call('dana', 'PUT', '/api/integration/connectors/hook_mock', { name: 'Outbound webhook (mock)', ownerTeam: 'platform', config: mock })).status, 200);
    assert.equal((await gateway.call('hook_mock', 'notify', { case: 'C-3' })).status, 202);
    assert.equal(got.length, n);
  } finally {
    await new Promise((r) => receiver.close(r));
  }
});

test('mock mode answers from fixtures without the network; rate limit', async () => {
  const mock = survey({
    mode: 'mock',
    rateLimitPerMinute: 3,
    fixtures: [
      { operation: 'get_survey', when: { '==': [{ var: 'input.site' }, 'DOWN'] }, error: 'connection refused' },
      { operation: 'get_survey', when: { '==': [{ var: 'input.site' }, 'BAD'] }, status: 400, body: { error: 'unknown site' } },
      { operation: 'get_survey', status: 200, body: { length_m: '980', obstacles: [] } },
    ],
  });
  assert.equal((await call('dana', 'PUT', '/api/integration/connectors/survey_mock', { name: 'Survey (Mock)', ownerTeam: 'platform', config: mock })).status, 200);
  const n = seen.length;
  assert.deepEqual(await gateway.call('survey_mock', 'get_survey', { site: 'A', phone: '1' }), { length_m: 980, obstacles: [] });
  await assert.rejects(gateway.call('survey_mock', 'get_survey', { site: 'DOWN' }), (e: IntegrationError) => e.retryable);
  await assert.rejects(gateway.call('survey_mock', 'get_survey', { site: 'BAD' }), (e: IntegrationError) => !e.retryable);
  await assert.rejects(gateway.call('survey_mock', 'get_survey', { site: 'A' }), /rate limit/);
  assert.equal(seen.length, n, 'mock calls never reach the network');
  const modes = (await db.query(`SELECT DISTINCT mode FROM integ.call_log WHERE connector_key = 'survey_mock'`)).rows;
  assert.deepEqual(modes, [{ mode: 'mock' }]);
});

test('a service step calls a connector: retries 503, a 400 is an incident at once; design checks the operation', async () => {
  const graph = (site: unknown): WorkflowGraph => ({
    nodes: [
      { id: 'start', type: 'start' },
      {
        id: 'survey', type: 'service', handler: 'integration:survey_api.get_survey', maxAttempts: 3, backoffMs: 1,
        input: [{ target: 'site', expr: site }, { target: 'phone', expr: { var: 'input.phone' } }],
        mapping: [{ target: 'design.route_length_m', expr: { var: 'survey.length_m' }, type: 'number' }],
      },
      { id: 'end', type: 'end' },
    ],
    edges: [{ id: 'e1', from: 'start', to: 'survey' }, { id: 'e2', from: 'survey', to: 'end' }],
  });
  const drain = async () => {
    for (let i = 0; i < 10; i++) {
      clock.advance(60_000);
      if ((await worker.runOnce()) === 0) return;
    }
  };
  const good = await backend.publish('surveyed', graph('S1'));
  failNext = 1;
  const inst = await backend.start(good.definitionId, { phone: '0899999999' }, 'u');
  await drain();
  const done = await backend.getInstance(inst.id);
  assert.equal(done.status, 'completed');
  assert.deepEqual(done.data.design, { route_length_m: 1250 });
  const calls = (await call('erin', 'GET', `/api/integration/calls?instanceId=${inst.id}`)).body;
  assert.deepEqual(calls.map((c: any) => [c.attempt, c.status, c.nodeId]).reverse(), [[1, 503, 'survey'], [2, 200, 'survey']]);

  const bad = await backend.publish('surveyed_bad', graph('BAD'));
  const inst2 = await backend.start(bad.definitionId, { phone: '0899999999' }, 'u');
  await drain();
  const [incident] = await backend.listIncidents(inst2.id);
  assert.match(incident!.message, /HTTP 400/);
  assert.deepEqual((await db.query(`SELECT attempts, status FROM rt.jobs WHERE instance_id = $1`, [inst2.id])).rows, [{ attempts: 1, status: 'dead' }]);

  const draft = await call('dana', 'POST', '/api/artifacts', {
    kind: 'workflow', key: 'surveyed_design', name: 'S', ownerTeam: 'platform',
    body: { graph: { ...graph('S1'), nodes: graph('S1').nodes.map((n) => n.id === 'survey' ? { ...n, handler: 'integration:survey_api.nope' } : n) } },
  });
  const problems = (await call('dana', 'POST', `/api/versions/${draft.body.id}/validate`)).body.problems;
  assert.ok(problems.includes('service "survey": connector operation "survey_api.nope" does not exist'), problems.join('\n'));
});

test('AT-32: no secret value in any API response or stored row', async () => {
  const secrets = [API_KEY, CLIENT_SECRET];
  // Everything the integration screens can read, as the most privileged readers.
  for (const user of ['dana', 'erin', 'root']) {
    for (const path of ['/api/integration/connectors', '/api/integration/secrets', '/api/integration/calls', '/api/integration/schedules', '/api/integration/egress']) {
      const text = JSON.stringify((await call(user, 'GET', path)).body);
      for (const s of secrets) assert.ok(!text.includes(s), `${user} ${path} leaks a secret`);
    }
  }
  // Every row of every table, as text: only the encrypted secret store may hold it, and there only as ciphertext.
  const tables = (await db.query(`SELECT table_schema AS s, table_name AS t FROM information_schema.tables
    WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')`)).rows;
  assert.ok(tables.length > 20);
  for (const { s, t } of tables) {
    const hit = await db.query(`SELECT 1 FROM "${s}"."${t}" x WHERE to_jsonb(x)::text LIKE ANY($1) LIMIT 1`, [secrets.map((v) => `%${v}%`)]);
    assert.equal(hit.rowCount, 0, `${s}.${t} holds a secret in clear text`);
  }
});

test('import-openapi returns a draft that can be saved as a mock connector, and saves nothing itself', async () => {
  const spec = { openapi: '3.0.0', info: { title: 'Demo' }, servers: [{ url: 'https://demo.example.org' }], paths: { '/ping': { get: { operationId: 'ping', responses: { 200: { content: { 'application/json': { example: { ok: true } } } } } } } } };
  const before = (await call('dana', 'GET', '/api/integration/connectors')).body.length;
  const r = await call('dana', 'POST', '/api/integration/connectors/import-openapi', { spec });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.problems, []);
  assert.equal((await call('dana', 'GET', '/api/integration/connectors')).body.length, before);
  assert.equal((await call('dana', 'POST', '/api/integration/connectors/import-openapi', { spec: { swagger: '2.0' } })).status, 422);
  assert.equal((await call('dana', 'PUT', '/api/integration/connectors/demo_import', { name: 'Demo', ownerTeam: 'platform', config: r.body.config })).status, 200);
  assert.equal((await gateway.call('demo_import', 'ping', {})).status, 200);
});
