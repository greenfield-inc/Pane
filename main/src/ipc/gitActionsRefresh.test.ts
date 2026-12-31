import type { IpcMain } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import type { GitDiffManager } from '../services/gitDiffManager';
import { GitStatusManager } from '../services/gitStatusManager';
import type { SessionManager } from '../services/sessionManager';
import type { WorktreeManager } from '../services/worktreeManager';
import type { AppServices } from './types';
import { registerGitHandlers } from './git';

const PANE = 'pane';
const SIBLING = 'sibling';
const MAIN_CHECKOUT = 'main-checkout';
const SCAN_MS = 100;

const project = { id: 1, path: '/repo', name: 'Test' };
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
  const git = async () => ({ output: 'ok' });
  const commandRunner = { wslContext: null, execAsync: async () => ({ stdout: ' M file.ts' }), execFile: async () => ({ stdout: '' }) };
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
    gitPull: git, gitPush: git, gitFetch: git, gitStash: git, gitStashPop: git, gitStageAllAndCommit: git, setUpstream: git,
    gitSoftReset: async () => ({ previousCommitMessage: 'undone' }),
    getSessionComparisonBranch: async () => 'main',
  } as WorktreeManager;
  // SAFETY: The status scan does not use the diff manager.
  const gitDiffManager = {} as GitDiffManager;
  manager = new GitStatusManager(sessionManager, worktreeManager, gitDiffManager, undefined, undefined, {
    fastCheckWorkingDirectory: async () => {
      await new Promise(resolve => setTimeout(resolve, SCAN_MS));
      return { hasModified: true, hasStaged: false, hasUntracked: false, hasConflicts: false };
    },
    fastGetAheadBehind: async () => ({ ahead: 0, behind: 0 }),
    fastGetDiffStats: async () => ({ filesChanged: 1, additions: 1, deletions: 0 }),
  });
  published = [];
  manager.on('git-status-updated', (sessionId: string) => published.push(sessionId));

  registry = new PaneCommandRegistry();
  // SAFETY: These handlers use no other service.
  const services = {
    sessionManager, worktreeManager, gitDiffManager, gitStatusManager: manager, configManager: { getConfig: () => ({}) },
  } as AppServices;
  // SAFETY: Registration only uses IpcMain.handle.
  registerGitHandlers({ handle: vi.fn() } as IpcMain, services, registry);
});

afterEach(() => {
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

    await vi.advanceTimersByTimeAsync(500);
    expect(published).toEqual([PANE]);
    expect(manager.getCachedStatus(PANE)?.status).toMatchObject({ state: 'modified', filesChanged: 1 });
  });

  it.each(['sessions:git-pull', 'sessions:git-push'])('%s in the main checkout refreshes it now and the other Panes after the debounce', async channel => {
    const answers = await press(channel, MAIN_CHECKOUT);
    expect(answers).toMatchObject([{ success: true }]);

    await vi.advanceTimersByTimeAsync(500);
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
