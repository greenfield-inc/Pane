import { describe, it, expect, afterEach, vi } from 'vitest';
import { worktreeFileSyncService } from '../worktreeFileSyncService';
import { DEFAULT_WORKTREE_FILE_SYNC_ENTRIES, type WorktreeFileSyncEntry } from '../../../../shared/types/worktreeFileSync';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CommandRunner } from '../../utils/commandRunner';
import type { ProjectEnvironment } from '../../utils/pathResolver';

type MockCommandRunner = CommandRunner & { execAsync: ReturnType<typeof vi.fn> };

function commandRunnerWith(
  execAsync: ReturnType<typeof vi.fn>,
): MockCommandRunner {
  // SAFETY: WorktreeFileSyncService only invokes execAsync in these scenarios;
  // each fixture supplies that method with the real result shape.
  return { execAsync } as MockCommandRunner;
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
    if (cmd.startsWith('find ') || cmd.startsWith('dir /')) {
      return Promise.resolve({ stdout: findOutput, stderr: '' });
    }
    if (cmd.startsWith('test -e ')) {
      // Extract the quoted path from `test -e "..."`
      const match = /^test -e "(.+)"$/.exec(cmd);
      const testedPath = match ? match[1] : '';
      if (existingDests.has(testedPath)) {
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

function isMatchCommand(cmd: string): boolean {
  return cmd.startsWith('find ') || cmd.startsWith('dir /');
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
    vi.clearAllMocks();
    for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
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
      expect(copyCommands[0]).toContain("! -name 'worktrees'");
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
      expect(copyCommands[0]).toContain("! -name 'worktrees'");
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
      let matchCallCount = 0;
      const execAsync = vi.fn().mockImplementation((cmd: string) => {
        if (isMatchCommand(cmd)) {
          matchCallCount += 1;
          if (matchCallCount === 2) {
            return Promise.resolve({ stdout: '/home/user/repo/node_modules', stderr: '' });
          }
          return Promise.resolve({ stdout: '/home/user/repo/.env', stderr: '' });
        }
        if (cmd.startsWith('test -e ')) {
          return Promise.reject(new Error('not exists'));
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
        if (cmd === 'test -e "/home/user/repo/.claude"') {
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
      let matchCallCount = 0;
      const execAsync = vi.fn().mockImplementation((cmd: string) => {
        if (isMatchCommand(cmd)) {
          matchCallCount += 1;
          if (matchCallCount === 2) {
            return Promise.resolve({ stdout: '/home/user/repo/node_modules', stderr: '' });
          }
          return Promise.resolve({ stdout: '/home/user/repo/.env', stderr: '' });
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
    pnpmRuns?: boolean;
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
    if (environment === 'windows') {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-file-sync-'));
      tempRoots.push(root);
      repo = path.join(root, 'repo');
      worktree = path.join(root, 'worktree');
      fs.mkdirSync(repo);
      fs.mkdirSync(worktree);
      for (const dir of fixture.dirs) fs.mkdirSync(path.join(repo, dir), { recursive: true });
      for (const file of fixture.files) {
        fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
        fs.writeFileSync(path.join(repo, file), file === 'pnpm-lock.yaml' ? pnpmLock : '');
      }
    }
    const files = new Set(fixture.files.map((file) => join(repo, file)));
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
      if (cmd.startsWith('awk ')) {
        if (!cmd.endsWith(` "${join(repo, 'pnpm-lock.yaml')}"`) || cmd.includes('$')) throw new Error('unexpected awk command');
        return { stdout: ['  .:', ...importerKeys].join('\n') + '\n', stderr: '' };
      }
      if (cmd === 'pnpm --version') {
        if (fixture.pnpmRuns === false) throw new Error('pnpm: command not found');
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

    const result = await worktreeFileSyncService.syncWorktree(repo, worktree, commandRunnerWith(execAsync), environment, entries);

    const copied = copyCommands.map((cmd) => {
      const source = quotedPaths(cmd)[0] ?? '';
      const relative = environment === 'windows' ? path.relative(repo, source) : path.posix.relative(repo, source);
      return relative.replace(/\\/g, '/');
    });
    return { result, copyCommands, copied, commands, repo, worktree };
  }

  describe.each<ProjectEnvironment>(['windows', 'linux', 'wsl'])('node_modules copy and install on %s', (environment) => {
    it('skips node_modules and returns pnpm install for a pnpm project', async () => {
      const run = await syncProject(environment, { files: ['pnpm-lock.yaml', '.env'], dirs: ['node_modules'] });

      expect(run.result.installCommand).toBe('pnpm install');
      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.result.failures).toEqual([]);
      expect(run.copied).toEqual(['.env']);
    });

    it('lets pnpm win over other lockfiles and still skips', async () => {
      const run = await syncProject(environment, {
        files: ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'bun.lock', '.env'],
        dirs: ['node_modules'],
      });

      expect(run.result.installCommand).toBe('pnpm install');
      expect(run.result.nodeModulesCopySkipped).toBe(true);
      expect(run.copied).toEqual(['.env']);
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
      expect(run.copyCommands[1]).toContain("-exec cp -rp --reflink=auto {} '/home/user/worktree/.claude'/ ");
      expect(run.copyCommands[2]).toBe('cp -rp --reflink=auto "/home/user/repo/node_modules" "/home/user/worktree/node_modules"');
      expect(run.commands.filter((cmd) => cmd.includes('mktemp'))).toHaveLength(1);
      expect(run.commands).toContain('rm -rf "/tmp/tmp.cpCheck"');
    });

    it('tests cp without shell variables, which a WSL command would lose', async () => {
      const run = await syncProject('wsl', npmProject, entries);

      const checkCommands = run.commands.filter((cmd) => cmd.includes('mktemp') || cmd.includes('/tmp/tmp.cpCheck'));
      expect(checkCommands).toEqual([
        'mktemp -d',
        'touch "/tmp/tmp.cpCheck/a" && cp --reflink=auto "/tmp/tmp.cpCheck/a" "/tmp/tmp.cpCheck/b"',
        'rm -rf "/tmp/tmp.cpCheck"',
      ]);
    });

    it.each<[string, ProjectFixture]>([
      ['an npm project', npmProject],
      ['a pnpm project', { files: ['pnpm-lock.yaml', '.env'], dirs: ['node_modules', '.claude', 'packages/app/node_modules'], importers: ['packages/app'] }],
    ])('sends WSL no command the first shell would rewrite, for %s', async (_name, fixture) => {
      // WSL's default shell reads the whole command inside double quotes before bash does:
      // it expands $name, $(...) and backticks to nothing, so a script that uses them copies nothing.
      const run = await syncProject('wsl', fixture, entries);

      expect(run.commands.filter(isMatchCommand)).not.toHaveLength(0);
      expect(run.copyCommands.some((cmd) => cmd.includes(' -mindepth 1 '))).toBe(true);
      expect(run.commands.filter((cmd) => /[$`]/.test(cmd))).toEqual([]);
    });

    it.each<ProjectEnvironment>(['linux', 'wsl'])('keeps cp -rp on %s when cp rejects the flag',async (environment) => {
      const run = await syncProject(environment, { ...npmProject, cpAcceptsReflink: false }, entries);

      expect(run.copyCommands).toHaveLength(3);
      expect(run.copyCommands[1]).toContain("-exec cp -rp {} '/home/user/worktree/.claude'/ ");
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

      expect(run.copyCommands[1]).toContain("-exec cp -c -R {} '/Users/user/worktree/.claude'/ ");
      expect(run.copyCommands[2]).toBe('cp -c -R "/Users/user/repo/node_modules" "/Users/user/worktree/node_modules"');
      expect(run.commands.some((cmd) => cmd.includes('mktemp') || cmd.includes('reflink'))).toBe(false);
    });

    it('leaves the Windows copy as it was and never tests cp', async () => {
      const run = await syncProject('windows', { files: ['package-lock.json', '.env'], dirs: ['node_modules'] });

      const source = path.join(run.repo, 'node_modules');
      const dest = path.join(run.worktree, 'node_modules');
      expect(run.copyCommands).toEqual([
        `copy "${path.join(run.repo, '.env')}" "${path.join(run.worktree, '.env')}"`,
        `robocopy "${source}" "${dest}" /E /MT /NJH /NJS /NDL /NFL /NC /NS`,
      ]);
      expect(run.commands.some((cmd) => cmd.includes('mktemp') || cmd.includes('reflink'))).toBe(false);
    });
  });
});
