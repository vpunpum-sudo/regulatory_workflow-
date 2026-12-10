import Anthropic from '@anthropic-ai/sdk';
import { AiUnavailableError, type AiProvider, type ProviderRequest, type ProviderResponse } from './provider.js';

export const DEFAULT_MODEL = 'claude-opus-5-5';

/**
 * Claude through the Anthropic API, with structured outputs (the Change Set schema is the output
 * format) and server-side fallback when the model declines. Credentials come from the environment
 * (ANTHROPIC_API_KEY, or an `ant auth login` profile); none are stored in the repository.
 */
export class AnthropicProvider implements AiProvider {
  readonly name = 'anthropic';
  private readonly client: Anthropic;
  private readonly model: string;

  constructor(opts: { client?: Anthropic; model?: string } = {}) {
    this.client = opts.client ?? new Anthropic();
    this.model = opts.model ?? DEFAULT_MODEL;
  }

  async complete(req: ProviderRequest): Promise<ProviderResponse> {
    let msg;
    try {
      msg = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: req.maxTokens,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        thinking: { type: 'adaptive' },
        system: req.system,
        messages: [...(req.history ?? []), { role: 'user', content: req.prompt }],
        output_config: { format: { type: 'json_schema', schema: req.schema } },
      });
    } catch (err) {
      throw new AiUnavailableError(`provider call failed: ${(err as Error).message}`, 'error');
    }
    if (msg.stop_reason === 'refusal') throw new AiUnavailableError('the model declined this request', 'refusal');
    if (msg.stop_reason === 'max_tokens') throw new AiUnavailableError('the answer was cut off at max_tokens', 'truncated');
    const text = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    let output: unknown;
    try {
      output = JSON.parse(text);
    } catch {
      output = text; // the gateway reports it as malformed
    }
    return { output, model: msg.model, usage: { inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens } };
  }
}
