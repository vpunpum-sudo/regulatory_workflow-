/**
 * Phase 4 Gate (Dev/Test, synthetic data): Scenario C, reduced, end to end in a real browser and
 * against a Mock API and a local Test API (started inside this script on 127.0.0.1).
 *
 *   a_request (team A, inbox)   customer, phone, district from Reference Data
 *   permit_check (service)      Mock connector: is a permit needed in this district?
 *   survey_request (service)    Test API (API key): orders a site survey, gets a reference
 *   wait_survey (wait)          the Test API calls back with a signed webhook when done
 *   b_design (team B, inbox)    sees the surveyed route length, picks a cable type
 *   c_approve (team C, inbox)   approves
 *
 * Checked: mapping into shared data with types, lineage, projection search, field-level masking,
 * masked call log, secrets never shown, egress allow-list, HMAC webhook with replay protection.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/phase4-gate-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { sign } from '../src/integration/inbound.js';
import { rebuildSchema, type ScreenBody } from '../src/ui/designer.js';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'docs/phase4/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SFX = Date.now().toString(36);
const WF = `scenario_c4_${SFX}`;
const SURVEY = `survey_${SFX}`;
const PERMIT = `permit_${SFX}`;
// Synthetic credentials, generated per run and valid only for this run's Test API.
const API_KEY = `gate-${randomBytes(12).toString('hex')}`;
const HOOK_SECRET = `gate-hook-${randomBytes(12).toString('hex')}`;
const PHONE = '0812345678';

async function token(username: string): Promise<string> {
  const res = await fetch(`${KC}/realms/workflow-dev/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'password', client_id: 'workflow-web', username, password: 'dev-only-password', scope: 'openid' }),
  });
  if (!res.ok) throw new Error(`token for ${username}: ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}
async function api(user: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${WEB}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(user)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}
async function publish(versionId: string, title: string) {
  const { changeRequestId } = await api('dana', 'POST', `/api/versions/${versionId}/submit`, { title });
  await api('erin', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' });
}
const until = async <T>(what: string, fn: () => Promise<T | undefined>, ms = 30_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 500));
  }
};

// ------------------------------------------------ local Test API: orders a survey, calls back when done
const orders: Array<{ ref: string; site: string; phone: string }> = [];
const hooks: Array<{ status: number; body: any }> = [];
async function callBack(ref: string, id = `done-${ref}`) {
  const raw = JSON.stringify({ ref, length_m: '1,250', surveyor: 'ทีมสำรวจ (ทดสอบ)' });
  const ts = String(Math.floor(Date.now() / 1000));
  const res = await fetch(`${WEB}/api/hooks/${SURVEY}/survey_done`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-timestamp': ts, 'x-delivery-id': id, 'x-signature': sign(HOOK_SECRET, ts, raw) },
    body: raw,
  });
  hooks.push({ status: res.status, body: await res.json() });
}
const testApi = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.headers['x-api-key'] !== API_KEY) return void res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"unauthorized"}');
    if (req.method === 'POST' && req.url === '/surveys') {
      const b = JSON.parse(body || '{}');
      const ref = `SV-${randomBytes(3).toString('hex').toUpperCase()}`;
      orders.push({ ref, site: b.site_code, phone: b.contact_phone });
      res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ ref, status: 'scheduled' }));
      setTimeout(() => void callBack(ref), 800);
      return;
    }
    res.writeHead(404).end('{}');
  });
});
await new Promise<void>((r) => testApi.listen(0, '127.0.0.1', r));
const HOST = `127.0.0.1:${(testApi.address() as AddressInfo).port}`;

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
let current: any = null;
async function signIn(username: string, path = '#/inbox') {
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
  await page.goto(`${WEB}/${path}`);
  current = page;
  return { ctx, page };
}
const item = (page: any, nodeId: string) => page.locator('.list li').filter({ hasText: WF }).filter({ hasText: nodeId });
async function openTask(page: any, nodeId: string) {
  await item(page, nodeId).first().click();
  await page.getByRole('button', { name: 'รับงาน' }).click({ timeout: 4000 }).catch(() => undefined); // already held items show no Accept button
  await page.waitForTimeout(300);
  await item(page, nodeId).first().click();
}

const field = (path: string, component: string, th: string, access: Record<string, string>, extra: Record<string, unknown> = {}) =>
  ({ path, component, label: { th }, access, layout: { desktop: { span: 6 } }, ...extra });
const screens: Record<string, ScreenBody> = {
  [`scr_c4_request_${SFX}`]: {
    nodeId: 'a_request',
    fields: [
      field('a_request.customer', 'core.text', 'ชื่อลูกค้า', { team_a: 'edit' }, { required: true, dictionaryKey: 'customer.name' }),
      field('a_request.phone', 'core.text', 'เบอร์โทรลูกค้า', { team_a: 'edit' }, { required: true, dictionaryKey: 'customer.phone' }),
      field('a_request.district', 'core.select', 'เขต', { team_a: 'edit' }, { required: true, config: { reference: 'districts' } }),
      field('a_request.site_code', 'core.text', 'รหัสจุดติดตั้ง', { team_a: 'edit' }, { required: true }),
    ],
    actions: [{ id: 'submit', label: { th: 'ส่งคำขอ' }, roles: ['team_a'] }],
  } as unknown as ScreenBody,
  [`scr_c4_design_${SFX}`]: {
    nodeId: 'b_design',
    fields: [
      field('a_request.customer', 'core.text', 'ชื่อลูกค้า', { team_b: 'read' }),
      field('a_request.site_code', 'core.text', 'รหัสจุดติดตั้ง', { team_b: 'read' }),
      field('design.route_length_m', 'core.number', 'ความยาวแนวสายจากการสำรวจ (ม.)', { team_b: 'read' }),
      field('b_design.cable_type', 'core.select', 'ชนิดสาย', { team_b: 'edit' }, { required: true, config: { options: [{ value: 'fo12', label: 'ไฟเบอร์ 12 core' }, { value: 'fo24', label: 'ไฟเบอร์ 24 core' }] } }),
    ],
    actions: [{ id: 'submit', label: { th: 'ส่งให้ทีม C' }, roles: ['team_b'] }],
  } as unknown as ScreenBody,
  [`scr_c4_approve_${SFX}`]: {
    nodeId: 'c_approve',
    fields: [
      field('a_request.customer', 'core.text', 'ชื่อลูกค้า', { team_c: 'read' }),
      field('design.route_length_m', 'core.number', 'ความยาวแนวสาย (ม.)', { team_c: 'read' }),
      field('b_design.cable_type', 'core.select', 'ชนิดสาย', { team_c: 'read' }, { config: { options: [{ value: 'fo12', label: 'ไฟเบอร์ 12 core' }, { value: 'fo24', label: 'ไฟเบอร์ 24 core' }] } }),
      field('c_approve.decision', 'core.select', 'ผลการพิจารณา', { team_c: 'edit' }, { required: true, config: { options: [{ value: 'approved', label: 'อนุมัติ' }, { value: 'rejected', label: 'ไม่อนุมัติ' }] } }),
    ],
    actions: [{ id: 'submit', label: { th: 'บันทึกผลการพิจารณา' }, roles: ['team_c'] }],
  } as unknown as ScreenBody,
};
const [scrRequest, scrDesign, scrApprove] = Object.keys(screens) as [string, string, string];

const graph = {
  nodes: [
    { id: 'start', type: 'start' },
    {
      id: 'a_request', type: 'task', label: 'รับคำขอ', assignee: 'team_a',
      mapping: [
        { target: 'customer.name', expr: { trim: [{ var: 'a_request.customer' }] } },
        { target: 'customer.phone', expr: { trim: [{ var: 'a_request.phone' }] } },
        { target: 'site.district', expr: { var: 'a_request.district' }, type: 'string' },
      ],
    },
    {
      id: 'permit_check', type: 'service', handler: `integration:${PERMIT}.check`,
      input: [{ target: 'district', expr: { var: 'site.district' }, required: true }],
      mapping: [{ target: 'permit.required', expr: { var: 'permit_check.required' }, type: 'boolean', required: true }],
    },
    {
      id: 'survey_request', type: 'service', handler: `integration:${SURVEY}.request_survey`, maxAttempts: 3, backoffMs: 500,
      input: [{ target: 'site_code', expr: { var: 'a_request.site_code' }, required: true }, { target: 'phone', expr: { var: 'customer.phone' }, required: true }],
      mapping: [{ target: 'survey.ref', expr: { var: 'survey_request.ref' }, type: 'string', required: true }],
    },
    {
      id: 'wait_survey', type: 'wait', label: 'รอผลสำรวจ', event: `${SURVEY}.survey_done`, correlate: { var: 'survey.ref' },
      mapping: [{ target: 'design.route_length_m', expr: { to_number: [{ var: 'wait_survey.length_m' }] }, required: true }],
    },
    { id: 'b_design', type: 'task', label: 'ออกแบบแนวสาย', assignee: 'team_b' },
    { id: 'c_approve', type: 'task', label: 'อนุมัติแบบ', assignee: 'team_c' },
    { id: 'end', type: 'end', outcome: 'approved' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'a_request' }, { id: 'e2', from: 'a_request', to: 'permit_check' },
    { id: 'e3', from: 'permit_check', to: 'survey_request' }, { id: 'e4', from: 'survey_request', to: 'wait_survey' },
    { id: 'e5', from: 'wait_survey', to: 'b_design' }, { id: 'e6', from: 'b_design', to: 'c_approve' }, { id: 'e7', from: 'c_approve', to: 'end' },
  ],
  projection: ['customer.phone', 'site.district', 'design.route_length_m'],
};

try {
  // ------------------------------------------------ setup (designer + admin + approver, through the API)
  await api('dana', 'PUT', `/api/integration/secrets/${SURVEY}_key`, { value: API_KEY, ownerTeam: 'platform' });
  await api('dana', 'PUT', `/api/integration/secrets/${SURVEY}_hook`, { value: HOOK_SECRET, ownerTeam: 'platform' });
  await api('dana', 'PUT', `/api/integration/connectors/${SURVEY}`, {
    name: 'สำรวจหน้างาน (Test API ในเครื่อง)', ownerTeam: 'platform',
    config: {
      baseUrl: `http://${HOST}`, mode: 'live', auth: { type: 'api_key', secret: `${SURVEY}_key` }, sensitiveFields: ['contact_phone'],
      operations: {
        request_survey: {
          method: 'POST', path: '/surveys',
          body: [{ target: 'site_code', expr: { var: 'site_code' } }, { target: 'contact_phone', expr: { var: 'phone' } }],
          response: [{ target: 'ref', expr: { var: 'body.ref' } }],
        },
      },
      inbound: { secret: `${SURVEY}_hook`, events: { survey_done: { action: 'deliver', correlate: { var: 'body.ref' } } } },
    },
  });
  await api('dana', 'PUT', `/api/integration/connectors/${PERMIT}`, {
    name: 'ตรวจใบอนุญาต (Mock)', ownerTeam: 'platform',
    config: {
      baseUrl: 'http://permits.mock.invalid', mode: 'mock', auth: { type: 'none' },
      operations: { check: { method: 'GET', path: '/permits/{district}', response: [{ target: 'required', expr: { var: 'body.permit_required' } }] } },
      fixtures: [
        { operation: 'check', when: { '==': [{ var: 'input.district' }, 'BKK-03'] }, status: 200, body: { permit_required: true } },
        { operation: 'check', status: 200, body: { permit_required: false } },
      ],
    },
  });
  await api('admin.dev', 'POST', '/api/integration/egress', { host: HOST, note: 'Test API ของ Phase 4 Gate' });
  for (const [key, body] of Object.entries(screens)) {
    body.dataSchema = rebuildSchema(body, {
      'a_request.customer': { type: 'string' }, 'a_request.site_code': { type: 'string' },
      'design.route_length_m': { type: 'number' }, 'b_design.cable_type': { type: 'string', enum: ['fo12', 'fo24'] },
    });
    const v = await api('dana', 'POST', '/api/artifacts', { kind: 'screen', key, name: key, ownerTeam: 'platform', body });
    await publish(v.id, `หน้าจอ ${key}`);
  }
  const wf = await api('dana', 'POST', '/api/artifacts', {
    kind: 'workflow', key: WF, name: 'Scenario C (Phase 4): ติดตั้งสายพร้อมสำรวจ', ownerTeam: 'platform',
    body: { graph, screens: { a_request: scrRequest, b_design: scrDesign, c_approve: scrApprove } },
  });
  const problems = (await api('dana', 'POST', `/api/versions/${wf.id}/validate`)).problems;
  if (problems.length) throw new Error(`workflow problems:\n${problems.join('\n')}`);
  await publish(wf.id, 'Scenario C (Phase 4)');
  step('connectors (Test API + Mock), secrets, allow-list, 3 screens and the workflow are published');

  // ------------------------------------------------ team A starts the work in the inbox
  {
    const { ctx, page } = await signIn('alice');
    // The inbox lists workflows to start behind its 'New work item' button.
    { const nw = page.getByRole('button', { name: '+ สร้างงานใหม่' }); if ((await nw.getAttribute('aria-expanded')) !== 'true') await nw.click(); }
    await page.getByRole('button', { name: '+ Scenario C (Phase 4): ติดตั้งสายพร้อมสำรวจ' }).click();
    await item(page, 'a_request').first().waitFor();
    await openTask(page, 'a_request');
    await page.locator('[name="a_request.customer"]').fill('  บริษัท ทดสอบ จำกัด ');
    await page.locator('[name="a_request.phone"]').fill(` ${PHONE} `);
    await page.locator('[name="a_request.district"]').selectOption('BKK-03');
    await page.locator('[name="a_request.site_code"]').fill('SITE-0042');
    await page.screenshot({ path: join(out, 'gate4-request.png') });
    await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
    await item(page, 'a_request').first().waitFor({ state: 'detached', timeout: 10_000 });
    step('alice (team A) sent the request with a district from Reference Data');
    await ctx.close();
  }

  // ------------------------------------------------ automation: Mock permit check, Test API survey, signed callback
  const task = await until('the design task for team B', async () =>
    (await api('bob', 'GET', '/api/tasks?view=team')).find((t: any) => t.workflowKey === WF && t.nodeId === 'b_design'), 45_000);
  if (orders.length !== 1 || orders[0]!.phone !== PHONE || orders[0]!.site !== 'SITE-0042') throw new Error(`Test API orders: ${JSON.stringify(orders)}`);
  if (hooks.length !== 1 || hooks[0]!.status !== 200 || hooks[0]!.body.instances?.[0] !== task.instanceId) throw new Error(`webhook: ${JSON.stringify(hooks)}`);
  step('the Mock permit check ran, the Test API got the order with the trimmed phone, and its signed callback continued the work');
  await callBack(orders[0]!.ref);
  if (hooks[1]!.body.duplicate !== true) throw new Error(`replayed webhook: ${JSON.stringify(hooks[1])}`);
  const forged = await fetch(`${WEB}/api/hooks/${SURVEY}/survey_done`, {
    method: 'POST', headers: { 'x-timestamp': String(Math.floor(Date.now() / 1000)), 'x-delivery-id': 'forged', 'x-signature': 'sha256=00' }, body: '{"ref":"x"}',
  });
  if (forged.status !== 401) throw new Error(`forged webhook answered ${forged.status}`);
  step('a replayed callback changes nothing and a forged one is refused (401)');

  // ------------------------------------------------ team B designs with the surveyed length, team C approves
  {
    const { ctx, page } = await signIn('bob');
    await openTask(page, 'b_design');
    await page.getByText('1,250').or(page.locator('[name="design.route_length_m"]')).first().waitFor();
    const shown = await page.locator('.detail').innerText();
    if (!/1,?250/.test(shown)) throw new Error('team B does not see the surveyed length');
    await page.locator('[name="b_design.cable_type"]').selectOption('fo24');
    await page.screenshot({ path: join(out, 'gate4-design.png') });
    await page.getByRole('button', { name: 'ส่งให้ทีม C' }).click();
    await item(page, 'b_design').first().waitFor({ state: 'detached', timeout: 10_000 });
    step('bob (team B) saw the surveyed route length 1,250 m and chose the cable');
    await ctx.close();
  }
  {
    const { ctx, page } = await signIn('carol');
    await openTask(page, 'c_approve');
    await page.locator('[name="c_approve.decision"]').selectOption('approved');
    await page.getByRole('button', { name: 'บันทึกผลการพิจารณา' }).click();
    await item(page, 'c_approve').first().waitFor({ state: 'detached', timeout: 10_000 });
    step('carol (team C) approved');
    await ctx.close();
  }

  // ------------------------------------------------ shared data, lineage, search and the call log
  const data = await api('dana', 'GET', `/api/instances/${task.instanceId}/data`);
  const from = Object.fromEntries(data.lineage.map((l: any) => [l.path, `${l.nodeId}<-${l.sources.join(',')}`]));
  const want = {
    'customer.name': 'a_request<-a_request.customer', 'customer.phone': 'a_request<-a_request.phone', 'site.district': 'a_request<-a_request.district',
    'permit.required': 'permit_check<-permit_check.required', 'survey.ref': 'survey_request<-survey_request.ref',
    'design.route_length_m': 'wait_survey<-wait_survey.length_m',
  };
  const sorted = (o: Record<string, string>) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
  if (sorted(from) !== sorted(want)) throw new Error(`lineage: ${JSON.stringify(from)}`);
  const permit = data.history.find((h: any) => h.path === 'permit.required');
  if (permit?.value !== true) throw new Error('the Mock said a permit is needed in BKK-03');
  step('lineage: every shared value traces to its step and source field (screen, Mock, Test API, webhook)');
  {
    const { ctx, page } = await signIn('dana', '#/data');
    const box = page.getByLabel('ค้นหางาน');
    await box.getByLabel('Workflow').fill(WF);
    await box.getByLabel('ฟิลด์').fill('design.route_length_m');
    await box.getByLabel('ตั้งแต่').fill('1000');
    await box.getByRole('button', { name: 'ค้นหา' }).click();
    const hits = page.getByLabel('ผลการค้นหา');
    await hits.getByText('design.route_length_m = 1250').waitFor();
    await hits.getByText(`customer.phone = ${PHONE}`).waitFor();
    await hits.getByRole('button', { name: 'ที่มาของข้อมูล' }).click();
    await page.getByLabel('ที่มาของข้อมูล').locator('tr', { hasText: 'design.route_length_m' }).filter({ hasText: 'wait_survey' }).first().waitFor();
    await page.screenshot({ path: join(out, 'gate4-lineage.png'), fullPage: true });
    step('dana finds the work by the surveyed length and sees the lineage');
    await page.goto(`${WEB}/#/integrations`);
    const log = page.getByLabel('บันทึกการเรียก');
    const row = log.locator('tr', { hasText: `${SURVEY}.request_survey` }).first();
    await row.getByText('HTTP 201').waitFor();
    await row.locator('summary').first().click();
    await row.getByText('"contact_phone": "••••"').waitFor();
    await log.locator('tr', { hasText: `${PERMIT}.check` }).getByText('mock').first().waitFor();
    const text = await page.locator('main').innerText();
    if (text.includes(API_KEY) || text.includes(HOOK_SECRET)) throw new Error('a secret is on the page');
    await page.screenshot({ path: join(out, 'gate4-call-log.png'), fullPage: true });
    step('call log: Test API call with the phone masked, Mock call marked mock, no secret anywhere');
    await ctx.close();
  }
  {
    const r = await fetch(`${WEB}/api/data/search?workflow=${WF}&path=customer.phone&eq=${PHONE}`, { headers: { authorization: `Bearer ${await token('erin')}` } });
    if (r.status !== 200) throw new Error(`erin (platform, owner of customer.phone) search: ${r.status}`);
    const inst = await api('erin', 'GET', `/api/instances/${task.instanceId}/data`);
    if (!inst.history.some((h: any) => h.path === 'customer.phone' && h.value === PHONE)) throw new Error('owner team should see the phone');
    const other = await fetch(`${WEB}/api/data/search?workflow=${WF}&path=customer.phone&eq=${PHONE}`, { headers: { authorization: `Bearer ${await token('dave')}` } });
    if (other.status !== 403) throw new Error(`dave (team D) search by phone answered ${other.status}`);
    step('the owner team of customer.phone can search by it; another team is refused (403)');
  }
  console.log('\nphase 4 gate e2e passed');
} catch (err) {
  if (current) await current.screenshot({ path: join(out, 'gate4-failure.png'), fullPage: true }).catch(() => undefined);
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
  testApi.close();
}
