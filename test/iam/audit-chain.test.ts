/**
 * AT-30: the audit log cannot be changed through the application or a plain UPDATE (trigger), and
 * a change made with the triggers switched off is found by the hash chain, at the changed row.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Db } from '../../src/db/pool.js';
import { AuditSealer, AuditService, verifyChain } from '../../src/audit/service.js';
import { Directory, type Principal } from '../../src/iam/directory.js';
import { freshDb } from '../helpers.js';

let db: Db;
let sealer: AuditSealer;
before(async () => {
  db = await freshDb();
  sealer = new AuditSealer(db, 3);
});
after(() => db.end());

const who = (username: string, roles: string[]): Principal =>
  ({ userId: null as unknown as string, subject: `sub-${username}`, username, roles: new Set(roles), teams: new Set(['team_b']) }) as unknown as Principal;
const write = (action: string, data: Record<string, unknown> = {}) =>
  db.query(`INSERT INTO audit.log (actor_subject, action, resource_type, resource_id, decision, data) VALUES ('sub-x', $1, 'task', 't1', 'info', $2)`, [action, data]);

async function asSuperuserWithoutTriggers(sql: string, args: unknown[]) {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL session_replication_role = replica`); // switches off user triggers and FK checks
    await c.query(sql, args);
    await c.query('COMMIT');
  } finally {
    c.release();
  }
}

test('rows are sealed in batches, the chain verifies, and the head moves forward', async () => {
  for (let i = 0; i < 7; i++) await write(`task.claim`, { n: i });
  const before = await verifyChain(db, 0);
  assert.equal(before.ok, false, 'unsealed rows are reported');
  assert.ok(before.problems.every((p) => p.problem === 'unsealed'));
  let total = 0;
  for (let n; (n = await sealer.runOnce()) > 0;) total += n;
  assert.equal(total, 7, 'batches of 3 until all rows are sealed');
  const v = await verifyChain(db, 0);
  assert.deepEqual([v.ok, v.rows, v.sealed, v.problems], [true, 7, 7, []]);
  assert.match(v.head!.hash, /^[0-9a-f]{64}$/);
  await write('task.complete');
  await sealer.runOnce();
  const v2 = await verifyChain(db, 0);
  assert.equal(v2.sealed, 8);
  assert.notEqual(v2.head!.hash, v.head!.hash);
});

test('AT-30: UPDATE and DELETE are refused by the trigger; a change with triggers off is found at that row', async () => {
  const { rows } = await db.query(`SELECT id FROM audit.log ORDER BY id LIMIT 4`);
  const [a, , , b] = rows.map((r) => Number(r.id));
  await assert.rejects(db.query(`UPDATE audit.log SET reason = 'x' WHERE id = $1`, [a]), /append-only/);
  await assert.rejects(db.query(`DELETE FROM audit.log WHERE id = $1`, [a]), /append-only/);
  await assert.rejects(db.query(`UPDATE audit.chain SET hash = '\\x00' WHERE log_id = $1`, [a]), /append-only/);

  await asSuperuserWithoutTriggers(`UPDATE audit.log SET data = '{"n": 99}' WHERE id = $1`, [a]);
  let v = await verifyChain(db, 0);
  assert.equal(v.ok, false);
  assert.deepEqual(v.problems.map((p) => [p.logId, p.problem]), [[a, 'changed']]);

  await asSuperuserWithoutTriggers(`DELETE FROM audit.log WHERE id = $1`, [b]);
  v = await verifyChain(db, 0);
  assert.deepEqual(v.problems.map((p) => [p.logId, p.problem]), [[a, 'changed'], [b, 'missing']]);

  // Rewriting a chain entry to hide a change breaks the link to the next entry.
  const fake = (await db.query(`SELECT sha256(c.prev_hash || audit.row_digest(l)) AS h FROM audit.chain c JOIN audit.log l ON l.id = c.log_id WHERE l.id = $1`, [a])).rows[0].h;
  await asSuperuserWithoutTriggers(`UPDATE audit.chain SET hash = $2 WHERE log_id = $1`, [a, fake]);
  v = await verifyChain(db, 0);
  assert.ok(v.problems.some((p) => p.problem === 'broken'), JSON.stringify(v.problems));
  assert.ok(!v.problems.some((p) => p.logId === a && p.problem === 'changed'), 'the forged row itself now matches');
});

test('the audit log and its check are for auditors and platform admins only, and reading is audited', async () => {
  const dir = new Directory(db);
  await dir.ensureOrgUnit('org', 'Org');
  const svc = new AuditService(db);
  const auditor = who('ann', ['auditor']);
  const list = await svc.list(auditor, { limit: 5 });
  assert.equal(list.length, 5);
  assert.ok('sealed' in list[0]!);
  assert.equal((await svc.verify(auditor)).ok, false, 'the tampering of the previous test is still there');
  await assert.rejects(svc.list(who('erin', ['change_approver'])), /needs auditor or platform_admin/);
  await assert.rejects(svc.verify(who('olga', ['process_owner'])), /needs auditor or platform_admin/);
  const reads = (await db.query(`SELECT decision, count(*)::int AS n FROM audit.log WHERE action = 'audit.read' GROUP BY 1 ORDER BY 1`)).rows;
  assert.deepEqual(reads, [{ decision: 'allow', n: 2 }, { decision: 'deny', n: 2 }]);
});
