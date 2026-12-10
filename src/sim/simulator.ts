/**
 * Simulation (Phase 5): run a workflow version, draft or published, end to end without touching
 * real work. It runs in a Sandbox (one transaction, always rolled back) on a virtual clock, with
 * mock users (a step is done "as" a team), mock APIs (connectors answer only from fixtures, or
 * from the case's own mocks), error injection and assertions. The same case run twice on the same
 * design gives the same report.
 */
import type { Db } from '../db/pool.js';
import { ValidationError } from '../engine/errors.js';
import { IntegrationError, IntegrationGateway } from '../integration/gateway.js';
import type { ServiceHandler } from '../runtime/backend.js';
import { ManualClock } from '../runtime/clock.js';
import { PgExecutionBackend, PgExecutionWorker } from '../runtime/pg-backend.js';
import type { WorkflowGraph } from '../runtime/types.js';
import type { ComponentRegistry } from '../ui/registry.js';
import { SubmissionRejected, TaskScreenService } from '../ui/task-screens.js';
import type { ScreenDefinition } from '../ui/types.js';
import { getPath } from '../data/mapping.js';
import { Sandbox } from './sandbox.js';

/** One answer of a mocked service step. `error` injects a failure instead. */
export interface MockSpec {
  body?: Record<string, unknown>;
  /** unavailable and timeout are retried by the engine; reject is final (an incident). */
  error?: 'unavailable' | 'timeout' | 'reject';
  /** How many calls get this answer (default 1). The last answer repeats. */
  times?: number;
}

export interface Expectation {
  status?: string;
  outcome?: string;
  /** Node ids with an open task, in any order. */
  openTasks?: string[];
  visited?: string[];
  notVisited?: string[];
  /** Path → expected value in the instance data. */
  data?: Record<string, unknown>;
  incidents?: number;
}

export type SimStep =
  | { do: 'complete'; node: string; as: string; data?: Record<string, unknown>; expectRejected?: boolean }
  | { do: 'event'; event: string; key: string; payload?: Record<string, unknown> }
  | { do: 'advance'; minutes?: number; hours?: number; days?: number }
  | ({ do: 'expect' } & Expectation);

export interface SimCase {
  name: string;
  input?: Record<string, unknown>;
  /** Handler name (as on the service node, e.g. "integration:permit.check") → answers. */
  mocks?: Record<string, MockSpec[]>;
  steps: SimStep[];
  /** Checked after the last step. */
  expect?: Expectation;
}

export interface StepResult { index: number; step: string; ok: boolean; message?: string }

export interface SimReport {
  case: string;
  passed: boolean;
  steps: StepResult[];
  status: string;
  outcome: string | null;
  visited: string[];
  openTasks: string[];
  incidents: string[];
  data: Record<string, unknown>;
  /** Simulated minutes from start to the end of the run. */
  elapsedMinutes: number;
  timeline: Array<{ type: string; node: string | null; actor: string }>;
}

const START = Date.UTC(2026, 5, 1, 2, 0); // a Monday, 09:00 in Bangkok

/** Shape check of a case, so a bad case is reported before anything runs. */
export function simCaseProblems(c: unknown): string[] {
  const p: string[] = [];
  const x = c as SimCase;
  if (!x || typeof x !== 'object') return ['a case must be an object'];
  if (typeof x.name !== 'string' || !x.name.trim()) p.push('name is required');
  if (!Array.isArray(x.steps)) p.push('steps must be a list');
  for (const [i, s] of (Array.isArray(x.steps) ? x.steps : []).entries()) {
    const at = `step ${i + 1}`;
    if (!s || typeof s !== 'object') { p.push(`${at}: must be an object`); continue; }
    if (s.do === 'complete') {
      if (typeof s.node !== 'string' || typeof s.as !== 'string') p.push(`${at}: complete needs node and as (a team)`);
    } else if (s.do === 'event') {
      if (typeof s.event !== 'string' || typeof s.key !== 'string') p.push(`${at}: event needs event and key`);
    } else if (s.do === 'advance') {
      if (![s.minutes, s.hours, s.days].some((v) => typeof v === 'number' && v > 0)) p.push(`${at}: advance needs minutes, hours or days`);
    } else if (s.do !== 'expect') p.push(`${at}: do must be complete, event, advance or expect`);
  }
  for (const [name, answers] of Object.entries(x.mocks ?? {})) {
    if (!Array.isArray(answers) || !answers.length) p.push(`mocks.${name}: must be a non-empty list`);
  }
  return p;
}

function mockHandler(name: string, answers: MockSpec[]): ServiceHandler {
  let i = 0;
  let used = 0;
  return async () => {
    const a = answers[Math.min(i, answers.length - 1)]!;
    if (++used >= (a.times ?? 1) && i < answers.length - 1) { i++; used = 0; }
    if (a.error === 'reject') throw new IntegrationError(`${name}: rejected (simulated)`, false, 400);
    if (a.error === 'unavailable') throw new IntegrationError(`${name}: unavailable (simulated)`, true, 503);
    if (a.error === 'timeout') throw new IntegrationError(`${name}: timed out (simulated)`, true);
    return a.body ?? {};
  };
}

export class Simulator {
  constructor(private readonly db: Db, private readonly registry: ComponentRegistry) {}

  /**
   * Runs one case on a graph with its screens (node id → screen). Nothing is kept: the sandbox is
   * rolled back whatever happens.
   */
  async run(key: string, graph: WorkflowGraph, screens: Map<string, ScreenDefinition>, c: SimCase): Promise<SimReport> {
    const problems = simCaseProblems(c);
    if (problems.length) throw new ValidationError(`invalid simulation case:\n- ${problems.join('\n- ')}`);
    const box = await Sandbox.open(this.db);
    try {
      return await this.runIn(box.db, key, graph, screens, c);
    } finally {
      await box.close();
    }
  }

  private async runIn(db: Db, key: string, graph: WorkflowGraph, screens: Map<string, ScreenDefinition>, c: SimCase): Promise<SimReport> {
    const clock = new ManualClock(START);
    const backend = new PgExecutionBackend(db, clock);
    const gateway = new IntegrationGateway(db, null, { mockOnly: true, now: () => clock.now().getTime() });
    const handlers: Record<string, ServiceHandler> = {};
    for (const n of graph.nodes) {
      if (n.type !== 'service') continue;
      const mocks = c.mocks?.[n.handler];
      if (mocks) handlers[n.handler] = mockHandler(n.handler, mocks);
      else if (!n.handler.startsWith('integration:')) {
        handlers[n.handler] = async () => { throw new IntegrationError(`no mock for "${n.handler}" in this case`, false); };
      }
    }
    const worker = new PgExecutionWorker(db, backend, handlers, { id: 'simulator', integration: gateway }, clock);
    const ui = new TaskScreenService(backend, this.registry);

    const { definitionId } = await backend.publish(`sim:${key}`, graph);
    for (const s of screens.values()) ui.bind(definitionId, s);
    const inst = await backend.start(definitionId, c.input ?? {}, 'sim:start');

    /** Runs due jobs; service retries waiting for their backoff are fast-forwarded, timers are not. */
    const drain = async () => {
      for (let round = 0; round < 200; round++) {
        if (await worker.runOnce()) continue;
        const next = await db.query<{ run_at: Date }>(
          `SELECT run_at FROM rt.jobs WHERE instance_id = $1 AND status = 'pending' AND kind = 'service' ORDER BY run_at LIMIT 1`, [inst.id]);
        if (!next.rowCount) return;
        clock.advance(Math.max(0, next.rows[0]!.run_at.getTime() - clock.now().getTime()));
      }
    };
    const state = async () => {
      const view = await backend.getInstance(inst.id);
      const tasks = await backend.listTasks(inst.id);
      const history = await backend.history(inst.id);
      const visited = ['start', ...history.filter((e) => e.type === 'edge.taken').map((e) => String(e.data.to))];
      return { view, tasks, history, visited: [...new Set(visited)] };
    };
    const check = async (e: Expectation): Promise<string[]> => {
      const s = await state();
      const out: string[] = [];
      if (e.status !== undefined && s.view.status !== e.status) out.push(`สถานะคือ ${s.view.status} ไม่ใช่ ${e.status}`);
      if (e.outcome !== undefined && (s.view as { outcome?: string | null }).outcome !== e.outcome) out.push(`ผลคือ ${(s.view as { outcome?: string | null }).outcome ?? '—'} ไม่ใช่ ${e.outcome}`);
      if (e.openTasks) {
        const open = s.tasks.filter((t) => t.status === 'open').map((t) => t.nodeId).sort();
        if (JSON.stringify(open) !== JSON.stringify([...e.openTasks].sort())) out.push(`งานที่เปิดอยู่คือ [${open.join(', ')}] ไม่ใช่ [${e.openTasks.join(', ')}]`);
      }
      for (const n of e.visited ?? []) if (!s.visited.includes(n)) out.push(`ไม่ได้ผ่านขั้นตอน ${n}`);
      for (const n of e.notVisited ?? []) if (s.visited.includes(n)) out.push(`ผ่านขั้นตอน ${n} ซึ่งไม่ควรผ่าน`);
      for (const [path, want] of Object.entries(e.data ?? {})) {
        const got = getPath(s.view.data as Record<string, unknown>, path);
        if (JSON.stringify(got) !== JSON.stringify(want)) out.push(`${path} คือ ${JSON.stringify(got) ?? 'ไม่มีค่า'} ไม่ใช่ ${JSON.stringify(want)}`);
      }
      if (e.incidents !== undefined) {
        const n = (await backend.listIncidents(inst.id)).length;
        if (n !== e.incidents) out.push(`มี Incident ${n} รายการ ไม่ใช่ ${e.incidents}`);
      }
      return out;
    };

    await drain();
    const steps: StepResult[] = [];
    let failed = false;
    for (const [i, step] of c.steps.entries()) {
      const label = step.do === 'complete' ? `${step.as} ทำ ${step.node}` : step.do === 'event' ? `เหตุการณ์ ${step.event}` : step.do === 'advance' ? 'เลื่อนเวลา' : 'ตรวจผล';
      if (failed) { steps.push({ index: i + 1, step: label, ok: false, message: 'ข้าม (ขั้นก่อนหน้าไม่ผ่าน)' }); continue; }
      let message: string | undefined;
      try {
        if (step.do === 'complete') {
          const task = (await backend.listTasks(inst.id)).find((t) => t.status === 'open' && t.nodeId === step.node);
          if (!task) message = `ไม่มีงานที่เปิดอยู่ที่ขั้นตอน ${step.node}`;
          else if (task.assigneeTeam && task.assigneeTeam !== step.as) message = `ขั้นตอน ${step.node} เป็นงานของ ${task.assigneeTeam} ไม่ใช่ ${step.as}`;
          else {
            try {
              if (screens.has(step.node)) await ui.submit(task.id, `sim:${step.as}`, step.as, step.data ?? {});
              else await backend.completeTask(task.id, `sim:${step.as}`, step.data ?? {});
              if (step.expectRejected) message = 'คาดว่าระบบจะไม่รับข้อมูลนี้ แต่ระบบรับ';
            } catch (err) {
              if (!(err instanceof SubmissionRejected)) throw err;
              if (!step.expectRejected) message = `ระบบไม่รับข้อมูล: ${err.errors.map((x) => `${x.path} (${x.code})`).join(', ')}`;
            }
          }
        } else if (step.do === 'event') {
          const moved = await backend.deliverEvent(step.event, step.key, step.payload ?? {}, 'sim:event');
          if (!moved.includes(inst.id)) message = `ไม่มีขั้นตอนที่รอ ${step.event} ด้วย key ${step.key}`;
        } else if (step.do === 'advance') {
          clock.advance(((step.days ?? 0) * 1440 + (step.hours ?? 0) * 60 + (step.minutes ?? 0)) * 60_000);
        } else {
          const bad = await check(step);
          if (bad.length) message = bad.join('; ');
        }
        await drain();
      } catch (err) {
        message = (err as Error).message;
      }
      steps.push({ index: i + 1, step: label, ok: !message, ...(message ? { message } : {}) });
      if (message) failed = true;
    }
    if (c.expect && !failed) {
      const bad = await check(c.expect);
      steps.push({ index: c.steps.length + 1, step: 'ตรวจผลสุดท้าย', ok: !bad.length, ...(bad.length ? { message: bad.join('; ') } : {}) });
      if (bad.length) failed = true;
    }
    const s = await state();
    return {
      case: c.name,
      passed: !failed,
      steps,
      status: s.view.status,
      outcome: (s.view as { outcome?: string | null }).outcome ?? null,
      visited: s.visited,
      openTasks: s.tasks.filter((t) => t.status === 'open').map((t) => t.nodeId),
      incidents: (await backend.listIncidents(inst.id)).map((x) => `${x.nodeId}: ${x.message}`),
      data: s.view.data as Record<string, unknown>,
      elapsedMinutes: Math.round((clock.now().getTime() - START) / 60_000),
      timeline: s.history.map((e) => ({ type: e.type, node: e.nodeId, actor: e.actor })),
    };
  }
}
