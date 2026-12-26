import { describe, it, expect, afterEach, vi } from 'vitest';
import { PROGRAM_CHECK_TIMEOUT_MS, worktreeFileSyncService } from '../worktreeFileSyncService';
import { DEFAULT_WORKTREE_FILE_SYNC_ENTRIES, type WorktreeFileSyncEntry } from '../../../../shared/types/worktreeFileSync';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CommandRunner } from '../../utils/commandRunner';
import type { ProjectEnvironment } from '../../utils/pathResolver';

type MockCommandRunner = CommandRunner & { execAsync: ReturnType<typeof vi.fn>; execFile: ReturnType<typeof vi.fn> };

/**
 * One line for a program and its arguments, so a fixture can route on it. Paths are wrapped in
 * double quotes; everything else is printed as it is. Only for reading: the service never builds
 * such a line, it passes the list itself (see `execFile.mock.calls`).
 */
function renderCommand(file: string, args: readonly string[]): string {
  const isPath = (arg: string) => /^\/[^/]+\/|^[A-Za-z]:[\\/]|^\\\\/.test(arg);
  // The program is printed bare, and by its file name alone: Windows programs are run by full path.
  const program = file.split(/[\\/]/).pop()?.replace(/\.exe$/, '') ?? file;
  return [program, ...args.map((arg) => (isPath(arg) ? `"${arg}"` : arg))].join(' ');
}

const realStat = fs.promises.stat;

/**
 * A CommandRunner whose every command reaches `execAsync` as one line: shell lines as they
 * are, and argument lists rendered by `renderCommand`.
 *
 * A fixture describes the files that exist by answering `test -e "<path>"` and `test -f "<path>"`.
 * Those answers also serve Node's `stat` of the made-up Linux and macOS checkouts, and the one
 * command that asks a WSL distro about many paths.
 */
function commandRunnerWith(
  execAsync: ReturnType<typeof vi.fn>,
): MockCommandRunner {
  const passes = async (flag: '-e' | '-f', target: string): Promise<boolean> => execAsync(`test ${flag} "${target}"`).then(() => true, () => false);
  vi.spyOn(fs.promises, 'stat').mockImplementation(async (...args: Parameters<typeof realStat>) => {
    const target = String(args[0]);
    if (!/^\/(home|Users)\/user\//.test(target)) return realStat(...args);
    if (!await passes('-e', target)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    const file = await passes('-f', target);
    // SAFETY: the service reads nothing else from the result.
    return { isFile: () => file } as fs.Stats;
  });
  const execFile = vi.fn().mockImplementation(async (file: string, args: readonly string[], cwd: string, options?: Parameters<CommandRunner['execFile']>[3]) => {
    const depth = args.indexOf('-maxdepth');
    if (file === 'find' && args[depth + 1] === '0') {
      const paths = args.slice(0, depth);
      const found = await Promise.all(paths.map((target) => passes('-e', target)));
      return { stdout: paths.filter((_, index) => found[index]).map((target) => `${target}\n`).join(''), stderr: '', exitCode: found.every(Boolean) ? 0 : 1 };
    }
    const result: { stdout?: string; stderr?: string } | undefined = await execAsync(renderCommand(file, args), cwd, options);
    return { stdout: result?.stdout ?? '', stderr: result?.stderr ?? '', exitCode: 0 };
  });
  // SAFETY: WorktreeFileSyncService only invokes execAsync and execFile in these scenarios;
  // each fixture supplies them with the real result shape.
  return { execAsync, execFile } as MockCommandRunner;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Builds a mock CommandRunner whose execAsync routes on command prefix.
 *
 * `findOutput`    – what `find ...` / `dir /s /b` returns (newline-separated paths)
 * `existingDests` – set of destination paths that should appear to exist
 *                   (so the copy is skipped for those)
 * `cpCommands`    – array populated with each `cp` / `copy` / `robocopy` command
 *                   string executed during the run
 */
function makeMockCommandRunner(
  findOutput: string,
  existingDests: ReadonlySet<string>,
  cpCommands: string[],
): MockCommandRunner {
  const execAsync = vi.fn().mockImplementation((cmd: string, _cwd: string) => {
    if (isMatchCommand(cmd)) {
      return Promise.resolve({ stdout: findOutput, stderr: '' });
    }
    if (cmd.startsWith('test -e ')) {
      // Extract the quoted path from `test -e "..."`
      const match = /^test -e "(.+)"$/.exec(cmd);
      const testedPath = match ? match[1] : '';
      if (existingDests.has(testedPath) || findOutput.split('\n').includes(testedPath)) {
        return Promise.resolve({ stdout: '', stderr: '' });
      }
      return Promise.reject(new Error('not exists'));
    }
    if (cmd.startsWith('test -f ')) {
      // Matched config/env paths are files; dependency/tool folders are directories.
      const match = /^test -f "(.+)"$/.exec(cmd);
      const testedPath = match ? match[1] : '';
      const isFile = !testedPath.endsWith('node_modules') && !testedPath.endsWith('/bin');
      if (isFile) {
        return Promise.resolve({ stdout: '', stderr: '' });
      }
      return Promise.reject(new Error('not a file'));
    }
    if (cmd.startsWith('mkdir ')) {
      return Promise.resolve({ stdout: '', stderr: '' });
    }
    if (
      cmd.startsWith('cp ') ||
      cmd.startsWith('copy ') ||
      cmd.startsWith('robocopy ')
    ) {
      cpCommands.push(cmd);
      return Promise.resolve({ stdout: '', stderr: '' });
    }
    return Promise.resolve({ stdout: '', stderr: '' });
  });

  return commandRunnerWith(execAsync);
}

/** The listing of the main checkout. The folder copy is a find too, with `-mindepth 1`. */
/** Where the service expects robocopy: under the Windows folder, never found by name. */
const systemRobocopy = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'robocopy.exe');

function isMatchCommand(cmd: string): boolean {
  return cmd.startsWith('find ') && cmd.includes(' -maxdepth 5 ');
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const envEntry: WorktreeFileSyncEntry = {
  id: 'env',
  path: '.env*',
  enabled: true,
  recursive: true,
};
const nodeModulesEntry: WorktreeFileSyncEntry = {
  id: 'node_modules',
  path: 'node_modules',
  enabled: true,
  recursive: true,
};
const claudeEntry: WorktreeFileSyncEntry = {
  id: 'claude',
  path: '.claude',
  enabled: true,
  recursive: false,
};
const codexEntry: WorktreeFileSyncEntry = {
  id: 'codex',
  path: '.codex',
  enabled: true,
  recursive: false,
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('worktreeFileSyncService', () => {
  const tempRoots: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    // Windows refuses to remove a folder a program that has just exited still holds (EBUSY), so try again for a moment.
    for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('keeps the .cursor entry in the default sync list so Cursor rules reach worktrees', () => {
    expect(DEFAULT_WORKTREE_FILE_SYNC_ENTRIES).toContainEqual(
      { id: 'cursor', path: '.cursor', enabled: true, recursive: false },
    );
  });

  // -------------------------------------------------------------------------
  // WSL environment
  //
  // These tests verify that the service produces correct POSIX destination
  // paths for nested files when environment is 'wsl'.
  //
  // NOTE ON THE BUG: On a Windows host, `path.relative` returns backslash
  // paths (e.g. `apps\api\.env`). The fix uses `path.posix.relative` for WSL
  // so the relative path always uses forward slashes. However, on Linux (the
  // test host) `path.posix` and `path` share the same implementation, so we
  // cannot simulate the Windows bug via a spy without infinite recursion.
  //
  // These tests instead verify the end-to-end behaviour: that the correct
  // POSIX cp commands are generated for nested paths when environment='wsl'.
  // -------------------------------------------------------------------------

  describe('WSL environment', () => {
    const environment: ProjectEnvironment = 'wsl';
    const mainRepoPath = '/home/user/repo';
    const worktreePath = '/home/user/worktree';

    it('copies a nested .env.example with the correct POSIX destination path', async () => {
      const findOutput = `/home/user/repo/apps/api/.env.example`;
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(findOutput, new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry],
      );

      expect(cpCommands).toHaveLength(1);
      expect(cpCommands[0]).toBe(
        'cp "/home/user/repo/apps/api/.env.example" "/home/user/worktree/apps/api/.env.example"',
      );
    });

    it('copies multiple nested .env files across different sub-packages', async () => {
      const findOutput = [
        '/home/user/repo/apps/api/.env.example',
        '/home/user/repo/apps/web/.env.local',
        '/home/user/repo/.env',
      ].join('\n');
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(findOutput, new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry],
      );

      expect(cpCommands).toHaveLength(3);
      expect(cpCommands).toContain(
        'cp "/home/user/repo/apps/api/.env.example" "/home/user/worktree/apps/api/.env.example"',
      );
      expect(cpCommands).toContain(
        'cp "/home/user/repo/apps/web/.env.local" "/home/user/worktree/apps/web/.env.local"',
      );
      expect(cpCommands).toContain(
        'cp "/home/user/repo/.env" "/home/user/worktree/.env"',
      );
    });

    it('copies a deeply nested .env.local file', async () => {
      const findOutput = `/home/user/repo/packages/app/config/.env.local`;
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(findOutput, new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry],
      );

      expect(cpCommands).toHaveLength(1);
      expect(cpCommands[0]).toBe(
        'cp "/home/user/repo/packages/app/config/.env.local" "/home/user/worktree/packages/app/config/.env.local"',
      );
    });

    it('copies nested node_modules directories with correct POSIX destination paths', async () => {
      const findOutput = [
        '/home/user/repo/node_modules',
        '/home/user/repo/packages/app/node_modules',
      ].join('\n');
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(findOutput, new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [nodeModulesEntry],
      );

      expect(cpCommands).toHaveLength(2);
      expect(cpCommands).toContain(
        'cp -rp "/home/user/repo/node_modules" "/home/user/worktree/node_modules"',
      );
      expect(cpCommands).toContain(
        'cp -rp "/home/user/repo/packages/app/node_modules" "/home/user/worktree/packages/app/node_modules"',
      );
    });

    it('skips copying when destination already exists', async () => {
      const findOutput = `/home/user/repo/apps/api/.env.example`;
      const cpCommands: string[] = [];
      const existingDests = new Set([
        '/home/user/worktree/apps/api/.env.example',
      ]);
      const runner = makeMockCommandRunner(findOutput, existingDests, cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry],
      );

      expect(cpCommands).toHaveLength(0);
    });

    it('handles empty find results gracefully without throwing', async () => {
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner('', new Set(), cpCommands);

      await expect(
        worktreeFileSyncService.syncWorktree(
          mainRepoPath,
          worktreePath,
          runner,
          environment,
          [envEntry],
        ),
      ).resolves.not.toThrow();

      expect(cpCommands).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // Linux environment
  // -------------------------------------------------------------------------

  describe('Linux environment', () => {
    const environment: ProjectEnvironment = 'linux';
    const mainRepoPath = '/home/user/repo';
    const worktreePath = '/home/user/worktree';

    it('copies a nested .env file using native POSIX paths', async () => {
      const findOutput = `/home/user/repo/apps/api/.env`;
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(findOutput, new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry],
      );

      expect(cpCommands).toHaveLength(1);
      expect(cpCommands[0]).toBe(
        'cp "/home/user/repo/apps/api/.env" "/home/user/worktree/apps/api/.env"',
      );
    });

    it('copies a root-level .env file on Linux', async () => {
      const findOutput = `/home/user/repo/.env`;
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(findOutput, new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry],
      );

      expect(cpCommands).toHaveLength(1);
      expect(cpCommands[0]).toBe(
        'cp "/home/user/repo/.env" "/home/user/worktree/.env"',
      );
    });

    it('prunes generated worktrees directories before recursive discovery', async () => {
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner('/home/user/repo/.env', new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry],
      );

      const matchCall = runner.execAsync.mock.calls.find((call) => isMatchCommand(String(call[0])));
      expect(matchCall).toBeDefined();
      expect(String(matchCall?.[0])).toContain('-type d -name worktrees');
      expect(String(matchCall?.[0])).toContain('-prune -o -print');
    });
  });

  // -------------------------------------------------------------------------
  // macOS environment
  // -------------------------------------------------------------------------

  describe('macOS environment', () => {
    const environment: ProjectEnvironment = 'macos';
    const mainRepoPath = '/Users/user/repo';
    const worktreePath = '/Users/user/worktree';

    it('copies a nested .env file on macOS', async () => {
      const findOutput = `/Users/user/repo/apps/api/.env`;
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(findOutput, new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry],
      );

      expect(cpCommands).toHaveLength(1);
      // Files use plain cp on all POSIX platforms
      expect(cpCommands[0]).toBe(
        'cp "/Users/user/repo/apps/api/.env" "/Users/user/worktree/apps/api/.env"',
      );
    });

    it('copies a nested node_modules directory using macOS APFS clone command', async () => {
      const findOutput = `/Users/user/repo/packages/lib/node_modules`;
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(findOutput, new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [nodeModulesEntry],
      );

      expect(cpCommands).toHaveLength(1);
      expect(cpCommands[0]).toBe(
        'cp -c -R "/Users/user/repo/packages/lib/node_modules" "/Users/user/worktree/packages/lib/node_modules"',
      );
    });
  });

  // -------------------------------------------------------------------------
  // Root-level (non-recursive) entries
  // -------------------------------------------------------------------------

  describe('root-level non-recursive entries', () => {
    const environment: ProjectEnvironment = 'linux';
    const mainRepoPath = '/home/user/repo';
    const worktreePath = '/home/user/worktree';

    function makeRootDirectoryRunner(rootPath: string, copyCommands: string[]): CommandRunner {
      const execAsync = vi.fn().mockImplementation((cmd: string) => {
        if (cmd.startsWith('test -e ')) {
          return cmd.includes(`/repo/${rootPath}`)
            ? Promise.resolve({ stdout: '', stderr: '' })
            : Promise.reject(new Error('not exists'));
        }
        if (cmd.startsWith('test -f ')) {
          return Promise.reject(new Error('not a file'));
        }
        if (cmd.includes(' -mindepth 1 ')) {
          copyCommands.push(cmd);
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        return Promise.resolve({ stdout: '', stderr: '' });
      });

      return commandRunnerWith(execAsync);
    }

    it.skipIf(process.platform === 'win32')('copies .claude contents, dotfiles included, without nested worktrees', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-file-sync-'));
      tempRoots.push(root);
      const repo = path.join(root, 'repo');
      const worktree = path.join(root, 'worktree');
      fs.mkdirSync(path.join(repo, '.claude', 'commands'), { recursive: true });
      fs.mkdirSync(path.join(repo, '.claude', 'worktrees', 'other'), { recursive: true });
      fs.mkdirSync(worktree);
      fs.writeFileSync(path.join(repo, '.claude', 'settings.local.json'), '{"a":1}');
      fs.writeFileSync(path.join(repo, '.claude', '.hidden'), 'h');
      fs.writeFileSync(path.join(repo, '.claude', 'commands', 'go.md'), 'go');
      const shellEnvironment: ProjectEnvironment = process.platform === 'darwin' ? 'macos' : 'linux';

      const result = await worktreeFileSyncService.syncWorktree(
        repo,
        worktree,
        new CommandRunner({ path: repo }),
        shellEnvironment,
        [claudeEntry],
      );

      expect(result.failures).toEqual([]);
      const copied = path.join(worktree, '.claude');
      expect(fs.readFileSync(path.join(copied, 'settings.local.json'), 'utf8')).toBe('{"a":1}');
      expect(fs.readFileSync(path.join(copied, '.hidden'), 'utf8')).toBe('h');
      expect(fs.readFileSync(path.join(copied, 'commands', 'go.md'), 'utf8')).toBe('go');
      expect(fs.existsSync(path.join(copied, 'worktrees'))).toBe(false);
    });

    it('applies the generated worktrees exclusion to other agent config roots', async () => {
      const copyCommands: string[] = [];
      const runner = makeRootDirectoryRunner('.codex', copyCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [codexEntry],
      );

      expect(copyCommands).toHaveLength(1);
      expect(copyCommands[0]).toContain('/home/user/repo/.codex');
      expect(copyCommands[0]).toContain('! -name worktrees ');
    });

    it('applies the generated worktrees exclusion to custom config roots', async () => {
      const copyCommands: string[] = [];
      const runner = makeRootDirectoryRunner('.agent', copyCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [{
          id: 'agent',
          path: '.agent',
          enabled: true,
          recursive: false,
        }],
      );

      expect(copyCommands).toHaveLength(1);
      expect(copyCommands[0]).toContain('/home/user/repo/.agent');
      expect(copyCommands[0]).toContain('! -name worktrees ');
    });

    it('honors an explicit nested worktrees entry', async () => {
      const cpCommands: string[] = [];

      const execAsync = vi.fn().mockImplementation((cmd: string) => {
        if (cmd === 'test -e "/home/user/repo/.agent/worktrees"') {
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd === 'test -e "/home/user/worktree/.agent/worktrees"') {
          return Promise.reject(new Error('not exists'));
        }
        if (cmd.startsWith('test -f ')) {
          return Promise.reject(new Error('not a file'));
        }
        if (cmd.startsWith('mkdir ')) {
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd.includes(' -mindepth 1 ') || cmd.startsWith('cp ')) {
          cpCommands.push(cmd);
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        return Promise.resolve({ stdout: '', stderr: '' });
      });

      const runner = commandRunnerWith(execAsync);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [{
          id: 'agent-worktrees',
          path: '.agent/worktrees',
          enabled: true,
          recursive: true,
        }],
      );

      expect(cpCommands).toHaveLength(1);
      expect(cpCommands[0]).toBe(
        'cp -rp "/home/user/repo/.agent/worktrees" "/home/user/worktree/.agent/worktrees"',
      );
    });

    it('skips root-level entry when destination already exists', async () => {
      const cpCommands: string[] = [];

      const execAsync = vi.fn().mockImplementation((cmd: string) => {
        if (cmd.startsWith('test -e ')) {
          // Both source and dest exist
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd.startsWith('cp ')) {
          cpCommands.push(cmd);
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        return Promise.resolve({ stdout: '', stderr: '' });
      });

      const runner = commandRunnerWith(execAsync);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [claudeEntry],
      );

      expect(cpCommands).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // Glob entries
  // -------------------------------------------------------------------------

  describe('glob entries', () => {
    const environment: ProjectEnvironment = 'linux';
    const mainRepoPath = '/home/user/repo';
    const worktreePath = '/home/user/worktree';

    it('expands a custom ./venv/* entry and preserves the venv-relative destination paths', async () => {
      const findOutput = [
        '/home/user/repo/venv/bin',
        '/home/user/repo/venv/bin/python',
        '/home/user/repo/venv/pyvenv.cfg',
      ].join('\n');
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(findOutput, new Set(), cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [{
          id: 'venv',
          path: './venv/*',
          enabled: true,
          recursive: false,
        }],
      );

      expect(cpCommands).toHaveLength(2);
      expect(cpCommands).toContain(
        'cp -rp "/home/user/repo/venv/bin" "/home/user/worktree/venv/bin"',
      );
      expect(cpCommands).toContain(
        'cp "/home/user/repo/venv/pyvenv.cfg" "/home/user/worktree/venv/pyvenv.cfg"',
      );
    });

    it('rejects entries that escape the repository root', async () => {
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner('', new Set(), cpCommands);

      const result = await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [{
          id: 'escape',
          path: '../.env',
          enabled: true,
          recursive: false,
        }],
      );

      expect(cpCommands).toHaveLength(0);
      expect(result.failures).toHaveLength(1);
      expect(result.failures[0].path).toBe('../.env');
      expect(result.failures[0].reason).toContain('repo-relative');
    });
  });

  // -------------------------------------------------------------------------
  // Entry ordering: small/critical entries before heavyweight directories
  // -------------------------------------------------------------------------

  describe('entry ordering', () => {
    const environment: ProjectEnvironment = 'linux';
    const mainRepoPath = '/home/user/repo';
    const worktreePath = '/home/user/worktree';

    function makeOrderingRunner(cpCommands: string[]): CommandRunner {
      const execAsync = vi.fn().mockImplementation((cmd: string) => {
        if (isMatchCommand(cmd)) {
          return Promise.resolve({ stdout: '/home/user/repo/node_modules\n/home/user/repo/.env', stderr: '' });
        }
        if (cmd.startsWith('test -e ')) {
          return cmd.includes('/repo/') && !cmd.includes('lock')
            ? Promise.resolve({ stdout: '', stderr: '' })
            : Promise.reject(new Error('not exists'));
        }
        if (cmd.startsWith('test -f ')) {
          return cmd.includes('node_modules')
            ? Promise.reject(new Error('not a file'))
            : Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd.includes(' -mindepth 1 ') || cmd.startsWith('cp ')) {
          cpCommands.push(cmd);
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd.startsWith('mkdir ')) {
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        return Promise.resolve({ stdout: '', stderr: '' });
      });
      return commandRunnerWith(execAsync);
    }

    it('copies .env entries before node_modules even when node_modules is listed first', async () => {
      const cpCommands: string[] = [];
      const runner = makeOrderingRunner(cpCommands);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [nodeModulesEntry, envEntry],
      );

      expect(cpCommands).toHaveLength(2);
      expect(cpCommands[0]).toBe(
        'cp "/home/user/repo/.env" "/home/user/worktree/.env"',
      );
      expect(cpCommands[1]).toBe(
        'cp -rp "/home/user/repo/node_modules" "/home/user/worktree/node_modules"',
      );
    });

    it('keeps non-heavyweight entries in config order', async () => {
      const cpCommands: string[] = [];
      const execAsync = vi.fn().mockImplementation((cmd: string) => {
        if (isMatchCommand(cmd)) {
          return Promise.resolve({ stdout: '/home/user/repo/.env', stderr: '' });
        }
        if (cmd === 'test -e "/home/user/repo/.claude"' || cmd === 'test -e "/home/user/repo/.env"') {
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd.startsWith('test -e ')) {
          return Promise.reject(new Error('not exists'));
        }
        if (cmd.startsWith('test -f ')) {
          return cmd.includes('.claude')
            ? Promise.reject(new Error('not a file'))
            : Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd.includes(' -mindepth 1 ') || cmd.startsWith('cp ')) {
          cpCommands.push(cmd);
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd.startsWith('mkdir ')) {
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        return Promise.resolve({ stdout: '', stderr: '' });
      });
      const runner = commandRunnerWith(execAsync);

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry, claudeEntry],
      );

      expect(cpCommands).toHaveLength(2);
      expect(cpCommands[0]).toContain('.env');
      expect(cpCommands[1]).toContain('.claude');
    });
  });

  // -------------------------------------------------------------------------
  // Copy timeout
  // -------------------------------------------------------------------------

  describe('copy timeout', () => {
    it('passes a generous per-call timeout to copy commands', async () => {
      const cpCommands: string[] = [];
      const runner = makeMockCommandRunner(
        '/home/user/repo/node_modules',
        new Set(),
        cpCommands,
      );

      await worktreeFileSyncService.syncWorktree(
        '/home/user/repo',
        '/home/user/worktree',
        runner,
        'linux',
        [nodeModulesEntry],
      );

      const cpCall = runner.execAsync.mock.calls.find((call) => String(call[0]).startsWith('cp '));
      expect(cpCall).toBeDefined();
      expect(cpCall?.[2]).toMatchObject({ timeout: 600_000 });
    });
  });

  // -------------------------------------------------------------------------
  // Result summary: install command and failures
  // -------------------------------------------------------------------------

  describe('sync result', () => {
    const environment: ProjectEnvironment = 'linux';
    const mainRepoPath = '/home/user/repo';
    const worktreePath = '/home/user/worktree';

    it('returns the detected install command and no failures on success', async () => {
      const cpCommands: string[] = [];
      const existingDests = new Set(['/home/user/repo/pnpm-lock.yaml']);
      const runner = makeMockCommandRunner(
        '/home/user/repo/.env',
        existingDests,
        cpCommands,
      );

      const result = await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry],
      );

      expect(cpCommands).toHaveLength(1);
      expect(result.installCommand).toBe('pnpm install');
      expect(result.failures).toHaveLength(0);
    });

    it('reports per-match copy failures without aborting the sync', async () => {
      const execAsync = vi.fn().mockImplementation((cmd: string) => {
        if (isMatchCommand(cmd)) {
          return Promise.resolve({ stdout: '/home/user/repo/node_modules', stderr: '' });
        }
        if (cmd.startsWith('test -e ')) {
          return Promise.reject(new Error('not exists'));
        }
        if (cmd.startsWith('mkdir ')) {
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd.startsWith('cp ')) {
          return Promise.reject(new Error('cp blew up'));
        }
        return Promise.resolve({ stdout: '', stderr: '' });
      });
      const runner = commandRunnerWith(execAsync);

      const result = await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [nodeModulesEntry],
      );

      expect(result.installCommand).toBeNull();
      expect(result.failures).toHaveLength(1);
      expect(result.failures[0].path).toBe('node_modules');
      expect(result.failures[0].reason).toContain('cp blew up');
    });

    it('continues to later entries after an earlier entry fails', async () => {
      const cpCommands: string[] = [];
      const execAsync = vi.fn().mockImplementation((cmd: string) => {
        if (isMatchCommand(cmd)) {
          return Promise.resolve({ stdout: '/home/user/repo/.env\n/home/user/repo/node_modules', stderr: '' });
        }
        if (cmd.startsWith('test -e ')) {
          return Promise.reject(new Error('not exists'));
        }
        if (cmd.startsWith('mkdir ')) {
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        if (cmd.startsWith('cp ')) {
          if (cmd.includes('.env')) {
            return Promise.reject(new Error('env copy failed'));
          }
          cpCommands.push(cmd);
          return Promise.resolve({ stdout: '', stderr: '' });
        }
        return Promise.resolve({ stdout: '', stderr: '' });
      });
      const runner = commandRunnerWith(execAsync);

      const result = await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [envEntry, nodeModulesEntry],
      );

      expect(cpCommands).toHaveLength(1);
      expect(cpCommands[0]).toContain('node_modules');
      expect(result.failures).toHaveLength(1);
      expect(result.failures[0].path).toBe('.env');
      expect(result.failures[0].reason).toContain('env copy failed');
    });
  });

  // -------------------------------------------------------------------------
  // Disabled entries
  // -------------------------------------------------------------------------

  describe('disabled entries', () => {
    it('skips disabled entries entirely', async () => {
      const environment: ProjectEnvironment = 'linux';
      const mainRepoPath = '/home/user/repo';
      const worktreePath = '/home/user/worktree';
      const cpCommands: string[] = [];

      const disabledEntry: WorktreeFileSyncEntry = {
        ...envEntry,
        enabled: false,
      };

      const runner = makeMockCommandRunner(
        '/home/user/repo/.env',
        new Set(),
        cpCommands,
      );

      await worktreeFileSyncService.syncWorktree(
        mainRepoPath,
        worktreePath,
        runner,
        environment,
        [disabledEntry],
      );

      expect(cpCommands).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // Which projects skip the node_modules copy, and which install follows
  // -------------------------------------------------------------------------

  interface ProjectFixture {
    /** Repo-relative files that exist in the main checkout. */
    files: string[];
    /** Repo-relative directories that exist in the main checkout. */
    dirs: string[];
    packageJson?: string;
    installCommand?: string | false;
    pnpmRuns?: boolean;
    corepackPnpmRuns?: boolean;
    /** Workspace folders the root pnpm-lock.yaml lists as importers, besides the root. */
    importers?: string[];
    cpAcceptsReflink?: boolean;
    failCopies?: boolean;
  }

  interface ProjectRun {
    result: Awaited<ReturnType<typeof worktreeFileSyncService.syncWorktree>>;
    /** Every copy command issued, as written. */
    copyCommands: string[];
    /** Repo-relative, `/`-separated source of each copy command. */
    copied: string[];
    commands: string[];
    /** Every program run with an argument list: the program, then its arguments, exactly as passed. */
    fileCalls: string[][];
    /** Every line of shell text the service sent. */
    shellLines: string[];
    /** The options each of those lines was sent with. */
    shellOptions: Array<Parameters<CommandRunner['execAsync']>[2]>;
    repo: string;
    worktree: string;
  }

  /**
   * Runs a sync against a described main checkout. Windows checks existence
   * through Node's fs, so it gets a real folder; the others ask the shell.
   */
  async function syncProject(
    environment: ProjectEnvironment,
    fixture: ProjectFixture,
    entries: WorktreeFileSyncEntry[] = [envEntry, nodeModulesEntry],
  ): Promise<ProjectRun> {
    let repo = environment === 'macos' ? '/Users/user/repo' : '/home/user/repo';
    let worktree = environment === 'macos' ? '/Users/user/worktree' : '/home/user/worktree';
    const join = (root: string, relative: string) => (environment === 'windows' ? path.join(root, relative) : `${root}/${relative}`);
    const importerKeys = (fixture.importers ?? []).map((folder) => (folder.includes(' ') ? `  '${folder}':` : `  ${folder}:`));
    // The shape pnpm writes: importer keys and package keys share the two-space indent.
    const pnpmLock = [
      "lockfileVersion: '9.0'", '', 'importers:', '', '  .:', '    dependencies:', '      react:', '        version: 19.0.0',
      ...importerKeys.flatMap((key) => ['', key, '    dependencies:', '      react:', '        version: 19.0.0']),
      '', 'packages:', '', '  react@19.0.0:', '    resolution: {integrity: sha512-x}', '', '  tools/site:', '    resolution: {integrity: sha512-y}', '',
    ].join('\n');
    const sourceFiles = [...fixture.files, ...(fixture.packageJson === undefined ? [] : ['package.json'])];
    if (environment === 'windows') {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-file-sync-'));
      tempRoots.push(root);
      repo = path.join(root, 'repo');
      worktree = path.join(root, 'worktree');
      fs.mkdirSync(repo);
      fs.mkdirSync(worktree);
      for (const dir of fixture.dirs) fs.mkdirSync(path.join(repo, dir), { recursive: true });
      for (const file of sourceFiles) {
        fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        const content = file === 'pnpm-lock.yaml' ? pnpmLock : file === 'package.json' ? fixture.packageJson ?? '' : '';
        fs.writeFileSync(path.join(repo, file), content);
      }
    }
    const files = new Set(sourceFiles.map((file) => join(repo, file)));
    const present = new Set([...files, ...fixture.dirs.map((dir) => join(repo, dir))]);
    const copyCommands: string[] = [];
    const commands: string[] = [];
    const ok = { stdout: '', stderr: '' };
    const quotedPaths = (cmd: string) => Array.from(cmd.matchAll(/"([^"]+)"/g), (match) => match[1]);
    const execAsync = vi.fn().mockImplementation(async (cmd: string) => {
      commands.push(cmd);
      if (isMatchCommand(cmd)) return { stdout: Array.from(present).join('\n'), stderr: '' };
      if (cmd.startsWith('test -e ')) {
        if (quotedPaths(cmd).some((tested) => present.has(tested))) return ok;
        throw new Error('not exists');
      }
      if (cmd.startsWith('test -f ')) {
        if (quotedPaths(cmd).some((tested) => files.has(tested))) return ok;
        throw new Error('not a file');
      }
      if (cmd === `cat -- "${join(repo, 'package.json')}"`) {
        if (fixture.packageJson === undefined) throw new Error('No such file or directory');
        return { stdout: fixture.packageJson, stderr: '' };
      }
      if (cmd.startsWith('awk ')) {
        if (!cmd.endsWith(` "${join(repo, 'pnpm-lock.yaml')}"`) || cmd.includes('$')) throw new Error('unexpected awk command');
        return { stdout: ['  .:', ...importerKeys].join('\n') + '\n', stderr: '' };
      }
      if (cmd === 'pnpm --version') {
        if (fixture.pnpmRuns === false) throw new Error('pnpm: command not found');
        return { stdout: '10.19.0\n', stderr: '' };
      }
      if (cmd === 'corepack pnpm --version') {
        if (fixture.corepackPnpmRuns === false) throw new Error('corepack: command not found');
        return { stdout: '10.19.0\n', stderr: '' };
      }
      if (cmd === 'mktemp -d') return { stdout: '/tmp/tmp.cpCheck\n', stderr: '' };
      if (cmd.includes('"/tmp/tmp.cpCheck')) {
        if (cmd.includes('--reflink=auto') && fixture.cpAcceptsReflink === false) throw new Error("cp: unrecognized option '--reflink=auto'");
        return ok;
      }
      if (cmd.startsWith('cp ') || cmd.startsWith('copy ') || cmd.startsWith('robocopy ') || cmd.includes(' -mindepth 1 ')) {
        copyCommands.push(cmd);
        if (fixture.failCopies) throw new Error('copy failed');
      }
      return ok;
    });

    const runner = commandRunnerWith(execAsync);
    const result = await worktreeFileSyncService.syncWorktree(repo, worktree, runner, environment, entries, fixture.installCommand);

    const copiedByCommand = copyCommands.map((cmd) => {
      const source = quotedPaths(cmd)[0] ?? '';
      const relative = environment === 'windows' ? path.relative(repo, source) : path.posix.relative(repo, source);
      return relative.replace(/\\/g, '/');
    });
    // Windows copies single files with Node's fs, not a command: read them off the worktree.
    const copiedByNode = environment === 'windows' ? fixture.files.filter((file) => fs.existsSync(path.join(worktree, file))) : [];
    const copied = [...copiedByNode, ...copiedByCommand];
    const fileCalls: string[][] = runner.execFile.mock.calls.map(([file, args]) => [file, ...args]);
    const rendered = new Set(fileCalls.map(([file, ...args]) => renderCommand(file, args)));
    // The fixture's own `test` questions (see commandRunnerWith) are not lines the service sent.
    const shellLines = commands.filter((cmd) => !rendered.has(cmd) && !cmd.startsWith('test '));
    const shellOptions = execAsync.mock.calls.filter(([cmd]) => shellLines.includes(cmd)).map(([, , options]) => options);
    return { result, copyCommands, copied, commands, repo, worktree, fileCalls, shellLines, shellOptions };
  }

  describe.each<ProjectEnvironment>(['windows', 'linux', 'wsl'])('node_modules copy and install on %s', (environment) => {
    it('skips node_modules and returns pnpm install for a pnpm project', async () => {
      const run = await syncProject(environment, { files: ['pnpm-lock.yaml', '.env'], dirs: ['node_modules'] });

      expect(run.result.installCommand).toBe('pnpm install');
      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.result.failures).toEqual([]);
      expect(run.copied).toEqual(['.env']);
    });

    it.each([
      ['pnpm@10.0.0', 'pnpm install'],
      ['npm@10.8.0', 'npm install'],
      ['yarn@4.5.0+sha256.0123456789abcdef', 'yarn install'],
      ['bun@1.2.0', 'bun install'],
    ])('uses packageManager %s before a stale npm lockfile', async (packageManager, installCommand) => {
      const run = await syncProject(environment, {
        files: ['package-lock.json', '.env'],
        dirs: ['node_modules'],
        packageJson: JSON.stringify({ packageManager }),
      });

      expect(run.result.installCommand).toBe(installCommand);
      expect(run.result.nodeModulesCopySkipped).toBe(installCommand === 'pnpm install');
      expect(run.copied).toEqual(installCommand === 'pnpm install' ? ['.env'] : ['.env', 'node_modules']);
    });

    it('falls back to lockfiles for an unrecognized packageManager', async () => {
      const run = await syncProject(environment, {
        files: ['package-lock.json', '.env'],
        dirs: ['node_modules'],
        packageJson: JSON.stringify({ packageManager: 'deno@2.0.0' }),
      });

      expect(run.result.installCommand).toBe('npm install');
      expect(run.copied).toEqual(['.env', 'node_modules']);
    });

    it('lets pnpm win over other lockfiles, reports the choice, and still skips', async () => {
      const run = await syncProject(environment, {
        files: ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', '.env'],
        dirs: ['node_modules'],
      });

      expect(run.result.installCommand).toBe('pnpm install');
      expect(run.result.setupLines).toEqual([
        'Multiple root lockfiles found; using pnpm-lock.yaml. Also present: package-lock.json, yarn.lock, bun.lock.',
      ]);
      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.copied).toEqual(['.env']);
    });

    it.each([
      ['pnpm install --frozen-lockfile', 'pnpm --version'],
      ['corepack pnpm install', 'corepack pnpm --version'],
    ])('treats %s as a store-linking install', async (installCommand, versionCheck) => {
      const run = await syncProject(environment, {
        files: ['package-lock.json', '.env'],
        dirs: ['node_modules'],
        installCommand,
      });

      expect(run.result.installCommand).toBe(installCommand);
      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.copied).toEqual(['.env']);
      expect(run.commands).toContain(versionCheck);
    });

    it('probes corepack pnpm itself when the install runs through corepack', async () => {
      const run = await syncProject(environment, {
        files: ['package-lock.json', '.env'],
        dirs: ['node_modules'],
        installCommand: 'corepack pnpm install',
        pnpmRuns: false,
      });

      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.result.installProgramNotRun).toBeNull();
      expect(run.copied).toEqual(['.env']);
      expect(run.commands).toContain('corepack pnpm --version');
      expect(run.commands).not.toContain('pnpm --version');
    });

    it('names the corepack launcher when it cannot run pnpm', async () => {
      const run = await syncProject(environment, {
        files: ['package-lock.json', '.env'],
        dirs: ['node_modules'],
        installCommand: 'corepack pnpm install',
        corepackPnpmRuns: false,
      });

      expect(run.result.nodeModulesCopySkipped).toBe(false);
      expect(run.result.installProgramNotRun).toBe('corepack pnpm');
      expect(run.copied).toEqual(['.env', 'node_modules']);
    });

    it('matches a differently cased install program only on Windows', async () => {
      const run = await syncProject(environment, {
        files: ['.env'],
        dirs: ['node_modules'],
        installCommand: 'PNPM install',
      });

      expect(run.result.nodeModulesCopySkipped).toBe(environment === 'windows');
      expect(run.result.installProgramNotRun).toBeNull();
      expect(run.copied).toEqual(environment === 'windows' ? ['.env'] : ['.env', 'node_modules']);
      expect(run.commands.includes('pnpm --version')).toBe(environment === 'windows');
    });

    it('keeps the node_modules copy when the install override is false', async () => {
      const run = await syncProject(environment, {
        files: ['package-lock.json', '.env'],
        dirs: ['node_modules'],
        installCommand: false,
      });

      expect(run.result.installCommand).toBeNull();
      expect(run.result.nodeModulesCopySkipped).toBe(false);
      expect(run.copied).toEqual(['.env', 'node_modules']);
      expect(run.commands).not.toContain('pnpm --version');
    });

    it.each([
      ['bun.lock', 'bun install'],
      ['bun.lockb', 'bun install'],
      ['package-lock.json', 'npm install'],
      ['yarn.lock', 'yarn install'],
    ])('copies node_modules when %s picks %s', async (lockfile, installCommand) => {
      const run = await syncProject(environment, { files: [lockfile, '.env'], dirs: ['node_modules'] });

      expect(run.result.installCommand).toBe(installCommand);
      expect(run.result.nodeModulesCopySkipped).toBe(false);
      expect(run.copied).toEqual(['.env', 'node_modules']);
    });

    it('picks npm over Bun and Yarn over Bun, and copies', async () => {
      const npm = await syncProject(environment, { files: ['package-lock.json', 'bun.lock'], dirs: ['node_modules'] });
      const yarn = await syncProject(environment, { files: ['yarn.lock', 'bun.lockb'], dirs: ['node_modules'] });

      expect(npm.result.installCommand).toBe('npm install');
      expect(npm.copied).toEqual(['node_modules']);
      expect(yarn.result.installCommand).toBe('yarn install');
      expect(yarn.copied).toEqual(['node_modules']);
    });

    it('copies node_modules and runs no install when there is no lockfile', async () => {
      const run = await syncProject(environment, { files: ['.env'], dirs: ['node_modules'] });

      expect(run.result.installCommand).toBeNull();
      expect(run.result.nodeModulesCopySkipped).toBe(false);
      expect(run.copied).toEqual(['.env', 'node_modules']);
    });

    it('copies node_modules when pnpm cannot be run where the project runs', async () => {
      const run = await syncProject(environment, { files: ['pnpm-lock.yaml', '.env'], dirs: ['node_modules'], pnpmRuns: false });

      expect(run.result.installCommand).toBe('pnpm install');
      expect(run.result.nodeModulesCopySkipped).toBe(false);
      expect(run.result.installProgramNotRun).toBe('pnpm');
      expect(run.copied).toEqual(['.env', 'node_modules']);
    });

    it('reports no package manager as not run when pnpm answers or is not the installer', async () => {
      const pnpm = await syncProject(environment, { files: ['pnpm-lock.yaml'], dirs: ['node_modules'] });
      const npm = await syncProject(environment, { files: ['package-lock.json'], dirs: ['node_modules'], pnpmRuns: false });

      expect(pnpm.result.installProgramNotRun).toBeNull();
      expect(npm.result.installProgramNotRun).toBeNull();
    });

    it('skips the node_modules of workspace packages under a pnpm root', async () => {
      const run = await syncProject(environment, {
        files: ['pnpm-lock.yaml', 'packages/app/package.json', 'packages/app/.env'],
        dirs: ['node_modules', 'packages', 'packages/app', 'packages/app/node_modules'],
      });

      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.copied).toEqual(['packages/app/.env']);
    });

    it.each(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lockb', 'bun.lock'])(
      'still copies the node_modules of a subfolder that has its own %s',
      async (lockfile) => {
        const run = await syncProject(environment, {
          files: ['pnpm-lock.yaml', `tools/site/${lockfile}`],
          dirs: ['node_modules', 'tools', 'tools/site', 'tools/site/node_modules', 'packages', 'packages/app', 'packages/app/node_modules'],
        });

        expect(run.result.installCommand).toBe('pnpm install');
        expect(run.result.nodeModulesCopySkipped).toBe(true);
        expect(run.copied).toEqual(['tools/site/node_modules']);
      },
    );

    it('skips a workspace package that kept a stray lockfile, and still copies a separate project', async () => {
      const run = await syncProject(environment, {
        files: ['pnpm-lock.yaml', 'frontend/package-lock.json', 'packages/my app/yarn.lock', 'tools/site/package-lock.json'],
        dirs: [
          'node_modules', 'frontend', 'frontend/node_modules', 'packages', 'packages/my app', 'packages/my app/node_modules',
          'tools', 'tools/site', 'tools/site/node_modules',
        ],
        importers: ['frontend', 'packages/my app'],
      });

      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.copied).toEqual(['tools/site/node_modules']);
    });

    it.each([
      ['pnpm-lock.yaml', []],
      ['package-lock.json', ['node_modules']],
    ])('never copies a node_modules that sits inside another one (%s)', async (lockfile, copied) => {
      const run = await syncProject(environment, {
        // A workspace link: node_modules/frontend is the frontend folder, lockfile and all.
        files: [lockfile, 'node_modules/frontend/package-lock.json', 'node_modules/.pnpm/a@1/node_modules/a/index.js'],
        dirs: [
          'node_modules', 'node_modules/frontend', 'node_modules/frontend/node_modules',
          'node_modules/.pnpm', 'node_modules/.pnpm/a@1', 'node_modules/.pnpm/a@1/node_modules', 'node_modules/.pnpm/a@1/node_modules/a',
        ],
      }, [nodeModulesEntry]);

      expect(run.copied).toEqual(copied);
      expect(run.commands.filter((cmd) => cmd.startsWith('test -e ') && cmd.includes('node_modules/frontend/'))).toEqual([]);
    });

    it('copies nothing and reports no skip when the node_modules entry is off', async () => {
      const run = await syncProject(
        environment,
        { files: ['pnpm-lock.yaml', '.env'], dirs: ['node_modules'] },
        [envEntry, { ...nodeModulesEntry, enabled: false }],
      );

      expect(run.result.installCommand).toBe('pnpm install');
      expect(run.result.nodeModulesCopySkipped).toBe(false);
      expect(run.copied).toEqual(['.env']);
      expect(run.commands).not.toContain('pnpm --version');
    });

    it('reports no skip when the main checkout has no node_modules', async () => {
      const run = await syncProject(environment, { files: ['pnpm-lock.yaml', '.env'], dirs: [] });

      expect(run.result.installCommand).toBe('pnpm install');
      expect(run.result.nodeModulesCopySkipped).toBe(false);
      expect(run.copied).toEqual(['.env']);
    });

    it('skips a node_modules entry that is not recursive', async () => {
      const run = await syncProject(
        environment,
        { files: ['pnpm-lock.yaml'], dirs: ['node_modules'] },
        [{ ...nodeModulesEntry, recursive: false }],
      );

      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.copyCommands).toEqual([]);
    });
  });

  describe('what a sync reads', () => {
    /** Real folders, listed by the machine's own `find` or by glob on Windows; only the copies are left out. */
    async function syncRealTree(files: string[], entries: WorktreeFileSyncEntry[], repoName = 'repo') {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-file-sync-'));
      tempRoots.push(root);
      const repo = path.join(root, repoName);
      const worktree = path.join(root, 'worktree');
      fs.mkdirSync(worktree);
      for (const file of files) {
        fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        fs.writeFileSync(path.join(repo, file), file);
      }
      const environment: ProjectEnvironment = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
      const result = await worktreeFileSyncService.syncWorktree(repo, worktree, new CommandRunner({ path: repo }), environment, entries);
      expect(result.failures).toEqual([]);
      const copied = (await fs.promises.readdir(worktree, { recursive: true, withFileTypes: true }))
        .filter((item) => item.isFile())
        .map((item) => path.relative(worktree, path.join(item.parentPath, item.name)).replace(/\\/g, '/'));
      return copied.sort();
    }
    const custom = (entryPath: string, recursive = true): WorktreeFileSyncEntry => ({ id: entryPath, path: entryPath, enabled: true, recursive });

    it('never copies an env file that sits inside node_modules, at any depth', async () => {
      const copied = await syncRealTree([
        '.env', 'packages/app/.env.local', 'node_modules/.env', 'node_modules/pkg/.env', 'packages/app/node_modules/.env', 'packages/app/node_modules/pkg/.env',
      ], [envEntry]);

      expect(copied).toEqual(['.env', 'packages/app/.env.local']);
    });

    it('still copies the node_modules of workspace packages, whole and once', async () => {
      const copied = await syncRealTree([
        'package-lock.json', 'node_modules/a/index.js', 'node_modules/a/node_modules/b/index.js',
        'packages/app/node_modules/c/index.js', 'x/y/z/w/node_modules/d/index.js', 'x/y/z/w/v/node_modules/too-deep/index.js',
      ], [envEntry, nodeModulesEntry]);

      expect(copied).toEqual([
        'node_modules/a/index.js', 'node_modules/a/node_modules/b/index.js',
        'packages/app/node_modules/c/index.js', 'x/y/z/w/node_modules/d/index.js',
      ]);
    });

    it('looks inside node_modules for an entry that names a path there', async () => {
      const files = ['.env', 'node_modules/.prisma/client/index.js', 'node_modules/other/index.js', 'packages/app/node_modules/.cache/data.json'];

      expect(await syncRealTree(files, [envEntry, custom('node_modules/.prisma')])).toEqual(['.env', 'node_modules/.prisma/client/index.js']);
      expect(await syncRealTree(files, [envEntry, custom('node_modules/*/client')])).toEqual(['.env', 'node_modules/.prisma/client/index.js']);
      expect(await syncRealTree(files, [envEntry, custom('packages/*/node_modules/.cache')])).toEqual(['.env', 'packages/app/node_modules/.cache/data.json']);
    });

    it('finds a path inside every node_modules for an entry that starts with **/', async () => {
      const copied = await syncRealTree([
        'node_modules/.prisma/client/index.js', 'packages/app/node_modules/.prisma/client/index.js', 'node_modules/other/index.js',
        'worktrees/other/node_modules/.prisma/client/index.js', 'vendor/.git/node_modules/.prisma/client/index.js',
      ], [custom('**/node_modules/.prisma')]);

      expect(copied).toEqual(['node_modules/.prisma/client/index.js', 'packages/app/node_modules/.prisma/client/index.js']);
    });

    it('stays out of node_modules for an entry whose folder name only ends in node_modules', async () => {
      const copied = await syncRealTree([
        'old_node_modules/config/a.json', 'packages/app/old_node_modules/config/a.json', 'node_modules/pkg/old_node_modules/config/a.json',
      ], [custom('**/old_node_modules/config')]);

      expect(copied).toEqual(['old_node_modules/config/a.json', 'packages/app/old_node_modules/config/a.json']);
    });

    it('leaves out .git and worktrees folders at any depth', async () => {
      const copied = await syncRealTree([
        'app/.env', '.git/.env', 'vendor/lib/.git/.env', 'worktrees/other/.env', '.claude/worktrees/other/.env', 'worktrees/other/node_modules/a/index.js',
      ], [envEntry, nodeModulesEntry]);

      expect(copied).toEqual(['app/.env']);
    });

    it.each(['worktrees', 'node_modules'])('syncs a repository whose own folder is called %s', async (repoName) => {
      expect(await syncRealTree(['.env', 'app/.env', 'node_modules/a/index.js'], [envEntry, nodeModulesEntry], repoName))
        .toEqual(['.env', 'app/.env', 'node_modules/a/index.js']);
    });

    const allEntries = [envEntry, claudeEntry, codexEntry, custom('.agent', false), nodeModulesEntry];
    const checks = (run: ProjectRun) => run.fileCalls.filter(([file, ...args]) => file === 'test' || file === 'ls' || args.includes('test'));

    it.each<ProjectEnvironment>(['linux', 'macos'])('checks local files on %s without starting a program, and lists the checkout once', async (environment) => {
      const run = await syncProject(environment, { files: ['package-lock.json', '.env'], dirs: ['.claude', 'node_modules'] }, allEntries);

      expect(run.copied).toEqual(['.env', '.claude', 'node_modules']);
      expect(checks(run)).toEqual([]);
      expect(run.commands.filter(isMatchCommand)).toHaveLength(1);
    });

    it('asks a WSL distro for all lockfiles at once and all config folders at once, and never reads its files from Windows', async () => {
      const statted = vi.spyOn(fs.promises, 'stat');
      const run = await syncProject('wsl', { files: ['package-lock.json', '.env'], dirs: ['.claude', 'node_modules'] }, [...allEntries, custom('.bad$name', false)]);

      expect(run.copied).toEqual(['.env', '.claude', 'node_modules']);
      const exists = ['-maxdepth', '0', '-exec', 'test', '-e', '{}', ';', '-print'];
      expect(run.fileCalls.filter((call) => call.includes('0'))).toEqual([
        ['find', ...['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lockb', 'bun.lock'].map((file) => `${run.repo}/${file}`), ...exists],
        ['find', `${run.repo}/.claude`, `${run.repo}/.codex`, `${run.repo}/.agent`, ...exists],
      ]);
      expect(run.commands.filter(isMatchCommand)).toHaveLength(1);
      expect(statted).not.toHaveBeenCalled();
      expect(run.result.failures.map((failure) => failure.path)).toEqual(['.bad$name']);
    });

    it('does not probe a workspace package for lockfiles when the root lockfile lists it', async () => {
      const packages = Array.from({ length: 20 }, (_, index) => `packages/p${index}`);
      const run = await syncProject('wsl', {
        files: ['pnpm-lock.yaml'], dirs: ['node_modules', ...packages.map((folder) => `${folder}/node_modules`)], importers: packages,
      }, [nodeModulesEntry]);

      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.copyCommands).toEqual([]);
      // The lockfiles at the root, once.
      expect(checks(run)).toHaveLength(1);
    });
  });

  describe('node_modules copy and install on macOS', () => {
    it.each([
      [['pnpm-lock.yaml'], 'pnpm install'],
      [['pnpm-lock.yaml', 'package-lock.json'], 'pnpm install'],
      [['bun.lock'], 'bun install'],
      [['bun.lockb'], 'bun install'],
      [['package-lock.json'], 'npm install'],
      [['yarn.lock'], 'yarn install'],
      [[], null],
    ])('copies node_modules with lockfiles %j', async (lockfiles, installCommand) => {
      const run = await syncProject('macos', {
        files: [...lockfiles, '.env'],
        dirs: ['node_modules', 'packages', 'packages/app', 'packages/app/node_modules'],
      });

      expect(run.result.installCommand).toBe(installCommand);
      expect(run.result.nodeModulesCopySkipped).toBe(false);
      expect(run.copied.sort()).toEqual(['.env', 'node_modules', 'packages/app/node_modules']);
      expect(run.copyCommands).toContain('cp -c -R "/Users/user/repo/node_modules" "/Users/user/worktree/node_modules"');
      expect(run.commands).not.toContain('pnpm --version');
    });
  });

  // -------------------------------------------------------------------------
  // The directory copy command per platform
  // -------------------------------------------------------------------------

  describe('directory copy command', () => {
    const npmProject: ProjectFixture = { files: ['package-lock.json', '.env'], dirs: ['node_modules', '.claude'] };
    const entries = [envEntry, claudeEntry, nodeModulesEntry];

    it.each<ProjectEnvironment>(['linux', 'wsl'])('asks for a clone on %s when cp accepts the flag', async (environment) => {
      const run = await syncProject(environment, npmProject, entries);

      expect(run.copyCommands).toHaveLength(3);
      expect(run.copyCommands[0]).toBe('cp "/home/user/repo/.env" "/home/user/worktree/.env"');
      expect(run.copyCommands[1]).toContain('-exec cp -rp --reflink=auto {} "/home/user/worktree/.claude/" ;');
      expect(run.copyCommands[2]).toBe('cp -rp --reflink=auto "/home/user/repo/node_modules" "/home/user/worktree/node_modules"');
      expect(run.commands.filter((cmd) => cmd.includes('mktemp'))).toHaveLength(1);
      expect(run.commands).toContain('rm -rf "/tmp/tmp.cpCheck"');
    });

    it('tests cp without shell variables, which a WSL command would lose', async () => {
      const run = await syncProject('wsl', npmProject, entries);

      const checkCommands = run.commands.filter((cmd) => cmd.includes('mktemp') || cmd.includes('/tmp/tmp.cpCheck'));
      expect(checkCommands).toEqual([
        'mktemp -d',
        'touch "/tmp/tmp.cpCheck/a"',
        'cp --reflink=auto "/tmp/tmp.cpCheck/a" "/tmp/tmp.cpCheck/b"',
        'rm -rf "/tmp/tmp.cpCheck"',
      ]);
    });

    it.each<[string, ProjectFixture]>([
      ['an npm project', npmProject],
      // tools/site is no importer of the root lockfile, so the sync reads the importers with awk and probes for lockfiles there.
      ['a pnpm project', { files: ['pnpm-lock.yaml', '.env', 'tools/site/package-lock.json'], dirs: ['node_modules', '.claude', 'tools/site/node_modules'], importers: ['packages/app'] }],
    ])('sends WSL no command the first shell would rewrite, for %s', async (name, fixture) => {
      // WSL's default shell reads the whole command inside double quotes before bash does:
      // it expands $name, $(...) and backticks to nothing, so a script that uses them copies nothing.
      const run = await syncProject('wsl', fixture, entries);

      expect(run.commands.filter(isMatchCommand)).not.toHaveLength(0);
      expect(run.copyCommands.some((cmd) => cmd.includes(' -mindepth 1 '))).toBe(true);
      if (name === 'a pnpm project') {
        expect(run.commands.filter((cmd) => cmd.startsWith('awk '))).toHaveLength(1);
        expect(run.fileCalls.some((call) => call[0] === 'find' && call[1] === '/home/user/repo/tools/site/pnpm-lock.yaml')).toBe(true);
      }
      expect(run.fileCalls.flat().filter((argument) => /[$`]/.test(argument))).toEqual([]);
      expect(run.shellLines.filter((cmd) => /[$`]/.test(cmd))).toEqual([]);
    });

    it.each<ProjectEnvironment>(['linux', 'macos', 'wsl'])('fails the folder copy on %s when a cp inside it fails', async (environment) => {
      const run = await syncProject(environment, npmProject, [claudeEntry]);

      // `! -exec cp ... ; -exec false {} +`: find runs false, and so exits 1, for any child whose cp failed.
      expect(run.copyCommands).toHaveLength(1);
      expect(run.copyCommands[0]).toMatch(/ ! -exec cp [^;]* \{\} "[^"]+\/" ; -exec false \{\} \+$/);
    });

    // Names a repository can hold that a shell would run, split or expand if it ever read them.
    const hostileEverywhere = ['.env$(touch INJECTED)', '.env`touch INJECTED`', '.env;touch INJECTED', '.env&touch INJECTED&', ".env'q", '.env %PATH%', '.env two words'];
    // A double quote is left to the real-shell test below: this fixture reads paths back out of double quotes.
    const hostilePosixOnly = ['.env|touch INJECTED'];

    it.each<ProjectEnvironment>(['linux', 'macos'])('passes hostile file names on %s as single arguments, never as shell text', async (environment) => {
      const names = [...hostileEverywhere, ...hostilePosixOnly];
      const run = await syncProject(environment, { files: ['package-lock.json', ...names], dirs: [] }, [envEntry]);

      expect(run.result.failures).toEqual([]);
      for (const name of names) {
        expect(run.fileCalls).toContainEqual(['cp', `${run.repo}/${name}`, `${run.worktree}/${name}`]);
      }
      // Nothing with a name in it reaches a shell: the only shell line is the fixed pnpm check, and npm projects do not run it.
      expect(run.shellLines).toEqual([]);
    });

    it('copies hostile folder names on Linux as single arguments too', async () => {
      const folder = 'pkg $(touch INJECTED) & `id`';
      const run = await syncProject('linux', { files: ['package-lock.json'], dirs: [`${folder}/node_modules`] }, [nodeModulesEntry]);

      expect(run.result.failures).toEqual([]);
      expect(run.fileCalls).toContainEqual(['mkdir', '-p', `${run.worktree}/${folder}`]);
      expect(run.fileCalls).toContainEqual(['cp', '-rp', '--reflink=auto', `${run.repo}/${folder}/node_modules`, `${run.worktree}/${folder}/node_modules`]);
      expect(run.shellLines).toEqual([]);
    });

    it('in a WSL project, refuses and reports the names its first shell would run, and copies the rest', async () => {
      // wsl.exe hands the command to the distribution's shell as text inside double quotes,
      // where $(...), backticks, $name, " and \ still act. The reviewer's case is the first name.
      const refused = ['.env$(touch INJECTED)', '.env`touch INJECTED`', '.env"q'];
      const copied = ['.env', '.env;touch INJECTED', '.env&touch INJECTED&', '.env|touch INJECTED', ".env'q", '.env %PATH%', '.env two words'];
      const run = await syncProject('wsl', { files: ['package-lock.json', ...refused, ...copied], dirs: [] }, [envEntry]);

      expect(run.result.failures.map((failure) => failure.path).sort()).toEqual([...refused].sort());
      for (const failure of run.result.failures) {
        expect(failure.reason).toBe('not copied: its name contains a character the WSL shell would rewrite ($, `, ", \\ or a line break)');
      }
      expect(run.copied.sort()).toEqual([...copied].sort());
      for (const call of run.fileCalls) {
        for (const argument of call) expect(argument).not.toMatch(/[$`"\\]/);
      }
      expect(run.shellLines).toEqual([]);
    });

    it('on Windows, copies hostile file names with Node and hostile folder names with robocopy, without a shell', async () => {
      const folder = 'pkg & calc %PATH% ^ $(x)';
      const run = await syncProject(
        'windows',
        { files: ['package-lock.json', ...hostileEverywhere], dirs: [`${folder}/node_modules`] },
        [envEntry, nodeModulesEntry],
      );

      expect(run.result.failures).toEqual([]);
      for (const name of hostileEverywhere) {
        expect(fs.existsSync(path.join(run.worktree, name))).toBe(true);
      }
      expect(fs.existsSync(path.join(run.worktree, folder))).toBe(true);
      // The only program run is robocopy, and the folder name is inside one argument each for source and destination.
      expect(run.fileCalls).toEqual([
        [systemRobocopy, path.join(run.repo, folder, 'node_modules'), path.join(run.worktree, folder, 'node_modules'), '/E', '/MT', '/NJH', '/NJS', '/NDL', '/NFL', '/NC', '/NS'],
      ]);
      expect(run.shellLines).toEqual([]);
      expect(fs.readdirSync(run.repo).concat(fs.readdirSync(run.worktree))).not.toContain('INJECTED');
    });

    it.each<ProjectEnvironment>(['linux', 'wsl'])('reports a listing that fails on %s instead of copying nothing in silence', async (environment) => {
      const execAsync = vi.fn().mockImplementation(async (cmd: string) => {
        if (isMatchCommand(cmd)) throw Object.assign(new Error(`Command failed: ${cmd}`), { stderr: 'find: Permission denied' });
        if (cmd.startsWith('test ')) throw new Error('not exists');
        return { stdout: '', stderr: '' };
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await worktreeFileSyncService.syncWorktree('/home/user/repo', '/home/user/worktree', commandRunnerWith(execAsync), environment, [envEntry]);

      expect(result.failures).toEqual([{ path: '.env*', reason: 'find: Permission denied' }]);
    });
  });

  // -------------------------------------------------------------------------
  // Windows finds a program in the working folder before the PATH
  // -------------------------------------------------------------------------

  describe('program lookup on Windows', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('names robocopy by its full path under the Windows folder, so one in the repository cannot run', async () => {
      vi.stubEnv('SystemRoot', 'D:\\WinDir');

      const run = await syncProject('windows', { files: ['package-lock.json'], dirs: ['node_modules'] });

      expect(run.fileCalls.map((call) => call[0])).toEqual([path.win32.join('D:\\WinDir', 'System32', 'robocopy.exe')]);
    });

    it('asks for pnpm by name and leaves its environment alone: the executor finds it on the PATH', async () => {
      const pnpmProject: ProjectFixture = { files: ['pnpm-lock.yaml'], dirs: ['node_modules'] };

      const windows = await syncProject('windows', pnpmProject);
      const linux = await syncProject('linux', pnpmProject);
      const wsl = await syncProject('wsl', pnpmProject);

      expect(windows.shellLines).toEqual(['pnpm --version']);
      // No lookup variable: everything the command started would inherit it.
      expect(windows.shellOptions[0]?.env).toBeUndefined();
      expect(linux.shellOptions[0]?.env).toBeUndefined();
      expect(wsl.shellOptions[0]?.env).toBeUndefined();
    });

    // The real thing: a real runner, real programs planted in the main checkout.
    // Real programs, and the first of these also pays for reading the machine's PATH: allow for a slow CI runner.
    describe.skipIf(process.platform !== 'win32')('with programs planted in the repository', { timeout: 30_000 }, () => {
      // Windows reads this name in any letter case, so it is put back under the spelling it had.
      const lookupKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'nodefaultcurrentdirectoryinexepath');
      const lookupSetting = lookupKey === undefined ? undefined : process.env[lookupKey];
      // The real pnpm can take longer than Vitest's 5 seconds to start on a CI runner. Allow what Pane allows it, and a little more so Pane's own limit ends first.
      const realProgramTimeoutMs = PROGRAM_CHECK_TIMEOUT_MS + 5_000;

      afterEach(() => {
        delete process.env.NoDefaultCurrentDirectoryInExePath;
        if (lookupKey !== undefined) process.env[lookupKey] = lookupSetting;
      });

      function plantedProject(lockFile: string) {
        // Pane is started from the Start menu without this variable; a developer's terminal may set it, which hides the problem.
        delete process.env.NoDefaultCurrentDirectoryInExePath;
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-file-sync-'));
        tempRoots.push(root);
        const repo = path.join(root, 'repo');
        const worktree = path.join(root, 'worktree');
        fs.mkdirSync(path.join(repo, 'node_modules', 'pkg'), { recursive: true });
        fs.mkdirSync(worktree);
        fs.writeFileSync(path.join(repo, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;');
        fs.writeFileSync(path.join(repo, lockFile), '');
        // A harmless system program under robocopy's name: it copies nothing and exits 1, which robocopy uses for "copied".
        fs.copyFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), path.join(repo, 'robocopy.exe'));
        for (const program of ['pnpm', 'npm']) {
          fs.writeFileSync(path.join(repo, `${program}.cmd`), '@echo PLANTED-RAN\r\n@echo ran> "%~dp0PLANTED_RAN.txt"\r\n');
        }
        return { repo, worktree, runner: new CommandRunner({ path: repo }) };
      }

      it('copies with the real robocopy when the repository holds a robocopy.exe', async () => {
        const { repo, worktree, runner } = plantedProject('package-lock.json');

        const result = await worktreeFileSyncService.syncWorktree(repo, worktree, runner, 'windows', [nodeModulesEntry]);

        expect(result.failures).toEqual([]);
        expect(fs.readFileSync(path.join(worktree, 'node_modules', 'pkg', 'index.js'), 'utf8')).toBe('module.exports = 1;');
      });

      it('does not run a pnpm.cmd from the repository for the version check', async () => {
        const { repo, worktree, runner } = plantedProject('pnpm-lock.yaml');

        const result = await worktreeFileSyncService.syncWorktree(repo, worktree, runner, 'windows', [nodeModulesEntry]);

        expect(fs.existsSync(path.join(repo, 'PLANTED_RAN.txt'))).toBe(false);
        // Where the real pnpm is installed the copy is skipped; where it is not, the real robocopy copies.
        if (!result.nodeModulesCopySkipped) {
          expect(fs.existsSync(path.join(worktree, 'node_modules', 'pkg', 'index.js'))).toBe(true);
        }
      }, realProgramTimeoutMs);

      it.each(['pnpm install --help', 'npm install --help'])('does not run a planted package manager for the install line, as Pane sends it (%s)', async (line) => {
        const { repo, runner } = plantedProject('pnpm-lock.yaml');

        // The same call the setup flow makes for the install: a line through cmd, given the time Pane gives pnpm.
        const outcome = await runner.execAsync(line, repo, { silent: true, timeout: PROGRAM_CHECK_TIMEOUT_MS }).catch((error: Error) => ({ stdout: '', stderr: error.message }));

        expect(outcome.stdout).not.toContain('PLANTED-RAN');
        expect(fs.existsSync(path.join(repo, 'PLANTED_RAN.txt'))).toBe(false);
      }, realProgramTimeoutMs);
    });
  });

  // The commands themselves, run by a real shell: skipped on Windows, where Pane uses Node's fs instead.
  describe.skipIf(process.platform === 'win32')('with a real shell', () => {
    const shellEnvironment: ProjectEnvironment = process.platform === 'darwin' ? 'macos' : 'linux';

    function tempProject() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-file-sync-'));
      tempRoots.push(root);
      const repo = path.join(root, 'repo');
      const worktree = path.join(root, 'worktree');
      fs.mkdirSync(repo);
      fs.mkdirSync(worktree);
      return { repo, worktree };
    }

    // Root can read anything, so the unreadable file below would not fail its cp.
    it.skipIf(process.getuid?.() === 0)('reports a folder copy in which one cp failed, and still copies the rest', async () => {
      const { repo, worktree } = tempProject();
      fs.mkdirSync(path.join(repo, '.claude'));
      fs.writeFileSync(path.join(repo, '.claude', 'readable.json'), '{}');
      fs.writeFileSync(path.join(repo, '.claude', 'unreadable.json'), '{}');
      fs.chmodSync(path.join(repo, '.claude', 'unreadable.json'), 0o000);
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await worktreeFileSyncService.syncWorktree(repo, worktree, new CommandRunner({ path: repo }), shellEnvironment, [claudeEntry]);

      expect(result.failures).toHaveLength(1);
      expect(result.failures[0].path).toBe('.claude');
      expect(result.failures[0].reason).toContain('unreadable.json');
      expect(fs.existsSync(path.join(worktree, '.claude', 'readable.json'))).toBe(true);
    });

    it('copies files whose names are shell commands without running them', async () => {
      const { repo, worktree } = tempProject();
      const names = ['.env$(touch INJECTED)', '.env`touch INJECTED`', '.env;touch INJECTED', '.env&touch INJECTED&', '.env|touch INJECTED', ".env'q", '.env"q', '.env two words'];
      for (const name of names) fs.writeFileSync(path.join(repo, name), name);
      // find prints this name on two lines, so it cannot be copied; it must not run either.
      fs.writeFileSync(path.join(repo, '.env\n$(touch INJECTED)'), 'x');
      const cwd = process.cwd();
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = await worktreeFileSyncService.syncWorktree(repo, worktree, new CommandRunner({ path: repo }), shellEnvironment, [envEntry]);

      for (const name of names) expect(fs.readFileSync(path.join(worktree, name), 'utf8')).toBe(name);
      expect(result.failures.map((failure) => failure.path)).toEqual(['.env']);
      for (const folder of [repo, worktree, cwd]) expect(fs.existsSync(path.join(folder, 'INJECTED'))).toBe(false);
    });

    it.skipIf(process.platform !== 'linux').each([
      ['LF', '\n'],
      ['CRLF', '\r\n'],
    ])('reads the importers of a %s pnpm-lock.yaml with the real awk program', async (_name, lineEnding) => {
      const { repo, worktree } = tempProject();
      const lock = [
        "lockfileVersion: '9.0'", '', 'importers:', '', '  .:', '    dependencies:', '      react:', '        version: 19.0.0',
        '', '  packages/app:', '    dependencies: {}', '', "  'packages/my lib':", '    dependencies: {}',
        '', 'packages:', '', '  react@19.0.0:', '    resolution: {integrity: sha512-x}', '', '  packages/tool:', '    resolution: {integrity: sha512-y}', '',
      ].join(lineEnding);
      fs.writeFileSync(path.join(repo, 'pnpm-lock.yaml'), lock);
      // Each folder has a lockfile of its own: only the two the root lockfile lists as importers are left to the install.
      for (const folder of ['packages/app', 'packages/my lib', 'packages/tool']) {
        fs.mkdirSync(path.join(repo, folder, 'node_modules'), { recursive: true });
        fs.writeFileSync(path.join(repo, folder, 'package-lock.json'), '{}');
      }
      const runner = new CommandRunner({ path: repo });
      // pnpm may not be installed where the tests run. Every program with arguments (awk included) really runs.
      vi.spyOn(runner, 'execAsync').mockImplementation((command) => (
        command === 'pnpm --version' ? Promise.resolve({ stdout: '10.19.0\n', stderr: '' }) : Promise.reject(new Error(`unexpected shell line: ${command}`))
      ));

      const result = await worktreeFileSyncService.syncWorktree(repo, worktree, runner, 'linux', [nodeModulesEntry]);

      expect(result.failures).toEqual([]);
      expect(result.nodeModulesCopySkipped).toBe(true);
      expect(fs.existsSync(path.join(worktree, 'packages/app/node_modules'))).toBe(false);
      expect(fs.existsSync(path.join(worktree, 'packages/my lib/node_modules'))).toBe(false);
      expect(fs.existsSync(path.join(worktree, 'packages/tool/node_modules'))).toBe(true);
    });
  });

  describe('directory copy command, continued', () => {
    const npmProject: ProjectFixture = { files: ['package-lock.json', '.env'], dirs: ['node_modules', '.claude'] };
    const entries = [envEntry, claudeEntry, nodeModulesEntry];

    it.each<ProjectEnvironment>(['linux', 'wsl'])('keeps cp -rp on %s when cp rejects the flag',async (environment) => {
      const run = await syncProject(environment, { ...npmProject, cpAcceptsReflink: false }, entries);

      expect(run.copyCommands).toHaveLength(3);
      expect(run.copyCommands[1]).toContain('-exec cp -rp {} "/home/user/worktree/.claude/" ;');
      expect(run.copyCommands[2]).toBe('cp -rp "/home/user/repo/node_modules" "/home/user/worktree/node_modules"');
      expect(run.commands).toContain('rm -rf "/tmp/tmp.cpCheck"');
    });

    it.each<ProjectEnvironment>(['linux', 'wsl'])('does not retry a failed clone copy into the same destination on %s', async (environment) => {
      const run = await syncProject(environment, { ...npmProject, failCopies: true }, [nodeModulesEntry]);

      expect(run.copyCommands).toEqual(['cp -rp --reflink=auto "/home/user/repo/node_modules" "/home/user/worktree/node_modules"']);
      expect(run.result.failures).toEqual([{ path: 'node_modules', reason: 'copy failed' }]);
    });

    it('leaves the macOS copy as it was and never tests cp', async () => {
      const run = await syncProject('macos', npmProject, entries);

      expect(run.copyCommands[1]).toContain('-exec cp -c -R {} "/Users/user/worktree/.claude/" ;');
      expect(run.copyCommands[2]).toBe('cp -c -R "/Users/user/repo/node_modules" "/Users/user/worktree/node_modules"');
      expect(run.commands.some((cmd) => cmd.includes('mktemp') || cmd.includes('reflink'))).toBe(false);
    });

    it('copies with Node and robocopy on Windows, without a shell, and never tests cp', async () => {
      const run = await syncProject('windows', { files: ['package-lock.json', '.env'], dirs: ['node_modules'] });

      const source = path.join(run.repo, 'node_modules');
      const dest = path.join(run.worktree, 'node_modules');
      // The file is copied by Node, the folder by robocopy run without a shell.
      expect(fs.existsSync(path.join(run.worktree, '.env'))).toBe(true);
      expect(run.fileCalls).toEqual([[systemRobocopy, source, dest, '/E', '/MT', '/NJH', '/NJS', '/NDL', '/NFL', '/NC', '/NS']]);
      expect(run.commands.some((cmd) => cmd.includes('mktemp') || cmd.includes('reflink'))).toBe(false);
    });
  });
});
