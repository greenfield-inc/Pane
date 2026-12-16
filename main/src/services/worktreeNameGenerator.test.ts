import { EventEmitter } from 'events';
import { describe, expect, it, vi } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import type { ConfigManager } from './configManager';
import { WorktreeNameGenerator } from './worktreeNameGenerator';

function partialMock<Contract>(implementation: Partial<Contract>): Contract {
  // SAFETY: Each test supplies every dependency method reached by its scenario.
  return implementation as Contract;
}

const anthropicConfigSchema = boundary.object({
  timeout: boundary.number,
  maxRetries: boundary.number,
});

interface GeneratorWithClient {
  anthropic: Anthropic | null;
}

describe('WorktreeNameGenerator', () => {
  it('configures the Anthropic SDK with a 10 s timeout and zero retries, falling back on error', async () => {
    const emitter = new EventEmitter();
    const configManager = partialMock<ConfigManager>({
      getAnthropicApiKey: () => 'sk-ant-test-key',
      on: emitter.on.bind(emitter),
    });
    const generator = new WorktreeNameGenerator(configManager);

    const anthropicEntry = Object.entries(generator).find(([key]) => key === 'anthropic');
    expect(anthropicEntry).toBeDefined();
    const config = decodeBoundary(anthropicEntry?.[1], anthropicConfigSchema);
    expect(config.timeout).toBe(10_000);
    expect(config.maxRetries).toBe(0);

    // SAFETY: WorktreeNameGenerator holds its initialized Anthropic client in the private `anthropic` field.
    const holder = generator as GeneratorWithClient;
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      if (holder.anthropic) {
        vi.spyOn(holder.anthropic.messages, 'create').mockRejectedValue(new Error('Request timed out.'));
      }
      const name = await generator.generateSessionName('Fix payment webhook retries');
      expect(name).toBe('Fix Payment Webhook');
    } finally {
      errorSpy.mockRestore();
    }
  });
});
