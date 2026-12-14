/**
 * The AI agent settings page: only the platform admin reads or changes it, switching to the real
 * model needs an explicit confirmation and a key in the environment, the key never appears in any
 * answer or in the audit log, changes apply without a restart, and every change and test is audited.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { composeApi } from '../../src/api/compose.js';
import { createApi, type ApiServer } from '../../src/api/server.js';
import { AiConfigService, parseConfig, scrubSecrets, type AiConfig } from '../../src/ai/config.js';
import { AiUnavailableError, type AiProvider } from '../../src/ai/provider.js';
import type { Db } from '../../src/db/pool.js';
import { randomBytes } from 'node:crypto';
import { Keyring } from '../../src/integration/secrets.js';
import { MemoryStore } from '../../src/files/s3.js';
import { OidcVerifier } from '../../src/iam/oidc.js';
import { freshDb } from '../helpers.js';

const ISSUER = 'https://central.example.test/auth/v1';
const SECRET_KEY = ['sk', 'ant', 'api03', 'SECRETSECRETSECRET'].join('-'); // assembled so the secret scan does not flag a fake
let db: Db;
let server: ApiServer;
let base: string;
let key: Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let built: AiConfig[] = [];
const builtKeys: Array<string | null> = [];
let realFails = false;

const sign = (email: string) =>
  new SignJWT({ email, user_metadata: { email_verified: true, full_name: email.split('@')[0] } })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' }).setSubject(`sub-${email}`).setIssuer(ISSUER)
    .setAudience('authenticated').setIssuedAt().setExpirationTime('5m').sign(key);
async function call(email: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { authorization: `Bearer ${await sign(email)}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as any };
}
const BOSS = 'boss@example.test';
const DESIGNER = 'designer@example.test';
const OK = { provider: 'recorded', model: '', monthlyTokenBudget: 5000, userMonthlyTokenBudget: 1000 };

before(async () => {
  db = await freshDb();
  const kp = await generateKeyPair('RS256');
  key = kp.privateKey;
  const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(kp.publicKey)), kid: 'k', alg: 'RS256' }] });
  const verifier = new OidcVerifier({ issuer: ISSUER, audience: 'authenticated', keys, managedLocally: true });
  const defaults: AiConfig = { provider: 'off', model: null, monthlyTokenBudget: 2_000_000, userMonthlyTokenBudget: null };
  // The "real" model is a fake that costs nothing; the key only has to look set.
  const fake: AiProvider = {
    name: 'anthropic',
    complete: async () => {
      if (realFails) throw new AiUnavailableError(`provider call failed: 401 invalid x-api-key ${SECRET_KEY}`, 'error');
      return { output: { ok: true }, model: 'claude-test', usage: { inputTokens: 12, outputTokens: 3 } };
    },
  };
  const svc = new AiConfigService(db, defaults, { ANTHROPIC_API_KEY: SECRET_KEY }, async (c, k) => { built.push(c); builtKeys.push(k); return c.provider === 'anthropic' ? fake : (await import('../../src/ai/providers.js')).providerFromEnv(c.provider); }, Keyring.fromBase64(randomBytes(32).toString('base64')));
  const { deps } = composeApi(db, { store: new MemoryStore(), keyring: null, aiDefaults: defaults, aiConfigService: svc, verifier });
  server = createApi({ ...deps, requireAllowlist: true, bootstrapAdmins: [BOSS], principalTtlMs: 0 });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await call(BOSS, 'GET', '/api/me');
  await call(BOSS, 'POST', '/api/admin/access', { email: DESIGNER });
  const me = await call(DESIGNER, 'GET', '/api/me');
  assert.equal(me.status, 200);
  const users = (await call(BOSS, 'GET', '/api/admin/access')).body as Array<{ email: string; userId: string }>;
  await call(BOSS, 'PUT', `/api/admin/users/${users.find((u) => u.email === DESIGNER)!.userId}/roles`, { roles: ['workflow_designer'] });
});
after(async () => {
  await new Promise((r) => server.close(r));
  await db.end();
});

test('only the platform admin may read or change the AI settings', async () => {
  for (const [m, path, body] of [['GET', '/api/admin/ai'], ['PUT', '/api/admin/ai', OK], ['DELETE', '/api/admin/ai'], ['POST', '/api/admin/ai/test']] as const) {
    assert.equal((await call(DESIGNER, m, path, body)).status, 403, `${m} ${path}`);
  }
});

test('starts from the environment defaults: off, no saved setting, key reported only as configured', async () => {
  const r = await call(BOSS, 'GET', '/api/admin/ai');
  assert.equal(r.status, 200);
  assert.equal(r.body.source, 'environment');
  assert.equal(r.body.config.provider, 'off');
  assert.equal(r.body.apiKeyConfigured, true);
  assert.ok(!r.text.includes(SECRET_KEY) && !/sk-ant/.test(r.text), 'the key is never sent to the browser');
});

test('validation: provider, model and budgets are checked', async () => {
  for (const bad of [{ ...OK, provider: 'openai' }, { ...OK, model: 'bad model!' }, { ...OK, monthlyTokenBudget: 0 }, { ...OK, monthlyTokenBudget: 1.5 }, { ...OK, userMonthlyTokenBudget: -1 }, { ...OK, monthlyTokenBudget: 'lots' }]) {
    assert.equal((await call(BOSS, 'PUT', '/api/admin/ai', bad)).status, 422, JSON.stringify(bad));
  }
  assert.deepEqual(parseConfig({ ...OK, userMonthlyTokenBudget: null }), { provider: 'recorded', model: null, monthlyTokenBudget: 5000, userMonthlyTokenBudget: null });
});

test('saving applies at once (status and budgets), and is audited with before and after', async () => {
  const put = await call(BOSS, 'PUT', '/api/admin/ai', OK);
  assert.equal(put.status, 200);
  assert.equal(put.body.source, 'saved');
  assert.equal(put.body.updatedBy, BOSS);
  const status = await call(BOSS, 'GET', '/api/ai/status');
  assert.equal(status.body.provider, 'recorded');
  assert.deepEqual([status.body.budget.limit, status.body.userBudget.limit], [5000, 1000]);
  const { rows } = await db.query(`SELECT data FROM audit.log WHERE action = 'ai.settings.update' ORDER BY id DESC LIMIT 1`);
  assert.equal(rows[0].data.before.provider, 'off');
  assert.equal(rows[0].data.after.provider, 'recorded');
});

test('the real model needs the key in the environment and an explicit confirmation', async () => {
  const noConfirm = await call(BOSS, 'PUT', '/api/admin/ai', { ...OK, provider: 'anthropic', model: 'claude-opus-5-5' });
  assert.equal(noConfirm.status, 422);
  assert.match(noConfirm.body.message, /confirm/i);
  assert.equal((await call(BOSS, 'GET', '/api/ai/status')).body.provider, 'recorded', 'nothing changed');
  const ok = await call(BOSS, 'PUT', '/api/admin/ai', { ...OK, provider: 'anthropic', model: 'claude-opus-5-5', confirmRealModel: true });
  assert.equal(ok.status, 200);
  assert.equal((await call(BOSS, 'GET', '/api/ai/status')).body.provider, 'anthropic');
  const { rows } = await db.query(`SELECT data FROM audit.log WHERE action = 'ai.settings.update' ORDER BY id DESC LIMIT 1`);
  assert.equal(rows[0].data.confirmedRealModel, true);
  // Already on the real model: changing the budget does not need a second confirmation.
  assert.equal((await call(BOSS, 'PUT', '/api/admin/ai', { ...OK, provider: 'anthropic', monthlyTokenBudget: 9000 })).status, 200);
});

test('test connection: ok is logged and counted; a failure is scrubbed of the key', async () => {
  const ok = await call(BOSS, 'POST', '/api/admin/ai/test');
  assert.deepEqual([ok.body.ok, ok.body.model, ok.body.inputTokens], [true, 'claude-test', 12]);
  const usage = await call(BOSS, 'GET', '/api/admin/ai');
  assert.equal(usage.body.usage.used, 15);
  assert.deepEqual(usage.body.usage.byOutcome, [{ outcome: 'tested', calls: 1 }]);
  realFails = true;
  const bad = await call(BOSS, 'POST', '/api/admin/ai/test');
  realFails = false;
  assert.equal(bad.body.ok, false);
  assert.ok(!bad.text.includes('SECRETSECRET'), bad.text);
  const all = await db.query(`SELECT data::text AS d FROM audit.log WHERE action LIKE 'ai.settings.%'`);
  assert.ok(all.rows.every((r) => !r.d.includes('SECRETSECRET')), 'the audit log never holds the key');
  assert.equal(all.rows.filter((r) => r.d.includes('"ok"')).length >= 2, true);
});

test('reset returns to the environment defaults and is audited', async () => {
  const r = await call(BOSS, 'DELETE', '/api/admin/ai');
  assert.equal(r.body.source, 'environment');
  assert.equal(r.body.config.provider, 'off');
  assert.equal((await call(BOSS, 'GET', '/api/ai/status')).body.provider, 'off');
  assert.equal((await db.query(`SELECT 1 FROM audit.log WHERE action = 'ai.settings.reset'`)).rowCount, 1);
});

test('the key can be entered on the page: sealed, write-only, wins over the environment, removable', async () => {
  const SAVED = ['sk', 'ant', 'api03', 'SAVEDKEYSAVEDKEY1234'].join('-');
  assert.equal((await call(DESIGNER, 'PUT', '/api/admin/ai/key', { apiKey: SAVED })).status, 403);
  assert.equal((await call(DESIGNER, 'DELETE', '/api/admin/ai/key')).status, 403);
  for (const bad of [{}, { apiKey: 'short' }, { apiKey: 'sk-has space in it xxxxxxxxxx' }, { apiKey: 42 }]) {
    assert.equal((await call(BOSS, 'PUT', '/api/admin/ai/key', bad)).status, 422, JSON.stringify(bad));
  }
  const before = (await call(BOSS, 'GET', '/api/admin/ai')).body.apiKey;
  assert.deepEqual(before, { source: 'environment', last4: null, canStore: true, environmentSet: true });

  const put = await call(BOSS, 'PUT', '/api/admin/ai/key', { apiKey: `  ${SAVED}  ` });
  assert.equal(put.status, 200);
  assert.deepEqual(put.body.apiKey, { source: 'saved', last4: '1234', canStore: true, environmentSet: true });
  assert.ok(!put.text.includes('SAVEDKEY'), 'the key is not in the answer');
  assert.ok(!(await call(BOSS, 'GET', '/api/admin/ai')).text.includes('SAVEDKEY'));
  const stored = await db.query(`SELECT value::text AS v FROM iam.platform_settings WHERE key = 'ai_api_key'`);
  assert.ok(!stored.rows[0].v.includes('SAVEDKEY'), 'only sealed text is stored');

  // The saved key is the one used (it wins over ANTHROPIC_API_KEY); the real model is on so the test calls it.
  await call(BOSS, 'PUT', '/api/admin/ai', { ...OK, provider: 'anthropic', confirmRealModel: true });
  assert.equal((await call(BOSS, 'POST', '/api/admin/ai/test')).body.ok, true);
  assert.equal(builtKeys.at(-1), SAVED);

  const del = await call(BOSS, 'DELETE', '/api/admin/ai/key');
  assert.deepEqual(del.body.apiKey, { source: 'environment', last4: null, canStore: true, environmentSet: true });
  assert.equal((await call(BOSS, 'POST', '/api/admin/ai/test')).body.ok, true);
  assert.equal(builtKeys.at(-1), SECRET_KEY, 'back to the environment key');

  const audit = await db.query(`SELECT action, data::text AS d FROM audit.log WHERE action IN ('ai.key.set', 'ai.key.remove') ORDER BY id`);
  assert.deepEqual(audit.rows.map((r) => r.action), ['ai.key.set', 'ai.key.remove']);
  assert.ok(audit.rows.every((r) => !r.d.includes('SAVEDKEY') && !r.d.includes('1234')), 'the audit log never holds the key');
  await call(BOSS, 'DELETE', '/api/admin/ai');
});

test('scrubSecrets hides key-shaped text; the real model is refused without a key', async () => {
  assert.equal(scrubSecrets(`bad key ${['sk', 'ant', 'api03', 'abcdefgh12345'].join('-')} here`), 'bad key [KEY] here');
  const svc = new AiConfigService(db, { provider: 'anthropic', model: null, monthlyTokenBudget: 1, userMonthlyTokenBudget: null }, {});
  const t = await svc.testConnection();
  assert.deepEqual([t.ok, t.message], [false, 'no API key: enter one on this page or set ANTHROPIC_API_KEY on the API']);
  await assert.rejects(svc.saveKey('x', ['sk', 'ant', 'api03', 'abcdefghijklmnop1234'].join('-')), /INTEGRATION_KEK is not set/);
});
