/**
 * Phase 4 Integration Gateway in a real browser (Dev/Test, synthetic data):
 * - a designer stores a secret (shown only as ••••) and a live connector to a local Test API;
 * - the call is refused until a platform admin puts the host on the egress allow-list;
 * - the test call then succeeds, the Test API received the key, and the call log masks it;
 * - switched to Mock mode, the connector answers from its fixture without the network.
 * The Test API runs inside this script on 127.0.0.1 with a key generated per run.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/integration-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const out = process.argv[2] ?? 'docs/phase4/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SUFFIX = Date.now().toString(36);
const CONNECTOR = `survey_${SUFFIX}`;
const SECRET = `survey_key_${SUFFIX}`;
const KEY = `e2e-${randomBytes(12).toString('hex')}`; // synthetic, valid only for this run

// ------------------------------------------------ local Test API
const received: Array<{ url: string; key: string | undefined; idem: string | undefined }> = [];
const testApi = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    received.push({ url: req.url ?? '', key: req.headers['x-api-key'] as string | undefined, idem: req.headers['idempotency-key'] as string | undefined });
    if (req.headers['x-api-key'] !== KEY) return void res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}');
    const m = /^\/sites\/([^/?]+)\/survey/.exec(req.url ?? '');
    if (!m) return void res.writeHead(404).end('{}');
    const sent = JSON.parse(body || '{}');
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ site: decodeURIComponent(m[1]!), length_m: '1,250', contact: sent.phone }));
  });
});
await new Promise<void>((r) => testApi.listen(0, '127.0.0.1', r));
const HOST = `127.0.0.1:${(testApi.address() as AddressInfo).port}`;

const config = (mode: 'live' | 'mock') => ({
  baseUrl: `http://${HOST}`,
  mode,
  auth: { type: 'api_key', secret: SECRET },
  sensitiveFields: ['phone', 'contact'],
  operations: {
    get_survey: {
      method: 'POST', path: '/sites/{site}/survey',
      body: [{ target: 'phone', expr: { var: 'phone' } }],
      response: [{ target: 'site', expr: { var: 'body.site' } }, { target: 'length_m', expr: { to_number: [{ var: 'body.length_m' }] } }],
    },
  },
  ...(mode === 'mock' ? { fixtures: [{ operation: 'get_survey', status: 200, body: { site: 'MOCK', length_m: '980' } }] } : {}),
});

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
let current: any = null;
async function signIn(username: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, locale: 'th-TH' });
  const page = await ctx.newPage();
  await page.goto(WEB);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.fill('#username', username);
  await page.fill('#password', 'dev-only-password');
  await page.click('#kc-login');
  await page.waitForURL(/#\/(inbox|overview)/);
  // The landing page is the overview; these scripts start from the inbox.
  if (!page.url().includes('#/inbox')) await page.goto(page.url().replace(/#.*$/, '#/inbox'));
  await page.getByRole('link', { name: 'การเชื่อมต่อ' }).click();
  await page.getByRole('heading', { name: 'การเชื่อมต่อระบบภายนอก' }).waitFor();
  current = page;
  return { ctx, page };
}
async function testCall(page: any) {
  const box = page.getByLabel('ทดสอบเรียก');
  await box.getByLabel('Connector ที่จะทดสอบ').selectOption(CONNECTOR);
  await box.getByLabel('Operation ที่จะทดสอบ').selectOption('get_survey');
  await box.getByLabel('ข้อมูลทดสอบ (JSON)').fill('{"site":"BKK-01","phone":"0812345678"}');
  await box.getByRole('button', { name: 'ทดสอบเรียก' }).click();
  return page.getByLabel('ผลการทดสอบ');
}

try {
  {
    const { ctx, page } = await signIn('dana');
    const form = page.getByLabel('ตั้งค่า Secret');
    await form.getByLabel('key ของ Secret').fill(SECRET);
    await form.getByLabel('ค่าของ Secret').fill(KEY);
    await form.getByLabel('ทีมเจ้าของ Secret').fill('platform');
    await form.getByRole('button', { name: 'บันทึก Secret' }).click();
    const row = page.getByLabel('รายการ Secret').locator('tr', { hasText: SECRET });
    await row.getByText('••••').waitFor();
    if ((await page.content()).includes(KEY)) throw new Error('the secret value is on the page');
    step('dana stored a secret; the page shows only ••••');

    const editor = page.getByLabel('แก้ไข Connector');
    await editor.getByLabel('key ของ Connector').fill(CONNECTOR);
    await editor.getByLabel('ชื่อ Connector').fill('สำรวจหน้างาน (Test API ในเครื่อง)');
    await editor.getByLabel('ทีมเจ้าของ Connector').fill('platform');
    await editor.getByLabel('การตั้งค่า Connector').fill(JSON.stringify(config('live'), null, 2));
    await editor.getByRole('button', { name: 'บันทึก Connector' }).click();
    await page.getByLabel('รายการ Connector').locator('tr', { hasText: CONNECTOR }).getByText('Live').waitFor();
    step('dana created a live connector to the local Test API');

    const blocked = await testCall(page);
    await blocked.getByText('not on the allow-list').waitFor();
    if (received.length) throw new Error('a call reached the Test API before the host was allowed');
    if (await page.getByLabel('อนุญาต Host').count()) throw new Error('a designer was offered the allow-list form');
    step('the call is refused: the host is not on the egress allow-list');
    await ctx.close();
  }
  {
    const { ctx, page } = await signIn('admin.dev');
    const form = page.getByLabel('อนุญาต Host');
    await form.getByLabel('Host', { exact: true }).fill(HOST);
    await form.getByLabel('หมายเหตุของ Host').fill('Test API ในเครื่อง (E2E)');
    await form.getByRole('button', { name: 'อนุญาต' }).click();
    await page.getByLabel('Host ที่อนุญาต').getByText(HOST).waitFor();
    step('admin.dev put the Test API host on the allow-list');
    await ctx.close();
  }
  {
    const { ctx, page } = await signIn('dana');
    const result = await testCall(page);
    await result.getByText('"length_m": 1250').waitFor();
    const last = received.at(-1)!;
    if (last.key !== KEY || !last.idem) throw new Error(`Test API got key=${last.key === KEY} idempotency=${last.idem}`);
    step('the test call succeeds; the Test API received the key and an Idempotency-Key');

    await page.reload();
    const log = page.getByLabel('บันทึกการเรียก');
    const row = log.locator('tr', { hasText: `${CONNECTOR}.get_survey` }).filter({ hasText: 'HTTP 200' }).first();
    await row.locator('summary').first().click();
    await row.locator('summary', { hasText: 'HTTP 200' }).click();
    await row.getByText('"phone": "••••"').waitFor();
    await row.getByText('"contact": "••••"').waitFor();
    const text = await log.innerText();
    if (text.includes(KEY) || text.includes('0812345678')) throw new Error('the call log shows a secret or the phone number');
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, 'integration-call-log.png'), fullPage: true });
    step('the call log masks the phone number in request and response, and never shows the key');

    await page.getByLabel('รายการ Connector').locator('tr', { hasText: CONNECTOR }).getByRole('button', { name: 'แก้ไข' }).click();
    const editor = page.getByLabel('แก้ไข Connector');
    await editor.getByLabel('การตั้งค่า Connector').fill(JSON.stringify(config('mock'), null, 2));
    await editor.getByRole('button', { name: 'บันทึก Connector' }).click();
    await page.getByLabel('รายการ Connector').locator('tr', { hasText: CONNECTOR }).getByText('Mock').waitFor();
    const n = received.length;
    const mock = await testCall(page);
    await mock.getByText('"site": "MOCK"').waitFor();
    if (received.length !== n) throw new Error('mock mode reached the network');
    step('in Mock mode the fixture answers and nothing reaches the network');
    await ctx.close();
  }
  console.log('\nintegration e2e passed');
} catch (err) {
  if (current) await current.screenshot({ path: join(out, 'integration-failure.png'), fullPage: true }).catch(() => undefined);
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
  testApi.close();
}
