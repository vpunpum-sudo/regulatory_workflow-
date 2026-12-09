/**
 * Property-based test of the engine (Phase 2, R2): random well-formed workflows built from
 * sequences, parallel split/join and exclusive choices, with tasks, flaky service steps and timers.
 * For every generated workflow and route, the instance must complete, run exactly the tasks a
 * simple reference model predicts (each once), and leave nothing open.
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import type { Db } from '../../src/db/pool.js';
import { validateGraph } from '../../src/runtime/definition.js';
import { ManualClock } from '../../src/runtime/clock.js';
import { PgExecutionBackend, PgExecutionWorker } from '../../src/runtime/pg-backend.js';
import type { WorkflowEdge, WorkflowGraph, WorkflowNode } from '../../src/runtime/types.js';
import { freshDb } from '../helpers.js';

type Block =
  | { k: 'task' }
  | { k: 'service'; flaky: boolean }
  | { k: 'timer' }
  | { k: 'par'; branches: Block[][] }
  | { k: 'xor'; branches: Block[][] };

const { seq } = fc.letrec<{ seq: Block[]; block: Block }>((tie) => ({
  seq: fc.array(tie('block'), { minLength: 1, maxLength: 3 }),
  block: fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    fc.constant<Block>({ k: 'task' }),
    fc.boolean().map<Block>((flaky) => ({ k: 'service', flaky })),
    fc.constant<Block>({ k: 'timer' }),
    fc.array(tie('seq'), { minLength: 2, maxLength: 3 }).map<Block>((branches) => ({ k: 'par', branches })),
    fc.array(tie('seq'), { minLength: 2, maxLength: 3 }).map<Block>((branches) => ({ k: 'xor', branches })),
  ),
}));

interface Open { from: string; condition?: WorkflowEdge['condition']; default?: boolean }

/** Compiles blocks to a graph. Returns the graph and, for a route value, the tasks that must run. */
function compile(blocks: Block[]) {
  const nodes: WorkflowNode[] = [{ id: 'start', type: 'start' }];
  const edges: WorkflowEdge[] = [];
  let n = 0;
  const id = (p: string) => `${p}_${++n}`;
  const connect = (ends: Open[], to: string) => {
    for (const e of ends) edges.push({ id: `e_${edges.length + 1}`, from: e.from, to, ...(e.condition ? { condition: e.condition } : {}), ...(e.default ? { default: true } : {}) });
  };
  const flaky = new Set<string>();
  const compileSeq = (bs: Block[], ends: Open[]): Open[] => {
    for (const b of bs) ends = compileBlock(b, ends);
    return ends;
  };
  const compileBlock = (b: Block, ends: Open[]): Open[] => {
    switch (b.k) {
      case 'task': case 'timer': case 'service': {
        const nid = id(b.k);
        nodes.push(
          b.k === 'task' ? { id: nid, type: 'task' }
            : b.k === 'timer' ? { id: nid, type: 'timer', durationMs: 60_000 }
              : { id: nid, type: 'service', handler: 'svc', maxAttempts: 3, backoffMs: 1_000 },
        );
        if (b.k === 'service' && b.flaky) flaky.add(nid);
        connect(ends, nid);
        return [{ from: nid }];
      }
      case 'par': {
        const split = id('split');
        const join = id('join');
        nodes.push({ id: split, type: 'parallel' }, { id: join, type: 'join', policy: 'all' });
        connect(ends, split);
        for (const br of b.branches) connect(compileSeq(br, [{ from: split }]), join);
        return [{ from: join }];
      }
      case 'xor': {
        const x = id('xor');
        nodes.push({ id: x, type: 'exclusive' });
        connect(ends, x);
        const merge = id('merge');
        nodes.push({ id: merge, type: 'exclusive' });
        const size = b.branches.length;
        connect(b.branches.flatMap((br, i) =>
          compileSeq(br, [i === size - 1 ? { from: x, default: true } : { from: x, condition: { '==': [{ '%': [{ var: 'input.route' }, size] }, i] } }]),
        ), merge);
        return [{ from: merge, default: true }];
      }
    }
  };
  const ends = compileSeq(blocks, [{ from: 'start' }]);
  nodes.push({ id: 'end', type: 'end', outcome: 'done' });
  connect(ends, 'end');
  return { graph: { nodes, edges } as WorkflowGraph, flaky };
}

/** Reference model: which task nodes run for a route value. Node ids follow the same numbering as compile(). */
function expectedTasks(blocks: Block[], route: number): string[] {
  let n = 0;
  const out: string[] = [];
  const walkSeq = (bs: Block[], live: boolean) => bs.forEach((b) => walk(b, live));
  const walk = (b: Block, live: boolean) => {
    switch (b.k) {
      case 'task': { const nid = `task_${++n}`; if (live) out.push(nid); return; }
      case 'timer': case 'service': n++; return;
      case 'par': n += 2; b.branches.forEach((br) => walkSeq(br, live)); return;
      case 'xor': {
        n += 2;
        const chosen = route % b.branches.length;
        b.branches.forEach((br, i) => walkSeq(br, live && i === chosen));
      }
    }
  };
  walkSeq(blocks, true);
  return out.sort();
}

let db: Db;
before(async () => { db = await freshDb(); });
after(async () => { await db.end(); });

test('random workflows complete and run exactly the predicted tasks', async () => {
  const clock = new ManualClock();
  const backend = new PgExecutionBackend(db, clock);
  const flakyNodes = new Set<string>();
  const worker = new PgExecutionWorker(db, backend, {
    svc: async (_input, ctx) => {
      if (flakyNodes.has(ctx.nodeId) && ctx.attempt === 1) throw new Error('transient failure');
      return { ok: true };
    },
  }, { id: 'prop-worker', leaseMs: 600_000 }, clock);
  const drain = async () => {
    for (let i = 0; i < 200; i++) if ((await worker.runOnce()) === 0) return;
    throw new Error('worker did not settle');
  };
  let runs = 0;

  const result = await fc.check(
    fc.asyncProperty(seq, fc.nat(5), async (blocks, route) => {
      const { graph, flaky } = compile(blocks);
      validateGraph(graph);
      flaky.forEach((f) => flakyNodes.add(f));
      const { definitionId } = await backend.publish(`prop_${++runs}`, graph);
      const inst = await backend.start(definitionId, { route }, 'prop');

      for (let step = 0; step < 100; step++) {
        const view = await backend.getInstance(inst.id);
        if (view.status !== 'running') break;
        for (const t of (await backend.listTasks(inst.id)).filter((t) => t.status === 'open')) {
          await backend.completeTask(t.id, 'prop', { done: true });
        }
        await drain();
        clock.advance(120_000);
        await drain();
      }

      const final = await backend.getInstance(inst.id);
      assert.equal(final.status, 'completed', `instance ${final.status}: ${JSON.stringify(graph)}`);
      assert.deepEqual(final.activeNodes, []);
      const tasks = await backend.listTasks(inst.id);
      assert.ok(tasks.every((t) => t.status === 'completed'));
      assert.deepEqual(tasks.map((t) => t.nodeId).sort(), expectedTasks(blocks, route));
      assert.deepEqual(await backend.listIncidents(inst.id), []);
    }),
    { numRuns: Number(process.env.PROPERTY_RUNS ?? 60), seed: process.env.PROPERTY_SEED ? Number(process.env.PROPERTY_SEED) : undefined },
  );
  // Report the underlying failure with the shrunk counterexample, not only fast-check's summary.
  if (result.failed) {
    throw new Error(`seed ${result.seed}, counterexample ${JSON.stringify(result.counterexample)}:\n${(result.errorInstance as Error)?.message}`);
  }
});

test('design time rejects a join that waits on alternative branches of one exclusive choice', () => {
  // The shape the property test first produced: it would hang forever at run time.
  const bad: WorkflowGraph = {
    nodes: [
      { id: 'start', type: 'start' }, { id: 'split', type: 'parallel' }, { id: 'a', type: 'task' },
      { id: 'x', type: 'exclusive' }, { id: 'b1', type: 'task' }, { id: 'b2', type: 'task' },
      { id: 'join', type: 'join', policy: 'all' }, { id: 'end', type: 'end' },
    ],
    edges: [
      { id: 'e1', from: 'start', to: 'split' }, { id: 'e2', from: 'split', to: 'a' }, { id: 'e3', from: 'split', to: 'x' },
      { id: 'e4', from: 'x', to: 'b1', condition: { '==': [{ var: 'input.k' }, 1] } }, { id: 'e5', from: 'x', to: 'b2', default: true },
      { id: 'e6', from: 'a', to: 'join' }, { id: 'e7', from: 'b1', to: 'join' }, { id: 'e8', from: 'b2', to: 'join' },
      { id: 'e9', from: 'join', to: 'end' },
    ],
  };
  assert.throws(() => validateGraph(bad), /alternative branches of exclusive "x"; merge them before the join/);
  const fixed: WorkflowGraph = {
    nodes: [...bad.nodes, { id: 'm', type: 'exclusive' }],
    edges: [
      ...bad.edges.filter((e) => !['e7', 'e8'].includes(e.id)),
      { id: 'e7', from: 'b1', to: 'm' }, { id: 'e8', from: 'b2', to: 'm' }, { id: 'e10', from: 'm', to: 'join', default: true },
    ],
  };
  validateGraph(fixed);
});
