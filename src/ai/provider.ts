/** Provider-neutral interface the AI Gateway talks to (spec: AI Gateway, ADR-006). */

export interface ProviderRequest {
  system: string;
  prompt: string;
  /** Earlier turns of the same conversation (a repair after a rejected answer), oldest first. */
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** JSON Schema the answer must follow. */
  schema: Record<string, unknown>;
  maxTokens: number;
}

export interface ProviderResponse {
  /** Parsed JSON answer; still untrusted until the gateway validates it. */
  output: unknown;
  model: string;
  usage: { inputTokens: number; outputTokens: number };
}

export interface AiProvider {
  readonly name: string;
  complete(req: ProviderRequest): Promise<ProviderResponse>;
}

/** The provider could not answer (network, outage, rate limit, refusal, truncation). Manual editing still works. */
export class AiUnavailableError extends Error {
  constructor(message: string, readonly reason: 'error' | 'refusal' | 'truncated') {
    super(message);
    this.name = 'AiUnavailableError';
  }
}
