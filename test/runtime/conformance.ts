/**
 * Backend-agnostic conformance suite for ExecutionBackend (ADR-001).
 *
 * It only uses the ExecutionBackend / ExecutionWorker interfaces plus a harness that can advance
 * time and drain the worker. Any replacement backend (e.g. Temporal) must pass the same suite.
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExecutionBackend, HandlerRegistry } from '../../src/runtime/backend.js';
import { ConflictError, ValidationError } from '../../src/engine/errors.js';
import type { WorkflowGraph } from '../../src/runtime/types.js';

export interface Harness {
  backend: ExecutionBackend;
  /** Run the worker until no due work is left. */
  drain(): Promise<void>;
  /** Move virtual time forward. */
  advance(ms: number): void;
  /** Handlers are looked up by name at run time; tests register their own. */
  handlers: HandlerRegistry;
}

/** Scenario A: team A -> team B -> team C approves. */
export const sequentialGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'a_submit', type: 'task', assignee: 'team_a' },
    { id: 'b_process', type: 'task', assignee: 'team_b' },
    { id: 'c_approve', type: 'task', assignee: 'team_c' },
    { id: 'decide', type: 'exclusive' },
    { id: 'approved', type: 'end', outcome: 'approved' },
    { id: 'rejected', type: 'end', outcome: 'rejected' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'a_submit' },
    { id: 'e2', from: 'a_submit', to: 'b_process' },
    { id: 'e3', from: 'b_process', to: 'c_approve' },
    { id: 'e4', from: 'c_approve', to: 'decide' },
    { id: 'e5', from: 'decide', to: 'approved', condition: { '==': [{ var: 'c_approve.decision' }, 'approve'] } },
    { id: 'e6', from: 'decide', to: 'b_process', condition: { '==': [{ var: 'c_approve.decision' }, 'return'] } },
    { id: 'e7', from: 'decide', to: 'rejected', default: true },
  ],
};

/** Scenario B: teams A and D work in parallel, C starts when both are done. */
export const parallelGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'split', type: 'parallel' },
    { id: 'a_work', type: 'task', assignee: 'team_a' },
    { id: 'd_work', type: 'task', assignee: 'team_d' },
    { id: 'join', type: 'join', policy: 'all' },
    { id: 'c_review', type: 'task', assignee: 'team_c' },
    { id: 'end', type: 'end', outcome: 'done' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'split' },
    { id: 'e2', from: 'split', to: 'a_work' },
    { id: 'e3', from: 'split', to: 'd_work' },
    { id: 'e4', from: 'a_work', to: 'join' },
    { id: 'e5', from: 'd_work', to: 'join' },
    { id: 'e6', from: 'join', to: 'c_review' },
    { id: 'e7', from: 'c_review', to: 'end' },
  ],
};

export function serviceGraph(handler: string, extra: Record<string, unknown> = {}): WorkflowGraph {
  return {
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'call', type: 'service', handler, maxAttempts: 3, backoffMs: 1000, ...extra } as never,
      { id: 'after', type: 'task' },
      { id: 'end', type: 'end' },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'call' },
      { id: 'e2', from: 'call', to: 'after' },
      { id: 'e3', from: 'after', to: 'end' },
    ],
  };
}

export const timerGraph: WorkflowGraph = {
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'wait', type: 'timer', durationMs: 60_000 },
    { id: 'after', type: 'task' },
    { id: 'end', type: 'end' },
  ],
  edges: [
    { id: 'e1', from: 'start', to: 'wait' },
    { id: 'e2', from: 'wait', to: 'after' },
    { id: 'e3', from: 'after', to: 'end' },
  ],
};

let seq = 0;
const key = (p: string) => `${p}-${Date.now()}-${++seq}`;

async function openTask(b: ExecutionBackend, instanceId: string, nodeId: string) {
  const t = (await b.listTasks(instanceId)).find((x) => x.nodeId === nodeId && x.status === 'open');
  assert.ok(t, `expected an open task at ${nodeId}`);
  return t;
}

export function conformance(name: string, h: () => Harness) {
  describe(`ExecutionBackend conformance: ${name}`, () => {
    test('rejects invalid graphs at publish time', async () => {
      const { backend } = h();
      const bad: WorkflowGraph = {
        nodes: [
          { id: 'start', type: 'start' },
          { id: 'x', type: 'exclusive' },
          { id: 'orphan', type: 'task' },
          { id: 'end', type: 'end' },
        ],
        edges: [
          { id: 'e1', from: 'start', to: 'x' },
          { id: 'e2', from: 'x', to: 'end', condition: true },
        ],
      };
      await assert.rejects(backend.publish(key('bad'), bad), (err: Error) => {
        assert.ok(err instanceof ValidationError);
        assert.match(err.message, /default edge/);
        assert.match(err.message, /unreachable/);
        return true;
      });
    });

    test('Scenario A: sequential flow with data passed along and a conditional return', async () => {
      const { backend } = h();
      const { definitionId } = await backend.publish(key('seq'), sequentialGraph);
      const inst = await backend.start(definitionId, { customer: 'C-1' }, 'alice', { businessKey: 'REQ-1' });
      assert.deepEqual(inst.activeNodes, ['a_submit']);

      await backend.completeTask((await openTask(backend, inst.id, 'a_submit')).id, 'alice', { files: ['doc.pdf'] });
      await backend.completeTask((await openTask(backend, inst.id, 'b_process')).id, 'bob', { result: 'ok' });
      await backend.completeTask((await openTask(backend, inst.id, 'c_approve')).id, 'carol', { decision: 'return' });
      // Returned to B for rework.
      assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['b_process']);
      await backend.completeTask((await openTask(backend, inst.id, 'b_process')).id, 'bob', { result: 'fixed' });
      await backend.completeTask((await openTask(backend, inst.id, 'c_approve')).id, 'carol', { decision: 'approve' });

      const done = await backend.getInstance(inst.id);
      assert.equal(done.status, 'completed');
      assert.equal(done.outcome, 'approved');
      assert.deepEqual(done.data.a_submit, { files: ['doc.pdf'] });
      assert.deepEqual(done.data.b_process, { result: 'fixed' });
      const types = (await backend.history(inst.id)).map((e) => e.type);
      assert.equal(types.filter((t) => t === 'task.completed').length, 5);
      assert.equal(types.at(-1), 'instance.completed');
    });

    test('Scenario B: join waits for both branches and C sees data from both', async () => {
      const { backend } = h();
      const { definitionId } = await backend.publish(key('par'), parallelGraph);
      const inst = await backend.start(definitionId, {}, 'alice');
      assert.deepEqual(inst.activeNodes, ['a_work', 'd_work']);

      await backend.completeTask((await openTask(backend, inst.id, 'a_work')).id, 'alice', { a: 1 });
      const mid = await backend.getInstance(inst.id);
      assert.deepEqual(mid.activeNodes, ['d_work', 'join']);
      assert.equal((await backend.listTasks(inst.id)).filter((t) => t.nodeId === 'c_review').length, 0);

      await backend.completeTask((await openTask(backend, inst.id, 'd_work')).id, 'dave', { d: 2 });
      const joined = await backend.getInstance(inst.id);
      assert.deepEqual(joined.activeNodes, ['c_review']);
      assert.deepEqual(joined.data.a_work, { a: 1 });
      assert.deepEqual(joined.data.d_work, { d: 2 });
    });

    test('concurrent completion of both parallel branches fires the join exactly once', async () => {
      const { backend } = h();
      const { definitionId } = await backend.publish(key('race'), parallelGraph);
      for (let i = 0; i < 10; i++) {
        const inst = await backend.start(definitionId, {}, 'alice');
        const a = await openTask(backend, inst.id, 'a_work');
        const d = await openTask(backend, inst.id, 'd_work');
        await Promise.all([
          backend.completeTask(a.id, 'alice', {}),
          backend.completeTask(d.id, 'dave', {}),
        ]);
        const c = (await backend.listTasks(inst.id)).filter((t) => t.nodeId === 'c_review');
        assert.equal(c.length, 1, 'exactly one task after the join');
        assert.equal((await backend.history(inst.id)).filter((e) => e.type === 'join.fired').length, 1);
      }
    });

    test('n_of_m join fires once n branches arrive and ignores late ones', async () => {
      const { backend } = h();
      const graph: WorkflowGraph = {
        nodes: [
          { id: 'start', type: 'start' },
          { id: 'split', type: 'parallel' },
          { id: 'x', type: 'task' },
          { id: 'y', type: 'task' },
          { id: 'z', type: 'task' },
          { id: 'join', type: 'join', policy: 'n_of_m', n: 2 },
          { id: 'next', type: 'task' },
          { id: 'end', type: 'end' },
        ],
        edges: [
          { id: 'e0', from: 'start', to: 'split' },
          { id: 'e1', from: 'split', to: 'x' },
          { id: 'e2', from: 'split', to: 'y' },
          { id: 'e3', from: 'split', to: 'z' },
          { id: 'e4', from: 'x', to: 'join' },
          { id: 'e5', from: 'y', to: 'join' },
          { id: 'e6', from: 'z', to: 'join' },
          { id: 'e7', from: 'join', to: 'next' },
          { id: 'e8', from: 'next', to: 'end' },
        ],
      };
      const { definitionId } = await backend.publish(key('nofm'), graph);
      const inst = await backend.start(definitionId, {}, 'u');
      await backend.completeTask((await openTask(backend, inst.id, 'x')).id, 'u', {});
      await backend.completeTask((await openTask(backend, inst.id, 'y')).id, 'u', {});
      assert.ok((await backend.getInstance(inst.id)).activeNodes.includes('next'));
      await backend.completeTask((await openTask(backend, inst.id, 'z')).id, 'u', {});
      assert.equal((await backend.listTasks(inst.id)).filter((t) => t.nodeId === 'next').length, 1);
    });

    test('AT-15: two users complete one task 50 times at once: exactly one succeeds, no duplicate events', async () => {
      const { backend } = h();
      const { definitionId } = await backend.publish(key('dup'), sequentialGraph);
      const inst = await backend.start(definitionId, {}, 'alice');
      const t = await openTask(backend, inst.id, 'a_submit');
      const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => backend.completeTask(t.id, i % 2 ? 'alice' : 'amy', { attempt: i })));
      assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
      for (const r of results) if (r.status === 'rejected') assert.ok(r.reason instanceof ConflictError, String(r.reason));
      assert.equal((await backend.listTasks(inst.id)).filter((x) => x.nodeId === 'b_process').length, 1);
      const events = await backend.history(inst.id);
      assert.equal(events.filter((e) => e.type === 'task.completed' && e.data.taskId === t.id).length, 1);
    });

    test('idempotency key: a retried start returns the same instance', async () => {
      const { backend } = h();
      const { definitionId } = await backend.publish(key('idem'), sequentialGraph);
      const k = key('start');
      const [x, y] = await Promise.all([
        backend.start(definitionId, { n: 1 }, 'alice', { idempotencyKey: k }),
        backend.start(definitionId, { n: 1 }, 'alice', { idempotencyKey: k }),
      ]);
      assert.equal(x.id, y.id);
    });

    test('durable timer fires only after its time', async () => {
      const harness = h();
      const { backend } = harness;
      const { definitionId } = await backend.publish(key('timer'), timerGraph);
      const inst = await backend.start(definitionId, {}, 'alice');
      await harness.drain();
      assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['wait']);
      harness.advance(59_000);
      await harness.drain();
      assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['wait']);
      harness.advance(1_000);
      await harness.drain();
      assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['after']);
    });

    test('service step: transient failures are retried with backoff, then succeed', async () => {
      const harness = h();
      const { backend } = harness;
      let calls = 0;
      harness.handlers.flaky = async () => {
        calls++;
        if (calls < 3) throw new Error('503 from network inventory');
        return { cables: 4 };
      };
      const { definitionId } = await backend.publish(key('svc'), serviceGraph('flaky'));
      const inst = await backend.start(definitionId, {}, 'alice');
      await harness.drain();
      assert.equal(calls, 1);
      harness.advance(1_000); // first backoff
      await harness.drain();
      assert.equal(calls, 2);
      harness.advance(1_999); // second backoff is 2 s
      await harness.drain();
      assert.equal(calls, 2);
      harness.advance(1);
      await harness.drain();
      assert.equal(calls, 3);
      const after = await backend.getInstance(inst.id);
      assert.deepEqual(after.activeNodes, ['after']);
      assert.deepEqual(after.data.call, { cables: 4 });
    });

    test('service step: retries exhausted raise an incident and the instance waits', async () => {
      const harness = h();
      const { backend } = harness;
      harness.handlers.down = async () => {
        throw new Error('connection refused');
      };
      const { definitionId } = await backend.publish(key('dead'), serviceGraph('down'));
      const inst = await backend.start(definitionId, {}, 'alice');
      for (let i = 0; i < 5; i++) {
        await harness.drain();
        harness.advance(10_000);
      }
      const incidents = await backend.listIncidents(inst.id);
      assert.equal(incidents.length, 1);
      assert.match(incidents[0]!.message, /connection refused/);
      const view = await backend.getInstance(inst.id);
      assert.equal(view.status, 'running');
      assert.deepEqual(view.activeNodes, ['call']);
    });

    test('service step timeout counts as a failed attempt', async () => {
      const harness = h();
      const { backend } = harness;
      harness.handlers.slow = (_input, ctx) =>
        new Promise((resolve) => {
          const t = setTimeout(() => resolve({}), 5_000);
          ctx.signal.addEventListener('abort', () => clearTimeout(t));
        });
      const { definitionId } = await backend.publish(key('slow'), serviceGraph('slow', { timeoutMs: 50, maxAttempts: 1 }));
      const inst = await backend.start(definitionId, {}, 'alice');
      await harness.drain();
      const incidents = await backend.listIncidents(inst.id);
      assert.equal(incidents.length, 1);
      assert.match(incidents[0]!.message, /timed out/);
    });

    test('SLA breach is flagged on the open task', async () => {
      const harness = h();
      const { backend } = harness;
      const graph: WorkflowGraph = {
        nodes: [
          { id: 'start', type: 'start' },
          { id: 'work', type: 'task', slaMs: 3_600_000 },
          { id: 'end', type: 'end' },
        ],
        edges: [
          { id: 'e1', from: 'start', to: 'work' },
          { id: 'e2', from: 'work', to: 'end' },
        ],
      };
      const { definitionId } = await backend.publish(key('sla'), graph);
      const inst = await backend.start(definitionId, {}, 'alice');
      harness.advance(3_600_000);
      await harness.drain();
      const t = await openTask(backend, inst.id, 'work');
      assert.equal(t.slaState, 'breached');
      assert.ok((await backend.history(inst.id)).some((e) => e.type === 'task.sla_breached'));
    });

    test('suspend blocks work, resume continues; cancel terminates everything', async () => {
      const harness = h();
      const { backend } = harness;
      const { definitionId } = await backend.publish(key('susp'), timerGraph);
      const inst = await backend.start(definitionId, {}, 'alice');
      await backend.suspend(inst.id, 'admin', 'waiting for customer');
      harness.advance(120_000);
      await harness.drain();
      assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['wait']);
      await backend.resume(inst.id, 'admin');
      await harness.drain();
      assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['after']);

      const cancelled = await backend.cancel(inst.id, 'admin', 'customer withdrew');
      assert.equal(cancelled.status, 'cancelled');
      assert.deepEqual(cancelled.activeNodes, []);
      assert.ok((await backend.listTasks(inst.id)).every((t) => t.status !== 'open'));
      await assert.rejects(backend.completeTask((await backend.listTasks(inst.id))[0]!.id, 'u', {}), ConflictError);
    });

    test('a running instance keeps its version when a new version is published', async () => {
      const { backend } = h();
      const k = key('ver');
      const v1 = await backend.publish(k, sequentialGraph);
      const inst = await backend.start(v1.definitionId, {}, 'alice');
      // V2 sends A's work straight to C (Scenario D).
      const v2graph: WorkflowGraph = {
        nodes: sequentialGraph.nodes.filter((n) => n.id !== 'b_process'),
        edges: [
          { id: 'e1', from: 'start', to: 'a_submit' },
          { id: 'e2', from: 'a_submit', to: 'c_approve' },
          ...sequentialGraph.edges.filter((e) => ['e4', 'e5', 'e7'].includes(e.id)),
          { id: 'e6', from: 'decide', to: 'a_submit', condition: { '==': [{ var: 'c_approve.decision' }, 'return'] } },
        ],
      };
      const v2 = await backend.publish(k, v2graph);
      assert.equal(v2.version, v1.version + 1);
      await backend.completeTask((await openTask(backend, inst.id, 'a_submit')).id, 'alice', {});
      assert.deepEqual((await backend.getInstance(inst.id)).activeNodes, ['b_process'], 'old instance still follows V1');
      const fresh = await backend.start(v2.definitionId, {}, 'alice');
      await backend.completeTask((await openTask(backend, fresh.id, 'a_submit')).id, 'alice', {});
      assert.deepEqual((await backend.getInstance(fresh.id)).activeNodes, ['c_approve'], 'new instance follows V2');
    });
  });
}
