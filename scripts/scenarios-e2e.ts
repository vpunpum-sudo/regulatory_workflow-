/**
 * Phase 2 gate in a real browser (Dev/Test, synthetic data): Scenario A is drawn on the Builder canvas,
 * Scenario B is imported through the Builder, an approver publishes both, then the teams run them
 * from the inbox. Screens are the ones built in the Screen Designer (screens-gate-e2e.ts) or, run alone, scenarios/files.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/scenarios-e2e.ts [outDir]
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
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
const step = (s: string) => console.log(`✓ ${s}`);

// Users are provisioned on first sign-in.
for (const u of ['alice', 'bob', 'carol', 'dave', 'dana', 'erin']) await api(u, 'GET', '/api/me');

// Screen library. In CI the screens were built in the Screen Designer by scripts/screens-gate-e2e.ts;
// run alone, this script imports the same screens from scenarios/files.
const existing = new Set((await api('dana', 'GET', '/api/artifacts?kind=screen')).filter((r: any) => r.published_version).map((r: any) => r.key));
for (const key of ['scr_a_request', 'scr_a_review', 'scr_a_approve', 'scr_b_info', 'scr_b_survey', 'scr_b_decide']) {
  if (existing.has(key)) continue;
  const file = JSON.parse(readFileSync(`scenarios/files/${key}.json`, 'utf8'));
  const v = await api('dana', 'POST', '/api/artifacts/import', { file, ownerTeam: 'platform' });
  const cr = await api('dana', 'POST', `/api/versions/${v.id}/submit`, { title: `หน้าจอ ${key}` });
  await api('erin', 'POST', `/api/change-requests/${cr.changeRequestId ?? cr.id}/review`, { decision: 'approve' });
}
const fromDesigner = ['scr_a_request', 'scr_a_review', 'scr_a_approve', 'scr_b_info', 'scr_b_survey', 'scr_b_decide'].filter((k) => existing.has(k)).length;
step(`screen library published (6 screens, ${fromDesigner} already published from the Screen Designer, ${6 - fromDesigner} imported)`);

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
const shot = async (page: any, name: string) => page.screenshot({ path: join(out, `${name}.png`) });
let current: any = null; // last page, screenshotted on failure
async function signIn(username: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, locale: 'th-TH' });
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

const item = (page: any, workflow: string, nodeId: string) =>
  page.locator('.list li').filter({ hasText: workflow }).filter({ hasText: nodeId });

/** Inbox: pick the task, claim it, fill the screen, press the action. */
async function doTask(page: any, workflow: string, nodeId: string, fill: Record<string, string>, action: string, attach: Record<string, string[]> = {}, before?: () => Promise<void>) {
  await page.goto(`${WEB}/#/inbox`);
  await item(page, workflow, nodeId).first().click();
  await page.getByRole('button', { name: 'รับงาน' }).click({ timeout: 4000 }).catch(() => undefined); // already held items show no Accept button
  await page.waitForTimeout(300);
  await item(page, workflow, nodeId).first().click();
  for (const [label, paths] of Object.entries(attach)) {
    await page.getByLabel(`แนบไฟล์ ${label}`).setInputFiles(paths.map((x) => resolve(x)));
    for (const x of paths) await page.locator('.wf-files button.wf-link', { hasText: x.split('/').pop()! }).waitFor();
  }
  for (const [name, value] of Object.entries(fill)) {
    const el = page.locator(`[name="${name}"]`);
    if ((await el.evaluate((e: Element) => e.tagName)) === 'SELECT') await el.selectOption(value);
    else await el.fill(value);
  }
  await before?.();
  await page.getByRole('button', { name: action }).click();
  await item(page, workflow, nodeId).first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);
}

try {
  // ------------------------------------------------ Designer draws Scenario A on the canvas
  {
    const { ctx, page } = await signIn('dana');
    await page.goto(`${WEB}/#/builder`);
    // The key box sits under "advanced"; the workflow's is the first one.
    await page.locator('details.advanced summary').first().click();
    await page.getByLabel('key ของ Workflow').fill('scenario_a');
    await page.getByPlaceholder('ชื่อ', { exact: true }).fill('Scenario A: คำขอจัดซื้อ');
    await page.getByRole('button', { name: 'สร้าง', exact: true }).click();
    await page.waitForSelector('.react-flow__node');
    // Drawn by its handles in the free view; the team-lane view is checked once it is drawn.
    await page.getByRole('button', { name: 'อิสระ', exact: true }).click();
    await page.waitForSelector('.react-flow__node[data-id="start"]');

    const node = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
    const add = async (button: string, id: string, props: { label?: string; team?: string; screen?: string } = {}) => {
      await page.getByRole('button', { name: `+ ${button}` }).click();
      const idInput = page.getByLabel('รหัสขั้นตอน (id)');
      await idInput.fill(id);
      await idInput.press('Enter');
      if (props.label) await page.getByLabel('ชื่อขั้นตอน').fill(props.label);
      if (props.team) await page.getByLabel('ทีมที่รับผิดชอบ').selectOption(props.team);
      if (props.screen) await page.getByLabel('หน้าจอของขั้นตอน').selectOption(props.screen);
    };
    const connect = async (from: string, to: string) => {
      const s = await node(from).locator('.react-flow__handle[data-handleid="r"]').boundingBox();
      const t = await node(to).locator('.react-flow__handle[data-handleid="l"]').boundingBox();
      await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2);
      await page.mouse.down();
      await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 10 });
      await page.mouse.up();
    };
    const selectEdge = async (id: string) => page.locator(`[data-testid="rf__edge-${id}"] path`).last().dispatchEvent('click');

    // remove the starter edge start → end
    await selectEdge('e_1');
    await page.keyboard.press('Delete');

    await add('งานของคน', 'a_request', { label: 'ยื่นคำขอ', team: 'team_a', screen: 'scr_a_request' });
    await add('งานของคน', 'b_review', { label: 'ตรวจสอบ', team: 'team_b', screen: 'scr_a_review' });
    await add('งานของคน', 'c_approve', { label: 'อนุมัติ', team: 'team_c', screen: 'scr_a_approve' });
    await add('ทางเลือก/รวมทาง', 'decide');
    await page.locator('.react-flow__controls-fitview').click();
    await page.waitForTimeout(300);
    await connect('start', 'a_request');
    await connect('a_request', 'b_review');
    await connect('b_review', 'c_approve');
    await connect('c_approve', 'decide');
    await connect('decide', 'end');
    await connect('decide', 'a_request');

    await selectEdge('e_5'); // decide → end
    await page.getByLabel('เป็นทางค่าเริ่มต้นของทางเลือก').check();
    // Fields to branch on come from the saved draft's screens.
    await page.getByRole('button', { name: /^บันทึก/ }).click();
    await page.locator('.bar', { hasText: 'บันทึกแล้ว' }).waitFor();
    await selectEdge('e_6'); // decide → a_request: "ผลการพิจารณา = ส่งกลับ" picked from the approval screen
    await page.getByRole('button', { name: '+ เพิ่มเงื่อนไข' }).click();
    await page.getByLabel('ข้อมูลที่ใช้ตัดสิน 1').selectOption('c_approve.decision');
    await page.getByLabel('ค่าที่เทียบ 1').selectOption('"rework"');
    await page.locator('.inspector', { hasText: 'สรุป: ถ้า ผลการพิจารณา = ส่งกลับ' }).waitFor();
    await page.getByLabel('เป็นทางส่งกลับแก้ไข (Return)').check();

    await page.getByRole('button', { name: /^บันทึก/ }).click();
    await page.getByRole('button', { name: 'ตรวจความถูกต้อง' }).click();
    await page.getByText('ไม่พบปัญหา').waitFor();
    await shot(page, 'scenario-a-builder');
    // The same workflow as team lanes: one lane per team, a diamond for the decision, Yes/No on its ways out.
    await page.getByRole('button', { name: 'ช่องทีม', exact: true }).click();
    await page.locator('.sl-lane-head').nth(2).waitFor();
    const lanes = await page.locator('.sl-lane-head').count();
    if (lanes !== 3) throw new Error(`expected 3 team lanes, saw ${lanes}`);
    await page.locator('.react-flow__node[data-id="decide"] .sl-diamond').waitFor();
    await page.locator('.react-flow__edge.sl-yes').waitFor();
    await page.locator('.react-flow__edge.sl-no').waitFor();
    await shot(page, 'scenario-a-swimlane');
    await page.getByRole('button', { name: 'อิสระ', exact: true }).click();
    page.once('dialog', (d: any) => d.accept('Scenario A รุ่นแรก'));
    await page.getByRole('button', { name: 'ส่งขออนุมัติ' }).click();
    await page.getByText('in_review').waitFor();
    step('dana drew Scenario A on the canvas and sent it for approval');

    // Scenario B through the Builder's import
    await page.goto(`${WEB}/#/builder`);
    await page.locator('label.file input[type=file]').setInputFiles(resolve('scenarios/files/scenario_b.json'));
    await page.waitForSelector('.react-flow__node');
    await page.getByRole('button', { name: 'ตรวจความถูกต้อง' }).click();
    await page.getByText('ไม่พบปัญหา').waitFor();
    await shot(page, 'scenario-b-builder');
    page.once('dialog', (d: any) => d.accept('Scenario B รุ่นแรก'));
    await page.getByRole('button', { name: 'ส่งขออนุมัติ' }).click();
    await page.getByText('in_review').waitFor();
    step('dana imported Scenario B in the Builder and sent it for approval');
    await ctx.close();
  }
  // ------------------------------------------------ Approver publishes both
  {
    const { ctx, page } = await signIn('erin');
    await page.goto(`${WEB}/#/reviews`);
    for (const title of ['Scenario A รุ่นแรก', 'Scenario B รุ่นแรก']) {
      const card = page.locator('article.card', { hasText: title });
      await card.waitFor();
      page.once('dialog', (d: any) => d.accept('ok'));
      await card.getByRole('button', { name: 'อนุมัติและเผยแพร่' }).click();
      await card.waitFor({ state: 'detached', timeout: 10_000 }).catch(() => undefined);
    }
    step('erin approved and published Scenario A and B');
    await ctx.close();
  }
  // ------------------------------------------------ Scenario A: A → B → C
  {
    const alice = await signIn('alice');
    // The inbox lists workflows to start behind its 'New work item' button.
    { const nw = alice.page.getByRole('button', { name: '+ สร้างงานใหม่' }); if ((await nw.getAttribute('aria-expanded')) !== 'true') await nw.click(); }
    await alice.page.getByRole('button', { name: '+ Scenario A: คำขอจัดซื้อ' }).click();
    await doTask(alice.page, 'scenario_a', 'a_request', { 'a_request.subject': 'ขอซื้อเครื่องมือวัด', 'a_request.detail': 'ข้อมูลสังเคราะห์', 'a_request.amount_thb': '45000', 'a_request.needed_by': '2026-12-31' }, 'ส่งให้ทีม B',
      { 'ใบเสนอราคา (PDF/รูปภาพ)': ['scenarios/files/samples/quote.pdf', 'scenarios/files/samples/site-photo.png'] }, async () => {
        const p = alice.page;
        // Client-side check first: the empty table and radio are flagged before anything is sent.
        await p.getByRole('button', { name: 'ส่งให้ทีม B' }).click();
        await p.locator('.wf-cell.wf-invalid[data-path="a_request.priority"]').waitFor();
        await p.getByText('31 ธันวาคม 2569').waitFor();
        await p.getByLabel('ด่วน', { exact: true }).check();
        for (const [i, [name, qty, price]] of [['เครื่องวัดระยะ', '1', '42000'], ['ขาตั้ง', '2', '1500']].entries()) {
          await p.getByRole('button', { name: '+ เพิ่มแถว' }).click();
          await p.getByLabel(`รายการ แถว ${i + 1}`).fill(name!);
          await p.getByLabel(`จำนวน แถว ${i + 1}`).fill(qty!);
          await p.getByLabel(`ราคาต่อหน่วย (บาท) แถว ${i + 1}`).fill(price!);
        }
        await p.locator('output.wf-computed', { hasText: '45,000 บาท' }).waitFor();
        await shot(p, 'scenario-a-request-components');
      });
    step('alice started Scenario A from the inbox, attached a PDF and a photo, and submitted the request');
    const bob = await signIn('bob');
    await doTask(bob.page, 'scenario_a', 'b_review', { 'b_review.recommendation': 'approve', 'b_review.note': 'ครบถ้วน' }, 'ส่งให้ทีม C');
    step('bob reviewed');
    const carol = await signIn('carol');
    await item(carol.page, 'scenario_a', 'c_approve').first().click();
    await carol.page.getByText('ขอซื้อเครื่องมือวัด').first().waitFor();
    await carol.page.getByText('31 ธันวาคม 2569').first().waitFor();
    await carol.page.locator('output.wf-computed', { hasText: '45,000 บาท' }).waitFor();
    await shot(carol.page, 'scenario-a-approve');
    // Team C opens the attachments in the viewer (bytes come through the API with the user's token).
    await carol.page.locator('.wf-files button.wf-link', { hasText: 'site-photo.png' }).click();
    // The viewer draws each page (image or PDF) on a canvas under the annotation layer.
    const drawn = () => carol.page.waitForFunction(() => (document.querySelector('.wf-viewer .ann-page canvas') as HTMLCanvasElement | null)?.width! > 0);
    await drawn();
    await shot(carol.page, 'scenario-a-attachment-image');
    await carol.page.getByRole('button', { name: 'ปิด' }).click();
    await carol.page.locator('.wf-files button.wf-link', { hasText: 'quote.pdf' }).click();
    await drawn();
    await carol.page.locator('.wf-viewer .ann-page[data-page="1"]').waitFor();
    await carol.page.getByRole('button', { name: 'ปิด' }).click();
    step('carol viewed the photo and the PDF attached by team A');
    await doTask(carol.page, 'scenario_a', 'c_approve', { 'c_approve.decision': 'approved' }, 'บันทึกผลการพิจารณา');
    step('carol saw A and B data and approved: Scenario A complete');
    for (const s of [alice, bob, carol]) await s.ctx.close();
  }
  // ------------------------------------------------ Scenario B: A ∥ D → C
  {
    const alice = await signIn('alice');
    // The inbox lists workflows to start behind its 'New work item' button.
    { const nw = alice.page.getByRole('button', { name: '+ สร้างงานใหม่' }); if ((await nw.getAttribute('aria-expanded')) !== 'true') await nw.click(); }
    await alice.page.getByRole('button', { name: '+ Scenario B: ขอใช้บริการ (คู่ขนาน)' }).click();
    const dave = await signIn('dave');
    await doTask(dave.page, 'scenario_b', 'd_survey', { 'd_survey.distance_m': '350', 'd_survey.obstacles': 'ต้องข้ามถนน' }, 'ส่งผลสำรวจ', {}, async () => {
      // Draw a cable route (line) and the site area (polygon) by clicking on the map.
      const p = dave.page;
      const map = p.locator('.wf-map[data-ready="true"]');
      await map.waitFor({ timeout: 30_000 });
      await map.scrollIntoViewIfNeeded();
      const clickAt = async (x: number, y: number) => { await map.click({ position: { x, y } }); await p.waitForTimeout(120); };
      await p.getByRole('button', { name: 'วาดเส้น' }).click();
      for (const [x, y] of [[80, 220], [240, 140], [420, 120]] as const) await clickAt(x, y);
      await p.getByRole('button', { name: 'จบเส้น' }).click();
      await p.getByRole('button', { name: 'วาดรูปปิด' }).click();
      for (const [x, y] of [[480, 60], [620, 60], [620, 200], [480, 200]] as const) await clickAt(x, y);
      await p.getByRole('button', { name: 'จบรูปปิด' }).click();
      await p.locator('.wf-features li[data-kind="line"] .wf-measure').waitFor();
      await p.locator('.wf-features li[data-kind="polygon"] .wf-measure').waitFor();
      await shot(p, 'scenario-b-survey-map');
    });
    step('dave (team D) drew the route and site area on the map and submitted the survey in parallel');
    const early = await api('carol', 'GET', '/api/tasks?view=team');
    if (early.some((t: any) => t.nodeId === 'c_decide')) throw new Error('team C task started before both branches finished');
    step('team C has nothing yet: the join waits for team A');
    await doTask(alice.page, 'scenario_b', 'a_info', { 'a_info.customer': 'บริษัท ตัวอย่าง จำกัด', 'a_info.service': 'fiber' }, 'ส่งข้อมูลลูกค้า');
    step('alice (team A) submitted the customer details');
    const carol = await signIn('carol');
    await item(carol.page, 'scenario_b', 'c_decide').first().click();
    await carol.page.getByText('ต้องข้ามถนน').first().waitFor();
    await carol.page.locator('.wf-features li[data-kind="line"] .wf-measure', { hasText: 'ยาว' }).waitFor();
    await carol.page.locator('.wf-total', { hasText: 'พื้นที่' }).waitFor();
    await carol.page.getByText('บริษัท ตัวอย่าง จำกัด').first().waitFor();
    await shot(carol.page, 'scenario-b-decide');
    await doTask(carol.page, 'scenario_b', 'c_decide', { 'c_decide.decision': 'approved' }, 'บันทึกผล');
    step('carol saw both data sets and decided: Scenario B complete');
    for (const s of [alice, dave, carol]) await s.ctx.close();
  }
  const left = [...(await api('carol', 'GET', '/api/tasks?view=team')), ...(await api('alice', 'GET', '/api/tasks?view=team'))]
    .filter((t: any) => t.workflowKey === 'scenario_a' || t.workflowKey === 'scenario_b');
  if (left.length) throw new Error(`open scenario tasks left: ${left.map((t: any) => t.nodeId).join(', ')}`);
  step('no scenario task left open');
} catch (err) {
  if (current) await current.screenshot({ path: join(out, 'failure.png') }).catch(() => undefined);
  throw err;
} finally {
  await browser.close();
}
