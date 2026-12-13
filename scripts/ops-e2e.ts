/**
 * Phase 6 (AT-11, AT-14, AT-17) in the browser: the Process Owner's operations page.
 * A payment step calls a Mock connector that answers HTTP 500, so two requests end in incidents.
 * olga (process_owner, platform) sees them on the dashboard and in the exception queue, skips one
 * with values typed in by hand, and retries the other once the Mock answers again. She then
 * suspends and resumes a third request, with a reason each time, and reads its timeline.
 * bob (a worker) has no operations page. ann (auditor) finds olga's actions in the Audit Log with
 * their reasons and checks the hash chain (AT-30).
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/ops-e2e.ts [outDir]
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
const WF = `payment_o_${SFX}`;
const PAY = `pay_o_${SFX}`;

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
const connector = (status: number) => ({
  name: 'ระบบชำระเงิน (Mock)', ownerTeam: 'platform',
  config: {
    baseUrl: 'http://payments.mock.invalid', mode: 'mock', auth: { type: 'none' },
    operations: { charge: { method: 'POST', path: '/charges', response: [{ target: 'ref', expr: { var: 'body.ref' } }, { target: 'amount', expr: { var: 'body.amount' } }] } },
    fixtures: [{ operation: 'charge', status, body: status < 300 ? { ref: 'PAY-OK-1', amount: 1200 } : { error: 'down' } }],
  },
});

// ---------------------------------------------------------------- set-up through the API
await api('dana', 'PUT', `/api/integration/connectors/${PAY}`, connector(500));
const wf = await api('dana', 'POST', '/api/artifacts', {
  kind: 'workflow', key: WF, name: 'ชำระค่าธรรมเนียม (Phase 6)', ownerTeam: 'platform',
  body: {
    graph: {
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'a_request', type: 'task', label: 'ยื่นคำขอ', assignee: 'team_a', slaMs: 8 * 3_600_000 },
        { id: 'pay', type: 'service', handler: `integration:${PAY}.charge`, maxAttempts: 2, backoffMs: 1,
          mapping: [{ target: 'payment.amount', expr: { var: 'pay.amount' }, type: 'number' }] },
        { id: 'end', type: 'end' },
      ],
      edges: [{ id: 'e1', from: 'start', to: 'a_request' }, { id: 'e2', from: 'a_request', to: 'pay' }, { id: 'e3', from: 'pay', to: 'end' }],
    },
  },
});
const { changeRequestId } = await api('dana', 'POST', `/api/versions/${wf.id}/submit`, { title: 'ชำระค่าธรรมเนียม' });
await api('erin', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' });

async function request(): Promise<string> {
  const { instanceId } = await api('alice', 'POST', `/api/workflows/${WF}/instances`, { input: {} });
  const t = await until('a_request task', async () => ((await api('alice', 'GET', '/api/tasks?view=team')) as any[]).find((x) => x.instanceId === instanceId));
  await api('alice', 'POST', `/api/tasks/${t.taskId}/claim`);
  await api('alice', 'POST', `/api/tasks/${t.taskId}/complete`, { data: {} });
  return instanceId;
}
const i1 = await request();
const i2 = await request();
await until('two incidents', async () => ((await api('olga', 'GET', `/api/ops/incidents?workflow=${WF}`)) as any[]).length === 2);
const { instanceId: i3 } = await api('alice', 'POST', `/api/workflows/${WF}/instances`, { input: {} });
step('set-up: a Mock payment step answering HTTP 500; two requests ended in incidents, a third waits at a_request');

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
  let ctx = await signIn('bob');
  if (await page.getByRole('link', { name: 'ติดตามงาน' }).count()) throw new Error('bob should not see the operations page');
  if ((await call('bob', 'GET', '/api/ops/dashboard')).status !== 403) throw new Error('bob reached the dashboard');
  await ctx.close();
  step('bob (worker) has no operations page; the API answers 403');

  ctx = await signIn('olga');
  await page.getByRole('link', { name: 'ติดตามงาน' }).click();
  const card = page.getByTestId(`wf-${WF}`);
  await card.getByText('ข้อขัดข้อง 2').waitFor();
  await card.getByText('กำลังทำ 3').waitFor();
  const queue = page.getByRole('table', { name: 'ข้อขัดข้อง' });
  const rows = queue.locator('tbody tr', { hasText: WF });
  if ((await rows.count()) !== 2) throw new Error(`expected 2 incidents, saw ${await rows.count()}`);
  await rows.first().getByText('HTTP 500').waitFor();
  await page.screenshot({ path: join(out, 'ops-1-dashboard.png'), fullPage: true });
  step('dashboard: 3 running, 2 incidents; the queue shows HTTP 500 after 2 attempts');

  // Skip the first with values typed in by hand.
  await rows.first().getByRole('button', { name: 'จัดการ' }).click();
  const panel = page.getByRole('region', { name: 'จัดการข้อขัดข้อง' });
  await panel.getByText('การเรียกระบบภายนอกล่าสุด').waitFor();
  await panel.getByText(/charges → 500/).first().waitFor();
  if (!(await panel.getByRole('button', { name: 'ข้ามพร้อมค่าที่กรอก' }).isDisabled())) throw new Error('actions must wait for a reason');
  await panel.getByLabel('เหตุผล').fill('ชำระที่เคาน์เตอร์แล้ว ใบเสร็จ R-77');
  await panel.getByLabel('ค่าที่กรอกเอง').fill('{"ref":"R-77","amount":990}');
  await page.screenshot({ path: join(out, 'ops-2-skip.png'), fullPage: true });
  await panel.getByRole('button', { name: 'ข้ามพร้อมค่าที่กรอก' }).click();
  await page.getByText(/ข้ามพร้อมค่าที่กรอกแล้ว/).waitFor();
  const skippedId = (await api('olga', 'GET', `/api/ops/incidents?status=resolved&workflow=${WF}`))[0].instanceId as string;
  const skipped = await until('skipped instance completed', async () => {
    const v = await api('olga', 'GET', `/api/ops/instances/${skippedId}`);
    return v.status === 'completed' && v;
  });
  if (!skipped.timeline.some((e: any) => e.type === 'incident.skipped' && e.reason === 'ชำระที่เคาน์เตอร์แล้ว ใบเสร็จ R-77')) throw new Error('skip not in the timeline');
  step('skip with manual values: the request completed, the reason is in its timeline');

  // The Mock answers again: retry the other.
  const current = ((await api('dana', 'GET', '/api/integration/connectors')) as any[]).find((c) => c.key === PAY);
  await api('dana', 'PUT', `/api/integration/connectors/${PAY}`, { ...connector(200), rowVersion: current.rowVersion });
  const left = queue.locator('tbody tr', { hasText: WF });
  await until('one incident left', async () => (await left.count()) === 1);
  await left.first().getByRole('button', { name: 'จัดการ' }).click();
  await panel.getByLabel('เหตุผล').fill('ระบบชำระเงินกลับมาแล้ว');
  await panel.getByRole('button', { name: 'ลองใหม่' }).click();
  await page.getByText(/ลองใหม่แล้ว/).waitFor();
  const retriedId = [i1, i2].find((x) => x !== skippedId)!;
  await until('retried instance completed', async () => (await api('olga', 'GET', `/api/ops/instances/${retriedId}`)).status === 'completed');
  step('retry after the Mock recovered: the request completed');

  // Suspend and resume the third, with a reason each time.
  await page.reload();
  const running = page.getByRole('table', { name: 'งานที่กำลังทำ' });
  await running.locator('tbody tr', { hasText: i3.slice(0, 8) }).getByRole('button', { name: 'ดูเส้นทาง' }).click();
  const path = page.getByRole('region', { name: 'เส้นทางของงาน' });
  await path.getByText('อยู่ที่: ยื่นคำขอ').waitFor();
  if (!(await path.getByRole('button', { name: 'พักงาน' }).isDisabled())) throw new Error('suspend must wait for a reason');
  await path.getByLabel('เหตุผลของการสั่งงาน').fill('รอเอกสารจากผู้ขอ');
  await path.getByRole('button', { name: 'พักงาน' }).click();
  await page.getByText('พักงานแล้ว').waitFor();
  await path.getByText('· พักไว้').waitFor();
  const t3 = ((await api('alice', 'GET', '/api/tasks?view=team')) as any[]).find((x) => x.instanceId === i3);
  await api('alice', 'POST', `/api/tasks/${t3.taskId}/claim`);
  if ((await call('alice', 'POST', `/api/tasks/${t3.taskId}/complete`, { data: {} })).status !== 409) throw new Error('a suspended request must not move');
  await path.getByLabel('เหตุผลของการสั่งงาน').fill('ได้เอกสารแล้ว');
  await path.getByRole('button', { name: 'ทำต่อ' }).click();
  await page.getByText('ให้งานทำต่อแล้ว').waitFor();
  await path.getByText(/instance.suspended · olga · เหตุผล: รอเอกสารจากผู้ขอ/).waitFor();
  await path.getByText(/instance.resumed · olga/).waitFor();
  await page.screenshot({ path: join(out, 'ops-3-timeline.png'), fullPage: true });
  await api('alice', 'POST', `/api/tasks/${t3.taskId}/complete`, { data: {} });
  step('suspend (work cannot move) and resume, each with a reason, shown in the timeline');
  await ctx.close();

  ctx = await signIn('ann');
  if (await page.getByRole('link', { name: 'ติดตามงาน' }).count()) throw new Error('an auditor does not operate work');
  await page.getByRole('link', { name: 'Audit Log' }).click();
  await page.getByLabel('Action').fill('incident.');
  await page.getByRole('button', { name: 'ค้นหา' }).click();
  const log = page.getByRole('table', { name: 'บันทึกการตรวจสอบ' });
  await log.locator('tr', { hasText: 'incident.skip' }).getByText('ชำระที่เคาน์เตอร์แล้ว ใบเสร็จ R-77').waitFor();
  await log.locator('tr', { hasText: 'incident.retry' }).getByText('olga').waitFor();
  await page.getByRole('button', { name: 'ตรวจห่วงโซ่ Hash' }).click();
  await page.getByText(/ห่วงโซ่ Hash ถูกต้อง: ผนึกแล้ว \d+ จาก \d+ แถว/).waitFor();
  await page.screenshot({ path: join(out, 'ops-4-audit.png'), fullPage: true });
  step('ann (auditor): olga\'s actions with their reasons in the Audit Log; the hash chain verifies');
  await ctx.close();
} catch (err) {
  if (page) await page.screenshot({ path: join(out, 'ops-FAILED.png'), fullPage: true }).catch(() => {});
  throw err;
} finally {
  await browser.close();
}
console.log('ops-e2e: passed');
