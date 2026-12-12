import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UndoHistory } from '../../web/src/history.js';
import { layeredPositions } from '../../web/src/swimlane.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';

test('undo history: back and forth, a new edit drops the redo steps, no-op edits are not steps', () => {
  const h = new UndoHistory('a');
  assert.equal(h.canUndo, false);
  assert.equal(h.record('a'), false);
  h.record('b');
  h.record('c');
  assert.equal(h.undo(), 'b');
  assert.equal(h.undo(), 'a');
  assert.equal(h.undo(), null);
  assert.equal(h.redo(), 'b');
  h.record('x');
  assert.equal(h.canRedo, false);
  assert.equal(h.undo(), 'b');
  h.reset('z');
  assert.equal(h.canUndo || h.canRedo, false);
  assert.equal(h.state, 'z');
  const small = new UndoHistory('0', 2);
  for (const s of ['1', '2', '3']) small.record(s);
  assert.equal(small.undo(), '2');
  assert.equal(small.undo(), '1');
  assert.equal(small.undo(), null, 'only the last steps are kept');
});

test('auto layout (free view): columns follow the flow, branches stack, nothing overlaps', () => {
  const g: WorkflowGraph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'd', type: 'exclusive' }, { id: 'x', type: 'task' }, { id: 'y', type: 'task' }, { id: 'end', type: 'end' }],
    edges: [
      { id: '1', from: 'start', to: 'd' }, { id: '2', from: 'd', to: 'x' }, { id: '3', from: 'd', to: 'y' },
      { id: '4', from: 'x', to: 'end' }, { id: '5', from: 'y', to: 'end' }, { id: '6', from: 'y', to: 'start', return: true },
    ],
  };
  const p = layeredPositions(g.nodes, g.edges);
  assert.ok(p.start!.x < p.d!.x && p.d!.x < p.x!.x && p.x!.x < p.end!.x);
  assert.equal(p.x!.x, p.y!.x);
  assert.notEqual(p.x!.y, p.y!.y);
  assert.equal(new Set(Object.values(p).map((q) => `${q.x},${q.y}`)).size, 5);
});
