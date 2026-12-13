/**
 * Realtime push: a change committed in the database reaches open event streams as a topic name only
 * (no row, id or team); people only get the topics they may read; no token, no stream; a person's
 * open streams are capped; a lost database connection makes streams resync once it is back.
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
import { OidcVerifier } from '../../src/iam/oidc.js';
import { freshDb } from '../helpers.js';
import type { RealtimeHub } from '../../src/api/realtime.js';

const ISSUER = 'https://central.example.test/auth/v1';
let db: Db;
let server: ApiServer;
let hub: RealtimeHub;
let base: string;
let key: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
const BOSS = 'boss@example.test';
const DESIGNER = 'designer@example.test';

const sign = (email: string) =>
  new SignJWT({ email, user_metadata: { email_verified: true, full_name: email.split('@')[0] } })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${email}`).setIssuer(ISSUER)
    .setAudience('authenticated').setIssuedAt().setExpirationTime('5m').sign(key);
async function call(email: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { authorization: `Bearer ${await sign(email)}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}

/** An open event stream: collects parsed events; `next` waits for one that matches. */
async function open(email: string) {
  const ac = new AbortController();
  const res = await fetch(`${base}/api/events`, { headers: { authorization: `Bearer ${await sign(email)}` }, signal: ac.signal });
  const events: Array<{ event: string; data: any }> = [];
  const waiters: Array<() => void> = [];
  if (res.status === 200) {
    void (async () => {
      const dec = new TextDecoder(); let buf = '';
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          buf += dec.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = /^event: (.*)$/m.exec(block)?.[1]; const data = /^data: (.*)$/m.exec(block)?.[1];
            if (ev && data) { events.push({ event: ev, data: JSON.parse(data) }); waiters.splice(0).forEach((w) => w()); }
          }
        }
      } catch { /* aborted */ }
    })();
  }
  const next = async (pred: (e: { event: string; data: any }) => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    for (;;) {
      const hit = events.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`no matching event; got ${JSON.stringify(events)}`);
      await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 100); });
    }
  };
  return { status: res.status, events, next, close: () => ac.abort() };
}

before(async () => {
  db = await freshDb();
  const kp = await generateKeyPair('RS256');
  key = kp.privateKey;
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: 'k', alg: 'RS256' }] });
  const verifier = new OidcVerifier({ issuer: ISSUER, audience: 'authenticated', keys, managedLocally: true });
  const { deps } = composeApi(db, { store: new MemoryStore(), keyring: null, provider: new DisabledProvider(), verifier });
  hub = deps.realtime!;
  await hub.start();
  server = createApi({ ...deps, requireAllowlist: true, bootstrapAdmins: [BOSS], principalTtlMs: 0 });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await call(BOSS, 'POST', '/api/admin/org-units', { key: 'org', name: 'Org' });
  await call(BOSS, 'POST', '/api/admin/access', { email: DESIGNER });
});
after(async () => {
  await hub.close();
  await new Promise((r) => server.close(r));
  await db.end();
});

test('no token, no stream', async () => {
  const res = await fetch(`${base}/api/events`);
  assert.equal(res.status, 401);
  await res.body?.cancel();
});

test('a change is pushed as a topic only, and only to people who may read that topic', async () => {
  const boss = await open(BOSS);
  const other = await open(DESIGNER);
  const bossReady = await boss.next((e) => e.event === 'ready');
  const otherReady = await other.next((e) => e.event === 'ready');
  assert.ok(bossReady.data.topics.includes('access'));
  assert.ok(!otherReady.data.topics.includes('access'), 'access changes are for administrators');
  assert.ok(otherReady.data.topics.includes('work') && otherReady.data.topics.includes('teams'));

  await call(BOSS, 'POST', '/api/admin/teams', { key: 'secret_team', name: 'Secret team', orgUnit: 'org' });
  const ev = await other.next((e) => e.event === 'change' && e.data.topics.includes('teams'));
  assert.deepEqual(Object.keys(ev.data), ['topics'], 'no payload besides topic names');
  await boss.next((e) => e.event === 'change' && e.data.topics.includes('teams'));

  await call(BOSS, 'POST', '/api/admin/access', { email: 'new@example.test' });
  await boss.next((e) => e.event === 'change' && e.data.topics.includes('access'));
  await new Promise((r) => setTimeout(r, 300));
  const seen = JSON.stringify(other.events);
  assert.ok(!seen.includes('access') || !other.events.some((e) => e.event === 'change' && e.data.topics.includes('access')), 'designer never gets access events');
  assert.ok(!seen.includes('secret_team') && !seen.includes('Secret'), 'no data on the stream');
  boss.close(); other.close();
});

test('a login that changes nothing stays silent', async () => {
  const s = await open(DESIGNER);
  await s.next((e) => e.event === 'ready');
  await call(DESIGNER, 'GET', '/api/me');
  await call(DESIGNER, 'GET', '/api/me');
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(s.events.filter((e) => e.event === 'change'), []);
  s.close();
});

test('a person may keep only a few streams open', async () => {
  const opened = [];
  for (let i = 0; i < 8; i++) opened.push(await open(DESIGNER));
  assert.ok(opened.every((s) => s.status === 200));
  const ninth = await open(DESIGNER);
  assert.equal(ninth.status, 429);
  opened.forEach((s) => s.close());
});

test('after the database connection is lost, streams resync when it is back', async () => {
  const s = await open(BOSS);
  await s.next((e) => e.event === 'ready');
  const killer = await db.connect();
  // End the hub's listening session on the server.
  await killer.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query = 'LISTEN wf_change' AND pid <> pg_backend_pid()`);
  killer.release();
  await s.next((e) => e.event === 'change' && e.data.resync === true, 8000);
  // And it works again afterwards.
  await call(BOSS, 'POST', '/api/admin/teams', { key: 'again', name: 'Again', orgUnit: 'org' });
  await s.next((e) => e.event === 'change' && e.data.topics.includes('teams') && !e.data.resync);
  s.close();
});
