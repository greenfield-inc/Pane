import * as baseRefresh from '../worktreeBaseRefresh';
import os from 'os';
import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import { GitStatusManager } from '../gitStatusManager';
import type { fastCheckWorkingDirectory as fastCheckWorkingDirectoryImpl, fastGetAheadBehind as fastGetAheadBehindImpl, fastGetDiffStats as fastGetDiffStatsImpl } from '../gitPlumbingCommands';
import type { SessionManager } from '../sessionManager';
import type { WorktreeManager } from '../worktreeManager';
import type { GitDiffManager } from '../gitDiffManager';
import type { Logger } from '../../utils/logger';
import type { Session } from '../../types/session';
import type { GitStatus } from '../../../../shared/types/session';
import type { GitIndexStatus } from '../gitPlumbingCommands';
import type { CommandRunner } from '../../utils/commandRunner';
import type { DatabaseService } from '../../database/database';

// Type for accessing private members in tests
interface GitStatusManagerPrivates {
  fetchGitStatus(sessionId: string): Promise<GitStatus | null>;
  fetchPrForSession(
    branchName: string,
    projectPath: string,
    commandRunner: CommandRunner
  ): Promise<{ prNumber?: number; prUrl?: string; prTitle?: string; prState?: string; prIsDraft?: boolean; prBody?: string }>;
  updateCache(sessionId: string, status: GitStatus): GitStatus;
  executeWithLimit<T>(operation: () => Promise<T>): Promise<T>;
  cache: Record<string, { status: GitStatus; lastChecked: number }>;
  prCache: Map<string, { fetchedAt: number }>;
  activeSessionId: string | null;
}

function managerPrivates(manager: GitStatusManager): GitStatusManagerPrivates {
  // SAFETY: These tests intentionally exercise GitStatusManager's private state;
  // the interface above mirrors only the members used by this test suite.
  return manager as GitStatusManagerPrivates;
}

function partialMock<Contract>(implementation: Partial<Contract>): Contract {
  // SAFETY: Tests supply the subset invoked by each scenario, and Vitest fails
  // immediately if the subject reaches an unstubbed contract member.
  return implementation as Contract;
}

function requireValue<Value>(value: Value | null | undefined): Value {
  if (value === null || value === undefined) {
    throw new Error('Expected test subject to return a value');
  }
  return value;
}

const fastCheckWorkingDirectory = vi.fn<typeof fastCheckWorkingDirectoryImpl>();
const fastGetAheadBehind = vi.fn<typeof fastGetAheadBehindImpl>();
const fastGetDiffStats = vi.fn<typeof fastGetDiffStatsImpl>();

const mockSession = {
  id: 'test-session',
  worktreePath: '/test/worktree',
  archived: false,
  projectId: 1,
};

const mockProject = {
  id: 1,
  path: '/test/project',
};

const projectGitOutput = vi.fn<(command: string, cwd: string) => string>();
const projectGithubCommand = vi.fn<CommandRunner['execFile']>();

const mockProjectContext = {
  project: mockProject,
  pathResolver: {},
  commandRunner: { execAsync: vi.fn<CommandRunner['execAsync']>(), execFile: vi.fn<CommandRunner['execFile']>(), wslContext: null },
};

const cleanIndexStatus: GitIndexStatus = {
  hasModified: false,
  hasStaged: false,
  hasUntracked: false,
  hasConflicts: false,
};

describe('GitStatusManager', () => {
  let gitStatusManager: GitStatusManager;
  let mockSessionManager: SessionManager;
  let mockWorktreeManager: WorktreeManager;
  let mockGitDiffManager: GitDiffManager;
  let mockLogger: Logger;
  let mockDatabaseService: Partial<Pick<
    DatabaseService,
    'getAllSessionGitStatusCache' |
    'saveSessionGitStatusCache' |
    'deleteSessionGitStatusCache' |
    'clearSessionGitStatusCache'
  >> & {
    getAllSessionGitStatusCache: Mock;
    saveSessionGitStatusCache: Mock;
    deleteSessionGitStatusCache: Mock;
    clearSessionGitStatusCache: Mock;
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockSessionManager = partialMock<SessionManager>({
      getSession: vi.fn().mockResolvedValue(mockSession),
      getProjectContext: vi.fn().mockReturnValue(mockProjectContext),
      getProjectForSession: vi.fn().mockReturnValue(mockProject),
      getAllSessions: vi.fn().mockResolvedValue([]),
    });

    mockWorktreeManager = partialMock<WorktreeManager>({
      getProjectMainBranch: vi.fn().mockResolvedValue('main'),
      getSessionComparisonBranch: vi.fn().mockResolvedValue('main'),
    });

    mockGitDiffManager = partialMock<GitDiffManager>({});

    mockLogger = partialMock<Logger>({
      info: vi.fn(),
      error: vi.fn(),
      warn: vi.fn(),
      debug: vi.fn(),
      verbose: vi.fn(),
    });

    mockDatabaseService = {
      getAllSessionGitStatusCache: vi.fn().mockReturnValue([]),
      saveSessionGitStatusCache: vi.fn(),
      deleteSessionGitStatusCache: vi.fn(),
      clearSessionGitStatusCache: vi.fn(),
    };

    gitStatusManager = new GitStatusManager(
      mockSessionManager,
      mockWorktreeManager,
      mockGitDiffManager,
      mockLogger,
      partialMock<DatabaseService>(mockDatabaseService),
      { fastCheckWorkingDirectory, fastGetAheadBehind, fastGetDiffStats },
    );

    // Default: no uncommitted changes, no ahead/behind
    vi.mocked(fastCheckWorkingDirectory).mockResolvedValue(cleanIndexStatus);
    vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 0, behind: 0 });
    vi.mocked(fastGetDiffStats).mockResolvedValue({ additions: 0, deletions: 0, filesChanged: 0 });

    mockProjectContext.commandRunner.execAsync.mockImplementation(async (command, cwd) => ({ stdout: projectGitOutput(command, cwd), stderr: '' }));
    mockProjectContext.commandRunner.execFile.mockImplementation(async (file, args, cwd, options) => (file === 'gh'
      ? projectGithubCommand(file, args, cwd, options)
      : { stdout: projectGitOutput([file, ...args].join(' '), cwd), stderr: '', exitCode: 0 }));
    // Git and GitHub CLI outputs have independent fixtures.
    vi.mocked(projectGitOutput).mockReturnValue('');
  });

  describe('fetchGitStatus via getGitStatus (cache miss scenarios)', () => {
    it('shares a cold status scan across simultaneous callers', async () => {
      const statuses = await Promise.all(Array.from({ length: 12 }, () => gitStatusManager.getGitStatus(mockSession.id)));
      expect(fastCheckWorkingDirectory).toHaveBeenCalledTimes(1);
      expect(statuses.every(status => status?.state === 'clean')).toBe(true);
    });

    it.each(['fetch', 'main'])('discards a %s comparison when the Pane leaves the cache', async source => {
      vi.mocked(mockSessionManager.getAllSessions).mockReturnValue([partialMock<Session>(mockSession)]);
      await gitStatusManager.getGitStatus(mockSession.id);
      fastGetAheadBehind.mockImplementationOnce(async () => {
        gitStatusManager.clearSessionCache(mockSession.id);
        return { ahead: 0, behind: 1 };
      });
      if (source === 'fetch') await gitStatusManager.refreshProjectAfterFetch(mockProject.path);
      else await gitStatusManager.updateProjectGitStatusAfterMainUpdate(mockProject.id);
      expect(gitStatusManager.getCachedStatus(mockSession.id)).toBeNull();
    });

    it('updates merge readiness when PR details arrive during the fetch comparison', async () => {
      vi.mocked(mockSessionManager.getAllSessions).mockReturnValue([partialMock<Session>(mockSession)]);
      fastGetAheadBehind.mockResolvedValueOnce({ ahead: 2, behind: 0 });
      expect((await gitStatusManager.getGitStatus(mockSession.id))?.isReadyToMerge).toBe(true);
      vi.mocked(projectGitOutput).mockReturnValue('feature-branch\n');
      projectGithubCommand.mockResolvedValue({
        stdout: JSON.stringify([{ number: 31, url: 'https://github.com/example/repo/pull/31', state: 'OPEN' }]), stderr: '', exitCode: 0,
      });
      fastGetAheadBehind.mockImplementationOnce(async () => {
        await gitStatusManager.lookupPrForPane(mockSession.id);
        return { ahead: 2, behind: 1 };
      }).mockResolvedValue({ ahead: 2, behind: 1 });
      await gitStatusManager.refreshProjectAfterFetch(mockProject.path);
      expect(gitStatusManager.getCachedStatus(mockSession.id)?.status).toMatchObject({
        ahead: 2, behind: 1, state: 'diverged', isReadyToMerge: false, prNumber: 31,
      });
    });

    describe('after a fetch, for a Pane already scanned', () => {
      const scanned = 'a'.repeat(40);
      let headNow: string;

      /** One full scan, then a fetch that leaves the branch at `next`; returns the git commands the fetch cost. */
      async function fetchAfterScan(first: { ahead: number; behind: number; files?: Partial<GitIndexStatus> }, next: { ahead: number; behind: number }) {
        vi.mocked(mockSessionManager.getAllSessions).mockReturnValue([partialMock<Session>(mockSession)]);
        fastCheckWorkingDirectory.mockResolvedValue({ ...cleanIndexStatus, ...first.files, head: scanned });
        fastGetAheadBehind.mockResolvedValue({ ahead: first.ahead, behind: first.behind });
        projectGitOutput.mockImplementation(command => command.includes('rev-parse --verify HEAD') ? `${headNow}\n`
          : command.includes('--shortstat') ? ' 5 files changed, 20 insertions(+), 10 deletions(-)' : '');
        await gitStatusManager.getGitStatus(mockSession.id);
        fastCheckWorkingDirectory.mockClear();
        fastGetAheadBehind.mockResolvedValue(next);
        await gitStatusManager.refreshProjectAfterFetch(mockProject.path);
        return requireValue(gitStatusManager.getCachedStatus(mockSession.id)).status;
      }

      beforeEach(() => { headNow = scanned; });

      it.each<[string, Parameters<typeof fetchAfterScan>[0], number, Partial<GitStatus>]>([
        ['ahead becomes diverged and not ready', { ahead: 2, behind: 0 }, 3, { state: 'diverged', behind: 3, isReadyToMerge: false }],
        ['diverged becomes ahead and ready', { ahead: 2, behind: 3 }, 0, { state: 'ahead', behind: undefined, isReadyToMerge: true }],
        ['clean becomes behind', { ahead: 0, behind: 0 }, 4, { state: 'behind', behind: 4, isReadyToMerge: false }],
        ['behind becomes clean', { ahead: 0, behind: 4 }, 0, { state: 'clean', behind: undefined, isReadyToMerge: false }],
        ['modified gains behind', { ahead: 0, behind: 0, files: { hasModified: true } }, 1, { state: 'modified', behind: 1, secondaryStates: ['behind'] }],
        ['modified and ahead becomes diverged', { ahead: 1, behind: 0, files: { hasModified: true } }, 1, { state: 'diverged', secondaryStates: undefined }],
        ['untracked becomes behind', { ahead: 0, behind: 0, files: { hasUntracked: true } }, 1, { state: 'behind', secondaryStates: ['untracked'] }],
        ['untracked and ahead stays not ready', { ahead: 1, behind: 2, files: { hasUntracked: true } }, 0, { state: 'ahead', secondaryStates: ['untracked'], isReadyToMerge: false }],
        ['conflict stays a conflict', { ahead: 1, behind: 0, files: { hasConflicts: true } }, 1, { state: 'conflict', behind: 1 }],
      ])('updates in place when only the base moved: %s', async (_name, first, behind, expected) => {
        const status = await fetchAfterScan(first, { ahead: first.ahead, behind });
        expect(status).toMatchObject(expected);
        expect(status.ahead).toBe(first.ahead || undefined);
        expect(status.commitAdditions).toBe(first.ahead ? 20 : undefined);
        expect(fastCheckWorkingDirectory).not.toHaveBeenCalled();
        expect(mockDatabaseService.saveSessionGitStatusCache).toHaveBeenLastCalledWith(mockSession.id, status, expect.any(Number));
      });

      it('announces the update, and keeps updating in place on the next fetch', async () => {
        await fetchAfterScan({ ahead: 2, behind: 0 }, { ahead: 2, behind: 1 });
        fastGetAheadBehind.mockResolvedValue({ ahead: 2, behind: 5 });
        const updated = new Promise<GitStatus>(resolve => gitStatusManager.once('git-status-updated', (_id, status) => resolve(status)));
        await gitStatusManager.refreshProjectAfterFetch(mockProject.path);
        expect(await updated).toMatchObject({ state: 'diverged', behind: 5 });
        expect(fastCheckWorkingDirectory).not.toHaveBeenCalled();
      });

      it('writes and announces nothing when the fetch moved nothing', async () => {
        await fetchAfterScan({ ahead: 0, behind: 0 }, { ahead: 0, behind: 0 });
        expect(mockDatabaseService.saveSessionGitStatusCache).toHaveBeenCalledTimes(1);
        expect(fastCheckWorkingDirectory).not.toHaveBeenCalled();
      });

      it('scans everything when ahead moved, as when the base takes the Pane\'s commits', async () => {
        const status = await fetchAfterScan({ ahead: 2, behind: 0 }, { ahead: 0, behind: 1 });
        expect(fastCheckWorkingDirectory).toHaveBeenCalledTimes(1);
        expect(status).toMatchObject({ state: 'behind', behind: 1, isReadyToMerge: false });
        expect(status.totalCommits).toBeUndefined();
        expect(status.commitAdditions).toBeUndefined();
      });

      it.each([0, 1])('scans everything when HEAD moved but ahead did not, as after an amend (behind: %i)', async behind => {
        headNow = 'b'.repeat(40);
        await fetchAfterScan({ ahead: 2, behind: 0 }, { ahead: 2, behind });
        expect(fastCheckWorkingDirectory).toHaveBeenCalledTimes(1);
      });

      it('scans everything when the cached status did not come from a scan of a known commit', async () => {
        vi.mocked(mockSessionManager.getAllSessions).mockReturnValue([partialMock<Session>(mockSession)]);
        managerPrivates(gitStatusManager).cache[mockSession.id] = { status: { state: 'ahead', ahead: 2 }, lastChecked: 0 };
        fastGetAheadBehind.mockResolvedValue({ ahead: 2, behind: 1 });
        await gitStatusManager.refreshProjectAfterFetch(mockProject.path);
        expect(fastCheckWorkingDirectory).toHaveBeenCalledTimes(1);
      });

      it('replaces a scan that was running during the fetch, which may have counted against the old base', async () => {
        await fetchAfterScan({ ahead: 2, behind: 0 }, { ahead: 2, behind: 0 });
        let finishOld = (_status: GitIndexStatus): void => { throw new Error('Scan not started'); };
        fastCheckWorkingDirectory.mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
        const old = managerPrivates(gitStatusManager).fetchGitStatus(mockSession.id);
        await vi.waitFor(() => expect(fastCheckWorkingDirectory).toHaveBeenCalledTimes(1));
        fastGetAheadBehind.mockResolvedValue({ ahead: 2, behind: 1 });
        await gitStatusManager.refreshProjectAfterFetch(mockProject.path);
        finishOld({ ...cleanIndexStatus, head: scanned });
        expect(await old).toBeNull();
        expect(fastCheckWorkingDirectory).toHaveBeenCalledTimes(2);
        expect(gitStatusManager.getCachedStatus(mockSession.id)?.status.behind).toBe(1);
      });
    });

    it('keeps a newer working tree status when the fetch time arrives late', async () => {
      vi.mocked(mockSessionManager.getAllSessions).mockReturnValue([partialMock<Session>(mockSession)]);
      await gitStatusManager.getGitStatus(mockSession.id);
      const fetched = vi.spyOn(baseRefresh, 'lastBaseFetchedAt').mockImplementationOnce(async () => {
        gitStatusManager.clearSessionCache(mockSession.id);
        fastCheckWorkingDirectory.mockResolvedValueOnce({ ...cleanIndexStatus, hasModified: true });
        await gitStatusManager.getGitStatus(mockSession.id);
        return 1000;
      });
      try {
        await gitStatusManager.refreshProjectAfterFetch(mockProject.path);
        expect(gitStatusManager.getCachedStatus(mockSession.id)?.status.state).toBe('modified');
      } finally {
        fetched.mockRestore();
      }
    });

    it('bounds simultaneous comparisons after main changes', async () => {
      const sessions = Array.from({ length: 8 }, (_, i) => ({ ...mockSession, id: String(i) }));
      vi.mocked(mockSessionManager.getAllSessions).mockReturnValue(sessions.map(session => partialMock<Session>(session)));
      for (const session of sessions) await gitStatusManager.getGitStatus(session.id);
      let peak = 0;
      let active = 0;
      fastGetAheadBehind.mockImplementation(async () => {
        peak = Math.max(peak, ++active);
        await new Promise(resolve => setImmediate(resolve));
        active--;
        return { ahead: 0, behind: 1 };
      });
      await gitStatusManager.updateProjectGitStatusAfterMainUpdate(1);
      expect(peak).toBeLessThanOrEqual(3);
      for (const session of sessions) expect(gitStatusManager.getCachedStatus(session.id)?.status.behind).toBe(1);
    });

    it('reuses both clean-tree probes when the branch moves', async () => {
      await gitStatusManager.getGitStatus(mockSession.id);
      vi.clearAllMocks();
      fastGetAheadBehind.mockResolvedValue({ ahead: 1, behind: 0 });
      const status = await gitStatusManager.refreshSessionGitStatus(mockSession.id);
      gitStatusManager.stopPolling();
      expect(status?.state).toBe('ahead');
      expect.soft(fastCheckWorkingDirectory).toHaveBeenCalledTimes(1);
      expect.soft(fastGetAheadBehind).toHaveBeenCalledTimes(1);
      expect(mockProjectContext.commandRunner.execFile).toHaveBeenCalledWith(
        'git', expect.arrayContaining(['diff', '--shortstat']), mockSession.worktreePath,
        expect.objectContaining({ env: expect.objectContaining({ GIT_OPTIONAL_LOCKS: '0' }) }),
      );
    });

    it.each([
      ['getGitStatus', 'cancelSessionGitStatus'],
      ['refreshSessionGitStatus', 'clearSessionCache'],
    ] as const)('lets a retry replace a cancelled %s scan after %s', async (start, cancel) => {
      vi.useFakeTimers();
      try {
        const id = mockSession.id;
        let finishOld = () => {};
        let finishRetry = () => {};
        fastCheckWorkingDirectory
          .mockReturnValueOnce(new Promise(resolve => { finishOld = () => resolve(cleanIndexStatus); }))
          .mockReturnValueOnce(new Promise(resolve => { finishRetry = () => resolve(cleanIndexStatus); }));
        const old = gitStatusManager[start](id);
        await vi.advanceTimersByTimeAsync(2_000);
        gitStatusManager[cancel](id);
        const retry = gitStatusManager.getGitStatus(id);
        await vi.advanceTimersByTimeAsync(0);
        finishOld();
        expect(await old).toBeNull();
        const joined = gitStatusManager.getGitStatus(id);
        finishRetry();
        const result = await retry;
        expect(result?.state).toBe('clean');
        expect(await joined).toBe(result);
        expect(fastCheckWorkingDirectory).toHaveBeenCalledTimes(2);
      } finally {
        gitStatusManager.stopPolling();
        vi.useRealTimers();
      }
    });

    it('discards a status read cancelled while Git is running', async () => {
      let finish = (_status: GitIndexStatus): void => { throw new Error('Git not started'); };
      fastCheckWorkingDirectory.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
      const pending = managerPrivates(gitStatusManager).fetchGitStatus('test-session');
      await new Promise(resolve => setImmediate(resolve));
      gitStatusManager.cancelSessionGitStatus('test-session');
      finish(cleanIndexStatus);

      expect(await pending).toBeNull();
      expect(mockDatabaseService.saveSessionGitStatusCache).not.toHaveBeenCalled();
    });

    it('skips home-directory scans on initial load and focus refresh', async () => {
      vi.mocked(mockSessionManager.getSession).mockResolvedValue(partialMock<Session>({
        ...mockSession, worktreePath: os.homedir(),
      }));
      const initial = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');
      expect(initial?.state).toBe('unknown');
      managerPrivates(gitStatusManager).updateCache('test-session', { state: 'clean' });
      const refreshed = await gitStatusManager.refreshSessionGitStatus('test-session');
      expect(refreshed?.state).toBe('unknown');
      expect(fastCheckWorkingDirectory).not.toHaveBeenCalled();
      expect(projectGitOutput).not.toHaveBeenCalled();
      gitStatusManager.stopPolling();
    });

    it('settles a refresh that a later refresh superseded during the debounce', async () => {
      vi.useFakeTimers();
      try {
        const superseded = gitStatusManager.refreshSessionGitStatus('test-session');
        const latest = gitStatusManager.refreshSessionGitStatus('test-session');
        await vi.advanceTimersByTimeAsync(2_000);

        const [first, second] = await Promise.all([superseded, latest]);
        expect(first?.state).toBe('clean');
        expect(second).toBe(first);
        expect(fastCheckWorkingDirectory).toHaveBeenCalledTimes(1);
      } finally {
        gitStatusManager.stopPolling();
        vi.useRealTimers();
      }
    });

    it('waits for a slow refresh instead of discarding its result', async () => {
      vi.useFakeTimers();
      try {
        let finishScan = () => {};
        fastCheckWorkingDirectory.mockReturnValueOnce(new Promise(resolve => {
          finishScan = () => resolve({ ...cleanIndexStatus, hasModified: true });
        }));
        fastGetDiffStats.mockResolvedValueOnce({ additions: 2, deletions: 1, filesChanged: 1 });
        const slow = gitStatusManager.refreshSessionGitStatus('test-session');
        await vi.advanceTimersByTimeAsync(2_000);

        const next = gitStatusManager.refreshSessionGitStatus('test-session');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(fastCheckWorkingDirectory).toHaveBeenCalledTimes(1);

        fastCheckWorkingDirectory.mockResolvedValue({ ...cleanIndexStatus, hasModified: true });
        fastGetDiffStats.mockResolvedValue({ additions: 9, deletions: 3, filesChanged: 2 });
        finishScan();
        expect(await slow).toMatchObject({ state: 'modified', additions: 2 });
        expect(await next).toMatchObject({ state: 'modified', additions: 9 });
      } finally {
        gitStatusManager.stopPolling();
        vi.useRealTimers();
      }
    });

    it('updates counts and conflicts while the worktree stays dirty', async () => {
      vi.useFakeTimers();
      try {
        fastCheckWorkingDirectory.mockResolvedValue({ ...cleanIndexStatus, hasModified: true });
        fastGetDiffStats.mockResolvedValue({ additions: 2, deletions: 1, filesChanged: 1 });
        const initial = gitStatusManager.refreshSessionGitStatus('test-session');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(await initial).toMatchObject({ state: 'modified', additions: 2 });

        fastCheckWorkingDirectory.mockResolvedValue({ ...cleanIndexStatus, hasModified: true, hasConflicts: true });
        fastGetDiffStats.mockResolvedValue({ additions: 9, deletions: 3, filesChanged: 2 });
        const updated = gitStatusManager.refreshSessionGitStatus('test-session');
        await vi.advanceTimersByTimeAsync(2_000);
        expect(await updated).toMatchObject({ state: 'conflict', additions: 9, deletions: 3, filesChanged: 2 });
      } finally {
        gitStatusManager.stopPolling();
        vi.useRealTimers();
      }
    });

    it('returns clean state when no changes, no ahead/behind, no untracked', async () => {
      vi.mocked(fastCheckWorkingDirectory).mockResolvedValue(cleanIndexStatus);
      vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 0, behind: 0 });

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(status).not.toBeNull();
      expect(requireValue(status).state).toBe('clean');
      expect(requireValue(status).ahead).toBeUndefined();
      expect(requireValue(status).behind).toBeUndefined();
      expect(requireValue(status).hasUncommittedChanges).toBe(false);
      expect(requireValue(status).hasUntrackedFiles).toBe(false);
    });

    it('returns modified state when uncommitted changes exist', async () => {
      vi.mocked(fastCheckWorkingDirectory).mockResolvedValue({
        hasModified: true,
        hasStaged: false,
        hasUntracked: false,
        hasConflicts: false,
      });
      vi.mocked(fastGetDiffStats).mockResolvedValue({ additions: 15, deletions: 5, filesChanged: 3 });
      vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 0, behind: 0 });

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(requireValue(status).state).toBe('modified');
      expect(requireValue(status).hasUncommittedChanges).toBe(true);
      expect(requireValue(status).filesChanged).toBe(3);
      expect(requireValue(status).additions).toBe(15);
      expect(requireValue(status).deletions).toBe(5);
    });

    it('returns ahead state when commits ahead of main', async () => {
      vi.mocked(fastCheckWorkingDirectory).mockResolvedValue(cleanIndexStatus);
      vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 3, behind: 0 });
      vi.mocked(projectGitOutput).mockImplementation((cmd: string) => {
        if (cmd.includes('diff --shortstat')) {
          return ' 5 files changed, 20 insertions(+), 10 deletions(-)';
        }
        return '';
      });

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(requireValue(status).state).toBe('ahead');
      expect(requireValue(status).ahead).toBe(3);
      expect(requireValue(status).totalCommits).toBe(3);
      expect(requireValue(status).isReadyToMerge).toBe(true);
      expect(requireValue(status).commitFilesChanged).toBe(5);
      expect(requireValue(status).commitAdditions).toBe(20);
      expect(requireValue(status).commitDeletions).toBe(10);
      expect(projectGitOutput.mock.calls.some(([cmd]) => cmd.includes('rev-list --count'))).toBe(false);
    });

    it('returns behind state when commits behind main', async () => {
      vi.mocked(fastCheckWorkingDirectory).mockResolvedValue(cleanIndexStatus);
      vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 0, behind: 5 });

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(requireValue(status).state).toBe('behind');
      expect(requireValue(status).behind).toBe(5);
      expect(requireValue(status).ahead).toBeUndefined();
    });

    it('returns diverged state when both ahead and behind', async () => {
      vi.mocked(fastCheckWorkingDirectory).mockResolvedValue(cleanIndexStatus);
      vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 2, behind: 3 });
      vi.mocked(projectGitOutput).mockImplementation((cmd: string) => {
        if (cmd.includes('diff --shortstat')) {
          return ' 4 files changed, 15 insertions(+), 8 deletions(-)';
        }
        return '';
      });

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(requireValue(status).state).toBe('diverged');
      expect(requireValue(status).ahead).toBe(2);
      expect(requireValue(status).behind).toBe(3);
      expect(requireValue(status).totalCommits).toBe(2);
    });

    it('returns conflict state when merge conflicts exist', async () => {
      vi.mocked(fastCheckWorkingDirectory).mockResolvedValue({
        hasModified: false,
        hasStaged: false,
        hasUntracked: false,
        hasConflicts: true,
      });
      vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 0, behind: 0 });

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(requireValue(status).state).toBe('conflict');
    });

    it('returns untracked state when only untracked files exist', async () => {
      vi.mocked(fastCheckWorkingDirectory).mockResolvedValue({
        hasModified: false,
        hasStaged: false,
        hasUntracked: true,
        hasConflicts: false,
      });
      vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 0, behind: 0 });

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(requireValue(status).state).toBe('untracked');
      expect(requireValue(status).hasUntrackedFiles).toBe(true);
    });

    it('returns null when session is not found', async () => {
      vi.mocked(mockSessionManager.getSession).mockResolvedValue(null);

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(status).toBeNull();
    });

    it('sets modified as primary state and ahead as secondary when uncommitted changes and ahead', async () => {
      vi.mocked(fastCheckWorkingDirectory).mockResolvedValue({
        hasModified: true,
        hasStaged: false,
        hasUntracked: false,
        hasConflicts: false,
      });
      vi.mocked(fastGetDiffStats).mockResolvedValue({ additions: 5, deletions: 2, filesChanged: 2 });
      vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 2, behind: 0 });
      vi.mocked(projectGitOutput).mockImplementation((cmd: string) => {
        if (cmd.includes('diff --shortstat')) {
          return ' 3 files changed, 10 insertions(+), 5 deletions(-)';
        }
        return '';
      });

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(requireValue(status).state).toBe('modified');
      expect(requireValue(status).secondaryStates).toContain('ahead');
      expect(requireValue(status).totalCommits).toBe(2);
    });

    it('returns clean detached-like status without spawning redundant rev-list --count', async () => {
      vi.mocked(fastCheckWorkingDirectory).mockResolvedValue(cleanIndexStatus);
      vi.mocked(fastGetAheadBehind).mockResolvedValue({ ahead: 0, behind: 0 });

      const status = await managerPrivates(gitStatusManager).fetchGitStatus('test-session');

      expect(requireValue(status).state).toBe('clean');
      expect(requireValue(status).totalCommits).toBeUndefined();
      expect(projectGitOutput.mock.calls.some(([cmd]) => cmd.includes('rev-list --count'))).toBe(false);
    });
  });

  describe('caching', () => {
    it('returns cached status within TTL without re-fetching', async () => {
      const cachedStatus: GitStatus = { state: 'clean', lastChecked: new Date().toISOString() };
      managerPrivates(gitStatusManager).cache['test-session'] = {
        status: cachedStatus,
        lastChecked: Date.now(),
      };

      const fetchSpy = vi.spyOn(
        managerPrivates(gitStatusManager),
        'fetchGitStatus'
      );

      const result = await gitStatusManager.getGitStatus('test-session');

      expect(result).toEqual(cachedStatus);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('fetches fresh status after TTL has expired', async () => {
      const expiredStatus: GitStatus = { state: 'clean', lastChecked: new Date().toISOString() };
      managerPrivates(gitStatusManager).cache['test-session'] = {
        status: expiredStatus,
        lastChecked: Date.now() - 10000, // 10s ago — beyond the 5s TTL
      };

      const freshStatus: GitStatus = { state: 'modified', lastChecked: new Date().toISOString() };
      vi.spyOn(
        managerPrivates(gitStatusManager),
        'fetchGitStatus'
      ).mockResolvedValue(freshStatus);

      const result = await gitStatusManager.getGitStatus('test-session');

      expect(result).toEqual(freshStatus);
    });
  });

  describe('persistent cache', () => {
    it('hydrates cached statuses from the database on construction', () => {
      const cachedStatus: GitStatus = { state: 'ahead', ahead: 1, lastChecked: '2026-01-01T00:00:00.000Z' };
      mockDatabaseService.getAllSessionGitStatusCache.mockReturnValue([
        { sessionId: 'cached-session', gitStatus: cachedStatus, lastChecked: 1234 },
      ]);

      const manager = new GitStatusManager(
        mockSessionManager,
        mockWorktreeManager,
        mockGitDiffManager,
        mockLogger,
        partialMock<DatabaseService>(mockDatabaseService),
      );
      const privates = managerPrivates(manager);

      expect(privates.cache['cached-session']).toEqual({
        status: cachedStatus,
        lastChecked: 1234,
      });
    });

    it('persists successful cache updates', () => {
      const privates = managerPrivates(gitStatusManager);
      const status: GitStatus = { state: 'modified', hasUncommittedChanges: true };

      privates.updateCache('test-session', status);

      expect(mockDatabaseService.saveSessionGitStatusCache).toHaveBeenCalledWith(
        'test-session',
        status,
        expect.any(Number),
      );
    });

    it('preserves cached PR fields when local status refresh has no PR fields', () => {
      const privates = managerPrivates(gitStatusManager);
      privates.cache['test-session'] = {
        status: {
          state: 'ahead',
          ahead: 1,
          prNumber: 12,
          prUrl: 'https://github.com/example/repo/pull/12',
          prTitle: 'Ready review',
          prState: 'OPEN',
          prIsDraft: true,
          prBody: 'Body',
        },
        lastChecked: Date.now(),
      };

      const updated = privates.updateCache('test-session', {
        state: 'ahead',
        ahead: 2,
        commitAdditions: 20,
      });

      expect(updated).toMatchObject({
        state: 'ahead',
        ahead: 2,
        commitAdditions: 20,
        prNumber: 12,
        prUrl: 'https://github.com/example/repo/pull/12',
        prTitle: 'Ready review',
        prState: 'OPEN',
        prIsDraft: true,
        prBody: 'Body',
      });
      expect(mockDatabaseService.saveSessionGitStatusCache).toHaveBeenLastCalledWith(
        'test-session',
        expect.objectContaining({ prNumber: 12, ahead: 2 }),
        expect.any(Number),
      );
    });
  });

  describe('PR enrichment', () => {
    it('caches PR misses for 20 seconds', async () => {
      const privates = managerPrivates(gitStatusManager);
      const commandRunner = mockProjectContext.commandRunner;
      vi.mocked(commandRunner.execFile).mockResolvedValue({ stdout: '[]', stderr: '', exitCode: 0 });

      await privates.fetchPrForSession('feature-branch', mockProject.path, commandRunner);
      await privates.fetchPrForSession('feature-branch', mockProject.path, commandRunner);

      expect(commandRunner.execFile).toHaveBeenCalledTimes(1);

      privates.prCache.set(`${mockProject.path}:feature-branch`, { fetchedAt: Date.now() - 20_001 });

      await privates.fetchPrForSession('feature-branch', mockProject.path, commandRunner);

      expect(commandRunner.execFile).toHaveBeenCalledTimes(2);
    });

    it('passes the branch name to gh as one argument', async () => {
      const branch = 'feature$PANE_AUDIT_LITERAL"&branch';
      vi.mocked(mockProjectContext.commandRunner.execFile).mockResolvedValue({ stdout: '[]', stderr: '', exitCode: 0 });

      await managerPrivates(gitStatusManager).fetchPrForSession(branch, mockProject.path, mockProjectContext.commandRunner);

      expect(mockProjectContext.commandRunner.execFile).toHaveBeenCalledWith('gh', expect.arrayContaining(['--head', branch]), mockProject.path, { timeout: 5000 });
    });

    it('keeps PR hits cached longer than misses', async () => {
      const privates = managerPrivates(gitStatusManager);
      const commandRunner = mockProjectContext.commandRunner;
      vi.mocked(commandRunner.execFile).mockResolvedValue({
        stderr: '',
        exitCode: 0,
        stdout: JSON.stringify([{
          number: 12,
          url: 'https://github.com/example/repo/pull/12',
          title: 'Ready review',
          state: 'OPEN',
          isDraft: true,
          body: 'Body',
        }]),
      });

      await privates.fetchPrForSession('feature-branch', mockProject.path, commandRunner);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_001);
      const result = await privates.fetchPrForSession('feature-branch', mockProject.path, commandRunner);
      clock.mockRestore();

      expect(commandRunner.execFile).toHaveBeenCalledTimes(1);
      expect(commandRunner.execFile).toHaveBeenCalledWith(
        'gh',
        expect.arrayContaining([expect.stringContaining('isDraft')]),
        mockProject.path,
        { timeout: 5000 }
      );
      expect(result.prNumber).toBe(12);
      expect(result.prIsDraft).toBe(true);
    });

    it('does not attach an old closed PR to a long-lived branch that has moved past it', async () => {
      const privates = managerPrivates(gitStatusManager);
      const commandRunner = mockProjectContext.commandRunner;
      const oldPr = {
        stderr: '',
        exitCode: 0,
        stdout: JSON.stringify([{
          number: 3370,
          url: 'https://github.com/example/repo/pull/3370',
          title: 'Release/13.122.0',
          state: 'CLOSED',
          isDraft: false,
          body: '',
          headRefOid: 'old-develop',
        }]),
      };
      vi.mocked(commandRunner.execFile).mockImplementation(async (file, args) => {
        if (file === 'gh') return oldPr;
        if (args[0] === 'symbolic-ref') return { stdout: 'origin/main\n', stderr: '', exitCode: 0 };
        // develop is not old-develop or behind it: it has moved on.
        return { stdout: '', stderr: '', exitCode: 1 };
      });

      const result = await privates.fetchPrForSession('develop', mockProject.path, commandRunner);

      expect(result).toEqual({});
      expect(commandRunner.execFile).toHaveBeenCalledWith(
        'gh',
        expect.arrayContaining([expect.stringContaining('headRefOid')]),
        mockProject.path,
        { timeout: 5000 },
      );
      expect(commandRunner.execFile).toHaveBeenCalledWith(
        'git', ['merge-base', '--is-ancestor', 'refs/heads/develop', 'old-develop'],
        mockProject.path,
        { silent: true, okExitCodes: [1] },
      );
    });

    it('invalidates active-session PR misses when the app regains focus', async () => {
      const privates = managerPrivates(gitStatusManager);
      privates.activeSessionId = 'test-session';
      privates.prCache.set(`${mockProject.path}:feature-branch`, { fetchedAt: Date.now() });
      vi.mocked(projectGitOutput).mockReturnValue('feature-branch\n');
      const refreshSpy = vi
        .spyOn(gitStatusManager, 'refreshSessionGitStatus')
        .mockResolvedValue({ state: 'clean', lastChecked: new Date().toISOString() });

      gitStatusManager.handleVisibilityChange(false);

      await vi.waitFor(() => expect(refreshSpy).toHaveBeenCalledWith('test-session', false));
      expect(privates.prCache.has(`${mockProject.path}:feature-branch`)).toBe(false);
    });

    it('uses the checked-out git branch when enriching PR data', async () => {
      const privates = managerPrivates(gitStatusManager);
      privates.cache['test-session'] = {
        status: { state: 'ahead', lastChecked: new Date().toISOString() },
        lastChecked: Date.now(),
      };
      vi.mocked(mockSessionManager.getSession).mockResolvedValue({
        ...mockSession,
        worktreePath: '/test/worktrees/not-the-branch',
      });
      vi.mocked(projectGitOutput).mockReturnValue('real-feature-branch\n');
      projectGithubCommand.mockResolvedValue({
        stderr: '',
        exitCode: 0,
        stdout: JSON.stringify([{
          number: 12,
          url: 'https://github.com/example/repo/pull/12',
          title: 'Ready review',
          state: 'OPEN',
          isDraft: true,
          body: 'Body',
        }]),
      });

      const updated = new Promise<GitStatus>((resolve) => {
        gitStatusManager.once('git-status-updated', (_sessionId, status) => resolve(status));
      });
      void gitStatusManager.lookupPrForPane('test-session');
      const status = await updated;

      expect(projectGitOutput).toHaveBeenCalledWith(
        'git branch --show-current',
        '/test/worktrees/not-the-branch'
      );
      expect(mockProjectContext.commandRunner.execFile).toHaveBeenCalledWith(
        'gh',
        expect.arrayContaining(['--head', 'real-feature-branch']),
        mockProject.path,
        { timeout: 5000 }
      );
      expect(projectGithubCommand.mock.calls[0][1]).not.toContain('not-the-branch');
      expect(status.prNumber).toBe(12);
      expect(status.prUrl).toBe('https://github.com/example/repo/pull/12');
      expect(status.prIsDraft).toBe(true);
    });

    it('clears cached PR fields on a confirmed PR miss', async () => {
      const privates = managerPrivates(gitStatusManager);
      privates.cache['test-session'] = {
        status: {
          state: 'ahead',
          ahead: 1,
          prNumber: 12,
          prUrl: 'https://github.com/example/repo/pull/12',
          prTitle: 'Ready review',
          prState: 'OPEN',
          prIsDraft: true,
          prBody: 'Body',
        },
        lastChecked: Date.now(),
      };
      vi.mocked(projectGitOutput).mockReturnValue('feature-branch\n');
      projectGithubCommand.mockResolvedValue({ stdout: '[]', stderr: '' });

      const updated = new Promise<GitStatus>((resolve) => {
        gitStatusManager.once('git-status-updated', (_sessionId, status) => resolve(status));
      });
      void gitStatusManager.lookupPrForPane('test-session');
      const status = await updated;

      expect(status.prNumber).toBeUndefined();
      expect(status.prUrl).toBeUndefined();
      expect(status.prTitle).toBeUndefined();
      expect(status.prState).toBeUndefined();
      expect(status.prIsDraft).toBeUndefined();
      expect(status.prBody).toBeUndefined();
      expect(status.ahead).toBe(1);
      expect(mockDatabaseService.saveSessionGitStatusCache).toHaveBeenLastCalledWith(
        'test-session',
        expect.not.objectContaining({ prNumber: expect.any(Number) }),
        expect.any(Number),
      );
    });

    it('keeps cached PR fields when PR lookup fails', async () => {
      const privates = managerPrivates(gitStatusManager);
      const cachedStatus: GitStatus = {
        state: 'ahead',
        ahead: 1,
        prNumber: 12,
        prUrl: 'https://github.com/example/repo/pull/12',
        prTitle: 'Ready review',
        prState: 'OPEN',
        prIsDraft: true,
        prBody: 'Body',
      };
      privates.cache['test-session'] = {
        status: cachedStatus,
        lastChecked: Date.now(),
      };
      vi.mocked(projectGitOutput).mockReturnValue('feature-branch\n');
      projectGithubCommand.mockRejectedValue(new Error('gh unavailable'));

      await gitStatusManager.lookupPrForPane('test-session');

      expect(privates.cache['test-session'].status).toEqual(cachedStatus);
      expect(mockDatabaseService.saveSessionGitStatusCache).not.toHaveBeenCalled();
    });

    it('looks up a Pane PR on demand, even without a cached status, and returns gh failures', async () => {
      vi.mocked(projectGitOutput).mockReturnValue('feature-branch\n');
      projectGithubCommand.mockResolvedValue({
        stdout: JSON.stringify([{ number: 31, url: 'https://github.com/example/repo/pull/31', state: 'OPEN' }]),
        stderr: '',
      });

      await expect(gitStatusManager.lookupPrForPane('test-session')).resolves.toMatchObject({
        ok: true,
        pr: { prNumber: 31, prState: 'OPEN' },
      });

      gitStatusManager.invalidatePrCache();
      const failure = Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' });
      projectGithubCommand.mockRejectedValue(failure);
      await expect(gitStatusManager.lookupPrForPane('test-session')).resolves.toEqual({ ok: false, error: failure });
    });

    it('looks up distinct heads together, retaining an older open PR and caching a miss', async () => {
      vi.mocked(mockSessionManager.getSession).mockImplementation(id => partialMock<Session>({ ...mockSession, worktreePath: '/work/' + id }));
      projectGitOutput.mockImplementation((_, cwd) => cwd.endsWith('b') ? 'branch$two' : 'branch-one');
      projectGithubCommand.mockResolvedValue({ stderr: '', exitCode: 0, stdout: JSON.stringify({ data: { repository: {
        b0: { nodes: [{ number: 55, state: 'CLOSED' }, { number: 42, state: 'OPEN', url: 'https://github.com/acme/repo/pull/42', title: 'Title', body: 'Body', isDraft: true }] },
        b1: { nodes: [] },
      } } }) });

      const found = await gitStatusManager.lookupPrsForPanes(['a', 'b', 'c']);
      expect(found.get('a')).toEqual({ ok: true, pr: {
        prNumber: 42, prState: 'OPEN', prUrl: 'https://github.com/acme/repo/pull/42', prTitle: 'Title', prBody: 'Body', prIsDraft: true,
      } });
      expect(found.get('c')).toMatchObject({ ok: true, pr: { prNumber: 42 } });
      expect(found.get('b')).toEqual({ ok: true, pr: undefined });
      await gitStatusManager.lookupPrForPane('b');
      expect(projectGithubCommand).toHaveBeenCalledTimes(1);
      expect(projectGithubCommand.mock.calls[0][1]).toEqual(expect.arrayContaining(['b0=branch-one', 'b1=branch$two']));
    });

    it('batches startup lookups across staggered git checks and updates each Pane', async () => {
      vi.mocked(mockSessionManager.getSession).mockImplementation(id => partialMock<Session>({ ...mockSession, worktreePath: '/work/' + id }));
      fastGetAheadBehind.mockResolvedValue({ ahead: 1, behind: 0 });
      projectGitOutput.mockImplementation((cmd, cwd) => cmd.includes('branch --show-current') ? cwd.slice(6) : '');
      projectGithubCommand.mockResolvedValue({ stderr: '', exitCode: 0, stdout: JSON.stringify({ data: { repository: {
        b0: { nodes: [{ number: 11, state: 'OPEN' }] },
        b1: { nodes: [{ number: 12, state: 'OPEN' }] },
      } } }) });
      vi.useFakeTimers();
      try {
        await gitStatusManager.queueInitialLoad('one');
        await gitStatusManager.queueInitialLoad('two');
        await vi.runAllTimersAsync();
        await vi.waitFor(() => expect(gitStatusManager.getCachedStatus('two')?.status.prNumber).toBe(12));
        expect(gitStatusManager.getCachedStatus('one')?.status.prNumber).toBe(11);
        expect(projectGithubCommand).toHaveBeenCalledTimes(1);
      } finally {
        gitStatusManager.stopPolling();
        vi.useRealTimers();
      }
    });

    it('scans three Panes at a time at startup, in order, without waiting between them, and each once', async () => {
      const order: string[] = [];
      const finish = new Map<string, () => void>();
      vi.mocked(mockSessionManager.getSession).mockImplementation(id => partialMock<Session>({ ...mockSession, worktreePath: '/work/' + id }));
      fastCheckWorkingDirectory.mockImplementation(cwd => new Promise(resolve => {
        order.push(cwd.slice(6));
        finish.set(cwd.slice(6), () => resolve(cleanIndexStatus));
      }));
      vi.useFakeTimers();
      try {
        for (const id of ['1', '2', '3', '4', '5']) await gitStatusManager.queueInitialLoad(id);
        // Asked again while queued and while running: no second scan.
        await gitStatusManager.queueInitialLoad('1');
        await gitStatusManager.queueInitialLoad('5');
        await vi.advanceTimersByTimeAsync(0);
        expect(order).toEqual(['1', '2', '3']);
        finish.get('2')?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(order).toEqual(['1', '2', '3', '4']);
        for (const id of ['1', '3', '4']) finish.get(id)?.();
        await vi.advanceTimersByTimeAsync(0);
        finish.get('5')?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(order).toEqual(['1', '2', '3', '4', '5']);
        expect(gitStatusManager.getCachedStatus('5')?.status.state).toBe('clean');
      } finally {
        gitStatusManager.stopPolling();
        vi.useRealTimers();
      }
    });

    it('looks up each repository\'s PRs once, when its last startup scan ends, even if that scan fails', async () => {
      const finish = new Map<string, () => void>();
      vi.mocked(mockSessionManager.getProjectForSession).mockImplementation(id => partialMock<NonNullable<ReturnType<SessionManager['getProjectForSession']>>>({ ...mockProject, path: id.startsWith('a') ? '/a' : '/b' }));
      vi.mocked(mockSessionManager.getSession).mockImplementation(id => partialMock<Session>({ ...mockSession, worktreePath: '/work/' + id }));
      fastCheckWorkingDirectory.mockImplementation(cwd => new Promise((resolve, reject) => {
        finish.set(cwd.slice(6), () => cwd.endsWith('fails') ? reject(new Error('git broke')) : resolve(cleanIndexStatus));
      }));
      fastGetAheadBehind.mockResolvedValue({ ahead: 1, behind: 0 });
      const lookups = vi.spyOn(gitStatusManager, 'lookupPrsForPanes').mockResolvedValue(new Map());
      const settle = () => new Promise(resolve => setImmediate(resolve));
      for (const id of ['a1', 'b1', 'a2', 'a-fails']) await gitStatusManager.queueInitialLoad(id);
      await settle();
      finish.get('a2')?.();
      await settle();
      finish.get('b1')?.();
      await settle();
      expect(lookups.mock.calls).toEqual([[['b1']]]);
      finish.get('a1')?.();
      await settle();
      expect(lookups).toHaveBeenCalledTimes(1);
      finish.get('a-fails')?.();
      await settle();
      expect(lookups.mock.calls).toEqual([[['b1']], [['a2', 'a1']]]);
      gitStatusManager.stopPolling();
    });

    it('announces the Panes read together as one batch, and marks their single events as part of it', async () => {
      vi.mocked(mockSessionManager.getSession).mockImplementation(id => partialMock<Session>({ ...mockSession, worktreePath: '/work/' + id }));
      projectGitOutput.mockReturnValue('');
      const batches: string[][] = [];
      const singles: Array<[string, boolean | undefined]> = [];
      gitStatusManager.on('git-status-updated-batch', (updates: Array<{ sessionId: string }>) => batches.push(updates.map(update => update.sessionId)));
      gitStatusManager.on('git-status-updated', (id: string, _status: GitStatus, inBatch?: boolean) => singles.push([id, inBatch]));
      vi.useFakeTimers();
      try {
        await Promise.all([gitStatusManager.queueInitialLoad('one'), gitStatusManager.queueInitialLoad('two')]);
        await vi.runAllTimersAsync();
        expect(batches.flat().sort()).toEqual(singles.map(([id]) => id).sort());
        expect(new Set(batches.flat())).toEqual(new Set(['one', 'two']));
        expect(singles.every(([, inBatch]) => inBatch === true)).toBe(true);
      } finally {
        gitStatusManager.stopPolling();
        vi.useRealTimers();
      }
    });

    it('returns discovery failures without caching them as misses', async () => {
      projectGitOutput.mockReturnValueOnce('one').mockReturnValueOnce('two').mockReturnValueOnce('one');
      const failure = new Error('rate limited');
      projectGithubCommand.mockRejectedValueOnce(failure).mockResolvedValueOnce({ stdout: '[]', stderr: '', exitCode: 0 });
      const found = await gitStatusManager.lookupPrsForPanes(['a', 'b']);
      expect(found.get('b')).toEqual({ ok: false, error: failure });
      await expect(gitStatusManager.lookupPrForPane('a')).resolves.toEqual({ ok: true, pr: undefined });
    });
  });

  describe('FIFO concurrency semaphores', () => {
    it('limits executeWithLimit to 3 concurrent ops in FIFO order and recovers from errors', async () => {
      const privates = managerPrivates(gitStatusManager);
      let active = 0;
      let maxActive = 0;
      const started: number[] = [];
      const releases: Array<() => void> = [];

      const tasks = Array.from({ length: 6 }, (_, index) =>
        privates.executeWithLimit(async () => {
          started.push(index);
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise<void>(resolve => {
            releases[index] = resolve;
          });
          active -= 1;
          if (index === 1) throw new Error('op-1-failed');
          return index;
        }),
      );

      expect(started).toEqual([0, 1, 2]);
      expect(maxActive).toBe(3);

      releases[1]();
      await expect(tasks[1]).rejects.toThrow('op-1-failed');
      await Promise.resolve();
      expect(started).toEqual([0, 1, 2, 3]);
      expect(maxActive).toBe(3);

      releases[0]();
      releases[2]();
      await new Promise(resolve => setImmediate(resolve));
      expect(started).toEqual([0, 1, 2, 3, 4, 5]);
      expect(maxActive).toBe(3);

      releases[3]();
      releases[4]();
      releases[5]();
      expect(await Promise.all([tasks[0], tasks[2], tasks[3], tasks[4], tasks[5]])).toEqual([0, 2, 3, 4, 5]);
    });

    it('serializes withGithubSlot one-at-a-time in FIFO order', async () => {
      let active = 0;
      let maxActive = 0;
      const started: number[] = [];
      const releases: Array<() => void> = [];

      const tasks = [0, 1, 2].map(index =>
        gitStatusManager.withGithubSlot(async () => {
          started.push(index);
          active += 1;
          maxActive = Math.max(maxActive, active);
          await new Promise<void>(resolve => {
            releases[index] = resolve;
          });
          active -= 1;
          return index;
        }),
      );

      expect(started).toEqual([0]);
      releases[0]();
      await tasks[0];
      expect(started).toEqual([0, 1]);
      releases[1]();
      await tasks[1];
      expect(started).toEqual([0, 1, 2]);
      releases[2]();
      expect(await Promise.all(tasks)).toEqual([0, 1, 2]);
      expect(maxActive).toBe(1);
    });
  });
});
