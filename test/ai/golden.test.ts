import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GOLDEN_THRESHOLD, goldenRecordings, runGoldenSet, templateOfSystem } from '../../src/ai/eval.js';
import { GOLDEN_SET } from '../../src/ai/golden/cases.js';
import { RecordedProvider } from '../../src/ai/recorded-provider.js';
import { DisabledProvider } from '../../src/ai/recorded-provider.js';
import type { AiProvider } from '../../src/ai/provider.js';

test('Golden Set: the recorded answers pass the validator and every code check (gate ≥ 90%)', async () => {
  const report = await runGoldenSet(new RecordedProvider(goldenRecordings(), templateOfSystem));
  const failed = report.results.filter((r) => !r.passed).map((r) => `${r.id}: ${r.status} ${r.problems.join(' | ')}`);
  assert.deepEqual(failed, []);
  assert.ok(report.rate >= GOLDEN_THRESHOLD);
  assert.equal(report.total, GOLDEN_SET.length);
  assert.ok(report.total >= 30, 'workflow, mapping, screen, clarification and repair cases');
  assert.deepEqual(report.results.filter((r) => r.attempts > 1).map((r) => r.id), ['L01', 'L02', 'S08']);
  const kinds = new Set(GOLDEN_SET.map((c) => c.kind));
  assert.deepEqual([...kinds].sort(), ['screen', 'workflow']);
  assert.ok(GOLDEN_SET.some((c) => /[ก-๙]/.test(c.request)) && GOLDEN_SET.some((c) => /^[\x20-\x7e]+$/.test(c.request)), 'Thai and English');
});

test('Golden Set: the harness fails a provider that does the wrong thing', async () => {
  // Answers with a well-formed Change Set that changes the wrong step every time.
  const sloppy: AiProvider = {
    name: 'sloppy',
    async complete() {
      return { output: { summary: 'x', ops: [{ op: 'update_node', id: 'a_request', set: { label: 'x' } }], assumptions: [], questions: [] }, model: 'x', usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const r = await runGoldenSet(sloppy);
  assert.ok(r.rate < GOLDEN_THRESHOLD, `rate ${r.rate}`);
  // Screen cases get a workflow Change Set: rejected by the schema, three times.
  const s01 = r.results.find((x) => x.id === 'S01')!;
  assert.equal(s01.status, 'invalid');
  assert.equal(s01.attempts, 3);

  const off = await runGoldenSet(new DisabledProvider());
  assert.equal(off.passed, 0);
  assert.ok(off.results.every((x) => x.status === 'unavailable'));
});
