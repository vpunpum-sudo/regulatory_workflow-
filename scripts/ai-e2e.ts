/**
 * Phase 5 item 5 in the browser: the AI Assistant with the recorded provider (nothing leaves the
 * machine; the API runs with AI_PROVIDER=recorded).
 * dana asks for a change in the Builder; the proposal arrives already checked, with its review
 * lines; dana applies it to the draft; a request the AI cannot answer shows "unavailable" and
 * editing by hand goes on; erin sees the change request marked as proposed by AI.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/ai-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { goldenWorkflow } from '../src/ai/golden/bases.js';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'docs/phase5/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SFX = Date.now().toString(36);
const WF = `eng_ai_${SFX}`;
const ASK = 'เพิ่มขั้นตอนให้ทีมการเงิน (team_finance) ตรวจงบประมาณหลังทีม B ก่อนส่งทีม C';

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

try {
  const status = await api('dana', 'GET', '/api/ai/status');
  if (status.provider !== 'recorded') throw new Error(`the API must run with AI_PROVIDER=recorded, not ${status.provider}`);
  const v1 = await api('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: WF, name: 'งานวิศวกรรม (AI)', ownerTeam: 'platform', body: { graph: goldenWorkflow.graph } });
  const { changeRequestId } = await api('dana', 'POST', `/api/versions/${v1.id}/submit`, { title: 'v1' });
  await api('erin', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' });
  const draft = await api('dana', 'POST', `/api/artifacts/workflow/${WF}/drafts`);
  step(`workflow ${WF} v1 published; draft v2 open`);

  const dana = await signIn('dana', `#/builder/${draft.id}`);
  await page.getByRole('button', { name: 'ผู้ช่วย AI' }).click();
  const panel = page.getByRole('region', { name: 'ผู้ช่วย AI' });
  await panel.getByText('recorded').waitFor();
  await panel.getByRole('textbox', { name: 'สิ่งที่ต้องการเปลี่ยน' }).fill(ASK);
  await panel.getByRole('button', { name: 'ขอข้อเสนอจาก AI' }).click();
  const proposal = panel.getByRole('article', { name: `ข้อเสนอ AI: ${ASK}` });
  await proposal.getByText('ผ่านการตรวจ รอคุณตัดสินใจ').waitFor();
  await proposal.getByText('+ เพิ่มขั้นตอน f_budget (task)').waitFor();
  await proposal.getByText('~ แก้ไขเส้นทาง e3: to').waitFor();
  const before = await api('dana', 'GET', `/api/versions/${draft.id}`);
  if (before.body.graph.nodes.some((n: any) => n.id === 'f_budget')) throw new Error('the proposal must not change the draft by itself');
  await panel.screenshot({ path: join(out, 'ai-proposal.png') });
  step('proposal checked by the platform; draft untouched until a person applies it');

  await proposal.getByRole('button', { name: 'นำไปใช้กับฉบับร่าง' }).click();
  await panel.getByText('นำข้อเสนอไปใช้กับฉบับร่างแล้ว').waitFor();
  await page.locator('.react-flow__node', { hasText: 'ตรวจงบประมาณ' }).waitFor();
  const after = await api('dana', 'GET', `/api/versions/${draft.id}`);
  if (after.status !== 'draft' || !after.body.graph.nodes.some((n: any) => n.id === 'f_budget')) throw new Error('the draft should hold the applied change and stay a draft');
  await page.getByRole('button', { name: 'ผู้ช่วย AI' }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, 'ai-applied.png') });
  await page.getByRole('button', { name: 'ผู้ช่วย AI' }).click();
  step('applied by dana: the draft holds f_budget and is still a draft');

  await panel.getByRole('textbox', { name: 'สิ่งที่ต้องการเปลี่ยน' }).fill('ขอให้ทุกขั้นตอนเร็วขึ้นสองเท่า');
  await panel.getByRole('button', { name: 'ขอข้อเสนอจาก AI' }).click();
  await panel.getByText('AI ใช้งานไม่ได้', { exact: true }).waitFor();
  await panel.getByText(/แก้ไขด้วยตนเองได้ตามปกติ/).first().waitFor();
  await page.getByRole('button', { name: /\+ / }).first().waitFor();
  await panel.screenshot({ path: join(out, 'ai-unavailable.png') });
  step('a request the AI cannot answer: unavailable, manual editing still on');
  await dana.close();

  const cr = await api('dana', 'POST', `/api/versions/${draft.id}/submit`, { title: 'เพิ่มการตรวจงบประมาณ (AI)' });
  const erin = await signIn('erin', '#/reviews');
  const card = page.locator('article.card', { hasText: 'เพิ่มการตรวจงบประมาณ (AI)' });
  await card.getByText(/เสนอโดย AI/).waitFor();
  await card.screenshot({ path: join(out, 'ai-review.png') });
  await erin.close();
  step(`change request ${cr.changeRequestId.slice(0, 8)} is marked as proposed by AI and waits for erin`);
  console.log('ai e2e passed');
} finally {
  await browser.close();
}
