/**
 * Teams from the web UI: admin.dev opens "สิทธิ์ผู้ใช้", creates a team in the seeded org unit
 * "engineering", renames it, deactivates and reactivates it, and deletes an unused one. (Refusing to
 * delete a team in use is covered by test/api/team-admin-api.test.ts: with Keycloak, memberships are
 * re-synced from IdP groups on every sign-in, so they cannot be set from here.) dana (designer) sees only active teams and
 * cannot use the admin routes. Every step is in the audit log.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/teams-admin-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'e2e-shots';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SFX = Date.now().toString(36);
const KEY = `permits_${SFX}`;
const TYPO = `typo_${SFX}`;

async function token(username: string): Promise<string> {
  const res = await fetch(`${KC}/realms/workflow-dev/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'password', client_id: 'workflow-web', username, password: 'dev-only-password', scope: 'openid' }),
  });
  if (!res.ok) throw new Error(`token for ${username}: ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}
async function call(user: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${WEB}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(user)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}
function expect(cond: unknown, what: string) { if (!cond) throw new Error(what); }

expect((await call('dana', 'POST', '/api/admin/teams', { key: KEY, name: 'x', orgUnit: 'engineering' })).status === 403, 'only the platform admin creates teams');

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 2, locale: 'th-TH' });
  const page = await ctx.newPage();
  page.on('dialog', (d: any) => d.accept());
  // Confirmations are an in-page dialog now (not the browser's confirm box): accept whenever one shows up.
  await page.addLocatorHandler(page.locator('.dialog'), async () => { await page.locator('.dialog button.primary').click(); });
  await page.goto(WEB);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.fill('#username', 'admin.dev');
  await page.fill('#password', 'dev-only-password');
  await page.click('#kc-login');
  await page.waitForURL(/#\/(inbox|overview)/);
  // The landing page is the overview; these scripts start from the inbox.
  if (!page.url().includes('#/inbox')) await page.goto(page.url().replace(/#.*$/, '#/inbox'));
  await page.getByRole('link', { name: 'สิทธิ์ผู้ใช้' }).click();
  await page.getByRole('heading', { name: /ทีม/ }).waitFor();

  const create = async (key: string, name: string) => {
    await page.getByLabel('รหัสทีม').fill(key);
    await page.getByLabel('ชื่อทีม', { exact: true }).fill(name);
    await page.getByLabel('หน่วยงานของทีม').selectOption('engineering');
    await page.getByRole('button', { name: 'สร้างทีม' }).click();
    await page.getByText(`สร้างทีม ${name} แล้ว`).waitFor();
  };
  await create(KEY, `ทีมใบอนุญาต ${SFX}`);
  await create(TYPO, `ทีมพิมพ์ผิด ${SFX}`);
  step('admin.dev created two teams from the page');

  await page.getByLabel('รหัสทีม').fill(KEY);
  await page.getByLabel('ชื่อทีม', { exact: true }).fill('ซ้ำ');
  await page.getByRole('button', { name: 'สร้างทีม' }).click();
  await page.getByRole('alert').filter({ hasText: 'already exists' }).waitFor();
  step('a duplicate key is refused');

  const rowOf = (k: string) => page.getByRole('table', { name: 'รายชื่อทีม' }).getByRole('row').filter({ hasText: k });
  await rowOf(KEY).getByRole('button', { name: 'เปลี่ยนชื่อ' }).click();
  await page.getByLabel(`ชื่อใหม่ของทีม ${KEY}`).fill(`ทีมขอใบอนุญาต (Permits) ${SFX}`);
  await rowOf(KEY).getByRole('button', { name: 'บันทึก' }).click();
  await page.getByText(`เปลี่ยนชื่อทีม ${KEY} แล้ว`).waitFor();
  step('renamed; the key stays');

  await rowOf(KEY).getByRole('button', { name: 'ปิดใช้งาน' }).click();
  await page.getByText(/ปิดใช้งานทีม .* แล้ว/).waitFor();
  expect(!((await call('dana', 'GET', '/api/teams')).body as any[]).some((t) => t.key === KEY), 'a deactivated team is not offered for new work');
  await page.screenshot({ path: join(out, 'teams-admin-1-deactivated.png'), fullPage: true });
  step('deactivated; designers no longer see it');

  await rowOf(KEY).getByRole('button', { name: 'เปิดใช้งานอีกครั้ง' }).click();
  await page.getByText(/เปิดใช้งานทีม .* อีกครั้งแล้ว/).waitFor();
  await rowOf(TYPO).getByRole('button', { name: 'ลบ' }).click();
  await page.getByText(`ลบทีม ทีมพิมพ์ผิด ${SFX} แล้ว`).waitFor();
  await page.screenshot({ path: join(out, 'teams-admin-2-list.png'), fullPage: true });
  step('reactivated; the unused team was deleted');

  const log = await call('admin.dev', 'GET', `/api/audit?resourceType=team&resourceId=${KEY}&limit=50`);
  expect(log.status === 200, `audit: ${log.status}`);
  const actions = new Set((log.body as any[]).map((e) => e.action));
  for (const a of ['iam.team.create', 'iam.team.rename', 'iam.team.deactivate', 'iam.team.reactivate']) expect(actions.has(a), `audit: ${a}`);
  step('every step is in the audit log');
  await ctx.close();
} finally {
  await browser.close();
}
