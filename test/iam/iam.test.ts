import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import type { Db } from '../../src/db/pool.js';
import { Directory, teamKeysFromGroups, type Principal, type Role } from '../../src/iam/directory.js';
import { AuthenticationError, OidcVerifier, bearerToken } from '../../src/iam/oidc.js';
import { ForbiddenError, Policy, decide, type Action, type Resource } from '../../src/iam/policy.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'http://localhost:8080/realms/workflow-dev';

describe('OIDC token verification', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const other = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  const verifier = new OidcVerifier({ issuer: ISSUER, audience: 'workflow-api', keys: createLocalJWKSet({ keys: [jwk] }) });
  const sign = (claims: Record<string, unknown>, opts: { key?: CryptoKey; iss?: string; aud?: string; exp?: string } = {}) =>
    new SignJWT({ preferred_username: 'bob', email: 'bob@example.test', groups: ['/org/team_b'], roles: ['task_worker'], ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setSubject('sub-bob').setIssuedAt().setIssuer(opts.iss ?? ISSUER).setAudience(opts.aud ?? 'workflow-api')
      .setExpirationTime(opts.exp ?? '5m')
      .sign(opts.key ?? privateKey);

  test('a valid token yields the identity claims', async () => {
    assert.deepEqual(await verifier.verify(await sign({})), {
      subject: 'sub-bob', username: 'bob', email: 'bob@example.test', name: null, groups: ['/org/team_b'], roles: ['task_worker'],
    });
  });

  test('wrong audience, wrong issuer, expired, foreign key, tampered and unsigned tokens are rejected', async () => {
    const good = await sign({});
    const [h, , s] = good.split('.');
    const forged = `${h}.${Buffer.from(JSON.stringify({ sub: 'sub-bob', roles: ['platform_admin'], iss: ISSUER, aud: 'workflow-api', exp: 9e9, iat: 1 })).toString('base64url')}.${s}`;
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${good.split('.')[1]}.`;
    for (const t of [
      await sign({}, { aud: 'account' }),
      await sign({}, { iss: 'http://evil.example/realms/workflow-dev' }),
      await sign({}, { exp: '-1h' }),
      await sign({}, { key: other.privateKey }),
      forged,
      unsigned,
    ]) {
      await assert.rejects(verifier.verify(t), AuthenticationError);
    }
  });

  test('bearer header parsing', () => {
    assert.equal(bearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
    assert.throws(() => bearerToken('Basic dXNlcg=='), AuthenticationError);
    assert.throws(() => bearerToken(undefined), AuthenticationError);
  });
});

describe('Directory sync and audit', () => {
  let db: Db;
  let dir: Directory;
  before(async () => {
    db = await freshDb();
    dir = new Directory(db);
    await dir.ensureOrgUnit('org', 'องค์กรตัวอย่าง');
    await dir.ensureOrgUnit('engineering', 'ฝ่ายวิศวกรรม', 'org');
    for (const t of ['team_a', 'team_b', 'team_c']) await dir.ensureTeam(t, t.toUpperCase(), 'engineering');
  });
  after(async () => { await db.end(); });

  const claims = (groups: string[], roles: string[]) => ({ subject: 'sub-bob', username: 'bob', email: 'bob@example.test', name: 'Bob', groups, roles });

  test('first login provisions the user; teams and roles follow the IdP on every login', async () => {
    const first = await dir.signIn(claims(['/org/team_b', '/org/team_x', '/other/admins'], ['task_worker', 'offline_access']));
    assert.deepEqual([...first.principal.teams], ['team_b']);
    assert.deepEqual([...first.principal.roles], ['task_worker']);
    assert.deepEqual([...first.principal.orgUnits], ['engineering']);
    assert.deepEqual(first.unknownTeams, ['team_x'], 'unknown team reported, not created');
    assert.equal((await db.query("SELECT 1 FROM iam.teams WHERE key = 'team_x'")).rowCount, 0);

    const moved = await dir.signIn(claims(['/org/team_c'], ['task_worker', 'workflow_designer']));
    assert.equal(moved.principal.userId, first.principal.userId);
    assert.deepEqual([...moved.principal.teams], ['team_c'], 'left team_b');
    assert.deepEqual([...moved.principal.roles].sort(), ['task_worker', 'workflow_designer']);
  });

  test('a deactivated user cannot sign in, and the attempt is audited', async () => {
    const { principal } = await dir.signIn(claims(['/org/team_c'], ['task_worker']));
    await dir.deactivate(principal.userId);
    await assert.rejects(dir.signIn(claims(['/org/team_c'], ['task_worker'])), /deactivated/);
    const last = await db.query("SELECT decision, reason FROM audit.log WHERE action = 'iam.sign_in' ORDER BY id DESC LIMIT 1");
    assert.deepEqual(last.rows[0], { decision: 'deny', reason: 'user deactivated' });
  });

  test('audit log is append-only', async () => {
    await db.query("INSERT INTO audit.log (action, resource_type, decision) VALUES ('test', 'test', 'info')");
    await assert.rejects(db.query('UPDATE audit.log SET decision = $1', ['allow']), /append-only/);
    await assert.rejects(db.query('DELETE FROM audit.log'), /append-only/);
    await assert.rejects(db.query('TRUNCATE audit.log'), /append-only|referenced in a foreign key/, 'refused: by the trigger, or first by the hash chain that references it');
  });

  test('policy denies are audited and enforce throws', async () => {
    const policy = new Policy(db);
    const p = principal(['task_worker'], ['team_b'], '00000000-0000-4000-8000-00000000b0b0');
    await assert.rejects(policy.enforce(p, 'task.complete', { type: 'task', id: 't1', team: 'team_a' }), ForbiddenError);
    const row = await db.query("SELECT action, resource_id, decision, reason FROM audit.log WHERE resource_id = 't1'");
    assert.deepEqual(row.rows, [{ action: 'task.complete', resource_id: 't1', decision: 'deny', reason: 'not a member of team_a' }]);
  });
});

function principal(roles: Role[], teams: string[], userId = 'u1'): Principal {
  return { userId, subject: `sub-${userId}`, username: userId, roles: new Set(roles), teams: new Set(teams), orgUnits: new Set(['engineering']) };
}

describe('Permission matrix (deny by default)', () => {
  const worker = principal(['task_worker'], ['team_b'], 'bob');
  const designer = principal(['workflow_designer'], [], 'dana');
  const approver = principal(['change_approver'], [], 'erin');
  const admin = principal(['platform_admin'], [], 'root');
  const nobody = principal([], ['team_b'], 'eve');
  const owner = principal(['process_owner'], ['platform'], 'olga');
  const auditor = principal(['auditor'], [], 'ann');
  // AT-26: the AI Service identity reads, and is refused everything else even with other roles.
  const ai = principal(['ai_service', 'change_approver', 'workflow_designer', 'platform_admin'], ['platform'], 'ai');
  const cases: Array<[Principal, Action, Resource, boolean]> = [
    [worker, 'task.complete', { type: 'task', team: 'team_b' }, true],
    [worker, 'task.complete', { type: 'task', team: 'team_a' }, false],
    [worker, 'task.complete', { type: 'task', team: 'team_b', assigneeUserId: 'someone-else' }, false],
    [worker, 'task.read', { type: 'task', team: 'team_b', assigneeUserId: 'someone-else' }, true],
    [worker, 'task.complete', { type: 'task', team: null }, false],
    [nobody, 'task.read', { type: 'task', team: 'team_b' }, false],
    [worker, 'workflow.edit', { type: 'workflow' }, false],
    [designer, 'workflow.edit', { type: 'workflow' }, true],
    [designer, 'workflow.publish', { type: 'workflow' }, false],
    [approver, 'workflow.publish', { type: 'workflow', authorUserId: 'dana' }, true],
    [approver, 'workflow.publish', { type: 'workflow', authorUserId: 'erin' }, false],
    [admin, 'workflow.publish', { type: 'workflow', authorUserId: 'dana' }, false],
    [admin, 'iam.manage', { type: 'user' }, true],
    [admin, 'task.reassign', { type: 'task', team: 'team_a' }, true],
    [worker, 'task.reassign', { type: 'task', team: 'team_b' }, false],
    [approver, 'audit.read', { type: 'audit' }, false],
    [ai, 'workflow.read', { type: 'workflow' }, true],
    [ai, 'workflow.publish', { type: 'change_request', authorUserId: 'dana' }, false],
    [ai, 'workflow.edit', { type: 'workflow' }, false],
    [ai, 'instance.start', { type: 'workflow' }, false],
    [owner, 'ops.manage', { type: 'workflow', team: 'platform' }, true],
    [owner, 'ops.read', { type: 'workflow', team: 'team_b' }, false],
    [owner, 'ops.read', { type: 'workflow' }, false],
    [owner, 'workflow.edit', { type: 'workflow' }, false],
    [owner, 'task.complete', { type: 'task', team: 'platform' }, false],
    [approver, 'ops.read', { type: 'workflow', team: 'platform' }, false],
    [admin, 'ops.manage', { type: 'workflow', team: 'team_b' }, true],
    [ai, 'ops.read', { type: 'workflow', team: 'platform' }, false],
    [auditor, 'audit.read', { type: 'audit' }, true],
    [auditor, 'workflow.read', { type: 'workflow' }, false],
    [auditor, 'ops.read', { type: 'workflow', team: 'platform' }, false],
    [admin, 'audit.read', { type: 'audit' }, true],
  ];
  for (const [p, action, r, allow] of cases) {
    test(`${p.username} ${action} ${JSON.stringify(r)} → ${allow ? 'allow' : 'deny'}`, () => {
      assert.equal(decide(p, action, r).allow, allow, decide(p, action, r).reason);
    });
  }

  test('group paths map to team keys', () => {
    assert.deepEqual(teamKeysFromGroups(['/org/team_b', '/org/team_b', '/org/Team-X', '/other/x', '/org/a/b']), ['team_b']);
  });
});

describe('Against the Dev/Test Keycloak (docker compose)', { skip: !process.env.KEYCLOAK_URL && 'KEYCLOAK_URL not set' }, () => {
  let db: Db;
  before(async () => { db = await freshDb(); });
  after(async () => { await db.end(); });

  test('a real token for bob verifies and maps to team_b', async () => {
    const base = process.env.KEYCLOAK_URL!.replace(/\/$/, '');
    const res = await fetch(`${base}/realms/workflow-dev/protocol/openid-connect/token`, {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'password', client_id: 'workflow-web', username: 'bob', password: 'dev-only-password', scope: 'openid' }),
    });
    assert.equal(res.status, 200);
    const { access_token } = (await res.json()) as { access_token: string };
    const claims = await new OidcVerifier({ issuer: `${base}/realms/workflow-dev`, audience: 'workflow-api' }).verify(access_token);
    const dir = new Directory(db);
    await dir.ensureOrgUnit('org', 'Org');
    await dir.ensureTeam('team_b', 'Team B', 'org');
    const { principal: p } = await dir.signIn(claims);
    assert.equal(p.username, 'bob');
    assert.deepEqual([...p.teams], ['team_b']);
    assert.deepEqual([...p.roles], ['task_worker']);
  });
});
