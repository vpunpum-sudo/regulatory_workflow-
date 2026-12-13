/**
 * Dev/Test seed: org units and teams that match the Keycloak realm (dev/keycloak), and the
 * Scenario C workflow with its screens, published through the normal review path.
 * Synthetic data only. Idempotent: skips what already exists.
 *   npm run migrate && npx tsx scripts/dev-seed.ts
 */
import { createPool } from '../src/db/pool.js';
import type { Classification, DataType } from '../src/data/checks.js';
import { DataService } from '../src/data/service.js';
import { ArtifactService, type ScreenBody } from '../src/design/artifacts.js';
import { Directory } from '../src/iam/directory.js';
import { PgExecutionBackend } from '../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../src/ui/registry.js';
import type { ScreenDefinition } from '../src/ui/types.js';
import { designScreen, engineeringGraph, requestScreen } from '../test/ui/fixtures.js';

const db = createPool();
try {
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'องค์กรตัวอย่าง (สังเคราะห์)');
  await dir.ensureOrgUnit('engineering', 'ฝ่ายวิศวกรรม', 'org');
  for (const [key, name] of [['team_a', 'ทีม A รับคำขอ'], ['team_b', 'ทีม B ออกแบบ'], ['team_c', 'ทีม C อนุมัติ'], ['team_d', 'ทีม D สำรวจหน้างาน'], ['platform', 'ทีมดูแลแพลตฟอร์ม']]) {
    await dir.ensureTeam(key!, name!, 'engineering');
  }
  // Sample holidays for the business calendar (Dev/Test). The organization maintains the real list.
  await db.query(
    `INSERT INTO rt.holidays (day, name) VALUES ('2026-12-10', 'วันรัฐธรรมนูญ'), ('2026-12-31', 'วันสิ้นปี'), ('2027-01-01', 'วันขึ้นปีใหม่')
     ON CONFLICT (day) DO NOTHING`,
  );
  const exists = await db.query(`SELECT 1 FROM design.artifacts WHERE kind = 'workflow' AND key = 'engineering'`);
  if (exists.rowCount) {
    console.log('seed: already present');
  } else {
    const svc = new ArtifactService(db, new PgExecutionBackend(db), new ComponentRegistry());
    const as = async (u: string, roles: string[]) =>
      (await dir.signIn({ subject: `seed:${u}`, username: `seed.${u}`, email: null, name: `Seed ${u}`, groups: ['/org/platform'], roles })).principal;
    const designer = await as('designer', ['workflow_designer']);
    const approver = await as('approver', ['change_approver']);
    const body = (s: ScreenDefinition): ScreenBody => { const { key: _k, version: _v, ...rest } = s; return rest; };
    for (const [key, name, s] of [['scr_request', 'หน้าจอรับคำขอ', requestScreen], ['scr_design', 'หน้าจอออกแบบแนวสาย', designScreen]] as const) {
      const v = await svc.create(designer, 'screen', key, name, 'platform', body(s));
      await svc.review(approver, await svc.submit(designer, v.id, `${name} v1`), 'approve');
    }
    const wf = await svc.create(designer, 'workflow', 'engineering', 'งานติดตั้งสาย (Scenario C)', 'platform', {
      graph: engineeringGraph,
      screens: { a_request: 'scr_request', b_design: 'scr_design' },
    });
    await svc.review(approver, await svc.submit(designer, wf.id, 'งานติดตั้งสาย v1'), 'approve');
    console.log('seed: published screens scr_request, scr_design and workflow engineering');
  }
  // Shared data (Phase 4): a few dictionary entries and a reference dataset of districts (synthetic).
  const seeded = await db.query(`SELECT 1 FROM design.data_dictionary_fields LIMIT 1`);
  if (!seeded.rowCount) {
    const data = new DataService(db);
    const steward = (await dir.signIn({ subject: 'seed:data', username: 'seed.data', email: null, name: 'Seed data', groups: ['/org/platform'], roles: ['workflow_designer'] })).principal;
    const entries: Array<[string, string, string, DataType, Classification, string]> = [
      ['customer.name', 'ชื่อลูกค้า', 'Customer name', 'string', 'personal', 'ชื่อบุคคลหรือนิติบุคคลที่ขอใช้บริการ'],
      ['customer.phone', 'เบอร์โทรลูกค้า', 'Customer phone', 'string', 'personal', 'เบอร์ติดต่อ 9–10 หลัก'],
      ['site.location', 'พิกัดติดตั้ง', 'Site location', 'geojson-point', 'internal', 'จุดติดตั้ง (WGS84)'],
      ['design.route_length_m', 'ความยาวแนวสาย (ม.)', 'Route length (m)', 'number', 'internal', 'ความยาวที่ออกแบบ หน่วยเมตร'],
    ];
    for (const [key, labelTh, labelEn, dataType, classification, description] of entries) {
      await data.putField(steward, { key, labelTh, labelEn, dataType, format: null, classification, ownerTeam: 'platform', description });
    }
    await data.createDataset(steward, {
      key: 'districts', name: 'เขต (ตัวอย่าง)', labelField: 'name', classification: 'public', ownerTeam: 'platform',
      recordSchema: { type: 'object', properties: { name: { type: 'string' }, province: { type: 'string' } }, required: ['name'], additionalProperties: false },
    });
    for (const [code, name] of [['BKK-01', 'พระนคร'], ['BKK-02', 'ดุสิต'], ['BKK-03', 'หนองจอก']]) {
      await data.putRecord(steward, 'districts', code!, { name: name!, province: 'กรุงเทพมหานคร' }, '2026-01-01');
    }
    console.log('seed: data dictionary (4 entries) and reference dataset districts');
  }
  // More sample shared data (additive; each key is added only if missing, so it is safe on a database that already has data).
  {
    const data = new DataService(db);
    const steward = (await dir.signIn({ subject: 'seed:data', username: 'seed.data', email: null, name: 'Seed data', groups: ['/org/platform'], roles: ['workflow_designer'] })).principal;
    const have = new Set((await db.query<{ key: string }>(`SELECT key FROM design.data_dictionary_fields`)).rows.map((r) => r.key));
    const more: Array<[string, string, string, DataType, Classification, string]> = [
      ['request.title', 'หัวข้อคำขอ', 'Request title', 'string', 'internal', '(ตัวอย่าง) หัวข้อสั้น ๆ ของคำขอ'],
      ['request.type', 'ประเภทคำขอ', 'Request type', 'string', 'internal', '(ตัวอย่าง) เลือกจากชุดข้อมูลอ้างอิง request_types'],
      ['request.priority', 'ความเร่งด่วน', 'Priority', 'string', 'internal', '(ตัวอย่าง) เลือกจากชุดข้อมูลอ้างอิง priorities'],
      ['request.due_date', 'วันที่ต้องการให้เสร็จ', 'Due date', 'date', 'internal', '(ตัวอย่าง) กำหนดเสร็จที่ผู้ขอต้องการ'],
      ['request.description', 'รายละเอียดคำขอ', 'Description', 'string', 'internal', '(ตัวอย่าง) คำอธิบายข้อความยาว'],
      ['request.attachment', 'ไฟล์แนบ', 'Attachment', 'string', 'internal', '(ตัวอย่าง) ชื่อไฟล์เอกสารประกอบ'],
      ['requester.name', 'ชื่อผู้ขอ', 'Requester name', 'string', 'personal', '(ตัวอย่าง) ชื่อผู้ยื่นคำขอ'],
      ['requester.email', 'อีเมลผู้ขอ', 'Requester email', 'string', 'personal', '(ตัวอย่าง) อีเมลติดต่อ'],
      ['site.district', 'เขต', 'District', 'string', 'public', '(ตัวอย่าง) เลือกจากชุดข้อมูลอ้างอิง districts'],
      ['review.decision', 'ผลการพิจารณา', 'Decision', 'string', 'internal', '(ตัวอย่าง) อนุมัติ / ไม่อนุมัติ / ขอข้อมูลเพิ่ม'],
      ['review.comment', 'ความเห็นผู้พิจารณา', 'Reviewer comment', 'string', 'internal', '(ตัวอย่าง) เหตุผลประกอบการพิจารณา'],
    ];
    let added = 0;
    for (const [key, labelTh, labelEn, dataType, classification, description] of more) {
      if (have.has(key)) continue;
      await data.putField(steward, { key, labelTh, labelEn, dataType, format: null, classification, ownerTeam: 'platform', description });
      added++;
    }
    const sets = new Set([...(await db.query<{ key: string }>(`SELECT key FROM design.reference_datasets`)).rows.map((r) => r.key)]);
    const nameSchema = { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false };
    const refs: Array<[string, string, Array<[string, string]>]> = [
      ['request_types', 'ประเภทคำขอ (ตัวอย่าง)', [['NEW', 'ขอใหม่'], ['CHANGE', 'ขอเปลี่ยนแปลง'], ['CANCEL', 'ขอยกเลิก']]],
      ['priorities', 'ความเร่งด่วน (ตัวอย่าง)', [['LOW', 'ปกติ'], ['HIGH', 'ด่วน'], ['URGENT', 'ด่วนมาก']]],
      ['decisions', 'ผลการพิจารณา (ตัวอย่าง)', [['APPROVE', 'อนุมัติ'], ['REJECT', 'ไม่อนุมัติ'], ['MORE_INFO', 'ขอข้อมูลเพิ่ม']]],
    ];
    for (const [key, name, rows] of refs) {
      if (sets.has(key)) continue;
      await data.createDataset(steward, { key, name, labelField: 'name', classification: 'public', ownerTeam: 'platform', recordSchema: nameSchema });
      for (const [code, label] of rows) await data.putRecord(steward, key, code, { name: label }, '2026-01-01');
    }
    console.log(`seed: sample shared data (${added} dictionary entries added; reference datasets request_types, priorities, decisions if missing)`);
  }
} finally {
  await db.end();
}
