import { test } from 'node:test';
import assert from 'node:assert/strict';
import { align, distribute, type Box } from '../../web/src/align.js';
import { searchSteps } from '../../web/src/search.js';

const boxes: Box[] = [
  { id: 'a', x: 0, y: 0, w: 100, h: 40 },
  { id: 'b', x: 150, y: 30, w: 60, h: 40 },
  { id: 'c', x: 500, y: 100, w: 100, h: 60 },
];

test('align puts steps on a common edge or centre line', () => {
  assert.deepEqual([...align(boxes, 'left')], [['b', { x: 0, y: 30 }], ['c', { x: 0, y: 100 }]]);
  assert.deepEqual([...align(boxes, 'right')].map(([id, p]) => [id, p.x]), [['a', 500], ['b', 540]]);
  assert.deepEqual([...align(boxes, 'center')].map(([id, p]) => [id, p.x]), [['a', 250], ['b', 270], ['c', 250]]);
  assert.deepEqual([...align(boxes, 'top')].map(([id, p]) => [id, p.y]), [['b', 0], ['c', 0]]);
  assert.deepEqual([...align(boxes, 'bottom')].map(([id, p]) => [id, p.y]), [['a', 120], ['b', 120]]);
  assert.deepEqual([...align(boxes, 'middle')].map(([id, p]) => [id, p.y]), [['a', 60], ['b', 60], ['c', 50]]);
  assert.equal(align([boxes[0]!], 'left').size, 0, 'one step has nothing to align with');
});

test('distribute makes the gaps equal and leaves the outer steps where they are', () => {
  const moves = distribute(boxes, 'x');
  // span 0..600, widths 100+60+100, two gaps of 170
  assert.deepEqual([...moves], [['b', { x: 270, y: 30 }]]);
  assert.equal(distribute(boxes.slice(0, 2), 'x').size, 0, 'needs three steps');
  const rows = distribute([{ id: 'p', x: 0, y: 300, w: 10, h: 20 }, { id: 'q', x: 0, y: 0, w: 10, h: 20 }, { id: 'r', x: 0, y: 40, w: 10, h: 20 }], 'y');
  assert.deepEqual([...rows], [['r', { x: 0, y: 150 }]]);
});

test('search finds steps by id, name, team, handler or note, all words together', () => {
  const nodes = [
    { id: 'start', type: 'start' as const },
    { id: 'review_1', type: 'task' as const, label: 'ตรวจเอกสาร', assignee: 'team_legal' },
    { id: 'notify_1', type: 'notify' as const, team: 'team_legal', label: 'แจ้งผล' },
    { id: 'push', type: 'service' as const, handler: 'integration:crm.update' },
  ];
  assert.deepEqual(searchSteps(nodes, {}, 'LEGAL'), ['review_1', 'notify_1']);
  assert.deepEqual(searchSteps(nodes, {}, 'legal แจ้ง'), ['notify_1']);
  assert.deepEqual(searchSteps(nodes, {}, 'crm'), ['push']);
  assert.deepEqual(searchSteps(nodes, { start: 'ยื่นคำขอ' }, 'คำขอ'), ['start']);
  assert.deepEqual(searchSteps(nodes, {}, '  '), []);
});
