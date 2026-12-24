/**
 * Phase 3 gate in a real browser (Dev/Test, synthetic data): every screen of Scenario A, B and C is
 * built by hand in the Screen Designer (palette, properties, per-team access, data from earlier
 * steps, layout), saved, validated, compared with its definition in scenarios/definitions.ts and
 * sent for approval; an approver publishes it. Scenario C then runs from the inbox on those screens.
 * Scenario A and B run in scripts/scenarios-e2e.ts, which uses the published screens built here.
 * Needs the same services as scripts/ui-smoke.ts.   npx tsx scripts/screens-gate-e2e.ts [outDir]
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { scenarioAScreens, scenarioBScreens, scenarioCGraph, scenarioCScreens } from '../scenarios/definitions.js';
import { ComponentRegistry } from '../src/ui/registry.js';
import { schemaAt } from '../src/ui/screen.js';
import type { FieldDef, ScreenDefinition } from '../src/ui/types.js';

type ScreenBody = Omit<ScreenDefinition, 'key' | 'version'>;
const WEB = process.env.WEB_URL ?? 'http://localhost:5173';
const KC = process.env.KEYCLOAK_URL ?? 'http://localhost:8080';
const out = process.argv[2] ?? 'docs/phase3/img';
mkdirSync(out, { recursive: true });
const step = (s: string) => console.log(`✓ ${s}`);
const registry = new ComponentRegistry();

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

/** In dependency order: a screen that shows data of an earlier step comes after the screen that writes it. */
const screens: Array<[string, string, ScreenBody]> = [
  ['scr_a_request', 'A: ยื่นคำขอ', scenarioAScreens.scr_a_request!],
  ['scr_a_review', 'A: ตรวจสอบ', scenarioAScreens.scr_a_review!],
  ['scr_a_approve', 'A: อนุมัติ', scenarioAScreens.scr_a_approve!],
  ['scr_b_info', 'B: ข้อมูลลูกค้า', scenarioBScreens.scr_b_info!],
  ['scr_b_survey', 'B: สำรวจหน้างาน', scenarioBScreens.scr_b_survey!],
  ['scr_b_decide', 'B: พิจารณา', scenarioBScreens.scr_b_decide!],
  ['scr_c_request', 'C: รับคำขอ', scenarioCScreens.scr_c_request!],
  ['scr_c_design', 'C: ออกแบบแนวสาย', scenarioCScreens.scr_c_design!],
  ['scr_c_approve', 'C: อนุมัติแบบ', scenarioCScreens.scr_c_approve!],
];

/** A field as the designer stores it, without the differences that mean the same thing. */
const norm = (f: FieldDef) => ({
  path: f.path,
  component: f.component,
  label: f.label.en ? { th: f.label.th, en: f.label.en } : { th: f.label.th },
  config: f.config && Object.keys(f.config).length ? f.config : undefined,
  access: f.access,
  required: f.required === true || typeof f.required === 'object' ? f.required : undefined,
  visibleWhen: f.visibleWhen,
  spans: [f.layout.desktop.span, f.layout.tablet?.span ?? f.layout.desktop.span, f.layout.mobile?.span ?? 12],
});
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const browser = await chromium.launch();
let current: any = null;
async function signIn(username: string) {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2, locale: 'th-TH' });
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

/** Sets one configuration value with the inspector control the designer shows for it. */
async function setConfig(inspector: any, key: string, value: unknown, schema: Record<string, any>) {
  if (key === 'options') {
    const opts = value as Array<{ value: string; label: string }>;
    for (const [i, o] of opts.entries()) {
      if (i > 0) await inspector.getByRole('button', { name: '+ เพิ่มตัวเลือก' }).click();
      await inspector.getByLabel(`ค่าตัวเลือก ${i + 1}`).fill(o.value);
      await inspector.getByLabel(`ข้อความตัวเลือก ${i + 1}`).fill(o.label);
    }
    return;
  }
  // The control inside the inspector field whose caption is exactly `key`.
  const control = inspector.locator('label.field').filter({ has: inspector.page().locator(`span:text-is("${key}")`) }).locator('input, select').first();
  if (schema.type === 'boolean') return control.setChecked(value === true);
  if (schema.enum) return control.selectOption(String(value));
  if (schema.type === 'number' || schema.type === 'integer') return control.fill(String(value));
  if (schema.type === 'object' || (schema.type === 'array' && schema.items?.type === 'object')) {
    const box = inspector.getByLabel(new RegExp(`^${esc(key)} \\(`));
    await box.fill(JSON.stringify(value));
    return box.blur();
  }
  if (schema.type === 'array' && schema.items?.enum) {
    const group = inspector.locator('label.field', { has: inspector.page().locator(`span:text-is("${key}")`) });
    for (const x of value as string[]) await group.locator('label', { hasText: new RegExp(`^\\s*${esc(x)}$`) }).locator('input').check();
    return;
  }
  if (schema.type === 'array') return inspector.getByLabel(`${key} (คั่นด้วย ,)`).fill((value as string[]).join(', '));
  return control.fill(String(value));
}

/** Builds one screen in the Screen Designer from scratch and returns the saved version id. */
async function build(page: any, key: string, name: string, def: ScreenBody): Promise<string> {
  await page.goto(`${WEB}/#/builder`);
  // The key box sits under "advanced" (the second one on the page: workflow first, then screen).
  await page.locator('details.advanced summary').nth(1).click();
  await page.getByLabel('key ของหน้าจอ').fill(key);
  await page.getByPlaceholder('ชื่อหน้าจอ').fill(name);
  await page.getByPlaceholder('รหัสขั้นตอน (node id)').fill(def.nodeId);
  await page.getByLabel('ทีมที่ทำขั้นตอนนี้').selectOption(def.actions[0]!.roles[0]!);
  await page.getByRole('button', { name: 'สร้างหน้าจอ' }).click();
  await page.waitForSelector('.designer .palette');
  const versionId = decodeURIComponent(page.url().split('/').pop()!);
  const palette = page.locator('.palette');
  const inspector = page.locator('.inspector');

  await inspector.getByLabel('ข้อความบนปุ่ม').fill(def.actions[0]!.label.th);
  for (const f of def.fields) {
    const own = f.path.startsWith(`${def.nodeId}.`);
    if (own) {
      const m = registry.get(f.component)!;
      await palette.getByRole('button', { name: new RegExp(`^\\+ ${esc(m.name.th)}( \\(ไม่รองรับมือถือ\\))?$`) }).click();
      const nameBox = inspector.getByLabel(/ชื่อช่อง/);
      await nameBox.fill(f.path.slice(def.nodeId.length + 1));
      await nameBox.press('Enter');
      await inspector.getByText(`ชื่อช่อง (${def.nodeId}.…)`).waitFor();
      const props = (m.configSchema as { properties?: Record<string, any> }).properties ?? {};
      for (const [k, v] of Object.entries(f.config ?? {})) await setConfig(inspector, k, v, props[k] ?? {});
      if (f.required === true) await inspector.getByLabel('ต้องกรอก', { exact: true }).check();
    } else {
      await palette.locator('button', { hasText: `(${f.path})` }).first().click();
    }
    await inspector.getByLabel('ป้ายชื่อ (ไทย)').fill(f.label.th);
    await inspector.getByLabel('ป้ายชื่อ (อังกฤษ)').fill(f.label.en ?? '');
    if (f.visibleWhen !== undefined) {
      // The designer shows a condition form; the JSON Logic box is behind "advanced".
      await inspector.getByRole('button', { name: 'แก้เป็น JSON Logic (ขั้นสูง)' }).click();
      const cond = inspector.getByLabel(/^เงื่อนไข \(JSON Logic\)/);
      await cond.fill(JSON.stringify(f.visibleWhen));
      await cond.blur();
    }
    for (const select of await inspector.locator('select[aria-label^="สิทธิ์ "]').all()) {
      const role = (await select.getAttribute('aria-label'))!.slice('สิทธิ์ '.length);
      await select.selectOption(f.access[role] ?? 'hidden');
    }
    const [d, t, mo] = norm(f).spans;
    await inspector.getByLabel('คอมพิวเตอร์', { exact: true }).fill(String(d));
    await inspector.getByLabel('แท็บเล็ต', { exact: true }).fill(String(t));
    await inspector.getByLabel('มือถือ', { exact: true }).fill(String(mo));
    await inspector.getByRole('button', { name: 'ปิด' }).click();
  }
  await page.locator('.toolbar').getByRole('button', { name: /^บันทึก/ }).click();
  await page.locator('.bar', { hasText: 'บันทึกแล้ว' }).waitFor();
  await page.getByRole('button', { name: 'ตรวจความถูกต้อง' }).click();
  await page.locator('.inspector', { hasText: 'ไม่พบปัญหา' }).waitFor();

  // The saved screen is the one in the definition: same fields, access, layout and data schema.
  const saved = (await api('dana', 'GET', `/api/versions/${versionId}`)).body as ScreenBody;
  assert.deepEqual(saved.fields.map(norm), def.fields.map(norm), `${key}: fields`);
  for (const f of def.fields) assert.deepEqual(schemaAt(saved.dataSchema, f.path), schemaAt(def.dataSchema, f.path), `${key}: schema of ${f.path}`);
  assert.deepEqual(saved.actions, def.actions, `${key}: actions`);
  return versionId;
}

try {
  for (const u of ['alice', 'bob', 'carol', 'dana', 'erin']) await api(u, 'GET', '/api/me');
  const published = new Set((await api('dana', 'GET', '/api/artifacts?kind=screen')).filter((r: any) => r.published_version).map((r: any) => r.key));
  {
    const { ctx, page } = await signIn('dana');
    for (const [key, name, def] of screens) {
      if (published.has(key)) { step(`${key} already published`); continue; }
      const id = await build(page, key, name, def);
      if (key === 'scr_b_survey' || key === 'scr_c_design') {
        await page.getByLabel('มุมมองของ').selectOption(def.actions[0]!.roles[0]!);
        await page.screenshot({ path: join(out, `gate-${key}.png`) });
      }
      page.once('dialog', (d: any) => d.accept(d.defaultValue()));
      await page.getByRole('button', { name: 'ส่งขออนุมัติ' }).click();
      await page.locator('.bar', { hasText: 'ส่งขออนุมัติแล้ว' }).waitFor();
      const crs = await api('erin', 'GET', '/api/change-requests');
      const cr = crs.find((c: any) => c.version_id === id);
      assert.ok(cr, `${key}: change request for ${id} in ${JSON.stringify(crs)}`);
      await api('erin', 'POST', `/api/change-requests/${cr.id}/review`, { decision: 'approve' });
      step(`${key}: built in the Screen Designer (${def.fields.length} fields), matches its definition, published`);
    }
    await ctx.close();
  }

  // ------------------------------------------------ Scenario C on the designed screens
  const workflows = await api('dana', 'GET', '/api/artifacts?kind=workflow');
  if (!workflows.some((r: any) => r.key === 'scenario_c' && r.published_version)) {
    const v = await api('dana', 'POST', '/api/artifacts', {
      kind: 'workflow', key: 'scenario_c', name: 'Scenario C: งานติดตั้งสาย', ownerTeam: 'platform',
      body: { graph: scenarioCGraph, screens: { a_request: 'scr_c_request', b_design: 'scr_c_design', c_approve: 'scr_c_approve' } },
    });
    const cr = await api('dana', 'POST', `/api/versions/${v.id}/submit`, { title: 'Scenario C v1' });
    await api('erin', 'POST', `/api/change-requests/${cr.changeRequestId}/review`, { decision: 'approve' });
  }
  step('Scenario C workflow published with the designed screens');

  const item = (page: any, nodeId: string) => page.locator('.list li').filter({ hasText: 'scenario_c' }).filter({ hasText: nodeId });
  const open = async (page: any, nodeId: string) => {
    await page.goto(`${WEB}/#/inbox`);
    await item(page, nodeId).first().click();
    await page.getByRole('button', { name: 'รับงาน' }).click({ timeout: 4000 }).catch(() => undefined); // already held items show no Accept button
    await page.waitForTimeout(300);
    await item(page, nodeId).first().click();
  };
  const submit = async (page: any, nodeId: string, action: string) => {
    await page.getByRole('button', { name: action }).click();
    await item(page, nodeId).first().waitFor({ state: 'detached', timeout: 10_000 });
  };

  const alice = await signIn('alice');
  // The inbox lists workflows to start behind its 'New work item' button.
  { const nw = alice.page.getByRole('button', { name: '+ สร้างงานใหม่' }); if ((await nw.getAttribute('aria-expanded')) !== 'true') await nw.click(); }
  await alice.page.getByRole('button', { name: '+ Scenario C: งานติดตั้งสาย' }).click();
  await open(alice.page, 'a_request');
  await alice.page.fill('[name="a_request.customer.name"]', 'ก');
  await alice.page.fill('[name="a_request.customer.phone"]', '12345');
  await alice.page.getByRole('button', { name: 'ส่งงาน' }).click();
  await alice.page.locator('.wf-cell.wf-invalid[data-path="a_request.customer.phone"]', { hasText: 'รูปแบบไม่ถูกต้อง' }).waitFor();
  await alice.page.locator('.wf-cell.wf-invalid[data-path="a_request.customer.name"]', { hasText: 'อย่างน้อย 2 ตัวอักษร' }).waitFor();
  step('rules set in the designer (minimum length, pattern) are checked on the form');
  await alice.page.fill('[name="a_request.customer.name"]', 'บริษัท ตัวอย่าง จำกัด');
  await alice.page.fill('[name="a_request.customer.phone"]', '021234567');
  const coords = alice.page.getByLabel('พิกัด พิกัดติดตั้ง (ละติจูด, ลองจิจูด)');
  await coords.fill('13.7563, 100.5018');
  await coords.blur();
  await submit(alice.page, 'a_request', 'ส่งงาน');
  step('alice (team A) started Scenario C and sent the request with the site location');

  const bob = await signIn('bob');
  await open(bob.page, 'b_design');
  await bob.page.getByText('13.756300, 100.501800').waitFor();
  await bob.page.fill('[name="b_design.route_length_m"]', '420');
  await bob.page.selectOption('[name="b_design.cable_type"]', 'FO-24');
  const permitNo = bob.page.locator('.wf-cell[data-path="b_design.permit_no"]');
  assert.equal(await permitNo.isVisible(), false, 'the permit number is hidden while no permit is needed');
  await bob.page.getByLabel('ต้องขออนุญาต').check();
  await permitNo.waitFor({ state: 'visible' });
  await bob.page.fill('[name="b_design.permit_no"]', 'P-DRAFT');
  await bob.page.getByLabel('ต้องขออนุญาต').uncheck();
  await permitNo.waitFor({ state: 'hidden' });
  step('the permit number appears as soon as a permit is ticked, and hides again (its value is not sent)');
  await submit(bob.page, 'b_design', 'ส่งให้ทีม C');
  step('bob (team B) saw the location from team A and designed the route');

  const carol = await signIn('carol');
  await open(carol.page, 'c_approve');
  await carol.page.getByText('บริษัท ตัวอย่าง จำกัด').first().waitFor();
  await carol.page.getByText('420 m').first().waitFor();
  assert.equal(await carol.page.getByText('021234567').count(), 0, 'team C does not see the phone number');
  await carol.page.screenshot({ path: join(out, 'gate-scenario-c-approve.png') });
  await carol.page.selectOption('[name="c_approve.decision"]', 'approved');
  await submit(carol.page, 'c_approve', 'บันทึกผลการพิจารณา');
  step('carol (team C) saw A and B data without the phone number and approved: Scenario C complete');
  for (const s of [alice, bob, carol]) await s.ctx.close();

  const left = (await api('carol', 'GET', '/api/tasks?view=team')).filter((t: any) => t.workflowKey === 'scenario_c');
  assert.equal(left.length, 0, 'no Scenario C task left open');
} catch (err) {
  if (current) await current.screenshot({ path: join(out, 'gate-failure.png') }).catch(() => undefined);
  throw err;
} finally {
  await browser.close();
}
