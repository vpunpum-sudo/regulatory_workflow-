import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createApi } from '../../src/api/server.js';
import type { Db } from '../../src/db/pool.js';
import { DataService } from '../../src/data/service.js';
import { ArtifactService } from '../../src/design/artifacts.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { rebuildSchema, type ScreenBody } from '../../src/ui/designer.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { SubmissionRejected, TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let server: Server;
let base: string;
let data: DataService;
let backend: PgExecutionBackend;
let token: (user: string) => Promise<string>;
const users: Record<string, [string[], string[]]> = {
  dana: [['workflow_designer'], ['/org/platform']],
  gus: [['workflow_designer'], ['/org/team_gis']],
  erin: [['change_approver'], ['/org/platform']],
  bob: [['task_worker'], ['/org/team_b']],
};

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
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  token = (u) => new SignJWT({ preferred_username: u, groups: users[u]![1], roles: users[u]![0] })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'Org');
  for (const t of ['platform', 'team_gis', 'team_b']) await dir.ensureTeam(t, t, 'org');
  backend = new PgExecutionBackend(db);
  const registry = new ComponentRegistry();
  data = new DataService(db);
  const artifacts = new ArtifactService(db, backend, registry, data);
  server = createApi({
    db, backend, artifacts, data,
    inbox: new TaskInbox(db, backend, new TaskScreenService(backend, registry, undefined, (ds) => data.options(ds))),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

const phone = { labelTh: 'เบอร์โทรลูกค้า', labelEn: 'Customer phone', dataType: 'string', classification: 'personal', ownerTeam: 'platform', description: 'เบอร์ติดต่อ (ข้อมูลส่วนบุคคล)' };

test('Data Dictionary: designers of the owner team change entries; others read or are refused', async () => {
  assert.equal((await call('bob', 'GET', '/api/data/fields')).status, 403, 'task workers do not browse the dictionary');
  assert.equal((await call('dana', 'PUT', '/api/data/fields/customer.phone', phone)).status, 200);
  assert.equal((await call('dana', 'PUT', '/api/data/fields/Bad%20Key', phone)).status, 422);
  assert.equal((await call('dana', 'PUT', '/api/data/fields/customer.x', { ...phone, dataType: 'text' })).status, 422);
  assert.equal((await call('gus', 'PUT', '/api/data/fields/customer.phone', { ...phone, ownerTeam: 'team_gis' })).status, 403, 'not the owner team');
  assert.equal((await call('gus', 'PUT', '/api/data/fields/site.area', { ...phone, ownerTeam: 'platform' })).status, 403, 'cannot create for another team');
  assert.equal((await call('gus', 'PUT', '/api/data/fields/site.location', { labelTh: 'พิกัดหน้างาน', dataType: 'geojson-point', classification: 'internal', ownerTeam: 'team_gis' })).status, 200);
  const list = (await call('erin', 'GET', '/api/data/fields')).body;
  assert.deepEqual(list.map((f: any) => [f.key, f.dataType, f.classification, f.ownerTeam]), [
    ['customer.phone', 'string', 'personal', 'platform'], ['site.location', 'geojson-point', 'internal', 'team_gis'],
  ]);
  // Each change keeps a version: what it was, who changed it, and which properties moved.
  assert.equal((await call('dana', 'PUT', '/api/data/fields/customer.phone', { ...phone, labelTh: 'โทรศัพท์ลูกค้า', classification: 'confidential' })).status, 200);
  const history = (await call('erin', 'GET', '/api/data/fields/customer.phone/history')).body;
  assert.deepEqual(history.map((h: any) => [h.version, h.changedBy, h.changed.sort()]), [[2, 'dana', ['classification', 'labelTh']], [1, 'dana', []]]);
  assert.equal(history[1].field.labelTh, phone.labelTh, 'version 1 still shows the old label');
  assert.equal((await call('bob', 'GET', '/api/data/fields/customer.phone/history')).status, 403);
  assert.equal((await call('erin', 'GET', '/api/data/fields/nope/history')).status, 404);
  await assert.rejects(db.query(`UPDATE design.data_dictionary_field_versions SET changed = '{}'`), /append-only/);
  const audit = await db.query(`SELECT action FROM audit.log WHERE resource_type = 'data_dictionary' AND decision = 'info' ORDER BY id`);
  assert.deepEqual(audit.rows.map((r) => r.action), ['data.field.create', 'data.field.create', 'data.field.update']);
});

test('Reference Data: records change from a date and keep their history', async () => {
  const ds = { key: 'districts', name: 'เขต', recordSchema: { type: 'object', properties: { name: { type: 'string' }, province: { type: 'string' } }, required: ['name'] }, classification: 'public', ownerTeam: 'team_gis' };
  assert.equal((await call('dana', 'POST', '/api/data/datasets', ds)).status, 403, 'dataset belongs to team_gis');
  assert.equal((await call('gus', 'POST', '/api/data/datasets', { ...ds, recordSchema: { type: 'object', properties: { code: { type: 'string' } } } })).status, 422, 'needs a name to show');
  assert.equal((await call('gus', 'POST', '/api/data/datasets', ds)).status, 200);
  assert.equal((await call('gus', 'POST', '/api/data/datasets', ds)).status, 409);

  const put = (code: string, body: unknown) => call('gus', 'PUT', `/api/data/datasets/districts/records/${code}`, body);
  assert.equal((await put('BKK-01', { data: { name: 'พระนคร', province: 'กรุงเทพฯ' }, validFrom: '2026-01-01' })).status, 200);
  assert.equal((await put('BKK-02', { data: { name: 'ดุสิต' }, validFrom: '2026-01-01' })).status, 200);
  assert.equal((await put('BKK-03', { data: { province: 'กรุงเทพฯ' } })).status, 422, 'record must match the schema');
  assert.equal((await call('dana', 'PUT', '/api/data/datasets/districts/records/BKK-09', { data: { name: 'x' } })).status, 403);
  // Renamed from 2027; retired from 2028.
  assert.equal((await put('BKK-02', { data: { name: 'ดุสิต (ใหม่)' }, validFrom: '2027-01-01' })).status, 200);
  assert.equal((await put('BKK-02', { data: null, validFrom: '2028-01-01' })).status, 200);
  assert.equal((await put('BKK-02', { data: { name: 'ย้อนหลัง' }, validFrom: '2026-06-01' })).status, 409, 'later versions exist');

  const on = async (day: string) => (await call('erin', 'GET', `/api/data/datasets/districts/records?on=${day}`)).body.map((r: any) => `${r.code}:${r.data.name}`);
  assert.deepEqual(await on('2026-12-09'), ['BKK-01:พระนคร', 'BKK-02:ดุสิต']);
  assert.deepEqual(await on('2027-03-01'), ['BKK-01:พระนคร', 'BKK-02:ดุสิต (ใหม่)']);
  assert.deepEqual(await on('2028-03-01'), ['BKK-01:พระนคร']);
  const all = (await call('erin', 'GET', '/api/data/datasets/districts/records?all=true')).body;
  assert.deepEqual(all.filter((r: any) => r.code === 'BKK-02').map((r: any) => [r.validFrom, r.validTo]), [['2026-01-01', '2027-01-01'], ['2027-01-01', '2028-01-01']]);
  assert.deepEqual([...(await data.options(['districts'], '2027-03-01')).get('districts')!], [{ value: 'BKK-02', label: 'ดุสิต (ใหม่)' }, { value: 'BKK-01', label: 'พระนคร' }]);
});

test('Data Dictionary: usage report shows what a type change would break (dry run)', async () => {
  const body: ScreenBody = {
    nodeId: 'a_request', dataSchema: {},
    fields: [{ path: 'a_request.phone', component: 'core.text', dictionaryKey: 'customer.phone', label: { th: 'เบอร์โทร' }, access: { team_b: 'edit' }, layout: { desktop: { span: 6 } } }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_b'] }],
  };
  const r = await call('dana', 'POST', '/api/artifacts', { kind: 'screen', key: 'scr_usage', name: 'usage', ownerTeam: 'platform', body: { ...body, dataSchema: rebuildSchema(body) } });
  assert.equal(r.status, 200);
  const same = (await call('erin', 'GET', '/api/data/fields/customer.phone/usage')).body;
  assert.deepEqual(same.screens.map((s: any) => [s.screen, s.path, s.holds, s.ok]), [['scr_usage', 'a_request.phone', 'string', true]]);
  const asNumber = (await call('erin', 'GET', '/api/data/fields/customer.phone/usage?dataType=number')).body;
  assert.deepEqual(asNumber.screens.map((s: any) => s.ok), [false], 'a string field would no longer match a number entry');
  assert.equal((await call('erin', 'GET', '/api/data/fields/customer.phone/usage?dataType=text')).status, 422);
  assert.equal((await call('bob', 'GET', '/api/data/fields/customer.phone/usage')).status, 403);
  assert.equal((await call('erin', 'GET', '/api/data/fields/nope/usage')).status, 404);
});

test('screens: dictionary links must match the data type; dropdowns take current reference records', async () => {
  const body: ScreenBody = {
    nodeId: 'a_request',
    dataSchema: {},
    fields: [
      { path: 'a_request.phone', component: 'core.text', dictionaryKey: 'customer.phone', label: { th: 'เบอร์โทร' }, access: { team_b: 'edit' }, layout: { desktop: { span: 6 } } },
      { path: 'a_request.district', component: 'core.select', label: { th: 'เขต' }, config: { reference: 'districts' }, access: { team_b: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
    ],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_b'] }],
  };
  const screen = { ...body, dataSchema: rebuildSchema(body) };
  const create = async (key: string, b: ScreenBody) => (await call('dana', 'POST', '/api/artifacts', { kind: 'screen', key, name: key, ownerTeam: 'platform', body: b })).body.id;
  const problems = async (id: string) => (await call('dana', 'POST', `/api/versions/${id}/validate`)).body.problems;
  assert.deepEqual(await problems(await create('scr_ok', screen)), []);
  const wrongType = { ...screen, fields: screen.fields.map((f, i) => (i === 0 ? { ...f, dictionaryKey: 'site.location' } : f)) };
  assert.match((await problems(await create('scr_bad_type', wrongType))).join('\n'), /holds string data, but dictionary "site.location" is geojson-point/);
  const unknown = { ...screen, fields: screen.fields.map((f, i) => (i === 0 ? { ...f, dictionaryKey: 'nope' } : { ...f, config: { reference: 'nope' } })) };
  assert.match((await problems(await create('scr_bad_refs', unknown))).join('\n'), /"nope" is not in the Data Dictionary[\s\S]*reference dataset "nope" does not exist/);

  // At run time the dropdown shows today's districts and the server accepts only those codes.
  const svc = new TaskScreenService(backend, new ComponentRegistry(), undefined, (ds) => data.options(ds));
  const graph = { nodes: [{ id: 'start', type: 'start' as const }, { id: 'a_request', type: 'task' as const, assignee: 'team_b' }, { id: 'end', type: 'end' as const }],
    edges: [{ id: 'e1', from: 'start', to: 'a_request' }, { id: 'e2', from: 'a_request', to: 'end' }] };
  const { definitionId } = await backend.publish('ref_demo', graph);
  svc.bind(definitionId, { ...screen, key: 'scr_ok', version: 1 });
  const inst = await backend.start(definitionId, {}, 'bob');
  const task = (await backend.listTasks(inst.id))[0]!;
  const view = await svc.open(task.id, 'team_b');
  assert.deepEqual((view.fields[1]!.config.options as any[]).map((o) => o.value), ['BKK-02', 'BKK-01']);
  await assert.rejects(svc.submit(task.id, 'bob', 'team_b', { a_request: { district: 'BKK-99' } }),
    (e: unknown) => e instanceof SubmissionRejected && e.errors.some((x) => x.path === 'a_request.district' && x.code === 'invalid'));
  await svc.submit(task.id, 'bob', 'team_b', { a_request: { district: 'BKK-01', phone: '021234567' } });
  assert.equal((await backend.getInstance(inst.id)).status, 'completed');
});

test('Reference Data: delete entries, archive and delete datasets; a dataset a screen uses cannot be deleted', async () => {
  const schema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
  const mk = (key: string) => call('gus', 'POST', '/api/data/datasets', { key, name: key, recordSchema: schema, classification: 'public', ownerTeam: 'team_gis' });
  assert.equal((await mk('lines')).status, 200);
  assert.equal((await mk('scratch')).status, 200);
  const put = (k: string, code: string) => call('gus', 'PUT', `/api/data/datasets/${k}/records/${code}`, { data: { name: code }, validFrom: '2026-01-01' });
  for (const c of ['A', 'B']) { await put('lines', c); await put('scratch', c); }
  await call('gus', 'PUT', '/api/data/datasets/lines/records/B', { data: { name: 'B2' }, validFrom: '2027-01-01' });

  // Entries: only the owner team deletes; every version goes; the audit log keeps what was removed.
  assert.equal((await call('dana', 'DELETE', '/api/data/datasets/lines/records/B')).status, 403);
  assert.equal((await call('erin', 'DELETE', '/api/data/datasets/lines/records/B')).status, 403);
  assert.deepEqual((await call('gus', 'DELETE', '/api/data/datasets/lines/records/B')).body, { code: 'B', deletedVersions: 2 });
  assert.equal((await call('gus', 'DELETE', '/api/data/datasets/lines/records/B')).status, 404);
  assert.deepEqual((await call('erin', 'GET', '/api/data/datasets/lines/records?all=true')).body.map((r: any) => r.code), ['A']);
  const del = await db.query(`SELECT data FROM audit.log WHERE action = 'data.record.delete'`);
  assert.equal(del.rows[0]!.data.versions.length, 2);

  // A screen binds a dropdown to "lines": deleting is refused (archive instead); an unused one is deleted.
  const body: ScreenBody = { nodeId: 'a_request', dataSchema: {}, fields: [
    { path: 'a_request.line', component: 'core.select', label: { th: 'สาย' }, config: { reference: 'lines' }, access: { team_b: 'edit' }, layout: { desktop: { span: 6 } } }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_b'] }] };
  assert.equal((await call('dana', 'POST', '/api/artifacts', { kind: 'screen', key: 'scr_lines', name: 'scr_lines', ownerTeam: 'platform', body: { ...body, dataSchema: rebuildSchema(body) } })).status, 200);
  assert.deepEqual((await call('erin', 'GET', '/api/data/datasets/lines/usage')).body.map((u: any) => u.screen), ['scr_lines']);
  const blocked = await call('gus', 'DELETE', '/api/data/datasets/lines');
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.message, /scr_lines.*archive/);
  assert.equal((await call('dana', 'DELETE', '/api/data/datasets/scratch')).status, 403);
  assert.deepEqual((await call('gus', 'DELETE', '/api/data/datasets/scratch')).body, { key: 'scratch', deletedEntries: 2 });
  assert.ok(!(await call('erin', 'GET', '/api/data/datasets')).body.some((d: any) => d.key === 'scratch'));

  // Archive: flagged, read-only, still serves its options to screens; restore reverses it.
  assert.equal((await call('dana', 'PUT', '/api/data/datasets/lines/archive', { archived: true })).status, 403);
  assert.equal((await call('gus', 'PUT', '/api/data/datasets/lines/archive', { archived: true })).status, 200);
  assert.equal((await call('erin', 'GET', '/api/data/datasets')).body.find((d: any) => d.key === 'lines').archived, true);
  assert.equal((await put('lines', 'C')).status, 409);
  assert.equal((await call('gus', 'DELETE', '/api/data/datasets/lines/records/A')).status, 409);
  assert.deepEqual([...(await data.options(['lines'])).get('lines')!], [{ value: 'A', label: 'A' }]);
  assert.equal((await call('gus', 'PUT', '/api/data/datasets/lines/archive', { archived: false })).status, 200);
  assert.equal((await put('lines', 'C')).status, 200);
  const actions = await db.query(`SELECT action FROM audit.log WHERE resource_type = 'reference_dataset' AND action LIKE 'data.dataset.%' ORDER BY id`);
  assert.deepEqual(actions.rows.map((r) => r.action).slice(-3), ['data.dataset.delete', 'data.dataset.archive', 'data.dataset.restore']);
});

test('task screens: a dropdown shows every entry effective today, none when all start later or are retired; workers need no dataset read right', async () => {
  const schema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] };
  await call('gus', 'POST', '/api/data/datasets', { key: 'zones', name: 'zones', recordSchema: schema, classification: 'confidential', ownerTeam: 'team_gis' });
  const put = (code: string, body: unknown) => call('gus', 'PUT', `/api/data/datasets/zones/records/${code}`, body);
  await put('Z1', { data: { name: 'โซน 1' }, validFrom: '2026-01-01' });
  await put('Z2', { data: { name: 'โซน 2' }, validFrom: '2999-01-01' });
  await put('Z3', { data: { name: 'โซน 3' }, validFrom: '2026-01-01' });
  await put('Z3', { data: null, validFrom: '2026-02-01' });
  // Only Z1 is effective today: Z2 starts in the future, Z3 was retired.
  assert.deepEqual([...(await data.options(['zones'])).get('zones')!], [{ value: 'Z1', label: 'โซน 1' }]);
  // Bob is a task worker: he cannot browse the dataset, yet his task screen carries the options.
  assert.equal((await call('bob', 'GET', '/api/data/datasets/zones/records')).status, 403);
  const screen = { nodeId: 'a_request', key: 'scr_zone', version: 1, dataSchema: { type: 'object', properties: { a_request: { type: 'object', properties: { zone: { type: 'string' } } } } },
    fields: [{ path: 'a_request.zone', component: 'core.select', label: { th: 'โซน' }, config: { reference: 'zones' }, access: { team_b: 'edit' }, layout: { desktop: { span: 6 } } }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_b'] }] } as any;
  const svc = new TaskScreenService(backend, new ComponentRegistry(), undefined, (ds) => data.options(ds));
  const graph = { nodes: [{ id: 'start', type: 'start' as const }, { id: 'a_request', type: 'task' as const, assignee: 'team_b' }, { id: 'end', type: 'end' as const }],
    edges: [{ id: 'e1', from: 'start', to: 'a_request' }, { id: 'e2', from: 'a_request', to: 'end' }] };
  const { definitionId } = await backend.publish('zone_demo', graph);
  svc.bind(definitionId, screen);
  const task = (await backend.listTasks((await backend.start(definitionId, {}, 'bob')).id))[0]!;
  assert.deepEqual((await svc.open(task.id, 'team_b')).fields[0]!.config.options, [{ value: 'Z1', label: 'โซน 1' }]);
  // Once nothing is effective, the dropdown is empty and no code is accepted.
  await put('Z1', { data: null, validFrom: '2026-03-01' });
  assert.deepEqual((await svc.open(task.id, 'team_b')).fields[0]!.config.options, []);
  await assert.rejects(svc.submit(task.id, 'bob', 'team_b', { a_request: { zone: 'Z1' } }), (e: unknown) => e instanceof SubmissionRejected);
});
