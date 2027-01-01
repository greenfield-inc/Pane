import { execFileSync, spawn } from 'child_process';
import { once } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ARCHIVE_WOULD_LOSE_WORK } from '../../../shared/constants/archiveCheck';
import { DatabaseService } from '../database/database';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { ArchiveCleanupManager } from '../services/archiveCleanupManager';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { ConfigManager } from '../services/configManager';
import * as checkout from '../services/archivedCheckout';
import { forgetWorktree, workOnlyHere } from '../services/gitPlumbingCommands';
import { SessionManager } from '../services/sessionManager';
import { WorktreeManager } from '../services/worktreeManager';
import type { AppServices } from './types';
import { registerSessionHandlers } from './session';
import { registerRunpaneHandlers } from './runpane';

/** `sessions:delete` against real git worktrees; only the removal itself, which runs later, is left out. */

let root: string;
let repo: string;
let worktree: string;
let db: DatabaseService;
let manager: SessionManager;
let registry: PaneCommandRegistry;
let services: AppServices;
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'protocol.file.allow=always', '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' }).trim();
/** Commits in the Pane's worktree; returns the commit. */
const commit = (message: string) => { git(worktree, 'commit', '-q', '--allow-empty', '-m', message); return git(worktree, 'rev-parse', 'HEAD'); };
/** Sets the submodule up in the Pane's worktree, on the commit its remote has. */
const submodule = () => { git(worktree, 'submodule', 'update', '-q', '--init'); return path.join(worktree, 'lib'); };
/** A worktree inside the Pane's, such as Claude Code makes for its own agents, in a folder git ignores. */
const agentWorktree = (...on: string[]) => {
  const inside = path.join(worktree, '.claude', 'worktrees', 'agent');
  fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), '.claude/\n');
  git(worktree, 'worktree', 'add', '-q', ...on, inside);
  return inside;
};
/** Stops in the middle of a rebase, with nothing changed. */
const pauseRebase = (folder: string) => { git(folder, 'commit', '-q', '--allow-empty', '-m', 'second'); git(folder, '-c', 'sequence.editor=echo break >', 'rebase', '-q', '-i', '--keep-empty', 'HEAD~1'); };

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-archive-checks-')));
  vi.stubEnv('PANE_DIR', path.join(root, 'data'));
  const library = path.join(root, 'library');
  repo = path.join(root, 'repo');
  for (const folder of [library, repo]) {
    fs.mkdirSync(folder);
    git(folder, 'init', '-q');
    git(folder, 'commit', '-q', '--allow-empty', '-m', 'base');
  }
  git(repo, 'submodule', 'add', '-q', library, 'lib');
  git(repo, 'commit', '-qm', 'Use the library');
  worktree = path.join(repo, 'worktrees', 'feature');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature', worktree);

  db = new DatabaseService(path.join(root, 'sessions.db'));
  db.initialize();
  const project = db.createProject('Repo', repo);
  db.createSession({ id: 'pane', name: 'Feature', initial_prompt: '', worktree_name: 'feature', worktree_path: worktree, project_id: project.id, tool_type: 'none' });
  manager = new SessionManager(db);
  const archiveCleanupManager = new ArchiveCleanupManager(db, manager, new ArchiveProgressManager());
  vi.spyOn(archiveCleanupManager, 'enqueue').mockReturnValue(undefined);
  registry = new PaneCommandRegistry();
  const runCommandManager = { getArchiveProcessPids: () => [], stopRunCommands: async () => undefined };
  // SAFETY: archiving a Pane with a durable cleanup reads only these services before the cleanup is queued.
  services = { sessionManager: manager, databaseService: db, archiveCleanupManager, worktreeManager: new WorktreeManager(), runCommandManager } as AppServices;
  // SAFETY: registration only needs the IPC handle boundary; the test invokes through the real registry.
  registerSessionHandlers({ handle: vi.fn() } as never, services, registry);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await manager.cleanup();
  db.close();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('forgetWorktree', { timeout: 30_000 }, () => {
  it('never deletes a folder that is still there', async () => {
    await forgetWorktree(worktree, repo, manager.getProjectContext('pane')!.commandRunner);
    expect(fs.existsSync(path.join(worktree, '.git'))).toBe(true);
    expect(git(repo, 'worktree', 'list')).toContain('[feature]');
  });

  it('forgets the worktrees that were inside one that is gone, so their branches are free again', async () => {
    git(worktree, 'worktree', 'add', '-q', '-b', 'agent', path.join(worktree, '.claude', 'worktrees', 'agent'));
    fs.rmSync(worktree, { recursive: true });
    await forgetWorktree(worktree, repo, manager.getProjectContext('pane')!.commandRunner);
    expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
  });
});

describe('deleting an archived Pane for good', { timeout: 30_000 }, () => {
  it.each([['one', 'sessions:permanent-delete', ['pane']], ['all', 'sessions:permanent-delete-archived', []]])('leaves a newer worktree in the same place (%s)', async (_name, channel, args) => {
    expect(await registry.invoke('sessions:delete', ['pane'])).toEqual({ success: true });
    git(repo, 'worktree', 'remove', '--force', worktree);
    git(repo, 'worktree', 'add', '-q', '-b', 'newer', worktree);
    fs.writeFileSync(path.join(worktree, 'draft.txt'), 'not committed');
    expect(await registry.invoke(channel, args)).toMatchObject({ success: true });
    expect(db.getSession('pane')).toBeFalsy();
    expect(fs.readFileSync(path.join(worktree, 'draft.txt'), 'utf8')).toBe('not committed');
    expect(git(worktree, 'branch', '--show-current')).toBe('newer');
  });
});

describe('archiving a Pane whose files look clean', { timeout: 30_000 }, () => {
  it.each(['checkout', 'cleanup'] as const)('reports a lock during %s after a clean preview and archives on retry', async stage => {
    services.configManager = new ConfigManager();
    const progress = new ArchiveProgressManager();
    services.archiveProgressManager = progress;
    // SAFETY: Runpane handlers only need the registry for these commands.
    registerRunpaneHandlers({} as never, services, registry);
    const archive = (dryRun = false) => registry.invoke('runpane:panes:archive', [{ paneId: 'pane', dryRun }]);
    expect(await archive(true)).toMatchObject({ wouldArchive: true });

    const locked = path.join(worktree, '.git');
    const cause = Object.assign(new Error('file in use'), { code: 'EBUSY', path: locked });
    const failure = new Error('Cannot inspect worktree', { cause });
    if (stage === 'checkout') vi.spyOn(checkout, 'rememberCheckout').mockRejectedValueOnce(failure);
    else vi.spyOn(services.archiveCleanupManager!, 'prepare').mockRejectedValueOnce(failure);
    await expect(archive()).rejects.toMatchObject({
      code: 'EBUSY', message: expect.stringContaining(`Cannot inspect worktree: EBUSY: file in use (${locked})`),
      next: expect.stringMatching(/Close programs.*runpane panes archive --pane pane --yes/),
    });
    expect(db.getSession('pane')?.archived).toBeFalsy();
    expect(db.getArchiveCleanupJobs()).toEqual([]);

    vi.mocked(services.archiveCleanupManager!.enqueue).mockImplementation(job => {
      progress.addTask(job.sessionId, job.sessionName, job.worktreeName, job.projectName, async () => undefined);
    });
    expect(await archive()).toMatchObject({ ok: true, archived: true, worktreeCleanup: 'completed' });
    expect(db.getSession('pane')?.archived).toBeTruthy();
  });

  it.each([
    ['has changes in a submodule', () => fs.writeFileSync(path.join(submodule(), 'draft.txt'), 'draft'), 'The git submodule lib in it has uncommitted changes.'],
    ['has a commit in a submodule that is on no remote', () => { git(submodule(), 'commit', '-q', '--allow-empty', '-m', 'only here'); }, 'Pane can\'t find the latest commits of the git submodule lib in it on a remote.'],
    ['has a stash in a submodule', () => { const lib = submodule(); fs.writeFileSync(path.join(lib, 'draft.txt'), 'draft'); git(lib, 'stash', '-q', '-u'); }, 'Pane can\'t find the latest commits of the git submodule lib in it on a remote.'],
    ['has such a commit in a submodule whose folder was removed', () => { git(submodule(), 'commit', '-q', '--allow-empty', '-m', 'only here'); git(worktree, 'submodule', 'deinit', '-q', '-f', 'lib'); }, 'Pane can\'t find the latest commits of a git submodule that was set up in it on a remote.'],
    ['has a nested repository added by mistake', () => { git(worktree, 'init', '-q', 'nested'); git(path.join(worktree, 'nested'), 'commit', '-q', '--allow-empty', '-m', 'inner'); git(worktree, 'add', 'nested'); git(worktree, 'commit', '-qm', 'Add nested'); }, 'Pane can\'t find the latest commits of the git submodule nested in it on a remote.'],
    ['has an edit to a file git was told to skip', () => { fs.writeFileSync(path.join(worktree, 'settings.yml'), 'shared'); git(worktree, 'add', 'settings.yml'); git(worktree, 'commit', '-qm', 'Settings'); git(worktree, 'update-index', '--assume-unchanged', 'settings.yml'); fs.writeFileSync(path.join(worktree, 'settings.yml'), 'my settings'); }, 'settings.yml was edited, but git was told to skip it'],
    ['is in the middle of a rebase', () => pauseRebase(worktree), 'A rebase is in progress in it.'],
    ['has a worktree inside it with uncommitted changes', () => fs.writeFileSync(path.join(agentWorktree('-b', 'agent'), 'draft.txt'), 'draft'), 'Another git worktree inside it, .claude/worktrees/agent, has uncommitted changes.'],
    ['has a worktree inside it with commits that are on no branch', () => { git(agentWorktree('--detach'), 'commit', '-q', '--allow-empty', '-m', 'only here'); }, 'Another git worktree inside it, .claude/worktrees/agent, is deleted with it. Its latest commits are on no branch'],
    ['has a worktree inside it in the middle of a rebase', () => pauseRebase(agentWorktree('-b', 'agent')), 'Another git worktree inside it, .claude/worktrees/agent, is deleted with it. A rebase is in progress in it.'],
    // git hides .git on Windows, which refuses to overwrite a hidden file.
    ['is a folder git can\'t read', () => { fs.rmSync(path.join(worktree, '.git')); fs.writeFileSync(path.join(worktree, '.git'), 'gitdir: /nowhere'); }, 'Pane couldn\'t check it'],
  ])('keeps one that %s, says why, and archives it once that was read', async (_name, prepare, reason) => {
    prepare();
    expect(await registry.invoke('sessions:delete', ['pane'])).toMatchObject({ success: false, code: ARCHIVE_WOULD_LOSE_WORK, error: expect.stringContaining(reason) });
    expect(db.getSession('pane')?.archived).toBeFalsy();
    if (reason.startsWith('Pane couldn')) return;
    expect(await registry.invoke('sessions:delete', ['pane', { checked: true }])).toEqual({ success: true });
    expect(db.getSession('pane')?.archived).toBeTruthy();
  });

  it.each([
    ['whose submodule was never set up', () => undefined],
    ['with a skipped file that has Windows line endings and wasn\'t edited', () => { fs.writeFileSync(path.join(worktree, 'run.bat'), 'echo\r\n'); git(worktree, '-c', 'core.autocrlf=false', 'add', 'run.bat'); git(worktree, 'commit', '-qm', 'Script'); git(worktree, 'config', 'core.autocrlf', 'true'); git(worktree, 'update-index', '--skip-worktree', 'run.bat'); }],
    ['whose submodule has nothing of its own', () => { submodule(); }],
    ['with a submodule .gitmodules doesn\'t name, never set up', () => { git(worktree, 'rm', '-q', '--cached', '.gitmodules'); fs.rmSync(path.join(worktree, '.gitmodules')); git(worktree, 'commit', '-qm', 'Forget .gitmodules'); }],
    ['whose commits are on no branch', () => { git(worktree, 'checkout', '-q', '--detach'); commit('only here'); }],
    ['with a worktree inside it whose commits are on a branch', () => { git(agentWorktree('-b', 'agent'), 'commit', '-q', '--allow-empty', '-m', 'kept by its branch'); }],
  ])('archives one %s without asking', async (_name, prepare) => {
    prepare();
    expect(await registry.invoke('sessions:delete', ['pane'])).toEqual({ success: true });
    expect(db.getSession('pane')?.archived).toBeTruthy();
  });

  it('checks with an older git too, such as the 2.25 of Ubuntu 20.04', async () => {
    const { commandRunner } = manager.getProjectContext('pane')!;
    // `worktree list -z` came with git 2.36. Before 2.31, `rev-parse` prints `--path-format` back instead of using it.
    const oldGit: Parameters<typeof workOnlyHere>[1] = {
      wslContext: commandRunner.wslContext,
      execFile: async (file, args, cwd, options) => {
        if (args[0] === 'worktree' && args.includes('-z')) throw new Error('error: unknown switch `z\'');
        const unknown = args.filter(arg => arg.startsWith('--path-format'));
        const answer = await commandRunner.execFile(file, args.filter(arg => !unknown.includes(arg)), cwd, options);
        return { ...answer, stdout: [...unknown, answer.stdout].join('\n') };
      },
    };
    expect(await workOnlyHere(worktree, oldGit)).toBeUndefined();
    await checkout.rememberCheckout(repo, worktree, 'pane', oldGit);
    expect(await checkout.rememberedCheckout(repo, 'pane', oldGit)).toEqual({ branch: 'feature', commit: git(worktree, 'rev-parse', 'HEAD') });
    pauseRebase(worktree);
    expect(await workOnlyHere(worktree, oldGit)).toContain('A rebase is in progress in it.');
  });
});

describe('programs running near an archived worktree', { timeout: 60_000 }, () => {
  // Windows won't delete a folder that a program works in, so the archive can't finish there.
  it.skipIf(process.platform === 'win32').each(['durable', 'in-memory'] as const)('lists the ones working in it and stops none (%s cleanup)', async cleanup => {
    const progress = new ArchiveProgressManager();
    const archiveCleanupManager = cleanup === 'durable' ? new ArchiveCleanupManager(db, manager, progress) : undefined;
    const runCommandManager = { getArchiveProcessPids: () => [], stopRunCommands: async () => undefined, retireRunCommandsForArchive: async () => undefined };
    const configManager = new ConfigManager();
    setPaneRuntime({ eventSink: { send: () => undefined }, getConfigManager: () => configManager, getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map() });
    // SAFETY: a whole archive of a Pane with no tabs uses only these services.
    const live = { ...services, configManager, archiveProgressManager: progress, archiveCleanupManager, runCommandManager, gitStatusManager: { clearSessionCache: () => undefined } } as AppServices;
    const registry = new PaneCommandRegistry();
    // SAFETY: registration only needs the IPC handle boundary; the test invokes through the real registry.
    registerSessionHandlers({ handle: vi.fn() } as never, live, registry);
    // SAFETY: Runpane handlers only need the registry for these commands.
    registerRunpaneHandlers({} as never, live, registry);
    const start = (cwd: string, ...args: string[]) => spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)', ...args], { cwd, stdio: 'ignore' });
    const working = start(worktree);
    const naming = start(root, path.join(worktree, 'server.js'));
    const exits = [working, naming].map(child => once(child, 'exit'));
    try {
      await Promise.all([working, naming].map(child => once(child, 'spawn')));
      expect(await registry.invoke('runpane:panes:archive', [{ paneId: 'pane', dryRun: true }]))
        .toMatchObject({ wouldArchive: true, strayProcesses: [{ pid: working.pid, cwd: worktree }] });

      expect(await registry.invoke('runpane:panes:archive', [{ paneId: 'pane' }])).toMatchObject({ archived: true, worktreeCleanup: 'completed' });
      expect(fs.existsSync(worktree)).toBe(false);
      for (const child of [working, naming]) expect([child.exitCode, child.signalCode]).toEqual([null, null]);
    } finally {
      working.kill('SIGKILL');
      naming.kill('SIGKILL');
      await Promise.all(exits);
      await archiveCleanupManager?.stop();
      resetPaneRuntimeForTests();
    }
  });
});

describe('restoring an archived Pane', { timeout: 30_000 }, () => {
  const archive = async () => { expect(await registry.invoke('sessions:delete', ['pane'])).toMatchObject({ success: true }); };
  /** What the cleanup does later: the folder goes, git's record of it too, and its job is done, which Restore waits for. */
  const remove = () => {
    git(repo, 'worktree', 'remove', '--force', worktree);
    for (const job of db.getArchiveCleanupJobs()) db.saveArchiveCleanupJob({ ...job, status: 'completed' });
  };
  const kept = () => git(repo, 'for-each-ref', '--format=%(objectname)', 'refs/pane/');

  it.each([
    ['a branch that isn\'t named like its folder', () => git(worktree, 'checkout', '-q', '-b', 'feat/login'), () => undefined, 'feat/login'],
    ['a branch the agent renamed', () => git(worktree, 'branch', '-m', 'renamed'), () => undefined, 'renamed'],
    ['a branch deleted since', () => git(worktree, 'checkout', '-q', '-b', 'feat/login'), () => { git(repo, 'branch', '-D', 'feat/login'); git(repo, 'gc', '-q', '--prune=now'); }, 'feat/login'],
    ['no branch, while the one named like its folder is in use elsewhere', () => git(worktree, 'checkout', '-q', '--detach'), () => { git(repo, 'worktree', 'add', '-q', path.join(root, 'elsewhere'), 'feature'); git(repo, 'gc', '-q', '--prune=now'); }, ''],
  ])('brings it back on %s, with its commits', async (_name, prepare, since, branch) => {
    prepare();
    const head = commit('the work');
    await archive();
    remove();
    since();
    expect(await registry.invoke('sessions:restore', ['pane'])).toEqual({ success: true });
    expect(git(worktree, 'branch', '--show-current')).toBe(branch);
    expect(git(worktree, 'rev-parse', 'HEAD')).toBe(head);
    expect(kept()).toBe('');
  });

  it('remembers the branch of a Pane whose drive is unplugged when it is archived', async () => {
    git(worktree, 'branch', '-m', 'renamed');
    const head = commit('the work');
    const drive = path.dirname(worktree);
    fs.renameSync(drive, `${drive}.away`);
    await archive();
    expect(git(repo, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/pane/')).toBe(`refs/pane/archived/pane/heads/renamed ${head}`);
  });

  it('keeps commits that a new branch by the old name doesn\'t have, and says so', async () => {
    const head = commit('the work');
    await archive();
    remove();
    git(repo, 'branch', '-D', 'feature');
    git(repo, 'branch', 'feature');
    expect(await registry.invoke('sessions:restore', ['pane'])).toMatchObject({ success: true, data: { note: expect.stringContaining(head.slice(0, 10)) } });
    expect(kept()).toBe(head);

    // Archiving again would replace what Pane keeps, so it asks until the commit is somewhere else.
    expect(await registry.invoke('sessions:delete', ['pane'])).toMatchObject({ success: false, code: ARCHIVE_WOULD_LOSE_WORK, error: expect.stringContaining(`git branch <new name> ${head.slice(0, 10)}`) });
    expect(kept()).toBe(head);
    git(repo, 'branch', 'rescued', head);
    await archive();
    expect(kept()).toBe(git(worktree, 'rev-parse', 'HEAD'));
  });

  it('doesn\'t ask about a commit replaced after an archive that was refused', async () => {
    commit('first try');
    pauseRebase(worktree);
    expect(await registry.invoke('sessions:delete', ['pane'])).toMatchObject({ success: false, error: expect.stringContaining('A rebase is in progress') });
    expect(kept()).toBe('');
    git(worktree, 'rebase', '--continue');
    git(worktree, 'commit', '-q', '--amend', '--allow-empty', '-m', 'second try');
    await archive();
  });

  it('says that the commits are elsewhere when an older archive kept no branch and there is none by its name', async () => {
    git(worktree, 'branch', '-m', 'renamed');
    commit('the work');
    await archive();
    remove();
    git(repo, 'update-ref', '-d', 'refs/pane/archived/pane/heads/renamed');
    expect(await registry.invoke('sessions:restore', ['pane'])).toMatchObject({ success: true, data: { note: expect.stringContaining('there is no branch “feature”') } });
    expect(git(worktree, 'branch', '--show-current')).toBe('feature');
  });
});
