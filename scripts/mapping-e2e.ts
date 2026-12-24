/**
 * Phase 4 data mapping in a real browser (Dev/Test, synthetic data):
 * - a designer adds mapping rules to a step in the Workflow Builder (source + conversion), picks
 *   fields for search, saves and validates; a wrong type is reported before publishing;
 * - after approval, a worker completes the step through the inbox;
 * - the designer finds the instance by a mapped number range and sees where each value came from.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/mapping-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { rebuildSchema, type ScreenBody } from '../src/ui/designer.js';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'docs/phase4/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SUFFIX = Date.now().toString(36);
const WF = `mapped_${SUFFIX}`;
const SCREEN = `scr_mapped_${SUFFIX}`;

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
/** JSON with object keys sorted, to compare what PostgreSQL (jsonb) gives back. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x));
async function publish(versionId: string, title: string) {
  const { changeRequestId } = await api('dana', 'POST', `/api/versions/${versionId}/submit`, { title });
  await api('erin', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' });
}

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
  current = page;
  return { ctx, page };
}

try {
  // ------------------------------------------------ setup through the API: a screen and a workflow draft
  const screen: ScreenBody = {
    nodeId: 'm_request',
    dataSchema: {},
    fields: [
      { path: 'm_request.phone', component: 'core.text', label: { th: 'เบอร์โทรลูกค้า' }, access: { team_a: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
      { path: 'm_request.distance', component: 'core.text', label: { th: 'ระยะสายโดยประมาณ (ม.)' }, access: { team_a: 'edit' }, required: true, layout: { desktop: { span: 6 } } },
    ],
    actions: [{ id: 'submit', label: { th: 'ส่งคำขอ' }, roles: ['team_a'] }],
  } as ScreenBody;
  screen.dataSchema = rebuildSchema(screen);
  const scr = await api('dana', 'POST', '/api/artifacts', { kind: 'screen', key: SCREEN, name: 'คำขอ (Mapping)', ownerTeam: 'platform', body: screen });
  await publish(scr.id, 'หน้าจอสำหรับทดสอบ Mapping');
  const graph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'm_request', type: 'task', label: 'รับคำขอ', assignee: 'team_a' }, { id: 'end', type: 'end', outcome: 'done' }],
    edges: [{ id: 'e1', from: 'start', to: 'm_request' }, { id: 'e2', from: 'm_request', to: 'end' }],
  };
  const wf = await api('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: WF, name: 'ทดสอบ Data Mapping', ownerTeam: 'platform', body: { graph, screens: { m_request: SCREEN } } });
  await api('dana', 'DELETE', `/api/versions/${wf.id}/lock`);
  step(`screen ${SCREEN} published and workflow ${WF} drafted`);

  // ------------------------------------------------ designer maps data in the Builder
  {
    const { ctx, page } = await signIn('dana');
    await page.goto(`${WEB}/#/builder/${wf.id}`);
    await page.locator('.react-flow__node[data-id="m_request"]').click();
    const mapping = page.locator('.mapping', { hasText: 'Data Mapping หลังจบขั้นตอน' });
    const rule = (n: number) => mapping.getByRole('group', { name: `กฎ ${n}` });

    await mapping.getByRole('button', { name: '+ เพิ่มกฎ' }).click();
    await rule(1).getByLabel('เขียนลงข้อมูล (target)').fill('customer.phone');
    await rule(1).getByLabel('มาจาก').selectOption('m_request.phone');
    await rule(1).getByLabel('แปลงค่า').selectOption('trim');
    await rule(1).getByText('ข้อมูลส่วนบุคคล').waitFor();
    step('rule 1: customer.phone from the phone field, trimmed; flagged as personal data');

    // A text field into a number: validation catches it, then the conversion fixes it.
    await mapping.getByRole('button', { name: '+ เพิ่มกฎ' }).click();
    await rule(2).getByLabel('เขียนลงข้อมูล (target)').fill('design.route_length_m');
    await rule(2).getByLabel('มาจาก').selectOption('m_request.distance');
    await page.locator('.toolbar').getByRole('button', { name: /^บันทึก/ }).click();
    await page.getByRole('button', { name: 'ตรวจความถูกต้อง' }).click();
    await page.locator('.problem-bar', { hasText: 'expression gives string, but the target is number' }).waitFor();
    step('a text value mapped into a number field is reported before publishing');
    await page.locator('.react-flow__node[data-id="m_request"]').click();
    await rule(2).getByLabel('แปลงค่า').selectOption('to_number');
    await rule(2).getByLabel('ต้องมีค่า').check();

    await page.locator('.react-flow__pane').click({ position: { x: 20, y: 20 } });
    await page.locator('.toolbar').getByRole('button', { name: /^บันทึก/ }).click();
    const projection = page.locator('.mapping', { hasText: 'ฟิลด์สำหรับค้นหาและรายงาน' });
    await projection.getByLabel('design.route_length_m').check();
    await projection.getByLabel('customer.phone').check();
    await page.getByRole('button', { name: 'ตรวจความถูกต้อง' }).click();
    await page.locator('.problem-bar.ok', { hasText: 'ไม่พบปัญหา' }).waitFor();
    // The button saves the draft first and then reports; the live check can show "no problems" before the save has reached the server.
    await page.getByText('ตรวจแล้ว ผ่านทุกข้อ').waitFor();
    await page.locator('.react-flow__node[data-id="m_request"]').click();
    await rule(2).scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, 'mapping-editor.png') });
    step('rules fixed with to_number, search fields picked, validation passes');
    await ctx.close();
  }
  const saved = await api('dana', 'GET', `/api/versions/${wf.id}`);
  const task = saved.body.graph.nodes.find((n: any) => n.id === 'm_request');
  if (canon(task.mapping) !== canon([
    { target: 'customer.phone', expr: { trim: [{ var: 'm_request.phone' }] } },
    { target: 'design.route_length_m', expr: { to_number: [{ var: 'm_request.distance' }] }, required: true },
  ])) throw new Error(`saved mapping: ${JSON.stringify(task.mapping)}`);
  if (JSON.stringify(saved.body.graph.projection) !== JSON.stringify(['design.route_length_m', 'customer.phone'])) {
    throw new Error(`saved projection: ${JSON.stringify(saved.body.graph.projection)}`);
  }
  await publish(wf.id, 'Workflow ทดสอบ Data Mapping');
  step('the saved workflow holds the rules and projection, and is published');

  // ------------------------------------------------ worker completes the step in the inbox
  {
    await api('alice', 'POST', `/api/workflows/${WF}/instances`, { input: {} });
    const { ctx, page } = await signIn('alice');
    const item = page.locator('.list li').filter({ hasText: WF }).filter({ hasText: 'm_request' });
    await item.first().click();
    await page.getByRole('button', { name: 'รับงาน' }).click({ timeout: 4000 }).catch(() => undefined); // already held items show no Accept button
    await page.waitForTimeout(300);
    await item.first().click();
    await page.locator('[name="m_request.phone"]').fill('  081-234-5678 ');
    await page.locator('[name="m_request.distance"]').fill('1,250');
    await page.getByRole('button', { name: 'ส่งคำขอ' }).click();
    await item.first().waitFor({ state: 'detached', timeout: 10_000 });
    step('alice completed the step through the inbox');
    await ctx.close();
  }

  // ------------------------------------------------ search by a mapped value and see its lineage
  {
    const { ctx, page } = await signIn('dana');
    await page.getByRole('link', { name: 'ข้อมูลกลาง' }).click();
    const box = page.getByLabel('ค้นหางาน');
    await box.getByLabel('Workflow').fill(WF);
    await box.getByLabel('ฟิลด์').fill('design.route_length_m');
    await box.getByLabel('ตั้งแต่').fill('1000');
    await box.getByLabel('ถึง').fill('2000');
    await box.getByRole('button', { name: 'ค้นหา' }).click();
    const hits = page.getByLabel('ผลการค้นหา');
    await hits.getByText('design.route_length_m = 1250').waitFor();
    await hits.getByText('customer.phone = 081-234-5678').waitFor();
    step('dana (owner team) finds the instance by distance 1000–2000 m and sees the phone');
    await hits.getByRole('button', { name: 'ที่มาของข้อมูล' }).click();
    const lineage = page.getByLabel('ที่มาของข้อมูล');
    await lineage.locator('tr', { hasText: 'design.route_length_m' }).filter({ hasText: 'm_request.distance' }).first().waitFor();
    await lineage.locator('tr', { hasText: 'customer.phone' }).filter({ hasText: 'alice' }).waitFor();
    await lineage.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(out, 'mapping-lineage.png'), fullPage: true });
    step('lineage shows each value came from the m_request step, written by alice');

    await box.getByLabel('ตั้งแต่').fill('2000');
    await box.getByLabel('ถึง').fill('');
    await box.getByRole('button', { name: 'ค้นหา' }).click();
    await hits.getByText('ไม่พบงาน').waitFor();
    step('a range that does not match finds nothing');
    await ctx.close();
  }
  console.log('\nmapping e2e passed');
} catch (err) {
  if (current) await current.screenshot({ path: join(out, 'mapping-failure.png'), fullPage: true }).catch(() => undefined);
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
