import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createApi } from '../../src/api/server.js';
import type { Db } from '../../src/db/pool.js';
import { DataService } from '../../src/data/service.js';
import { ArtifactService } from '../../src/design/artifacts.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { IntegrationGateway } from '../../src/integration/gateway.js';
import { InboundWebhooks, sign } from '../../src/integration/inbound.js';
import { Keyring } from '../../src/integration/secrets.js';
import { Scheduler, nextRun } from '../../src/integration/scheduler.js';
import { IntegrationService } from '../../src/integration/service.js';
import { validateGraph } from '../../src/runtime/definition.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
const HOOK_SECRET = `hook-${randomBytes(12).toString('hex')}`; // synthetic, per run
let db: Db;
let api: Server;
let base: string;
let backend: PgExecutionBackend;
let scheduler: Scheduler;
let token: (user: string) => Promise<string>;
const users: Record<string, [string[], string[]]> = {
  dana: [['workflow_designer'], ['/org/platform']],
  erin: [['change_approver'], ['/org/platform']],
};

async function call(user: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(user)}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

/** POST a webhook as the other system would, signed unless told otherwise. */
async function hook(event: string, body: unknown, o: { id?: string; ts?: number; secret?: string; omit?: string } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(o.ts ?? Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-timestamp': ts,
    'x-delivery-id': o.id ?? randomBytes(8).toString('hex'),
    'x-signature': sign(o.secret ?? HOOK_SECRET, ts, raw),
  };
  if (o.omit) delete headers[o.omit];
  const res = await fetch(`${base}/api/hooks/survey_api/${event}`, { method: 'POST', headers, body: raw });
  return { status: res.status, body: (await res.json()) as any };
}

const waitGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'wait_survey', type: 'wait', event: 'survey_api.survey_done', correlate: { var: 'input.site' } },
    { id: 'end', type: 'end', outcome: 'surveyed' },
  ],
  edges: [{ id: 'e1', from: 'start', to: 'wait_survey' }, { id: 'e2', from: 'wait_survey', to: 'end' }],
};

before(async () => {
  db = await freshDb();
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  token = (u) => new SignJWT({ preferred_username: u, groups: users[u]![1], roles: users[u]![0] })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'Org');
  await dir.ensureTeam('platform', 'platform', 'org');
  const keyring = Keyring.fromBase64(randomBytes(32).toString('base64'));
  const gateway = new IntegrationGateway(db, keyring);
  const integration = new IntegrationService(db, keyring, gateway);
  backend = new PgExecutionBackend(db);
  scheduler = new Scheduler(db, backend, gateway);
  const registry = new ComponentRegistry();
  const data = new DataService(db);
  api = createApi({
    db, backend, data, integration, webhooks: new InboundWebhooks(db, backend, gateway),
    artifacts: new ArtifactService(db, backend, registry, data, integration),
    inbox: new TaskInbox(db, backend, new TaskScreenService(backend, registry)),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;

  assert.equal((await call('dana', 'PUT', '/api/integration/secrets/survey_hook', { value: HOOK_SECRET, ownerTeam: 'platform' })).status, 200);
  const created = await call('dana', 'PUT', '/api/integration/connectors/survey_api', {
    name: 'Survey', ownerTeam: 'platform',
    config: {
      baseUrl: 'http://127.0.0.1:9', mode: 'mock', auth: { type: 'none' },
      operations: { ping: { method: 'GET', path: '/ping' } },
      inbound: {
        secret: 'survey_hook',
        events: {
          survey_done: { action: 'deliver', correlate: { var: 'body.site' } },
          new_request: {
            action: 'start', workflow: 'waits',
            input: [{ target: 'site', expr: { upper: [{ var: 'body.site_code' }] } }],
            businessKey: { cat: ['REQ-', { var: 'body.ref' }] },
          },
        },
      },
    },
  });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  // A released workflow that the "start" event can start.
  const wf = await call('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: 'waits', name: 'Waits', ownerTeam: 'platform', body: { graph: waitGraph } });
  const cr = await call('dana', 'POST', `/api/versions/${wf.body.id}/submit`, { title: 'waits' });
  assert.equal((await call('erin', 'POST', `/api/change-requests/${cr.body.changeRequestId}/review`, { decision: 'approve' })).status, 200);
});
after(async () => {
  await new Promise((r) => api.close(r));
  await db.end();
});

test('wait node: validated, and continues only for its event and key', async () => {
  assert.throws(() => validateGraph({ ...waitGraph, nodes: waitGraph.nodes.map((n) => n.id === 'wait_survey' ? { ...n, event: 'nodot' } : n) as never }), /<connector>.<event>/);
  assert.throws(() => validateGraph({ ...waitGraph, nodes: waitGraph.nodes.map((n) => n.id === 'wait_survey' ? { id: n.id, type: 'wait', event: 'a.b' } : n) as never }), /needs correlate/);
  const { definitionId } = await backend.publish('wait_direct', waitGraph);
  const a = await backend.start(definitionId, { site: 'A1' }, 'u');
  const b = await backend.start(definitionId, { site: 'B1' }, 'u');
  assert.deepEqual(a.activeNodes, ['wait_survey']);
  assert.deepEqual(await backend.deliverEvent('survey_api.survey_done', 'Z9', {}, 'u'), [], 'no instance waits for this key');
  assert.deepEqual(await backend.deliverEvent('survey_api.other', 'A1', {}, 'u'), []);
  assert.deepEqual(await backend.deliverEvent('survey_api.survey_done', 'A1', { length_m: 900 }, 'u'), [a.id]);
  const doneA = await backend.getInstance(a.id);
  assert.equal(doneA.status, 'completed');
  assert.deepEqual(doneA.data.wait_survey, { length_m: 900 });
  assert.equal((await backend.getInstance(b.id)).status, 'running');
  assert.deepEqual(await backend.deliverEvent('survey_api.survey_done', 'A1', {}, 'u'), [], 'delivered once');
  await backend.cancel(b.id, 'u', 'test');
  assert.deepEqual(await backend.deliverEvent('survey_api.survey_done', 'B1', {}, 'u'), [], 'a cancelled instance no longer waits');
});

test('inbound webhook: signature, time window and replay protection', async () => {
  assert.equal((await hook('survey_done', { site: 'X' }, { omit: 'x-signature' })).status, 401);
  assert.equal((await hook('survey_done', { site: 'X' }, { secret: 'wrong' })).status, 401);
  assert.equal((await hook('survey_done', { site: 'X' }, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 401, 'too old');
  assert.equal((await hook('nope', { site: 'X' })).status, 404);
  assert.equal((await hook('survey_done', { nosite: 1 })).status, 422);
  const tampered = await fetch(`${base}/api/hooks/survey_api/survey_done`, {
    method: 'POST',
    headers: { 'x-timestamp': String(Math.floor(Date.now() / 1000)), 'x-delivery-id': 'd-t', 'x-signature': sign(HOOK_SECRET, String(Math.floor(Date.now() / 1000)), '{"site":"A"}') },
    body: '{"site":"B"}',
  });
  assert.equal(tampered.status, 401, 'a changed body fails the signature');
});

test('inbound webhook starts an instance (Inbound API) and later continues it; repeats change nothing', async () => {
  const started = await hook('new_request', { site_code: 'bkk-07', ref: '0042' }, { id: 'delivery-1' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.action, 'start');
  const inst = await backend.getInstance(started.body.instanceId);
  assert.deepEqual(inst.data.input, { site: 'BKK-07' });
  assert.equal(inst.businessKey, 'REQ-0042');
  assert.deepEqual(inst.activeNodes, ['wait_survey']);
  const again = await hook('new_request', { site_code: 'bkk-07', ref: '0042' }, { id: 'delivery-1' });
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.instanceId, inst.id, 'a repeated delivery returns the first result');

  const done = await hook('survey_done', { site: 'BKK-07', length_m: 1250 }, { id: 'delivery-2' });
  assert.deepEqual(done.body, { action: 'deliver', key: 'BKK-07', instances: [inst.id] });
  const after = await backend.getInstance(inst.id);
  assert.equal(after.status, 'completed');
  assert.deepEqual(after.data.wait_survey, { site: 'BKK-07', length_m: 1250 });
  const history = await backend.history(inst.id);
  assert.ok(history.some((e) => e.type === 'event.received' && e.actor === 'webhook:survey_api'));
  const rows = (await db.query(`SELECT delivery_id, error FROM integ.webhook_deliveries ORDER BY id`)).rows;
  assert.ok(rows.some((r) => r.delivery_id === 'delivery-2' && r.error === null));
});

test('scheduled integration: next run times, starting a workflow once per due time, errors kept', async () => {
  assert.equal(nextRun({ action: 'start', everyMinutes: 15 }, new Date('2026-12-10T00:00:00Z')).toISOString(), '2026-12-10T00:15:00.000Z');
  assert.equal(nextRun({ action: 'start', dailyAt: '08:00' }, new Date('2026-12-10T00:30:00Z')).toISOString(), '2026-12-10T01:00:00.000Z', '08:00 Bangkok');
  assert.equal(nextRun({ action: 'start', dailyAt: '08:00' }, new Date('2026-12-10T01:00:00Z')).toISOString(), '2026-12-11T01:00:00.000Z');

  assert.equal((await call('dana', 'PUT', '/api/integration/schedules/bad', { name: 'x', ownerTeam: 'platform', spec: { action: 'start', workflow: 'waits' } })).status, 422, 'needs a time');
  assert.equal((await call('dana', 'PUT', '/api/integration/schedules/bad', { name: 'x', ownerTeam: 'platform', spec: { action: 'start', workflow: 'nope', everyMinutes: 5 } })).status, 422);
  const put = await call('dana', 'PUT', '/api/integration/schedules/nightly', {
    name: 'เริ่มงานสำรวจทุกชั่วโมง', ownerTeam: 'platform',
    spec: { action: 'start', workflow: 'waits', everyMinutes: 60, input: [{ target: 'site', expr: 'SCHED-1' }, { target: 'due', expr: { var: 'now' } }] },
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal((await call('dana', 'PUT', '/api/integration/schedules/ping', { name: 'ping', ownerTeam: 'platform', spec: { action: 'call', connector: 'survey_api', operation: 'ping', everyMinutes: 5 } })).status, 200);
  assert.equal(await scheduler.runOnce(), 0, 'nothing is due yet');
  await db.query(`UPDATE integ.schedules SET next_run_at = now() - interval '1 minute'`);
  assert.equal(await scheduler.runOnce(), 2);
  assert.equal(await scheduler.runOnce(), 0, 'each due time runs once');
  const list = (await call('erin', 'GET', '/api/integration/schedules')).body;
  const nightly = list.find((x: any) => x.key === 'nightly');
  assert.ok(nightly.lastResult.instanceId);
  assert.ok(new Date(nightly.nextRunAt).getTime() > Date.now() + 55 * 60_000);
  const inst = await backend.getInstance(nightly.lastResult.instanceId);
  assert.equal((inst.data.input as any).site, 'SCHED-1');
  assert.deepEqual(inst.activeNodes, ['wait_survey']);
  assert.match(list.find((x: any) => x.key === 'ping').lastError, /no fixture/, 'a failed call is kept on the schedule');
});
