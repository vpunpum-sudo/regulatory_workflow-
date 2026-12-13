import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingOf } from '../../src/ops/timing.js';

const at = (m: number) => new Date(Date.UTC(2026, 0, 1, 9, 0, 0) + m * 60_000);

test('a finished item: total time, wait before taken and work per step, slowest step', () => {
  const t = timingOf(at(0), at(200), [
    { nodeId: 'a', status: 'completed', createdAt: at(0), claimedAt: at(10), completedAt: at(40) },
    { nodeId: 'b', status: 'completed', createdAt: at(40), claimedAt: at(100), completedAt: at(200) },
  ], at(999));
  assert.deepEqual([t.finished, t.totalSeconds], [true, 200 * 60]);
  assert.deepEqual(t.steps.map((s) => [s.nodeId, s.waitSeconds, s.workSeconds, s.seconds]), [['a', 600, 1800, 2400], ['b', 3600, 6000, 9600]]);
  assert.deepEqual(t.slowest, { nodeId: 'b', seconds: 9600 });
});

test('a running item counts up to now; an untaken open step has only a total', () => {
  const t = timingOf(at(0), null, [
    { nodeId: 'a', status: 'completed', createdAt: at(0), completedAt: at(5) },
    { nodeId: 'b', status: 'open', createdAt: at(5) },
  ], at(65));
  assert.deepEqual([t.finished, t.endedAt, t.totalSeconds], [false, null, 65 * 60]);
  const [a, b] = t.steps;
  assert.deepEqual([a!.waitSeconds, a!.workSeconds, a!.seconds], [null, null, 300], 'completed without a claim');
  assert.deepEqual([b!.open, b!.waitSeconds, b!.workSeconds, b!.seconds], [true, null, null, 3600]);
});

test('a step visited again adds up; a cancelled task with no completion is left out', () => {
  const t = timingOf(at(0), at(60), [
    { nodeId: 'fix', status: 'completed', createdAt: at(0), claimedAt: at(1), completedAt: at(11) },
    { nodeId: 'fix', status: 'completed', createdAt: at(20), claimedAt: at(22), completedAt: at(32) },
    { nodeId: 'other', status: 'cancelled', createdAt: at(32) },
  ]);
  assert.equal(t.steps.length, 1);
  assert.deepEqual([t.steps[0]!.visits, t.steps[0]!.waitSeconds, t.steps[0]!.workSeconds, t.steps[0]!.seconds], [2, 180, 1200, 1380]);
});
