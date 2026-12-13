/**
 * Phase 5 item 4 in the browser: simulation and the regression suite.
 * dana runs a case on the published Scenario A in the Builder and saves it to the suite; then a
 * Scenario D draft is submitted and erin runs the suite on the review page: the saved case fails
 * where team B used to review. Nothing simulated is kept.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/sim-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { scenarioAGraph, scenarioAScreens } from '../scenarios/definitions.js';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'docs/phase5/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SFX = Date.now().toString(36);
const WF = `purchase_s_${SFX}`;
const S = (k: string) => `${k}_s_${SFX}`;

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

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
let page: any = null;
async function signIn(username: string, path: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 2, locale: 'th-TH' });
  page = await ctx.newPage();
  await page.goto(WEB);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.fill('#username', username);
  await page.fill('#password', 'dev-only-password');
  await page.click('#kc-login');
  await page.waitForURL(/#\/(inbox|overview)/);
  // The landing page is the overview; these scripts start from the inbox.
  if (!page.url().includes('#/inbox')) await page.goto(page.url().replace(/#.*$/, '#/inbox'));
  await page.goto(`${WEB}/${path}`);
  return ctx;
}

const request = { subject: 'เครื่องพิมพ์สำนักงาน', amount_thb: 12000, needed_by: '2026-07-01', priority: 'normal', items: [{ name: 'เครื่องพิมพ์', qty: 1, price: 12000 }] };
const happy = {
  name: `อนุมัติรอบเดียว ${SFX}`,
  steps: [
    { do: 'complete', node: 'a_request', as: 'team_a', data: { a_request: request } },
    { do: 'complete', node: 'b_review', as: 'team_b', data: { b_review: { recommendation: 'approve' } } },
    { do: 'expect', openTasks: ['c_approve'] },
    { do: 'complete', node: 'c_approve', as: 'team_c', data: { c_approve: { decision: 'approved' } } },
  ],
  expect: { status: 'completed', outcome: 'approved', data: { 'a_request.total': 12000 } },
};

try {
  const screens: Record<string, string> = {};
  for (const [key, body] of Object.entries(scenarioAScreens)) {
    await publish((await api('dana', 'POST', '/api/artifacts', { kind: 'screen', key: S(key), name: key, ownerTeam: 'platform', body })).id, key);
    screens[body.nodeId] = S(key);
  }
  const v1 = await api('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: WF, name: 'ขอซื้อ (จำลอง)', ownerTeam: 'platform', body: { graph: scenarioAGraph, screens } });
  await publish(v1.id, 'v1');
  const instancesBefore = (await api('dana', 'GET', '/api/artifacts')).length;
  step('Scenario A is published');

  let ctx = await signIn('dana', `#/builder/${v1.id}`);
  await page.getByRole('button', { name: 'ทดสอบจำลอง' }).click();
  const panel = page.getByLabel('ทดสอบจำลอง');
  await panel.getByLabel('กรณีทดสอบ JSON').fill(JSON.stringify(happy, null, 2));
  await panel.getByRole('button', { name: 'ทดลองรัน' }).click();
  const r = panel.getByLabel(`ผลจำลอง ${happy.name}`);
  await r.getByText(`✓ ผ่าน: ${happy.name}`).waitFor();
  await r.getByText('✓ team_b ทำ b_review').waitFor();
  await r.getByText(/สถานะ completed \(approved\) · เส้นทาง start → a_request → b_review → c_approve → decide → end/).waitFor();
  await panel.getByRole('button', { name: 'บันทึกเข้าชุดทดสอบ' }).click();
  await panel.getByLabel('กรณีทดสอบ').getByText(happy.name).waitFor();
  await page.screenshot({ path: join(out, 'simulation.png') });
  step('dana ran the case on release 1 in the Builder (passes) and saved it to the suite');
  await ctx.close();

  const d = await api('dana', 'POST', `/api/artifacts/workflow/${WF}/drafts`);
  const graph = {
    ...scenarioAGraph,
    nodes: scenarioAGraph.nodes.filter((n) => n.id !== 'b_review'),
    edges: [...scenarioAGraph.edges.filter((e) => e.from !== 'b_review' && e.to !== 'b_review'), { id: 'e2d', from: 'a_request', to: 'c_approve' }],
  };
  await api('dana', 'PUT', `/api/versions/${d.id}`, { body: { graph, screens: { a_request: screens.a_request, c_approve: screens.c_approve } }, rowVersion: d.rowVersion });
  const title = `Scenario D: ข้ามทีม B (${SFX})`;
  await api('dana', 'POST', `/api/versions/${d.id}/submit`, { title });

  ctx = await signIn('erin', '#/reviews');
  const card = page.locator('article.card', { hasText: title });
  const reg = card.getByLabel('ผลทดสอบ Regression');
  await reg.getByText('ยังไม่ได้รันกับฉบับนี้').waitFor();
  await reg.getByRole('button', { name: 'รันชุดทดสอบ' }).click();
  await reg.getByText('ผ่าน 0/1 กรณี').waitFor();
  await reg.getByText(`${WF} · ${happy.name}:`).waitFor();
  await reg.getByText(/team_b ทำ b_review: ไม่มีงานที่เปิดอยู่ที่ขั้นตอน b_review/).waitFor();
  await reg.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, 'regression-review.png'), fullPage: true });
  step('erin ran the suite on the Scenario D change: 0/1, the saved case stops where team B used to review');
  await ctx.close();

  const tasks = await api('alice', 'GET', '/api/tasks?view=team');
  if (tasks.some((t: any) => String(t.workflowKey ?? '').includes(WF))) throw new Error('simulated work must not reach anyone\'s inbox');
  if ((await api('dana', 'GET', '/api/artifacts')).length !== instancesBefore) throw new Error('simulation must not create artifacts');
  step('nothing simulated reached an inbox');
  console.log('\nsimulation e2e passed');
} catch (err) {
  if (page) await page.screenshot({ path: join(out, 'sim-failure.png'), fullPage: true }).catch(() => undefined);
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
