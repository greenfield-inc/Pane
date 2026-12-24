import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A real bash (Git Bash on Windows), whose startup file is `startup` in a home folder of its own. */
const BASH = process.platform === 'win32'
  ? { path: path.join(process.env.PROGRAMFILES ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'), name: 'gitbash' }
  : { path: '/bin/bash', name: 'bash' };

let home: string;

async function load(startup: string, shell = BASH) {
  fs.writeFileSync(path.join(home, '.bash_profile'), `${startup}\n`);
  vi.resetModules();
  const { ShellDetector } = await import('./shellDetector');
  const getDefaultShell = vi.spyOn(ShellDetector, 'getDefaultShell').mockReturnValue({ ...shell, args: [] });
  return { ...await import('./environmentOptOut'), getDefaultShell };
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-opt-out-'));
  vi.stubEnv('HOME', home);
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // As when Pane is opened by its icon: neither is in its own environment.
  vi.stubEnv('DO_NOT_TRACK', '');
  vi.stubEnv('RUNPANE_TELEMETRY_DISABLED', '');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

describe('what the login shell says about analytics', () => {
  it.each([
    ['export DO_NOT_TRACK=1', 'opted-out', true],
    ['export DO_NOT_TRACK=true', 'opted-out', true],
    ['export RUNPANE_TELEMETRY_DISABLED=1', 'opted-out', false],
    ['export DO_NOT_TRACK=0', 'allowed', false],
    ['echo "DO_NOT_TRACK is not set here"', 'allowed', false],
  ])('%s: %s', async (startup, expected, stopsLeaderboard) => {
    const optOut = await load(startup);

    expect(optOut.environmentOptOut()).toBe('asking');
    await optOut.askEnvironmentOptOut();

    expect(optOut.environmentOptOut()).toBe(expected);
    expect(await optOut.isDoNotTrackSet()).toBe(stopsLeaderboard);
    // A `runpane` that Pane starts sees it too.
    expect(process.env.RUNPANE_TELEMETRY_DISABLED).toBe(expected === 'opted-out' ? '1' : '');
  });

  it('answers while something the startup file started still runs', async () => {
    const optOut = await load('export DO_NOT_TRACK=1\nsleep 4 &');
    const started = Date.now();
    await optOut.askEnvironmentOptOut();

    expect(optOut.environmentOptOut()).toBe('opted-out');
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it.each([
    ['ends without answering', 'exit 3', BASH],
    ['is missing', '', { ...BASH, path: path.join(os.tmpdir(), 'no-such-shell') }],
  ])('never allows analytics when the shell %s', async (_name, startup, shell) => {
    const optOut = await load(startup, shell);
    await optOut.askEnvironmentOptOut();

    expect(optOut.environmentOptOut()).toBe('unanswered');
    expect(await optOut.isDoNotTrackSet()).toBe(false);
  });

  it.each([['1', 'opted-out'], ['yes', 'opted-out'], ['0', 'allowed'], ['False', 'allowed']])(
    'asks no shell when Pane itself has DO_NOT_TRACK=%s', async (value, expected) => {
      vi.stubEnv('DO_NOT_TRACK', value);
      const optOut = await load('export DO_NOT_TRACK=1');
      await optOut.askEnvironmentOptOut();

      expect(optOut.environmentOptOut()).toBe(expected);
      expect(optOut.getDefaultShell).not.toHaveBeenCalled();
    });
});
