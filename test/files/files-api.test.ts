import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { createApi } from '../../src/api/server.js';
import type { Db } from '../../src/db/pool.js';
import { ArtifactService, type ScreenBody } from '../../src/design/artifacts.js';
import { FileService, cleanName, sniff } from '../../src/files/service.js';
import { MemoryStore, S3Store } from '../../src/files/s3.js';
import { ScanUnavailableError, type ScanPolicy, type ScanResult } from '../../src/files/scanner.js';
import { Directory } from '../../src/iam/directory.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'http://idp.test/realms/workflow-dev';
let db: Db;
let server: Server;
let base: string;
let token: (user: string) => Promise<string>;
const store = new MemoryStore();
// Virus scan policy the server reads on every upload; a test swaps the scanner in and out.
const scanPolicy: ScanPolicy = { scanner: null, onError: 'reject' };
const users: Record<string, { groups: string[]; roles: string[] }> = {
  alice: { groups: ['/org/team_a'], roles: ['task_worker'] },
  anna: { groups: ['/org/team_a'], roles: ['task_worker'] },
  bob: { groups: ['/org/team_b'], roles: ['task_worker'] },
  bea: { groups: ['/org/team_b'], roles: ['task_worker'] },
  carol: { groups: ['/org/team_c'], roles: ['task_worker'] },
  dana: { groups: ['/org/platform'], roles: ['workflow_designer'] },
  erin: { groups: ['/org/platform'], roles: ['change_approver'] },
};

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const HTML = Buffer.from('<html><script>alert(1)</script></html>');

async function call(user: string | null, method: string, path: string, body?: unknown) {
  const raw = Buffer.isBuffer(body);
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { ...(user ? { authorization: `Bearer ${await token(user)}` } : {}), ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}), ...(raw ? { 'content-type': 'application/octet-stream' } : {}) },
    body: body === undefined ? undefined : raw ? new Uint8Array(body as Buffer) : JSON.stringify(body),
  });
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, headers: res.headers, body: type.startsWith('application/json') ? ((await res.json()) as any) : Buffer.from(await res.arrayBuffer()) };
}
const upload = (user: string, taskId: string, field: string, name: string, bytes: Buffer) =>
  call(user, 'POST', `/api/tasks/${taskId}/files?field=${encodeURIComponent(field)}&name=${encodeURIComponent(name)}`, bytes);

const schema = { type: 'object', properties: { a_req: { type: 'object', properties: { docs: { type: 'array', items: { type: 'string' } }, title: { type: 'string' } } } } };
const reqScreen: ScreenBody = {
  nodeId: 'a_req', dataSchema: schema,
  fields: [
    { path: 'a_req.title', component: 'core.text', label: { th: 'เรื่อง' }, access: { team_a: 'edit' }, layout: { desktop: { span: 12 } } },
    { path: 'a_req.docs', component: 'doc.file', label: { th: 'เอกสาร' }, config: { accept: ['application/pdf', 'image/png'], maxSizeMb: 1 }, access: { team_a: 'edit' }, layout: { desktop: { span: 12 } } },
  ],
  actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }],
};
const revScreen: ScreenBody = {
  nodeId: 'b_rev', dataSchema: schema,
  fields: [{ path: 'a_req.docs', component: 'doc.file', label: { th: 'เอกสาร' }, access: { team_b: 'read' }, layout: { desktop: { span: 12 } } }],
  actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_b'] }],
};

before(async () => {
  db = await freshDb();
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' };
  token = (u) => new SignJWT({ preferred_username: u, groups: users[u]!.groups, roles: users[u]!.roles })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${u}`).setIssuer(ISSUER).setAudience('workflow-api')
    .setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'org');
  for (const t of ['team_a', 'team_b', 'team_c', 'platform']) await dir.ensureTeam(t, t, 'org');
  const signIn = async (u: string) => (await dir.signIn({ subject: `sub-${u}`, username: u, email: null, name: null, ...users[u]! })).principal;
  const backend = new PgExecutionBackend(db);
  const registry = new ComponentRegistry();
  const artifacts = new ArtifactService(db, backend, registry);
  const dana = await signIn('dana');
  const erin = await signIn('erin');
  for (const [key, body] of [['scr_req', reqScreen], ['scr_rev', revScreen]] as const) {
    const v = await artifacts.create(dana, 'screen', key, key, 'platform', body);
    await artifacts.review(erin, await artifacts.submit(dana, v.id, key), 'approve');
  }
  const graph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'a_req', type: 'task', assignee: 'team_a' }, { id: 'b_rev', type: 'task', assignee: 'team_b' }, { id: 'end', type: 'end' }],
    edges: [{ id: 'e1', from: 'start', to: 'a_req' }, { id: 'e2', from: 'a_req', to: 'b_rev' }, { id: 'e3', from: 'b_rev', to: 'end' }],
  };
  const wf = await artifacts.create(dana, 'workflow', 'docs_flow', 'docs', 'platform', { graph, screens: { a_req: 'scr_req', b_rev: 'scr_rev' } } as never);
  await artifacts.review(erin, await artifacts.submit(dana, wf.id, 'v1'), 'approve');
  // Document versioning: the same flow with a field that keeps versions.
  const vSchema = { type: 'object', properties: { v_req: { type: 'object', properties: { docs: { type: 'array', items: { type: 'string' } } } } } };
  const vDocs = (access: Record<string, 'edit' | 'read'>) => ({ path: 'v_req.docs', component: 'doc.file', label: { th: 'แบบแปลน' }, config: { versions: true }, access, layout: { desktop: { span: 12 } } });
  for (const [key, body] of [
    ['scr_vreq', { nodeId: 'v_req', dataSchema: vSchema, fields: [vDocs({ team_a: 'edit' })], actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }] }],
    ['scr_vrev', { nodeId: 'v_rev', dataSchema: vSchema, fields: [vDocs({ team_b: 'read' })], actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_b'] }] }],
  ] as const) {
    const v = await artifacts.create(dana, 'screen', key, key, 'platform', body as unknown as ScreenBody);
    await artifacts.review(erin, await artifacts.submit(dana, v.id, key), 'approve');
  }
  const vGraph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'v_req', type: 'task', assignee: 'team_a' }, { id: 'v_rev', type: 'task', assignee: 'team_b' }, { id: 'end', type: 'end' }],
    edges: [{ id: 'e1', from: 'start', to: 'v_req' }, { id: 'e2', from: 'v_req', to: 'v_rev' }, { id: 'e3', from: 'v_rev', to: 'end' }],
  };
  const vwf = await artifacts.create(dana, 'workflow', 'versions_flow', 'versions', 'platform', { graph: vGraph, screens: { v_req: 'scr_vreq', v_rev: 'scr_vrev' } } as never);
  await artifacts.review(erin, await artifacts.submit(dana, vwf.id, 'v1'), 'approve');
  const inbox = new TaskInbox(db, backend, new TaskScreenService(backend, registry, (id) => artifacts.screensForDefinition(id)));
  server = createApi({
    db, backend, inbox, files: new FileService(db, store, inbox, scanPolicy),
    verifier: new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) }),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

test('file type comes from the bytes; names are cleaned', () => {
  assert.equal(sniff(PDF), 'application/pdf');
  assert.equal(sniff(PNG), 'image/png');
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(sniff(HTML), null);
  assert.equal(cleanName('C:\\fakepath\\..\\แบบ\u0000.pdf'), 'แบบ.pdf');
  assert.equal(cleanName('   '), 'file');
});

test('attachments: upload rules, submission check, who may read', async () => {
  await call('alice', 'POST', '/api/workflows/docs_flow/instances', { input: {} });
  const a = (await call('alice', 'GET', '/api/tasks?view=team')).body.find((t: any) => t.nodeId === 'a_req');

  // The creator already holds the first task (auto-claim), so uploading needs no claim step.
  assert.equal((await upload('anna', a.taskId, 'a_req.docs', 'x.pdf', PDF)).status, 403, 'only the claimant uploads');
  assert.equal((await upload('alice', a.taskId, 'a_req.title', 'x.pdf', PDF)).status, 403, 'not a file field');
  const html = await upload('alice', a.taskId, 'a_req.docs', 'evil.pdf', HTML);
  assert.equal(html.status, 422, 'content decides the type, not the name');
  assert.equal((await upload('alice', a.taskId, 'a_req.docs', 'big.pdf', Buffer.concat([PDF, Buffer.alloc(1024 * 1024)]))).status, 422, 'maxSizeMb');

  const pdf = await upload('alice', a.taskId, 'a_req.docs', 'แบบแปลน.pdf', PDF);
  assert.equal(pdf.status, 200);
  assert.deepEqual([pdf.body.name, pdf.body.contentType, pdf.body.size], ['แบบแปลน.pdf', 'application/pdf', PDF.length]);
  const png = (await upload('alice', a.taskId, 'a_req.docs', 'site.png', PNG)).body;
  assert.equal(store.objects.size, 2);

  // The uploader sees pending files; teammates and other teams do not.
  assert.deepEqual((await call('alice', 'GET', `/api/tasks/${a.taskId}/files`)).body.map((f: any) => f.name), ['แบบแปลน.pdf', 'site.png']);
  assert.deepEqual((await call('anna', 'GET', `/api/tasks/${a.taskId}/files`)).body, []);
  assert.equal((await call('anna', 'GET', `/api/tasks/${a.taskId}/files/${pdf.body.id}`)).status, 404);
  const got = await call('alice', 'GET', `/api/tasks/${a.taskId}/files/${pdf.body.id}`);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'application/pdf');
  assert.match(got.headers.get('content-security-policy') ?? '', /sandbox/);
  assert.ok(PDF.equals(got.body));

  // Submitting a file id that was not uploaded here is refused.
  const bogus = await call('alice', 'POST', `/api/tasks/${a.taskId}/complete`, { data: { a_req: { docs: [pdf.body.id, '00000000-0000-4000-8000-000000000000'] } } });
  assert.equal(bogus.status, 403);
  const done = await call('alice', 'POST', `/api/tasks/${a.taskId}/complete`, { data: { a_req: { title: 'ขออนุญาต', docs: [pdf.body.id] } } });
  assert.equal(done.status, 200);
  const attached = (await db.query('SELECT name, attached_at IS NOT NULL AS attached FROM files.objects ORDER BY name')).rows;
  assert.deepEqual(attached.map((r) => [r.name, r.attached]), [['site.png', false], ['แบบแปลน.pdf', true]]);

  // Team B reads the attached file on its own task; the file left out (png) is not reachable.
  const b = (await call('bob', 'GET', '/api/tasks?view=team')).body.find((t: any) => t.nodeId === 'b_rev');
  const screen = (await call('bob', 'GET', `/api/tasks/${b.taskId}/screen`)).body;
  assert.deepEqual(screen.fields.find((f: any) => f.path === 'a_req.docs').value, [pdf.body.id]);
  assert.deepEqual((await call('bob', 'GET', `/api/tasks/${b.taskId}/files`)).body.map((f: any) => f.name), ['แบบแปลน.pdf']);
  assert.equal((await call('bob', 'GET', `/api/tasks/${b.taskId}/files/${pdf.body.id}`)).status, 200);
  assert.equal((await call('bob', 'GET', `/api/tasks/${b.taskId}/files/${png.id}`)).status, 404);
  assert.equal((await call('carol', 'GET', `/api/tasks/${b.taskId}/files/${pdf.body.id}`)).status, 403, 'not team B');
  // AT-29: there is no direct link to the object store. File metadata carries no storage key or URL,
  // and the only way to the bytes is this API, which asks for a valid token every time.
  for (const f of [pdf.body, ...(await call('bob', 'GET', `/api/tasks/${b.taskId}/files`)).body]) {
    assert.doesNotMatch(JSON.stringify(f), /https?:|s3:|bucket|objectKey|storageKey/i, JSON.stringify(f));
  }
  assert.equal((await call(null, 'GET', `/api/tasks/${b.taskId}/files/${pdf.body.id}`)).status, 401, 'no token');
  const audit = (await db.query(`SELECT action, count(*)::int AS n FROM audit.log WHERE resource_type = 'file' GROUP BY action ORDER BY action`)).rows;
  assert.deepEqual(audit, [{ action: 'file.read', n: 2 }, { action: 'file.upload', n: 2 }]);
});

test('AT-35: annotations are a layer beside the file; the file keeps its hash', async () => {
  const b = (await call('bob', 'GET', '/api/tasks?view=team')).body.find((t: any) => t.nodeId === 'b_rev');
  const [pdf] = (await call('bob', 'GET', `/api/tasks/${b.taskId}/files`)).body;
  const url = `/api/tasks/${b.taskId}/files/${pdf.id}/annotations`;
  const hashOf = async () => createHash('sha256').update((await call('bob', 'GET', `/api/tasks/${b.taskId}/files/${pdf.id}`)).body).digest('hex');
  const before = await hashOf();
  const layer = { pages: [{ page: 1, shapes: [
    { type: 'rect', x: 0.1, y: 0.2, w: 0.3, h: 0.1, color: '#d32f2f' },
    { type: 'line', points: [0.1, 0.1, 0.5, 0.5, 0.6, 0.4] },
    { type: 'text', x: 0.4, y: 0.6, text: 'แนวสายผ่านถนนตรงนี้' },
    { type: 'highlight', x: 0, y: 0.9, w: 1, h: 0.05 },
  ] }] };

  assert.deepEqual((await call('bob', 'GET', url)).body, { layers: [], canAnnotate: false });
  assert.equal((await call('bob', 'PUT', url, { layer, baseVersion: 0 })).status, 403, 'claim first');
  assert.equal((await call('bob', 'POST', `/api/tasks/${b.taskId}/claim`)).status, 200);
  assert.equal((await call('bob', 'PUT', url, { layer: { pages: [{ page: 1, shapes: [{ type: 'rect', x: 2, y: 0, w: 1, h: 1 }] }] }, baseVersion: 0 })).status, 422);
  assert.equal((await call('bob', 'PUT', url, { layer: { pages: [{ page: 1, shapes: [{ type: 'script', src: 'x' }] }] }, baseVersion: 0 })).status, 422);
  const saved = await call('bob', 'PUT', url, { layer, baseVersion: 0 });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.version, 1);
  assert.equal((await call('bob', 'PUT', url, { layer, baseVersion: 0 })).status, 409, 'saved from a stale copy');
  const moved = { pages: [{ page: 1, shapes: [{ ...layer.pages[0]!.shapes[0]!, x: 0.15 }] }] };
  assert.equal((await call('bob', 'PUT', url, { layer: moved, baseVersion: 1 })).body.version, 2);

  // Opened again: the latest layer shows, with who drew it; the file itself is the same bytes.
  const again = (await call('bob', 'GET', url)).body;
  assert.equal(again.canAnnotate, true);
  assert.deepEqual(again.layers.map((l: any) => [l.nodeId, l.version, l.author, l.editable, l.layer.pages[0].shapes[0].x]), [['b_rev', 2, 'bob', true, 0.15]]);
  assert.equal(await hashOf(), before, 'the original is unchanged');
  assert.equal((await db.query('SELECT sha256 FROM files.objects WHERE id = $1', [pdf.id])).rows[0].sha256, before);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM files.annotations WHERE file_id = $1', [pdf.id])).rows[0].n, 2, 'every version kept');
  await assert.rejects(db.query('UPDATE files.annotations SET layer = $1', [{ pages: [] }]), /immutable/);

  // A teammate may read the layer, but not draw on bob's task; another team sees nothing.
  const bea = (await call('bea', 'GET', url)).body;
  assert.deepEqual([bea.canAnnotate, bea.layers[0].editable], [false, false]);
  assert.equal((await call('bea', 'PUT', url, { layer, baseVersion: 2 })).status, 403);
  assert.equal((await call('carol', 'GET', url)).status, 403);
  const audit = (await db.query(`SELECT count(*)::int AS n FROM audit.log WHERE action = 'file.annotate' AND resource_id = $1`, [pdf.id])).rows[0].n;
  assert.equal(audit, 2);
});

test('document versions: a new upload replaces a current file, earlier versions stay readable', async () => {
  const up = (user: string, taskId: string, field: string, bytes: Buffer, replaces?: string) =>
    call(user, 'POST', `/api/tasks/${taskId}/files?field=${encodeURIComponent(field)}&name=plan.pdf${replaces ? `&replaces=${replaces}` : ''}`, bytes);
  // A field without config.versions does not take a new version.
  await call('alice', 'POST', '/api/workflows/docs_flow/instances', { input: {} });
  const plain = (await call('alice', 'GET', '/api/tasks?view=team')).body.find((t: any) => t.nodeId === 'a_req');
  await call('alice', 'POST', `/api/tasks/${plain.taskId}/claim`);
  const p1 = (await up('alice', plain.taskId, 'a_req.docs', PDF)).body;
  assert.equal((await up('alice', plain.taskId, 'a_req.docs', PDF, p1.id)).status, 422);

  await call('alice', 'POST', '/api/workflows/versions_flow/instances', { input: {} });
  const a = (await call('alice', 'GET', '/api/tasks?view=team')).body.find((t: any) => t.nodeId === 'v_req');
  await call('alice', 'POST', `/api/tasks/${a.taskId}/claim`);
  const v1 = (await up('alice', a.taskId, 'v_req.docs', PDF)).body;
  assert.deepEqual([v1.version, v1.replacesId], [1, null]);
  const v2 = await up('alice', a.taskId, 'v_req.docs', PNG, v1.id);
  assert.equal(v2.status, 200, JSON.stringify(v2.body));
  assert.deepEqual([v2.body.version, v2.body.replacesId], [2, v1.id]);
  assert.equal((await up('alice', a.taskId, 'v_req.docs', PDF, '00000000-0000-4000-8000-000000000000')).status, 422, 'only a current file of this field');
  assert.equal((await call('alice', 'POST', `/api/tasks/${a.taskId}/complete`, { data: { v_req: { docs: [v2.body.id] } } })).status, 200);

  // Team B sees version 2 in the field and may open version 1 through it; nothing else.
  const b = (await call('bob', 'GET', '/api/tasks?view=team')).body.find((t: any) => t.nodeId === 'v_rev');
  const listed = (await call('bob', 'GET', `/api/tasks/${b.taskId}/files`)).body;
  assert.deepEqual(listed.map((f: any) => f.version).sort(), [1, 2]);
  assert.equal((await call('bob', 'GET', `/api/tasks/${b.taskId}/files/${v1.id}`)).status, 200);
  assert.equal((await call('bob', 'GET', `/api/tasks/${b.taskId}/files/${p1.id}`)).status, 404, 'files of other instances stay out of reach');
  const audit = (await db.query(`SELECT data FROM audit.log WHERE action = 'file.upload' AND resource_id = $1`, [v2.body.id])).rows[0].data;
  assert.deepEqual([audit.replaces, audit.version], [v1.id, 2]);
});

test('S3Store round trip against the Dev/Test object store (SeaweedFS)', async () => {
  const s3 = S3Store.fromEnv({ ...process.env, S3_BUCKET: 'workflow-test' });
  for (let i = 0; ; i++) {
    try { await s3.ensureBucket(); break; } catch (err) { if (i > 30) throw err; await new Promise((r) => setTimeout(r, 1000)); }
  }
  await s3.put('t/ไฟล์ ทดสอบ.pdf', PDF, 'application/pdf');
  assert.ok(PDF.equals(await s3.get('t/ไฟล์ ทดสอบ.pdf')));
  await s3.delete('t/ไฟล์ ทดสอบ.pdf');
  await assert.rejects(s3.get('t/ไฟล์ ทดสอบ.pdf'), /404/);
});

test('virus scan: infected files are blocked before storage, outages follow the policy, all audited', async () => {
  await call('alice', 'POST', '/api/workflows/docs_flow/instances', { input: {} });
  const t = (await call('alice', 'GET', '/api/tasks?view=team')).body.filter((x: any) => x.nodeId === 'a_req').at(-1);
  let verdict: ScanResult | 'down' = { status: 'clean' };
  scanPolicy.scanner = { engine: 'fake', scan: async () => { if (verdict === 'down') throw new ScanUnavailableError('virus scanner: connection refused'); return verdict; } };
  try {
    const ok = await upload('alice', t.taskId, 'a_req.docs', 'ok.pdf', PDF);
    assert.equal(ok.status, 200);
    assert.equal((await db.query('SELECT scan_status FROM files.objects WHERE id = $1', [ok.body.id])).rows[0].scan_status, 'clean');

    verdict = { status: 'infected', signature: 'Eicar-Test-Signature' };
    const bad = await upload('alice', t.taskId, 'a_req.docs', 'bad.pdf', Buffer.concat([PDF, Buffer.from('x')]));
    assert.equal(bad.status, 422);
    assert.match(bad.body.message, /malware/);
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM files.objects WHERE name = 'bad.pdf'`)).rows[0].n, 0, 'nothing stored');
    const blocked = (await db.query(`SELECT data FROM audit.log WHERE action = 'file.scan_blocked' ORDER BY id DESC LIMIT 1`)).rows[0].data;
    assert.equal(blocked.signature, 'Eicar-Test-Signature');
    assert.equal(blocked.name, 'bad.pdf');

    verdict = 'down';
    assert.equal((await upload('alice', t.taskId, 'a_req.docs', 'down.pdf', PDF)).status, 503, 'fail-safe: no verdict, no file');
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM files.objects WHERE name = 'down.pdf'`)).rows[0].n, 0);
    scanPolicy.onError = 'allow';
    const open = await upload('alice', t.taskId, 'a_req.docs', 'down.pdf', PDF);
    assert.equal(open.status, 200, 'operator chose to accept unscanned files');
    assert.equal((await db.query('SELECT scan_status FROM files.objects WHERE id = $1', [open.body.id])).rows[0].scan_status, 'unscanned');
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM audit.log WHERE action = 'file.scan_error'`)).rows[0].n, 2);
  } finally {
    scanPolicy.scanner = null;
    scanPolicy.onError = 'reject';
  }
});
