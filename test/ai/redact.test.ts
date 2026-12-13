import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact, redactJson } from '../../src/ai/redact.js';

test('personal data in text is masked, ordinary words are not', () => {
  const r = redact('ส่งให้ นายสมชาย? ไม่ใช่ นาย สมชาย ใจดี โทร 081-234-5678 บัตร 4111 1111 1111 1111 mail a@b.co Mr. John Smith');
  assert.match(r.text, /\[PERSON\]/);
  assert.ok(!r.text.includes('สมชาย ใจดี') && !r.text.includes('4111') && !r.text.includes('081-234') && !r.text.includes('a@b.co') && !r.text.includes('John'));
  assert.equal(r.counts.card, 1);
  assert.equal(r.counts.phone, 1);
  assert.equal(r.counts.email, 1);
  // Words that only start like a title stay as they are.
  const plain = redact('นายจ้างตรวจคุณสมบัติ นายช่างรับงาน เลขที่ 1234567890123456');
  assert.equal(plain.text, 'นายจ้างตรวจคุณสมบัติ นายช่างรับงาน เลขที่ 1234567890123456');
});

test('redactJson masks values but keeps keys and the original', () => {
  const doc = { graph: { nodes: [{ id: 'a', label: 'แจ้ง คุณ สมหญิง ที่ mail: x@y.com' }] }, n: 3 };
  const r = redactJson(doc);
  assert.equal(r.value.graph.nodes[0]!.id, 'a');
  assert.ok(!JSON.stringify(r.value).includes('x@y.com') && !JSON.stringify(r.value).includes('สมหญิง'));
  assert.equal(r.value.n, 3);
  assert.deepEqual(r.counts, { email: 1, person: 1 });
  assert.ok(JSON.stringify(doc).includes('x@y.com'), 'the input is not modified');
});
