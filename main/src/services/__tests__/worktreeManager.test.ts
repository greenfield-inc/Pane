import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { CommandRunner } from '../../utils/commandRunner';

function partialMock<Contract>(implementation: Partial<Contract>): Contract {
  // SAFETY: Each test fixture implements every dependency member reached by
  // its scenario; unexpected calls fail immediately.
  return implementation as Contract;
}
import { PathResolver } from '../../utils/pathResolver';
import { resolveDefaultWorktreeBase, WorktreeManager } from '../worktreeManager';
import { worktreePoolManager } from '../worktreePoolManager';

function commandRunner(
  execAsync: (command: string, cwd: string) => Promise<{ stdout: string; stderr: string }>,
): CommandRunner {
  return partialMock<CommandRunner>({
    execAsync: vi.fn(execAsync),
    execFile: vi.fn(async (file, args, cwd) => ({ ...await execAsync([file, ...args].join(' '), cwd), exitCode: 0 })),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('resolveDefaultWorktreeBase', () => {
  it('uses the remote default branch instead of the project checkout HEAD', async () => {
    const runner = commandRunner(async command => {
      if (command.includes('symbolic-ref')) {
        return { stdout: 'origin/main\n', stderr: '' };
      }
      if (command.includes('origin/main^{commit}')) {
        return { stdout: 'abc123\n', stderr: '' };
      }
      throw new Error(`Unexpected command: ${command}`);
    });

    await expect(resolveDefaultWorktreeBase('/repo', runner)).resolves.toBe('origin/main');
  });

  it('falls back when the remote default branch is dangling', async () => {
    const runner = commandRunner(async command => {
      if (command.includes('symbolic-ref')) {
        return { stdout: 'origin/deleted\n', stderr: '' };
      }
      if (command.includes('origin/main^{commit}')) {
        return { stdout: 'abc123\n', stderr: '' };
      }
      throw new Error(`Unknown ref: ${command}`);
    });

    await expect(resolveDefaultWorktreeBase('/repo', runner)).resolves.toBe('origin/main');
  });

  it('falls back to a conventional remote main ref when origin HEAD is unavailable', async () => {
    const runner = commandRunner(async command => {
      if (command.includes('symbolic-ref')) throw new Error('No remote HEAD');
      if (command.startsWith('git rev-parse --verify ') && command.includes('origin/main^{commit}')) {
        return { stdout: 'abc123\n', stderr: '' };
      }
      throw new Error(`Unknown ref: ${command}`);
    });

    await expect(resolveDefaultWorktreeBase('/repo', runner)).resolves.toBe('origin/main');
  });

  it('uses HEAD only when no conventional integration ref exists', async () => {
    const runner = commandRunner(async () => {
      throw new Error('Unknown ref');
    });

    await expect(resolveDefaultWorktreeBase('/repo', runner)).resolves.toBe('HEAD');
  });
});

describe('WorktreeManager.listWorktrees', () => {
  it('includes branch-backed and detached porcelain entries', async () => {
    const runner = commandRunner(async () => ({
      stdout: [
        'worktree /repo',
        'branch refs/heads/main',
        '',
        'worktree /repo/detached',
        'HEAD abc123',
        'detached',
        '',
      ].join('\n'),
      stderr: '',
    }));

    await expect(new WorktreeManager().listWorktrees('/repo', runner)).resolves.toEqual([
      { path: '/repo', branch: 'main' },
      { path: '/repo/detached' },
    ]);
  });
});

describe('WorktreeManager.resolveWorkingDirectory', () => {
  it('persists the resolved default branch when claiming a reserve worktree', async () => {
    const runner = commandRunner(async (command, cwd) => {
      if (command.includes('symbolic-ref')) {
        return { stdout: 'origin/main\n', stderr: '' };
      }
      if (command.includes('origin/main^{commit}')) {
        return { stdout: 'abc123\n', stderr: '' };
      }
      if (command === 'git branch --show-current' && cwd === '/repo/worktrees/pane') {
        return { stdout: 'pane\n', stderr: '' };
      }
      if (command === 'git rev-parse --verify --end-of-options origin/pane') {
        throw new Error('No remote pane branch');
      }
      if (command.startsWith('git rev-parse ') && command.includes('HEAD')) {
        return { stdout: 'base-commit\n', stderr: '' };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    vi.spyOn(worktreePoolManager, 'claimReserve').mockResolvedValue({ worktreePath: '/repo/worktrees/pane' });
    const manager = new WorktreeManager();

    const result = await manager.resolveWorkingDirectory(
      '/repo',
      'pane',
      undefined,
      true,
      undefined,
      new PathResolver({ path: '/repo' }),
      runner,
    );

    expect(worktreePoolManager.claimReserve).toHaveBeenCalledWith(
      '/repo',
      'origin/main',
      'pane',
      'pane',
      undefined,
      expect.anything(),
      runner,
    );
    expect(result).toEqual({
      worktreePath: '/repo/worktrees/pane',
      baseCommit: 'base-commit',
      baseBranch: 'origin/main',
      base: { ref: 'origin/main', commit: 'base-commit', refresh: 'skipped' },
    });
  });

  it('passes the resolved default branch to fresh worktree creation', async () => {
    const runner = commandRunner(async command => {
      if (command.includes('symbolic-ref')) {
        return { stdout: 'origin/main\n', stderr: '' };
      }
      if (command.includes('origin/main^{commit}')) {
        return { stdout: 'abc123\n', stderr: '' };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    vi.spyOn(worktreePoolManager, 'claimReserve').mockResolvedValue(null);
    vi.spyOn(worktreePoolManager, 'createReserve').mockResolvedValue();
    const manager = new WorktreeManager();
    const createWorktree = vi.spyOn(manager, 'createWorktree').mockResolvedValue({
      worktreePath: '/repo/worktrees/pane',
      baseCommit: 'base-commit',
      baseBranch: 'origin/main',
    });

    const result = await manager.resolveWorkingDirectory(
      '/repo',
      'pane',
      undefined,
      true,
      undefined,
      new PathResolver({ path: '/repo' }),
      runner,
    );

    expect(createWorktree).toHaveBeenCalledWith(
      '/repo',
      'pane',
      undefined,
      'origin/main',
      undefined,
      expect.anything(),
      runner,
    );
    expect(result.baseBranch).toBe('origin/main');
  });

  function branchCheckingRunner(existingBranches: string[]): CommandRunner {
    return partialMock<CommandRunner>({
      execAsync: vi.fn(async (command: string) => {
        throw new Error(`Unexpected command: ${command}`);
      }),
      execFile: vi.fn(async (_file: string, args: readonly string[]) => {
        if (args[0] === 'check-ref-format') {
          if (args[2].includes('..')) throw new Error('fatal: not a valid branch name');
          return { stdout: `${args[2]}\n`, stderr: '' };
        }
        if (args[0] === 'show-ref') {
          if (existingBranches.includes(args[3].slice('refs/heads/'.length))) return { stdout: '', stderr: '' };
          throw new Error('not found');
        }
        throw new Error(`Unexpected git ${args.join(' ')}`);
      }),
    });
  }

  it('claims a reserve under an explicitly requested branch name', async () => {
    const runner = branchCheckingRunner([]);
    vi.spyOn(worktreePoolManager, 'claimReserve').mockResolvedValue(null);
    vi.spyOn(worktreePoolManager, 'createReserve').mockResolvedValue();
    const manager = new WorktreeManager();
    const createWorktree = vi.spyOn(manager, 'createWorktree').mockResolvedValue({
      worktreePath: '/repo/worktrees/w5a',
      baseCommit: 'base-commit',
      baseBranch: 'release/foo',
    });

    await manager.resolveWorkingDirectory(
      '/repo', 'w5a', 'release/foo', true, undefined, new PathResolver({ path: '/repo' }), runner,
      { branchName: 'agents/w5a' },
    );

    expect(worktreePoolManager.claimReserve).toHaveBeenCalledWith(
      '/repo', 'release/foo', 'w5a', 'agents/w5a', undefined, expect.anything(), runner,
    );
    expect(createWorktree).toHaveBeenCalledWith(
      '/repo', 'w5a', 'agents/w5a', 'release/foo', undefined, expect.anything(), runner,
    );
  });

  it.each([
    ['agents/taken', "Branch 'agents/taken' already exists"],
    ['agents/bad..name', 'git check-ref-format --branch rejected it'],
    ['agents/$(touch x)', 'Invalid branch name'],
    ['-agents', 'Invalid branch name'],
  ])('rejects the requested branch %s before touching worktrees', async (branchName, message) => {
    const runner = branchCheckingRunner(['agents/taken']);
    const claimReserve = vi.spyOn(worktreePoolManager, 'claimReserve');
    const manager = new WorktreeManager();
    const createWorktree = vi.spyOn(manager, 'createWorktree');

    await expect(manager.resolveWorkingDirectory(
      '/repo', 'w5a', 'origin/main', true, undefined, new PathResolver({ path: '/repo' }), runner,
      { branchName },
    )).rejects.toThrow(message);
    expect(claimReserve).not.toHaveBeenCalled();
    expect(createWorktree).not.toHaveBeenCalled();
  });

  it('renames a claimed reserve branch to the exact requested name', async () => {
    const runner = commandRunner(async command => {
      if (command === 'git check-ref-format --branch agents/w5a') return { stdout: 'agents/w5a\n', stderr: '' };
      if (command.startsWith('git worktree add -b ')) return { stdout: '', stderr: '' };
      if (command === 'git rev-parse --verify --end-of-options origin/main^{commit}') {
        return { stdout: 'base-commit\n', stderr: '' };
      }
      if (command.startsWith('git worktree move ') || command.startsWith('git branch -m ')) return { stdout: '', stderr: '' };
      throw new Error(`Unexpected command: ${command}`);
    });
    const pathResolver = partialMock<PathResolver>({ join: (...parts: string[]) => parts.join('/') });
    await worktreePoolManager.createReserve('/repo-claim', 'origin/main', undefined, pathResolver, runner);
    vi.spyOn(worktreePoolManager, 'createReserve').mockResolvedValue();

    const claimed = await worktreePoolManager.claimReserve(
      '/repo-claim', 'origin/main', 'w5a', 'agents/w5a', undefined, pathResolver, runner,
    );

    expect(claimed).toEqual({ worktreePath: '/repo-claim/worktrees/w5a' });
    const renameCall = vi.mocked(runner.execFile).mock.calls.find(([, args]) => args[0] === 'branch' && args[1] === '-m');
    expect(renameCall?.[0]).toBe('git');
    expect(renameCall?.[1]).toEqual(['branch', '-m', '--', expect.stringMatching(/^_reserve\/[0-9a-f]{8}$/), 'agents/w5a']);
  });
});

describe('WorktreeManager.getSessionComparisonBranch', () => {
  it('uses the recorded fork commit before a remote default branch for a legacy worktree', async () => {
    const runner = commandRunner(async command => {
      throw new Error(`Unexpected command: ${command}`);
    });
    const manager = new WorktreeManager();

    const comparisonBranch = await manager.getSessionComparisonBranch(
      {
        baseBranch: 'HEAD',
        baseCommit: 'pane-start-commit',
        worktreePath: '/repo/worktrees/pane',
      },
      { project: { path: '/repo' }, commandRunner: runner },
    );

    expect(comparisonBranch).toBe('pane-start-commit');
    expect(runner.execAsync).not.toHaveBeenCalled();
  });

  it('uses the remote default branch for a legacy worktree session', async () => {
    const runner = commandRunner(async command => {
      if (command.includes('symbolic-ref')) {
        return { stdout: 'origin/main\n', stderr: '' };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const manager = new WorktreeManager();

    const comparisonBranch = await manager.getSessionComparisonBranch(
      { baseBranch: 'HEAD', worktreePath: '/repo/worktrees/pane' },
      { project: { path: '/repo' }, commandRunner: runner },
    );

    expect(comparisonBranch).toBe('origin/main');
  });

  it('falls back to the project branch when no remote default ref exists', async () => {
    const runner = commandRunner(async (command, cwd) => {
      if (command.includes('symbolic-ref')) {
        throw new Error('No remote default');
      }
      if (command === 'git branch --show-current' && cwd === '/repo') {
        return { stdout: 'feature/local\n', stderr: '' };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const manager = new WorktreeManager();

    const comparisonBranch = await manager.getSessionComparisonBranch(
      { baseBranch: 'HEAD', worktreePath: '/repo/worktrees/pane' },
      { project: { path: '/repo' }, commandRunner: runner },
    );

    expect(comparisonBranch).toBe('feature/local');
  });

  it('preserves current-branch origin comparison for a main-repo session', async () => {
    const runner = commandRunner(async command => {
      if (command === 'git branch --show-current') {
        return { stdout: 'feature/local\n', stderr: '' };
      }
      if (command === 'git rev-parse --verify --end-of-options origin/feature/local') {
        return { stdout: 'abc123\n', stderr: '' };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const manager = new WorktreeManager();

    const comparisonBranch = await manager.getSessionComparisonBranch(
      { baseBranch: 'HEAD', isMainRepo: true, worktreePath: '/repo' },
      { project: { path: '/repo' }, commandRunner: runner },
    );

    expect(comparisonBranch).toBe('origin/feature/local');
  });
});

describe('WorktreeManager.getSessionLocalBaseBranch', () => {
  it('keeps legacy write operations on the project checkout branch', async () => {
    const runner = commandRunner(async (command, cwd) => {
      if (command === 'git branch --show-current' && cwd === '/repo') {
        return { stdout: 'release\n', stderr: '' };
      }
      if (command === 'git remote' && cwd === '/repo') {
        return { stdout: 'origin\n', stderr: '' };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const manager = new WorktreeManager();

    const localBaseBranch = await manager.getSessionLocalBaseBranch(
      {
        baseBranch: 'HEAD',
        baseCommit: 'pane-start-commit',
        worktreePath: '/repo/worktrees/pane',
      },
      { project: { path: '/repo' }, commandRunner: runner },
    );

    expect(localBaseBranch).toBe('release');
    expect(runner.execAsync).not.toHaveBeenCalledWith(
      expect.stringContaining('symbolic-ref'),
      expect.any(String),
    );
  });

  it('strips the remote from an explicitly selected write target', async () => {
    const runner = commandRunner(async (command, cwd) => {
      if (command === 'git branch --show-current' && cwd === '/repo/worktrees/pane') {
        return { stdout: 'pane-branch\n', stderr: '' };
      }
      if (command === 'git remote' && cwd === '/repo') {
        return { stdout: 'origin\n', stderr: '' };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const manager = new WorktreeManager();

    const localBaseBranch = await manager.getSessionLocalBaseBranch(
      { baseBranch: 'origin/release', worktreePath: '/repo/worktrees/pane' },
      { project: { path: '/repo' }, commandRunner: runner },
    );

    expect(localBaseBranch).toBe('release');
  });

  it('uses the project branch when an existing-branch pane stored its own branch as the base', async () => {
    const runner = commandRunner(async (command, cwd) => {
      if (command === 'git branch --show-current' && cwd === '/repo/worktrees/pane') {
        return { stdout: 'pane-branch\n', stderr: '' };
      }
      if (command === 'git branch --show-current' && cwd === '/repo') {
        return { stdout: 'release\n', stderr: '' };
      }
      if (command === 'git remote' && cwd === '/repo') {
        return { stdout: 'origin\n', stderr: '' };
      }
      throw new Error(`Unexpected command: ${command}`);
    });
    const manager = new WorktreeManager();

    const localBaseBranch = await manager.getSessionLocalBaseBranch(
      {
        baseBranch: 'pane-branch',
        baseCommit: 'pane-start-commit',
        worktreePath: '/repo/worktrees/pane',
      },
      { project: { path: '/repo' }, commandRunner: runner },
    );

    expect(localBaseBranch).toBe('release');
  });
});

describe('WorktreeManager.initializeProject', () => {
  const commands: Array<Promise<unknown>> = [];

  async function initRepo(): Promise<{ repo: string; runner: CommandRunner }> {
    const repo = await mkdtemp(join(tmpdir(), 'pane-worktree-exclude-'));
    const runner = new CommandRunner({ path: repo });
    // initializeProject starts git in the background (fast config, trash sweep)
    // without awaiting it. Record every command so cleanup can wait for them.
    const execFile = runner.execFile.bind(runner);
    vi.spyOn(runner, 'execFile').mockImplementation((...args) => {
      const command = execFile(...args);
      commands.push(command);
      return command;
    });
    await runner.execFile('git', ['init', '--initial-branch=main'], repo);
    await runner.execFile('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'init'], repo);
    return { repo, runner };
  }

  // On Windows a folder a running git sits in cannot be deleted, and files stay
  // locked briefly after git exits. Wait for every command, including ones a
  // finished command started, then remove.
  async function removeRepo(repo: string): Promise<void> {
    let settled: number;
    do {
      settled = commands.length;
      await Promise.allSettled(commands);
      await new Promise(resolve => setImmediate(resolve));
    } while (settled !== commands.length);
    commands.length = 0;
    await rm(repo, { recursive: true, force: true, maxRetries: process.platform === 'win32' ? 5 : 0, retryDelay: 100 });
  }

  it("keeps Pane's worktree folder out of the main checkout's git status", async () => {
    const { repo, runner } = await initRepo();
    try {
      await new WorktreeManager().initializeProject(repo, undefined, new PathResolver({ path: repo }), runner);
      await runner.execFile('git', ['worktree', 'add', '-b', 'feature', join(repo, 'worktrees', 'feature')], repo);

      const { stdout } = await runner.execFile('git', ['status', '--porcelain'], repo);
      expect(stdout).toBe('');
    } finally {
      await removeRepo(repo);
    }
  });

  it('hides a worktree folder named with ignore-pattern characters literally', async () => {
    const { repo, runner } = await initRepo();
    try {
      await new WorktreeManager().initializeProject(repo, 'trees[1]', new PathResolver({ path: repo }), runner);
      await runner.execFile('git', ['worktree', 'add', '-b', 'feature', join(repo, 'trees[1]', 'feature')], repo);
      await mkdir(join(repo, 'trees1'));
      await writeFile(join(repo, 'trees1', 'source.ts'), '');

      const { stdout } = await runner.execFile('git', ['status', '--porcelain'], repo);
      expect(stdout).toBe('?? trees1/\n');
    } finally {
      await removeRepo(repo);
    }
  });

  it.skipIf(process.platform === 'win32')('keeps a backslash in a POSIX folder name literal', async () => {
    const { repo, runner } = await initRepo();
    try {
      await new WorktreeManager().initializeProject(repo, 'trees\\1', new PathResolver({ path: repo }), runner);
      await runner.execFile('git', ['worktree', 'add', '-b', 'feature', join(repo, 'trees\\1', 'feature')], repo);
      await mkdir(join(repo, 'trees', '1'), { recursive: true });
      await writeFile(join(repo, 'trees', '1', 'source.ts'), '');

      const { stdout } = await runner.execFile('git', ['status', '--porcelain'], repo);
      expect(stdout).toBe('?? trees/\n');
    } finally {
      await removeRepo(repo);
    }
  });

  it('hides a custom worktree folder that a reserve worktree creates', async () => {
    const { repo, runner } = await initRepo();
    try {
      await new WorktreeManager().seedReserve(repo, 'custom-trees', new PathResolver({ path: repo }), runner);

      const { stdout } = await runner.execFile('git', ['status', '--porcelain'], repo);
      expect(stdout).toBe('');
    } finally {
      await removeRepo(repo);
    }
  });

describe('removeWorktreeAtPath reports a worktree removed only when its folder is gone', () => {
  /** A project inside WSL: Pane leaves removal to git there, so git's answer is all it has. */
  function wslRunner(removeWorktree: () => Promise<void>): CommandRunner {
    return partialMock<CommandRunner>({
      wslContext: partialMock<NonNullable<CommandRunner['wslContext']>>({ distribution: 'Ubuntu' }),
      execFile: vi.fn(async (_file, args) => {
        if (args.includes('remove')) await removeWorktree();
        return { stdout: '', stderr: '', exitCode: 0 };
      }),
    });
  }
  const gitForgotIt = async () => {
    throw Object.assign(new Error('git failed'), { stderr: "fatal: 'feature' is not a working tree" });
  };
  async function leftover(): Promise<{ project: string; folder: string }> {
    const project = await mkdtemp(join(tmpdir(), 'pane-not-removed-'));
    const folder = join(project, 'worktrees', 'feature');
    await mkdir(join(folder, 'node_modules'), { recursive: true });
    await writeFile(join(folder, 'node_modules', 'held.asar'), 'still here');
    return { project, folder };
  }

  it('fails when git reports the worktree removed and the folder is still on disk', async () => {
    const { project, folder } = await leftover();
    try {
      await expect(new WorktreeManager().removeWorktreeAtPath(project, folder, undefined, new PathResolver({ path: project }), wslRunner(async () => undefined)))
        .rejects.toMatchObject({
          code: 'ERR_WORKTREE_NOT_REMOVED',
          message: `Git no longer has a worktree at ${folder}, but the folder is still on disk.`,
          next: 'Close any program using the folder, then delete the folder yourself. Pane will not remove it later.',
        });
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it('fails the same way for a folder git has already forgotten, instead of calling it removed', async () => {
    const { project, folder } = await leftover();
    try {
      await expect(new WorktreeManager().removeWorktreeAtPath(project, folder, undefined, new PathResolver({ path: project }), wslRunner(gitForgotIt)))
        .rejects.toMatchObject({ code: 'ERR_WORKTREE_NOT_REMOVED' });
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });

  it('still counts a worktree git has forgotten as removed once its folder is gone', async () => {
    const { project, folder } = await leftover();
    try {
      await rm(folder, { recursive: true });
      await expect(new WorktreeManager().removeWorktreeAtPath(project, folder, undefined, new PathResolver({ path: project }), wslRunner(gitForgotIt)))
        .resolves.toBe('done');
    } finally {
      await rm(project, { recursive: true, force: true });
    }
  });
});
});

describe('createWorktree when the checkout fails', () => {
  let repo: string;
  let runner: CommandRunner;
  const git = async (...args: string[]) => (await runner.execFile('git', args, repo, { silent: true })).stdout.trim();
  const create = (branch: string) =>
    new WorktreeManager().createWorktree(repo, 'feature', branch, 'main', undefined, new PathResolver({ path: repo }), runner);
  const branches = () => git('for-each-ref', '--format=%(refname:short)', 'refs/heads/');
  const folder = () => join(repo, 'worktrees', 'feature');

  /** Runs `during` in place of the first `git worktree add`, which gets its real arguments and limit. */
  function onCheckout(during: (add: (limit?: number) => Promise<void>) => Promise<void>) {
    const execFile = runner.execFile.bind(runner);
    const limits: Array<number | undefined> = [];
    vi.spyOn(runner, 'execFile').mockImplementation(async (file, args, cwd, options) => {
      if (args[0] !== 'worktree' || args[1] !== 'add' || limits.length > 0) return execFile(file, args, cwd, options);
      limits.push(options?.timeout);
      await during(async limit => { await execFile(file, args, cwd, { ...options, timeout: limit ?? options?.timeout }); });
      throw Object.assign(new Error('Command failed: git worktree add'), { killed: true });
    });
    return limits;
  }

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'pane-checkout-'));
    runner = new CommandRunner({ path: repo });
    await git('init', '--initial-branch=main');
    for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['commit.gpgsign', 'false']]) await git('config', key, value);
    await writeFile(join(repo, '.gitattributes'), '*.txt filter=slow\n');
    for (let file = 0; file < 30; file++) await writeFile(join(repo, `${file}.txt`), `${file}\n`);
    await git('add', '-A');
    await git('commit', '-m', 'init');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('gives a big repository ten minutes, then says so plainly and lets the same name be tried again', async () => {
    await git('config', 'filter.slow.smudge', 'sleep 0.2; cat');
    // The real git, stopped by the real limit partway, only sooner.
    const limits = onCheckout(add => add(2_500));

    await expect(create('agents/feature')).rejects.toThrow(
      /^Checking out this repository's files took longer than 10 minutes, so Pane stopped it; try again when the computer is less busy\.$/u);
    expect(limits).toEqual([600_000]);
    expect(await branches()).toBe('main');
    await expect(stat(folder())).rejects.toThrow('ENOENT');

    await git('config', '--unset', 'filter.slow.smudge');
    await expect(create('agents/feature')).resolves.toMatchObject({ worktreePath: folder() });
    expect(await branches()).toBe('agents/feature\nmain');
  }, 60_000);

  it("removes what a git that couldn't clean up left, its locked registration too", async () => {
    onCheckout(async add => { await add(); await git('worktree', 'lock', folder()); });

    await expect(create('agents/feature')).rejects.toThrow('try again');
    expect(await branches()).toBe('main');
    await expect(stat(folder())).rejects.toThrow('ENOENT');
    expect(await git('worktree', 'list', '--porcelain')).not.toContain('feature');
  }, 30_000);

  it('keeps a folder and a branch that were there before', async () => {
    await git('branch', 'agents/feature');
    await mkdir(folder(), { recursive: true });
    await writeFile(join(folder(), 'mine.md'), 'mine');

    await expect(create('agents/feature')).rejects.toThrow('already exists');
    await expect(create('agents/other')).rejects.toThrow('already exists');
    expect(await readFile(join(folder(), 'mine.md'), 'utf8')).toBe('mine');
    expect(await branches()).toBe('agents/feature\nmain');
  }, 30_000);

  it('keeps the branch it made once that has a commit of its own', async () => {
    onCheckout(async add => { await add(); await runner.execFile('git', ['commit', '--allow-empty', '-m', 'work'], folder(), { silent: true }); });

    await expect(create('agents/feature')).rejects.toThrow('try again');
    expect(await git('log', '-1', '--format=%s', 'agents/feature')).toBe('work');
  }, 30_000);
});
