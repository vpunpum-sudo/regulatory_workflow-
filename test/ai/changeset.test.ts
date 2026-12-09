import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { applyChangeSet, checkChangeSet, describeDiff, diffGraphs, graphHash, modelSchema, type ChangeSet } from '../../src/ai/changeset.js';
import { redact } from '../../src/ai/redact.js';
import { addRejectLoop, addSlaAndNotify, baseGraph, invalidCases } from './fixtures.js';

describe('POC-3 Change Set', () => {
  test('golden change sets apply, produce a valid graph and a readable diff', () => {
    const before = graphHash(baseGraph);
    const g = applyChangeSet(baseGraph, addRejectLoop);
    assert.equal(graphHash(baseGraph), before, 'base graph untouched');
    const d = diffGraphs(baseGraph, g);
    assert.deepEqual(d.addedNodes.map((n) => n.id), ['c_decision']);
    assert.deepEqual(d.removedEdges.map((e) => e.id), ['e4']);
    assert.deepEqual(d.addedEdges.map((e) => e.id), ['e4a', 'e5', 'e6']);
    assert.deepEqual(g.edges.find((e) => e.id === 'e5')?.condition, { '==': [{ var: 'c_approve.decision' }, 'rejected'] });
    assert.ok(describeDiff(d).includes('+ เพิ่มเส้นทาง e5: c_decision → b_design (มีเงื่อนไข)'));

    const g2 = applyChangeSet(baseGraph, addSlaAndNotify);
    const d2 = diffGraphs(baseGraph, g2);
    assert.deepEqual(d2.changedNodes.map((c) => c.id), ['b_design']);
    assert.deepEqual(d2.changedEdges.map((c) => [c.id, c.after.to]), [['e4', 'notify_customer']]);
    assert.deepEqual(describeDiff(d2).filter((l) => l.startsWith('~')), ['~ แก้ไขขั้นตอน b_design: slaMs', '~ แก้ไขเส้นทาง e4: to']);
  });

  for (const c of invalidCases) {
    test(`rejected: ${c.name}`, () => {
      assert.throws(() => applyChangeSet(baseGraph, c.value as ChangeSet), (err: Error) => {
        assert.match(err.message, c.expect);
        return true;
      });
    });
  }

  test('schema errors are listed for the reviewer', () => {
    assert.deepEqual(checkChangeSet(addRejectLoop), []);
    assert.ok(checkChangeSet({ summary: 1, ops: 'x' }).length >= 3);
  });

  test('schema sent to the model keeps structure but drops numeric bounds', () => {
    const s = JSON.stringify(modelSchema());
    assert.ok(!s.includes('"minimum"'));
    assert.ok(s.includes('"additionalProperties":false'));
    assert.ok(!s.includes('oneOf'));
  });
});

describe('POC-3 redaction', () => {
  test('personal data and secrets are masked before leaving the platform', () => {
    const r = redact('ติดต่อ somchai@example.co.th โทร 081-234-5678 หรือ 02 123 4567 เลขบัตร 1-1037-02345-67-8 key=sk-test1234567890abcdefXYZ และ api_key: abc123');
    assert.equal(r.text, 'ติดต่อ [EMAIL] โทร [PHONE] หรือ [PHONE] เลขบัตร [NATIONAL_ID] key=[SECRET] และ [SECRET]');
    assert.deepEqual(r.counts, { secret: 2, email: 1, national_id: 1, phone: 2 });
  });

  test('ordinary workflow text is left alone', () => {
    const text = 'ถ้าทีม C ไม่อนุมัติ ให้ส่งกลับทีม B ภายใน 3 วัน งบไม่เกิน 1500000 บาท';
    assert.deepEqual(redact(text), { text, counts: {} });
  });
});
