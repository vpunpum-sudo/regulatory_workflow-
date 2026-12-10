import { AiUnavailableError, type AiProvider, type ProviderRequest, type ProviderResponse } from './provider.js';

/**
 * Deterministic providers for development, tests and CI. Nothing leaves the machine.
 *
 * RecordedProvider answers from recordings: for a change request it knows, it returns the
 * recorded answer for that attempt (the first answer, then the answer after a repair prompt).
 * A request it does not know is treated like an outage, so the "AI unavailable" path is exercised
 * by the same code as a real failure.
 */

export interface Recording {
  /** Prompt template id@version the recording was made with. */
  template: string;
  /** The change request as it reaches the provider (after redaction). */
  request: string;
  /** Answer per attempt; the last one repeats. */
  outputs: unknown[];
  model?: string;
}

const REQUEST = /<change_request>\n([\s\S]*?)\n<\/change_request>/;

/** Token estimate for recordings: about four characters per token, so budgets behave realistically. */
const tokens = (text: string) => Math.max(1, Math.ceil(text.length / 4));

export class RecordedProvider implements AiProvider {
  readonly name = 'recorded';
  private readonly byKey = new Map<string, Recording>();
  /** Every request received, for tests. */
  readonly calls: ProviderRequest[] = [];

  constructor(recordings: Recording[], private readonly templateOf: (system: string) => string | undefined) {
    for (const r of recordings) this.byKey.set(`${r.template}\n${r.request}`, r);
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    this.calls.push(req);
    const first = req.history?.[0]?.content ?? req.prompt;
    const request = REQUEST.exec(first)?.[1];
    const template = this.templateOf(req.system);
    const rec = request !== undefined && template ? this.byKey.get(`${template}\n${request}`) : undefined;
    if (!rec) throw new AiUnavailableError('no recorded answer for this request (recorded provider)', 'error');
    const attempt = (req.history ?? []).filter((m) => m.role === 'assistant').length;
    const output = rec.outputs[Math.min(attempt, rec.outputs.length - 1)];
    const input = [req.system, ...(req.history ?? []).map((m) => m.content), req.prompt].join('\n');
    return { output: structuredClone(output), model: rec.model ?? 'recorded', usage: { inputTokens: tokens(input), outputTokens: tokens(JSON.stringify(output)) } };
  }
}

/** The AI is switched off (the default): every call reports unavailable and manual editing goes on. */
export class DisabledProvider implements AiProvider {
  readonly name = 'off';
  async complete(): Promise<ProviderResponse> {
    throw new AiUnavailableError('the AI Assistant is switched off on this environment', 'error');
  }
}
