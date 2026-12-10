/**
 * Simulation and the regression suite (Phase 5). Cases are saved per workflow; running the suite
 * on a version (a draft in review, or a screen change inside every workflow that uses the screen)
 * shows the reviewer whether existing behaviour still holds before anything is published.
 */
import type { Db } from '../db/pool.js';
import { NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy } from '../iam/policy.js';
import type { ArtifactService, ScreenBody, WorkflowBody } from '../design/artifacts.js';
import { simCaseProblems, type SimCase, type SimReport, type Simulator } from './simulator.js';

export interface CaseView { name: string; body: SimCase; updatedAt: string }
export interface SuiteResult {
  workflow: string;
  versionId: string;
  total: number;
  passed: number;
  results: Array<{ case: string; passed: boolean; report: SimReport }>;
}

export class SimulationService {
  private readonly policy: Policy;

  constructor(private readonly db: Db, private readonly artifacts: ArtifactService, private readonly sim: Simulator) {
    this.policy = new Policy(db);
  }

  async cases(p: Principal, workflow: string): Promise<CaseView[]> {
    await this.policy.enforce(p, 'workflow.read', { type: 'workflow', id: workflow });
    const { rows } = await this.db.query(
      `SELECT c.name, c.body, c.updated_at FROM design.sim_cases c JOIN design.artifacts a ON a.id = c.workflow_artifact_id
        WHERE a.kind = 'workflow' AND a.key = $1 ORDER BY c.name`, [workflow]);
    return rows.map((r) => ({ name: r.name, body: r.body, updatedAt: r.updated_at }));
  }

  async putCase(p: Principal, workflow: string, body: SimCase): Promise<CaseView> {
    await this.policy.enforce(p, 'workflow.edit', { type: 'workflow', id: workflow });
    const problems = simCaseProblems(body);
    if (problems.length) throw new ValidationError(`invalid simulation case:\n- ${problems.join('\n- ')}`);
    const r = await this.db.query(
      `INSERT INTO design.sim_cases (workflow_artifact_id, name, body, created_by)
       SELECT a.id, $2, $3, $4 FROM design.artifacts a WHERE a.kind = 'workflow' AND a.key = $1
       ON CONFLICT (workflow_artifact_id, name) DO UPDATE SET body = EXCLUDED.body, updated_at = now()
       RETURNING name, body, updated_at`,
      [workflow, body.name, JSON.stringify(body), p.userId]);
    if (!r.rowCount) throw new NotFoundError(`workflow "${workflow}" not found`);
    return { name: r.rows[0].name, body: r.rows[0].body, updatedAt: r.rows[0].updated_at };
  }

  async deleteCase(p: Principal, workflow: string, name: string): Promise<void> {
    await this.policy.enforce(p, 'workflow.edit', { type: 'workflow', id: workflow });
    await this.db.query(
      `DELETE FROM design.sim_cases c USING design.artifacts a WHERE a.id = c.workflow_artifact_id AND a.kind = 'workflow' AND a.key = $1 AND c.name = $2`,
      [workflow, name]);
  }

  /** Runs one case on a workflow version without saving anything. */
  async run(p: Principal, versionId: string, c: SimCase): Promise<SimReport> {
    const v = await this.artifacts.get(versionId);
    await this.policy.enforce(p, 'workflow.read', { type: v.kind, id: v.key });
    const input = await this.artifacts.simulationInput(versionId);
    return this.sim.run(input.key, input.graph, input.screens, c);
  }

  /**
   * Runs the saved suite. For a workflow version: its own cases. For a screen version: the suite
   * of every published workflow that uses the screen, with this screen version in place.
   */
  async regression(p: Principal, versionId: string): Promise<SuiteResult[]> {
    return this.suite(p, versionId, undefined, true);
  }

  /**
   * The same suite against a candidate body that is not saved yet (an AI proposal). Results are
   * returned but not stored: the draft has not changed.
   */
  async check(p: Principal, versionId: string, body: WorkflowBody | ScreenBody): Promise<SuiteResult[]> {
    return this.suite(p, versionId, body, false);
  }

  private async suite(p: Principal, versionId: string, candidate: WorkflowBody | ScreenBody | undefined, store: boolean): Promise<SuiteResult[]> {
    const v = await this.artifacts.get(versionId);
    await this.policy.enforce(p, 'workflow.read', { type: v.kind, id: v.key });
    const targets = v.kind === 'workflow'
      ? [{ id: v.id, key: v.key }]
      : await this.artifacts.publishedWorkflowVersions(v.key);
    const override = v.kind === 'screen' ? { key: v.key, body: (candidate ?? v.body) as ScreenBody, version: v.version } : undefined;
    const workflowBody = v.kind === 'workflow' ? (candidate as WorkflowBody | undefined) : undefined;
    const out: SuiteResult[] = [];
    for (const t of targets) {
      const cases = await this.db.query<{ id: string; body: SimCase }>(
        `SELECT c.id, c.body FROM design.sim_cases c JOIN design.artifacts a ON a.id = c.workflow_artifact_id
          WHERE a.kind = 'workflow' AND a.key = $1 ORDER BY c.name`, [t.key]);
      const input = await this.artifacts.simulationInput(t.id, override, workflowBody);
      const results: SuiteResult['results'] = [];
      for (const c of cases.rows) {
        const report = await this.sim.run(input.key, input.graph, input.screens, c.body);
        results.push({ case: c.body.name, passed: report.passed, report });
        if (store) {
          await this.db.query('INSERT INTO design.sim_runs (case_id, version_id, passed, report, ran_by) VALUES ($1, $2, $3, $4, $5)',
            [c.id, versionId, report.passed, JSON.stringify(report), p.userId]);
        }
      }
      out.push({ workflow: t.key, versionId: t.id, total: results.length, passed: results.filter((r) => r.passed).length, results });
    }
    return out;
  }

  /** The latest stored result of each case run against a version (shown on the review page). */
  async latest(p: Principal, versionId: string): Promise<Array<{ workflow: string; case: string; passed: boolean; at: string; failed?: string }>> {
    const v = await this.artifacts.get(versionId);
    await this.policy.enforce(p, 'workflow.read', { type: v.kind, id: v.key });
    const { rows } = await this.db.query(
      `SELECT DISTINCT ON (r.case_id) a.key AS workflow, c.name, r.passed, r.created_at, r.report
         FROM design.sim_runs r JOIN design.sim_cases c ON c.id = r.case_id JOIN design.artifacts a ON a.id = c.workflow_artifact_id
        WHERE r.version_id = $1 ORDER BY r.case_id, r.id DESC`, [versionId]);
    return rows.map((r) => {
      const bad = (r.report as SimReport).steps.find((s) => !s.ok);
      return { workflow: r.workflow, case: r.name, passed: r.passed, at: r.created_at, ...(bad ? { failed: `${bad.step}: ${bad.message}` } : {}) };
    }).sort((a, b) => a.workflow.localeCompare(b.workflow) || a.case.localeCompare(b.case));
  }
}
