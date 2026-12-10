import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import type { Db } from '../../src/db/pool.js';
import { AccessVerifier, accessToken } from '../../src/iam/access.js';
import { Directory } from '../../src/iam/directory.js';
import { AuthenticationError } from '../../src/iam/oidc.js';
import { R2Store } from '../../src/files/r2.js';
import { freshDb } from '../helpers.js';

const TEAM = 'https://acme.cloudflareaccess.com';
const AUD = 'aud-tag-1';

describe('Cloudflare Access sign-in', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  const verifier = new AccessVerifier({ teamDomain: TEAM, audience: AUD, keys: createLocalJWKSet({ keys: [jwk] }) });
  const sign = (claims: Record<string, unknown>, o: { key?: CryptoKey; iss?: string; aud?: string } = {}) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setSubject('sub-1').setIssuedAt()
      .setIssuer(o.iss ?? TEAM).setAudience(o.aud ?? AUD).setExpirationTime('5m').sign(o.key ?? privateKey);

  test('a valid token yields claims that leave teams and roles to the platform', async () => {
    const c = await verifier.verify(await sign({ email: 'Ann@Example.test', name: 'Ann' }));
    assert.deepEqual(c, { subject: 'sub-1', username: 'ann@example.test', email: 'ann@example.test', name: 'Ann', groups: [], roles: [], managedLocally: true });
  });

  test('wrong audience, wrong issuer, foreign key and service tokens (no e-mail) are rejected', async () => {
    for (const t of [
      await sign({ email: 'a@b.test' }, { aud: 'other' }),
      await sign({ email: 'a@b.test' }, { iss: 'https://evil.cloudflareaccess.com' }),
      await sign({ email: 'a@b.test' }, { key: other.privateKey }),
      await sign({}),
      'not-a-token',
    ]) await assert.rejects(verifier.verify(t), AuthenticationError);
  });

  test('configuration must be complete and the team domain must be https', () => {
    assert.throws(() => new AccessVerifier({ teamDomain: 'http://x.test', audience: AUD }));
    assert.throws(() => new AccessVerifier({ teamDomain: TEAM, audience: '' }));
  });

  test('the token is read from the Access header only', () => {
    assert.equal(accessToken({ 'cf-access-jwt-assertion': 'a.b.c' }), 'a.b.c');
    assert.throws(() => accessToken({ authorization: 'Bearer a.b.c' }), AuthenticationError);
    assert.throws(() => accessToken({ 'cf-access-jwt-assertion': 'a b' }), AuthenticationError);
  });
});

describe('sign-in with locally managed teams and roles', () => {
  let db: Db;
  before(async () => { db = await freshDb(); });
  after(async () => db.end());

  test('a sign-in never removes roles and teams an administrator granted', async () => {
    const dir = new Directory(db);
    await dir.ensureOrgUnit('ou', 'OU');
    await dir.ensureTeam('team_a', 'A', 'ou');
    const claims = { subject: 's1', username: 'x@y.test', email: 'x@y.test', name: null, groups: [], roles: [], managedLocally: true };
    const first = await dir.signIn(claims);
    await db.query(`INSERT INTO iam.user_roles (user_id, role) VALUES ($1, 'workflow_designer')`, [first.principal.userId]);
    await db.query(`INSERT INTO iam.team_members (team_id, user_id) SELECT id, $1 FROM iam.teams WHERE key = 'team_a'`, [first.principal.userId]);
    const again = (await dir.signIn(claims)).principal;
    assert.deepEqual([...again.roles], ['workflow_designer']);
    assert.deepEqual([...again.teams], ['team_a']);
  });

  test('a bootstrap administrator holds platform_admin from the first sign-in, others do not', async () => {
    const dir = new Directory(db, ['boss@y.test']);
    const mk = (email: string) => ({ subject: `s-${email}`, username: email, email, name: null, groups: [], roles: [], managedLocally: true });
    assert.deepEqual([...(await dir.signIn(mk('Boss@Y.test'))).principal.roles], ['platform_admin']);
    assert.deepEqual([...(await dir.signIn(mk('other@y.test'))).principal.roles], []);
  });
});

describe('R2 store', () => {
  const objects = new Map<string, Uint8Array>();
  const store = new R2Store({
    async put(k, v) { objects.set(k, new Uint8Array(v as Uint8Array)); },
    async get(k) { const v = objects.get(k); return v ? { arrayBuffer: async () => v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer } : null; },
    async delete(k) { objects.delete(k); },
  });
  test('put, get and delete round-trip bytes; a missing object is an error', async () => {
    await store.ensureBucket();
    await store.put('a/b', Buffer.from('hello'), 'text/plain');
    assert.equal((await store.get('a/b')).toString(), 'hello');
    await store.delete('a/b');
    await assert.rejects(store.get('a/b'), /404/);
  });
});
