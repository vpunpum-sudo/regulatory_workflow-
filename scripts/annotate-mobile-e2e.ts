/**
 * Phase 6 (AT-35, AT-36) in the browser.
 * AT-36: alice does Scenario A's request on a phone (Pixel 7): fields, table, radio, date, a PDF
 *   from the phone; nothing is wider than the screen. A screen with a map (not for phones) says so.
 * AT-35: bob draws on the PDF in team B's step (box, text), saves, opens it again and the drawing is
 *   there; the PDF's bytes still have the hash of the file alice sent. carol, at the next step,
 *   sees bob's notes but cannot draw.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/annotate-mobile-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scenarioAGraph, scenarioAScreens } from '../scenarios/definitions.js';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'docs/phase6/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SFX = Date.now().toString(36);
const WF = `purchase_m_${SFX}`;
const NAME = `ขอซื้อ (มือถือ ${SFX})`;
const PDF = resolve('scenarios/files/samples/quote.pdf');
const PDF_HASH = createHash('sha256').update(readFileSync(PDF)).digest('hex');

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
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.headers.get('content-type')?.startsWith('application/json') ? res.json() : Buffer.from(await res.arrayBuffer());
}
async function publish(versionId: string, title: string) {
  const { changeRequestId } = await api('dana', 'POST', `/api/versions/${versionId}/submit`, { title });
  await api('erin', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' });
}

const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');
const browser = await chromium.launch();
let page: any = null;
async function signIn(username: string, opts: Record<string, unknown>) {
  const ctx = await browser.newContext({ locale: 'th-TH', ...opts });
  page = await ctx.newPage();
  await page.goto(WEB);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.fill('#username', username);
  await page.fill('#password', 'dev-only-password');
  await page.click('#kc-login');
  await page.waitForURL(/#\/(inbox|overview)/);
  // The landing page is the overview; these scripts start from the inbox.
  if (!page.url().includes('#/inbox')) await page.goto(page.url().replace(/#.*$/, '#/inbox'));
  return ctx;
}
const phone = devices['Pixel 7'];
const desktop = { viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 };
const item = (workflow: string, nodeId: string) => page.locator('.list li').filter({ hasText: workflow }).filter({ hasText: nodeId });
async function noSideways(what: string) {
  const [sw, w] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  if (sw > w + 1) throw new Error(`${what}: the page is ${sw}px wide on a ${w}px screen`);
  // Also nothing clipped: every field of the open screen starts and ends inside the screen.
  const outside = await page.evaluate(() => [...document.querySelectorAll('.wf-cell')]
    .map((e) => [e.getAttribute('data-path'), e.getBoundingClientRect()] as const)
    .filter(([, r]) => r.left < -1 || r.right > window.innerWidth + 1).map(([p]) => p));
  if (outside.length) throw new Error(`${what}: fields outside the screen: ${outside.join(', ')}`);
}

try {
  const screens: Record<string, string> = {};
  for (const [key, body] of Object.entries(scenarioAScreens)) {
    const v = await api('dana', 'POST', '/api/artifacts', { kind: 'screen', key: `${key}_m_${SFX}`, name: key, ownerTeam: 'platform', body });
    await publish(v.id, key);
    screens[body.nodeId] = `${key}_m_${SFX}`;
  }
  const wf = await api('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: WF, name: NAME, ownerTeam: 'platform', body: { graph: scenarioAGraph, screens } });
  await publish(wf.id, 'v1');
  step('Scenario A published');

  // ------------------------------------------------ AT-36: the request on a phone
  let ctx = await signIn('alice', phone);
  // The inbox lists workflows to start behind its 'New work item' button.
  { const nw = page.getByRole('button', { name: '+ สร้างงานใหม่' }); if ((await nw.getAttribute('aria-expanded')) !== 'true') await nw.click(); }
  await page.getByRole('button', { name: `+ ${NAME}` }).click();
  await item(WF, 'a_request').first().click();
  await page.getByRole('button', { name: 'รับงาน' }).click({ timeout: 4000 }).catch(() => undefined); // already held items show no Accept button
  await page.waitForTimeout(300);
  if (await item(WF, 'a_request').first().isVisible()) throw new Error('on a phone the open task replaces the list');
  await page.locator('[name="a_request.subject"]').fill('ขอซื้อเครื่องวัดระยะ');
  await page.locator('[name="a_request.amount_thb"]').fill('42000');
  await page.locator('[name="a_request.needed_by"]').fill('2026-12-31');
  await page.getByLabel('ด่วน', { exact: true }).check();
  await page.getByRole('button', { name: '+ เพิ่มแถว' }).click();
  await page.getByLabel('รายการ แถว 1').fill('เครื่องวัดระยะ');
  await page.getByLabel('จำนวน แถว 1').fill('1');
  await page.getByLabel('ราคาต่อหน่วย (บาท) แถว 1').fill('42000');
  await page.locator('output.wf-computed', { hasText: '42,000 บาท' }).waitFor();
  await page.getByLabel('แนบไฟล์ ใบเสนอราคา (PDF/รูปภาพ)').setInputFiles(PDF);
  await page.locator('.wf-files button.wf-link', { hasText: 'quote.pdf' }).waitFor();
  await noSideways('Scenario A request on a phone');
  await page.screenshot({ path: join(out, 'mobile-1-request.png'), fullPage: true });
  await page.getByRole('button', { name: 'ส่งให้ทีม B' }).click();
  await item(WF, 'a_request').first().waitFor({ state: 'detached', timeout: 10_000 });
  step('AT-36: alice filled and sent Scenario A\'s request on a Pixel 7, with a PDF; nothing wider than the screen');

  // A screen with a map: the phone says it needs a tablet or a computer.
  // The inbox lists workflows to start behind its 'New work item' button.
  { const nw = page.getByRole('button', { name: '+ สร้างงานใหม่' }); if ((await nw.getAttribute('aria-expanded')) !== 'true') await nw.click(); }
  await page.getByRole('button', { name: '+ งานติดตั้งสาย (Scenario C)' }).click();
  await item('engineering', 'a_request').first().click();
  await page.getByText('ใช้งานได้บนแท็บเล็ตหรือคอมพิวเตอร์เท่านั้น').first().waitFor();
  await noSideways('a map screen on a phone');
  await page.screenshot({ path: join(out, 'mobile-2-map-not-on-phone.png'), fullPage: true });
  step('AT-36: a map field on a phone shows "ใช้งานได้บนแท็บเล็ตหรือคอมพิวเตอร์เท่านั้น"');
  await ctx.close();

  // ------------------------------------------------ AT-35: bob draws on the PDF
  ctx = await signIn('bob', desktop);
  await item(WF, 'b_review').first().click();
  await page.getByRole('button', { name: 'รับงาน' }).click({ timeout: 4000 }).catch(() => undefined); // already held items show no Accept button
  await page.waitForTimeout(300);
  await item(WF, 'b_review').first().click();
  await page.locator('.wf-files button.wf-link', { hasText: 'quote.pdf' }).click();
  const viewer = page.getByRole('dialog', { name: 'quote.pdf' });
  const svg = viewer.getByLabel('หน้า 1');
  await svg.waitFor();
  await page.waitForFunction(() => {
    const c = document.querySelector('.ann-page canvas') as HTMLCanvasElement | null;
    return !!c && c.width > 100;
  });
  const box = await svg.boundingBox();
  await viewer.getByRole('button', { name: 'กรอบ' }).click();
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.3, { steps: 5 });
  await page.mouse.up();
  await viewer.getByRole('button', { name: 'ข้อความ' }).click();
  await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.25);
  await viewer.getByLabel('ข้อความหมายเหตุ').fill('ราคาสูงกว่าที่ตกลง');
  await viewer.getByRole('button', { name: 'เพิ่ม' }).click();
  await viewer.getByRole('button', { name: 'บันทึกหมายเหตุ' }).click();
  await viewer.getByText(/บันทึกหมายเหตุแล้ว \(ฉบับที่ 1\) ไฟล์ต้นฉบับไม่ถูกแก้/).waitFor();
  await page.screenshot({ path: join(out, 'annotate-1-bob.png') });
  await viewer.getByRole('button', { name: 'ปิด' }).click();

  await page.locator('.wf-files button.wf-link', { hasText: 'quote.pdf' }).click();
  await svg.locator('rect').first().waitFor();
  await viewer.getByText('ราคาสูงกว่าที่ตกลง').waitFor();
  await viewer.getByRole('button', { name: 'ปิด' }).click();
  const task = ((await api('bob', 'GET', '/api/tasks')) as any[]).find((t) => t.workflowKey === WF);
  const [file] = (await api('bob', 'GET', `/api/tasks/${task.taskId}/files`)) as any[];
  const bytes = (await api('bob', 'GET', `/api/tasks/${task.taskId}/files/${file.id}`)) as Buffer;
  if (createHash('sha256').update(bytes).digest('hex') !== PDF_HASH) throw new Error('the PDF changed');
  step('AT-35: bob drew a box and a note on the PDF, saved, opened it again and saw them; the PDF has the same hash as the file sent');
  await page.locator('[name="b_review.recommendation"]').selectOption('approve');
  await page.getByRole('button', { name: 'ส่งให้ทีม C' }).click();
  await item(WF, 'b_review').first().waitFor({ state: 'detached', timeout: 10_000 });
  await ctx.close();

  ctx = await signIn('carol', desktop);
  await item(WF, 'c_approve').first().click();
  await page.locator('.wf-files button.wf-link', { hasText: 'quote.pdf' }).click();
  const seen = page.getByRole('dialog', { name: 'quote.pdf' });
  await seen.getByText(/หมายเหตุจากขั้นตอนอื่น: b_review โดย bob \(ฉบับที่ 1\)/).waitFor();
  await seen.getByLabel('หน้า 1').locator('rect').first().waitFor();
  if (await seen.getByRole('button', { name: 'บันทึกหมายเหตุ' }).count()) throw new Error('carol has not claimed the task; no drawing tools');
  await page.screenshot({ path: join(out, 'annotate-2-carol.png') });
  step('AT-35: carol at the next step sees bob\'s notes, without drawing tools');
  await ctx.close();
} catch (err) {
  if (page) await page.screenshot({ path: join(out, 'annotate-mobile-FAILED.png'), fullPage: true }).catch(() => {});
  throw err;
} finally {
  await browser.close();
}
console.log('annotate-mobile-e2e: passed');
