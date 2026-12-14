/**
 * AI Assistant (Phase 5). A designer describes a change in words; the AI answers with a Change Set
 * for the draft they are editing. Before anyone sees it, the platform checks the answer with the
 * same rules as manual editing (schema, graph or screen validation, data checks), and when it fails
 * the AI is asked again with the problems, a few times at most (the validator loop). A valid
 * proposal also carries its impact analysis and the workflow's regression suite run against it.
 *
 * What the AI cannot do (AT-26): it never writes the draft, never submits and never publishes.
 * Only a person applies a proposal to the draft; the draft then goes through the usual review by
 * someone else, marked as AI-assisted. When the AI is unavailable or over budget (AT-24) the
 * proposal says so and manual editing is untouched. Invalid answers are rejected (AT-27).
 */
import type { Db } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { ConflictError, NotFoundError, ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy } from '../iam/policy.js';
import { checksum, type ArtifactService, type ScreenBody, type VersionView, type WorkflowBody } from '../design/artifacts.js';
import type { SimulationService, SuiteResult } from '../sim/service.js';
import type { ImpactReport } from '../design/impact.js';
import { applyChangeSet, checkChangeSet, describeDiff, diffGraphs, type ChangeSet } from './changeset.js';
import { applyScreenChangeSet, checkScreenChangeSet, describeScreenDiff, type ScreenChangeSet } from './screen-changeset.js';
import { CURRENT_TEMPLATE, TEMPLATES, type PromptTemplate } from './prompts.js';
import { AiUnavailableError, type AiProvider } from './provider.js';
import { redact, redactJson } from './redact.js';
import { CONNECTOR_SYSTEM, CONNECTOR_TEMPLATE, applyConnectorNames, connectorNamesSchema, connectorPrompt, connectorRepair, draftFromOpenApi } from './connector-names.js';
import type { OpenApiDraft } from '../integration/openapi.js';
import { CASES_SYSTEM, CASES_TEMPLATE, casesPrompt, casesRepair, caseSetSchema, checkCaseSet, type CaseSet } from './testcases.js';
import { INSIGHTS_SYSTEM, INSIGHTS_TEMPLATE, insightsPrompt, insightsProblems, insightsRepair, insightsSchema, type Insights, type WorkflowStats } from './insights.js';
import type { SimCase, SimReport } from '../sim/simulator.js';

export type ProposalStatus = 'proposed' | 'needs_clarification' | 'invalid' | 'unavailable' | 'budget_exceeded' | 'applied' | 'discarded';

export interface ProposalResultBody {
  summary?: string;
  review: string[];
  assumptions: string[];
  questions: string[];
  /** Why the last answer was rejected (invalid), or why the AI could not answer (unavailable). */
  problems: string[];
  impact?: Array<{ key: string; report: ImpactReport }>;
  regression?: Array<{ workflow: string; total: number; passed: number; failed: string[] }>;
  /** The body the draft gets when the proposal is applied. */
  body?: WorkflowBody | ScreenBody;
}

export interface ProposalView extends ProposalResultBody {
  id: string;
  versionId: string;
  status: ProposalStatus;
  template: string;
  provider: string;
  attempts: number;
  request: string;
  changeSet: ChangeSet | ScreenChangeSet | null;
  createdAt: string;
  createdBy: string;
}

export interface CaseSuggestions {
  status: 'suggested' | 'needs_clarification' | 'invalid' | 'unavailable' | 'budget_exceeded';
  provider: string;
  template: string;
  attempts: number;
  summary: string;
  assumptions: string[];
  questions: string[];
  problems: string[];
  /** Drafts only: nothing is saved until a person saves a case. `passed` is the run on this version. */
  cases: Array<{ name: string; body: SimCase; passed: boolean; failed: string[] }>;
}

export interface ConnectorSuggestion {
  status: 'suggested' | 'needs_clarification' | 'invalid' | 'unavailable' | 'budget_exceeded';
  provider: string;
  template: string;
  attempts: number;
  summary: string;
  assumptions: string[];
  questions: string[];
  problems: string[];
  /** The draft after the AI's choices (null when there is none). Never saved by the platform. */
  draft: OpenApiDraft | null;
}

export interface AssistantOptions {
  provider: AiProvider;
  /** Tokens (input + output) allowed per calendar month across the environment. */
  monthlyTokenBudget: number;
  /** Tokens one person may use per calendar month (FR-AI-12). Unset = only the shared budget applies. */
  userMonthlyTokenBudget?: number;
  /** Provider calls per proposal, the first answer included (default 3). */
  maxAttempts?: number;
  maxTokensPerCall?: number;
  /** Called before each budget check so settings changed on the AI settings page apply without a restart. */
  refresh?: () => Promise<unknown>;
}

interface Candidate {
  status: 'proposed' | 'needs_clarification' | 'invalid';
  problems: string[];
  body?: WorkflowBody | ScreenBody;
  review?: string[];
}

/**
 * Checks one untrusted answer against the draft body. Pure apart from `validate`, which runs the
 * platform's own design-time validation on the candidate body.
 */
export async function evaluateAnswer(
  kind: 'workflow' | 'screen',
  base: WorkflowBody | ScreenBody,
  output: unknown,
  validate: (body: WorkflowBody | ScreenBody) => Promise<string[]>,
): Promise<Candidate> {
  const shape = kind === 'workflow' ? checkChangeSet(output) : checkScreenChangeSet(output);
  if (shape.length) return { status: 'invalid', problems: shape };
  const cs = output as ChangeSet | ScreenChangeSet;
  if (cs.ops.length === 0) {
    return cs.questions.length ? { status: 'needs_clarification', problems: [] } : { status: 'invalid', problems: ['the answer has no operations and no questions'] };
  }
  let body: WorkflowBody | ScreenBody;
  let review: string[];
  try {
    if (kind === 'workflow') {
      const wf = base as WorkflowBody;
      const graph = applyChangeSet(wf.graph, cs as ChangeSet);
      // A screen bound to a task that no longer exists is unbound, and the reviewer is told.
      const ids = new Set(graph.nodes.filter((n) => n.type === 'task').map((n) => n.id));
      const screens = Object.fromEntries(Object.entries(wf.screens ?? {}).filter(([nodeId]) => ids.has(nodeId)));
      const unbound = Object.entries(wf.screens ?? {}).filter(([nodeId]) => !ids.has(nodeId));
      body = { ...wf, graph, ...(wf.screens ? { screens } : {}) };
      const layout = placeNewNodes((wf as { layout?: Layout }).layout, graph);
      if (layout) (body as { layout?: Layout }).layout = layout;
      review = [...describeDiff(diffGraphs(wf.graph, graph)), ...unbound.map(([nodeId, key]) => `- เลิกผูกหน้าจอ ${key} กับขั้นตอน ${nodeId}`)];
    } else {
      body = applyScreenChangeSet(base as ScreenBody, cs as ScreenChangeSet);
      review = describeScreenDiff(base as ScreenBody, body as ScreenBody);
    }
  } catch (err) {
    if (err instanceof ValidationError) return { status: 'invalid', problems: err.message.split('\n').map((l) => l.replace(/^- /, '')).filter(Boolean) };
    throw err;
  }
  const problems = await validate(body);
  if (problems.length) return { status: 'invalid', problems };
  return { status: 'proposed', problems: [], body, review };
}

type Layout = Record<string, { x: number; y: number }>;

/**
 * Keeps the Builder layout readable after a proposal: removed nodes leave the layout, and each new
 * node is placed below and to the right of a step that leads into it.
 */
function placeNewNodes(layout: Layout | undefined, graph: WorkflowBody['graph']): Layout | undefined {
  if (!layout) return undefined;
  const ids = new Set(graph.nodes.map((n) => n.id));
  const out: Layout = Object.fromEntries(Object.entries(layout).filter(([id]) => ids.has(id)));
  let lowest = Math.max(0, ...Object.values(out).map((p) => p.y));
  let pending = graph.nodes.filter((n) => !out[n.id]).map((n) => n.id);
  while (pending.length) {
    const next = pending.find((id) => graph.edges.some((e) => e.to === id && out[e.from]));
    const id = next ?? pending[0]!;
    const from = graph.edges.find((e) => e.to === id && out[e.from]);
    const taken = (p: { x: number; y: number }) => Object.values(out).some((q) => Math.abs(q.x - p.x) < 60 && Math.abs(q.y - p.y) < 60);
    let pos = from ? { x: out[from.from]!.x + 120, y: out[from.from]!.y + 130 } : { x: 80, y: (lowest += 140) };
    while (taken(pos)) pos = { x: pos.x + 60, y: pos.y + 60 };
    out[id] = pos;
    pending = pending.filter((p) => p !== id);
  }
  return out;
}

export interface InsightsResult {
  status: 'suggested' | 'invalid' | 'unavailable' | 'budget_exceeded' | 'no_data';
  provider: string;
  template: string;
  attempts: number;
  summary: string;
  assumptions: string[];
  questions: string[];
  problems: string[];
  findings: Insights['findings'];
}

export class AiAssistant {
  private readonly policy: Policy;

  constructor(
    private readonly db: Db,
    private readonly artifacts: ArtifactService,
    private readonly sims: SimulationService | null,
    private readonly opts: AssistantOptions,
  ) {
    this.policy = new Policy(db);
  }

  get providerName(): string {
    return this.opts.provider.name;
  }

  /**
   * FR-AI-07: the AI suggests simulation cases for a workflow version. Nothing is saved: each case
   * is checked and run in the sandbox (mock users, mock APIs, virtual clock), and a person saves
   * the ones they want through the normal case API. Same gateway, redaction and budgets as proposals.
   */
  async suggestCases(p: Principal, versionId: string, request = 'Suggest simulation cases for this workflow'): Promise<CaseSuggestions> {
    const v = await this.artifacts.get(versionId);
    if (v.kind !== 'workflow') throw new ValidationError('test cases are suggested for a workflow');
    await this.policy.enforce(p, 'workflow.edit', { type: v.kind, id: v.key });
    if (!this.sims) throw new ValidationError('simulation is not available on this environment');
    const text = request.trim();
    if (!text || text.length > 4000) throw new ValidationError('describe what to test in 1 to 4000 characters');
    const red = redact(text);
    const shown = redactJson(v.body);
    for (const [k, n] of Object.entries(shown.counts)) red.counts[k as keyof typeof red.counts] = (red.counts[k as keyof typeof red.counts] ?? 0) + (n ?? 0);
    const out: CaseSuggestions = { status: 'suggested', provider: this.opts.provider.name, template: CASES_TEMPLATE, attempts: 0, summary: '', assumptions: [], questions: [], problems: [], cases: [] };
    const usage: Array<{ attempt: number; model: string | null; input: number; output: number; outcome: string }> = [];

    if (await this.overBudget(p, out.problems)) {
      out.status = 'budget_exceeded';
    } else {
      const max = this.opts.maxAttempts ?? 3;
      const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
      let prompt = casesPrompt(shown.value as WorkflowBody, red.text);
      for (let attempt = 1; attempt <= max; attempt++) {
        out.attempts = attempt;
        let response;
        try {
          response = await this.opts.provider.complete({ system: CASES_SYSTEM, prompt, history: [...history], schema: caseSetSchema, maxTokens: this.opts.maxTokensPerCall ?? 16000 });
        } catch (err) {
          const reason = err instanceof AiUnavailableError ? err.message : `provider error: ${(err as Error).message}`;
          usage.push({ attempt, model: null, input: 0, output: 0, outcome: 'unavailable' });
          out.status = 'unavailable';
          out.problems = [`AI ใช้งานไม่ได้ขณะนี้ แก้ไขด้วยตนเองได้ตามปกติ (${reason})`];
          break;
        }
        const set = response.output as CaseSet;
        const checked = checkCaseSet(set);
        const reports: Array<{ case: SimCase; report: SimReport }> = [];
        const problems = [...checked.problems];
        if (!problems.length) {
          for (const c of checked.cases) {
            try { reports.push({ case: c, report: await this.sims.run(p, v.id, c) }); } catch (err) { problems.push(`${c.name}: ${(err as Error).message}`); }
          }
        }
        usage.push({ attempt, model: response.model, input: response.usage.inputTokens, output: response.usage.outputTokens, outcome: problems.length ? 'invalid' : 'suggested' });
        out.summary = set?.summary ?? '';
        out.assumptions = set?.assumptions ?? [];
        out.questions = set?.questions ?? [];
        if (!problems.length) {
          out.problems = [];
          out.status = 'suggested';
          out.cases = reports.map(({ case: c, report }) => ({ name: c.name, body: c, passed: report.passed, failed: report.steps.filter((s) => !s.ok).map((s) => s.message ?? s.step) }));
          if (!out.cases.length) out.status = out.questions.length ? 'needs_clarification' : 'invalid';
          break;
        }
        out.problems = problems;
        out.status = 'invalid';
        history.push({ role: 'user', content: prompt }, { role: 'assistant', content: JSON.stringify(response.output) });
        prompt = casesRepair(response.output, problems);
      }
    }

    await withTransaction(this.db, async (tx) => {
      for (const u of usage) {
        await tx.query(
          `INSERT INTO design.ai_usage (proposal_id, actor, provider, model, template, attempt, input_tokens, output_tokens, outcome, redactions)
           VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [p.userId, this.opts.provider.name, u.model, CASES_TEMPLATE, u.attempt, u.input, u.output, u.outcome, JSON.stringify(red.counts)]);
      }
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, 'ai.suggest_cases', 'workflow_version', $3, 'info', $4)`,
        [p.userId, p.subject, v.id, { status: out.status, attempts: out.attempts, template: CASES_TEMPLATE, provider: this.opts.provider.name, cases: out.cases.length }]);
    });
    return out;
  }

  /**
   * FR-AI-04: the AI picks and names the operations of a connector drafted from an OpenAPI document.
   * The draft is built by the platform; the answer is validated and applied by code, and nothing is
   * saved or called. Same gateway, redaction, budgets, usage log and audit as the other AI calls.
   */
  async suggestConnector(p: Principal, spec: unknown, request: string): Promise<ConnectorSuggestion> {
    await this.policy.enforce(p, 'integration.read', { type: 'connector' });
    const text = request.trim();
    if (!text || text.length > 4000) throw new ValidationError('describe what the connector is for in 1 to 4000 characters');
    let base: OpenApiDraft;
    try { base = draftFromOpenApi(spec); } catch (err) { throw new ValidationError((err as Error).message); }
    const red = redact(text);
    const shown = connectorPrompt(base, red.text);
    for (const [k, n] of Object.entries(shown.counts)) red.counts[k as keyof typeof red.counts] = (red.counts[k as keyof typeof red.counts] ?? 0) + (n ?? 0);
    const out: ConnectorSuggestion = { status: 'suggested', provider: this.opts.provider.name, template: CONNECTOR_TEMPLATE, attempts: 0, summary: '', assumptions: [], questions: [], problems: [], draft: null };
    const usage: Array<{ attempt: number; model: string | null; input: number; output: number; outcome: string }> = [];

    if (await this.overBudget(p, out.problems)) {
      out.status = 'budget_exceeded';
    } else {
      const max = this.opts.maxAttempts ?? 3;
      const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
      let prompt = shown.prompt;
      for (let attempt = 1; attempt <= max; attempt++) {
        out.attempts = attempt;
        let response;
        try {
          response = await this.opts.provider.complete({ system: CONNECTOR_SYSTEM, prompt, history: [...history], schema: connectorNamesSchema, maxTokens: this.opts.maxTokensPerCall ?? 16000 });
        } catch (err) {
          const reason = err instanceof AiUnavailableError ? err.message : `provider error: ${(err as Error).message}`;
          usage.push({ attempt, model: null, input: 0, output: 0, outcome: 'unavailable' });
          out.status = 'unavailable';
          out.problems = [`AI ใช้งานไม่ได้ขณะนี้ แก้ไขด้วยตนเองได้ตามปกติ (${reason})`];
          break;
        }
        const answer = response.output as { summary?: string; assumptions?: string[]; questions?: string[] };
        const applied = applyConnectorNames(base, response.output);
        usage.push({ attempt, model: response.model, input: response.usage.inputTokens, output: response.usage.outputTokens, outcome: applied.draft ? 'suggested' : 'invalid' });
        out.summary = answer?.summary ?? '';
        out.assumptions = answer?.assumptions ?? [];
        out.questions = answer?.questions ?? [];
        if (applied.draft) {
          out.status = 'suggested';
          out.problems = [];
          out.draft = applied.draft;
          break;
        }
        out.status = 'invalid';
        out.problems = applied.problems;
        history.push({ role: 'user', content: prompt }, { role: 'assistant', content: JSON.stringify(response.output) });
        prompt = connectorRepair(response.output, applied.problems);
      }
    }

    await withTransaction(this.db, async (tx) => {
      for (const u of usage) {
        await tx.query(
          `INSERT INTO design.ai_usage (proposal_id, actor, provider, model, template, attempt, input_tokens, output_tokens, outcome, redactions)
           VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [p.userId, this.opts.provider.name, u.model, CONNECTOR_TEMPLATE, u.attempt, u.input, u.output, u.outcome, JSON.stringify(red.counts)]);
      }
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, 'ai.suggest_connector', 'connector_draft', $3, 'info', $4)`,
        [p.userId, p.subject, 'openapi', { status: out.status, attempts: out.attempts, template: CONNECTOR_TEMPLATE, provider: this.opts.provider.name, operations: out.draft ? Object.keys(out.draft.config.operations).length : 0 }]);
    });
    return out;
  }

  /**
   * FR-AI-06: the AI reads the aggregate timings of a workflow (the caller has already checked the
   * person may read them) and points at bottlenecks. Advice only: nothing is changed or saved.
   * Only counts, durations and step labels go to the model, never instance data.
   */
  async insights(p: Principal, stats: WorkflowStats, request = 'Where are the bottlenecks of this workflow and what should we change?'): Promise<InsightsResult> {
    const text = request.trim();
    if (!text || text.length > 2000) throw new ValidationError('ask in 1 to 2000 characters');
    const red = redact(text);
    const out: InsightsResult = { status: 'suggested', provider: this.opts.provider.name, template: INSIGHTS_TEMPLATE, attempts: 0, summary: '', assumptions: [], questions: [], problems: [], findings: [] };
    const usage: Array<{ attempt: number; model: string | null; input: number; output: number; outcome: string }> = [];
    if (!stats.steps.length && !stats.waiting.length) {
      out.status = 'no_data';
      out.summary = 'ยังไม่มีข้อมูลการทำงานของ workflow นี้พอให้วิเคราะห์';
      return out;
    }
    if (await this.overBudget(p, out.problems)) {
      out.status = 'budget_exceeded';
    } else {
      const max = this.opts.maxAttempts ?? 3;
      const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
      let prompt = insightsPrompt(stats, red.text);
      for (let attempt = 1; attempt <= max; attempt++) {
        out.attempts = attempt;
        let response;
        try {
          response = await this.opts.provider.complete({ system: INSIGHTS_SYSTEM, prompt, history: [...history], schema: insightsSchema, maxTokens: this.opts.maxTokensPerCall ?? 16000 });
        } catch (err) {
          const reason = err instanceof AiUnavailableError ? err.message : `provider error: ${(err as Error).message}`;
          usage.push({ attempt, model: null, input: 0, output: 0, outcome: 'unavailable' });
          out.status = 'unavailable';
          out.problems = [`AI ใช้งานไม่ได้ขณะนี้ (${reason})`];
          break;
        }
        const answer = response.output as Insights;
        const problems = insightsProblems(stats, answer);
        usage.push({ attempt, model: response.model, input: response.usage.inputTokens, output: response.usage.outputTokens, outcome: problems.length ? 'invalid' : 'suggested' });
        if (!problems.length) {
          out.problems = [];
          out.status = 'suggested';
          out.summary = answer.summary ?? '';
          out.assumptions = answer.assumptions ?? [];
          out.questions = answer.questions ?? [];
          out.findings = answer.findings;
          break;
        }
        out.problems = problems;
        out.status = 'invalid';
        history.push({ role: 'user', content: prompt }, { role: 'assistant', content: JSON.stringify(response.output) });
        prompt = insightsRepair(response.output, problems);
      }
    }
    await withTransaction(this.db, async (tx) => {
      for (const u of usage) {
        await tx.query(
          `INSERT INTO design.ai_usage (proposal_id, actor, provider, model, template, attempt, input_tokens, output_tokens, outcome, redactions)
           VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [p.userId, this.opts.provider.name, u.model, INSIGHTS_TEMPLATE, u.attempt, u.input, u.output, u.outcome, JSON.stringify(red.counts)]);
      }
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, 'ai.process_insights', 'workflow', $3, 'info', $4)`,
        [p.userId, p.subject, stats.key, { status: out.status, attempts: out.attempts, template: INSIGHTS_TEMPLATE, provider: this.opts.provider.name, findings: out.findings.length }]);
    });
    return out;
  }

  /** True (and says why) when the shared or the personal monthly budget is used up. */
  private async overBudget(p: Principal, problems: string[]): Promise<boolean> {
    await this.opts.refresh?.();
    const limit = this.opts.monthlyTokenBudget;
    const used = await this.usedThisMonth();
    if (used >= limit) {
      problems.push(`ใช้ AI ครบโควตาเดือนนี้แล้ว (${used} จาก ${limit} token) แก้ไขด้วยตนเองได้ตามปกติ`);
      return true;
    }
    const userLimit = this.opts.userMonthlyTokenBudget;
    if (userLimit !== undefined) {
      const userUsed = await this.usedThisMonth(p.userId);
      if (userUsed >= userLimit) {
        problems.push(`คุณใช้โควตา AI ส่วนตัวของเดือนนี้ครบแล้ว (${userUsed} จาก ${userLimit} token) แก้ไขด้วยตนเองได้ตามปกติ`);
        return true;
      }
    }
    return false;
  }

  async usedThisMonth(userId?: string): Promise<number> {
    const r = userId
      ? await this.db.query<{ used: string }>(
        `SELECT COALESCE(sum(input_tokens + output_tokens), 0) AS used FROM design.ai_usage WHERE created_at >= date_trunc('month', now()) AND actor = $1`, [userId])
      : await this.db.query<{ used: string }>(
        `SELECT COALESCE(sum(input_tokens + output_tokens), 0) AS used FROM design.ai_usage WHERE created_at >= date_trunc('month', now())`);
    return Number(r.rows[0]!.used);
  }

  async status(p: Principal) {
    await this.policy.enforce(p, 'workflow.read', { type: 'ai', id: 'assistant' });
    await this.opts.refresh?.();
    return {
      provider: this.opts.provider.name,
      enabled: this.opts.provider.name !== 'off',
      templates: CURRENT_TEMPLATE,
      budget: { used: await this.usedThisMonth(), limit: this.opts.monthlyTokenBudget },
      userBudget: this.opts.userMonthlyTokenBudget === undefined ? null : { used: await this.usedThisMonth(p.userId), limit: this.opts.userMonthlyTokenBudget },
    };
  }

  async propose(p: Principal, versionId: string, request: string): Promise<ProposalView> {
    const v = await this.artifacts.get(versionId);
    await this.policy.enforce(p, 'workflow.edit', { type: v.kind, id: v.key });
    if (v.status !== 'draft') throw new ValidationError(`the AI works on drafts; this version is ${v.status}`);
    const text = request.trim();
    if (!text || text.length > 4000) throw new ValidationError('describe the change in 1 to 4000 characters');
    const template = TEMPLATES[CURRENT_TEMPLATE[v.kind]]!;
    const red = redact(text);
    // The artifact goes to the model too, so its text values are redacted like the request.
    const shown = redactJson(v.body);
    for (const [k, n] of Object.entries(shown.counts)) red.counts[k as keyof typeof red.counts] = (red.counts[k as keyof typeof red.counts] ?? 0) + (n ?? 0);
    const provider = this.opts.provider;
    const usage: Array<{ attempt: number; model: string | null; input: number; output: number; outcome: string }> = [];
    const result: ProposalResultBody = { review: [], assumptions: [], questions: [], problems: [] };
    let status: ProposalStatus;
    let changeSet: ChangeSet | ScreenChangeSet | null = null;
    let attempts = 0;

    await this.opts.refresh?.();
    const limit = this.opts.monthlyTokenBudget;
    const used = await this.usedThisMonth();
    const userLimit = this.opts.userMonthlyTokenBudget;
    const userUsed = userLimit === undefined ? 0 : await this.usedThisMonth(p.userId);
    if (used >= limit) {
      status = 'budget_exceeded';
      result.problems = [`ใช้ AI ครบโควตาเดือนนี้แล้ว (${used} จาก ${limit} token) แก้ไขด้วยตนเองได้ตามปกติ`];
    } else if (userLimit !== undefined && userUsed >= userLimit) {
      status = 'budget_exceeded';
      result.problems = [`คุณใช้โควตา AI ส่วนตัวของเดือนนี้ครบแล้ว (${userUsed} จาก ${userLimit} token) แก้ไขด้วยตนเองได้ตามปกติ`];
    } else {
      ({ status, changeSet } = await this.loop(v, template, red.text, shown.value, result, usage, (n) => (attempts = n)));
    }

    if (status === 'proposed' && result.body) {
      try {
        result.impact = (await this.artifacts.impact(p, v.id, result.body)).workflows;
      } catch (err) {
        result.problems.push(`impact analysis failed: ${(err as Error).message}`);
      }
      if (this.sims) {
        try {
          result.regression = (await this.sims.check(p, v.id, result.body)).map(summarize);
        } catch (err) {
          result.problems.push(`regression run failed: ${(err as Error).message}`);
        }
      }
    }

    return withTransaction(this.db, async (tx) => {
      const row = await tx.query<{ id: string; created_at: string }>(
        `INSERT INTO design.ai_proposals (version_id, base_checksum, request, template, provider, status, attempts, change_set, result, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id, created_at`,
        [v.id, v.checksum, red.text, template.id, provider.name, status, attempts, changeSet === null ? null : JSON.stringify(changeSet), JSON.stringify(result), p.userId]);
      const id = row.rows[0]!.id;
      for (const u of usage) {
        await tx.query(
          `INSERT INTO design.ai_usage (proposal_id, actor, provider, model, template, attempt, input_tokens, output_tokens, outcome, redactions)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [id, p.userId, provider.name, u.model, template.id, u.attempt, u.input, u.output, u.outcome, JSON.stringify(red.counts)]);
      }
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, 'ai.propose', 'ai_proposal', $3, 'info', $4)`,
        [p.userId, p.subject, id, { versionId: v.id, status, attempts, template: template.id, provider: provider.name }]);
      return this.view({ id, version_id: v.id, status, template: template.id, provider: provider.name, attempts, request: red.text, change_set: changeSet, result, created_at: row.rows[0]!.created_at, created_by: p.username });
    });
  }

  /** The validator loop: ask, check, and on a rejected answer ask again with the problems. */
  private async loop(
    v: VersionView,
    template: PromptTemplate,
    request: string,
    promptBody: unknown,
    result: ProposalResultBody,
    usage: Array<{ attempt: number; model: string | null; input: number; output: number; outcome: string }>,
    setAttempts: (n: number) => void,
  ): Promise<{ status: ProposalStatus; changeSet: ChangeSet | ScreenChangeSet | null }> {
    const max = this.opts.maxAttempts ?? 3;
    const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    let prompt = template.prompt(promptBody, request);
    for (let attempt = 1; attempt <= max; attempt++) {
      setAttempts(attempt);
      let response;
      try {
        response = await this.opts.provider.complete({ system: template.system, prompt, history: [...history], schema: template.schema, maxTokens: this.opts.maxTokensPerCall ?? 16000 });
      } catch (err) {
        const reason = err instanceof AiUnavailableError ? err.message : `provider error: ${(err as Error).message}`;
        usage.push({ attempt, model: null, input: 0, output: 0, outcome: 'unavailable' });
        result.problems = [`AI ใช้งานไม่ได้ขณะนี้ แก้ไขด้วยตนเองได้ตามปกติ (${reason})`];
        return { status: 'unavailable', changeSet: null };
      }
      const c = await evaluateAnswer(template.kind, v.body, response.output, (body) => this.artifacts.validateBody(v.id, body));
      usage.push({ attempt, model: response.model, input: response.usage.inputTokens, output: response.usage.outputTokens, outcome: c.status });
      const cs = c.status === 'invalid' && (template.kind === 'workflow' ? checkChangeSet(response.output) : checkScreenChangeSet(response.output)).length
        ? null : response.output as ChangeSet | ScreenChangeSet;
      if (cs) {
        result.summary = cs.summary;
        result.assumptions = cs.assumptions;
        result.questions = cs.questions;
      }
      if (c.status !== 'invalid') {
        result.problems = [];
        if (c.status === 'proposed') {
          result.body = c.body;
          result.review = c.review ?? [];
        }
        return { status: c.status, changeSet: cs };
      }
      result.problems = c.problems;
      history.push({ role: 'user', content: prompt }, { role: 'assistant', content: JSON.stringify(response.output) });
      prompt = template.repair(response.output, c.problems);
      if (attempt === max) return { status: 'invalid', changeSet: cs };
    }
    return { status: 'invalid', changeSet: null };
  }

  async list(p: Principal, versionId: string): Promise<ProposalView[]> {
    const v = await this.artifacts.get(versionId);
    await this.policy.enforce(p, 'workflow.read', { type: v.kind, id: v.key });
    const { rows } = await this.db.query(
      `SELECT pr.*, u.username AS created_by FROM design.ai_proposals pr JOIN iam.users u ON u.id = pr.created_by
        WHERE pr.version_id = $1 ORDER BY pr.created_at DESC LIMIT 20`, [versionId]);
    return rows.map((r) => this.view(r));
  }

  /**
   * A person applies a proposal to the draft. The draft must not have changed since the proposal
   * was made, and the person needs the edit lock, as for any save. Nothing is submitted.
   */
  async apply(p: Principal, proposalId: string): Promise<VersionView> {
    const pr = await this.row(proposalId);
    const v = await this.artifacts.get(pr.version_id);
    await this.policy.enforce(p, 'workflow.edit', { type: v.kind, id: v.key });
    if (pr.status !== 'proposed') throw new ConflictError(`this proposal is ${pr.status}; only a valid proposal can be applied`);
    if (v.status !== 'draft') throw new ConflictError(`the version is ${v.status}, not a draft`);
    if (v.checksum !== pr.base_checksum) throw new ConflictError('the draft changed after this proposal was made; ask the AI again on the current draft');
    const body = pr.result.body!;
    // Validate again on the server instead of trusting what was stored.
    const problems = await this.artifacts.validateBody(v.id, body);
    if (problems.length) throw new ValidationError(`the proposal is no longer valid:\n- ${problems.join('\n- ')}`);
    await this.artifacts.acquireLock(p, v.id);
    const saved = await this.artifacts.saveDraft(p, v.id, body, v.rowVersion);
    await withTransaction(this.db, async (tx) => {
      const r = await tx.query(`UPDATE design.ai_proposals SET status = 'applied', decided_by = $2, decided_at = now() WHERE id = $1 AND status = 'proposed'`, [proposalId, p.userId]);
      if (!r.rowCount) throw new ConflictError('this proposal was already decided');
      await tx.query(
        `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, 'ai.apply', 'ai_proposal', $3, 'info', $4)`,
        [p.userId, p.subject, proposalId, { versionId: v.id, checksum: checksum(body) }]);
    });
    return saved;
  }

  async discard(p: Principal, proposalId: string): Promise<void> {
    const pr = await this.row(proposalId);
    const v = await this.artifacts.get(pr.version_id);
    await this.policy.enforce(p, 'workflow.edit', { type: v.kind, id: v.key });
    const r = await this.db.query(
      `UPDATE design.ai_proposals SET status = 'discarded', decided_by = $2, decided_at = now() WHERE id = $1 AND status NOT IN ('applied', 'discarded')`,
      [proposalId, p.userId]);
    if (!r.rowCount) throw new ConflictError('this proposal was already decided');
  }

  private async row(id: string) {
    const r = await this.db.query('SELECT * FROM design.ai_proposals WHERE id = $1', [id]);
    if (!r.rowCount) throw new NotFoundError(`proposal ${id} not found`);
    return r.rows[0] as { version_id: string; status: ProposalStatus; base_checksum: string; result: ProposalResultBody };
  }

  private view(r: Record<string, any>): ProposalView {
    return {
      id: r.id,
      versionId: r.version_id,
      status: r.status,
      template: r.template,
      provider: r.provider,
      attempts: r.attempts,
      request: r.request,
      changeSet: r.change_set,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
      createdBy: r.created_by,
      ...(r.result as ProposalResultBody),
    };
  }
}

function summarize(s: SuiteResult) {
  return { workflow: s.workflow, total: s.total, passed: s.passed, failed: s.results.filter((r) => !r.passed).map((r) => r.case) };
}
