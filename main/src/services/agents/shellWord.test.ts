import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { agentIdWord, quoteNativeArgument, quoteShellWord, shellCommandLine } from './shellWord';
import { PaneError } from '../../../../shared/paneError';
import { windowsCommandShell, windowsSystemProgram } from '../../utils/windowsProgram';

// T-171 PR B review: a Session's terminal lead restarts on a command Pane writes, so its words must
// read back literally in the lead's own shell, Windows paths with spaces included.
describe('shellCommandLine', () => {
  const snapshot = 'C:\\Users\\Ada Lovelace\\.pane\\sessions\\s 1\\.agent-farm\\snapshots\\d2';
  const words = ['agent-farm', 'run', 'tyler/sales', '--snapshot', snapshot];

  it('leaves plain words bare and quotes the rest for each shell', () => {
    expect(shellCommandLine(words, 'zsh')).toBe(`agent-farm run tyler/sales --snapshot '${snapshot}'`);
    expect(shellCommandLine(words, 'cmd.exe')).toBe(`agent-farm run tyler/sales --snapshot "${snapshot}"`);
    expect(shellCommandLine(words, 'powershell.exe')).toBe(`agent-farm run tyler/sales --snapshot '${snapshot}'`);
    // A Windows path without spaces needs no quotes in cmd or PowerShell, but a POSIX shell reads its backslashes.
    expect(shellCommandLine(['run', 'C:\\snap\\d2'], 'cmd')).toBe('run C:\\snap\\d2');
    expect(shellCommandLine(['run', 'C:\\snap\\d2'], 'bash')).toBe(`run 'C:\\snap\\d2'`);
  });

  it('refuses a word cmd would rewrite', () => {
    expect(shellCommandLine(['run', 'C:\\100%\\d2'], 'cmd')).toBeUndefined();
    expect(shellCommandLine(['run', '/tmp/100%/d2'], 'zsh')).toBe('run /tmp/100%/d2');
  });

  // Windows CI: the words reach the program exactly as given, through the real shells.
  it.runIf(process.platform === 'win32')('reads back literally in cmd.exe and PowerShell', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'shell-word-'));
    try {
      const folder = path.join(dir, 'Ada Lovelace', 's 1');
      mkdirSync(folder, { recursive: true });
      const script = path.join(dir, 'argv.js');
      writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
      const args = ['run', 'tyler/sales', '--snapshot', folder, '--native-arg=--dangerously-skip-permissions'];
      for (const shell of ['cmd', 'powershell'] as const) {
        const line = shellCommandLine([process.execPath, script, ...args], shell);
        expect(line).toBeDefined();
        const result = shell === 'cmd'
          ? spawnSync(windowsCommandShell(), ['/d', '/s', '/c', `"${line}"`], { cwd: dir, encoding: 'utf8', windowsVerbatimArguments: true })
          : spawnSync(windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', `& ${line}`], { cwd: dir, encoding: 'utf8' });
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout)).toEqual(args);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('quoteNativeArgument', () => {
  const value = 'id $(x) `y` \'z\'';

  it('quotes like quoteShellWord when the shell passes the value on unchanged', () => {
    for (const shell of ['bash', 'zsh', 'fish', 'powershell', 'pwsh.exe', 'cmd', undefined]) {
      expect(quoteNativeArgument(value, shell)).toBe(quoteShellWord(value, shell));
    }
    expect(quoteNativeArgument('a "b"', 'bash')).toBe('\'a "b"\'');
  });

  it('gives no word for a double quote in PowerShell, which drops it from a native command line', () => {
    for (const shell of ['powershell', 'powershell.exe', 'pwsh', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe']) {
      expect(quoteShellWord('a "b"', shell)).toBe('\'a "b"\'');
      expect(quoteNativeArgument('a "b"', shell)).toBeUndefined();
    }
  });

  it('keeps cmd\'s refusals', () => {
    for (const unsafe of ['a%b', 'a!b', 'a"b']) expect(quoteNativeArgument(unsafe, 'cmd.exe')).toBeUndefined();
  });
});

// #1124: a conversation id goes onto the agent's launch line, in the terminal's own shell.
describe('agentIdWord', () => {
  const uuid = '11111111-1111-4111-8111-111111111111';

  it('leaves an id of letters, digits, dots, underscores and hyphens bare in every shell', () => {
    for (const shell of ['bash', 'zsh', 'fish', 'powershell', 'pwsh.exe', 'cmd.exe', undefined]) {
      expect(agentIdWord(uuid, shell, 'panel-1')).toBe(uuid);
      expect(agentIdWord('pi_session.2-a', shell, 'panel-1')).toBe('pi_session.2-a');
    }
  });

  it('quotes an id with a space or a quote for the target shell', () => {
    expect(agentIdWord('my id', 'bash', 'panel-1')).toBe(`'my id'`);
    expect(agentIdWord(`it's`, 'zsh', 'panel-1')).toBe(`'it'\\''s'`);
    expect(agentIdWord(`it's`, 'fish', 'panel-1')).toBe(`'it\\'s'`);
    expect(agentIdWord('my id', 'powershell.exe', 'panel-1')).toBe(`'my id'`);
    expect(agentIdWord(`it's $(x)`, 'pwsh', 'panel-1')).toBe(`'it''s $(x)'`);
    expect(agentIdWord(`my id's`, 'cmd.exe', 'panel-1')).toBe(`"my id's"`);
    // An id that starts with a hyphen or dot is quoted too, though no shell would rewrite it.
    expect(agentIdWord('-x', 'bash', 'panel-1')).toBe(`'-x'`);
  });

  it('refuses an id the shell cannot pass on literally, with a code and a next step', () => {
    const refusals: Array<[string, string]> = [['a"b', 'powershell'], ['a"b', 'pwsh.exe'], ['a"b', 'cmd'], ['100%', 'cmd.exe'], ['a!b', 'cmd']];
    for (const [id, shell] of refusals) {
      let thrown: unknown;
      try {
        agentIdWord(id, shell, 'panel-1');
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(PaneError);
      expect(thrown).toMatchObject({ code: 'ERR_RESUME_ID_UNQUOTABLE', message: expect.stringContaining('Panel panel-1'), next: expect.stringContaining('Default shell') });
    }
    expect(agentIdWord('a"b', 'bash', 'panel-1')).toBe(`'a"b'`);
  });

  // Windows CI: bare and quoted ids reach the program exactly as given, through the real shells.
  it.runIf(process.platform === 'win32')('reads back literally in cmd.exe and PowerShell', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'agent-id-word-'));
    try {
      const script = path.join(dir, 'argv.js');
      writeFileSync(script, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
      const ids = [uuid, '1e5', '0x10', '1kb', 'pi_session.2-a', 'my id', `it's $(x)`];
      for (const shell of ['cmd', 'powershell'] as const) {
        for (const id of ids) {
          const words = shellCommandLine([process.execPath, script], shell);
          const line = `${words} --session-id ${agentIdWord(id, shell, 'panel-1')}`;
          const result = shell === 'cmd'
            ? spawnSync(windowsCommandShell(), ['/d', '/s', '/c', `"${line}"`], { cwd: dir, encoding: 'utf8', windowsVerbatimArguments: true })
            : spawnSync(windowsSystemProgram('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', `& ${line}`], { cwd: dir, encoding: 'utf8' });
          expect(result.stderr).toBe('');
          expect(JSON.parse(result.stdout)).toEqual(['--session-id', id]);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.runIf(process.platform !== 'win32')('reads back literally in sh', () => {
    for (const id of [uuid, 'my id', `it's $(x) \`y\``, 'a"b']) {
      const result = spawnSync('/bin/sh', ['-c', `printf '%s' ${agentIdWord(id, 'bash', 'panel-1')}`], { encoding: 'utf8' });
      expect(result.stdout).toBe(id);
    }
  });
});
