/**
 * The AI agent settings page (platform admin): read the settings and the month's usage, change the
 * settings, reset to the environment's defaults, test the connection. Every change and every test is
 * written to the audit log; the API key is never read, returned or logged (see config.ts).
 */
import type { Db } from '../db/pool.js';
import { ValidationError } from '../engine/errors.js';
import type { Principal } from '../iam/directory.js';
import { Policy } from '../iam/policy.js';
import { DEFAULT_MODEL } from './anthropic-provider.js';
import { AI_PROVIDERS, parseConfig, scrubSecrets, type AiConfig, type AiConfigService, type ConnectionTest } from './config.js';

export interface AiAdminView {
  config: AiConfig;
  /** The model actually used when `config.model` is empty. */
  defaultModel: string;
  /** 'saved' = set on this page; 'environment' = AI_* variables or the built-in defaults. */
  source: 'saved' | 'environment';
  defaults: AiConfig;
  updatedAt: string | null;
  updatedBy: string | null;
  /** Whether ANTHROPIC_API_KEY is set on the API. The key itself is never sent. */
  apiKeyConfigured: boolean;
  providers: readonly string[];
  usage: {
    used: number;
    limit: number;
    calls: number;
    byUser: Array<{ user: string; tokens: number; calls: number }>;
    byOutcome: Array<{ outcome: string; calls: number }>;
    byDay: Array<{ day: string; tokens: number }>;
  };
}

export class AiAdmin {
  private readonly policy: Policy;
  constructor(private readonly db: Db, private readonly cfg: AiConfigService, private readonly defaults: AiConfig) {
    this.policy = new Policy(db);
  }

  private async audit(p: Principal, action: string, data: Record<string, unknown>) {
    await this.db.query(
      `INSERT INTO audit.log (actor_id, actor_subject, action, resource_type, resource_id, decision, data) VALUES ($1, $2, $3, 'settings', 'ai_config', 'info', $4)`,
      [p.userId, p.subject, action, data]);
  }

  async view(p: Principal): Promise<AiAdminView> {
    await this.policy.enforce(p, 'iam.manage', { type: 'settings', id: 'ai_config' });
    const config = await this.cfg.refresh(true);
    const u = this.cfg.isSaved ? await this.cfg.updatedBy() : null;
    const [total, byUser, byOutcome, byDay] = await Promise.all([
      this.db.query<{ used: string; calls: string }>(`SELECT COALESCE(sum(input_tokens + output_tokens), 0) AS used, count(*) AS calls FROM design.ai_usage WHERE created_at >= date_trunc('month', now())`),
      this.db.query<{ user: string; tokens: string; calls: string }>(
        `SELECT COALESCE(u.email, u.username) AS "user", sum(a.input_tokens + a.output_tokens) AS tokens, count(*) AS calls
         FROM design.ai_usage a JOIN iam.users u ON u.id = a.actor WHERE a.created_at >= date_trunc('month', now()) GROUP BY 1 ORDER BY 2 DESC LIMIT 20`),
      this.db.query<{ outcome: string; calls: string }>(`SELECT outcome, count(*) AS calls FROM design.ai_usage WHERE created_at >= date_trunc('month', now()) GROUP BY 1 ORDER BY 2 DESC`),
      this.db.query<{ day: string; tokens: string }>(
        `SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, sum(input_tokens + output_tokens) AS tokens
         FROM design.ai_usage WHERE created_at >= now() - interval '30 days' GROUP BY 1 ORDER BY 1`),
    ]);
    return {
      config, defaultModel: DEFAULT_MODEL, source: this.cfg.isSaved ? 'saved' : 'environment', defaults: this.defaults,
      updatedAt: u?.at ?? null, updatedBy: u?.by ?? null, apiKeyConfigured: this.cfg.apiKeyConfigured, providers: AI_PROVIDERS,
      usage: {
        used: Number(total.rows[0]!.used), limit: config.monthlyTokenBudget, calls: Number(total.rows[0]!.calls),
        byUser: byUser.rows.map((r) => ({ user: r.user, tokens: Number(r.tokens), calls: Number(r.calls) })),
        byOutcome: byOutcome.rows.map((r) => ({ outcome: r.outcome, calls: Number(r.calls) })),
        byDay: byDay.rows.map((r) => ({ day: r.day, tokens: Number(r.tokens) })),
      },
    };
  }

  /**
   * Saves the settings. Switching TO the real model needs `confirmRealModel: true` (ADR-006: the
   * owner approves real-model use, dev/test data only) and the key must already be set on the API.
   */
  async update(p: Principal, body: unknown): Promise<AiAdminView> {
    await this.policy.enforce(p, 'iam.manage', { type: 'settings', id: 'ai_config' });
    const next = parseConfig(body);
    const before = await this.cfg.refresh(true);
    if (next.provider === 'anthropic') {
      if (!this.cfg.apiKeyConfigured) throw new ValidationError('ANTHROPIC_API_KEY is not set on the API; set it in the environment first (the key is never entered or stored on this page)');
      const confirmed = (body as { confirmRealModel?: unknown }).confirmRealModel === true;
      if (before.provider !== 'anthropic' && !confirmed) {
        throw new ValidationError('switching to the real model needs confirmation: it sends redacted workflow text to Anthropic and needs the owner\'s approval (ADR-006); send confirmRealModel: true');
      }
    }
    await this.cfg.save(p.userId, next);
    await this.audit(p, 'ai.settings.update', {
      before: { provider: before.provider, model: before.model, monthlyTokenBudget: before.monthlyTokenBudget, userMonthlyTokenBudget: before.userMonthlyTokenBudget },
      after: next, confirmedRealModel: next.provider === 'anthropic' && before.provider !== 'anthropic',
    });
    return this.view(p);
  }

  /** Forget the saved settings; the environment's values apply again. */
  async reset(p: Principal): Promise<AiAdminView> {
    await this.policy.enforce(p, 'iam.manage', { type: 'settings', id: 'ai_config' });
    const before = await this.cfg.refresh(true);
    await this.cfg.reset();
    await this.audit(p, 'ai.settings.reset', { before, after: this.cfg.config });
    return this.view(p);
  }

  async test(p: Principal): Promise<ConnectionTest> {
    await this.policy.enforce(p, 'iam.manage', { type: 'settings', id: 'ai_config' });
    const r = await this.cfg.testConnection();
    if (r.provider === 'anthropic' && r.ok) {
      // A real call costs tokens: count it in the usage log so the budget sees it.
      await this.db.query(
        `INSERT INTO design.ai_usage (proposal_id, actor, provider, model, template, attempt, input_tokens, output_tokens, outcome) VALUES (NULL, $1, 'anthropic', $2, 'connection-test', 1, $3, $4, 'tested')`,
        [p.userId, r.model, r.inputTokens, r.outputTokens]);
    }
    await this.audit(p, 'ai.settings.test', { provider: r.provider, model: r.model, ok: r.ok, message: scrubSecrets(r.message), latencyMs: r.latencyMs });
    return r;
  }
}
