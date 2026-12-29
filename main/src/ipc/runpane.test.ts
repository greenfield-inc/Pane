import type { ProjectEnvVar } from '../../../shared/types/projectEnvVars';
import { sessionGroupStore } from '../services/sessionGroups';
import type { PaneDaemonCaller } from '../../../shared/types/daemon';
import { sessionWorkspacePath } from '../services/sessionWorkspace';
import net from 'net';
import { once } from 'events';
import { PaneDaemonServer } from '../daemon/server';
import { encodePaneDaemonFrame, PaneDaemonFrameDecoder } from '../daemon/socketFraming';
import { execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getRemoteDaemonExecutableCandidates } from '../daemon/remoteDaemonService';
import { pathToFileURL } from 'url';
import { describe, expect, it, vi, beforeAll, beforeEach, afterAll, afterEach, onTestFinished } from 'vitest';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { AgentMessageService, type MessagePanelInfo } from '../services/agentMessages/agentMessageService';
import { AgentMessageStore } from '../services/agentMessages/agentMessageStore';
import { getMobilePushSender } from '../daemon/mobilePushSender';
import { resetPaneRuntimeForTests, setPaneRuntime } from '../core/runtime';
import type { Project } from '../database/models';
import { ConfigManager as RealConfigManager, type ConfigManager } from '../services/configManager';
import type { AppConfig } from '../types/config';
import type { Session } from '../types/session';
import type { AppServices } from './types';
import type { CreatePanelRequest, TerminalPanelState, ToolPanel } from '../../../shared/types/panels';
import type { NotifyItem } from '../../../shared/types/notify';
import type { RunpaneCommandToolSpec, RunpanePaneCreateRequest, RunpanePanelCreateRequest, RunpanePaneListResult, RunpanePanelListResult, RunpaneToolSpec } from '../../../shared/types/runpaneOrchestration';
import type { OrchestrationSessionCreateInput } from '../../../shared/types/orchestrationSession';

import { RUNPANE_CONTRACT } from '../../../shared/types/generatedRunpaneContract';
import { panelManager } from '../services/panelManager';
import { panelManager as terminalPanelStore } from '../test/setup';
import { terminalPanelManager } from '../services/terminalPanelManager';
import { databaseService as panelDatabase } from '../services/database';
import { ArchiveProgressManager } from '../services/archiveProgressManager';
import { WorktreeManager } from '../services/worktreeManager';
import { removeWorktreeViaTrash, waitForPendingWorktreeTrash } from '../services/worktreeTrash';
import { WorkspaceJournal } from '../services/workspaceJournal';
import { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { WorkspaceCursorStore } from '../services/workspaceCursorStore';
import { getChatTabManager } from '../services/chatTabs';
import { NamedLockService } from '../services/namedLockService';
import { NamedLockStore } from '../services/namedLockStore';
import { usageManager } from '../services/usage/usageManager';
import { gitSteps } from '../test/gitBudget';
import { CommandRunner } from '../utils/commandRunner';
import { PathResolver } from '../utils/pathResolver';
import { agentTranscripts } from '../services/agentTranscript';
import { claudeProjectDirName } from '../services/agentTranscript/claude';
import { watchAgainMessage } from '../services/autoContinue/wakeMessage';
import { typeIntoLocalTab } from './notify';
import { registerOrchestrationSessionHandlers } from './orchestrationSessions';
import { previewOrchestrationSessionArchive, registerRunpaneHandlers, submitOnlyToAgent, updateOrchestrationSession } from './runpane';
import type { TaskQueue } from '../services/taskQueue';
import { PaneError } from '../../../shared/paneError';
import Database from 'better-sqlite3-multiple-ciphers';
import { TodoService } from '../services/todos/todoService';
import type { PaneCommandValue } from '../daemon/commandRegistry';
import { bindMovedAway } from '../services/sessionMove/moveHold';
import { TodoStore } from '../services/todos/todoStore';
import { FakeHost } from '../services/todos/todoTestHost';
import { agentTerminalCommand, configuredAgent } from '../../../shared/agents';

/** The approvals table on its own, for tests that don't look at it. */
const memoryDatabase = () => new Database(':memory:');

// Transcript reads are real file I/O; these tests script what the transcript says.
const findUserTurnSince = vi.spyOn(agentTranscripts, 'findUserTurnSince');


vi.spyOn(panelManager, 'createPanel');
vi.spyOn(panelManager, 'getPanel');
vi.spyOn(panelManager, 'getPanelsForSession');
vi.spyOn(panelManager, 'updatePanel');
vi.spyOn(panelManager, 'setActivePanel');
vi.spyOn(panelManager, 'rememberActivePanel');
vi.spyOn(panelManager, 'ensureExplorerPanel');
vi.spyOn(panelManager, 'ensureDiffPanel');
vi.spyOn(terminalPanelManager, 'initializeTerminal');
vi.spyOn(terminalPanelManager, 'isTerminalInitialized');
vi.spyOn(terminalPanelManager, 'getTerminalSnapshot');
vi.spyOn(terminalPanelManager, 'waitForTerminalState');
vi.spyOn(terminalPanelManager, 'getCleanTerminalScrollback');
vi.spyOn(terminalPanelManager, 'writeToTerminal');
vi.spyOn(terminalPanelManager, 'getLastOutputAt');
vi.spyOn(terminalPanelManager, 'getOutputGeneration');
vi.spyOn(terminalPanelManager, 'getInputScreenText');
vi.spyOn(terminalPanelManager, 'getGhostScreenText');
vi.spyOn(terminalPanelManager, 'deliverPendingInitialInput');
vi.spyOn(terminalPanelManager, 'getAgentStatus');
vi.spyOn(terminalPanelManager, 'getForegroundProcess');
vi.spyOn(terminalPanelManager, 'readAgentInputBox');
vi.spyOn(terminalPanelManager, 'seemsAtAgentPrompt');
vi.spyOn(terminalPanelManager, 'hasLaunchCommandExited');
vi.spyOn(terminalPanelManager, 'relaunchInShell');
vi.spyOn(terminalPanelManager, 'isBracketedPasteEnabled');
vi.spyOn(terminalPanelManager, 'launchShellReadsPromptFile');
vi.spyOn(terminalPanelManager, 'launchShellIsPosix');
vi.spyOn(panelDatabase, 'getPanelBuffers');
vi.spyOn(usageManager, 'getPaneCosts');

const project: Project = {
  id: 1,
  name: 'Pane',
  path: '/repo/pane',
  active: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

const session: Session = {
  id: 'session-1',
  name: 'issue-252',
  prompt: '',
  worktreePath: '/repo/pane-worktrees/issue-252',
  status: 'stopped',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  output: [],
  jsonMessages: [],
  projectId: project.id,
};

const zeroUsageTotals = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  totalTokens: 0,
  messageCount: 0,
  estimatedCostUsd: 0,
  costIncomplete: false,
  cacheSavingsUsd: 0,
};

const paneCostOne = {
  ...zeroUsageTotals,
  paneId: session.id,
  paneName: session.name,
  worktreePath: session.worktreePath,
  repoId: project.id,
  archived: false,
  createdAtMs: session.createdAt.getTime(),
  inputTokens: 100,
  totalTokens: 100,
  messageCount: 1,
  estimatedCostUsd: 0.003,
  uncachedCostUsd: 0.003,
  uncachedInputTokens: 100,
  cacheHitRate: 0,
  byModel: [{
    ...zeroUsageTotals,
    model: 'claude-sonnet-5',
    provider: 'claude' as const,
    inputTokens: 100,
    totalTokens: 100,
    messageCount: 1,
    estimatedCostUsd: 0.003,
  }],
};

const paneCostTwo = {
  ...zeroUsageTotals,
  paneId: 'session-2',
  paneName: 'Other repo',
  worktreePath: '/repo/other-worktrees/task',
  repoId: 2,
  archived: true,
  createdAtMs: Date.parse('2026-01-02T00:00:00.000Z'),
  uncachedCostUsd: 0,
  uncachedInputTokens: 0,
  cacheHitRate: 0,
  byModel: [],
};

const terminalPanel: ToolPanel = {
  id: 'panel-1',
  sessionId: session.id,
  type: 'terminal',
  title: 'Codex',
  state: {
    isActive: true,
    customState: {
      agentType: 'codex',
      isCliPanel: true,
    },
  },
  metadata: {
    createdAt: '2026-01-01T00:00:00.000Z',
    lastActiveAt: '2026-01-01T00:01:00.000Z',
    position: 0,
  },
};

function openCodeComposer(text: string): string {
  return `  ┃\n  ┃  ${text.replaceAll('\n', '\n  ┃  ')}\n  ┃\n  ┃  Build\n  ╹▀▀▀▀▀▀▀▀▀▀▀▀\n  shift+tab agents  ctrl+p commands`;
}

/** Pi 1.5.0's composer between two rules, with its folder and stats footer. */
function piComposer(text: string, topRule = '─'.repeat(40)): string {
  return `${topRule}\n${text}\n${'─'.repeat(40)}\n/home/dev/repo (main)\n0.0%/128k (auto)          mock-model`;
}

function terminalSnapshot(
  text: string,
  activityStatus: 'active' | 'idle',
  agentType: 'claude' | 'codex' | 'cursor' | 'opencode' | 'pi' | 'agy' = 'codex',
  lastActivityTime = '2026-01-01T00:02:00.000Z',
) {
  return {
    initialized: true,
    scrollbackBuffer: text,
    screenText: text,
    alternateScreenBuffer: '',
    isAlternateScreen: false,
    activityStatus,
    lastActivityTime,
    isCliPanel: true,
    isCliReady: true,
    agentType,
  } as const;
}

function createServices(overrides: Partial<AppServices> = {}): AppServices {
  // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
  return {
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    app: {
      getVersion: vi.fn(() => '2.3.8'),
      isPackaged: false,
    } as AppServices['app'],
    getMainWindow: () => null,
    databaseService: {
      getDb: memoryDatabase,
      getSession: vi.fn((id: string) => {
        const pane = overrides.sessionManager?.getSession(id) ?? session;
        return {
          id: pane.id,
          worktree_name: 'fixture-worktree',
          worktree_path: pane.worktreePath,
          project_id: pane.projectId,
          is_main_repo: pane.isMainRepo,
          worktree_ownership: pane.worktreeOwnership,
        };
      }),
      getAllProjects: vi.fn(() => [project]),
      createProject: vi.fn((name: string, repoPath: string): Project => ({
        ...project,
        id: 2,
        name,
        path: repoPath,
        active: false,
      })),
    },
    configManager: {
      getConfig: vi.fn(() => ({
        agentContext: {
          managedAgentsMd: true,
        },
      })),
    },
    sessionManager: {
      emit: vi.fn(() => true),
      getAllSessions: vi.fn(() => [session]),
      getSessionsForProject: vi.fn(() => [session]),
      getSession: vi.fn(() => session),
      getProjectForSession: vi.fn(() => project),
      getPanelOutputs: vi.fn(() => [{
        sessionId: session.id,
        panelId: terminalPanel.id,
        type: 'stdout',
        data: 'ready\n',
        timestamp: new Date('2026-01-01T00:02:00.000Z'),
      }]),
      getProjectContext: vi.fn(() => ({
        project,
        commandRunner: new CommandRunner({ path: os.tmpdir() }),
      })),
      getProjectContextByProjectId: vi.fn(() => ({
        commandRunner: {
          wslContext: null,
          execAsync: vi.fn(async (command: string) => {
            if (command.includes('--version')) {
              return { stdout: 'codex 0.141.0\n', stderr: '' };
            }
            return { stdout: '/usr/local/bin/codex\n', stderr: '' };
          }),
        },
      })),
    },
    taskQueue: {
      ...idleSetupQueue(),
      createSessionAndWait: vi.fn(async () => ({ sessionId: session.id })),
    },
    analyticsManager: {
      track: vi.fn(),
      isEnabled: vi.fn(() => true),
      hashSessionId: vi.fn((id: string) => `hash-${id}`),
    },
    spotlightManager: {},
    worktreeManager: {
      listWorktrees: vi.fn(async () => []),
      getUpstream: vi.fn(async () => null),
      getSessionLocalBaseBranch: vi.fn(async () => 'main'),
    },
    gitStatusManager: {
      getGitStatus: vi.fn(async () => ({
        state: 'clean',
        hasUncommittedChanges: false,
        hasUntrackedFiles: false,
        ahead: 0,
        behind: 0,
        totalCommits: 0,
      })),
    },
    ...overrides,
  } as AppServices;
}

/** A setup queue with a free slot: setup runs at once and is already done. */
function idleSetupQueue(): Pick<TaskQueue, 'setupQueuePosition' | 'waitForSetup' | 'waitForSetupWithin'> {
  return { setupQueuePosition: vi.fn(() => undefined), waitForSetup: vi.fn(async () => {}), waitForSetupWithin: vi.fn(async () => 'finished' as const) };
}

const tempDirs: string[] = [];
const registryServices: AppServices[] = [];
afterEach(() => {
  for (const services of registryServices.splice(0)) {
    services.expectedReportTracker?.dispose();
    services.sessionInbox?.dispose();
    services.workspaceJournal?.dispose();
  }
  fs.rmSync(path.join(process.env.PANE_DIR!, 'expected-reports.json'), { force: true });
});

/**
 * A fresh repository on `main` with a commit identity, removed by `owner`'s cleanup (each test's,
 * by default). One `git` start: the identity is written to the repository's config directly,
 * because every process start costs a busy Windows runner a large share of a test's 5 s.
 */
function createTempGitRepo(name = 'repo', owner: string[] = tempDirs): string {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-test-'));
  owner.push(parent);
  const repoPath = path.join(parent, name);
  fs.mkdirSync(repoPath);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoPath, stdio: 'ignore' });
  fs.appendFileSync(path.join(repoPath, '.git', 'config'), '[user]\n\tname = Pane Test\n\temail = pane-test@example.invalid\n');
  return repoPath;
}

function configStub(value: Partial<ConfigManager>): ConfigManager {
  // SAFETY: chat tab creation reads only getConfig() from the config manager;
  // any other method call fails at its own site.
  return value as ConfigManager;
}

/**
 * Runs `run` with a stand-in installed Pane at one of its fixed install paths, as `runpane:doctor` looks for one. With none
 * installed, as on CI, doctor looks Pane up on PATH with `where`/`sh -lc` (5 s each), which a busy
 * runner can stretch past a test's 5 s.
 */
async function withInstalledPane<T>(run: () => Promise<T>): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-doctor-'));
  const key = process.platform === 'win32' ? 'LOCALAPPDATA' : 'HOME';
  const saved = process.env[key];
  process.env[key] = root;
  try {
    const installed = getRemoteDaemonExecutableCandidates().find(candidate => candidate.startsWith(root));
    if (!installed) throw new Error(`No install path under ${key} for ${process.platform}`);
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.writeFileSync(installed, '');
    fs.chmodSync(installed, 0o755);
    return await run();
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function createRegistry(services = createServices()): PaneCommandRegistry {
  const registry = new PaneCommandRegistry();
  // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
  registerRunpaneHandlers({} as never, services, registry);
  registryServices.push(services);
  return registry;
}

function registerSessionsDeleteStub(
  registry: PaneCommandRegistry,
  services: AppServices,
  options: {
    onArchive?: (sessionId: string) => Promise<void> | void;
    result?: { success: boolean; error?: string };
  } = {},
): ReturnType<typeof vi.fn> {
  const handler = vi.fn(async (sessionId: string, _options?: { removeExternalWorktree?: boolean }) => {
    if (options.result) {
      return options.result;
    }
    if (services.archiveProgressManager) {
      services.archiveProgressManager.addTask(sessionId, 'issue-252', 'issue-252-worktree', 'Pane', async () => {
        await options.onArchive?.(sessionId);
      });
    } else {
      setImmediate(() => options.onArchive?.(sessionId));
    }
    return { success: true };
  });
  registry.register('sessions:delete', handler);
  return handler;
}

describe('runpane IPC handlers', () => {
  beforeEach(() => {
    session.isFavorite = undefined;
    session.favoritePinnedAt = undefined;
    vi.mocked(panelManager.createPanel).mockReset();
    vi.mocked(panelManager.getPanel).mockReset();
    vi.mocked(panelManager.getPanelsForSession).mockReset();
    vi.mocked(panelManager.updatePanel).mockReset();
    vi.mocked(panelManager.setActivePanel).mockReset();
    vi.mocked(panelManager.rememberActivePanel).mockReset().mockResolvedValue();
    vi.mocked(panelManager.ensureExplorerPanel).mockReset().mockResolvedValue(undefined);
    vi.mocked(panelManager.ensureDiffPanel).mockReset().mockResolvedValue(undefined);
    vi.mocked(terminalPanelManager.initializeTerminal).mockReset();
    vi.mocked(terminalPanelManager.isTerminalInitialized).mockReset();
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReset();
    vi.mocked(terminalPanelManager.getCleanTerminalScrollback).mockReset();
    vi.mocked(panelDatabase.getPanelBuffers).mockReset().mockReturnValue(null);
    vi.mocked(terminalPanelManager.writeToTerminal).mockReset();
    vi.mocked(terminalPanelManager.getLastOutputAt).mockReset();
    vi.mocked(terminalPanelManager.getOutputGeneration).mockReset();
    vi.mocked(terminalPanelManager.getInputScreenText).mockReset();
    vi.mocked(terminalPanelManager.getGhostScreenText).mockReset();
    vi.mocked(terminalPanelManager.deliverPendingInitialInput).mockReset();
    vi.mocked(terminalPanelManager.getAgentStatus).mockReset();
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReset().mockReturnValue(undefined);
    vi.mocked(terminalPanelManager.readAgentInputBox).mockReset().mockReturnValue('none');
    vi.mocked(terminalPanelManager.seemsAtAgentPrompt).mockReset().mockResolvedValue(false);
    vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockReset().mockResolvedValue(false);
    vi.mocked(terminalPanelManager.relaunchInShell).mockReset().mockResolvedValue(undefined);
    vi.mocked(terminalPanelManager.isBracketedPasteEnabled).mockReset().mockReturnValue(false);
    vi.mocked(terminalPanelManager.launchShellReadsPromptFile).mockReset().mockReturnValue(true);
    vi.mocked(terminalPanelManager.launchShellIsPosix).mockReset().mockReturnValue(true);
    vi.mocked(terminalPanelManager.getOutputGeneration).mockReturnValue(0);
    vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('idle');
    findUserTurnSince.mockReset().mockResolvedValue({ state: null });
    vi.mocked(usageManager.getPaneCosts).mockResolvedValue({
      fromMs: Date.parse('2025-12-01T00:00:00.000Z'),
      toMs: Date.parse('2026-01-03T00:00:00.000Z'),
      pricingAsOf: 'bundled · 2026-08-26',
      byPane: {
        panes: [paneCostOne, paneCostTwo],
        unattributed: {
          ...zeroUsageTotals,
          uncachedCostUsd: 0,
          uncachedInputTokens: 0,
          cacheHitRate: 0,
          byModel: [],
        },
      },
      totals: paneCostOne,
    });

    vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) =>
      panelId === terminalPanel.id ? terminalPanel : undefined
    );
    // The real staged-launch path reads this store, not the IPC panelManager spy.
    // Do not retain an OpenCode panel from the preceding adoption fixture.
    terminalPanelStore.getPanel.mockReset().mockImplementation((panelId: string) => panelManager.getPanel(panelId));
    vi.mocked(panelManager.getPanelsForSession).mockImplementation((sessionId: string) =>
      sessionId === session.id ? [terminalPanel] : []
    );
    vi.mocked(panelManager.setActivePanel).mockResolvedValue();
    vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(null);
    vi.mocked(terminalPanelManager.getCleanTerminalScrollback).mockResolvedValue(null);
  });

  it('starts a created Session\'s agent so a first prompt can follow without opening it', async () => {
    const panel = { id: 'coordinator-panel', type: 'terminal' };
    const create = vi.fn(async () => ({ session: { id: 'coordinator' }, panel, internalSession: { id: 'coordinator-owner', worktreePath: '/sessions/coordinator' } }));
    // SAFETY: This command only reaches create; the stub reports a Session result.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { create } as never }));
    await registry.invoke('runpane:sessions:create', [{ name: 'Coordinator' }]);
    expect(terminalPanelManager.initializeTerminal).toHaveBeenCalledWith(panel, '/sessions/coordinator');
  });

  it('records a Pane on another computer under the id runpane sends, and never guesses between two of one name', async () => {
    const associateRemote = vi.fn(async (_selector: { sessionId?: string }, member: { machine: { id: string } }) => ({ id: 'coordinator', machine: member.machine }));
    const computers = [{ id: 'ssh-studio', label: 'studio', routes: [] }, { id: 'relay-studio', label: 'studio', routes: [] }];
    // SAFETY: This command reaches only the saved computers and these two Session methods.
    const registry = createRegistry(createServices({
      configManager: { getConfig: () => ({ remoteDaemon: { client: { computers } } }) } as never,
      orchestrationSessionManager: { associateRemote, remoteMachineForwardsReports: () => true } as never,
    }));
    const join = (machine: string) => registry.invoke('runpane:sessions:associate-remote', [{ selector: { sessionId: 'coordinator' }, machine, paneId: 'pane-1', name: 'build' }]);
    await expect(join('relay-studio')).resolves.toMatchObject({ machine: { id: 'relay-studio' } });
    // An older runpane sends the name.
    await expect(join('studio')).rejects.toMatchObject({ code: 'ERR_WORKSPACE_MACHINE_AMBIGUOUS', next: expect.stringContaining('Update runpane') });
    await expect(join('mini')).rejects.toMatchObject({ code: 'ERR_MACHINE_NOT_SAVED' });
    expect(associateRemote).toHaveBeenCalledOnce();
  });

  it('keeps a created Session and names the resume command when its agent cannot start', async () => {
    const create = vi.fn(async () => ({ session: { id: 'coordinator', name: 'Coordinator' }, panel: { id: 'coordinator-panel', type: 'terminal' }, internalSession: { id: 'coordinator-owner', worktreePath: '/sessions/coordinator' } }));
    vi.mocked(terminalPanelManager.initializeTerminal).mockRejectedValueOnce(new Error('spawn claude ENOENT.'));
    // SAFETY: This command only reaches create; the stub reports a Session result.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { create } as never }));
    await expect(registry.invoke('runpane:sessions:create', [{ name: 'Coordinator' }])).rejects.toMatchObject({
      code: 'ERR_SESSION_START_FAILED',
      message: 'Session “Coordinator” was created, but its agent did not start: spawn claude ENOENT.',
      next: expect.stringContaining('runpane panels resume --panel coordinator-panel'),
    });
  });

  it('preserves the requested Session pin through daemon create decoding', async () => {
    const create = vi.fn(async (input: OrchestrationSessionCreateInput) => ({
      session: { id: 'coordinator', name: input.name, isPinned: input.isPinned ?? false },
      panel: { id: 'coordinator-panel' },
      internalSession: { id: 'coordinator-owner' },
    }));
    // SAFETY: This command only reaches create; the stub reports its decoded input as a Session result.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { create } as never }));
    const result = await registry.invoke('runpane:sessions:create', [{ name: 'Coordinator', isPinned: true }]);
    expect(result).toMatchObject({ ok: true, session: { isPinned: true } });
    await expect(registry.invoke('runpane:sessions:create', [{ name: 'Invalid', isPinned: 'true' }]))
      .rejects.toThrow('expected boolean');
  });

  it('accepts OpenCode in RunPane Session create, update and set-agent', async () => {
    const view = { session: { id: 'coordinator', agent: 'opencode' }, panel: { id: 'coordinator-panel' }, internalSession: { id: 'coordinator-owner' } };
    const create = vi.fn(async () => view);
    const update = vi.fn(async () => view.session);
    const setAgent = vi.fn(async () => view);
    // SAFETY: These commands only reach the three supplied Session methods.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { create, update, setAgent } as never }));

    await expect(registry.invoke('runpane:sessions:create', [{ name: 'Coordinator', agent: 'opencode' }]))
      .resolves.toMatchObject({ ok: true, session: { agent: 'opencode' } });
    await expect(registry.invoke('runpane:sessions:update', [{ selector: { sessionId: 'coordinator' }, input: { agent: 'opencode' } }]))
      .resolves.toMatchObject({ ok: true, session: { agent: 'opencode' } });
    await expect(registry.invoke('runpane:sessions:set-agent', [{ selector: { name: 'Coordinator' }, agent: 'opencode' }]))
      .resolves.toMatchObject({ ok: true, session: { agent: 'opencode' } });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'Coordinator', agent: 'opencode' }));
    expect(update).toHaveBeenCalledWith({ sessionId: 'coordinator' }, expect.objectContaining({ agent: 'opencode' }));
    expect(setAgent).toHaveBeenCalledWith({ name: 'Coordinator' }, 'opencode');
  });

  // T-171: an agent in the Session switches or reloads its profile, as the menu does, from this computer only.
  it('switches and reloads a Session\'s profile for an agent, reports a generation, and refuses a remote caller', async () => {
    const session = { id: 'sales', name: 'Sales Follow Ups', agent: 'claude' };
    const switchProfileByCommand = vi.fn(async () => ({ session, previous: { agent: 'claude', ref: 'greenfield/orchestrator' }, effect: 'kept', applied: 'after-turn' }));
    const reloadProfileByCommand = vi.fn(async () => ({ session, applied: 'now' }));
    // SAFETY: These commands only reach the two supplied Session methods.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { switchProfileByCommand, reloadProfileByCommand } as never }));

    await expect(registry.invoke('runpane:sessions:switch-profile', [{ selector: { name: 'Sales Follow Ups' }, profile: 'tyler/sales' }]))
      .resolves.toEqual({ ok: true, session, previous: { agent: 'claude', ref: 'greenfield/orchestrator' }, effect: 'kept', applied: 'after-turn', generation: expect.any(Number) });
    expect(switchProfileByCommand).toHaveBeenLastCalledWith({ name: 'Sales Follow Ups' }, { ref: 'tyler/sales', newConversation: false }, 'agent');
    // --variant is the profile's variant; --new-conversation and --expect-revision pass through.
    await registry.invoke('runpane:sessions:switch-profile', [{ selector: { sessionId: 'sales' }, profile: 'greenfield/orchestrator', variant: 'fast', agent: 'claude', newConversation: true, expectedRevision: 7 }]);
    expect(switchProfileByCommand).toHaveBeenLastCalledWith({ sessionId: 'sales' }, { ref: 'greenfield/orchestrator:fast', agent: 'claude', newConversation: true, expectedRevision: 7 }, 'agent');
    await expect(registry.invoke('runpane:sessions:switch-profile', [{ selector: { sessionId: 'sales' }, profile: 'greenfield/orchestrator:codex', variant: 'fast' }]))
      .rejects.toMatchObject({ code: 'SESSION_PROFILE_VARIANT_CONFLICT' });
    await expect(registry.invoke('runpane:sessions:reload-profile', [{ selector: { sessionId: 'sales' } }]))
      .resolves.toEqual({ ok: true, session, applied: 'now', generation: expect.any(Number) });
    expect(reloadProfileByCommand).toHaveBeenCalledWith({ sessionId: 'sales' }, 'agent');

    switchProfileByCommand.mockClear();
    reloadProfileByCommand.mockClear();
    await expect(registry.invokeRemote('runpane:sessions:switch-profile', [{ selector: { sessionId: 'sales' }, profile: 'tyler/sales' }]))
      .rejects.toMatchObject({ code: 'SESSION_PROFILE_LOCAL_ONLY' });
    await expect(registry.invokeRemote('runpane:sessions:reload-profile', [{ selector: { sessionId: 'sales' } }]))
      .rejects.toMatchObject({ code: 'SESSION_PROFILE_LOCAL_ONLY' });
    expect(switchProfileByCommand).not.toHaveBeenCalled();
    expect(reloadProfileByCommand).not.toHaveBeenCalled();
  });

  it('rejects unknown RunPane Session agents before calling the manager', async () => {
    const create = vi.fn();
    const update = vi.fn();
    const setAgent = vi.fn();
    // SAFETY: Invalid agents must be rejected before any manager method is reached.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { create, update, setAgent } as never }));

    for (const agent of ['aider', 'constructor', 'toString', '__proto__']) {
      await expect(registry.invoke('runpane:sessions:create', [{ name: 'Invalid', agent }])).rejects.toThrow('expected one of');
      await expect(registry.invoke('runpane:sessions:update', [{ selector: { sessionId: 'coordinator' }, input: { agent } }]))
        .rejects.toThrow('expected one of');
      await expect(registry.invoke('runpane:sessions:set-agent', [{ selector: { sessionId: 'coordinator' }, agent }]))
        .rejects.toThrow('expected one of');
    }
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(setAgent).not.toHaveBeenCalled();
  });

  it('rejects a Session update payload with every problem named and leaves the Session unchanged', async () => {
    const update = vi.fn();
    // SAFETY: This command only reaches update, which must not be called for an invalid payload.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { update } as never }));
    const input = {
      outputs: [{}],
      evidence: [{ label: 'x', url: 'ftp://x', addedAt: 'now' }],
      decisions: [1],
    };

    const failure = registry.invoke('runpane:sessions:update', [{ selector: { sessionId: 'coordinator' }, input }]);

    await expect(failure).rejects.toMatchObject({
      code: 'ERR_SESSION_PAYLOAD_INVALID',
      message: 'The Session update payload has 6 problems: decisions[0]: expected string; '
        + 'evidence[0].url: expected a URL starting with https://, http://, file:// or grain://; '
        + 'evidence[0].addedAt: expected an ISO 8601 date such as 2026-10-14T09:30:00Z; '
        + 'outputs[0].label: missing; outputs[0].url: missing; outputs[0].addedAt: missing. Nothing was changed.',
      next: expect.stringContaining('outputs and evidence items are {"label": string'),
    });
    expect(update).not.toHaveBeenCalled();
  });

  it('names a missing Session name with every other create payload problem, as the CLIs expect', async () => {
    const create = vi.fn();
    // SAFETY: This command only reaches create, which must not be called for an invalid payload.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { create } as never }));

    // The Python CLI forwards this payload unchanged; scripts/test-runpane-python-parity.js expects this wording.
    const failure = registry.invoke('runpane:sessions:create', [{ outputs: [{ label: 'result' }] }]);

    await expect(failure).rejects.toMatchObject({
      code: 'ERR_SESSION_PAYLOAD_INVALID',
      message: 'The Session create payload has 3 problems: name: missing; '
        + 'outputs[0].url: missing; outputs[0].addedAt: missing. Nothing was changed.',
      next: expect.stringContaining('runpane agent-context --command "sessions create"'),
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('passes a well-formed Session update payload through unchanged', async () => {
    const update = vi.fn(async () => ({ id: 'coordinator', revision: 2 }));
    // SAFETY: This command only reaches update; the stub returns the minimal Session the handler forwards.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { update } as never }));
    const input = {
      decisions: ['Ship'],
      outputs: [{ label: 'PR', url: 'https://github.com/o/r/pull/1', addedAt: '2026-10-14T09:30:00Z', kind: 'pull-request' }],
      expectedRevision: 1,
    };

    await registry.invoke('runpane:sessions:update', [{ selector: { sessionId: 'coordinator' }, input }]);

    expect(update).toHaveBeenCalledWith({ sessionId: 'coordinator' }, input);
  });

  describe('local failure telemetry', () => {
    it('reports sanitized thrown failures once while keeping command error behavior', async () => {
      const services = createServices();
      const registry = createRegistry(services);
      const error = Object.assign(new Error('EACCES /Users/private/repo token=secret prompt'), { code: 'EACCES' });
      error.name = 'private-secret';
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation(() => { throw error; });
      for (let i = 0; i < 50; i++) {
        await expect(registry.invoke('runpane:panels:input', [{ panelId: terminalPanel.id, input: 'secret prompt' }])).rejects.toThrow(error);
      }
      expect(services.analyticsManager?.track).toHaveBeenCalledTimes(1);
      expect(services.analyticsManager?.track).toHaveBeenCalledWith('runpane_local_control_failed', {
        action: 'panels:input', status: 'failure', command_ok: false, failure_kind: 'thrown',
        error_type: 'Error', error_code: 'EACCES', failure_category: 'permission',
      });
    });

    it('keeps a handled submit failure observable without sending its screen or prompt', async () => {
      const services = createServices();
      const registry = createRegistry(services);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('private terminal contents', 'idle'));
      const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'private prompt' }]);
      expect(result).toMatchObject({ ok: false, blocked: { kind: 'composer-unknown' } });
      expect(services.analyticsManager?.track).toHaveBeenCalledWith('runpane_local_control_failed', {
        action: 'panels:submit', status: 'failure', command_ok: false, failure_kind: 'handled',
        error_type: 'Error', error_code: 'unknown', failure_category: 'unknown',
      });
    });

    it('does not report successful polling or normal wait deadlines as failures', async () => {
      const services = createServices();
      const registry = createRegistry(services);
      for (let i = 0; i < 20; i++) await registry.invoke('runpane:panes:list', [{}]);
      const result = await registry.invoke('runpane:panels:wait', [{ panelId: terminalPanel.id, condition: 'ready', timeoutMs: 1, intervalMs: 1 }]);
      expect(result).toMatchObject({ ok: false, timedOut: true });
      expect(services.analyticsManager?.track).not.toHaveBeenCalled();
    });

    it('honors analytics opt-out for local failures', async () => {
      const services = createServices();
      vi.mocked(services.analyticsManager!.isEnabled).mockReturnValue(false);
      await expect(createRegistry(services).invoke('runpane:panels:input', [{ panelId: 'missing', input: 'private' }])).rejects.toThrow();
      expect(services.analyticsManager?.track).not.toHaveBeenCalled();
    });

    it('reports a failure an agent repeats all day once, and again the next day', async () => {
      vi.useFakeTimers();
      const services = createServices();
      const registry = createRegistry(services);
      const fail = (operation: string) => expect(registry.invoke(`runpane:panels:${operation}`, [{ panelId: 'missing', input: 'private' }])).rejects.toThrow();
      for (let hour = 0; hour < 24; hour++) {
        await fail('input');
        await fail('screen');
        await vi.advanceTimersByTimeAsync(60 * 60_000);
      }
      expect(services.analyticsManager?.track).toHaveBeenCalledTimes(2);
      await fail('input');
      expect(services.analyticsManager?.track).toHaveBeenCalledTimes(3);
      vi.useRealTimers();
    });
  });

  describe('runpane:panes:adopt', () => {
    function adoptionServices(repoPath: string, worktreePath: string, duplicate = false): AppServices {
      const adoptionProject = { ...project, path: repoPath };
      const commandRunner = new CommandRunner(adoptionProject);
      // SAFETY: These test doubles provide the exact service members exercised by adoption.
      return createServices({
        databaseService: {
      getDb: memoryDatabase,
          ...createServices().databaseService,
          getAllProjects: vi.fn(() => [adoptionProject]),
          getAllSessionsIncludingArchived: vi.fn(() => duplicate
            ? [{ id: 'existing', name: 'Existing', worktree_path: worktreePath }]
            : []),
          deleteArchivedSessionPermanently: vi.fn(() => true),
        // SAFETY: This fixture implements the database methods used by the handler.
        } as never,
        sessionManager: {
          ...createServices().sessionManager,
          getProjectContextByProjectId: vi.fn(() => ({
            project: adoptionProject,
            pathResolver: new PathResolver(adoptionProject),
            commandRunner,
          })),
          createSession: vi.fn(async () => ({ ...session, worktreePath, worktreeOwnership: 'external' })),
          updateSession: vi.fn(async () => undefined),
          getSession: vi.fn(() => ({ ...session, status: 'stopped', worktreePath, worktreeOwnership: 'external' })),
          emitSessionCreated: vi.fn(),
          archiveSession: vi.fn(async () => undefined),
        // SAFETY: This fixture implements the session-manager methods used by the handler.
        } as never,
        worktreeManager: {
          ...createServices().worktreeManager,
          listWorktrees: vi.fn(async () => [{ path: worktreePath, branch: 'feature' }]),
        // SAFETY: This fixture implements the worktree-manager method used by the handler.
        } as never,
      });
    }

    it('resolves symlinks and previews a registered worktree without mutation', async () => {
      const repoPath = createTempGitRepo('adopt-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), 'adopt-worktree');
      execFileSync('git', ['worktree', 'add', '-b', 'feature', worktreePath], { cwd: repoPath, stdio: 'ignore' });
      const symlinkPath = path.join(path.dirname(repoPath), 'adopt-link');
      fs.symlinkSync(worktreePath, symlinkPath, process.platform === 'win32' ? 'junction' : 'dir');
      const services = adoptionServices(repoPath, worktreePath);

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: symlinkPath, name: 'Adopted', tool: { agent: 'codex' } }],
        dryRun: true,
      }]);

      expect(result).toMatchObject({ ok: true, items: [{ ok: true, worktreePath: fs.realpathSync.native(worktreePath) }] });
      expect(services.sessionManager.createSession).not.toHaveBeenCalled();
      expect(panelManager.createPanel).not.toHaveBeenCalled();
    });

    it('keeps an adopted Pane when the --focus request cannot be delivered', async () => {
      const repoPath = createTempGitRepo('adopt-focus-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), 'adopt-focus-worktree');
      execFileSync('git', ['worktree', 'add', '-b', 'feature', worktreePath], { cwd: repoPath, stdio: 'ignore' });
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      setPaneRuntime({
        eventSink: { send: (channel: string) => { if (channel === 'pane:focus-requested') throw new Error('sink closed'); } },
        getConfigManager: () => { throw new Error('unused'); },
        getPtyHostRuntime: () => null,
        getWebviewContextMap: () => new Map(),
      });
      try {
        const services = adoptionServices(repoPath, worktreePath);
        const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
          repo: { id: project.id },
          focus: true,
          panes: [{ path: worktreePath, name: 'Adopted', tool: { command: 'bash' } }],
        }]);

        expect(result).toMatchObject({ ok: true, items: [{ ok: true, paneId: session.id }] });
        expect(services.sessionManager.archiveSession).not.toHaveBeenCalled();
      } finally {
        resetPaneRuntimeForTests();
      }
    });

    it('refuses paths outside the selected repo and duplicate canonical paths', async () => {
      const repoPath = createTempGitRepo('guard-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const otherPath = createTempGitRepo('other-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: otherPath, stdio: 'ignore' });
      const baseRequest = { repo: { id: project.id }, panes: [{ path: otherPath, name: 'Other', tool: { agent: 'codex' } }], dryRun: true };

      const wrongRepo = await createRegistry(adoptionServices(repoPath, path.join(repoPath, 'expected')))
        .invoke('runpane:panes:adopt', [baseRequest]);
      expect(wrongRepo).toMatchObject({ ok: false, items: [{ error: { message: expect.stringContaining('not a git worktree') } }] });

      const duplicateAlias = path.join(path.dirname(otherPath), 'other-alias');
      fs.symlinkSync(otherPath, duplicateAlias, process.platform === 'win32' ? 'junction' : 'dir');
      const duplicateServices = adoptionServices(otherPath, otherPath, true);
      vi.mocked(duplicateServices.databaseService.getAllSessionsIncludingArchived).mockReturnValue([
        // SAFETY: This minimal persisted-session fixture supplies the fields used by duplicate validation.
        { id: 'existing', name: 'Existing', worktree_path: duplicateAlias } as never,
      ]);
      const duplicate = await createRegistry(duplicateServices)
        .invoke('runpane:panes:adopt', [baseRequest]);
      expect(duplicate).toMatchObject({ ok: false, items: [{ error: { message: expect.stringContaining('already registered') } }] });
    });

    it.each([false, true])('adopts a pane with stored identity and launch=%s', async (launch) => {
      const repoPath = createTempGitRepo('create-adopt-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), 'create-adopt-worktree');
      execFileSync('git', ['worktree', 'add', '-b', 'create-adopt', worktreePath], { cwd: repoPath, stdio: 'ignore' });
      const services = adoptionServices(repoPath, worktreePath);
      const adoptedPanel = { ...terminalPanel, state: { ...terminalPanel.state, customState: { agentType: 'codex' as const, agentSessionId: 'thread-1' } } };
      vi.mocked(panelManager.createPanel).mockResolvedValue(adoptedPanel);
      vi.mocked(panelManager.getPanel).mockReturnValue(adoptedPanel);
      terminalPanelStore.getPanel.mockReturnValue(adoptedPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Adopted', tool: { agent: 'codex' }, resume: 'thread-1', launch }],
      }]);

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, items: [{ ok: true, sessionId: session.id }] });
      expect(panelManager.createPanel).toHaveBeenCalledTimes(1);
      expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
        initialState: expect.objectContaining({ agentType: 'codex', agentSessionId: 'thread-1', initialCommand: launch ? 'codex --yolo' : undefined, resumeDirectory: worktreePath }),
      }));
      if (!launch) {
        expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, 'codex --yolo resume "thread-1"');
      }
      expect(services.sessionManager.emitSessionCreated).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'stopped' }),
        expect.objectContaining({ createDefaultTerminalOnCreate: false }),
      );
    });

    it('adopts an OpenCode session id and passes it to the launch command exactly once', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('opencode-resume-adopt');
      const services = adoptionServices(repoPath, worktreePath);
      let createdPanel: ToolPanel | undefined;
      vi.mocked(panelManager.createPanel).mockImplementation(async (request) => {
        createdPanel = {
          ...terminalPanel,
          title: request.title ?? '',
          state: {
            isActive: false,
            customState: {
              // SAFETY: The create request is for a terminal panel, so its initial state is TerminalPanelState.
              ...(request.initialState as TerminalPanelState),
            },
          },
        };
        return createdPanel;
      });
      vi.mocked(panelManager.getPanel).mockImplementation(() => createdPanel);
      terminalPanelStore.getPanel.mockImplementation(() => createdPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{
          path: worktreePath,
          name: 'OpenCode existing',
          tool: { agent: 'opencode' },
          resume: 'ses_existing',
        }],
      }]);

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, items: [{ ok: true }] });
      expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
        initialState: expect.objectContaining({
          agentType: 'opencode',
          agentSessionId: 'ses_existing',
          hasClaudeSessionId: false,
        }),
      }));
      expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(1);
      expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(
        terminalPanel.id,
        'opencode --auto --session "ses_existing"',
      );
    });

    it('adopts a pi session id and opens it with --session-id', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('pi-resume-adopt');
      const services = adoptionServices(repoPath, worktreePath);
      let createdPanel: ToolPanel | undefined;
      vi.mocked(panelManager.createPanel).mockImplementation(async (request) => {
        createdPanel = {
          ...terminalPanel,
          title: request.title ?? '',
          // SAFETY: The create request is for a terminal panel, so its initial state is TerminalPanelState.
          state: { isActive: false, customState: { ...(request.initialState as TerminalPanelState) } },
        };
        return createdPanel;
      });
      vi.mocked(panelManager.getPanel).mockImplementation(() => createdPanel);
      terminalPanelStore.getPanel.mockImplementation(() => createdPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);
      const sessionId = '01a1c24e-73d0-7736-9703-bb8b6ac1bcf0';

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Pi existing', tool: { agent: 'pi' }, resume: sessionId }],
      }]);

      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, items: [{ ok: true }] });
      expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
        initialState: expect.objectContaining({ agentType: 'pi', agentSessionId: sessionId, hasClaudeSessionId: false }),
      }));
    });

    it.each(['-leading-dash', 'has space', 'semi;colon'])(
      'rejects invalid pi resume %j before dry-run output or mutation',
      async (resume) => {
        const { repoPath, worktreePath } = createAdoptWorktree(`invalid-pi-${resume.length}`);
        const services = adoptionServices(repoPath, worktreePath);

        const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
          repo: { id: project.id },
          dryRun: true,
          panes: [{ path: worktreePath, name: 'Invalid Pi', tool: { agent: 'pi' }, resume }],
        }]);

        expect(result).toMatchObject({ ok: false, items: [{ ok: false, error: { message: expect.stringMatching(/Pi --resume must be a session id matching/) } }] });
        expect(services.sessionManager.createSession).not.toHaveBeenCalled();
        expect(panelManager.createPanel).not.toHaveBeenCalled();
      },
    );

    it('adopts an Antigravity conversation by UUID and rejects non-UUIDs or commands with their own selector', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('agy-adopt');
      const services = adoptionServices(repoPath, worktreePath);
      let createdPanel: ToolPanel | undefined;
      vi.mocked(panelManager.createPanel).mockImplementation(async (request) => {
        createdPanel = {
          ...terminalPanel,
          title: request.title ?? '',
          // SAFETY: The create request is for a terminal panel, so its initial state is TerminalPanelState.
          state: { isActive: false, customState: { ...(request.initialState as TerminalPanelState) } },
        };
        return createdPanel;
      });
      vi.mocked(panelManager.getPanel).mockImplementation(() => createdPanel);
      terminalPanelStore.getPanel.mockImplementation(() => createdPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);
      const conversationId = '9185c7d9-2fb6-4d7c-b961-60653809aee6';

      const adopted = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Agy existing', tool: { agent: 'agy' }, resume: conversationId }],
      }]);
      expect(adopted, JSON.stringify(adopted)).toMatchObject({ ok: true, items: [{ ok: true }] });
      expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
        initialState: expect.objectContaining({ agentType: 'agy', agentSessionId: conversationId, hasClaudeSessionId: false }),
      }));

      const badId = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        dryRun: true,
        panes: [{ path: worktreePath, name: 'Invalid Agy', tool: { agent: 'agy' }, resume: 'latest' }],
      }]);
      expect(badId).toMatchObject({
        ok: false,
        items: [{ ok: false, error: { message: expect.stringMatching(/Antigravity --resume must be a session id matching/) } }],
      });

      const ownSelector = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        dryRun: true,
        panes: [{ path: worktreePath, name: 'Own selector', tool: { command: 'agy -c' }, resume: conversationId }],
      }]);
      expect(ownSelector).toMatchObject({
        ok: false,
        items: [{ ok: false, error: { message: expect.stringMatching(/--resume needs a plain Antigravity command/) } }],
      });
    });

    it.each(['', 'thread-1', 'ses_bad-value', ' ses_existing '])(
      'rejects invalid OpenCode resume %j before dry-run output or mutation',
      async (resume) => {
        const { repoPath, worktreePath } = createAdoptWorktree(`invalid-opencode-${resume.length}`);
        const services = adoptionServices(repoPath, worktreePath);

        const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
          repo: { id: project.id },
          dryRun: true,
          panes: [{ path: worktreePath, name: 'Invalid OpenCode', tool: { agent: 'opencode' }, resume }],
        }]);

        expect(result).toMatchObject({
          ok: false,
          items: [{ ok: false, error: { message: expect.stringMatching(/OpenCode --resume must be a session id matching \^ses_/) } }],
        });
        expect(services.sessionManager.createSession).not.toHaveBeenCalled();
        expect(panelManager.createPanel).not.toHaveBeenCalled();
        expect(terminalPanelManager.initializeTerminal).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['dry-run', true, 123],
      ['mutation', false, null],
    ])('rejects a non-string OpenCode resume on the %s path before normalization or mutation', async (_name, dryRun, resume) => {
      const services = adoptionServices(project.path, '/not-used');

      await expect(createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        dryRun,
        panes: [{ path: '/not-used', name: 'Invalid OpenCode', tool: { agent: 'opencode' }, resume }],
      }])).rejects.toThrow(/OpenCode --resume must be a string matching \^ses_/);

      expect(services.sessionManager.createSession).not.toHaveBeenCalled();
      expect(panelManager.createPanel).not.toHaveBeenCalled();
      expect(terminalPanelManager.initializeTerminal).not.toHaveBeenCalled();
    });

    it('keeps wrapped OpenCode commands opaque and preserves wrapper resume rejection', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('wrapped-opencode-adopt');
      const services = adoptionServices(repoPath, worktreePath);
      const registry = createRegistry(services);

      const preview = await registry.invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        dryRun: true,
        panes: [{ path: worktreePath, name: 'Wrapped OpenCode', tool: { command: 'agent-farm opencode', agentType: 'opencode' } }],
      }]);
      const rejected = await registry.invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        dryRun: true,
        panes: [{ path: worktreePath, name: 'Wrapped OpenCode', tool: { command: 'agent-farm opencode', agentType: 'opencode' }, resume: 'bad' }],
      }]);

      expect(preview).toMatchObject({
        ok: true,
        items: [{ tool: { command: 'agent-farm opencode', agent: 'opencode' } }],
      });
      expect(rejected).toMatchObject({
        ok: false,
        items: [{ error: { message: expect.stringContaining('--resume needs a built-in agent') } }],
      });
      expect(services.sessionManager.createSession).not.toHaveBeenCalled();
      expect(panelManager.createPanel).not.toHaveBeenCalled();
    });

    it('keeps an adopted OpenCode session id available when readiness times out', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('opencode-timeout-adopt');
      const services = adoptionServices(repoPath, worktreePath);
      let createdPanel: ToolPanel | undefined;
      vi.mocked(panelManager.createPanel).mockImplementation(async (request) => {
        createdPanel = {
          ...terminalPanel,
          title: request.title ?? '',
          state: {
            isActive: false,
            customState: {
              // SAFETY: The create request is for a terminal panel, so its initial state is TerminalPanelState.
              ...(request.initialState as TerminalPanelState),
            },
          },
        };
        return createdPanel;
      });
      vi.mocked(panelManager.getPanel).mockImplementation(() => createdPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
        ...terminalSnapshot('OpenCode is starting', 'idle', 'opencode'),
        isCliReady: false,
      });

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        waitReady: true,
        readyTimeoutMs: 1,
        panes: [{
          path: worktreePath,
          name: 'OpenCode timeout',
          tool: { agent: 'opencode' },
          resume: 'ses_retryable',
          launch: true,
        }],
      }]);

      expect(result).toMatchObject({
        ok: false,
        items: [{
          readiness: { timedOut: true, state: { agentType: 'opencode', isCliReady: false } },
        }],
      });
      expect(createdPanel?.state.customState).toMatchObject({ agentSessionId: 'ses_retryable' });
    });

    it('associates adopted panes with the calling Session and reports association failures', async () => {
      const repoPath = createTempGitRepo('associate-adopt-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), 'associate-adopt-worktree');
      execFileSync('git', ['worktree', 'add', '-b', 'associate-adopt', worktreePath], { cwd: repoPath, stdio: 'ignore' });
      const associate = vi.fn(async () => ({}));
      // SAFETY: The handler only calls associate on the Sessions manager.
      const services = { ...adoptionServices(repoPath, worktreePath), orchestrationSessionManager: { associate, approvalSession: () => undefined } as never };
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async () => {
        expect(associate).toHaveBeenCalledWith({ sessionId: 'orchestrator-1' }, { paneId: session.id });
      });
      const request = {
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Adopted', tool: { agent: 'codex' } }],
        associateSession: 'orchestrator-1',
      };

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [request]);

      expect(associate).toHaveBeenCalledWith({ sessionId: 'orchestrator-1' }, { paneId: session.id });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, items: [{ ok: true, association: { sessionId: 'orchestrator-1', ok: true } }] });

      associate.mockRejectedValueOnce(new Error('Pane is already associated with Session Other'));
      const failed = await createRegistry(services).invoke('runpane:panes:adopt', [request]);
      expect(failed).toMatchObject({
        ok: true,
        items: [{ ok: true, association: {
          ok: false,
          error: `Could not add Pane ${session.id} to Session orchestrator-1: Pane is already associated with Session Other. The Pane was created and kept. Add it with \`runpane sessions associate --session orchestrator-1 --pane ${session.id}\`.`,
        } }],
      });
    });

    it('points a missing Session at the Session list instead of repeating it', async () => {
      const repoPath = createTempGitRepo('associate-missing-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), 'associate-missing-worktree');
      execFileSync('git', ['worktree', 'add', '-b', 'associate-missing', worktreePath], { cwd: repoPath, stdio: 'ignore' });
      const associate = vi.fn(async () => { throw new PaneError('ERR_SESSION_NOT_FOUND', 'Session typo not found'); });
      // SAFETY: The handler only calls associate on the Sessions manager.
      const services = { ...adoptionServices(repoPath, worktreePath), orchestrationSessionManager: { associate, approvalSession: () => undefined } as never };
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Adopted', tool: { agent: 'codex' } }],
        associateSession: 'typo',
      }]);

      expect(result).toMatchObject({ items: [{ ok: true, association: {
        ok: false,
        error: `Could not add Pane ${session.id} to Session typo: Session typo not found. The Pane was created and kept. Pick the Session's id from \`runpane sessions list --json\`, then run \`runpane sessions associate --session <id> --pane ${session.id}\`.`,
      } }] });
    });

    it('does not associate panes when no Session is given', async () => {
      const repoPath = createTempGitRepo('no-associate-adopt-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), 'no-associate-adopt-worktree');
      execFileSync('git', ['worktree', 'add', '-b', 'no-associate-adopt', worktreePath], { cwd: repoPath, stdio: 'ignore' });
      const associate = vi.fn(async () => ({}));
      // SAFETY: The handler only calls associate on the Sessions manager.
      const services = { ...adoptionServices(repoPath, worktreePath), orchestrationSessionManager: { associate, approvalSession: () => undefined } as never };
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Adopted', tool: { agent: 'codex' } }],
      }]);

      expect(associate).not.toHaveBeenCalled();
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, items: [expect.not.objectContaining({ association: expect.anything() })] });
    });

    it("joins a Pane adopted from a tab in a Session's Pane to that Session, unless noAssociate", async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('caller-adopt');
      const callerTab = { ...terminalPanel, id: 'worker-tab', sessionId: 'worker-pane' };
      vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) => [callerTab, terminalPanel].find(panel => panel.id === panelId));
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);
      const associate = vi.fn(async () => ({}));
      const approvalSession = (paneId: string) => (paneId === 'worker-pane' ? { id: 'session-a' } : undefined);
      // SAFETY: The handler only calls associate and approvalSession on the Sessions manager.
      const services = { ...adoptionServices(repoPath, worktreePath), orchestrationSessionManager: { associate, approvalSession } as never };
      const request = { repo: { id: project.id }, callerPanelId: callerTab.id, panes: [{ path: worktreePath, name: 'Adopted', tool: { agent: 'codex' } }] };

      const joined = await createRegistry(services).invoke('runpane:panes:adopt', [request]);
      expect(joined, JSON.stringify(joined)).toMatchObject({ items: [{ ok: true, association: { sessionId: 'session-a', ok: true } }] });

      associate.mockClear();
      await createRegistry(services).invoke('runpane:panes:adopt', [{ ...request, noAssociate: true }]);
      expect(associate).not.toHaveBeenCalled();
    });

    function createAdoptWorktree(name: string) {
      const repoPath = createTempGitRepo(`${name}-repo`);
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), `${name}-worktree`);
      execFileSync('git', ['worktree', 'add', '-b', name, worktreePath], { cwd: repoPath, stdio: 'ignore' });
      return { repoPath, worktreePath };
    }

    it('launches an adopted agent with a prompt and reports its delivery like create', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('prompt-adopt');
      const services = adoptionServices(repoPath, worktreePath);
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      const claudePanel = {
        ...terminalPanel,
        title: 'Claude Code',
        state: { isActive: false, customState: { agentType: 'claude', initialInputSentAt: '2026-01-01T00:02:00.000Z' } },
      } as ToolPanel;
      vi.mocked(panelManager.createPanel).mockResolvedValue(claudePanel);
      vi.mocked(panelManager.getPanel).mockReturnValue(claudePanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
        ...terminalSnapshot(`${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}\n`, 'idle', 'claude'),
      });
      // A launch argument counts only once the transcript shows Claude took it.
      findUserTurnSince.mockResolvedValue({ state: 'taken', file: '/transcript.jsonl' });

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        waitReady: true,
        readyTimeoutMs: 100,
        panes: [{
          path: worktreePath,
          name: 'Adopted',
          tool: { agent: 'claude', initialInput: 'Read and follow prompt.md' },
          launch: true,
        }],
      }]);

      expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
        initialState: expect.objectContaining({
          initialCommand: agentTerminalCommand('claude'),
          initialInput: 'Read and follow prompt.md',
          initialInputMode: 'argument',
          agentType: 'claude',
        }),
        activate: false,
      }));
      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      expect(result, JSON.stringify(result)).toMatchObject({
        ok: true,
        items: [{
          ok: true,
          sessionId: session.id,
          panelId: claudePanel.id,
          readiness: { ok: true, condition: 'ready' },
          initialInput: { delivered: true, submitted: true, strategy: 'argument', verifiedSubmitted: true, delivery: { state: 'taken' } },
          nextCommand: expect.stringContaining(`--panel ${claudePanel.id}`),
        }],
      });
    });

    it('sends a resumed conversation its prompt through the composer', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('resume-prompt-adopt');
      const services = adoptionServices(repoPath, worktreePath);
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{
          path: worktreePath,
          name: 'Adopted',
          tool: { agent: 'codex', initialInput: 'Continue with step 2' },
          resume: 'thread-1',
          launch: true,
        }],
      }]);

      expect(result).toMatchObject({ ok: true, items: [{ ok: true }] });
      const initialState = vi.mocked(panelManager.createPanel).mock.calls[0][0].initialState;
      expect(initialState).toMatchObject({
        initialCommand: agentTerminalCommand('codex'),
        resumeDirectory: expect.any(String),
        initialInput: 'Continue with step 2',
        initialInputSubmitStrategy: 'codex-ctrl-enter',
        agentSessionId: 'thread-1',
        hasClaudeSessionId: false,
      });
      expect(initialState).not.toHaveProperty('initialInputMode');
    });

    it('refuses an adopt prompt without launch instead of dropping it', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('unlaunched-prompt-adopt');
      const services = adoptionServices(repoPath, worktreePath);

      await expect(createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Adopted', tool: { agent: 'codex', initialInput: 'Do the thing' } }],
      }])).rejects.toThrow('has a prompt but no launch');
      expect(services.sessionManager.createSession).not.toHaveBeenCalled();
      expect(panelManager.createPanel).not.toHaveBeenCalled();
    });

    it('adopts a wrapper launch with its declared agent and runs the command unchanged', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('wrapper-adopt');
      const services = adoptionServices(repoPath, worktreePath);
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{
          path: worktreePath,
          name: 'Farm',
          tool: { command: 'agent-farm run free-range', agentType: 'claude' },
          launch: true,
        }],
      }]);

      expect(result, JSON.stringify(result)).toMatchObject({
        ok: true,
        items: [{ ok: true, tool: { command: 'agent-farm run free-range', agent: 'claude', title: 'Claude Code' } }],
      });
      expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
        initialState: expect.objectContaining({
          initialCommand: 'agent-farm run free-range',
          launchCommand: 'agent-farm run free-range',
          agentType: 'claude',
          agentDetection: 'declared',
          launchMode: 'wrapped',
          isCliPanel: true,
        }),
      }));
    });

    it('stages a wrapped adopt\'s long prompt in the composer and never rewrites the wrapper command', async () => {
      const { repoPath, worktreePath } = createAdoptWorktree('wrapper-prompt-adopt');
      const services = adoptionServices(repoPath, worktreePath);
      // Longer than the 512-character threshold and multi-line, as a --prompt-file brief is.
      const longPrompt = `Implement step one.\n${'Keep the wrapper command exactly as given. '.repeat(20).trim()}`;
      const rule = '─'.repeat(40);
      const claudeComposer = (content: string) => `${rule}\n❯ ${content}\n${rule}\n`;
      const adoptedPanel = (request: CreatePanelRequest): ToolPanel => ({
        ...terminalPanel,
        title: request.title ?? '',
        // SAFETY: The terminal panel mock keeps the terminal customState it was created with.
        state: { isActive: false, customState: { ...(request.initialState as TerminalPanelState) } },
      });
      vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);
      vi.mocked(terminalPanelManager.isBracketedPasteEnabled).mockReturnValue(true);
      vi.mocked(panelManager.createPanel).mockImplementation(async request => adoptedPanel(request));
      vi.mocked(panelManager.getPanel).mockImplementation(() => {
        const request = vi.mocked(panelManager.createPanel).mock.calls[0]?.[0];
        return request ? adoptedPanel(request) : undefined;
      });
      let staged = false;
      let enters = 0;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') enters += 1;
        else staged = true;
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (staged ? enters + 1 : 0));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        !staged ? claudeComposer('') : enters === 0 ? claudeComposer('[Pasted text #1 +1 lines]') : `✻ Working\n${claudeComposer('')}`,
        enters === 0 ? 'idle' : 'active',
        'claude',
      ));

      // Git validates the worktree on real I/O first; only then do fake timers drive the delivery waits.
      const realSetTimeout = globalThis.setTimeout;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
      try {
        let settled = false;
        const pending = Promise.resolve(createRegistry(services).invoke('runpane:panes:adopt', [{
          repo: { id: project.id },
          waitReady: true,
          readyTimeoutMs: 100,
          panes: [{
            path: worktreePath,
            name: 'Farm',
            tool: { command: 'agent-farm run free-range', agentType: 'claude', initialInput: longPrompt },
            launch: true,
          }],
        }])).finally(() => { settled = true; });
        for (let step = 0; step < 400 && !settled; step++) {
          await new Promise(resolve => realSetTimeout(resolve, 5));
          await vi.advanceTimersByTimeAsync(250);
        }
        const result = await pending;

        // SAFETY: createPanel was invoked for a terminal panel, so initialState is the terminal customState.
        const initialState = vi.mocked(panelManager.createPanel).mock.calls[0]?.[0].initialState as TerminalPanelState;
        expect(initialState).toMatchObject({
          initialCommand: 'agent-farm run free-range',
          launchCommand: 'agent-farm run free-range',
          launchMode: 'wrapped',
          agentDetection: 'declared',
          agentType: 'claude',
          initialInput: longPrompt,
          initialInputSubmitStrategy: 'enter',
        });
        // Neither a launch argument nor a `$(cat <prompt file>)` word is added to the wrapper.
        expect(initialState.initialInputMode).toBeUndefined();
        expect(initialState.initialInputFile).toBeUndefined();
        expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
          [terminalPanel.id, `\x1b[200~${longPrompt}\x1b[201~`],
          [terminalPanel.id, '\r'],
        ]);
        expect(result, JSON.stringify(result)).toMatchObject({
          ok: true,
          items: [{
            ok: true,
            tool: { command: 'agent-farm run free-range', agent: 'claude' },
            readiness: { ok: true },
            initialInput: { submitted: true, verifiedSubmitted: true, delivery: { state: expect.stringMatching(/^(taken|queued)$/) } },
          }],
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it('refuses --resume for a wrapper command', async () => {
      const repoPath = createTempGitRepo('wrapper-resume-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), 'wrapper-resume-worktree');
      execFileSync('git', ['worktree', 'add', '-b', 'wrapper-resume', worktreePath], { cwd: repoPath, stdio: 'ignore' });

      const result = await createRegistry(adoptionServices(repoPath, worktreePath)).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Farm', tool: { command: 'agent-farm run x', agentType: 'claude' }, resume: 'abc' }],
        dryRun: true,
      }]);

      expect(result).toMatchObject({ ok: false, items: [{ ok: false, error: { message: expect.stringContaining('--resume needs a built-in agent') } }] });
    });

    it('rolls back the pane record when terminal setup fails', async () => {
      const repoPath = createTempGitRepo('rollback-adopt-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), 'rollback-adopt-worktree');
      execFileSync('git', ['worktree', 'add', '-b', 'rollback-adopt', worktreePath], { cwd: repoPath, stdio: 'ignore' });
      const services = adoptionServices(repoPath, worktreePath);
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockRejectedValue(new Error('PTY failed'));

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Adopted', tool: { agent: 'codex' } }],
      }]);

      expect(result).toMatchObject({ ok: false, items: [{ ok: false, sessionId: undefined }] });
      expect(services.sessionManager.archiveSession).toHaveBeenCalledWith(session.id);
      expect(services.databaseService.deleteArchivedSessionPermanently).toHaveBeenCalledWith(session.id);
    });

    it('names the archived Pane a failed rollback leaves behind', async () => {
      const repoPath = createTempGitRepo('rollback-kept-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const worktreePath = path.join(path.dirname(repoPath), 'rollback-kept-worktree');
      execFileSync('git', ['worktree', 'add', '-b', 'rollback-kept', worktreePath], { cwd: repoPath, stdio: 'ignore' });
      const services = adoptionServices(repoPath, worktreePath);
      vi.mocked(services.databaseService.deleteArchivedSessionPermanently).mockReturnValue(false);
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockRejectedValue(new Error('PTY failed'));

      const result = await createRegistry(services).invoke('runpane:panes:adopt', [{
        repo: { id: project.id },
        panes: [{ path: worktreePath, name: 'Adopted', tool: { agent: 'codex' } }],
      }]);

      expect(result).toMatchObject({ ok: false, items: [{ ok: false, sessionId: session.id, error: {
        message: `Could not create Pane "Adopted": PTY failed. Pane ${session.id} was created, then archived to roll back, but could not be deleted, so it still holds this worktree. Open it under Archived Panes in Pane to restore or delete it before retrying.`,
      } }] });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('reports top-level runpane doctor health', async () => {
    const registry = createRegistry();

    const result = await withInstalledPane(() => registry.invoke('runpane:doctor'));

    expect(result).toMatchObject({
      ok: true,
      app: {
        version: '2.3.8',
        isPackaged: false,
        platform: process.platform,
      },
      repos: {
        count: 1,
        active: {
          id: project.id,
          name: project.name,
          path: project.path,
          active: true,
          sessionCount: 1,
        },
      },
      agentContext: {
        recommendedFirstCommands: expect.arrayContaining([
          'runpane doctor --json',
          'runpane agent-context --json',
        ]),
      },
    });
    // SAFETY: The doctor result shape is asserted immediately above before its channels are inspected.
    const daemon = (result as { daemon: { channels: string[]; features: string[] } }).daemon;
    // runpane handoff carries a session only to a Pane that says create honours resume.
    expect(daemon.features).toContain('resume-on-create');
    // #1828: runpane refuses --full-access, --mode, --model and --effort for a Pane without this.
    expect(daemon.features).toContain('chat-settings');
    expect(daemon.channels).toContain('runpane:doctor');
    expect(daemon.channels).toContain('runpane:panes:rename');
    expect(daemon.channels).toContain('runpane:panes:focus');
    expect(daemon.channels).toContain('runpane:panels:open');
  });

  it('lists saved Pane repositories with session counts', async () => {
    const registry = createRegistry();

    const result = await registry.invoke('runpane:repos:list');

    expect(result).toMatchObject({
      ok: true,
      repos: [{
        id: 1,
        name: 'Pane',
        path: '/repo/pane',
        active: true,
        sessionCount: 1,
      }],
    });
  });

  it('returns a workspace baseline for panes and CLI panels', async () => {
    const registry = createRegistry();

    const result = await registry.invoke('runpane:workspace:state');

    expect(result).toMatchObject({
      ok: true,
      generation: 0,
      entries: [
        {
          kind: 'pane.created', paneId: session.id, baseline: true,
          panels: [{ panelId: terminalPanel.id, title: terminalPanel.title, agentType: 'codex', agentState: 'idle' }],
        },
        { kind: 'agent.ready', paneId: session.id, panelId: terminalPanel.id, panelTitle: terminalPanel.title, baseline: true },
      ],
    });
  });

  it("lets only a watch that hears all Auto-continue reads move its place", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-place-test-'));
    tempDirs.push(directory);
    const membership = () => ({ panes: new Map([['docs', []], ['api', []]]), ownPaneIds: new Set<string>(), ownPanelIds: new Set(['boss']) });
    const workspaceJournal = new WorkspaceJournal({ resolveSessionMembership: membership });
    const workspaceCursorStore = new WorkspaceCursorStore(path.join(directory, 'cursors.json'));
    workspaceCursorStore.create('place', workspaceJournal.generation, workspaceJournal.epoch);
    workspaceCursorStore.setOwner('place', 's1', { readBy: 'pane' });
    const report = (paneId: string) => workspaceJournal.append({ kind: 'agent.report', paneId, paneName: paneId, panelId: `${paneId}-1`, source: 'agent', report: { state: 'ready', reportedAt: '2026-12-10T12:00:00.000Z' } });
    const checks = () => workspaceJournal.append({ kind: 'pr.checks', checks: 'failed', paneId: 'docs', paneName: 'docs', source: 'github', pr: { number: 7, url: 'https://github.com/acme/app/pull/7', headOid: 'abc' } });
    const registry = createRegistry(createServices({
      workspaceJournal,
      workspaceCursorStore,
      // SAFETY: the wait reads only these.
      orchestrationSessionManager: {
        get: async () => ({ id: 's1', name: 'One' }),
        todoSessionInfo: () => ({ orchestratorPanelId: 'boss' }),
        todoSessionOfPanel: () => ({ sessionId: 's1' }),
        memberSessionIds: () => [],
        workspaceMembership: membership,
      } as never,
    }));
    // `runpane watch --until-event` asks for agents only, unless --include-shells.
    const watchFrom = async (panelId: string, request: Record<string, PaneCommandValue>) => {
      const result = await registry.invokeConnected('runpane:workspace:wait', [{ timeoutMs: 0, agentsOnly: true, ...request }], new AbortController().signal, { paneId: 'chat', panelId });
      return result.entries.filter((entry: { replay?: boolean }) => !entry.replay).map((entry: { gen: number }) => entry.gen);
    };
    const start = workspaceCursorStore.get('place')?.gen;
    const [docs, failed, api] = [report('docs'), checks(), report('api')];
    const exit = workspaceJournal.append({ kind: 'panel.exited', paneId: 'api', paneName: 'api', panelId: 'api-1', exitCode: 1, source: 'exit' });

    // One worker, or no pull request news: the watch reads on from the place, and the place stays.
    await watchFrom('boss', { as: 'place', paneIds: ['api'], kinds: ['agent.report'] });
    expect(await watchFrom('boss', { as: 'place', paneIds: ['api'], kinds: ['agent.report'] })).toEqual([api.gen]);
    await watchFrom('boss', { session: 's1', as: 'guide', kinds: ['agent.report'] });
    expect(await watchFrom('boss', { session: 's1', as: 'guide', kinds: ['agent.report'] })).toEqual([docs.gen, api.gen]);
    expect(workspaceCursorStore.forSession('s1')).toMatchObject({ name: 'place', gen: start });
    // Someone else watching the same Session starts from now.
    expect(await watchFrom('other', { session: 's1', as: 'visitor' })).toEqual([]);

    // The handed-back watch hears everything, so it gets all of it and moves the place.
    const handback = watchAgainMessage('s1', 'place');
    const kinds = /--kinds (\S+)/.exec(handback)?.[1].split(',') ?? [];
    const agentsOnly = !handback.includes('--include-shells');
    expect(await watchFrom('boss', { session: 's1', as: 'place', kinds, agentsOnly })).toEqual([docs.gen, failed.gen, api.gen, exit.gen]);
    expect(await watchFrom('boss', { session: 's1', as: 'place', kinds, agentsOnly })).toEqual([]);
  });

  describe('stopped panels after a restart', () => {
    function stopPanel(): void {
      // After a daemon restart the panel record survives but its terminal process does not.
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(null);
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue(undefined);
    }

    async function waitAfterRestart(request: { kinds?: string[]; idleAfterMs?: number }) {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-stopped-test-'));
      tempDirs.push(directory);
      const workspaceCursorStore = new WorkspaceCursorStore(path.join(directory, 'cursors.json'));
      workspaceCursorStore.create('orchestrator', 0, 'epoch-before-restart');
      const registry = createRegistry(createServices({ workspaceJournal: new WorkspaceJournal(), workspaceCursorStore }));
      return registry.invoke('runpane:workspace:wait', [{ as: 'orchestrator', timeoutMs: 0, ...request }]);
    }

    it('never reports a stopped agent panel as ready in the workspace state', async () => {
      stopPanel();
      const registry = createRegistry();

      const result = await registry.invoke('runpane:workspace:state');

      expect(result.entries).toEqual([
        expect.objectContaining({
          kind: 'pane.created',
          panels: [expect.objectContaining({ panelId: terminalPanel.id, running: false })],
        }),
        expect.objectContaining({ kind: 'agent.unknown', panelId: terminalPanel.id, running: false }),
      ]);
    });

    it('emits panel.stopped to a watcher that asks for it after a restart', async () => {
      stopPanel();

      const result = await waitAfterRestart({ kinds: ['agent.ready', 'agent.blocked', 'panel.exited', 'panel.stopped'] });

      expect(result).toMatchObject({ reset: { reason: 'epoch-changed' } });
      expect(result.entries).toEqual([
        expect.objectContaining({
          kind: 'panel.stopped', panelId: terminalPanel.id, running: false, changedWhileAway: true,
        }),
      ]);
    });

    it('gives a watcher that did not ask for panel.stopped agent.unknown, not agent.ready', async () => {
      stopPanel();

      const filtered = await waitAfterRestart({ kinds: ['agent.ready', 'agent.blocked', 'agent.idle', 'panel.exited', 'pane.gone'] });
      const unfiltered = await waitAfterRestart({});

      expect(filtered.entries).toEqual([]);
      expect(unfiltered.entries).toContainEqual(expect.objectContaining({ kind: 'agent.unknown', panelId: terminalPanel.id, running: false }));
      expect(unfiltered.entries).not.toContainEqual(expect.objectContaining({ kind: 'agent.ready' }));
      expect(unfiltered.entries).not.toContainEqual(expect.objectContaining({ kind: 'panel.stopped' }));
    });

    it('does not report a stopped panel as idle', async () => {
      stopPanel();

      const result = await waitAfterRestart({ idleAfterMs: 1, kinds: ['agent.idle'] });

      expect(result.entries).toEqual([]);
    });

    it('shows running: false and the resume command in panels screen and list', async () => {
      stopPanel();
      const registry = createRegistry();

      const screen = await registry.invoke('runpane:panels:screen', [{ panelId: terminalPanel.id }]);
      const list = await registry.invoke('runpane:panels:list', [{ paneId: session.id }]);

      expect(screen).toMatchObject({
        state: { initialized: false, running: false },
        nextCommand: `runpane panels resume --panel ${terminalPanel.id} --wait-ready --yes --json`,
      });
      expect(list).toMatchObject({ panels: [{ panelId: terminalPanel.id, running: false }] });
    });

    it('reports a stopped panel as stopped even when its saved screen shows a prompt', async () => {
      stopPanel();
      vi.mocked(panelDatabase.getPanelBuffers).mockReturnValue({
        scrollback: 'Do you want to proceed?\n❯ 1. Yes\n  2. No\n\nPress enter to continue\n',
        serialized: null,
        alternate: null,
      });
      const registry = createRegistry();

      const result = await registry.invoke('runpane:panels:wait', [{
        panelId: terminalPanel.id, condition: 'ready', timeoutMs: 20_000, intervalMs: 50,
      }]);

      expect(result).toMatchObject({ ok: false, stopped: true, nextCommand: expect.stringContaining('panels resume') });
      // SAFETY: The wait handler resolves to a panel wait result, whose optional `blocked` is checked here.
      expect((result as { blocked?: unknown }).blocked).toBeUndefined();
    });

    it('stops waiting for readiness on a panel that is not running', async () => {
      stopPanel();
      const registry = createRegistry();

      const startedAt = Date.now();
      const result = await registry.invoke('runpane:panels:wait', [{
        panelId: terminalPanel.id,
        condition: 'ready',
        timeoutMs: 20_000,
        intervalMs: 50,
      }]);

      expect(Date.now() - startedAt).toBeLessThan(10_000);
      expect(result).toMatchObject({
        ok: false,
        matched: false,
        timedOut: false,
        stopped: true,
        state: { running: false },
        nextCommand: `runpane panels resume --panel ${terminalPanel.id} --wait-ready --yes --json`,
      });
    });
  });

  it('waits for filtered workspace journal entries after an explicit generation', async () => {
    const workspaceJournal = new WorkspaceJournal();
    const registry = createRegistry(createServices({ workspaceJournal }));
    workspaceJournal.append({
      kind: 'agent.ready',
      paneId: session.id,
      paneName: session.name,
      panelId: terminalPanel.id,
      source: 'agent',
      from: 'working',
      to: 'idle',
    });

    const result = await registry.invoke('runpane:workspace:wait', [{
      since: 0,
      timeoutMs: 0,
      kinds: ['agent.ready'],
    }]);

    expect(result).toMatchObject({
      ok: true,
      generation: 1,
      timedOut: false,
      entries: [{ kind: 'agent.ready', gen: 1, paneId: session.id }],
    });
  });

  it('releases anonymous watch slots when their socket disconnects', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-watch-disconnect-'));
    const workspaceJournal = new WorkspaceJournal();
    const registry = createRegistry(createServices({ workspaceJournal }));
    const server = new PaneDaemonServer(registry, directory);
    await server.start();
    const socket = net.createConnection(server.getEndpoint().path);
    try {
      await once(socket, 'connect');
      const decoder = new PaneDaemonFrameDecoder();
      const armed = new Promise<void>(resolve => {
        socket.on('data', chunk => {
          if (decoder.push(chunk).some(frame => frame.type === 'response' && frame.id === 9)) resolve();
        });
      });
      for (let id = 1; id <= 8; id++) {
        socket.write(encodePaneDaemonFrame({ type: 'request', id, channel: 'runpane:workspace:wait', args: [{ since: 0, timeoutMs: 60_000 }] }));
      }
      socket.write(encodePaneDaemonFrame({ type: 'request', id: 9, channel: 'runpane:workspace:state', args: [] }));
      await armed;
      socket.destroy();
      await vi.waitFor(() => expect(server.getSubscriberCount()).toBe(0));
      const replacement = registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 60_000 }]);
      const assertion = expect(replacement).resolves.toMatchObject({ ok: true, entries: [{ kind: 'pane.created' }] });
      workspaceJournal.append({ kind: 'pane.created', paneId: 'new', paneName: 'New', source: 'session' });
      await assertion;
    } finally {
      socket.destroy();
      workspaceJournal.dispose();
      await server.stop();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('allows the maximum long poll to time out normally before its lease expires', async () => {
    vi.useFakeTimers();
    const workspaceJournal = new WorkspaceJournal();
    const registry = createRegistry(createServices({ workspaceJournal }));
    try {
      const waiting = registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 120_000 }]);
      await vi.advanceTimersByTimeAsync(120_000);
      await expect(waiting).resolves.toMatchObject({ ok: true, timedOut: true, entries: [] });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      workspaceJournal.dispose();
      vi.useRealTimers();
    }
  });

  it('keeps the current named watcher alive when a replacement has an invalid selector', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-watch-invalid-'));
    const workspaceJournal = new WorkspaceJournal();
    const registry = createRegistry(createServices({
      workspaceJournal,
      workspaceCursorStore: new WorkspaceCursorStore(path.join(directory, 'cursors.json')),
    }));
    const request = { as: 'healthy-monitor', timeoutMs: 60_000 };
    try {
      await registry.invoke('runpane:workspace:wait', [request]);
      const healthy = registry.invoke('runpane:workspace:wait', [request]);
      const assertion = expect(healthy).resolves.toMatchObject({ entries: [{ kind: 'pane.created' }] });
      await expect(registry.invoke('runpane:workspace:wait', [{ ...request, repo: 'missing-repo' }])).rejects.toThrow();
      workspaceJournal.append({ kind: 'pane.created', paneId: 'new', paneName: 'New', source: 'session' });
      await assertion;
    } finally {
      workspaceJournal.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('lets a re-armed named cursor take over its slot after repeated restarts', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-watch-takeover-'));
    const workspaceJournal = new WorkspaceJournal();
    const services = createServices({
      workspaceJournal,
      workspaceCursorStore: new WorkspaceCursorStore(path.join(directory, 'cursors.json')),
    });
    const registry = createRegistry(services);
    const request = { as: 'restarted-monitor', timeoutMs: 60_000 };
    try {
      await registry.invoke('runpane:workspace:wait', [request]); // Establish the cursor.
      const abandoned = Array.from({ length: 8 }, () =>
        registry.invoke('runpane:workspace:wait', [request]).catch(error => error));
      const replacement = registry.invoke('runpane:workspace:wait', [request]);
      const assertion = expect(replacement).resolves.toMatchObject({ ok: true, entries: [{ kind: 'pane.created' }] });
      workspaceJournal.append({ kind: 'pane.created', paneId: 'new', paneName: 'New', source: 'session' });
      await assertion;
      for (const result of await Promise.all(abandoned)) {
        expect(result).toBeInstanceOf(Error);
        expect(result).toEqual(expect.objectContaining({ message: expect.stringContaining('superseded') }));
      }
      expect(services.analyticsManager?.track).not.toHaveBeenCalledWith(
        'runpane_local_control', expect.objectContaining({ action: 'workspace:wait', status: 'failure' }),
      );
    } finally {
      workspaceJournal.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('replaces a named wait quietly when the same owner re-arms it, and supersedes it for another owner', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-watch-owner-'));
    const workspaceJournal = new WorkspaceJournal();
    const registry = createRegistry(createServices({
      workspaceJournal,
      workspaceCursorStore: new WorkspaceCursorStore(path.join(directory, 'cursors.json')),
    }));
    const request = { as: 'owned-monitor', owner: 'watch-1-a', timeoutMs: 60_000 };
    try {
      await registry.invoke('runpane:workspace:wait', [request]); // Establish the cursor.
      const first = registry.invoke('runpane:workspace:wait', [request]).catch(error => error);
      const retry = registry.invoke('runpane:workspace:wait', [request]).catch(error => error);
      expect(await first).toMatchObject({ code: 'ERR_WORKSPACE_WATCH_REPLACED' });
      const other = registry.invoke('runpane:workspace:wait', [{ ...request, owner: 'watch-2-b' }]);
      expect(await retry).toMatchObject({ code: 'ERR_WORKSPACE_WATCH_SUPERSEDED', message: expect.stringContaining('superseded') });
      const assertion = expect(other).resolves.toMatchObject({ ok: true, entries: [{ kind: 'pane.created' }] });
      workspaceJournal.append({ kind: 'pane.created', paneId: 'new', paneName: 'New', source: 'session' });
      await assertion;
    } finally {
      workspaceJournal.dispose();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });

  it('refuses a workspace wait owner without a named cursor', async () => {
    const workspaceJournal = new WorkspaceJournal();
    const registry = createRegistry(createServices({ workspaceJournal }));
    try {
      await expect(registry.invoke('runpane:workspace:wait', [{ owner: 'watch-1-a', timeoutMs: 0 }])).rejects.toThrow('owner requires as');
      await expect(registry.invoke('runpane:workspace:wait', [{ as: 'monitor', owner: 'bad owner', timeoutMs: 0 }])).rejects.toThrow('owner must contain');
    } finally {
      workspaceJournal.dispose();
    }
  });

  it('emits session-scoped, re-firing idle events without advancing the journal cursor', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot('› ship it', 'idle', 'codex', '2026-01-01T11:49:00.000Z'),
    );
    vi.mocked(terminalPanelManager.getInputScreenText).mockReturnValue('› ship it');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-idle-test-'));
    tempDirs.push(directory);
    const workspaceJournal = new WorkspaceJournal();
    const workspaceCursorStore = new WorkspaceCursorStore(path.join(directory, 'workspace-cursors.json'));
    const registry = createRegistry(createServices({ workspaceJournal, workspaceCursorStore }));

    const first = await registry.invoke('runpane:workspace:wait', [{
      as: 'fresh',
      timeoutMs: 0,
      idleAfterMs: 600_000,
      includeHeldInputPresence: true,
    }]);
    const immediate = await registry.invoke('runpane:workspace:wait', [{
      as: 'fresh',
      timeoutMs: 0,
      idleAfterMs: 600_000,
    }]);

    expect(first).toMatchObject({
      generation: 0,
      reset: { reason: 'first-use' },
      timedOut: false,
      entries: [{
        kind: 'agent.idle',
        paneId: session.id,
        panelId: terminalPanel.id,
        agentType: 'codex',
        idleCount: 1,
        heldInputPresent: true,
      }],
    });
    expect(first).not.toMatchObject({ entries: [{ heldInput: expect.anything() }] });
    expect(immediate).toMatchObject({ generation: 0, entries: [], timedOut: true });

    vi.setSystemTime(new Date('2026-01-01T12:09:00.000Z'));
    const refired = await registry.invoke('runpane:workspace:wait', [{
      as: 'fresh',
      timeoutMs: 0,
      idleAfterMs: 600_000,
    }]);
    expect(refired).toMatchObject({
      generation: 0,
      timedOut: false,
      entries: [{ kind: 'agent.idle', idleCount: 2, idleMs: 1_200_000 }],
    });
    expect(refired).not.toMatchObject({ entries: [{ heldInputPresent: expect.anything() }] });

    const explicitRegistry = createRegistry(createServices({ workspaceJournal: new WorkspaceJournal() }));
    const explicit = await explicitRegistry.invoke('runpane:workspace:wait', [{
      since: 0,
      timeoutMs: 0,
      idleAfterMs: 600_000,
    }]);
    expect(explicit.entries).toContainEqual(expect.objectContaining({ kind: 'agent.idle', idleCount: 2 }));
    expect(explicit.entries[0]).not.toHaveProperty('heldInputPresent');
    const advancedWindow = await explicitRegistry.invoke('runpane:workspace:wait', [{
      since: 0,
      timeoutMs: 0,
      idleAfterMs: 600_000,
      idleWindowStartMs: Date.now(),
    }]);
    expect(advancedWindow.entries).toEqual([]);
  });

  it('does not flag an idle agent whose composer shows only a dim prompt suggestion', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
    const rule = '─'.repeat(30);
    // The emulator blanks the dim suggestion from the typed layer.
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot(`${rule}\n❯ ok, keep going\n${rule}`, 'idle', 'claude', '2026-01-01T11:49:00.000Z'),
    );
    vi.mocked(terminalPanelManager.getInputScreenText).mockReturnValue(`${rule}\n❯\n${rule}`);
    const registry = createRegistry(createServices({ workspaceJournal: new WorkspaceJournal() }));

    const result = await registry.invoke('runpane:workspace:wait', [{
      since: 0,
      timeoutMs: 0,
      idleAfterMs: 600_000,
      includeHeldInputPresence: true,
    }]);

    expect(result.entries).toContainEqual(expect.objectContaining({ kind: 'agent.idle', agentType: 'claude' }));
    expect(result.entries.filter(entry => entry.kind === 'agent.idle')[0]).not.toHaveProperty('heldInputPresent');
  });

  it('reminds about an idle agent panel whose wrapped agent is not identified yet', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
    // `agent-farm run` left at its shell after the agent stopped, before Pane named the agent.
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      ...terminalSnapshot('$ ', 'idle', 'claude', '2026-01-01T11:49:00.000Z'),
      currentCommand: 'agent-farm',
      agentType: undefined,
    });
    const wrapperPanel: ToolPanel = {
      ...terminalPanel,
      title: 'agent-farm run bigbrain/implementer',
      state: { isActive: true, customState: { isCliPanel: true, initialCommand: 'agent-farm run bigbrain/implementer' } },
    };
    vi.mocked(panelManager.getPanelsForSession).mockImplementation((sessionId: string) =>
      sessionId === session.id ? [wrapperPanel] : []);
    const registry = createRegistry(createServices({ workspaceJournal: new WorkspaceJournal() }));

    const result = await registry.invoke('runpane:workspace:wait', [{
      since: 0, timeoutMs: 0, idleAfterMs: 600_000, kinds: ['agent.idle'], agentsOnly: true,
    }]);

    expect(result.entries).toEqual([expect.objectContaining({ kind: 'agent.idle', panelId: terminalPanel.id, idleCount: 1 })]);
    expect(result.entries[0]?.agentType).toBeUndefined();
  });

  it('keeps idle disabled for old clients and applies workspace filters', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot('›', 'idle', 'codex', '2026-01-01T11:49:00.000Z'),
    );
    const registry = createRegistry(createServices({ workspaceJournal: new WorkspaceJournal() }));

    const omitted = await registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 0 }]);
    const zero = await registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 0, idleAfterMs: 0 }]);
    const wrongKind = await registry.invoke('runpane:workspace:wait', [{
      since: 0, timeoutMs: 0, idleAfterMs: 600_000, kinds: ['agent.ready'],
    }]);
    const excluded = await registry.invoke('runpane:workspace:wait', [{
      since: 0, timeoutMs: 0, idleAfterMs: 600_000, excludePaneIds: [session.id], agentsOnly: true,
    }]);
    expect(omitted.entries).toEqual([]);
    expect(zero.entries).toEqual([]);
    expect(wrongKind.entries).toEqual([]);
    expect(excluded.entries).toEqual([]);

    vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('working');
    const busy = await registry.invoke('runpane:workspace:wait', [{
      since: 0, timeoutMs: 0, idleAfterMs: 600_000, kinds: ['agent.idle'], agentsOnly: true,
    }]);
    expect(busy.entries).toEqual([]);
  });

  it('retains due idle entries across epoch and cursor-truncated resets', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot('›', 'idle', 'codex', '2026-01-01T11:49:00.000Z'),
    );
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-idle-reset-test-'));
    tempDirs.push(directory);

    const epochJournal = new WorkspaceJournal();
    const epochCursors = new WorkspaceCursorStore(path.join(directory, 'epoch-cursors.json'));
    epochCursors.create('epoch-consumer', 0, 'old-epoch');
    const epochRegistry = createRegistry(createServices({
      workspaceJournal: epochJournal,
      workspaceCursorStore: epochCursors,
    }));
    const epoch = await epochRegistry.invoke('runpane:workspace:wait', [{
      as: 'epoch-consumer', timeoutMs: 0, idleAfterMs: 600_000,
    }]);
    expect(epoch).toMatchObject({ reset: { reason: 'epoch-changed' } });
    expect(epoch.entries).toContainEqual(expect.objectContaining({ kind: 'agent.idle', idleCount: 1 }));

    const truncatedJournal = new WorkspaceJournal({ capacity: 2 });
    for (const paneId of ['one', 'two', 'three']) {
      truncatedJournal.append({ kind: 'pane.created', paneId, paneName: paneId, source: 'session' });
    }
    const truncatedRegistry = createRegistry(createServices({ workspaceJournal: truncatedJournal }));
    const truncated = await truncatedRegistry.invoke('runpane:workspace:wait', [{
      since: 0, timeoutMs: 0, idleAfterMs: 600_000,
    }]);
    expect(truncated).toMatchObject({ reset: { reason: 'cursor-truncated' }, dropped: 1 });
    expect(truncated.entries).toContainEqual(expect.objectContaining({ kind: 'agent.idle', idleCount: 1 }));
  });

  describe('workspace wait cadence', () => {
    const readyEntry = {
      kind: 'agent.ready' as const,
      paneId: session.id,
      paneName: session.name,
      panelId: terminalPanel.id,
      agentType: 'codex',
      source: 'agent' as const,
      from: 'working' as const,
      to: 'idle' as const,
    };
    const busyEntry = { ...readyEntry, kind: 'agent.busy' as const, from: 'idle' as const, to: 'working' as const };
    const cadenceRequest = { as: 'cadence', timeoutMs: 0, idleAfterMs: 0, kinds: ['agent.ready'], settleMs: 60_000 };

    function cadenceRegistry(options: { capacity?: number } = {}) {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-cadence-test-'));
      tempDirs.push(directory);
      const workspaceJournal = new WorkspaceJournal(options);
      const workspaceCursorStore = new WorkspaceCursorStore(path.join(directory, 'workspace-cursors.json'));
      const registry = createRegistry(createServices({ workspaceJournal, workspaceCursorStore }));
      return { workspaceJournal, workspaceCursorStore, registry };
    }

    it('keeps a pending READY across a timed-out request and delivers it once settled', async () => {
      const { workspaceJournal, registry } = cadenceRegistry();
      await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      workspaceJournal.append(readyEntry);

      const held = await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      expect(held).toMatchObject({ entries: [], timedOut: true });

      vi.setSystemTime(new Date('2026-01-01T12:01:01.000Z'));
      const settled = await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      expect(settled.entries).toEqual([expect.objectContaining({ kind: 'agent.ready', gen: 1, settledMs: 61_000 })]);
      expect(await registry.invoke('runpane:workspace:wait', [cadenceRequest])).toMatchObject({ entries: [] });
    });

    it('resumes a reused instance from its read cursor so held entries are delivered exactly once', async () => {
      const { workspaceJournal, workspaceCursorStore, registry } = cadenceRegistry();
      await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      workspaceJournal.append(readyEntry);
      vi.setSystemTime(new Date('2026-01-01T12:00:30.000Z'));
      workspaceJournal.append({ ...readyEntry, panelId: 'panel-other' });
      expect((await registry.invoke('runpane:workspace:wait', [cadenceRequest])).entries).toEqual([]);
      const cursor = workspaceCursorStore.get('cadence');
      expect(cursor?.pendingGen ?? cursor?.gen).toBe(0);

      vi.setSystemTime(new Date('2026-01-01T12:01:01.000Z'));
      const first = await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      expect(first.entries.map((entry: { gen: number }) => entry.gen)).toEqual([1]);
      expect(first.generation).toBe(2);
      vi.setSystemTime(new Date('2026-01-01T12:01:31.000Z'));
      const second = await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      expect(second.entries.map((entry: { gen: number }) => entry.gen)).toEqual([2]);
      expect((await registry.invoke('runpane:workspace:wait', [cadenceRequest])).entries).toEqual([]);
    });

    it('drains every page before flushing so a later BUSY still cancels an older READY', async () => {
      const { workspaceJournal, registry } = cadenceRegistry();
      await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      workspaceJournal.append(readyEntry);
      vi.setSystemTime(new Date('2026-01-01T12:00:01.000Z'));
      workspaceJournal.append(busyEntry);

      vi.setSystemTime(new Date('2026-01-01T12:02:00.000Z'));
      const result = await registry.invoke('runpane:workspace:wait', [{ ...cadenceRequest, limit: 1 }]);
      expect(result).toMatchObject({ entries: [], generation: 2 });
      vi.setSystemTime(new Date('2026-01-01T12:05:00.000Z'));
      expect(await registry.invoke('runpane:workspace:wait', [{ ...cadenceRequest, limit: 1 }])).toMatchObject({ entries: [] });
    });

    it('never moves the durable cursor past a held READY', async () => {
      const { workspaceJournal, workspaceCursorStore, registry } = cadenceRegistry();
      await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      workspaceJournal.append({ ...readyEntry, panelId: 'panel-other', paneId: 'session-other', paneName: 'other' });
      workspaceJournal.append(readyEntry);
      workspaceJournal.append({ kind: 'pane.created', paneId: 'session-new', paneName: 'new', source: 'session' });

      const held = await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      expect(held.entries).toEqual([]);
      const cursor = workspaceCursorStore.get('cadence');
      expect(cursor?.pendingGen ?? cursor?.gen).toBe(0);

      const raw = await registry.invoke('runpane:workspace:wait', [{ as: 'cadence', timeoutMs: 0, idleAfterMs: 0, kinds: ['agent.ready'] }]);
      expect(raw.entries.map((entry: { gen: number }) => entry.gen)).toEqual([1, 2]);
    });

    it('keeps the durable cursor behind a READY still settling when the same watcher reads on', async () => {
      const { workspaceJournal, workspaceCursorStore, registry } = cadenceRegistry();
      await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      workspaceJournal.append(readyEntry);
      expect((await registry.invoke('runpane:workspace:wait', [cadenceRequest])).entries).toEqual([]);
      workspaceJournal.append({ ...readyEntry, panelId: 'panel-other' });
      expect((await registry.invoke('runpane:workspace:wait', [cadenceRequest])).entries).toEqual([]);
      const cursor = workspaceCursorStore.get('cadence');
      expect(cursor?.pendingGen ?? cursor?.gen).toBe(0);

      // A call without cadence flags discards the watcher's memory, as a restart does.
      const raw = await registry.invoke('runpane:workspace:wait', [{ as: 'cadence', timeoutMs: 0, idleAfterMs: 0, kinds: ['agent.ready'] }]);
      expect(raw.entries.map((entry: { gen: number }) => entry.gen)).toEqual([1, 2]);
    });

    it('discards held entries when the consumer changes its filter', async () => {
      const { workspaceJournal, registry } = cadenceRegistry();
      const scoped = { ...cadenceRequest, paneIds: [session.id] };
      await registry.invoke('runpane:workspace:wait', [scoped]);
      workspaceJournal.append(readyEntry);
      expect((await registry.invoke('runpane:workspace:wait', [scoped])).entries).toEqual([]);

      vi.setSystemTime(new Date('2026-01-01T12:02:00.000Z'));
      const rescoped = await registry.invoke('runpane:workspace:wait', [{ ...cadenceRequest, paneIds: ['session-other'] }]);
      expect(rescoped.entries).toEqual([]);
      vi.setSystemTime(new Date('2026-01-01T12:04:00.000Z'));
      expect((await registry.invoke('runpane:workspace:wait', [{ ...cadenceRequest, paneIds: ['session-other'] }])).entries).toEqual([]);
    });

    it('discards held entries when the consumer changes its idle schedule', async () => {
      const { workspaceJournal, registry } = cadenceRegistry();
      await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      workspaceJournal.append(readyEntry);
      expect((await registry.invoke('runpane:workspace:wait', [cadenceRequest])).entries).toEqual([]);

      vi.setSystemTime(new Date('2026-01-01T12:02:00.000Z'));
      const rescheduled = { ...cadenceRequest, idleBackoff: true };
      // The rebuilt cadence re-reads the held READY from the capped cursor and settles it afresh.
      const first = await registry.invoke('runpane:workspace:wait', [rescheduled]);
      expect(first.entries.map((entry: { kind: string; gen: number }) => [entry.kind, entry.gen])).toEqual([['agent.ready', 1]]);
    });

    it('discards the cadence on a cursor-truncated reset', async () => {
      const { workspaceJournal, registry } = cadenceRegistry({ capacity: 2 });
      await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      workspaceJournal.append(readyEntry);
      expect((await registry.invoke('runpane:workspace:wait', [cadenceRequest])).entries).toEqual([]);

      for (const paneId of ['one', 'two', 'three']) {
        workspaceJournal.append({ kind: 'pane.created', paneId, paneName: paneId, source: 'session' });
      }
      const truncated = await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      expect(truncated).toMatchObject({ reset: { reason: 'cursor-truncated' } });

      vi.setSystemTime(new Date('2026-01-01T12:02:00.000Z'));
      const after = await registry.invoke('runpane:workspace:wait', [cadenceRequest]);
      expect(after.entries).toEqual([]);
      expect(after.reset).toBeUndefined();
    });
  });

  describe('workspace wait --session', () => {
    const sessionRecord = { id: '__orchestration_session_s1__', name: 'Release' };
    const sessionKinds = ['agent.ready', 'agent.blocked', 'pane.gone', 'pane.associated', 'pane.detached'];
    const readyEntry = (paneId: string) => ({
      kind: 'agent.ready' as const,
      paneId,
      paneName: paneId,
      panelId: `${paneId}-panel`,
      agentType: 'claude',
      source: 'agent' as const,
      from: 'working' as const,
      to: 'idle' as const,
    });

    function sessionRegistry() {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-01-01T12:00:00.000Z'));
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-session-watch-test-'));
      tempDirs.push(directory);
      const members = new Map<string, readonly string[]>();
      const orchestrationSessionManager = {
        get: vi.fn(async (selector: { sessionId?: string }) => {
          if (selector.sessionId !== sessionRecord.id && selector.sessionId !== sessionRecord.name) {
            throw new Error(`Session ${selector.sessionId} not found`);
          }
          return sessionRecord;
        }),
        workspaceMembership: vi.fn((sessionId: string) => sessionId === sessionRecord.id
          ? { panes: members, ownPaneIds: new Set<string>(), ownPanelIds: new Set<string>() }
          : undefined),
      };
      const workspaceJournal = new WorkspaceJournal({
        resolveSessionMembership: sessionId => orchestrationSessionManager.workspaceMembership(sessionId),
      });
      const workspaceCursorStore = new WorkspaceCursorStore(path.join(directory, 'workspace-cursors.json'));
      const registry = createRegistry(createServices({
        workspaceJournal,
        workspaceCursorStore,
        // SAFETY: The fake implements the two Session manager members a Session-scoped wait uses.
        orchestrationSessionManager: orchestrationSessionManager as never,
      }));
      const membership = (kind: 'associated' | 'detached', paneId: string) => {
        if (kind === 'associated') members.set(paneId, []);
        else members.delete(paneId);
        workspaceJournal.send('orchestration-sessions:changed', {
          sessionId: sessionRecord.id,
          kind,
          sessionName: sessionRecord.name,
          paneIds: [paneId],
        });
      };
      return { workspaceJournal, workspaceCursorStore, registry, membership };
    }

    it('sees a Pane associated after arming and stops after detach, without re-arming', async () => {
      const { workspaceJournal, registry, membership } = sessionRegistry();
      const request = { as: 'session-s1', session: 'Release', timeoutMs: 0, kinds: sessionKinds };
      const armed = await registry.invoke('runpane:workspace:wait', [request]);
      expect(armed).toMatchObject({
        reset: { reason: 'first-use' },
        entries: [],
        session: sessionRecord,
        nextCommand: `runpane watch --as session-s1 --session ${sessionRecord.id}`,
      });

      workspaceJournal.append(readyEntry('outside'));
      membership('associated', 'worker');
      workspaceJournal.append(readyEntry('worker'));
      const joined = await registry.invoke('runpane:workspace:wait', [request]);
      expect(joined.entries.map((entry: { kind: string; paneId: string }) => [entry.kind, entry.paneId])).toEqual([
        ['pane.associated', 'worker'],
        ['agent.ready', 'worker'],
      ]);
      expect(joined.entries[0]).toMatchObject({ sessionId: sessionRecord.id, sessionName: 'Release' });

      membership('detached', 'worker');
      workspaceJournal.append(readyEntry('worker'));
      const left = await registry.invoke('runpane:workspace:wait', [request]);
      expect(left.entries.map((entry: { kind: string; paneId: string }) => [entry.kind, entry.paneId])).toEqual([
        ['pane.detached', 'worker'],
      ]);
    });

    it('keeps the cadence across membership changes and drops a detached Pane’s held READY', async () => {
      const { workspaceJournal, registry, membership } = sessionRegistry();
      const request = { as: 'session-s1', session: sessionRecord.id, timeoutMs: 0, idleAfterMs: 0, kinds: sessionKinds, settleMs: 60_000 };
      await registry.invoke('runpane:workspace:wait', [request]);
      membership('associated', 'worker');
      workspaceJournal.append(readyEntry('worker'));
      membership('associated', 'reviewer');
      workspaceJournal.append(readyEntry('reviewer'));
      const joined = await registry.invoke('runpane:workspace:wait', [request]);
      expect(joined.entries.map((entry: { kind: string; paneId: string }) => [entry.kind, entry.paneId])).toEqual([
        ['pane.associated', 'worker'],
        ['pane.associated', 'reviewer'],
      ]);

      // A third Pane joins while both READY lines settle; the same cadence instance keeps them.
      vi.setSystemTime(new Date('2026-01-01T12:00:30.000Z'));
      membership('associated', 'late');
      expect((await registry.invoke('runpane:workspace:wait', [request])).entries)
        .toEqual([expect.objectContaining({ kind: 'pane.associated', paneId: 'late' })]);

      membership('detached', 'reviewer');
      vi.setSystemTime(new Date('2026-01-01T12:01:01.000Z'));
      const settled = await registry.invoke('runpane:workspace:wait', [request]);
      expect(settled.entries.map((entry: { kind: string; paneId: string }) => [entry.kind, entry.paneId])).toEqual([
        ['pane.detached', 'reviewer'],
        ['agent.ready', 'worker'],
      ]);
    });

    it('marks baseline entries as replay after an epoch change and scopes them to the Session', async () => {
      const { workspaceCursorStore, registry, membership } = sessionRegistry();
      workspaceCursorStore.create('session-s1', 0, 'old-epoch');
      membership('associated', session.id);

      const result = await registry.invoke('runpane:workspace:wait', [{ as: 'session-s1', session: 'Release', timeoutMs: 0 }]);

      expect(result).toMatchObject({ reset: { reason: 'epoch-changed' }, session: sessionRecord });
      expect(result.entries).toContainEqual(expect.objectContaining({
        kind: 'agent.ready',
        paneId: session.id,
        baseline: true,
        replay: true,
        changedWhileAway: true,
      }));
      expect(result.entries.every((entry: { replay?: true }) => entry.replay === true)).toBe(true);

      membership('detached', session.id);
      workspaceCursorStore.create('session-s1', 0, 'older-epoch');
      const empty = await registry.invoke('runpane:workspace:wait', [{ as: 'session-s1', session: 'Release', timeoutMs: 0 }]);
      expect(empty.entries).toEqual([]);
    });

    it('delivers PR events to a Session watcher, with a conflict bypassing the minimum interval', async () => {
      const { workspaceJournal, registry, membership } = sessionRegistry();
      const prKinds = [...sessionKinds, 'pr.conflicted', 'pr.checks', 'pr.merged'];
      const request = { as: 'session-s1', session: 'Release', timeoutMs: 0, idleAfterMs: 0, kinds: prKinds, minIntervalMs: 600_000 };
      await registry.invoke('runpane:workspace:wait', [request]);
      membership('associated', 'worker');
      expect((await registry.invoke('runpane:workspace:wait', [request])).entries).toHaveLength(1);

      const pr = { number: 747, url: 'https://github.com/acme/app/pull/747', headOid: 'abc' };
      workspaceJournal.appendPaneEntry('worker', { kind: 'pr.merged', source: 'github', pr });
      expect((await registry.invoke('runpane:workspace:wait', [request])).entries).toEqual([]);
      workspaceJournal.appendPaneEntry('worker', { kind: 'pr.conflicted', source: 'github', pr });
      const urgent = await registry.invoke('runpane:workspace:wait', [request]);
      expect(urgent.entries.map((entry: { kind: string }) => entry.kind)).toEqual(['pr.merged', 'pr.conflicted']);
      expect(urgent.entries[1]).toMatchObject({ paneId: 'worker', source: 'github', pr });

      // Without --session, PR kinds arrive only when listed.
      const listed = await registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 0, kinds: ['pr.checks', 'pr.conflicted'] }]);
      expect(listed.entries.map((entry: { kind: string }) => entry.kind)).toEqual(['pr.conflicted']);
      const unlisted = await registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 0 }]);
      expect(unlisted.entries.some((entry: { kind: string }) => entry.kind.startsWith('pr.'))).toBe(false);
    });

    it('rejects --session with --pane and an unknown Session', async () => {
      const { registry } = sessionRegistry();
      await expect(registry.invoke('runpane:workspace:wait', [{ session: 'Release', paneIds: [session.id], timeoutMs: 0 }]))
        .rejects.toThrow('cannot include both session and paneIds');
      await expect(registry.invoke('runpane:workspace:wait', [{ session: 'Nope', timeoutMs: 0 }]))
        .rejects.toThrow('Session Nope not found');
    });
  });

  it('announces an evicted named workspace cursor as unknown', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-cursor-test-'));
    tempDirs.push(directory);
    let now = Date.parse('2026-01-01T00:00:00.000Z');
    const workspaceJournal = new WorkspaceJournal();
    const workspaceCursorStore = new WorkspaceCursorStore(
      path.join(directory, 'workspace-cursors.json'),
      () => now,
    );
    workspaceCursorStore.create('monitor', 0, workspaceJournal.epoch);
    now += 31 * 24 * 60 * 60 * 1000;
    const registry = createRegistry(createServices({ workspaceJournal, workspaceCursorStore }));

    const result = await registry.invoke('runpane:workspace:wait', [{ as: 'monitor', timeoutMs: 0 }]);

    expect(result).toMatchObject({
      ok: true,
      reset: { reason: 'unknown-consumer' },
    });
    expect(result.entries).toContainEqual(
      expect.objectContaining({ kind: 'pane.created', baseline: true }),
    );
  });

  it('emits zero data events for a new --from now cursor on a populated workspace', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-cursor-test-'));
    tempDirs.push(directory);
    const workspaceJournal = new WorkspaceJournal();
    const workspaceCursorStore = new WorkspaceCursorStore(
      path.join(directory, 'workspace-cursors.json'),
    );
    const sessions = Array.from({ length: 60 }, (_, i) => ({
      ...session,
      id: `session-${i}`,
      name: `pane-${i}`,
    }));
    const panels = sessions.map((s, i) => ({
      ...terminalPanel,
      id: `panel-${i}`,
      sessionId: s.id,
    }));
    const services = createServices({ workspaceJournal, workspaceCursorStore });
    vi.mocked(services.sessionManager.getAllSessions).mockReturnValue(sessions);
    vi.mocked(services.sessionManager.getSessionsForProject).mockReturnValue(sessions);
    vi.mocked(panelManager.getPanelsForSession).mockImplementation((sessionId: string) => {
      const panel = panels.find(p => p.sessionId === sessionId);
      return panel ? [panel] : [];
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:workspace:wait', [{
      as: 'from-now-test',
      from: 'now',
      timeoutMs: 0,
    }]);

    expect(result).toMatchObject({
      ok: true,
      reset: { reason: 'first-use' },
      entries: [],
    });
  });

  it('rearms numeric cursors across batches without duplicating or skipping retained events', async () => {
    const workspaceJournal = new WorkspaceJournal();
    const registry = createRegistry(createServices({ workspaceJournal }));
    const registration = { since: workspaceJournal.generation, epoch: workspaceJournal.epoch };
    const request = { ...registration, kinds: ['pr.comment'], timeoutMs: 0, limit: 1 };
    // Both events arrive before the first waiter starts.
    for (const paneId of ['one', 'two']) {
      workspaceJournal.append({ kind: 'pr.comment', paneId, paneName: paneId, source: 'session' });
    }
    const first = await registry.invoke('runpane:workspace:wait', [request]);
    expect(first.entries).toMatchObject([{ gen: 1, paneId: 'one' }]);
    const second = await registry.invoke('runpane:workspace:wait', [{ ...request, since: first.entries[0].gen }]);
    expect(second.entries).toMatchObject([{ gen: 2, paneId: 'two' }]);
    const third = await registry.invoke('runpane:workspace:wait', [{ ...request, since: second.entries[0].gen }]);
    expect(third).toMatchObject({ entries: [], timedOut: true, epoch: registration.epoch });
  });

  it('resets numeric cursors on epoch mismatch even after the journal catches up', async () => {
    const workspaceJournal = new WorkspaceJournal();
    const registry = createRegistry(createServices({ workspaceJournal }));
    workspaceJournal.append({ kind: 'pr.comment', paneId: 'one', paneName: 'one', source: 'session' });
    const reset = await registry.invoke('runpane:workspace:wait', [{ since: 0, epoch: 'previous-epoch', timeoutMs: 0, kinds: ['pr.comment'] }]);
    expect(reset).toMatchObject({ epoch: workspaceJournal.epoch, generation: 1, reset: { reason: 'epoch-changed' } });
    expect(reset.entries.every((entry: { replay?: boolean }) => entry.replay)).toBe(true);
    expect(reset.nextCommand).toBe(`runpane watch --since 1 --epoch ${workspaceJournal.epoch}`);
    workspaceJournal.append({ kind: 'pr.comment', paneId: 'two', paneName: 'two', source: 'session' });
    const next = await registry.invoke('runpane:workspace:wait', [{ since: reset.generation, epoch: reset.epoch, timeoutMs: 0, kinds: ['pr.comment'] }]);
    expect(next.entries).toMatchObject([{ gen: 2, paneId: 'two' }]);
    expect(next.reset).toBeUndefined();
    await expect(registry.invoke('runpane:workspace:wait', [{ epoch: 'e', timeoutMs: 0 }])).rejects.toThrow('epoch requires since');
    await expect(registry.invoke('runpane:workspace:wait', [{ as: 'consumer', since: 0, epoch: 'e', timeoutMs: 0 }])).rejects.toThrow('cannot be combined with as');
  });

  it('accepts named cursors up to 128 characters, such as session-<full session id>', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-cursor-test-'));
    tempDirs.push(directory);
    const cursorPath = path.join(directory, 'workspace-cursors.json');
    const registry = createRegistry(createServices({
      workspaceJournal: new WorkspaceJournal(),
      workspaceCursorStore: new WorkspaceCursorStore(cursorPath),
    }));
    const sessionCursor = 'session-__orchestration_session_1b4e28ba-2fa1-11d2-883f-0016d3cca427__';
    expect(sessionCursor).toHaveLength(70);
    const longest = `c${'x'.repeat(127)}`;

    for (const as of [sessionCursor, longest]) {
      await expect(registry.invoke('runpane:workspace:wait', [{ as, timeoutMs: 0 }]))
        .resolves.toMatchObject({ ok: true, reset: { reason: 'first-use' } });
    }
    const stored = new WorkspaceCursorStore(cursorPath);
    expect(stored.get(sessionCursor)).toBeDefined();
    expect(stored.get(longest)).toBeDefined();

    await expect(registry.invoke('runpane:workspace:wait', [{ as: `${longest}x`, timeoutMs: 0 }]))
      .rejects.toThrow('1-128 letters');
    await expect(registry.invoke('runpane:workspace:wait', [{ as: 'session/with-slash', timeoutMs: 0 }]))
      .rejects.toThrow('1-128 letters');
  });

  it('emits baseline entries for a new --from earliest cursor', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-cursor-test-'));
    tempDirs.push(directory);
    const workspaceJournal = new WorkspaceJournal();
    const workspaceCursorStore = new WorkspaceCursorStore(
      path.join(directory, 'workspace-cursors.json'),
    );
    const registry = createRegistry(createServices({ workspaceJournal, workspaceCursorStore }));

    const result = await registry.invoke('runpane:workspace:wait', [{
      as: 'earliest-test',
      from: 'earliest',
      timeoutMs: 0,
    }]);

    expect(result).toMatchObject({
      ok: true,
      reset: { reason: 'first-use' },
    });
    expect(result.entries.length).toBeGreaterThan(0);
    expect(result.entries).toContainEqual(
      expect.objectContaining({ kind: 'pane.created', baseline: true, replay: true }),
    );
    // A replayed agent.ready restates state; it is never READY.
    expect(result.entries).toContainEqual(
      expect.objectContaining({ kind: 'agent.ready', baseline: true, replay: true }),
    );
  });

  it('emits zero data events for a new cursor with default from (implicit now)', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-cursor-test-'));
    tempDirs.push(directory);
    const workspaceJournal = new WorkspaceJournal();
    const workspaceCursorStore = new WorkspaceCursorStore(
      path.join(directory, 'workspace-cursors.json'),
    );
    const registry = createRegistry(createServices({ workspaceJournal, workspaceCursorStore }));

    const result = await registry.invoke('runpane:workspace:wait', [{
      as: 'default-from-test',
      timeoutMs: 0,
    }]);

    expect(result).toMatchObject({
      ok: true,
      reset: { reason: 'first-use' },
      entries: [],
    });
  });

  it('advances a truncated named cursor when its filter excludes retained entries', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-cursor-test-'));
    tempDirs.push(directory);
    const workspaceJournal = new WorkspaceJournal({ capacity: 2 });
    const workspaceCursorStore = new WorkspaceCursorStore(
      path.join(directory, 'workspace-cursors.json'),
    );
    workspaceCursorStore.create('monitor', 0, workspaceJournal.epoch);
    const registry = createRegistry(createServices({ workspaceJournal, workspaceCursorStore }));
    for (const paneId of ['one', 'two', 'three']) {
      workspaceJournal.append({ kind: 'pane.created', paneId, paneName: paneId, source: 'session' });
    }

    const truncated = await registry.invoke('runpane:workspace:wait', [{
      as: 'monitor',
      kinds: ['panel.exited'],
      timeoutMs: 0,
    }]);
    const resumed = await registry.invoke('runpane:workspace:wait', [{
      as: 'monitor',
      kinds: ['panel.exited'],
      timeoutMs: 0,
    }]);

    expect(truncated).toMatchObject({
      generation: 3,
      entries: [],
      timedOut: true,
      dropped: 1,
      reset: { reason: 'cursor-truncated' },
    });
    expect(resumed).toMatchObject({ generation: 3, entries: [], timedOut: true });
    expect(resumed.dropped).toBeUndefined();
    expect(resumed.reset).toBeUndefined();
  });

  it('recognizes a WSL repo registered by the UI through either UNC spelling', async () => {
    const savedProject: Project = {
      ...project, path: '/home/user/repo', wsl_enabled: true, wsl_distribution: 'Ubuntu',
    };
    const services = createServices({
      // SAFETY: Repo lookup only reads these projects and never reaches persistence for an existing repo.
      databaseService: { getDb: memoryDatabase, getAllProjects: () => [savedProject] } as AppServices['databaseService'],
    });
    const registry = createRegistry(services);
    for (const path of ['\\\\wsl$\\Ubuntu\\home\\user\\repo', '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo']) {
      await expect(registry.invoke('runpane:repos:add', [{ path }])).resolves.toMatchObject({
        ok: true, created: false, repo: { path: '/home/user/repo', environment: 'wsl' },
      });
    }
  });

  it('dry-runs adding an existing git repository without saving it', async () => {
    const repoPath = createTempGitRepo('pane-addon');
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      databaseService: {
      getDb: memoryDatabase,
        getAllProjects: vi.fn(() => []),
        createProject: vi.fn(),
      } as never,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      sessionManager: {
        ...createServices().sessionManager,
        getSessionsForProject: vi.fn(() => []),
      } as never,
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:repos:add', [{
      path: repoPath,
      dryRun: true,
    }]);

    expect(result).toMatchObject({
      ok: true,
      created: false,
      dryRun: true,
      preview: {
        name: 'pane-addon',
        path: repoPath,
        alreadyExists: false,
        wouldCreate: true,
      },
    });
    expect(services.databaseService.createProject).not.toHaveBeenCalled();
  });

  it('adds an existing git repository idempotently', async () => {
    const repoPath = createTempGitRepo();
    const savedProject: Project = {
      ...project,
      id: 3,
      name: 'New Repo',
      path: repoPath,
      active: false,
    };
    const projects: Project[] = [];
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      databaseService: {
      getDb: memoryDatabase,
        getAllProjects: vi.fn(() => projects),
        createProject: vi.fn((name: string, savedPath: string): Project => {
          const created = { ...savedProject, name, path: savedPath };
          projects.push(created);
          return created;
        }),
      } as never,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      sessionManager: {
        ...createServices().sessionManager,
        getSessionsForProject: vi.fn(() => []),
      } as never,
    });
    const registry = createRegistry(services);

    const created = await registry.invoke('runpane:repos:add', [{
      path: repoPath,
      name: 'Registered Repo',
    }]);
    const existing = await registry.invoke('runpane:repos:add', [{
      path: repoPath,
    }]);

    expect(created).toMatchObject({
      ok: true,
      created: true,
      repo: {
        id: 3,
        name: 'Registered Repo',
        path: repoPath,
        active: false,
        sessionCount: 0,
      },
    });
    expect(existing).toMatchObject({
      ok: true,
      created: false,
      repo: {
        id: 3,
        name: 'Registered Repo',
        path: repoPath,
      },
    });
    expect(services.databaseService.createProject).toHaveBeenCalledTimes(1);
    expect(services.sessionManager.emit).toHaveBeenCalledTimes(1);
    expect(services.sessionManager.emit).toHaveBeenCalledWith('project:list-changed');
    expect(fs.readFileSync(path.join(repoPath, 'AGENTS.md'), 'utf8')).toContain('runpane agent-context');
  });

  it('rejects repo add for a non-git directory', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-test-'));
    tempDirs.push(parent);
    const registry = createRegistry(createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      databaseService: {
      getDb: memoryDatabase,
        getAllProjects: vi.fn(() => []),
        createProject: vi.fn(),
      } as never,
    }));

    await expect(registry.invoke('runpane:repos:add', [{
      path: parent,
      dryRun: true,
    }])).rejects.toThrow('Repo path must be an existing git repository');
  });

  describe('repo settings', () => {
    /** A saved repo whose settings live in an in-memory projects table, so reads see each write. */
    function createSettingsServices(saved: Partial<Project> = {}) {
      const repoPath = createTempGitRepo('settings-repo');
      const projects: Project[] = [{ ...project, id: 7, name: 'Cura', path: repoPath, active: false, ...saved }];
      const runCommands: string[] = [];
      const envVars: ProjectEnvVar[] = [];
      const base = createServices();
      const databaseService = {
        getDb: memoryDatabase,
        managedWorktreePaths: () => [{ folder: path.join(repoPath, 'worktrees', 'feature'), distro: '' }],
        getProjectEnvVars: vi.fn(() => envVars.map(variable => ({ ...variable }))),
        replaceProjectEnvVars: vi.fn((_projectId: number, next: readonly ProjectEnvVar[]) => { envVars.splice(0, envVars.length, ...next); }),
        getAllProjects: vi.fn(() => projects),
        getProject: vi.fn((id: number) => projects.find(candidate => candidate.id === id)),
        updateProject: vi.fn((id: number, updates: Partial<Project>) => {
          const index = projects.findIndex(candidate => candidate.id === id);
          projects[index] = { ...projects[index], ...updates };
          return projects[index];
        }),
        deleteProjectRunCommands: vi.fn(() => { runCommands.length = 0; }),
        createRunCommand: vi.fn((_projectId: number, command: string) => { runCommands.push(command); }),
      };
      const services = createServices({
        // SAFETY: The settings handlers read and write projects and run commands only.
        databaseService: databaseService as never,
        // SAFETY: The settings handlers use only these session-manager methods.
        sessionManager: {
          ...base.sessionManager,
          getSessionsForProject: vi.fn(() => []),
          getProjectContextByProjectId: vi.fn(() => undefined),
          invalidateProjectContext: vi.fn(),
          emit: vi.fn(() => true),
        } as never,
        // SAFETY: Branch detection is the only worktree call the settings handlers make.
        worktreeManager: { getProjectMainBranch: vi.fn(async () => 'main') } as never,
      });
      return { services, repoPath, projects, runCommands, envVars };
    }

    it('reports each script as saved, as a config-file fallback, and as what will run', async () => {
      const { services, repoPath } = createSettingsServices({ build_script: 'pnpm install', worktree_folder: '../cura-worktrees' });
      fs.writeFileSync(path.join(repoPath, 'conductor.json'), JSON.stringify({
        scripts: { setup: 'conductor setup', run: 'conductor run' },
      }));

      const result = await createRegistry(services).invoke('runpane:repos:get', [{ repo: '7' }]);

      expect(result).toEqual({
        ok: true,
        repo: { id: 7, name: 'Cura', path: repoPath, active: false, environment: expect.any(String), sessionCount: 0 },
        settings: {
          name: 'Cura',
          path: repoPath,
          currentBranch: 'main',
          worktreeFolder: '../cura-worktrees',
          openIdeCommand: null,
          systemPrompt: null,
          configFile: 'conductor.json',
          buildScript: {
            value: 'pnpm install',
            fallback: { command: 'conductor setup', source: 'conductor.json' },
            effective: { command: 'pnpm install', source: 'Project Settings' },
          },
          runScript: {
            value: null,
            fallback: { command: 'conductor run', source: 'conductor.json' },
            effective: { command: 'conductor run', source: 'conductor.json' },
          },
          archiveScript: { value: null, fallback: null, effective: null },
          envVars: [],
          extraDirectories: [],
        },
      });
    });

    it('previews and saves extra directories, collapsing duplicates and defaulting to read-only', async () => {
      const { services, repoPath } = createSettingsServices();
      const registry = createRegistry(services);
      const library = path.join(repoPath, 'shared library');
      const docs = path.join(repoPath, 'docs');
      const settings = { extraDirectories: [{ path: library }, { path: library + '/' }, { path: docs, editable: true }] };
      const expected = { extraDirectories: [{ path: library, editable: false }, { path: docs, editable: true }] };
      const get = () => registry.invoke('runpane:repos:get', [{ repo: '7' }]);
      const update = (dryRun: boolean) => registry.invoke('runpane:repos:update', [{ repo: '7', settings, dryRun }]);
      await expect(update(true)).resolves.toMatchObject({ changed: ['extraDirectories'], settings: expected });
      await expect(get()).resolves.toMatchObject({ settings: { extraDirectories: [] } });
      await update(false);
      await expect(get()).resolves.toMatchObject({ settings: expected });
      await expect(update(false)).resolves.toMatchObject({ changed: [] });
      await registry.invoke('runpane:repos:update', [{ repo: '7', settings: { extraDirectories: null } }]);
      await expect(get()).resolves.toMatchObject({ settings: { extraDirectories: [] } });
    });

    it('rejects folders inside managed worktrees and overlapping roots with conflicting access', async () => {
      const { services, repoPath } = createSettingsServices();
      const registry = createRegistry(services);
      const docs = path.join(repoPath, 'worktrees', 'feature', 'docs');
      const link = path.join(repoPath, 'shared');
      fs.mkdirSync(docs, { recursive: true });
      fs.symlinkSync(docs, link, 'junction');
      for (const extraDirectories of [
        [{ path: docs }],
        [{ path: link }],
        [{ path: repoPath, editable: true }, { path: path.join(repoPath, 'docs') }],
      ]) {
        await expect(registry.invoke('runpane:repos:update', [{ repo: '7', settings: { extraDirectories } }]))
          .rejects.toMatchObject({ code: 'ERR_RUNPANE_REPO_SETTINGS_INVALID' });
      }
    });

    it.each([[{ path: '../escape' }], [{ path: '/bad\ncommand' }], [{ path: '/lib', editable: 'true' }]])('rejects an invalid extra folder %j before saving other changes', async folder => {
      const { services } = createSettingsServices();
      await expect(createRegistry(services).invoke('runpane:repos:update', [{
        repo: '7', settings: { name: 'App', extraDirectories: [folder] },
      }])).rejects.toMatchObject({ code: 'ERR_RUNPANE_REPO_SETTINGS_INVALID' });
      expect(services.databaseService.updateProject).not.toHaveBeenCalled();
    });

    it('adds, replaces and removes project variables, returning Pane secrets and keychain items as references only', async () => {
      const { services, envVars } = createSettingsServices();
      envVars.push({ key: 'NODE_ENV', source: 'plain', value: 'development' }, { key: 'OLD', source: 'plain', value: 'x' });
      const registry = createRegistry(services);

      const result = await registry.invoke('runpane:repos:update', [{ repo: '7', settings: { envVars: {
        set: [
          { key: 'NODE_ENV', source: 'plain', value: 'test' },
          { key: 'STRIPE_KEY', source: 'secret', project: 'stripe', name: 'STRIPE_SECRET_KEY' },
        ],
        remove: ['OLD'],
      } } }]);

      const expected = [
        { key: 'NODE_ENV', source: 'plain', value: 'test' },
        { key: 'STRIPE_KEY', source: 'secret', project: 'stripe', name: 'STRIPE_SECRET_KEY' },
      ];
      expect(result).toMatchObject({ ok: true, changed: ['envVars'], settings: { envVars: expected } });
      await expect(registry.invoke('runpane:repos:get', [{ repo: '7' }])).resolves.toMatchObject({ settings: { envVars: expected } });
    });

    it('refuses a Pane secret value in repos update and saves nothing', async () => {
      const { services, envVars } = createSettingsServices();

      await expect(createRegistry(services).invoke('runpane:repos:update', [{ repo: '7', settings: { envVars: {
        set: [{ key: 'STRIPE_KEY', source: 'secret', project: 'stripe', name: 'STRIPE_SECRET_KEY', value: 'sk_canary' }],
      } } }])).rejects.toMatchObject({
        code: 'ERR_RUNPANE_REPO_SETTINGS_INVALID',
        message: expect.not.stringContaining('sk_canary'),
        next: expect.stringContaining('runpane secrets set'),
      });
      expect(envVars).toEqual([]);
    });

    it('refuses an invalid variable on a dry run, as the real run would, and writes nothing', async () => {
      const { services, envVars } = createSettingsServices();

      await expect(createRegistry(services).invoke('runpane:repos:update', [{ repo: '7', dryRun: true, settings: { envVars: {
        set: [{ key: 'PATH', source: 'plain', value: '/tmp' }],
      } } }])).rejects.toMatchObject({ code: 'PROJECT_ENV_INVALID' });
      expect(envVars).toEqual([]);
    });

    it('saves settings through the Project Settings save path and returns them', async () => {
      const { services, runCommands } = createSettingsServices({ archive_script: 'old cleanup' });

      const result = await createRegistry(services).invoke('runpane:repos:update', [{
        repo: 'Cura',
        settings: {
          name: 'Cura Monorepo',
          buildScript: 'pnpm install',
          runScript: 'pnpm dev\npnpm worker',
          archiveScript: null,
          worktreeFolder: '../cura-worktrees',
          openIdeCommand: 'cursor .',
          systemPrompt: 'Use pnpm.',
        },
      }]);

      expect(result).toMatchObject({
        ok: true,
        changed: ['name', 'buildScript', 'runScript', 'archiveScript', 'worktreeFolder', 'openIdeCommand', 'systemPrompt'],
        repo: { id: 7, name: 'Cura Monorepo' },
        settings: {
          name: 'Cura Monorepo',
          worktreeFolder: '../cura-worktrees',
          openIdeCommand: 'cursor .',
          systemPrompt: 'Use pnpm.',
          buildScript: { value: 'pnpm install' },
          runScript: { value: 'pnpm dev\npnpm worker' },
          archiveScript: { value: null },
        },
      });
      expect(services.databaseService.updateProject).toHaveBeenCalledWith(7, {
        name: 'Cura Monorepo',
        build_script: 'pnpm install',
        run_script: 'pnpm dev\npnpm worker',
        archive_script: null,
        worktree_folder: '../cura-worktrees',
        open_ide_command: 'cursor .',
        system_prompt: 'Use pnpm.',
      });
      // The UI's save path: run commands rebuilt, cached project context dropped, the app told.
      expect(runCommands).toEqual(['pnpm dev', 'pnpm worker']);
      expect(services.sessionManager.invalidateProjectContext).toHaveBeenCalledWith(7);
      expect(services.sessionManager.emit).toHaveBeenCalledWith('project:updated', expect.objectContaining({ id: 7, name: 'Cura Monorepo' }));
    });

    it('clears a script so the config-file fallback runs again', async () => {
      const { services, repoPath } = createSettingsServices({ run_script: 'pnpm dev' });
      fs.writeFileSync(path.join(repoPath, 'pane.json'), JSON.stringify({ scripts: { run: 'pnpm start' } }));

      const result = await createRegistry(services).invoke('runpane:repos:update', [{ repo: '7', settings: { runScript: '' } }]);

      expect(result).toMatchObject({
        changed: ['runScript'],
        settings: {
          runScript: {
            value: null,
            fallback: { command: 'pnpm start', source: 'pane.json' },
            effective: { command: 'pnpm start', source: 'pane.json' },
          },
        },
      });
      expect(services.databaseService.updateProject).toHaveBeenCalledWith(7, { run_script: null });
    });

    it('previews an update without saving it, listing only the settings that change', async () => {
      const { services } = createSettingsServices();

      // The name is already Cura, so only the build script changes.
      const result = await createRegistry(services).invoke('runpane:repos:update', [{
        repo: '7', settings: { name: 'Cura', buildScript: 'pnpm install' }, dryRun: true,
      }]);

      expect(result).toMatchObject({ ok: true, dryRun: true, changed: ['buildScript'], settings: { buildScript: { value: 'pnpm install' } } });
      expect(services.databaseService.updateProject).not.toHaveBeenCalled();
      expect(services.sessionManager.emit).not.toHaveBeenCalled();
    });

    it('rejects an empty name and unknown settings without saving', async () => {
      const { services } = createSettingsServices();
      const registry = createRegistry(services);

      await expect(registry.invoke('runpane:repos:update', [{ repo: '7', settings: { name: '  ' } }]))
        .rejects.toMatchObject({ code: 'ERR_RUNPANE_REPO_SETTINGS_INVALID' });
      await expect(registry.invoke('runpane:repos:update', [{ repo: '7', settings: { envVars: {} } }]))
        .rejects.toMatchObject({ code: 'ERR_RUNPANE_REPO_SETTINGS_INVALID', message: expect.stringContaining('envVars') });
      await expect(registry.invoke('runpane:repos:update', [{ repo: '7', settings: {} }]))
        .rejects.toMatchObject({ code: 'ERR_RUNPANE_REPO_SETTINGS_INVALID' });
      expect(services.databaseService.updateProject).not.toHaveBeenCalled();
    });
  });

  it('renames a repo found by any selector and announces the update', async () => {
    const updateProject = vi.fn((id: number, updates: Partial<Project>): Project => ({ ...project, id, ...updates }));
    const services = createServices();
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    services.databaseService = { ...services.databaseService, updateProject } as never;
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:repos:rename', [{ repo: 'Pane', name: '  Lev web  ' }]);

    expect(updateProject).toHaveBeenCalledWith(1, { name: 'Lev web' });
    expect(services.sessionManager.emit).toHaveBeenCalledWith('project:list-changed');
    expect(result).toMatchObject({ ok: true, repo: { id: 1, name: 'Lev web', path: '/repo/pane' } });
    await expect(registry.invoke('runpane:repos:rename', [{ repo: '1', name: '   ' }])).rejects.toThrow('non-empty name');
    await expect(registry.invoke('runpane:repos:rename', [{ repo: 'missing', name: 'x' }])).rejects.toThrow(/missing/);
  });

  it('dry-runs pane creation with contract-backed agent templates', async () => {
    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panes:create', [{
      repo: 'active',
      dryRun: true,
      panes: [{
        name: 'issue-252',
        tool: {
          agent: 'codex',
          initialInput: 'Kick off discussion',
        },
      }],
    }]);

    expect(result).toMatchObject({
      ok: true,
      items: [{
        ok: true,
        name: 'issue-252',
        tool: {
          title: configuredAgent('codex').title,
          command: agentTerminalCommand('codex'),
          agent: 'codex',
        },
      }],
    });
    expect(services.taskQueue?.createSessionAndWait).not.toHaveBeenCalled();
  });

  it('lists panes scoped to a repository with panel counts', async () => {
    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panes:list', [{
      repo: 'active',
    }]);

    expect(result).toMatchObject({
      ok: true,
      repo: {
        id: project.id,
        name: project.name,
      },
      panes: [{
        id: session.id,
        paneId: session.id,
        name: session.name,
        // The stored status is `stopped`; the live terminal makes it running.
        status: 'running',
        agentStatus: 'idle',
        agentState: 'ready',
        worktreePath: session.worktreePath,
        repoId: project.id,
        repoName: project.name,
        panelCount: 1,
        pinned: false,
        createdAt: '2026-01-01T00:00:00.000Z',
      }],
    });
    expect(panelManager.getPanelsForSession).toHaveBeenCalledWith(session.id);
  });

  describe('dock shell', () => {
    const dockShell: ToolPanel = { ...terminalPanel, id: 'panel-dock', title: 'Terminal', state: { isActive: false, customState: {} } };
    const toolTab: ToolPanel = { ...terminalPanel, id: 'panel-tool', title: 'sleep 600', state: { isActive: true, customState: { initialCommand: 'sleep 600' } } };
    const listPanes = async () => {
      const result = await createRegistry(createServices()).invoke('runpane:panes:list', [{ repo: 'active' }]);
      // SAFETY: The registry result for panes:list is a RunpanePaneListResult.
      return (result as RunpanePaneListResult).panes[0].status;
    };

    beforeEach(() => {
      vi.mocked(panelManager.getPanelsForSession).mockImplementation((sessionId: string) =>
        sessionId === session.id ? [dockShell, toolTab] : []
      );
    });

    it('marks only the dock shell in panels list', async () => {
      const result = await createRegistry(createServices()).invoke('runpane:panels:list', [{ paneId: session.id }]);

      expect(result).toMatchObject({ ok: true, panels: [{ id: dockShell.id, title: 'Terminal', dock: true }, { id: toolTab.id }] });
      // SAFETY: The registry result for panels:list is a RunpanePanelListResult.
      expect((result as RunpanePanelListResult).panels[1].dock).toBeUndefined();
    });

    it('is running while a tool tab is live, not while only the dock shell is', async () => {
      expect(await listPanes()).toBe('running');

      vi.mocked(terminalPanelManager.isTerminalInitialized).mockImplementation(panelId => panelId === dockShell.id);
      expect(await listPanes()).toBe(session.status);

      vi.mocked(panelManager.getPanelsForSession).mockImplementation(sessionId => sessionId === session.id ? [dockShell] : []);
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
      expect(await listPanes()).toBe(session.status);
    });
  });

  it.each([
    ['sleep 600', 'sleep 600'],
    ['agent-farm run greenfield/planner:claude', 'agent-farm run greenfield/planner:claude'],
    ['agent-farm run greenfield/planner:claude --message "Read and follow the brief"', 'agent-farm run greenfield/planner:claude…'],
    ['  pnpm   dev\n--watch', 'pnpm dev --watch'],
  ])('titles a --tool-command tab from its command: %s', async (command, title) => {
    const result = await createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: 'active', dryRun: true, panes: [{ name: 'tool-pane', tool: { command } }],
    }]);

    expect(result).toMatchObject({ ok: true, items: [{ ok: true, tool: { title, command } }] });
  });

  it('reports pane costs with totals in the unscoped form', async () => {
    const services = createServices();
    const registry = createRegistry(services);
    const result = await registry.invoke('runpane:panes:cost', [{}]);

    expect(result).toMatchObject({
      ok: true,
      panes: [paneCostOne, paneCostTwo],
      unattributed: expect.any(Object),
      totals: expect.any(Object),
    });
  });

  it('returns only the requested pane without workspace totals', async () => {
    const registry = createRegistry();
    const result = await registry.invoke('runpane:panes:cost', [{ paneId: session.id }]);

    expect(result).toMatchObject({ ok: true, panes: [paneCostOne] });
    expect(result).not.toHaveProperty('unattributed');
    expect(result).not.toHaveProperty('totals');
  });

  it('zero-fills a known pane outside the report window', async () => {
    const outside = {
      ...session,
      id: 'outside',
      name: 'Outside',
      archived: 1,
      worktree_path: session.worktreePath,
      project_id: session.projectId,
      created_at: '2026-01-01T00:00:00.000Z',
    };
    const services = createServices({
      // SAFETY: This fixture preserves the default service shape and overrides only the tested lookup.
      databaseService: {
      getDb: memoryDatabase,
        ...createServices().databaseService,
        getSession: vi.fn(() => outside),
      } as AppServices['databaseService'],
    });
    const result = await createRegistry(services).invoke('runpane:panes:cost', [{ paneId: outside.id }]);

    expect(result).toMatchObject({
      panes: [{ paneId: outside.id, paneName: outside.name, archived: true, totalTokens: 0, byModel: [] }],
    });
  });

  it('treats a zone-less SQLite created_at as UTC in the fallback pane result', async () => {
    const originalTimezone = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      const outside = {
        ...session,
        id: 'outside-sqlite-time',
        name: 'Outside SQLite time',
        archived: true,
        worktree_path: session.worktreePath,
        project_id: session.projectId,
        created_at: '2026-08-27 12:00:00',
      };
      const services = createServices({
        // SAFETY: This fixture preserves the default service shape and overrides only the tested lookup.
        databaseService: {
      getDb: memoryDatabase,
          ...createServices().databaseService,
          getSession: vi.fn(() => outside),
        } as AppServices['databaseService'],
      });

      const result = await createRegistry(services).invoke('runpane:panes:cost', [{ paneId: outside.id }]);

      expect(result).toMatchObject({
        panes: [{
          paneId: outside.id,
          createdAtMs: Date.UTC(2026, 7, 27, 12, 0, 0),
        }],
      });
    } finally {
      if (originalTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimezone;
    }
  });

  it('rejects an unknown pane id', async () => {
    const services = createServices({
      // SAFETY: This fixture preserves the default service shape and overrides only the tested lookup.
      databaseService: {
      getDb: memoryDatabase,
        ...createServices().databaseService,
        getSession: vi.fn(() => undefined),
      } as AppServices['databaseService'],
    });

    await expect(createRegistry(services).invoke('runpane:panes:cost', [{ paneId: 'missing' }])).rejects.toMatchObject({
      code: 'ERR_RUNPANE_PANE_NOT_FOUND',
      message: 'No Pane found with id missing. Nothing was changed.',
      next: 'See Pane ids with `runpane panes list`.',
    });
  });

  it('scopes pane costs to a repository and omits workspace totals', async () => {
    const result = await createRegistry().invoke('runpane:panes:cost', [{ repo: 'active' }]);

    expect(result).toMatchObject({ ok: true, panes: [paneCostOne] });
    expect(result).not.toHaveProperty('unattributed');
    expect(result).not.toHaveProperty('totals');
  });

  it('lists panels for a pane', async () => {
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:list', [{
      paneId: session.id,
    }]);

    expect(result).toMatchObject({
      ok: true,
      paneId: session.id,
      panels: [{
        id: terminalPanel.id,
        panelId: terminalPanel.id,
        paneId: session.id,
        type: 'terminal',
        title: 'Codex',
        active: true,
        initialized: true,
        agentType: 'codex',
        isCliPanel: true,
        position: 0,
      }],
    });
    expect(terminalPanelManager.isTerminalInitialized).toHaveBeenCalledWith(terminalPanel.id);
  });

  it('expects a report by default from an agent-farm panel given a prompt, and not from a person\'s', async () => {
    const farmPanel: ToolPanel = {
      ...terminalPanel,
      id: 'panel-farm',
      title: 'agent-farm',
      state: { isActive: false, customState: { initialCommand: 'agent-farm run bigbrain/implementer:opus', isCliPanel: false } },
    };
    vi.mocked(panelManager.createPanel).mockResolvedValue(farmPanel);
    const services = createServices({ workspaceJournal: new WorkspaceJournal() });
    const registry = createRegistry(services);
    const create = (extra: Record<string, string | boolean>, initialInput?: string) => {
      // No --agent: Pane learns it is Claude Code only once it sees it behind the wrapper.
      const tool: RunpaneCommandToolSpec = { command: 'agent-farm run bigbrain/implementer:opus' };
      if (initialInput) tool.initialInput = initialInput;
      return registry.invoke('runpane:panels:create', [{ paneId: session.id, tool, noFocus: true, ...extra }]);
    };

    const dispatched = await create({}, 'Implement P-1, then run runpane report.');
    expect(dispatched.expectedReport).toEqual({ since: expect.any(String) });
    expect(services.expectedReportTracker?.expectation('panel-farm')).toEqual(dispatched.expectedReport);
    // Expectations are saved under PANE_DIR, which the tests in this file share.
    services.expectedReportTracker?.delivered('panel-farm');
    services.workspaceJournal?.appendPaneEntry(session.id, { kind: 'agent.report', panelId: 'panel-farm', source: 'agent' });

    expect((await create({ source: 'user' }, 'Have a look.')).expectedReport).toBeUndefined();
    expect((await create({})).expectedReport).toBeUndefined();
    expect(services.expectedReportTracker?.expectation('panel-farm')).toBeUndefined();
  });

  it('gives the tab a handoff opens the worker name of the tab it takes over from', async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue({ ...terminalPanel, id: 'panel-receiver' });
    const replaceWorkerTab = vi.fn(async () => undefined);
    // SAFETY: a terminal tab's create reads only these two from the Session manager.
    const manager = { replaceWorkerTab, approvalSession: () => undefined } as never;
    const registry = createRegistry(createServices({ orchestrationSessionManager: manager }));

    await registry.invoke('runpane:panels:create', [{ paneId: session.id, tool: { command: 'codex' }, noFocus: true, replacesPanelId: 'panel-sender' }]);

    expect(replaceWorkerTab).toHaveBeenCalledWith('panel-sender', 'panel-receiver');
  });

  it('opens a tab that resumes a native session id, recording it as the tab\'s id', async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
    await createRegistry(createServices()).invoke('runpane:panels:create', [{
      paneId: session.id, tool: { agent: 'claude' }, resume: '0b6f2a8e-3d6c-4f0a-9a43-6c2a3f0e9d11', noFocus: true,
    }]);
    expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
      initialState: expect.objectContaining({
        agentType: 'claude', agentSessionId: '0b6f2a8e-3d6c-4f0a-9a43-6c2a3f0e9d11', hasClaudeSessionId: true,
      }),
    }));
  });

  it('creates a Pane whose agent resumes a native session id', async () => {
    const panel = { ...terminalPanel, state: { ...terminalPanel.state, customState: { agentType: 'codex' as const, agentSessionId: 'thread-7' } } };
    vi.mocked(panelManager.createPanel).mockResolvedValue(panel);
    vi.mocked(panelManager.getPanel).mockReturnValue(panel);
    await createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id }, panes: [{ name: 'handoff-feature', tool: { agent: 'codex' }, resume: 'thread-7', replacesPanelId: 'panel-sender' }],
    }]);
    expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ replacesPanelId: 'panel-sender' }),
      // The resumed conversation recorded another folder; the terminal pins it with --cd so Codex does not ask which to use.
      initialState: expect.objectContaining({ agentType: 'codex', agentSessionId: 'thread-7', initialCommand: 'codex --yolo', resumeDirectory: expect.any(String) }),
    }));
  });

  it('records who opened a chat tab, so panels close can close an agent\'s chat tab too', async () => {
    const chatPanel: ToolPanel = { ...terminalPanel, id: 'chat-panel', type: 'chat', title: 'Claude' };
    vi.mocked(panelManager.createPanel).mockResolvedValue(chatPanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(chatPanel);
    const manager = getChatTabManager();
    const ensure = vi.spyOn(manager, 'ensure').mockResolvedValue(undefined);
    const view = vi.spyOn(manager, 'view').mockReturnValue({ panelId: chatPanel.id, agent: 'claude', status: 'idle', permissions: [], questions: [], queue: [], messageCount: 0 });
    const config: AppConfig = { chatTabsEnabled: true };
    setPaneRuntime({
      eventSink: { send: () => undefined },
      getConfigManager: () => configStub({ getConfig: () => config }),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });
    try {
      const registry = createRegistry(createServices());
      await registry.invoke('runpane:panels:create', [{ paneId: session.id, type: 'chat', chat: { agent: 'claude' }, source: 'agent', callerPanelId: 'orchestrator-panel' }]);
      await registry.invoke('runpane:panels:create', [{ paneId: session.id, type: 'chat', chat: { agent: 'claude' } }]);

      expect(vi.mocked(panelManager.createPanel).mock.calls.map(([request]) => [request.type, request.metadata?.openedBy])).toEqual([
        ['chat', { source: 'agent', panelId: 'orchestrator-panel' }],
        ['chat', undefined],
      ]);
    } finally {
      resetPaneRuntimeForTests();
      ensure.mockRestore();
      view.mockRestore();
    }
  });

  it('creates a chat tab with the composer settings it was asked for, and says whether they were applied (#1828)', async () => {
    const chatPanel: ToolPanel = { ...terminalPanel, id: 'chat-panel', type: 'chat', title: 'OpenCode' };
    vi.mocked(panelManager.createPanel).mockResolvedValue(chatPanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(chatPanel);
    const manager = getChatTabManager();
    const ensure = vi.spyOn(manager, 'ensure').mockResolvedValue(undefined);
    const shown = { panelId: chatPanel.id, agent: 'opencode', permissions: [], questions: [], queue: [], messageCount: 0 };
    const view = vi.spyOn(manager, 'view').mockReturnValue({ ...shown, status: 'idle' });
    const settings = vi.spyOn(manager, 'composerSettings').mockReturnValue({ fullAccess: true, mode: 'default', model: 'fast' });
    const config: AppConfig = { chatTabsEnabled: true };
    setPaneRuntime({
      eventSink: { send: () => undefined },
      getConfigManager: () => configStub({ getConfig: () => config }),
      getPtyHostRuntime: () => null,
      getWebviewContextMap: () => new Map(),
    });
    try {
      const registry = createRegistry(createServices());
      const created = (chat: Record<string, string | boolean>) => registry.invoke('runpane:panels:create', [{ paneId: session.id, type: 'chat', chat, expectReport: false }]);
      // Saved on the tab before it starts, so its start applies them ahead of the first prompt.
      await expect(created({ agent: 'opencode', fullAccess: true, model: 'fast', initialInput: 'Fix it' })).resolves.toMatchObject({
        ok: true, fullAccess: { requested: true, applied: true }, chat: { fullAccess: { requested: true, applied: true }, mode: 'default', model: 'fast' },
      });
      expect(vi.mocked(panelManager.createPanel).mock.calls[0][0].initialState?.customState).toMatchObject({
        agent: 'opencode', launch: { kind: 'agent', fullAccess: true }, initialChoices: { model: 'fast' }, initialInput: 'Fix it',
      });
      // No flag, no change: the launch and the result are as before.
      const plain = await created({ agent: 'opencode' });
      expect(plain).not.toHaveProperty('fullAccess');
      expect(plain).not.toHaveProperty('chat');
      expect(vi.mocked(panelManager.createPanel).mock.calls[1][0].initialState?.customState).toEqual({ agent: 'opencode', launch: { kind: 'agent' }, cwd: expect.any(String), status: 'starting' });
      for (const mode of ['ask', 'default']) {
        await created({ agent: 'codex', mode, initialInput: 'Fix it' });
        expect(vi.mocked(panelManager.createPanel).mock.calls.at(-1)?.[0].initialState?.customState).toEqual({
          agent: 'codex', launch: { kind: 'agent' }, initialChoices: { mode: 'workspace-write' },
          initialInput: 'Fix it', cwd: expect.any(String), status: 'starting',
        });
      }
      await expect(created({ agent: 'codex', mode: 'ask', fullAccess: true })).rejects.toMatchObject({ code: 'CHAT_FULL_ACCESS_MODE_CONFLICT' });
      // A start that failed left the prompt unsent: not ok, not applied, and why.
      view.mockReturnValue({ ...shown, status: 'stopped', problem: { code: 'failed', message: 'OpenCode offers no model "opus-9", so the tab stopped before its first message was sent.', next: 'Close the tab.' } });
      await expect(created({ agent: 'opencode', fullAccess: true, model: 'opus-9', initialInput: 'Fix it' })).resolves.toMatchObject({
        ok: false, fullAccess: { requested: true, applied: false }, chat: { reason: expect.stringMatching(/offers no model "opus-9".*first prompt was not sent/) },
      });
      // Claude's own settings forbid full access: it started, asking first (#1658).
      view.mockReturnValue({ ...shown, agent: 'claude', status: 'working' });
      await expect(created({ agent: 'claude', fullAccess: true, initialInput: 'Fix it' })).resolves.toMatchObject({
        ok: true, fullAccess: { requested: true, applied: false }, chat: { mode: 'default', reason: expect.stringMatching(/does not allow full access.*The first prompt was sent\.$/) },
      });
      await expect(created({ agent: 'claude', fullAccess: true })).resolves.toMatchObject({
        ok: true, fullAccess: { requested: true, applied: false }, chat: { reason: expect.not.stringContaining('first prompt') },
      });
      // Refused before a tab exists: a profile sets its own, and Claude's full access is its mode.
      const before = vi.mocked(panelManager.createPanel).mock.calls.length;
      await expect(created({ profile: 'greenfield/implementer', fullAccess: true, initialInput: 'Fix it' })).rejects.toMatchObject({ code: 'ERR_RUNPANE_CHAT_SETTINGS_PROFILE' });
      await expect(created({ agent: 'claude', fullAccess: true, mode: 'plan' })).rejects.toMatchObject({ code: 'CHAT_FULL_ACCESS_MODE_CONFLICT' });
      expect(vi.mocked(panelManager.createPanel).mock.calls.length).toBe(before);
    } finally {
      resetPaneRuntimeForTests();
      ensure.mockRestore();
      view.mockRestore();
      settings.mockRestore();
    }
  });

  it('records who opened each tab it creates, so panels close can tell an agent\'s tab from the person\'s', async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(terminalPanel);
    const registry = createRegistry(createServices());

    await registry.invoke('runpane:panels:create', [{ paneId: session.id, tool: { agent: 'claude' }, noFocus: true, source: 'agent', callerPanelId: 'orchestrator-panel' }]);
    await registry.invoke('runpane:panes:create', [{
      repo: { id: project.id }, panes: [{ name: 'worker', tool: { agent: 'codex' } }], source: 'agent', callerPanelId: 'orchestrator-panel',
    }]);
    await registry.invoke('runpane:panels:create', [{ paneId: session.id, tool: { agent: 'claude' }, noFocus: true, source: 'user' }]);
    await registry.invoke('runpane:panels:create', [{ paneId: session.id, tool: { agent: 'claude' }, noFocus: true }]);

    const metadata = vi.mocked(panelManager.createPanel).mock.calls.map(([request]) => request.metadata?.openedBy);
    expect(metadata).toEqual([
      { source: 'agent', panelId: 'orchestrator-panel' },
      { source: 'agent', panelId: 'orchestrator-panel' },
      { source: 'user' },
      undefined,
    ]);
  });

  it('rejects a resume id for a wrapper command before opening a tab', async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
    await expect(createRegistry(createServices()).invoke('runpane:panels:create', [{
      paneId: session.id, tool: { command: 'agent-farm claude', agentType: 'claude' }, resume: 'abc',
    }])).rejects.toThrow('--resume needs a built-in agent command');
    expect(panelManager.createPanel).not.toHaveBeenCalled();
  });

  it('creates a background terminal panel inside an existing pane', async () => {
    const reviewerPanel: ToolPanel = {
      id: 'panel-reviewer',
      sessionId: session.id,
      type: 'terminal',
      title: 'Claude Code',
      state: {
        isActive: false,
        customState: {
          agentType: 'claude',
          isCliPanel: true,
        },
      },
      metadata: {
        createdAt: '2026-01-01T00:03:00.000Z',
        lastActiveAt: '2026-01-01T00:03:00.000Z',
        position: 1,
      },
    };
    vi.mocked(panelManager.createPanel).mockResolvedValue(reviewerPanel);

    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:create', [{
      paneId: session.id,
      tool: {
        agent: 'claude',
        initialInput: '/review',
      },
      source: 'agent',
      noFocus: true,
    }]);

    expect(panelManager.createPanel).toHaveBeenCalledWith({
      sessionId: session.id,
      type: 'terminal',
      title: configuredAgent('claude').title,
      initialState: {
        initialCommand: agentTerminalCommand('claude'),
        initialInput: '/review',
        initialInputMode: 'argument',
        initialInputSubmitStrategy: 'enter',
        agentType: 'claude',
        launchCommand: agentTerminalCommand('claude'),
        isCliPanel: true,
      },
      metadata: { openedBy: { source: 'agent' } },
      activate: false,
    });
    expect(terminalPanelManager.initializeTerminal).toHaveBeenCalledWith(
      reviewerPanel,
      session.worktreePath,
      null,
    );
    expect(result).toMatchObject({
      ok: true,
      paneId: session.id,
      panelId: reviewerPanel.id,
      active: false,
      // The create did not wait, so it points at the wait that confirms the message.
      initialInput: { delivered: false, verifiedSubmitted: false, delivery: { state: 'unknown', evidence: 'argv' } },
      nextCommand: `runpane panels wait --panel ${reviewerPanel.id} --for ready --timeout-ms 30000 --json`,
    });
  });

  it('reads panel output as records and concatenated text', async () => {
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      sessionManager: {
        ...createServices().sessionManager,
        getPanelOutputs: vi.fn(() => [{
          sessionId: session.id,
          panelId: terminalPanel.id,
          type: 'stdout',
          data: 'hello\n',
          timestamp: new Date('2026-01-01T00:02:00.000Z'),
        }, {
          sessionId: session.id,
          panelId: terminalPanel.id,
          type: 'json',
          data: { type: 'system', message: 'ok' },
          timestamp: new Date('2026-01-01T00:03:00.000Z'),
        }]),
      } as never,
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:output', [{
      panelId: terminalPanel.id,
      limit: 2,
    }]);

    expect(services.sessionManager.getPanelOutputs).toHaveBeenCalledWith(terminalPanel.id, 3);
    expect(result).toMatchObject({
      ok: true,
      panelId: terminalPanel.id,
      paneId: session.id,
      limit: 2,
      returnedCount: 2,
      hasMore: false,
      outputs: [{
        type: 'stdout',
        data: 'hello\n',
        timestamp: '2026-01-01T00:02:00.000Z',
      }, {
        type: 'json',
        data: { type: 'system', message: 'ok' },
        timestamp: '2026-01-01T00:03:00.000Z',
      }],
      text: 'hello\n{"type":"system","message":"ok"}\n',
    });
  });

  it('reads live terminal scrollback before persisted output records', async () => {
    vi.mocked(terminalPanelManager.getCleanTerminalScrollback).mockResolvedValue('first\nsecond\nthird\n');
    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:output', [{
      panelId: terminalPanel.id,
      limit: 2,
    }]);

    expect(services.sessionManager.getPanelOutputs).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: true,
      panelId: terminalPanel.id,
      paneId: session.id,
      limit: 2,
      returnedCount: 1,
      hasMore: true,
      outputs: [{
        type: 'stdout',
        data: 'third\n',
        timestamp: '2026-01-01T00:01:00.000Z',
      }],
      text: 'third\n',
    });
  });

  it('strips terminal control sequences from persisted scrollback output', async () => {
    vi.mocked(panelDatabase.getPanelBuffers).mockReturnValue({
      scrollback: '\x1b[31mred\x1b[0m\n[?25h[?2004hprompt$ [?2004lecho next\nnext[?25l[?25h\n',
      serialized: null,
      alternate: null,
    });
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:output', [{
      panelId: terminalPanel.id,
      limit: 200,
    }]);

    expect(result).toMatchObject({
      returnedCount: 1,
      hasMore: false,
      text: 'red\nprompt$ echo next\nnext\n',
      outputs: [{
        type: 'stdout',
        data: 'red\nprompt$ echo next\nnext\n',
      }],
    });
  });

  it('reads persisted terminal scrollback when the terminal is not live', async () => {
    // Persisted bytes live in panel_buffers, never in the panel state.
    vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) =>
      panelId === terminalPanel.id ? terminalPanel : undefined
    );
    vi.mocked(panelDatabase.getPanelBuffers).mockImplementation((panelId: string) =>
      panelId === terminalPanel.id
        ? { scrollback: 'persisted one\npersisted two\n', serialized: null, alternate: null }
        : null
    );
    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:output', [{
      panelId: terminalPanel.id,
      limit: 10,
    }]);

    expect(services.sessionManager.getPanelOutputs).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      returnedCount: 1,
      hasMore: false,
      text: 'persisted one\npersisted two\n',
    });
  });

  it('falls back to persisted output records when terminal scrollback is unavailable', async () => {
    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:output', [{
      panelId: terminalPanel.id,
      limit: 2,
    }]);

    expect(services.sessionManager.getPanelOutputs).toHaveBeenCalledWith(terminalPanel.id, 3);
    expect(result).toMatchObject({
      returnedCount: 1,
      hasMore: false,
      text: 'ready\n',
    });
  });

  it('defaults panel output reads to the latest 200 records', async () => {
    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:output', [{
      panelId: terminalPanel.id,
    }]);

    expect(services.sessionManager.getPanelOutputs).toHaveBeenCalledWith(terminalPanel.id, 201);
    expect(result).toMatchObject({
      ok: true,
      panelId: terminalPanel.id,
      limit: 200,
      returnedCount: 1,
      hasMore: false,
    });
  });

  it('marks panel output as having more history when the internal fetch finds an extra record', async () => {
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      sessionManager: {
        ...createServices().sessionManager,
        getPanelOutputs: vi.fn(() => [{
          sessionId: session.id,
          panelId: terminalPanel.id,
          type: 'stdout',
          data: 'old\n',
          timestamp: new Date('2026-01-01T00:01:00.000Z'),
        }, {
          sessionId: session.id,
          panelId: terminalPanel.id,
          type: 'stdout',
          data: 'middle\n',
          timestamp: new Date('2026-01-01T00:02:00.000Z'),
        }, {
          sessionId: session.id,
          panelId: terminalPanel.id,
          type: 'stdout',
          data: 'latest\n',
          timestamp: new Date('2026-01-01T00:03:00.000Z'),
        }]),
      } as never,
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:output', [{
      panelId: terminalPanel.id,
      limit: 2,
    }]);

    expect(result).toMatchObject({
      ok: true,
      limit: 2,
      returnedCount: 2,
      hasMore: true,
      outputs: [{
        type: 'stdout',
        data: 'middle\n',
      }, {
        type: 'stdout',
        data: 'latest\n',
      }],
      text: 'middle\nlatest\n',
    });
  });

  it('sends input to an initialized terminal panel without logging input text', async () => {
    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:input', [{
      panelId: terminalPanel.id,
      input: 'echo hi\r',
    }]);

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, 'echo hi\r');
    expect(result).toMatchObject({
      ok: true,
      panelId: terminalPanel.id,
      paneId: session.id,
      inputBytes: 8,
      nextCommand: `runpane panels output --panel ${terminalPanel.id} --limit 200 --json`,
    });
  });

  it('arms the phone\'s finished alert only for input a person submitted', async () => {
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
    const services = createServices();
    const registry = createRegistry(services);
    const arm = vi.spyOn(getMobilePushSender(services.configManager), 'arm');
    const send = async (channel: string, input: string, source?: 'user' | 'agent') => {
      arm.mockClear();
      await registry.invoke(channel, [{ panelId: terminalPanel.id, input, source, expectReport: false }]);
      return arm.mock.calls.length > 0;
    };

    expect(await send('runpane:panels:submit', 'ship it', 'user')).toBe(true);
    expect(await send('runpane:panels:submit', 'ship it', 'agent')).toBe(false);
    expect(await send('runpane:panels:submit', 'ship it')).toBe(false);
    expect(await send('runpane:panels:input', 'ship it\r', 'user')).toBe(true);
    expect(await send('runpane:panels:input', 'ship it', 'user')).toBe(false);
    expect(await send('runpane:panels:input', 'line one\x1b\r', 'user')).toBe(false);
    expect(await send('runpane:panels:input', 'ship it\r', 'agent')).toBe(false);
  });

  it('submits text with a terminal Enter and returns validation guidance', async () => {
    // The agent has exited: Pane's own shell is in the foreground.
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: 'echo hello\n',
    }]);

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, 'echo hello\r');
    expect(result).toMatchObject({
      ok: true,
      panelId: terminalPanel.id,
      paneId: session.id,
      inputBytes: 11,
      enter: 'cr',
      nextCommand: `runpane panels wait --panel ${terminalPanel.id} --for ready --timeout-ms 30000 --json`,
    });
  });

  it("ends an agent tab's message to another tab with its M-n reply line, and leaves the person's and Pane's own lines as typed (T-104)", async () => {
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
    const db = new Database(':memory:');
    const tabs = new Map<string, MessagePanelInfo>([
      ['agent-tab', { panelId: 'agent-tab', paneId: 'pane-a', sessionId: 's1', name: 'the "Omni Chat" Session orchestrator', orchestrator: true, agent: true }],
      [terminalPanel.id, { panelId: terminalPanel.id, paneId: session.id, sessionId: null, name: 'Worker', orchestrator: false, agent: true }],
    ]);
    const messages = new AgentMessageService(new AgentMessageStore(db), {
      panel: id => tabs.get(id) ?? null, orchestratorPanel: () => null, isPanelDown: async () => false, resumePanel: async () => true,
      isMidTurn: () => false, hasUnsentText: async () => false, typeIntoTab: async () => 'delivered', log: () => undefined,
    });
    try {
      const registry = createRegistry(createServices({ agentMessageService: messages }));
      const fromAgent = (input: PaneCommandValue) => registry.invokeConnected('runpane:panels:submit', [input], new AbortController().signal, { panelId: 'agent-tab' });

      const sent = await fromAgent({ panelId: terminalPanel.id, input: 'Is the API frozen?', expectReport: false });
      expect(sent).toMatchObject({ ok: true, messageId: 'M-1' });
      expect(terminalPanelManager.writeToTerminal).toHaveBeenLastCalledWith(terminalPanel.id,
        'Is the API frozen?\n\nReply with runpane reply M-1 "…": it reaches the "Omni Chat" Session orchestrator, who never sees your own chat.\r');
      expect(messages.show(1).message).toMatchObject({ state: 'delivered', text: 'Is the API frozen?', sender: { panelId: 'agent-tab' } });

      for (const input of [
        { panelId: terminalPanel.id, input: 'owed answer', fromPane: true, expectReport: false },
        { panelId: terminalPanel.id, input: 'typed by the person', source: 'user', expectReport: false },
      ]) {
        expect(await fromAgent(input)).not.toHaveProperty('messageId');
        expect(terminalPanelManager.writeToTerminal).toHaveBeenLastCalledWith(terminalPanel.id, `${input.input}\r`);
      }
      // Pane's own UI sends with no calling tab.
      expect(await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'from the app', expectReport: false }])).not.toHaveProperty('messageId');
      expect(messages.list({ limit: 10 }).map(message => message.ref)).toEqual(['M-1']);

      // An agent's line that starts like an old Autopilot relay is an agent message like any other.
      expect(await fromAgent({ panelId: terminalPanel.id, input: '[From the person, via Autopilot] Ship it', source: 'agent', expectReport: false })).toMatchObject({ messageId: 'M-2' });

      // A replayed submit (same operation id) types the same message with the same reply line.
      const first = await fromAgent({ panelId: terminalPanel.id, input: 'Retry me', operationId: 'op-1', expectReport: false });
      const firstText = vi.mocked(terminalPanelManager.writeToTerminal).mock.lastCall?.[1];
      const replayed = await fromAgent({ panelId: terminalPanel.id, input: 'Retry me', operationId: 'op-1', expectReport: false });
      expect(first).toMatchObject({ messageId: 'M-3' });
      expect(replayed).toMatchObject({ messageId: 'M-3' });
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.lastCall?.[1]).toBe(firstText);

      // --await-reply only watches: a reply before the wait call is still the call's answer, and it goes to the tab as well.
      const awaited = await fromAgent({ panelId: terminalPanel.id, input: 'Ship Friday?', expectReport: false });
      expect(awaited).toMatchObject({ messageId: 'M-4' });
      await messages.reply({ to: 4, body: 'Yes', callerPanelId: terminalPanel.id });
      await expect(messages.waitForReply(4, 10)).resolves.toMatchObject({ text: 'Yes' });
    } finally {
      db.close();
    }
  });

  it("ends a message from an agent's tab on another computer with who sent it, and only when that computer says so", async () => {
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-other-computer-'));
    execFileSync('git', ['init', '-q'], { cwd: worktree });
    const db = new Database(':memory:');
    let agent = true;
    const messages = new AgentMessageService(new AgentMessageStore(db), {
      panel: panelId => (panelId === terminalPanel.id ? { panelId, paneId: session.id, sessionId: null, name: 'Worker', orchestrator: false, agent } : null),
      orchestratorPanel: () => null, isPanelDown: async () => false, resumePanel: async () => true,
      isMidTurn: () => false, hasUnsentText: async () => false, typeIntoTab: async () => 'delivered', log: () => undefined,
    });
    try {
      const base = createServices();
      const registry = createRegistry(createServices({
        agentMessageService: messages,
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: { ...base.sessionManager, getSession: vi.fn(() => ({ ...session, worktreePath: worktree })) } as never,
      }));
      const from = { name: 'Omni Chat', panelId: 'far-tab', computer: { machineId: 'far', name: 'Studio' } };
      const line = "An agent wrote this, not the person: Omni Chat on another computer, Studio. This computer can't reach Studio, so no command here answers it.";
      const typed = async (request: { source?: string; from?: typeof from; asFilePointer?: boolean }) => {
        const result = await registry.invokeRemote('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Frozen?', expectReport: false, ...request }], { caller: { panelId: 'far-tab' } });
        expect(result).toMatchObject({ ok: true });
        expect(result).not.toHaveProperty('messageId');
        return vi.mocked(terminalPanelManager.writeToTerminal).mock.lastCall?.[1];
      };
      expect(await typed({ from })).toBe(`Frozen?\n\n${line}\r`);
      expect(await typed({ from, asFilePointer: true })).toMatch(new RegExp(`^Read and follow \\S+\\.md\\n\\n${line.replace(/[.?]/gu, '\\$&')}\\r$`, 'u'));
      expect(await typed({})).toBe('Frozen?\r');
      expect(await typed({ from, source: 'user' })).toBe('Frozen?\r');
      // A shell would run the line.
      agent = false;
      expect(await typed({ from })).toBe('Frozen?\r');
      expect(messages.list()).toEqual([]);
    } finally {
      db.close();
      fs.rmSync(worktree, { recursive: true, force: true });
    }
  });

  it('records a message between agents that Pane could not type as undelivered, with the reason', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(' Allow deploy?\n\n → Yes\n   No', 'idle', 'pi'));
    const db = new Database(':memory:');
    const messages = new AgentMessageService(new AgentMessageStore(db), {
      panel: panelId => ({ panelId, paneId: session.id, sessionId: null, name: panelId, orchestrator: false, agent: true }),
      orchestratorPanel: () => null, isPanelDown: async () => false, resumePanel: async () => true,
      isMidTurn: () => false, hasUnsentText: async () => false, typeIntoTab: async () => 'delivered', log: () => undefined,
    });
    try {
      const registry = createRegistry(createServices({ agentMessageService: messages }));
      const sent = await registry.invokeConnected('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Is the API frozen?', expectReport: false }], new AbortController().signal, { panelId: 'agent-tab' });
      expect(sent).toMatchObject({ ok: false, messageId: 'M-1' });
      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      expect(messages.show(1).message).toMatchObject({ state: 'undelivered', undeliveredReason: expect.stringMatching(/\S/u) });
    } finally {
      db.close();
    }
  });

  it("puts a file-pointer message's id and reply line on the typed line, and records that line as its text (T-104)", async () => {
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-message-pointer-'));
    const worktree = path.join(root, 'worktree');
    fs.mkdirSync(worktree);
    execFileSync('git', ['init', '-q'], { cwd: worktree });
    const db = new Database(':memory:');
    const tabs = new Map<string, MessagePanelInfo>([
      ['agent-tab', { panelId: 'agent-tab', paneId: 'pane-a', sessionId: 's1', name: 'Omni Chat', orchestrator: false, agent: true }],
      [terminalPanel.id, { panelId: terminalPanel.id, paneId: session.id, sessionId: null, name: 'Worker', orchestrator: false, agent: true }],
    ]);
    const messages = new AgentMessageService(new AgentMessageStore(db), {
      panel: id => tabs.get(id) ?? null, orchestratorPanel: () => null, isPanelDown: async () => false, resumePanel: async () => true,
      isMidTurn: () => false, hasUnsentText: async () => false, typeIntoTab: async () => 'delivered', log: () => undefined,
    });
    try {
      const base = createServices();
      const registry = createRegistry(createServices({
        agentMessageService: messages,
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: { ...base.sessionManager, getSession: vi.fn(() => ({ ...session, worktreePath: worktree })) } as never,
      }));
      // SAFETY: The panels:submit handler resolves to a RunpanePanelSubmitResult.
      const result = await registry.invokeConnected('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Long brief\nwith lines', asFilePointer: true, expectReport: false }],
        new AbortController().signal, { panelId: 'agent-tab' }) as { messageId?: string; promptFile?: string };

      const relative = path.relative(fs.realpathSync.native(worktree), result.promptFile ?? '');
      expect(result.messageId).toBe('M-1');
      expect(fs.readFileSync(result.promptFile ?? '', 'utf8')).toBe('Long brief\nwith lines\n');
      expect(terminalPanelManager.writeToTerminal).toHaveBeenLastCalledWith(terminalPanel.id,
        `Read and follow ${relative}\n\nReply with runpane reply M-1 "…": it reaches Omni Chat, who never sees your own chat.\r`);
      expect(messages.show(1).message.text).toBe(`Read and follow ${relative}`);
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Codex review 2 of #1736, Must-Fix 1: the chat tab's receipt contract survives the reply line.
  it('replays the same chat send under its operation id, and still refuses other content under it (T-104)', async () => {
    const chatPanel: ToolPanel = { ...terminalPanel, id: 'chat-panel', type: 'chat', title: 'Claude' };
    vi.mocked(panelManager.getPanel).mockReturnValue(chatPanel);
    const manager = getChatTabManager();
    // The chat manager's own receipt rule (manager.send): one operation id, one text.
    const receipts = new Map<string, string>();
    const send = vi.spyOn(manager, 'send').mockImplementation((_panelId, request) => {
      const previous = receipts.get(request.operationId);
      if (previous !== undefined && previous !== request.text) throw new PaneError('CHAT_OPERATION_CONFLICT', 'This send was already used for a different message. Nothing new was sent.', 'Send the new message again.');
      receipts.set(request.operationId, request.text);
      return { operationId: request.operationId, generation: 1, fingerprint: request.text, state: 'accepted' };
    });
    const view = vi.spyOn(manager, 'view').mockReturnValue({ panelId: chatPanel.id, agent: 'claude', status: 'idle', permissions: [], questions: [], queue: [], messageCount: 0 });
    const db = new Database(':memory:');
    const tabs = new Map<string, MessagePanelInfo>([
      ['agent-tab', { panelId: 'agent-tab', paneId: 'pane-a', sessionId: null, name: 'Omni Chat', orchestrator: false, agent: true }],
      [chatPanel.id, { panelId: chatPanel.id, paneId: session.id, sessionId: null, name: 'Billing', orchestrator: false, agent: true }],
    ]);
    const messages = new AgentMessageService(new AgentMessageStore(db), {
      panel: id => tabs.get(id) ?? null, orchestratorPanel: () => null, isPanelDown: async () => false, resumePanel: async () => true,
      isMidTurn: () => false, hasUnsentText: async () => false, typeIntoTab: async () => 'delivered', log: () => undefined,
    });
    try {
      const registry = createRegistry(createServices({ agentMessageService: messages }));
      const fromAgent = (input: PaneCommandValue) => registry.invokeConnected('runpane:panels:submit', [input], new AbortController().signal, { panelId: 'agent-tab' });
      const first = await fromAgent({ panelId: chatPanel.id, input: 'Ship Friday?', operationId: 'op-x', expectReport: false });
      const again = await fromAgent({ panelId: chatPanel.id, input: 'Ship Friday?', operationId: 'op-x', expectReport: false });
      expect(first).toMatchObject({ ok: true, messageId: 'M-1' });
      expect(again).toMatchObject({ ok: true, messageId: 'M-1' });
      expect(send.mock.calls.map(([, request]) => request.text)).toEqual([send.mock.calls[0][1].text, send.mock.calls[0][1].text]);
      await expect(fromAgent({ panelId: chatPanel.id, input: 'Ship Monday?', operationId: 'op-x', expectReport: false })).rejects.toMatchObject({ code: 'CHAT_OPERATION_CONFLICT' });
      expect(messages.show(1).message).toMatchObject({ text: 'Ship Friday?', state: 'delivered' });
    } finally {
      send.mockRestore();
      view.mockRestore();
      db.close();
    }
  });

  // Codex review 2 of #1736, Must-Fix 2: a replayed file-pointer send returns the first send's files and writes none.
  it('replays a file-pointer message with attachments: the same paths, the same typed line, no new files (T-104)', async () => {
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-message-pointer-replay-'));
    const worktree = path.join(root, 'worktree');
    fs.mkdirSync(worktree);
    execFileSync('git', ['init', '-q'], { cwd: worktree });
    const plan = path.join(root, 'plan.md');
    fs.writeFileSync(plan, '# Plan');
    const db = new Database(':memory:');
    const tabs = new Map<string, MessagePanelInfo>([
      ['agent-tab', { panelId: 'agent-tab', paneId: 'pane-a', sessionId: null, name: 'Omni Chat', orchestrator: false, agent: true }],
      [terminalPanel.id, { panelId: terminalPanel.id, paneId: session.id, sessionId: null, name: 'Worker', orchestrator: false, agent: true }],
    ]);
    const messages = new AgentMessageService(new AgentMessageStore(db), {
      panel: id => tabs.get(id) ?? null, orchestratorPanel: () => null, isPanelDown: async () => false, resumePanel: async () => true,
      isMidTurn: () => false, hasUnsentText: async () => false, typeIntoTab: async () => 'delivered', log: () => undefined,
    });
    try {
      const base = createServices();
      const registry = createRegistry(createServices({
        agentMessageService: messages,
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: { ...base.sessionManager, getSession: vi.fn(() => ({ ...session, worktreePath: worktree })) } as never,
      }));
      const request = { panelId: terminalPanel.id, input: 'Build it', asFilePointer: true, attachments: [plan], operationId: 'op-p', expectReport: false };
      const submit = () => registry.invokeConnected('runpane:panels:submit', [request], new AbortController().signal, { panelId: 'agent-tab' });
      // SAFETY: The panels:submit handler resolves to a RunpanePanelSubmitResult.
      const first = await submit() as { messageId?: string; promptFile?: string; attachments?: string[] };
      const firstLine = vi.mocked(terminalPanelManager.writeToTerminal).mock.lastCall?.[1];
      const written = fs.readdirSync(path.dirname(first.promptFile ?? '')).sort();
      // The source attachment is gone by the replay: nothing is copied again, so nothing fails.
      fs.rmSync(plan);
      // SAFETY: The panels:submit handler resolves to a RunpanePanelSubmitResult.
      const again = await submit() as { messageId?: string; promptFile?: string; attachments?: string[] };
      expect(again).toMatchObject({ messageId: first.messageId, promptFile: first.promptFile, attachments: first.attachments });
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.lastCall?.[1]).toBe(firstLine);
      expect(fs.readdirSync(path.dirname(first.promptFile ?? '')).sort()).toEqual(written);
      expect(messages.list().map(message => message.ref)).toEqual(['M-1']);
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Codex review 3 of #1736, Must-Fix 1: overlapping retries of one file-pointer send write one file and return it.
  it('answers two overlapping identical file-pointer submits with the one recorded prompt file (T-104)', async () => {
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-message-pointer-overlap-'));
    const worktree = path.join(root, 'worktree');
    fs.mkdirSync(worktree);
    execFileSync('git', ['init', '-q'], { cwd: worktree });
    const plan = path.join(root, 'plan.md');
    fs.writeFileSync(plan, '# Plan');
    const db = new Database(':memory:');
    const tabs = new Map<string, MessagePanelInfo>([
      ['agent-tab', { panelId: 'agent-tab', paneId: 'pane-a', sessionId: null, name: 'Omni Chat', orchestrator: false, agent: true }],
      [terminalPanel.id, { panelId: terminalPanel.id, paneId: session.id, sessionId: null, name: 'Worker', orchestrator: false, agent: true }],
    ]);
    const messages = new AgentMessageService(new AgentMessageStore(db), {
      panel: id => tabs.get(id) ?? null, orchestratorPanel: () => null, isPanelDown: async () => false, resumePanel: async () => true,
      isMidTurn: () => false, hasUnsentText: async () => false, typeIntoTab: async () => 'delivered', log: () => undefined,
    });
    try {
      const base = createServices();
      const registry = createRegistry(createServices({
        agentMessageService: messages,
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: { ...base.sessionManager, getSession: vi.fn(() => ({ ...session, worktreePath: worktree })) } as never,
      }));
      const request = { panelId: terminalPanel.id, input: 'Build it', asFilePointer: true, attachments: [plan], operationId: 'op-o', expectReport: false };
      const submit = () => registry.invokeConnected('runpane:panels:submit', [request], new AbortController().signal, { panelId: 'agent-tab' });
      // SAFETY: The panels:submit handler resolves to a RunpanePanelSubmitResult.
      const [first, second] = await Promise.all([submit(), submit()]) as Array<{ messageId?: string; promptFile?: string; attachments?: string[] }>;
      expect(second).toMatchObject({ messageId: first.messageId, promptFile: first.promptFile, attachments: first.attachments });
      const prompts = fs.readdirSync(path.dirname(first.promptFile ?? '')).filter(name => name.endsWith('.md'));
      expect(prompts).toEqual([path.basename(first.promptFile ?? '')]);
      const lines = vi.mocked(terminalPanelManager.writeToTerminal).mock.calls.map(([, text]) => text).filter(text => text.startsWith('Read and follow'));
      expect(new Set(lines).size).toBe(1);
      expect(messages.list().map(message => message.ref)).toEqual(['M-1']);
    } finally {
      db.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('types nothing into a Pi selector, and submits once Pi\'s input box is back', async () => {
    const rule = '─'.repeat(40);
    // An extension's confirm in place of the input box, footer kept; Enter would choose Yes.
    const confirm = `${rule}\n\n Allow deploy?\n\n → Yes\n   No\n\n ↑↓ navigate  enter select  escape/ctrl+c cancel\n\n${rule}\n/home/dev/repo (main)\n0.0%/128k (auto)          mock-model`;
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(confirm, 'idle', 'pi'));
    const registry = createRegistry();

    const refused = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'owed answer' }]);
    expect(refused).toMatchObject({ ok: false, inputBytes: 0, blocked: { kind: 'agent-prompt' } });
    // A bare Enter would pick Yes too.
    expect(await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: '' }])).toMatchObject({ ok: false, inputBytes: 0 });
    expect(await registry.invoke('runpane:panels:submit-composer', [{ panelId: terminalPanel.id }])).toMatchObject({ ok: false, inputBytes: 0, blocked: { kind: 'agent-prompt' } });
    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();

    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(piComposer(''), 'idle', 'pi'));
    const sent = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'owed answer' }]);
    expect(sent).toMatchObject({ ok: true });
    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, 'owed answer\r');
  });

  describe('a message Auto-continue sends', () => {
    const rule = '─'.repeat(40);
    const notice = '[From Pane, workers] 1 update: 1 worker ready. Read the details.';
    const claude = (held: string) => `${rule}\n❯ ${held}\n${rule}\n  ? for shortcuts`;
    // Captured from Claude Code 2.1.325: "Yes" is highlighted, so Enter would allow the command.
    const menu = fs.readFileSync(path.join(__dirname, '../services/agentStatus/__fixtures__/screens/j17/claude-permission.txt'), 'utf8');
    /** A tab whose screen follows what was written to it; `screen` draws it from the keys so far. */
    const tab = (screen: (written: readonly string[]) => string, agent: 'claude' | 'codex' = 'claude') => {
      const written: string[] = [];
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => { written.push(data); });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => written.length);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(screen(written), 'idle', agent));
      return written;
    };
    const send = async (wanted: () => boolean = () => true) => {
      vi.useFakeTimers();
      const pending = submitOnlyToAgent(terminalPanel.id, () => createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: notice }]), wanted);
      await vi.advanceTimersByTimeAsync(40_000);
      return pending;
    };

    it.each([
      ['claude', (text: string) => claude(text)],
      // Codex 0.177 frames its input box, with its status rows right below.
      ['codex', (text: string) => `${rule}\n› ${text ? `${text.slice(0, 40)}\n  ${text.slice(40)}` : 'Ask Codex to do anything'}\n${rule}\n  GPT-6.2-Astra low · ~/repo\n  ? for shortcuts`],
      // Older ones wrap held text under the prompt line, unframed.
      ['codex', (text: string) => text ? `› ${text.slice(0, 40)}\n  ${text.slice(40)}\n\n  100% context left` : '› Ask Codex to do anything'],
    ] as const)('is submitted at an empty %s prompt', async (agent, draw) => {
      const written = tab(keys => draw(keys.length === 1 ? notice : ''), agent);
      expect(await send()).toMatchObject({ ok: true });
      expect(written).toEqual([notice, '\r']);
    });

    it('gets no Enter when a permission menu opens after it was typed', async () => {
      const written = tab(keys => keys.length === 0 ? claude('') : menu);
      expect(await send()).toMatchObject({ ok: false });
      expect(written).toEqual([notice]);
    });

    it('gets no second Enter when the menu opens after the first', async () => {
      let polls = 0;
      const written = tab(keys => {
        if (keys.length === 0) return claude('');
        if (keys.length === 1) return claude(notice);
        // The first Enter was dropped; the menu opens as Pane gives up waiting for it.
        polls += 1;
        return polls > 30 ? menu : claude(notice);
      });
      await send();
      expect(written.filter(data => data === '\r')).toHaveLength(1);
    });

    it('is sent from the composer when an earlier try left it there', async () => {
      const written = tab(keys => claude(keys.length === 0 ? notice : ''));
      expect(await send()).toMatchObject({ ok: true });
      expect(written).toEqual(['\r']);
    });

    it('is sent from the composer as an owed answer too, never typed twice', async () => {
      const written = tab(keys => claude(keys.length === 0 ? notice : ''));
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('idle');
      const foreground = vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(true);
      vi.useFakeTimers();
      const pending = typeIntoLocalTab(createRegistry(), terminalPanel.id, notice);
      await vi.advanceTimersByTimeAsync(40_000);
      foreground.mockRestore();

      expect(await pending).toBe('delivered');
      expect(written).toEqual(['\r']);
    });

    it.each(['', 'my draft'])('sends an owed answer only at an empty prompt with unknown foreground (draft: "%s")', async draft => {
      const written = tab(keys => claude(keys.length === 0 ? draft : keys.length === 1 ? notice : ''));
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('idle');
      vi.mocked(terminalPanelManager.seemsAtAgentPrompt).mockResolvedValue(true);
      vi.mocked(terminalPanelManager.readAgentInputBox).mockReturnValue('ready');
      const foreground = vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(undefined);
      vi.useFakeTimers();
      const pending = typeIntoLocalTab(createRegistry(), terminalPanel.id, notice);
      await vi.advanceTimersByTimeAsync(40_000);
      foreground.mockRestore();
      expect(await pending).toBe(draft ? 'busy' : 'delivered');
      expect(written).toEqual(draft ? [] : [notice, '\r']);
    });

    it.each([1, 2])('withholds Enter if the agent blocks after write %i while the staged text stays visible', async after => {
      const written = tab(keys => claude(keys.length ? notice : ''));
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('idle');
      vi.mocked(terminalPanelManager.seemsAtAgentPrompt).mockResolvedValue(true);
      vi.mocked(terminalPanelManager.readAgentInputBox).mockImplementation(() => written.length >= after ? 'waiting' : 'ready');
      const foreground = vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(undefined);
      vi.useFakeTimers();
      const pending = typeIntoLocalTab(createRegistry(), terminalPanel.id, notice);
      await vi.advanceTimersByTimeAsync(40_000);
      foreground.mockRestore();
      expect(await pending).toBe('busy');
      expect(written).toEqual(after === 1 ? [notice] : [notice, '\r']);
    });

    it('is not sent with text the person added, or once it is no longer wanted', async () => {
      expect(tab(() => claude(`${notice} and my draft`))).toEqual([]);
      expect(await send()).toMatchObject({ ok: false });
      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();

      const written = tab(keys => claude(keys.length === 0 ? '' : notice));
      expect(await send(() => written.length === 0)).toMatchObject({ ok: false });
      expect(written).toEqual([notice]);
    });
  });

  it('stages text before submitting an idle Codex composer', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot('› Ask Codex to do anything\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› Continue the existing task\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('Working\n', 'active'));
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: 'Continue the existing task\n',
    }]);

    await vi.advanceTimersByTimeAsync(600);
    const result = await pendingResult;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(
      1,
      terminalPanel.id,
      'Continue the existing task',
    );
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(
      2,
      terminalPanel.id,
      '\r',
    );
    expect(result).toMatchObject({
      ok: true,
      panelId: terminalPanel.id,
      sequenceName: 'enter-cr',
      verifiedSubmitted: true,
    });
  });

  it('stages and queues text while Codex is working', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot('• Working (tab to queue message)\n› Ask Codex to do anything\n', 'active'))
      .mockReturnValueOnce(terminalSnapshot('• Working (tab to queue message)\n› ping-busy\n', 'active'))
      .mockReturnValue(terminalSnapshot('• Working\n› Ask Codex to do anything\n', 'active'));
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'ping-busy' }]);
    await vi.advanceTimersByTimeAsync(600);
    const result = await pendingResult;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, terminalPanel.id, 'ping-busy');
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, terminalPanel.id, '\t');
    expect(result).toMatchObject({ ok: true, enter: 'tab', sequenceName: 'tab', verifiedSubmitted: true });
  });

  it('interrupts busy Codex and waits for idle before delivering the replacement turn', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot('• Working (esc to interrupt)\n› Ask Codex to do anything\n', 'active'))
      .mockReturnValueOnce(terminalSnapshot('• Working (esc to interrupt)\n› Ask Codex to do anything\n', 'active'))
      .mockReturnValueOnce(terminalSnapshot('› Ask Codex to do anything\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› replacement\n', 'idle'))
      .mockReturnValue(terminalSnapshot('Working\n', 'active'));
    const registry = createRegistry();
    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id, input: 'replacement', interrupt: true,
    }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([[terminalPanel.id, '\x1b']]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pendingResult).toMatchObject({ ok: true, delivery: { state: 'taken' } });
    expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
      [terminalPanel.id, '\x1b'], [terminalPanel.id, 'replacement'], [terminalPanel.id, '\r'],
    ]);
  });

  it('waits beyond the activity monitor settling period after Escape', async () => {
    vi.useFakeTimers();
    const started = Date.now();
    let staged = false;
    let submitted = false;
    vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_id, input) => {
      if (input === 'replacement') staged = true;
      if (input === '\r') submitted = true;
    });
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() =>
      terminalSnapshot(submitted ? 'Working' : staged ? '› replacement' : '› Ask Codex to do anything',
        Date.now() - started < 12_000 || submitted ? 'active' : 'idle'),
    );
    const pending = createRegistry().invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id, input: 'replacement', interrupt: true,
    }]);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(await pending).toMatchObject({ ok: true, delivery: { state: 'taken' } });
  });

  it('does not send replacement text when interruption never reaches idle', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot('• Working\n› Ask Codex to do anything', 'active'),
    );
    const pending = createRegistry().invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id, input: 'replacement', interrupt: true,
    }]);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await pending).toMatchObject({ ok: false, inputBytes: 0, blocked: { kind: 'agent-prompt' } });
    expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([[terminalPanel.id, '\x1b']]);
  });

  it.each([false, true])('rejects an empty interrupt submission without cancelling work (file pointer: %s)', async (asFilePointer) => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('› Ask Codex to do anything', 'idle'));
    expect(await createRegistry().invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id, input: '\n', interrupt: true, asFilePointer,
    }])).toMatchObject({ ok: false, inputBytes: 0 });
    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
  });

  it('preserves occupied composers on interrupt', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('› my unsent draft', 'idle'));
    expect(await createRegistry().invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id, input: 'replacement', interrupt: true,
    }])).toMatchObject({ ok: false, inputBytes: 0 });
    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
  });

  it('interrupts Claude with Escape before staging the replacement', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getOutputGeneration).mockReturnValueOnce(0).mockReturnValue(1);
    const rule = '─'.repeat(40);
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot(`${rule}\n❯ \n${rule}`, 'active', 'claude'))
      .mockReturnValueOnce(terminalSnapshot(`${rule}\n❯ \n${rule}`, 'idle', 'claude'))
      .mockReturnValueOnce(terminalSnapshot(`${rule}\n❯ replacement\n${rule}`, 'idle', 'claude'))
      .mockReturnValueOnce(terminalSnapshot(`${rule}\n❯ replacement\n${rule}`, 'idle', 'claude'))
      .mockReturnValue(terminalSnapshot(`${rule}\n❯ \n${rule}`, 'active', 'claude'));
    const pending = createRegistry().invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id, input: 'replacement', interrupt: true,
    }]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pending).toMatchObject({ ok: true, delivery: { state: 'taken' } });
    expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
      [terminalPanel.id, '\x1b'], [terminalPanel.id, 'replacement'], [terminalPanel.id, '\r'],
    ]);
  });

  it('interrupts Cursor with Ctrl+C and verifies its replacement starts working', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot('→ Add a follow-up    ctrl+c to stop', 'active', 'cursor'))
      .mockReturnValueOnce(terminalSnapshot('→ Add a follow-up', 'idle', 'cursor'))
      .mockReturnValue(terminalSnapshot('⠘ Working\n→ Add a follow-up    ctrl+c to stop', 'active', 'cursor'));
    vi.mocked(terminalPanelManager.getOutputGeneration).mockReturnValueOnce(0).mockReturnValue(1);
    const pending = createRegistry().invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id, input: 'replacement', interrupt: true,
    }]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await pending).toMatchObject({ ok: true, delivery: { state: 'taken', evidence: 'screen' } });
    expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
      [terminalPanel.id, '\x03'], [terminalPanel.id, 'replacement\r'],
    ]);
  });

  it('stages text before submitting a Claude composer', async () => {
    vi.useFakeTimers();
    const rule = '─'.repeat(40);
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot(`${rule}\n❯ \n${rule}\n`, 'active', 'claude'))
      .mockReturnValueOnce(terminalSnapshot(`${rule}\n❯ Read and follow brief.md\n${rule}\n`, 'idle', 'claude'))
      .mockReturnValueOnce(terminalSnapshot(`${rule}\n❯ Read and follow brief.md\n${rule}\n`, 'idle', 'claude'))
      .mockReturnValue(terminalSnapshot(`❯ Read and follow brief.md\n✻ Working\n${rule}\n❯ \n${rule}\n`, 'active', 'claude'));
    vi.mocked(terminalPanelManager.getOutputGeneration).mockReturnValueOnce(0).mockReturnValue(1);
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: 'Read and follow brief.md\n',
    }]);

    await vi.advanceTimersByTimeAsync(1_000);
    const result = await pendingResult;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, terminalPanel.id, 'Read and follow brief.md');
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, terminalPanel.id, '\r');
    expect(result).toMatchObject({
      ok: true,
      sequenceName: 'enter-cr',
      verifiedSubmitted: true,
    });
  });

  it('does not take a Claude redraw frame as proof that the prompt was submitted', async () => {
    vi.useFakeTimers();
    const rule = '─'.repeat(40);
    let staged = false;
    let enters = 0;
    let redrawShown = false;
    vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
      if (data === '\r') enters += 1;
      else staged = true;
    });
    vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (staged ? enters + 1 : 0));
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => {
      if (!staged) return terminalSnapshot(`${rule}\n❯\n${rule}\n`, 'active', 'claude');
      if (enters === 1 && !redrawShown) {
        redrawShown = true;
        return terminalSnapshot('Claude Code v2.1.281\n', 'active', 'claude');
      }
      return terminalSnapshot(`${rule}\n❯ Read and follow brief.md\n${rule}\n`, 'idle', 'claude');
    });
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: 'Read and follow brief.md',
    }]);

    await vi.advanceTimersByTimeAsync(10_000);
    const result = await pendingResult;

    expect(redrawShown).toBe(true);
    // The text stayed in the composer, so auto sent exactly one more Enter.
    expect(enters).toBe(2);
    expect(result).toMatchObject({
      ok: false,
      verifiedSubmitted: false,
      blocked: { kind: 'agent-prompt' },
    });
  });

  it('fails when Claude holds the text in its composer after Enter even if the echo never showed before it', async () => {
    vi.useFakeTimers();
    const rule = '─'.repeat(40);
    let enters = 0;
    vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
      if (data === '\r') enters += 1;
    });
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => (
      enters === 0
        ? terminalSnapshot(`${rule}\n❯\n${rule}\n`, 'active', 'claude')
        : terminalSnapshot(`${rule}\n❯ Read and follow brief.md\n${rule}\n`, 'idle', 'claude')
    ));
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: 'Read and follow brief.md',
    }]);

    // Drain the echo wait and both bounded submit checks, including the retry.
    await vi.runAllTimersAsync();
    const result = await pendingResult;

    expect(enters).toBe(2);
    expect(result).toMatchObject({
      ok: false,
      verifiedSubmitted: false,
      blocked: { kind: 'agent-prompt' },
    });
  });

  it('waits for a starting Claude to draw its composer and echo the text before pressing Enter', async () => {
    vi.useFakeTimers();
    const rule = '─'.repeat(40);
    let staged = false;
    let enters = 0;
    let startupPolls = 0;
    let echoPolls = 0;
    let echoPollsBeforeEnter = -1;
    vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
      if (data === '\r') {
        enters += 1;
        echoPollsBeforeEnter = echoPolls;
      } else {
        staged = true;
      }
    });
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => {
      if (startupPolls < 5) {
        startupPolls += 1;
        return terminalSnapshot('Claude Code v2.1.281\n', 'active', 'claude');
      }
      if (!staged) return terminalSnapshot(`${rule}\n❯\n${rule}\n`, 'active', 'claude');
      if (echoPolls < 3) {
        echoPolls += 1;
        return terminalSnapshot(`${rule}\n❯\n${rule}\n`, 'active', 'claude');
      }
      if (enters === 0) return terminalSnapshot(`${rule}\n❯ Read and follow brief.md\n${rule}\n`, 'idle', 'claude');
      return terminalSnapshot(`❯ Read and follow brief.md\n✻ Working\n${rule}\n❯\n${rule}\n`, 'active', 'claude');
    });
    // Claude can be silent for seconds before its first frame.
    vi.mocked(terminalPanelManager.getLastOutputAt).mockReturnValue(new Date(Date.now() - 60_000).toISOString());
    vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => echoPolls);
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: 'Read and follow brief.md',
    }]);

    await vi.advanceTimersByTimeAsync(5_000);
    const result = await pendingResult;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, terminalPanel.id, 'Read and follow brief.md');
    expect(startupPolls).toBe(5);
    expect(echoPollsBeforeEnter).toBe(3);
    expect(result).toMatchObject({ ok: true, verifiedSubmitted: true });
  });

  it('presses the key alone when a quiet Claude screen shows a question and no composer', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      ...terminalSnapshot('Which suite?\n ❯ 1. Unit\n   2. All\n', 'idle', 'claude'),
      isAlternateScreen: true,
      alternateScreenBuffer: 'Which suite?\n ❯ 1. Unit\n   2. All\n',
    });
    vi.mocked(terminalPanelManager.getLastOutputAt).mockReturnValue(new Date(Date.now() - 60_000).toISOString());
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: '1',
    }]);

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(1);
    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, '1');
    expect(result).toMatchObject({ ok: false, inputBytes: 1, blocked: { kind: 'agent-prompt' } });
  });

  it('waits for the staged text itself, not an older draft, before pressing Enter on Claude', async () => {
    vi.useFakeTimers();
    const rule = '─'.repeat(40);
    let staged = false;
    let generation = 0;
    let generationAtEnter = -1;
    vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
      if (data === '\r') generationAtEnter = generation;
      else staged = true;
    });
    vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => generation);
    let pollsAfterStage = 0;
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => {
      if (!staged) return terminalSnapshot(`${rule}\n❯ old draft\n${rule}\n`, 'idle', 'claude');
      pollsAfterStage += 1;
      if (pollsAfterStage === 4) generation = 1;
      if (generationAtEnter >= 0) return terminalSnapshot(`✻ Working\n${rule}\n❯\n${rule}\n`, 'active', 'claude');
      return terminalSnapshot(`${rule}\n❯ old draft${generation ? ' Continue' : ''}\n${rule}\n`, 'idle', 'claude');
    });
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: ' Continue',
    }]);

    await vi.advanceTimersByTimeAsync(2_000);
    await pendingResult;

    expect(generationAtEnter).toBe(1);
  });

  it('does not report success when submitted text remains in an idle Codex composer', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot('› Ask Codex to do anything\n', 'idle'))
      .mockReturnValue(terminalSnapshot('› Continue the existing task\n', 'idle'));
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: 'Continue the existing task',
    }]);

    await vi.advanceTimersByTimeAsync(8_000);
    const result = await pendingResult;

    expect(result).toMatchObject({
      ok: false,
      sequenceName: 'enter-cr',
      verifiedSubmitted: false,
      blocked: {
        kind: 'agent-prompt',
        suggestedCommand: `runpane panels input --panel ${terminalPanel.id} --keys enter --yes --json`,
      },
    });
  });

  it('submits an idle Codex composer with Enter and verifies composer cleared', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce({
        initialized: true,
        scrollbackBuffer: '[Pasted Content 1024 chars]\nCtrl+Enter to submit\n',
        alternateScreenBuffer: '',
        isAlternateScreen: false,
        activityStatus: 'idle',
        lastActivityTime: '2026-01-01T00:02:00.000Z',
        isCliPanel: true,
        isCliReady: true,
        agentType: 'codex',
      })
      .mockReturnValueOnce({
        initialized: true,
        scrollbackBuffer: 'working on task\n',
        alternateScreenBuffer: '',
        isAlternateScreen: false,
        activityStatus: 'active',
        lastActivityTime: '2026-01-01T00:02:01.000Z',
        isCliPanel: true,
        isCliReady: false,
        agentType: 'codex',
      });
    const services = createServices();
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panels:submit-composer', [{
      panelId: terminalPanel.id,
      strategy: 'auto',
    }]);

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, '\r');
    expect(result).toMatchObject({
      ok: true,
      panelId: terminalPanel.id,
      paneId: session.id,
      inputBytes: 1,
      strategy: 'enter',
      sequenceName: 'enter-cr',
      verifiedSubmitted: true,
      nextCommand: `runpane panels wait --panel ${terminalPanel.id} --for ready --timeout-ms 30000 --json`,
    });
  });

  it('with force, closes a tab the person opened through the app close-tab command and names what it closed (D-209)', async () => {
    const registry = createRegistry();
    const closeTab = vi.fn(async () => ({ success: true }));
    registry.register('panels:delete', closeTab);

    expect(await registry.invoke('runpane:panels:close', [{ panelId: terminalPanel.id }]))
      .toMatchObject({ ok: false, closed: false, refused: { code: 'opened-by-user' } });
    expect(closeTab).not.toHaveBeenCalled();

    const result = await registry.invoke('runpane:panels:close', [{ panelId: terminalPanel.id, force: true }]);

    expect(closeTab).toHaveBeenCalledWith(terminalPanel.id);
    expect(result).toMatchObject({ ok: true, closed: true, forced: true, paneId: session.id, panelId: terminalPanel.id, type: 'terminal', title: 'Codex' });
  });

  it('reports the app refusing to close a panel', async () => {
    const registry = createRegistry();
    registry.register('panels:delete', async () => ({ success: false, error: 'This panel cannot be closed.' }));

    await expect(registry.invoke('runpane:panels:close', [{ panelId: terminalPanel.id, force: true }]))
      .rejects.toMatchObject({ code: 'ERR_RUNPANE_PANEL_CLOSE_FAILED', message: expect.stringContaining('This panel cannot be closed.') });
  });

  it('queues a working Codex composer with Tab and verifies it left the composer', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot('• Working (tab to queue message)\n› follow-up\n', 'active'))
      .mockReturnValue(terminalSnapshot('• Working\n› Ask Codex to do anything\n', 'active'));
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:submit-composer', [{ panelId: terminalPanel.id, strategy: 'auto' }]);

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, '\t');
    expect(result).toMatchObject({ ok: true, strategy: 'tab', sequenceName: 'tab', verifiedSubmitted: true });
  });

  it('verifies submit-composer cleared an Antigravity composer even when the prompt echoes into scrollback above', async () => {
    const rule = '─'.repeat(40);
    vi.mocked(terminalPanelManager.getOutputGeneration).mockReturnValueOnce(0).mockReturnValue(1);
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot(`${rule}\n> Fix the login test\n${rule}\n? for shortcuts\n`, 'idle', 'agy'))
      .mockReturnValue(terminalSnapshot(`> Fix the login test\n  ● Generating · 1s\n${rule}\n>\n${rule}\n? for shortcuts\n`, 'active', 'agy'));
    const result = await createRegistry().invoke('runpane:panels:submit-composer', [{ panelId: terminalPanel.id, strategy: 'auto' }]);

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, '\r');
    expect(result).toMatchObject({ ok: true, verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'screen' } });
  });

  it('blocks submit-composer when the Codex pasted-content composer remains visible', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      initialized: true,
      scrollbackBuffer: '[Pasted Content 1024 chars]\nCtrl+Enter to submit\n',
      alternateScreenBuffer: '',
      isAlternateScreen: false,
      activityStatus: 'idle',
      lastActivityTime: '2026-01-01T00:02:00.000Z',
      isCliPanel: true,
      isCliReady: true,
      agentType: 'codex',
    });
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit-composer', [{
      panelId: terminalPanel.id,
      strategy: 'auto',
    }]);
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await pendingResult;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, terminalPanel.id, '\r');
    // The pasted content is still in the composer: one plain Enter, then report.
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, terminalPanel.id, '\r');
    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      ok: false,
      panelId: terminalPanel.id,
      inputBytes: 2,
      strategy: 'enter',
      sequenceName: 'enter-cr',
      verifiedSubmitted: false,
      blocked: {
        kind: 'agent-prompt',
        suggestedCommand: `runpane panels input --panel ${terminalPanel.id} --keys enter --yes --json`,
      },
    });
  });

  it('refuses to type into a Codex panel with no composer on screen', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot('• Working (12s • esc to interrupt)\n', 'active'),
    );
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'codex', isShell: false });
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: 'Continue\n',
    }]);

    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      inputBytes: 0,
      verifiedSubmitted: false,
      blocked: {
        kind: 'composer-unknown',
        suggestedCommand: `runpane panels screen --panel ${terminalPanel.id} --limit 80 --json`,
      },
    });
  });

  describe('words sent while an agent asks a question', () => {
    const rule = '─'.repeat(40);
    const codexApproval = ['• Running tests', 'Approve the test plan?', '› 1. Unit', '  2. All', '  3. Other', '  Press enter to confirm or esc to cancel'].join('\n');
    const codexPermission = [
      '• Running rm -rf build', '',
      '  Would you like to run the following command?', '', '  $ rm -rf build', '',
      '› 1. Yes, proceed (y)', "  2. Yes, and don't ask again for commands that start with `rm -rf` (p)", '  3. No, and tell Codex what to do differently (esc)', '',
      '  Press enter to confirm or esc to cancel',
    ].join('\n');
    const claudeApproval = [rule, ' Bash command', '', '   rm -rf build', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend'].join('\n');

    // Captured live from Codex 0.160.1 on 2026-10-14, shortened.
    const codexDaemonMenu = ['  Background server has incompatible feature settings', '  Restart may interrupt active or queued work.', '', '  1. Run without daemon this time', '  2. Restart with these settings', '› 3. Cancel'].join('\n');

    it.each([
      ['codex', 'approval', codexApproval], ['codex', 'start-up menu', codexDaemonMenu], ['claude', 'approval', claudeApproval],
    ] as const)('types nothing into %s\'s %s, presses no Enter there, and says why', async (agent, _question, screen) => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(screen, 'active', agent));
      const result = await createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'stop' }]);
      const enter = await createRegistry().invoke('runpane:panels:submit-composer', [{ panelId: terminalPanel.id }]);

      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: false, inputBytes: 0, blocked: { kind: 'agent-prompt', message: expect.stringContaining('typed nothing') } });
      expect(enter).toMatchObject({ ok: false, inputBytes: 0, blocked: { kind: 'agent-prompt', message: expect.stringContaining('pressed nothing') } });
    });

    /** Submits `input`, and returns the result with everything Pane wrote to the tab. */
    async function submitText(input: string, screen: (written: readonly string[]) => ReturnType<typeof terminalSnapshot>) {
      vi.useFakeTimers();
      const written: string[] = [];
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => { written.push(data); });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => written.length);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => screen(written));
      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input }]);
      await vi.runAllTimersAsync();
      return { result: await pending, written };
    }

    it('sends a message past Codex\'s security banner, but none whose first digit would choose there', async () => {
      const banner = (held: string) => ['  Set up security for Daybreak mode', '', '› 1. Set up security', '', '  Press a number to choose · esc to dismiss · type to continue', '', `› ${held}`, '', '  GPT-6-Astra medium · ~/repo'].join('\n');
      const draw = (written: readonly string[]) => terminalSnapshot(banner(written.length === 1 ? 'fix the tests' : 'Ask Codex to do anything'), 'idle', 'codex');

      const digit = await submitText('2 tests fail, fix them', draw);
      expect(digit.written).toEqual([]);
      expect(digit.result).toMatchObject({ ok: false, inputBytes: 0, blocked: { kind: 'agent-prompt' } });
      expect((await submitText('fix the tests', draw)).written).toEqual(['fix the tests', '\r']);
    });

    it('waits while Pane answers Claude\'s folder trust itself, then sends the message', async () => {
      const trust = 'Accessing workspace:\n/pane/sessions/s1\n❯ No, exit\n  Yes, I trust this folder\nEnter to confirm · Esc to cancel';
      const answers = vi.spyOn(terminalPanelManager, 'answersTrustPrompt').mockImplementation((_panelId, text) => text === trust);
      let reads = 0;
      const { written } = await submitText('Start the work', keys => {
        reads += 1;
        return terminalSnapshot(reads < 4 ? trust : `${rule}\n❯ ${keys.length === 1 ? 'Start the work' : ''}\n${rule}`, 'idle', 'claude');
      });
      answers.mockRestore();

      expect(written).toEqual(['Start the work', '\r']);
    });

    it('presses Enter after a message that quotes a question itself', async () => {
      const quote = 'Codex says "press enter to confirm or esc to cancel". What now?';
      const { written } = await submitText(quote, keys => terminalSnapshot(`› ${keys.length === 1 ? quote : 'Ask Codex to do anything'}\n\n  gpt-5.6 high`, 'idle', 'codex'));

      expect(written).toEqual([quote, '\r']);
    });

    it('types no file pointer into a question that opened while Pane wrote the file', async () => {
      const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-question-pointer-'));
      try {
        execFileSync('git', ['init', '-q'], { cwd: worktree });
        const base = createServices();
        const registry = createRegistry(createServices({
          // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
          sessionManager: { ...base.sessionManager, getSession: vi.fn(() => ({ ...session, worktreePath: worktree })) } as never,
        }));
        vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() =>
          terminalSnapshot(fs.existsSync(path.join(worktree, '.pane', 'prompts')) ? codexPermission : '› Ask Codex to do anything\n', 'idle', 'codex'));
        const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Long brief\nwith lines', asFilePointer: true }]);

        expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
        expect(result).toMatchObject({ ok: false, inputBytes: 0, blocked: { kind: 'agent-prompt' } });
      } finally {
        fs.rmSync(worktree, { recursive: true, force: true });
      }
    });

    it('types nothing into a question only the agent\'s window title or own report tells of', async () => {
      const showsQuestion = vi.spyOn(terminalPanelManager, 'showsQuestion').mockReturnValue(true);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('› 1. Yes, proceed (y)\n  2. Yes, and don\'t ask ag', 'active', 'codex'));
      const result = await createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'stop' }]);
      showsQuestion.mockRestore();

      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: false, blocked: { kind: 'agent-prompt' } });
    });

    /** Submits one character from the tab of another agent, to a Codex whose screen `draw` gives. */
    async function sendFromAgent(draw: (written: readonly string[]) => string, request: { input: string; fromPane?: boolean }) {
      vi.useFakeTimers();
      const written: string[] = [];
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => { written.push(data); });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => written.length);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(draw(written), 'active', 'codex'));
      const db = new Database(':memory:');
      const messages = new AgentMessageService(new AgentMessageStore(db), {
        panel: panelId => ({ panelId, paneId: session.id, sessionId: null, name: panelId, orchestrator: false, agent: true }),
        orchestratorPanel: () => null, isPanelDown: async () => false, resumePanel: async () => true,
        isMidTurn: () => false, hasUnsentText: async () => false, typeIntoTab: async () => 'delivered', log: () => undefined,
      });
      const pending = createRegistry(createServices({ agentMessageService: messages }))
        .invokeConnected('runpane:panels:submit', [{ panelId: terminalPanel.id, ...request }], new AbortController().signal, { panelId: 'agent-tab' });
      await vi.runAllTimersAsync();
      const result = await pending;
      db.close();
      return { result, typed: written };
    }

    it.each([
      ['codex', codexPermission], ['codex', codexPermission.replace('\u203a', '\u00bb')], ['claude', claudeApproval],
      ['codex', 'Allow the files MCP server to run tool "save"?\n› 1. Allow   Run the tool and continue\n  2. Cancel  Cancel this tool call\nenter to submit | esc to cancel'],
    ] as const)('reserves a %s permission decision for the person even with user source or interrupt', async (agent, text) => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(text, 'active', agent));
      const registry = createRegistry();
      const request = { panelId: terminalPanel.id, input: 'y', source: 'user' };
      await expect(registry.invoke('runpane:panels:input', [request])).rejects.toMatchObject({ code: 'ERR_PANEL_PERMISSION_REQUIRED', next: expect.stringContaining('Approvals') });
      for (const interrupt of [true, false]) {
        await expect(registry.invoke('runpane:panels:submit', [{ ...request, interrupt }])).resolves.toMatchObject({
          ok: false, inputBytes: 0, blocked: { message: expect.stringContaining('human approval') },
        });
      }
      await expect(registry.invoke('runpane:panels:submit-composer', [{ panelId: terminalPanel.id }])).resolves.toMatchObject({
        ok: false, blocked: { message: expect.stringContaining('human approval') },
      });
      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    });

    /** Sends one key to Codex's question, which then shows `after`, from the tab of another agent. */
    const pressKey = (after: string, request: { fromPane?: boolean } = {}) =>
      sendFromAgent(written => (written.length > 0 ? after : codexApproval), { input: '3', ...request });

    it('says which agent sent one character to an agent that asks nothing on screen', async () => {
      const { result, typed } = await sendFromAgent(written => `› ${written.length === 1 ? 'y' : 'Ask Codex to do anything'}\n\n  gpt-5.6 high`, { input: 'y' });

      expect(typed[0]).toMatch(/^y\n\nReply with runpane reply M-1 "…": it reaches agent-tab/u);
      expect(result).toMatchObject({ ok: true, messageId: 'M-1' });
    });

    it('types nothing for another agent\'s key when the question closes before it', async () => {
      let reads = 0;
      const { result, typed } = await sendFromAgent(() => {
        reads += 1;
        return reads === 1 ? codexApproval : '› Ask Codex to do anything\n\n  gpt-5.6 high';
      }, { input: 'y' });

      expect(typed).toEqual([]);
      expect(result).toMatchObject({ ok: false, inputBytes: 0, blocked: { kind: 'agent-prompt', message: expect.stringContaining('typed nothing') } });
      expect(result).not.toHaveProperty('messageId');
    });

    it('presses one key as the answer, also from another agent\'s tab, and no Enter that the next question could take', async () => {
      const { result, typed } = await pressKey(codexApproval.replaceAll('tests', 'git push'));

      expect(typed).toEqual(['3']);
      expect(result).toMatchObject({ ok: true, inputBytes: 1 });
    });

    it.each([
      ['the menu redraws a description and waits for Enter', codexApproval.replace('› 1.', '  1.').replace('  3.', '› 3.').replace('  Press enter', '  Codex stops here\n\n  Press enter'), true],
      ['the menu ignores the key while a timer ticks', codexApproval.replace('• Running tests', '• Working (12s) rm'), true],
      ['the question closes', '• Working (1s)\n\n› Ask Codex to do anything\n\n  gpt-5.6 high', false],
    ])('says after a key whether a question is still open: %s', async (_name, after, open) => {
      const { result, typed } = await pressKey(after);

      expect(typed).toEqual(['3']);
      expect(result).toMatchObject({ ok: true, delivery: open ? { state: 'unknown', message: expect.stringContaining('A question is still open') } : undefined });
    });

    it('confirms with Enter where the key moved the marker', async () => {
      const { typed } = await pressKey(codexApproval.replace('› 1.', '  1.').replace('  3.', '› 3.'));

      expect(typed).toEqual(['3', '\r']);
    });

    it('presses no Enter where the key moved nothing', async () => {
      const { result, typed } = await pressKey(codexApproval);

      expect(typed).toEqual(['3']);
      expect(result).toMatchObject({ ok: false, inputBytes: 1, blocked: { kind: 'agent-prompt', message: expect.stringContaining('did not press Enter') } });
    });

    it('never answers the agent\'s question with a one-letter answer to an approval card', async () => {
      const { result, typed } = await pressKey(codexPermission, { fromPane: true });

      expect(typed).toEqual([]);
      expect(result).toMatchObject({ ok: false, blocked: { kind: 'agent-prompt' } });
    });

    it('still types into a program that is no agent, whose question the words may answer', async () => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({ ...terminalSnapshot('Overwrite settings? [yes/no] ', 'idle'), agentType: undefined, isCliPanel: false });
      vi.mocked(panelManager.getPanel).mockReturnValue({ ...terminalPanel, state: { ...terminalPanel.state, customState: {} } });
      await createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'yes' }]);

      expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, 'yes\r');
    });

    it('presses no Enter when the question opens while the words are being typed', async () => {
      vi.useFakeTimers();
      let typed = false;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation(() => { typed = true; });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (typed ? 1 : 0));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(typed ? codexPermission : '› Ask Codex to do anything\n', 'idle', 'codex'));
      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'also run the tests' }]);
      await vi.runAllTimersAsync();

      expect(await pending).toMatchObject({ ok: false, verifiedSubmitted: false, blocked: { kind: 'agent-prompt', message: expect.stringContaining('did not press Enter') } });
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([[terminalPanel.id, 'also run the tests']]);
    });

    it.each(['submit', 'submit-composer'] as const)('suggests no key when the question opens after the Enter of panels %s', async (command) => {
      const draft = '› also run the tests\n\n  gpt-5.6 high';
      vi.useFakeTimers();
      const written: string[] = [];
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => { written.push(data); });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => written.length);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        written.includes('\r') ? codexPermission : command === 'submit' && written.length === 0 ? '› Ask Codex to do anything\n\n  gpt-5.6 high' : draft, 'idle', 'codex'));
      const request = command === 'submit' ? { panelId: terminalPanel.id, input: 'also run the tests' } : { panelId: terminalPanel.id };
      const pending = createRegistry().invoke(`runpane:panels:${command}`, [request]);
      await vi.runAllTimersAsync();
      const result = await pending;

      const look = expect.stringContaining('runpane panels screen');
      expect(written).toEqual(command === 'submit' ? ['also run the tests', '\r'] : ['\r']);
      expect(result).toMatchObject({
        ok: false, verifiedSubmitted: false, nextCommand: look,
        blocked: { kind: 'agent-prompt', message: expect.stringContaining('after Pane pressed Enter'), suggestedCommand: look },
      });
    });
  });

  it('refuses to type into a Claude panel whose composer never appears', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot('Claude Code v2.1.283\nLoading…\n', 'active', 'claude'),
    );
    vi.mocked(terminalPanelManager.getLastOutputAt).mockImplementation(() => new Date().toISOString());
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: terminalPanel.id,
      input: 'Read and follow brief.md',
    }]);
    await vi.advanceTimersByTimeAsync(20_000);
    const result = await pendingResult;

    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false, blocked: { kind: 'composer-unknown' } });
  });

  it('keeps the plain write for a panel with no agent evidence', async () => {
    const shellPanel: ToolPanel = { ...terminalPanel, state: { ...terminalPanel.state, customState: { initialCommand: 'python3' } } };
    vi.mocked(panelManager.getPanel).mockReturnValue(shellPanel);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      ...terminalSnapshot('>>> ', 'idle'),
      isCliPanel: undefined,
      isCliReady: undefined,
      agentType: undefined,
    });
    vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'python3', isShell: false });
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:submit', [{
      panelId: shellPanel.id,
      input: 'print(1)',
    }]);

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(shellPanel.id, 'print(1)\r');
    expect(result).toMatchObject({ ok: true, verifiedSubmitted: false });
  });

  it.each([
    ['a detected wrapper agent', { agentType: 'claude', agentDetection: 'process', launchMode: 'wrapped', initialCommand: 'agent-farm run free-range', isCliPanel: true }, 'claude'],
    ['a wrapper whose screen shows Claude before detection confirms it', { initialCommand: 'agent-farm run free-range' }, undefined],
  ] as const)('stages text and presses Enter separately for %s', async (_label, customState, snapshotAgent) => {
    vi.useFakeTimers();
    const rule = '─'.repeat(40);
    const wrapperPanel: ToolPanel = { ...terminalPanel, title: 'Farm', state: { ...terminalPanel.state, customState: { ...customState } } };
    vi.mocked(panelManager.getPanel).mockReturnValue(wrapperPanel);
    let staged = false;
    let enters = 0;
    vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
      if (data === '\r') enters += 1;
      else staged = true;
    });
    vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (staged ? enters + 1 : 0));
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => {
      const text = !staged
        ? `${rule}\n❯ \n${rule}\n`
        : enters === 0
          ? `${rule}\n❯ Read and follow brief.md\n${rule}\n`
          : `❯ Read and follow brief.md\n✻ Working\n${rule}\n❯ \n${rule}\n`;
      return {
        ...terminalSnapshot(text, enters === 0 ? 'idle' : 'active', 'claude'),
        agentType: snapshotAgent,
        isCliPanel: snapshotAgent ? true : undefined,
      };
    });
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit', [{
      panelId: wrapperPanel.id,
      input: 'Read and follow brief.md\n',
    }]);
    await vi.advanceTimersByTimeAsync(2_000);
    const result = await pendingResult;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, wrapperPanel.id, 'Read and follow brief.md');
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, wrapperPanel.id, '\r');
    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ ok: true, sequenceName: 'enter-cr', verifiedSubmitted: true });
  });

  it('sends one more Enter from submit-composer auto when the staged text is still visible', async () => {
    vi.useFakeTimers();
    const rule = '─'.repeat(40);
    let enters = 0;
    vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation(() => {
      enters += 1;
    });
    vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => enters);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
      enters < 2 ? `${rule}\n❯ Read and follow brief.md\n${rule}\n` : `✻ Working\n${rule}\n❯ \n${rule}\n`,
      'active',
      'claude',
    ));
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit-composer', [{ panelId: terminalPanel.id, strategy: 'auto' }]);
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await pendingResult;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(2);
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, terminalPanel.id, '\r');
    expect(result).toMatchObject({ ok: true, verifiedSubmitted: true, inputBytes: 2 });
  });

  it.each(['auto', 'enter'] as const)('never sends a second Enter to an empty composer (strategy %s)', async (strategy) => {
    vi.useFakeTimers();
    const rule = '─'.repeat(40);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(`${rule}\n❯ \n${rule}\n`, 'idle', 'claude'));
    const registry = createRegistry();

    const pendingResult = registry.invoke('runpane:panels:submit-composer', [{ panelId: terminalPanel.id, strategy }]);
    await vi.advanceTimersByTimeAsync(10_000);
    await pendingResult;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(1);
  });

  it('reports an adopted pane as running while its terminal is live and rolls up agent state', async () => {
    const adopted: Session = { ...session, status: 'stopped', worktreeOwnership: 'external' };
    const services = createServices();
    vi.mocked(services.sessionManager.getSessionsForProject).mockReturnValue([adopted]);
    const registry = createRegistry(services);

    vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('blocked');
    const live = await registry.invoke('runpane:panes:list', [{ repo: 'active' }]);
    expect(live).toMatchObject({ panes: [{ status: 'running', agentStatus: 'active', agentState: 'blocked', ownership: 'external' }] });

    vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('working');
    const working = await registry.invoke('runpane:panes:list', [{ repo: 'active' }]);
    expect(working).toMatchObject({ panes: [{ status: 'running', agentState: 'working' }] });

    vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
    const stopped = await registry.invoke('runpane:panes:list', [{ repo: 'active' }]);
    expect(stopped).toMatchObject({ panes: [{ status: 'stopped', agentState: 'none' }] });
  });

  it('counts a chat agent\'s activity in a Pane\'s inactiveSince', async () => {
    const chatPanel: ToolPanel = { ...terminalPanel, id: 'chat-1', type: 'chat', state: { isActive: false } };
    vi.mocked(panelManager.getPanelsForSession).mockReturnValue([chatPanel]);
    const activity = vi.spyOn(getChatTabManager(), 'lastActivity').mockReturnValue(new Date('2026-06-01T12:00:00.000Z'));

    const result = await createRegistry().invoke('runpane:panes:list', [{ repo: 'active' }]);
    expect(result).toMatchObject({ panes: [{ inactiveSince: '2026-06-01T12:00:00.000Z' }] });
    activity.mockRestore();
  });

  it('lists how Pane knows each panel\'s agent and its launch command', async () => {
    const wrapperPanel: ToolPanel = {
      ...terminalPanel,
      state: {
        ...terminalPanel.state,
        customState: { agentType: 'claude', agentDetection: 'screen', launchMode: 'wrapped', initialCommand: 'agent-farm run free-range', isCliPanel: true },
      },
    };
    const commandPanel: ToolPanel = {
      ...terminalPanel,
      id: 'panel-2',
      state: { ...terminalPanel.state, customState: { initialCommand: 'codex --yolo' } },
    };
    vi.mocked(panelManager.getPanelsForSession).mockReturnValue([wrapperPanel, commandPanel]);
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:list', [{ paneId: session.id }]);

    expect(result).toMatchObject({
      panels: [
        { panelId: 'panel-1', agentType: 'claude', agentDetection: 'screen', launchCommand: 'agent-farm run free-range', isCliPanel: true },
        { panelId: 'panel-2', agentType: 'codex', agentDetection: 'command', launchCommand: 'codex --yolo', isCliPanel: true },
      ],
    });
  });

  it('lists each panel\'s saved resume ID and where its resume rule came from', async () => {
    const panelWith = (id: string, customState: TerminalPanelState): ToolPanel => ({
      ...terminalPanel,
      id,
      state: { ...terminalPanel.state, customState },
    });
    vi.mocked(panelManager.getPanelsForSession).mockReturnValue([
      panelWith('farm', { initialCommand: 'agent-farm run P', agentSessionId: 'farm-launch-1' }),
      panelWith('configured', {
        initialCommand: 'my-agent',
        customResume: { mode: 'reported', initialTemplate: '{command}', resumeTemplate: 'my-agent --resume {sessionId}' },
        agentSessionId: 'custom-1',
      }),
      panelWith('codex', { initialCommand: 'codex --yolo', agentSessionId: 'codex-thread-1' }),
      panelWith('unsaved', { initialCommand: 'agent-farm run P' }),
    ]);
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:list', [{ paneId: session.id }]);

    expect(result).toMatchObject({
      panels: [
        { panelId: 'farm', resumeId: 'farm-launch-1', resumeSource: 'agent-farm' },
        { panelId: 'configured', resumeId: 'custom-1', resumeSource: 'configured' },
        { panelId: 'codex', resumeId: 'codex-thread-1', resumeSource: 'agent' },
        { panelId: 'unsaved' },
      ],
    });
    expect(result).not.toHaveProperty('panels.3.resumeId');
    expect(result).not.toHaveProperty('panels.3.resumeSource');
  });

  it('reads compact panel screen state from live alternate-screen output', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      initialized: true,
      scrollbackBuffer: 'old\n',
      alternateScreenBuffer: '\x1b[Hstale cursor-addressed bytes',
      screenText: 'one\ntwo\nthree',
      isAlternateScreen: true,
      activityStatus: 'idle',
      lastActivityTime: '2026-01-01T00:02:00.000Z',
      isCliPanel: true,
      isCliReady: true,
      agentType: 'codex',
    });
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:screen', [{
      panelId: terminalPanel.id,
      limit: 2,
    }]);

    expect(result).toMatchObject({
      ok: true,
      panelId: terminalPanel.id,
      paneId: session.id,
      source: 'alternateScreen',
      limit: 2,
      returnedLineCount: 2,
      hasMore: true,
      text: 'two\nthree',
      state: {
        initialized: true,
        activityStatus: 'idle',
        isCliReady: true,
        agentType: 'codex',
      },
      composer: {
        isPresent: false,
        hasUndeliveredText: false,
      },
    });
  });

  it.each([
    ['› Continue the existing task\n\n  gpt-5.6 high\n  ? for shortcuts\n', true],
    ['› [Pasted Content 2048 chars]\n  Ctrl+Enter to submit\n', true],
    ['› Ask Codex to do anything\n\n  gpt-5.6 high\n  ? for shortcuts\n', false],
    ['previous output\n›\n\n  gpt-5.6 high\n  ? for shortcuts\n', false],
  ])('reports whether the Codex composer has undelivered text', async (text, expected) => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot(text, 'idle'),
    );
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:screen', [{
      panelId: terminalPanel.id,
    }]);

    expect(result).toMatchObject({
      composer: {
        isPresent: true,
        hasUndeliveredText: expected,
      },
    });
  });

  it.each([
    ['held prompt', `⏺ Done\n${'─'.repeat(40)}\n❯ Read and follow brief.md\n${'─'.repeat(40)}\n  ⏵⏵ bypass permissions on\n`, true, true],
    ['held paste', `${'─'.repeat(40)}\n❯ [Pasted text #1 +10 lines]\n${'─'.repeat(40)}\n`, true, true],
    ['held second line', `${'─'.repeat(40)}\n❯ Read the brief\n  then report back\n${'─'.repeat(40)}\n`, true, true],
    ['empty composer', `${'─'.repeat(40)}\n❯\n${'─'.repeat(40)}\n`, true, false],
    ['menu choice', 'Quick safety check\n ❯ No, exit\n   Yes, I trust this folder\n', false, false],
  ])('reports whether the Claude composer has undelivered text: %s', async (_name, text, isPresent, hasUndeliveredText) => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot(text, 'idle', 'claude'),
    );
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:screen', [{
      panelId: terminalPanel.id,
    }]);

    expect(result).toMatchObject({ composer: { isPresent, hasUndeliveredText } });
  });

  it('does not count a dim Claude placeholder suggestion as undelivered text', async () => {
    const rule = '─'.repeat(40);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot(`${rule}\n❯ Try "fix lint errors"\n${rule}\n`, 'idle', 'claude'),
    );
    vi.mocked(terminalPanelManager.getInputScreenText).mockReturnValue(`${rule}\n❯\n${rule}`);
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:screen', [{
      panelId: terminalPanel.id,
    }]);

    expect(result).toMatchObject({
      text: expect.stringContaining('Try "fix lint errors"'),
      composer: { isPresent: true, hasUndeliveredText: false },
    });
  });

  it('reads a stopped panel from its persisted screen text, not the raw byte log', async () => {
    // No live terminal: the panel's own state is all there is to read.
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(null);
    vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
    vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) => (
      panelId === terminalPanel.id
        ? {
            ...terminalPanel,
            state: {
              ...terminalPanel.state,
              customState: {
                ...terminalPanel.state.customState,
                isAlternateScreen: true,
                // What a full-screen TUI leaves behind: positioning, no spaces.
                alternateScreenBuffer: '\x1b[Hitems\x1b[12Gand\x1b[20Gfind',
                screenText: 'items      and     find\nsecond row',
              },
            },
          }
        : undefined
    ));
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:screen', [{
      panelId: terminalPanel.id,
      limit: 10,
    }]);

    // Stripping the byte log would collapse this to "itemsandfind".
    expect(result).toMatchObject({
      ok: true,
      source: 'persistedOutput',
      text: 'items      and     find\nsecond row',
    });
  });

  it('waits for ready terminal state with bounded screen output', async () => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      initialized: true,
      scrollbackBuffer: '› Ask Codex to do anything\n\n  gpt-5.6 high\n  ? for shortcuts\n',
      alternateScreenBuffer: '',
      isAlternateScreen: false,
      activityStatus: 'idle',
      lastActivityTime: '2026-01-01T00:02:00.000Z',
      isCliPanel: true,
      isCliReady: true,
      agentType: 'codex',
    });
    const registry = createRegistry();

    const pending = registry.invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id,
      timeoutMs: 10,
    }]);

    await vi.advanceTimersByTimeAsync(10);
    const result = await pending;

    expect(result).toMatchObject({
      ok: true,
      panelId: terminalPanel.id,
      condition: 'ready',
      matched: true,
      timedOut: false,
      screen: {
        source: 'scrollback',
        text: '› Ask Codex to do anything\n\n  gpt-5.6 high\n  ? for shortcuts\n',
      },
      nextCommand: `runpane panels screen --panel ${terminalPanel.id} --limit 80 --json`,
    });
  });

  describe('runpane:panels:resume-many', () => {
    const otherPane: Session = { ...session, id: 'session-9', name: 'other-task', worktreePath: '/repo/pane-worktrees/other-task' };
    const agentPanel = (id: string, sessionId: string, agentType: 'claude' | 'codex' = 'claude'): ToolPanel => ({
      ...terminalPanel,
      id,
      sessionId,
      title: agentType === 'claude' ? 'Claude Code' : 'Codex',
      state: { isActive: false, customState: { agentType, isCliPanel: true, initialCommand: agentType } },
    });
    const stoppedClaude = agentPanel('panel-claude', session.id);
    const runningCodex = agentPanel('panel-codex', session.id, 'codex');
    const plainShell: ToolPanel = { ...terminalPanel, id: 'panel-shell', title: 'Terminal', state: { isActive: false, customState: {} } };
    const otherClaude = agentPanel('panel-other', otherPane.id);
    const panels = [stoppedClaude, runningCodex, plainShell, otherClaude];
    let running: Set<string>;

    function bulkServices(options: { limitedTo?: string[]; ownPanelIds?: string[]; archived?: boolean } = {}): AppServices {
      const services = createServices({
        // SAFETY: The fake implements the two Session manager members a Session-scoped resume uses.
        orchestrationSessionManager: {
          get: vi.fn(async () => ({ id: '__orchestration_session_s1__', name: 'Release', archived: options.archived ?? false })),
          workspaceMembership: vi.fn(() => ({
            panes: new Map([[session.id, options.limitedTo ?? []]]),
            ownPaneIds: new Set<string>(),
            ownPanelIds: new Set<string>(options.ownPanelIds ?? []),
          })),
        } as never,
      });
      vi.mocked(services.sessionManager.getAllSessions).mockReturnValue([session, otherPane]);
      vi.mocked(services.sessionManager.getSession).mockImplementation((id: string) => [session, otherPane].find(pane => pane.id === id));
      return services;
    }

    beforeEach(() => {
      running = new Set([runningCodex.id]);
      vi.mocked(panelManager.getPanel).mockImplementation((id: string) => panels.find(panel => panel.id === id));
      vi.mocked(panelManager.getPanelsForSession).mockImplementation((id: string) => panels.filter(panel => panel.sessionId === id));
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockImplementation((id: string) => running.has(id));
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue(undefined);
      vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async (panel: ToolPanel) => {
        running.add(panel.id);
      });
    });

    it('resumes an agent that exited back to its live shell, in that shell', async () => {
      vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockImplementation(async (id: string) => id === runningCodex.id);
      const registry = createRegistry(bulkServices());

      const result = await registry.invoke('runpane:panels:resume-many', [{ allStopped: true }]);

      expect(terminalPanelManager.relaunchInShell).toHaveBeenCalledWith(runningCodex.id);
      expect(result).toMatchObject({ resumed: 3, alreadyRunning: 0 });
    });

    it('runs the command again once when a panel resume overlaps a resume of every stopped panel', async () => {
      vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockImplementation(async (id: string) => id === runningCodex.id);
      // Resolving the launch takes a while, as it does when the resume command is looked up.
      vi.mocked(terminalPanelManager.relaunchInShell).mockImplementation(() => new Promise(resolve => setTimeout(resolve, 20)));
      const registry = createRegistry(bulkServices());

      const [single, bulk] = await Promise.all([
        registry.invoke('runpane:panels:resume', [{ panelId: runningCodex.id }]),
        registry.invoke('runpane:panels:resume-many', [{ allStopped: true }]),
      ]);

      expect(terminalPanelManager.relaunchInShell).toHaveBeenCalledTimes(1);
      expect(single).toMatchObject({ ok: true, action: 'resumed' });
      expect(bulk).toMatchObject({ failed: 0 });
    });

    it('also resumes a stopped Agent Farm panel that never reported an agent', async () => {
      const agentFarm: ToolPanel = {
        ...terminalPanel,
        id: 'panel-agent-farm',
        title: 'Agent Farm',
        state: { isActive: false, customState: { initialCommand: 'agent-farm run greenfield/reviewer:codex', launchMode: 'wrapped' } },
      };
      panels.push(agentFarm);
      try {
        const registry = createRegistry(bulkServices());

        const result = await registry.invoke('runpane:panels:resume-many', [{ allStopped: true }]);

        expect(vi.mocked(terminalPanelManager.initializeTerminal).mock.calls.map(([panel]) => panel.id))
          .toContain('panel-agent-farm');
        expect(result).toMatchObject({ ok: true, resumed: 3 });
      } finally {
        panels.pop();
      }
    });

    it('resumes every stopped agent panel with --all-stopped and skips running panels and plain shells', async () => {
      const registry = createRegistry(bulkServices());

      const result = await registry.invoke('runpane:panels:resume-many', [{ allStopped: true }]);

      expect(vi.mocked(terminalPanelManager.initializeTerminal).mock.calls.map(([panel]) => panel.id).sort())
        .toEqual(['panel-claude', 'panel-other']);
      expect(result).toMatchObject({
        ok: true,
        scope: { kind: 'all-stopped' },
        resumed: 2,
        alreadyRunning: 1,
        failed: 0,
      });
      expect(result.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ ok: true, panelId: 'panel-claude', paneId: session.id, action: 'resumed' }),
        expect.objectContaining({ ok: true, panelId: 'panel-other', paneId: otherPane.id, action: 'resumed' }),
      ]));
      expect(result.items).toHaveLength(2);
    });

    it('limits --session to the Session\'s associated Panes', async () => {
      const registry = createRegistry(bulkServices());

      const result = await registry.invoke('runpane:panels:resume-many', [{ sessionId: 'Release' }]);

      expect(vi.mocked(terminalPanelManager.initializeTerminal).mock.calls.map(([panel]) => panel.id)).toEqual(['panel-claude']);
      expect(result).toMatchObject({
        scope: { kind: 'session', sessionId: '__orchestration_session_s1__', sessionName: 'Release' },
        resumed: 1,
        alreadyRunning: 1,
        items: [expect.objectContaining({ panelId: 'panel-claude', action: 'resumed' })],
      });
    });

    it('resumes only the panels a panel-limited association names, never the Session\'s own panels', async () => {
      const secondClaude = agentPanel('panel-claude-2', session.id);
      const ownPanel = agentPanel('panel-own', session.id);
      panels.push(secondClaude, ownPanel);
      try {
        const registry = createRegistry(bulkServices({ limitedTo: ['panel-claude', 'panel-codex', 'panel-own'], ownPanelIds: ['panel-own'] }));

        const result = await registry.invoke('runpane:panels:resume-many', [{ sessionId: 'Release' }]);

        expect(vi.mocked(terminalPanelManager.initializeTerminal).mock.calls.map(([panel]) => panel.id)).toEqual(['panel-claude']);
        expect(result).toMatchObject({ resumed: 1, alreadyRunning: 1 });
      } finally {
        panels.splice(panels.indexOf(secondClaude), 2);
      }
    });

    it('refuses an archived Session', async () => {
      const registry = createRegistry(bulkServices({ archived: true }));

      await expect(registry.invoke('runpane:panels:resume-many', [{ sessionId: 'Release' }])).rejects.toThrow(/archived/);
      expect(terminalPanelManager.initializeTerminal).not.toHaveBeenCalled();
    });

    it('waits on the resumed panels together, so the wait takes one ready timeout rather than one per panel', async () => {
      const many = Array.from({ length: 4 }, (_, index) => agentPanel(`panel-wait-${index}`, session.id));
      vi.mocked(panelManager.getPanelsForSession).mockImplementation((id: string) => id === session.id ? many : []);
      vi.mocked(panelManager.getPanel).mockImplementation((id: string) => many.find(panel => panel.id === id));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation((id: string) =>
        running.has(id) ? terminalSnapshot('starting...', 'active', 'claude') : null);
      const registry = createRegistry(bulkServices());

      const startedAt = Date.now();
      const result = await registry.invoke('runpane:panels:resume-many', [{ allStopped: true, waitReady: true, readyTimeoutMs: 400, concurrency: 1 }]);

      expect(Date.now() - startedAt).toBeLessThan(1_200);
      expect(result).toMatchObject({ ok: false, resumed: 4, notReady: 4, failed: 0 });
    });

    it('waits on each resumed panel and reports a blocker on the panel it belongs to', async () => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation((id: string) => {
        if (!running.has(id)) return null;
        return id === 'panel-other'
          ? terminalSnapshot('Update available! 0.136.0 -> 0.141.0\n2. Skip\nPress enter to continue\n', 'idle', 'codex')
          : terminalSnapshot('› Ask Codex to do anything\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle', 'codex');
      });
      const registry = createRegistry(bulkServices());

      const result = await registry.invoke('runpane:panels:resume-many', [{ allStopped: true, waitReady: true, readyTimeoutMs: 50 }]);

      expect(result).toMatchObject({ ok: false, resumed: 2, notReady: 1, failed: 0 });
      expect(result.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ panelId: 'panel-claude', ok: true, readiness: expect.objectContaining({ ok: true }) }),
        expect.objectContaining({ panelId: 'panel-other', ok: false, readiness: expect.objectContaining({ blocked: expect.objectContaining({ kind: 'codex-update' }) }) }),
      ]));
    });

    it('keeps resuming the other panels when one fails', async () => {
      vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async (panel: ToolPanel) => {
        if (panel.id === 'panel-claude') throw new Error('spawn failed');
        running.add(panel.id);
      });
      const registry = createRegistry(bulkServices());

      const result = await registry.invoke('runpane:panels:resume-many', [{ allStopped: true }]);

      expect(result).toMatchObject({ ok: false, resumed: 1, failed: 1 });
      expect(result.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ panelId: 'panel-claude', ok: false, error: 'spawn failed' }),
        expect.objectContaining({ panelId: 'panel-other', ok: true, action: 'resumed' }),
      ]));
    });

    it('resumes at most --concurrency panels at a time', async () => {
      const many = Array.from({ length: 5 }, (_, index) => agentPanel(`panel-many-${index}`, session.id));
      vi.mocked(panelManager.getPanelsForSession).mockImplementation((id: string) => id === session.id ? many : []);
      vi.mocked(panelManager.getPanel).mockImplementation((id: string) => many.find(panel => panel.id === id));
      let inFlight = 0;
      let maxInFlight = 0;
      vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async (panel: ToolPanel) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise(resolve => setTimeout(resolve, 5));
        running.add(panel.id);
        inFlight -= 1;
      });
      const registry = createRegistry(bulkServices());

      const result = await registry.invoke('runpane:panels:resume-many', [{ allStopped: true, concurrency: 2 }]);

      expect(result).toMatchObject({ resumed: 5, concurrency: 2 });
      expect(maxInFlight).toBe(2);

      running.clear();
      const clamped = await registry.invoke('runpane:panels:resume-many', [{ allStopped: true, concurrency: 50 }]);
      expect(clamped).toMatchObject({ concurrency: 10 });
    });

    it('requires exactly one scope', async () => {
      const registry = createRegistry(bulkServices());

      await expect(registry.invoke('runpane:panels:resume-many', [{}])).rejects.toThrow(/sessionId or allStopped/);
      await expect(registry.invoke('runpane:panels:resume-many', [{ sessionId: 'Release', allStopped: true }]))
        .rejects.toThrow(/sessionId or allStopped/);
    });
  });

  describe('runpane:panels:resume of a chat tab with waitReady (#2050)', () => {
    const chatPanel: ToolPanel = { ...terminalPanel, id: 'chat-1', type: 'chat', title: 'Claude', state: { isActive: false, customState: { agent: 'claude', launch: { kind: 'agent' }, cwd: session.worktreePath, status: 'idle' } } };
    async function resumed(view: Partial<ReturnType<ReturnType<typeof getChatTabManager>['view']>>) {
      vi.mocked(panelManager.getPanel).mockReturnValue(chatPanel);
      const manager = getChatTabManager();
      const running = vi.spyOn(manager, 'isRunning').mockReturnValue(true);
      const shown = vi.spyOn(manager, 'view').mockReturnValue({ panelId: chatPanel.id, agent: 'claude', status: 'idle', permissions: [], questions: [], queue: [], messageCount: 0, ...view });
      try {
        return await createRegistry(createServices()).invoke('runpane:panels:resume', [{ panelId: chatPanel.id, waitReady: true, readyTimeoutMs: 60 }]);
      } finally {
        running.mockRestore();
        shown.mockRestore();
      }
    }

    it('says an idle chat is ready, so a pane://new link sends its prompt', async () => {
      expect(await resumed({})).toMatchObject({ ok: true, action: 'already-running', readiness: { ok: true, state: { running: true, agentType: 'claude' } } });
    });

    it('says a chat in a turn is still working, which queues what it is sent', async () => {
      expect(await resumed({ status: 'working' })).toMatchObject({ ok: false, readiness: { ok: false, reason: { code: 'agent-not-ready' }, state: { running: true, agentType: 'claude', activityStatus: 'active' } } });
    });

    it('says a chat that asks for permission is blocked', async () => {
      const permissions = [{ id: 'ask-1', generation: 1, title: 'Run pnpm test', toolCall: null, options: [] }];
      expect(await resumed({ status: 'blocked', permissions })).toMatchObject({ ok: false, readiness: { ok: false, blocked: { kind: 'agent-prompt', message: expect.stringContaining('Run pnpm test') } } });
    });
  });

  describe('runpane:panes:resume with chat tabs (T-134)', () => {
    const chatTab = (id: string, paused: { at: string; by: 'auto' | 'move'; machine?: string }): ToolPanel => ({
      ...terminalPanel, id, type: 'chat', title: 'Claude',
      state: { isActive: false, customState: { agent: 'claude', launch: { kind: 'agent' }, cwd: session.worktreePath, status: 'stopped', paused } },
    });

    it('restarts a chat that idle auto-pause paused, and reports one a move holds as held without touching it', async () => {
      const autoPaused = chatTab('chat-auto', { at: '2026-11-26T22:00:00.000Z', by: 'auto' });
      const moveHeld = chatTab('chat-move', { at: '2026-11-26T22:00:00.000Z', by: 'move', machine: 'build-box' });
      vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) => [autoPaused, moveHeld].find(panel => panel.id === panelId));
      vi.mocked(panelManager.getPanelsForSession).mockImplementation((sessionId: string) => (sessionId === session.id ? [autoPaused, moveHeld] : []));
      const manager = getChatTabManager();
      const running = vi.spyOn(manager, 'isRunning').mockReturnValue(false);
      const view = vi.spyOn(manager, 'view').mockImplementation(panelId => ({ panelId, agent: 'claude', status: 'idle', permissions: [], questions: [], queue: [], messageCount: 0 }));
      const ensure = vi.spyOn(manager, 'ensure').mockResolvedValue(undefined);
      const restart = vi.spyOn(manager, 'restart').mockResolvedValue(undefined);
      try {
        const result = await createRegistry(createServices()).invoke('runpane:panes:resume', [{ paneId: session.id }]);

        expect(ensure.mock.calls.map(([panelId]) => panelId)).toEqual(['chat-auto']);
        expect(restart).not.toHaveBeenCalled();
        expect(result).toMatchObject({ ok: false, action: 'resumed', panelIds: ['chat-auto'] });
        expect(result.failed).toEqual([{ panelId: 'chat-move', error: expect.stringContaining('moving to build-box') }]);

        bindMovedAway(() => ({ state: 'moved', machine: 'build-box', moveId: 'm', at: '2026-11-26T22:00:00.000Z' }));
        const after = await createRegistry(createServices()).invoke('runpane:panes:resume', [{ paneId: session.id }]);
        expect(after.failed).toEqual([{ panelId: 'chat-move', error: expect.stringContaining('Session moved to build-box') }]);
      } finally {
        bindMovedAway(() => undefined);
        running.mockRestore();
        view.mockRestore();
        ensure.mockRestore();
        restart.mockRestore();
      }
    });
  });

  describe('runpane:panels:resume', () => {
    it('restarts a stopped panel in the same panel without focusing it', async () => {
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
      vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async () => {
        vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
      });
      const registry = createRegistry();

      const result = await registry.invoke('runpane:panels:resume', [{ panelId: terminalPanel.id }]);

      expect(terminalPanelManager.initializeTerminal).toHaveBeenCalledTimes(1);
      expect(vi.mocked(terminalPanelManager.initializeTerminal).mock.calls[0][0]).toMatchObject({ id: terminalPanel.id });
      expect(vi.mocked(terminalPanelManager.initializeTerminal).mock.calls[0][1]).toBe(session.worktreePath);
      expect(panelManager.createPanel).not.toHaveBeenCalled();
      expect(panelManager.setActivePanel).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        ok: true,
        panelId: terminalPanel.id,
        paneId: session.id,
        action: 'resumed',
        panel: { panelId: terminalPanel.id, running: true },
      });
    });

    it('reports the Agent Farm launch ID a wrapper panel resumes with', async () => {
      const agentFarmPanel: ToolPanel = {
        ...terminalPanel,
        title: 'Agent Farm',
        state: { isActive: false, customState: {
          initialCommand: 'agent-farm run greenfield/implementer:opus',
          launchMode: 'wrapped',
          agentSessionId: 'af-launch-7',
          customResumeStarted: true,
        } },
      };
      vi.mocked(panelManager.getPanel).mockReturnValue(agentFarmPanel);
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
      vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async () => {
        vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
      });
      const registry = createRegistry();

      const result = await registry.invoke('runpane:panels:resume', [{ panelId: agentFarmPanel.id }]);

      expect(result).toMatchObject({
        ok: true,
        action: 'resumed',
        agentSessionId: 'af-launch-7',
        message: "Relaunched the panel's Agent Farm command with --resume af-launch-7.",
        panel: { resumeId: 'af-launch-7', resumeSource: 'agent-farm' },
      });
    });

    it('refuses to resume a panel of an archived Pane', async () => {
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
      const services = createServices();
      vi.mocked(services.sessionManager.getSession).mockReturnValue({ ...session, archived: true });
      const registry = createRegistry(services);

      await expect(registry.invoke('runpane:panels:resume', [{ panelId: terminalPanel.id }]))
        .rejects.toThrow(/archived/);
      expect(terminalPanelManager.initializeTerminal).not.toHaveBeenCalled();
    });

    it('still waits for readiness when asked and the panel is already running', async () => {
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
        terminalSnapshot('› Ask Codex to do anything\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'),
      );
      const registry = createRegistry();

      const result = await registry.invoke('runpane:panels:resume', [{ panelId: terminalPanel.id, waitReady: true, readyTimeoutMs: 50 }]);

      expect(result).toMatchObject({ action: 'already-running', readiness: { ok: true, matched: true } });
    });

    it('is a no-op with a clear result when the panel is already running', async () => {
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
      const registry = createRegistry();

      const result = await registry.invoke('runpane:panels:resume', [{ panelId: terminalPanel.id }]);

      expect(terminalPanelManager.initializeTerminal).not.toHaveBeenCalled();
      expect(terminalPanelManager.relaunchInShell).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        ok: true,
        panelId: terminalPanel.id,
        action: 'already-running',
        message: expect.stringContaining('already running'),
        panel: { running: true },
      });
    });

    describe('once the agent has exited back to its shell', () => {
      const exitedPanel: ToolPanel = {
        ...terminalPanel,
        title: 'Agent Farm',
        state: { isActive: false, customState: {
          initialCommand: 'agent-farm run greenfield/implementer:opus',
          launchMode: 'wrapped',
          agentType: 'claude',
          isCliPanel: true,
          agentSessionId: 'af-launch-7',
          customResumeStarted: true,
        } },
      };
      const cols = 60;
      const exitedScreen = (text: string) => ({ ...terminalSnapshot(text, 'idle', 'claude'), isCliPanel: true, isCliReady: true, cols });
      const agentFarmError = 'error: Symlinks are not supported in bundle inputs: /repo/.agent-farm/generated/main/.venv/bin/python';
      // The terminal wraps the error across rows of `cols` characters.
      const failedRelaunch = [
        '~/repo % agent-farm run greenfield/implementer:opus --resume af-launch-7',
        'Resuming af-launch-7',
        agentFarmError.slice(0, cols),
        agentFarmError.slice(cols),
        '~/repo % ',
      ].join('\n');

      beforeEach(() => {
        vi.mocked(panelManager.getPanel).mockReturnValue(exitedPanel);
        vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
        vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockResolvedValue(true);
        vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(exitedScreen(failedRelaunch));
      });

      it('lists and shows the panel as stopped, pointing at panels resume', async () => {
        vi.mocked(panelManager.getPanelsForSession).mockReturnValue([exitedPanel]);
        const registry = createRegistry();

        const list = await registry.invoke('runpane:panels:list', [{ paneId: session.id }]);
        const screen = await registry.invoke('runpane:panels:screen', [{ panelId: exitedPanel.id }]);

        expect(list).toMatchObject({ panels: [{ panelId: exitedPanel.id, initialized: true, running: false }] });
        expect(screen).toMatchObject({
          state: { initialized: true, running: false },
          nextCommand: `runpane panels resume --panel ${exitedPanel.id} --wait-ready --yes --json`,
        });
      });

      it('does not count its idle shell as an idle agent, and points the wait at panels resume', async () => {
        const registry = createRegistry();

        const result = await registry.invoke('runpane:panels:wait', [{ panelId: exitedPanel.id, condition: 'idle', timeoutMs: 1, intervalMs: 1 }]);

        expect(result).toMatchObject({
          ok: false,
          matched: false,
          stopped: true,
          state: { initialized: true, running: false },
          nextCommand: `runpane panels resume --panel ${exitedPanel.id} --wait-ready --yes --json`,
        });
      });

      it('relaunches the saved command in the same shell instead of reporting already-running', async () => {
        vi.mocked(terminalPanelManager.relaunchInShell).mockImplementation(async () => {
          vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockResolvedValue(false);
        });
        const registry = createRegistry();

        const result = await registry.invoke('runpane:panels:resume', [{ panelId: exitedPanel.id }]);

        expect(terminalPanelManager.relaunchInShell).toHaveBeenCalledWith(exitedPanel.id);
        expect(terminalPanelManager.initializeTerminal).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          ok: true,
          action: 'resumed',
          agentSessionId: 'af-launch-7',
          message: "Relaunched the panel's Agent Farm command with --resume af-launch-7.",
          panel: { running: true },
        });
      });

      it('reports a relaunch that exits at once with the error line it printed, not a timeout', async () => {
        const registry = createRegistry();

        const result = await registry.invoke('runpane:panels:resume', [{ panelId: exitedPanel.id, waitReady: true, readyTimeoutMs: 30_000 }]);

        expect(terminalPanelManager.relaunchInShell).toHaveBeenCalledTimes(1);
        expect(result).toMatchObject({
          ok: false,
          action: 'resumed',
          readiness: {
            ok: false,
            timedOut: false,
            reason: {
              code: 'command-exited',
              message: expect.stringContaining(`It printed: "${agentFarmError}".`),
            },
          },
        });
      });
    });

    it('waits for the resumed agent to be ready when asked', async () => {
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
      vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async () => {
        vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
        vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
          terminalSnapshot('› Ask Codex to do anything\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'),
        );
      });
      const registry = createRegistry();
      // A fake clock moves only while the wait sleeps between polls, so a slow machine can't use up the 50 ms.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      let settled = false;
      const pending = Promise.resolve(registry.invoke('runpane:panels:resume', [{
        panelId: terminalPanel.id,
        waitReady: true,
        readyTimeoutMs: 50,
      }])).finally(() => { settled = true; });
      try {
        while (!settled) await vi.advanceTimersToNextTimerAsync();
      } finally {
        vi.useRealTimers();
      }
      const result = await pending;

      expect(result).toMatchObject({
        ok: true,
        action: 'resumed',
        readiness: { ok: true, condition: 'ready', matched: true, state: { running: true } },
      });
    });

    it('reports a startup prompt on the resumed panel as blocked', async () => {
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
      vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async () => {
        vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
        vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
          terminalSnapshot('Update available! 0.136.0 -> 0.141.0\n2. Skip\nPress enter to continue\n', 'idle'),
        );
      });
      const registry = createRegistry();

      const result = await registry.invoke('runpane:panels:resume', [{
        panelId: terminalPanel.id,
        waitReady: true,
        readyTimeoutMs: 50,
      }]);

      expect(result).toMatchObject({
        ok: false,
        action: 'resumed',
        readiness: { ok: false, blocked: { kind: 'codex-update' } },
      });
    });
  });

  it('does not treat persisted terminal state as live wait readiness', async () => {
    vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(null);
    vi.mocked(panelManager.getPanel).mockReturnValue({
      ...terminalPanel,
      state: {
        ...terminalPanel.state,
        customState: {
          ...terminalPanel.state.customState,
          isInitialized: true,
          isCliReady: true,
        },
      },
    });
    vi.mocked(panelDatabase.getPanelBuffers).mockReturnValue({ scrollback: 'persisted ready\n', serialized: null, alternate: null });
    const registry = createRegistry();

    const ready = await registry.invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id,
      condition: 'ready',
      timeoutMs: 1,
      intervalMs: 1,
    }]);
    const initialized = await registry.invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id,
      condition: 'initialized',
      timeoutMs: 1,
      intervalMs: 1,
    }]);

    expect(ready).toMatchObject({
      ok: false,
      condition: 'ready',
      matched: false,
      timedOut: true,
      state: {
        initialized: false,
        isCliPanel: true,
      },
      screen: {
        source: 'persistedOutput',
        text: 'persisted ready\n',
      },
    });
    // SAFETY: The wait handler resolves to a result object whose `state` mirrors the panel snapshot exercised here.
    expect((ready as { state: { isCliReady?: unknown } }).state.isCliReady).toBeUndefined();
    expect(initialized).toMatchObject({
      ok: false,
      condition: 'initialized',
      matched: false,
      timedOut: true,
      state: {
        initialized: false,
      },
    });
  });

  it('reports a first-run trust dialog and leaves the launch prompt unverified', async () => {
    const panel = {
      ...terminalPanel,
      state: { ...terminalPanel.state, customState: { agentType: 'codex', initialInputSentAt: '2026-01-01T00:02:00.000Z' } },
    };
    vi.mocked(panelManager.createPanel).mockResolvedValue(panel);
    vi.mocked(panelManager.getPanel).mockReturnValue(panel);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(
      'Trust this folder?\n› 1. Trust and continue\n  2. Quit\n', 'idle', 'codex',
    ));
    const result = await createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id }, waitReady: true, readyTimeoutMs: 100,
      panes: [{ name: 'issue-946', tool: { agent: 'codex', initialInput: 'Read prompt.md' } }],
    }]);
    expect(result).toMatchObject({ items: [{
      readiness: { ok: false, blocked: {
        kind: 'first-run-dialog', message: expect.stringContaining('Trust this folder?'),
        suggestedCommand: `runpane panels input --panel ${panel.id} --keys 1,enter --yes --json`,
      } },
      initialInput: { verifiedSubmitted: false, delivery: { state: 'unknown' } },
    }] });
    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
  });

  it.each([
    ['claude', 'Quick safety check\nDo you trust this folder?\n❯ 1. Yes, I trust this folder\n  2. No, exit', '1'],
    ['claude', 'Trust this repository?\n ❯ No, exit\n   Yes, I trust this repository', 'down'],
    ['codex', 'Cannot use the background server\n  1. Retry\n› 2. Run without daemon this time\n  3. Exit', '2'],
  ] as const)('identifies %s first-run choices from the live screen', async (agent, text, key) => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(text, 'idle', agent));
    expect(await createRegistry().invoke('runpane:panels:wait', [{ panelId: terminalPanel.id, timeoutMs: 10 }]))
      .toMatchObject({ ok: false, timedOut: false, blocked: {
        kind: 'first-run-dialog', message: text,
        suggestedCommand: `runpane panels input --panel ${terminalPanel.id} --keys ${key},enter --yes --json`,
      } });
  });

  it('reports Codex\'s security setup banner even with its composer drawn below it', async () => {
    // Captured live from Codex 0.160.1 on 2026-10-14.
    const text = [
      '  >_ OpenAI Codex (v0.160.1)',
      '     ~/repo-j/worktrees/jt',
      '  permissions: YOLO mode',
      '',
      '  Set up security for Daybreak mode',
      '  Set up Advanced Account Security with a hardware security key. You can keep',
      '  using Codex while you finish setup.',
      '',
      '› 1. Set up security',
      '',
      '  Press a number to choose · esc to dismiss · type to continue',
      '',
      '',
      '› Ask Codex to do anything',
      '',
      '  GPT-6-Astra medium · ~/repo-j/worktrees/jt',
      '  ? for shortcuts                                     ⚠ 2 warnings · f2 to view',
    ].join('\n');
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(text, 'idle', 'codex'));
    expect(await createRegistry().invoke('runpane:panels:wait', [{ panelId: terminalPanel.id, timeoutMs: 10 }]))
      .toMatchObject({ ok: false, timedOut: false, blocked: {
        kind: 'agent-prompt',
        message: expect.stringContaining('Set up security for Daybreak mode'),
        suggestedCommand: `runpane panels input --panel ${terminalPanel.id} --keys escape --yes --json`,
      } });
  });

  it('reports Codex\'s incompatible background server prompt with the run-without-daemon choice', async () => {
    // Captured live from Codex 0.160.1 on 2026-10-14.
    const text = [
      '  Background server has incompatible feature settings',
      '  This session requires api_key_model_discovery to be disabled',
      '  Restart will use these shared feature settings:',
      '    api_key_model_discovery = false',
      '  These settings persist and can disable functionality for other clients.',
      '  Restart may interrupt active or queued work.',
      '',
      '  1. Run without daemon this time',
      '  2. Restart with these settings',
      '› 3. Cancel',
    ].join('\n');
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(text, 'idle', 'codex'));
    expect(await createRegistry().invoke('runpane:panels:wait', [{ panelId: terminalPanel.id, timeoutMs: 10 }]))
      .toMatchObject({ ok: false, timedOut: false, blocked: {
        kind: 'first-run-dialog',
        message: expect.stringContaining('incompatible feature settings'),
        suggestedCommand: `runpane panels input --panel ${terminalPanel.id} --keys 1,enter --yes --json`,
      } });
  });

  it('selects the affirmative Claude trust option when No is selected by default', async () => {
    const text = 'Accessing workspace:\n/tmp/new-repo\nQuick safety check: Is this a project you created or one you trust?\n❯ No, exit\n  Yes, I trust this folder\nEnter to confirm · Esc to cancel';
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(text, 'idle', 'claude'));
    expect(await createRegistry().invoke('runpane:panels:wait', [{ panelId: terminalPanel.id, timeoutMs: 10 }]))
      .toMatchObject({ ok: false, blocked: {
        kind: 'first-run-dialog', message: text,
        suggestedCommand: `runpane panels input --panel ${terminalPanel.id} --keys down,enter --yes --json`,
      } });
  });

  it('waits through a trust menu Pane answers itself and reports the agent ready', async () => {
    vi.useFakeTimers();
    const trust = 'Accessing workspace:\n/pane/sessions/s1\n❯ No, exit\n  Yes, I trust this folder';
    const rule = '─'.repeat(40);
    const startedAt = Date.now();
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() =>
      terminalSnapshot(Date.now() - startedAt < 1500 ? trust : `${rule}\n❯ \n${rule}`, 'idle', 'claude'));
    vi.spyOn(terminalPanelManager, 'answersTrustPrompt').mockImplementation((_panelId, text) => text === trust);
    const pending = createRegistry().invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id, condition: 'ready', timeoutMs: 5000, intervalMs: 500,
    }]);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ok: true, matched: true });
  });

  it('waits past a transient composer before reporting startup ready', async () => {
    const composer = terminalSnapshot('› Ask Codex to do anything', 'idle', 'codex');
    const dialog = terminalSnapshot('Cannot use the background server\n  1. Run without daemon this time\n› 2. Cancel', 'idle', 'codex');
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(composer)
      .mockReturnValueOnce(composer)
      .mockReturnValue(dialog);
    expect(await createRegistry().invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id, timeoutMs: 100, intervalMs: 1,
    }])).toMatchObject({ ok: false, timedOut: false, blocked: { kind: 'first-run-dialog' } });
  });

  it('waits for trust after a provisional Codex composer persists across several polls', async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    const provisional = terminalSnapshot(
      '>_ OpenAI Codex (v0.160.0)\n  permissions: YOLO mode\n  Pull up a prompt.\n\n› Ask Codex to do anything\n  ? for shortcuts',
      'active',
    );
    const trust = terminalSnapshot('Folder access\nTrust this folder?\n› 1. Trust and continue\n  2. Quit', 'active');
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() =>
      Date.now() - startedAt < 1500 ? provisional : trust);
    const pending = createRegistry().invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id, timeoutMs: 5000, intervalMs: 500,
    }]);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({
      ok: false, matched: false, timedOut: false,
      blocked: { kind: 'first-run-dialog', message: expect.stringContaining('Trust this folder?') },
    });
  });

  it.each([
    'GPT-6.1-Sol low fast · /tmp/qa\n  ? for shortcuts',
    'GPT-6-Astra medium · ~\\qa\n  ← for agents · ? for shortcuts',
    'gpt-5.6 high\n  ? for shortcuts',
    'o3 high · /tmp/qa\n  ? for shortcuts',
    '100% context left\n  ? for shortcuts',
  ])('recognizes configured Codex readiness from its live footer: %s', async (footer) => {
    vi.useFakeTimers();
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(
      `› Ask Codex to do anything\n\n  ${footer}`, 'idle',
    ));
    const pending = createRegistry().invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id, timeoutMs: 30, intervalMs: 1,
    }]);
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ok: true, matched: true, timedOut: false });
  });

  it('does not infer Codex readiness from missing chrome or a model mentioned above the composer', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(
      'gpt-5.6 high\nPrevious model information\n› Ask Codex to do anything\n  ? for shortcuts', 'idle',
    ));
    expect(await createRegistry().invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id, timeoutMs: 10, intervalMs: 1,
    }])).toMatchObject({ ok: false, matched: false, timedOut: true });
  });

  it('does not mistake model names typed in the provisional composer for a status row', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(
      '› Compare these models:\n  gpt-5.6 high\n\n\n  ? for shortcuts', 'idle',
    ));
    expect(await createRegistry().invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id, timeoutMs: 10, intervalMs: 1,
    }])).toMatchObject({ ok: false, timedOut: true });
  });

  it('reports Codex update prompts as blockers instead of ready', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      initialized: true,
      scrollbackBuffer: 'Update available! 0.136.0 -> 0.141.0\n2. Skip\nPress enter to continue\n',
      alternateScreenBuffer: '',
      isAlternateScreen: false,
      activityStatus: 'idle',
      lastActivityTime: '2026-01-01T00:02:00.000Z',
      isCliPanel: true,
      isCliReady: true,
      agentType: 'codex',
    });
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id,
      timeoutMs: 10,
    }]);

    expect(result).toMatchObject({
      ok: false,
      condition: 'ready',
      matched: false,
      timedOut: false,
      blocked: {
        kind: 'codex-update',
        suggestedCommand: `runpane panels submit --panel ${terminalPanel.id} --text "2" --yes --json`,
      },
    });
  });

  it('reports a trust prompt as blocked before the published agent status catches up', async () => {
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(
      'Folder access\n\n› 1. Trust and continue\n  2. Quit\n\n  enter continue · esc quit\n',
      'active',
    ));
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id,
      condition: 'ready',
      timeoutMs: 10,
    }]);

    expect(result).toMatchObject({
      ok: false,
      condition: 'ready',
      matched: false,
      timedOut: false,
      blocked: { kind: 'first-run-dialog' },
    });
  });

  it('does not report an agent ready before its composer is on screen', async () => {
    // Real Codex 0.156.1 boot frame, drawn about half a second before its trust prompt.
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(
      '╭───────────────────────────────────────╮\n│ >_ OpenAI Codex (v0.156.1)            │\n│                                       │\n│ model:     loading   /model to change │\n│ directory: loading                    │\n╰───────────────────────────────────────╯\n› Ask Codex to do anything\n',
      'active',
    ));
    const registry = createRegistry();

    const result = await registry.invoke('runpane:panels:wait', [{
      panelId: terminalPanel.id,
      condition: 'ready',
      timeoutMs: 10,
      intervalMs: 5,
    }]);

    expect(result).toMatchObject({ ok: false, matched: false, timedOut: true });
  });

  describe('ready for a launched tool command', () => {
    const rule = '─'.repeat(40);
    const claudeScreen = `${rule}\n❯ \n${rule}\n  ⏵⏵ bypass permissions on\n`;
    const wrapperPanel: ToolPanel = {
      ...terminalPanel,
      title: 'Terminal',
      state: { isActive: true, customState: { initialCommand: 'agent-farm run greenfield/planner:opus', launchCommand: 'agent-farm run greenfield/planner:opus' } },
    };
    // `isCliPanel: false` is a wrapper launch on main; `true` with no agent is the Agent Farm resume build.
    const wrapperSnapshot = (text: string, isCliPanel: boolean, agentType?: 'claude' | 'codex') => ({
      ...terminalSnapshot(text, 'idle'),
      isCliPanel: isCliPanel || Boolean(agentType),
      isCliReady: isCliPanel || Boolean(agentType),
      agentType,
    });

    beforeEach(() => {
      vi.mocked(panelManager.getPanel).mockImplementation(panelId => (panelId === wrapperPanel.id ? wrapperPanel : undefined));
    });

    it.each([false, true])('is not ready while the wrapper has shown no supported agent (CLI panel: %s)', async (isCliPanel) => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(wrapperSnapshot('Building agent bundle...\n', isCliPanel));
      const result = await createRegistry().invoke('runpane:panels:wait', [{
        panelId: wrapperPanel.id, condition: 'ready', timeoutMs: 20, intervalMs: 5,
      }]);
      expect(result).toMatchObject({
        ok: false, matched: false, timedOut: true,
        reason: { code: 'no-agent-detected', message: expect.stringContaining('no supported agent') },
      });
    });

    it('becomes ready only once the detected agent shows its composer', async () => {
      const frames = [
        wrapperSnapshot('Building agent bundle...\n', false),
        wrapperSnapshot('Building agent bundle...\n', false),
        wrapperSnapshot(`${rule}\n`, false, 'claude'),
        wrapperSnapshot(claudeScreen, false, 'claude'),
      ];
      let poll = 0;
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => frames[Math.min(poll++, frames.length - 1)]);
      const result = await createRegistry().invoke('runpane:panels:wait', [{
        panelId: wrapperPanel.id, condition: 'ready', timeoutMs: 1_000, intervalMs: 1,
      }]);
      expect(result).toMatchObject({ ok: true, matched: true, state: { agentType: 'claude' } });
      // Two wrapper frames, one detected frame without a composer, then two composer polls to confirm.
      expect(poll).toBeGreaterThanOrEqual(frames.length + 1);
    });

    it('says the agent is up but its composer is not when it times out after detection', async () => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(wrapperSnapshot('✻ Loading\n', false, 'claude'));
      const result = await createRegistry().invoke('runpane:panels:wait', [{
        panelId: wrapperPanel.id, condition: 'ready', timeoutMs: 20, intervalMs: 5,
      }]);
      expect(result).toMatchObject({ ok: false, timedOut: true, reason: { code: 'agent-not-ready' } });
    });

    it('fails fast when the launch command exits back to the shell', async () => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(wrapperSnapshot('~/repo % true\n~/repo % \n', false));
      vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockResolvedValue(true);
      const result = await createRegistry().invoke('runpane:panels:wait', [{
        panelId: wrapperPanel.id, condition: 'ready', timeoutMs: 30_000, intervalMs: 5,
      }]);
      expect(result).toMatchObject({
        ok: false, matched: false, timedOut: false,
        reason: { code: 'command-exited', message: expect.stringContaining('exited') },
      });
    });

    const agentFarmTrust = [
      'Repository workspace: /repo/.agent-farm/workspace.yaml',
      'Approve these connections, telemetry settings, and full instructions:',
      '{ "name": "repo" }',
      'Trust this repository workspace? [y/N] ',
    ].join('\n');

    it.each([undefined, 'claude'] as const)('reports Agent Farm\'s workspace trust prompt with its text (declared agent: %s)', async (agentType) => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({ ...wrapperSnapshot(agentFarmTrust, Boolean(agentType)), agentType });
      const result = await createRegistry().invoke('runpane:panels:wait', [{
        panelId: wrapperPanel.id, condition: 'ready', timeoutMs: 1_000, intervalMs: 5,
      }]);
      expect(result).toMatchObject({
        ok: false, timedOut: false,
        blocked: {
          kind: 'first-run-dialog',
          message: expect.stringContaining('Trust this repository workspace? [y/N]'),
          // Trust is the person's decision: Pane points at the screen, never at a "y".
          suggestedCommand: `runpane panels screen --panel ${wrapperPanel.id} --limit 80 --json`,
        },
      });
      // SAFETY: panels:wait resolves to a RunpanePanelWaitResult.
      expect((result as { blocked: { message: string } }).blocked.message).toContain('agent-farm workspace trust');
    });

    it('reports a shell-stage [y/N] prompt before a declared agent is on screen, with the prompt text', async () => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
        wrapperSnapshot('Installing hooks...\nOverwrite existing settings? [y/N] ', true, 'claude'),
      );
      expect(await createRegistry().invoke('runpane:panels:wait', [{
        panelId: wrapperPanel.id, condition: 'ready', timeoutMs: 1_000, intervalMs: 5,
      }])).toMatchObject({
        ok: false, timedOut: false,
        blocked: { kind: 'agent-prompt', message: expect.stringContaining('Overwrite existing settings? [y/N]') },
      });
    });

    it('keeps a declared agent ready when its own screen ends in a question', async () => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
        wrapperSnapshot(`Would you like me to continue?\n${claudeScreen}`, true, 'claude'),
      );
      expect(await createRegistry().invoke('runpane:panels:wait', [{
        panelId: wrapperPanel.id, condition: 'ready', timeoutMs: 1_000, intervalMs: 1,
      }])).toMatchObject({ ok: true });
    });

    it('keeps a plain terminal without a launch command ready once it exists', async () => {
      vi.mocked(panelManager.getPanel).mockReturnValue({ ...wrapperPanel, state: { isActive: true, customState: {} } });
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(wrapperSnapshot('~/repo % \n', false));
      expect(await createRegistry().invoke('runpane:panels:wait', [{
        panelId: wrapperPanel.id, condition: 'ready', timeoutMs: 20, intervalMs: 5,
      }])).toMatchObject({ ok: true, matched: true });
    });
  });

  it('diagnoses built-in agents through the Pane project context', async () => {
    const lookupCommand = process.platform === 'win32' ? 'where $PATH:codex' : 'command -v codex';
    const executablePath = process.platform === 'win32'
      ? 'C:\\Users\\user\\AppData\\Roaming\\npm\\codex.cmd'
      : '/home/user/.local/bin/codex';
    const execAsync = vi.fn(async (command: string) => {
      if (command === lookupCommand) {
        return { stdout: `${executablePath}\n`, stderr: '' };
      }
      if (command === 'codex --version') {
        return { stdout: 'codex 0.141.0\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    });
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      sessionManager: {
        ...createServices().sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({
          commandRunner: {
            wslContext: null,
            execAsync,
          },
        })),
      } as never,
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:agents:doctor', [{
      agent: 'codex',
      repo: 'active',
    }]);

    expect(execAsync).toHaveBeenCalledWith(lookupCommand, project.path, expect.objectContaining({
      timeout: 5000,
      silent: true,
    }));
    expect(result).toMatchObject({
      ok: true,
      agent: 'codex',
      available: true,
      executablePath,
      version: 'codex 0.141.0',
      repo: {
        id: project.id,
        name: project.name,
      },
    });
  });

  it('reports OpenCode unavailable without attempting a session capability probe', async () => {
    const lookupCommand = process.platform === 'win32' ? 'where $PATH:opencode' : 'command -v opencode';
    const execAsync = vi.fn(async () => ({ stdout: '', stderr: '' }));
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture replaces only the command-runner seam used by the doctor unit.
      sessionManager: {
        ...base.sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({ commandRunner: { wslContext: null, execAsync } })),
      } as never,
    });

    const result = await createRegistry(services).invoke('runpane:agents:doctor', [{ agent: 'opencode', repo: 'active' }]);

    expect(execAsync).toHaveBeenCalledWith(lookupCommand, project.path, expect.objectContaining({ timeout: 5000, silent: true }));
    expect(execAsync.mock.calls.some(([command]) => command.includes('--help'))).toBe(false);
    expect(result).toMatchObject({ ok: false, available: false, agent: 'opencode' });
  });

  it('probes the resolved OpenCode executable path on POSIX, including spaces', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const executablePath = '/opt/Open Code/bin/opencode';
    const helpCommand = "'/opt/Open Code/bin/opencode' --help";
    const execAsync = vi.fn(async (command: string) => {
      if (command === 'command -v opencode') return { stdout: `${executablePath}\n`, stderr: '' };
      if (command === 'opencode --version') return { stdout: '2.0.19\n', stderr: '' };
      if (command === helpCommand) return { stdout: 'Usage: opencode [flags]\n  --session, -s string\n', stderr: '' };
      return { stdout: '', stderr: '' };
    });
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture replaces only the command-runner seam used by the doctor unit.
      sessionManager: {
        ...base.sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({ commandRunner: { wslContext: null, execAsync } })),
      } as never,
    });

    try {
      const result = await createRegistry(services).invoke('runpane:agents:doctor', [{ agent: 'opencode', repo: 'active' }]);

      expect(execAsync).toHaveBeenCalledWith(helpCommand, project.path, expect.objectContaining({ timeout: 5000, silent: true }));
      expect(execAsync.mock.calls.every(([command]) => !command.includes('--continue'))).toBe(true);
      expect(result).toMatchObject({
        ok: true,
        available: true,
        environment: 'linux',
        executablePath,
        version: '2.0.19',
        checks: expect.arrayContaining([
          expect.objectContaining({ name: 'session-capability', ok: true }),
        ]),
      });
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    }
  });

  it('probes the resolved OpenCode executable path on Windows, including spaces', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const executablePath = 'C:\\Program Files\\OpenCode\\opencode.cmd';
    const helpCommand = '"C:\\Program Files\\OpenCode\\opencode.cmd" --help';
    const execAsync = vi.fn(async (command: string) => {
      if (command === 'where $PATH:opencode') return { stdout: `${executablePath}\r\n`, stderr: '' };
      if (command === 'opencode --version') return { stdout: '2.0.19\r\n', stderr: '' };
      if (command === helpCommand) return { stdout: '  --session, -s string\r\n', stderr: '' };
      return { stdout: '', stderr: '' };
    });
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture replaces only the command-runner seam used by the doctor unit.
      sessionManager: {
        ...base.sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({ commandRunner: { wslContext: null, execAsync } })),
      } as never,
    });

    try {
      const result = await createRegistry(services).invoke('runpane:agents:doctor', [{ agent: 'opencode', repo: 'active' }]);

      expect(execAsync).toHaveBeenCalledWith(helpCommand, project.path, expect.objectContaining({ timeout: 5000, silent: true }));
      expect(result).toMatchObject({ ok: true, available: true, environment: 'windows', executablePath });
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    }
  });

  it.each([
    ['continue and short alias only', 'Usage\n  --continue, -c\n  -s string\n'],
    ['session-id lookalike', 'Usage\n  --session-id string\n'],
    ['prose mention', 'Use --session to reconnect when supported.\n'],
  ])('rejects OpenCode help with %s', async (_caseName, help) => {
    const lookupCommand = process.platform === 'win32' ? 'where $PATH:opencode' : 'command -v opencode';
    const executablePath = process.platform === 'win32' ? 'C:\\Tools\\opencode.cmd' : '/usr/local/bin/opencode';
    const helpCommand = process.platform === 'win32'
      ? '"C:\\Tools\\opencode.cmd" --help'
      : "'/usr/local/bin/opencode' --help";
    const execAsync = vi.fn(async (command: string) => {
      if (command === lookupCommand) return { stdout: `${executablePath}\n`, stderr: '' };
      if (command === 'opencode --version') return { stdout: '2.0.18\n', stderr: '' };
      if (command === helpCommand) return { stdout: help, stderr: '' };
      return { stdout: '', stderr: '' };
    });
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture replaces only the command-runner seam used by the doctor unit.
      sessionManager: {
        ...base.sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({ commandRunner: { wslContext: null, execAsync } })),
      } as never,
    });

    const result = await createRegistry(services).invoke('runpane:agents:doctor', [{ agent: 'opencode', repo: 'active' }]);

    expect(result).toMatchObject({
      ok: false,
      available: true,
      checks: expect.arrayContaining([
        expect.objectContaining({
          name: 'session-capability',
          ok: false,
          message: expect.stringMatching(/upgrade.*--session/i),
        }),
      ]),
    });
    expect(execAsync.mock.calls.every(([command]) => !command.includes('--continue'))).toBe(true);
  });

  it.each([
    // Lines copied from `pi --help`: 1.5.0 lists --session-id; 0.73.1 (the deprecated package) does not.
    ['1.5.0', '  --session <path|id>            Open a session by file path or full/partial ID\n  --session-id <id>              Use the current directory\'s existing session with the ID, creating it otherwise\n', true],
    ['0.73.1', '  --session <path|id>            Use specific session file or partial UUID\n  --no-session                   Don\'t save session (ephemeral)\n', false],
  ])('checks that pi %s can open a session by --session-id', async (version, help, supported) => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const executablePath = '/opt/homebrew/bin/pi';
    const execAsync = vi.fn(async (command: string) => {
      if (command === 'command -v pi') return { stdout: `${executablePath}\n`, stderr: '' };
      if (command === 'pi --version') return { stdout: `${version}\n`, stderr: '' };
      if (command === "'/opt/homebrew/bin/pi' --help") return { stdout: help, stderr: '' };
      return { stdout: '', stderr: '' };
    });
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture replaces only the command-runner seam used by the doctor unit.
      sessionManager: {
        ...base.sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({ commandRunner: { wslContext: null, execAsync } })),
      } as never,
    });

    try {
      const result = await createRegistry(services).invoke('runpane:agents:doctor', [{ agent: 'pi', repo: 'active' }]);

      expect(result).toMatchObject({
        ok: supported,
        available: true,
        agent: 'pi',
        command: 'pi',
        version,
        checks: expect.arrayContaining([
          expect.objectContaining({
            name: 'session-capability',
            ok: supported,
            message: supported ? expect.stringContaining('--session-id') : expect.stringMatching(/upgrade pi to 0\.76\.0/i),
          }),
        ]),
      });
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    }
  });

  it('finds Antigravity at $HOME/.local/bin/agy and checks --conversation in --help', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    const fallbackExecutable = '/Users/dev/.local/bin/agy';
    const execAsync = vi.fn(async (command: string) => {
      if (command === 'command -v agy') throw new Error('not found');
      if (command === 'command -v "$HOME/.local/bin/agy"') return { stdout: `${fallbackExecutable}\n`, stderr: '' };
      if (command === '"$HOME/.local/bin/agy" --version') return { stdout: '1.5.18\n', stderr: '' };
      if (command === `'${fallbackExecutable}' --help`) {
        return { stdout: '', stderr: '  --conversation                  Resume a previous conversation by ID\n' };
      }
      return { stdout: '', stderr: '' };
    });
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture replaces only the command-runner seam used by the doctor unit.
      sessionManager: {
        ...base.sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({ commandRunner: { wslContext: null, execAsync } })),
      } as never,
    });

    try {
      const result = await createRegistry(services).invoke('runpane:agents:doctor', [{ agent: 'agy', repo: 'active' }]);
      expect(result).toMatchObject({
        ok: true,
        available: true,
        agent: 'agy',
        command: 'agy --dangerously-skip-permissions',
        executablePath: fallbackExecutable,
        version: '1.5.18',
        checks: expect.arrayContaining([
          expect.objectContaining({ name: 'executable-fallback', ok: true }),
          expect.objectContaining({ name: 'session-capability', ok: true, message: expect.stringContaining('--conversation') }),
        ]),
      });
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    }
  });

  it('probes OpenCode through the WSL project command runner context', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const wslProject = { ...project, wsl_enabled: true, wsl_distribution: 'Ubuntu' };
    const executablePath = '/home/user/Open Code/bin/opencode';
    const helpCommand = "'/home/user/Open Code/bin/opencode' --help";
    const execAsync = vi.fn(async (command: string) => {
      if (command === 'command -v opencode') return { stdout: `${executablePath}\n`, stderr: '' };
      if (command === 'opencode --version') return { stdout: '2.0.19\n', stderr: '' };
      if (command === helpCommand) return { stdout: '', stderr: '--session, -s string\n' };
      return { stdout: '', stderr: '' };
    });
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture replaces only the project lookup seam used by the doctor unit.
      databaseService: { ...base.databaseService, getAllProjects: vi.fn(() => [wslProject]) } as never,
      // SAFETY: This test fixture replaces only the command-runner seam used by the doctor unit.
      sessionManager: {
        ...base.sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({
          commandRunner: {
            wslContext: { enabled: true, distribution: 'Ubuntu', linuxPath: project.path },
            execAsync,
          },
        })),
      } as never,
    });

    try {
      const result = await createRegistry(services).invoke('runpane:agents:doctor', [{ agent: 'opencode', repo: 'active' }]);

      expect(result).toMatchObject({ ok: true, available: true, environment: 'wsl', executablePath });
      expect(execAsync).toHaveBeenCalledWith(helpCommand, project.path, expect.objectContaining({ timeout: 5000, silent: true }));
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    }
  });

  // The ~/.local/bin fallback is POSIX-only; on a win32 host the doctor gates cursor out entirely.
  it.skipIf(process.platform === 'win32')('diagnoses cursor through the ~/.local/bin fallback when PATH misses it', async () => {
    const fallbackLookup = 'command -v "$HOME/.local/bin/cursor-agent"';
    const execAsync = vi.fn(async (command: string) => {
      if (command === 'command -v cursor-agent') {
        return { stdout: '', stderr: '' };
      }
      if (command === fallbackLookup) {
        return { stdout: '/home/user/.local/bin/cursor-agent\n', stderr: '' };
      }
      if (command === '"$HOME/.local/bin/cursor-agent" --version') {
        return { stdout: '2026.08.11-e8db854\n', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    });
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      sessionManager: {
        ...createServices().sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({
          commandRunner: {
            wslContext: null,
            execAsync,
          },
        })),
      } as never,
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:agents:doctor', [{
      agent: 'cursor',
      repo: 'active',
    }]);

    expect(execAsync).toHaveBeenCalledWith(fallbackLookup, project.path, expect.objectContaining({
      timeout: 5000,
      silent: true,
    }));
    expect(result).toMatchObject({
      ok: true,
      agent: 'cursor',
      available: true,
      executablePath: '/home/user/.local/bin/cursor-agent',
      version: '2026.08.11-e8db854',
    });
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    expect((result as { warnings?: string[] }).warnings?.some((w) => w.includes('PATH'))).toBe(true);
  });

  it('finds cursor installed inside a WSL repo environment', async () => {
    const execAsync = vi.fn(async (command: string) => command.includes('--version')
      ? { stdout: '2026.08.11-e8db854\n', stderr: '' }
      : { stdout: '/home/user/.local/bin/cursor-agent\n', stderr: '' });
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      databaseService: {
      getDb: memoryDatabase,
        ...base.databaseService,
        getAllProjects: vi.fn(() => [{ ...project, wsl_enabled: true, wsl_distribution: 'Ubuntu' }]),
      } as never,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      sessionManager: {
        ...base.sessionManager,
        getProjectContextByProjectId: vi.fn(() => ({
          commandRunner: {
            wslContext: null,
            execAsync,
          },
        })),
      } as never,
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:agents:doctor', [{
      agent: 'cursor',
      repo: 'active',
    }]);

    expect(result).toMatchObject({
      ok: true,
      agent: 'cursor',
      environment: 'wsl',
      available: true,
      executablePath: '/home/user/.local/bin/cursor-agent',
      version: '2026.08.11-e8db854',
    });
    expect(execAsync).toHaveBeenCalledWith('command -v cursor-agent', project.path, expect.any(Object));
  });

  it('allows cursor pane creation for WSL repos', async () => {
    const wslProject = { ...project, wsl_enabled: true, wsl_distribution: 'Ubuntu' };
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      databaseService: {
      getDb: memoryDatabase,
        ...base.databaseService,
        getAllProjects: vi.fn(() => [wslProject]),
      } as never,
    });

    const result = await createRegistry(services).invoke('runpane:panes:create', [{
      repo: 'active',
      dryRun: true,
      panes: [{ name: 'cursor-wsl', tool: { agent: 'cursor' } }],
    }]);

    expect(result).toMatchObject({
      ok: true,
      items: [{
        ok: true,
        tool: {
          title: 'Cursor',
          command: 'cursor-agent --force --trust',
          agent: 'cursor',
        },
      }],
    });
    expect(services.taskQueue?.createSessionAndWait).not.toHaveBeenCalled();
  });

  it.each(['bash -lc "opencode --auto"', 'env -- opencode --auto'])(
    'rejects unsupported native OpenCode argv at the RunPane boundary before panel allocation: %s', async (command) => {
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      const registry = createRegistry(createServices());
      await expect(registry.invoke('runpane:panels:create', [{
        paneId: session.id, tool: { command, agentType: 'opencode' },
      }])).rejects.toThrow(/unsupported.*wrapper/i);
      expect(panelManager.createPanel).not.toHaveBeenCalled();
      expect(terminalPanelManager.initializeTerminal).not.toHaveBeenCalled();
      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    },
  );

  it('allows cursor panel creation for WSL repos', async () => {
    const wslProject = { ...project, wsl_enabled: true, wsl_distribution: 'Ubuntu' };
    const base = createServices();
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      sessionManager: {
        ...base.sessionManager,
        getProjectForSession: vi.fn(() => wslProject),
        getProjectContext: vi.fn(() => ({
          commandRunner: {
            wslContext: {
              enabled: true,
              distribution: 'Ubuntu',
              linuxPath: session.worktreePath,
            },
          },
        })),
      } as never,
    });

    vi.mocked(panelManager.createPanel).mockResolvedValue({
      ...terminalPanel,
      title: 'Cursor',
      state: { isActive: false },
    });

    const result = await createRegistry(services).invoke('runpane:panels:create', [{
      paneId: session.id,
      tool: { agent: 'cursor' },
    }]);

    expect(result).toMatchObject({
      ok: true,
      paneId: session.id,
      panelId: terminalPanel.id,
      tool: {
        title: 'Cursor',
        command: 'cursor-agent --force --trust',
        agent: 'cursor',
      },
    });
    expect(panelManager.createPanel).toHaveBeenCalled();
    expect(terminalPanelManager.initializeTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ id: terminalPanel.id }),
      session.worktreePath,
      expect.objectContaining({ enabled: true, distribution: 'Ubuntu' }),
    );
  });

  it('creates a session, terminal panel, and initial-input state', async () => {
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    vi.mocked(panelManager.createPanel).mockResolvedValue({
      id: 'panel-1',
      sessionId: session.id,
      type: 'terminal',
      title: 'Codex',
      state: {},
      metadata: {},
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as never);

    const associate = vi.fn(async () => ({}));
    // SAFETY: The handler only calls associate on the Sessions manager.
    const services = createServices({ orchestrationSessionManager: { associate, approvalSession: () => undefined } as never });
    vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async () => {
      expect(associate).toHaveBeenCalledWith({ sessionId: 'orchestrator-1' }, { paneId: session.id });
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panes:create', [{
      repo: { id: project.id },
      timeoutMs: 1234,
      associateSession: 'orchestrator-1',
      panes: [{
        name: 'issue-252',
        worktreeName: 'issue-252-worktree',
        baseBranch: 'main',
        tool: {
          agent: 'codex',
          title: 'Issue 252',
          initialInput: '$discussion https://github.com/dcouple/Pane/issues/252',
        },
      }],
    }]);

    expect(services.taskQueue?.createSessionAndWait).toHaveBeenCalledWith({
      prompt: '',
      worktreeTemplate: 'issue-252-worktree',
      projectId: project.id,
      baseBranch: 'main',
      toolType: 'none',
      startPinned: true,
      activateOnCreate: false,
    }, expect.objectContaining({ timeoutMs: 1234 }));
    expect(panelManager.createPanel).toHaveBeenCalledWith({
      sessionId: session.id,
      type: 'terminal',
      title: 'Issue 252',
      initialState: {
        initialCommand: agentTerminalCommand('codex'),
        initialInput: '$discussion https://github.com/dcouple/Pane/issues/252',
        initialInputMode: 'argument',
        initialInputSubmitStrategy: 'enter',
        agentType: 'codex',
        launchCommand: agentTerminalCommand('codex'),
        isCliPanel: true,
      },
      activate: false,
    });
    expect(terminalPanelManager.initializeTerminal).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'panel-1' }),
      session.worktreePath,
      null,
    );
    expect(result).toMatchObject({
      ok: true,
      items: [{
        ok: true,
        sessionId: session.id,
        panelId: 'panel-1',
        worktreePath: session.worktreePath,
        active: false,
        focused: false,
        association: { sessionId: 'orchestrator-1', ok: true },
        initialInput: { delivered: false, verifiedSubmitted: false, delivery: { state: 'unknown', evidence: 'argv' } },
        nextCommand: 'runpane panels wait --panel panel-1 --for ready --timeout-ms 30000 --json',
      }],
    });
  });

  it("joins a Pane created from a tab in a Session's Pane to that Session, unless noAssociate", async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
    vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);
    const callerTab = { ...terminalPanel, id: 'worker-tab', sessionId: 'worker-pane' };
    vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) => (panelId === callerTab.id ? callerTab : undefined));
    const associate = vi.fn(async () => ({}));
    const approvalSession = vi.fn((paneId: string) => (paneId === 'worker-pane' ? { id: 'session-a' } : undefined));
    // SAFETY: The handler only calls associate and approvalSession on the Sessions manager.
    const registry = createRegistry(createServices({ orchestrationSessionManager: { associate, approvalSession } as never }));
    const request = { repo: { id: project.id }, callerPanelId: callerTab.id, panes: [{ name: 'csv-export', tool: { agent: 'codex' } }] };

    const joined = await registry.invoke('runpane:panes:create', [request]);
    expect(approvalSession).toHaveBeenCalledWith('worker-pane', 'worker-tab');
    expect(associate).toHaveBeenCalledWith({ sessionId: 'session-a' }, { paneId: session.id });
    expect(joined).toMatchObject({ items: [{ ok: true, association: { sessionId: 'session-a', ok: true } }] });

    associate.mockClear();
    const optedOut = await registry.invoke('runpane:panes:create', [{ ...request, noAssociate: true }]);
    expect(associate).not.toHaveBeenCalled();
    expect(optedOut).toMatchObject({ items: [expect.not.objectContaining({ association: expect.anything() })] });
  });

  describe('from a Session whose group names its projects', () => {
    const at = '2026-12-21T00:00:00.000Z';
    const inOwnTab = { paneId: 'lead-pane', panelId: 'lead-tab' };
    const inWorkerTab = { paneId: 'worker-pane', panelId: 'worker-tab' };
    const panes = { create: [{ name: 'fix', tool: { agent: 'codex' } }], adopt: [{ path: '/repo/fix', name: 'fix', tool: { agent: 'codex' } }] };
    const paneDir = () => process.env.PANE_DIR!;
    let projects: Project[];
    let groupId: string;
    let groupsOn: boolean;

    const saveSession = (group: string | undefined) => fs.writeFileSync(path.join(paneDir(), 'orchestration-sessions.json'), JSON.stringify({ version: 1, sessions: [{
      id: 's-1', name: 'Checkout', agent: 'claude', internalSessionId: 'lead-pane', panelIds: { claude: 'lead-tab' }, goal: '', context: '', decisions: [], blockers: [], nextAction: '', evidence: [], outputs: [],
      associations: [{ paneId: 'worker-pane', panelIds: [], attachedAt: at }], activity: [], revision: 1, createdAt: at, updatedAt: at, groupId: group,
    }] }));

    beforeEach(() => {
      projects = ['shop', 'blog'].map((name, index) => {
        const folder = createTempGitRepo(name);
        execFileSync('git', ['remote', 'add', 'origin', `https://example.invalid/acme/${name}.git`], { cwd: folder });
        return { ...project, id: index + 1, name, path: folder };
      });
      const groups = sessionGroupStore(paneDir());
      const config = new RealConfigManager().getConfig();
      setPaneRuntime({
        eventSink: { send: () => undefined }, getConfigManager: () => configStub({ getConfig: () => ({ ...config, sessionGroupsEnabled: groupsOn }) }),
        getPtyHostRuntime: () => null, getWebviewContextMap: () => new Map(),
      });
      groupsOn = true;
      groupId = groups.create({ name: 'Client' }).id;
      groups.update(groupId, { projects: [{ key: 'example.invalid/acme/shop', name: 'shop' }] });
      saveSession(groupId);
    });
    afterEach(() => {
      sessionGroupStore(paneDir()).delete(groupId);
      resetPaneRuntimeForTests();
      fs.rmSync(path.join(paneDir(), 'orchestration-sessions.json'), { force: true });
    });

    const ask = (way: 'create' | 'adopt', repo: string, caller: PaneDaemonCaller | undefined, extra: Partial<RunpanePaneCreateRequest> = {}) => {
      const services = createServices();
      // SAFETY: the double's own database service, with two projects.
      const registry = createRegistry({ ...services, databaseService: { ...services.databaseService, getAllProjects: () => projects } as never });
      return registry.invokeConnected(`runpane:panes:${way}`, [{ repo: { name: repo }, panes: panes[way], dryRun: true, ...extra }], new AbortController().signal, caller);
    };
    const refused = { code: 'PROJECT_NOT_IN_GROUP', message: expect.stringContaining('Sessions in the Client group start work only in these projects: shop. blog isn\'t one of them'), next: expect.stringContaining('ask the person to add blog on the Client group\'s page > Permissions') };

    it.each(['create', 'adopt'] as const)('refuses panes %s in another project to its lead, its workers and whoever names the Session, and makes nothing', async (way) => {
      for (const [caller, extra] of [
        [inOwnTab, {}], [inWorkerTab, {}], [inOwnTab, { noAssociate: true }], [inOwnTab, { dryRun: false }],
        [undefined, { associateSession: 's-1' }], [{ paneId: 'elsewhere', panelId: 'other-tab' }, { associateSession: 's-1' }],
      ] as const) await expect(ask(way, 'blog', caller, extra)).rejects.toMatchObject(refused);
      expect(panelManager.createPanel).not.toHaveBeenCalled();

      await expect(ask(way, 'shop', inOwnTab)).resolves.toMatchObject({ repo: { name: 'shop' } });
      await expect(ask(way, 'blog', { paneId: 'elsewhere', panelId: 'other-tab' })).resolves.toMatchObject({ repo: { name: 'blog' } });
      await expect(ask(way, 'blog', undefined)).resolves.toMatchObject({ repo: { name: 'blog' } });
    });

    it('follows the Session into and out of a group, and the group\'s own change', async () => {
      saveSession(undefined);
      await expect(ask('create', 'blog', inOwnTab)).resolves.toMatchObject({ ok: true });
      saveSession(groupId);
      await expect(ask('create', 'blog', inOwnTab)).rejects.toMatchObject(refused);
      sessionGroupStore(paneDir()).update(groupId, { projects: null });
      await expect(ask('create', 'blog', inOwnTab)).resolves.toMatchObject({ ok: true });
    });

    it('says to turn Session Groups on first while the page it sends the person to is hidden', async () => {
      const off = 'first turn on Settings > Advanced > Experimental > Session Groups';
      await expect(ask('create', 'blog', inOwnTab)).rejects.toMatchObject({ next: expect.not.stringContaining(off) });
      groupsOn = false;
      await expect(ask('create', 'blog', inOwnTab)).rejects.toMatchObject({ next: expect.stringContaining(off) });
    });

    describe('in a Pane that is already there', () => {
      const fromElsewhere = { paneId: 'their-pane', panelId: 'their-tab' };
      const limit = (...paneIds: string[]) => ({ group: 'Client', projects: [{ key: 'example.invalid/acme/shop', name: 'shop' }], panes: paneIds });
      /** `paneId` is a Pane in the project called `repo`, on its branch `there`. */
      function placed(repo: string, paneId: string) {
        const at = projects.find(item => item.name === repo)!;
        const pane = { ...session, id: paneId, projectId: at.id };
        const services = createServices();
        const associate = vi.fn(async () => ({}));
        const worktree = createTempGitRepo('there');
        // SAFETY: only what a new tab and `runpane start` read of the database, the Panes and the Session.
        return { associate, services: {
          ...services,
          databaseService: { ...services.databaseService, getAllProjects: () => projects, getAllSessions: () => [{ id: paneId, name: 'There', worktree_path: worktree }] },
          sessionManager: { ...services.sessionManager, getSession: () => pane, getProjectForSession: () => at, getProjectContextByProjectId: () => ({ commandRunner: new CommandRunner(at), pathResolver: new PathResolver(at) }) },
          worktreeManager: { ...services.worktreeManager, listWorktrees: async () => [{ path: worktree, branch: 'there' }] },
          orchestrationSessionManager: { associate, approvalSession: () => undefined, get: async () => ({ id: 's-1', associations: [] }) },
        } as never };
      }
      const openTab = (repo: string, paneId: string, caller: PaneDaemonCaller | undefined, extra: Partial<RunpanePanelCreateRequest> = {}) => {
        vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
        vi.mocked(terminalPanelManager.initializeTerminal).mockResolvedValue(undefined);
        return createRegistry(placed(repo, paneId).services).invokeConnected('runpane:panels:create', [{ paneId, tool: { agent: 'codex' }, ...extra }], new AbortController().signal, caller);
      };

      it('refuses a new tab in another project\'s Pane, unless the Session already has that Pane', async () => {
        for (const caller of [inOwnTab, inWorkerTab]) await expect(openTab('blog', 'blog-pane', caller)).rejects.toMatchObject(refused);
        await expect(openTab('blog', 'blog-pane', inOwnTab, { type: 'chat', chat: { agent: 'claude' }, tool: undefined })).rejects.toMatchObject(refused);
        await expect(openTab('blog', 'blog-pane', fromElsewhere, { projectLimit: limit('worker-pane') })).rejects.toMatchObject(refused);
        expect(panelManager.createPanel).not.toHaveBeenCalled();

        await expect(openTab('blog', 'worker-pane', inOwnTab)).resolves.toMatchObject({ paneId: 'worker-pane' });
        await expect(openTab('blog', 'blog-pane', fromElsewhere, { projectLimit: limit('blog-pane') })).resolves.toMatchObject({ paneId: 'blog-pane' });
        await expect(openTab('shop', 'shop-pane', inOwnTab)).resolves.toMatchObject({ paneId: 'shop-pane' });
        await expect(openTab('blog', 'blog-pane', undefined)).resolves.toMatchObject({ paneId: 'blog-pane' });
      });

      it('refuses to add another project\'s Pane to the Session, by its own agents or by name', async () => {
        const add = (repo: string, paneId: string, caller: PaneDaemonCaller | undefined) => {
          const { services, associate } = placed(repo, paneId);
          return { associate, added: createRegistry(services).invokeConnected('runpane:sessions:associate', [{ selector: { sessionId: 's-1' }, association: { paneId } }], new AbortController().signal, caller) };
        };
        for (const caller of [inOwnTab, inWorkerTab, undefined]) {
          const { associate, added } = add('blog', 'blog-pane', caller);
          await expect(added).rejects.toMatchObject(refused);
          expect(associate).not.toHaveBeenCalled();
        }
        await expect(add('shop', 'shop-pane', inOwnTab).added).resolves.toMatchObject({ ok: true });
        await expect(add('blog', 'worker-pane', inOwnTab).added).resolves.toMatchObject({ ok: true });

        // Pane's own window.
        const { services, associate } = placed('blog', 'blog-pane');
        const window = new PaneCommandRegistry();
        // SAFETY: the channels are only registered here, not bound to Electron.
        registerOrchestrationSessionHandlers({ handle: () => undefined } as never, services, window);
        await expect(window.invoke('orchestration-sessions:associate', [{ sessionId: 's-1' }, { paneId: 'blog-pane' }])).resolves.toMatchObject({ success: true });
        expect(associate).toHaveBeenCalledOnce();
      });

      it('refuses a worker there before the Pane joins the Session, here and from another computer', async () => {
        for (const [caller, extra] of [[inOwnTab, { associateSession: 's-1' }], [fromElsewhere, { projectLimit: limit() }]] as const) {
          const { services, associate } = placed('blog', 'blog-pane');
          await expect(createRegistry(services).invokeConnected('runpane:workers:start', [{ name: 'fix', repo: 'blog', branch: 'there', tool: { command: 'git' }, ...extra }], new AbortController().signal, caller)).rejects.toMatchObject(refused);
          expect(associate).not.toHaveBeenCalled();
        }
        expect(panelManager.createPanel).not.toHaveBeenCalled();
      }, 15000);
    });

    it('tells a tab its group\'s projects, and keeps to the ones another computer sends along', async () => {
      const limit = { group: 'Client', projects: [{ key: 'example.invalid/acme/shop', name: 'shop' }], panes: ['lead-pane', 'worker-pane'] };
      const askLimit = (caller: PaneDaemonCaller) => createRegistry().invokeConnected('runpane:sessions:project-limit', [{}], new AbortController().signal, caller);
      expect(await askLimit(inWorkerTab)).toEqual({ ok: true, limit });
      expect(await askLimit({ paneId: 'elsewhere', panelId: 'other-tab' })).toEqual({ ok: true, limit: undefined });

      const fromElsewhere = { paneId: 'their-pane', panelId: 'their-tab' };
      for (const way of ['create', 'adopt'] as const) {
        await expect(ask(way, 'blog', fromElsewhere, { projectLimit: limit })).rejects.toMatchObject(refused);
        await expect(ask(way, 'shop', fromElsewhere, { projectLimit: limit })).resolves.toMatchObject({ repo: { name: 'shop' } });
      }
    });
  });

  describe('panes create --branch', () => {
    function branchServices(existingBranches: string[] = [], paneRows: Array<{ id: string; name: string; worktree_path: string }> = []): AppServices {
      const repoPath = createTempGitRepo('branch-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['branch', 'release/foo'], { cwd: repoPath, stdio: 'ignore' });
      for (const branch of existingBranches) {
        execFileSync('git', ['branch', branch], { cwd: repoPath, stdio: 'ignore' });
      }
      const branchProject = { ...project, path: repoPath };
      // SAFETY: These doubles implement the project-context, worktree, and session lookups the create handler uses.
      return createServices({
        databaseService: {
      getDb: memoryDatabase,
          ...createServices().databaseService,
          getAllProjects: vi.fn(() => [branchProject]),
          getAllSessions: vi.fn(() => paneRows),
        } as never,
        sessionManager: {
          ...createServices().sessionManager,
          getProjectContextByProjectId: vi.fn(() => ({ commandRunner: new CommandRunner(branchProject), pathResolver: new PathResolver(branchProject) })),
        } as never,
        worktreeManager: new WorktreeManager(),
      });
    }

    it('refuses a branch another Pane has checked out and names that Pane', async () => {
      const ownerPath = path.join(createTempGitRepo('owner-parent'), '..', 'owner-worktree');
      const services = branchServices([], [{ id: 'pane-owner-1', name: 'Owner feature', worktree_path: ownerPath }]);
      const repoPath = services.databaseService.getAllProjects()[0].path;
      execFileSync('git', ['worktree', 'add', '-b', 'agents/owned', ownerPath], { cwd: repoPath, stdio: 'ignore' });

      const result = await createRegistry(services).invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{ name: 'second', branch: 'agents/owned', tool: { agent: 'codex' } }],
      }]);

      expect(result).toMatchObject({
        ok: false,
        items: [{
          ok: false,
          error: {
            code: 'ERR_RUNPANE_BRANCH_HAS_PANE',
            message: "Could not create Pane \"second\": Branch 'agents/owned' already has Pane \"Owner feature\" (pane-owner-1). Add this work to it as a new tab: "
              + 'runpane panels create --pane pane-owner-1 --tool-command "<cmd>" --source agent --no-focus. No Pane was created.',
          },
        }],
      });
      expect(services.taskQueue?.createSessionAndWait).not.toHaveBeenCalled();
      expect(services.analyticsManager?.track).toHaveBeenCalledWith('runpane_local_control_failed', expect.objectContaining({
        action: 'panes:create', failure_kind: 'handled', error_code: 'ERR_RUNPANE_BRANCH_HAS_PANE',
      }));
    });

    it('passes the exact requested branch and base to pane creation', async () => {
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      const services = branchServices();

      const result = await createRegistry(services).invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{ name: 'w5a', branch: 'agents/x', baseBranch: 'release/foo', tool: { agent: 'codex' } }],
      }]);

      expect(result).toMatchObject({ ok: true, items: [{ ok: true }] });
      expect(services.taskQueue?.createSessionAndWait).toHaveBeenCalledWith(
        expect.objectContaining({ worktreeTemplate: 'w5a', branchName: 'agents/x', baseBranch: 'release/foo' }),
        expect.anything(),
      );
    });

    it('fails an existing or invalid branch before queueing, including in dry runs', async () => {
      const services = branchServices(['agents/taken']);
      const registry = createRegistry(services);

      const existing = await registry.invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{ name: 'w5a', branch: 'agents/taken', tool: { agent: 'codex' } }],
      }]);
      const invalid = await registry.invoke('runpane:panes:create', [{
        repo: { id: project.id },
        dryRun: true,
        panes: [
          { name: 'ok', branch: 'agents/new', tool: { agent: 'codex' } },
          { name: 'bad', branch: 'agents/bad..name', tool: { agent: 'codex' } },
        ],
      }]);

      expect(existing).toMatchObject({
        ok: false,
        items: [{ ok: false, error: { message: expect.stringContaining("Branch 'agents/taken' already exists") } }],
      });
      expect(invalid).toMatchObject({
        ok: false,
        items: [{ ok: true, name: 'ok' }, { ok: false, name: 'bad', error: { message: expect.stringContaining('check-ref-format') } }],
      });
      expect(services.taskQueue?.createSessionAndWait).not.toHaveBeenCalled();
    });

    it('names the winning Pane when a concurrent create takes the branch first', async () => {
      const ownerPath = path.join(createTempGitRepo('race-parent'), '..', 'race-worktree');
      const paneRows: Array<{ id: string; name: string; worktree_path: string }> = [];
      const services = branchServices([], paneRows);
      const repoPath = services.databaseService.getAllProjects()[0].path;
      services.taskQueue!.createSessionAndWait = vi.fn(async () => {
        // The other request created its Pane on the branch while this one waited in the queue.
        execFileSync('git', ['worktree', 'add', '-b', 'agents/raced', ownerPath], { cwd: repoPath, stdio: 'ignore' });
        paneRows.push({ id: 'pane-winner', name: 'Winner', worktree_path: ownerPath });
        throw new Error("Branch 'agents/raced' already exists.");
      });

      const result = await createRegistry(services).invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{ name: 'loser', branch: 'agents/raced', tool: { agent: 'codex' } }],
      }]);

      expect(result).toMatchObject({
        ok: false,
        items: [{ ok: false, error: { code: 'ERR_RUNPANE_BRANCH_HAS_PANE', message: expect.stringContaining('"Winner" (pane-winner)') } }],
      });
    });

    it('refuses the same branch twice in one request', async () => {
      await expect(createRegistry(branchServices()).invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [
          { name: 'a', branch: 'agents/x', tool: { agent: 'codex' } },
          { name: 'b', branch: 'agents/x', tool: { agent: 'codex' } },
        ],
      }])).rejects.toThrow("names branch 'agents/x' more than once");
    });
  });

  it('returns a queued Pane at once and launches its agent after setup', async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
    let finishSetup: () => void = () => {};
    const services = createServices({
      // SAFETY: This queue double implements the create and setup-queue methods the create handler uses.
      taskQueue: {
        createSessionAndWait: vi.fn(async () => ({ sessionId: session.id })),
        setupQueuePosition: vi.fn(() => 2),
        waitForSetup: vi.fn(() => new Promise<void>(resolve => { finishSetup = resolve; })),
      } as never,
    });

    const result = await createRegistry(services).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      panes: [{ name: 'reviewer', tool: { agent: 'codex' } }],
    }]);

    expect(result).toMatchObject({
      ok: true,
      items: [{
        ok: true,
        paneId: session.id,
        setupQueue: { position: 2, message: 'Queued for setup: 2nd in line; setup starts when an earlier Pane finishes. Its agent starts after setup.' },
      }],
    });
    expect(result.items[0]).not.toHaveProperty('panelId');
    expect(panelManager.createPanel).not.toHaveBeenCalled();

    finishSetup();

    await vi.waitFor(() => expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({ sessionId: session.id, type: 'terminal' })));
  });

  it('returns the Pane when setup outlasts the create timeout and launches its agent with the prompt after setup', async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
    let finishSetup: () => void = () => {};
    const services = createServices({
      // SAFETY: This queue double implements the create and setup-queue methods the create handler uses.
      taskQueue: {
        createSessionAndWait: vi.fn(async () => ({ sessionId: session.id })),
        setupQueuePosition: vi.fn(() => undefined),
        waitForSetupWithin: vi.fn(async () => 'running' as const),
        waitForSetup: vi.fn(() => new Promise<void>(resolve => { finishSetup = resolve; })),
      } as never,
    });

    const result = await createRegistry(services).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      timeoutMs: 5_000,
      panes: [{ name: 'slow-install', tool: { command: 'codex', initialInput: 'Fix the bug' } }],
    }]);

    expect(result).toMatchObject({
      ok: true,
      items: [{
        ok: true,
        paneId: session.id,
        nextCommand: `runpane panels list --pane ${session.id} --json`,
        setupPending: { message: 'Setup is still running after the 5s create timeout. Its agent starts after setup.' },
      }],
    });
    expect(result.items[0]).not.toHaveProperty('panelId');
    expect(result.items[0]).not.toHaveProperty('error');
    expect(panelManager.createPanel).not.toHaveBeenCalled();

    finishSetup();

    await vi.waitFor(() => expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({ sessionId: session.id, type: 'terminal' })));
  });

  it('starts no agent when setup that outlasted the create timeout then fails', async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
    let failSetup: (error: Error) => void = () => {};
    const services = createServices({
      // SAFETY: This queue double implements the create and setup-queue methods the create handler uses.
      taskQueue: {
        createSessionAndWait: vi.fn(async () => ({ sessionId: session.id })),
        setupQueuePosition: vi.fn(() => undefined),
        waitForSetupWithin: vi.fn(async () => 'running' as const),
        waitForSetup: vi.fn(() => new Promise<void>((_resolve, reject) => { failSetup = reject; })),
      } as never,
    });
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await createRegistry(services).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      panes: [{ name: 'broken-install', tool: { agent: 'codex' } }],
    }]);
    expect(result).toMatchObject({ ok: true, items: [{ ok: true, setupPending: expect.anything() }] });

    failSetup(new Error('pnpm install failed'));

    await vi.waitFor(() => expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('did not launch after setup'), expect.any(Error)));
    vi.mocked(panelManager.getPanelsForSession).mockReturnValue([]);
    await expect(createRegistry(services).invoke('runpane:panels:list', [{ paneId: session.id }])).resolves.toMatchObject({
      agentTab: 'failed', agentTabReason: 'The agent was not started: pnpm install failed',
    });
    // Another agent's tab settles it, also after that tab is closed.
    for (const tabs of [[terminalPanel], []]) {
      vi.mocked(panelManager.getPanelsForSession).mockReturnValue(tabs);
      await expect(createRegistry(services).invoke('runpane:panels:list', [{ paneId: session.id }])).resolves.not.toHaveProperty('agentTab');
    }
    expect(panelManager.createPanel).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('reports the base a created Pane started from, with its stale-base notice', async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
    const base = {
      ref: 'origin/main',
      commit: 'b08541d7',
      refresh: 'failed' as const,
      notice: 'Could not refresh origin/main before creating this Pane (git fetch timed out after 10s).',
    };
    const services = createServices({
      // SAFETY: This queue double implements the create and setup-queue methods the create handler uses.
      taskQueue: {
        createSessionAndWait: vi.fn(async () => ({ sessionId: session.id, base })),
        ...idleSetupQueue(),
      } as never,
    });

    const result = await createRegistry(services).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      panes: [{ name: 'worker', tool: { agent: 'codex' } }],
    }]);

    expect(result).toMatchObject({ ok: true, items: [{ ok: true, paneId: session.id, base }] });
    expect(result.items[0]).toMatchObject({ warnings: undefined });
  });

  it('creates a pinned pane without focusing it', async () => {
    vi.mocked(panelManager.createPanel).mockResolvedValue({
      ...terminalPanel,
      state: { ...terminalPanel.state, isActive: false },
    });
    const databaseRow = {
      id: session.id,
      is_favorite: 0,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      favorite_pinned_at: null as string | null,
    };
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      databaseService: {
      getDb: memoryDatabase,
        ...createServices().databaseService,
        getSession: vi.fn(() => databaseRow),
      } as never,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      taskQueue: {
        ...idleSetupQueue(),
        createSessionAndWait: vi.fn(async (request: { startPinned?: boolean }) => {
          databaseRow.is_favorite = request.startPinned ? 1 : 0;
          databaseRow.favorite_pinned_at = request.startPinned ? '2026-07-21 12:00:00' : null;
          session.isFavorite = request.startPinned;
          session.favoritePinnedAt = databaseRow.favorite_pinned_at ?? undefined;
          return { sessionId: session.id };
        }),
      } as never,
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panes:create', [{
      repo: 'active',
      noFocus: true,
      panes: [{
        name: 'pinned-background-pane',
        pinned: true,
        tool: { agent: 'codex' },
      }],
    }]);

    expect(services.taskQueue?.createSessionAndWait).toHaveBeenCalledWith(
      expect.objectContaining({ startPinned: true, activateOnCreate: false }),
      expect.any(Object),
    );
    expect(result).toMatchObject({
      ok: true,
      items: [{ pinned: true, focused: false }],
    });
    expect(databaseRow.is_favorite).toBe(1);
    expect(databaseRow.favorite_pinned_at).not.toBeNull();
  });

  it('returns the created pane id when session setup times out after the session was created', async () => {
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      taskQueue: {
        ...idleSetupQueue(),
        createSessionAndWait: vi.fn(async (...[, options]: Parameters<TaskQueue['createSessionAndWait']>) => {
          options?.onSessionCreated?.('session-created-early');
          throw new Error('Timed out waiting for session creation job 7');
        }),
      } as never,
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panes:create', [{
      repo: 'active',
      panes: [{ name: 'slow-setup-pane', tool: { agent: 'claude' } }],
    }]);

    expect(result).toMatchObject({
      ok: false,
      items: [{
        ok: false,
        paneId: 'session-created-early',
        sessionId: 'session-created-early',
        error: {
          code: 'ERR_RUNPANE_PANE_CREATE_FAILED',
          message: 'Could not create Pane "slow-setup-pane": Timed out waiting for session creation job 7. Pane session-created-early was created before the failure and was kept. Check it with `runpane panes list --json` before retrying, so you do not create a duplicate.',
        },
      }],
    });
  });

  it.each([
    { when: 'before the Pane exists', early: false },
    { when: 'once the Pane exists', early: true },
  ])('starts the agent of a Pane whose creation outlasts the wait $when, and says it is coming', async ({ early }) => {
    vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
    vi.mocked(panelManager.getPanelsForSession).mockReturnValue([]);
    let finish: () => void = () => {};
    const services = createServices({
      // SAFETY: This queue double implements the create and setup-queue methods the create handler uses.
      taskQueue: {
        ...idleSetupQueue(),
        createSessionAndWait: vi.fn(async (...[, options]: Parameters<TaskQueue['createSessionAndWait']>) => {
          if (early) options?.onSessionCreated?.(session.id);
          options?.onTimeout?.(new Promise(resolve => {
            finish = () => { if (!early) options?.onSessionCreated?.(session.id); resolve({ sessionId: session.id }); };
          }));
          throw new PaneError('ERR_PANE_CREATE_TIMEOUT', 'Timed out waiting for session creation job 8');
        }),
      } as never,
    });
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panes:create', [{
      repo: { id: project.id }, timeoutMs: 5_000,
      panes: [{ name: 'slow-checkout', tool: { command: 'codex', initialInput: 'Fix the bug' } }],
    }]);
    expect(result.items[0]).toMatchObject(early
      ? { ok: true, paneId: session.id, agentTab: 'pending', setupPending: { message: 'The Pane is still being set up after the 5s create timeout. Its agent starts after setup.' } }
      : { ok: false, agentTab: 'pending', error: { code: 'ERR_PANE_CREATE_TIMEOUT', message: expect.stringContaining('Do not create it again now.') } });
    if (early) {
      await expect(registry.invoke('runpane:panels:list', [{ paneId: session.id }])).resolves.toMatchObject({
        agentTab: 'pending', agentTabReason: 'This Pane is still being set up. Its agent starts after setup.',
      });
    } else {
      await expect(registry.invoke('runpane:panes:list')).resolves.toMatchObject({
        lateCreations: [{ name: 'slow-checkout', repoId: project.id, state: 'pending' }],
      });
    }
    expect(panelManager.createPanel).not.toHaveBeenCalled();

    finish();
    await expect(registry.invoke('runpane:panes:list')).resolves.not.toHaveProperty('lateCreations');

    await vi.waitFor(() => expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: session.id, type: 'terminal', initialState: expect.objectContaining({ initialInput: 'Fix the bug' }),
    })));
    expect(panelManager.createPanel).toHaveBeenCalledOnce();
    await expect(registry.invoke('runpane:panels:list', [{ paneId: session.id }])).resolves.not.toHaveProperty('agentTab');
  });

  it('says a timed-out creation goes on, then why it ended without a Pane, until it is tried again', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let appear: () => void = () => {};
    let fail: (error: Error) => void = () => {};
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      taskQueue: {
        createSessionAndWait: vi.fn(async (...[, options]: Parameters<TaskQueue['createSessionAndWait']>) => {
          options?.onTimeout?.(new Promise((_resolve, reject) => { fail = reject; appear = () => options?.onSessionCreated?.('session-of-the-second'); }));
          throw new PaneError('ERR_PANE_CREATE_TIMEOUT', 'Timed out waiting for session creation job 8');
        }),
      } as never,
    });
    const registry = createRegistry(services);
    const create = () => registry.invoke('runpane:panes:create', [{
      repo: 'active',
      panes: [{ name: 'queued-pane', tool: { agent: 'claude' } }],
    }]);

    const result = await create();

    expect(result).toMatchObject({
      ok: false,
      items: [{
        ok: false,
        error: {
          code: 'ERR_PANE_CREATE_TIMEOUT',
          message: expect.stringMatching(/^Pane "queued-pane" is still being created after the 660s create timeout\. .*`lateCreations`.*Create it again only after `failed`/),
        },
      }],
    });

    // SAFETY: The registry result for panes:list is a RunpanePaneListResult.
    const late = async () => (await registry.invoke('runpane:panes:list') as RunpanePaneListResult).lateCreations;
    fail(new Error('git worktree add failed'));
    await vi.waitFor(async () => expect(await late()).toEqual([{ name: 'queued-pane', repoId: project.id, state: 'failed', reason: 'git worktree add failed' }]));
    await create();
    const pending = { name: 'queued-pane', repoId: project.id, state: 'pending' };
    expect(await late()).toEqual([pending]);

    // A second Pane of that name that arrives says nothing about the first.
    const failFirst = fail;
    await create();
    expect(await late()).toEqual([pending, pending]);
    appear();
    expect(await late()).toEqual([pending]);

    vi.useFakeTimers();
    try {
      failFirst(new Error('git worktree add failed'));
      await vi.advanceTimersByTimeAsync(0);
      expect(await late()).toEqual([{ ...pending, state: 'failed', reason: 'git worktree add failed' }]);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
      expect(await late()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
    consoleError.mockRestore();
  });

  it('pins created panes by default and honours an explicit pinned false', async () => {
    const startPinnedCalls: (boolean | undefined)[] = [];
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      taskQueue: {
        ...idleSetupQueue(),
        createSessionAndWait: vi.fn(async (request: { startPinned?: boolean }) => {
          startPinnedCalls.push(request.startPinned);
          return { sessionId: session.id };
        }),
      } as never,
    });
    const registry = createRegistry(services);

    await registry.invoke('runpane:panes:create', [{
      repo: 'active',
      panes: [{ name: 'default-pinned-pane', tool: { agent: 'codex' } }],
    }]);
    await registry.invoke('runpane:panes:create', [{
      repo: 'active',
      panes: [{ name: 'opted-out-pane', pinned: false, tool: { agent: 'codex' } }],
    }]);

    expect(startPinnedCalls).toEqual([true, false]);
  });

  it('previews the default pinned state in a dry run', async () => {
    const registry = createRegistry(createServices());

    const result = await registry.invoke('runpane:panes:create', [{
      repo: 'active',
      dryRun: true,
      panes: [
        { name: 'default-pinned-pane', tool: { agent: 'codex' } },
        { name: 'opted-out-pane', pinned: false, tool: { agent: 'codex' } },
      ],
    }]);

    expect(result).toMatchObject({
      ok: true,
      items: [{ pinned: true }, { pinned: false }],
    });
  });

  it('dry-runs pinned state changes without changing the session', async () => {
    const setFavorite = vi.fn();
    const services = createServices({
      // SAFETY: This fixture only exercises the pin command's SessionManager boundary.
      sessionManager: { ...createServices().sessionManager, setFavorite } as never,
    });
    const result = await createRegistry(services).invoke('runpane:panes:pin', [{
      paneId: session.id, pinned: true, dryRun: true,
    }]);
    expect(result).toMatchObject({ ok: true, dryRun: true, paneId: session.id, pinned: true });
    expect(setFavorite).not.toHaveBeenCalled();
  });

  it('rejects missing and non-boolean pinned state', async () => {
    const registry = createRegistry();

    await expect(registry.invoke('runpane:panes:pin', [{ paneId: session.id }]))
      .rejects.toThrow('pinned as a boolean');
    await expect(registry.invoke('runpane:panes:pin', [{ paneId: session.id, pinned: 'yes' }]))
      .rejects.toThrow('pinned as a boolean');
  });

  it('dry-runs pane rename without changing the session', async () => {
    const renameSession = vi.fn();
    const services = createServices({
      // SAFETY: This fixture only exercises the rename command's SessionManager boundary.
      sessionManager: { ...createServices().sessionManager, renameSession } as never,
    });
    const result = await createRegistry(services).invoke('runpane:panes:rename', [{
      paneId: session.id, name: 'preview name', dryRun: true,
    }]);
    expect(result).toMatchObject({ ok: true, dryRun: true, pane: { name: 'preview name' } });
    expect(renameSession).not.toHaveBeenCalled();
  });

  it('rejects empty rename names and accepts names without a new length limit', async () => {
    const longName = 'x'.repeat(10_000);
    const services = createServices({
      // SAFETY: Name persistence is exercised by the public command tests with real SessionManager.
      sessionManager: {
        ...createServices().sessionManager,
        renameSession: vi.fn(() => ({ ...session, name: longName })),
      } as never,
    });
    const registry = createRegistry(services);
    await expect(registry.invoke('runpane:panes:rename', [{ paneId: session.id, name: '' }]))
      .rejects.toThrow('non-empty name');
    await expect(registry.invoke('runpane:panes:rename', [{ paneId: session.id, name: '   ' }]))
      .rejects.toThrow('non-empty name');
    expect(await registry.invoke('runpane:panes:rename', [{ paneId: session.id, name: longName }]))
      .toMatchObject({ pane: { name: longName } });
  });

  it('rejects rename for a pane id that does not exist', async () => {
    const services = createServices({
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      sessionManager: {
        ...createServices().sessionManager,
        getSession: vi.fn(() => undefined),
      } as never,
    });
    const registry = createRegistry(services);

    await expect(registry.invoke('runpane:panes:rename', [{ paneId: 'missing-pane', name: 'new name' }]))
      .rejects.toThrow('No Pane found with id missing-pane');
  });

  it('serializes multi-pane session creation before enqueueing the next pane', async () => {
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    vi.mocked(panelManager.createPanel).mockResolvedValue({
      id: 'panel-1',
      sessionId: session.id,
      type: 'terminal',
      title: 'Codex',
      state: {},
      metadata: {},
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as never);

    let activeCreates = 0;
    let maxActiveCreates = 0;
    const createSessionAndWait = vi.fn(async () => {
      activeCreates += 1;
      maxActiveCreates = Math.max(maxActiveCreates, activeCreates);
      await Promise.resolve();
      activeCreates -= 1;
      return { sessionId: session.id };
    });
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const services = createServices({
      taskQueue: {
        ...idleSetupQueue(),
        createSessionAndWait,
      },
    } as never);
    const registry = createRegistry(services);

    const result = await registry.invoke('runpane:panes:create', [{
      repo: { id: project.id },
      concurrency: 3,
      panes: [{
        name: 'issue-one',
        tool: { agent: 'codex' },
      }, {
        name: 'issue-two',
        tool: { agent: 'codex' },
      }],
    }]);

    // SAFETY: The panes:create handler always resolves to a result object carrying an `ok` flag.
    expect((result as { ok: boolean }).ok).toBe(true);
    expect(createSessionAndWait).toHaveBeenCalledTimes(2);
    expect(maxActiveCreates).toBe(1);
  });

  it('creates panes with readiness validation when requested', async () => {
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    vi.mocked(panelManager.createPanel).mockResolvedValue({
      id: 'panel-1',
      sessionId: session.id,
      type: 'terminal',
      title: 'Codex',
      state: {},
      metadata: {},
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as never);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      initialized: true,
      scrollbackBuffer: '› Ask Codex to do anything\n\n  gpt-5.6 high\n  ? for shortcuts\n',
      alternateScreenBuffer: '',
      isAlternateScreen: false,
      activityStatus: 'idle',
      lastActivityTime: '2026-01-01T00:02:00.000Z',
      isCliPanel: true,
      isCliReady: true,
      agentType: 'codex',
    });

    const registry = createRegistry(createServices());

    const result = await registry.invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      concurrency: 3,
      panes: [{
        name: 'issue-252',
        tool: {
          agent: 'codex',
        },
      }],
    }]);

    expect(result).toMatchObject({
      ok: true,
      items: [{
        ok: true,
        panelId: 'panel-1',
        readiness: {
          ok: true,
          condition: 'ready',
          matched: true,
          timedOut: false,
          state: {
            initialized: true,
            isCliReady: true,
          },
          nextCommand: 'runpane panels screen --panel panel-1 --limit 80 --json',
        },
        nextCommand: 'runpane panels screen --panel panel-1 --limit 80 --json',
      }],
    });
  });

  it('requires observed evidence before verifying Claude argument delivery during pane creation', async () => {
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const claudePanel = {
      id: 'panel-1',
      sessionId: session.id,
      type: 'terminal',
      title: 'Claude Code',
      state: {
        customState: {
          initialInputSentAt: '2026-01-01T00:02:00.000Z',
        },
      },
      metadata: {},
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as never;
    vi.mocked(panelManager.createPanel).mockResolvedValue(claudePanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(claudePanel);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      initialized: true,
      scrollbackBuffer: `${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}\n`,
      alternateScreenBuffer: '',
      isAlternateScreen: false,
      activityStatus: 'idle',
      lastActivityTime: '2026-01-01T00:02:00.000Z',
      isCliPanel: true,
      isCliReady: true,
      agentType: 'claude',
    });

    const registry = createRegistry(createServices());

    const result = await registry.invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{
        name: 'issue-302',
        tool: {
          agent: 'claude',
          initialInput: 'Please start issue 302',
        },
      }],
    }]);

    expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
      initialState: expect.objectContaining({
        initialCommand: agentTerminalCommand('claude'),
        initialInput: 'Please start issue 302',
        initialInputMode: 'argument',
        initialInputSubmitStrategy: 'enter',
        agentType: 'claude',
      }),
    }));
    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    // Sent as an argument but never seen taken: the create does not call that delivered.
    expect(result).toMatchObject({
      ok: false,
      items: [{
        ok: false,
        panelId: 'panel-1',
        initialInput: {
          delivered: true,
          submitted: true,
          strategy: 'argument',
          sequenceName: 'argument',
          verifiedSubmitted: false,
          delivery: { state: 'unknown', evidence: 'argv' },
        },
      }],
    });

    // The fixture reuses one panel id for two creates; finish its first expectation.
    terminalPanelManager.emit('initial-input-delivery', claudePanel.id);
    await registry.invoke('runpane:report', [{ panelId: claudePanel.id, state: 'done' }]);
    // Once Claude has recorded the turn, the transcript is the evidence.
    findUserTurnSince.mockResolvedValue({ state: 'taken', file: '/t.jsonl' });
    const recorded = await registry.invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{ name: 'issue-303', tool: { agent: 'claude', initialInput: 'Please start issue 302' } }],
    }]);
    expect(recorded).toMatchObject({ ok: true, items: [{ ok: true, initialInput: { delivery: { state: 'taken', evidence: 'transcript' } } }] });
    expect(findUserTurnSince).toHaveBeenCalledWith(
      expect.objectContaining({ agent: 'claude', cwd: session.worktreePath }),
      Date.parse('2026-01-01T00:02:00.000Z'),
      'Please start issue 302',
    );
  });

  it('waits for OpenCode readiness, writes initial input through the PTY, and submits with Enter', async () => {
    vi.useFakeTimers();
    let ready = false;
    let staged = false;
    let submitted = false;
    let createdPanel: ToolPanel | undefined;
    vi.mocked(panelManager.createPanel).mockImplementation(async (request) => {
      createdPanel = {
        ...terminalPanel,
        title: request.title ?? '',
        state: {
          isActive: false,
          customState: {
            // SAFETY: The create request is for a terminal panel, so its initial state is TerminalPanelState.
            ...(request.initialState as TerminalPanelState),
          },
        },
      };
      return createdPanel;
    });
    vi.mocked(panelManager.getPanel).mockImplementation(() => createdPanel);
    vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, input) => {
      if (input === '\r') submitted = true;
      else staged = true;
    });
    vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => submitted ? 1 : 0);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => ({
      ...terminalSnapshot(
        submitted
        ? `Implement issue 252\nOpenCode working\n\n${openCodeComposer('Ask anything…')}`
        : staged
          ? openCodeComposer('Implement issue 252')
          : ready
            ? openCodeComposer('Ask anything…')
            : 'OpenCode is starting',
        submitted ? 'active' : 'idle',
        'opencode',
      ),
      isCliReady: ready,
    }));

    const resultPromise = createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 1_000,
      panes: [{ name: 'opencode-input', tool: { agent: 'opencode', initialInput: 'Implement issue 252' } }],
    }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();

    ready = true;
    await vi.advanceTimersByTimeAsync(500);
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
      initialState: expect.objectContaining({
        initialCommand: 'opencode --auto',
        initialInput: 'Implement issue 252',
        initialInputMode: 'stdin',
        initialInputSubmitStrategy: 'enter',
        agentType: 'opencode',
      }),
    }));
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, terminalPanel.id, 'Implement issue 252');
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, terminalPanel.id, '\r');
    expect(result).toMatchObject({
      ok: true,
      items: [{
        ok: true,
        readiness: { ok: true, state: { agentType: 'opencode' } },
        initialInput: { submitted: true, strategy: 'enter', sequenceName: 'enter-cr' },
      }],
    });
  });

  it('waits for pi\'s composer past its startup frames, then types the starting message and submits with Enter', async () => {
    vi.useFakeTimers();
    let screen: 'startup' | 'composer' = 'startup';
    let staged = false;
    let submitted = false;
    let createdPanel: ToolPanel | undefined;
    vi.mocked(panelManager.createPanel).mockImplementation(async (request) => {
      createdPanel = {
        ...terminalPanel,
        title: request.title ?? '',
        // SAFETY: The create request is for a terminal panel, so its initial state is TerminalPanelState.
        state: { isActive: false, customState: { ...(request.initialState as TerminalPanelState) } },
      };
      return createdPanel;
    });
    vi.mocked(panelManager.getPanel).mockImplementation(() => createdPanel);
    vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, input) => {
      if (input === '\r') submitted = true;
      else staged = true;
    });
    vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => submitted ? 1 : 0);
    const message = '@src/app.ts explain this';
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => ({
      ...terminalSnapshot(
        screen === 'startup'
          // Pi's startup frame: no rule matches, so it reads idle, but there is no input box yet.
          ? ` ▀▀█  v1.5.2\n █▀ █ escape interrupt · ctrl+c/ctrl+d clear/exit\n\n Loading extensions...`
          : submitted
            ? ` ${message}\n\n${piComposer('', `── ⠋ Working ${'─'.repeat(27)}`)}`
            : piComposer(staged ? message : ''),
        submitted ? 'active' : 'idle',
        'pi',
      ),
      isCliReady: true,
    }));

    const resultPromise = createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 2_000,
      panes: [{ name: 'pi-input', tool: { agent: 'pi', initialInput: message } }],
    }]);
    await vi.advanceTimersByTimeAsync(600);
    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();

    screen = 'composer';
    await vi.advanceTimersByTimeAsync(500);
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
      initialState: expect.objectContaining({
        initialCommand: 'pi',
        initialInput: message,
        initialInputMode: 'stdin',
        initialInputSubmitStrategy: 'enter',
        agentType: 'pi',
      }),
    }));
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, terminalPanel.id, message);
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, terminalPanel.id, '\r');
    expect(result).toMatchObject({
      ok: true,
      items: [{
        ok: true,
        readiness: { ok: true, state: { agentType: 'pi' } },
        initialInput: { submitted: true, verifiedSubmitted: true, strategy: 'enter' },
      }],
    });
  });

  it('marks pane creation unsuccessful when Claude argument delivery is unverified', async () => {
    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    const claudePanel = {
      id: 'panel-1',
      sessionId: session.id,
      type: 'terminal',
      title: 'Claude Code',
      state: {},
      metadata: {},
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    } as never;
    vi.mocked(panelManager.createPanel).mockResolvedValue(claudePanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(claudePanel);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      initialized: true,
      scrollbackBuffer: '',
      alternateScreenBuffer: '',
      isAlternateScreen: false,
      activityStatus: 'idle',
      lastActivityTime: '2026-01-01T00:02:00.000Z',
      isCliPanel: true,
      isCliReady: true,
      agentType: 'claude',
    });

    const registry = createRegistry(createServices());

    const result = await registry.invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{
        name: 'issue-302',
        tool: {
          agent: 'claude',
          initialInput: 'Please start issue 302',
        },
      }],
    }]);

    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      ok: false,
      items: [{
        ok: false,
        panelId: 'panel-1',
        initialInput: {
          submitted: false,
          delivered: false,
          strategy: 'argument',
          sequenceName: 'argument',
          verifiedSubmitted: false,
          delivery: { state: 'unknown', evidence: 'argv' },
        },
      }],
    });
  });

  it('retries a same-millisecond swallowed Codex slash command after output generation advances', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:01:59.000Z'));
    const codexPanel = {
      ...terminalPanel,
      state: { isActive: false, customState: { agentType: 'codex', isCliPanel: true } },
    };
    vi.mocked(panelManager.createPanel).mockResolvedValue(codexPanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(codexPanel);
    vi.mocked(terminalPanelManager.getOutputGeneration)
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(1)
      .mockReturnValue(2);
    vi.mocked(terminalPanelManager.getLastOutputAt).mockReturnValue('2026-01-01T00:01:59.300Z');
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('Working on TM-x\n›', 'active'));

    const resultPromise = createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{ name: 'issue-358', tool: { agent: 'codex', initialInput: '/do TM-x' } }],
    }]);
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
      initialState: expect.objectContaining({
        initialInput: '/do TM-x',
        initialInputSentAt: expect.any(String),
        initialInputSubmitStrategy: 'codex-ctrl-enter',
      }),
    }));
    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(3);
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, codexPanel.id, '/do TM-x');
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, codexPanel.id, '\x1b[13;5u\r');
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(3, codexPanel.id, '\x1b[13;5u\r');
    expect(result).toMatchObject({
      ok: true,
      items: [{
        ok: true,
        initialInput: {
          submitted: true,
          verifiedSubmitted: true,
          staged: false,
          attempts: 2,
        },
      }],
    });
  });

  it('does not retry on stale staged frames when no output arrives after submit', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:02:00.000Z'));
    const codexPanel = { ...terminalPanel, state: { isActive: false, customState: { agentType: 'codex' } } };
    vi.mocked(panelManager.createPanel).mockResolvedValue(codexPanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(codexPanel);
    vi.mocked(terminalPanelManager.getLastOutputAt).mockReturnValue(undefined);
    vi.mocked(terminalPanelManager.getOutputGeneration).mockReturnValue(0);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle', 'codex', '2026-01-01T00:01:59.000Z'),
    );

    const resultPromise = createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{ name: 'issue-358', tool: { agent: 'codex', initialInput: '/do TM-x' } }],
    }]);
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(2);
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, codexPanel.id, '/do TM-x');
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, codexPanel.id, '\x1b[13;5u\r');
    expect(result).toMatchObject({
      ok: false,
      items: [{
        ok: false,
        initialInput: {
          submitted: false,
          verifiedSubmitted: false,
          staged: false,
          attempts: 1,
          blocked: { kind: 'submission_unverified' },
        },
      }],
    });
  });

  it('presses no Enter for a starting message when the agent asks a question by then', async () => {
    vi.useFakeTimers();
    const codexPanel = { ...terminalPanel, state: { isActive: false, customState: { agentType: 'codex' } } };
    vi.mocked(panelManager.createPanel).mockResolvedValue(codexPanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(codexPanel);
    vi.mocked(terminalPanelManager.getOutputGeneration).mockReturnValue(0);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(
      terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle', 'codex'),
    );
    const showsQuestion = vi.spyOn(terminalPanelManager, 'showsQuestion').mockReturnValue(true);

    const resultPromise = createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{ name: 'issue-358', tool: { agent: 'codex', initialInput: '/do TM-x' } }],
    }]);
    await vi.runAllTimersAsync();
    const result = await resultPromise;
    showsQuestion.mockRestore();

    expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([[codexPanel.id, '/do TM-x']]);
    expect(result).toMatchObject({ ok: false, items: [{ ok: false, initialInput: {
      submitted: false, verifiedSubmitted: false, staged: true, attempts: 0,
      blocked: { kind: 'agent-prompt', message: expect.stringContaining('did not press Enter') },
    } }] });
  });

  it('cancels retry when a staged frame transitions before confirmation', async () => {
    vi.useFakeTimers();
    const codexPanel = { ...terminalPanel, state: { isActive: false, customState: { agentType: 'codex' } } };
    vi.mocked(panelManager.createPanel).mockResolvedValue(codexPanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(codexPanel);
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot('› /frobnicate x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /frobnicate x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /frobnicate x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /frobnicate x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValue(terminalSnapshot('You ran /frobnicate x\nWorking\n›', 'active'));

    const resultPromise = createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{ name: 'issue-358', tool: { agent: 'codex', initialInput: '/frobnicate x' } }],
    }]);
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(2);
    expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, codexPanel.id, '/frobnicate x');
    expect(result).toMatchObject({
      ok: false,
      items: [{
        initialInput: {
          submitted: false,
          verifiedSubmitted: false,
          staged: expect.any(Boolean),
          attempts: 1,
          blocked: { kind: 'submission_unverified' },
          nextCommand: `runpane panels screen --panel ${codexPanel.id} --limit 80 --json`,
        },
      }],
    });
  });

  it('returns a bounded blocker after three confirmed staged submit attempts', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:01:59.000Z'));
    const codexPanel = { ...terminalPanel, state: { isActive: false, customState: { agentType: 'codex' } } };
    vi.mocked(panelManager.createPanel).mockResolvedValue(codexPanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(codexPanel);
    vi.mocked(terminalPanelManager.getOutputGeneration)
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(1)
      .mockReturnValueOnce(2)
      .mockReturnValueOnce(2)
      .mockReturnValueOnce(2)
      .mockReturnValueOnce(3)
      .mockReturnValueOnce(3)
      .mockReturnValue(3);
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() =>
      terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts', 'idle', 'codex', new Date(Date.now() + 1).toISOString()),
    );
    const startedAt = Date.now();

    const resultPromise = createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{ name: 'issue-358', tool: { agent: 'codex', initialInput: '/do TM-x' } }],
    }]);
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(Date.now() - startedAt).toBeLessThanOrEqual(3 * (3_000 + 500));
    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(4);
    expect(result).toMatchObject({
      ok: false,
      items: [{
        ok: false,
        initialInput: {
          delivered: true,
          submitted: false,
          verifiedSubmitted: false,
          staged: true,
          attempts: 3,
          blocked: { kind: 'submission_unverified' },
          nextCommand: `runpane panels screen --panel ${codexPanel.id} --limit 80 --json`,
        },
      }],
    });
  });

  it('clears the composer premark when wait-ready times out before staging initial input', async () => {
    const createdPanel: ToolPanel = {
      ...terminalPanel,
      state: {
        isActive: false,
        customState: {
          agentType: 'codex',
          isCliPanel: true,
          initialInput: '/do TM-x',
          initialInputSentAt: '2026-01-01T00:02:00.000Z',
          initialInputSubmitStrategy: 'codex-ctrl-enter',
        },
      },
    };
    vi.mocked(panelManager.createPanel).mockImplementation(async (request) => ({
      ...createdPanel,
      state: {
        isActive: false,
        customState: {
          ...createdPanel.state.customState,
          ...request.initialState,
        },
      },
    }));
    vi.mocked(panelManager.getPanel).mockImplementation(() => ({
      ...createdPanel,
      state: {
        isActive: false,
        customState: {
          ...createdPanel.state.customState,
          initialInputSentAt: '2026-01-01T00:02:00.000Z',
        },
      },
    }));
    vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
      ...terminalSnapshot('codex booting', 'idle'),
      isCliReady: false,
    });

    const result = await createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{ name: 'issue-358', tool: { agent: 'codex', initialInput: '/do TM-x' } }],
    }]);

    expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    expect(terminalPanelManager.deliverPendingInitialInput).toHaveBeenCalledWith(createdPanel.id);
    expect(panelManager.updatePanel).toHaveBeenCalledWith(createdPanel.id, {
      state: expect.objectContaining({
        customState: expect.not.objectContaining({
          initialInputSentAt: expect.any(String),
        }),
      }),
    });
    expect(result).toMatchObject({
      ok: false,
      items: [{
        ok: false,
        initialInput: {
          delivered: false,
          submitted: false,
          error: { message: expect.stringContaining('the starting message was not sent') },
          nextCommand: expect.stringContaining(`runpane panels wait --panel ${createdPanel.id}`),
        },
      }],
    });
  });

  it('never retries when the composer clears without activity', async () => {
    vi.useFakeTimers();
    const codexPanel = { ...terminalPanel, state: { isActive: false, customState: { agentType: 'codex' } } };
    vi.mocked(panelManager.createPanel).mockResolvedValue(codexPanel);
    vi.mocked(panelManager.getPanel).mockReturnValue(codexPanel);
    vi.mocked(terminalPanelManager.getTerminalSnapshot)
      .mockReturnValueOnce(terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValueOnce(terminalSnapshot('› /do TM-x\n\n  gpt-5.6 high\n  ? for shortcuts\n', 'idle'))
      .mockReturnValue(terminalSnapshot('›', 'idle'));

    const resultPromise = createRegistry(createServices()).invoke('runpane:panes:create', [{
      repo: { id: project.id },
      waitReady: true,
      readyTimeoutMs: 100,
      panes: [{ name: 'issue-358', tool: { agent: 'codex', initialInput: '/do TM-x' } }],
    }]);
    await vi.runAllTimersAsync();
    const result = await resultPromise;

    expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      ok: false,
      items: [{ initialInput: { submitted: false, staged: false, attempts: 1 } }],
    });
  });

  it('routes every agent, readiness, and input case consistently', async () => {
    vi.useFakeTimers();
    const toolKinds = process.platform === 'win32'
      ? (['claude', 'codex', 'opencode', 'custom'] as const)
      : (['claude', 'codex', 'cursor', 'opencode', 'custom'] as const);
    const inputCases = [
      { name: 'slash', input: '/do TM-x' },
      { name: 'prose', input: 'Please implement this' },
      { name: 'multiline', input: 'First line\nSecond line' },
    ] as const;

    for (const toolKind of toolKinds) {
      for (const waitReady of [false, true]) {
        for (const inputCase of inputCases) {
          vi.mocked(panelManager.createPanel).mockReset();
          vi.mocked(panelManager.getPanel).mockReset();
          vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReset();
          vi.mocked(terminalPanelManager.writeToTerminal).mockReset();
          let openCodeStaged = false;
          let openCodeSubmitted = false;
          vi.mocked(terminalPanelManager.isBracketedPasteEnabled).mockReturnValue(toolKind === 'opencode');
          vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, input) => {
            if (toolKind !== 'opencode') return;
            if (input === '\r') openCodeSubmitted = true;
            else openCodeStaged = true;
          });
          vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => openCodeSubmitted ? 1 : 0);
          let createRequest: CreatePanelRequest | undefined;
          let createdPanel: ToolPanel | undefined;
          vi.mocked(panelManager.createPanel).mockImplementation(async (request) => {
            createRequest = request;
            // SAFETY: This mock stands in for a terminal panel, so initialState carries the terminal customState shape.
            const initialState = (request.initialState ?? {}) as TerminalPanelState;
            const customState: TerminalPanelState = { ...initialState };
            if (initialState.initialInputMode === 'argument') {
              customState.initialInputSentAt = '2026-01-01T00:02:00.000Z';
            }
            createdPanel = {
              id: 'panel-1',
              sessionId: session.id,
              type: 'terminal',
              title: request.title ?? '',
              state: {
                isActive: false,
                customState,
              },
              metadata: {
                createdAt: '2026-01-01T00:00:00.000Z',
                lastActiveAt: '2026-01-01T00:01:00.000Z',
                position: 0,
              },
            };
            return createdPanel;
          });
          vi.mocked(panelManager.getPanel).mockImplementation(() => createdPanel);
          let snapshotCalls = 0;
          vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => {
            snapshotCalls += 1;
            if (toolKind === 'custom') {
              return {
                ...terminalSnapshot('', 'idle'),
                isCliPanel: false,
                isCliReady: false,
                agentType: undefined,
              };
            }
            if (toolKind === 'codex' && inputCase.name === 'slash' && snapshotCalls >= 4) {
              return terminalSnapshot('Working\n›', 'active');
            }
            // SAFETY: The `custom` kind is handled above, leaving only known agent kinds.
            return terminalSnapshot(
              toolKind === 'codex'
                ? `› ${inputCase.name === 'slash' ? inputCase.input : 'Ask Codex to do anything'}\n\n  gpt-5.6 high\n  ? for shortcuts`
                : toolKind === 'opencode'
                  ? openCodeSubmitted
                    ? `${inputCase.input}\nOpenCode working\n\n${openCodeComposer('Ask anything…')}`
                    : openCodeComposer(openCodeStaged ? inputCase.input : 'Ask anything…')
                  : `${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}`,
              'idle',
              toolKind as 'claude' | 'codex' | 'opencode',
            );
          });
          const tool: RunpaneToolSpec = toolKind === 'custom'
            ? { command: 'echo tool', initialInput: inputCase.input }
            : { agent: toolKind, initialInput: inputCase.input };

          const resultPromise = createRegistry(createServices()).invoke('runpane:panes:create', [{
            repo: { id: project.id },
            waitReady,
            readyTimeoutMs: 100,
            panes: [{ name: `${toolKind}-${inputCase.name}`, tool }],
          }]);
          let completed = false;
          void resultPromise.then(() => { completed = true; }, () => { completed = true; });
          await vi.waitFor(async () => {
            await vi.runAllTimersAsync();
            expect(completed).toBe(true);
          }, { interval: 1 });
          // SAFETY: The panes:create handler resolves to a result object exposing the per-pane `items` array read below.
          const result = await resultPromise as { items: Array<{ ok?: boolean; initialInput?: unknown }> };
          if (toolKind === 'opencode' && waitReady && inputCase.name === 'multiline') {
            expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith('panel-1', `\x1b[200~${inputCase.input}\x1b[201~`);
          }
          // SAFETY: createPanel was invoked for a terminal panel, so the captured initialState is the terminal customState.
          const initialState = createRequest?.initialState as TerminalPanelState | undefined;
          const useArgument = toolKind === 'claude'
            || toolKind === 'cursor'
            || (toolKind === 'codex' && inputCase.name !== 'slash');
          // A waited create claims every typed message, declared agent or not.
          const premarkedComposer = waitReady && !useArgument;

          expect(initialState?.initialInputMode, `${toolKind}/${waitReady}/${inputCase.name} mode`).toBe(
            useArgument ? 'argument' : toolKind === 'opencode' ? 'stdin' : undefined,
          );
          expect(initialState?.initialInputSubmitStrategy, `${toolKind}/${waitReady}/${inputCase.name} strategy`).toBe(
            toolKind === 'codex' && inputCase.name === 'slash' ? 'codex-ctrl-enter' : 'enter',
          );
          expect(Boolean(initialState?.initialInputSentAt), `${toolKind}/${waitReady}/${inputCase.name} premark`).toBe(
            premarkedComposer,
          );
          // Every create with a starting message says what happened to it.
          expect(Boolean(result.items[0]?.initialInput), `${toolKind}/${waitReady}/${inputCase.name} result`).toBe(true);
          if (waitReady && toolKind === 'custom') {
            // `echo` never shows a supported agent, so nothing is typed into its shell.
            expect(result.items[0], `${toolKind}/${waitReady}/${inputCase.name} delivery result`).toMatchObject({
              ok: false, initialInput: { delivered: false },
            });
          }
          if (waitReady && toolKind !== 'custom' && inputCase.name !== 'slash') {
            // Claude and Codex arguments count only with transcript evidence, which this matrix never shows.
            expect(result.items[0], `${toolKind}/${waitReady}/${inputCase.name} delivery result`).toMatchObject({
              ok: toolKind === 'cursor' || toolKind === 'opencode',
              initialInput: {
                verifiedSubmitted: toolKind === 'opencode',
              },
            });
          }
        }
      }
    }
  });

  describe('intact prompt delivery', () => {
    const rule = '─'.repeat(40);
    const claudeComposer = (content: string) => `${rule}\n❯ ${content}\n${rule}\n`;

    function createdTerminalPanel(request: CreatePanelRequest): ToolPanel {
      return {
        id: 'panel-1',
        sessionId: session.id,
        type: 'terminal',
        title: request.title ?? '',
        // SAFETY: The terminal panel mock keeps the terminal customState it was created with.
        state: { isActive: false, customState: { ...(request.initialState as TerminalPanelState) } },
        metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
      };
    }

    function createdInitialState(): TerminalPanelState {
      // SAFETY: createPanel was invoked for a terminal panel, so initialState is the terminal customState.
      return vi.mocked(panelManager.createPanel).mock.calls[0]?.[0].initialState as TerminalPanelState;
    }

    it('pastes multi-line Claude text as one bracketed paste and presses Enter alone once the paste settles', async () => {
      vi.useFakeTimers();
      vi.mocked(terminalPanelManager.isBracketedPasteEnabled).mockReturnValue(true);
      let stagedAt = -1;
      let enterAt = -1;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') enterAt = Date.now();
        else stagedAt = Date.now();
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (stagedAt < 0 ? 0 : enterAt < 0 ? 1 : 2));
      // Claude keeps drawing the paste for 600ms after it arrives.
      vi.mocked(terminalPanelManager.getLastOutputAt).mockImplementation(() => (stagedAt < 0 || enterAt >= 0
        ? undefined
        : new Date(Math.min(Date.now(), stagedAt + 600)).toISOString()));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        stagedAt < 0
          ? claudeComposer('')
          : enterAt < 0 ? claudeComposer('[Pasted text #1 +2 lines]') : `✻ Working\n${claudeComposer('')}`,
        enterAt < 0 ? 'idle' : 'active',
        'claude',
      ));

      const pending = createRegistry().invoke('runpane:panels:submit', [{
        panelId: terminalPanel.id,
        input: 'First line\r\nSecond line\r\nThird line\r\n',
      }]);
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await pending;

      const paste = '\x1b[200~First line\nSecond line\nThird line\x1b[201~';
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
        [terminalPanel.id, paste],
        [terminalPanel.id, '\r'],
      ]);
      expect(enterAt - stagedAt).toBeGreaterThanOrEqual(600 + 300);
      expect(result).toMatchObject({
        ok: true,
        verifiedSubmitted: true,
        inputBytes: Buffer.byteLength(paste, 'utf8') + 1,
      });
    });

    it('pastes long single-line Codex text before the Codex submit sequence', async () => {
      vi.useFakeTimers();
      vi.mocked(terminalPanelManager.isBracketedPasteEnabled).mockReturnValue(true);
      const text = 'x'.repeat(600);
      let staged = false;
      let submitted = false;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') submitted = true;
        else staged = true;
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (submitted ? 2 : staged ? 1 : 0));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => (submitted
        ? terminalSnapshot('Working\n›', 'active')
        : terminalSnapshot(staged ? '› [Pasted Content 600 chars]' : '› Ask Codex to do anything', 'idle')));

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: text }]);
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await pending;

      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
        [terminalPanel.id, `\x1b[200~${text}\x1b[201~`],
        [terminalPanel.id, '\r'],
      ]);
      expect(result).toMatchObject({ ok: true, sequenceName: 'enter-cr', verifiedSubmitted: true });
    });

    it('pastes multi-line and long single-line text into an Antigravity composer before pressing Enter', async () => {
      vi.useFakeTimers();
      vi.mocked(terminalPanelManager.isBracketedPasteEnabled).mockReturnValue(true);
      const agyComposer = (content: string) => `${rule}\n>${content ? ` ${content}` : ''}\n${rule}\n? for shortcuts\n`;
      let stagedAt = -1;
      let enterAt = -1;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') enterAt = Date.now();
        else stagedAt = Date.now();
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (stagedAt < 0 ? 0 : enterAt < 0 ? 1 : 2));
      vi.mocked(terminalPanelManager.getLastOutputAt).mockImplementation(() => (stagedAt < 0 || enterAt >= 0
        ? undefined
        : new Date(Math.min(Date.now(), stagedAt + 600)).toISOString()));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        stagedAt < 0
          ? agyComposer('')
          : enterAt < 0 ? agyComposer('[Pasted text #1 +2 lines]') : `  ● Generating · 1s\n${agyComposer('')}`,
        enterAt < 0 ? 'idle' : 'active',
        'agy',
      ));

      const submitPending = createRegistry().invoke('runpane:panels:submit', [{
        panelId: terminalPanel.id,
        input: 'First line\r\nSecond line\r\nThird line\r\n',
        expectReport: false,
      }]);
      await vi.advanceTimersByTimeAsync(10_000);
      const submitResult = await submitPending;

      const paste = '\x1b[200~First line\nSecond line\nThird line\x1b[201~';
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
        [terminalPanel.id, paste],
        [terminalPanel.id, '\r'],
      ]);
      expect(enterAt - stagedAt).toBeGreaterThanOrEqual(600 + 300);
      expect(submitResult).toMatchObject({
        ok: true,
        inputBytes: Buffer.byteLength(paste, 'utf8') + 1,
      });

      vi.mocked(terminalPanelManager.writeToTerminal).mockClear();
      vi.mocked(panelManager.createPanel).mockImplementation(async request => createdTerminalPanel(request));
      vi.mocked(panelManager.getPanel).mockImplementation(() => {
        const request = vi.mocked(panelManager.createPanel).mock.calls[0]?.[0];
        return request ? createdTerminalPanel(request) : undefined;
      });
      const singleLineLong = 'x'.repeat(1001);
      let createStaged = false;
      let createEnters = 0;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') createEnters += 1;
        else createStaged = true;
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (createStaged ? createEnters + 1 : 0));
      vi.mocked(terminalPanelManager.getLastOutputAt).mockReset();
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        !createStaged
          ? agyComposer('')
          : createEnters < 2 ? agyComposer('[Pasted text #1 1001 chars]') : `  ● Generating · 1s\n${agyComposer('')}`,
        createEnters < 2 ? 'idle' : 'active',
        'agy',
      ));

      const createPending = createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id },
        waitReady: true,
        readyTimeoutMs: 100,
        panes: [{ name: 'agy-long', tool: { agent: 'agy', initialInput: singleLineLong } }],
        source: 'user',
      }]);
      await vi.advanceTimersByTimeAsync(10_000);
      await createPending;

      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
        ['panel-1', `\x1b[200~${singleLineLong}\x1b[201~`],
        ['panel-1', '\r'],
        ['panel-1', '\r'],
      ]);

      vi.mocked(terminalPanelManager.writeToTerminal).mockClear();
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);
      let selectorOpened = false;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data !== '\r') selectorOpened = true;
      });
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        selectorOpened
          ? `${rule}\n> [Pasted text #1 +1 lines]\n${rule}\n  Keyboard: ↑/↓ Navigate · enter Confirm · esc Cancel\n  ? for shortcuts\n`
          : agyComposer(''),
        'idle',
        'agy',
      ));

      const blockedPending = registry.invoke('runpane:panels:submit', [{
        panelId: terminalPanel.id,
        input: 'First line\nSecond line',
        expectReport: true,
      }]);
      await vi.advanceTimersByTimeAsync(10_000);
      const blockedResult = await blockedPending;

      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
        [terminalPanel.id, '\x1b[200~First line\nSecond line\x1b[201~'],
      ]);
      expect(blockedResult).toMatchObject({
        ok: false,
        inputBytes: Buffer.byteLength('\x1b[200~First line\nSecond line\x1b[201~', 'utf8'),
        blocked: { kind: 'composer-unknown' },
      });
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toBeUndefined();

      vi.mocked(terminalPanelManager.writeToTerminal).mockClear();
      let exitedMidPaste = false;
      vi.mocked(terminalPanelManager.getForegroundProcess).mockImplementation(() => (
        exitedMidPaste ? { name: 'zsh', isShell: true } : { name: 'agy', isShell: false }
      ));
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data !== '\r') exitedMidPaste = true;
      });
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        exitedMidPaste ? '$ ' : agyComposer(''),
        'idle',
        exitedMidPaste ? undefined : 'agy',
      ));

      const notifyPending = expect(submitOnlyToAgent(terminalPanel.id, () => registry.invoke('runpane:panels:submit', [{
        panelId: terminalPanel.id,
        input: 'First line\nSecond line',
        expectReport: false,
      }]))).rejects.toMatchObject({ code: 'ERR_NOTIFY_TAB_NOT_AGENT' });
      await vi.advanceTimersByTimeAsync(10_000);
      await notifyPending;
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
        [terminalPanel.id, '\x1b[200~First line\nSecond line\x1b[201~'],
      ]);
    });

    it('types short single-line text without a paste even when the agent accepts one', async () => {
      vi.useFakeTimers();
      vi.mocked(terminalPanelManager.isBracketedPasteEnabled).mockReturnValue(true);
      let staged = false;
      let enters = 0;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') enters += 1;
        else staged = true;
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (staged ? enters + 1 : 0));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        !staged ? claudeComposer('') : enters === 0 ? claudeComposer('Continue') : `✻ Working\n${claudeComposer('')}`,
        'idle',
        'claude',
      ));

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Continue\n' }]);
      await vi.advanceTimersByTimeAsync(5_000);
      await pending;

      expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, terminalPanel.id, 'Continue');
      expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, terminalPanel.id, '\r');
    });

    it('stages text for a busy Claude and sends Enter on its own, which Claude queues', async () => {
      vi.useFakeTimers();
      let staged = false;
      let enters = 0;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') enters += 1;
        else staged = true;
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (staged ? enters + 1 : 0));
      vi.mocked(terminalPanelManager.getLastOutputAt).mockImplementation(() => new Date().toISOString());
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        `✻ Running 3 subagents… (esc to interrupt)\n${claudeComposer(staged && enters === 0 ? 'Also check the tests' : '')}`,
        'active',
        'claude',
      ));

      const pending = createRegistry().invoke('runpane:panels:submit', [{
        panelId: terminalPanel.id,
        input: 'Also check the tests',
      }]);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
        [terminalPanel.id, 'Also check the tests'],
        [terminalPanel.id, '\r'],
      ]);
      expect(result).toMatchObject({ ok: true, verifiedSubmitted: true });
    });

    it('writes the prompt to a private file and submits a one-line pointer to it', async () => {
      vi.useFakeTimers();
      let staged = false;
      let enters = 0;
      let stagedText = '';
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') enters += 1;
        else {
          staged = true;
          stagedText = data;
        }
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (staged ? enters + 1 : 0));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        !staged ? claudeComposer('') : enters === 0 ? claudeComposer(stagedText) : `✻ Working\n${claudeComposer('')}`,
        'idle',
        'claude',
      ));

      const pending = createRegistry().invoke('runpane:panels:submit', [{
        panelId: terminalPanel.id,
        input: '!Line one\r\nLine two\r\n',
        asFilePointer: true,
      }]);
      // The prompt file is written with real I/O before anything is typed.
      await vi.waitFor(() => expect(terminalPanelManager.writeToTerminal).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(5_000);
      // SAFETY: The panels:submit handler resolves to a RunpanePanelSubmitResult.
      const result = await pending as { promptFile?: string; warnings?: unknown; ok: boolean };

      const promptFile = result.promptFile ?? '';
      expect(path.dirname(promptFile)).toBe(path.join(process.env.PANE_DIR ?? '', 'prompts', session.id));
      expect(fs.readFileSync(promptFile, 'utf8')).toBe('!Line one\nLine two\n');
      if (process.platform !== 'win32') {
        expect(fs.statSync(promptFile).mode & 0o777).toBe(0o600);
      }
      expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, terminalPanel.id, `Read and follow ${promptFile}`);
      expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(2, terminalPanel.id, '\r');
      // The pointer line, not the file's `!`, is what Claude reads.
      expect(result.warnings).toBeUndefined();
      expect(result.ok).toBe(true);
    });

    it('warns without rewriting when Claude text starts with a character Claude gives a meaning', async () => {
      vi.useFakeTimers();
      let staged = false;
      let enters = 0;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') enters += 1;
        else staged = true;
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (staged ? enters + 1 : 0));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        !staged ? claudeComposer('') : enters === 0 ? claudeComposer('! git status') : `✻ Working\n${claudeComposer('')}`,
        'idle',
        'claude',
      ));

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: '! git status' }]);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(terminalPanelManager.writeToTerminal).toHaveBeenNthCalledWith(1, terminalPanel.id, '! git status');
      expect(result).toMatchObject({ warnings: [{ code: 'leading-bang-runs-shell' }] });
    });

    it('launches a long or multi-line create prompt from a private prompt file instead of typing it', async () => {
      vi.mocked(panelManager.createPanel).mockImplementation(async request => createdTerminalPanel(request));

      await createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{ name: 'long', tool: { agent: 'claude', initialInput: 'Line one with !bang\r\nLine two\r\n' } }],
      }]);

      const state = createdInitialState();
      expect(state).toMatchObject({
        initialInput: 'Line one with !bang\nLine two',
        initialInputMode: 'argument',
        initialInputSubmitStrategy: 'enter',
      });
      expect(path.dirname(state.initialInputFile ?? '')).toBe(path.join(process.env.PANE_DIR ?? '', 'prompts', session.id));
      expect(fs.readFileSync(state.initialInputFile ?? '', 'utf8')).toBe('Line one with !bang\nLine two\n');
    });

    it('launches a short prompt with a tab from the prompt file, since a typed tab is shell completion', async () => {
      vi.mocked(panelManager.createPanel).mockImplementation(async request => createdTerminalPanel(request));

      await createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{ name: 'tab', tool: { agent: 'claude', initialInput: 'Rename\tcolumns' } }],
      }]);

      expect(fs.readFileSync(createdInitialState().initialInputFile ?? '', 'utf8')).toBe('Rename\tcolumns\n');
    });

    it('keeps a short single-line create prompt as a launch argument', async () => {
      vi.mocked(panelManager.createPanel).mockImplementation(async request => createdTerminalPanel(request));

      await createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{ name: 'short', tool: { agent: 'claude', initialInput: 'Plan issue 42' } }],
      }]);

      expect(createdInitialState()).toMatchObject({ initialInput: 'Plan issue 42', initialInputMode: 'argument' });
      expect(createdInitialState().initialInputFile).toBeUndefined();
    });

    it.each([
      ['claude', 'enter'],
      ['codex', 'codex-ctrl-enter'],
    ] as const)('hands a long %s create prompt to the composer when the shell cannot read a prompt file', async (agent, strategy) => {
      vi.mocked(terminalPanelManager.launchShellReadsPromptFile).mockReturnValue(false);
      vi.mocked(panelManager.createPanel).mockImplementation(async request => createdTerminalPanel(request));

      await createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{ name: 'pwsh', tool: { agent, initialInput: 'Line one\nLine two' } }],
      }]);

      const state = createdInitialState();
      expect(state.initialInputMode).toBeUndefined();
      expect(state.initialInputFile).toBeUndefined();
      expect(state).toMatchObject({ initialInput: 'Line one\nLine two', initialInputSubmitStrategy: strategy });
    });

    it('hands even a short create prompt to the composer when the launch shell is not POSIX', async () => {
      vi.mocked(terminalPanelManager.launchShellIsPosix).mockReturnValue(false);
      vi.mocked(panelManager.createPanel).mockImplementation(async request => createdTerminalPanel(request));

      await createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{ name: 'pwsh', tool: { agent: 'claude', initialInput: 'Fix "quoted" names' } }],
      }]);

      expect(createdInitialState().initialInputMode).toBeUndefined();
      expect(createdInitialState()).toMatchObject({ initialInput: 'Fix "quoted" names', initialInputSubmitStrategy: 'enter' });
    });

    it('sends a create prompt as a pointer to its file with --as-file-pointer', async () => {
      vi.mocked(panelManager.createPanel).mockImplementation(async request => createdTerminalPanel(request));

      // SAFETY: The panes:create handler resolves to a RunpanePaneCreateResult.
      const result = await createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id },
        panes: [{
          name: 'pointer',
          tool: { agent: 'codex', initialInput: 'Step one\nStep two', initialInputAsFilePointer: true },
        }],
      }]) as { items: Array<{ promptFile?: string }> };

      const promptFile = result.items[0]?.promptFile ?? '';
      expect(fs.readFileSync(promptFile, 'utf8')).toBe('Step one\nStep two\n');
      expect(createdInitialState()).toMatchObject({
        initialInput: `Read and follow ${promptFile}`,
        initialInputMode: 'argument',
      });
      expect(createdInitialState().initialInputFile).toBeUndefined();
    });

    it('writes a Session worker\'s prompt and attachments into its worktree, hidden from git, and grants read access to the Session folder', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-pointer-'));
      const worktree = path.join(root, 'worktree');
      fs.mkdirSync(worktree);
      execFileSync('git', ['init', '-q'], { cwd: worktree });
      const mockup = path.join(root, 'mockup.png');
      fs.writeFileSync(mockup, 'png bytes');
      const sessionFolder = path.join(process.env.PANE_DIR ?? '', 'sessions', 'orch-1');
      fs.mkdirSync(sessionFolder, { recursive: true });
      const base = createServices();
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: { ...base.sessionManager, getSession: vi.fn(() => ({ ...session, worktreePath: worktree })) } as never,
        // SAFETY: The handler under test reads only approvalSession from the Sessions manager.
        orchestrationSessionManager: { approvalSession: () => ({ id: 'orch-1' }) } as never,
      });
      vi.mocked(panelManager.createPanel).mockImplementation(async request => createdTerminalPanel(request));

      // SAFETY: The panels:create handler resolves to a RunpanePanelCreateResult.
      const result = await createRegistry(services).invoke('runpane:panels:create', [{
        paneId: session.id,
        tool: { agent: 'claude', initialInput: 'Build it', initialInputAsFilePointer: true, initialInputAttachments: [mockup] },
      }]) as { promptFile?: string; attachments?: string[] };

      const promptFile = result.promptFile ?? '';
      const [copy = ''] = result.attachments ?? [];
      expect(path.dirname(promptFile)).toBe(path.join(fs.realpathSync.native(worktree), '.pane', 'prompts'));
      expect(fs.readFileSync(promptFile, 'utf8')).toBe('Build it\n');
      expect(path.dirname(copy)).toBe(promptFile.replace(/\.md$/u, ''));
      expect(fs.readFileSync(copy, 'utf8')).toBe('png bytes');
      expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: worktree, encoding: 'utf8' })).toBe('');
      const state = createdInitialState();
      // The pointer line names the files relative to the worktree, where the agent starts; promptFile stays absolute.
      const relative = (file: string): string => path.relative(fs.realpathSync.native(worktree), file);
      expect(relative(promptFile)).toMatch(/^\.pane[\\/]prompts[\\/]/u);
      expect(state.initialInput).toBe(`Read and follow ${relative(promptFile)} (attached: ${relative(copy)})`);
      expect(state.sessionFolder).toBe(sessionFolder);
      // Windows launches get only PANE_SESSION_DIR.
      expect(state.launchCommand).toBe(process.platform === 'win32' ? 'claude --dangerously-skip-permissions' : `claude --dangerously-skip-permissions --settings '${JSON.stringify({
        permissions: {
          additionalDirectories: [sessionFolder],
          deny: [`Edit(/${sessionFolder}/**)`],
        },
      })}'`);
    });

    it('refuses attachments without a prompt file to list them in', async () => {
      await expect(createRegistry().invoke('runpane:panels:create', [{
        paneId: session.id,
        tool: { agent: 'claude', initialInput: 'Build it', initialInputAttachments: ['/tmp/mockup.png'] },
      }])).rejects.toMatchObject({ code: 'ERR_ATTACHMENT_NEEDS_FILE_POINTER' });
    });

    it('stages a wrapped Claude\'s long create prompt as a paste and submits it with its own Enter', async () => {
      vi.useFakeTimers();
      vi.mocked(terminalPanelManager.isBracketedPasteEnabled).mockReturnValue(true);
      vi.mocked(panelManager.createPanel).mockImplementation(async request => createdTerminalPanel(request));
      vi.mocked(panelManager.getPanel).mockImplementation(() => {
        const request = vi.mocked(panelManager.createPanel).mock.calls[0]?.[0];
        return request ? createdTerminalPanel(request) : undefined;
      });
      let staged = false;
      let enters = 0;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r') enters += 1;
        else staged = true;
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (staged ? enters + 1 : 0));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        !staged ? claudeComposer('') : enters === 0 ? claudeComposer('[Pasted text #1 +1 lines]') : `✻ Working\n${claudeComposer('')}`,
        enters === 0 ? 'idle' : 'active',
        'claude',
      ));

      const pending = createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id },
        waitReady: true,
        readyTimeoutMs: 100,
        panes: [{
          name: 'farm',
          tool: { command: 'agent-farm run free-range', agentType: 'claude', initialInput: 'Line one\nLine two' },
        }],
      }]);
      await vi.advanceTimersByTimeAsync(20_000);
      const result = await pending;

      expect(createdInitialState()).toMatchObject({ launchMode: 'wrapped', initialInputSubmitStrategy: 'enter' });
      expect(createdInitialState().initialInputMode).toBeUndefined();
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([
        ['panel-1', '\x1b[200~Line one\nLine two\x1b[201~'],
        ['panel-1', '\r'],
      ]);
      expect(result).toMatchObject({
        ok: true,
        items: [{ ok: true, initialInput: { submitted: true, verifiedSubmitted: true } }],
      });
    });
  });

  describe('starting message for a wrapper launch', () => {
    const rule = '─'.repeat(40);
    const claudeComposer = (content: string) => `${rule}\n❯ ${content}\n${rule}\n`;
    const codexScreen = (content: string) => `>_ OpenAI Codex (v0.160.1)\n\n› ${content}\n\n  gpt-5.6 high\n  ? for shortcuts`;
    let stored: ToolPanel | undefined;

    beforeEach(() => {
      stored = undefined;
      vi.mocked(panelManager.createPanel).mockImplementation(async (request) => {
        stored = {
          id: 'panel-1', sessionId: session.id, type: 'terminal', title: request.title ?? '',
          // SAFETY: The terminal panel mock keeps the terminal customState it was created with.
          state: { isActive: false, customState: { ...(request.initialState as TerminalPanelState) } },
          metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
        };
        return stored;
      });
      vi.mocked(panelManager.getPanel).mockImplementation(() => stored);
      vi.mocked(panelManager.updatePanel).mockImplementation(async (_panelId, updates) => {
        if (stored && updates.state) stored = { ...stored, state: updates.state };
      });
    });

    // SAFETY: createPanel above stores the terminal customState it was given; updatePanel keeps it a terminal state.
    const storedState = (): TerminalPanelState => (stored?.state.customState ?? {}) as TerminalPanelState;
    const createWrapper = (tool: { initialInput: string; agentType?: 'claude' | 'codex' }, extra: { waitReady?: boolean; readyTimeoutMs?: number } = {}) =>
      createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id }, ...extra,
        panes: [{ name: 'farm', tool: { command: 'agent-farm run greenfield/planner:opus', ...tool } }],
      }]);

    /** A wrapper that prints for `wrapperPolls` screen reads, then shows `agent`; staged text and Enter drive its composer. */
    function scriptWrapper(agent: 'claude' | 'codex', options: { keepsStagedText?: boolean } = {}) {
      let reads = 0;
      let staged = '';
      let enters = 0;
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r' || data === '\x1b[13;5u\r') enters += 1;
        else staged = data;
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (staged ? 1 + enters : 0));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => {
        reads += 1;
        if (reads <= 3) return { ...terminalSnapshot('Building agent bundle...\n', 'idle'), isCliPanel: false, isCliReady: false, agentType: undefined };
        const content = enters > 0 && !options.keepsStagedText ? '' : staged;
        const text = agent === 'claude' ? claudeComposer(content) : codexScreen(content || 'Ask Codex to do anything');
        return terminalSnapshot(enters > 0 && !options.keepsStagedText ? `✻ Working\n${text}` : text, 'idle', agent);
      });
      findUserTurnSince.mockImplementation(async () => (enters > 0 && !options.keepsStagedText
        ? { state: 'taken' as const, file: '/transcript.jsonl' }
        : { state: null, file: '/transcript.jsonl' }));
      return { writes: () => vi.mocked(terminalPanelManager.writeToTerminal).mock.calls.map(call => call[1]) };
    }

    it('waits for the detected Claude, stages the pointer and submits it with its own Enter', async () => {
      vi.useFakeTimers();
      const wrapper = scriptWrapper('claude');
      const pending = createWrapper({ initialInput: 'Read and follow /tmp/prompt.md' }, { waitReady: true, readyTimeoutMs: 30_000 });
      await vi.advanceTimersByTimeAsync(20_000);
      const result = await pending;

      // Pane claimed the message at create, so the terminal manager never types it too.
      expect(vi.mocked(panelManager.createPanel).mock.calls[0]?.[0].initialState).toMatchObject({ initialInputSentAt: expect.any(String) });
      expect(wrapper.writes()).toEqual(['Read and follow /tmp/prompt.md', '\r']);
      expect(result).toMatchObject({
        ok: true,
        items: [{
          ok: true,
          readiness: { ok: true, state: { agentType: 'claude' } },
          initialInput: { delivered: true, verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'transcript' } },
        }],
      });
    });

    it('submits to a detected Codex with Ctrl+Enter', async () => {
      vi.useFakeTimers();
      const wrapper = scriptWrapper('codex');
      const pending = createWrapper({ initialInput: 'say hi' }, { waitReady: true, readyTimeoutMs: 30_000 });
      await vi.advanceTimersByTimeAsync(20_000);
      const result = await pending;

      expect(wrapper.writes()).toEqual(['say hi', '\x1b[13;5u\r']);
      expect(result).toMatchObject({ items: [{ ok: true, initialInput: { strategy: 'codex-ctrl-enter', verifiedSubmitted: true } }] });
    });

    it.each([
      ['claude', 'codex', '\x1b[13;5u\r'],
      ['codex', 'claude', '\r'],
    ] as const)('uses the ready wrapper agent for initial input when %s starts %s', async (agentType, actual, submit) => {
      vi.useFakeTimers();
      const wrapper = scriptWrapper(actual);
      const pending = createWrapper({ agentType, initialInput: 'say hi' }, { waitReady: true, readyTimeoutMs: 30_000 });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await pending).toMatchObject({ items: [{
        readiness: { ok: true, state: { agentType: actual } },
        initialInput: { verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'transcript' } },
      }] });
      expect(wrapper.writes()).toEqual(['say hi', submit]);
    });

    it('fails the create when the detected agent keeps the message in its composer', async () => {
      vi.useFakeTimers();
      scriptWrapper('claude', { keepsStagedText: true });
      const pending = createWrapper({ initialInput: 'say hi' }, { waitReady: true, readyTimeoutMs: 30_000 });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await pending).toMatchObject({
        ok: false,
        items: [{
          ok: false,
          initialInput: {
            verifiedSubmitted: false,
            blocked: { kind: 'submission_unverified' },
            nextCommand: 'runpane panels screen --panel panel-1 --limit 80 --json',
          },
        }],
      });
    });

    it('types nothing and reports it when no supported agent appears', async () => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
        ...terminalSnapshot('Building agent bundle...\n', 'idle'), isCliPanel: false, isCliReady: false, agentType: undefined,
      });
      const result = await createWrapper({ initialInput: 'say hi' }, { waitReady: true, readyTimeoutMs: 30 });

      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      expect(terminalPanelManager.deliverPendingInitialInput).not.toHaveBeenCalled();
      expect(storedState().initialInputError).toContain('not sent');
      expect(result).toMatchObject({
        ok: false,
        items: [{
          ok: false,
          readiness: { ok: false, reason: { code: 'no-agent-detected' } },
          initialInput: { delivered: false, verifiedSubmitted: false, error: { message: expect.stringContaining('not sent') } },
        }],
      });
    });

    it('reports why the agent was not ready in failure telemetry', async () => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
        ...terminalSnapshot('Building agent bundle...\n', 'idle'), isCliPanel: false, isCliReady: false, agentType: undefined,
      });
      const services = createServices();
      await createRegistry(services).invoke('runpane:panes:create', [{
        repo: { id: project.id }, waitReady: true, readyTimeoutMs: 30,
        panes: [{ name: 'farm', tool: { command: 'agent-farm run greenfield/planner:opus', initialInput: 'say hi' } }],
      }]);

      expect(services.analyticsManager?.track).toHaveBeenCalledWith('runpane_local_control_failed', expect.objectContaining({
        action: 'panes:create', failure_kind: 'handled', error_code: 'no-agent-detected',
      }));
    });

    it('holds the message for the agent when a startup prompt blocks it', async () => {
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({
        ...terminalSnapshot('Trust this repository workspace? [y/N] ', 'idle'), isCliPanel: false, isCliReady: false, agentType: undefined,
      });
      const result = await createWrapper({ initialInput: 'say hi' }, { waitReady: true, readyTimeoutMs: 1_000 });

      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      expect(terminalPanelManager.deliverPendingInitialInput).toHaveBeenCalledWith('panel-1');
      expect(storedState().initialInputSentAt).toBeUndefined();
      expect(result).toMatchObject({
        ok: false,
        items: [{
          readiness: { blocked: { kind: 'first-run-dialog' } },
          initialInput: { delivered: false, verifiedSubmitted: false },
        }],
      });
    });

    it('returns at once without --wait-ready and says the message was not awaited', async () => {
      const result = await createWrapper({ initialInput: 'say hi' });

      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      // The terminal manager delivers it once the agent is identified and ready.
      expect(storedState().initialInputSentAt).toBeUndefined();
      expect(result).toMatchObject({
        ok: true,
        items: [{
          ok: true,
          initialInput: {
            delivered: false,
            submitted: false,
            verifiedSubmitted: false,
            delivery: { state: 'unknown', message: expect.stringContaining('did not wait') },
            nextCommand: 'runpane panels wait --panel panel-1 --for ready --timeout-ms 30000 --json',
          },
        }],
      });
    });
  });

  describe('starting message as a launch argument', () => {
    let stored: ToolPanel | undefined;

    beforeEach(() => {
      vi.mocked(panelManager.createPanel).mockImplementation(async (request) => {
        stored = {
          id: 'panel-1', sessionId: session.id, type: 'terminal', title: request.title ?? '',
          // SAFETY: The terminal panel mock keeps the terminal customState it was created with; the launch marks it sent.
          state: { isActive: false, customState: { ...(request.initialState as TerminalPanelState), initialInputSentAt: '2026-01-01T00:02:00.000Z' } },
          metadata: { createdAt: '2026-01-01T00:00:00.000Z', lastActiveAt: '2026-01-01T00:01:00.000Z', position: 0 },
        };
        return stored;
      });
      vi.mocked(panelManager.getPanel).mockImplementation(() => stored);
    });

    it('waits a bounded time for the transcript before calling a Claude launch prompt delivered', async () => {
      vi.useFakeTimers();
      // Just after the launch wrote the prompt argument.
      vi.setSystemTime(new Date('2026-01-01T00:02:00.500Z'));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('─'.repeat(40) + '\n❯ \n' + '─'.repeat(40), 'idle', 'claude'));
      let reads = 0;
      findUserTurnSince.mockImplementation(async () => (++reads >= 4 ? { state: 'taken' as const, file: '/t.jsonl' } : { state: null, file: '/t.jsonl' }));
      const pending = createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id }, waitReady: true, readyTimeoutMs: 1_000,
        panes: [{ name: 'argv', tool: { agent: 'claude', initialInput: 'say hi' } }],
      }]);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await pending).toMatchObject({
        ok: true,
        items: [{ ok: true, initialInput: { strategy: 'argument', verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'transcript' } } }],
      });
    });

    it('fails a Claude launch prompt the transcript never shows', async () => {
      vi.useFakeTimers();
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('─'.repeat(40) + '\n❯ \n' + '─'.repeat(40), 'idle', 'claude'));
      findUserTurnSince.mockResolvedValue({ state: null, file: '/t.jsonl' });
      const pending = createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id }, waitReady: true, readyTimeoutMs: 1_000,
        panes: [{ name: 'argv', tool: { agent: 'claude', initialInput: 'say hi' } }],
      }]);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await pending).toMatchObject({
        ok: false,
        items: [{ ok: false, initialInput: { strategy: 'argument', verifiedSubmitted: false, delivery: { state: 'unknown', evidence: 'argv' } } }],
      });
    });

    // Cursor is not supported on Windows repos.
    it.skipIf(process.platform === 'win32')('keeps Cursor\'s launch prompt unknown with a no-probe message, and ok follows readiness', async () => {
      vi.useFakeTimers();
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('→ Plan, search, build anything', 'idle', 'cursor'));
      const pending = createRegistry().invoke('runpane:panes:create', [{
        repo: { id: project.id }, waitReady: true, readyTimeoutMs: 1_000,
        panes: [{ name: 'argv', tool: { agent: 'cursor', initialInput: 'say hi' } }],
      }]);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await pending).toMatchObject({
        ok: true,
        items: [{
          ok: true,
          initialInput: {
            verifiedSubmitted: false,
            verification: 'unverifiable',
            delivery: { state: 'unknown', message: expect.stringContaining('cannot verify') },
          },
        }],
      });
    });
  });

  describe('worker reports', () => {
    const claudeWorker: ToolPanel = {
      ...terminalPanel,
      title: 'Claude',
      state: { isActive: true, customState: { agentType: 'claude', isCliPanel: true } },
    };
    let stored: ToolPanel;

    beforeEach(() => {
      stored = structuredClone(claudeWorker);
      vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) => (panelId === stored.id ? stored : undefined));
      vi.mocked(panelManager.getPanelsForSession).mockImplementation(() => [stored]);
      // The panel store merges state writes; keep the latest one, as it would be after a restart.
      vi.mocked(panelManager.updatePanel).mockImplementation(async (_panelId, updates) => {
        if (updates.state) stored = { ...stored, state: updates.state };
      });
    });

    it('lands a report with --todo while To-dos is off, and stores it without the to-do (T-39)', async () => {
      // SAFETY: Only recordAgentReport is reached by the report handler, and it is stubbed below.
      const orchestrationSessionManager = Object.create(OrchestrationSessionManager.prototype) as OrchestrationSessionManager;
      vi.spyOn(orchestrationSessionManager, 'recordAgentReport').mockResolvedValue([]);
      const registry = createRegistry(createServices({ orchestrationSessionManager }));

      const result = await registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Which PDF library?', todo: 'T-404' }]);

      expect(result.report).toMatchObject({ state: 'blocked', question: 'Which PDF library?' });
      expect(result.report).not.toHaveProperty('todo');
      expect(result.report).not.toHaveProperty('installId');
      expect(result.warnings ?? []).not.toContainEqual(expect.stringContaining('was not checked on this machine'));
      expect(stored.state.customState).not.toHaveProperty('agentReport.todo');
    });

    it("records the tab a blocked report says to act in, by its title, and refuses one that is not this Pane's (#1975)", async () => {
      const registry = createRegistry();
      const signIn: ToolPanel = { ...terminalPanel, id: 'signin-tab', type: 'browser', title: 'Stripe sign-in' };
      vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) => (panelId === signIn.id ? signIn : panelId === terminalPanel.id ? stored : panelId === 'elsewhere' ? { ...signIn, id: 'elsewhere', sessionId: 'other-pane' } : undefined));
      const report = (extra: { actIn?: string }) => registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Sign in to Stripe so I can read the invoices?', ...extra }]);

      // Asking for a sign-in with no tab or page to do it in is refused, and nothing is recorded.
      await expect(report({})).rejects.toMatchObject({ code: 'ERR_NOTIFY_SIGNIN_LINK', next: expect.stringContaining('--act-in') });
      expect(stored.state.customState).not.toHaveProperty('agentReport');
      expect((await report({ actIn: 'signin-tab' })).report).toMatchObject({ state: 'blocked', actIn: { panel: 'signin-tab', label: 'Stripe sign-in' } });
      await expect(report({ actIn: 'elsewhere' })).rejects.toMatchObject({ code: 'ERR_REPORT_ACT_IN' });
      await expect(report({ actIn: 'no-such-tab' })).rejects.toMatchObject({ code: 'ERR_REPORT_ACT_IN', next: expect.stringContaining('runpane panels list') });
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'ready', actIn: 'signin-tab' }])).rejects.toThrow('act-in goes only with state blocked');
      // The state is what's wrong, even with a tab that isn't this Pane's.
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'ready', actIn: 'no-such-tab' }])).rejects.toThrow('act-in goes only with state blocked');
    });

    it('names an acknowledged answer Pane could not type into its worker tab, and never one still queued for it (#1976)', async () => {
      // SAFETY: The inbox handler only calls get, stubbed below.
      const orchestrationSessionManager = Object.create(OrchestrationSessionManager.prototype) as OrchestrationSessionManager;
      // SAFETY: Bulk acknowledgement only reads the Session id.
      vi.spyOn(orchestrationSessionManager, 'get').mockResolvedValue({ id: 'session-a' } as Awaited<ReturnType<OrchestrationSessionManager['get']>>);
      const services = createServices({ orchestrationSessionManager, workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);
      const store = services.approvalStore;
      if (!store) throw new Error('the handlers create the approval store');
      const answered = (extra: Partial<NotifyItem>): NotifyItem => ({
        id: 'q-9', ui: 'options', title: 'Q-9: Id or number?', state: 'answered', createdAt: 1_000, resolvedAt: 2_000, answerSummary: 'Invoice id',
        source: { name: 'api-fix', agent: 'Claude', paneId: session.id, panelId: terminalPanel.id }, ...extra,
      });
      vi.spyOn(store, 'recordDecision').mockReturnValue(true);
      const ack = () => registry.invoke('runpane:inbox:ack', [{ ids: ['q-9'], decision: 'D-3' }]);

      vi.spyOn(store, 'readItem').mockReturnValue(answered({ undelivered: { reason: 'Pane can not see what runs in its tab', at: 3_000 } }));
      const failed = { acknowledged: ['q-9'], undelivered: [{ id: 'q-9', answer: 'Invoice id', worker: 'api-fix', panelId: terminalPanel.id, undelivered: 'Pane can not see what runs in its tab' }] };
      expect(await ack()).toMatchObject(failed);
      vi.spyOn(services.sessionInbox!, 'ackAll').mockReturnValue(['q-9']);
      expect(await registry.invoke('runpane:inbox:ack', [{ all: true, session: 'session-a' }])).toMatchObject(failed);
      // Queued: Pane types it at the tab's next prompt, so passing it on as well would deliver it twice.
      vi.mocked(store.readItem).mockReturnValue(answered({}));
      expect(await ack()).toEqual({ ok: true, acknowledged: ['q-9'], unknown: [] });
      // One that reached the tab says nothing more.
      vi.mocked(store.readItem).mockReturnValue(answered({ delivered: { via: 'tab', at: 3_000 } }));
      expect(await ack()).toEqual({ ok: true, acknowledged: ['q-9'], unknown: [] });
      // Words sent with a pick that no agent read are the person's to copy, not an answer to pass on.
      const said = { id: 't-1', text: 'Did the tests pass?', at: 1_500, submitted: true as const, picks: ['Merge it'] };
      vi.mocked(store.readItem).mockReturnValue(answered({ undelivered: { reason: 'its tab closed', at: 3_000 }, talk: [said], reply: { ...said, state: 'answer' } }));
      expect(await ack()).toEqual({ ok: true, acknowledged: ['q-9'], unknown: [] });
    });

    // T-181 review 2: the report's page check uses the scope of the approval the report becomes.
    it('checks a blocked report\'s Explainer page with the scope of its Session: a sibling folder there is fine, outside it is named', async () => {
      const session = sessionWorkspacePath('sess-pages');
      fs.mkdirSync(path.join(session, 'pages', 'q1'), { recursive: true });
      fs.mkdirSync(path.join(session, 'pages', 'shots'), { recursive: true });
      fs.writeFileSync(path.join(session, 'pages', 'shots', 'a.png'), 'A');
      const page = path.join(session, 'pages', 'q1', 'summary.html');
      fs.writeFileSync(page, '<img src="../shots/a.png">');
      const report = async (inSession: boolean) => {
        // SAFETY: Only recordAgentReport and approvalSession are reached by the report handler, and both are stubbed below.
        const orchestrationSessionManager = Object.create(OrchestrationSessionManager.prototype) as OrchestrationSessionManager;
        vi.spyOn(orchestrationSessionManager, 'recordAgentReport').mockResolvedValue([]);
        vi.spyOn(orchestrationSessionManager, 'approvalSession').mockReturnValue(inSession ? { id: 'sess-pages', name: 'Pages', paneId: 'owner' } : undefined);
        const registry = createRegistry(createServices({ orchestrationSessionManager }));
        return registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Q-1: which direction?', summaryPath: page, choices: [{ label: 'A', detail: 'Builds A.', recommended: true }, { label: 'B', detail: 'Builds B.' }] }]);
      };
      expect(((await report(true)).warnings ?? []).join('\n')).not.toContain('shots/a.png');
      expect((await report(false)).warnings).toContainEqual(expect.stringMatching(/^summary\.html references \.\.\/shots\/a\.png: outside/));
    });

    it('lands a report that still names a to-do, without the link and whatever the number, and touches no saved to-do', async () => {
      const todoDb = new Database(':memory:');
      const todoService = new TodoService(new TodoStore(todoDb), new FakeHost(), () => Date.UTC(2026, 10, 24, 9, 0));
      await todoService.create({ title: 'Saved earlier', startNow: false }, { kind: 'person' });
      const before = todoService.require(1);
      // SAFETY: Only recordAgentReport and approvalSession are reached by the report handler, and both are stubbed below.
      const orchestrationSessionManager = Object.create(OrchestrationSessionManager.prototype) as OrchestrationSessionManager;
      vi.spyOn(orchestrationSessionManager, 'recordAgentReport').mockResolvedValue([]);
      vi.spyOn(orchestrationSessionManager, 'approvalSession').mockReturnValue({ id: 'sess-b', name: 'Local', paneId: 'owner-b' });
      const services = createServices({ orchestrationSessionManager, todoService });
      vi.mocked(services.configManager.getConfig).mockReturnValue({ machineId: 'install-b', todosEnabled: true });
      const registry = createRegistry(services);
      for (const todo of ['T-1', 'T-99', 'not a number']) {
        const result = await registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Q-84: go?', todo }]);
        expect(result).toMatchObject({ ok: true, report: { state: 'blocked', question: 'Q-84: go?' } });
        expect(result.report).not.toHaveProperty('todo');
        expect(JSON.stringify(result.warnings ?? [])).not.toMatch(/T-\d|to-do/i);
      }
      expect(todoService.require(1)).toEqual(before);
      todoDb.close();
    });

    it('delivers progress only to subscribers and keeps the expected report and inbox separate', async () => {
      const panelId = terminalPanel.id;
      // SAFETY: Only the membership and report callbacks below are used.
      const orchestrationSessionManager = Object.create(OrchestrationSessionManager.prototype) as OrchestrationSessionManager;
      vi.spyOn(orchestrationSessionManager, 'memberSessionIds').mockReturnValue(['session-a']);
      vi.spyOn(orchestrationSessionManager, 'recordAgentReport').mockResolvedValue(['session-a']);
      const services = createServices({ orchestrationSessionManager });
      const registry = createRegistry(services);
      const expected = services.expectedReportTracker?.arm(panelId, new Date().toISOString());
      const wait = (kinds: string[]) => registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 5_000, kinds }]);
      const completion = wait(['agent.report', 'agent.blocked', 'panel.exited', 'pane.gone']);
      const progress = wait(['agent.progress']);
      const send = (summary: string) => registry.invoke('runpane:report', [{ panelId, state: 'working', summary }]);
      const current = async () => (await registry.invoke('runpane:panels:list', [{ paneId: session.id }])).panels[0];

      await send('Building');
      await expect(progress).resolves.toMatchObject({ entries: [{ kind: 'agent.progress', progress: 'Building' }] });
      await send('Testing 9 of 21');
      expect((await current()).progress).toBe('Testing 9 of 21');
      expect((await current()).report).toBeUndefined();
      expect(services.expectedReportTracker?.expectation(panelId)).toEqual(expected);
      expect(services.sessionInbox?.list('session-a')).toEqual([]);
      expect(orchestrationSessionManager.recordAgentReport).not.toHaveBeenCalled();
      expect((await registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 0 }])).entries).toEqual([]);

      await registry.invoke('runpane:report', [{ panelId, state: 'ready', summary: 'Passed' }]);
      await expect(completion).resolves.toMatchObject({ entries: [{ kind: 'agent.report', report: { state: 'ready' } }] });
      expect((await current()).progress).toBeUndefined();
      expect(services.expectedReportTracker?.expectation(panelId)).toBeUndefined();
      expect(services.sessionInbox?.list('session-a')).toMatchObject([{ kind: 'report' }]);
    });

    it('refuses progress after the worker has returned to its shell', async () => {
      const registry = createRegistry(createServices());
      const send = () => registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'working', summary: 'Testing' }]);
      await send();
      vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockResolvedValue(true);
      await expect(send()).rejects.toMatchObject({ code: 'ERR_PROGRESS_STOPPED' });
      expect(stored.progress).toBeUndefined();
    });

    it.each(['panel.exited', 'panel.stopped', 'panel.paused', 'agent.report.missing'] as const)('drops current progress on %s', async kind => {
      const services = createServices();
      const registry = createRegistry(services);
      const panelId = terminalPanel.id;
      await registry.invoke('runpane:report', [{ panelId, state: 'working', summary: 'Building' }]);
      services.workspaceJournal?.appendPaneEntry(session.id, { kind, panelId, source: 'agent' });
      const listed = await registry.invoke('runpane:panels:list', [{ paneId: session.id }]);
      expect(listed.panels[0].progress).toBeUndefined();
    });

    it('stores the latest report in the panel custom state and journals an opt-in agent.report', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-09-27T18:00:00.000Z'));
      // SAFETY: Only recordAgentReport is reached by the report handler, and it is stubbed below.
      const orchestrationSessionManager = Object.create(OrchestrationSessionManager.prototype) as OrchestrationSessionManager;
      const recordAgentReport = vi.spyOn(orchestrationSessionManager, 'recordAgentReport').mockResolvedValue(['session-a']);
      // The registry builds its own journal, which names Panes through the session manager.
      const services = createServices({ orchestrationSessionManager });
      const registry = createRegistry(services);

      const result = await registry.invoke('runpane:report', [{
        paneId: session.id,
        panelId: terminalPanel.id,
        state: 'ready',
        pr: 747,
        head: 'FC5DCE9',
        summary: `Opened PR 747. ${'x'.repeat(3_000)}`,
        summaryPath: '/tmp/report.md',
      }]);
      vi.useRealTimers();

      const report = {
        state: 'ready', pr: 747, head: 'fc5dce9', summary: `Opened PR 747. ${'x'.repeat(3_000)}`, summaryPath: '/tmp/report.md',
        reportedAt: '2026-09-27T18:00:00.000Z',
      };
      expect(result).toEqual({ ok: true, generation: 0, liveWatchers: 0, paneId: session.id, panelId: terminalPanel.id, report, sessionIds: ['session-a'] });
      expect(stored.state.customState).toMatchObject({ agentType: 'claude', isCliPanel: true, agentReport: report });
      expect(recordAgentReport).toHaveBeenCalledWith(terminalPanel.id, report);

      // Consumers that do not list agent.report never receive it; released CLIs reject unknown kinds.
      expect((await registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 0 }])).entries).toEqual([]);
      const optedIn = await registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 0, kinds: ['agent.ready', 'agent.report'] }]);
      expect(optedIn.entries).toEqual([expect.objectContaining({
        kind: 'agent.report',
        paneId: session.id,
        paneName: session.name,
        panelId: terminalPanel.id,
        panelTitle: 'Claude',
        agentType: 'claude',
        source: 'agent',
        report: expect.objectContaining({ state: 'ready', pr: 747, head: 'fc5dce9', summaryPath: '/tmp/report.md', summaryTruncated: true }),
      })]);
      expect(optedIn.entries[0].report.summary).toHaveLength(2_000);

      // panels list and a later report read the stored one; a new report replaces it.
      const listed = await registry.invoke('runpane:panels:list', [{ paneId: session.id }]);
      expect(listed.panels[0].report).toEqual(report);
      await registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Drop the old column?' }]);
      expect(stored.state.customState).toMatchObject({ agentReport: { state: 'blocked', question: 'Drop the old column?' } });
      expect(stored.state.customState).not.toHaveProperty('agentReport.pr');
    });

    // Real processes: a shell standing in for the tab's, with a server its agent left in the background.
    it.skipIf(process.platform === 'win32')('refuses done while the tab still runs what it started, until that is stopped or --keep says why', async () => {
      const shell = spawn('/bin/sh', ['-c', 'sleep 600 & echo $!; read line'], { stdio: ['pipe', 'pipe', 'ignore'] });
      const [line] = await once(shell.stdout, 'data');
      const server = Number(String(line));
      try {
        vi.spyOn(terminalPanelManager, 'getPanelPids').mockReturnValue([{ pid: shell.pid ?? 0, sessionId: session.id, panelId: terminalPanel.id }]);
        const registry = createRegistry();
        const report = (extra: { state?: string; keep?: string; callerPid?: number } = {}) => registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'done', callerPid: shell.pid, ...extra }]);

        await expect(report()).rejects.toMatchObject({
          code: 'ERR_REPORT_LEFTOVERS',
          message: expect.stringMatching(new RegExp(`pid ${server} sleep 600, \\d+ MB`, 'u')),
          next: expect.stringContaining('--keep "<reason>"'),
        });
        expect(stored.state.customState).not.toHaveProperty('agentReport');

        // A report that isn't the end of the work is never held up, nor is one from a CLI that can't pass --keep.
        await expect(report({ state: 'ready' })).resolves.toMatchObject({ report: { state: 'ready' } });
        await expect(report({ callerPid: undefined })).resolves.toMatchObject({ report: { state: 'done' } });

        // The reason stays on the report, where the orchestrator reads it.
        await expect(report({ keep: 'The preview the reviewer has open' })).resolves.toMatchObject({ report: { state: 'done', keep: 'The preview the reviewer has open' } });
        expect(stored.state.customState).toMatchObject({ agentReport: { keep: 'The preview the reviewer has open' } });
        await expect(report({ keep: '  ' })).rejects.toThrow('keep needs the reason');

        process.kill(server);
        await vi.waitFor(async () => expect(await report()).toMatchObject({ ok: true, report: { state: 'done' } }), { timeout: 5_000 });
      } finally {
        shell.kill();
        // Already stopped, unless a check above failed.
        try { process.kill(server); } catch { /* It has exited. */ }
      }
    });

    it('tells the reporter how many waiting watchers received its report', async () => {
      const workspaceJournal = new WorkspaceJournal();
      const registry = createRegistry(createServices({ workspaceJournal }));
      const report = { panelId: terminalPanel.id, state: 'blocked', question: 'q' };

      await expect(registry.invoke('runpane:report', [report])).resolves.toMatchObject({ ok: true, liveWatchers: 0 });

      const since = workspaceJournal.generation;
      const waiting = registry.invoke('runpane:workspace:wait', [{ since, timeoutMs: 60_000, kinds: ['agent.report'] }]);
      const otherKinds = registry.invoke('runpane:workspace:wait', [{ since, timeoutMs: 50, kinds: ['agent.ready'] }]);
      for (let tick = 0; tick < 5; tick += 1) await new Promise(resolve => setImmediate(resolve));

      await expect(registry.invoke('runpane:report', [report])).resolves.toMatchObject({ ok: true, liveWatchers: 1 });
      await expect(waiting).resolves.toMatchObject({
        timedOut: false,
        entries: [{ kind: 'agent.report', panelId: terminalPanel.id, report: { state: 'blocked', question: 'q' } }],
      });
      await expect(otherKinds).resolves.toMatchObject({ timedOut: true, entries: [] });
    });

    it('expects a report for work sent to an agent unless a person sent it or the sender opted out', async () => {
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);
      const submit = async (request: Record<string, string | boolean>) => {
        stored = structuredClone(terminalPanel);
        services.expectedReportTracker?.delivered(terminalPanel.id);
        services.workspaceJournal?.appendPaneEntry(session.id, { kind: 'agent.report', panelId: terminalPanel.id, source: 'agent' });
        const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'ship it', ...request }]);
        return { result, expectation: services.expectedReportTracker?.expectation(terminalPanel.id) };
      };

      const byDefault = await submit({});
      expect(byDefault.result.expectedReport).toEqual({ since: expect.any(String) });
      expect(byDefault.expectation).toEqual(byDefault.result.expectedReport);
      expect((await submit({ source: 'agent' })).expectation).toEqual({ since: expect.any(String) });
      for (const optedOut of [{ source: 'user' }, { expectReport: false }]) {
        const { result, expectation } = await submit(optedOut);
        expect(result.expectedReport).toBeUndefined();
        expect(expectation).toBeUndefined();
      }
      expect((await submit({ source: 'user', expectReport: true })).expectation).toEqual({ since: expect.any(String) });
      // Expectations are saved under PANE_DIR, which the tests in this file share.
      services.workspaceJournal?.appendPaneEntry(session.id, { kind: 'agent.report', panelId: terminalPanel.id, source: 'agent' });
    });

    it('expects a report by default for work sent to an agent-farm panel before Pane identifies its agent', async () => {
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      stored = structuredClone(terminalPanel);
      stored.state.customState = { initialCommand: 'agent-farm run bigbrain/implementer:opus', isCliPanel: false };
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({ ...terminalSnapshot('$ ', 'idle'), agentType: undefined, currentCommand: 'agent-farm', isCliPanel: false });
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);

      const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Continue with P-2.' }]);
      expect(result.expectedReport).toEqual({ since: expect.any(String) });
      services.workspaceJournal?.appendPaneEntry(session.id, { kind: 'agent.report', panelId: terminalPanel.id, source: 'agent' });
    });

    it('expects no report by default from a panel with no agent', async () => {
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      stored = structuredClone(terminalPanel);
      stored.state.customState = { isCliPanel: false };
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue({ ...terminalSnapshot('$ ', 'idle'), agentType: undefined, currentCommand: 'zsh', isCliPanel: false });
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);

      const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'npm test' }]);
      expect(result.expectedReport).toBeUndefined();
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toBeUndefined();
    });

    it('types nothing for an agentOnly submit while the shell has the foreground, and says it was not delivered (review F-1)', async () => {
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      stored = structuredClone(terminalPanel);
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);

      const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'rm -rf build', agentOnly: true, expectReport: false }]);

      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: false, inputBytes: 0, verifiedSubmitted: false, blocked: { message: expect.stringContaining('not delivered') } });
    });

    it('accepts an agentOnly submit at the Pi input box when the foreground is unknown', async () => {
      stored = structuredClone(terminalPanel);
      vi.mocked(terminalPanelManager.seemsAtAgentPrompt).mockResolvedValue(true);
      vi.mocked(terminalPanelManager.readAgentInputBox).mockReturnValue('ready');
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(piComposer(''), 'idle', 'pi'));
      const registry = createRegistry(createServices({ workspaceJournal: new WorkspaceJournal() }));
      const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'continue', agentOnly: true, expectReport: false }]);
      expect(result).toMatchObject({ ok: true });
      expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, 'continue\r');
    });

    it('holds an owed answer if the input box disappears before the write', async () => {
      stored = structuredClone(terminalPanel);
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('idle');
      const foreground = vi.spyOn(terminalPanelManager, 'readForegroundAgent').mockResolvedValue(undefined);
      vi.mocked(terminalPanelManager.seemsAtAgentPrompt).mockResolvedValue(true);
      vi.mocked(terminalPanelManager.readAgentInputBox).mockReturnValueOnce('ready').mockReturnValue('none');
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(piComposer(''), 'idle', 'pi'));
      const registry = createRegistry(createServices({ workspaceJournal: new WorkspaceJournal() }));
      expect(await typeIntoLocalTab(registry, terminalPanel.id, 'continue')).toBe('busy');
      foreground.mockRestore();
      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    });

    it('blocks an agentOnly submit without a foreground program or a visible input box', async () => {
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue(undefined);
      stored = structuredClone(terminalPanel);
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);

      const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'rm -rf build', agentOnly: true, expectReport: false }]);

      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: false, inputBytes: 0, verifiedSubmitted: false, blocked: { message: expect.stringContaining('cannot tell which program') } });
    });

    it('re-checks an agentOnly submit right before the write, so an agent that exits mid-send gets nothing typed into its shell (review F-1)', async () => {
      vi.mocked(terminalPanelManager.getForegroundProcess)
        .mockReturnValueOnce({ name: 'claude', isShell: false })
        .mockReturnValue({ name: 'zsh', isShell: true });
      stored = structuredClone(terminalPanel);
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);

      const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'rm -rf build', agentOnly: true, expectReport: false }]);

      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
      expect(result).toMatchObject({ ok: false, inputBytes: 0, blocked: { message: expect.stringContaining('not delivered') } });
    });

    it('submits an in-worktree prompt file with attachments and still expects a report', async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-submit-pointer-'));
      const worktree = path.join(root, 'worktree');
      fs.mkdirSync(worktree);
      execFileSync('git', ['init', '-q'], { cwd: worktree });
      const plan = path.join(root, 'plan.md');
      fs.writeFileSync(plan, '# Plan');
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      stored = structuredClone(terminalPanel);
      const base = createServices();
      const services = createServices({
        workspaceJournal: new WorkspaceJournal(),
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: { ...base.sessionManager, getSession: vi.fn(() => ({ ...session, worktreePath: worktree })) } as never,
      });

      // SAFETY: The panels:submit handler resolves to a RunpanePanelSubmitResult.
      const result = await createRegistry(services).invoke('runpane:panels:submit', [{
        panelId: terminalPanel.id, input: 'Continue with P-2.', asFilePointer: true, attachments: [plan],
      }]) as { promptFile?: string; attachments?: string[]; expectedReport?: { since: string } };

      const promptFile = result.promptFile ?? '';
      const [copy = ''] = result.attachments ?? [];
      const relative = (file: string): string => path.relative(fs.realpathSync.native(worktree), file);
      expect(relative(promptFile)).toMatch(/^\.pane[\\/]prompts[\\/]/u);
      expect(fs.readFileSync(copy, 'utf8')).toBe('# Plan');
      expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(
        terminalPanel.id,
        `Read and follow ${relative(promptFile)} (attached: ${relative(copy)})\r`,
      );
      expect(result.expectedReport).toEqual({ since: expect.any(String) });
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toEqual(result.expectedReport);
      // Expectations are saved under PANE_DIR, which the tests in this file share.
      services.workspaceJournal?.appendPaneEntry(session.id, { kind: 'agent.report', panelId: terminalPanel.id, source: 'agent' });
    });

    it('rejects overlapping report-expected dispatches before writing any replacement input', async () => {
      stored = structuredClone(terminalPanel);
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);
      await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Task A', expectReport: true }]);
      vi.mocked(terminalPanelManager.writeToTerminal).mockClear();
      await expect(registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Task B', expectReport: true }]))
        .rejects.toMatchObject({ code: 'ERR_RUNPANE_REPORT_OUTSTANDING', next: expect.stringContaining('--no-expect-report') });
      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    });

    it.each([
      { left: 'work Pane stopped before typing', takesWork: true, startingMessage: {} },
      { left: 'a starting message the tab still sends once its agent is ready', takesWork: false, startingMessage: { initialInput: 'Task A', initialInputSentAt: undefined } },
    ])('after a restart, a report reserved for $left: takes new work $takesWork', async ({ takesWork, startingMessage }) => {
      stored = { ...structuredClone(terminalPanel), state: { ...terminalPanel.state, customState: { ...terminalPanel.state.customState, ...startingMessage } } };
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      const expectations = { [terminalPanel.id]: { since: '2026-01-02T00:00:00.000Z', pending: true } };
      fs.writeFileSync(path.join(process.env.PANE_DIR!, 'expected-reports.json'), JSON.stringify({ version: 1, expectations }));

      const sent = createRegistry(createServices({ workspaceJournal: new WorkspaceJournal() }))
        .invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Task B', expectReport: true }]);

      if (takesWork) await expect(sent).resolves.toMatchObject({ ok: true, expectedReport: { since: expect.any(String) } });
      else await expect(sent).rejects.toMatchObject({ code: 'ERR_RUNPANE_REPORT_OUTSTANDING' });
    });

    it('frees a tab whose agent exited to the shell for new work, journalling the report it owed', async () => {
      stored = structuredClone(terminalPanel);
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      const workspaceJournal = new WorkspaceJournal();
      const services = createServices({ workspaceJournal });
      const registry = createRegistry(services);
      const first = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Task A', expectReport: true }]);
      // The agent's launch failed or it crashed: its shell is back in the foreground, and no panel exit was journalled.
      vi.mocked(terminalPanelManager.hasLaunchCommandExited).mockResolvedValue(true);

      const second = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Task B', expectReport: true }]);

      expect(second.expectedReport).toEqual({ since: expect.any(String) });
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toEqual(second.expectedReport);
      expect(workspaceJournal.readAfter(0, { kinds: ['agent.report.missing'] }).entries).toEqual([expect.objectContaining({
        paneId: session.id,
        panelId: terminalPanel.id,
        reason: 'exited',
        expectedSince: first.expectedReport?.since,
      })]);
      expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, expect.stringContaining('Task B'));
      // Expectations are saved under PANE_DIR, which the tests in this file share.
      workspaceJournal.appendPaneEntry(session.id, { kind: 'agent.report', panelId: terminalPanel.id, source: 'agent' });
    });

    it('delivers a reply to a worker that owes a report and keeps waiting for that report', async () => {
      stored = structuredClone(terminalPanel);
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);
      // SAFETY: The panels:submit handler resolves to a RunpanePanelSubmitResult.
      const task = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Task A', expectReport: true }]) as { expectedReport?: { since: string } };
      vi.mocked(terminalPanelManager.writeToTerminal).mockClear();

      await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'answer: Q-1 → invoice id', expectReport: false }]);

      expect(terminalPanelManager.writeToTerminal).toHaveBeenCalledWith(terminalPanel.id, expect.stringContaining('answer: Q-1 → invoice id'));
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toEqual(task.expectedReport);
      services.workspaceJournal?.appendPaneEntry(session.id, { kind: 'agent.report', panelId: terminalPanel.id, source: 'agent' });
    });

    it('tracks completion during the delivery call before verification returns', async () => {
      stored = structuredClone(terminalPanel);
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation(() => {
        services.workspaceJournal?.appendPaneEntry(session.id, { kind: 'agent.ready', panelId: terminalPanel.id, source: 'agent', worked: true });
      });
      const result = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Finish quickly', expectReport: true }]);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(result.expectedReport).toEqual({ since: expect.any(String) });
      await vi.waitFor(() => expect(services.workspaceJournal?.readAfter(0, { kinds: ['agent.report.missing'] }).entries)
        .toEqual([expect.objectContaining({ panelId: terminalPanel.id, reason: 'ready' })]));
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toBeUndefined();
    });

    it('releases a create reservation when terminal setup refuses before prompt delivery', async () => {
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      vi.mocked(terminalPanelManager.initializeTerminal).mockRejectedValue(new Error('PTY refused'));
      await expect(registry.invoke('runpane:panels:create', [{ paneId: session.id,
        tool: { command: 'agent-farm run worker', initialInput: 'Task A' } }])).rejects.toThrow('PTY refused');
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toBeUndefined();
    });

    it('keeps held create work expected through startup readiness until the prompt is delivered', async () => {
      stored = { ...terminalPanel, state: { isActive: true, customState: { initialCommand: 'agent-farm run worker' } } };
      const services = createServices({ workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      const ready = () => services.workspaceJournal?.appendPaneEntry(session.id, { kind: 'agent.ready', panelId: terminalPanel.id, source: 'agent', worked: true });
      vi.mocked(terminalPanelManager.initializeTerminal).mockImplementation(async () => { ready(); });
      await registry.invoke('runpane:panels:create', [{ paneId: session.id, tool: { command: 'agent-farm run worker', initialInput: 'Task A' } }]);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(services.workspaceJournal?.readAfter(0, { kinds: ['agent.report.missing'] }).entries).toEqual([]);
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toBeDefined();
      terminalPanelManager.emit('initial-input-delivery', terminalPanel.id);
      ready();
      await new Promise(resolve => setTimeout(resolve, 0));
      await vi.waitFor(() => expect(services.workspaceJournal?.readAfter(0, { kinds: ['agent.report.missing'] }).entries)
        .toEqual([expect.objectContaining({ panelId: terminalPanel.id, reason: 'ready' })]));
    });

    it('arms an expected report on submit and puts the missing report in the Session inbox', async () => {
      // A plain shell takes the submission without waiting for an agent composer.
      stored = structuredClone(terminalPanel);
      vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'zsh', isShell: true });
      // SAFETY: Only the Session lookups the inbox handlers reach are used, and they are stubbed below.
      const orchestrationSessionManager = Object.create(OrchestrationSessionManager.prototype) as OrchestrationSessionManager;
      vi.spyOn(orchestrationSessionManager, 'memberSessionIds').mockReturnValue(['session-a']);
      vi.spyOn(orchestrationSessionManager, 'get').mockResolvedValue(
        // SAFETY: The inbox handlers read only the record's id and name.
        { id: 'session-a', name: 'Release' } as Awaited<ReturnType<OrchestrationSessionManager['get']>>,
      );
      const services = createServices({ orchestrationSessionManager, workspaceJournal: new WorkspaceJournal() });
      const registry = createRegistry(services);

      const submitted = await registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'ship it', expectReport: true }]);
      expect(submitted.expectedReport).toEqual({ since: expect.any(String) });
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toEqual(submitted.expectedReport);

      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('Opened PR #12.\n$ ', 'idle'));
      services.workspaceJournal?.appendPaneEntry(session.id, { kind: 'agent.ready', panelId: terminalPanel.id, agentType: 'claude', source: 'agent', worked: true });
      const waited = await registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 1_000, kinds: ['agent.report.missing'] }]);
      expect(waited.entries).toEqual([expect.objectContaining({
        kind: 'agent.report.missing',
        panelId: terminalPanel.id,
        reason: 'ready',
        expectedSince: submitted.expectedReport.since,
      })]);
      expect(services.expectedReportTracker?.expectation(terminalPanel.id)).toBeUndefined();

      const inbox = await registry.invoke('runpane:inbox:list', [{ session: 'Release' }]);
      expect(inbox).toMatchObject({ ok: true, session: { id: 'session-a', name: 'Release' }, items: [{ kind: 'report.missing', panelId: terminalPanel.id }] });
      const said = { id: 't-1', text: 'Did the tests pass?', at: 1_500, submitted: true as const, picks: ['Merge it'] };
      const card: NotifyItem = { id: 'q-1', ui: 'options', title: 'Q-1: Merge it?', state: 'answered', createdAt: 1_000, answerSummary: 'Merge it', source: { name: 'api-fix', agent: 'Claude' } };
      if (!services.approvalStore) throw new Error('the handlers create the approval store');
      vi.spyOn(services.approvalStore, 'answeredRecord').mockReturnValue([card, { ...card, id: 'q-2', talk: [said], undelivered: { reason: 'its tab closed', at: 3_000 }, reply: { ...said, state: 'answer' } }]);
      expect((await registry.invoke('runpane:inbox:list', [{ session: 'Release' }])).answers).toEqual([expect.objectContaining({ id: 'q-1' })]);
      const id = inbox.items[0].id;
      expect(await registry.invoke('runpane:inbox:ack', [{ ids: [id, 'in-gone'] }])).toEqual({ ok: true, acknowledged: [id], unknown: ['in-gone'] });
      expect((await registry.invoke('runpane:inbox:list', [{ session: 'session-a' }])).items).toEqual([]);
      await expect(registry.invoke('runpane:inbox:ack', [{ all: true }])).rejects.toThrow('needs a Session');
    });

    it("keeps a blocked report's --choices and --questions on the report and in its journal entry", async () => {
      const registry = createRegistry();
      const choices = [{ label: 'Invoice id', detail: 'Stable', recommended: true }, { label: 'Invoice number' }];
      const result = await registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Q-3: Use the invoice id? (Invoice id / Invoice number)', choices }]);
      expect(result.report).toMatchObject({ state: 'blocked', choices });
      expect(stored.state.customState).toMatchObject({ agentReport: { choices } });
      const opted = await registry.invoke('runpane:workspace:wait', [{ since: 0, timeoutMs: 0, kinds: ['agent.report'] }]);
      expect(opted.entries.at(-1).report).toMatchObject({ choices });
      const questions = [
        { title: 'Filename key?', choices: [{ label: 'Id', recommended: true }, { label: 'Number' }] },
        { title: 'Zip them?', choices: [{ label: 'Yes', recommended: true }, { label: 'No' }] },
      ];
      const second = await registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Q-4: Two export choices', questions }]);
      expect(second.report.questions).toEqual(questions);
      expect(second.report).not.toHaveProperty('choices');
    });

    it('refuses a blocked question that packs its options into the text, options on another state, and bad options, recording nothing', async () => {
      const registry = createRegistry();
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Q-3: Id or number? (Id (recommended) / Number)' }]))
        .rejects.toMatchObject({ code: 'ERR_REPORT_PACKED_OPTIONS' });
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'ready', choices: [{ label: 'A' }] }]))
        .rejects.toThrow('only with state blocked');
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Which?', choices: [] }]))
        .rejects.toThrow('choices needs 1 to 9 entries');
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Which?', choices: [{ label: 'A' }], questions: [] }]))
        .rejects.toThrow('choices or questions, not both');
      expect(panelManager.updatePanel).not.toHaveBeenCalled();
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked', question: 'Which staging project should the backfill use?' }]))
        .resolves.toMatchObject({ ok: true });
    });

    it('refuses a blocked report without a question, a bad head, and a panel from another Pane', async () => {
      const registry = createRegistry();
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'blocked' }]))
        .rejects.toThrow('A blocked report needs a question');
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'ready', head: 'nothex!' }]))
        .rejects.toThrow('head must be a commit SHA');
      await expect(registry.invoke('runpane:report', [{ paneId: 'session-9', panelId: terminalPanel.id, state: 'done' }]))
        .rejects.toThrow(`Panel ${terminalPanel.id} belongs to Pane ${session.id}, not session-9.`);
      await expect(registry.invoke('runpane:report', [{ panelId: terminalPanel.id, state: 'waiting' }])).rejects.toThrow();
      expect(panelManager.updatePanel).not.toHaveBeenCalled();
    });

    describe('panels last-message', () => {
      let home: string;

      beforeEach(() => {
        home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pane-last-message-home-')));
        tempDirs.push(home);
        vi.stubEnv('HOME', home);
        vi.stubEnv('USERPROFILE', home);
        vi.stubEnv('CLAUDE_CONFIG_DIR', '');
      });

      afterEach(() => {
        vi.unstubAllEnvs();
      });

      /** A Claude transcript for the Pane's worktree, in the line shapes the PR5b reader fixtures use. */
      function writeClaudeTranscript(rows: object[]): void {
        const dir = path.join(home, '.claude', 'projects', claudeProjectDirName(session.worktreePath ?? ''));
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'transcript.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
      }
      const assistant = (id: string, text: string, timestamp: string) => ({
        type: 'assistant',
        message: { id, role: 'assistant', content: [{ type: 'text', text }] },
        timestamp,
      });

      it('returns the last assistant reply from the transcript, keeping the end when it is long', async () => {
        writeClaudeTranscript([
          { type: 'user', message: { role: 'user', content: 'Fix the login redirect' }, timestamp: '2026-09-27T18:00:00.000Z' },
          assistant('msg-1', 'Working on it.', '2026-09-27T18:00:01.000Z'),
          assistant('msg-2', 'Opened PR #747 at fc5dce9.', '2026-09-27T18:05:00.000Z'),
          assistant('msg-2', 'Tests pass.', '2026-09-27T18:05:01.000Z'),
        ]);
        const registry = createRegistry();

        await expect(registry.invoke('runpane:panels:last-message', [{ panelId: terminalPanel.id }])).resolves.toEqual({
          ok: true,
          panelId: terminalPanel.id,
          paneId: session.id,
          agentType: 'claude',
          text: 'Opened PR #747 at fc5dce9.\nTests pass.',
          length: 38,
          limit: 20_000,
          truncated: false,
        });
        const short = await registry.invoke('runpane:panels:last-message', [{ panelId: terminalPanel.id, limit: 30 }]);
        expect(short).toMatchObject({ ok: true, truncated: true, length: 38, limit: 30 });
        expect(short.text).toBe('[earlier text truncated]\npass.');
      });

      it('reports transcript-unavailable, never the screen, without a transcript or for a shell panel', async () => {
        vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('Opened PR #1 on screen', 'idle', 'claude'));
        const registry = createRegistry();

        const missing = await registry.invoke('runpane:panels:last-message', [{ panelId: terminalPanel.id }]);
        expect(missing).toMatchObject({ ok: false, reason: 'transcript-unavailable', panelId: terminalPanel.id, paneId: session.id });
        expect(missing.message).not.toContain('Opened PR #1');

        stored = { ...stored, state: { isActive: true, customState: {} } };
        vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(null);
        await expect(registry.invoke('runpane:panels:last-message', [{ panelId: terminalPanel.id }]))
          .resolves.toMatchObject({ ok: false, reason: 'transcript-unavailable' });
      });
    });
  });

  describe('delivery state', () => {
    const rule = '─'.repeat(40);
    const claudeComposer = (content: string) => `${rule}\n❯ ${content}\n${rule}\n`;
    const claudePanel: ToolPanel = {
      ...terminalPanel,
      title: 'Claude',
      state: { isActive: true, customState: { agentType: 'claude', isCliPanel: true, agentSessionId: '11111111-2222-4333-8444-555555555504' } },
    };

    beforeEach(() => {
      vi.mocked(panelManager.getPanel).mockReturnValue(claudePanel);
    });

    /** Script the screen by the writes seen so far: staged text, then Enters. */
    function scriptScreens(screen: (state: { staged: boolean; enters: number }) => string, agentType: 'claude' | 'codex' = 'claude', activity: 'active' | 'idle' = 'active') {
      const state = { staged: false, enters: 0 };
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\r' || data === '\x1b[13;5u\r') state.enters += 1;
        else state.staged = true;
      });
      vi.mocked(terminalPanelManager.getOutputGeneration).mockImplementation(() => (state.staged ? state.enters + 1 : 0));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(screen(state), activity, agentType));
      return state;
    }

    function declareWrapper(agentType: 'claude' | 'codex') {
      const customState: TerminalPanelState = {
        agentType, agentDetection: 'declared', launchMode: 'wrapped', isCliPanel: true,
        initialCommand: 'agent-farm run greenfield/planner',
      };
      vi.mocked(panelManager.getPanel).mockReturnValue({ ...terminalPanel, state: { isActive: true, customState } });
    }

    const codexComposer = (text: string) => `› ${text || 'Ask Codex to do anything'}\n\n  gpt-5.6 high\n  ? for shortcuts`;
    it.each([
      ['claude', 'codex', codexComposer, '\t', 'queued'],
      ['codex', 'claude', (text: string) => `${claudeComposer(text)}  ⏵⏵ bypass permissions on · 1 shell`, '\r', 'taken'],
    ] as const)('waits and submits to %s wrappers showing %s before the status poll', async (declared, observed, draw, key, delivery) => {
      vi.useFakeTimers();
      declareWrapper(declared);
      const registry = createRegistry();
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(draw(''), 'idle', declared));
      const ready = registry.invoke('runpane:panels:wait', [{ panelId: terminalPanel.id, condition: 'ready', timeoutMs: 500, intervalMs: 5 }]);
      await vi.advanceTimersByTimeAsync(500);
      expect(await ready).toMatchObject({ ok: true, state: { agentType: observed } });

      scriptScreens(({ staged }) => draw(staged ? 'run tests' : ''), declared);
      findUserTurnSince.mockResolvedValue({ state: delivery, file: '/t.jsonl' });
      const pending = registry.invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'run tests' }]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toMatchObject({ ok: true, verifiedSubmitted: true, delivery: { state: delivery, evidence: 'transcript' } });
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls.map(call => call[1])).toEqual(['run tests', key]);
      expect(findUserTurnSince).toHaveBeenCalledWith(expect.objectContaining({ agent: observed }), expect.any(Number), 'run tests');
    });

    it.each([
      ['codex', 'a themed shell', '› '],
      ['codex', 'the loading screen', 'model: loading\n› Ask Codex to do anything'],
      ['codex', 'an unknown prompt', 'Choose a profile:'],
      ['codex', 'a wrapper prompt below an old composer', `${claudeComposer('')}Choose a profile:`],
      ['codex', 'a picker below an old Cursor prompt', '→ Add a follow-up\nChoose a profile:'],
      ['claude', 'an exited agent', `${claudeComposer('')}PS C:\\repo> `],
      ['claude', 'a themed prompt under an old composer', `${claudeComposer('')}› `],
    ] as const)('withholds %s wrapper input at %s', async (declared, _label, screen) => {
      vi.useFakeTimers();
      declareWrapper(declared);
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(screen, 'idle', declared));
      const registry = createRegistry();
      for (const command of ['submit', 'submit-composer']) {
        const pending = registry.invoke(`runpane:panels:${command}`, [{ panelId: terminalPanel.id, input: 'run tests' }]);
        await vi.advanceTimersByTimeAsync(20_000);
        expect(await pending).toMatchObject({ ok: false, verifiedSubmitted: false, inputBytes: 0 });
      }
      expect(terminalPanelManager.writeToTerminal).not.toHaveBeenCalled();
    });

    it('keeps wrapper delivery unknown when the Codex footer disappears after Enter', async () => {
      vi.useFakeTimers();
      declareWrapper('claude');
      scriptScreens(({ staged, enters }) => enters ? '› run tests' : codexComposer(staged ? 'run tests' : ''), 'claude', 'idle');
      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'run tests' }]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toMatchObject({ verifiedSubmitted: false, delivery: { state: 'unknown' } });
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls.map(call => call[1])).toEqual(['run tests', '\r']);
    });

    it.each([true, false])('checks the foreground when a wrapper shows only the echo (Codex confirmed: %s)', async confirmed => {
      vi.useFakeTimers();
      declareWrapper('claude');
      scriptScreens(({ staged, enters }) => staged && !enters ? '› run tests' : '› Ask Codex to do anything', 'claude', 'idle');
      if (confirmed) vi.mocked(terminalPanelManager.getForegroundProcess).mockReturnValue({ name: 'codex', isShell: false });
      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'run tests' }]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toMatchObject({ ok: confirmed, verifiedSubmitted: confirmed });
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls.map(call => call[1])).toEqual(confirmed ? ['run tests', '\r'] : ['run tests']);
    });

    it('recognizes a Cursor input box behind a wrapper declared as Codex', async () => {
      declareWrapper('codex');
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('→ Add a follow-up', 'idle'));
      const result = await createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'run tests' }]);
      expect(result).toMatchObject({ ok: true, verifiedSubmitted: false });
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([[terminalPanel.id, 'run tests\r']]);
    });

    it('withholds Enter when the shell takes over a wrapper after staging', async () => {
      vi.useFakeTimers();
      declareWrapper('claude');
      const state = scriptScreens(({ staged }) => codexComposer(staged ? 'run tests' : ''));
      vi.mocked(terminalPanelManager.getForegroundProcess).mockImplementation(() => state.staged ? { name: 'zsh', isShell: true } : undefined);
      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'run tests' }]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toMatchObject({ ok: false, verifiedSubmitted: false });
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual([[terminalPanel.id, 'run tests']]);
    });

    it('reports a Claude turn the transcript shows taken, with the panel\'s transcript locator and text', async () => {
      vi.useFakeTimers();
      scriptScreens(({ staged, enters }) => claudeComposer(staged && enters === 0 ? 'Read and follow brief.md' : ''));
      findUserTurnSince.mockResolvedValue({ state: 'taken', file: '/t.jsonl', timestamp: '2026-01-01T00:03:00.000Z' });

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Read and follow brief.md' }]);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(result).toMatchObject({ ok: true, verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'transcript' } });
      expect(result).toMatchObject({ blocked: undefined });
      expect(findUserTurnSince).toHaveBeenCalledWith(
        {
          agent: 'claude',
          cwd: session.worktreePath,
          sessionId: '11111111-2222-4333-8444-555555555504',
          notBeforeMs: Date.parse('2026-01-01T00:00:00.000Z'),
        },
        expect.any(Number),
        'Read and follow brief.md',
      );
    });

    it('takes the transcript\'s word when Claude\'s screen never settles, and sends no second Enter', async () => {
      vi.useFakeTimers();
      // Claude is busy redrawing: the composer box keeps vanishing, so the
      // screen alone never shows it steadily empty (the old false "not delivered").
      let polls = 0;
      const state = scriptScreens(({ staged, enters }) => {
        if (!staged || enters === 0) return claudeComposer(staged ? 'Also check the tests' : '');
        polls += 1;
        return polls % 2 === 0 ? `✻ Running 3 subagents…\n${claudeComposer('')}` : '✻ Running 3 subagents…\n';
      });
      findUserTurnSince.mockImplementation(async () => (
        polls > 12 ? { state: 'taken', file: '/t.jsonl' } : { state: null, file: '/t.jsonl' }
      ));

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Also check the tests' }]);
      await vi.advanceTimersByTimeAsync(15_000);
      const result = await pending;

      expect(state.enters).toBe(1);
      expect(result).toMatchObject({ ok: true, verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'transcript' } });
    });

    it('reports a message Claude queued while busy, from the transcript\'s queue entry', async () => {
      vi.useFakeTimers();
      scriptScreens(({ staged, enters }) => `✻ Working…\n${claudeComposer(staged && enters === 0 ? 'Reply with QUEUED' : '')}`);
      findUserTurnSince.mockResolvedValue({ state: 'queued', file: '/t.jsonl' });

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Reply with QUEUED' }]);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(result).toMatchObject({ ok: true, verifiedSubmitted: true, delivery: { state: 'queued', evidence: 'transcript', message: expect.stringContaining('only after its current turn ends') } });
    });

    it('reports a message Claude queued from its queue hint when there is no transcript', async () => {
      vi.useFakeTimers();
      // Claude 2.1.283: the queued message sits above the box, the composer shows a (dim) hint.
      scriptScreens(({ staged, enters }) => (staged && enters > 0
        ? `✻ Working…\n❯ Reply with QUEUED\n  ctrl+x ctrl+s to send now\n${claudeComposer('Press up to edit queued messages')}`
        : `✻ Working…\n${claudeComposer(staged ? 'Reply with QUEUED' : '')}`));
      vi.mocked(terminalPanelManager.getInputScreenText).mockImplementation(() => undefined);

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Reply with QUEUED' }]);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(result).toMatchObject({ ok: true, verifiedSubmitted: true, delivery: { state: 'queued', evidence: 'screen' } });
    });

    it('reports text still in the composer as in-composer, the only case with the composer hint', async () => {
      vi.useFakeTimers();
      scriptScreens(({ staged }) => claudeComposer(staged ? 'Read and follow brief.md' : ''), 'claude', 'idle');

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Read and follow brief.md' }]);
      await vi.advanceTimersByTimeAsync(15_000);
      const result = await pending;

      expect(result).toMatchObject({
        ok: false,
        verifiedSubmitted: false,
        delivery: { state: 'in-composer', evidence: 'screen' },
        blocked: { kind: 'agent-prompt' },
      });
    });

    it('reports taken from the screen when the composer empties and no transcript is found', async () => {
      vi.useFakeTimers();
      scriptScreens(({ staged, enters }) => (enters > 0 ? `✻ Working\n${claudeComposer('')}` : claudeComposer(staged ? 'Ship it' : '')));

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Ship it' }]);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(result).toMatchObject({ ok: true, verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'screen' } });
    });

    it('does not read an earlier pasted turn above an emptied Codex composer as held text', async () => {
      vi.useFakeTimers();
      vi.mocked(panelManager.getPanel).mockReturnValue(terminalPanel);
      scriptScreens(({ enters }) => (enters === 0
        ? '› [Pasted Content 1200 chars] earlier\n• Done\n\n› run tests'
        : '› [Pasted Content 1200 chars] earlier\n• Done\n\n› run tests\n• Working (1s)\n\n› Ask Codex to do anything'), 'codex', 'idle');

      const pending = createRegistry().invoke('runpane:panels:submit-composer', [{ panelId: terminalPanel.id }]);
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(result).toMatchObject({ ok: true, verifiedSubmitted: true, delivery: { state: 'taken', evidence: 'screen' } });
      expect(result).toMatchObject({ blocked: undefined });
      // submit-composer does not know the composer's text, so any turn since Enter counts.
      expect(findUserTurnSince).toHaveBeenCalledWith(expect.objectContaining({ agent: 'codex', cwd: session.worktreePath }), expect.any(Number), undefined);
    });

    it.each([1, 2])('queues a busy Codex message with Tab, accepted on attempt %s', async attempts => {
      vi.useFakeTimers();
      vi.mocked(panelManager.getPanel).mockReturnValue(terminalPanel);
      const state = { staged: false, tabs: 0 };
      vi.mocked(terminalPanelManager.writeToTerminal).mockImplementation((_panelId, data) => {
        if (data === '\t') state.tabs += 1;
        else state.staged = true;
      });
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockImplementation(() => terminalSnapshot(
        state.tabs >= attempts
          ? '• Working (12s • esc to interrupt)\n• Messages to be submitted after next tool call (press esc to interrupt and send immediately)\n  ↳ Also run the linter\n\n› Ask Codex to do anything'
          : `• Working (10s • esc to interrupt)\n\n› ${state.staged ? 'Also run the linter' : 'Ask Codex to do anything'}`,
        'active',
        'codex',
      ));

      const pending = createRegistry().invoke('runpane:panels:submit', [{ panelId: terminalPanel.id, input: 'Also run the linter' }]);
      await vi.advanceTimersByTimeAsync(10_000);
      const result = await pending;

      const expected = [[terminalPanel.id, 'Also run the linter'], [terminalPanel.id, '\t']];
      if (attempts === 2) expected.push([terminalPanel.id, '\t']);
      expect(vi.mocked(terminalPanelManager.writeToTerminal).mock.calls).toEqual(expected);
      expect(result).toMatchObject({ ok: true, enter: 'tab', verifiedSubmitted: true, delivery: { state: 'queued', evidence: 'screen' } });
    });

    it('reports the composer\'s ghost text without counting it as held input', async () => {
      const screen = `${rule}\n❯ merge it\n${rule}\n  ? for shortcuts`;
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(screen, 'idle', 'claude'));
      vi.mocked(terminalPanelManager.getInputScreenText).mockReturnValue(`${rule}\n❯\n${rule}\n  ? for shortcuts`);
      vi.mocked(terminalPanelManager.getGhostScreenText).mockReturnValue('\n  merge it\n\n');

      const result = await createRegistry().invoke('runpane:panels:screen', [{ panelId: terminalPanel.id }]);

      expect(result).toMatchObject({ text: screen, composer: { isPresent: true, hasUndeliveredText: false, ghostText: 'merge it' } });
    });
  });

  // Real-Git archive cases below use local integration budgets, not a latency contract.
  describe('runpane:panes:archive', () => {
    it('archives an externally owned pane without inspecting or removing its worktree', async () => {
      const externalSession: Session = { ...session, worktreeOwnership: 'external' };
      // SAFETY: This test double provides the exact SessionManager members exercised by archive.
      const services = createServices({
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => externalSession),
        // SAFETY: This fixture implements the session-manager method used by the handler.
        } as never,
      });
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const preview = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
        dryRun: true,
      }]);
      expect(preview).toMatchObject({
        ok: true,
        wouldArchive: true,
        safetyCheck: { performed: false, reason: 'external-worktree', worktreeWillRemain: true },
      });
      expect(services.gitStatusManager.getGitStatus).not.toHaveBeenCalled();

      const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id }]);
      expect(sessionsDelete).toHaveBeenCalledWith(session.id);
      expect(result).toMatchObject({
        ok: true,
        archived: true,
        worktreeCleanup: 'not-applicable',
        safetyCheck: { performed: false, reason: 'external-worktree', worktreeWillRemain: true },
      });
    });

    it('archives a clean pane and waits for worktree cleanup to complete', async () => {
      const repoPath = createTempGitRepo('clean-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });

      const cleanSession: Session = { ...session, worktreePath: repoPath };
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => cleanSession),
        } as never,
        archiveProgressManager: new ArchiveProgressManager(),
      } as never);
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
      }]);

      expect(sessionsDelete).toHaveBeenCalledWith(session.id);
      expect(result).toMatchObject({
        ok: true,
        paneId: session.id,
        archived: true,
        forced: false,
        worktreeCleanup: 'completed',
        worktreePath: repoPath,
        safetyCheck: {
          performed: true,
          hasUncommittedChanges: false,
          hasUntrackedFiles: false,
        },
      });
    }, 15000);

    it('refuses a Pane whose agent is mid-turn unless forced, in the dry run too', async () => {
      const externalSession: Session = { ...session, worktreeOwnership: 'external' };
      const services = createServices({
        // SAFETY: This test double provides the exact SessionManager members exercised by archive.
        sessionManager: { ...createServices().sessionManager, getSession: vi.fn(() => externalSession) } as never,
      });
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('blocked');
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      expect(await registry.invoke('runpane:panes:archive', [{ paneId: session.id, dryRun: true }])).toMatchObject({
        ok: true, dryRun: true, wouldArchive: false,
        blocked: { code: 'agent-busy', safetyCheck: { busyAgents: [{ panelId: terminalPanel.id, state: 'blocked' }] } },
      });
      expect(await registry.invoke('runpane:panes:archive', [{ paneId: session.id }])).toMatchObject({
        ok: false,
        blocked: { code: 'agent-busy', message: expect.stringContaining('Codex') },
        nextCommand: `runpane panes archive --pane ${session.id} --force --yes --json`,
      });
      expect(sessionsDelete).not.toHaveBeenCalled();

      expect(await registry.invoke('runpane:panes:archive', [{ paneId: session.id, force: true }])).toMatchObject({ ok: true, archived: true, forced: true });
      expect(sessionsDelete).toHaveBeenCalledWith(session.id, { checked: true });
    });

    it('unlessInUse keeps a Pane with a terminal or chat tab in it, idle and forced, and counts one opened during the checks', async () => {
      const externalSession: Session = { ...session, worktreeOwnership: 'external' };
      const services = createServices({
        // SAFETY: This test double provides the exact SessionManager members exercised by archive.
        sessionManager: { ...createServices().sessionManager, getSession: vi.fn(() => externalSession) } as never,
      });
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);
      const diff: ToolPanel = { ...terminalPanel, id: 'diff', type: 'diff', title: 'Diff' };
      // The shell Pane adds to every new Pane.
      const shell: ToolPanel = { ...terminalPanel, id: 'shell', title: 'Terminal', state: { isActive: false, customState: {} } };
      const initialized = vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
      let tabs = [diff, shell];
      vi.mocked(panelManager.getPanelsForSession).mockImplementation(() => {
        const now = tabs;
        tabs = [diff, shell, { ...terminalPanel, title: 'joiner' }];
        return now;
      });
      for (const force of [false, true]) {
        tabs = [diff, shell];
        await expect(registry.invoke('runpane:panes:archive', [{ paneId: session.id, force, unlessInUse: true }]))
          .rejects.toMatchObject({ code: 'ERR_RUNPANE_PANE_IN_USE', message: expect.stringContaining('joiner') });
      }
      expect(sessionsDelete).not.toHaveBeenCalled();
      vi.mocked(panelManager.getPanelsForSession).mockReturnValue([diff, shell]);
      initialized.mockReturnValue(true);
      await expect(registry.invoke('runpane:panes:archive', [{ paneId: session.id, unlessInUse: true }])).rejects.toMatchObject({ message: expect.stringContaining('Terminal') });
      initialized.mockReturnValue(false);
      expect(await registry.invoke('runpane:panes:archive', [{ paneId: session.id, unlessInUse: true }])).toMatchObject({ ok: true, archived: true });
    });

    it('keeps a Pane whose idle agent holds a draft that panels close refuses to lose, in the sweep too', async () => {
      const externalSession: Session = { ...session, worktreeOwnership: 'external' };
      const drafting: ToolPanel = { ...terminalPanel, id: 'drafting', title: 'Codex', metadata: { ...terminalPanel.metadata, openedBy: { source: 'agent' } } };
      const editing: ToolPanel = { ...terminalPanel, id: 'editing', type: 'editor', title: 'notes.md', state: { isActive: false, customState: { filePath: 'notes.md', isDirty: true } } };
      vi.mocked(panelManager.getPanelsForSession).mockReturnValue([drafting, editing]);
      vi.mocked(panelManager.getPanel).mockImplementation(panelId => [drafting, editing].find(panel => panel.id === panelId));
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('› my unsent draft', 'idle'));
      // Typing into an idle agent can read as working; the draft is still the reason given.
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('working');
      const services = createServices({
        // SAFETY: This test double provides the exact SessionManager members exercised by archive.
        sessionManager: { ...createServices().sessionManager, getSession: vi.fn(() => externalSession) } as never,
      });
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);
      registry.register('panels:delete', vi.fn(async () => ({ success: true })));

      // The close and the archive agree: neither loses the draft.
      expect(await registry.invoke('runpane:panels:close', [{ panelId: 'drafting' }])).toMatchObject({ ok: false, refused: { code: 'unsent-input' } });
      expect(await registry.invoke('runpane:panes:archive', [{ paneId: session.id, dryRun: true }])).toMatchObject({
        wouldArchive: false,
        blocked: { code: 'unsent-input', safetyCheck: { unsentInput: [{ panelId: 'drafting', title: 'Codex', kind: 'composer' }, { panelId: 'editing', title: 'notes.md', kind: 'editor' }] } },
      });
      expect(await registry.invoke('runpane:panes:archive', [{ paneId: session.id }])).toMatchObject({
        ok: false,
        blocked: { code: 'unsent-input', message: expect.stringContaining('Codex (panel drafting) has text typed but not sent') },
      });
      expect(sessionsDelete).not.toHaveBeenCalled();
    });

    it('does not count a busy plain terminal, such as a dev server, as an agent mid-turn', async () => {
      const externalSession: Session = { ...session, worktreeOwnership: 'external' };
      const devServer: ToolPanel = { ...terminalPanel, id: 'dev-server', title: 'pnpm dev', state: { isActive: false, customState: { initialCommand: 'pnpm dev' } } };
      vi.mocked(panelManager.getPanelsForSession).mockReturnValue([devServer]);
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('working');
      const services = createServices({
        // SAFETY: This test double provides the exact SessionManager members exercised by archive.
        sessionManager: { ...createServices().sessionManager, getSession: vi.fn(() => externalSession) } as never,
      });
      const registry = createRegistry(services);
      registerSessionsDeleteStub(registry, services);

      expect(await registry.invoke('runpane:panes:archive', [{ paneId: session.id, dryRun: true }]))
        .toMatchObject({ ok: true, wouldArchive: true, safetyCheck: { performed: false } });
    });

    it('rejects archiving a pane that is already archived', async () => {
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => ({ ...session, archived: true })),
        } as never,
      });
      const registry = createRegistry(services);
      registerSessionsDeleteStub(registry, services);

      await expect(registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
      }])).rejects.toThrow(/already archived/);
    });

    it('rejects archiving an unknown pane id', async () => {
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => undefined),
        } as never,
      });
      const registry = createRegistry(services);
      registerSessionsDeleteStub(registry, services);

      await expect(registry.invoke('runpane:panes:archive', [{
        paneId: 'no-such-pane',
      }])).rejects.toThrow(/No Pane found/);
    });

    it('refuses to archive a dirty pane without --force', async () => {
      const repoPath = createTempGitRepo('dirty-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      fs.writeFileSync(path.join(repoPath, 'dirty.txt'), 'uncommitted change');

      const dirtySession: Session = { ...session, worktreePath: repoPath };
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => dirtySession),
          getProjectContext: vi.fn(() => ({ commandRunner: new CommandRunner({ path: repoPath }) })),
        } as never,
      });
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
      }]);

      expect(sessionsDelete).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        ok: false,
        paneId: session.id,
        blocked: {
          code: 'uncommitted-changes',
          safetyCheck: {
            performed: true,
            hasUncommittedChanges: false,
            hasUntrackedFiles: true,
          },
        },
        nextCommand: `runpane panes archive --pane ${session.id} --force --yes --json`,
      });
    }, 15000);

    it('archives a dirty pane when --force is passed', async () => {
      const repoPath = createTempGitRepo('dirty-force-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      fs.writeFileSync(path.join(repoPath, 'tracked.txt'), 'initial');
      execFileSync('git', ['add', 'tracked.txt'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['commit', '-m', 'add tracked file'], { cwd: repoPath, stdio: 'ignore' });
      fs.writeFileSync(path.join(repoPath, 'tracked.txt'), 'modified');

      const dirtySession: Session = { ...session, worktreePath: repoPath };
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => dirtySession),
        } as never,
        archiveProgressManager: new ArchiveProgressManager(),
      } as never);
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
        force: true,
      }]);

      expect(sessionsDelete).toHaveBeenCalledWith(session.id, { checked: true });
      expect(result).toMatchObject({
        ok: true,
        forced: true,
        worktreeCleanup: 'completed',
        safetyCheck: {
          performed: true,
          hasUncommittedChanges: true,
        },
      });
    }, 15000);

    it('refuses to archive a pane with commits unpushed to its remote upstream', async () => {
      const repoPath = createTempGitRepo('unpushed-repo');
      const remotePath = path.join(path.dirname(repoPath), 'unpushed-remote.git');
      execFileSync('git', ['init', '--bare', remotePath], { stdio: 'ignore' });
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['branch', '-M', 'main'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['commit', '--allow-empty', '-m', 'unpushed change'], { cwd: repoPath, stdio: 'ignore' });

      const unpushedSession: Session = { ...session, worktreePath: repoPath };
      const base = createServices();
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...base.sessionManager,
          getSession: vi.fn(() => unpushedSession),
          getProjectContext: vi.fn(() => ({
            commandRunner: new CommandRunner({ path: repoPath }),
          })),
        } as never,
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        worktreeManager: {
          getUpstream: vi.fn(async () => 'origin/main'),
        } as never,
      });
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
      }]);

      expect(sessionsDelete).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        ok: false,
        blocked: {
          code: 'unpushed-commits',
          safetyCheck: {
            performed: true,
            hasUpstream: true,
            upstream: 'origin/main',
            upstreamRefreshed: true,
            unpushedCommits: 1,
            unpushedCommitDetails: [{
              subject: 'unpushed change',
            }],
          },
        },
      });
      expect(result).toMatchObject({
        blocked: {
          safetyCheck: {
            unpushedCommitDetails: [{
              sha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim(),
            }],
          },
        },
      });
    }, 15000);

    it('refreshes a stale remote-tracking ref before deciding that pushed commits are unpushed', async () => {
      const repoPath = createTempGitRepo('stale-upstream-repo');
      const remotePath = path.join(path.dirname(repoPath), 'remote.git');
      execFileSync('git', ['init', '--bare', remotePath], { stdio: 'ignore' });
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['branch', '-M', 'main'], { cwd: repoPath, stdio: 'ignore' });
      const staleSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim();
      execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['commit', '--allow-empty', '-m', 'already pushed'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['push'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['update-ref', 'refs/remotes/origin/main', staleSha], { cwd: repoPath, stdio: 'ignore' });

      const staleSession: Session = { ...session, worktreePath: repoPath };
      const base = createServices();
      // SAFETY: This test fixture intentionally supplies only the service methods exercised by archive safety.
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal session manager surface exercised by the unit.
        sessionManager: {
          ...base.sessionManager,
          getSession: vi.fn(() => staleSession),
          getProjectContext: vi.fn(() => ({
            commandRunner: new CommandRunner({ path: repoPath }),
          })),
        } as never,
        // SAFETY: This test fixture intentionally supplies the minimal worktree manager surface exercised by the unit.
        worktreeManager: {
          getUpstream: vi.fn(async () => 'origin/main'),
        } as never,
        archiveProgressManager: new ArchiveProgressManager(),
      } as never);
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id }]);

      expect(sessionsDelete).toHaveBeenCalledWith(session.id);
      expect(result).toMatchObject({
        ok: true,
        archived: true,
        safetyCheck: {
          performed: true,
          hasUpstream: true,
          upstream: 'origin/main',
          upstreamRefreshed: true,
          unpushedCommits: 0,
          unpushedCommitDetails: [],
        },
      });
    }, 15000);

    it('dry-runs archive safety without deleting the pane', async () => {
      const repoPath = createTempGitRepo('archive-dry-run-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      fs.writeFileSync(path.join(repoPath, 'untracked.txt'), 'local work');
      const dryRunSession: Session = { ...session, worktreePath: repoPath };
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal session manager surface exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => dryRunSession),
          getProjectContext: vi.fn(() => ({ commandRunner: new CommandRunner({ path: repoPath }) })),
        } as never,
      });
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
        dryRun: true,
      }]);

      expect(sessionsDelete).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        ok: true,
        paneId: session.id,
        dryRun: true,
        wouldArchive: false,
        forced: false,
        blocked: {
          code: 'uncommitted-changes',
        },
        safetyCheck: {
          performed: true,
          hasUntrackedFiles: true,
          unpushedCommits: 0,
          unpushedCommitDetails: [],
        },
      });
    }, 15000);

    it('archives a pane whose branch is merged and fully pushed (0 unpushed commits)', async () => {
      const repoPath = createTempGitRepo('merged-repo');
      const remotePath = path.join(path.dirname(repoPath), 'merged-remote.git');
      execFileSync('git', ['init', '--bare', remotePath], { stdio: 'ignore' });
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['branch', '-M', 'main'], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: repoPath, stdio: 'ignore' });
      execFileSync('git', ['push', '-u', 'origin', 'main'], { cwd: repoPath, stdio: 'ignore' });

      const mergedSession: Session = { ...session, worktreePath: repoPath };
      const base = createServices();
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...base.sessionManager,
          getSession: vi.fn(() => mergedSession),
          getProjectContext: vi.fn(() => ({
            commandRunner: new CommandRunner({ path: repoPath }),
          })),
        } as never,
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        worktreeManager: {
          getUpstream: vi.fn(async () => 'origin/main'),
        } as never,
        archiveProgressManager: new ArchiveProgressManager(),
      } as never);
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
      }]);

      expect(sessionsDelete).toHaveBeenCalledWith(session.id);
      expect(result).toMatchObject({
        ok: true,
        worktreeCleanup: 'completed',
        safetyCheck: {
          performed: true,
          hasUpstream: true,
          unpushedCommits: 0,
        },
      });
    }, 15000);

    it('archives a main-repo pane immediately even if it is dirty, skipping the safety gate', async () => {
      const repoPath = createTempGitRepo('main-repo-dirty');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      fs.writeFileSync(path.join(repoPath, 'dirty.txt'), 'uncommitted change');

      const mainRepoSession: Session = { ...session, worktreePath: repoPath, isMainRepo: true };
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => mainRepoSession),
        } as never,
      });
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
      }]);

      expect(sessionsDelete).toHaveBeenCalledWith(session.id);
      expect(result).toMatchObject({
        ok: true,
        worktreeCleanup: 'not-applicable',
        safetyCheck: {
          performed: false,
          reason: 'main-repo',
          worktreeWillRemain: true,
        },
      });
    }, 15000);

    it('fails safe with status-unknown when git status cannot be determined', async () => {
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        worktreeManager: {
          getUpstream: vi.fn(async () => {
            throw new Error('git command failed');
          }),
        } as never,
      });
      const registry = createRegistry(services);
      const sessionsDelete = registerSessionsDeleteStub(registry, services);

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
      }]);

      expect(sessionsDelete).not.toHaveBeenCalled();
      expect(result).toMatchObject({
        ok: false,
        blocked: {
          code: 'status-unknown',
          safetyCheck: {
            performed: false,
            reason: 'git-error',
          },
        },
      });
      expect(result).not.toMatchObject({ blocked: { safetyCheck: { worktreeWillRemain: expect.anything() } } });
    });

    it('reports failed worktree cleanup when the archive-progress task fails', async () => {
      const repoPath = createTempGitRepo('cleanup-failure-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });

      const cleanSession: Session = { ...session, worktreePath: repoPath };
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => cleanSession),
        } as never,
        archiveProgressManager: new ArchiveProgressManager(),
      } as never);
      const registry = createRegistry(services);
      registerSessionsDeleteStub(registry, services, {
        onArchive: () => {
          throw new Error('worktree removal failed');
        },
      });

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
      }]);

      expect(result).toMatchObject({
        ok: false,
        archived: true,
        worktreeCleanup: 'failed',
        // The reason travels with the result, so a caller never has to guess why the folder is still there.
        cleanupError: 'worktree removal failed',
      });
    }, 15000);

    it('says which folder is still on disk when the saved cleanup job fails', async () => {
      const repoPath = createTempGitRepo('cleanup-held-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const cleanSession: Session = { ...session, worktreePath: repoPath };
      const archiveProgressManager = new ArchiveProgressManager();
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => cleanSession),
        } as never,
        archiveProgressManager,
      } as never);
      const registry = createRegistry(services);
      const error = `Something still has a file open in ${repoPath}, so the folder is still on disk (EPERM).`;
      // What ArchiveCleanupManager publishes for a job that failed with the folder still at its path.
      registry.register('sessions:delete', async () => {
        archiveProgressManager.setDurableTasks(() => [{
          sessionId: session.id, sessionName: 'issue-252', worktreeName: 'issue-252-worktree', projectName: 'Pane',
          status: 'failed', startTime: new Date().toISOString(), error, cleanupId: 'job-1', remainingPath: repoPath,
        }]);
        setImmediate(() => archiveProgressManager.publishDurableTasks());
        return { success: true };
      });

      const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id }]);

      expect(result).toMatchObject({ ok: false, archived: true, worktreeCleanup: 'failed', cleanupError: error, remainingPath: repoPath });
    }, 15000);

    it('polls for worktree removal when no archiveProgressManager is configured', async () => {
      const repoPath = createTempGitRepo('polling-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const pollingSession: Session = { ...session, worktreePath: repoPath };
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => pollingSession),
        } as never,
        archiveProgressManager: undefined,
      } as never);
      const registry = createRegistry(services);
      registerSessionsDeleteStub(registry, services, {
        onArchive: () => {
          fs.rmSync(repoPath, { recursive: true, force: true });
        },
      });

      const result = await registry.invoke('runpane:panes:archive', [{
        paneId: session.id,
      }]);

      expect(result).toMatchObject({
        ok: true,
        worktreeCleanup: 'completed',
      });
    }, 15000);

    it('reports completed with pending trash deletion as a successful archive while a large worktree is still deleting', async () => {
      const repoPath = createTempGitRepo('queued-cleanup-repo');
      execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
      const queuedSession: Session = { ...session, worktreePath: repoPath };
      const archiveProgressManager = new ArchiveProgressManager();
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => queuedSession),
        } as never,
        archiveProgressManager,
      } as never);
      const registry = createRegistry(services);
      registerSessionsDeleteStub(registry, services, {
        onArchive: (sessionId) => archiveProgressManager.setTrashDeletion(sessionId, 'pending'),
      });

      const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id }]);

      expect(result).toMatchObject({ ok: true, archived: true, worktreeCleanup: 'completed', trashDeletion: 'pending' });
    }, 15000);

    it('only emits worktreeCleanup values that released runpane CLIs can decode', async () => {
      // The enum shipped in runpane <= 2.4.133; its decoders reject anything else.
      const releasedWorktreeCleanup = ['completed', 'failed', 'timeout', 'not-applicable'];
      const successSchema = RUNPANE_CONTRACT.jsonSchemas.paneArchiveResult.oneOf[0];
      expect(successSchema.properties.worktreeCleanup.enum).toEqual(releasedWorktreeCleanup);

      const realSetTimeout = globalThis.setTimeout;
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        const emitted: unknown[] = [];
        const scenarios: Array<{
          external?: boolean;
          onArchive: (manager: ArchiveProgressManager, sessionId: string) => Promise<void> | void;
        }> = [
          { onArchive: () => undefined },
          { onArchive: (manager, sessionId) => manager.setTrashDeletion(sessionId, 'pending') },
          { onArchive: () => { throw new Error('removal failed'); } },
          // Removal still running when the 30s wait ends.
          { onArchive: () => new Promise<void>(() => undefined) },
          { external: true, onArchive: () => undefined },
        ];
        for (const scenario of scenarios) {
          const repoPath = createTempGitRepo('released-enum-repo');
          execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
          const pane: Session = { ...session, worktreePath: repoPath, worktreeOwnership: scenario.external ? 'external' : 'pane' };
          const archiveProgressManager = new ArchiveProgressManager();
          // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
          const services = createServices({
            // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
            sessionManager: {
              ...createServices().sessionManager,
              getSession: vi.fn(() => pane),
            } as never,
            archiveProgressManager,
          } as never);
          const registry = createRegistry(services);
          registerSessionsDeleteStub(registry, services, {
            onArchive: (sessionId) => scenario.onArchive(archiveProgressManager, sessionId),
          });

          let settled = false;
          const pending = Promise.resolve(registry.invoke('runpane:panes:archive', [{ paneId: session.id }]))
            .finally(() => { settled = true; });
          // git runs on real I/O; step fake time until the archive's 30s cleanup wait resolves.
          for (let step = 0; step < 400 && !settled; step++) {
            await new Promise(resolve => realSetTimeout(resolve, 10));
            await vi.advanceTimersByTimeAsync(1_000);
          }
          const result = JSON.parse(JSON.stringify(await pending));
          emitted.push(result.worktreeCleanup);
          expect(result.ok, `ok for ${result.worktreeCleanup}`).toBe(result.worktreeCleanup !== 'failed');
        }
        expect(emitted).toEqual(['completed', 'completed', 'failed', 'timeout', 'not-applicable']);
        for (const value of emitted) expect(releasedWorktreeCleanup).toContain(value);
      } finally {
        vi.useRealTimers();
      }
    }, 60_000);

    describe('adopted worktrees with --remove-worktree', () => {
      function createRepoWithLinkedWorktree(name: string) {
        const repoPath = createTempGitRepo(name);
        execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
        const worktreePath = path.join(path.dirname(repoPath), `${name}-adopted`);
        execFileSync('git', ['worktree', 'add', '-q', '-b', 'adopted-feature', worktreePath], { cwd: repoPath, stdio: 'ignore' });
        return { repoPath, worktreePath };
      }

      function createAdoptedServices(repoPath: string, adopted: Session): AppServices {
        const commandRunner = new CommandRunner({ path: repoPath });
        const archiveProgressManager = new ArchiveProgressManager();
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        return createServices({
          // SAFETY: This test fixture intentionally supplies the minimal session manager surface exercised by archive.
          sessionManager: {
            ...createServices().sessionManager,
            getSession: vi.fn(() => adopted),
            getProjectForSession: vi.fn(() => ({ ...project, path: repoPath })),
            getProjectContext: vi.fn(() => ({ project: { ...project, path: repoPath }, commandRunner })),
          } as never,
          // SAFETY: This test fixture intentionally supplies the minimal worktree manager surface exercised by archive.
          worktreeManager: {
            getUpstream: vi.fn(async () => null),
            getSessionLocalBaseBranch: vi.fn(async () => 'main'),
          } as never,
          archiveProgressManager,
        } as never);
      }

      it('evaluates safety and removes an adopted worktree into the trash, keeping its branch', async () => {
        const { repoPath, worktreePath } = createRepoWithLinkedWorktree('adopted-clean');
        const adopted: Session = { ...session, worktreePath, worktreeOwnership: 'external' };
        const services = createAdoptedServices(repoPath, adopted);
        const registry = createRegistry(services);
        const commandRunner = new CommandRunner({ path: repoPath });
        const sessionsDelete = registerSessionsDeleteStub(registry, services, {
          // Mirror sessions:delete, which removes the worktree and records the outcome.
          onArchive: async (sessionId) => {
            const outcome = await removeWorktreeViaTrash(worktreePath, repoPath, new PathResolver({ path: repoPath }), commandRunner);
            services.archiveProgressManager?.setTrashDeletion(sessionId, outcome);
          },
        });

        const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id, removeWorktree: true }]);
        await waitForPendingWorktreeTrash();

        expect(sessionsDelete).toHaveBeenCalledWith(session.id, { removeExternalWorktree: true });
        expect(result).toMatchObject({
          ok: true,
          archived: true,
          worktreeCleanup: 'completed',
          worktreePath,
          safetyCheck: {
            performed: true,
            hasUncommittedChanges: false,
            hasUntrackedFiles: false,
            unpushedCommits: 0,
          },
        });
        expect(fs.existsSync(worktreePath)).toBe(false);
        expect(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: repoPath, encoding: 'utf8' })).not.toContain('adopted-clean-adopted');
        expect(execFileSync('git', ['branch', '--list', 'adopted-feature'], { cwd: repoPath, encoding: 'utf8' })).toContain('adopted-feature');
        expect(fs.readdirSync(path.join(repoPath, '.git', 'pane-trash'))).toEqual([]);
      }, 15000);

      it('blocks an adopted worktree with uncommitted work and keeps --remove-worktree in the next command', async () => {
        const { repoPath, worktreePath } = createRepoWithLinkedWorktree('adopted-dirty');
        fs.writeFileSync(path.join(worktreePath, 'draft.txt'), 'unsaved work');
        const adopted: Session = { ...session, worktreePath, worktreeOwnership: 'external' };
        const services = createAdoptedServices(repoPath, adopted);
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id, removeWorktree: true }]);

        expect(sessionsDelete).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          ok: false,
          blocked: { code: 'uncommitted-changes', safetyCheck: { performed: true, hasUntrackedFiles: true } },
          nextCommand: `runpane panes archive --pane ${session.id} --remove-worktree --force --yes --json`,
        });
        expect(fs.existsSync(worktreePath)).toBe(true);
      }, 15000);

      it('reports why the check was skipped without --remove-worktree, and merged-PR evidence with it or in a Session close-out', async () => {
        const { repoPath, worktreePath } = createRepoWithLinkedWorktree('adopted-merged');
        execFileSync('git', ['commit', '--allow-empty', '-m', 'squash-merged work'], { cwd: worktreePath, stdio: 'ignore' });
        const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktreePath, encoding: 'utf8' }).trim();
        const realExecFile = CommandRunner.prototype.execFile;
        const ghCalls: string[][] = [];
        const execFileSpy = vi.spyOn(CommandRunner.prototype, 'execFile').mockImplementation(async function (this: CommandRunner, file, args, cwd, options) {
          if (file !== 'gh') return realExecFile.call(this, file, args, cwd, options);
          ghCalls.push([...args]);
          return { stdout: JSON.stringify([{ number: 42, headRefOid: head }]), stderr: '', exitCode: 0 };
        });
        try {
          const adopted: Session = { ...session, worktreePath, worktreeOwnership: 'external' };
          const services = createAdoptedServices(repoPath, adopted);
          const registry = createRegistry(services);
          const sessionsDelete = registerSessionsDeleteStub(registry, services);

          // Without --remove-worktree the adopted worktree stays, so nothing is checked.
          const kept = JSON.parse(JSON.stringify(await registry.invoke('runpane:panes:archive', [{ paneId: session.id, dryRun: true }])));
          expect(kept).toMatchObject({
            ok: true,
            wouldArchive: true,
            safetyCheck: { performed: false, reason: 'external-worktree', worktreeWillRemain: true },
          });
          expect(kept.safetyCheck).not.toHaveProperty('mergedViaPr');
          expect(ghCalls).toEqual([]);

          // With it, the same Pane gets #832's check, and the squash-merged branch counts as pushed.
          const removed = JSON.parse(JSON.stringify(await registry.invoke('runpane:panes:archive', [{ paneId: session.id, dryRun: true, removeWorktree: true }])));
          expect(removed).toMatchObject({
            ok: true,
            wouldArchive: true,
            safetyCheck: { performed: true, unpushedCommits: 0, mergedViaPr: { number: 42, headOid: head } },
          });
          expect(removed.safetyCheck).not.toHaveProperty('reason');
          expect(removed.safetyCheck).not.toHaveProperty('worktreeWillRemain');

          // A Session close-out checks every Pane; the adopted one keeps its worktree without --remove-worktree.
          const get = vi.fn(async () => ({
            id: 'orchestration-1',
            name: 'refactor',
            associations: [{ paneId: session.id, panelIds: [], attachedAt: '2026-01-01T00:00:00.000Z' }],
          }));
          // SAFETY: This test fixture supplies the Sessions manager method and the PR lookup (merged) the bulk archive calls.
          const bulkServices: AppServices = { ...services, orchestrationSessionManager: { get } as never, gitStatusManager: { lookupPrForPane: vi.fn(async () => ({ ok: true, pr: { prNumber: 42, prState: 'MERGED' } })), invalidatePrCache: vi.fn() } as never };
          const bulkRegistry = createRegistry(bulkServices);
          registerSessionsDeleteStub(bulkRegistry, bulkServices);
          await expect(bulkRegistry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true, dryRun: true }])).resolves.toMatchObject({
            ok: true,
            removeWorktree: false,
            archived: 1,
            items: [{
              paneId: session.id,
              outcome: 'would-archive',
              pr: { state: 'merged', number: 42 },
              safetyCheck: { performed: true, mergedViaPr: { number: 42, headOid: head }, worktreeWillRemain: true },
            }],
          });
          expect(sessionsDelete).not.toHaveBeenCalled();
          expect(fs.existsSync(worktreePath)).toBe(true);
        } finally {
          execFileSpy.mockRestore();
        }
      }, 15000);

      it('refuses to remove an adopted path that is the repository main checkout', async () => {
        const { repoPath } = createRepoWithLinkedWorktree('adopted-main');
        const adopted: Session = { ...session, worktreePath: repoPath, worktreeOwnership: 'external' };
        const services = createAdoptedServices(repoPath, adopted);
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        await expect(registry.invoke('runpane:panes:archive', [{ paneId: session.id, removeWorktree: true }]))
          .rejects.toThrow(/main checkout/);
        expect(sessionsDelete).not.toHaveBeenCalled();
      }, 15000);
    });

    describe('merged pull request evidence', () => {
      function createFeatureBranchRepo(name: string) {
        const repoPath = createTempGitRepo(name);
        execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
        execFileSync('git', ['checkout', '-q', '-b', 'feature'], { cwd: repoPath, stdio: 'ignore' });
        execFileSync('git', ['commit', '--allow-empty', '-m', 'squash-merged work'], { cwd: repoPath, stdio: 'ignore' });
        const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim();
        return { repoPath, head };
      }

      type GhResponse = { stdout: string } | Error;

      /** A real CommandRunner whose `gh` calls return a canned response; git runs for real. */
      function createRunnerWithGh(repoPath: string, gh: GhResponse) {
        const commandRunner = new CommandRunner({ path: repoPath });
        const realExecFile = commandRunner.execFile.bind(commandRunner);
        const ghCalls: string[][] = [];
        vi.spyOn(commandRunner, 'execFile').mockImplementation(async (file, args, cwd, options) => {
          if (file !== 'gh') return realExecFile(file, args, cwd, options);
          ghCalls.push([...args]);
          if (gh instanceof Error) throw gh;
          return { stdout: gh.stdout, stderr: '', exitCode: 0 };
        });
        return { commandRunner, ghCalls };
      }

      function createMergedServices(featureSession: Session, commandRunner: CommandRunner, upstream: string | null = null): AppServices {
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        return createServices({
          // SAFETY: This test fixture intentionally supplies the minimal session manager surface exercised by archive.
          sessionManager: {
            ...createServices().sessionManager,
            getSession: vi.fn(() => featureSession),
            getProjectContext: vi.fn(() => ({ project: { ...project, path: featureSession.worktreePath }, commandRunner })),
          } as never,
          // SAFETY: This test fixture intentionally supplies the minimal worktree manager surface exercised by archive.
          worktreeManager: {
            getUpstream: vi.fn(async () => upstream),
            getSessionLocalBaseBranch: vi.fn(async () => 'main'),
          } as never,
          archiveProgressManager: new ArchiveProgressManager(),
        } as never);
      }

      it.each(['renamed-local-branch', null])('finds a merged PR by SHA with local branch %s', async (branch) => {
        const { repoPath, head } = createFeatureBranchRepo('squash-merged-repo');
        execFileSync('git', branch ? ['branch', '-m', branch] : ['checkout', '--detach', '-q'], { cwd: repoPath, stdio: 'ignore' });
        const { commandRunner, ghCalls } = createRunnerWithGh(repoPath, {
          stdout: JSON.stringify([{ number: 7, headRefOid: 'a'.repeat(40) }, { number: 42, headRefOid: head }]),
        });
        const services = createMergedServices({ ...session, worktreePath: repoPath }, commandRunner);
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id, dryRun: true }]);

        expect(sessionsDelete).not.toHaveBeenCalled();
        expect(ghCalls).toEqual([['pr', 'list', '--search', head, '--state', 'merged', '--json', 'number,headRefOid', '--limit', '20']]);
        expect(result).toMatchObject({
          ok: true,
          wouldArchive: true,
          safetyCheck: {
            performed: true,
            hasUpstream: false,
            unpushedCommits: 0,
            unpushedCommitDetails: [],
            mergedViaPr: { number: 42, headOid: head },
          },
        });
        expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty('blocked');
      }, 15000);

      it.each(['agent-config-only', 'ordinary-untracked', 'nested-agent-config', 'tracked-agent-config'])('checks archive dirtiness with %s', async (scenario) => {
        const { repoPath, head } = createFeatureBranchRepo('agent-config-repo');
        for (const directory of ['.codex', '.claude', '.agent-farm']) {
          fs.mkdirSync(path.join(repoPath, directory));
          fs.writeFileSync(path.join(repoPath, directory, 'config.json'), '{}');
        }
        if (scenario === 'ordinary-untracked') fs.writeFileSync(path.join(repoPath, 'work.txt'), 'unsaved work');
        if (scenario === 'nested-agent-config') {
          fs.mkdirSync(path.join(repoPath, 'src', '.codex'), { recursive: true });
          fs.writeFileSync(path.join(repoPath, 'src', '.codex', 'work.txt'), 'unsaved work');
        }
        if (scenario === 'tracked-agent-config') {
          execFileSync('git', ['add', '.codex/config.json'], { cwd: repoPath, stdio: 'ignore' });
        }
        const { commandRunner } = createRunnerWithGh(repoPath, {
          stdout: JSON.stringify([{ number: 42, headRefOid: head }]),
        });
        const services = createMergedServices({ ...session, worktreePath: repoPath }, commandRunner);
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id, dryRun: true }]);

        expect(sessionsDelete).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          wouldArchive: scenario === 'agent-config-only',
          safetyCheck: {
            hasUntrackedFiles: scenario === 'ordinary-untracked' || scenario === 'nested-agent-config',
            hasUncommittedChanges: scenario === 'tracked-agent-config',
            unpushedCommits: 0,
          },
        });
      }, 15000);

      it('finds an upstream whose name a shell would expand', async () => {
        const branch = 'feature%OS%$HOME';
        const { repoPath } = createFeatureBranchRepo('literal-upstream-repo');
        const remotePath = path.join(path.dirname(repoPath), 'literal-upstream-remote.git');
        execFileSync('git', ['init', '--bare', '-q', remotePath], { stdio: 'ignore' });
        execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: repoPath, stdio: 'ignore' });
        execFileSync('git', ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], { cwd: repoPath, stdio: 'ignore' });
        const { commandRunner } = createRunnerWithGh(repoPath, new Error('spawn gh ENOENT'));
        const services = createMergedServices({ ...session, worktreePath: repoPath }, commandRunner, `origin/${branch}`);

        const result = await createRegistry(services).invoke('runpane:panes:archive', [{ paneId: session.id, dryRun: true }]);

        expect(result).toMatchObject({ wouldArchive: true, safetyCheck: { upstream: `origin/${branch}`, unpushedCommits: 0 } });
        expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty('safetyCheck.upstreamGone');
      }, 15000);

      it('treats an upstream deleted on the remote as gone and archives with merged PR evidence', async () => {
        const { repoPath, head } = createFeatureBranchRepo('upstream-gone-repo');
        const remotePath = path.join(path.dirname(repoPath), 'upstream-gone-remote.git');
        execFileSync('git', ['init', '--bare', '-q', remotePath], { stdio: 'ignore' });
        execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: repoPath, stdio: 'ignore' });
        execFileSync('git', ['push', '-q', '-u', 'origin', 'feature'], { cwd: repoPath, stdio: 'ignore' });
        // GitHub deletes the head branch after merging; the local tracking ref goes stale.
        execFileSync('git', ['update-ref', '-d', 'refs/heads/feature'], { cwd: remotePath, stdio: 'ignore' });
        const { commandRunner } = createRunnerWithGh(repoPath, {
          stdout: JSON.stringify([{ number: 42, headRefOid: head }]),
        });
        const services = createMergedServices({ ...session, worktreePath: repoPath }, commandRunner, 'origin/feature');
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id }]);

        expect(sessionsDelete).toHaveBeenCalledWith(session.id);
        expect(result).toMatchObject({
          ok: true,
          archived: true,
          safetyCheck: {
            performed: true,
            hasUpstream: true,
            upstream: 'origin/feature',
            upstreamGone: true,
            unpushedCommits: 0,
            mergedViaPr: { number: 42, headOid: head },
          },
        });
      }, 15000);

      it('finds no evidence when gh is missing or no merged PR head matches HEAD', async () => {
        const { repoPath } = createFeatureBranchRepo('no-evidence-repo');
        for (const gh of [
          new Error('spawn gh ENOENT'),
          { stdout: JSON.stringify([{ number: 42, headRefOid: 'b'.repeat(40) }]) },
          { stdout: 'not json' },
        ]) {
          const { commandRunner } = createRunnerWithGh(repoPath, gh);
          const services = createMergedServices({ ...session, worktreePath: repoPath }, commandRunner);
          const registry = createRegistry(services);
          const sessionsDelete = registerSessionsDeleteStub(registry, services);

          const result = await registry.invoke('runpane:panes:archive', [{ paneId: session.id }]);

          expect(sessionsDelete).not.toHaveBeenCalled();
          expect(result).toMatchObject({
            ok: false,
            blocked: {
              code: 'unpushed-commits',
              safetyCheck: { unpushedCommits: 1, unpushedCommitDetails: [{ subject: 'squash-merged work' }] },
            },
          });
          expect(JSON.parse(JSON.stringify(result))).not.toHaveProperty('blocked.safetyCheck.mergedViaPr');
        }
      }, 15000);
    });

    describe('--session --merged', () => {
      type PrLookup = Awaited<ReturnType<AppServices['gitStatusManager']['lookupPrForPane']>>;
      const merged: PrLookup = { ok: true, pr: { prNumber: 7, prState: 'MERGED' } };
      /**
       * For archives that reach the real `gh pr list`: that lookup alone may use
       * its whole 10 s budget, and a cold `gh.exe` on a Windows runner has taken
       * the test past vitest's 5 s default.
       */
      const REAL_GH_TIMEOUT_MS = 30_000;
      // Archives that check several Panes: each check runs about seven git processes one after
      // another (upstream, remotes, a fetch from the local bare remote, ref and ahead checks,
      // status), one Pane at a time. Each timeout is the git starts counted in that test's body
      // (see test/gitBudget.ts).

      function createBulkServices(panes: Session[], associations: string[], lookupPr: (paneId: string) => Promise<PrLookup> = async () => merged) {
        const byId = new Map(panes.map(pane => [pane.id, pane]));
        const get = vi.fn(async () => ({
          id: 'orchestration-1',
          name: 'refactor',
          associations: associations.map(paneId => ({ paneId, panelIds: [], attachedAt: '2026-01-01T00:00:00.000Z' })),
        }));
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        const services = createServices({
          // SAFETY: This test fixture intentionally supplies the minimal session manager surface exercised by archive.
          sessionManager: {
            ...createServices().sessionManager,
            getSession: vi.fn((paneId: string) => byId.get(paneId)),
          } as never,
          // SAFETY: This test fixture reads each worktree's real upstream; the base branch is main.
          worktreeManager: {
            getUpstream: vi.fn(async (worktreePath: string) => {
              try {
                return execFileSync('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], { cwd: worktreePath, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
              } catch {
                return null;
              }
            }),
            getSessionLocalBaseBranch: vi.fn(async () => 'main'),
          } as never,
          // SAFETY: This test fixture intentionally supplies the minimal Sessions manager surface exercised by archive.
          orchestrationSessionManager: { get } as never,
          // SAFETY: This test fixture supplies the PR lookup the bulk archive consults; by default every PR merged.
          gitStatusManager: { lookupPrForPane: vi.fn(lookupPr), invalidatePrCache: vi.fn() } as never,
          archiveProgressManager: new ArchiveProgressManager(),
        } as never);
        return { services, get };
      }

      /** A repository whose main is on a bare remote, with one linked worktree per Pane, removed by `owner`'s cleanup. */
      function createRemoteRepo(owner: string[] = tempDirs) {
        const repoPath = createTempGitRepo('bulk-repo', owner);
        const remotePath = path.join(path.dirname(repoPath), 'bulk-remote.git');
        execFileSync('git', ['init', '--bare', '-q', remotePath], { stdio: 'ignore' });
        execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' });
        execFileSync('git', ['remote', 'add', 'origin', remotePath], { cwd: repoPath, stdio: 'ignore' });
        execFileSync('git', ['push', '-q', '-u', 'origin', 'main'], { cwd: repoPath, stdio: 'ignore' });
        const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });
        const pane = (id: string, setup: (worktreePath: string) => void = () => {}): Session => {
          const worktreePath = path.join(path.dirname(repoPath), id);
          git(repoPath, 'worktree', 'add', '-q', '-b', id, worktreePath);
          git(worktreePath, 'commit', '--allow-empty', '-m', `${id} work`);
          git(worktreePath, 'push', '-q', '-u', 'origin', id);
          setup(worktreePath);
          return { ...session, id, name: id, worktreePath };
        };
        return { repoPath, git, pane };
      }

      it('archives a Pane only when its PR merged and its pushed worktree is clean', async () => {
        const { git, pane } = createRemoteRepo();
        const panes = [
          pane('pane-merged'),
          pane('pane-open'),
          pane('pane-no-pr'),
          pane('pane-closed'),
          pane('pane-unknown'),
          pane('pane-dirty', worktreePath => fs.writeFileSync(path.join(worktreePath, 'draft.txt'), 'unsaved work')),
          pane('pane-unpushed', worktreePath => git(worktreePath, 'commit', '--allow-empty', '-m', 'local only')),
        ];
        const lookups = new Map<string, PrLookup>([
          ['pane-open', { ok: true, pr: { prNumber: 2, prState: 'OPEN' } }],
          ['pane-no-pr', { ok: true }],
          ['pane-closed', { ok: true, pr: { prNumber: 4, prState: 'CLOSED' } }],
          ['pane-unknown', { ok: false, error: new Error('gh auth') }],
        ]);
        const { services } = createBulkServices(panes, panes.map(p => p.id), async paneId => lookups.get(paneId) ?? merged);
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true }]);

        expect(sessionsDelete).toHaveBeenCalledTimes(1);
        expect(sessionsDelete).toHaveBeenCalledWith('pane-merged');
        expect(result).toMatchObject({
          ok: true,
          archived: 1,
          skipped: 6,
          items: [
            { paneId: 'pane-merged', outcome: 'archived', pr: { state: 'merged', number: 7 }, safetyCheck: { hasUpstream: true, unpushedCommits: 0 } },
            { paneId: 'pane-open', outcome: 'skipped', pr: { state: 'open', number: 2 }, skipped: { code: 'pr-open', message: 'PR #2 is still open. Kept the Pane for its review, fix and QA tabs; rerun the sweep after the PR merges.' } },
            { paneId: 'pane-no-pr', outcome: 'skipped', pr: { state: 'none' }, skipped: { code: 'pr-not-merged' } },
            { paneId: 'pane-closed', outcome: 'skipped', pr: { state: 'closed', number: 4 }, skipped: { code: 'pr-not-merged' } },
            { paneId: 'pane-unknown', outcome: 'skipped', pr: { state: 'unknown' }, skipped: { code: 'pr-status-unknown', message: expect.stringContaining('gh auth') } },
            { paneId: 'pane-dirty', outcome: 'skipped', skipped: { code: 'uncommitted-changes', message: expect.stringContaining('runpane panes archive --pane pane-dirty --force') } },
            { paneId: 'pane-unpushed', outcome: 'skipped', skipped: { code: 'unpushed-commits' }, safetyCheck: { unpushedCommits: 1 } },
          ],
        });
        expect(JSON.stringify(result)).not.toContain('Rerun with --force');
      }, 15000);

      it('keeps a merged Pane whose agent holds a draft', async () => {
        const { pane } = createRemoteRepo();
        const panes = [pane('pane-draft')];
        const drafting: ToolPanel = { ...terminalPanel, id: 'draft-panel', sessionId: 'pane-draft', title: 'Codex' };
        vi.mocked(panelManager.getPanelsForSession).mockImplementation((paneId: string) => paneId === 'pane-draft' ? [drafting] : []);
        vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('› my unsent draft', 'idle'));
        const { services } = createBulkServices(panes, panes.map(p => p.id));
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        expect(await registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true }])).toMatchObject({
          items: [{ paneId: 'pane-draft', outcome: 'skipped', skipped: { code: 'unsent-input' } }],
        });
        expect(sessionsDelete).not.toHaveBeenCalled();
      });

      it('with --closed also sweeps a Pane whose PR closed unmerged, and still keeps one with unpushed work', async () => {
        const { git, pane } = createRemoteRepo();
        const panes = [
          pane('pane-closed'),
          pane('pane-closed-unpushed', worktreePath => git(worktreePath, 'commit', '--allow-empty', '-m', 'local only')),
          pane('pane-open'),
        ];
        const lookups = new Map<string, PrLookup>([
          ['pane-closed', { ok: true, pr: { prNumber: 4, prState: 'CLOSED' } }],
          ['pane-closed-unpushed', { ok: true, pr: { prNumber: 5, prState: 'CLOSED' } }],
          ['pane-open', { ok: true, pr: { prNumber: 6, prState: 'OPEN' } }],
        ]);
        const { services } = createBulkServices(panes, panes.map(p => p.id), async paneId => lookups.get(paneId) ?? merged);
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true, closed: true }]);

        expect(sessionsDelete).toHaveBeenCalledTimes(1);
        expect(sessionsDelete).toHaveBeenCalledWith('pane-closed');
        expect(result).toMatchObject({
          merged: true,
          closed: true,
          archived: 1,
          items: [
            { paneId: 'pane-closed', outcome: 'archived', pr: { state: 'closed', number: 4 } },
            { paneId: 'pane-closed-unpushed', outcome: 'skipped', skipped: { code: 'unpushed-commits' } },
            { paneId: 'pane-open', outcome: 'skipped', skipped: { code: 'pr-open' } },
          ],
        });
      });

      it('keeps a merged Pane whose agent is mid-turn', async () => {
        const { pane } = createRemoteRepo();
        const panes = [pane('pane-busy'), pane('pane-idle')];
        const busyPanel: ToolPanel = { ...terminalPanel, id: 'busy-panel', sessionId: 'pane-busy', title: 'Claude Code' };
        vi.mocked(panelManager.getPanelsForSession).mockImplementation((paneId: string) => paneId === 'pane-busy' ? [busyPanel] : []);
        vi.mocked(terminalPanelManager.getAgentStatus).mockImplementation(panelId => panelId === 'busy-panel' ? 'working' : 'idle');
        const { services } = createBulkServices(panes, panes.map(p => p.id));
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const preview = await registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true, dryRun: true }]);
        expect(preview).toMatchObject({ items: [{ paneId: 'pane-busy', outcome: 'skipped', skipped: { code: 'agent-busy' } }, { paneId: 'pane-idle', outcome: 'would-archive' }] });

        const result = await registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true }]);
        expect(sessionsDelete).toHaveBeenCalledTimes(1);
        expect(sessionsDelete).toHaveBeenCalledWith('pane-idle');
        expect(result).toMatchObject({
          items: [
            { paneId: 'pane-busy', outcome: 'skipped', skipped: { code: 'agent-busy', message: expect.stringContaining('Claude Code') }, safetyCheck: { busyAgents: [{ panelId: 'busy-panel', title: 'Claude Code', state: 'working' }] } },
            { paneId: 'pane-idle', outcome: 'archived' },
          ],
        });
        expect(result).toEqual(expect.not.objectContaining({ closed: true }));
      }, gitSteps(88));

      it('dry-runs the Session archive, says what it would do, and reports a reason for every skipped Pane', async () => {
        const { pane } = createRemoteRepo();
        const panes = [
          pane('pane-merged'),
          pane('pane-no-pr'),
          { ...session, id: 'pane-archived', name: 'archived', archived: true },
          { ...session, id: 'pane-main', name: 'main', isMainRepo: true },
        ];
        const { services, get } = createBulkServices(panes, ['pane-merged', 'pane-no-pr', 'pane-archived', 'pane-main', 'pane-missing', 'pane-merged'], async paneId => paneId === 'pane-no-pr' ? { ok: true } : merged);
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true, dryRun: true }]);

        expect(get).toHaveBeenCalledWith({ sessionId: 'refactor' });
        expect(sessionsDelete).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          ok: true,
          sessionId: 'orchestration-1',
          merged: true,
          dryRun: true,
          removeWorktree: false,
          archived: 1,
          skipped: 4,
          failed: 0,
          items: [
            { paneId: 'pane-merged', name: 'pane-merged', outcome: 'would-archive', pr: { state: 'merged', number: 7 } },
            { paneId: 'pane-no-pr', outcome: 'skipped', skipped: { code: 'pr-not-merged', message: expect.stringMatching(/^The Pane's branch has no PR yet\. Would keep the Pane;/) } },
            { paneId: 'pane-archived', outcome: 'skipped', skipped: { code: 'already-archived' } },
            { paneId: 'pane-main', outcome: 'skipped', skipped: { code: 'main-repo' } },
            { paneId: 'pane-missing', outcome: 'skipped', skipped: { code: 'missing-pane' } },
          ],
        });
      }, 15000);

      it('keeps work written while the PR lookup is in flight', async () => {
        const { pane } = createRemoteRepo();
        const racing = pane('pane-racing');
        const draft = path.join(racing.worktreePath, 'draft.txt');
        const { services } = createBulkServices([racing], [racing.id], async () => {
          fs.writeFileSync(draft, 'written during the lookup');
          return merged;
        });
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true }]);

        expect(sessionsDelete).not.toHaveBeenCalled();
        expect(fs.existsSync(draft)).toBe(true);
        expect(result).toMatchObject({ archived: 0, items: [{ paneId: 'pane-racing', outcome: 'skipped', skipped: { code: 'uncommitted-changes' }, safetyCheck: { hasUntrackedFiles: true } }] });
      }, 15000);

      it('revalidates safety inside the repository lock and skips a Pane that became unsafe after Phase 1', async () => {
        const { pane } = createRemoteRepo();
        const first = pane('pane-first');
        const second = pane('pane-second');
        const lateDraft = path.join(second.worktreePath, 'late-draft.txt');
        const { services } = createBulkServices([first, second], [first.id, second.id]);
        const registry = createRegistry(services);
        const execSpy = vi.spyOn(CommandRunner.prototype, 'execFile');
        const sessionsDelete = registerSessionsDeleteStub(registry, services, {
          onArchive: (paneId) => {
            // While pane-first is being deleted inside the repo lock, unsaved work lands in pane-second
            // (which already passed Phase 1 as clean).
            if (paneId === first.id) {
              fs.writeFileSync(lateDraft, 'written after phase 1 pre-check');
            }
          },
        });

        const result = await registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true }]);

        expect(sessionsDelete).toHaveBeenCalledTimes(1);
        expect(sessionsDelete).toHaveBeenCalledWith(first.id);
        expect(fs.existsSync(lateDraft)).toBe(true);
        expect(result).toMatchObject({
          ok: true,
          archived: 1,
          skipped: 1,
          items: [
            { paneId: first.id, outcome: 'archived' },
            {
              paneId: second.id,
              outcome: 'skipped',
              skipped: { code: 'uncommitted-changes' },
              safetyCheck: { hasUntrackedFiles: true },
            },
          ],
        });
        // Revalidation inside Phase 2 must reuse fetchedRemotes instead of fetching again.
        const fetchCalls = execSpy.mock.calls.filter(([file, args]) => file === 'git' && args[0] === 'fetch');
        expect(fetchCalls).toHaveLength(1);
      }, 15000);

      it('keeps a detached worktree whose HEAD is the stored start commit but on no remote or base branch', async () => {
        const { repoPath, git, pane } = createRemoteRepo();
        const detached = pane('pane-detached', worktreePath => {
          git(worktreePath, 'commit', '--allow-empty', '-m', 'unpublished');
          git(worktreePath, 'checkout', '-q', '--detach');
        });
        const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: detached.worktreePath, encoding: 'utf8' }).trim();
        const { services } = createBulkServices([{ ...detached, baseCommit: head }], [detached.id]);
        // The real repo, so the merged-PR lookup runs the real `gh` and cleanup proves it left the worktree free.
        // SAFETY: This test fixture supplies the project context archive reads.
        vi.mocked(services.sessionManager.getProjectContext).mockReturnValue({ project: { ...project, path: repoPath }, commandRunner: new CommandRunner({ path: repoPath }) } as never);
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ paneId: detached.id }]);

        expect(sessionsDelete).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          ok: false,
          blocked: { code: 'unpushed-commits', safetyCheck: { hasUpstream: false, unpushedCommits: 1, unpushedCommitDetails: [{ sha: head, subject: 'unpublished' }] } },
        });
      }, REAL_GH_TIMEOUT_MS);

      it.each([
        ['its own commit', (head: string) => head],
        ['a revision expression', () => 'HEAD^0'],
      ])('keeps a detached worktree whose stored base is %s rather than a branch', async (_label, storedBase) => {
        const { repoPath, git, pane } = createRemoteRepo();
        const detached = pane('pane-detached', worktreePath => {
          git(worktreePath, 'commit', '--allow-empty', '-m', 'unpublished');
          git(worktreePath, 'checkout', '-q', '--detach');
        });
        const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: detached.worktreePath, encoding: 'utf8' }).trim();
        const stored: Session = { ...detached, baseBranch: storedBase(head), baseCommit: head };
        const commandRunner = new CommandRunner({ path: repoPath });
        // SAFETY: This test fixture supplies the session surface archive reads; the worktree manager is the real one.
        const services = createServices({
          sessionManager: {
            ...createServices().sessionManager,
            getSession: vi.fn(() => stored),
            getProjectContext: vi.fn(() => ({ project: { ...project, path: repoPath }, commandRunner })),
          } as never,
          worktreeManager: new WorktreeManager(),
          archiveProgressManager: new ArchiveProgressManager(),
        } as never);
        const registry = createRegistry(services);
        const sessionsDelete = registerSessionsDeleteStub(registry, services);

        const result = await registry.invoke('runpane:panes:archive', [{ paneId: stored.id }]);

        expect(sessionsDelete).not.toHaveBeenCalled();
        expect(result).toMatchObject({
          ok: false,
          blocked: { code: 'unpushed-commits', safetyCheck: { hasUpstream: false, unpushedCommits: 1, unpushedCommitDetails: [{ sha: head, subject: 'unpublished' }] } },
        });
      }, REAL_GH_TIMEOUT_MS);

      describe('archiving the Session', () => {
        /**
         * Built once: archiving goes through the stubbed `sessions:delete`, so no test here changes
         * the worktrees, and the archive checks only read them (their fetch is idempotent).
         */
        const fixtureDirs: string[] = [];
        let fixturePanes: Session[] = [];
        beforeAll(() => {
          const { pane } = createRemoteRepo(fixtureDirs);
          fixturePanes = [
            pane('pane-clean'),
            pane('pane-busy'),
            pane('pane-dirty', worktreePath => fs.writeFileSync(path.join(worktreePath, 'draft.txt'), 'unsaved work')),
          ];
        });
        afterAll(() => {
          for (const dir of fixtureDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
        });

        /** A clean Pane, one with an agent mid-turn, one with uncommitted work and one already archived. */
        function createSessionPanes() {
          const panes = [...fixturePanes, { ...session, id: 'pane-archived', name: 'archived', archived: true }];
          const busyPanel: ToolPanel = { ...terminalPanel, id: 'busy-panel', sessionId: 'pane-busy', title: 'Claude Code' };
          vi.mocked(panelManager.getPanelsForSession).mockImplementation((paneId: string) => paneId === 'pane-busy' ? [busyPanel] : []);
          vi.mocked(terminalPanelManager.getAgentStatus).mockImplementation(panelId => panelId === 'busy-panel' ? 'working' : 'idle');
          const { services, get } = createBulkServices(panes, panes.map(p => p.id));
          const update = vi.fn(async () => ({ ...(await get()), archived: true }));
          // SAFETY: This test fixture supplies the Sessions manager surface the Session archive reads and writes.
          services.orchestrationSessionManager = { get, update } as never;
          const registry = createRegistry(services);
          return { services, registry, update, sessionsDelete: registerSessionsDeleteStub(registry, services) };
        }

        it('archives every safe Pane with it, keeps the ones archiving would put at risk, and says which', async () => {
          const { services, registry, update, sessionsDelete } = createSessionPanes();

          const preview = await previewOrchestrationSessionArchive(services, { sessionId: 'refactor' });
          expect(preview.panes).toEqual([
            { paneId: 'pane-clean', name: 'pane-clean', blocked: undefined },
            { paneId: 'pane-busy', name: 'pane-busy', blocked: 'agent-busy' },
            { paneId: 'pane-dirty', name: 'pane-dirty', blocked: 'uncommitted-changes' },
          ]);
          expect(update).not.toHaveBeenCalled();
          expect(sessionsDelete).not.toHaveBeenCalled();

          const result = await registry.invoke('runpane:sessions:update', [{ selector: { sessionId: 'refactor' }, input: { archived: true } }]);

          expect(update).toHaveBeenCalledWith({ sessionId: 'refactor' }, { archived: true });
          expect(sessionsDelete.mock.calls.map(([paneId]) => paneId)).toEqual(['pane-clean']);
          expect(result).toMatchObject({
            ok: true,
            session: { archived: true },
            panes: {
              archivedPaneIds: ['pane-clean'],
              keptPanes: [
                { paneId: 'pane-busy', name: 'pane-busy', code: 'agent-busy' },
                { paneId: 'pane-dirty', name: 'pane-dirty', code: 'uncommitted-changes' },
              ],
              failedPanes: [],
            },
          });
        }, gitSteps(80));

        it('archives the other Panes when checking one fails, and previews that one as unsafe', async () => {
          const { services, registry, sessionsDelete } = createSessionPanes();
          vi.mocked(panelManager.getPanelsForSession).mockImplementation((paneId: string) => {
            if (paneId === 'pane-busy') throw new Error('panel store unavailable');
            return [];
          });

          const preview = await previewOrchestrationSessionArchive(services, { sessionId: 'refactor' });
          expect(preview.panes.map(pane => pane.blocked)).toEqual([undefined, 'status-unknown', 'uncommitted-changes']);

          const { panes } = await updateOrchestrationSession(services, registry, { sessionId: 'refactor' }, { archived: true }, {
            archivePaneIds: ['pane-clean'],
            forcePaneIds: ['pane-busy', 'pane-dirty'],
          });

          expect(sessionsDelete.mock.calls.map(([paneId]) => paneId)).toEqual(['pane-clean', 'pane-dirty']);
          expect(panes).toEqual({
            archivedPaneIds: ['pane-clean', 'pane-dirty'],
            keptPanes: [],
            failedPanes: [{ paneId: 'pane-busy', name: 'pane-busy', error: 'panel store unavailable' }],
          });
        }, gitSteps(80));

        it('archives the unsafe Panes the person chose to archive anyway', async () => {
          const { services, registry, sessionsDelete } = createSessionPanes();

          const { panes } = await updateOrchestrationSession(services, registry, { sessionId: 'refactor' }, { archived: true }, {
            archivePaneIds: ['pane-clean'],
            forcePaneIds: ['pane-busy', 'pane-dirty'],
          });

          expect(sessionsDelete.mock.calls.map(([paneId]) => paneId)).toEqual(['pane-clean', 'pane-busy', 'pane-dirty']);
          expect(panes?.archivedPaneIds).toEqual(['pane-clean', 'pane-busy', 'pane-dirty']);
        }, gitSteps(40));

        it('keeps a Pane the person chose to keep even after its agent goes idle, and one that became busy after the check', async () => {
          const { services, registry, sessionsDelete } = createSessionPanes();
          // The dialog showed pane-busy as working; by the time the person picks Keep, its turn ended and pane-clean's began.
          const cleanPanel: ToolPanel = { ...terminalPanel, id: 'clean-panel', sessionId: 'pane-clean', title: 'Codex' };
          vi.mocked(panelManager.getPanelsForSession).mockImplementation((paneId: string) => paneId === 'pane-clean' ? [cleanPanel] : []);
          vi.mocked(terminalPanelManager.getAgentStatus).mockImplementation(panelId => panelId === 'clean-panel' ? 'working' : 'idle');

          const { panes } = await updateOrchestrationSession(services, registry, { sessionId: 'refactor' }, { archived: true }, {
            archivePaneIds: ['pane-clean'],
            forcePaneIds: [],
          });

          expect(sessionsDelete).not.toHaveBeenCalled();
          expect(panes).toEqual({ archivedPaneIds: [], keptPanes: [{ paneId: 'pane-clean', name: 'pane-clean', code: 'agent-busy' }], failedPanes: [] });
        });

        it('leaves the Panes alone when an update does not archive the Session', async () => {
          const { services, registry, sessionsDelete } = createSessionPanes();

          const { panes } = await updateOrchestrationSession(services, registry, { sessionId: 'refactor' }, { name: 'renamed' });

          expect(sessionsDelete).not.toHaveBeenCalled();
          expect(panes).toBeUndefined();
        });

        it('deduplicates git fetch per (repo, remote) across panes in previewOrchestrationSessionArchive', async () => {
          const { services } = createSessionPanes();
          const execSpy = vi.spyOn(CommandRunner.prototype, 'execFile');

          const preview = await previewOrchestrationSessionArchive(services, { sessionId: 'refactor' });

          expect(preview.panes).toHaveLength(3);
          const fetchCalls = execSpy.mock.calls.filter(([file, args]) => file === 'git' && args[0] === 'fetch');
          expect(fetchCalls).toHaveLength(1);
        }, gitSteps(40));
      });

      it('stops the Session\'s own agent tabs before the archive returns, so Undo right after finds them stopped', async () => {
        const { services } = createBulkServices([], []);
        const record = { id: 'orchestration-1', name: 'refactor', internalSessionId: 'session-pane', associations: [] };
        // SAFETY: This test fixture supplies the Sessions manager surface the Session archive reads and writes.
        services.orchestrationSessionManager = { get: vi.fn(async () => record), update: vi.fn(async () => ({ ...record, archived: true })) } as never;
        const registry = createRegistry(services);
        const agentTerminal: ToolPanel = { ...terminalPanel, id: 'agent-terminal', sessionId: 'session-pane' };
        const agentChat: ToolPanel = { ...terminalPanel, id: 'agent-chat', type: 'chat', sessionId: 'session-pane' };
        vi.mocked(panelManager.getPanelsForSession).mockImplementation((paneId: string) => paneId === 'session-pane' ? [agentTerminal, agentChat] : []);
        vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(true);
        let stopTerminal: () => void = () => {};
        const terminalPause = vi.spyOn(terminalPanelManager, 'pausePanels').mockImplementation(panelIds => new Promise(resolve => {
          stopTerminal = () => resolve({ paused: [...panelIds], failed: [] });
        }));
        const chatRunning = vi.spyOn(getChatTabManager(), 'isRunning').mockReturnValue(true);
        const chatPause = vi.spyOn(getChatTabManager(), 'pause').mockResolvedValue({ paused: ['agent-chat'], failed: [] });
        try {
          let returned = false;
          const archiving = updateOrchestrationSession(services, registry, { sessionId: 'refactor' }, { archived: true }).then(() => { returned = true; });
          await vi.waitFor(() => expect(terminalPause).toHaveBeenCalledWith(['agent-terminal'], expect.objectContaining({ by: 'manual' })));
          expect(chatPause).toHaveBeenCalledWith(['agent-chat'], expect.objectContaining({ by: 'manual' }));
          await new Promise(resolve => setTimeout(resolve, 0));
          expect(returned).toBe(false);
          stopTerminal();
          await archiving;
          expect(returned).toBe(true);
        } finally {
          terminalPause.mockRestore();
          chatRunning.mockRestore();
          chatPause.mockRestore();
        }
      });

      it('rejects a Session archive without --merged or with --force', async () => {
        const { services } = createBulkServices([], []);
        const registry = createRegistry(services);
        registerSessionsDeleteStub(registry, services);

        await expect(registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor' }])).rejects.toThrow(/merged/);
        await expect(registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true, force: true }])).rejects.toThrow(/force/);
        await expect(registry.invoke('runpane:panes:archive', [{ sessionId: 'refactor', merged: true, paneId: 'pane-clean' }])).rejects.toThrow(/either paneId or sessionId/);
      });
    });
  });

  describe('runpane:panes:focus', () => {
    const sentEvents = vi.fn();

    beforeEach(() => {
      // The fake window exercises normal focus behavior even in a headless test run.
      vi.stubEnv('PANE_TEST_NO_ACTIVATE', undefined);
      sentEvents.mockReset();
      setPaneRuntime({
        eventSink: { send: sentEvents },
        getConfigManager: () => { throw new Error('unused'); },
        getPtyHostRuntime: () => null,
        getWebviewContextMap: () => new Map(),
      });
    });

    afterEach(() => {
      vi.unstubAllEnvs();
      resetPaneRuntimeForTests();
    });

    function createMockWindow() {
      return {
        isMinimized: vi.fn(() => false),
        restore: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
      };
    }

    function createWindowServices(
      window: ReturnType<typeof createMockWindow>,
      overrides: Partial<AppServices> = {},
    ): AppServices {
      return createServices({
        ...overrides,
        // SAFETY: Focus tests exercise only the BrowserWindow methods supplied by this fixture.
        getMainWindow: () => window as never,
      });
    }

    it('raises the window, selects the pane, and emits the focus event', async () => {
      const window = createMockWindow();
      const services = createWindowServices(window);
      const registry = createRegistry(services);

      const result = await registry.invoke('runpane:panes:focus', [{
        paneId: session.id,
        source: 'user',
      }]);

      expect(window.isMinimized).toHaveBeenCalledTimes(1);
      expect(window.restore).not.toHaveBeenCalled();
      expect(window.show).toHaveBeenCalledTimes(1);
      expect(window.focus).toHaveBeenCalledTimes(1);
      expect(sentEvents).toHaveBeenCalledWith('pane:focus-requested', {
        paneId: session.id,
        panelId: undefined,
      });
      expect(result).toMatchObject({
        ok: true,
        paneId: session.id,
        focused: true,
      });
    });

    it('restores a minimized window and selects the given panel', async () => {
      const window = createMockWindow();
      window.isMinimized.mockReturnValue(true);
      const services = createWindowServices(window);
      const registry = createRegistry(services);

      const result = await registry.invoke('runpane:panes:focus', [{
        paneId: session.id,
        panelId: terminalPanel.id,
      }]);

      expect(window.restore).toHaveBeenCalledTimes(1);
      expect(panelManager.rememberActivePanel).toHaveBeenCalledWith(session.id, terminalPanel.id);
      expect(window.show).toHaveBeenCalledTimes(1);
      expect(window.focus).toHaveBeenCalledTimes(1);
      expect(sentEvents).toHaveBeenCalledWith('pane:focus-requested', {
        paneId: session.id,
        panelId: terminalPanel.id,
      });
      expect(result).toMatchObject({
        ok: true,
        paneId: session.id,
        panelId: terminalPanel.id,
        focused: true,
      });
    });

    it('emits the focus event for connected clients when the host has no window', async () => {
      const registry = createRegistry(createServices({ getMainWindow: () => null }));

      const result = await registry.invoke('runpane:panes:focus', [{ paneId: session.id }]);

      expect(sentEvents).toHaveBeenCalledWith('pane:focus-requested', { paneId: session.id, panelId: undefined });
      expect(result).toMatchObject({ ok: true, paneId: session.id });
    });

    it.each([
      [{ focus: true }, true],
      [{ source: 'agent' }, false],
      [{}, false],
    ])('panes create %o asks the host desktop to switch: %s', async (flags, switches) => {
      vi.mocked(panelManager.createPanel).mockResolvedValue(terminalPanel);
      const services = createServices({
        // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
        taskQueue: { ...idleSetupQueue(), createSessionAndWait: vi.fn(async () => ({ sessionId: session.id })) } as never,
      });

      await createRegistry(services).invoke('runpane:panes:create', [{
        repo: 'active',
        ...flags,
        panes: [{ name: 'new-pane', tool: { command: 'bash' } }],
      }]);

      const focusRequests = sentEvents.mock.calls.filter(([channel]) => channel === 'pane:focus-requested');
      expect(focusRequests).toEqual(switches ? [['pane:focus-requested', { paneId: session.id, panelId: terminalPanel.id }]] : []);
    });

    it('refuses to focus an archived pane and never touches the window', async () => {
      const window = createMockWindow();
      const services = createWindowServices(window, {
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => ({ ...session, archived: true })),
        },
      });
      const registry = createRegistry(services);

      await expect(registry.invoke('runpane:panes:focus', [{
        paneId: session.id,
      }])).rejects.toThrow(/archived and cannot be focused/);

      expect(window.show).not.toHaveBeenCalled();
      expect(window.focus).not.toHaveBeenCalled();
      expect(sentEvents).not.toHaveBeenCalled();
    });

    it('rejects focusing an unknown pane id', async () => {
      const window = createMockWindow();
      const services = createWindowServices(window, {
        sessionManager: {
          ...createServices().sessionManager,
          getSession: vi.fn(() => undefined),
        },
      });
      const registry = createRegistry(services);

      await expect(registry.invoke('runpane:panes:focus', [{
        paneId: 'no-such-pane',
      }])).rejects.toThrow(/No Pane found/);

      expect(window.show).not.toHaveBeenCalled();
      expect(sentEvents).not.toHaveBeenCalled();
    });

    it('rejects a panel that does not belong to the focused pane', async () => {
      const window = createMockWindow();
      vi.mocked(panelManager.getPanel).mockReturnValue({
        ...terminalPanel,
        sessionId: 'other-session',
      });
      const services = createWindowServices(window);
      const registry = createRegistry(services);

      await expect(registry.invoke('runpane:panes:focus', [{
        paneId: session.id,
        panelId: terminalPanel.id,
      }])).rejects.toThrow(/does not belong to Pane/);

      expect(window.show).not.toHaveBeenCalled();
      expect(sentEvents).not.toHaveBeenCalled();
    });
  });

  describe('runpane:locks', () => {
    const otherPane: Session = { ...session, id: 'session-2', name: 'issue-253' };
    const otherPanel: ToolPanel = { ...terminalPanel, id: 'panel-2', sessionId: otherPane.id };
    const orchestrationSession = {
      id: 'orch-1',
      name: 'Release QA',
      internalSessionId: '__orchestration_session_release__',
      associations: [{ paneId: session.id, panelIds: [], attachedAt: '2026-01-01T00:00:00.000Z' }],
    };

    function createLockServices(overrides: Partial<AppServices> = {}) {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-runpane-locks-'));
      tempDirs.push(directory);
      const namedLockService = new NamedLockService(new NamedLockStore(path.join(directory, 'locks.json')));
      const base = createServices();
      vi.mocked(base.sessionManager.getSession).mockImplementation((paneId: string) =>
        [session, otherPane].find(pane => pane.id === paneId)
      );
      const orchestrationSessionManager = {
        sessionIdForPane: vi.fn(async (paneId: string) => (paneId === session.id ? orchestrationSession.id : undefined)),
        get: vi.fn(async (selector: { sessionId?: string }) => {
          if (selector.sessionId !== orchestrationSession.id && selector.sessionId !== orchestrationSession.name) {
            throw new Error(`Session ${selector.sessionId} not found`);
          }
          return orchestrationSession;
        }),
        overview: vi.fn(async () => ({
          session: orchestrationSession,
          status: 'idle',
          panes: [],
          activity: [],
          refreshedAt: '2026-01-01T00:00:00.000Z',
        })),
      };
      return createServices({
        namedLockService,
        sessionManager: base.sessionManager,
        // SAFETY: The stub implements the three manager methods the lock and overview handlers call.
        orchestrationSessionManager: orchestrationSessionManager as never,
        ...overrides,
      });
    }

    beforeEach(() => {
      vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) =>
        [terminalPanel, otherPanel].find(panel => panel.id === panelId)
      );
    });

    it('scopes a Session member\'s lock to its Session and refuses a second owner', async () => {
      const registry = createRegistry(createLockServices());

      const acquired = await registry.invoke('runpane:locks:acquire', [{
        name: 'testing-account',
        ttlMs: 1_800_000,
        note: ' call QA ',
        owner: { paneId: session.id, panelId: terminalPanel.id },
      }]);
      expect(acquired).toMatchObject({
        ok: true,
        acquired: true,
        renewed: false,
        lock: {
          name: 'testing-account',
          scope: 'session',
          sessionId: orchestrationSession.id,
          owner: { kind: 'pane', paneId: session.id, panelId: terminalPanel.id },
          note: 'call QA',
        },
      });

      const external = await registry.invoke('runpane:locks:acquire', [{
        name: 'testing-account',
        ttlMs: 60_000,
        owner: { label: 'nightly QA script' },
      }]);
      expect(external).toMatchObject({ ok: true, lock: { scope: 'global', owner: { kind: 'external', label: 'nightly QA script' } } });

      const contended = await registry.invoke('runpane:locks:acquire', [{
        name: 'testing-account',
        ttlMs: 60_000,
        owner: { paneId: session.id },
      }]);
      expect(contended).toMatchObject({
        ok: false,
        heldBy: { kind: 'pane', paneId: session.id, panelId: terminalPanel.id },
        lock: { sessionId: orchestrationSession.id },
      });
    });

    it('resolves the owner Pane from a panel id and reports the holder to a contender', async () => {
      const registry = createRegistry(createLockServices());
      await registry.invoke('runpane:locks:acquire', [{ name: 'staging-db', ttlMs: 60_000, owner: { panelId: otherPanel.id } }]);

      const contended = await registry.invoke('runpane:locks:acquire', [{
        name: 'staging-db',
        ttlMs: 60_000,
        owner: { label: 'human' },
      }]);
      expect(contended).toMatchObject({
        ok: false,
        acquired: false,
        timedOut: false,
        heldBy: { kind: 'pane', paneId: otherPane.id, panelId: otherPanel.id },
      });
    });

    it('rejects unknown owners and callers with no identity', async () => {
      const registry = createRegistry(createLockServices());
      await expect(registry.invoke('runpane:locks:acquire', [{ name: 'x', ttlMs: 60_000, owner: {} }]))
        .rejects.toThrow(/pass --note/);
      await expect(registry.invoke('runpane:locks:acquire', [{ name: 'x', ttlMs: 60_000, owner: { paneId: 'missing' } }]))
        .rejects.toThrow(/No Pane found/);
      await expect(registry.invoke('runpane:locks:acquire', [{ name: 'x', ttlMs: 60_000, owner: { paneId: session.id, panelId: otherPanel.id } }]))
        .rejects.toThrow(/does not belong to Pane/);
      await expect(registry.invoke('runpane:locks:acquire', [{ name: 'bad name', ttlMs: 60_000, owner: { label: 'me' } }]))
        .rejects.toThrow(/Lock names/);
    });

    it('releases only for the owner unless forced, including from outside the Session', async () => {
      const registry = createRegistry(createLockServices());
      const owner = { paneId: session.id, panelId: terminalPanel.id };
      await registry.invoke('runpane:locks:acquire', [{ name: 'testing-account', ttlMs: 60_000, owner }]);

      await expect(registry.invoke('runpane:locks:release', [{
        name: 'testing-account',
        sessionId: orchestrationSession.name,
        owner: { label: 'human' },
      }])).resolves.toMatchObject({ ok: false, reason: 'not-owner', heldBy: { paneId: session.id } });

      await expect(registry.invoke('runpane:locks:release', [{
        name: 'testing-account',
        sessionId: orchestrationSession.name,
        force: true,
        owner: {},
      }])).resolves.toMatchObject({ ok: true, released: true, forced: true });

      await registry.invoke('runpane:locks:acquire', [{ name: 'testing-account', ttlMs: 60_000, owner }]);
      await expect(registry.invoke('runpane:locks:release', [{ name: 'testing-account', owner }]))
        .resolves.toMatchObject({ ok: true, released: true, forced: false });
    });

    it('gives the lock to nobody whose command is gone', async () => {
      const registry = createRegistry(createLockServices());
      const holder = { name: 'testing-account', ttlMs: 60_000, owner: { label: 'first' } };
      await registry.invoke('runpane:locks:acquire', [holder]);
      const command = new AbortController();
      const waiting = registry.invokeConnected('runpane:locks:acquire', [{ ...holder, waitMs: 60_000, owner: { label: 'stopped' } }], command.signal);
      await new Promise(resolve => setImmediate(resolve));
      command.abort();
      await expect(waiting).resolves.toMatchObject({ ok: false, heldBy: { label: 'first' } });

      await registry.invoke('runpane:locks:release', [holder]);
      await expect(registry.invoke('runpane:locks:list')).resolves.toMatchObject({ locks: [] });
    });

    it('waits in the daemon and is granted the lock when the holder releases', async () => {
      const registry = createRegistry(createLockServices());
      await registry.invoke('runpane:locks:acquire', [{ name: 'testing-account', ttlMs: 60_000, owner: { label: 'first' } }]);

      const waiting = registry.invoke('runpane:locks:acquire', [{
        name: 'testing-account',
        ttlMs: 60_000,
        waitMs: 30_000,
        owner: { label: 'second' },
      }]);
      await registry.invoke('runpane:locks:release', [{ name: 'testing-account', owner: { label: 'first' } }]);

      await expect(waiting).resolves.toMatchObject({ ok: true, acquired: true, lock: { owner: { label: 'second' } } });
    });

    it('lists all locks or one Session\'s locks, and shows them in the Session overview', async () => {
      const registry = createRegistry(createLockServices());
      await registry.invoke('runpane:locks:acquire', [{ name: 'testing-account', ttlMs: 60_000, owner: { paneId: session.id } }]);
      await registry.invoke('runpane:locks:acquire', [{ name: 'staging-db', ttlMs: 60_000, owner: { paneId: otherPane.id } }]);

      await expect(registry.invoke('runpane:locks:list', [{}])).resolves.toMatchObject({
        ok: true,
        locks: [{ name: 'staging-db', scope: 'global' }, { name: 'testing-account', scope: 'session' }],
      });
      await expect(registry.invoke('runpane:locks:list', [{ sessionId: orchestrationSession.name }])).resolves.toEqual({
        ok: true,
        locks: [expect.objectContaining({ name: 'testing-account', sessionId: orchestrationSession.id })],
      });
      await expect(registry.invoke('runpane:sessions:overview', [{ sessionId: orchestrationSession.id }])).resolves.toMatchObject({
        ok: true,
        locks: [{ name: 'testing-account', owner: { paneId: session.id } }],
      });
      await expect(registry.invoke('runpane:locks:list', [{ sessionId: 'nope' }])).rejects.toThrow(/not found/);
    });

    it('shows a member\'s worker report and the Session\'s locks together in the overview, and drops the lock when its panel exits', async () => {
      const report = { state: 'ready', pr: 747, head: 'fc5dce9', summary: 'Tests pass.', reportedAt: '2026-09-27T18:00:00.000Z', panelId: terminalPanel.id };
      const base = createLockServices();
      const namedLockService = base.namedLockService;
      if (!namedLockService) throw new Error('lock service fixture is missing');
      const services = createLockServices({
        namedLockService,
        // SAFETY: The stub implements the manager methods the lock and overview handlers call.
        orchestrationSessionManager: {
          ...base.orchestrationSessionManager,
          overview: vi.fn(async () => ({
            session: orchestrationSession,
            status: 'idle',
            panes: [{ paneId: session.id, name: session.name, archived: false, missing: false, panels: [], report }],
            activity: [],
            refreshedAt: '2026-01-01T00:00:00.000Z',
          })),
        } as never,
      });
      const registry = createRegistry(services);
      await registry.invoke('runpane:locks:acquire', [{
        name: 'testing-account',
        ttlMs: 60_000,
        owner: { paneId: session.id, panelId: terminalPanel.id },
      }]);

      await expect(registry.invoke('runpane:sessions:overview', [{ sessionId: orchestrationSession.id }])).resolves.toMatchObject({
        ok: true,
        panes: [{ paneId: session.id, report }],
        locks: [{ name: 'testing-account', owner: { paneId: session.id, panelId: terminalPanel.id } }],
      });

      namedLockService.send('panel:event', {
        type: 'terminal:exit',
        source: { panelId: terminalPanel.id, sessionId: session.id, panelType: 'terminal' },
        data: { exitCode: 0 },
      });

      await expect(registry.invoke('runpane:sessions:overview', [{ sessionId: orchestrationSession.id }])).resolves.toMatchObject({
        panes: [{ paneId: session.id, report }],
        locks: [],
      });
    });

    it('exposes the lock channels to runpane doctor', async () => {
      const registry = createRegistry(createLockServices());
      const result = await withInstalledPane(() => registry.invoke('runpane:doctor'));
      // SAFETY: The doctor result carries a daemon.channels string array.
      const daemon = (result as { daemon: { channels: string[] } }).daemon;
      expect(daemon.channels).toEqual(expect.arrayContaining(['runpane:locks:acquire', 'runpane:locks:release', 'runpane:locks:list']));
    });
  });

  describe('runpane:panels:close', () => {
    const rule = '─'.repeat(40);
    const agentOpened = { source: 'agent' as const, panelId: 'orchestrator-panel' };

    function panelWith(overrides: Partial<ToolPanel> & { openedBy?: ToolPanel['metadata']['openedBy'] }): ToolPanel {
      const { openedBy, ...rest } = overrides;
      const metadata = { ...terminalPanel.metadata, ...rest.metadata };
      if (openedBy) metadata.openedBy = openedBy;
      return { ...terminalPanel, id: 'closing-panel', ...rest, metadata };
    }

    function closeRegistry(panel: ToolPanel | undefined) {
      vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) => (panel && panelId === panel.id ? panel : undefined));
      const registry = createRegistry();
      const deletePanel = vi.fn(async () => ({ success: true }));
      registry.register('panels:delete', deletePanel);
      return { registry, deletePanel };
    }

    it('closes a tab an agent opened through the same path as the UI, leaving the Pane alone', async () => {
      const panel = panelWith({ type: 'browser', title: 'Plan', state: { isActive: false, customState: { currentUrl: 'file:///plan.html' } }, openedBy: agentOpened });
      const { registry, deletePanel } = closeRegistry(panel);

      const result = await registry.invoke('runpane:panels:close', [{ panelId: panel.id }]);

      expect(deletePanel).toHaveBeenCalledWith(panel.id);
      expect(result).toEqual({ ok: true, paneId: session.id, panelId: panel.id, type: 'browser', title: 'Plan', closed: true, generation: expect.any(Number) });
    });

    it('with force, closes a stuck agent mid-turn but still keeps a permanent tab (D-209)', async () => {
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('working');
      const busy = panelWith({ state: { isActive: false, customState: { agentType: 'codex', isCliPanel: true } }, openedBy: agentOpened });
      const first = closeRegistry(busy);
      expect(await first.registry.invoke('runpane:panels:close', [{ panelId: busy.id }]))
        .toMatchObject({ ok: false, refused: { code: 'agent-busy', next: expect.stringContaining('--force') } });
      expect(await first.registry.invoke('runpane:panels:close', [{ panelId: busy.id, force: true, dryRun: true }]))
        .toMatchObject({ ok: true, dryRun: true, wouldClose: true, closed: false });
      expect(first.deletePanel).not.toHaveBeenCalled();
      expect(await first.registry.invoke('runpane:panels:close', [{ panelId: busy.id, force: true }]))
        .toMatchObject({ ok: true, closed: true, forced: true });
      expect(first.deletePanel).toHaveBeenCalledWith(busy.id);

      const permanent = panelWith({ metadata: { ...terminalPanel.metadata, permanent: true }, openedBy: agentOpened });
      const second = closeRegistry(permanent);
      expect(await second.registry.invoke('runpane:panels:close', [{ panelId: permanent.id, force: true }]))
        .toMatchObject({ ok: false, closed: false, refused: { code: 'permanent' } });
      expect(second.deletePanel).not.toHaveBeenCalled();
    });

    it('closes an idle worker tab an agent started, even one the person just looked at', async () => {
      const panel = panelWith({ state: { isActive: true, customState: { agentType: 'codex', isCliPanel: true } }, openedBy: agentOpened });
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('› Ask Codex to do anything', 'idle'));
      const { registry, deletePanel } = closeRegistry(panel);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: panel.id }])).toMatchObject({ ok: true, closed: true });
      expect(deletePanel).toHaveBeenCalledWith(panel.id);
    });

    it('reports a tab that is already gone as already closed', async () => {
      const { registry, deletePanel } = closeRegistry(undefined);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: 'gone-panel' }]))
        .toEqual({ ok: true, panelId: 'gone-panel', closed: false, alreadyClosed: true, generation: expect.any(Number) });
      expect(deletePanel).not.toHaveBeenCalled();
    });

    it.each([
      ['a tab with no opener (opened before this change, or from the UI)', panelWith({ type: 'browser', state: { isActive: false } }), 'opened-by-user'],
      ['a tab the person opened through runpane', panelWith({ type: 'browser', state: { isActive: false }, openedBy: { source: 'user' } }), 'opened-by-user'],
      ['a permanent tab', panelWith({ type: 'diff', state: { isActive: false }, metadata: { ...terminalPanel.metadata, permanent: true }, openedBy: agentOpened }), 'permanent'],
      // Not "opened-by-user", whose next step suggests --force, which a permanent tab refuses too.
      ['a permanent tab the person has (the Diff tab)', panelWith({ type: 'diff', state: { isActive: false }, metadata: { ...terminalPanel.metadata, permanent: true } }), 'permanent'],
      ['an editor with unsaved edits', panelWith({ type: 'editor', state: { isActive: false, customState: { filePath: 'plan.md', isDirty: true } }, openedBy: agentOpened }), 'unsent-input'],
    ])('refuses %s without closing it', async (_label, panel, code) => {
      const { registry, deletePanel } = closeRegistry(panel);

      const result = await registry.invoke('runpane:panels:close', [{ panelId: panel.id }]);

      expect(result).toMatchObject({ ok: false, paneId: session.id, panelId: panel.id, closed: false, refused: { code } });
      expect(result).toHaveProperty('refused.message', expect.any(String));
      expect(result).toHaveProperty('refused.next', expect.any(String));
      expect(deletePanel).not.toHaveBeenCalled();
    });

    it.each(['working', 'blocked'] as const)('refuses an agent that is mid-turn (%s)', async (state) => {
      const panel = panelWith({ openedBy: agentOpened });
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue(state);
      const { registry, deletePanel } = closeRegistry(panel);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: panel.id }]))
        .toMatchObject({ ok: false, closed: false, refused: { code: 'agent-busy' } });
      expect(deletePanel).not.toHaveBeenCalled();
    });

    it.each([
      ['codex', '› my unsent draft'],
      ['claude', `${rule}\n❯ half a thought\n${rule}`],
    ] as const)('refuses a %s tab with text typed but not sent', async (agentType, screen) => {
      const panel = panelWith({ state: { isActive: false, customState: { agentType, isCliPanel: true } }, openedBy: agentOpened });
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot(screen, 'idle', agentType));
      const { registry, deletePanel } = closeRegistry(panel);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: panel.id }]))
        .toMatchObject({ ok: false, closed: false, refused: { code: 'unsent-input' } });
      expect(deletePanel).not.toHaveBeenCalled();
    });

    it('reports unsent text before a busy state, since the text is what a close would lose', async () => {
      const panel = panelWith({ state: { isActive: false, customState: { agentType: 'codex', isCliPanel: true } }, openedBy: agentOpened });
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('› my unsent draft', 'active'));
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue('working');
      const { registry } = closeRegistry(panel);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: panel.id }]))
        .toMatchObject({ ok: false, refused: { code: 'unsent-input' } });
    });

    it('refuses a running terminal whose input Pane cannot read', async () => {
      const panel = panelWith({ state: { isActive: false, customState: { agentType: 'cursor', isCliPanel: true } }, openedBy: agentOpened });
      vi.mocked(terminalPanelManager.getTerminalSnapshot).mockReturnValue(terminalSnapshot('cursor agent ready', 'idle', 'cursor'));
      const { registry, deletePanel } = closeRegistry(panel);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: panel.id }]))
        .toMatchObject({ ok: false, closed: false, refused: { code: 'input-unknown' } });
      expect(deletePanel).not.toHaveBeenCalled();
    });

    it('refuses a live chat tab, whose draft Pane cannot see', async () => {
      const panel = panelWith({ type: 'chat', state: { isActive: false }, openedBy: agentOpened });
      const running = vi.spyOn(getChatTabManager(), 'isRunning').mockReturnValue(true);
      const state = vi.spyOn(getChatTabManager(), 'agentState').mockReturnValue('idle');
      const { registry, deletePanel } = closeRegistry(panel);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: panel.id }]))
        .toMatchObject({ ok: false, closed: false, refused: { code: 'input-unknown' } });
      expect(deletePanel).not.toHaveBeenCalled();
      running.mockRestore();
      state.mockRestore();
    });

    it('refuses a chat tab whose agent is mid-turn', async () => {
      const panel = panelWith({ type: 'chat', state: { isActive: false }, openedBy: agentOpened });
      const running = vi.spyOn(getChatTabManager(), 'isRunning').mockReturnValue(true);
      const state = vi.spyOn(getChatTabManager(), 'agentState').mockReturnValue('working');
      const { registry, deletePanel } = closeRegistry(panel);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: panel.id }]))
        .toMatchObject({ ok: false, closed: false, refused: { code: 'agent-busy' } });
      expect(deletePanel).not.toHaveBeenCalled();
      running.mockRestore();
      state.mockRestore();
    });

    it('closes a chat tab whose agent exited, though it reads as blocked until restarted', async () => {
      const panel = panelWith({ type: 'chat', state: { isActive: false }, openedBy: agentOpened });
      const running = vi.spyOn(getChatTabManager(), 'isRunning').mockReturnValue(false);
      // ChatTabManager maps a stopped tab with a problem ("the agent exited") to blocked.
      const state = vi.spyOn(getChatTabManager(), 'agentState').mockReturnValue('blocked');
      const { registry, deletePanel } = closeRegistry(panel);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: panel.id }])).toMatchObject({ ok: true, closed: true });
      expect(deletePanel).toHaveBeenCalledWith(panel.id);
      running.mockRestore();
      state.mockRestore();
    });

    it('closes a stopped terminal: nothing typed into it survives', async () => {
      const panel = panelWith({ state: { isActive: false, customState: { agentType: 'cursor', isCliPanel: true } }, openedBy: agentOpened });
      vi.mocked(terminalPanelManager.isTerminalInitialized).mockReturnValue(false);
      vi.mocked(terminalPanelManager.getAgentStatus).mockReturnValue(undefined);
      const { registry, deletePanel } = closeRegistry(panel);

      expect(await registry.invoke('runpane:panels:close', [{ panelId: panel.id }])).toMatchObject({ ok: true, closed: true });
      expect(deletePanel).toHaveBeenCalledWith(panel.id);
    });

    it('reports what it would do on a dry run without closing anything', async () => {
      const closable = panelWith({ type: 'browser', state: { isActive: false }, openedBy: agentOpened });
      const first = closeRegistry(closable);
      expect(await first.registry.invoke('runpane:panels:close', [{ panelId: closable.id, dryRun: true }]))
        .toEqual({ ok: true, paneId: session.id, panelId: closable.id, type: 'browser', title: closable.title, closed: false, dryRun: true, wouldClose: true });
      expect(first.deletePanel).not.toHaveBeenCalled();

      const refused = panelWith({ type: 'browser', state: { isActive: false } });
      const second = closeRegistry(refused);
      expect(await second.registry.invoke('runpane:panels:close', [{ panelId: refused.id, dryRun: true }]))
        .toMatchObject({ ok: false, dryRun: true, wouldClose: false, closed: false, refused: { code: 'opened-by-user' } });
      expect(second.deletePanel).not.toHaveBeenCalled();
    });

    it('reports a close the UI path declined as not closed', async () => {
      const panel = panelWith({ type: 'browser', state: { isActive: false }, openedBy: agentOpened });
      const { registry, deletePanel } = closeRegistry(panel);
      deletePanel.mockResolvedValue({ success: false, error: 'This panel cannot be closed.' });

      await expect(registry.invoke('runpane:panels:close', [{ panelId: panel.id }])).rejects.toThrow('This panel cannot be closed.');
    });

    it('lists who opened each tab', async () => {
      const opened = panelWith({ type: 'browser', state: { isActive: false }, openedBy: agentOpened });
      vi.mocked(panelManager.getPanelsForSession).mockReturnValue([terminalPanel, opened]);

      // SAFETY: runpane:panels:list resolves to a RunpanePanelListResult.
      const result = await createRegistry().invoke('runpane:panels:list', [{ paneId: session.id }]) as RunpanePanelListResult;

      expect(result.panels.find(panel => panel.id === opened.id)?.openedBy).toEqual(agentOpened);
      expect(result.panels.find(panel => panel.id === terminalPanel.id)?.openedBy).toBeUndefined();
    });
  });

  describe('runpane:panels:open', () => {
    let worktree: string;

    beforeEach(() => {
      worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'runpane-open-'));
      fs.writeFileSync(path.join(worktree, 'plan.html'), '<h1>Plan</h1>');
      fs.mkdirSync(path.join(worktree, 'src'));
      fs.writeFileSync(path.join(worktree, 'src', 'app.ts'), 'export {};');
      vi.mocked(panelManager.getPanelsForSession).mockReturnValue([]);
      vi.mocked(panelManager.createPanel).mockImplementation(async (request: CreatePanelRequest) => ({
        id: 'opened-panel',
        sessionId: request.sessionId,
        type: request.type,
        title: request.title ?? 'Panel',
        // SAFETY: The handler passes { customState } for browser and editor panels.
        state: { isActive: request.activate !== false, customState: (request.initialState as { customState?: object } | undefined)?.customState },
        metadata: { createdAt: '', lastActiveAt: '', position: 0, ...request.metadata },
      }));
    });

    afterEach(() => {
      fs.rmSync(worktree, { recursive: true, force: true });
    });

    function openServices(pane: Session, withProject = true): AppServices {
      const base = createServices();
      return createServices({
        // SAFETY: panels:open only reads getSession and getProjectContext from this fixture.
        sessionManager: {
          ...base.sessionManager,
          getSession: vi.fn(() => pane),
          getProjectContext: vi.fn(() => (withProject ? { pathResolver: new PathResolver({ path: worktree }) } : undefined)),
        } as never,
      });
    }

    it('brings a tab forward from its pane:// link, and refuses a link that names no tab (#1975)', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));
      const signIn: ToolPanel = { ...terminalPanel, id: 'signin-tab', type: 'browser', title: 'Stripe sign-in', state: { isActive: false, customState: { currentUrl: 'https://dashboard.stripe.com/login' } } };
      vi.mocked(panelManager.getPanel).mockImplementation((panelId: string) => (panelId === signIn.id ? signIn : undefined));

      const result = await registry.invoke('runpane:panels:open', [{ url: `pane://open?pane=${session.id}&panel=signin-tab`, source: 'agent' }]);

      expect(result).toMatchObject({ ok: true, paneId: session.id, panelId: 'signin-tab', type: 'browser', title: 'Stripe sign-in', url: 'https://dashboard.stripe.com/login', reused: true });
      expect(panelManager.setActivePanel).toHaveBeenCalledWith(session.id, 'signin-tab', 'split');
      expect(panelManager.createPanel).not.toHaveBeenCalled();

      await expect(registry.invoke('runpane:panels:open', [{ url: `pane://open?pane=${session.id}&panel=closed-tab`, source: 'agent' }])).rejects.toMatchObject({ code: 'ERR_PANEL_OPEN_LINK', message: expect.stringContaining('has no tab closed-tab') });
      await expect(registry.invoke('runpane:panels:open', [{ url: `pane://open?pane=${session.id}`, source: 'agent' }])).rejects.toMatchObject({ code: 'ERR_PANEL_OPEN_LINK', next: expect.stringContaining('runpane links open') });
      await expect(registry.invoke('runpane:panels:open', [{ paneId: 'other-pane', url: `pane://open?pane=${session.id}&panel=signin-tab`, source: 'agent' }])).rejects.toMatchObject({ code: 'ERR_PANEL_OPEN_LINK', next: expect.stringContaining('Leave --pane out') });
    });

    it('opens an HTML file in the editor preview in split view by default', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));

      const result = await registry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: 'plan.html', source: 'agent' }]);

      const request = vi.mocked(panelManager.createPanel).mock.calls[0][0];
      expect(request).toMatchObject({
        sessionId: session.id,
        type: 'editor',
        title: 'plan.html',
        metadata: { openPlacement: 'split' },
        activate: true,
      });
      expect(request.initialState).toEqual({ customState: { filePath: 'plan.html', isPreview: false, isDirty: false } });
      expect(result).toMatchObject({ ok: true, type: 'editor', filePath: 'plan.html', placement: 'split', reused: false, active: true });
    });

    it('opens a page that names files outside its folder, with an OUTSIDE_PAGE_FOLDER warning (#1894)', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));
      fs.mkdirSync(path.join(worktree, 'report'));
      fs.writeFileSync(path.join(worktree, 'report', 'index.html'), '<img src="../src/chart.png"><img src="ok.png"><a href="#top">top</a><script src="https://cdn.example.com/x.js"></script>');

      const byUrl = await registry.invoke('runpane:panels:open', [{ paneId: session.id, url: pathToFileURL(path.join(worktree, 'report', 'index.html')).href, source: 'agent' }]);
      const outside = { code: 'OUTSIDE_PAGE_FOLDER', files: [path.join(worktree, 'src', 'chart.png')], fix: "copy them into the page's folder or inline them" };
      expect(byUrl).toMatchObject({ ok: true, type: 'browser', warnings: [outside] });

      const byFile = await registry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: 'report/index.html', source: 'agent' }]);
      expect(byFile).toMatchObject({ ok: true, type: 'editor', warnings: [outside] });

      const clean = await registry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: 'plan.html', source: 'agent' }]);
      expect(clean).not.toHaveProperty('warnings');
    });

    it('records an agent as the opener, and keeps the first opener when a tab is reopened', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));

      await registry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: 'plan.html', source: 'agent', callerPanelId: 'orchestrator-panel' }]);
      expect(vi.mocked(panelManager.createPanel).mock.calls[0][0].metadata).toEqual({ openPlacement: 'split', openedBy: { source: 'agent', panelId: 'orchestrator-panel' } });

      const mine: ToolPanel = {
        id: 'mine', sessionId: session.id, type: 'editor', title: 'plan.html',
        state: { isActive: false, customState: { filePath: 'plan.html' } },
        metadata: { createdAt: '', lastActiveAt: '', position: 1 },
      };
      vi.mocked(panelManager.getPanelsForSession).mockReturnValue([mine]);
      vi.mocked(panelManager.getPanel).mockReturnValue(mine);
      // SAFETY: panels:open ignores updatePanel's resolved value.
      vi.mocked(panelManager.updatePanel).mockResolvedValue(undefined as never);
      await registry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: 'plan.html', source: 'agent', callerPanelId: 'orchestrator-panel' }]);
      expect(vi.mocked(panelManager.updatePanel).mock.calls[0][1]).not.toHaveProperty('metadata');
    });

    it('opens other files as editor tabs and honors --tab and --no-focus', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));

      const result = await registry.invoke('runpane:panels:open', [{
        paneId: session.id, filePath: path.join(worktree, 'src', 'app.ts'), placement: 'tab', noFocus: true,
      }]);

      expect(panelManager.createPanel).toHaveBeenCalledWith(expect.objectContaining({
        type: 'editor',
        initialState: { customState: { filePath: 'src/app.ts', isPreview: false, isDirty: false } },
        metadata: { openPlacement: 'tab' },
        activate: false,
      }));
      expect(result).toMatchObject({ type: 'editor', filePath: 'src/app.ts', placement: 'tab', active: false });
    });

    it('opens a file given by its real path when the Pane knows its worktree through a symlink', async () => {
      // macOS: /tmp is a symlink to /private/tmp, and an agent's cwd is the real path.
      const linked = `${worktree}-link`;
      fs.symlinkSync(worktree, linked, 'dir');
      try {
        const registry = createRegistry(openServices({ ...session, worktreePath: linked }));

        const result = await registry.invoke('runpane:panels:open', [{
          paneId: session.id, filePath: path.join(fs.realpathSync(worktree), 'src', 'app.ts'), placement: 'tab',
        }]);

        expect(result).toMatchObject({ type: 'editor', filePath: 'src/app.ts' });
      } finally {
        fs.rmSync(linked, { force: true });
      }
    });

    it('opens URLs and reuses a tab already showing the same URL', async () => {
      const existing: ToolPanel = {
        id: 'existing-browser',
        sessionId: session.id,
        type: 'browser',
        title: 'localhost:3000',
        state: { isActive: false, customState: { currentUrl: 'http://localhost:3000/' } },
        metadata: { createdAt: '', lastActiveAt: '', position: 1 },
      };
      vi.mocked(panelManager.getPanelsForSession).mockReturnValue([existing]);
      vi.mocked(panelManager.getPanel).mockReturnValue(existing);
      vi.mocked(panelManager.setActivePanel).mockImplementation(async () => { existing.state.isActive = true; });
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));

      const result = await registry.invoke('runpane:panels:open', [{ paneId: session.id, url: 'http://localhost:3000' }]);

      expect(panelManager.createPanel).not.toHaveBeenCalled();
      expect(panelManager.setActivePanel).toHaveBeenCalledWith(session.id, 'existing-browser', 'split');
      // Reopening stamps the tab so an open page reloads with the latest content.
      expect(panelManager.updatePanel).toHaveBeenCalledWith('existing-browser', expect.objectContaining({
        state: expect.objectContaining({ isActive: true, customState: expect.objectContaining({ currentUrl: 'http://localhost:3000/', reopenedAt: expect.any(String) }) }),
      }));
      expect(result).toMatchObject({ panelId: 'existing-browser', type: 'browser', reused: true });
    });

    it('resolves files in a hidden Session orchestrator workspace', async () => {
      const orchestrator: Session = { ...session, id: '__orchestration_session_abc', isHidden: true, worktreePath: worktree };
      const registry = createRegistry(openServices(orchestrator, false));

      const result = await registry.invoke('runpane:panels:open', [{ paneId: orchestrator.id, filePath: 'plan.html' }]);

      expect(result).toMatchObject({ paneId: orchestrator.id, type: 'editor', filePath: 'plan.html' });
    });

    it.skipIf(process.platform !== 'win32')('opens a WSL Session file using its Linux mount path', async () => {
      const orchestrator: Session = { ...session, id: '__orchestration_session_wsl', isHidden: true, worktreePath: worktree };
      const services = openServices(orchestrator, false);
      // SAFETY: File resolution only reads the owning Session's runtime metadata.
      services.orchestrationSessionManager = {
        sessionIdForPane: async () => 'wsl-session',
        get: async () => ({ runtime: 'wsl', wslDistribution: 'Ubuntu-24.04' }),
      } as never;
      const registry = createRegistry(services);
      const linuxPath = `/mnt/${worktree[0].toLowerCase()}${worktree.slice(2).replaceAll('\\', '/')}/plan.html`;
      const result = await registry.invoke('runpane:panels:open', [{ paneId: orchestrator.id, filePath: linuxPath }]);
      expect(result).toMatchObject({ type: 'editor', filePath: 'plan.html' });
    });

    it.skipIf(process.platform !== 'win32')('normalizes a WSL Session file URL to the same target as --file', async () => {
      const orchestrator: Session = { ...session, id: '__orchestration_session_wsl', isHidden: true, worktreePath: worktree };
      const services = openServices(orchestrator, false);
      // SAFETY: File resolution only reads the owning Session's runtime metadata.
      services.orchestrationSessionManager = {
        sessionIdForPane: async () => 'wsl-session',
        get: async () => ({ runtime: 'wsl', wslDistribution: 'Ubuntu-24.04' }),
      } as never;
      const registry = createRegistry(services);
      const linuxPath = `/mnt/${worktree[0].toLowerCase()}${worktree.slice(2).replaceAll('\\', '/')}/plan.html`;
      const result = await registry.invoke('runpane:panels:open', [{ paneId: orchestrator.id, url: `file://${linuxPath}?mode=preview#heading` }]);
      expect(result).toMatchObject({ url: `${pathToFileURL(path.join(worktree, 'plan.html')).href}?mode=preview#heading` });
    });

    it.skipIf(process.platform !== 'win32').each([
      ['file:///home/me/Preview%20%23%25.html?view=1#section', 'file://wsl.localhost/Ubuntu/home/me/Preview%20%23%25.html?view=1#section'],
      ['file://wsl$/Ubuntu/home/me/index.html', 'file://wsl.localhost/Ubuntu/home/me/index.html'],
      ['file:///C:/repo/index.html', 'file:///C:/repo/index.html'],
      ['file://wsl.localhost/Other/home/me/index.html', 'file://wsl.localhost/Other/home/me/index.html'],
    ])('opens WSL project URL %s', async (url, expected) => {
      // This machine has no such distro: only the address is under test.
      // SAFETY: The file check reads only the type and size, and closes what it opens.
      vi.spyOn(fs.promises, 'stat').mockResolvedValue({ isFile: () => true, size: 1 } as never);
      // SAFETY: As above.
      vi.spyOn(fs.promises, 'open').mockResolvedValue({ close: async () => undefined } as never);
      onTestFinished(() => { vi.mocked(fs.promises.stat).mockRestore(); vi.mocked(fs.promises.open).mockRestore(); });
      const services = openServices({ ...session, worktreePath: '/home/me' });
      // SAFETY: Browser resolution reads only pathResolver.
      vi.mocked(services.sessionManager.getProjectContext).mockReturnValue({
        pathResolver: new PathResolver({ path: '/home/me', wsl_enabled: true, wsl_distribution: 'Ubuntu' }),
      } as never);
      const registry = createRegistry(services);
      expect(await registry.invoke('runpane:panels:open', [{ paneId: session.id, url }])).toMatchObject({ url: expected });
    });

    it('refuses a file address no tab could load, says why, and opens nothing', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));
      const address = (name: string) => pathToFileURL(path.join(worktree, name)).href;
      for (const [url, code] of [
        [address('missing.html'), 'ERR_BROWSER_FILE_MISSING'],
        ['file:///%2Fpage.html', 'ERR_BROWSER_FILE_ADDRESS'],
      ]) {
        await expect(registry.invoke('runpane:panels:open', [{ paneId: session.id, url }])).rejects.toMatchObject({ code, message: expect.stringContaining('Nothing was opened.'), next: expect.any(String) });
      }
      expect(panelManager.createPanel).not.toHaveBeenCalled();
    });

    it('opens a folder, and a file larger than a connected computer loads', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));
      fs.writeFileSync(path.join(worktree, 'recording.mp4'), '');
      fs.truncateSync(path.join(worktree, 'recording.mp4'), 16 * 1024 * 1024 + 1);
      for (const name of ['src', 'recording.mp4']) {
        const url = pathToFileURL(path.join(worktree, name)).href;
        expect(await registry.invoke('runpane:panels:open', [{ paneId: session.id, url }])).toMatchObject({ url });
      }
    });

    it.skipIf(process.platform !== 'win32')('corrects a Git Bash address when that file exists, and names the address to use when it does not', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));
      const real = pathToFileURL(path.join(worktree, 'plan.html')).href;
      const gitBash = real.replace(/^file:\/\/\/([A-Za-z]):/, (_match, drive: string) => `file:///${drive.toLowerCase()}`);
      expect(await registry.invoke('runpane:panels:open', [{ paneId: session.id, url: gitBash }])).toMatchObject({ url: real, title: 'plan.html' });
      await expect(registry.invoke('runpane:panels:open', [{ paneId: session.id, url: gitBash.replace('plan', 'missing') }]))
        .rejects.toMatchObject({ code: 'ERR_BROWSER_FILE_MISSING', next: expect.stringContaining(real.replace('plan', 'missing')) });
      expect(panelManager.createPanel).toHaveBeenCalledTimes(1);
    });

    it.skipIf(process.platform === 'win32')('keeps a folder with a one-letter name as it is on Mac and Linux', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));
      const stat = vi.spyOn(fs.promises, 'stat').mockRejectedValue(Object.assign(new Error('gone'), { code: 'ENOENT' }));
      onTestFinished(() => stat.mockRestore());
      await expect(registry.invoke('runpane:panels:open', [{ paneId: session.id, url: 'file:///c/page.html' }])).rejects.toMatchObject({ code: 'ERR_BROWSER_FILE_MISSING' });
      expect(stat).toHaveBeenCalledWith('/c/page.html');
    });

    it('preserves native file URLs without project context', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }, false));
      const url = pathToFileURL(path.join(worktree, 'plan.html')).href;
      expect(await registry.invoke('runpane:panels:open', [{ paneId: session.id, url }])).toMatchObject({ url });
    });

    it.skipIf(process.platform !== 'win32' || !process.env.PANE_TEST_WSL_DISTRO)('opens real WSL files and preserves containment', async () => {
      const distro = process.env.PANE_TEST_WSL_DISTRO!;
      const linuxRoot = `/tmp/pane-browser-${Date.now()}`;
      const resolver = new PathResolver({ path: linuxRoot, wsl_enabled: true, wsl_distribution: distro });
      const hostRoot = resolver.toFileSystem(linuxRoot);
      fs.mkdirSync(hostRoot);
      try {
        fs.writeFileSync(path.join(hostRoot, 'plan #%.html'), '<h1>WSL plan</h1>');
        const services = openServices({ ...session, worktreePath: linuxRoot });
        // SAFETY: Browser resolution reads only pathResolver.
        vi.mocked(services.sessionManager.getProjectContext).mockReturnValue({ pathResolver: resolver } as never);
        const registry = createRegistry(services);
        for (const filePath of ['plan #%.html', `${linuxRoot}/plan #%.html`, path.join(hostRoot, 'plan #%.html'), path.join(hostRoot, 'plan #%.html').replace('wsl.localhost', 'wsl$')]) {
          expect(await registry.invoke('runpane:panels:open', [{ paneId: session.id, filePath }])).toMatchObject({ type: 'editor', filePath: 'plan #%.html' });
        }
        await expect(registry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: '/etc/passwd' }])).rejects.toThrow('inside the Pane worktree');
        const mounted = `/mnt/${worktree[0].toLowerCase()}${worktree.slice(2).replaceAll('\\', '/')}`;
        const mountedServices = openServices({ ...session, worktreePath: mounted });
        // SAFETY: Browser resolution reads only pathResolver.
        vi.mocked(mountedServices.sessionManager.getProjectContext).mockReturnValue({ pathResolver: resolver } as never);
        const mountedRegistry = createRegistry(mountedServices);
        const fromWindows = await mountedRegistry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: path.join(worktree, 'plan.html') }]);
        const fromLinux = await mountedRegistry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: `${mounted}/plan.html` }]);
        expect(fromWindows).toEqual(fromLinux);
      } finally {
        fs.rmSync(hostRoot, { recursive: true, force: true });
      }
    });

    it('rejects paths outside the worktree, missing files, and unsupported URL schemes', async () => {
      const registry = createRegistry(openServices({ ...session, worktreePath: worktree }));

      await expect(registry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: '../escape.html' }]))
        .rejects.toThrow('inside the Pane worktree');
      await expect(registry.invoke('runpane:panels:open', [{ paneId: session.id, filePath: 'missing.html' }]))
        .rejects.toThrow('File not found');
      await expect(registry.invoke('runpane:panels:open', [{ paneId: session.id, url: 'javascript:alert(1)' }]))
        .rejects.toThrow('Unsupported URL scheme');
      await expect(registry.invoke('runpane:panels:open', [{ paneId: session.id, url: 'https://a.test', filePath: 'plan.html' }]))
        .rejects.toThrow('exactly one of url or filePath');
      expect(panelManager.createPanel).not.toHaveBeenCalled();
    });
  });
});

describe('runpane loops', () => {
  it('says where loops went: every loop command refuses with the Session trigger to add instead', async () => {
    const registry = createRegistry();
    for (const channel of ['list', 'save', 'delete', 'set-enabled', 'run-now', 'preview']) {
      await expect(registry.invoke(`runpane:loops:${channel}`, [{}])).rejects.toMatchObject({ code: 'ERR_LOOPS_REMOVED', next: expect.stringContaining('runpane sessions add-trigger') });
    }
  });
});

describe('runpane sessions add-trigger and stop-trigger', () => {
  it('passes the limit on, and stops by name as the agent whose tab it runs in, or as a person', async () => {
    const trigger = { id: 't1', name: 'Supplier file', limit: 4, until: 'the file is here' };
    const record = { id: 's1', name: 'Docs', agent: 'claude', triggers: [trigger] };
    const saveTrigger = vi.fn(async () => ({ session: record, trigger }));
    const stopTrigger = vi.fn(async () => record);
    // SAFETY: These commands call only the manager methods supplied here.
    const manager = { get: vi.fn(async () => record), todoSessionOfPanel: () => ({ sessionId: 's1' }), saveTrigger, stopTrigger } as never;
    const registry = createRegistry(createServices({ orchestrationSessionManager: manager }));

    await expect(registry.invoke('runpane:sessions:add-trigger', [{ callerPanelId: 'p1', name: 'Supplier file', cron: '0 9 * * *', message: 'Look.', limit: 4, until: 'the file is here' }]))
      .resolves.toMatchObject({ message: expect.stringContaining('Stops when Claude says “the file is here”, or after 4 runs.') });
    expect(saveTrigger).toHaveBeenCalledWith({ sessionId: 's1' }, expect.objectContaining({ limit: 4, until: 'the file is here' }), 'agent');

    await registry.invoke('runpane:sessions:stop-trigger', [{ callerPanelId: 'p1', trigger: 'supplier FILE', why: 'It is here' }]);
    expect(stopTrigger).toHaveBeenLastCalledWith({ sessionId: 's1' }, 't1', 'agent', 'It is here');
    await registry.invoke('runpane:sessions:stop-trigger', [{ sessionId: 's1', trigger: 't1' }]);
    expect(stopTrigger).toHaveBeenLastCalledWith({ sessionId: 's1' }, 't1', 'user', undefined);
  });
});
