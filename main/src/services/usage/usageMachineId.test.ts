import { describe, expect, it } from 'vitest';
import { hashLeaderboardSecret, hashUsageMachineId } from './usageMachineId';

describe('hashUsageMachineId', () => {
  it('is the hash the leaderboard already stores machines under', () => {
    // printf 'pane-usage-machine-v1:ABC:/Users/me' | shasum -a 256
    expect(hashUsageMachineId('ABC', '/Users/me')).toBe('934859f9e98e220a6f7b31e474c1ab3a94f0987bfda8ebc255624ea35c8d8981');
  });
});

describe('hashLeaderboardSecret', () => {
  it('differs from the machine id, which the server publishes', () => {
    // printf 'pane-leaderboard-secret-v1:ABC:/Users/me' | shasum -a 256
    expect(hashLeaderboardSecret('ABC', '/Users/me')).toBe('bef06cabbd6855afc7eb25b280975f09bebb1b065a9750c907632730df3ea16f');
  });
});
