/**
 * Phase 6 item 3: load test on one machine against the real API, worker, PostgreSQL and Keycloak
 * (NFR-01..04, TEST_PLAN §1 "p95 passes at 1.5x the assumed load").
 *
 *  A. Reads (NFR-01, NFR-03): 450 concurrent users (1.5 x 300) work the inbox for 30 s: list the
 *     team queue, open a task screen, read who they are, with 1 s of think time between actions.
 *  B. Engine (NFR-02, NFR-04): 1.5 x the peak day. 5,000 new requests/day with a 5x peak in an
 *     8-hour working day is 0.87/s; the script starts a burst of 750 at once (an hour of the peak
 *     in seconds), team A and team B complete them with 20 workers each, and the time from each
 *     Submit to the next Task existing is read from the database.
 *
 * Dev/Test only. Needs the same services as scripts/ui-smoke.ts and an API started with
 * RATE_LIMIT_PER_MINUTE=1000000 (the limiter would otherwise throttle the test itself).
 *   npx tsx scripts/load-test.ts [reportJson]
 */
import { writeFileSync } from 'node:fs';
import { createPool } from '../src/db/pool.js';

const API = process.env.API_URL ?? 'http://127.0.0.1:3001';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const VUS = Number(process.env.LOAD_VUS ?? 450);
const READ_SECONDS = Number(process.env.LOAD_SECONDS ?? 30);
const BURST = Number(process.env.LOAD_BURST ?? 750);
const report = process.argv.find((a) => a.endsWith('.json'));

async function token(username: string): Promise<string> {
  const res = await fetch(`${KC}/realms/workflow-dev/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'password', client_id: 'workflow-web', username, password: 'dev-only-password', scope: 'openid' }),
  });
  if (!res.ok) throw new Error(`token for ${username}: ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}

const pct = (xs: number[], q: number) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]!;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Timing { name: string; ms: number; status: number }
async function timed(timings: Timing[], name: string, tok: string, method: string, path: string, body?: unknown) {
  const t0 = performance.now();
  let status = 0;
  let json: any = null;
  try {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    status = res.status;
    json = await res.json().catch(() => null);
  } catch { status = 0; }
  timings.push({ name, ms: performance.now() - t0, status });
  return { status, json };
}
async function pool<T>(items: T[], n: number, f: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { for (;;) { const k = i++; if (k >= items.length) return; await f(items[k]!); } }));
}
const summary = (timings: Timing[]) => {
  const names = [...new Set(timings.map((t) => t.name))];
  return Object.fromEntries([...names, 'all'].map((n) => {
    const xs = timings.filter((t) => n === 'all' || t.name === n);
    const ok = xs.filter((t) => t.status >= 200 && t.status < 300);
    return [n, { count: xs.length, errors: xs.length - ok.length, p50: Math.round(pct(ok.map((t) => t.ms), 0.5)), p95: Math.round(pct(ok.map((t) => t.ms), 0.95)), p99: Math.round(pct(ok.map((t) => t.ms), 0.99)) }];
  }));
};

const db = createPool();
const result: Record<string, unknown> = { at: new Date().toISOString(), machine: { cpus: (await import('node:os')).cpus().length }, vus: VUS, burst: BURST };
let failed = false;
try {
  // ------------------------------------------------------------ A. reads
  const alice = await token('alice');
  const bob = await token('bob');
  const carol = await token('carol');
  const seedTimings: Timing[] = [];
  const seeded: string[] = [];
  await pool(Array.from({ length: 60 }), 10, async () => {
    const r = await timed(seedTimings, 'start', alice, 'POST', '/api/workflows/engineering/instances', { input: {} });
    if (r.status === 200) seeded.push(r.json.instanceId);
  });
  if (seeded.length !== 60) throw new Error(`could not seed the inbox: ${seeded.length} of 60`);
  await sleep(2000);
  const tasks: any[] = (await timed([], 'x', alice, 'GET', '/api/tasks?view=team')).json ?? [];
  if (!tasks.length) throw new Error('no tasks to open');

  const toks = [alice, bob, carol];
  const runReads = async (label: string, key: string) => {
    const reads: Timing[] = [];
    const end = Date.now() + READ_SECONDS * 1000;
    await Promise.all(Array.from({ length: VUS }, async (_, i) => {
      const tok = toks[i % 3]!;
      await sleep((i * 1000) / VUS); // ramp over one second
      while (Date.now() < end) {
        await timed(reads, 'GET /api/tasks?view=team', tok, 'GET', '/api/tasks?view=team');
        await sleep(1000);
        if (i % 3 === 0) {
          const t = tasks[Math.floor(Math.random() * tasks.length)]!;
          await timed(reads, 'GET /api/tasks/:id/screen', alice, 'GET', `/api/tasks/${t.taskId}/screen`);
          await sleep(1000);
        }
        await timed(reads, 'GET /api/me', tok, 'GET', '/api/me');
        await sleep(1000);
      }
    }));
    const sm = summary(reads) as Record<string, { p95: number; errors: number; count: number }>;
    result[key] = { seconds: READ_SECONDS, throughputPerSecond: Math.round(reads.length / READ_SECONDS), ...sm };
    const screenP95 = sm['GET /api/tasks/:id/screen']?.p95 ?? 0;
    const allP95 = sm.all!.p95;
    const ok = allP95 < 500 && screenP95 < 2000 && sm.all!.errors === 0;
    result[`${key}Pass`] = ok;
    console.log(`${ok ? '✓' : '✗'} ${label}: ${reads.length} requests, p95 ${allP95} ms (target < 500), screen p95 ${screenP95} ms (target < 2000), errors ${sm.all!.errors}`);
    if (!ok) failed = true;
  };
  await runReads(`A. reads at ${VUS} concurrent users, 60 open tasks`, 'reads');

  // ------------------------------------------------------------ B. engine burst
  const t0 = new Date();
  const burst: Timing[] = [];
  const started = performance.now();
  const ids: string[] = [];
  await pool(Array.from({ length: BURST }), 50, async () => {
    const r = await timed(burst, 'start', alice, 'POST', '/api/workflows/engineering/instances', { input: {} });
    if (r.status === 200) ids.push(r.json.instanceId);
  });
  const startedMs = performance.now() - started;
  const complete = async (who: string, tok: string, node: string, data: unknown, expect: number) => {
    for (let round = 0; round < 40; round++) {
      const list: any[] = (await timed([], 'x', tok, 'GET', '/api/tasks?view=team')).json ?? [];
      const mine = list.filter((t) => t.nodeId === node && ids.includes(t.instanceId) && !t.claimedBy);
      if (!mine.length) { if (round > 3 && !list.some((t) => t.nodeId === node && ids.includes(t.instanceId))) return; await sleep(500); continue; }
      await pool(mine, 20, async (t) => {
        const c = await timed(burst, `claim ${node}`, tok, 'POST', `/api/tasks/${t.taskId}/claim`);
        if (c.status === 200) await timed(burst, `complete ${node}`, tok, 'POST', `/api/tasks/${t.taskId}/complete`, { data });
      });
    }
    void who; void expect;
  };
  const aData = { a_request: { customer: { name: 'ลูกค้าทดสอบ', phone: '021234567' }, location: { type: 'Point', coordinates: [100.5, 13.75] } } };
  const bData = { b_design: { route_length_m: 420, cable_type: 'FO-24', needs_permit: false } };
  await complete('alice', alice, 'a_request', aData, ids.length);
  await complete('bob', bob, 'b_design', bData, ids.length);
  const totalMs = performance.now() - started;
  // Hop latency: a task completes, then the next task exists (NFR-04), straight from the database.
  const hops = await db.query<{ ms: number }>(
    `SELECT extract(epoch FROM (n.created_at - p.completed_at)) * 1000 AS ms
       FROM rt.tasks p JOIN rt.tasks n ON n.instance_id = p.instance_id AND n.created_at >= p.completed_at AND n.id <> p.id
      WHERE p.instance_id = ANY($1) AND p.completed_at >= $2 AND p.node_id IN ('a_request', 'b_design')
        AND ((p.node_id = 'a_request' AND n.node_id = 'b_design') OR (p.node_id = 'b_design' AND n.node_id = 'c_approve'))`,
    [ids, t0],
  );
  const hopMs = hops.rows.map((r) => Number(r.ms));
  const done = await db.query(`SELECT count(*)::int AS n FROM rt.tasks WHERE instance_id = ANY($1) AND node_id = 'c_approve' AND status = 'open'`, [ids]);
  const engine = {
    started: ids.length, startSeconds: +(startedMs / 1000).toFixed(1), startsPerSecond: +(ids.length / (startedMs / 1000)).toFixed(1),
    reachedTeamC: done.rows[0].n, totalSeconds: +(totalMs / 1000).toFixed(1),
    hops: hopMs.length, hopP50: Math.round(pct(hopMs, 0.5)), hopP95: Math.round(pct(hopMs, 0.95)), hopP99: Math.round(pct(hopMs, 0.99)),
    api: summary(burst),
  };
  result.engine = engine;
  const apiAll = (engine.api as Record<string, { errors: number; p95: number }>).all!;
  const engineOk = ids.length === BURST && done.rows[0].n === BURST && engine.hopP95 < 2000 && apiAll.errors === 0;
  result.enginePass = engineOk;
  console.log(`${engineOk ? '✓' : '✗'} B. burst of ${BURST}: all ${done.rows[0].n} reached team C in ${engine.totalSeconds} s; Submit → next task p50 ${engine.hopP50} ms, p95 ${engine.hopP95} ms (target < 2000), API errors ${apiAll.errors}, API p95 ${apiAll.p95} ms`);
  if (!engineOk) failed = true;

  // The same reads again with the queues full of the burst's work (about 750 open tasks).
  const big: any[] = (await timed([], 'x', carol, 'GET', '/api/tasks?view=team')).json ?? [];
  tasks.splice(0, tasks.length, ...((await timed([], 'x', alice, 'GET', '/api/tasks?view=team')).json ?? big));
  if (tasks.length) await runReads(`C. reads at ${VUS} concurrent users, ${big.length} tasks in team C's queue`, 'readsLoaded');
} finally {
  await db.end();
  if (report) writeFileSync(report, JSON.stringify(result, null, 2));
}
if (failed) process.exit(1);
