import { describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { PaneCommandRegistry } from '../daemon/commandRegistry';
import { remotePaneClientController } from '../daemon/client/remotePaneClient';
import { registerFileHandlers } from './file';
import { registerConfigHandlers } from './config';
import { registerGitHandlers } from './git';
import { registerPanelHandlers } from './panels';
import { panelManager } from '../services/panelManager';
import { registerPaneChatHandlers } from './paneChat';
import { registerSshHostHandlers } from './sshHosts';
import { registerOrchestrationSessionHandlers } from './orchestrationSessions';
import { registerPermissionHandlers } from './permissions';
import { registerProjectHandlers } from './project';
import { registerPromptHandlers } from './prompt';
import { registerScriptHandlers } from './script';
import { registerSessionHandlers } from './session';
import { registerVoiceHandlers } from './voice';
import { registerLoopHandlers } from './loops';
import type { LoopManager } from '../services/loops/loopManager';
import { registerUsageHandlers } from './usage';
import { registerMissionControlHandlers } from './missionControl';
import type { AppServices } from './types';
import { isDaemonOwnedChannel } from '../../../shared/types/daemon';
import { PaneError, paneErrorText, toPaneDaemonError } from '../../../shared/paneError';

const USAGE_CHANNELS = [
  'usage:get-report',
  'usage:get-leaderboard-snapshot',
  'usage:get-status',
  'usage:rescan',
] as const;
const LOOP_CHANNELS = [
  'loops:list',
  'loops:save',
  'loops:delete',
  'loops:set-enabled',
  'loops:run-now',
  'loops:preview',
] as const;
const MISSION_CONTROL_CHANNELS = [
  'mission-control:list-agents',
  'mission-control:snapshots',
] as const;

const PROJECT_CHANNELS = [
  'projects:get-all',
  'projects:get-active',
  'projects:create',
  'projects:activate',
  'projects:update',
  'projects:delete',
  'projects:reorder',
  'projects:detect-branch',
  'projects:list-branches',
  'projects:refresh-git-status',
  'projects:get-running-script',
  'projects:stop-script',
  'projects:detect-config',
  'projects:resolve-run-script',
  'projects:run-script',
  'projects:get-env-vars',
  'projects:set-env-vars',
] as const;

const CONFIG_CHANNELS = [
  'remote:pwa-affordances',
  'remote:settings:update',
  'terminal:get-shell-settings',
  'terminal:set-preferred-shell',
] as const;

const VOICE_CHANNELS = [
  'voice:transcribe',
  'voice:deepgram-token',
  'voice:finalize-streaming',
] as const;

const PROMPT_CHANNELS = [
  'sessions:get-prompts',
  'prompts:get-all',
  'prompts:get-by-id',
] as const;

const PANE_CHAT_CHANNELS = [
  'pane-chat:get-or-create',
  'pane-chat:set-agent',
  'pane-chat:intro-offer',
] as const;
const ORCHESTRATION_SESSION_CHANNELS = [
  'orchestration-sessions:runtimes',
  'orchestration-sessions:promote',
  'orchestration-sessions:list',
  'orchestration-sessions:select',
  'orchestration-sessions:create',
  'orchestration-sessions:get',
  'orchestration-sessions:peek',
  'orchestration-sessions:open',
  'orchestration-sessions:update',
  'orchestration-sessions:snooze',
  'orchestration-sessions:wake',
  'orchestration-sessions:send-later',
  'orchestration-sessions:cancel-later',
  'orchestration-sessions:save-trigger',
  'orchestration-sessions:delete-trigger',
  'orchestration-sessions:run-trigger',
  'orchestration-sessions:archive-preview',
  'orchestration-sessions:archive',
  'orchestration-sessions:reorder',
  'orchestration-sessions:set-agent',
  'orchestration-sessions:switch-profile',
  'orchestration-sessions:reload-profile',
  'orchestration-sessions:associate',
  'orchestration-sessions:detach',
  'orchestration-sessions:activity-list',
  'orchestration-sessions:overview',
  'orchestration-sessions:files',
  'orchestration-sessions:snapshots',
] as const;

const PERMISSION_CHANNELS = [
  'permission:getPending',
  'permission:respond',
] as const;

const FILE_CHANNELS = [
  'file:read',
  'file:read-binary',
  'file:exists',
  'file:write',
  'file:close-kept',
  'file:write-binary',
  'file:getPath',
  'git:commit',
  'git:identity',
  'git:set-identity',
  'git:revert',
  'git:restore',
  'file:readAtRevision',
  'file:list',
  'file:delete',
  'file:rename',
  'file:move',
  'file:copy',
  'file:duplicate',
  'file:search',
  'file:read-project',
  'file:write-project',
  'git:execute-project',
  'file:resolveAbsolutePath',
] as const;

const PANEL_CHANNELS = [
  'panels:read-browser-file',
  'panels:open-html-file',
  'panels:create',
  'panels:delete',
  'panels:update',
  'panels:list',
  'panels:set-active',
  'panels:getActive',
  'panels:initialize',
  'panels:agent-statuses',
  'panels:checkInitialized',
  'panels:emitEvent',
  'panels:resize-terminal',
  'panels:send-terminal-input',
  'panels:shouldAutoCreate',
  'panels:get-layout',
  'panels:set-layout',
  'terminal:input',
  'terminal:reply',
  'terminal:resize',
  'terminal:getState',
  'terminal:saveState',
  'terminal:saveSnapshot',
  'terminal:clearScrollback',
  'terminal:setVisibility',
  'terminal:ack',
  'terminal:resetFlowControl',
  'terminal:getAltScreenState',
  'terminal:getScrollbackClean',
  'terminal:paste-image',
  'terminal:save-scrollback',
  'terminal:paste-file',
  'terminal:upload-start',
  'terminal:upload-chunk',
  'terminal:upload-commit',
  'terminal:upload-cancel',
  'terminal:upload-exists',
] as const;

const SCRIPT_CHANNELS = [
  'sessions:has-run-script',
  'sessions:run-script',
  'sessions:stop-script',
  'sessions:run-terminal-command',
  'sessions:send-terminal-input',
  'sessions:pre-create-terminal',
  'sessions:resize-terminal',
  'logs:runScript',
  'logs:stopScript',
  'logs:isRunning',
] as const;

const SESSION_CHANNELS = [
  'sessions:get-all',
  'sessions:get',
  'sessions:get-all-with-projects',
  'sessions:get-archived-with-projects',
  'sessions:create',
  'sessions:delete',
  'sessions:permanent-delete',
  'sessions:permanent-delete-archived',
  'sessions:input',
  'sessions:get-or-create-main-repo',
  'sessions:continue',
  'sessions:get-output',
  'sessions:get-conversation',
  'sessions:get-conversation-messages',
  'sessions:get-conversation-message-count',
  'sessions:generate-compacted-context',
  'sessions:get-json-messages',
  'sessions:mark-viewed',
  'sessions:stop',
  'sessions:generate-name',
  'sessions:rename',
  'sessions:toggle-favorite',
  'sessions:reorder',
  'sessions:reorder-in-project',
  'sessions:sort-panes',
  'sessions:get-pane-order',
  'sessions:save-images',
  'sessions:save-large-text',
  'sessions:restore',
  'sessions:get-statistics',
  'sessions:get-resumable',
  'sessions:resume-interrupted',
  'sessions:dismiss-interrupted',
  'sessions:get-logs',
  'sessions:clear-logs',
  'archive:get-progress',
  'archive:retry-cleanup',
  'archive:dismiss-completed',
  'panels:get-output',
  'panels:get-conversation-messages',
  'panels:get-json-messages',
  'panels:get-prompts',
  'panels:send-input',
  'panels:continue',
] as const;

const GIT_STATUS_CHANNELS = [
  'sessions:get-executions',
  'sessions:get-execution-diff',
  'sessions:get-git-graph',
  'git:file-status',
  'sessions:git-diff',
  'sessions:get-diff-manifest',
  'sessions:get-file-diff',
  'sessions:check-rebase-conflicts',
  'sessions:has-stash',
  'sessions:get-upstream',
  'sessions:get-remote-branches',
  'sessions:get-last-commits',
  'sessions:has-changes-to-rebase',
  'sessions:get-git-commands',
  'sessions:get-git-status',
  'git:cancel-status-for-project',
  'git:get-github-remote',
] as const;

const GIT_MUTATION_CHANNELS = [
  'sessions:git-commit',
  'sessions:rebase-main-into-worktree',
  'sessions:abort-rebase-and-use-claude',
  'sessions:squash-and-rebase-to-main',
  'sessions:rebase-to-main',
  'sessions:git-pull',
  'sessions:git-push',
  'sessions:git-soft-reset',
  'sessions:git-fetch',
  'sessions:git-stash',
  'sessions:git-stash-pop',
  'sessions:set-upstream',
  'sessions:git-stage-and-commit',
  'git:clone-repo',
] as const;

const GIT_CHANNELS = [
  ...GIT_STATUS_CHANNELS,
  ...GIT_MUTATION_CHANNELS,
] as const;

interface TestIpcEvent { readonly sender?: { readonly id?: number } }
type TestIpcHandler = (_event: TestIpcEvent, ...args: PaneCommandValue[]) => PaneCommandValue | Promise<PaneCommandValue>;

interface IpcMainStub {
  boundChannels: string[];
  listeners: Map<string, TestIpcHandler>;
  handle(channel: string, listener: TestIpcHandler): void;
}

function createIpcMainStub(): IpcMainStub {
  const boundChannels: string[] = [];
  const listeners = new Map<string, TestIpcHandler>();

  return {
    boundChannels,
    listeners,
    handle(channel: string, listener: TestIpcHandler) {
      boundChannels.push(channel);
      listeners.set(channel, listener);
    },
  };
}

function createServicesStub(overrides: Partial<AppServices> = {}): AppServices {
  // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
  return {
    sessionManager: {},
    gitStatusManager: {},
    configManager: {},
    databaseService: {},
    worktreeManager: {},
    gitDiffManager: {},
    analyticsManager: {},
    taskQueue: {},
    claudeCodeManager: {},
    worktreeNameGenerator: {},
    archiveProgressManager: {},
    spotlightManager: {},
    runCommandManager: {},
    ...overrides,
  } as AppServices;
}

describe('daemon registry IPC bindings', () => {
  it('binds daemon-owned project channels through the shared registry', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerProjectHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...PROJECT_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...PROJECT_CHANNELS].sort());
  });

  it('binds remote-safe config affordances through the shared registry', async () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    registerConfigHandlers(ipcMain, createServicesStub({
      configManager: {
        on: vi.fn(),
        getConfig: () => ({
          anthropicApiKey: 'secret-api-key',
          terminalShortcuts: [{
            id: 'shortcut-1',
            label: 'Review',
            key: 'r',
            text: 'review this',
            enabled: true,
          }],
          customCommands: [{ name: 'Codex Fast', command: 'codex --yolo' }],
          defaultOrchestratorAgent: 'codex',
        }),
      },
    } as Partial<AppServices>), registry);

    expect(registry.listChannels()).toEqual([...CONFIG_CHANNELS].sort());
    expect(ipcMain.boundChannels).toContain('config:get');
    expect(ipcMain.boundChannels.filter(channel => channel !== 'config:get' && !channel.startsWith('config:')).sort()).toEqual(
      [...CONFIG_CHANNELS].sort(),
    );
    await expect(registry.invoke('remote:pwa-affordances')).resolves.toEqual({
      terminalShortcuts: [{
        id: 'shortcut-1',
        label: 'Review',
        key: 'r',
        text: 'review this',
        enabled: true,
      }],
      customCommands: [{ name: 'Codex Fast', command: 'codex --yolo' }],
      voiceTranscription: {
        availableModes: [],
        defaultMode: 'streaming',
        configured: {
          cleanup: false,
          recorded: false,
          streaming: false,
          fal: false,
          deepgram: false,
          openRouter: false,
        },
        modes: {
          streaming: {
            label: 'Live',
            priceLabel: '~$0.462/hr ASR + cleanup',
            latencyLabel: 'Realtime text while speaking',
            recommended: true,
          },
          recorded: {
            label: 'Batch',
            priceLabel: '~$0.084/hr full pipeline',
            latencyLabel: 'Text appears after stop',
            recommended: false,
          },
        },
      },
      // Cursor depends on the host platform, so only the agents every host runs are pinned.
      sessionAgents: { agents: expect.arrayContaining(['claude', 'codex']), defaultAgent: 'codex' },
      chatTabsEnabled: false,
      os: expect.stringMatching(/^(macOS|Windows|Linux)$/),
      resumePausedOnOpen: false,
      pinnedProfiles: [],
      defaultSessionPinned: false,
    });
  });

  it('binds daemon-owned voice channels through the shared registry', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
    registerVoiceHandlers(ipcMain, createServicesStub({
      configManager: {
        getConfig: () => ({}),
      },
    } as Partial<AppServices>), registry);

    expect(registry.listChannels()).toEqual([...VOICE_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...VOICE_CHANNELS].sort());
  });

  it('binds daemon-owned usage channels through the shared registry', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerUsageHandlers(ipcMain, registry);

    expect(registry.listChannels()).toEqual([...USAGE_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...USAGE_CHANNELS].sort());
  });

  it('binds daemon-owned loop channels through the shared registry', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    // SAFETY: Binding never calls the manager.
    registerLoopHandlers(ipcMain, {} as LoopManager, registry);

    expect(registry.listChannels()).toEqual([...LOOP_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...LOOP_CHANNELS].sort());
  });

  it('binds daemon-owned missionControl channels through the shared registry', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerMissionControlHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...MISSION_CONTROL_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...MISSION_CONTROL_CHANNELS].sort());
  });

  it('binds daemon-owned prompt channels through the shared registry', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerPromptHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...PROMPT_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...PROMPT_CHANNELS].sort());
  });

  it('binds daemon-owned Pane Chat channels through the shared registry', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerPaneChatHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...PANE_CHAT_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...PANE_CHAT_CHANNELS].sort());
  });

  it('binds SSH host channels as daemon-owned, so a remote Pane lists and opens its own hosts', () => {
    const channels = ['ssh-hosts:list', 'ssh-hosts:open'];
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerSshHostHandlers(ipcMain, createServicesStub(), registry);

    expect(channels.every(isDaemonOwnedChannel)).toBe(true);
    expect(registry.listChannels()).toEqual(channels);
    expect(ipcMain.boundChannels.sort()).toEqual(channels);
  });

  it('binds daemon-owned orchestration Session channels through the shared registry', () => {
    // Discovery must run on the same host that launches the Session agent.
    expect(isDaemonOwnedChannel('orchestration-sessions:runtimes')).toBe(true);
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerOrchestrationSessionHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...ORCHESTRATION_SESSION_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...ORCHESTRATION_SESSION_CHANNELS].sort());
  });

  it('keeps actionable Session refusal text and the existing IPC failure shape', async () => {
    const registry = new PaneCommandRegistry();
    const failure = new PaneError('ERR_SESSION_OPENCODE_LAUNCH',
      'OpenCode Session launch was refused: "OpenCode launch command has an unmatched quote". No OpenCode terminal launch was started; saved conversation identity was kept.',
      'Use a direct `opencode --auto` Session launch without wrappers or custom resume settings.');
    const getView = vi.fn(async () => { throw failure; });
    registerOrchestrationSessionHandlers(createIpcMainStub(), createServicesStub({
      // SAFETY: The get channel only reaches this getView refusal stub.
      orchestrationSessionManager: { getView } as never,
    }), registry);
    expect(toPaneDaemonError(failure, 'ERR_INTERNAL')).toEqual({
      code: failure.code, message: failure.message, next: failure.next,
    });
    await expect(registry.invoke('orchestration-sessions:get', [{ sessionId: 'session-1' }]))
      .resolves.toEqual({ success: false, error: paneErrorText(failure) });
    getView.mockRejectedValueOnce(new Error('plain cause')).mockRejectedValueOnce('non-error');
    await expect(registry.invoke('orchestration-sessions:get', [{ sessionId: 'session-1' }]))
      .resolves.toEqual({ success: false, error: 'plain cause' });
    await expect(registry.invoke('orchestration-sessions:get', [{ sessionId: 'session-1' }]))
      .resolves.toEqual({ success: false, error: 'Sessions operation failed' });
  });

  it('tells a phone app too old for chat tabs to update instead of sending it a chat orchestrator (D-203)', async () => {
    const registry = new PaneCommandRegistry();
    const view = (type: 'chat' | 'terminal') => ({ session: { id: 'session-1' }, agent: 'claude', panel: { id: 'p1', type } });
    const getView = vi.fn(async () => view('chat'));
    registerOrchestrationSessionHandlers(createIpcMainStub(), createServicesStub({
      // SAFETY: The get channel only reaches this getView stub.
      orchestrationSessionManager: { getView } as never,
    }), registry);
    // Apps released before chat tabs send no options, and crash on a tab kind they do not know.
    const old = await registry.invoke('orchestration-sessions:get', [{ sessionId: 'session-1' }]);
    expect(old).toMatchObject({ success: false });
    expect(JSON.stringify(old)).toContain('This Session runs as a chat');
    expect(JSON.stringify(old)).toContain('Update Pane on your phone');
    await expect(registry.invoke('orchestration-sessions:get', [{ sessionId: 'session-1' }, { chatTabs: true }]))
      .resolves.toEqual({ success: true, data: view('chat') });
    getView.mockResolvedValueOnce(view('terminal'));
    await expect(registry.invoke('orchestration-sessions:get', [{ sessionId: 'session-1' }]))
      .resolves.toEqual({ success: true, data: view('terminal') });
  });

  it('accepts OpenCode in both Session set-agent forms', async () => {
    const registry = new PaneCommandRegistry();
    const setAgent = vi.fn(async () => ({ agent: 'opencode' }));
    // SAFETY: Only setAgent is reached; the stub exposes the decoded selection.
    registerOrchestrationSessionHandlers(createIpcMainStub(), createServicesStub({
      orchestrationSessionManager: { setAgent } as never,
    }), registry);

    await expect(registry.invoke('orchestration-sessions:set-agent', [{ sessionId: 'session-1', agent: 'opencode' }]))
      .resolves.toMatchObject({ success: true, data: { agent: 'opencode' } });
    await expect(registry.invoke('orchestration-sessions:set-agent', [{ name: 'Coordinator' }, 'opencode']))
      .resolves.toMatchObject({ success: true, data: { agent: 'opencode' } });
    expect(setAgent).toHaveBeenNthCalledWith(1, { sessionId: 'session-1', name: undefined }, 'opencode');
    expect(setAgent).toHaveBeenNthCalledWith(2, { sessionId: undefined, name: 'Coordinator' }, 'opencode');
  });

  it('accepts OpenCode in Session create and update', async () => {
    const registry = new PaneCommandRegistry();
    const create = vi.fn(async () => ({ agent: 'opencode' }));
    const update = vi.fn(async () => ({ agent: 'opencode' }));
    // SAFETY: Only create/update are reached; the stubs expose the decoded agent.
    registerOrchestrationSessionHandlers(createIpcMainStub(), createServicesStub({
      orchestrationSessionManager: { create, update } as never,
    }), registry);

    await expect(registry.invoke('orchestration-sessions:create', [{ name: 'Coordinator', agent: 'opencode' }]))
      .resolves.toMatchObject({ success: true, data: { agent: 'opencode' } });
    await expect(registry.invoke('orchestration-sessions:update', [{ sessionId: 'session-1' }, { agent: 'opencode' }]))
      .resolves.toMatchObject({ success: true, data: { agent: 'opencode' } });
    expect(create.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ name: 'Coordinator', agent: 'opencode' }));
    expect(update).toHaveBeenCalledWith({ sessionId: 'session-1' }, expect.objectContaining({ agent: 'opencode' }));
  });

  it('rejects unknown Session agents before calling the manager', async () => {
    const registry = new PaneCommandRegistry();
    const create = vi.fn();
    const update = vi.fn();
    const setAgent = vi.fn();
    // SAFETY: Invalid agents must be rejected before any manager method is reached.
    registerOrchestrationSessionHandlers(createIpcMainStub(), createServicesStub({
      orchestrationSessionManager: { create, update, setAgent } as never,
    }), registry);

    for (const agent of ['aider', 'constructor', 'toString', '__proto__']) {
      await expect(registry.invoke('orchestration-sessions:create', [{ name: 'Invalid', agent }]))
        .resolves.toMatchObject({ success: false, error: expect.stringContaining('expected one of') });
      await expect(registry.invoke('orchestration-sessions:update', [{ sessionId: 'session-1' }, { agent }]))
        .resolves.toMatchObject({ success: false, error: expect.stringContaining('expected one of') });
      await expect(registry.invoke('orchestration-sessions:set-agent', [{ sessionId: 'session-1', agent }]))
        .rejects.toThrow('expected one of');
      await expect(registry.invoke('orchestration-sessions:set-agent', [{ sessionId: 'session-1' }, agent]))
        .rejects.toThrow('expected one of');
    }
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(setAgent).not.toHaveBeenCalled();
  });

  it('binds daemon-owned permission channels through the shared registry', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerPermissionHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...PERMISSION_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...PERMISSION_CHANNELS].sort());
  });

  it('keeps file manager shell adapters outside the daemon registry surface', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerFileHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...FILE_CHANNELS].sort());
    expect(ipcMain.boundChannels).toContain('file:showInFolder');
    expect(ipcMain.boundChannels.filter(channel => channel !== 'file:showInFolder').sort()).toEqual(
      [...FILE_CHANNELS].sort(),
    );
    expect(registry.has('file:showInFolder')).toBe(false);
  });

  it('returns a file URL for a path inside the session worktree', async () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();
    const worktreePath = path.join(process.cwd(), 'Pane Preview');
    const filePath = path.join(worktreePath, 'index.html');

    // SAFETY: This test fixture supplies the session and path resolver used by file:getPath.
    registerFileHandlers(ipcMain, createServicesStub({
      sessionManager: {
        getSession: () => ({ worktreePath }),
        getProjectContext: () => ({
          pathResolver: {
            toFileSystem: (value: string) => value,
            isWithin: async () => true,
          },
        }),
      },
    } as Partial<AppServices>), registry);

    await expect(registry.invoke('file:getPath', [{
      sessionId: 'session-1',
      filePath: 'index.html',
    }])).resolves.toEqual({
      success: true,
      path: filePath,
      url: pathToFileURL(filePath).href,
    });
  });

  it('keeps browser and clipboard panel adapters outside the daemon registry surface', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerPanelHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...PANEL_CHANNELS].sort());
    expect(ipcMain.boundChannels).toContain('terminal:clipboard-paste-image');
    expect(ipcMain.boundChannels).toContain('browser-panel:register-webview');
    expect(
      ipcMain.boundChannels.filter(
        channel => channel !== 'terminal:clipboard-paste-image' && channel !== 'browser-panel:register-webview'
          && channel !== 'browser-panel:prepare-file' && channel !== 'browser-panel:offer-live' && channel !== 'browser-panel:mounts-tabs' && channel !== 'browser-data:clear',
      ).sort(),
    ).toEqual([...PANEL_CHANNELS].sort());
    expect(registry.has('terminal:clipboard-paste-image')).toBe(false);
  });

  it('creates no chat tab through panels:create, which skips the Chat tabs setting', async () => {
    const registry = new PaneCommandRegistry();
    registerPanelHandlers(createIpcMainStub(), createServicesStub(), registry);
    const createPanel = vi.spyOn(panelManager, 'createPanel');

    await expect(registry.invoke('panels:create', [{ sessionId: 'pane-1', type: 'chat', initialState: { customState: { agent: 'claude', launch: { kind: 'agent' }, cwd: '/any/dir', status: 'starting' } } }]))
      .resolves.toEqual({ success: false, error: expect.stringContaining('Next: Call chat-tab:create') });
    expect(createPanel).not.toHaveBeenCalled();
    createPanel.mockRestore();
  });

  it('clears browser data on the machine showing the browser, never on a remote host', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerPanelHandlers(ipcMain, createServicesStub(), registry);

    expect(ipcMain.boundChannels).toContain('browser-data:clear');
    expect(registry.has('browser-data:clear')).toBe(false);
    expect(isDaemonOwnedChannel('browser-data:clear')).toBe(false);
  });

  it('keeps local IDE launching outside the daemon registry surface', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerScriptHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...SCRIPT_CHANNELS].sort());
    expect(ipcMain.boundChannels).toContain('sessions:open-ide');
    expect(ipcMain.boundChannels.filter(channel => channel !== 'sessions:open-ide').sort()).toEqual(
      [...SCRIPT_CHANNELS].sort(),
    );
    expect(registry.has('sessions:open-ide')).toBe(false);
  });

  it('routes active-session polling hints through the remote daemon bridge when active', async () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();
    const setActiveSession = vi.fn();
    const remoteInvoke = vi
      .spyOn(remotePaneClientController, 'invoke')
      .mockImplementation((_channel, _args, invokeLocal) => invokeLocal());

    registerSessionHandlers(
      ipcMain,
      // SAFETY: This test fixture intentionally supplies the minimal structural substitute exercised by the unit.
      createServicesStub({ gitStatusManager: { setActiveSession } } as Partial<AppServices>),
      registry,
    );

    const listener = ipcMain.listeners.get('sessions:set-active-session');
    expect(listener).toBeDefined();
    await listener?.({}, 'session-1');

    expect(remoteInvoke).toHaveBeenCalledWith(
      'sessions:set-active-session',
      ['session-1'],
      expect.any(Function),
    );
    expect(setActiveSession).toHaveBeenCalledWith('session-1');

    expect(registry.listChannels()).toEqual([...SESSION_CHANNELS, 'sessions:set-active-session'].sort());
    expect(ipcMain.boundChannels).toContain('sessions:set-active-session');
    expect(ipcMain.boundChannels).toContain('debug:get-table-structure');
    expect(
      ipcMain.boundChannels.filter(
        channel =>
          channel !== 'sessions:set-active-session' &&
          channel !== 'debug:get-table-structure',
      ).sort(),
    ).toEqual([...SESSION_CHANNELS].sort());
    expect(registry.has('sessions:set-active-session')).toBe(true);
  });

  it('routes all daemon-owned git handlers through the shared registry', () => {
    const registry = new PaneCommandRegistry();
    const ipcMain = createIpcMainStub();

    registerGitHandlers(ipcMain, createServicesStub(), registry);

    expect(registry.listChannels()).toEqual([...GIT_CHANNELS].sort());
    expect(ipcMain.boundChannels.sort()).toEqual([...GIT_CHANNELS].sort());
    expect(registry.has('git:clone-repo')).toBe(true);
  });

  it('rejects commit messages without a title at the git IPC boundary', async () => {
    const registry = new PaneCommandRegistry();
    registerGitHandlers(createIpcMainStub(), createServicesStub(), registry);
    registerFileHandlers(createIpcMainStub(), createServicesStub(), registry);

    await expect(registry.invoke(
      'sessions:git-stage-and-commit',
      ['session-1', '  \n\nDescription only'],
    )).resolves.toEqual({ success: false, error: 'Commit title is required' });
    await expect(registry.invoke(
      'sessions:squash-and-rebase-to-main',
      ['session-1', ''],
    )).resolves.toEqual({ success: false, error: 'Commit title is required' });
    await expect(registry.invoke(
      'git:commit',
      [{ sessionId: 'session-1', message: '\n\nDescription only' }],
    )).resolves.toEqual({ success: false, error: 'Commit title is required' });
  });
});
