/**
 * Phase 5 item 2–3 in the browser (AT-21, AT-22, AT-23):
 * - work started on release 1 stays on it after release 2 is published (history shows it)
 * - a migration plan is written and simulated by the designer, approved by someone else, and one
 *   instance is moved; it then shows up for the team of the step it was moved to
 * - rollback creates a new version with release 1's content, reviewed like any change
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/release-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { scenarioAGraph } from '../scenarios/definitions.js';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'docs/phase5/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SFX = Date.now().toString(36);
const WF = `purchase_m_${SFX}`;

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
const taskOf = async (user: string, instanceId: string) =>
  ((await api(user, 'GET', '/api/tasks?view=team')) as any[]).find((t) => t.instanceId === instanceId);

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
let page: any = null;
async function signIn(username: string, path: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, locale: 'th-TH' });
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
const scenarioD = {
  ...scenarioAGraph,
  nodes: scenarioAGraph.nodes.filter((n) => n.id !== 'b_review'),
  edges: [...scenarioAGraph.edges.filter((e) => e.from !== 'b_review' && e.to !== 'b_review'), { id: 'e2d', from: 'a_request', to: 'c_approve' }],
};

try {
  const SCR = `scr_m_req_${SFX}`;
  const scr = await api('dana', 'POST', '/api/artifacts', { kind: 'screen', key: SCR, name: 'คำขอ', ownerTeam: 'platform', body: {
    nodeId: 'a_request', dataSchema: { type: 'object', properties: { a_request: { type: 'object', properties: { subject: { type: 'string' } } } } },
    fields: [{ path: 'a_request.subject', component: 'core.text', label: { th: 'เรื่อง' }, access: { team_a: 'edit', team_b: 'read', team_c: 'read' }, required: true, layout: { desktop: { span: 12 } } }],
    actions: [{ id: 'submit', label: { th: 'ส่ง' }, roles: ['team_a'] }],
  } });
  await publish(scr.id, 'หน้าคำขอ');
  const v1 = await api('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: WF, name: 'ขอซื้อ (ย้ายงาน)', ownerTeam: 'platform', body: { graph: scenarioAGraph, screens: { a_request: SCR } } });
  await publish(v1.id, 'v1');
  const { instanceId } = await api('alice', 'POST', `/api/workflows/${WF}/instances`, { input: {} });
  const a = await taskOf('alice', instanceId);
  await api('alice', 'POST', `/api/tasks/${a.taskId}/claim`);
  await api('alice', 'POST', `/api/tasks/${a.taskId}/complete`, { data: { a_request: { subject: 'เครื่องพิมพ์ (ทดสอบ)' } } });
  if (!(await taskOf('bob', instanceId))) throw new Error('the work should wait for team B');
  const v2 = await api('dana', 'POST', `/api/artifacts/workflow/${WF}/drafts`);
  await api('dana', 'PUT', `/api/versions/${v2.id}`, { body: { graph: scenarioD, screens: { a_request: SCR } }, rowVersion: v2.rowVersion });
  await publish(v2.id, 'v2: ส่งจากทีม A ไปทีม C โดยตรง');
  step('release 1 has one piece of work waiting for team B; release 2 (A → C) is published');

  let ctx = await signIn('dana', '#/builder');
  const row = page.locator('tr', { hasText: WF }).first();
  await row.getByRole('button', { name: 'ประวัติ' }).click();
  const hist = page.getByLabel(`ประวัติ ${WF}`);
  const r1 = hist.locator('tbody tr', { hasText: 'v1' });
  await r1.getByText('เลิกใช้แล้ว').waitFor();
  if ((await r1.locator('td').nth(5).innerText()).trim() !== '1') throw new Error('release 1 should show 1 active instance');
  await hist.locator('tbody tr', { hasText: 'v2' }).getByText('ใช้งานอยู่').waitFor();
  await page.screenshot({ path: join(out, 'release-history.png') });
  step('history: release 1 is archived and still has 1 piece of work running on it (AT-21)');

  await page.goto(`${WEB}/#/migrations`);
  await page.getByLabel('Workflow').fill(WF);
  await page.getByLabel('Node Map').fill('{ "b_review": "c_approve" }');
  await page.getByLabel('แปลงข้อมูล').fill('[{ "target": "request.subject", "expr": { "var": "a_request.subject" } }]');
  await page.getByLabel('หมายเหตุ').fill('ทีม C รับงานตรวจแทนทีม B');
  await page.getByRole('button', { name: 'บันทึกแผนและจำลองผล' }).click();
  const simRow = page.getByLabel('งานที่จะย้าย').locator('tr', { hasText: instanceId.slice(0, 8) });
  await simRow.getByText('b_review → c_approve').waitFor();
  await simRow.getByText('ย้ายได้').waitFor();
  await simRow.getByText('request.subject: — → เครื่องพิมพ์ (ทดสอบ)').waitFor();
  if (await simRow.getByRole('button', { name: 'ย้ายงานนี้' }).count()) throw new Error('cannot move before approval');
  step('dana wrote the plan; the simulation shows the move and the data change, nothing moved yet');
  await ctx.close();

  ctx = await signIn('erin', '#/migrations');
  const planRow = page.getByLabel('แผนการย้ายงาน').locator('tr', { hasText: WF });
  await planRow.getByRole('button', { name: 'อนุมัติแผน' }).click();
  await planRow.getByText('อนุมัติแล้ว (erin)').waitFor();
  step('erin approved the plan (the author cannot)');
  await ctx.close();

  ctx = await signIn('dana', '#/migrations');
  await page.getByLabel('แผนการย้ายงาน').locator('tr', { hasText: WF }).getByRole('button', { name: 'จำลองผล' }).click();
  const moveRow = page.getByLabel('งานที่จะย้าย').locator('tr', { hasText: instanceId.slice(0, 8) });
  await moveRow.getByRole('button', { name: 'ย้ายงานนี้' }).waitFor();
  await page.screenshot({ path: join(out, 'migration.png'), fullPage: true });
  await moveRow.getByRole('button', { name: 'ย้ายงานนี้' }).click();
  await page.getByText(`ย้ายงาน ${instanceId.slice(0, 8)} แล้ว`).waitFor();
  await page.getByLabel('แผนการย้ายงาน').locator('tr', { hasText: WF }).locator('td').nth(5).getByText('1').waitFor();
  const c = await taskOf('carol', instanceId);
  if (c?.nodeId !== 'c_approve') throw new Error(`moved work should wait for team C, got ${JSON.stringify(c)}`);
  if (await taskOf('bob', instanceId)) throw new Error('team B should no longer have it');
  step('dana moved the work: it now waits for team C on release 2 (AT-22)');

  await page.goto(`${WEB}/#/builder`);
  await page.locator('tr', { hasText: WF }).first().getByRole('button', { name: 'ประวัติ' }).click();
  await page.getByLabel(`ประวัติ ${WF}`).locator('tbody tr', { hasText: 'v1' }).getByRole('button', { name: 'ย้อนกลับเป็นฉบับนี้' }).click();
  await page.waitForURL(/#\/builder\/[0-9a-f-]{36}/);
  const v3 = page.url().split('/').at(-1)!;
  const view = await api('dana', 'GET', `/api/versions/${v3}`);
  if (view.version !== 3 || JSON.stringify(view.body.graph) !== JSON.stringify(v1.body.graph)) throw new Error('rollback draft should be v3 with v1\'s graph');
  await publish(v3, 'ย้อนกลับเป็น v1');
  const h = await api('dana', 'GET', `/api/artifacts/workflow/${WF}/history`);
  const sum = h.map((x: any) => `${x.version}:${x.status}:${x.release_no}:${x.based_on ?? '-'}`).join(' ');
  if (sum !== '3:published:3:1 2:archived:2:1 1:archived:1:-') throw new Error(`history after rollback: ${sum}`);
  step('rollback: v3 = v1, reviewed and published as release 3; v2 stays as it was (AT-23)');
  await ctx.close();
  console.log('\nrelease e2e passed');
} catch (err) {
  if (page) await page.screenshot({ path: join(out, 'release-failure.png'), fullPage: true }).catch(() => undefined);
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
