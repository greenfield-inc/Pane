import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A real shell on a busy test machine can take this long, so no test here depends on how fast it is. */
const PATIENT_MS = 60_000;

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
  const optOut = await import('./environmentOptOut');
  return { ...optOut, ask: (timeoutMs = PATIENT_MS) => optOut.askEnvironmentOptOut('auto', timeoutMs), getDefaultShell };
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-opt-out-'));
  vi.stubEnv('HOME', home);
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // As when Pane is opened by its icon: neither is in its own environment.
  vi.stubEnv('DO_NOT_TRACK', '');
  vi.stubEnv('RUNPANE_TELEMETRY_DISABLED', '');
  // Pane sends nothing in CI, where these tests also run.
  vi.stubEnv('CI', '');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20 });
});

describe('what the login shell says about analytics', { timeout: PATIENT_MS }, () => {
  it.each([
    ['export DO_NOT_TRACK=1', 'opted-out', true],
    ['export DO_NOT_TRACK=true', 'opted-out', true],
    ['export RUNPANE_TELEMETRY_DISABLED=1', 'opted-out', false],
    ['export DO_NOT_TRACK=0', 'allowed', false],
    ['echo "DO_NOT_TRACK is not set here"', 'allowed', false],
  ])('%s: %s', async (startup, expected, stopsLeaderboard) => {
    const optOut = await load(startup);

    expect(optOut.environmentOptOut()).toBe('asking');
    await optOut.ask();

    expect(optOut.environmentOptOut()).toBe(expected);
    expect(await optOut.isDoNotTrackSet()).toBe(stopsLeaderboard);

    // A `runpane` that Pane starts has Pane's environment, and so does a Pane that restarts itself after an update.
    const restarted = await load(startup);
    expect(restarted.environmentOptOut()).toBe(expected === 'opted-out' ? 'opted-out' : 'asking');
    if (stopsLeaderboard) expect(await restarted.isDoNotTrackSet()).toBe(true);
  });

  it('asks the shell for the leaderboard when only RUNPANE_TELEMETRY_DISABLED is in Pane\'s own environment', async () => {
    vi.stubEnv('RUNPANE_TELEMETRY_DISABLED', '1');
    const optOut = await load('export DO_NOT_TRACK=1');

    expect(optOut.environmentOptOut()).toBe('opted-out');
    expect(await optOut.isDoNotTrackSet()).toBe(true);
  });

  it('sees an opt-out in .bashrc that the profile does not load, as Pane\'s bash terminals do', async () => {
    fs.writeFileSync(path.join(home, '.bashrc'), 'export DO_NOT_TRACK=1\n');
    const optOut = await load('export FROM_PROFILE=1');
    await optOut.ask();

    expect(optOut.environmentOptOut()).toBe('opted-out');
  });

  it('asks the shell that Pane\'s terminals use', async () => {
    const optOut = await load('');
    await optOut.askEnvironmentOptOut('pwsh', PATIENT_MS);

    expect(optOut.getDefaultShell).toHaveBeenCalledWith('pwsh');
  });

  it('answers while something the startup file started still runs', async () => {
    // It holds the shell's output open for longer than Pane waits.
    const optOut = await load('export DO_NOT_TRACK=1\n(cd / && exec sleep 30) &');
    await optOut.ask(25_000);

    expect(optOut.environmentOptOut()).toBe('opted-out');
  });

  it.each([
    ['ends without answering', 'exit 3', BASH, PATIENT_MS],
    ['is missing', '', { ...BASH, path: path.join(os.tmpdir(), 'no-such-shell') }, PATIENT_MS],
    ['takes too long', 'cd /; sleep 20', BASH, 200],
  ])('never allows analytics when the shell %s', async (_name, startup, shell, timeoutMs) => {
    const optOut = await load(startup, shell);
    await optOut.ask(timeoutMs);

    expect(optOut.environmentOptOut()).toBe('unanswered');
    expect(await optOut.isDoNotTrackSet()).toBe(false);
  });

  it.each([['1', 'opted-out'], ['yes', 'opted-out'], ['0', 'allowed'], ['False', 'allowed']])(
    'asks no shell when Pane itself has DO_NOT_TRACK=%s', async (value, expected) => {
      vi.stubEnv('DO_NOT_TRACK', value);
      const optOut = await load('export DO_NOT_TRACK=1');
      await optOut.ask();

      expect(optOut.environmentOptOut()).toBe(expected);
      expect(optOut.getDefaultShell).not.toHaveBeenCalled();
    });
});

describe('a Pane nobody is using', () => {
  it.each(['from source', 'in CI'])('sends nothing when run %s, even with DO_NOT_TRACK=0, and asks no shell', async (where) => {
    vi.stubEnv('DO_NOT_TRACK', '0');
    if (where === 'in CI') vi.stubEnv('CI', 'true');
    const optOut = await load('');
    vi.spyOn(await import('./appDirectory'), 'isDevelopmentBuild').mockReturnValue(where === 'from source');
    await optOut.ask();

    expect(optOut.environmentOptOut()).toBe('development');
    expect(optOut.getDefaultShell).not.toHaveBeenCalled();
  });

  it.each([['CI', 'false'], ['CI', '0'], ['JENKINS_URL', 'https://ci.example.com']])('is not what %s=%s means for an installed Pane', async (name, value) => {
    vi.stubEnv('DO_NOT_TRACK', '0');
    vi.stubEnv(name, value);

    expect((await load('')).environmentOptOut()).toBe('allowed');
  });
});
