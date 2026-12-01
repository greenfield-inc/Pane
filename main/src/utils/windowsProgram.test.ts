import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  batchFileCouldStartFrom,
  clearWindowsProgramCache,
  findWindowsProgram,
  safeWindowsCommandLine,
  windowsCommandShell,
  windowsLookupGuardEnv,
  windowsProgramToStart,
  windowsShellCommand,
  windowsSystemProgram,
} from './windowsProgram';

const onWindows = process.platform === 'win32';
const tempRoots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  clearWindowsProgramCache();
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function tempFolder(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-program-')));
  tempRoots.push(root);
  return root;
}

function plant(folder: string, ...names: string[]): void {
  fs.mkdirSync(folder, { recursive: true });
  for (const name of names) fs.writeFileSync(path.join(folder, name), '');
}

describe('windowsSystemProgram', () => {
  it('names a Windows program by its full path under the Windows folder', () => {
    vi.stubEnv('SystemRoot', 'D:\\WinDir');

    expect(windowsSystemProgram('robocopy.exe')).toBe('D:\\WinDir\\System32\\robocopy.exe');
    expect(windowsCommandShell()).toBe('D:\\WinDir\\System32\\cmd.exe');
  });

  it.each(['', '.', 'Windows', '\\Windows'])('ignores a Windows folder that is not a full path (%j), which would resolve inside the working folder', (value) => {
    vi.stubEnv('SystemRoot', value);

    expect(windowsSystemProgram('cmd.exe')).toBe('C:\\Windows\\System32\\cmd.exe');
  });

  it('does not read ComSpec, so a missing or changed one cannot choose the shell', () => {
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    vi.stubEnv('ComSpec', 'cmd.exe');

    expect(windowsCommandShell()).toBe('C:\\Windows\\System32\\cmd.exe');
  });
});

describe.runIf(onWindows)('findWindowsProgram', () => {
  it('finds a program in a PATH folder, trying the extensions in PATHEXT order', () => {
    const tools = path.join(tempFolder(), 'tools');
    plant(tools, 'pnpm.cmd', 'pnpm.exe', 'pnpm');

    expect(findWindowsProgram('pnpm', { path: tools, pathExt: '.COM;.EXE;.BAT;.CMD' })).toBe(path.join(tools, 'pnpm.exe'));
    expect(findWindowsProgram('pnpm', { path: tools, pathExt: '.CMD;.EXE' })).toBe(path.join(tools, 'pnpm.cmd'));
    expect(findWindowsProgram('pnpm.cmd', { path: tools })).toBe(path.join(tools, 'pnpm.cmd'));
  });

  it('never returns the extensionless script npm installs beside npm.cmd', () => {
    const tools = path.join(tempFolder(), 'tools');
    plant(tools, 'npm');

    expect(findWindowsProgram('npm', { path: tools })).toBeNull();
  });

  it('keeps to the extensions asked for, so a program Node starts directly is never a batch file', () => {
    const tools = path.join(tempFolder(), 'tools');
    plant(tools, 'pnpm.cmd');

    expect(findWindowsProgram('pnpm', { path: tools, extensions: ['.exe', '.com'] })).toBeNull();
  });

  it('does not look in the working folder, even when the PATH names it', () => {
    const root = tempFolder();
    const project = path.join(root, 'project');
    const tools = path.join(root, 'tools');
    plant(project, 'git.exe');
    plant(tools, 'git.exe');

    const found = findWindowsProgram('git', { cwd: project, path: [project, '.', '', `${project}\\`, project.toUpperCase(), tools].join(';') });

    expect(found).toBe(path.join(tools, 'git.exe'));
    expect(findWindowsProgram('git', { cwd: project, path: project })).toBeNull();
  });

  it('does not look in PATH folders that are not full paths: they would be read inside the working folder', () => {
    const project = path.join(tempFolder(), 'project');
    plant(path.join(project, 'node_modules', '.bin'), 'tsc.cmd');

    expect(findWindowsProgram('tsc', { cwd: project, path: 'node_modules\\.bin;.\\node_modules\\.bin' })).toBeNull();
  });

  it('does not look in a PATH folder anywhere inside the repository the working folder belongs to', () => {
    const root = tempFolder();
    const repo = path.join(root, 'repo');
    const tools = path.join(root, 'tools');
    plant(path.join(repo, '.git'), 'HEAD');
    plant(path.join(repo, 'packages', 'app'), 'package.json');
    plant(path.join(repo, 'node_modules', '.bin'), 'git.cmd');
    plant(path.join(repo, 'packages', 'app', 'bin'), 'git.cmd');
    plant(tools, 'git.cmd');

    const found = findWindowsProgram('git', {
      cwd: path.join(repo, 'packages', 'app'),
      path: [path.join(repo, 'node_modules', '.bin'), path.join(repo, 'packages', 'app', 'bin'), tools].join(';'),
    });

    expect(found).toBe(path.join(tools, 'git.cmd'));
  });

  it('still finds tools installed under the home folder when the home folder is itself a repository', () => {
    const home = tempFolder();
    vi.stubEnv('USERPROFILE', home);
    plant(path.join(home, '.git'), 'HEAD');
    plant(path.join(home, 'AppData', 'Local', 'pnpm'), 'pnpm.cmd');
    plant(home, 'pnpm.cmd');

    const found = findWindowsProgram('pnpm', { cwd: home, path: [home, path.join(home, 'AppData', 'Local', 'pnpm')].join(';') });

    expect(found).toBe(path.join(home, 'AppData', 'Local', 'pnpm', 'pnpm.cmd'));
  });

  it('falls back to the Windows folder when the PATH does not list it', () => {
    expect(findWindowsProgram('cmd', { path: '' })?.toLowerCase()).toBe(windowsCommandShell().toLowerCase());
  });

  it('leaves a name that already says where the program is', () => {
    expect(findWindowsProgram('C:\\Tools\\git.exe', { path: '' })).toBe('C:\\Tools\\git.exe');
    expect(findWindowsProgram('.\\setup.cmd', { path: '' })).toBe('.\\setup.cmd');
    expect(findWindowsProgram('scripts/build.cmd', { path: '' })).toBe('scripts/build.cmd');
  });

  it('answers the same question again from memory, and looks again after the PATH changes', () => {
    const root = tempFolder();
    const first = path.join(root, 'first');
    const second = path.join(root, 'second');
    plant(first, 'tool.exe');
    plant(second, 'tool.exe');
    const stat = vi.spyOn(fs, 'statSync');

    expect(findWindowsProgram('tool', { path: first })).toBe(path.join(first, 'tool.exe'));
    const lookups = stat.mock.calls.length;
    expect(findWindowsProgram('tool', { path: first })).toBe(path.join(first, 'tool.exe'));
    expect(stat.mock.calls.length).toBe(lookups);
    expect(findWindowsProgram('tool', { path: second })).toBe(path.join(second, 'tool.exe'));
    stat.mockRestore();
  });

  it('does not answer from memory with a program inside the working folder', () => {
    const root = tempFolder();
    const project = path.join(root, 'project');
    const tools = path.join(root, 'tools');
    plant(project, 'tool.exe');
    plant(tools, 'tool.exe');
    const searchPath = [project, tools].join(';');

    expect(findWindowsProgram('tool', { cwd: path.join(root, 'elsewhere'), path: searchPath })).toBe(path.join(project, 'tool.exe'));
    expect(findWindowsProgram('tool', { cwd: project, path: searchPath })).toBe(path.join(tools, 'tool.exe'));
  });
});

describe('safeWindowsCommandLine', () => {
  const programs = new Map([
    ['git', 'C:\\Program Files\\Git\\cmd\\git.exe'],
    ['pnpm', 'C:\\Users\\me\\AppData\\Local\\pnpm\\pnpm.cmd'],
    ['odd', 'C:\\100%\\odd.exe'],
  ]);
  const find = (name: string): string | null => programs.get(name.toLowerCase()) ?? null;

  it('names the program by its full path', () => {
    expect(safeWindowsCommandLine('git status --porcelain', find)).toEqual({
      command: '"C:\\Program Files\\Git\\cmd\\git.exe" status --porcelain',
      programs: ['C:\\Program Files\\Git\\cmd\\git.exe'],
      lookupGuard: false,
      read: true,
    });
  });

  it('names every program of a line joined with &&, ||, & and |', () => {
    const line = safeWindowsCommandLine('git fetch && pnpm install || git status & git log | git shortlog', find);

    expect(line.command).toBe(
      '"C:\\Program Files\\Git\\cmd\\git.exe" fetch && "C:\\Users\\me\\AppData\\Local\\pnpm\\pnpm.cmd" install || "C:\\Program Files\\Git\\cmd\\git.exe" status & "C:\\Program Files\\Git\\cmd\\git.exe" log | "C:\\Program Files\\Git\\cmd\\git.exe" shortlog',
    );
    expect(line.lookupGuard).toBe(false);
  });

  it('leaves text inside quotes alone, joiners included', () => {
    expect(safeWindowsCommandLine('git commit -m "a && b | c" 2>nul', find).command)
      .toBe('"C:\\Program Files\\Git\\cmd\\git.exe" commit -m "a && b | c" 2>nul');
  });

  it('reads 2>&1 as redirection, not as a second command', () => {
    expect(safeWindowsCommandLine('git status 2>&1', find)).toMatchObject({
      command: '"C:\\Program Files\\Git\\cmd\\git.exe" status 2>&1',
      lookupGuard: false,
    });
  });

  it('leaves commands that cmd runs itself, and programs named with a folder', () => {
    expect(safeWindowsCommandLine('cd /d "C:\\repo" && git status', find)).toMatchObject({
      command: 'cd /d "C:\\repo" && "C:\\Program Files\\Git\\cmd\\git.exe" status',
      lookupGuard: false,
    });
    expect(safeWindowsCommandLine('.\\setup.cmd --fast', find)).toMatchObject({ command: '.\\setup.cmd --fast', lookupGuard: false });
    expect(safeWindowsCommandLine('"C:\\Tools\\x.exe" --v', find)).toMatchObject({ command: '"C:\\Tools\\x.exe" --v', lookupGuard: false });
  });

  it('reads past @ and call to the program', () => {
    expect(safeWindowsCommandLine('@git status && call pnpm run build & @call git log', find)).toMatchObject({
      command: '@"C:\\Program Files\\Git\\cmd\\git.exe" status && call "C:\\Users\\me\\AppData\\Local\\pnpm\\pnpm.cmd" run build & @call "C:\\Program Files\\Git\\cmd\\git.exe" log',
      lookupGuard: false,
      read: true,
    });
  });

  it('takes a quoted program name without its quotes', () => {
    expect(safeWindowsCommandLine('"git" status', find).command).toBe('"C:\\Program Files\\Git\\cmd\\git.exe" status');
  });

  it.each([
    ['a program that is not on the PATH', 'missing --version'],
    ['a program that is not on the PATH, after one that is', 'git status && missing'],
    ['a bracketed group', '(git status)'],
    ['an escape character', 'git log --format=^%H'],
    ['a variable as the program', '%TOOL% status'],
    ['a quoted variable as the program', '"%TOOL%" status'],
    ['a quoted name with a variable inside', '"g%MID%t" status'],
    ['a quoted delayed variable as the program', '"!TOOL!" status'],
    ['a quoted variable after a program that is on the PATH', 'git status && "%TOOL%" build'],
    ['call with a program that is not on the PATH', 'call build'],
    ['a shell named on the line, which reads the rest its own way', 'cmd /c git status'],
    ['PowerShell named on the line', 'powershell -Command git status'],
    ['start, which runs a program of its own', 'start build'],
    ['for, which runs a program of its own', 'for %i in (*) do build %i'],
    ['if, which runs a program of its own', 'if exist x build'],
    ['an empty command', 'git status &&'],
    ['redirection before the program', '>out.txt git status'],
    ['a program path that cmd would rewrite', 'odd run'],
    ['an unclosed quote', 'git commit -m "open'],
    ['a program followed by a slash, which cmd reads as a switch', 'git/x status'],
  ])('keeps the line as written and asks cmd to skip the working folder for %s', (_what, command) => {
    expect(safeWindowsCommandLine(command, find)).toEqual({ command, programs: [], lookupGuard: true, read: false });
  });
});

describe('batchFileCouldStartFrom', () => {
  const shim = String.raw`@IF EXIST "%~dp0\node.exe" ("%~dp0\node.exe" "%~dp0\cli.js" %*) ELSE (node "%~dp0\cli.js" %*)`;

  function shimAndProject(...projectFiles: string[]) {
    const root = tempFolder();
    const batch = path.join(root, 'tools', 'pnpm.cmd');
    plant(path.join(root, 'tools'));
    fs.writeFileSync(batch, shim);
    plant(path.join(root, 'project'), ...projectFiles);
    return { batch, project: path.join(root, 'project') };
  }

  it('is false for a working folder with no program the batch file names', () => {
    const { batch, project } = shimAndProject('setup.cmd', 'package.json', 'node.js');

    expect(batchFileCouldStartFrom(batch, project)).toBe(false);
  });

  it.each(['node.exe', 'NODE.CMD', 'node.bat'])('is true when the working folder holds %s and the batch file runs node', (planted) => {
    const { batch, project } = shimAndProject(planted);

    expect(batchFileCouldStartFrom(batch, project)).toBe(true);
  });

  it('is true when the batch file or the folder cannot be read', () => {
    const { batch, project } = shimAndProject();

    expect(batchFileCouldStartFrom(path.join(project, 'missing.cmd'), project)).toBe(true);
    expect(batchFileCouldStartFrom(batch, path.join(project, 'missing'))).toBe(true);
  });

  it('is false for a program that is not a batch file: nothing in it is looked up by cmd', () => {
    const { project } = shimAndProject('node.exe');

    expect(batchFileCouldStartFrom(String.raw`C:\Program Files\Git\cmd\git.exe`, project)).toBe(false);
  });
});

describe('safeWindowsCommandLine for a line the person wrote', () => {
  const find = (name: string): string | null => (name === 'pnpm' ? String.raw`C:\Tools\pnpm.cmd` : null);

  it('names the programs the PATH has and leaves a script of the project as written', () => {
    expect(safeWindowsCommandLine('pnpm install && build.cmd --release', find, { keepUnfound: true })).toEqual({
      command: String.raw`"C:\Tools\pnpm.cmd" install && build.cmd --release`,
      programs: [String.raw`C:\Tools\pnpm.cmd`],
      lookupGuard: true,
      read: true,
    });
  });
});

describe.runIf(onWindows)('windowsShellCommand', () => {
  function project(...files: string[]) {
    const root = tempFolder();
    const tools = path.join(root, 'tools');
    plant(tools, 'tool.exe');
    fs.writeFileSync(path.join(tools, 'shim.cmd'), '@node "%~dp0cli.js" %*\r\n');
    plant(path.join(root, 'project'), ...files);
    return { cwd: path.join(root, 'project'), path: tools, tools, env: { KEEP: '1' } };
  }

  it('runs a line under cmd.exe by full path, with the program by full path and the environment untouched', () => {
    const { tools, ...options } = project('tool.exe', 'setup.cmd');

    expect(windowsShellCommand('tool --version', options)).toEqual({
      command: `"${path.join(tools, 'tool.exe')}" --version`,
      shell: windowsCommandShell(),
      env: { KEEP: '1' },
    });
  });

  it('tells cmd to skip the working folder when the program is not on the PATH', () => {
    const { tools: _tools, ...options } = project('missing.cmd');

    expect(windowsShellCommand('missing --version', options)).toEqual({
      command: 'missing --version',
      shell: windowsCommandShell(),
      // With the variable goes a PATH holding only folders a program may come from.
      env: { KEEP: '1', NoDefaultCurrentDirectoryInExePath: '1', PATH: options.path },
    });
  });

  it('tells cmd to skip the working folder when a batch file would start a program the working folder holds', () => {
    const { tools, ...options } = project('node.exe');

    expect(windowsShellCommand('shim install', options)).toEqual({
      command: `"${path.join(tools, 'shim.cmd')}" install`,
      shell: windowsCommandShell(),
      // With the variable goes a PATH holding only folders a program may come from.
      env: { KEEP: '1', NoDefaultCurrentDirectoryInExePath: '1', PATH: options.path },
    });
    expect(windowsLookupGuardEnv(path.join(tools, 'shim.cmd'), options.cwd)).toEqual({ NoDefaultCurrentDirectoryInExePath: '1' });
    expect(windowsLookupGuardEnv(path.join(tools, 'tool.exe'), options.cwd)).toEqual({});
  });

  it('leaves the environment alone for a line the person wrote that it can read, and still prefers the PATH', () => {
    const { tools, ...options } = project('tool.exe', 'build.cmd');

    expect(windowsShellCommand('tool && build.cmd', { ...options, localPrograms: true })).toEqual({
      command: `"${path.join(tools, 'tool.exe')}" && build.cmd`,
      shell: windowsCommandShell(),
      env: { KEEP: '1' },
    });
  });

  it('finds another shell on the PATH and leaves its line alone', () => {
    const { tools, ...options } = project('tool.exe');

    expect(windowsShellCommand('tool --version', { ...options, shell: 'tool.exe' })).toEqual({
      command: 'tool --version',
      shell: path.join(tools, 'tool.exe'),
      env: { KEEP: '1' },
    });
  });
});

describe('windowsProgramToStart', () => {
  it('leaves the name alone on every other OS, and when it already names a folder', () => {
    expect(windowsProgramToStart('git', { cwd: '/repo' }, 'linux')).toBe('git');
    expect(windowsProgramToStart('git', { cwd: '/repo' }, 'darwin')).toBe('git');
    expect(windowsProgramToStart('/usr/bin/git', {}, 'win32')).toBe('/usr/bin/git');
  });

  it.runIf(onWindows)('gives the program outside the project, or the error Node gives for a program that is not installed', () => {
    const root = tempFolder();
    const projectFolder = path.join(root, 'project');
    plant(projectFolder, 'git.exe', 'only-here.exe', 'shim.cmd');
    plant(path.join(root, 'tools'), 'git.exe', 'shim.cmd');
    const lookup = { cwd: projectFolder, path: [projectFolder, path.join(root, 'tools')].join(';') };

    expect(windowsProgramToStart('git', lookup)).toBe(path.join(root, 'tools', 'git.exe'));
    expect(() => windowsProgramToStart('only-here', lookup)).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    // Node cannot start a batch file without a shell, so one is never returned.
    expect(() => windowsProgramToStart('shim', lookup)).toThrow(expect.objectContaining({ code: 'ENOENT' }));
  });
});

// Findings from the review of #1815, each as the reviewer reproduced it.
describe.runIf(onWindows)('what a repository must not be able to do', () => {
  it('puts the main checkout off limits from a worktree inside it', () => {
    const main = path.join(tempFolder(), 'main');
    const worktree = path.join(main, 'worktrees', 'w');
    plant(path.join(main, '.git', 'worktrees', 'w'), 'HEAD');
    plant(path.join(main, 'tools'), 'tool.cmd');
    plant(worktree, 'file.txt');
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'w').replaceAll('\\', '/')}\n`);
    const lookup = { path: path.join(main, 'tools') };

    expect(findWindowsProgram('tool', { ...lookup, cwd: main })).toBeNull();
    expect(findWindowsProgram('tool', { ...lookup, cwd: worktree })).toBeNull();
    expect(findWindowsProgram('tool', { ...lookup, cwd: path.join(worktree, 'src') })).toBeNull();
  });

  it('remembers that a program is not installed instead of walking the PATH on every call', () => {
    const tools = path.join(tempFolder(), 'tools');
    plant(tools, 'other.exe');
    const stat = vi.spyOn(fs, 'statSync');

    expect(findWindowsProgram('not-installed', { path: tools })).toBeNull();
    const lookups = stat.mock.calls.length;
    expect(findWindowsProgram('not-installed', { path: tools })).toBeNull();
    expect(stat.mock.calls.length).toBe(lookups);
    stat.mockRestore();
  });

  // The words a real pnpm shim holds: labels, built-in commands and keywords, and one program.
  const pnpmShim = [
    '@ECHO off',
    ':: Created by a package manager, do not run start or setup by hand',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    String.raw`IF EXIST "%dp0%\node.exe" (SET "_prog=%dp0%\node.exe") ELSE (SET "_prog=node")`,
    String.raw`endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\pnpm\bin\pnpm.cjs" %*`,
  ].join('\r\n');

  function shimProject(...files: string[]) {
    const root = tempFolder();
    const tools = path.join(root, 'tools');
    plant(tools);
    fs.writeFileSync(path.join(tools, 'pnpm.cmd'), pnpmShim);
    plant(path.join(root, 'project'), ...files);
    return { cwd: path.join(root, 'project'), path: tools, env: { KEEP: '1' }, shim: path.join(tools, 'pnpm.cmd') };
  }

  it('leaves the environment alone for a project whose files are named like batch keywords, labels and built-in commands', () => {
    const { shim, ...options } = shimProject('start.bat', 'exit.cmd', 'title.cmd', 'goto.bat', 'find_dp0.cmd', 'setup.cmd', 'created.cmd', 'call.cmd', 'if.bat');

    expect(batchFileCouldStartFrom(shim, options.cwd)).toBe(false);
    expect(windowsShellCommand('pnpm install', options).env).toEqual({ KEEP: '1' });
  });

  it('still guards a project that holds the one program the shim starts', () => {
    const { shim, ...options } = shimProject('start.bat', 'node.exe');

    expect(batchFileCouldStartFrom(shim, options.cwd)).toBe(true);
    expect(windowsShellCommand('pnpm install', options).env).toMatchObject({ NoDefaultCurrentDirectoryInExePath: '1' });
  });

  it('looks programs up on the PATH the line will run with, not on Pane\'s own', () => {
    const root = tempFolder();
    plant(path.join(root, 'child-path'), 'node.exe');
    plant(path.join(root, 'project'));

    const line = windowsShellCommand('node --version', { cwd: path.join(root, 'project'), env: { Path: 'C:\\ignored', PATH: path.join(root, 'child-path') } });

    expect(line.command).toBe(`"${path.join(root, 'child-path', 'node.exe')}" --version`);
  });

  describe('for a line the person wrote', () => {
    function personProject(...files: string[]) {
      const root = tempFolder();
      plant(path.join(root, 'tools'), 'npm.cmd', 'git.exe');
      plant(path.join(root, 'project'), ...files);
      return { cwd: path.join(root, 'project'), path: `.;${path.join(root, 'tools')}`, tools: path.join(root, 'tools'), env: { KEEP: '1' }, localPrograms: true };
    }
    // The variable, and a PATH that drops the leading `.` and ends with the working folder: the PATH's programs first, the project's scripts last.
    const guarded = (tools: string) => ({ KEEP: '1', NoDefaultCurrentDirectoryInExePath: '1', PATH: `${tools};.` });

    it.each([
      ['call npm --version', (tools: string) => `call "${path.join(tools, 'npm.cmd')}" --version`],
      ['@npm --version', (tools: string) => `@"${path.join(tools, 'npm.cmd')}" --version`],
      ['cd sub && npm --version', (tools: string) => `cd sub && "${path.join(tools, 'npm.cmd')}" --version`],
    ])('names the program by full path in %j', (command, expected) => {
      const { tools, ...options } = personProject('npm.cmd', 'git.exe');

      expect(windowsShellCommand(command, options)).toEqual({ command: expected(tools), shell: windowsCommandShell(), env: { KEEP: '1' } });
    });

    it.each([
      'if exist package.json npm --version',
      '(npm --version)',
      'npm --version ^& echo x',
      'for %i in (1) do npm --version',
      'cmd /c git --version',
      'start /b npm --version',
      // No guessing: a line that cannot be read is guarded whatever it names and whatever the project holds.
      'cd sub && (npm --version)',
      'if exist sub (cd sub && npm --version)',
      'pushd sub & (npm --version) & popd',
      '(g++ --version)',
      'if exist package.json tool --version',
      '(build.cmd --release)',
      'if exist package.json build',
    ])('runs %j, which it cannot read, with the PATH ahead of the project', (command) => {
      const { tools, ...options } = personProject();

      expect(windowsShellCommand(command, options)).toEqual({ command, shell: windowsCommandShell(), env: guarded(tools) });
    });

    it('leaves the project\'s own script for cmd to find in a line it can read', () => {
      const { tools, ...options } = personProject('build.cmd');

      expect(windowsShellCommand('call build.cmd && npm --version', options)).toEqual({
        command: `call build.cmd && "${path.join(tools, 'npm.cmd')}" --version`,
        shell: windowsCommandShell(),
        env: { KEEP: '1' },
      });
    });
  });

  it.each(['node.vbs', 'node.js', 'NODE.WSF'])('guards a shim that runs node when the project holds %s: cmd tries every PATHEXT extension there first', (planted) => {
    const { shim, ...options } = shimProject(planted);
    const pathExt = '.COM;.EXE;.BAT;.CMD;.VBS;.JS;.WSF';

    expect(batchFileCouldStartFrom(shim, options.cwd, pathExt)).toBe(true);
    expect(windowsShellCommand('pnpm install', { ...options, env: { KEEP: '1', PATHEXT: pathExt } }).env).toMatchObject({ NoDefaultCurrentDirectoryInExePath: '1' });
    // A file cmd would not run does not count.
    expect(batchFileCouldStartFrom(shim, options.cwd, '.COM;.EXE;.BAT;.CMD')).toBe(false);
  });

  it('counts a quoted variable as the program as unread for a line the person wrote, so the line is guarded', () => {
    const root = tempFolder();
    plant(path.join(root, 'tools'), 'npm.cmd');
    plant(path.join(root, 'project', 'sub'), 'npm.cmd');
    const options = { cwd: path.join(root, 'project'), path: path.join(root, 'tools'), env: { KEEP: '1' }, localPrograms: true };

    for (const command of ['"%TOOLNAME%" --version', '"n%MID%m" --version', 'cd sub && "%TOOLNAME%" --version']) {
      expect(windowsShellCommand(command, options)).toEqual({
        command,
        shell: windowsCommandShell(),
        env: { KEEP: '1', NoDefaultCurrentDirectoryInExePath: '1', PATH: `${path.join(root, 'tools')};.` },
      });
    }
  });

  it.each([
    ['single quotes', String.raw`@for /f "delims=" %%i in ('node --version') do @echo %%i`],
    ['backticks', 'for /f "usebackq delims=" %%i in (`node --version`) do @echo %%i'],
  ])('sees a program a batch file runs inside for /f with %s', (_quotes, text) => {
    const root = tempFolder();
    plant(path.join(root, 'tools'));
    fs.writeFileSync(path.join(root, 'tools', 'forshim.cmd'), `${text}\r\n`);
    plant(path.join(root, 'project'), 'node.exe');

    expect(batchFileCouldStartFrom(path.join(root, 'tools', 'forshim.cmd'), path.join(root, 'project'))).toBe(true);
  });

  it.each(['tool/x', 'call tool/x /y', 'tool.cmd/x', '@TOOL/Q'])('sees a program a batch file names with a switch written against it: %s', (text) => {
    const root = tempFolder();
    plant(path.join(root, 'tools'));
    fs.writeFileSync(path.join(root, 'tools', 'switchshim.cmd'), `${text}\r\n`);
    plant(path.join(root, 'project'), 'tool.cmd');
    const options = { cwd: path.join(root, 'project'), path: path.join(root, 'tools'), env: { KEEP: '1' } };

    expect(batchFileCouldStartFrom(path.join(root, 'tools', 'switchshim.cmd'), options.cwd)).toBe(true);
    expect(windowsShellCommand('switchshim', options).env).toMatchObject({ NoDefaultCurrentDirectoryInExePath: '1' });
  });

  it('takes no words from a path, so ordinary project files do not turn the variable on for a shim', () => {
    // The files a JavaScript project keeps at its root, named like folders and scripts in the shim's paths.
    const { shim, ...options } = shimProject('bin.js', 'pnpm.js', 'pnpm.cjs', 'node_modules.cmd', 'index.js', 'cli.js', 'setup.cmd');
    const pathExt = '.COM;.EXE;.BAT;.CMD;.VBS;.JS;.CJS';

    expect(batchFileCouldStartFrom(shim, options.cwd, pathExt)).toBe(false);
    expect(windowsShellCommand('pnpm install', { ...options, env: { KEEP: '1', PATHEXT: pathExt } }).env).toEqual({ KEEP: '1', PATHEXT: pathExt });
  });

  it('still guards the one name the shim does look up, whatever the extension', () => {
    const { shim, ...options } = shimProject('bin.js', 'node.js');

    expect(batchFileCouldStartFrom(shim, options.cwd, '.COM;.EXE;.BAT;.CMD;.JS')).toBe(true);
  });

  it('reads a shim word such as g++ whole', () => {
    const root = tempFolder();
    plant(path.join(root, 'tools'));
    fs.writeFileSync(path.join(root, 'tools', 'cc.cmd'), '@g++ %*\r\n');
    plant(path.join(root, 'project'), 'g++.cmd');

    expect(batchFileCouldStartFrom(path.join(root, 'tools', 'cc.cmd'), path.join(root, 'project'))).toBe(true);
  });
});
