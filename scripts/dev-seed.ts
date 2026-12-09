/**
 * Dev/Test seed: org units and teams that match the Keycloak realm (dev/keycloak), and the
 * Scenario C workflow with its screens, published through the normal review path.
 * Synthetic data only. Idempotent: skips what already exists.
 *   npm run migrate && npx tsx scripts/dev-seed.ts
 */
import { createPool } from '../src/db/pool.js';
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
} finally {
  await db.end();
}
