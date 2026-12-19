/**
 * Central-IdP sign-in (AUTH_MODE=oidc): a valid token is not enough. Only e-mails on the allow list
 * (or bootstrap administrators) get in, only a platform admin manages the list, roles and teams,
 * and every change is audited. Tokens look like Supabase Auth tokens (asymmetric, e-mail claims).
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
import { AuthenticationError, OidcVerifier } from '../../src/iam/oidc.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'https://central.example.test/auth/v1';
let db: Db;
let server: ApiServer;
let base: string;
let key: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let verifier: OidcVerifier;

const sign = (email: string | null, extra: Record<string, unknown> = {}, o: { aud?: string; k?: typeof key } = {}) =>
  new SignJWT({ ...(email ? { email } : {}), user_metadata: { email_verified: true, full_name: 'Test Person' }, ...extra })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${email ?? 'none'}`).setIssuer(ISSUER)
    .setAudience(o.aud ?? 'authenticated').setIssuedAt().setExpirationTime('5m').sign(o.k ?? key);
async function call(email: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { authorization: `Bearer ${await sign(email)}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
}

before(async () => {
  db = await freshDb();
  const kp = await generateKeyPair('RS256');
  key = kp.privateKey;
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: 'k', alg: 'RS256' }] });
  verifier = new OidcVerifier({ issuer: ISSUER, audience: 'authenticated', keys, managedLocally: true });
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'Org');
  await dir.ensureTeam('team_x', 'X', 'org');
  const { deps } = composeApi(db, { store: new MemoryStore(), keyring: null, provider: new DisabledProvider(), verifier });
  server = createApi({ ...deps, requireAllowlist: true, bootstrapAdmins: ['boss@example.test'] });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

test('the verifier takes e-mail and name from the token and leaves teams and roles to the platform', async () => {
  const c = await verifier.verify(await sign('Ann@Example.test'));
  assert.deepEqual(c, { subject: 'sub-Ann@Example.test', username: 'ann@example.test', email: 'ann@example.test', name: 'Test Person', groups: [], roles: [], managedLocally: true });
});

test('wrong audience, foreign key, missing or unverified e-mail are rejected', async () => {
  const other = await generateKeyPair('RS256');
  const unverified = await new SignJWT({ email: 'a@b.test', user_metadata: { email_verified: false } })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject('s').setIssuer(ISSUER).setAudience('authenticated')
    .setIssuedAt().setExpirationTime('5m').sign(key);
  for (const t of [await sign('a@b.test', {}, { aud: 'other' }), await sign('a@b.test', {}, { k: other.privateKey }), await sign(null), unverified, 'junk']) {
    await assert.rejects(verifier.verify(t), AuthenticationError);
  }
});

test('a valid token from someone not on the list is refused, once audited, and not repeated in the log', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await call('stranger@example.test', 'GET', '/api/me')).status, 403);
  const { rows } = await db.query(`SELECT data FROM audit.log WHERE action = 'iam.sign_in' AND decision = 'deny'`);
  assert.equal(rows.filter((r) => r.data.email === 'stranger@example.test').length, 1);
});

test('a bootstrap administrator gets in and manages the list; everyone else is refused', async () => {
  assert.equal((await call('boss@example.test', 'GET', '/api/me')).body.roles[0], 'platform_admin');
  const add = await call('boss@example.test', 'POST', '/api/admin/access', { email: ' Worker@Example.test ', note: 'trial' });
  assert.deepEqual([add.status, add.body.email], [200, 'worker@example.test']);
  assert.equal((await call('worker@example.test', 'GET', '/api/me')).status, 200);
  for (const [m, p, b] of [['GET', '/api/admin/access'], ['POST', '/api/admin/access', { email: 'x@y.test' }]] as const) {
    assert.equal((await call('worker@example.test', m, p, b)).status, 403);
  }
  assert.equal((await call('boss@example.test', 'POST', '/api/admin/access', { email: 'not-an-email' })).status, 422);
});

test('roles and teams are set by the administrator and survive the next sign-in', async () => {
  const list = (await call('boss@example.test', 'GET', '/api/admin/access')).body as Array<any>;
  const worker = list.find((r) => r.email === 'worker@example.test');
  assert.deepEqual([worker.allowed, worker.roles, worker.name], [true, [], 'Test Person']);
  assert.equal((await call('boss@example.test', 'PUT', `/api/admin/users/${worker.userId}/roles`, { roles: ['workflow_designer', 'task_worker'] })).status, 200);
  assert.equal((await call('boss@example.test', 'PUT', `/api/admin/users/${worker.userId}/teams`, { teams: ['team_x'] })).status, 200);
  assert.equal((await call('boss@example.test', 'PUT', `/api/admin/users/${worker.userId}/roles`, { roles: ['superuser'] })).status, 422);
  assert.equal((await call('boss@example.test', 'PUT', `/api/admin/users/${worker.userId}/teams`, { teams: ['nope'] })).status, 422);
  const me = (await call('worker@example.test', 'GET', '/api/me')).body;
  assert.deepEqual([me.roles, me.teams], [['task_worker', 'workflow_designer'], ['team_x']]);
});

test('revoking stops access at once; an administrator cannot lock themselves or a bootstrap admin out', async () => {
  assert.equal((await call('boss@example.test', 'DELETE', '/api/admin/access/worker%40example.test')).status, 200);
  assert.equal((await call('worker@example.test', 'GET', '/api/me')).status, 403);
  assert.equal((await call('boss@example.test', 'DELETE', '/api/admin/access/boss%40example.test')).status, 409);
  const boss = (await call('boss@example.test', 'GET', '/api/me')).body;
  assert.equal((await call('boss@example.test', 'PUT', `/api/admin/users/${boss.userId}/roles`, { roles: ['task_worker'] })).status, 409);
  // Allowing again restores access.
  await call('boss@example.test', 'POST', '/api/admin/access', { email: 'worker@example.test' });
  assert.equal((await call('worker@example.test', 'GET', '/api/me')).status, 200);
});

test('every change is in the audit log', async () => {
  const { rows } = await db.query(`SELECT action FROM audit.log WHERE action LIKE 'iam.access.%' OR action LIKE 'iam.user.%' ORDER BY id`);
  const actions = rows.map((r) => r.action);
  for (const a of ['iam.access.allow', 'iam.access.revoke', 'iam.user.roles', 'iam.user.teams']) assert.ok(actions.includes(a), a);
});

test('the administrator turns self-approval on and off, and it is audited', async () => {
  assert.deepEqual((await call('boss@example.test', 'GET', '/api/admin/settings')).body, { allowSelfApproval: true }, 'on by default');
  assert.equal((await call('boss@example.test', 'PUT', '/api/admin/settings', { allowSelfApproval: 'yes' })).status, 422);
  assert.deepEqual((await call('boss@example.test', 'PUT', '/api/admin/settings', { allowSelfApproval: false })).body, { allowSelfApproval: false });
  assert.deepEqual((await call('boss@example.test', 'GET', '/api/admin/settings')).body, { allowSelfApproval: false });
  const { rows } = await db.query(`SELECT data FROM audit.log WHERE action = 'iam.settings.update'`);
  assert.deepEqual(rows.map((r) => r.data), [{ allowSelfApproval: false }]);
});

test('an allowed e-mail has a user before first sign-in, with teams set in advance, and the first sign-in binds to it', async () => {
  const add = await call('boss@example.test', 'POST', '/api/admin/access', { email: 'Newbie@Example.test' });
  assert.equal(add.status, 200);
  const row = ((await call('boss@example.test', 'GET', '/api/admin/access')).body as Array<any>).find((r) => r.email === 'newbie@example.test');
  assert.ok(row.userId, 'user row exists before any sign-in');
  assert.equal(row.lastLogin, null);
  assert.equal((await call('boss@example.test', 'PUT', `/api/admin/users/${row.userId}/teams`, { teams: ['team_x'] })).status, 200);
  // Team notifications can already reach them.
  const members = await db.query(
    `SELECT u.email FROM iam.teams t JOIN iam.team_members m ON m.team_id = t.id JOIN iam.users u ON u.id = m.user_id
      WHERE t.key = 'team_x' AND u.active AND u.email = 'newbie@example.test'`);
  assert.equal(members.rowCount, 1);
  // Allowing again does not create a second row.
  await call('boss@example.test', 'POST', '/api/admin/access', { email: 'newbie@example.test' });
  assert.equal((await db.query(`SELECT 1 FROM iam.users WHERE lower(email) = 'newbie@example.test'`)).rowCount, 1);
  const me = (await call('newbie@example.test', 'GET', '/api/me')).body;
  assert.equal(me.userId, row.userId, 'same user, subject now the IdP subject');
  assert.deepEqual(me.teams, ['team_x']);
  const { rows } = await db.query(`SELECT subject FROM iam.users WHERE id = $1`, [row.userId]);
  assert.equal(rows[0].subject, 'sub-newbie@example.test');
});
