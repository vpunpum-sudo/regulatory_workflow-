import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copySelection, pasteClip } from '../../web/src/clipboard.js';
import { toFlow, type WorkflowBody } from '../../web/src/graph.js';

const body: WorkflowBody = {
  graph: {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'review', type: 'task', label: 'Review', assignee: 'team_a' },
      { id: 'gate', type: 'exclusive' },
      { id: 'fix', type: 'task', label: 'Fix' },
      { id: 'end', type: 'end' },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'review' },
      { id: 'e2', from: 'review', to: 'gate' },
      { id: 'e3', from: 'gate', to: 'fix', condition: { '==': [{ var: 'review.ok' }, false] } },
      { id: 'e4', from: 'gate', to: 'end', default: true },
      { id: 'e5', from: 'fix', to: 'review', return: true },
    ],
  },
  layout: { review: { x: 100, y: 100 }, gate: { x: 300, y: 100 }, fix: { x: 300, y: 250 } },
};

test('copy keeps the selected steps and the paths between them, never the start', () => {
  const { nodes, edges } = toFlow(body);
  const clip = copySelection(nodes, edges, new Set(['start', 'review', 'gate', 'fix']), { review: 'note' }, { review: 'scr_review' });
  assert.deepEqual(clip.nodes.map((n) => n.node.id), ['review', 'gate', 'fix']);
  assert.deepEqual(clip.edges.map((e) => e.id), ['e2', 'e3', 'e5'], 'paths to start and end are left behind');
  assert.equal(clip.nodes[0]!.note, 'note');
  assert.equal(clip.nodes[0]!.screen, 'scr_review');
  assert.equal(copySelection(nodes, edges, new Set(['start']), {}, {}).nodes.length, 0);
});

test('paste gives new ids, moves the copy, rewires paths and keeps their rules', () => {
  const { nodes, edges } = toFlow(body);
  const clip = copySelection(nodes, edges, new Set(['review', 'gate', 'fix']), { review: 'note' }, { review: 'scr_review' });
  const p = pasteClip(clip, nodes.map((n) => n.id), edges.map((e) => e.id), { x: 40, y: 40 });
  assert.deepEqual(p.nodes.map((n) => n.id), ['review_1', 'gate_1', 'fix_1']);
  assert.deepEqual(p.nodes[0]!.position, { x: 140, y: 140 });
  assert.equal(p.nodes[0]!.data.node.id, 'review_1');
  assert.ok(p.nodes.every((n) => n.selected));
  assert.deepEqual(p.edges.map((e) => [e.id, e.source, e.target]), [['e_1', 'review_1', 'gate_1'], ['e_2', 'gate_1', 'fix_1'], ['e_3', 'fix_1', 'review_1']]);
  assert.deepEqual(p.edges[1]!.data!.edge.condition, { '==': [{ var: 'review.ok' }, false] });
  assert.equal(p.edges[2]!.data!.edge.return, true);
  assert.deepEqual(p.notes, { review_1: 'note' });
  assert.deepEqual(p.screens, { review_1: 'scr_review' });
  // The original is untouched, and a second paste does not reuse the first one's ids.
  assert.equal((nodes.find((n) => n.id === 'review')!.data.node as { id: string }).id, 'review');
  const again = pasteClip(clip, [...nodes.map((n) => n.id), ...p.nodes.map((n) => n.id)], [...edges.map((e) => e.id), ...p.edges.map((e) => e.id)], { x: 80, y: 80 });
  assert.deepEqual(again.nodes.map((n) => n.id), ['review_2', 'gate_2', 'fix_2']);
});
