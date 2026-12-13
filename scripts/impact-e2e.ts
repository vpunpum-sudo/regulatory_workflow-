/**
 * Phase 5 item 1 (AT-20): impact analysis in the browser. Scenario A is published, then a draft
 * moves A→B to A→C (Scenario D) and a screen draft takes a field away. The approver sees, for each
 * change request, what breaks, what to add, which screens are untouched, and before/after.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/impact-e2e.ts [outDir]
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
const WF = `purchase_d_${SFX}`;
const S = (k: string) => `${k}_${SFX}`;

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
try {
  for (const [key, body] of Object.entries(scenarioAScreens)) {
    const v = await api('dana', 'POST', '/api/artifacts', { kind: 'screen', key: S(key), name: key, ownerTeam: 'platform', body });
    await publish(v.id, key);
  }
  const screens = { a_request: S('scr_a_request'), b_review: S('scr_a_review'), c_approve: S('scr_a_approve') };
  const v1 = await api('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: WF, name: 'ขอซื้อ (Scenario D)', ownerTeam: 'platform', body: { graph: scenarioAGraph, screens } });
  await publish(v1.id, 'ขอซื้อ v1');
  step('Scenario A (3 screens + workflow) is published');

  const draft = await api('dana', 'POST', `/api/artifacts/workflow/${WF}/drafts`);
  const graph = {
    ...scenarioAGraph,
    nodes: scenarioAGraph.nodes.filter((n) => n.id !== 'b_review'),
    edges: [...scenarioAGraph.edges.filter((e) => e.from !== 'b_review' && e.to !== 'b_review'), { id: 'e2d', from: 'a_request', to: 'c_approve' }],
  };
  await api('dana', 'PUT', `/api/versions/${draft.id}`, { body: { graph, screens: { a_request: screens.a_request, c_approve: screens.c_approve } }, rowVersion: draft.rowVersion });
  await api('dana', 'POST', `/api/versions/${draft.id}/submit`, { title: `Scenario D: ส่งจากทีม A ไปทีม C โดยตรง (${SFX})` });
  const sd = await api('dana', 'POST', `/api/artifacts/screen/${S('scr_a_request')}/drafts`);
  await api('dana', 'PUT', `/api/versions/${sd.id}`, { body: { ...sd.body, fields: sd.body.fields.filter((f: any) => f.path !== 'a_request.detail') }, rowVersion: sd.rowVersion });
  await api('dana', 'POST', `/api/versions/${sd.id}/submit`, { title: `เอาช่องรายละเอียดออกจากหน้าคำขอ (${SFX})` });
  step('dana submitted Scenario D and a screen change');

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2, locale: 'th-TH' });
  page = await ctx.newPage();
  await page.goto(WEB);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.fill('#username', 'erin');
  await page.fill('#password', 'dev-only-password');
  await page.click('#kc-login');
  await page.waitForURL(/#\/(inbox|overview)/);
  // The landing page is the overview; these scripts start from the inbox.
  if (!page.url().includes('#/inbox')) await page.goto(page.url().replace(/#.*$/, '#/inbox'));
  await page.goto(`${WEB}/#/reviews`);

  const d = page.locator('article.card', { hasText: `Scenario D: ส่งจากทีม A ไปทีม C โดยตรง (${SFX})` });
  const fix = d.getByLabel('ต้องแก้');
  await fix.getByText('อ่าน b_review.recommendation').waitFor();
  if ((await fix.locator('li').count()) !== 1) throw new Error('Scenario D should break exactly one read');
  const row = (screen: string) => d.locator('tr', { hasText: screen });
  for (const [screen, status] of [[S('scr_a_request'), 'ไม่กระทบ'], [S('scr_a_review'), 'ถูกนำออก'], [S('scr_a_approve'), 'ได้รับผลกระทบ']] as const) {
    await row(screen).getByText(status, { exact: true }).waitFor();
  }
  await d.getByLabel('ก่อนและหลัง').locator('tr', { hasText: 'c_approve' }).getByText('a_request, b_review').waitFor();
  await d.scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, 'impact-scenario-d.png'), fullPage: true });
  step('erin sees: C reads B\'s recommendation (must fix), A\'s screen untouched, B\'s screen removed, before/after per step');

  const s = page.locator('article.card', { hasText: `เอาช่องรายละเอียดออกจากหน้าคำขอ (${SFX})` });
  await s.getByText(`ใน Workflow ${WF}`).waitFor();
  const items = s.getByLabel('ต้องแก้').locator('li');
  await items.first().waitFor();
  const text = (await items.allInnerTexts()).join('\n');
  if (!/b_review.*a_request\.detail/.test(text) || !/c_approve.*a_request\.detail/.test(text)) throw new Error(`screen impact: ${text}`);
  step('the screen change shows where later steps still read the removed field');

  await page.getByRole('button', { name: 'ไม่อนุมัติ' }).first().waitFor();
  console.log('\nimpact e2e passed');
  await ctx.close();
} catch (err) {
  if (page) await page.screenshot({ path: join(out, 'impact-failure.png'), fullPage: true }).catch(() => undefined);
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
}
