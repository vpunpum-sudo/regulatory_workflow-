/**
 * Observability (Phase 6 item 5): Prometheus text metrics for the API, plus gauges read from the
 * database that tell an operator whether work is flowing (open tasks, overdue SLA, incidents, the
 * job queue, e-mail outbox, audit sealing). Served on an internal port by `src/api/main.ts`
 * (METRICS_PORT), never on the public API. No metric label holds a user, a token or a value from
 * a request; routes are the templates ("/api/tasks/:id/claim"), not the paths.
 */
import { createServer, type Server } from 'node:http';
import type { Db } from '../db/pool.js';

const BUCKETS = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

interface Series { count: number; sum: number; buckets: number[] }

export class ApiMetrics {
  private readonly requests = new Map<string, number>();
  private readonly durations = new Map<string, Series>();
  inFlight = 0;
  rateLimited = 0;
  authFailures = 0;
  private readonly started = Date.now();

  /** One finished request. `route` is the matched template or "unmatched". */
  observe(method: string, route: string, status: number, seconds: number) {
    const rk = `${method}\u0000${route}\u0000${status}`;
    this.requests.set(rk, (this.requests.get(rk) ?? 0) + 1);
    const dk = `${method}\u0000${route}`;
    let s = this.durations.get(dk);
    if (!s) this.durations.set(dk, (s = { count: 0, sum: 0, buckets: BUCKETS.map(() => 0) }));
    s.count += 1;
    s.sum += seconds;
    BUCKETS.forEach((b, i) => { if (seconds <= b) s!.buckets[i]! += 1; });
    if (status === 429) this.rateLimited += 1;
    if (status === 401) this.authFailures += 1;
  }

  render(): string {
    const q = (v: string) => v.replace(/[\\"\n]/g, '_');
    const out: string[] = [];
    out.push('# TYPE workflow_api_up gauge', 'workflow_api_up 1');
    out.push('# TYPE workflow_api_uptime_seconds gauge', `workflow_api_uptime_seconds ${Math.round((Date.now() - this.started) / 1000)}`);
    out.push('# TYPE workflow_api_in_flight gauge', `workflow_api_in_flight ${this.inFlight}`);
    out.push('# TYPE workflow_api_rate_limited_total counter', `workflow_api_rate_limited_total ${this.rateLimited}`);
    out.push('# TYPE workflow_api_unauthenticated_total counter', `workflow_api_unauthenticated_total ${this.authFailures}`);
    out.push('# TYPE workflow_api_requests_total counter');
    for (const [k, n] of [...this.requests].sort()) {
      const [m, r, s] = k.split('\u0000');
      out.push(`workflow_api_requests_total{method="${m}",route="${q(r!)}",status="${s}"} ${n}`);
    }
    out.push('# TYPE workflow_api_request_duration_seconds histogram');
    for (const [k, s] of [...this.durations].sort()) {
      const [m, r] = k.split('\u0000');
      const l = `method="${m}",route="${q(r!)}"`;
      BUCKETS.forEach((b, i) => out.push(`workflow_api_request_duration_seconds_bucket{${l},le="${b}"} ${s.buckets[i]}`));
      out.push(`workflow_api_request_duration_seconds_bucket{${l},le="+Inf"} ${s.count}`);
      out.push(`workflow_api_request_duration_seconds_sum{${l}} ${s.sum.toFixed(6)}`, `workflow_api_request_duration_seconds_count{${l}} ${s.count}`);
    }
    return out.join('\n') + '\n';
  }
}

/** Gauges of the state of the work, from the database. */
export async function businessMetrics(db: Db): Promise<string> {
  const one = async (sql: string) => (await db.query(sql)).rows;
  const [tasks, jobs, incidents, outbox, instances, audit] = await Promise.all([
    one(`SELECT sla_state, count(*)::int AS n FROM rt.tasks WHERE status = 'open' GROUP BY 1`),
    one(`SELECT status, count(*)::int AS n, coalesce(max(extract(epoch FROM now() - run_at)) FILTER (WHERE status = 'pending' AND run_at <= now()), 0)::float AS oldest
           FROM rt.jobs WHERE status IN ('pending', 'running', 'dead') GROUP BY 1`),
    one(`SELECT count(*)::int AS n, coalesce(max(extract(epoch FROM now() - created_at)), 0)::float AS oldest FROM rt.incidents WHERE status = 'open'`),
    one(`SELECT status, count(*)::int AS n, coalesce(max(extract(epoch FROM now() - created_at)) FILTER (WHERE status = 'pending'), 0)::float AS oldest
           FROM notify.outbox WHERE status IN ('pending', 'failed') GROUP BY 1`),
    one(`SELECT status, count(*)::int AS n FROM rt.instances GROUP BY 1`),
    one(`WITH s AS (SELECT coalesce(max(log_id), 0) AS last FROM audit.chain)
          SELECT count(*)::int AS unsealed, coalesce(extract(epoch FROM now() - min(l.at)), 0)::float AS lag
            FROM audit.log l, s WHERE l.id > s.last`),
  ]);
  const out: string[] = [];
  const g = (name: string, help: string, rows: Array<[Record<string, string>, number]>) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
    for (const [labels, v] of rows) {
      const l = Object.entries(labels).map(([k, x]) => `${k}="${x}"`).join(',');
      out.push(`${name}${l ? `{${l}}` : ''} ${v}`);
    }
  };
  const states = ['ok', 'warning', 'breached'];
  g('workflow_tasks_open', 'Open human tasks by SLA state', states.map((s) => [{ sla: s }, Number(tasks.find((r) => r.sla_state === s)?.n ?? 0)]));
  g('workflow_instances', 'Instances by status', ['running', 'suspended', 'completed', 'cancelled', 'failed'].map((s) => [{ status: s }, Number(instances.find((r) => r.status === s)?.n ?? 0)]));
  g('workflow_incidents_open', 'Open incidents (exceptions waiting for a person)', [[{}, Number(incidents[0]?.n ?? 0)]]);
  g('workflow_incident_oldest_seconds', 'Age of the oldest open incident', [[{}, Math.round(Number(incidents[0]?.oldest ?? 0))]]);
  g('workflow_jobs', 'Job queue by status (pending, running, dead)', ['pending', 'running', 'dead'].map((s) => [{ status: s }, Number(jobs.find((r) => r.status === s)?.n ?? 0)]));
  g('workflow_jobs_overdue_seconds', 'How long the oldest due job has been waiting (0 when the workers keep up)', [[{}, Math.round(Number(jobs.find((r) => r.status === 'pending')?.oldest ?? 0))]]);
  g('workflow_outbox', 'E-mail outbox by status', ['pending', 'failed'].map((s) => [{ status: s }, Number(outbox.find((r) => r.status === s)?.n ?? 0)]));
  g('workflow_outbox_oldest_seconds', 'Age of the oldest e-mail still waiting to be sent', [[{}, Math.round(Number(outbox.find((r) => r.status === 'pending')?.oldest ?? 0))]]);
  g('workflow_audit_unsealed', 'Audit rows not yet in the hash chain', [[{}, Number(audit[0]?.unsealed ?? 0)]]);
  g('workflow_audit_unsealed_oldest_seconds', 'Age of the oldest audit row not yet sealed', [[{}, Math.round(Number(audit[0]?.lag ?? 0))]]);
  return out.join('\n') + '\n';
}

export interface ObservabilityOptions { port: number; host?: string; metrics: ApiMetrics; db: Db; cacheMs?: number }

/** /metrics (Prometheus), /health (process is up), /ready (database answers). Internal port. */
export function startObservability(o: ObservabilityOptions): Server {
  let cached: { at: number; text: string } | null = null;
  const business = async () => {
    if (cached && Date.now() - cached.at < (o.cacheMs ?? 5000)) return cached.text;
    const text = await businessMetrics(o.db).catch(() => '# workflow business metrics unavailable\nworkflow_db_up 0\n');
    cached = { at: Date.now(), text };
    return text;
  };
  const pool = o.db as unknown as { totalCount?: number; idleCount?: number; waitingCount?: number };
  const server = createServer(async (req, res) => {
    try {
      if (req.url === '/metrics') {
        const dbText = `# TYPE workflow_db_pool_connections gauge\nworkflow_db_pool_connections{state="total"} ${pool.totalCount ?? 0}\nworkflow_db_pool_connections{state="idle"} ${pool.idleCount ?? 0}\nworkflow_db_pool_connections{state="waiting"} ${pool.waitingCount ?? 0}\n`;
        res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4' }).end(o.metrics.render() + dbText + (await business()));
      } else if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
      } else if (req.url === '/ready') {
        await o.db.query('SELECT 1');
        res.writeHead(200, { 'content-type': 'text/plain' }).end('ready');
      } else res.writeHead(404).end();
    } catch {
      res.writeHead(503, { 'content-type': 'text/plain' }).end('not ready');
    }
  });
  // A busy port must not take the API down: log it and carry on without metrics.
  server.on('error', (err) => console.error(JSON.stringify({ level: 'error', msg: `metrics port ${o.port}: ${(err as Error).message}` })));
  server.listen(o.port, o.host ?? '127.0.0.1');
  return server;
}
