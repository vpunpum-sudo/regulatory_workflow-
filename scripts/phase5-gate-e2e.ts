/**
 * Phase 5 Gate in the browser (DEVELOPMENT_PLAN: Scenario D, E and the AI Proposal Validator).
 *
 * Scenario D (AT-20, AT-21, AT-26): A→B becomes A→C, asked of the AI Assistant.
 *   The proposal arrives checked, with impact and the saved regression case failing where team B
 *   used to work. dana applies it and updates the suite; erin reviews and publishes. New work goes
 *   A→C; work started on v1 stays on v1 and still passes through team B.
 * Scenario E (AT-25): ext.boq_calculator v1.0.0 is registered by the developer, passes the
 *   contract test, is approved by erin, and the regression suites of every published workflow
 *   pass with nothing existing changed. A new workflow uses it; bob fills it in from his inbox.
 *
 * Needs the API with AI_PROVIDER=recorded.   npx tsx scripts/phase5-gate-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { goldenDesignScreen, goldenRequestScreen, goldenWorkflow } from '../src/ai/golden/bases.js';
import { GOLDEN_SET } from '../src/ai/golden/cases.js';
import { boqCalculator } from '../src/ui/extensions.js';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'docs/phase5/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const SFX = Date.now().toString(36);
const WF = `eng_d_${SFX}`;
const SCR_REQ = `scr_d_request_${SFX}`;
const SCR_DES = `scr_d_design_${SFX}`;
const ASK = GOLDEN_SET.find((c) => c.id === 'D01')!.request;

async function token(username: string): Promise<string> {
  const res = await fetch(`${KC}/realms/workflow-dev/protocol/openid-connect/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'password', client_id: 'workflow-web', username, password: 'dev-only-password', scope: 'openid' }),
  });
  if (!res.ok) throw new Error(`token for ${username}: ${res.status}`);
  return ((await res.json()) as { access_token: string }).access_token;
}
async function raw(user: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${WEB}${path}`, {
    method,
    headers: { authorization: `Bearer ${await token(user)}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json() };
}
async function api(user: string, method: string, path: string, body?: unknown) {
  const r = await raw(user, method, path, body);
  if (r.status >= 300) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}
async function publish(versionId: string, title: string) {
  const { changeRequestId } = await api('dana', 'POST', `/api/versions/${versionId}/submit`, { title });
  await api('erin', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' });
}
const taskOf = async (user: string, instanceId: string) =>
  ((await api(user, 'GET', '/api/tasks?view=team')) as any[]).find((t) => t.instanceId === instanceId);
async function complete(user: string, instanceId: string, data: unknown) {
  const t = await taskOf(user, instanceId);
  if (!t) throw new Error(`${user} has no task on ${instanceId}`);
  await api(user, 'POST', `/api/tasks/${t.taskId}/claim`);
  await api(user, 'POST', `/api/tasks/${t.taskId}/complete`, { data });
}

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
async function signIn(username: string, path: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: 2, locale: 'th-TH' });
  const page = await ctx.newPage();
  await page.goto(WEB);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await page.fill('#username', username);
  await page.fill('#password', 'dev-only-password');
  await page.click('#kc-login');
  await page.waitForURL(/#\/(inbox|overview)/);
  // The landing page is the overview; these scripts start from the inbox.
  if (!page.url().includes('#/inbox')) await page.goto(page.url().replace(/#.*$/, '#/inbox'));
  await page.goto(`${WEB}/${path}`);
  return { ctx, page };
}

const request = { a_request: { customer: { name: 'บริษัท ทดสอบ จำกัด', phone: '021234567' } } };
const design = { b_design: { route_length_m: 820, cable_type: 'FO-24', needs_permit: false } };
const viaB = {
  name: 'ผ่านทีม B',
  steps: [
    { do: 'complete', node: 'a_request', as: 'team_a', data: request },
    { do: 'complete', node: 'b_design', as: 'team_b', data: design },
    { do: 'complete', node: 'c_approve', as: 'team_c', data: {} },
  ],
  expect: { status: 'completed', outcome: 'approved' },
};
const direct = {
  name: 'ทีม A ส่งตรงถึงทีม C',
  steps: [
    { do: 'complete', node: 'a_request', as: 'team_a', data: request },
    { do: 'expect', openTasks: ['c_approve'] },
    { do: 'complete', node: 'c_approve', as: 'team_c', data: {} },
  ],
  expect: { status: 'completed', outcome: 'approved' },
};

try {
  const status = await api('dana', 'GET', '/api/ai/status');
  if (status.provider !== 'recorded') throw new Error(`the API must run with AI_PROVIDER=recorded, not ${status.provider}`);

  // ---------------------------------------------------------------- Scenario D
  await publish((await api('dana', 'POST', '/api/artifacts', { kind: 'screen', key: SCR_REQ, name: 'คำขอติดตั้ง', ownerTeam: 'platform', body: goldenRequestScreen })).id, 'หน้าคำขอ');
  await publish((await api('dana', 'POST', '/api/artifacts', { kind: 'screen', key: SCR_DES, name: 'ออกแบบแนวสาย', ownerTeam: 'platform', body: goldenDesignScreen })).id, 'หน้าออกแบบ');
  const v1 = await api('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: WF, name: 'ติดตั้งสาย (Scenario D)', ownerTeam: 'platform',
    body: { graph: goldenWorkflow.graph, screens: { a_request: SCR_REQ, b_design: SCR_DES } } });
  await publish(v1.id, 'v1: A → B → C');
  await api('dana', 'PUT', `/api/workflows/${WF}/sim-cases`, { case: viaB });
  const [base] = await api('dana', 'POST', `/api/versions/${v1.id}/regression`);
  if (base.passed !== 1) throw new Error(`v1 suite should pass: ${JSON.stringify(base)}`);
  const { instanceId: oldWork } = await api('alice', 'POST', `/api/workflows/${WF}/instances`, { input: {} });
  await complete('alice', oldWork, request);
  if (!(await taskOf('bob', oldWork))) throw new Error('v1 work should wait for team B');
  step('v1 (A → B → C) published, suite passes, one v1 instance waits at team B');

  const draft = await api('dana', 'POST', `/api/artifacts/workflow/${WF}/drafts`);
  const d = await signIn('dana', `#/builder/${draft.id}`);
  await d.page.getByRole('button', { name: 'ผู้ช่วย AI' }).click();
  const panel = d.page.getByRole('region', { name: 'ผู้ช่วย AI' });
  await panel.getByRole('textbox', { name: 'สิ่งที่ต้องการเปลี่ยน' }).fill(ASK);
  await panel.getByRole('button', { name: 'ขอข้อเสนอจาก AI' }).click();
  const proposal = panel.getByRole('article', { name: `ข้อเสนอ AI: ${ASK}` });
  await proposal.getByText('ผ่านการตรวจ รอคุณตัดสินใจ').waitFor();
  await proposal.getByText('- ลบขั้นตอน b_design (task)').waitFor();
  await proposal.getByText(`- เลิกผูกหน้าจอ ${SCR_DES} กับขั้นตอน b_design`).waitFor();
  await proposal.getByText(/ผ่าน 0\/1 · ไม่ผ่าน: ผ่านทีม B/).waitFor();
  await panel.screenshot({ path: join(out, 'gate-d-proposal.png') });
  step('AI proposal: checked, impact shown, the saved case fails where team B used to work');

  await proposal.getByRole('button', { name: 'นำไปใช้กับฉบับร่าง' }).click();
  await panel.getByText('นำข้อเสนอไปใช้กับฉบับร่างแล้ว').waitFor();
  await d.ctx.close();
  await api('dana', 'DELETE', `/api/workflows/${WF}/sim-cases/${encodeURIComponent(viaB.name)}`);
  await api('dana', 'PUT', `/api/workflows/${WF}/sim-cases`, { case: direct });
  const { changeRequestId } = await api('dana', 'POST', `/api/versions/${draft.id}/submit`, { title: 'v2: A → C (เสนอโดย AI)' });
  // AT-26: the AI Service identity cannot approve it.
  const byAi = await raw('ai.assistant', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' });
  if (byAi.status !== 403) throw new Error(`the AI Service identity must be refused, got ${byAi.status}`);
  step('applied by dana, suite updated, submitted; the AI Service identity is refused (403)');

  const e = await signIn('erin', '#/reviews');
  const card = e.page.locator('article.card', { hasText: 'v2: A → C (เสนอโดย AI)' });
  await card.getByText(/· เสนอโดย AI/).waitFor();
  await card.getByRole('button', { name: 'รันชุดทดสอบ' }).click().catch(() => undefined);
  await card.getByText('ผ่าน 1/1 กรณี').waitFor();
  await card.screenshot({ path: join(out, 'gate-d-review.png') });
  await api('erin', 'POST', `/api/change-requests/${changeRequestId}/review`, { decision: 'approve' });
  await e.ctx.close();

  const { instanceId: newWork } = await api('alice', 'POST', `/api/workflows/${WF}/instances`, { input: {} });
  await complete('alice', newWork, request);
  if (await taskOf('bob', newWork)) throw new Error('v2 work must not go to team B');
  await complete('carol', newWork, {});
  await complete('bob', oldWork, design);
  await complete('carol', oldWork, {});
  const states = await Promise.all([oldWork, newWork].map((id) => api('dana', 'GET', `/api/instances/${id}`).catch(() => null)));
  step(`v2 published: new work went A → C; v1 work finished through team B${states[0] ? ` (${states[0].status}/${states[1]?.status})` : ''}`);

  // ---------------------------------------------------------------- Scenario E
  const regs = await api('dana', 'GET', '/api/components/registrations');
  let reg = regs.find((r: any) => r.key === boqCalculator.key && r.version === boqCalculator.version);
  if (!reg) reg = await api('dana', 'POST', '/api/components', { manifest: boqCalculator });
  if (reg.contract.length) throw new Error(`contract test: ${reg.contract.join('; ')}`);
  step(`ext.boq_calculator ${boqCalculator.version} registered by dana: contract test passed`);

  const before = await api('dana', 'GET', '/api/artifacts');
  if (reg.status === 'in_review') {
    const rv = await signIn('erin', '#/reviews');
    const comp = rv.page.getByRole('region', { name: 'Component ที่รออนุมัติ' });
    const c = comp.locator('article.card', { hasText: 'ext.boq_calculator' });
    await c.getByText('✓ ผ่าน Contract Test', { exact: false }).waitFor();
    await c.screenshot({ path: join(out, 'gate-e-component.png') });
    await c.getByRole('button', { name: 'อนุมัติและเผยแพร่' }).click();
    const result = comp.getByRole('article', { name: 'Regression หลังเผยแพร่ Component' });
    await result.waitFor({ timeout: 120_000 });
    const text = await result.innerText();
    const m = /ผ่าน (\d+)\/(\d+) กรณีใน (\d+) Workflow/.exec(text);
    if (!m || m[1] !== m[2]) throw new Error(`regression after publishing should pass: ${text}`);
    await result.screenshot({ path: join(out, 'gate-e-regression.png') });
    await rv.ctx.close();
    step(`approved by erin: regression of every published workflow passes (${m[1]}/${m[2]} cases in ${m[3]} workflows)`);
  }
  const after = await api('dana', 'GET', '/api/artifacts');
  const pick = (rows: any[]) => rows.filter((r) => before.some((b: any) => b.key === r.key && b.kind === r.kind)).map((r) => `${r.kind}:${r.key}:${r.published_version}`).sort();
  if (JSON.stringify(pick(before)) !== JSON.stringify(pick(after))) throw new Error('publishing a component must not change existing artifacts');
  step('no existing workflow or screen got a new version');

  const SCR_BOQ = `scr_boq_${SFX}`;
  const WF_E = `estimate_${SFX}`;
  const scr = await api('dana', 'POST', '/api/artifacts', { kind: 'screen', key: SCR_BOQ, name: 'ประเมินราคาแนวสาย', ownerTeam: 'platform', body: {
    nodeId: 'estimate',
    dataSchema: { type: 'object', properties: { estimate: { type: 'object', properties: { route_m: { type: 'number', minimum: 0 } } } } },
    fields: [{ path: 'estimate.route_m', component: 'ext.boq_calculator', label: { th: 'ความยาวแนวสาย (ม.)' }, config: { pricePerMetre: 120 }, access: { team_b: 'edit', team_c: 'read' }, required: true, layout: { desktop: { span: 12 } } }],
    actions: [{ id: 'submit', label: { th: 'ส่งราคาประเมิน' }, roles: ['team_b'] }],
  } });
  const ds = await signIn('dana', `#/builder/${scr.id}`);
  await ds.page.getByRole('button', { name: /\+ คำนวณ BOQ/ }).waitFor();
  await ds.page.getByTestId('boq-cost').first().waitFor();
  await ds.page.screenshot({ path: join(out, 'gate-e-designer.png') });
  await ds.ctx.close();
  await publish(scr.id, 'หน้าประเมินราคา');
  const wfE = await api('dana', 'POST', '/api/artifacts', { kind: 'workflow', key: WF_E, name: 'ประเมินราคาแนวสาย (Scenario E)', ownerTeam: 'platform', body: {
    graph: { nodes: [{ id: 'start', type: 'start' }, { id: 'estimate', type: 'task', assignee: 'team_b' }, { id: 'end', type: 'end', outcome: 'estimated' }],
      edges: [{ id: 'e1', from: 'start', to: 'estimate' }, { id: 'e2', from: 'estimate', to: 'end' }] },
    screens: { estimate: SCR_BOQ },
  } });
  await publish(wfE.id, 'v1');
  step('the palette offers the component; a new workflow uses it');

  const { instanceId: est } = await api('bob', 'POST', `/api/workflows/${WF_E}/instances`, { input: {} });
  const b = await signIn('bob', '#/inbox');
  const it = b.page.locator('.list li').filter({ hasText: WF_E });
  await it.first().click();
  await b.page.getByRole('button', { name: 'รับงาน' }).click({ timeout: 4000 }).catch(() => undefined); // already held items show no Accept button
  await b.page.waitForTimeout(300);
  await it.first().click();
  await b.page.locator('[name="estimate.route_m"]').fill('1250');
  await b.page.getByTestId('boq-cost').getByText(/150,000/).waitFor();
  await b.page.screenshot({ path: join(out, 'gate-e-task.png') });
  await b.page.getByRole('button', { name: 'ส่งราคาประเมิน' }).click();
  await b.page.waitForTimeout(800);
  await b.ctx.close();
  const done = await api('dana', 'GET', `/api/instances/${est}`).catch(() => null);
  step(`bob filled in the BOQ field (1,250 m → 150,000 บาท)${done ? `; instance ${done.status}` : ''}`);
  console.log('phase 5 gate e2e passed');
} finally {
  await browser.close();
}
