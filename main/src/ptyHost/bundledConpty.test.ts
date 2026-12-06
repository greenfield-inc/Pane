import type { IWindowsPtyForkOptions } from '@lydell/node-pty';
import { describe, expect, it, vi } from 'vitest';
import {
  DEVICE_ATTRIBUTES_REPLY,
  prefersBundledConpty,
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

describe('spawnOnBundledConpty', () => {
  it('starts the program on the bundled ConPTY with the caller\'s options', () => {
    const spawn = vi.fn(() => started('bundled'));
    const warn = vi.fn();

    expect(spawnOnBundledConpty(spawn, 'pwsh.exe', ['-NoLogo'], OPTIONS, warn)).toEqual({ pty: { name: 'bundled' }, bundledConpty: true });

    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith('pwsh.exe', ['-NoLogo'], { ...OPTIONS, useConptyDll: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it('starts it on the built-in ConPTY, and says so, when the bundled one cannot start', () => {
    const spawn = vi.fn((_file: string, _args: string[] | string, options: IWindowsPtyForkOptions) => {
      if (options.useConptyDll) throw new Error('Cannot find conpty.dll at C:\\app\\conpty\\conpty.dll');
      return started('built-in');
    });
    const warn = vi.fn();

    expect(spawnOnBundledConpty(spawn, 'pwsh.exe', [], OPTIONS, warn)).toEqual({ pty: { name: 'built-in' }, bundledConpty: false });

    expect(spawn).toHaveBeenLastCalledWith('pwsh.exe', [], OPTIONS);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('Cannot find conpty.dll');
    expect(warn.mock.calls[0][0]).toContain('built into Windows');
  });

  it('passes on a failure that is not about ConPTY', () => {
    const spawn = vi.fn((): { name: string } => { throw new Error('File not found: nope.exe'); });

    expect(() => spawnOnBundledConpty(spawn, 'nope.exe', [], OPTIONS, vi.fn())).toThrow('File not found: nope.exe');
    expect(spawn).toHaveBeenCalledTimes(2);
  });
});

describe('withoutConsoleQueryAnswers', () => {
  it('removes a cursor-position answer', () => {
    expect(withoutConsoleQueryAnswers('\x1b[12;40R')).toBe('');
    expect(withoutConsoleQueryAnswers('a\x1b[1;3Rb')).toBe('ab');
  });

  it('removes a device-attributes answer and keeps what was typed around it', () => {
    expect(withoutConsoleQueryAnswers(DEVICE_ATTRIBUTES_REPLY)).toBe('');
    expect(withoutConsoleQueryAnswers(`ls${DEVICE_ATTRIBUTES_REPLY}\r`)).toBe('ls\r');
    expect(withoutConsoleQueryAnswers('\x1b[?62;4;9;22c\x1b[?1;2c')).toBe('');
  });

  it('keeps keys, pastes and other answers', () => {
    const kept = [
      'c',
      '\x1b[A',
      '\x1b[0;0;99;1;0;1_', // the letter c as a win32-input-mode key press
      '\x1b[200~\x1b[?25h pasted\x1b[201~',
      '\x1b[>0;276;0c', // secondary device attributes
      '\x1b[0;0;114;1;0;1_', // the letter r as a win32-input-mode key press
      '\x1b[?12;40R', // DEC cursor position, which nothing here asks for
      '\x1bOR', // F3
      '\x1b[?2026;2$y', // mode report
    ];
    for (const input of kept) expect(withoutConsoleQueryAnswers(input)).toBe(input);
  });
});
