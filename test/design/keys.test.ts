import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { ArtifactService, type WorkflowBody } from '../../src/design/artifacts.js';
import { KEY_PATTERN, keyCandidates, slugOf } from '../../src/design/keys.js';
import { ValidationError } from '../../src/engine/errors.js';
import { Directory, type Principal } from '../../src/iam/directory.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { freshDb } from '../helpers.js';

describe('key generation', () => {
  test('a Latin name becomes a slug; a screen gets scr_', () => {
    assert.equal(slugOf('Site Survey (2026)'), 'site_survey_2026');
    assert.equal(slugOf('Café  inspection'), 'cafe_inspection');
    assert.deepEqual(keyCandidates('workflow', 'Site Survey').slice(0, 3), ['site_survey', 'site_survey_2', 'site_survey_3']);
    assert.equal(keyCandidates('screen', 'Site Survey')[0], 'scr_site_survey');
  });
  test('a name that starts with a digit gets a prefix', () => {
    assert.equal(keyCandidates('workflow', '2026 audit')[0], 'wf_2026_audit');
  });
  test('a Thai-only name gets a short generated key, different each time', () => {
    const a = keyCandidates('workflow', 'ตรวจสอบหน้างาน');
    assert.match(a[0]!, /^wf_[a-z0-9]{6}$/);
    assert.notEqual(a[0], a[1]);
    assert.match(keyCandidates('screen', 'แบบสำรวจ')[0]!, /^scr_[a-z0-9]{6}$/);
  });
  test('every candidate is a valid key, even for a very long name', () => {
    for (const name of ['x'.repeat(200), 'ตรวจ', 'A-B_C d', '!!!']) {
      for (const k of keyCandidates('screen', name)) assert.match(k, KEY_PATTERN, k);
    }
  });
});

describe('creating without a key', () => {
  let db: Db;
  let svc: ArtifactService;
  let dana: Principal;
  const body: WorkflowBody = { graph: { nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], edges: [{ id: 'e1', from: 'start', to: 'end' }] } } as WorkflowBody;

  before(async () => {
    db = await freshDb();
    svc = new ArtifactService(db, new PgExecutionBackend(db), new ComponentRegistry());
    const dir = new Directory(db);
    await dir.ensureOrgUnit('engineering', 'ฝ่ายวิศวกรรม');
    await dir.ensureTeam('platform', 'platform', 'engineering');
    dana = (await dir.signIn({ subject: 'sub-dana', username: 'dana', email: null, name: null, groups: ['/org/platform'], roles: ['workflow_designer'] })).principal;
  });
  after(async () => { await db.end(); });

  test('the key comes from the name and a taken one gets a suffix', async () => {
    const a = await svc.create(dana, 'workflow', undefined, 'Site Survey', 'platform', body);
    const b = await svc.create(dana, 'workflow', '  ', 'Site Survey', 'platform', body);
    assert.equal(a.key, 'site_survey');
    assert.equal(b.key, 'site_survey_2');
  });
  test('a Thai name gets a generated key, and workflow and screen keys are separate namespaces', async () => {
    const t = await svc.create(dana, 'workflow', undefined, 'ตรวจสอบหน้างาน', 'platform', body);
    assert.match(t.key, /^wf_[a-z0-9]{6}$/);
    const s = await svc.create(dana, 'screen', undefined, 'Site Survey', 'platform', { nodeId: 'n', dataSchema: { type: 'object', properties: {} }, fields: [], actions: [] } as never);
    assert.equal(s.key, 'scr_site_survey');
  });
  test('a typed key is kept as is, checked, and still conflicts when taken', async () => {
    const v = await svc.create(dana, 'workflow', 'my_key', 'Anything', 'platform', body);
    assert.equal(v.key, 'my_key');
    await assert.rejects(svc.create(dana, 'workflow', 'my_key', 'Again', 'platform', body), /already exists/);
    await assert.rejects(svc.create(dana, 'workflow', 'Bad Key', 'x', 'platform', body), ValidationError);
  });
  test('the audit record says the key was generated', async () => {
    const { rows } = await db.query(`SELECT data FROM audit.log WHERE action = 'artifact.create' AND data->>'key' = 'site_survey'`);
    assert.equal(rows[0]!.data.keyGenerated, true);
  });
});

describe('no owner team', () => {
  let db: Db;
  let svc: ArtifactService;
  let designer: Principal;
  let outsider: Principal;
  const body: WorkflowBody = { graph: { nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }], edges: [{ id: 'e1', from: 'start', to: 'end' }] } } as WorkflowBody;

  before(async () => {
    db = await freshDb();
    svc = new ArtifactService(db, new PgExecutionBackend(db), new ComponentRegistry());
    const dir = new Directory(db);
    await dir.ensureOrgUnit('north', 'North');
    await dir.ensureOrgUnit('south', 'South');
    await dir.ensureTeam('n1', 'n1', 'north');
    await dir.ensureTeam('s1', 's1', 'south');
    designer = (await dir.signIn({ subject: 'd', username: 'd', email: null, name: null, groups: ['/org/n1'], roles: ['workflow_designer'] })).principal;
    outsider = (await dir.signIn({ subject: 'o', username: 'o', email: null, name: null, groups: ['/org/s1'], roles: ['workflow_designer'] })).principal;
  });
  after(async () => { await db.end(); });

  test('a designer creates and edits without any owner team; the org unit is their own', async () => {
    const v = await svc.create(designer, 'workflow', undefined, 'No team', undefined, body);
    const { rows } = await db.query('SELECT owner_team_id, o.key AS org FROM design.artifacts a JOIN iam.org_units o ON o.id = a.org_unit_id WHERE a.key = $1', [v.key]);
    assert.equal(rows[0]!.owner_team_id, null);
    assert.equal(rows[0]!.org, 'north');
    await svc.saveDraft(designer, v.id, body, v.rowVersion);
  });
  test('the designer role is still needed, and another org unit cannot edit it', async () => {
    const worker = (await new Directory(db).signIn({ subject: 'w', username: 'w', email: null, name: null, groups: ['/org/n1'], roles: ['task_worker'] })).principal;
    await assert.rejects(svc.create(worker, 'workflow', undefined, 'Nope', undefined, body), /workflow_designer/);
    const v = await svc.create(designer, 'workflow', 'north_only', 'N', undefined, body);
    await assert.rejects(svc.newDraft(outsider, 'workflow', v.key), /outside org unit/);
  });
});
