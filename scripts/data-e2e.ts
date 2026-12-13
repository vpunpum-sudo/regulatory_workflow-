/**
 * Phase 4 shared data in a real browser (Dev/Test, synthetic data): a designer reads the seeded Data
 * Dictionary, adds an entry, creates a Reference Dataset, adds records and changes one from a later
 * date, then checks the history; an approver can read but not change it.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/data-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const out = process.argv[2] ?? 'docs/phase4/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const KEY = `cable_types_${Date.now().toString(36)}`;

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
  const { ctx, page } = await signIn('dana');
  await page.getByRole('link', { name: 'ข้อมูลกลาง' }).click();
  await page.getByText('customer.phone').waitFor();
  await page.locator('tr', { hasText: 'customer.phone' }).getByText('ข้อมูลส่วนบุคคล').waitFor();
  step('the seeded Data Dictionary shows personal data flagged');

  await page.getByLabel('key ของข้อมูล').fill('site.area_m2');
  await page.getByLabel('ชื่อ (ไทย)').fill('พื้นที่หน้างาน (ตร.ม.)');
  await page.getByLabel('ชนิดข้อมูล').selectOption('number');
  await page.getByLabel('ระดับความลับ', { exact: true }).selectOption('internal');
  await page.getByLabel('ทีมเจ้าของข้อมูล').fill('platform');
  await page.getByRole('button', { name: 'บันทึกรายการ' }).first().click();
  await page.locator('tr', { hasText: 'site.area_m2' }).waitFor();
  step('dana added a dictionary entry');

  await page.getByLabel('key ของชุดข้อมูล').fill(KEY);
  await page.getByLabel('ชื่อชุดข้อมูล').fill('ชนิดสาย');
  await page.getByLabel('ช่องของรายการ').fill('name, cores');
  await page.getByLabel('ทีมเจ้าของชุดข้อมูล').fill('platform');
  await page.getByRole('button', { name: 'สร้างชุดข้อมูล' }).click();
  const box = page.locator(`[data-dataset="${KEY}"]`);
  await box.waitFor();
  for (const [code, name, cores] of [['FO-12', 'ไฟเบอร์ 12 core', '12'], ['FO-24', 'ไฟเบอร์ 24 core', '24']]) {
    await box.getByLabel('รหัสรายการ').fill(code!);
    await box.getByLabel('ค่า name').fill(name!);
    await box.getByLabel('ค่า cores').fill(cores!);
    await box.getByLabel('มีผลตั้งแต่').fill('2026-01-01');
    await box.getByRole('button', { name: 'บันทึกรายการ' }).click();
    await box.locator('tr', { hasText: code! }).waitFor();
  }
  step('dana created a reference dataset with two records');

  await box.getByLabel('รหัสรายการ').fill('FO-24');
  await box.getByLabel('ค่า name').fill('ไฟเบอร์ 24 core (รุ่นใหม่)');
  await box.getByLabel('มีผลตั้งแต่').fill('2027-01-01');
  await box.getByRole('button', { name: 'บันทึกรายการ' }).click();
  await page.locator('.bar', { hasText: 'มีผล 2027-01-01' }).waitFor();
  if (await box.getByText('รุ่นใหม่').count()) throw new Error('a change from 2027 must not show today');
  await box.getByLabel('รายการที่มีผล ณ วันที่').fill('2027-02-01');
  await box.getByText('ไฟเบอร์ 24 core (รุ่นใหม่)').waitFor();
  await box.getByLabel('แสดงทุกฉบับ (ประวัติ)').check();
  await box.locator('tr', { hasText: 'FO-24' }).nth(1).waitFor();
  if ((await box.locator('tr', { hasText: 'FO-24' }).count()) !== 2) throw new Error('history shows both versions of FO-24');
  await page.screenshot({ path: join(out, 'shared-data.png'), fullPage: true });
  step('a change from a later date shows only from that date; history keeps both versions');
  await ctx.close();

  const erin = await signIn('erin');
  await erin.page.getByRole('link', { name: 'ข้อมูลกลาง' }).click();
  await erin.page.getByText('site.area_m2').waitFor();
  await erin.page.locator('tr', { hasText: 'site.area_m2' }).getByRole('button', { name: 'แก้ไข' }).click();
  await erin.page.getByLabel('ชื่อ (ไทย)').fill('เปลี่ยนโดยผู้อนุมัติ');
  await erin.page.getByRole('button', { name: 'บันทึกรายการ' }).first().click();
  await erin.page.locator('.error', { hasText: 'denied' }).waitFor();
  step('erin (approver) can read shared data but not change it');
  await erin.ctx.close();
} catch (e) {
  if (current) await current.screenshot({ path: join(out, 'data-failure.png') }).catch(() => undefined);
  throw e;
} finally {
  await browser.close();
}
