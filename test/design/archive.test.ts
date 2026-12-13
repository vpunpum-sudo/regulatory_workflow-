import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { ArtifactService, type ScreenBody, type WorkflowBody } from '../../src/design/artifacts.js';
import { ConflictError } from '../../src/engine/errors.js';
import { Directory, type Principal } from '../../src/iam/directory.js';
import { ForbiddenError } from '../../src/iam/policy.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { freshDb } from '../helpers.js';
import { designScreen } from '../ui/fixtures.js';

let db: Db;
let svc: ArtifactService;
const who: Record<string, Principal> = {};
const screenBody = (): ScreenBody => { const { key: _k, version: _v, ...rest } = designScreen; return rest; };
const wf = (screens?: Record<string, string>): WorkflowBody => ({
  graph: { nodes: [{ id: 'start', type: 'start' }, { id: 'b_design', type: 'task', assignee: 't1' }, { id: 'end', type: 'end' }],
    edges: [{ id: 'e1', from: 'start', to: 'b_design' }, { id: 'e2', from: 'b_design', to: 'end' }] },
  ...(screens ? { screens } : {}),
}) as WorkflowBody;

async function publish(p: Principal, versionId: string) {
  await svc.releaseLock(p, versionId);
  const cr = await svc.submit(p, versionId, 't');
  await svc.review(who.both!, cr, 'approve');
}

before(async () => {
  db = await freshDb();
  svc = new ArtifactService(db, new PgExecutionBackend(db), new ComponentRegistry());
  const dir = new Directory(db);
  await dir.ensureOrgUnit('engineering', 'Engineering');
  await dir.ensureTeam('t1', 't1', 'engineering');
  const login = async (u: string, roles: string[]) => (who[u] = (await dir.signIn({ subject: u, username: u, email: null, name: null, groups: ['/org/t1'], roles })).principal);
  await login('designer', ['workflow_designer']);
  await login('both', ['workflow_designer', 'change_approver']);
  await login('admin', ['platform_admin']);
});
after(async () => { await db.end(); });

describe('archive and delete', () => {
  test('a draft that was never published can be deleted, with its history', async () => {
    const v = await svc.create(who.designer!, 'workflow', undefined, 'Throwaway', undefined, wf());
    await assert.rejects(svc.remove(who.designer!, 'workflow', v.key), ForbiddenError);
    await svc.remove(who.admin!, 'workflow', v.key);
    assert.equal((await db.query('SELECT 1 FROM design.artifacts WHERE key = $1', [v.key])).rowCount, 0);
    const log = await db.query(`SELECT 1 FROM audit.log WHERE action = 'artifact.delete' AND data->>'key' = $1`, [v.key]);
    assert.equal(log.rowCount, 1);
  });

  test('a published workflow cannot be deleted, only archived; archiving is reversible', async () => {
    const v = await svc.create(who.both!, 'workflow', 'live_wf', 'Live', undefined, wf());
    await publish(who.both!, v.id);
    await assert.rejects(svc.remove(who.admin!, 'workflow', 'live_wf'), /archive it instead/);
    await assert.rejects(svc.setArchived(who.designer!, 'workflow', 'live_wf', true), ForbiddenError);
    await svc.setArchived(who.admin!, 'workflow', 'live_wf', true, 'old');
    assert.equal((await db.query(`SELECT archived_at IS NOT NULL AS a FROM design.artifacts WHERE key = 'live_wf'`)).rows[0]!.a, true);
    // The published version and release are untouched, but no new draft can start.
    assert.equal((await svc.get(v.id)).status, 'published');
    assert.equal((await db.query('SELECT 1 FROM design.releases')).rowCount, 1);
    await assert.rejects(svc.newDraft(who.designer!, 'workflow', 'live_wf'), /is archived/);
    await assert.rejects(svc.create(who.designer!, 'workflow', 'live_wf', 'again', undefined, wf()), /archived/);
    await svc.setArchived(who.admin!, 'workflow', 'live_wf', false);
    const d = await svc.newDraft(who.designer!, 'workflow', 'live_wf');
    assert.equal(d.version, 2);
    const actions = (await db.query(`SELECT action FROM audit.log WHERE action IN ('artifact.archive','artifact.restore') ORDER BY id`)).rows.map((r) => r.action);
    assert.deepEqual(actions, ['artifact.archive', 'artifact.restore']);
  });

  test('a screen bound by a workflow cannot be archived or deleted until the workflow is', async () => {
    const s = await svc.create(who.both!, 'screen', 'scr_bound', 'Bound', undefined, screenBody());
    await publish(who.both!, s.id);
    const w = await svc.create(who.both!, 'workflow', 'uses_screen', 'Uses', undefined, wf({ b_design: 'scr_bound' }));
    await assert.rejects(svc.setArchived(who.admin!, 'screen', 'scr_bound', true), (e: unknown) => e instanceof ConflictError && /uses_screen/.test((e as Error).message));
    await assert.rejects(svc.remove(who.admin!, 'screen', 'scr_bound'), /has been published/);
    await svc.remove(who.admin!, 'workflow', 'uses_screen');
    void w;
    await svc.setArchived(who.admin!, 'screen', 'scr_bound', true);
  });

  test('a never-published screen that a draft workflow binds cannot be deleted', async () => {
    await svc.create(who.designer!, 'screen', 'scr_draft', 'Draft', undefined, screenBody());
    await svc.create(who.designer!, 'workflow', 'binds_draft', 'B', undefined, wf({ b_design: 'scr_draft' }));
    await assert.rejects(svc.remove(who.admin!, 'screen', 'scr_draft'), /binds_draft/);
  });
});
