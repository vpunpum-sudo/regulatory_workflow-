import type { AiProvider } from './provider.js';
import { DisabledProvider, RecordedProvider, type Recording } from './recorded-provider.js';

/**
 * Picks the AI provider from AI_PROVIDER. The default is off: nothing is sent anywhere.
 *   recorded   Golden Set recordings plus any extra recordings (dev, tests, CI)
 *   anthropic  the real model; needs credentials and the owner's approval (dev/test data only)
 */
export async function providerFromEnv(name = 'off', extra: Recording[] = []): Promise<AiProvider> {
  switch (name) {
    case 'off':
      return new DisabledProvider();
    case 'recorded': {
      const { goldenRecordings, templateOfSystem } = await import('./eval.js');
      return new RecordedProvider([...goldenRecordings(), ...extra], templateOfSystem);
    }
    case 'anthropic': {
      const { AnthropicProvider } = await import('./anthropic-provider.js');
      return new AnthropicProvider({ model: process.env.AI_MODEL });
    }
    default:
      throw new Error(`AI_PROVIDER must be off, recorded or anthropic, not "${name}"`);
  }
}
