/**
 * Phase 3 Screen Designer in a real browser (Dev/Test, synthetic data): a designer creates a screen,
 * adds components from the palette, sets properties and per-team access, adds data from an earlier
 * step, previews it per team and device, saves and validates. Run after scenarios-e2e.ts (it uses the
 * published screens as "earlier steps").   npx tsx scripts/designer-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const out = process.argv[2] ?? 'docs/phase3/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const KEY = `scr_designed_${Date.now().toString(36)}`;

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2, locale: 'th-TH' });
const page = await ctx.newPage();
const shot = (name: string) => page.screenshot({ path: join(out, `${name}.png`) });
const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`assertion failed: ${what}`); };

try {
  await page.goto(WEB);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.fill('#username', 'dana');
  await page.fill('#password', 'dev-only-password');
  await page.click('#kc-login');
  await page.waitForURL(/#\/(inbox|overview)/);
  // The landing page is the overview; these scripts start from the inbox.
  if (!page.url().includes('#/inbox')) await page.goto(page.url().replace(/#.*$/, '#/inbox'));

  await page.goto(`${WEB}/#/builder`);
  // The key box sits under "advanced" (the second one on the page: workflow first, then screen).
  await page.locator('details.advanced summary').nth(1).click();
  await page.getByLabel('key ของหน้าจอ').fill(KEY);
  await page.getByPlaceholder('ชื่อหน้าจอ').fill('ตรวจสอบหน้างาน');
  await page.getByPlaceholder('รหัสขั้นตอน (node id)').fill('d_check');
  await page.getByLabel('ทีมที่ทำขั้นตอนนี้').selectOption('team_d');
  await page.getByRole('button', { name: 'สร้างหน้าจอ' }).click();
  await page.waitForSelector('.designer .palette');
  step('screen created from the Builder list');

  const palette = page.locator('.palette');
  const inspector = page.locator('.inspector');
  await palette.getByRole('button', { name: '+ ข้อความ', exact: true }).click();
  await inspector.getByLabel(/ชื่อช่อง/).fill('site_name');
  await inspector.getByLabel(/ชื่อช่อง/).press('Enter');
  await inspector.getByLabel('ป้ายชื่อ (ไทย)').fill('ชื่อสถานที่');
  await inspector.getByLabel('ต้องกรอก').check();

  await palette.getByRole('button', { name: '+ ตัวเลือก', exact: true }).click();
  await inspector.getByLabel(/ชื่อช่อง/).fill('result');
  await inspector.getByLabel(/ชื่อช่อง/).press('Enter');
  await inspector.getByLabel('ป้ายชื่อ (ไทย)').fill('ผลการตรวจ');
  await inspector.getByLabel('ค่าตัวเลือก 1').fill('pass');
  await inspector.getByLabel('ข้อความตัวเลือก 1').fill('ผ่าน');
  await inspector.getByRole('button', { name: '+ เพิ่มตัวเลือก' }).click();
  await inspector.getByLabel('ค่าตัวเลือก 2').fill('fail');
  await inspector.getByLabel('ข้อความตัวเลือก 2').fill('ไม่ผ่าน');
  await inspector.getByLabel('สิทธิ์ team_a').selectOption('read');

  await palette.getByRole('button', { name: '+ ตัวเลข', exact: true }).click();
  await inspector.getByLabel('ป้ายชื่อ (ไทย)').fill('ระยะห่าง (เมตร)');
  await inspector.getByLabel('unit').fill('m');
  await inspector.getByLabel('คอมพิวเตอร์').fill('12');
  step('three components added and configured');

  const earlier = palette.locator('button', { hasText: 'a_request.' }).first();
  assert(await earlier.count(), 'fields from earlier steps are offered');
  await earlier.click();
  await inspector.getByLabel('สิทธิ์ team_d').selectOption('read');
  step('data from an earlier step added read-only');

  // Screen template (FR-UI-10): copy the survey screen's own fields to this step.
  await palette.getByLabel('แบบหน้าจอ').selectOption('scr_b_survey');
  await palette.getByRole('button', { name: '+ ใส่ช่องจากแบบนี้' }).click();
  await page.locator('.bar', { hasText: 'ใส่ช่องจากแบบหน้าจอแล้ว' }).waitFor();
  const frameNow = page.locator('.frame');
  assert(await frameNow.getByText('ระยะจากจุดเชื่อม (ม.)').count() === 1, 'template fields are on the screen');
  assert(await frameNow.locator('[data-path="d_check.distance_m"]').count() === 1, 'template fields moved to this step');
  step('fields copied from a screen template (scr_b_survey) to this step');

  await page.getByRole('button', { name: /^บันทึก/ }).click();
  await page.locator('.bar', { hasText: 'บันทึกแล้ว' }).waitFor();
  await page.getByRole('button', { name: 'ตรวจความถูกต้อง' }).click();
  await page.locator('.inspector', { hasText: 'ไม่พบปัญหา' }).waitFor();
  step('saved and validated with no problems');

  await inspector.getByRole('button', { name: 'ปิด' }).click();
  await shot('designer-design');

  await page.getByLabel('มุมมองของ').selectOption('team_d');
  const frame = page.locator('.frame');
  assert(await frame.locator('input:not([disabled])').count() >= 2, 'team_d edits its own fields');
  await shot('designer-preview-team-d');
  await page.getByLabel('มุมมองของ').selectOption('team_a');
  assert(await frame.getByText('ผลการตรวจ').count() === 1, 'team_a sees the result');
  assert(await frame.getByText('ชื่อสถานที่').count() === 0, 'team_a does not see hidden fields');
  step('preview per team follows field access');

  await page.getByLabel('มุมมองของ').selectOption('team_d');
  await page.getByRole('button', { name: 'มือถือ', exact: true }).click();
  await shot('designer-preview-mobile');
  step('mobile preview');
} catch (e) {
  await shot('designer-failure').catch(() => undefined);
  throw e;
} finally {
  await browser.close();
}
