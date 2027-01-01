import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DatabaseService } from '../database/database';
import type { Project } from '../database/models';
import { withLock } from '../utils/mutex';
import { CommandRunner } from '../utils/commandRunner';
import { PathResolver } from '../utils/pathResolver';
import type { Session } from '../types/session';
import type { SessionManager } from './sessionManager';
import type { ToolPanel } from '../../../shared/types/panels';
import { TaskQueue, describeInstallProgramNotRun, ignoredBuildsLines } from './taskQueue';
import { WorktreeManager } from './worktreeManager';
import { worktreePoolManager } from './worktreePoolManager';
import { panelManager } from './panelManager';
import { terminalPanelManager } from './terminalPanelManager';
import { worktreeFileSyncService } from './worktreeFileSyncService';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import { gitSteps } from '../test/gitBudget';

const send = vi.fn();

function partialMock<T>(value: Partial<T>): T {
  // SAFETY: Fixtures supply every collaborator used by the no-agent creation flow.
  return value as T;
}

function testAccess<T>(value: TaskQueue): T {
  // SAFETY: Each access type mirrors the exact private TaskQueue members exercised by these tests.
  return value as T;
}

let tempDir: string;
let database: DatabaseService;
let project: Project;
let runner: CommandRunner;
let queue: TaskQueue;
let queueOptions: ConstructorParameters<typeof TaskQueue>[0];
/** Every queue the current test made; cleanup waits for all of them. */
let queues: TaskQueue[] = [];
/** A repository with one commit, made once: each test copies it instead of starting Git twice. */
let templateRepo: string;

function newQueue(): TaskQueue {
  const created = new TaskQueue(queueOptions);
  queues.push(created);
  return created;
}

beforeAll(async () => {
  templateRepo = mkdtempSync(path.join(tmpdir(), 'pane-creation-template-'));
  const git = new CommandRunner({ path: templateRepo });
  await git.execFile('git', ['init', '-b', 'main'], templateRepo);
  await git.execFile('git', ['-c', 'user.name=Pane Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Initial'], templateRepo);
});

afterAll(() => {
  rmSync(templateRepo, { recursive: true, force: true });
});

beforeEach(async () => {
  queues = [];
  send.mockClear();
  vi.spyOn(panelManager, 'ensureExplorerPanel').mockResolvedValue();
  vi.spyOn(panelManager, 'ensureDiffPanel').mockResolvedValue();
  vi.spyOn(panelManager, 'getPanelsForSession').mockReturnValue([]);
  vi.spyOn(worktreePoolManager, 'claimReserve').mockResolvedValue(null);
  vi.spyOn(worktreePoolManager, 'createReserve').mockResolvedValue();
  vi.spyOn(worktreeFileSyncService, 'syncWorktree').mockResolvedValue({ failures: [], installCommand: null, nodeModulesCopySkipped: false, installProgramNotRun: null });
  setPaneRuntime(partialMock({ eventSink: { send }, getConfigManager: () => partialMock({ getWorktreeFileSyncEntries: () => [] }) }));
  tempDir = mkdtempSync(path.join(tmpdir(), 'pane-creation-'));
  const repoPath = path.join(tempDir, 'repo');
  cpSync(templateRepo, repoPath, { recursive: true });
  database = new DatabaseService(path.join(tempDir, 'sessions.db'));
  database.initialize();
  project = database.createProject('Repo', repoPath);
  runner = new CommandRunner(project);
  // This test's own state: work a timed-out test leaves running must not reach the next test's.
  const ownDatabase = database;
  const ownProject = project;
  const ownRunner = runner;
  const sessionManager = partialMock<SessionManager>({
    db: ownDatabase,
    getProjectById: () => ownProject,
    getProjectContextByProjectId: () => partialMock({ pathResolver: new PathResolver(ownProject), commandRunner: ownRunner }),
    createSession: async (name, worktreePath, prompt, worktreeName, _permissionMode, projectId) => {
      const id = randomUUID();
      ownDatabase.createSession({ id, name, initial_prompt: prompt, worktree_name: worktreeName, worktree_path: worktreePath, project_id: projectId });
      return partialMock<Session>({ id, name, worktreePath });
    },
    emitSessionCreated: vi.fn(),
    updateSession: vi.fn(),
  });
  queueOptions = {
    sessionManager,
    worktreeManager: new WorktreeManager(),
    claudeCodeManager: partialMock({}),
    gitDiffManager: partialMock({}),
    executionTracker: partialMock({}),
    worktreeNameGenerator: partialMock({}),
  };
  queue = newQueue();
});

afterEach(async () => {
  await Promise.all(queues.map(created => created.close()));
  // A test that timed out leaves its creations running, on every queue it made: Git still holds the
  // repository, which Windows then refuses to remove.
  const jobs = queues.map(created => testAccess<{ sessionQueue: { activeJobs: number } }>(created).sessionQueue);
  await vi.waitFor(() => expect(jobs.map(job => job.activeJobs)).toEqual(jobs.map(() => 0)), { timeout: 60_000 });
  vi.restoreAllMocks();
  resetPaneRuntimeForTests();
  database?.close();
  // A timed-out test body can still have its own Git command running in the repository; Windows
  // refuses the delete until it exits. Not rmSync: its retries would block past this hook's limit.
  await rm(tempDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}, 70_000);

/**
 * For tests of what happens around a checkout, not of the checkout: each Pane gets an empty folder
 * instead of a worktree, which saves the 16 Git processes of a real one (about 0.4 s on an idle
 * Windows runner, 8 to 11 s on one with four busy processes).
 */
function withoutCheckout() {
  vi.spyOn(queueOptions.worktreeManager, 'resolveWorkingDirectory').mockImplementation(async (_projectPath, worktreeName) => {
    const worktreePath = path.join(tempDir, worktreeName);
    mkdirSync(worktreePath);
    return { worktreePath, baseCommit: undefined, baseBranch: 'main' };
  });
}

async function createPane(name = 'Feature', isMainRepo = false, taskQueue = queue) {
  const result = await taskQueue.createSessionAndWait({
    projectId: project.id, worktreeTemplate: name, prompt: '', toolType: 'none', baseBranch: 'main', isMainRepo,
  });
  return database.getSession(result.sessionId)!;
}

// A test that checks out for real takes its limit from the Git processes it starts (gitSteps), counted with
// GIT_TRACE2_EVENT, hooks included. A creation starts 17: about 0.4 s on an idle Windows runner, and 8 to 11 s
// beside four busy processes. Tests under 5 s by that count keep the default limit.
describe('pane creation name reuse', () => {
  it('reuses an archived display name without taking its worktree identity or commits', async () => {
    const original = await createPane();
    await runner.execFile('git', ['-c', 'user.name=Pane Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-m', 'Archived work'], original.worktree_path);
    const oldHead = (await runner.execFile('git', ['rev-parse', 'feature'], project.path)).stdout;
    database.archiveSession(original.id);
    await runner.execFile('git', ['worktree', 'remove', original.worktree_path], project.path);

    const created = await createPane();

    expect(created.name).toBe('Feature');
    expect(created.worktree_name).toBe('feature-1');
    expect((await runner.execFile('git', ['rev-parse', 'feature'], project.path)).stdout).toBe(oldHead);
    expect((await runner.execFile('git', ['rev-parse', 'HEAD'], created.worktree_path)).stdout)
      .toBe((await runner.execFile('git', ['rev-parse', 'main'], project.path)).stdout);
    expect(database.getSession(original.id)?.archived).toBeTruthy();
  }, gitSteps(41));

  it('creates a fresh pane when a deleted pane branch is checked out elsewhere', async () => {
    const original = await createPane();
    const externalPath = path.join(tempDir, 'kept-work');
    await runner.execFile('git', ['worktree', 'move', original.worktree_path, externalPath], project.path);
    database.archiveSession(original.id);
    database.deleteArchivedSessionPermanently(original.id);
    writeFileSync(path.join(externalPath, 'keep.txt'), 'Do not touch');

    const created = await createPane();

    expect(created.name).toBe('Feature');
    expect(created.worktree_name).toBe('feature-1');
    expect(readFileSync(path.join(externalPath, 'keep.txt'), 'utf8')).toBe('Do not touch');
  }, gitSteps(34));

  it('does not reuse leftover branches after permanent deletion, including branch namespaces', async () => {
    await runner.execFile('git', ['branch', 'feature'], project.path);
    await runner.execFile('git', ['tag', 'feature'], project.path);
    await runner.execFile('git', ['branch', 'feature-1/topic'], project.path);
    const created = await createPane();
    expect(created.name).toBe('Feature');
    expect(created.worktree_name).toBe('feature-2');
  }, gitSteps(22));

  it('keeps a long name whole and cuts its worktree and branch at a word', async () => {
    const name = 'Investigate why the nightly release pipeline intermittently fails when the macOS notarization step times out '
      + 'and retries overlap with the Windows signing job, then propose a fix and a rollout plan for the team. '
      + 'Also cover the Linux packaging job, the release notes draft, and the rollback steps if the fix misbehaves.';
    const worktreeName = 'investigate-why-the-nightly-release-pipeline-intermittently-fails-when-the-macos-notarization-step';

    const created = await createPane(name);

    expect(created.name).toBe(name);
    expect(created.worktree_name).toBe(worktreeName);
    expect(created.worktree_path).toBe(path.join(project.path, 'worktrees', worktreeName));
    expect((await runner.execFile('git', ['branch', '--show-current'], created.worktree_path)).stdout.trim()).toBe(worktreeName);
  }, gitSteps(20));

  it('cuts a long name at 100 characters when its only word break is near the start', async () => {
    const created = await createPane(`A ${'b'.repeat(200)}`);

    expect(created.worktree_name).toBe(`a-${'b'.repeat(98)}`);
  }, gitSteps(19));

  it('respects an absolute worktree folder and preserves existing files', async () => {
    project.worktree_folder = path.join(tempDir, 'custom-worktrees');
    const existingPath = path.join(project.worktree_folder, 'feature');
    mkdirSync(existingPath, { recursive: true });
    writeFileSync(path.join(existingPath, 'keep.txt'), 'Do not touch');

    const created = await createPane();

    expect(created.name).toBe('Feature');
    expect(created.worktree_path).toBe(path.join(project.worktree_folder, 'feature-1'));
    expect(readFileSync(path.join(existingPath, 'keep.txt'), 'utf8')).toBe('Do not touch');
  }, gitSteps(19));

  it('suffixes active display names while preserving separate worktrees', async () => {
    // Two queues exercise overlapping creates even on Linux's single-worker queue.
    const secondQueue = newQueue();
    const [first, second] = await Promise.all([createPane(), createPane('Feature', false, secondQueue)]);
    expect([first.name, second.name]).toEqual(['Feature', 'Feature 1']);
    expect(first.worktree_path).not.toBe(second.worktree_path);
  }, gitSteps(33));

  it('waits beyond the default mutex timeout for a preceding checkout', async () => {
    // The wait is under test, not this Pane's own checkout (see withoutCheckout); the path is never created.
    vi.spyOn(queueOptions.worktreeManager, 'resolveWorkingDirectory').mockImplementation(async (_projectPath, worktreeName) => (
      { worktreePath: path.join(tempDir, worktreeName), baseCommit: undefined, baseBranch: 'main' }
    ));
    let releaseCheckout!: () => void;
    let reservationHeld!: () => void;
    const held = new Promise<void>((resolve) => { reservationHeld = resolve; });
    const checkout = withLock(`session-create-${project.path}`, async () => {
      reservationHeld();
      await new Promise<void>((resolve) => { releaseCheckout = resolve; });
    });
    await held;
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    const pending = createPane();
    const result = pending.then(value => ({ value }), error => ({ error }));
    try {
      await new Promise(resolve => setTimeout(resolve, 30));
      clock.mockReturnValue(now + 60_000);
      await new Promise(resolve => setTimeout(resolve, 30));
    } finally {
      clock.mockRestore();
      releaseCheckout();
      await checkout;
    }
    expect(await result).toMatchObject({ value: { name: 'Feature' } });
    expect(send).not.toHaveBeenCalledWith('session:creation-failed', expect.anything());
  });

  it('reports post-persistence failures on the existing pane as initialization errors', async () => {
    withoutCheckout();
    vi.spyOn(panelManager, 'ensureExplorerPanel').mockRejectedValueOnce(new Error('Panel setup failed'));
    await expect(createPane()).rejects.toThrow('Panel setup failed');
    expect(database.checkActiveSessionNameExists('Feature', project.id)).toBe(true);
    expect(queueOptions.sessionManager.updateSession).toHaveBeenCalledWith(expect.any(String), {
      status: 'error', error: 'Panel setup failed', statusMessage: 'Failed to initialize pane: Panel setup failed',
    });
    expect(queueOptions.sessionManager.emitSessionCreated).toHaveBeenCalledOnce();
    expect(queueOptions.sessionManager.emitSessionCreated).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Feature', status: 'error', statusMessage: 'Failed to initialize pane: Panel setup failed' }),
      { activateOnCreate: true, createDefaultTerminalOnCreate: false },
    );
    expect(send).not.toHaveBeenCalledWith('session:creation-failed', expect.anything());
  });

  it('records a setup failure on the announced Pane without re-announcing it', async () => {
    withoutCheckout();
    vi.spyOn(queueOptions.sessionManager, 'updateSession').mockImplementationOnce(() => { throw new Error('Status update failed'); });
    const created = await createPane();
    await expect(queue.waitForSetup(created.id)).rejects.toThrow('Status update failed');
    await vi.waitFor(() => expect(queueOptions.sessionManager.updateSession).toHaveBeenLastCalledWith(created.id, {
      status: 'error', error: 'Status update failed', statusMessage: 'Failed to initialize pane: Status update failed',
    }));
    expect(queueOptions.sessionManager.emitSessionCreated).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalledWith('session:creation-failed', expect.anything());
  });

  it('waits a bounded time for setup without failing it, and reports a later failure only to waitForSetup', async () => {
    const setups = testAccess<{ setupRuns: Map<string, Promise<void>> }>(queue).setupRuns;
    let finishSlow: () => void = () => {};
    setups.set('slow', new Promise<void>(resolve => { finishSlow = resolve; }));
    let failLate: (error: Error) => void = () => {};
    const late = new Promise<void>((_resolve, reject) => { failLate = reject; });
    setups.set('late-failure', late);
    const failed = Promise.reject(new Error('Install exploded'));
    setups.set('failed', failed);
    // settleSetup observes every stored setup in the app; these do the same here.
    late.catch(() => undefined);
    failed.catch(() => undefined);

    expect(await queue.waitForSetupWithin('no-setup', 10)).toBe('finished');
    expect(await queue.waitForSetupWithin('slow', 10)).toBe('running');
    await expect(queue.waitForSetupWithin('failed', 10)).rejects.toThrow('Install exploded');
    expect(await queue.waitForSetupWithin('late-failure', 10)).toBe('running');

    // The deadline ended only the wait: the setup still settles, and its outcome reaches waitForSetup.
    finishSlow();
    await expect(queue.waitForSetup('slow')).resolves.toBeUndefined();
    failLate(new Error('Build failed'));
    await expect(queue.waitForSetup('late-failure')).rejects.toThrow('Build failed');
    setups.clear();
  });

  it('runs two setups at once and starts a queued one when a slot frees, even after a failure', async () => {
    withoutCheckout();
    const started: string[] = [];
    const settle: Array<(failure?: Error) => void> = [];
    let admitSecond = () => {};
    let admitThird = () => {};
    const secondAdmission = new Promise<void>(resolve => { admitSecond = resolve; });
    const thirdAdmission = new Promise<void>(resolve => { admitThird = resolve; });
    let cleaningUp = false;
    vi.spyOn(worktreeFileSyncService, 'syncWorktree').mockImplementation((_source, worktreePath) => {
      started.push(worktreePath);
      if (started.length === 2) admitSecond();
      if (started.length === 3) admitThird();
      return new Promise((resolve, reject) => {
        const finish = (failure?: Error) => (failure ? reject(failure) : resolve({ failures: [], installCommand: null, nodeModulesCopySkipped: false, installProgramNotRun: null }));
        settle.push(finish);
        if (cleaningUp) finish();
      });
    });
    Object.assign(queueOptions.sessionManager, { updateSessionStatus: vi.fn() });
    vi.spyOn(panelManager, 'getPanelsForSession').mockImplementation(sessionId => [
      partialMock<ToolPanel>({ id: `terminal-${sessionId}`, sessionId, type: 'terminal' }),
    ]);
    vi.spyOn(terminalPanelManager, 'isTerminalInitialized').mockReturnValue(true);
    const notices = vi.spyOn(terminalPanelManager, 'showNotice').mockImplementation(() => {});
    // SAFETY: These TaskQueue internals track reporting promises that waitForSetup does not await.
    const setupQueue = testAccess<{
      settleSetup: (setup: Promise<void>, sessionId: string, worktreePath: string, ctx: NonNullable<ReturnType<SessionManager['getProjectContextByProjectId']>>) => Promise<void>;
      setupLineWrites: Map<string, Promise<void>>;
    }>(queue);
    const setupSettlements: Promise<void>[] = [];
    const settleSetup = setupQueue.settleSetup.bind(queue);
    vi.spyOn(setupQueue, 'settleSetup').mockImplementation((...args) => {
      const settlement = settleSetup(...args);
      setupSettlements.push(settlement);
      return settlement;
    });
    const creations: Array<ReturnType<typeof createPane>> = [];

    try {
      // Each create returns once its Pane exists, without waiting for setup.
      creations.push(createPane('First'));
      const first = await creations[0];
      creations.push(createPane('Second'));
      const second = await creations[1];
      creations.push(createPane('Third'));
      const third = await creations[2];

      await secondAdmission;
      expect(started).toHaveLength(2);
      expect(queue.setupQueuePosition(third.id)).toBe(1);
      expect(queueOptions.sessionManager.updateSessionStatus).toHaveBeenCalledWith(
        third.id, 'initializing', 'Queued for setup: 1st in line; setup starts when an earlier Pane finishes',
      );

      settle[0](new Error('Install exploded'));

      await expect(queue.waitForSetup(first.id)).rejects.toThrow('Install exploded');
      await thirdAdmission;
      expect(started).toEqual([first.worktree_path, expect.any(String), third.worktree_path]);
      expect(new Set(started).size).toBe(3);
      expect(queue.setupQueuePosition(third.id)).toBeUndefined();
      settle[1]();
      settle[2]();
      await queue.waitForSetup(third.id);
      await queue.waitForSetup(second.id);
      await Promise.allSettled(setupSettlements);
      expect(notices).toHaveBeenCalledWith(`terminal-${third.id}`, 'Queued for setup: 1st in line; setup starts when an earlier Pane finishes');
      expect(notices).toHaveBeenCalledWith(`terminal-${first.id}`, 'Setup failed: Install exploded');
    } finally {
      cleaningUp = true;
      admitSecond();
      admitThird();
      for (const finish of settle) finish();
      const panes = await Promise.allSettled(creations);
      await Promise.allSettled(panes.flatMap(pane => pane.status === 'fulfilled' ? [queue.waitForSetup(pane.value.id)] : []));
      await Promise.allSettled(setupSettlements);
      await Promise.allSettled([...setupQueue.setupLineWrites.values()]);
      expect(setupQueue.setupLineWrites.size).toBe(0);
    }
  });

  it('reports the created session id while setup is still running', async () => {
    withoutCheckout();
    let finishBuild: (result: { success: boolean }) => void = () => {};
    project.build_script = 'npm install';
    Object.assign(queueOptions.sessionManager, {
      updateSessionStatus: vi.fn(),
      addSessionOutput: vi.fn(async () => {}),
      runBuildScript: vi.fn(() => new Promise(resolve => { finishBuild = resolve; })),
    });
    let reportSessionId: (sessionId: string) => void = () => {};
    const reported = new Promise<string>(resolve => { reportSessionId = resolve; });

    const pending = queue.createSessionAndWait({
      projectId: project.id, worktreeTemplate: 'Feature', prompt: '', toolType: 'none', baseBranch: 'main',
    }, { onSessionCreated: reportSessionId });
    const reportedId = await reported;

    expect(database.getSession(reportedId)?.name).toBe('Feature');
    await vi.waitFor(() => expect(queueOptions.sessionManager.runBuildScript).toHaveBeenCalledOnce());
    finishBuild({ success: true });
    expect((await pending).sessionId).toBe(reportedId);
  });

  it('hands over a creation that outlasts the wait, and still says which Pane it made', async () => {
    withoutCheckout();
    const createSession = queueOptions.sessionManager.createSession.bind(queueOptions.sessionManager);
    let release: () => void = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    Object.assign(queueOptions.sessionManager, {
      createSession: async (...args: Parameters<typeof createSession>) => { await held; return createSession(...args); },
    });
    const created: string[] = [];
    let creation: Promise<{ sessionId: string }> | undefined;

    await expect(queue.createSessionAndWait({
      projectId: project.id, worktreeTemplate: 'Feature', prompt: '', toolType: 'none', baseBranch: 'main',
    }, { timeoutMs: 20, onSessionCreated: id => created.push(id), onTimeout: late => { creation = late; } }))
      .rejects.toMatchObject({ code: 'ERR_PANE_CREATE_TIMEOUT' });
    expect(created).toEqual([]);

    release();
    const { sessionId } = await creation!;
    expect(created).toEqual([sessionId]);
    expect(database.getSession(sessionId)?.name).toBe('Feature');
  });

  it('tells a whenSessionCreated listener about the Pane before its setup finishes', async () => {
    withoutCheckout();
    let finishBuild: (result: { success: boolean }) => void = () => {};
    project.build_script = 'npm install';
    Object.assign(queueOptions.sessionManager, {
      updateSessionStatus: vi.fn(),
      addSessionOutput: vi.fn(async () => {}),
      runBuildScript: vi.fn(() => new Promise(resolve => { finishBuild = resolve; })),
    });

    const job = await queue.createSession({
      projectId: project.id, worktreeTemplate: 'Feature', prompt: '', toolType: 'none', baseBranch: 'main',
    });
    const createdId = await new Promise<string>(resolve => queue.whenSessionCreated(job, resolve));

    expect(database.getSession(createdId)?.name).toBe('Feature');
    await vi.waitFor(() => expect(queueOptions.sessionManager.runBuildScript).toHaveBeenCalledOnce());
    finishBuild({ success: true });
  });

  it('tells a whenSessionCreated listener about a Pane whose panel setup fails', async () => {
    withoutCheckout();
    let failSetup: (error: Error) => void = () => {};
    const setupStarted = new Promise<void>(resolve => {
      vi.spyOn(panelManager, 'ensureExplorerPanel').mockImplementationOnce(() => {
        resolve();
        return new Promise((_resolve, reject) => { failSetup = reject; });
      });
    });
    const job = await queue.createSession({
      projectId: project.id, worktreeTemplate: 'Feature', prompt: '', toolType: 'none', baseBranch: 'main',
    });
    const created = new Promise<string>(resolve => queue.whenSessionCreated(job, resolve));
    await setupStarted;

      failSetup(new Error('Panel setup failed'));

    const createdId = await created;
    expect(database.getSession(createdId)?.name).toBe('Feature');
    expect(queueOptions.sessionManager.emitSessionCreated).toHaveBeenCalledWith(expect.objectContaining({ id: createdId, status: 'error' }), expect.anything());
  });

  it('reuses archived names for panes in the project directory without reserving a branch', async () => {
    const original = await createPane('Feature', true);
    database.archiveSession(original.id);
    const created = await createPane('Feature', true);
    expect(created.name).toBe('Feature');
    expect(created.worktree_name).toBe('');
    expect(created.worktree_path).toBe(project.path);
  }, gitSteps(11));

  it('creates the worktree on an exact requested branch name off a non-default base', async () => {
    await runner.execFile('git', ['branch', 'release/foo'], project.path);
    // A branch that shares the directory name doesn't matter once the branch is named explicitly.
    await runner.execFile('git', ['branch', 'w5a'], project.path);

    const result = await queue.createSessionAndWait({
      projectId: project.id, worktreeTemplate: 'W5a', prompt: '', toolType: 'none',
      baseBranch: 'release/foo', branchName: 'agents/W5a-fix',
    });
    const created = database.getSession(result.sessionId)!;

    expect(created.worktree_name).toBe('w5a');
    expect((await runner.execFile('git', ['branch', '--show-current'], created.worktree_path)).stdout.trim()).toBe('agents/W5a-fix');
    expect((await runner.execFile('git', ['rev-parse', 'HEAD'], created.worktree_path)).stdout)
      .toBe((await runner.execFile('git', ['rev-parse', 'release/foo'], project.path)).stdout);
    await expect(runner.execFile('git', ['rev-parse', '--abbrev-ref', 'agents/W5a-fix@{upstream}'], project.path)).rejects.toThrow();
    expect(result.base).toEqual({
      ref: 'release/foo',
      commit: (await runner.execFile('git', ['rev-parse', 'release/foo'], project.path)).stdout.trim(),
      refresh: 'skipped',
    });
  }, gitSteps(27));

  it('refuses an existing requested branch instead of renaming it', async () => {
    await runner.execFile('git', ['branch', 'agents/taken'], project.path);
    const request = {
      projectId: project.id, worktreeTemplate: 'Feature', prompt: '', toolType: 'none' as const,
      baseBranch: 'main', branchName: 'agents/taken',
    };

    await expect(queue.createSessionAndWait(request)).rejects.toThrow("Branch 'agents/taken' already exists");
    expect((await runner.execFile('git', ['for-each-ref', '--format=%(refname:short)', 'refs/heads/agents/'], project.path)).stdout.trim())
      .toBe('agents/taken');
  });

  it('emits a visible creation failure when Git rejects a queued job', async () => {
    const request = {
      projectId: project.id, worktreeTemplate: 'Feature', prompt: '', toolType: 'none' as const, baseBranch: 'missing-branch',
    };
    await expect(queue.createSessionAndWait(request)).rejects.toThrow("Base branch 'missing-branch' does not exist");
    expect(send).toHaveBeenCalledWith('session:creation-failed', {
      name: 'Feature', error: "Failed to create worktree: Base branch 'missing-branch' does not exist",
    });
  }, gitSteps(14));
});

describe('pane.json dependency install', () => {
  async function runInstallConfig(install: string | false) {
    // Real config detection and file selection; only the package manager itself is mocked.
    vi.mocked(worktreeFileSyncService.syncWorktree).mockRestore();
    const worktreePath = path.join(tempDir, 'install-config-worktree');
    mkdirSync(worktreePath);
    writeFileSync(path.join(worktreePath, 'pane.json'), JSON.stringify({ scripts: { install } }));
    writeFileSync(path.join(project.path, 'package-lock.json'), '{}');
    const execAsync = vi.spyOn(runner, 'execAsync').mockResolvedValue({ stdout: '', stderr: '' });
    Object.assign(queueOptions.sessionManager, { updateSessionStatus: vi.fn() });
    const setupQueue = testAccess<{
      writeSetupLines: (sessionId: string, worktreePath: string, ctx: NonNullable<ReturnType<SessionManager['getProjectContextByProjectId']>>, lines: string[]) => Promise<void>;
    }>(queue);
    vi.spyOn(setupQueue, 'writeSetupLines').mockResolvedValue();
    const ctx = queueOptions.sessionManager.getProjectContextByProjectId(project.id);
    expect(ctx).not.toBeNull();

    await queue.runWorktreeSetup({ id: 'install-config' }, project, worktreePath, ctx!);
    return { execAsync, worktreePath };
  }

  it('runs the exact custom command from the worktree config', async () => {
    const { execAsync, worktreePath } = await runInstallConfig('pnpm install --frozen-lockfile');

    expect(execAsync).toHaveBeenCalledWith('pnpm install --frozen-lockfile', worktreePath, { timeout: 20 * 60_000 });
    expect(execAsync).not.toHaveBeenCalledWith('npm install', worktreePath, expect.anything());
  });

  it('skips the automatic install when install is false', async () => {
    const { execAsync } = await runInstallConfig(false);

    expect(execAsync).not.toHaveBeenCalled();
  });
});

describe('setup line for a skipped node_modules copy', () => {
  const notCopying = 'Not copying node_modules: pnpm links it from its store during install';

  /** Creates a Pane whose file sync reports `sync`, and returns the lines its terminal showed. */
  async function setupLinesAfter(sync: Awaited<ReturnType<typeof worktreeFileSyncService.syncWorktree>>, installFailure?: Error): Promise<string[]> {
    withoutCheckout();
    vi.spyOn(worktreeFileSyncService, 'syncWorktree').mockResolvedValue(sync);
    const execAsync = runner.execAsync.bind(runner);
    // The install itself is not under test: a real one would fetch packages.
    vi.spyOn(runner, 'execAsync').mockImplementation((command, cwd, options) => (
      command.endsWith(' install')
        ? (installFailure ? Promise.reject(installFailure) : Promise.resolve({ stdout: '', stderr: '' }))
        : execAsync(command, cwd, options)
    ));
    Object.assign(queueOptions.sessionManager, { updateSessionStatus: vi.fn() });
    vi.spyOn(panelManager, 'getPanelsForSession').mockImplementation(sessionId => [
      partialMock<ToolPanel>({ id: `terminal-${sessionId}`, sessionId, type: 'terminal' }),
    ]);
    vi.spyOn(terminalPanelManager, 'isTerminalInitialized').mockReturnValue(true);
    const notices = vi.spyOn(terminalPanelManager, 'showNotice').mockImplementation(() => {});

    const created = await createPane();
    await queue.waitForSetup(created.id);
    // SAFETY: setupLineWrites holds the line writes that waitForSetup does not await.
    await Promise.allSettled([...testAccess<{ setupLineWrites: Map<string, Promise<void>> }>(queue).setupLineWrites.values()]);
    // Only this Pane's terminal: a late line from an earlier test's Pane can still arrive here.
    return notices.mock.calls.filter(([panelId]) => panelId === `terminal-${created.id}`).map(([, line]) => line);
  }

  it('says once that node_modules was not copied, before the install starts', async () => {
    const lines = await setupLinesAfter({ failures: [], installCommand: 'pnpm install', nodeModulesCopySkipped: true, installProgramNotRun: null });

    expect(lines.slice(0, 2)).toEqual([notCopying, 'Installing dependencies: pnpm install']);
    expect(lines.filter(line => line === notCopying)).toHaveLength(1);
  });

  it('shows the lockfile choice reported by file sync', async () => {
    const choice = 'Multiple root lockfiles found; using pnpm-lock.yaml. Also present: package-lock.json.';
    const lines = await setupLinesAfter({
      failures: [], installCommand: 'pnpm install', nodeModulesCopySkipped: true, installProgramNotRun: null, setupLines: [choice],
    });

    expect(lines.slice(0, 3)).toEqual([choice, notCopying, 'Installing dependencies: pnpm install']);
  });

  it.each([
    ['pnpm install'],
    ['bun install'],
    ['npm install'],
    [null],
  ])('says nothing about the copy when it was not skipped (install: %s)', async (installCommand) => {
    const lines = await setupLinesAfter({ failures: [], installCommand, nodeModulesCopySkipped: false, installProgramNotRun: null });

    expect(lines.filter(line => line.startsWith('Not copying'))).toEqual([]);
    expect(lines.filter(line => line.includes('did not run'))).toEqual([]);
  });

  it('shows the packages and the fix when the install ignored build scripts', async () => {
    const failure = Object.assign(new Error('Command failed: pnpm install'), {
      stdout: ' ERR_PNPM_IGNORED_BUILDS  Ignored build scripts: esbuild@0.21.5.\nRun "pnpm approve-builds" to pick which dependencies should be allowed to run scripts.',
      stderr: '',
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const lines = await setupLinesAfter({ failures: [], installCommand: 'pnpm install', nodeModulesCopySkipped: true, installProgramNotRun: null }, failure);

    expect(lines.slice(-2)).toEqual([
      'Dependency install failed: pnpm did not run the build scripts of esbuild, because nobody has approved them (ERR_PNPM_IGNORED_BUILDS)',
      'To approve them, run pnpm approve-builds in a terminal, or list them in pnpm-workspace.yaml under allowBuilds (onlyBuiltDependencies in pnpm 10), then run pnpm install',
    ]);
  });

  it('runs the install with an ordinary environment, so its own scripts behave as in a terminal', async () => {
    await setupLinesAfter({ failures: [], installCommand: 'pnpm install', nodeModulesCopySkipped: true, installProgramNotRun: null });

    const install = vi.mocked(runner.execAsync).mock.calls.find(([command]) => command === 'pnpm install');
    // The executor names the package manager by full path; a lookup variable here would reach every lifecycle script.
    expect(install).toBeDefined();
    expect(install?.[2]?.env).toBeUndefined();
  });

  it('says that node_modules was copied because pnpm did not run, before the install starts', async () => {
    const lines = await setupLinesAfter({ failures: [], installCommand: 'pnpm install', nodeModulesCopySkipped: false, installProgramNotRun: 'pnpm' });

    expect(lines.slice(0, 2)).toEqual([
      'pnpm did not run, so node_modules was copied. Check that pnpm is installed and on the PATH',
      'Installing dependencies: pnpm install',
    ]);
  });

  it('says which shell did not find pnpm in a WSL project, why, and how to make it visible there', () => {
    expect(describeInstallProgramNotRun('pnpm', 'Ubuntu-24.04')).toEqual([
      'pnpm did not run in the shell Pane uses for commands in Ubuntu-24.04, so node_modules was copied',
      'That shell does not read your profile, so pnpm installed with nvm, fnm, Volta or in ~/.local/bin is not found there. Install Node and pnpm for the whole system (for example in /usr/local/bin): sudo corepack enable, or sudo npm i -g pnpm',
    ]);
  });
});

describe('setup lines for a pnpm install that ignored build scripts', () => {
  const fix = 'To approve them, run pnpm approve-builds in a terminal, or list them in pnpm-workspace.yaml under allowBuilds (onlyBuiltDependencies in pnpm 10), then run pnpm install';

  it.each([
    [
      'versions and a scoped name',
      ' ERR_PNPM_IGNORED_BUILDS  Ignored build scripts: esbuild@0.21.5, @parcel/watcher@2.5.1, sharp.\nRun "pnpm approve-builds" to pick which dependencies should be allowed to run scripts.',
      'esbuild, @parcel/watcher, sharp',
    ],
    ['one package and the hint on the same line', 'ERR_PNPM_IGNORED_BUILDS Ignored build scripts: esbuild@0.21.5. Run "pnpm approve-builds".', 'esbuild'],
    ['no package list', 'ERR_PNPM_IGNORED_BUILDS', 'some packages'],
  ])('names the packages and the fix (%s)', (_name, output, packages) => {
    expect(ignoredBuildsLines(output)).toEqual([
      `Dependency install failed: pnpm did not run the build scripts of ${packages}, because nobody has approved them (ERR_PNPM_IGNORED_BUILDS)`,
      fix,
    ]);
  });

  it('leaves every other install failure alone', () => {
    expect(ignoredBuildsLines('ERR_PNPM_OUTDATED_LOCKFILE Cannot install with "frozen-lockfile"')).toBeNull();
  });
});
