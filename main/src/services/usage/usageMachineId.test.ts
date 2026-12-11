import { describe, expect, it } from 'vitest';
import { hashUsageMachineId } from './usageMachineId';

describe('hashUsageMachineId', () => {
  it('is the hash the leaderboard already stores machines under', () => {
    // printf 'pane-usage-machine-v1:ABC:/Users/me' | shasum -a 256
    expect(hashUsageMachineId('ABC', '/Users/me')).toBe('934859f9e98e220a6f7b31e474c1ab3a94f0987bfda8ebc255624ea35c8d8981');
  });
});
