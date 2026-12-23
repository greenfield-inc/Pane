import type { IWindowsPtyForkOptions } from '@lydell/node-pty';
import { describe, expect, it, vi } from 'vitest';
import {
  bundledConptyProblem,
  DEVICE_ATTRIBUTES_REPLY,
  DEVICE_STATUS_REPLY,
  paneStartsAgent,
  prefersBundledConpty,
  SECONDARY_DEVICE_ATTRIBUTES_REPLY,
  spawnOnBundledConpty,
  withoutConsoleQueryAnswers,
} from './bundledConpty';

// Stands in for the PTY handle: these tests only compare which one came back.
const started = (name: string) => ({ name });
const OPTIONS: IWindowsPtyForkOptions = { name: 'xterm-256color', cols: 80, rows: 24, cwd: 'C:\\work', env: { A: '1' } };

describe('prefersBundledConpty', () => {
  const powershell = { gitBash: false, startsAgent: false };
  const gitBash = { gitBash: true, startsAgent: false };
  const agentInGitBash = { gitBash: true, startsAgent: true };

  it('is for Windows only', () => {
    expect(prefersBundledConpty(powershell, 'win32', {})).toBe(true);
    expect(prefersBundledConpty(powershell, 'darwin', {})).toBe(false);
    expect(prefersBundledConpty(agentInGitBash, 'linux', {})).toBe(false);
  });

  it('keeps a plain Git Bash tab on the built-in ConPTY, where typed text keeps its order', () => {
    expect(prefersBundledConpty(gitBash, 'win32', {})).toBe(false);
  });

  it('uses the bundled ConPTY for a tab Pane starts an agent in, whatever its shell', () => {
    expect(prefersBundledConpty(agentInGitBash, 'win32', {})).toBe(true);
    expect(prefersBundledConpty({ gitBash: false, startsAgent: true }, 'win32', {})).toBe(true);
  });

  it('is turned off by PANE_DISABLE_BUNDLED_CONPTY=1', () => {
    expect(prefersBundledConpty(agentInGitBash, 'win32', { PANE_DISABLE_BUNDLED_CONPTY: '1' })).toBe(false);
    expect(prefersBundledConpty(powershell, 'win32', { PANE_DISABLE_BUNDLED_CONPTY: '1' })).toBe(false);
    expect(prefersBundledConpty(powershell, 'win32', { PANE_DISABLE_BUNDLED_CONPTY: '0' })).toBe(true);
  });
});

describe('paneStartsAgent', () => {
  it('is true for a launch command that names an agent, or that was declared to run one', () => {
    expect(paneStartsAgent({ initialCommand: 'claude' }, true)).toBe(true);
    expect(paneStartsAgent({ initialCommand: 'agent-farm run', agentType: 'claude', agentDetection: 'declared' }, false)).toBe(true);
    expect(paneStartsAgent({ initialCommand: 'my-wrapper', agentType: 'codex' }, false)).toBe(true);
  });

  it('is false for a plain terminal, and for a command that starts no agent', () => {
    expect(paneStartsAgent({}, false)).toBe(false);
    expect(paneStartsAgent({ initialCommand: 'npm run dev' }, false)).toBe(false);
  });

  it('is false for a plain terminal where the person ran an agent by hand and Pane noticed it', () => {
    // What applyDetectedAgent saves: an agent type, how it was seen, and no launch command.
    expect(paneStartsAgent({ agentType: 'claude', agentDetection: 'process' }, false)).toBe(false);
    expect(paneStartsAgent({ agentType: 'claude', agentDetection: 'screen' }, false)).toBe(false);
    expect(paneStartsAgent({ initialCommand: 'npm run dev', agentType: 'claude', agentDetection: 'screen' }, false)).toBe(false);
  });

  it('stays true for a wrapper launch after a detection replaced how the agent is known', () => {
    const saved = { initialCommand: 'agent-farm run', agentLaunch: 'agent-farm run', agentType: 'codex', agentDetection: 'process' };
    expect(paneStartsAgent(saved, false)).toBe(true);
    expect(paneStartsAgent({ ...saved, initialCommand: 'npm run dev' }, false)).toBe(false);
  });
});

describe('bundledConptyProblem', () => {
  const directory = 'C:\\app\\prebuilds\\win32-x64';
  const found = () => directory;

  it('is nothing when conpty.dll and OpenConsole.exe are beside the native module', () => {
    expect(bundledConptyProblem(found, () => true)).toBeUndefined();
  });

  it('names OpenConsole.exe when only it is missing, which node-pty does not report', () => {
    const problem = bundledConptyProblem(found, file => !file.endsWith('OpenConsole.exe'));
    expect(problem).toContain('OpenConsole.exe');
    expect(problem).not.toContain('conpty.dll');
    expect(problem).toContain(directory);
  });

  it('names both files when both are missing, and says so when the native module was not found', () => {
    expect(bundledConptyProblem(found, () => false)).toMatch(/conpty\.dll and .*OpenConsole\.exe/);
    expect(bundledConptyProblem(() => undefined, () => true)).toContain('native module was not found');
  });

  it.runIf(process.platform === 'win32')('finds both files in this checkout\'s node-pty', () => {
    expect(bundledConptyProblem()).toBeUndefined();
  });
});

describe('spawnOnBundledConpty', () => {
  const filesInPlace = () => undefined;

  it('starts the program on the bundled ConPTY with the caller\'s options', () => {
    const spawn = vi.fn(() => started('bundled'));
    const warn = vi.fn();

    expect(spawnOnBundledConpty(spawn, 'pwsh.exe', ['-NoLogo'], OPTIONS, warn, filesInPlace)).toEqual({ pty: { name: 'bundled' }, bundledConpty: true });

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith('pwsh.exe', ['-NoLogo'], { ...OPTIONS, useConptyDll: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it('starts it on the built-in ConPTY without trying the bundled one, and says so, when a file is missing', () => {
    const spawn = vi.fn(() => started('built-in'));
    const warn = vi.fn();

    expect(spawnOnBundledConpty(spawn, 'pwsh.exe', [], OPTIONS, warn, () => 'conpty\\OpenConsole.exe missing from C:\\app'))
      .toEqual({ pty: { name: 'built-in' }, bundledConpty: false });

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith('pwsh.exe', [], OPTIONS);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('[conpty]');
    expect(warn.mock.calls[0][0]).toContain('OpenConsole.exe missing');
    expect(warn.mock.calls[0][0]).toContain('built into Windows');
  });

  it('starts it on the built-in ConPTY, and says so, when the bundled one fails to start', () => {
    const spawn = vi.fn((_file: string, _args: string[] | string, options: IWindowsPtyForkOptions) => {
      if (options.useConptyDll) throw new Error('Cannot find conpty.dll at C:\\app\\conpty\\conpty.dll');
      return started('built-in');
    });
    const warn = vi.fn();

    expect(spawnOnBundledConpty(spawn, 'pwsh.exe', [], OPTIONS, warn, filesInPlace)).toEqual({ pty: { name: 'built-in' }, bundledConpty: false });

    expect(spawn).toHaveBeenLastCalledWith('pwsh.exe', [], OPTIONS);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('Cannot find conpty.dll');
    expect(warn.mock.calls[0][0]).toContain('built into Windows');
  });

  it('passes on a failure that is not about ConPTY, without a second start or a [conpty] line', () => {
    const spawn = vi.fn((): { name: string } => { throw new Error('File not found: nope.exe'); });
    const warn = vi.fn();

    expect(() => spawnOnBundledConpty(spawn, 'nope.exe', [], OPTIONS, warn, filesInPlace)).toThrow('File not found: nope.exe');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('withoutConsoleQueryAnswers', () => {
  it('removes a cursor-position answer, plain or DEC', () => {
    expect(withoutConsoleQueryAnswers('\x1b[12;40R')).toBe('');
    expect(withoutConsoleQueryAnswers('\x1b[?12;40R')).toBe('');
    expect(withoutConsoleQueryAnswers('a\x1b[1;3Rb')).toBe('ab');
  });

  it('removes device-attributes and device-status answers and keeps what was typed around them', () => {
    expect(withoutConsoleQueryAnswers(DEVICE_ATTRIBUTES_REPLY)).toBe('');
    expect(withoutConsoleQueryAnswers(SECONDARY_DEVICE_ATTRIBUTES_REPLY)).toBe('');
    expect(withoutConsoleQueryAnswers(DEVICE_STATUS_REPLY)).toBe('');
    expect(withoutConsoleQueryAnswers(`ls${DEVICE_ATTRIBUTES_REPLY}\r`)).toBe('ls\r');
    expect(withoutConsoleQueryAnswers('\x1b[?62;4;9;22c\x1b[?1;2c')).toBe('');
  });

  it('keeps keys and the answers the main process does not give', () => {
    const kept = [
      'c',
      '\x1b[A',
      '\x1b[0;0;99;1;0;1_', // the letter c as a win32-input-mode key press
      '\x1b[0;0;114;1;0;1_', // the letter r as a win32-input-mode key press
      '\x1bOR', // F3
      '\x1b[?2026;2$y', // mode report
      '\x1b]11;rgb:ffff/ffff/ffff\x1b\\', // background colour
      '\x1b[?1u', // kitty keyboard flags
    ];
    for (const input of kept) expect(withoutConsoleQueryAnswers(input)).toBe(input);
  });

  it('passes a bracketed paste on whole, even one that holds text shaped like an answer', () => {
    const paste = '\x1b[200~log line \x1b[12;40R and \x1b[?1;2c\x1b[201~';
    expect(withoutConsoleQueryAnswers(paste)).toBe(paste);
  });
});
