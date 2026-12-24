/**
 * UI smoke / E2E test with real sign-in (Dev/Test), also run in CI (job e2e). Needs: docker compose up,
 * npm run migrate, npm run seed, npm run api, npm run worker, npm run web. Drives Scenario C partly through the API (team A) and the rest in the
 * browser (team B in the inbox, the designer in the builder, the approver in reviews), and saves
 * screenshots. Synthetic users and data only.
 *   npx tsx scripts/ui-smoke.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const out = process.argv[2] ?? 'docs/phase2/img';
mkdirSync(out, { recursive: true });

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

// Start from an empty Dev/Test mailbox.
await fetch(`${MAILPIT}/api/v1/messages`, { method: 'DELETE' });

// Users are provisioned on first sign-in (JIT); sign the team members in once so they can be notified.
for (const u of ['alice', 'bob', 'carol']) await api(u, 'GET', '/api/me');

/** Waits until Mailpit holds a message with this subject for this address. */
async function expectMail(to: string, subject: string, timeoutMs = 20_000) {
  const q = encodeURIComponent(`to:${to} subject:"${subject}"`);
  for (const end = Date.now() + timeoutMs; Date.now() < end; await new Promise((r) => setTimeout(r, 500))) {
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${q}`);
    if (res.ok && ((await res.json()) as { messages_count: number }).messages_count > 0) return;
  }
  throw new Error(`no e-mail "${subject}" for ${to} within ${timeoutMs} ms`);
}

// Team A starts and finishes the request through the API (the map component is a placeholder in Phase 2).
const { instanceId } = await api('alice', 'POST', '/api/workflows/engineering/instances', { input: {} });
const [a] = (await api('alice', 'GET', '/api/tasks?view=team')).filter((t: any) => t.instanceId === instanceId);
await api('alice', 'POST', `/api/tasks/${a.taskId}/claim`);
await api('alice', 'POST', `/api/tasks/${a.taskId}/complete`, {
  data: { a_request: { customer: { name: 'บริษัท ตัวอย่าง จำกัด', phone: '021234567' }, location: { type: 'Point', coordinates: [100.5018, 13.7563] } } },
});

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
const shot = async (page: any, name: string) => page.screenshot({ path: join(out, `${name}.png`) });
async function signIn(username: string) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 820 }, deviceScaleFactor: 2, locale: 'th-TH' });
  const page = await ctx.newPage();
  await page.goto(WEB);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.fill('#username', username);
  await page.fill('#password', 'dev-only-password');
  await page.click('#kc-login');
  await page.waitForURL(/#\/(inbox|overview)/);
  // The landing page is the overview; these scripts start from the inbox.
  if (!page.url().includes('#/inbox')) await page.goto(page.url().replace(/#.*$/, '#/inbox'));
  return { ctx, page };
}

try {
  // Team B: inbox → claim → fill the design screen → submit
  {
    const { ctx, page } = await signIn('bob');
    await page.getByText('b_design').first().click();
    await page.getByRole('button', { name: 'รับงาน' }).click({ timeout: 4000 }).catch(() => undefined); // already held items show no Accept button
    await page.waitForTimeout(300);
    await page.getByText('b_design').first().click();
    await page.fill('input[name="b_design.route_length_m"]', '420');
    await page.selectOption('select[name="b_design.cable_type"]', 'FO-24');
    await shot(page, 'inbox-team-b');
    await page.getByRole('button', { name: 'ส่งให้ทีม C' }).click();
    await page.waitForTimeout(500);
    console.log('bob submitted b_design');
    await ctx.close();
  }
  // Carol (team C): the next task is in her queue
  {
    await expectMail('bob@example.test', '[งานใหม่] b_design');
    await expectMail('carol@example.test', '[งานใหม่] c_approve');
    console.log('notifications for team B and team C arrived in Mailpit');
    const { ctx, page } = await signIn('carol');
    await page.getByText('c_approve').first().waitFor();
    await shot(page, 'inbox-team-c');
    await ctx.close();
  }
  // Designer: open the published workflow, start a draft, add an SLA, save, submit
  {
    const { ctx, page } = await signIn('dana');
    await page.goto(`${WEB}/#/builder`);
    await page.locator('tr', { hasText: 'engineering' }).getByRole('button', { name: /สร้างฉบับร่างใหม่|แก้ไขต่อ/ }).click();
    await page.waitForSelector('.react-flow__node');
    await page.locator('.react-flow__node', { hasText: 'b_design' }).click();
    await page.getByLabel('SLA (ชั่วโมง)').fill('72');
    await page.getByRole('button', { name: /^บันทึก/ }).click();
    await page.getByRole('button', { name: 'ตรวจความถูกต้อง' }).click();
    await page.getByText('ไม่พบปัญหา').waitFor();
    await shot(page, 'builder');
    page.once('dialog', (d: any) => d.accept('เพิ่ม SLA 3 วันให้ทีม B'));
    await page.getByRole('button', { name: 'ส่งขออนุมัติ' }).click();
    await page.getByText('in_review').waitFor();
    console.log('dana submitted a change');
    await ctx.close();
  }
  // Approver: sees the diff and approves
  {
    const { ctx, page } = await signIn('erin');
    await page.goto(`${WEB}/#/reviews`);
    await page.getByText('เพิ่ม SLA 3 วันให้ทีม B').waitFor();
    await page.getByText('~ แก้ไขขั้นตอน b_design: slaMs').waitFor();
    await shot(page, 'reviews');
    page.once('dialog', (d: any) => d.accept('ok'));
    await page.getByRole('button', { name: 'อนุมัติและเผยแพร่' }).click();
    await page.getByText(/เผยแพร่แล้ว/).waitFor();
    console.log('erin approved; new release published');
    await ctx.close();
  }
} finally {
  await browser.close();
}
