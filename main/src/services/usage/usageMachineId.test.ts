import { mkdtemp, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { hashLeaderboardSecret, hashUsageMachineId, savedHostSecret } from './usageMachineId';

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

describe('savedHostSecret', () => {
  it('creates one private secret and returns it to every later caller', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'pane-host-secret-'));
    try {
      const secret = await savedHostSecret(directory);
      expect(secret).toMatch(/^[0-9a-f]{64}$/);
      expect(await savedHostSecret(directory)).toBe(secret);
      if (process.platform !== 'win32') {
        expect((await stat(join(directory, 'leaderboard-host-secret'))).mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
