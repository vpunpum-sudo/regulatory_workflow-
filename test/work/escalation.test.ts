import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { Directory } from '../../src/iam/directory.js';
import type { Mailer, MailMessage } from '../../src/notify/mailer.js';
import { Notifier } from '../../src/notify/notifier.js';
import { ManualClock } from '../../src/runtime/clock.js';
import { PgExecutionBackend, PgExecutionWorker } from '../../src/runtime/pg-backend.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { Escalator } from '../../src/work/escalation.js';
import { freshDb } from '../helpers.js';

const H = 3_600_000;
const graph = (task: Record<string, unknown>): WorkflowGraph => ({
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'review', type: 'task', label: 'ตรวจเอกสาร', assignee: 'team_b', slaMs: 2 * H, ...task } as never,
    { id: 'end', type: 'end' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'review' },
    { id: 'e2', from: 'review', to: 'end' },
  ],
});

let db: Db;
let clock: ManualClock;
let backend: PgExecutionBackend;
let worker: PgExecutionWorker;
let escalator: Escalator;
const sent: MailMessage[] = [];
let notifier: Notifier;

before(async () => {
  db = await freshDb();
  const dir = new Directory(db);
  await dir.ensureOrgUnit('engineering', 'ฝ่ายวิศวกรรม');
  for (const t of ['team_b', 'team_c']) await dir.ensureTeam(t, t, 'engineering');
  for (const [u, t] of [['bob', 'team_b'], ['carol', 'team_c']] as const) {
    await dir.signIn({ subject: `sub-${u}`, username: u, email: `${u}@example.test`, name: null, groups: [`/org/${t}`], roles: ['task_worker'] });
  }
  await db.query(`INSERT INTO rt.holidays (day, name) VALUES ('2026-12-10', 'วันรัฐธรรมนูญ')`);
  clock = new ManualClock(new Date('2026-12-09T15:30:00+07:00').getTime()); // Wednesday 15:30 Bangkok
  backend = new PgExecutionBackend(db, clock);
  worker = new PgExecutionWorker(db, backend, {}, { id: 'w' }, clock);
  escalator = new Escalator(db);
  const mailer: Mailer = { send: async (m) => void sent.push(m) };
  notifier = new Notifier(db, mailer, { appUrl: 'http://localhost:5173' }, clock);
});
after(() => db.end());

async function start(task: Record<string, unknown>) {
  const { definitionId } = await backend.publish(`esc_${Math.random().toString(36).slice(2, 8)}`, graph(task));
  const inst = await backend.start(definitionId, {}, 'tester');
  return (await db.query(`SELECT id, due_at FROM rt.tasks WHERE instance_id = $1`, [inst.id])).rows[0]!;
}
const drain = async () => {
  while ((await worker.runOnce()) + (await escalator.runOnce()) + (await notifier.runOnce()) > 0);
};
const team = async (taskId: string) =>
  (await db.query(`SELECT team_key FROM work.open_tasks WHERE id = $1`, [taskId])).rows[0]?.team_key;

test('business SLA skips closing hours, the holiday and counts only working time', async () => {
  const t = await start({ slaCalendar: 'business' });
  // Wed 15:30 + 2 working hours: 1h Wed, Thu 10 Dec is a holiday, 1h Fri from 08:30
  assert.deepEqual(t.due_at, new Date('2026-12-11T09:30:00+07:00'));
  const elapsed = await start({});
  assert.deepEqual(elapsed.due_at, new Date('2026-12-09T17:30:00+07:00'));
});

test('breach with escalateTo moves the task to the other team and notifies both teams', async () => {
  await drain();
  sent.length = 0;
  const t = await start({ escalateTo: 'team_c' });
  const bob = (await db.query(`SELECT id FROM iam.users WHERE username = 'bob'`)).rows[0]!.id;
  await db.query('INSERT INTO work.claims (task_id, user_id) VALUES ($1, $2)', [t.id, bob]);
  await drain();
  sent.length = 0;

  clock.advance(2 * H + 1);
  await drain();
  assert.equal(await team(t.id), 'team_c');
  const claim = await db.query('SELECT 1 FROM work.claims WHERE task_id = $1', [t.id]);
  assert.equal(claim.rowCount, 0, 'claim dropped so the task is in the new queue');
  const routing = (await db.query('SELECT source, routed_by, reason FROM work.routing WHERE task_id = $1', [t.id])).rows[0];
  assert.deepEqual(routing, { source: 'escalation', routed_by: null, reason: 'เกิน SLA: ส่งต่ออัตโนมัติ' });
  const audit = await db.query(`SELECT data FROM audit.log WHERE action = 'task.escalate' AND resource_id = $1`, [t.id]);
  assert.deepEqual(audit.rows[0]!.data, { from: 'team_b', to: 'team_c' });

  const mine = sent.filter((m) => m.text.includes(t.id)).map((m) => [m.to, m.subject.split(']')[0] + ']']).sort();
  assert.deepEqual(mine, [
    ['bob@example.test', '[เกิน SLA]'],
    ['carol@example.test', '[ส่งต่อเนื่องจากเกิน SLA]'],
  ]);
});

test('no rule, closed task and handled-once outcomes', async () => {
  await drain();
  const plain = await start({});
  const closed = await start({ escalateTo: 'team_c' });
  clock.advance(2 * H + 1);
  // close before the worker sees the breach: the SLA job finds the task closed and raises nothing
  await backend.completeTask(closed.id, 'tester', {});
  await drain();
  const out = (await db.query('SELECT task_id, outcome FROM work.escalations WHERE task_id = ANY($1)', [[plain.id, closed.id]])).rows;
  assert.deepEqual(out, [{ task_id: plain.id, outcome: 'no_rule' }]);
  assert.equal(await team(plain.id), 'team_b');
  assert.equal(await escalator.runOnce(), 0, 'every breach handled once');
});

test('unknown escalation team is denied in the audit log and leaves the task where it is', async () => {
  await drain();
  const t = await start({ escalateTo: 'team_zz' });
  clock.advance(2 * H + 1);
  await drain();
  assert.equal(await team(t.id), 'team_b');
  const a = await db.query(`SELECT decision FROM audit.log WHERE action = 'task.escalate' AND resource_id = $1`, [t.id]);
  assert.deepEqual(a.rows, [{ decision: 'deny' }]);
});

test('definition validation for the new fields', async () => {
  await assert.rejects(backend.publish('bad1', graph({ slaCalendar: 'lunar' })), /slaCalendar/);
  await assert.rejects(backend.publish('bad2', graph({ slaMs: undefined, escalateTo: 'team_c' })), /escalateTo needs slaMs/);
  await assert.rejects(backend.publish('bad3', graph({ escalateTo: 'team_b' })), /same team/);
  await assert.rejects(backend.publish('bad4', graph({ slaMs: 1.5 })), /positive integer/);
});
