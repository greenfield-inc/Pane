import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { IpcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import type { GitDiffManager } from '../services/gitDiffManager';
import { GitStatusManager } from '../services/gitStatusManager';
import type { SessionManager } from '../services/sessionManager';
import { onFetch, recordFetchHead } from '../services/worktreeBaseRefresh';
import type { WorktreeManager } from '../services/worktreeManager';
import type { CommandRunner } from '../utils/commandRunner';
import type { AppServices } from './types';
import { registerGitHandlers } from './git';

const PANE = 'pane';
const SIBLING = 'sibling';
const MAIN_CHECKOUT = 'main-checkout';
const SCAN_MS = 100;
const HEAD = 'a'.repeat(40);

let testNumber = 0;
const project = { id: 1, path: '/repo', name: 'Test' };
/** Commits a teammate has pushed, and how many of them a fetch has brought in. Every Pane is based on that branch. */
let pushed: number;
let fetched: number;
let stopListening: () => void;
/** The project refreshes that fetches have started. */
let projectRefreshes: Promise<void>[];
const sessions = [
  { id: MAIN_CHECKOUT, projectId: 1, name: 'main', worktreePath: '/repo', baseBranch: 'main', baseCommit: 'base', isMainRepo: true },
  { id: PANE, projectId: 1, name: 'pane', worktreePath: '/worktrees/pane', baseBranch: 'main', baseCommit: 'base' },
  { id: SIBLING, projectId: 1, name: 'sibling', worktreePath: '/worktrees/sibling', baseBranch: 'main', baseCommit: 'base' },
];

let manager: GitStatusManager;
let registry: PaneCommandRegistry;
let published: string[];

beforeEach(() => {
  vi.useFakeTimers();
  // A path of its own: Pane remembers for each project when it last announced a fetch.
  project.path = `/repo-${testNumber += 1}`;
  pushed = 0;
  fetched = 0;
  const git = async () => ({ output: 'ok' });
  const commandRunner = { wslContext: null, execAsync: async () => ({ stdout: ' M file.ts' }), execFile: async (_program: string, args: string[]) => ({ stdout: args.join(' ') === 'rev-parse --verify HEAD' ? HEAD : '' }) };
  // SAFETY: The handlers and the status scan read only these members.
  const sessionManager = {
    getSession: (id: string) => sessions.find(session => session.id === id),
    getAllSessions: async () => sessions,
    getProjectForSession: () => project,
    getProjectContext: () => ({ project, commandRunner }),
    addSessionOutput: vi.fn(),
  } as SessionManager;
  // SAFETY: As above; every git command succeeds at once, so only the status refresh can take time.
  const worktreeManager = {
    gitPull: git, gitPush: git, gitFetch: async () => { fetched = pushed; return git(); }, gitStash: git, gitStashPop: git, gitStageAllAndCommit: git, setUpstream: git,
    gitSoftReset: async () => ({ previousCommitMessage: 'undone' }),
    getSessionComparisonBranch: async () => 'main',
  } as WorktreeManager;
  // SAFETY: The status scan does not use the diff manager.
  const gitDiffManager = {} as GitDiffManager;
  manager = new GitStatusManager(sessionManager, worktreeManager, gitDiffManager, undefined, undefined, {
    fastCheckWorkingDirectory: async () => {
      await new Promise(resolve => setTimeout(resolve, SCAN_MS));
      return { hasModified: true, hasStaged: false, hasUntracked: false, hasConflicts: false, head: HEAD };
    },
    fastGetAheadBehind: async () => ({ ahead: 0, behind: fetched }),
    fastGetDiffStats: async () => ({ filesChanged: 1, additions: 1, deletions: 0 }),
  });
  published = [];
  manager.on('git-status-updated', (sessionId: string) => published.push(sessionId));

  // As main/src/daemon/bootstrap.ts does.
  projectRefreshes = [];
  stopListening = onFetch(path => { projectRefreshes.push(manager.refreshProjectAfterFetch(path)); });

  registry = new PaneCommandRegistry();
  // SAFETY: These handlers use no other service.
  const services = {
    sessionManager, worktreeManager, gitDiffManager, gitStatusManager: manager, configManager: { getConfig: () => ({}) },
  } as AppServices;
  // SAFETY: Registration only uses IpcMain.handle.
  registerGitHandlers({ handle: vi.fn() } as IpcMain, services, registry);
});

afterEach(() => {
  stopListening();
  manager.stopPolling();
  vi.useRealTimers();
});

/** Starts the action and lets everything that takes no time happen: git answers at once, a status scan does not. */
async function press(channel: string, sessionId: string, ...args: string[]) {
  const answers: unknown[] = [];
  void registry.invoke(channel, [sessionId, ...args]).then(answer => answers.push(answer));
  await vi.advanceTimersByTimeAsync(0);
  return answers;
}

/** Half a second on the fake clock. A project refresh also reads git's files, which that clock does not wait for. */
async function halfASecond() {
  await vi.advanceTimersByTimeAsync(500);
  await Promise.all(projectRefreshes);
}

describe('a git action whose command has finished', () => {
  it.each([
    ['sessions:git-commit', 'message'],
    ['sessions:git-stage-and-commit', 'message'],
    ['sessions:git-fetch'],
    ['sessions:git-pull'],
    ['sessions:git-push'],
    ['sessions:git-stash'],
    ['sessions:set-upstream', 'origin/pane'],
  ])('%s answers without waiting for the status, which follows within half a second', async (channel, ...args) => {
    const answers = await press(channel, PANE, ...args);

    expect(answers).toMatchObject([{ success: true }]);
    expect(published).toEqual([]);

    await halfASecond();
    // A fetch also brings the project's other Panes up to date.
    expect(published.filter(id => id === PANE)).toEqual([PANE]);
    expect(manager.getCachedStatus(PANE)?.status).toMatchObject({ state: 'modified', filesChanged: 1 });
  });

  it.each(['sessions:git-pull', 'sessions:git-push'])('%s in the main checkout refreshes it now and the other Panes after the debounce', async channel => {
    const answers = await press(channel, MAIN_CHECKOUT);
    expect(answers).toMatchObject([{ success: true }]);

    await halfASecond();
    expect(published).toEqual([MAIN_CHECKOUT]);

    await vi.advanceTimersByTimeAsync(2000);
    expect(published).toEqual([MAIN_CHECKOUT, PANE, SIBLING]);
  });
});

it.each(['sessions:git-soft-reset', 'sessions:git-stash-pop'])('%s answers only once the status is current, so a second press cannot repeat it', async channel => {
  const answers = await press(channel, PANE);
  await vi.advanceTimersByTimeAsync(1900);
  expect(answers).toEqual([]);
  expect(manager.getCachedStatus(PANE)).toBeNull();

  await vi.advanceTimersByTimeAsync(300);
  expect(answers).toMatchObject([{ success: true }]);
  expect(manager.getCachedStatus(PANE)?.status.state).toBe('modified');
});

describe('Fetch while the project refresh it causes is running', () => {
  const behind = () => sessions.map(({ id }) => manager.getCachedStatus(id)?.status.behind);

  async function loadEveryPane() {
    const loaded = Promise.all(sessions.map(({ id }) => manager.getGitStatus(id)));
    await vi.advanceTimersByTimeAsync(SCAN_MS);
    await loaded;
  }

  it('answers a status read that was already waiting with the new behind count', async () => {
    await loadEveryPane();
    const read = registry.invoke('sessions:get-git-status', [PANE]);
    await vi.advanceTimersByTimeAsync(2000 + SCAN_MS / 2); // The read's debounce is over and its scan is running.
    pushed = 1;

    expect(await press('sessions:git-fetch', PANE)).toMatchObject([{ success: true }]);
    await halfASecond();

    expect(await read).toMatchObject({ success: true, gitStatus: { behind: 1 } });
    expect(behind()).toEqual([1, 1, 1]);
  });

  it('brings every Pane up to date when a teammate pushes between two quick Fetches', async () => {
    await loadEveryPane();
    pushed = 1;
    await press('sessions:git-fetch', PANE);
    await halfASecond();
    expect(behind()).toEqual([1, 1, 1]);

    pushed = 2;
    await press('sessions:git-fetch', PANE);
    await halfASecond();
    expect(behind()).toEqual([2, 2, 2]);
  });

  it('announces a burst of fetches the file watcher sees once', async () => {
    const heard: string[] = [];
    const stopHearing = onFetch(path => heard.push(path));
    const directory = mkdtempSync(join(tmpdir(), 'pane-fetch-burst-'));
    try {
      const fetchHead = join(directory, 'FETCH_HEAD');
      writeFileSync(fetchHead, "1234567\t\tbranch 'main' of https://example.test/team/repo\n");
      // SAFETY: Reading a FETCH_HEAD only asks git for the remotes.
      const runner = { execFile: async () => ({ stdout: 'origin\thttps://example.test/team/repo.git (fetch)' }) } as CommandRunner;
      for (let i = 0; i < 5; i += 1) await recordFetchHead(project.path, fetchHead, runner);
      expect(heard).toEqual([project.path]);

      await vi.advanceTimersByTimeAsync(2000);
      await recordFetchHead(project.path, fetchHead, runner);
      expect(heard).toEqual([project.path, project.path]);
    } finally {
      stopHearing();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
