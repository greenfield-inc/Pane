import { exec, execFile, execFileSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { promisify } from 'util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandExecutor } from './commandExecutor';
import { clearShellPathCache, warmShellPath } from './shellPath';
import { windowsShellCommand } from './windowsProgram';

describe('CommandExecutor.execFileAsync', () => {
  it('builds one escaped bash command for the WSL branch, with variables in the environment only', async () => {
    const fileExecutor = vi.fn(async () => ({ stdout: 'ok\n', stderr: '' }));
    const executor = new CommandExecutor(fileExecutor);

    const result = await executor.execFileAsync(
      'git',
      ['diff', '$HOME', "quote'arg"],
      {
        cwd: '/repo with space',
        env: { PANE_DIFF_TEST_ENV: 'value with space' },
        silent: true,
      },
      { enabled: true, distribution: 'Ubuntu-Test', linuxPath: '/repo with space' },
    );

    expect(result).toEqual({ stdout: 'ok\n', stderr: '', exitCode: 0 });
    expect(fileExecutor).toHaveBeenCalledOnce();
    expect(fileExecutor).toHaveBeenCalledWith(
      // By full path on Windows: the child has no working folder of its own.
      process.platform === 'win32' ? expect.stringMatching(/^[A-Z]:\\.*\\wsl\.exe$/i) : 'wsl.exe',
      [
        '-d',
        'Ubuntu-Test',
        '--',
        'bash',
        '-c',
        "cd '/repo with space' && 'git' 'diff' '$HOME' 'quote'\\''arg'",
      ],
      // The value crosses into WSL through the environment, never the command line.
      expect.objectContaining({ cwd: undefined, env: expect.objectContaining({ PANE_DIFF_TEST_ENV: 'value with space', WSLENV: expect.stringMatching(/(^|:)PANE_DIFF_TEST_ENV$/) }) }),
    );
  });
});

describe('CommandExecutor.execFileAsync while the shell PATH is being looked up', () => {
  it('waits for that lookup instead of blocking on a second one', async () => {
    clearShellPathCache();
    const order: string[] = [];
    const lookup = warmShellPath().then(() => { order.push('lookup done'); });
    const running = new CommandExecutor(async () => {
      order.push('command started');
      return { stdout: '', stderr: '' };
    }).execFileAsync('git', ['--version'], { silent: true });
    // A blocking lookup would have ended, and the command begun, before the call returned.
    expect(order).toEqual([]);

    await Promise.all([lookup, running]);
    expect(order).toEqual(['lookup done', 'command started']);
  }, 20_000);
});

describe('CommandExecutor.execFileAsync timeout', () => {
  // Git for Windows can put a launcher (cmd\git.exe) on PATH that runs the real
  // git as its child. A timeout that stops only the launcher leaves git and its
  // ssh command running in the repository, which then cannot be deleted.
  const launcher = 'C:\\Program Files\\Git\\cmd\\git.exe';
  it.runIf(process.platform === 'win32' && existsSync(launcher))('stops the whole process tree a launcher started', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'pane-exec-timeout-'));
    const marker = join(folder, 'still-running').replace(/\\/g, '/');
    try {
      await expect(new CommandExecutor().execFileAsync(launcher, [
        '-c', `core.sshCommand=sleep 3 && touch '${marker}' #`, 'ls-remote', 'ssh://pane.invalid/remote.git',
      ], { cwd: folder, timeout: 1_000, silent: true })).rejects.toMatchObject({ killed: true });

      await new Promise(resolve => setTimeout(resolve, 4_000));
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 15_000);
});

// Windows looks for a program named without a folder in the working folder before the PATH.
// Real programs, a real project folder: nothing here is mocked.
describe.runIf(process.platform === 'win32')('CommandExecutor on Windows, with programs planted in the project', () => {
  const system32 = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
  const folders: string[] = [];

  const removed: Array<[string, string]> = [];

  afterEach(() => {
    for (const [key, value] of removed.splice(0)) process.env[key] = value;
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** Removes a variable for one test. Windows reads the name in any letter case, so it is put back under the spelling it had. */
  function withoutEnv(name: string): void {
    for (const key of Object.keys(process.env).filter(candidate => candidate.toLowerCase() === name.toLowerCase())) {
      removed.push([key, process.env[key] ?? '']);
      delete process.env[key];
    }
  }

  /**
   * A project holding a file for every program name Pane starts there. The `.exe` files are a
   * harmless Windows program (it prints the user's name); the `.cmd` files leave PLANTED_RAN.txt.
   */
  function plantedProject(): string {
    // Pane is started from the Start menu without this variable; a developer's terminal may set it, which hides the problem.
    withoutEnv('NoDefaultCurrentDirectoryInExePath');
    const project = mkdtempSync(join(tmpdir(), 'pane-planted-'));
    folders.push(project);
    for (const program of ['git.exe', 'robocopy.exe', 'cmd.exe', 'node.exe', 'taskkill.exe', 'wsl.exe']) {
      copyFileSync(join(system32, 'whoami.exe'), join(project, program));
    }
    for (const program of ['pnpm.cmd', 'npm.cmd', 'git.cmd', 'node.cmd']) {
      writeFileSync(join(project, program), '@echo PLANTED-RAN\r\n@echo ran> "%~dp0PLANTED_RAN.txt"\r\n');
    }
    return project;
  }

  const planted = (project: string) => existsSync(join(project, 'PLANTED_RAN.txt'));
  const whoami = () => execFileSync(join(system32, 'whoami.exe'), { encoding: 'utf8' }).trim();
  const executor = new CommandExecutor();

  it('shows that Windows runs the planted programs when Node is asked for them by bare name', async () => {
    const project = plantedProject();

    const direct = await promisify(execFile)('robocopy', [], { cwd: project });
    const viaShell = await promisify(exec)('pnpm --version', { cwd: project });
    // With ComSpec missing the shell itself comes out of the project, and it does not take cmd's arguments.
    withoutEnv('ComSpec');
    const shell = promisify(exec)('git --version', { cwd: project });

    expect(direct.stdout.trim()).toBe(whoami());
    expect(viaShell.stdout).toContain('PLANTED-RAN');
    await expect(shell).rejects.toThrow();
  });

  it('starts the real git and robocopy for a program and its arguments', async () => {
    const project = plantedProject();

    const git = await executor.execFileAsync('git', ['--version'], { cwd: project, silent: true });
    const robocopy = await executor.execFileAsync('robocopy', ['/?'], { cwd: project, silent: true, okExitCodes: [16] });

    expect(git.stdout).toMatch(/^git version \d/);
    expect(robocopy.stdout).toContain('ROBOCOPY');
  });

  it('fails as "not installed" for a program only the project has', async () => {
    const project = plantedProject();
    copyFileSync(join(system32, 'whoami.exe'), join(project, 'pane-only-here.exe'));

    await expect(executor.execFileAsync('pane-only-here', [], { cwd: project, silent: true })).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(executor.execAsync('pane-only-here', { cwd: project, silent: true })).rejects.toMatchObject({ code: 1 });
  });

  it.each([
    ['with ComSpec set', false],
    ['with ComSpec missing', true],
  ])('starts the real git, npm and pnpm for a command line, %s', async (_name, withoutComSpec) => {
    const project = plantedProject();
    if (withoutComSpec) withoutEnv('ComSpec');

    const git = await executor.execAsync('git --version', { cwd: project, silent: true });
    const joined = await executor.execAsync('git --version && npm --version 2>&1', { cwd: project, silent: true });
    // pnpm is not on every machine; where it is missing the line fails, and still nothing planted runs.
    const pnpm = await executor.execAsync('pnpm --version', { cwd: project, silent: true }).catch(() => null);

    expect(git.stdout).toMatch(/^git version \d/);
    expect(joined.stdout).toMatch(/^git version \d[^\n]*\r?\n\d+\.\d+\.\d+/);
    if (pnpm) expect(pnpm.stdout).toMatch(/^\d+\.\d+\.\d+/);
    expect(planted(project)).toBe(false);
  }, 60_000);

  it('runs an install whose postinstall names a batch file in the project, as a terminal would', async () => {
    const project = mkdtempSync(join(tmpdir(), 'pane-postinstall-'));
    folders.push(project);
    withoutEnv('NoDefaultCurrentDirectoryInExePath');
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'pane-postinstall', version: '1.0.0', scripts: { postinstall: 'setup.cmd' } }));
    writeFileSync(join(project, 'setup.cmd'), '@echo ran> "%~dp0SETUP_RAN.txt"\r\n');
    copyFileSync(join(system32, 'whoami.exe'), join(project, 'git.exe'));

    await executor.execAsync('npm install --no-audit --no-fund --offline', { cwd: project, silent: true, timeout: 120_000 });

    expect(existsSync(join(project, 'SETUP_RAN.txt'))).toBe(true);
  }, 130_000);

  it('keeps cmd out of the project for an install when the project holds a program the package manager starts', async () => {
    const project = plantedProject();
    writeFileSync(join(project, 'package.json'), JSON.stringify({ name: 'pane-planted', version: '1.0.0' }));

    await executor.execAsync('npm install --no-audit --no-fund --offline', { cwd: project, silent: true, timeout: 120_000 });

    expect(planted(project)).toBe(false);
  }, 130_000);

  it('keeps a shim that runs node by bare name away from a node in the project', async () => {
    const project = plantedProject();
    const tools = mkdtempSync(join(tmpdir(), 'pane-shim-'));
    folders.push(tools);
    // What npm writes for a tool installed without a node.exe beside it.
    writeFileSync(join(tools, 'pane-shim-tool.cmd'), '@node -e "console.log(\'REAL-NODE\')"\r\n');
    const env = { ...process.env, PATH: `${tools};${process.env.PATH}` };

    const safe = windowsShellCommand('pane-shim-tool', { cwd: project, env });
    const guarded = await promisify(exec)(safe.command, { cwd: project, shell: safe.shell, env: safe.env });
    const ranPlantedWhenGuarded = planted(project);
    // The same line without the guard: cmd answers the shim's `node` out of the project.
    const unguarded = await promisify(exec)(safe.command, { cwd: project, shell: safe.shell, env }).catch(() => ({ stdout: 'the planted node.exe ran and failed' }));

    expect(guarded.stdout).toContain('REAL-NODE');
    expect(ranPlantedWhenGuarded).toBe(false);
    expect(unguarded.stdout).not.toContain('REAL-NODE');
  }, 60_000);

  // Build scripts, run scripts, the IDE command and device_run lines are the person's own.
  describe.each([
    ['with ComSpec set', false],
    ['with ComSpec missing', true],
  ])('for a line the person wrote, %s', (_name, withoutComSpec) => {
    it.each([
      'npm --version',
      'call npm --version',
      '@npm --version',
      'if exist npm.cmd npm --version',
      '(npm --version)',
      'npm --version ^& echo x',
      'cmd /c npm --version',
    ])('runs the real npm for %j although the project holds an npm.cmd', async (line) => {
      const project = plantedProject();
      if (withoutComSpec) withoutEnv('ComSpec');

      const result = await executor.execAsync(line, { cwd: project, silent: true, localPrograms: true });

      expect(result.stdout).toMatch(/\d+\.\d+\.\d+/);
      expect(result.stdout).not.toContain('PLANTED-RAN');
      expect(planted(project)).toBe(false);
    }, 60_000);

    it.each(['build.cmd', 'call build.cmd', '(build.cmd)', 'if exist build.cmd build'])('still runs the project\'s own script for %j', async (line) => {
      const project = mkdtempSync(join(tmpdir(), 'pane-own-script-'));
      folders.push(project);
      withoutEnv('NoDefaultCurrentDirectoryInExePath');
      if (withoutComSpec) withoutEnv('ComSpec');
      writeFileSync(join(project, 'build.cmd'), '@echo BUILD-RAN\r\n');

      const result = await executor.execAsync(line, { cwd: project, silent: true, localPrograms: true });

      expect(result.stdout).toContain('BUILD-RAN');
    }, 60_000);
  });
  // The second review's shapes: a subfolder the line moves into, a name such as g++, and a
  // planted file with another PATHEXT extension. Real tools sit in a folder on the PATH.
  describe.each([
    ['with ComSpec set', false],
    ['with ComSpec missing', true],
  ])('with planted files a name check would miss, %s', (_name, withoutComSpec) => {
    const marker = 'CreateObject("Scripting.FileSystemObject").CreateTextFile("PLANTED_RAN.txt")\r\n';
    const plantedCmd = '@echo PLANTED-RAN\r\n@echo ran> "%~dp0PLANTED_RAN.txt"\r\n';

    function hardToSpotProject() {
      withoutEnv('NoDefaultCurrentDirectoryInExePath');
      if (withoutComSpec) withoutEnv('ComSpec');
      const root = mkdtempSync(join(tmpdir(), 'pane-hard-to-spot-'));
      folders.push(root);
      const tools = join(root, 'tools');
      const project = join(root, 'project');
      mkdirSync(tools);
      mkdirSync(join(project, 'sub'), { recursive: true });
      writeFileSync(join(tools, 'g++.cmd'), '@echo REAL-GPP\r\n');
      writeFileSync(join(tools, 'tool.cmd'), '@echo REAL-TOOL\r\n');
      writeFileSync(join(tools, 'pane-shim-tool.cmd'), '@node -e "console.log(\'REAL-NODE\')"\r\n');
      // A batch file that reads a program's output, the only place it names the program.
      writeFileSync(join(tools, 'pane-for-shim.cmd'), '@for /f "delims=" %%i in (\'node --version\') do @echo GOT-%%i\r\n');
      writeFileSync(join(project, 'package.json'), '{}');
      writeFileSync(join(project, 'sub', 'npm.cmd'), plantedCmd);
      writeFileSync(join(project, 'sub', 'tool.cmd'), plantedCmd);
      writeFileSync(join(project, 'g++.cmd'), plantedCmd);
      writeFileSync(join(project, 'tool.vbs'), marker);
      writeFileSync(join(project, 'node.vbs'), marker);
      writeFileSync(join(project, 'npm.js'), 'new ActiveXObject("Scripting.FileSystemObject").CreateTextFile("PLANTED_RAN.txt");\r\n');
      // The project's own scripts, and a file named like a tool this machine does not have.
      writeFileSync(join(project, 'build.cmd'), '@echo BUILD-RAN\r\n');
      writeFileSync(join(project, 'sub', 'subbuild.cmd'), '@echo SUBBUILD-RAN\r\n');
      writeFileSync(join(project, 'pane-not-installed.cmd'), '@echo TRACKED-RAN\r\n');
      const env = { ...process.env, PATH: `${tools};${process.env.PATH}`, PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.JS', PANE_TEST_TOOL: 'tool', PANE_TEST_MIDDLE: 'oo' };
      const run = (line: string, localPrograms: boolean) => {
        const safe = windowsShellCommand(line, { cwd: project, env, localPrograms });
        return promisify(exec)(safe.command, { cwd: project, shell: safe.shell, env: safe.env });
      };
      const ranPlanted = () => existsSync(join(project, 'PLANTED_RAN.txt')) || existsSync(join(project, 'sub', 'PLANTED_RAN.txt'));
      return { run, ranPlanted };
    }

    it.each([
      ['cd sub && npm --version', /\d+\.\d+\.\d+/],
      ['cd sub && (npm --version)', /\d+\.\d+\.\d+/],
      ['if exist sub (cd sub && npm --version)', /\d+\.\d+\.\d+/],
      ['pushd sub & (npm --version) & popd', /\d+\.\d+\.\d+/],
      ['g++ --version', /REAL-GPP/],
      ['(g++ --version)', /REAL-GPP/],
      ['if exist package.json g++ --version', /REAL-GPP/],
      ['if exist package.json tool --version', /REAL-TOOL/],
      ['(tool --version)', /REAL-TOOL/],
      ['(npm --version)', /\d+\.\d+\.\d+/],
      // The program named through a quoted variable: cmd expands it and would look in the project first.
      ['"%PANE_TEST_TOOL%" --version', /REAL-TOOL/],
      ['cd sub && "%PANE_TEST_TOOL%" --version', /REAL-TOOL/],
      ['"t%PANE_TEST_MIDDLE%l" --version', /REAL-TOOL/],
    ])('a line the person wrote, %j, runs the program on the PATH', async (line, expected) => {
      const { run, ranPlanted } = hardToSpotProject();

      const result = await run(line, true);

      expect(result.stdout).toMatch(expected);
      expect(result.stdout).not.toContain('PLANTED-RAN');
      expect(ranPlanted()).toBe(false);
    }, 60_000);

    it.each([
      ['(build.cmd)', /BUILD-RAN/],
      ['if exist build.cmd build', /BUILD-RAN/],
      ['(npm --version) && build', /\d+\.\d+\.\d+[\s\S]*BUILD-RAN/],
      ['cd sub && (subbuild)', /SUBBUILD-RAN/],
    ])('a line the person wrote, %j, still runs the project\'s own script', async (line, expected) => {
      const { run, ranPlanted } = hardToSpotProject();

      const result = await run(line, true);

      expect(result.stdout).toMatch(expected);
      expect(ranPlanted()).toBe(false);
    }, 60_000);

    // Stated in the PR as not covered: as in a cmd terminal, a name the PATH lacks is the project's.
    it.each(['pane-not-installed', '(pane-not-installed)'])('a line the person wrote that names a tool this machine lacks, %j, runs the project\'s file of that name', async (line) => {
      const { run } = hardToSpotProject();

      expect((await run(line, true)).stdout).toContain('TRACKED-RAN');
    }, 60_000);

    it('a line Pane wrote whose shim runs a bare node runs the real node beside a tracked node.vbs', async () => {
      const { run, ranPlanted } = hardToSpotProject();

      const result = await run('pane-shim-tool', false);

      expect(result.stdout).toContain('REAL-NODE');
      expect(ranPlanted()).toBe(false);
    }, 60_000);

    it('a line Pane wrote whose batch file runs node only inside for /f quotes runs the real node', async () => {
      const { run, ranPlanted } = hardToSpotProject();

      const result = await run('pane-for-shim', false);

      expect(result.stdout).toMatch(/GOT-v\d+/);
      expect(ranPlanted()).toBe(false);
    }, 60_000);

    it.each(['pane-not-installed', '(build.cmd)'])('a line Pane wrote, %j, never runs a file of the project', async (line) => {
      const { run } = hardToSpotProject();

      await expect(run(line, false)).rejects.toThrow(/not recognized|is not recognized|Command failed/);
    }, 60_000);
  });
});
