/**
 * Teams from the web UI: a new installation starts with no teams, so the platform admin creates the
 * org unit and its teams, renames them and deactivates them without touching the database. Keys are
 * unique and fixed, names readable, teams stay in their org unit, a team in use is deactivated rather
 * than deleted, and every change is audited.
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

const ISSUER = 'https://central.example.test/auth/v1';
let db: Db;
let server: ApiServer;
let base: string;
let key: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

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
const BOSS = 'boss@example.test';
const DESIGNER = 'designer@example.test';
const teamOf = async (k: string) => ((await call(BOSS, 'GET', '/api/admin/teams')).body as any[]).find((t) => t.key === k);

before(async () => {
  db = await freshDb();
  const kp = await generateKeyPair('RS256');
  key = kp.privateKey;
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: 'k', alg: 'RS256' }] });
  const verifier = new OidcVerifier({ issuer: ISSUER, audience: 'authenticated', keys, managedLocally: true });
  const { deps } = composeApi(db, { store: new MemoryStore(), keyring: null, provider: new DisabledProvider(), verifier });
  server = createApi({ ...deps, requireAllowlist: true, bootstrapAdmins: [BOSS], principalTtlMs: 0 });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

test('an empty installation: the admin adds the org unit and a team from the API, nobody else may', async () => {
  assert.deepEqual((await call(BOSS, 'GET', '/api/teams')).body, []);
  assert.equal((await call(BOSS, 'POST', '/api/admin/org-units', { key: 'org', name: 'องค์กร' })).status, 200);
  const made = await call(BOSS, 'POST', '/api/admin/teams', { key: 'licensing', name: '  ทีมขอใบอนุญาต   (Licensing) ', orgUnit: 'org' });
  assert.deepEqual([made.status, made.body], [200, { key: 'licensing' }]);
  const t = await teamOf('licensing');
  assert.deepEqual([t.name, t.orgUnit, t.active, t.members, t.workflows], ['ทีมขอใบอนุญาต (Licensing)', 'org', true, 0, 0]);
  assert.deepEqual((await call(BOSS, 'GET', '/api/teams')).body, [{ key: 'licensing', name: 'ทีมขอใบอนุญาต (Licensing)', orgUnit: 'org' }]);

  await call(BOSS, 'POST', '/api/admin/access', { email: DESIGNER });
  for (const [m, p, b] of [['GET', '/api/admin/teams'], ['POST', '/api/admin/teams', { key: 'x', name: 'x', orgUnit: 'org' }],
    ['PATCH', '/api/admin/teams/licensing', { name: 'x' }], ['DELETE', '/api/admin/teams/licensing']] as const) {
    assert.equal((await call(DESIGNER, m, p, b)).status, 403, `${m} ${p}`);
  }
});

test('keys are unique and well-formed, names readable and unique within the org unit', async () => {
  const bad: Array<[unknown, number]> = [
    [{ key: 'Licensing', name: 'x', orgUnit: 'org' }, 422],
    [{ key: '1team', name: 'x', orgUnit: 'org' }, 422],
    [{ key: 'ok_key', name: '   ', orgUnit: 'org' }, 422],
    [{ key: 'ok_key', name: 'x'.repeat(121), orgUnit: 'org' }, 422],
    [{ key: 'ok_key', name: 'x', orgUnit: 'nowhere' }, 422],
    [{ key: 'licensing', name: 'อื่น', orgUnit: 'org' }, 409],
    [{ key: 'other', name: 'ทีมขอใบอนุญาต (LICENSING)', orgUnit: 'org' }, 409],
  ];
  for (const [b, status] of bad) assert.equal((await call(BOSS, 'POST', '/api/admin/teams', b)).status, status, JSON.stringify(b));
  await call(BOSS, 'POST', '/api/admin/org-units', { key: 'north', name: 'ภาคเหนือ', parent: 'org' });
  const moved = await call(BOSS, 'POST', '/api/admin/teams', { key: 'licensing', name: 'y', orgUnit: 'north' });
  assert.equal(moved.status, 409);
  assert.match(moved.body.message, /do not move/);
  // The same name in another org unit is fine.
  assert.equal((await call(BOSS, 'POST', '/api/admin/teams', { key: 'north_licensing', name: 'ทีมขอใบอนุญาต (Licensing)', orgUnit: 'north' })).status, 200);
});

test('rename keeps the key; deactivate hides the team from new work, reactivate brings it back', async () => {
  const r = await call(BOSS, 'PATCH', '/api/admin/teams/licensing', { name: 'ทีมใบอนุญาต' });
  assert.deepEqual([r.status, r.body], [200, { key: 'licensing', name: 'ทีมใบอนุญาต', active: true }]);
  assert.equal((await call(BOSS, 'PATCH', '/api/admin/teams/licensing', {})).status, 422);
  assert.equal((await call(BOSS, 'PATCH', '/api/admin/teams/licensing', { active: 'no' })).status, 422);
  assert.equal((await call(BOSS, 'PATCH', '/api/admin/teams/nope', { name: 'x' })).status, 404);

  // A designer in the team can create a workflow it owns.
  await call(DESIGNER, 'GET', '/api/me');
  const user = ((await call(BOSS, 'GET', '/api/admin/access')).body as any[]).find((u) => u.email === DESIGNER);
  assert.ok(user?.userId);
  assert.equal((await call(BOSS, 'PUT', `/api/admin/users/${user.userId}/roles`, { roles: ['workflow_designer'] })).status, 200);
  assert.equal((await call(BOSS, 'PUT', `/api/admin/users/${user.userId}/teams`, { teams: ['licensing'] })).status, 200);
  const body = { graph: { nodes: [{ id: 'start', type: 'start' }, { id: 'check', type: 'task', assignee: 'licensing' }, { id: 'end', type: 'end' }], edges: [{ from: 'start', to: 'check' }, { from: 'check', to: 'end' }] }, screens: {} };
  const wf = await call(DESIGNER, 'POST', '/api/artifacts', { kind: 'workflow', key: 'permit', name: 'ขออนุญาต', ownerTeam: 'licensing', body });
  assert.equal(wf.status, 200, JSON.stringify(wf.body));
  assert.deepEqual([(await teamOf('licensing')).members, (await teamOf('licensing')).workflows], [1, 1]);

  const off = await call(BOSS, 'PATCH', '/api/admin/teams/licensing', { active: false });
  assert.deepEqual([off.status, off.body.active], [200, false]);
  assert.ok(!((await call(DESIGNER, 'GET', '/api/teams')).body as any[]).some((t) => t.key === 'licensing'));
  assert.equal((await teamOf('licensing')).active, false);
  // No new workflows for it; members keep their membership, nobody new joins.
  const blocked = await call(DESIGNER, 'POST', '/api/artifacts', { kind: 'workflow', key: 'permit2', name: 'x', ownerTeam: 'licensing', body });
  assert.equal(blocked.status, 422);
  assert.match(blocked.body.message, /deactivated/);
  assert.deepEqual((await call(DESIGNER, 'GET', '/api/me')).body.teams, ['licensing']);
  const boss = (await call(BOSS, 'GET', '/api/me')).body;
  const join = await call(BOSS, 'PUT', `/api/admin/users/${boss.userId}/teams`, { teams: ['licensing'] });
  assert.equal(join.status, 422);
  // Creating the key again is refused with a hint to reactivate.
  const again = await call(BOSS, 'POST', '/api/admin/teams', { key: 'licensing', name: 'ใหม่', orgUnit: 'org' });
  assert.equal(again.status, 409);
  assert.match(again.body.message, /reactivate/);

  assert.equal((await call(BOSS, 'PATCH', '/api/admin/teams/licensing', { active: true })).status, 200);
  assert.ok(((await call(DESIGNER, 'GET', '/api/teams')).body as any[]).some((t) => t.key === 'licensing'));
});

test('a team in use cannot be deleted; an unused one can', async () => {
  const inUse = await call(BOSS, 'DELETE', '/api/admin/teams/licensing');
  assert.equal(inUse.status, 409);
  assert.match(inUse.body.message, /deactivate it instead/);
  assert.ok(await teamOf('licensing'));
  assert.equal((await call(BOSS, 'POST', '/api/admin/teams', { key: 'typo_team', name: 'พิมพ์ผิด', orgUnit: 'org' })).status, 200);
  assert.equal((await call(BOSS, 'DELETE', '/api/admin/teams/typo_team')).status, 200);
  assert.equal(await teamOf('typo_team'), undefined);
  assert.equal((await call(BOSS, 'DELETE', '/api/admin/teams/typo_team')).status, 404);
});

test('every team change is in the audit log with who did it', async () => {
  const { rows } = await db.query(`SELECT action, resource_id, decision, actor_id, data FROM audit.log WHERE action LIKE 'iam.team.%' ORDER BY id`);
  const seen = rows.map((r) => `${r.action} ${r.resource_id}`);
  for (const a of ['iam.team.create licensing', 'iam.team.rename licensing', 'iam.team.deactivate licensing', 'iam.team.reactivate licensing', 'iam.team.create typo_team', 'iam.team.delete typo_team']) {
    assert.ok(seen.includes(a), a);
  }
  assert.ok(rows.every((r) => r.decision === 'info' && r.actor_id));
  assert.deepEqual(rows.find((r) => r.action === 'iam.team.rename')!.data, { from: 'ทีมขอใบอนุญาต (Licensing)', to: 'ทีมใบอนุญาต' });
});
