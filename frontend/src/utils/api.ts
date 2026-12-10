// Utility for making API calls using Electron IPC
import type { Session } from '../types/session';
import type { CreateSessionRequest } from '../../../shared/types/session';
import { startOwnPaneCreation } from './ownPaneCreations';
import type {
  OrchestrationSessionListResult,
  OrchestrationSessionOpenOptions,
  OrchestrationSessionOpenResult,
  OrchestrationSessionSummary,
  OrchestrationSessionSelector,
} from '../../../shared/types/orchestrationSession';
import type { RemoteDaemonHostRuntimeState, RemotePaneConnectionState, RemoteHostSetupProgress } from '../../../shared/types/remoteDaemon';
import type { ProjectDashboardSessionUpdateEvent, ProjectDashboardUpdateEvent } from '../types/projectDashboard';

// Type for IPC response
// oxlint-disable-next-line typescript/no-explicit-any -- Generic type parameter default for flexible API responses
export interface IPCResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  details?: string;
  command?: string;
  code?: string;
}

// Type for Git error response
export interface GitErrorResponse extends IPCResponse {
  gitError?: {
    command?: string;
    commands?: string[];
    output?: string;
    workingDirectory?: string;
    projectPath?: string;
    originalError?: string;
    hasConflicts?: boolean;
    conflictingFiles?: string[];
    conflictingCommits?: {
      ours: string[];
      theirs: string[];
    };
  };
}

// Check if we're running in Electron
const isElectron = () => {
  return Boolean(window.electronAPI);
};

type Bridge = Window['electronAPI'];
/** A bridge method as `API` offers it: the same arguments, always a promise. */
type Bridged<Call> = Call extends (...args: infer Args) => infer Result ? (...args: Args) => Promise<Awaited<Result>> : never;

/**
 * Methods of one `window.electronAPI` namespace, under their own names and types. Each finds the
 * bridge when it is called, so a test double or remote runtime installed later is the one used,
 * and rejects when there is none.
 */
function bridged<Namespace extends keyof Bridge, Method extends keyof Bridge[Namespace] & string>(
  namespace: Namespace,
  ...methods: Method[]
): { [Name in Method]: Bridged<Bridge[Namespace][Name]> } {
  const call = (method: Method) => async (...args: never[]) => {
    if (!isElectron()) throw new Error('Electron API not available');
    // SAFETY: `Method` names a function of this namespace. It is typed here only as callable: the
    // return type below gives callers that function's own arguments and result.
    const target = window.electronAPI[namespace] as { [Name in Method]: (...args: never[]) => Promise<void> };
    return target[method](...args);
  };
  // SAFETY: one entry per name in `methods`, each passing its arguments to the bridge method of that name.
  return Object.fromEntries(methods.map((method) => [method, call(method)])) as { [Name in Method]: Bridged<Bridge[Namespace][Name]> };
}

// Wrapper class for API calls that provides error handling and consistent interface
/** `orchestration-sessions:open` made of the calls it replaced, for a preload that lacks it (a test double, an older build). */
async function openOneByOne(selector: OrchestrationSessionSelector, select: boolean): Promise<IPCResponse<OrchestrationSessionOpenResult<Session>>> {
  const api = window.electronAPI.orchestrationSessions;
  let list: OrchestrationSessionListResult<OrchestrationSessionSummary> | undefined;
  if (select) {
    const selected = await api.select(selector);
    if (!selected.success) return { success: false, error: selected.error };
    list = selected.data;
  }
  const got = await api.get(selector);
  if (!got.success || !got.data) return { success: false, error: got.error };
  const view = got.data;
  const panels = await window.electronAPI.panels.getSessionPanels(view.internalSession.id);
  const layout = await window.electronAPI.invoke('panels:get-layout', view.internalSession.id);
  const data: OrchestrationSessionOpenResult<Session> = {
    view,
    panels: panels.success && panels.data ? panels.data : [],
    layout: layout.success ? layout.data ?? null : null,
  };
  if (list) data.list = list;
  return { success: true, data };
}

export class API {
  static preferences = {
    async get(key: string): Promise<string | null> {
      return window.electronAPI.preferences.get(key);
    },
    async getAll(): Promise<Record<string, string>> {
      return window.electronAPI.preferences.getAll();
    },
    async set(key: string, value: string): Promise<void> {
      return window.electronAPI.preferences.set(key, value);
    },
  };

  static paneChat = bridged('paneChat', 'getOrCreate', 'setAgent', 'introOffer');

  static orchestrationSessions = {
    ...bridged('orchestrationSessions',
      'list',
      'select',
      'create',
      'get',
      'update',
      'reorder',
      'setAgent',
      'switchProfile',
      'reloadProfile',
      'associate',
      'detach',
      'overview',
      'archivePreview',
      'archive',
    ),
    /** Read-only (T-87). A preload without it reads the view the way `open` does. */
    async peek(selector: OrchestrationSessionSelector): Promise<IPCResponse<OrchestrationSessionOpenResult<Session>>> {
      if (!isElectron()) throw new Error('Electron API not available');
      const peek = window.electronAPI.orchestrationSessions.peek;
      return peek ? peek(selector) : openOneByOne(selector, false);
    },
    /** One call for a Session's view, tabs, layout and chat (T-87). A preload without it makes the calls one by one. */
    async open(selector: OrchestrationSessionSelector, options?: OrchestrationSessionOpenOptions): Promise<IPCResponse<OrchestrationSessionOpenResult<Session>>> {
      if (!isElectron()) throw new Error('Electron API not available');
      const open = window.electronAPI.orchestrationSessions.open;
      return open ? open(selector, options) : openOneByOne(selector, options?.select === true);
    },
  };

  // Image export
  static export = bridged('export', 'saveImage', 'shareImage');

  // Settings › Import & Export
  static setup = bridged('setup', 'summary', 'export', 'chooseImport', 'preview');

  // Token usage, cost and rate limits
  static usage = bridged('usage',
    // Totals, time series, per-model breakdown and rolling-window state.
    'getReport',
    // Health of the background transcript index.
    'getStatus',
    'rescan',
  );

  // Bring sessions from other agent tools into Pane
  static sessionImport = bridged('sessionImport', 'scan', 'run', 'progress');

  // Leaderboard
  static leaderboard = bridged('leaderboard', 'getStatus', 'join', 'leave', 'sendNow', 'fetch');

  // Loops (scheduled tasks)
  static loops = {
    ...bridged('loops',
      'list',
      'save',
      'setEnabled',
      // Start one run now; the schedule is unchanged.
      'runNow',
      // The cron as a sentence and its next run, or why it is rejected.
      'preview',
    ),
    async remove(id: string) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.loops.delete(id);
    },
  };
  // Mission Control
  static missionControl = bridged('missionControl',
    // Every agent pane across all sessions and projects.
    'listAgents',
    // Batched plain-text screen snapshots for the visible tiles.
    'snapshots',
  );

  // Session management
  static sessions = {
    ...bridged('sessions',
      'getAll',
      'getAllWithProjects',
      'getArchivedWithProjects',
      'restore',
      'get',
      'delete',
      'permanentDelete',
      'permanentDeleteArchived',
      'sendInput',
      'continue',
      'getOutput',
      'getJsonMessages',
      'getStatistics',
      'getConversation',
      'getConversationMessages',
      'getConversationMessageCount',
      'markViewed',
      'stop',
      'getExecutions',
      'getExecutionDiff',
      'gitCommit',
      'gitDiff',
      'getDiffManifest',
      'getFileDiff',
      // Main repo session
      'getOrCreateMainRepoSession',
      // Script operations
      'hasRunScript',
      'runScript',
      'stopScript',
      'runTerminalCommand',
      'sendTerminalInput',
      'preCreateTerminal',
      'resizeTerminal',
      // Prompt operations
      'getPrompts',
      // Git rebase operations
      'rebaseMainIntoWorktree',
      'abortRebaseAndUseClaude',
      'squashAndRebaseToMain',
      'rebaseToMain',
      // Git operation helpers
      'hasChangesToRebase',
      'generateName',
      'rename',
      'toggleFavorite',
      'getGitCommands',
      // Git pull/push operations
      'gitPull',
      'gitPush',
      'gitFetch',
      'gitStash',
      'gitStashPop',
      'gitSoftReset',
      'gitStageAndCommit',
      'hasStash',
      'setUpstream',
      'getUpstream',
      'getRemoteBranches',
      'getGitGraph',
      'openIDE',
      'reorder',
      'reorderInProject',
      'sortPanes',
      'getPaneOrder',
      'generateCompactedContext',
    ),

    async create(request: CreateSessionRequest) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.sessions.create({ ...request, clientRequestId: startOwnPaneCreation() });
    },

    async getGitStatus(sessionId: string) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.sessions.getGitStatus(sessionId);
    },

    async getLastCommits(sessionId: string, count: number = 20) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.sessions.getLastCommits(sessionId, count);
    },
  };

  // Project management
  static projects = bridged('projects', 'getAll', 'getActive', 'create', 'activate', 'update', 'delete', 'detectBranch', 'reorder', 'listBranches');

  // Git operations
  static git = bridged('git', 'cloneRepo');

  // Folders
  static folders = bridged('folders', 'getByProject', 'create', 'update', 'delete', 'reorder', 'moveSession', 'move');

  // Configuration
  static config = bridged('config', 'get', 'update', 'getSessionPreferences', 'updateSessionPreferences');

  static remoteDaemon = {
    ...bridged('remoteDaemon',
      'getConfig',
      'getConnectionState',
      'getHostState',
      'setupHost',
      'getInteractiveSetupCommand',
      'getInteractiveClientSetupCommand',
      'createConnectionPair',
      'createHostConnectionCode',
      'updateHostConfig',
      'clearHostAccess',
      'disconnectHostClients',
      'upsertClientRecord',
      'deleteClientRecord',
      'upsertConnectionProfile',
      'importConnectionCode',
      'deleteConnectionProfile',
      'updateClientState',
      'getWorkspaceAccess',
      'updateWorkspaceAccess',
      'listTailnetMachines',
      'getGlasses',
      'revokeGlasses',
      'revokeGlassesEverywhere',
      'setGlassesOrigin',
      'saveTailnetMachine',
      'runCheckFix',
      'cancelSwitch',
    ),

    onSetupProgress(callback: (progress: RemoteHostSetupProgress) => void) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.remoteDaemon.onSetupProgress(callback);
    },

    onConnectionStateChanged(callback: (state: RemotePaneConnectionState) => void) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.remoteDaemon.onConnectionStateChanged(callback);
    },

    onHostStateChanged(callback: (state: RemoteDaemonHostRuntimeState) => void) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.remoteDaemon.onHostStateChanged(callback);
    },
  };

  // Prompts
  static prompts = bridged('prompts', 'getAll', 'getByPromptId');

  // Dialog
  static dialog = bridged('dialog', 'openFile', 'openDirectory');

  // Permissions
  static permissions = bridged('permissions', 'respond', 'getPending');

  // Version and updates
  static async checkForUpdates() {
    if (!isElectron()) throw new Error('Electron API not available');
    return window.electronAPI.checkForUpdates();
  }

  static async getVersionInfo() {
    if (!isElectron()) throw new Error('Electron API not available');
    return window.electronAPI.getVersionInfo();
  }

  // Dashboard
  static dashboard = {
    ...bridged('dashboard', 'getProjectStatus', 'getProjectStatusProgressive'),

    onUpdate(callback: (data: ProjectDashboardUpdateEvent) => void) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.dashboard.onUpdate(callback);
    },

    onSessionUpdate(callback: (data: ProjectDashboardSessionUpdateEvent) => void) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.dashboard.onSessionUpdate(callback);
    },
  };

  // Panels - for Claude panels and other panel types
  static panels = {
    ...bridged('panels', 'getOutput', 'getConversationMessages', 'getJsonMessages', 'getPrompts', 'continue'),
    async sendInput(panelId: string, input: string) {
      if (!isElectron()) throw new Error('Electron API not available');
      return window.electronAPI.panels.sendInput(panelId, input);
    },
  };

  // Spotlight
  static spotlight = bridged('spotlight', 'enable', 'disable', 'getStatus');
}

// Legacy support - removed as migration is complete
// All HTTP API calls have been migrated to IPC via the API class
