/**
 * Phase 6 item 4 (AT-34, NFR-06): backup and restore drill, in the local Dev/Test environment.
 *
 *  1. Work is created through the running API: requests, some with PDF attachments in the object store.
 *  2. Backup: `pg_dump -Fc` of the application database (one consistent snapshot) and a copy of every
 *     attachment object with its sha256, from the bucket to a backup folder. Duration is measured.
 *  3. More work is done after the backup: it is the data-loss window (RPO) of this method.
 *  4. "Disaster": the restore goes to a NEW database and a NEW bucket (a new environment), and a second
 *     API process is started on them with the same IdP. Duration is measured (RTO).
 *  5. Checks on the restored environment: row counts of every table equal the source at backup time;
 *     every attachment reads back through the API with the stored sha256; the audit hash chain
 *     verifies and its head hash equals the source's; a task completes and the request moves on;
 *     the post-backup work is absent (as expected).
 *
 * The same KEK for connector secrets is needed in the new environment (it lives outside the database).
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/dr-drill.ts [reportJson]
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createPool } from '../src/db/pool.js';
import { S3Store } from '../src/files/s3.js';

const API = process.env.API_URL ?? 'http://127.0.0.1:3001';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const SRC_URL = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/workflow_test';
const u = new URL(SRC_URL);
const ADMIN_URL = new URL(SRC_URL); ADMIN_URL.pathname = '/postgres';
const RESTORE_DB = `workflow_dr_${Date.now().toString(36)}`;
const RESTORE_URL = new URL(SRC_URL); RESTORE_URL.pathname = `/${RESTORE_DB}`;
const RESTORE_BUCKET = `workflow-files-dr-${Date.now().toString(36)}`;
const RESTORE_PORT = Number(process.env.DR_API_PORT ?? 3002);
const report = process.argv.find((a) => a.endsWith('.json'));
const N_REQUESTS = Number(process.env.DR_REQUESTS ?? 120);
const N_ATTACH = Number(process.env.DR_ATTACHMENTS ?? 40);
const PGENV = { ...process.env, PGPASSWORD: decodeURIComponent(u.password) };
const pgArgs = (db: string) => ['-h', u.hostname, '-p', u.port || '5432', '-U', decodeURIComponent(u.username), '-d', db];
const step = (s: string) => console.log(`✓ ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function expect(cond: unknown, what: string): asserts cond { if (!cond) throw new Error(what); }

async function token(username: string): Promise<string> {
  const res = await fetch(`${KC}/realms/workflow-dev/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'password', client_id: 'workflow-web', username, password: 'dev-only-password', scope: 'openid' }),
  });
  if (!res.ok) throw new Error(`token for ${username}: ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}
async function call(base: string, tok: string, method: string, path: string, body?: unknown, raw = false) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${tok}`, ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}) },
    body: body === undefined ? undefined : raw ? new Uint8Array(body as Buffer) : JSON.stringify(body),
  });
  const type = res.headers.get('content-type') ?? '';
  return { status: res.status, json: type.startsWith('application/json') ? ((await res.json()) as any) : null, bytes: type.startsWith('application/json') ? null : Buffer.from(await res.arrayBuffer()) };
}
const PDF = (n: number) => Buffer.from(`%PDF-1.4\n% drill file ${n}\n1 0 obj << /N ${n} >> endobj\n${'x'.repeat(2000 + n * 37)}\n%%EOF\n`);

async function counts(db: ReturnType<typeof createPool>): Promise<Record<string, number>> {
  const t = await db.query<{ s: string; t: string }>(
    `SELECT schemaname AS s, tablename AS t FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2`);
  const out: Record<string, number> = {};
  for (const r of t.rows) out[`${r.s}.${r.t}`] = Number((await db.query(`SELECT count(*) AS n FROM ${r.s}.${r.t}`)).rows[0].n);
  return out;
}

const result: Record<string, unknown> = { at: new Date().toISOString(), requests: N_REQUESTS, attachments: N_ATTACH };
const src = createPool(SRC_URL);
const srcStore = S3Store.fromEnv();
const dir = mkdtempSync(join(tmpdir(), 'dr-'));
let child: ChildProcess | null = null;
let restored: ReturnType<typeof createPool> | null = null;
let ok = false;
let dstStoreForCleanup: S3Store | null = null;
let restoredKeys: string[] = [];
try {
  // ---------------------------------------------------------------- 1. work
  const alice = await token('alice');
  const bob = await token('bob');
  const ann = await token('ann');
  const ids: string[] = [];
  for (let i = 0; i < N_REQUESTS; i++) {
    const r = await call(API, alice, 'POST', '/api/workflows/engineering/instances', { input: {} });
    expect(r.status === 200, `start: ${r.status}`);
    ids.push(r.json.instanceId);
  }
  const queue = async (tok: string) => (await call(API, tok, 'GET', '/api/tasks?view=team')).json as any[];
  const mine = (await queue(alice)).filter((t) => ids.includes(t.instanceId) && t.nodeId === 'a_request');
  expect(mine.length === N_REQUESTS, `expected ${N_REQUESTS} team A tasks, saw ${mine.length}`);
  const aData = (docs: string[]) => ({ a_request: { customer: { name: 'ลูกค้าทดสอบ', phone: '021234567' }, location: { type: 'Point', coordinates: [100.5, 13.75] }, documents: docs } });
  let attached = 0;
  for (const [i, t] of mine.entries()) {
    expect((await call(API, alice, 'POST', `/api/tasks/${t.taskId}/claim`)).status === 200, 'claim');
    const docs: string[] = [];
    if (i < N_ATTACH) {
      const up = await call(API, alice, 'POST', `/api/tasks/${t.taskId}/files?field=${encodeURIComponent('a_request.documents')}&name=${encodeURIComponent(`แบบ-${i}.pdf`)}`, PDF(i), true);
      expect(up.status === 200, `upload: ${up.status}`);
      docs.push(up.json.id); attached++;
    }
    const done = await call(API, alice, 'POST', `/api/tasks/${t.taskId}/complete`, { data: aData(docs) });
    expect(done.status === 200, `complete: ${done.status} ${JSON.stringify(done.json)}`);
  }
  // Team B takes a third of them one step further.
  const bTasks = (await queue(bob)).filter((t) => ids.includes(t.instanceId) && t.nodeId === 'b_design').slice(0, Math.floor(N_REQUESTS / 3));
  for (const t of bTasks) {
    await call(API, bob, 'POST', `/api/tasks/${t.taskId}/claim`);
    const d = await call(API, bob, 'POST', `/api/tasks/${t.taskId}/complete`, { data: { b_design: { route_length_m: 300, cable_type: 'FO-12', needs_permit: false } } });
    expect(d.status === 200, `b complete: ${d.status}`);
  }
  step(`work: ${N_REQUESTS} requests started, ${attached} PDF attachments uploaded, ${mine.length} sent by team A, ${bTasks.length} designed by team B`);

  // Let the audit sealer and the worker catch up, then the counts are stable. (Reading the audit
  // verification is itself audited, so it comes first and its row is sealed with the rest.)
  await sleep(6000);
  const sealed = await call(API, ann, 'GET', '/api/audit/verify');
  expect(sealed.status === 200 && sealed.json.ok, `source audit chain: ${JSON.stringify(sealed.json)}`);
  let before = await counts(src);
  for (let i = 0; i < 20; i++) {
    await sleep(2000);
    const now = await counts(src);
    if (JSON.stringify(now) === JSON.stringify(before)) break;
    before = now;
  }

  // ---------------------------------------------------------------- 2. backup
  const dumpFile = join(dir, 'app.dump');
  const t0 = performance.now();
  execFileSync('pg_dump', ['-Fc', '--no-owner', '-f', dumpFile, ...pgArgs(u.pathname.slice(1))], { env: PGENV });
  const dumpMs = performance.now() - t0;
  const objs = (await src.query<{ storage_key: string; sha256: string; name: string }>('SELECT storage_key, sha256, name FROM files.objects ORDER BY storage_key')).rows;
  mkdirSync(join(dir, 'objects'));
  const manifest: { key: string; sha256: string; file: string }[] = [];
  for (const [i, o] of objs.entries()) {
    const bytes = await srcStore.get(o.storage_key);
    expect(sha256(bytes) === o.sha256, `source object ${o.storage_key} does not match its stored sha256`);
    writeFileSync(join(dir, 'objects', String(i)), bytes);
    manifest.push({ key: o.storage_key, sha256: o.sha256, file: String(i) });
  }
  writeFileSync(join(dir, 'objects.json'), JSON.stringify(manifest));
  const backupMs = performance.now() - t0;
  const srcAttached = Number((await src.query<{ n: string }>(`SELECT count(*) n FROM files.objects WHERE attached_at IS NOT NULL`)).rows[0]!.n);
  const after = await counts(src);
  const moved = Object.keys(before).filter((k) => before[k] !== after[k]).map((k) => `${k}: ${before[k]} → ${after[k]}`);
  expect(!moved.length, `the source changed while it was being backed up (${moved.join('; ')}); run the drill on an idle system`);
  const srcHead = (await src.query(`SELECT seq, encode(hash, 'hex') AS hash FROM audit.chain ORDER BY seq DESC LIMIT 1`)).rows[0];
  const backupAt = new Date();
  const dumpBytes = statSync(dumpFile).size;
  const objBytes = objs.length ? manifest.reduce((n, m) => n + statSync(join(dir, 'objects', m.file)).size, 0) : 0;
  result.backup = { databaseSeconds: +(dumpMs / 1000).toFixed(1), totalSeconds: +(backupMs / 1000).toFixed(1), dumpBytes, objects: objs.length, objectBytes: objBytes };
  step(`backup: database ${(dumpBytes / 1024).toFixed(0)} KB in ${(dumpMs / 1000).toFixed(1)} s, ${objs.length} objects (${(objBytes / 1024).toFixed(0)} KB); everything done in ${(backupMs / 1000).toFixed(1)} s`);

  // ---------------------------------------------------------------- 3. work after the backup
  const late: string[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await call(API, alice, 'POST', '/api/workflows/engineering/instances', { input: {} });
    late.push(r.json.instanceId);
  }
  await sleep(1500);
  const lostSeconds = (Date.now() - backupAt.getTime()) / 1000;
  step(`after the backup: ${late.length} more requests started (the data-loss window of this method: everything since the last backup)`);

  // ---------------------------------------------------------------- 4. restore into a new environment
  const r0 = performance.now();
  const admin = createPool(ADMIN_URL.toString());
  await admin.query(`CREATE DATABASE ${RESTORE_DB}`);
  await admin.end();
  // pg_restore straight into the server fails when the client tools are newer than the server (a
  // newer dump says `SET transaction_timeout`, which an older server does not know). Going through
  // SQL text lets that one line be dropped; any other error still stops the restore.
  const sql = execFileSync('pg_restore', ['--no-owner', '-f', '-', dumpFile], { env: PGENV, maxBuffer: 1 << 30 }).toString('utf8')
    .split('\n').filter((l) => !/^SET transaction_timeout\b/.test(l)).join('\n');
  execFileSync('psql', ['-q', '-v', 'ON_ERROR_STOP=1', '-d', RESTORE_DB, ...pgArgs('postgres').slice(0, 6)], { env: PGENV, input: sql, stdio: ['pipe', 'ignore', 'inherit'], maxBuffer: 1 << 30 });
  const dstStore = S3Store.fromEnv({ ...process.env, S3_BUCKET: RESTORE_BUCKET });
  dstStoreForCleanup = dstStore;
  await dstStore.ensureBucket();
  // A brand new bucket can answer 500 for its first writes while the store allocates space for it
  // (seen with SeaweedFS in CI), so each object is retried for up to 30 seconds.
  const putWithRetry = async (key: string, bytes: Buffer) => {
    for (let attempt = 0; ; attempt++) {
      try { return await dstStore.put(key, bytes, 'application/octet-stream'); } catch (err) {
        if (attempt >= 30) throw err;
        await sleep(1000);
      }
    }
  };
  for (const m of JSON.parse(readFileSync(join(dir, 'objects.json'), 'utf8')) as typeof manifest) { await putWithRetry(m.key, readFileSync(join(dir, 'objects', m.file))); restoredKeys.push(m.key); }
  const dataMs = performance.now() - r0;
  child = spawn('npx', ['tsx', 'src/api/main.ts'], {
    env: { ...process.env, DATABASE_URL: RESTORE_URL.toString(), S3_BUCKET: RESTORE_BUCKET, PORT: String(RESTORE_PORT), RATE_LIMIT_PER_MINUTE: '1000000', API_METRICS_PORT: '0' },
    stdio: 'ignore',
  });
  const NEW = `http://127.0.0.1:${RESTORE_PORT}`;
  for (let i = 0; ; i++) {
    const code = await fetch(`${NEW}/api/me`).then((r) => r.status).catch(() => 0);
    if (code === 401) break;
    if (i > 60) throw new Error('the restored API did not start');
    await sleep(1000);
  }
  const restoreMs = performance.now() - r0;
  step(`restore into a new database and a new bucket: data in ${(dataMs / 1000).toFixed(1)} s, API up on the restored data after ${(restoreMs / 1000).toFixed(1)} s`);

  // ---------------------------------------------------------------- 5. checks on the new environment
  restored = createPool(RESTORE_URL.toString());
  const dstCounts = await counts(restored);
  const diff = Object.keys(before).filter((k) => before[k] !== dstCounts[k]).map((k) => `${k}: ${before[k]} → ${dstCounts[k]}`);
  expect(!diff.length, `row counts differ: ${diff.join('; ')}`);
  const totalRows = Object.values(before).reduce((a, b) => a + b, 0);
  step(`every table has the same row count as at backup time (${Object.keys(before).length} tables, ${totalRows} rows)`);

  // Every attachment is in the new bucket with the sha256 recorded in the database.
  const files = (await restored.query<{ storage_key: string; sha256: string }>(
    `SELECT storage_key, sha256 FROM files.objects WHERE attached_at IS NOT NULL ORDER BY id`)).rows;
  expect(files.length === srcAttached && srcAttached >= attached, `expected ${srcAttached} attached files (${attached} from this drill), restored has ${files.length}`);
  let bad = 0;
  for (const f of files) {
    const bytes = await dstStore.get(f.storage_key).catch(() => null);
    if (!bytes || sha256(bytes) !== f.sha256) bad++;
  }
  expect(bad === 0, `${bad} attachments are missing or differ from their sha256 in the new bucket`);
  step(`${files.length} attachments in the new bucket match the sha256 stored in the database`);

  const v = await call(NEW, await token('ann'), 'GET', '/api/audit/verify');
  expect(v.status === 200 && v.json.ok, `restored audit chain: ${JSON.stringify(v.json)}`);
  expect(v.json.head.hash === srcHead.hash && v.json.head.seq === Number(srcHead.seq), 'the audit head hash differs from the source');
  step(`audit hash chain verifies on the restored data; head #${v.json.head.seq} is the same hash as the source`);

  // Work continues: a team B task that was waiting is completed in the new environment.
  const nbob = await token('bob');
  const waiting = ((await call(NEW, nbob, 'GET', '/api/tasks?view=team')).json as any[]).find((t) => ids.includes(t.instanceId) && t.nodeId === 'b_design');
  expect(waiting, 'no waiting team B task in the restored environment');
  expect((await call(NEW, nbob, 'POST', `/api/tasks/${waiting.taskId}/claim`)).status === 200, 'claim in the new environment');
  const cont = await call(NEW, nbob, 'POST', `/api/tasks/${waiting.taskId}/complete`, { data: { b_design: { route_length_m: 111, cable_type: 'FO-48', needs_permit: false } } });
  expect(cont.status === 200, `continue: ${cont.status}`);
  const next = ((await call(NEW, await token('carol'), 'GET', '/api/tasks?view=team')).json as any[]).some((t) => t.instanceId === waiting.instanceId && t.nodeId === 'c_approve');
  expect(next, 'the request did not reach team C after the restore');
  step('work continues in the new environment: a team B task was completed and the request reached team C');

  // New uploads work against the new bucket through the restored API (upload, then read back).
  const nalice = await token('alice');
  const ns = await call(NEW, nalice, 'POST', '/api/workflows/engineering/instances', { input: {} });
  const nt = ((await call(NEW, nalice, 'GET', '/api/tasks?view=team')).json as any[]).find((t) => t.instanceId === ns.json.instanceId);
  await call(NEW, nalice, 'POST', `/api/tasks/${nt.taskId}/claim`);
  const nup = await call(NEW, nalice, 'POST', `/api/tasks/${nt.taskId}/files?field=${encodeURIComponent('a_request.documents')}&name=after.pdf`, PDF(999), true);
  expect(nup.status === 200, `upload after the restore: ${nup.status}`);
  const nget = await call(NEW, nalice, 'GET', `/api/tasks/${nt.taskId}/files/${nup.json.id}`);
  expect(nget.status === 200 && nget.bytes && sha256(nget.bytes) === sha256(PDF(999)), 'a file uploaded after the restore did not read back');
  step('a new request was started, a PDF uploaded and read back through the restored API');

  const lateInRestored = Number((await restored.query('SELECT count(*) AS n FROM rt.instances WHERE id = ANY($1)', [late])).rows[0].n);
  expect(lateInRestored === 0, 'work done after the backup must not be in the restore');
  step(`the ${late.length} requests started after the backup are not in the restore, as expected (window ${lostSeconds.toFixed(0)} s)`);

  const rtoS = restoreMs / 1000;
  result.restore = { dataSeconds: +(dataMs / 1000).toFixed(1), apiUpSeconds: +rtoS.toFixed(1), tables: Object.keys(before).length, rows: totalRows, attachmentsChecked: files.length, auditHeadSeq: srcHead.seq };
  result.dataLossWindowSecondsInThisRun = +lostSeconds.toFixed(0);
  result.pass = true;
  ok = true;
  console.log(`✓ DR drill passed: backup ${(backupMs / 1000).toFixed(1)} s, restore to a working API ${rtoS.toFixed(1)} s (NFR-06 target RTO 4 h, RPO 15 min needs a backup at least every 15 min or WAL archiving)`);
} finally {
  if (child) child.kill('SIGTERM');
  await restored?.end();
  await src.end();
  const admin = createPool(ADMIN_URL.toString());
  await admin.query(`DROP DATABASE IF EXISTS ${RESTORE_DB} WITH (FORCE)`).catch(() => undefined);
  await admin.end();
  // The drill's own bucket goes away again (a bucket holds on to storage volumes of the store).
  if (dstStoreForCleanup) {
    for (const k of restoredKeys) await dstStoreForCleanup.delete(k).catch(() => undefined);
    await dstStoreForCleanup.deleteBucket().catch(() => undefined);
  }
  rmSync(dir, { recursive: true, force: true });
  if (report) writeFileSync(report, JSON.stringify({ ...result, pass: ok }, null, 2));
}
