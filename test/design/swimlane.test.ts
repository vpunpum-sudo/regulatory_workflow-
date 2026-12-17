import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_TEAM, laneAt, laneOf, layoutSwimlanes, ranks, sides, spreadPaths, yesNo } from '../../web/src/swimlane.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';

// Hiring-style flow: request (A) -> plan (B) -> approve (C) -> decide -> yes: budget (B) / no: back to plan.
const graph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'a_request', type: 'task', assignee: 'team_a' },
    { id: 'b_plan', type: 'task', assignee: 'team_b' },
    { id: 'c_approve', type: 'task', assignee: 'team_c' },
    { id: 'decide', type: 'exclusive' },
    { id: 'notify', type: 'service', handler: 'mail' },
    { id: 'loose', type: 'task' },
    { id: 'end', type: 'end' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'a_request' },
    { id: 'e2', from: 'a_request', to: 'b_plan' },
    { id: 'e3', from: 'b_plan', to: 'c_approve' },
    { id: 'e4', from: 'c_approve', to: 'decide' },
    { id: 'e5', from: 'decide', to: 'notify', condition: { '==': [{ var: 'c_approve.decision' }, 'approved'] } },
    { id: 'e6', from: 'decide', to: 'b_plan', default: true },
    { id: 'e7', from: 'notify', to: 'end' },
  ],
};

test('swimlane: lanes follow the team of each human step; other steps join the step before them', () => {
  const lane = laneOf(graph.nodes, graph.edges);
  assert.equal(lane.get('a_request'), 'team_a');
  assert.equal(lane.get('start'), 'team_a', 'the start takes the lane of the step after it');
  assert.equal(lane.get('decide'), 'team_c', 'a decision sits with whoever just decided');
  assert.equal(lane.get('notify'), 'team_c');
  assert.equal(lane.get('end'), 'team_c');
  assert.equal(lane.get('loose'), NO_TEAM);
});

test('swimlane: rows go down the flow, loops are found and do not push steps down', () => {
  const { rank, back } = ranks(graph.nodes, graph.edges);
  assert.deepEqual(['start', 'a_request', 'b_plan', 'c_approve', 'decide', 'notify', 'end'].map((id) => rank.get(id)), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...back], ['e6']);
  // A path marked as a return is always drawn as going back.
  const withReturn = graph.edges.map((e) => (e.id === 'e6' ? { ...e, return: true } : e));
  assert.ok(ranks(graph.nodes, withReturn).back.has('e6'));
});

test('swimlane: layout puts lanes in flow order, no-team last, and never overlaps steps', () => {
  const l = layoutSwimlanes(graph.nodes, graph.edges);
  assert.deepEqual(l.lanes.map((x) => x.key), ['team_a', 'team_b', 'team_c', NO_TEAM]);
  const boxes = [...l.nodes.values()];
  for (const [i, a] of boxes.entries()) for (const b of boxes.slice(i + 1)) {
    const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
    assert.ok(apart, 'steps overlap');
  }
  for (const p of boxes) {
    const lane = l.lanes.find((x) => x.key === p.lane)!;
    assert.ok(p.x >= lane.x && p.x + p.w <= lane.x + lane.width, 'step outside its lane');
  }
  assert.equal(laneAt(l.lanes, l.lanes[1]!.x + 5)?.key, 'team_b');
  assert.equal(laneAt(l.lanes, -10), undefined);
  // Two steps of one lane on the same row sit side by side and widen the lane.
  const fork: WorkflowGraph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'p', type: 'parallel' }, { id: 'x', type: 'task', assignee: 't' }, { id: 'y', type: 'task', assignee: 't' }],
    edges: [{ id: 'a', from: 'start', to: 'p' }, { id: 'b', from: 'p', to: 'x' }, { id: 'c', from: 'p', to: 'y' }],
  };
  const f = layoutSwimlanes(fork.nodes, fork.edges);
  assert.equal(f.lanes.length, 1);
  assert.equal(f.nodes.get('x')!.y, f.nodes.get('y')!.y);
  assert.notEqual(f.nodes.get('x')!.x, f.nodes.get('y')!.x);
});

test('swimlane: arrows go down within a lane, across between lanes, and loops leave from the side', () => {
  const l = layoutSwimlanes(graph.nodes, graph.edges);
  const p = (id: string) => l.nodes.get(id)!;
  assert.deepEqual(sides(p('decide'), p('notify'), false), { source: 'b', target: 't' });
  assert.deepEqual(sides(p('a_request'), p('b_plan'), false), { source: 'r', target: 't' });
  assert.deepEqual(sides(p('decide'), p('b_plan'), true), { source: 'l', target: 'r' });
});

test('swimlane: a path never leaves sideways along a row where another step is in the way', () => {
  const fan: WorkflowGraph = {
    nodes: [{ id: 'start', type: 'start' }, { id: 'p', type: 'parallel' }, { id: 't1', type: 'task', assignee: 't' }, { id: 't2', type: 'task', assignee: 't' },
      { id: 't3', type: 'task', assignee: 't' }, { id: 'j', type: 'join', policy: 'all' }, { id: 'end', type: 'end' }],
    edges: [{ id: 'a', from: 'start', to: 'p' }, { id: 'b', from: 'p', to: 't1' }, { id: 'c', from: 'p', to: 't2' }, { id: 'd', from: 'p', to: 't3' },
      { id: 'e', from: 't1', to: 'j' }, { id: 'f', from: 't2', to: 'j' }, { id: 'g', from: 't3', to: 'j' }, { id: 'h', from: 'j', to: 'end' }],
  };
  const l = layoutSwimlanes(fan.nodes, fan.edges);
  const all = [...l.nodes.values()];
  const p = (id: string) => l.nodes.get(id)!;
  assert.deepEqual(sides(p('t2'), p('j'), false, all), { source: 'b', target: 'r' });
  assert.deepEqual(sides(p('t3'), p('j'), false, all), { source: 'b', target: 'r' });
  // The fan-out itself has nothing in the way, so it still leaves by the side.
  assert.deepEqual(sides(p('p'), p('t3'), false, all), { source: 'r', target: 't' });
});

test('swimlane: paths sharing a side are spread so they do not draw as one line', () => {
  const fan: WorkflowGraph = {
    nodes: [{ id: 'p', type: 'parallel' }, { id: 't1', type: 'task', assignee: 't' }, { id: 't2', type: 'task', assignee: 't' }, { id: 't3', type: 'task', assignee: 't' }],
    edges: [{ id: 'b', from: 'p', to: 't1' }, { id: 'c', from: 'p', to: 't2' }, { id: 'd', from: 'p', to: 't3' }],
  };
  const l = layoutSwimlanes(fan.nodes, fan.edges);
  const all = [...l.nodes.values()];
  const routed = fan.edges.map((e) => ({ id: e.id, from: e.from, to: e.to, ...sides(l.nodes.get(e.from)!, l.nodes.get(e.to)!, false, all) }));
  const s = spreadPaths(routed, l.nodes);
  assert.equal(s.get('b')!.s, 0, 'the one leaving by the bottom is alone');
  assert.ok(s.get('d')!.s < s.get('c')!.s, 'the farther target runs higher, so the paths do not cross');
});

test('swimlane: a decision with one condition and a default reads Yes / No', () => {
  const yn = yesNo(graph.edges, new Set(['decide']));
  assert.equal(yn.get('e5'), 'yes');
  assert.equal(yn.get('e6'), 'no');
  // Three ways out, or two conditions: keep the condition text instead.
  const three = [...graph.edges, { id: 'e8', from: 'decide', to: 'end', condition: true }];
  assert.equal(yesNo(three, new Set(['decide'])).size, 0);
});

test('swimlane: a lane with notes gets a note column, each note level with its step', () => {
  const plain = layoutSwimlanes(graph.nodes, graph.edges);
  const l = layoutSwimlanes(graph.nodes, graph.edges, new Set(['b_plan', 'gone']));
  const lane = l.lanes.find((x) => x.key === 'team_b')!;
  assert.ok(lane.width > plain.lanes.find((x) => x.key === 'team_b')!.width);
  assert.equal(l.lanes.find((x) => x.key === 'team_a')!.width, plain.lanes.find((x) => x.key === 'team_a')!.width);
  const note = l.notes.get('b_plan')!;
  const step = l.nodes.get('b_plan')!;
  assert.ok(note.x > step.x + step.w && note.x < lane.x + lane.width, 'note sits right of the step, inside its lane');
  assert.ok(Math.abs(note.y + 36 - (step.y + step.h / 2)) < 1);
  assert.equal(l.notes.has('gone'), false, 'a note of a removed step is not drawn');
});
