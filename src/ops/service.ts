/**
 * Operations (Phase 6; UI_UX_SPEC O1 Monitoring Dashboard, O2 Exception Queue; FR-MON, FR-EXC,
 * FR-ENG-08). A Process Owner sees and handles the work of the workflows their teams own; a
 * platform admin sees everything.
 *
 * - dashboard: work by status, open tasks by SLA state, open incidents, time per step, workload
 *   per team, integration error rate;
 * - instances and one instance's timeline ("where is it, who has it, what comes next");
 * - suspend, resume and cancel an instance, always with a reason;
 * - the exception queue: incidents with their cause and the masked calls that led to them, and
 *   retry / skip with manual values / cancel, always with a reason.
 * Every change is written to the audit log.
 */
import type { Db } from '../db/pool.js';
import type { DataService } from '../data/service.js';
import { NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy, decide } from '../iam/policy.js';
import type { ExecutionBackend } from '../runtime/backend.js';
import type { IncidentAction, WorkflowGraph } from '../runtime/types.js';
import { timingOf } from './timing.js';

type Row = Record<string, any>;

/**
 * The workflow drawn for one item: its steps and paths (names, teams and shapes only, no mappings or
 * expressions), which steps are finished, which it is at now, and which paths it took.
 */
export function flowOf(graph: WorkflowGraph, active: string[], history: Array<{ type: string; nodeId: string | null; data: Record<string, unknown> }>) {
  const taken = history.filter((e) => e.type === 'edge.taken');
  const now = new Set(active);
  return {
    nodes: graph.nodes.map((n) => {
      const x = n as { id: string; type: string; label?: string; assignee?: string; outcome?: string; durationMs?: number };
      return { id: x.id, type: x.type, label: x.label, assignee: x.assignee, outcome: x.outcome, durationMs: x.durationMs };
    }),
    edges: graph.edges.map((e, i) => ({ id: e.id ?? `e${i}`, from: e.from, to: e.to, condition: e.condition, default: e.default, return: e.return })),
    active,
    done: [...new Set(taken.flatMap((e) => [e.nodeId, e.data?.to].filter((x): x is string => typeof x === 'string')))].filter((id) => !now.has(id)),
    taken: [...new Set(taken.flatMap((e) => (typeof e.data?.edge === 'string' ? [e.data.edge] : [])))],
  };
}

export interface Scope {
  /** null: every workflow (platform admin). */
  keys: string[] | null;
}

export class OpsService {
  private readonly policy: Policy;

  constructor(private readonly db: Db, private readonly backend: ExecutionBackend, private readonly data?: DataService) {
    this.policy = new Policy(db);
  }

  /** The workflows this person may operate: their teams' workflows, or all for a platform admin. */
  async scope(p: Principal): Promise<Scope> {
    if (p.roles.has('platform_admin') && !p.roles.has('ai_service')) return { keys: null };
    const { rows } = await this.db.query(
      `SELECT a.key, t.key AS team, o.key AS org FROM design.artifacts a LEFT JOIN iam.teams t ON t.id = a.owner_team_id
         JOIN iam.org_units o ON o.id = a.org_unit_id WHERE a.kind = 'workflow' ORDER BY a.key`);
    const keys = rows.filter((r) => decide(p, 'ops.read', { type: 'workflow', id: r.key, team: r.team, orgUnit: r.org }).allow).map((r) => r.key as string);
    if (!keys.length) await this.policy.enforce(p, 'ops.read', { type: 'workflow' }); // audited deny with the reason
    return { keys };
  }

  /**
   * A short "what is this item" line for each instance: its business key, else the first values the
   * person starting it filled in (projected fields first). Values the viewer may not see (personal or
   * confidential, outside their team) are left out. Without a data service only the business key is used.
   */
  async titles(p: Principal, ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!ids.length || !this.data) return out;
    const hidden = await this.data.hiddenFor(p);
    const { rows } = await this.db.query(
      `SELECT i.id, i.data->'input' AS input,
              (SELECT jsonb_object_agg(f.path, f.value_text) FROM rt.instance_fields f WHERE f.instance_id = i.id AND f.value_text IS NOT NULL) AS fields
         FROM rt.instances i WHERE i.id = ANY($1)`, [ids]);
    for (const r of rows) {
      const found: Array<[string, string, boolean]> = [];
      const add = (path: string, v: unknown) => {
        if (hidden(path) || v === null || v === undefined || typeof v === 'object') return;
        const text = String(v).trim();
        if (text) found.push([path, text.length > 40 ? `${text.slice(0, 39)}…` : text, typeof v === 'string']);
      };
      for (const [k, v] of Object.entries((r.fields ?? {}) as Record<string, unknown>)) add(k, v);
      const walk = (o: unknown, prefix: string, depth: number) => {
        if (!o || typeof o !== 'object' || Array.isArray(o) || depth > 2) return;
        for (const [k, v] of Object.entries(o as Row)) {
          if (typeof v === 'object' && v !== null) walk(v, `${prefix}${k}.`, depth + 1);
          else add(`${prefix}${k}`, v);
        }
      };
      walk(r.input, '', 0);
      // Projected fields were chosen by the designer, so they come first; then text before numbers.
      const picked = [...new Map(found.map((f) => [f[0], f])).values()]
        .sort((x, y) => Number(y[2]) - Number(x[2])).slice(0, 2).map((f) => f[1]);
      if (picked.length) out.set(r.id as string, picked.join(' · '));
    }
    return out;
  }

  /**
   * Timings of one workflow for the AI insights (FR-AI-06): time per finished step and what waits
   * now. Two aggregate queries limited to one workflow; no instance data leaves this method.
   */
  async workflowStats(p: Principal, key: string) {
    const a = (await this.db.query(
      `SELECT t.key AS team, o.key AS org FROM design.artifacts a LEFT JOIN iam.teams t ON t.id = a.owner_team_id
         JOIN iam.org_units o ON o.id = a.org_unit_id WHERE a.kind = 'workflow' AND a.key = $1`, [key])).rows[0];
    if (!a) throw new NotFoundError(`workflow "${key}" not found`);
    await this.policy.enforce(p, 'ops.read', { type: 'workflow', id: key, team: a.team ?? undefined, orgUnit: a.org ?? undefined });
    const [steps, waiting, graph] = await Promise.all([
      this.db.query(
        `SELECT t.node_id, count(*)::int AS n,
                round(avg(extract(epoch FROM t.completed_at - t.created_at)))::int AS avg_s,
                round(max(extract(epoch FROM t.completed_at - t.created_at)))::int AS max_s
           FROM rt.tasks t JOIN rt.instances i ON i.id = t.instance_id JOIN rt.definitions d ON d.id = i.definition_id
          WHERE d.key = $1 AND t.status = 'completed' AND t.completed_at IS NOT NULL GROUP BY 1 ORDER BY avg_s DESC NULLS LAST LIMIT 50`, [key]),
      this.db.query(
        `SELECT t.node_id, t.team_key AS team, count(*)::int AS n,
                count(*) FILTER (WHERE t.claimed_by IS NULL)::int AS unclaimed,
                count(*) FILTER (WHERE t.sla_state = 'warning')::int AS warning,
                count(*) FILTER (WHERE t.sla_state = 'breached')::int AS breached,
                round(avg(extract(epoch FROM now() - t.created_at)))::int AS avg_wait_s,
                round(max(extract(epoch FROM now() - t.created_at)))::int AS max_wait_s
           FROM work.open_tasks t JOIN rt.instances i ON i.id = t.instance_id JOIN rt.definitions d ON d.id = i.definition_id
          WHERE d.key = $1 AND i.status = 'running' GROUP BY 1, 2 ORDER BY n DESC LIMIT 50`, [key]),
      this.db.query(`SELECT graph FROM rt.definitions WHERE key = $1 ORDER BY version DESC LIMIT 1`, [key]),
    ]);
    return {
      key,
      graph: (graph.rows[0]?.graph ?? null) as WorkflowGraph | null,
      steps: steps.rows.map((r) => ({ nodeId: r.node_id as string, completed: r.n as number, avgSeconds: r.avg_s as number | null, maxSeconds: r.max_s as number | null })),
      waiting: waiting.rows.map((r) => ({
        nodeId: r.node_id as string, team: r.team as string, count: r.n as number, unclaimed: r.unclaimed as number, warning: r.warning as number,
        breached: r.breached as number, avgWaitSeconds: r.avg_wait_s as number | null, maxWaitSeconds: r.max_wait_s as number | null,
      })),
    };
  }

  async dashboard(p: Principal) {
    const s = await this.scope(p);
    const keys = s.keys;
    const q = (sql: string, args: unknown[] = []) => this.db.query(sql, [keys, ...args]).then((r) => r.rows);
    const IN = `($1::text[] IS NULL OR d.key = ANY($1))`;
    const [instances, tasks, incidents, steps, teams, calls, waiting, graphs] = await Promise.all([
      q(`SELECT d.key, i.status, count(*)::int AS n FROM rt.instances i JOIN rt.definitions d ON d.id = i.definition_id
          WHERE ${IN} GROUP BY 1, 2`),
      q(`SELECT d.key, t.sla_state, count(*)::int AS n FROM work.open_tasks t JOIN rt.instances i ON i.id = t.instance_id
           JOIN rt.definitions d ON d.id = i.definition_id WHERE ${IN} AND i.status = 'running' GROUP BY 1, 2`),
      q(`SELECT d.key, count(*)::int AS n FROM rt.incidents x JOIN rt.instances i ON i.id = x.instance_id
           JOIN rt.definitions d ON d.id = i.definition_id WHERE ${IN} AND x.status = 'open' GROUP BY 1`),
      // Time per step, from completed tasks: where the time goes (bottleneck).
      q(`SELECT d.key, t.node_id, count(*)::int AS n,
                round(avg(extract(epoch FROM t.completed_at - t.created_at)))::int AS avg_s,
                round(max(extract(epoch FROM t.completed_at - t.created_at)))::int AS max_s
           FROM rt.tasks t JOIN rt.instances i ON i.id = t.instance_id JOIN rt.definitions d ON d.id = i.definition_id
          WHERE ${IN} AND t.status = 'completed' AND t.completed_at IS NOT NULL GROUP BY 1, 2 ORDER BY avg_s DESC NULLS LAST`),
      q(`SELECT t.team_key AS team, count(*)::int AS open,
                count(*) FILTER (WHERE t.claimed_by IS NULL)::int AS unclaimed,
                count(*) FILTER (WHERE t.sla_state = 'breached')::int AS breached
           FROM work.open_tasks t JOIN rt.instances i ON i.id = t.instance_id JOIN rt.definitions d ON d.id = i.definition_id
          WHERE ${IN} AND i.status = 'running' GROUP BY 1 ORDER BY 1`),
      q(`SELECT c.connector_key AS connector, count(*)::int AS total,
                count(*) FILTER (WHERE c.error IS NOT NULL OR c.status >= 400)::int AS failed
           FROM integ.call_log c JOIN rt.instances i ON i.id = c.instance_id JOIN rt.definitions d ON d.id = i.definition_id
          WHERE ${IN} AND c.created_at > now() - interval '24 hours' GROUP BY 1 ORDER BY 1`),
      // Where the running items are waiting now: per step and team, how many, how long, how many late.
      q(`SELECT d.key, t.node_id, t.team_key AS team, count(*)::int AS n,
                count(*) FILTER (WHERE t.claimed_by IS NULL)::int AS unclaimed,
                count(*) FILTER (WHERE t.sla_state = 'warning')::int AS warning,
                count(*) FILTER (WHERE t.sla_state = 'breached')::int AS breached,
                round(avg(extract(epoch FROM now() - t.created_at)))::int AS avg_wait_s,
                round(max(extract(epoch FROM now() - t.created_at)))::int AS max_wait_s,
                max((SELECT x->>'label' FROM jsonb_array_elements(d.graph->'nodes') x WHERE x->>'id' = t.node_id LIMIT 1)) AS label
           FROM work.open_tasks t JOIN rt.instances i ON i.id = t.instance_id JOIN rt.definitions d ON d.id = i.definition_id
          WHERE ${IN} AND i.status = 'running' GROUP BY 1, 2, 3 ORDER BY n DESC, max_wait_s DESC`),
      // The latest release of each workflow, for the picture.
      q(`SELECT DISTINCT ON (d.key) d.key, d.graph FROM rt.definitions d WHERE ${IN} ORDER BY d.key, d.version DESC`),
    ]);
    const byKey = new Map<string, Row>();
    const wf = (key: string) => {
      if (!byKey.has(key)) {
        byKey.set(key, {
          key, instances: { running: 0, suspended: 0, completed: 0, cancelled: 0, failed: 0 },
          openTasks: { ok: 0, warning: 0, breached: 0 }, openIncidents: 0, steps: [], waiting: [], flow: null,
        });
      }
      return byKey.get(key)!;
    };
    const all = keys ?? (await this.db.query(`SELECT key FROM design.artifacts WHERE kind = 'workflow'`)).rows.map((r) => r.key as string);
    for (const k of all) wf(k);
    for (const r of instances) wf(r.key).instances[r.status] = r.n;
    for (const r of tasks) wf(r.key).openTasks[r.sla_state] = r.n;
    for (const r of incidents) wf(r.key).openIncidents = r.n;
    for (const r of steps) wf(r.key).steps.push({ nodeId: r.node_id, completed: r.n, avgSeconds: r.avg_s, maxSeconds: r.max_s });
    for (const r of waiting) {
      wf(r.key).waiting.push({
        nodeId: r.node_id, label: r.label ?? r.node_id, team: r.team, count: r.n, unclaimed: r.unclaimed, warning: r.warning,
        breached: r.breached, avgWaitSeconds: r.avg_wait_s, maxWaitSeconds: r.max_wait_s,
      });
    }
    for (const r of graphs) wf(r.key).flow = flowOf(r.graph as WorkflowGraph, [], []);
    return {
      workflows: [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key)),
      teams: teams.map((r) => ({ team: r.team, open: r.open, unclaimed: r.unclaimed, breached: r.breached })),
      integrations: calls.map((r) => ({ connector: r.connector, calls24h: r.total, failed24h: r.failed, errorRate: r.total ? r.failed / r.total : 0 })),
    };
  }

  /**
   * Items of the workflows this person operates. `status` may list several, comma separated (e.g.
   * "completed,cancelled" for finished work); `q` finds items by business key, id, workflow or a value
   * the starter filled in that the viewer may see.
   */
  async instances(p: Principal, f: { workflow?: string; status?: string; q?: string; limit?: number } = {}) {
    const s = await this.scope(p);
    const { rows } = await this.db.query(
      `SELECT i.id, i.business_key, i.status, i.created_at, i.ended_at, d.key, d.version, d.graph,
              (SELECT array_agg(DISTINCT node_id ORDER BY node_id) FROM rt.tokens k WHERE k.instance_id = i.id AND k.status IN ('active', 'waiting')) AS at,
              (SELECT count(*)::int FROM rt.incidents x WHERE x.instance_id = i.id AND x.status = 'open') AS incidents,
              (SELECT CASE WHEN bool_or(t.sla_state = 'breached') THEN 'breached' WHEN bool_or(t.sla_state = 'warning') THEN 'warning' END
                 FROM rt.tasks t WHERE t.instance_id = i.id AND t.status = 'open') AS sla
         FROM rt.instances i JOIN rt.definitions d ON d.id = i.definition_id
        WHERE ($1::text[] IS NULL OR d.key = ANY($1)) AND ($2::text IS NULL OR d.key = $2) AND ($3::text[] IS NULL OR i.status = ANY($3))
          AND ($5::text IS NULL OR i.business_key ILIKE $5 OR i.id::text ILIKE $5 OR d.key ILIKE $5
               OR EXISTS (SELECT 1 FROM rt.instance_fields f WHERE f.instance_id = i.id AND f.value_text ILIKE $5))
        ORDER BY coalesce(i.ended_at, i.created_at) DESC, i.created_at DESC LIMIT $4`,
      [s.keys, f.workflow ?? null, f.status ? f.status.split(',').map((x) => x.trim()).filter(Boolean) : null, Math.min(f.limit ?? 50, 200),
        f.q?.trim() ? `%${f.q.trim().replace(/[\\%_]/g, '\\$&')}%` : null],
    );
    const titles = await this.titles(p, rows.map((r) => r.id as string));
    const now = Date.now();
    return rows.map((r) => ({
      id: r.id, businessKey: r.business_key, title: r.business_key ?? titles.get(r.id) ?? null, status: r.status, workflow: r.key, release: r.version,
      startedAt: r.created_at, endedAt: r.ended_at, at: r.at ?? [],
      totalSeconds: Math.max(0, Math.round(((r.ended_at ? new Date(r.ended_at).getTime() : now) - new Date(r.created_at).getTime()) / 1000)),
      atLabels: ((r.at ?? []) as string[]).map((n) => ((r.graph as WorkflowGraph).nodes.find((x) => x.id === n) as { label?: string } | undefined)?.label ?? n), openIncidents: r.incidents, sla: r.sla ?? 'ok',
    }));
  }

  /** One instance: where it is, who has it, what happened, and what is wrong. */
  async instance(p: Principal, id: string) {
    const { key, graph } = await this.authorize(p, 'ops.read', id);
    const inst = await this.backend.getInstance(id);
    const label = (nodeId: string | null) => (nodeId ? ((graph.nodes.find((n) => n.id === nodeId) as { label?: string } | undefined)?.label ?? nodeId) : null);
    const tasks = (await this.db.query(
      `SELECT t.id, t.node_id, t.status, t.sla_state, t.due_at, t.created_at, t.completed_at, t.completed_by, c.claimed_at,
              coalesce(r.team_key, t.assignee_team) AS team, u.username AS claimed_by
         FROM rt.tasks t LEFT JOIN work.routing r ON r.task_id = t.id LEFT JOIN work.claims c ON c.task_id = t.id
         LEFT JOIN iam.users u ON u.id = c.user_id
        WHERE t.instance_id = $1 ORDER BY t.created_at, t.id`, [id])).rows;
    const history = await this.backend.history(id);
    const when = (await this.db.query('SELECT created_at, ended_at FROM rt.instances WHERE id = $1', [id])).rows[0]!;
    return {
      id, workflow: key, status: inst.status, businessKey: inst.businessKey,
      title: inst.businessKey ?? (await this.titles(p, [id])).get(id) ?? null,
      at: inst.activeNodes.map((n) => ({ nodeId: n, label: label(n) })),
      tasks: tasks.map((t) => ({
        id: t.id, nodeId: t.node_id, label: label(t.node_id), status: t.status, sla: t.sla_state, dueAt: t.due_at,
        team: t.team, claimedBy: t.claimed_by, createdAt: t.created_at, completedAt: t.completed_at, completedBy: t.completed_by,
      })),
      // Ids, types and who did it; no business data (that stays behind the task screens' field rules).
      timeline: history.map((e) => ({ type: e.type, nodeId: e.nodeId, label: label(e.nodeId), actor: e.actor, at: e.at, reason: (e.data as Row)?.reason ?? null })),
      incidents: await this.backend.listIncidents(id),
      flow: flowOf(graph, inst.activeNodes, history),
      // How long it took: in total and per step (available to completed; open steps count up to now).
      timing: timingOf(when.created_at, when.ended_at, tasks.map((t) => ({
        nodeId: t.node_id, status: t.status, createdAt: t.created_at, claimedAt: t.claimed_at, completedAt: t.completed_at }))),
    };
  }

  async suspend(p: Principal, id: string, reason: string) {
    await this.authorize(p, 'ops.manage', id);
    reason = need(reason);
    const v = await this.backend.suspend(id, p.username, reason);
    await this.audit(p, 'instance.suspend', 'instance', id, { reason });
    return v;
  }

  async resume(p: Principal, id: string, reason: string) {
    await this.authorize(p, 'ops.manage', id);
    reason = need(reason);
    const v = await this.backend.resume(id, p.username, reason);
    await this.audit(p, 'instance.resume', 'instance', id, { reason });
    return v;
  }

  async cancel(p: Principal, id: string, reason: string) {
    await this.authorize(p, 'ops.manage', id);
    reason = need(reason);
    const v = await this.backend.cancel(id, p.username, reason);
    await this.audit(p, 'instance.cancel', 'instance', id, { reason });
    return v;
  }

  /** The exception queue (O2), oldest first. */
  async incidents(p: Principal, f: { status?: 'open' | 'resolved'; workflow?: string } = {}) {
    const s = await this.scope(p);
    const { rows } = await this.db.query(
      `SELECT x.id, x.instance_id, x.node_id, x.message, x.status, x.created_at, x.resolution, x.resolved_by, x.reason, x.resolved_at,
              j.attempts, j.last_error, d.key, d.graph, i.business_key, i.status AS instance_status
         FROM rt.incidents x JOIN rt.instances i ON i.id = x.instance_id JOIN rt.definitions d ON d.id = i.definition_id
         LEFT JOIN rt.jobs j ON j.id = x.job_id
        WHERE ($1::text[] IS NULL OR d.key = ANY($1)) AND x.status = $2 AND ($3::text IS NULL OR d.key = $3)
        ORDER BY x.created_at ${f.status === 'resolved' ? 'DESC' : ''} LIMIT 200`,
      [s.keys, f.status ?? 'open', f.workflow ?? null],
    );
    return rows.map((r) => ({
      id: r.id, instanceId: r.instance_id, workflow: r.key, businessKey: r.business_key, instanceStatus: r.instance_status,
      nodeId: r.node_id, label: ((r.graph as WorkflowGraph).nodes.find((n) => n.id === r.node_id) as { label?: string } | undefined)?.label ?? r.node_id,
      message: r.message, attempts: r.attempts, kind: r.attempts === null ? 'loop_guard' : 'service',
      status: r.status, createdAt: r.created_at, resolution: r.resolution, resolvedBy: r.resolved_by, reason: r.reason, resolvedAt: r.resolved_at,
    }));
  }

  /** One incident with the calls that led to it, as the call log keeps them (sensitive fields masked). */
  async incident(p: Principal, incidentId: string) {
    const inc = await this.backend.getIncident(incidentId);
    await this.authorize(p, 'ops.read', inc.instanceId);
    const calls = (await this.db.query(
      `SELECT connector_key, operation, attempt, method, url, request, status, response, error, duration_ms, created_at
         FROM integ.call_log WHERE instance_id = $1 AND node_id = $2 ORDER BY id DESC LIMIT 10`, [inc.instanceId, inc.nodeId])).rows;
    return {
      ...inc,
      calls: calls.map((c) => ({
        connector: c.connector_key, operation: c.operation, attempt: c.attempt, method: c.method, url: c.url,
        request: c.request, status: c.status, response: c.response, error: c.error, durationMs: c.duration_ms, at: c.created_at,
      })),
    };
  }

  async resolve(p: Principal, incidentId: string, action: IncidentAction, reason: string, output?: Record<string, unknown>) {
    const inc = await this.backend.getIncident(incidentId);
    await this.authorize(p, 'ops.manage', inc.instanceId);
    if (output !== undefined && action !== 'skip') throw new ValidationError('manual values go only with skip');
    reason = need(reason);
    const out = await this.backend.resolveIncident(incidentId, action, p.username, reason, output);
    await this.audit(p, `incident.${action}`, 'incident', incidentId, {
      reason, instanceId: inc.instanceId, nodeId: inc.nodeId, ...(output ? { paths: Object.keys(output) } : {}),
    });
    return out;
  }

  private async authorize(p: Principal, action: 'ops.read' | 'ops.manage', instanceId: string) {
    const { rows } = await this.db.query(
      `SELECT d.key, d.graph, t.key AS team, o.key AS org FROM rt.instances i JOIN rt.definitions d ON d.id = i.definition_id
         LEFT JOIN design.artifacts a ON a.kind = 'workflow' AND a.key = d.key LEFT JOIN iam.teams t ON t.id = a.owner_team_id
         LEFT JOIN iam.org_units o ON o.id = a.org_unit_id
        WHERE i.id = $1`, [instanceId]);
    if (!rows[0]) throw new NotFoundError(`instance ${instanceId} not found`);
    await this.policy.enforce(p, action, { type: 'workflow', id: rows[0].key, team: rows[0].team ?? undefined, orgUnit: rows[0].org ?? undefined });
    return { key: rows[0].key as string, graph: rows[0].graph as WorkflowGraph };
  }

  private async audit(p: Principal, action: string, type: string, id: string, data: Record<string, unknown>) {
    await this.db.query(
      `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, reason, data)
       VALUES ($1, $2, $3, $4, $5, 'info', $6, $7)`,
      [p.userId, p.subject, action, type, id, data.reason ?? null, data],
    );
  }
}

function need(reason: string | undefined): string {
  if (typeof reason !== 'string' || !reason.trim()) throw new ValidationError('a reason is required');
  return reason.trim();
}
