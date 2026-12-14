/**
 * AI agent settings that the platform admin changes from the web (หน้า "AI Agent"), instead of
 * only through environment variables.
 *
 * What is stored: provider (off | recorded | anthropic), model, the shared monthly token budget and
 * the per-person budget, in iam.platform_settings under the key `ai_config`. What is NOT stored:
 * The API key is kept apart, under the key `ai_api_key`, and only ever in sealed form: AES-256-GCM
 * envelope encryption with the connector-secret Keyring (INTEGRATION_KEK), the same as connector
 * secrets. It is write-only: the page sends it once, and afterwards learns only where the key in use
 * comes from and its last 4 characters. A key saved on the page wins over ANTHROPIC_API_KEY, which
 * stays as the fallback. The key is never in an API answer, the audit log or an error message.
 *
 * The environment (AI_PROVIDER, AI_MODEL, AI_MONTHLY_TOKEN_BUDGET, AI_USER_MONTHLY_TOKEN_BUDGET)
 * still gives the defaults; a saved setting overrides it until the admin resets it. Real-model use
 * needs the owner's approval (ADR-006), so switching to `anthropic` must be confirmed explicitly.
 */
import type { Db } from '../db/pool.js';
import { ValidationError } from '../engine/errors.js';
import type { Keyring } from '../integration/secrets.js';
import { AiUnavailableError, type AiProvider, type ProviderRequest, type ProviderResponse } from './provider.js';
import { providerFromEnv } from './providers.js';

export const AI_PROVIDERS = ['off', 'recorded', 'anthropic'] as const;
export type AiProviderName = (typeof AI_PROVIDERS)[number];

export interface AiConfig {
  provider: AiProviderName;
  /** Model id for the real provider; null = the built-in default. */
  model: string | null;
  monthlyTokenBudget: number;
  /** Tokens per person per month; null = only the shared budget applies. */
  userMonthlyTokenBudget: number | null;
}

export const SETTING_KEY = 'ai_config';
export const MAX_BUDGET = 1_000_000_000;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const REFRESH_MS = 5_000;
export const KEY_SETTING = 'ai_api_key';
const KEY_NAME = 'ai.anthropic_api_key';
const KEY_RE = /^sk-[A-Za-z0-9_-]{16,300}$/;

export type KeySource = 'saved' | 'environment' | 'none';
interface KeyRow { kekId: string; wrappedDek: string; ciphertext: string; last4: string }

/** Defaults from the environment, as the API read them before this page existed. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): AiConfig {
  const name = (env.AI_PROVIDER ?? 'off') as AiProviderName;
  if (!AI_PROVIDERS.includes(name)) throw new Error(`AI_PROVIDER must be off, recorded or anthropic, not "${name}"`);
  return {
    provider: name,
    model: env.AI_MODEL || null,
    monthlyTokenBudget: Number(env.AI_MONTHLY_TOKEN_BUDGET ?? 2_000_000),
    userMonthlyTokenBudget: env.AI_USER_MONTHLY_TOKEN_BUDGET ? Number(env.AI_USER_MONTHLY_TOKEN_BUDGET) : null,
  };
}

/** Checks an untrusted body and returns the config it describes; throws ValidationError. */
export function parseConfig(body: unknown): AiConfig {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b.provider !== 'string' || !AI_PROVIDERS.includes(b.provider as AiProviderName)) throw new ValidationError('provider must be off, recorded or anthropic');
  let model: string | null = null;
  if (b.model !== undefined && b.model !== null && b.model !== '') {
    if (typeof b.model !== 'string' || !MODEL_RE.test(b.model.trim())) throw new ValidationError('model is a model id such as claude-opus-5-5 (letters, digits, . _ : / -)');
    model = b.model.trim();
  }
  const budget = (v: unknown, what: string, optional: boolean): number | null => {
    if (optional && (v === undefined || v === null || v === '')) return null;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > MAX_BUDGET) throw new ValidationError(`${what} must be a whole number of tokens from 1 to ${MAX_BUDGET}`);
    return v;
  };
  return {
    provider: b.provider as AiProviderName,
    model,
    monthlyTokenBudget: budget(b.monthlyTokenBudget, 'monthlyTokenBudget', false)!,
    userMonthlyTokenBudget: budget(b.userMonthlyTokenBudget, 'userMonthlyTokenBudget', true),
  };
}

/** Removes anything that looks like an API key from text that is about to be shown or logged. */
export function scrubSecrets(text: string, known?: string | null): string {
  if (known) text = text.split(known).join('[KEY]');
  return text.replace(/sk-[A-Za-z0-9_-]{8,}/g, '[KEY]').replace(/(x-api-key|authorization)\s*[:=]\s*\S+/gi, '$1: [KEY]');
}

export interface ConnectionTest { ok: boolean; provider: AiProviderName; model: string | null; message: string; latencyMs: number; inputTokens: number; outputTokens: number }

export class AiConfigService {
  private cfg: AiConfig;
  private saved = false;
  private loadedAt = 0;
  private current_: AiProvider | null = null;
  private currentKey = '';
  private keyRow: KeyRow | null = null;

  constructor(
    private readonly db: Db,
    private readonly defaults: AiConfig,
    private readonly env: NodeJS.ProcessEnv = process.env,
    /** Builds the provider for a config; tests pass a fake in place of the real model. */
    private readonly build: (c: AiConfig, apiKey: string | null) => Promise<AiProvider> = (c, k) => buildProvider(c, k),
    /** Seals the key saved on the page; without it only ANTHROPIC_API_KEY can be used. */
    private readonly keyring: Keyring | null = null,
  ) {
    this.cfg = defaults;
  }

  /** Where the key in use comes from (as last loaded): saved on the page, the environment, or nowhere. */
  get keySource(): KeySource {
    if (this.keyRow) return 'saved';
    return this.env.ANTHROPIC_API_KEY?.trim() ? 'environment' : 'none';
  }

  get apiKeyConfigured(): boolean {
    return this.keySource !== 'none';
  }

  /** Last 4 characters of the saved key (never of the environment's); null when none is saved. */
  get keyLast4(): string | null {
    return this.keyRow?.last4 ?? null;
  }

  get environmentKeySet(): boolean {
    return !!this.env.ANTHROPIC_API_KEY?.trim();
  }

  get canStoreKey(): boolean {
    return this.keyring !== null;
  }

  /** The key to use: decrypted from the saved row, else the environment's. Never leaves this class except to the SDK. */
  private resolveKey(): string | null {
    if (this.keyRow) {
      if (!this.keyring) throw new Error('a key is saved on the AI page but INTEGRATION_KEK is not set, so it cannot be read; set INTEGRATION_KEK or enter the key again');
      try {
        return this.keyring.decrypt(KEY_NAME, { kekId: this.keyRow.kekId, wrappedDek: Buffer.from(this.keyRow.wrappedDek, 'base64'), ciphertext: Buffer.from(this.keyRow.ciphertext, 'base64') });
      } catch {
        throw new Error('the saved API key cannot be decrypted (INTEGRATION_KEK changed?); enter the key again on the AI page');
      }
    }
    return this.env.ANTHROPIC_API_KEY?.trim() || null;
  }

  /** Seals and saves a key entered on the page. Validates the shape only; Test connection proves it works. */
  async saveKey(by: string, apiKey: unknown): Promise<void> {
    if (!this.keyring) throw new ValidationError('INTEGRATION_KEK is not set on the API, so a key cannot be stored here; set ANTHROPIC_API_KEY in the environment instead');
    if (typeof apiKey !== 'string' || !KEY_RE.test(apiKey.trim())) throw new ValidationError('that does not look like an Anthropic API key (sk-…, no spaces)');
    const k = apiKey.trim();
    const sealed = this.keyring.encrypt(KEY_NAME, k);
    const row: KeyRow = { kekId: sealed.kekId, wrappedDek: sealed.wrappedDek.toString('base64'), ciphertext: sealed.ciphertext.toString('base64'), last4: k.slice(-4) };
    await this.db.query(
      `INSERT INTO iam.platform_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [KEY_SETTING, JSON.stringify(row), by]);
    await this.refresh(true);
  }

  async removeKey(): Promise<void> {
    await this.db.query('DELETE FROM iam.platform_settings WHERE key = $1', [KEY_SETTING]);
    await this.refresh(true);
  }

  /** The config as last loaded (sync, for the budget checks); call refresh() first for the freshest. */
  get config(): AiConfig {
    return this.cfg;
  }

  get isSaved(): boolean {
    return this.saved;
  }

  async refresh(force = false): Promise<AiConfig> {
    if (!force && Date.now() - this.loadedAt < REFRESH_MS) return this.cfg;
    const { rows } = await this.db.query<{ key: string; value: unknown }>('SELECT key, value FROM iam.platform_settings WHERE key IN ($1, $2)', [SETTING_KEY, KEY_SETTING]);
    this.loadedAt = Date.now();
    const c = rows.find((r) => r.key === SETTING_KEY);
    const k = rows.find((r) => r.key === KEY_SETTING);
    this.keyRow = k ? (k.value as KeyRow) : null;
    if (!c) {
      this.cfg = this.defaults;
      this.saved = false;
    } else {
      try { this.cfg = parseConfig(c.value); this.saved = true; } catch { this.cfg = this.defaults; this.saved = false; }
    }
    return this.cfg;
  }

  async save(by: string, cfg: AiConfig): Promise<void> {
    await this.db.query(
      `INSERT INTO iam.platform_settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [SETTING_KEY, JSON.stringify(cfg), by]);
    await this.refresh(true);
  }

  /** Drops the saved setting: the environment's values apply again. */
  async reset(): Promise<void> {
    await this.db.query('DELETE FROM iam.platform_settings WHERE key = $1', [SETTING_KEY]);
    await this.refresh(true);
  }

  async updatedBy(): Promise<{ at: string; by: string | null } | null> {
    const { rows } = await this.db.query<{ at: string; by: string | null }>(
      `SELECT s.updated_at AS at, u.email AS by FROM iam.platform_settings s LEFT JOIN iam.users u ON u.id = s.updated_by WHERE s.key = $1`, [SETTING_KEY]);
    return rows[0] ?? null;
  }

  /** The provider the AI Assistant calls: it follows the saved setting without a restart. */
  readonly provider: AiProvider = new FollowingProvider(this);

  private knownKey(): string | null {
    try { return this.resolveKey(); } catch { return null; }
  }

  /** @internal used by FollowingProvider and testConnection */
  async providerFor(cfg: AiConfig): Promise<AiProvider> {
    // A new or removed key rebuilds the provider too (the fingerprint holds no secret).
    const key = `${cfg.provider}|${cfg.model ?? ''}|${this.keySource}|${this.keyRow?.ciphertext.slice(-12) ?? ''}`;
    if (!this.current_ || key !== this.currentKey) {
      try { this.current_ = await this.build(cfg, cfg.provider === 'anthropic' ? this.resolveKey() : null); } catch (err) { throw new AiUnavailableError(scrubSecrets((err as Error).message), 'error'); }
      this.currentKey = key;
    }
    return this.current_;
  }

  /**
   * Sends one tiny fixed request to the saved provider (no workflow data) to prove the key and the
   * model work. Off and recorded never leave the machine.
   */
  async testConnection(): Promise<ConnectionTest> {
    const cfg = await this.refresh(true);
    const base = { provider: cfg.provider, model: cfg.model, latencyMs: 0, inputTokens: 0, outputTokens: 0 };
    if (cfg.provider === 'off') return { ...base, ok: true, message: 'off: the AI is switched off, nothing is sent anywhere' };
    if (cfg.provider === 'recorded') return { ...base, ok: true, message: 'recorded: answers come from stored recordings, nothing leaves this machine' };
    if (!this.apiKeyConfigured) return { ...base, ok: false, message: 'no API key: enter one on this page or set ANTHROPIC_API_KEY on the API' };
    const started = Date.now();
    try {
      const p = await this.providerFor(cfg);
      const r = await p.complete({
        system: 'Connection test. Answer with the JSON {"ok": true}.', prompt: 'ping', maxTokens: 64,
        schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
      });
      return { ...base, model: r.model, ok: true, message: 'connected', latencyMs: Date.now() - started, inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens };
    } catch (err) {
      return { ...base, ok: false, message: scrubSecrets((err as Error).message, this.knownKey()).slice(0, 300), latencyMs: Date.now() - started };
    }
  }
}

class FollowingProvider implements AiProvider {
  constructor(private readonly svc: AiConfigService) {}
  get name(): string { return this.svc.config.provider; }
  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    const cfg = await this.svc.refresh();
    return (await this.svc.providerFor(cfg)).complete(req);
  }
}

export async function buildProvider(cfg: AiConfig, apiKey: string | null): Promise<AiProvider> {
  if (cfg.provider === 'anthropic') {
    if (!apiKey) throw new Error('no API key: enter one on the AI page or set ANTHROPIC_API_KEY on the API');
    const [{ AnthropicProvider }, { default: Anthropic }] = await Promise.all([import('./anthropic-provider.js'), import('@anthropic-ai/sdk')]);
    return new AnthropicProvider({ client: new Anthropic({ apiKey }), model: cfg.model ?? undefined });
  }
  return providerFromEnv(cfg.provider);
}
