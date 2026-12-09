/**
 * Writes the Scenario A and B import files (artifact export format with checksum) to scenarios/files/.
 * Screens of both scenarios, and the Scenario B workflow; Scenario A's workflow is drawn in the Builder.
 *   npx tsx scripts/scenario-files.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { checksum, type ExportedVersion } from '../src/design/artifacts.js';
import { scenarioAScreens, scenarioBGraph, scenarioBLayout, scenarioBScreens } from '../scenarios/definitions.js';

const dir = 'scenarios/files';
mkdirSync(dir, { recursive: true });
const write = (kind: 'screen' | 'workflow', key: string, name: string, body: unknown) => {
  const file: ExportedVersion = { format: 'workflow-platform/artifact@1', kind, key, name, version: 1, checksum: checksum(body), body };
  writeFileSync(`${dir}/${key}.json`, JSON.stringify(file, null, 2) + '\n');
  console.log(`${dir}/${key}.json`);
};
const names: Record<string, string> = {
  scr_a_request: 'A: ยื่นคำขอ', scr_a_review: 'A: ตรวจสอบ', scr_a_approve: 'A: อนุมัติ',
  scr_b_info: 'B: ข้อมูลลูกค้า', scr_b_survey: 'B: สำรวจหน้างาน', scr_b_decide: 'B: พิจารณา',
};
for (const [key, body] of Object.entries({ ...scenarioAScreens, ...scenarioBScreens })) write('screen', key, names[key]!, body);
write('workflow', 'scenario_b', 'Scenario B: ขอใช้บริการ (คู่ขนาน)', {
  graph: scenarioBGraph,
  screens: { a_info: 'scr_b_info', d_survey: 'scr_b_survey', c_decide: 'scr_b_decide' },
  layout: scenarioBLayout,
});
