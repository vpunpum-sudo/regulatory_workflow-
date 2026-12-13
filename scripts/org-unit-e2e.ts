/**
 * Phase 6 (AT-31) in the browser: a second org unit takes the engineering workflow as a template.
 * admin.dev adds the unit "north" and its teams through the API (data, no code). ned (designer,
 * north) opens the template in the Builder, maps every team to a north team and copies it; nell
 * (approver, north) publishes it, while erin (approver, engineering) may not. nina (north_a) sees
 * and starts only the north workflow; the task does not reach team A, and engineering cannot read
 * the north run data.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/org-unit-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'docs/phase6/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SFX = Date.now().toString(36);
const KEY = `north_eng_${SFX}`;
const NAME = `งานติดตั้ง ภาคเหนือ ${SFX}`;
const MAP: Record<string, string> = { team_a: 'north_a', team_b: 'north_b', team_c: 'north_c', platform: 'north_platform' };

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
async function api(user: string, method: string, path: string, body?: unknown) {
  const r = await call(user, method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function until<T>(what: string, f: () => Promise<T | undefined | false>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 300));
  }
}
function expect(cond: unknown, what: string) { if (!cond) throw new Error(what); }

// ---------------------------------------------------------------- org structure through the API
expect((await call('dana', 'POST', '/api/admin/org-units', { key: 'north', name: 'x' })).status === 403, 'only the platform admin adds units');
await api('admin.dev', 'POST', '/api/admin/org-units', { key: 'north', name: 'สาขาภาคเหนือ (สังเคราะห์)', parent: 'org' });
// POST creates only; on a re-run against the same database the teams already exist (409).
for (const t of Object.values(MAP)) {
  const r = await call('admin.dev', 'POST', '/api/admin/teams', { key: t, name: `ทีม ${t}`, orgUnit: 'north' });
  expect(r.status === 200 || r.status === 409, `POST /api/admin/teams ${t}: ${r.status} ${JSON.stringify(r.body)}`);
}
step('admin.dev added the unit "north" and four teams through the API');

// ---------------------------------------------------------------- browser
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
let page: any = null;
async function signIn(username: string) {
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
  return ctx;
}

try {
  let ctx = await signIn('ned');
  await page.getByRole('link', { name: 'ออกแบบ Workflow' }).click();
  const row = page.locator('tr', { has: page.locator('code', { hasText: /^engineering$/ }) });
  await row.getByRole('button', { name: 'ใช้เป็นต้นแบบ' }).click();
  const form = page.getByLabel('ใช้ engineering เป็นต้นแบบ');
  await form.getByText('ต้นฉบับไม่ถูกแก้').waitFor();
  await form.getByText('ขั้นสูง: กำหนด key เอง').click();
  await form.getByLabel('key ใหม่').fill(KEY);
  await form.getByLabel('ชื่อใหม่').fill(NAME);
  await form.getByLabel('คำนำหน้า key หน้าจอ').fill(`n${SFX}`);
  const copyButton = form.getByRole('button', { name: 'คัดลอกเป็นฉบับร่าง' });
  expect(await copyButton.isDisabled(), 'copy waits until every team is mapped');
  const tplTeams: string[] = (await api('ned', 'GET', '/api/artifacts/workflow/engineering/template')).teams;
  for (const t of tplTeams) {
    const options: string[] = await form.getByLabel(`ทีมแทน ${t}`).locator('option').evaluateAll((os: HTMLOptionElement[]) => os.map((o) => o.value).filter(Boolean));
    expect(options.every((o) => o.startsWith('north_')), `only north teams are offered for ${t}: ${options}`);
    await form.getByLabel(`ทีมแทน ${t}`).selectOption(MAP[t]!);
  }
  await page.screenshot({ path: join(out, 'org-unit-1-copy.png'), fullPage: true });
  await copyButton.click();
  await page.waitForURL(/#\/builder\/[0-9a-f-]{36}/);
  await page.getByText(KEY).first().waitFor();
  await page.screenshot({ path: join(out, 'org-unit-2-draft.png'), fullPage: true });
  await ctx.close();
  step(`ned copied the template "engineering" as ${KEY}, mapping ${tplTeams.join(', ')} to north teams`);

  // Review: the drafts go through approval as usual, by the north approver.
  const list: any[] = await api('ned', 'GET', '/api/artifacts');
  const drafts = list.filter((a) => a.key === KEY || a.key.startsWith(`n${SFX}_`));
  const ordered = [...drafts.filter((a) => a.kind === 'screen'), ...drafts.filter((a) => a.kind === 'workflow')];
  expect(ordered.length >= 2 && ordered.at(-1).key === KEY, `drafts: ${ordered.map((a) => a.key)}`);
  for (const a of ordered) {
    const { changeRequestId } = await api('ned', 'POST', `/api/versions/${a.latest.id}/submit`, { title: 'ใช้ Template งานติดตั้ง' });
    expect((await call('erin', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' })).status === 403, 'erin (engineering) cannot publish for north');
    await api('nell', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' });
  }
  const src: any[] = await api('dana', 'GET', '/api/artifacts/workflow/engineering/history');
  step(`nell (north) published ${ordered.length} artifacts; erin (engineering) was refused; the template is unchanged (v${src[0].version})`);

  // Work in the north unit.
  ctx = await signIn('nina');
  // The inbox lists workflows to start behind its 'New work item' button.
  { const nw = page.getByRole('button', { name: '+ สร้างงานใหม่' }); if ((await nw.getAttribute('aria-expanded')) !== 'true') await nw.click(); }
  const startBtn = page.getByRole('button', { name: `+ ${NAME}` });
  await startBtn.waitFor();
  expect(!(await page.getByRole('button', { name: /^\+ งานติดตั้ง$/ }).count()), 'nina must not see the engineering workflow');
  const workflows: any[] = await api('nina', 'GET', '/api/workflows');
  expect(workflows.every((w) => w.key.startsWith('north_')), `nina sees only north workflows: ${workflows.map((w) => w.key)}`);
  await startBtn.click();
  const task = await until('north task', async () => ((await api('nina', 'GET', '/api/tasks?view=team')) as any[]).find((t) => t.workflowKey === KEY));
  await page.screenshot({ path: join(out, 'org-unit-3-inbox.png'), fullPage: true });
  await ctx.close();
  const alice: any[] = await api('alice', 'GET', '/api/tasks?view=team');
  expect(!alice.some((t) => t.taskId === task.taskId), 'the north task must not reach team A');
  expect((await call('alice', 'POST', `/api/workflows/${KEY}/instances`, {})).status === 403, 'alice cannot start the north workflow');
  expect((await call('nina', 'POST', '/api/workflows/engineering/instances', {})).status === 403, 'nina cannot start the engineering workflow');
  step('nina (north_a) sees and starts only the north workflow; the task stays in north; cross-unit starts are refused');

  expect((await call('dana', 'GET', `/api/instances/${task.instanceId}/data`)).status === 403, 'engineering cannot read north run data');
  expect((await call('ned', 'GET', `/api/instances/${task.instanceId}/data`)).status === 200, 'north reads its own run data');
  step('run data: dana (engineering) 403, ned (north) 200');
} finally {
  await browser.close();
}
