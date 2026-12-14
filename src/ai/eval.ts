import { INSIGHTS_SYSTEM, INSIGHTS_TEMPLATE } from './insights.js';
import type { ScreenBody, WorkflowBody } from '../design/artifacts.js';
import { workflowDataProblems } from '../data/workflow-data.js';
import { ValidationError } from '../engine/errors.js';
import { ComponentRegistry } from '../ui/registry.js';
import { validateScreen } from '../ui/screen.js';
import { evaluateAnswer } from './assistant.js';
import { goldenScreens, goldenWorkflow } from './golden/bases.js';
import { GOLDEN_SET, type GoldenCase } from './golden/cases.js';
import { CURRENT_TEMPLATE, TEMPLATES } from './prompts.js';
import { AiUnavailableError, type AiProvider } from './provider.js';
import { redact } from './redact.js';
import { CASES_SYSTEM, CASES_TEMPLATE } from './testcases.js';
import { CONNECTOR_SYSTEM, CONNECTOR_TEMPLATE } from './connector-names.js';
import type { Recording } from './recorded-provider.js';

/**
 * Eval harness for the Golden Set (Phase 5, item 6). Runs each case through the same validator
 * loop the AI Assistant uses (same templates, same checks, same repair prompt), without a database.
 * A case passes when the final status is the expected one and, for a proposal, the code check holds.
 * Gate: at least 90% of cases pass.
 */

export const GOLDEN_THRESHOLD = 0.9;

export interface CaseResult {
  id: string;
  passed: boolean;
  status: string;
  attempts: number;
  problems: string[];
  review: string[];
  tokens: number;
}

export interface EvalReport {
  provider: string;
  total: number;
  passed: number;
  rate: number;
  /** Cases that needed the repair prompt and then passed. */
  repaired: number;
  tokens: number;
  results: CaseResult[];
}

const registry = new ComponentRegistry();

/** The platform's design-time checks, without a database: graph + data checks, or screen rules. */
export async function offlineValidate(kind: 'workflow' | 'screen', body: WorkflowBody | ScreenBody, screenKey?: string): Promise<string[]> {
  try {
    if (kind === 'workflow') {
      const wf = body as WorkflowBody;
      const screens = new Map(Object.entries(wf.screens ?? {}).map(([nodeId, key]) => [nodeId, goldenScreens[key]!]));
      return workflowDataProblems(wf.graph, screens, new Map());
    }
    validateScreen({ ...(body as ScreenBody), key: screenKey ?? 'golden', version: 1 }, registry);
    return [];
  } catch (err) {
    if (err instanceof ValidationError) return err.message.split('\n').filter(Boolean);
    throw err;
  }
}

function baseOf(c: GoldenCase): WorkflowBody | ScreenBody {
  return c.kind === 'workflow' ? goldenWorkflow : goldenScreens[c.screen ?? 'scr_design']!;
}

export async function runCase(provider: AiProvider, c: GoldenCase, maxAttempts = 3): Promise<CaseResult> {
  const template = TEMPLATES[CURRENT_TEMPLATE[c.kind]]!;
  const base = baseOf(c);
  const history: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let prompt = template.prompt(base, redact(c.request).text);
  let tokens = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let res;
    try {
      res = await provider.complete({ system: template.system, prompt, history: [...history], schema: template.schema, maxTokens: 16000 });
    } catch (err) {
      const why = err instanceof AiUnavailableError ? err.message : (err as Error).message;
      return { id: c.id, passed: false, status: 'unavailable', attempts: attempt, problems: [why], review: [], tokens };
    }
    tokens += res.usage.inputTokens + res.usage.outputTokens;
    const r = await evaluateAnswer(c.kind, base, res.output, (b) => offlineValidate(c.kind, b, c.screen));
    if (r.status !== 'invalid' || attempt === maxAttempts) {
      const passed = r.status === c.expect && (r.status !== 'proposed' || !c.check || c.check(r.body as WorkflowBody & ScreenBody));
      return { id: c.id, passed, status: r.status, attempts: attempt, problems: r.problems, review: r.review ?? [], tokens };
    }
    history.push({ role: 'user', content: prompt }, { role: 'assistant', content: JSON.stringify(res.output) });
    prompt = template.repair(res.output, r.problems);
  }
  throw new Error('unreachable');
}

export async function runGoldenSet(provider: AiProvider, cases: GoldenCase[] = GOLDEN_SET): Promise<EvalReport> {
  const results: CaseResult[] = [];
  for (const c of cases) results.push(await runCase(provider, c));
  const passed = results.filter((r) => r.passed).length;
  return {
    provider: provider.name,
    total: results.length,
    passed,
    rate: results.length ? passed / results.length : 0,
    repaired: results.filter((r) => r.passed && r.attempts > 1).length,
    tokens: results.reduce((s, r) => s + r.tokens, 0),
    results,
  };
}

/** Recordings of the Golden Set for the recorded provider. */
export function goldenRecordings(): Recording[] {
  return GOLDEN_SET.map((c) => ({ template: CURRENT_TEMPLATE[c.kind], request: redact(c.request).text, outputs: c.recorded }));
}

export const templateOfSystem = (system: string) => (system === CASES_SYSTEM ? CASES_TEMPLATE : system === CONNECTOR_SYSTEM ? CONNECTOR_TEMPLATE : system === INSIGHTS_SYSTEM ? INSIGHTS_TEMPLATE : Object.values(TEMPLATES).find((t) => t.system === system)?.id);
