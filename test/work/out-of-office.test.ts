import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { Directory, type Principal } from '../../src/iam/directory.js';
import { PgExecutionBackend } from '../../src/runtime/pg-backend.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { ComponentRegistry } from '../../src/ui/registry.js';
import { TaskScreenService } from '../../src/ui/task-screens.js';
import { TaskInbox } from '../../src/work/inbox.js';
import { OutOfOfficeService } from '../../src/work/out-of-office.js';
import { freshDb } from '../helpers.js';

const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'review', type: 'task', label: 'ตรวจเอกสาร', assignee: 'team_b' } as never,
    { id: 'end', type: 'end' },
  ],
  edges: [{ id: 'e1', from: 'start', to: 'review' }, { id: 'e2', from: 'review', to: 'end' }],
};

let db: Db;
let backend: PgExecutionBackend;
let inbox: TaskInbox;
let ooo: OutOfOfficeService;
let defId: string;
const P: Record<string, Principal> = {};
const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

before(async () => {
  db = await freshDb();
  const dir = new Directory(db);
  await dir.ensureOrgUnit('engineering', 'ฝ่ายวิศวกรรม');
  for (const t of ['team_b', 'team_c']) await dir.ensureTeam(t, t, 'engineering');
  const users: Array<[string, string, 'task_worker' | 'platform_admin']> = [
    ['bob', 'team_b', 'task_worker'], ['bea', 'team_b', 'task_worker'], ['ben', 'team_b', 'task_worker'], ['carol', 'team_c', 'task_worker'], ['boss', 'team_b', 'platform_admin'],
  ];
  for (const [u, t, role] of users) {
    P[u] = (await dir.signIn({ subject: `sub-${u}`, username: u, email: null, name: null, groups: [`/org/${t}`], roles: [role] })).principal;
  }
  backend = new PgExecutionBackend(db);
  inbox = new TaskInbox(db, backend, new TaskScreenService(backend, new ComponentRegistry()));
  ooo = new OutOfOfficeService(db);
  defId = (await backend.publish('ooo_flow', graph)).definitionId;
});
after(() => db.end());

async function newTask(): Promise<string> {
  const inst = await backend.start(defId, {}, 'tester');
  return (await db.query('SELECT id FROM rt.tasks WHERE instance_id = $1', [inst.id])).rows[0]!.id;
}
const holder = async (id: string) => (await db.query(
  'SELECT u.username FROM work.claims c JOIN iam.users u ON u.id = c.user_id WHERE c.task_id = $1', [id])).rows[0]?.username ?? null;

test('while away, held work goes to the named colleague; the audit log records it', async () => {
  const t = await newTask();
  await inbox.claim(P.bob!, t);
  await ooo.set(P.bob!, { startsAt: hours(-1), endsAt: hours(48), delegate: 'bea' });
  assert.equal(await holder(t), 'bea');
  const claim = (await db.query('SELECT delegated_by FROM work.claims WHERE task_id = $1', [t])).rows[0]!;
  assert.equal(claim.delegated_by, P.bob!.userId);
  const a = await db.query(`SELECT data FROM audit.log WHERE action = 'task.ooo_handover' AND resource_id = $1`, [t]);
  assert.deepEqual(a.rows[0]!.data, { from: 'bob', to: 'bea', team: 'team_b' });
  await ooo.cancel(P.bob!);
});

test('without a colleague the work returns to the team queue, and an absent user cannot accept new work', async () => {
  const t = await newTask();
  await inbox.claim(P.ben!, t);
  await ooo.set(P.ben!, { startsAt: hours(-1), endsAt: hours(5) });
  assert.equal(await holder(t), null);
  const t2 = await newTask();
  await assert.rejects(() => inbox.claim(P.ben!, t2), /out of office/);
  await ooo.cancel(P.ben!);
  await inbox.claim(P.ben!, t2);
});

test('a future absence changes nothing until it starts; an away colleague is skipped', async () => {
  const t = await newTask();
  await inbox.claim(P.bob!, t);
  await ooo.set(P.bob!, { startsAt: hours(2), endsAt: hours(30), delegate: 'bea' });
  assert.equal(await holder(t), 'bob');
  await db.query(`UPDATE work.out_of_office SET starts_at = now() - interval '1 minute' WHERE user_id = $1`, [P.bob!.userId]);
  await ooo.set(P.bea!, { startsAt: hours(-1), endsAt: hours(5) });
  assert.equal(await holder(t), null, 'delegate is away too, so the task goes back to the queue');
  await ooo.cancel(P.bob!); await ooo.cancel(P.bea!);
});

test('validation and permission rules', async () => {
  await assert.rejects(() => ooo.set(P.bob!, { startsAt: hours(5), endsAt: hours(1) }), /end must be after/);
  await assert.rejects(() => ooo.set(P.bob!, { startsAt: hours(-5), endsAt: hours(-1) }), /future/);
  await assert.rejects(() => ooo.set(P.bob!, { startsAt: hours(1), endsAt: hours(5), delegate: 'carol' }), /not an active task worker/);
  await assert.rejects(() => ooo.set(P.bob!, { startsAt: hours(1), endsAt: hours(5), delegate: 'bob' }), /someone other/);
  await assert.rejects(() => ooo.set(P.bob!, { startsAt: hours(1), endsAt: hours(5), username: 'bea' }), /task.reassign|not allowed|denied|forbidden/i);
  const set = await ooo.set(P.boss!, { startsAt: hours(1), endsAt: hours(5), username: 'bea', delegate: 'bob' });
  assert.equal(set.username, 'bea');
  assert.equal((await ooo.team(P.bob!)).length, 1);
  assert.equal((await ooo.team(P.carol!)).length, 0, 'other teams do not see it');
  await ooo.cancel(P.boss!, 'bea');
  await assert.rejects(() => ooo.cancel(P.bob!), /no absence/);
});

test('bulk: accept, hand over and return several tasks; failures are reported per task', async () => {
  const ids = [await newTask(), await newTask(), await newTask()];
  let r = await inbox.bulk(P.bob!, 'claim', ids);
  assert.deepEqual(r.map((x) => x.ok), [true, true, true]);
  // carol is not in team_b: every item is refused, none changes.
  r = await inbox.bulk(P.carol!, 'claim', ids);
  assert.ok(r.every((x) => !x.ok));
  r = await inbox.bulk(P.bob!, 'delegate', ids, { username: 'bea' });
  assert.ok(r.every((x) => x.ok));
  assert.equal(await holder(ids[0]!), 'bea');
  // bob no longer holds them, so releasing as bob fails for each; bea may release.
  r = await inbox.bulk(P.bob!, 'delegate', ids, { username: 'ben' });
  assert.ok(r.every((x) => !x.ok));
  r = await inbox.bulk(P.bea!, 'release', ids);
  assert.ok(r.every((x) => x.ok));
  assert.equal(await holder(ids[1]!), null);
  const audit = await db.query(`SELECT count(*)::int AS n FROM audit.log WHERE action = 'task.delegate' AND resource_id = ANY($1)`, [ids]);
  assert.equal(audit.rows[0]!.n, 3);
});

test('bulk: reroute is administrators only, and the input is checked', async () => {
  const ids = [await newTask(), await newTask()];
  let r = await inbox.bulk(P.bob!, 'reroute', ids, { team: 'team_c', reason: 'x' });
  assert.ok(r.every((x) => !x.ok), 'a task worker may not re-route');
  r = await inbox.bulk(P.boss!, 'reroute', ids, { team: 'team_c', reason: 'workload' });
  assert.ok(r.every((x) => x.ok));
  assert.equal((await db.query('SELECT team_key FROM work.open_tasks WHERE id = $1', [ids[0]])).rows[0]!.team_key, 'team_c');
  await assert.rejects(() => inbox.bulk(P.bob!, 'claim', []), /at least one/);
  await assert.rejects(() => inbox.bulk(P.bob!, 'claim', Array.from({ length: 101 }, (_, i) => String(i))), /at most/);
  await assert.rejects(() => inbox.bulk(P.bob!, 'delete' as never, ids), /unknown action/);
  await assert.rejects(() => inbox.bulk(P.boss!, 'reroute', ids, { team: 'team_c' }), /reason/);
  const gone = await inbox.bulk(P.bob!, 'claim', ['00000000-0000-0000-0000-000000000000']);
  assert.equal(gone[0]!.ok, false);
});
