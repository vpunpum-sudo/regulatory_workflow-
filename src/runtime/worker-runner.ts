import type { ExecutionWorker } from './backend.js';

/**
 * Long-running loop around an ExecutionWorker (Phase 2: production-grade worker).
 * - Polls while there is work; sleeps `idleMs` when a pass finds nothing; backs off on errors.
 * - `stop()` asks the loop to finish the batch in hand and resolves when it has; no job is cut
 *   off mid-way by a planned shutdown. (A crash is handled by job leases, see POC-1.)
 * - Keeps counters that the process exposes as metrics.
 */

export interface RunnerOptions {
  idleMs?: number;
  /** First delay after an error; doubles up to maxErrorBackoffMs. */
  errorBackoffMs?: number;
  maxErrorBackoffMs?: number;
  onError?: (err: unknown) => void;
}

export interface RunnerMetrics {
  passes: number;
  jobsHandled: number;
  errors: number;
  consecutiveErrors: number;
  lastPassAt: string | null;
  running: boolean;
}

export class WorkerRunner {
  private readonly idleMs: number;
  private readonly errorBackoffMs: number;
  private readonly maxErrorBackoffMs: number;
  private stopping = false;
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  readonly metrics: RunnerMetrics = { passes: 0, jobsHandled: 0, errors: 0, consecutiveErrors: 0, lastPassAt: null, running: false };

  constructor(private readonly worker: ExecutionWorker, private readonly opts: RunnerOptions = {}) {
    this.idleMs = opts.idleMs ?? 500;
    this.errorBackoffMs = opts.errorBackoffMs ?? 1_000;
    this.maxErrorBackoffMs = opts.maxErrorBackoffMs ?? 30_000;
  }

  start(): void {
    if (this.loop) throw new Error('runner already started');
    this.stopping = false;
    this.metrics.running = true;
    this.loop = this.run().finally(() => {
      this.metrics.running = false;
    });
  }

  /** Graceful stop: finishes the current pass, then resolves. */
  async stop(): Promise<void> {
    this.stopping = true;
    this.wake?.();
    await this.loop;
    this.loop = null;
  }

  /** Ends an idle sleep early, e.g. when new work was just committed. */
  poke(): void {
    this.wake?.();
  }

  private async run(): Promise<void> {
    while (!this.stopping) {
      let delay = 0;
      try {
        const handled = await this.worker.runOnce();
        this.metrics.passes++;
        this.metrics.jobsHandled += handled;
        this.metrics.consecutiveErrors = 0;
        this.metrics.lastPassAt = new Date().toISOString();
        if (handled === 0) delay = this.idleMs;
      } catch (err) {
        this.metrics.errors++;
        this.metrics.consecutiveErrors++;
        this.opts.onError?.(err);
        delay = Math.min(this.errorBackoffMs * 2 ** (this.metrics.consecutiveErrors - 1), this.maxErrorBackoffMs);
      }
      if (delay > 0 && !this.stopping) await this.sleep(delay);
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        resolve();
      }
      this.wake = () => {
        this.wake = null;
        done();
      };
    });
  }
}

/** Metrics in Prometheus text format, for a /metrics endpoint. */
export function prometheusText(m: RunnerMetrics, labels: Record<string, string> = {}): string {
  const l = Object.entries(labels).map(([k, v]) => `${k}="${v.replace(/["\\\n]/g, '_')}"`).join(',');
  const s = l ? `{${l}}` : '';
  return [
    '# TYPE workflow_worker_passes_total counter', `workflow_worker_passes_total${s} ${m.passes}`,
    '# TYPE workflow_worker_jobs_total counter', `workflow_worker_jobs_total${s} ${m.jobsHandled}`,
    '# TYPE workflow_worker_errors_total counter', `workflow_worker_errors_total${s} ${m.errors}`,
    '# TYPE workflow_worker_up gauge', `workflow_worker_up${s} ${m.running ? 1 : 0}`,
    '',
  ].join('\n');
}
