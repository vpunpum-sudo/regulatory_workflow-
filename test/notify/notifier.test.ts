import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { Directory } from '../../src/iam/directory.js';
import { SmtpMailer, type MailMessage, type Mailer } from '../../src/notify/mailer.js';
import { Notifier } from '../../src/notify/notifier.js';
import { ManualClock } from '../../src/runtime/clock.js';
import { PgExecutionBackend, PgExecutionWorker } from '../../src/runtime/pg-backend.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';
import { freshDb } from '../helpers.js';

class RecordingMailer implements Mailer {
  sent: MailMessage[] = [];
  failNext = 0;
  async send(msg: MailMessage) {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('smtp down');
    }
    this.sent.push(msg);
  }
}

const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'design', type: 'task', label: 'ออกแบบระบบ', assignee: 'team_b', slaMs: 60_000 },
    { id: 'end', type: 'end' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'design' },
    { id: 'e2', from: 'design', to: 'end' },
  ],
};

let db: Db;
let clock: ManualClock;
let backend: PgExecutionBackend;
let mailer: RecordingMailer;
let notifier: Notifier;
let definitionId: string;

before(async () => {
  db = await freshDb();
  const dir = new Directory(db);
  await dir.ensureOrgUnit('engineering', 'ฝ่ายวิศวกรรม');
  for (const t of ['team_b', 'team_c']) await dir.ensureTeam(t, t, 'engineering');
  const user = (u: string, email: string | null, team: string) =>
    dir.signIn({ subject: `sub-${u}`, username: u, email, name: null, groups: [`/org/${team}`], roles: ['task_worker'] });
  await user('bob', 'bob@example.test', 'team_b');
  await user('bea', 'bea@example.test', 'team_b');
  await user('nomail', null, 'team_b');
  const gone = await user('gone', 'gone@example.test', 'team_b');
  await dir.deactivate(gone.principal.userId);
  await user('carol', 'carol@example.test', 'team_c');
  clock = new ManualClock(Date.UTC(2026, 11, 9, 2, 0));
  backend = new PgExecutionBackend(db, clock);
  definitionId = (await backend.publish('notify_demo', graph)).definitionId;
});
after(() => db.end());
beforeEach(async () => {
  await db.query('TRUNCATE notify.outbox, notify.planned');
  mailer = new RecordingMailer();
  notifier = new Notifier(db, mailer, { appUrl: 'http://localhost:5173', retryMs: 1_000, maxAttempts: 3 }, clock);
});

async function openTask() {
  const inst = await backend.start(definitionId, {}, 'tester');
  const { rows } = await db.query(`SELECT id FROM rt.tasks WHERE instance_id = $1 AND status = 'open'`, [inst.id]);
  return { instanceId: inst.id, taskId: rows[0]!.id as string };
}

test('new task: one e-mail per active team member with an address, once', async () => {
  await db.query(`INSERT INTO notify.planned (event_id, recipients) SELECT id, 0 FROM rt.events ON CONFLICT DO NOTHING`);
  const { taskId } = await openTask();
  await notifier.runOnce();
  assert.deepEqual(mailer.sent.map((m) => m.to).sort(), ['bea@example.test', 'bob@example.test']);
  const m = mailer.sent[0]!;
  assert.equal(m.subject, '[งานใหม่] ออกแบบระบบ (ทีม team_b)');
  assert.match(m.text, /http:\/\/localhost:5173\/#\/inbox/);
  assert.match(m.text, new RegExp(taskId));
  assert.match(m.messageId, /^<[0-9a-f-]{36}@workflow\.notify>$/);

  assert.equal(await notifier.runOnce(), 0, 'nothing left to plan or send');
  assert.equal(mailer.sent.length, 2);
});

test('messages carry no instance data', async () => {
  await db.query(`INSERT INTO notify.planned (event_id, recipients) SELECT id, 0 FROM rt.events ON CONFLICT DO NOTHING`);
  await backend.start(definitionId, { citizenId: '1234567890123', note: 'ข้อมูลลับ' }, 'tester');
  await notifier.runOnce();
  assert.equal(mailer.sent.length, 2);
  for (const m of mailer.sent) assert.doesNotMatch(m.subject + m.text, /1234567890123|ข้อมูลลับ/);
});

test('re-routed task notifies the new team; a closed task notifies no one', async () => {
  await db.query(`INSERT INTO notify.planned (event_id, recipients) SELECT id, 0 FROM rt.events ON CONFLICT DO NOTHING`);
  const a = await openTask();
  const admin = (await db.query(`SELECT id FROM iam.users WHERE username = 'carol'`)).rows[0]!.id;
  await db.query(`INSERT INTO work.routing (task_id, team_key, routed_by, reason) VALUES ($1, 'team_c', $2, 'test')`, [a.taskId, admin]);
  const b = await openTask();
  await backend.completeTask(b.taskId, 'tester', {});
  await notifier.runOnce();
  assert.deepEqual(mailer.sent.map((m) => m.to), ['carol@example.test']);
  const planned = await db.query(`SELECT count(*)::int AS n FROM notify.planned WHERE recipients = 0 AND planned_at > now() - interval '1 minute'`);
  assert.ok(planned.rows[0]!.n >= 1, 'the closed task event is marked planned with no recipients');
});

test('SLA breach sends a second message to the team', async () => {
  await db.query(`INSERT INTO notify.planned (event_id, recipients) SELECT id, 0 FROM rt.events ON CONFLICT DO NOTHING`);
  const { taskId } = await openTask();
  await notifier.runOnce();
  mailer.sent = [];
  clock.advance(61_000);
  const worker = new PgExecutionWorker(db, backend, {}, { id: 'w1' }, clock);
  while ((await worker.runOnce()) > 0);
  await notifier.runOnce();
  const mine = mailer.sent.filter((m) => m.text.includes(taskId));
  assert.deepEqual(mine.map((m) => [m.to, m.subject]).sort(), [
    ['bea@example.test', '[เกิน SLA] ออกแบบระบบ (ทีม team_b)'],
    ['bob@example.test', '[เกิน SLA] ออกแบบระบบ (ทีม team_b)'],
  ]);
});

test('send failures are retried with backoff, then marked failed', async () => {
  await db.query(`INSERT INTO notify.planned (event_id, recipients) SELECT id, 0 FROM rt.events ON CONFLICT DO NOTHING`);
  await openTask();
  mailer.failNext = 1;
  await notifier.runOnce();
  assert.equal(mailer.sent.length, 1, 'one of two sent');
  let rows = (await db.query(`SELECT status, attempts, last_error FROM notify.outbox WHERE status <> 'sent'`)).rows;
  assert.deepEqual(rows, [{ status: 'pending', attempts: 1, last_error: 'smtp down' }]);

  assert.equal(await notifier.runOnce(), 0, 'not due before the backoff');
  clock.advance(1_000);
  await notifier.runOnce();
  assert.equal(mailer.sent.length, 2);

  await openTask();
  mailer.failNext = 100;
  for (let i = 0; i < 4; i++) {
    await notifier.runOnce();
    clock.advance(10_000);
  }
  rows = (await db.query(`SELECT status, attempts FROM notify.outbox WHERE status <> 'sent' ORDER BY recipient`)).rows;
  assert.deepEqual(rows, [{ status: 'failed', attempts: 3 }, { status: 'failed', attempts: 3 }]);
});

test('SMTP delivery reaches Mailpit', { skip: !process.env.MAILPIT_URL && 'MAILPIT_URL not set' }, async () => {
  const api = process.env.MAILPIT_URL!;
  const smtp = new SmtpMailer({ host: process.env.SMTP_HOST ?? '127.0.0.1', port: Number(process.env.SMTP_PORT ?? 1025), from: 'workflow@example.test', insecure: true });
  const marker = `test-${Date.now()}`;
  await smtp.send({ to: 'bob@example.test', subject: `[ทดสอบ] ${marker}`, text: 'สวัสดี', messageId: `<${marker}@workflow.notify>` });
  const res = await fetch(`${api}/api/v1/search?query=${encodeURIComponent(`subject:"${marker}"`)}`);
  const body = (await res.json()) as { messages: { Subject: string; To: { Address: string }[] }[] };
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0]!.Subject, `[ทดสอบ] ${marker}`);
  assert.equal(body.messages[0]!.To[0]!.Address, 'bob@example.test');
});
