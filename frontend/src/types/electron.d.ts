/// <reference types="electron" />
import type { DeviceCapture, DeviceControls, DeviceInput, DeviceLogPage, DeviceRecording, DeviceSettings, DeviceSettingsView } from '../../../shared/types/devices';
import type { PreferencesApi } from '../../../shared/types/preferences';
import type { RemoteScreenNoticeAction, RemoteScreenNoticeState } from '../../../shared/types/remoteScreenNotice';
import type { VoiceKeyCheck } from '../../../shared/voice/voiceKeys';
import type { DictationStreamApi } from '../utils/dictationStreamSocket';
// Type definitions for Electron preload API
import type { Session, SessionOutput, VersionInfo, VersionUpdateInfo } from './session';
import type { GitStatus } from '../../../shared/types/session';
import type { Project } from './project';
import type { Folder } from './folder';
import type { AppConfig, UpdateConfigRequest } from '../../../shared/types/config';
import type { SessionCreationPreferences } from '../stores/sessionPreferencesStore';
import type { HostNavigationMemory, LaunchChat } from '../../../shared/types/hostNavigation';
import type { TestNotificationResult } from '../../../shared/types/notifications';
import type { SessionWorkspaceLayout } from '../../../shared/types/sessionWorkspaceLayout';
import type {
  RemoteDaemonClientRecord,
  RemoteDaemonConnectionPair,
  RemoteDaemonClientSettings,
  RemoteDaemonConfig,
  RemoteDaemonHostConfig,
  RemoteDaemonHostRuntimeState,
  RemoteHostConnectionCodeResult,
  RemoteDaemonImportResult,
  RemoteHostSetupRequest,
  RemoteHostSetupResult,
  RemoteHostSetupTerminalCommandResult,
  RemotePaneConnectionState,
  RestorePhase,
  RemoteConnectionCheckStage,
  RemoteHostSetupProgress,
  RemotePaneConnectionProfile,
} from '../../../shared/types/remoteDaemon';
import type { TailnetMachineList, WorkspaceAccessSummary, WorkspaceAccessUpdate } from '../../../shared/types/workspaceAccess';
import type { ComputerScreensApi } from '../../../shared/types/computerScreen';
import type { MachineCommand, MachineConnectionsEvent, MachineLatency, MachineReadChannel, MachineResult, MachineState } from '../../../shared/types/machineConnections';
import type { GlassesAccessState, GlassesRevokeEverywhereResult } from '../../../shared/types/glasses';
import type {
  PanePermissionRequest,
  PanePermissionResolvedEvent,
  PanePermissionResponse,
} from '../../../shared/types/daemon';
import type {
  CreatePanelRequest,
  PanelEventType,
  ResumableSession,
  PanelActivationRequest,
  SessionPanelLayout,
  ToolPanel,
} from '../../../shared/types/panels';
import type { JsonValue } from '../../../shared/validation/boundaryDecoder';
import type { PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import type { NotifyCommand, NotifyNavigateTarget, NotifySharedState, NotifySnapshot, NotifyWindowSize } from '../../../shared/types/notify';
import type { DiffManifest, DiffScope, FileDiffRequest, FileDiffResult } from '../../../shared/types/gitDiff';
import type { AgentUsageSnapshot } from '../../../shared/types/agentUsage';
import type { PaneChatAgent, PaneChatState } from '../../../shared/types/paneChat';
import type { SshHostList, SshHostOpenResult } from '../../../shared/types/sshHosts';
import type {
  OrchestrationAssociationInput,
  OrchestrationSessionCreateInput,
  OrchestrationSessionListResult,
  OrchestrationSessionOpenOptions,
  OrchestrationSessionOpenResult,
  OrchestrationSessionSummary,
  OrchestrationSessionArchivePreview,
  OrchestrationSessionArchiveResult,
  OrchestrationSessionArchiveSelection,
  OrchestrationSessionOverview,
  OrchestrationSessionRecord,
  OrchestrationSessionSelector,
  SessionActivity,
  SessionRuntimes,
  OrchestrationSessionUpdateInput,
  OrchestrationSessionView,
} from '../../../shared/types/orchestrationSession';
import type { UsageIndexStatus, UsageReport, UsageReportRequest } from '../../../shared/types/usage';
import type { LeaderboardResponse, LeaderboardStatus, LeaderboardSubmitResult, LeaderboardWindow } from '../../../shared/types/leaderboard';
import type { LoopSchedulePreview, MovedLoopsNotice } from '../../../shared/types/loop';
import type { SessionTriggerInput } from '../../../shared/types/sessionTrigger';
import type {
  PaneCloudAsk, PaneCloudChange, PaneCloudState, SavedFileContent, SavedFileRequest, SavedMessages, SavedMessagesRequest, SavedSearch, SavedSearchRequest,
  SavedSessionDetail, SavedSessionRequest, SavedSessions, SavedSessionsRequest,
} from '../../../shared/types/paneCloud';
import type { SessionGroup, SessionGroupInput } from '../../../shared/types/sessionGroups';
import type { AccountId, AccountSignIn, AccountVendor, AgentAccount, AgentAccountStatus } from '../../../shared/types/agentAccounts';
import type { SetupExportResult, SetupExportSummary, SetupFile, SetupImportPreview, SetupSectionId } from '../../../shared/types/setupTransfer';
import type { MissionControlAgentPanel, MissionControlSnapshotRequest, MissionControlSnapshotResult } from '../../../shared/types/missionControl';
import type { CreateSessionRequest } from '../../../shared/types/session';
import type { DetectedProjectConfig } from '../../../shared/types/projectConfig';
import type { ProjectEnvVar, ProjectEnvVarInput } from '../../../shared/types/projectEnvVars';
import type { PaneSecretEdit, PaneSecretsOverview, PaneSecretWebsite, SecretLeaseStartRequest, SecretLeaseStartResult } from '../../../shared/types/paneSecrets';
import type { RunpanePaneFocusRequestedEvent } from '../../../shared/types/runpaneOrchestration';
import type { PaneLinkTarget } from '../../../shared/types/paneLinks';
import type { ArchiveProgressSnapshot } from '../../../shared/types/archiveProgress';
import type { ListeningPortsSnapshot } from '../../../shared/types/listeningPorts';
import type { RelayLinkOpenedEvent, RelayPairedEvent, RelayStatus } from '../../../shared/types/relay';
import type { StartLinkAnswer, StartLinkRequest } from '../../../shared/types/startLinks';
import type { UpdateCapabilities } from '../../../shared/types/updater';
import type { SessionImportProgress, SessionImportRunResult, SessionImportScan } from '../../../shared/types/sessionImport';
import type { AgentMessageRecord } from '../../../shared/types/agentMessages';
import type { TodoAction, TodoActionResult, TodoCreateInput, TodoDetail, TodoRecord, TodosSnapshot } from '../../../shared/types/todos';
import type {
  ProjectDashboardData,
  ProjectDashboardSessionUpdateEvent,
  ProjectDashboardUpdateEvent,
} from './projectDashboard';

interface LogEntry {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
  source?: string;
}

interface RendererDiagnosticPayload {
  kind: 'unhandledrejection' | 'error' | 'error-boundary';
  message: string;
  stack?: string;
  componentStack?: string;
  url?: string;
  line?: number;
  column?: number;
}

/** What the `machines:read` channels All machines uses answer, as each machine's own handler returns it. */
interface MachineReadAnswers {
  'sessions:get-all-with-projects': IPCResponse<Array<Project & { sessions: Session[] }>>;
  'orchestration-sessions:list': IPCResponse<OrchestrationSessionListResult<OrchestrationSessionSummary>>;
  'panels:agent-statuses': IPCResponse<PanelAgentStatusEvent[]>;
  'orchestration-sessions:activity-list': IPCResponse<SessionActivity[]>;
  'orchestration-sessions:preview-schedule': IPCResponse<LoopSchedulePreview>;
  'permission:getPending': IPCResponse<PanePermissionRequest[]>;
  'notify:remote-snapshot': NotifySharedState | null;
  'todos:snapshot': IPCResponse<TodosSnapshot>;
  'usage:get-report': IPCResponse<UsageReport>;
  'orchestration-sessions:peek': IPCResponse<OrchestrationSessionOpenResult<Session>>;
}

// oxlint-disable-next-line typescript/no-explicit-any -- Generic type parameter default for flexible API responses
interface IPCResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  details?: string;
  command?: string;
  code?: string;
  /** Refused until the person is asked: it would start saving Sessions to Pane Cloud. */
  ask?: PaneCloudAsk;
}

interface ElectronAPI {
  /** Settings → Secrets: this computer's Pane secret store. Values go in only; nothing returns one. */
  /** The device tab (docs/DEVICES.md). */
  devices: {
    input: (panelId: string, input: DeviceInput) => Promise<IPCResponse<boolean>>;
    frame: (panelId: string, maxPx?: number) => Promise<IPCResponse<string>>;
    frameRate: (panelId: string) => Promise<IPCResponse<number | null>>;
    controls: (panelId: string) => Promise<IPCResponse<DeviceControls>>;
    capture: (panelId: string, image?: string) => Promise<IPCResponse<DeviceCapture>>;
    stage: (panelId: string, agentPanelId: string, text: string) => Promise<IPCResponse<boolean>>;
    record: (panelId: string, action: 'start' | 'stop') => Promise<IPCResponse<DeviceRecording | null>>;
    logs: (panelId: string, since: number) => Promise<IPCResponse<DeviceLogPage>>;
    driver: (panelId: string, who: 'person' | 'agent') => Promise<IPCResponse<boolean>>;
    visible: (panelId: string, clientId: string, visible: boolean) => Promise<IPCResponse<boolean>>;
    takeOver: (panelId: string) => Promise<IPCResponse<boolean>>;
    power: (panelId: string, action: 'boot' | 'restart' | 'shutdown') => Promise<IPCResponse<boolean>>;
    settings: () => Promise<IPCResponse<DeviceSettingsView>>;
    updateSettings: (patch: { enabled?: boolean; iosMachineId?: string | null; maxBooted?: number }) => Promise<IPCResponse<DeviceSettings>>;
  };
  /** The Profiles tab (T-63): this computer's Agent Farm plugins, their files and photos. */
  profiles: {
    list: () => Promise<IPCResponse<import('../../../shared/types/profileEditor').ProfilesOverview>>;
    read: (plugin: string, file: string) => Promise<IPCResponse<string>>;
    save: (plugin: string, changes: import('../../../shared/types/profileEditor').ProfileFileChange[]) => Promise<IPCResponse<import('../../../shared/types/profileEditor').ProfileSaveResult>>;
    newProfile: (name: string, agent: string) => Promise<IPCResponse<import('../../../shared/types/profileEditor').ProfileSaveResult>>;
    newFile: (plugin: string, profile: string, kind: import('../../../shared/types/profileEditor').ProfileNewFileKind, name: string) => Promise<IPCResponse<import('../../../shared/types/profileEditor').ProfileSaveResult>>;
    restore: (plugin: string) => Promise<IPCResponse<import('../../../shared/types/profileEditor').ProfileSaveResult>>;
    photos: () => Promise<IPCResponse<import('../../../shared/types/profileEditor').ProfilePhotos>>;
    setPhoto: (ref: string, svg: string) => Promise<IPCResponse<void>>;
    removePhoto: (ref: string) => Promise<IPCResponse<void>>;
    setDetails: (plugin: string, profile: string, details: import('../../../shared/types/profileEditor').ProfileDetails) => Promise<IPCResponse<import('../../../shared/types/profileEditor').ProfileSaveResult>>;
    /** YAML as data for a preview, or why it doesn't parse. */
    parseYaml: (source: string) => Promise<IPCResponse<{ data?: import('../../../shared/validation/boundaryDecoder').JsonValue; error?: string }>>;
    /** Hides a saved-aside plugin's notice for good (#1740 review F-3). */
    dismissRecovery: (id: string) => Promise<IPCResponse<void>>;
    /** Opens the folder a saved-aside plugin is in. */
    openRecovery: (id: string) => Promise<IPCResponse<void>>;
    galleryState: () => Promise<IPCResponse<import('../../../shared/types/profileGallery').GalleryState>>;
    gallerySearch: (query: string, offset: number) => Promise<IPCResponse<import('../../../shared/types/profileGallery').GalleryListed[]>>;
    galleryPage: (profile: string) => Promise<IPCResponse<import('../../../shared/types/profileGallery').GalleryPage>>;
    /** What the newest version can do; the one version `galleryAccept` then takes. */
    galleryPreview: (profile: string) => Promise<IPCResponse<import('../../../shared/types/profileGallery').GalleryPreview>>;
    galleryAccept: (command: 'install' | 'subscribe' | 'update', profile: string, fingerprint: string) => Promise<IPCResponse<void>>;
    galleryChange: (change: 'pin' | 'unpin' | 'remove' | 'put-off', profile: string) => Promise<IPCResponse<void>>;
    /** Asks an agent to merge an update with your edits; answers its Session. */
    galleryMerge: (profile: string) => Promise<IPCResponse<{ sessionId?: string }>>;
    /** How each of your other computers stands with this one's profiles (T-63 PR 6). */
    syncStatus: () => Promise<IPCResponse<import('../../../shared/types/profileSync').ProfileSyncStatus>>;
    /** Sync now: sends every profile to every computer again. */
    syncNow: () => Promise<IPCResponse<import('../../../shared/types/profileSync').ProfileSyncStatus>>;
    onSyncStatus: (callback: (status: import('../../../shared/types/profileSync').ProfileSyncStatus) => void) => () => void;
    onChanged: (callback: () => void) => () => void;
  };
  paneSecrets: {
    list: () => Promise<IPCResponse<PaneSecretsOverview>>;
    /** Data is true when it replaced a saved value. Without `website` or `groups`, a saved secret keeps what it has; null groups means every group. */
    set: (project: string, name: string, value: string, website?: PaneSecretWebsite, groups?: string[] | null) => Promise<IPCResponse<boolean>>;
    /** Saves what the person changed in a secret's Edit form. A website with no sites means any website. */
    edit: (project: string, name: string, edit: PaneSecretEdit) => Promise<IPCResponse<boolean>>;
    /** Deletes a typed secret, or removes a 1Password reference. */
    delete: (project: string, name: string) => Promise<IPCResponse<boolean>>;
    /** Points a name at a 1Password item. Data is true when it replaced (deleted) a typed secret of that name. */
    setReference: (project: string, name: string, reference: string, website?: PaneSecretWebsite, groups?: string[] | null) => Promise<IPCResponse<boolean>>;
    /** Reads 1Password once (it may ask for Touch ID or Windows Hello) and leases to the machines named. */
    startLease: (request: SecretLeaseStartRequest) => Promise<IPCResponse<SecretLeaseStartResult>>;
    /** Ends a lease here and on every machine that holds it. */
    endLease: (leaseId: string) => Promise<IPCResponse<boolean>>;
    endAllLeases: () => Promise<IPCResponse<number>>;
    setLeaseLength: (project: string, lengthMs: number) => Promise<IPCResponse<boolean>>;
    setMoveVault: (vault: string) => Promise<IPCResponse<boolean>>;
    /** Vault names from 1Password; it may ask for approval. */
    listVaults: () => Promise<IPCResponse<string[]>>;
    /** Writes the typed value into a new item in the picked vault, then makes the name a reference. */
    moveToOnePassword: (project: string, name: string) => Promise<IPCResponse<{ reference: string }>>;
    onChanged: (callback: () => void) => () => void;
  };
  /** Live dictation through the main process, which holds the key. */
  dictationStream: DictationStreamApi;
  onNotesChanged: (callback: () => void) => () => void;
  preferences: PreferencesApi;
  // Generic invoke method. Daemon-owned channels route through the main-process
  // daemon bridge while adapter-only channels stay on direct Electron IPC.
  invoke: {
    (channel: 'notes:context', paneId: string): Promise<import('../../../shared/types/notes').NoteContext>;
    (channel: 'notes:list', paneId: string, scope: import('../../../shared/types/notes').NoteScope): Promise<import('../../../shared/types/notes').Note[]>;
    (channel: 'notes:mutate', paneId: string, input: import('../../../shared/types/notes').NoteMutation): Promise<{ note?: import('../../../shared/types/notes').Note; exports: import('../../../shared/types/notes').NoteExportResult[] }>;
    (channel: 'panels:get-layout', sessionId: string): Promise<IPCResponse<SessionPanelLayout | null>>;
    (channel: 'terminal:close-check', panelId: string): Promise<import('../../../shared/types/panels').TerminalCloseCheck>;
    (channel: 'panels:set-layout', sessionId: string, layout: SessionPanelLayout | null): Promise<IPCResponse<void>>;
    (channel: 'panels:emitEvent', panelId: string, eventType: PanelEventType, data: JsonValue): Promise<void>;
    (channel: 'panels:clearUnviewedContent', panelId: string): Promise<IPCResponse<void>>;
    // oxlint-disable-next-line typescript/no-explicit-any -- Generic IPC bridge fallback for channels without dedicated overloads
    (channel: string, ...args: unknown[]): Promise<any>;
  };
  
  // Basic app info
  getAppVersion: () => Promise<string>;
  getPlatform: () => Promise<string>;
  isPackaged: () => Promise<boolean>;

  // Window Controls Overlay (Windows/Linux). `windowControlsOverlayEnabled` is a
  // plain boolean, not a promise: it is resolved in the preload from argv so the
  // first render already knows whether the page owns the title bar.
  windowControlsOverlayEnabled: boolean;
  appearanceSnapshot?: import('../../../shared/types/appearance').AppearanceSnapshot;
  /** The chat this launch reopens, drawn in the window's first frame (index.html); absent when there is none. */
  launchChat?: import('../../../shared/types/hostNavigation').LaunchChatOutline;
  /** This launch plays the first-launch animation (main decided it before the window existed). */
  launchIntro?: boolean;
  setTitleBarOverlay: (colors: { color: string; symbolColor: string }) => Promise<IPCResponse>;
  setBackgroundColor: (payload: { theme: import('../../../shared/types/appearance').ThemeChoice; color: string }) => Promise<IPCResponse>;
  customTheme?: {
    get: () => Promise<IPCResponse<import('../../../shared/types/customTheme').CustomThemeState>>;
    reset: () => Promise<IPCResponse>;
  };
  notifyRendererReady: () => void;

  // Version checking
  checkForUpdates: () => Promise<IPCResponse<VersionInfo>>;
  getVersionInfo: () => Promise<IPCResponse>;
  
  // Auto-updater
  /** The one-time dialog about loops that became Session triggers. */
  movedLoops?: {
    /** Null with nothing to tell, or once the person was told. */
    get: () => Promise<IPCResponse<MovedLoopsNotice | null>>;
    seen: () => Promise<IPCResponse>;
    /** The person answered the Approvals card instead. */
    onSeen: (callback: () => void) => () => void;
  };

  updater: {
    getCapabilities: () => Promise<IPCResponse<UpdateCapabilities>>;
    checkAndDownload: () => Promise<IPCResponse>;
    downloadUpdate: () => Promise<IPCResponse>;
    installUpdate: () => Promise<IPCResponse>;
    copyUpdateCommand: () => Promise<IPCResponse<{ command: string }>>;
    openTerminalWithCommand: () => Promise<IPCResponse<{ command: string }>>;
    getRestartState: () => Promise<IPCResponse<import('../../../shared/types/updater').RestartToUpdateState>>;
    restartToUpdate: (source: import('../../../shared/types/updater').RestartToUpdateSource) => Promise<IPCResponse>;
    snooze: () => Promise<IPCResponse<import('../../../shared/types/updater').RestartToUpdateState>>;
    setTonight: (enabled: boolean) => Promise<IPCResponse<import('../../../shared/types/updater').RestartToUpdateState>>;
    takeRestoreResult: () => Promise<IPCResponse<import('../../../shared/types/updater').UpdateRestoreResult | null>>;
  };

  // System utilities
  openExternal: (url: string) => Promise<IPCResponse>;
  /** Opens a `.html` or `.htm` page, given as a `file:` URL, in the default browser. On a remote desktop, `panelId` names the tab whose host page this computer copies and opens. */
  openLocalPage: (fileUrl: string, panelId?: string) => Promise<IPCResponse>;

  feedback: {
    submit: (request: import('../../../shared/types/feedback').SubmitFeedbackRequest) => Promise<IPCResponse<
      import('../../../shared/types/feedback').SubmitFeedbackSuccess | import('../../../shared/types/feedback').SubmitFeedbackFailure
    >>;
  };

  diagnostics: {
    rendererFatal: (payload: RendererDiagnosticPayload) => Promise<IPCResponse>;
  };

  documents: {
    readDoc(file: string): Promise<import('../../../shared/types/linkedDocument').LinkedDocument>;
  };

  chatTab: import('../../../shared/types/chatTab').ChatTabClient & {
    create(request: import('../../../shared/types/chatTab').ChatTabCreate): Promise<{ panelId: string }>;
    /** Switch to chat: moves a terminal agent tab into a chat tab, when the catalog says its agent can switch. */
    switch(panelId: string): Promise<import('../../../shared/types/chatTab').ChatTabSwitchResult>;
    /** What switching every terminal agent tab of a Session would do; changes nothing. */
    previewSessionSwitch(sessionId: string): Promise<import('../../../shared/types/chatTab').SessionChatSwitchPreview>;
    /** Switches the confirmed tabs of a Session one by one. */
    switchSession(sessionId: string, panelIds: string[]): Promise<import('../../../shared/types/chatTab').SessionChatSwitchResult>;
    keys(): Promise<import('../../../shared/types/chatTab').ChatTabKeyStatus>;
    setKey(agent: string, key: string | null): Promise<import('../../../shared/types/chatTab').ChatTabKeyStatus>;
    /** Settings > Agents: the ACP Registry's agents; `refresh` reads the index again instead of the cached copy. */
    registry(refresh?: boolean): Promise<import('../../../shared/types/agentRegistry').RegistryAgentList>;
    /** Installs the registry's current version. A binary with no checksum is refused (AGENT_REGISTRY_UNVERIFIED) until `allowUnverified`. */
    installAgent(id: string, options?: { allowUnverified?: boolean }): Promise<import('../../../shared/types/agentRegistry').RegistryAgentList>;
    removeAgent(id: string): Promise<import('../../../shared/types/agentRegistry').RegistryAgentList>;
    /** The Agent Farm profiles a Session can start with on this computer; Pane's plain ones are marked hidden. */
    profiles(): Promise<import('../../../shared/types/agentFarmProfiles').AgentFarmProfileList>;
  };

  paneChat: {
    getOrCreate: () => Promise<IPCResponse<PaneChatState<Session>>>;
    setAgent: (agent: PaneChatAgent) => Promise<IPCResponse<PaneChatState<Session>>>;
    /** Whether to offer Pane Chat now; see main/src/services/paneChatIntroOffer.ts. */
    introOffer: () => Promise<IPCResponse<{ eligible: boolean; openingPromptAtLaunch: boolean }>>;
  };

  sshHosts: {
    list: () => Promise<IPCResponse<SshHostList>>;
    open: (alias: string, newTab: boolean) => Promise<IPCResponse<SshHostOpenResult>>;
  };

  orchestrationSessions: {
    runtimes: () => Promise<IPCResponse<SessionRuntimes>>;
    /** Summary records (T-127): read a Session's activity log and profile with `get`. */
    list: () => Promise<IPCResponse<OrchestrationSessionListResult<OrchestrationSessionSummary>>>;
    select: (selector: OrchestrationSessionSelector) => Promise<IPCResponse<OrchestrationSessionListResult<OrchestrationSessionSummary>>>;
    create: (input: OrchestrationSessionCreateInput) => Promise<IPCResponse<OrchestrationSessionView<Session>>>;
    get: (selector: OrchestrationSessionSelector) => Promise<IPCResponse<OrchestrationSessionView<Session>>>;
    /** Reads a Session to show it, changing nothing and starting no agent (T-87). */
    peek?: (selector: OrchestrationSessionSelector) => Promise<IPCResponse<OrchestrationSessionOpenResult<Session>>>;
    /** `get`, its tabs, layout and chat in one call; starts the chat's agent, and with `select` saves the selection. */
    open?: (selector: OrchestrationSessionSelector, options?: OrchestrationSessionOpenOptions) => Promise<IPCResponse<OrchestrationSessionOpenResult<Session>>>;
    update: (selector: OrchestrationSessionSelector, input: OrchestrationSessionUpdateInput) => Promise<IPCResponse<OrchestrationSessionRecord>>;
    /** Saves the order of the listed Sessions among the places they hold; leaves every Session record unchanged. */
    reorder: (sessionIds: string[]) => Promise<IPCResponse<OrchestrationSessionListResult<OrchestrationSessionSummary>>>;
    setAgent: (selector: OrchestrationSessionSelector, agent: PaneChatAgent) => Promise<IPCResponse<OrchestrationSessionView<Session>>>;
    /** Switch profile (T-63): runs `request.ref` from the agent's next start, after its current reply; refused when `request.expect` no longer holds. */
    switchProfile: (selector: OrchestrationSessionSelector, request: import('../../../shared/types/orchestrationSession').OrchestrationSessionProfileSwitchRequest) => Promise<IPCResponse<import('../../../shared/types/orchestrationSession').OrchestrationSessionProfileSwitch>>;
    /** Reload profile (T-63): takes the profile's saved files at the agent's next start, keeping the conversation. */
    reloadProfile: (selector: OrchestrationSessionSelector, request?: import('../../../shared/types/orchestrationSession').OrchestrationSessionProfileReloadRequest) => Promise<IPCResponse<OrchestrationSessionRecord>>;
    associate: (selector: OrchestrationSessionSelector, association: OrchestrationAssociationInput) => Promise<IPCResponse<OrchestrationSessionRecord>>;
    detach: (selector: OrchestrationSessionSelector, paneId?: string) => Promise<IPCResponse<OrchestrationSessionRecord>>;
    overview: (selector: OrchestrationSessionSelector) => Promise<IPCResponse<OrchestrationSessionOverview>>;
    /** Every open Session's live activity; absent on an older host. */
    activityList?: () => Promise<IPCResponse<SessionActivity[]>>;
    archivePreview: (selector: OrchestrationSessionSelector) => Promise<IPCResponse<OrchestrationSessionArchivePreview>>;
    archive: (selector: OrchestrationSessionSelector, selection: OrchestrationSessionArchiveSelection) => Promise<IPCResponse<OrchestrationSessionArchiveResult>>;
    /** Snooze until an instant (ms); absent on an older host. */
    snooze?: (selector: OrchestrationSessionSelector, request: { until: number; message?: string }) => Promise<IPCResponse<OrchestrationSessionRecord>>;
    wake?: (selector: OrchestrationSessionSelector) => Promise<IPCResponse<OrchestrationSessionRecord>>;
    /** Triggers: add (no id) or save one, delete it, run it now; absent on an older host. */
    saveTrigger?: (selector: OrchestrationSessionSelector, input: SessionTriggerInput & { id?: string }) => Promise<IPCResponse<OrchestrationSessionRecord>>;
    /** A repeating trigger's cron in words and its next runs, or why it is refused. */
    previewSchedule: (cron: string) => Promise<IPCResponse<LoopSchedulePreview>>;
    deleteTrigger?: (selector: OrchestrationSessionSelector, id: string) => Promise<IPCResponse<OrchestrationSessionRecord>>;
    runTrigger?: (selector: OrchestrationSessionSelector, id: string) => Promise<IPCResponse<OrchestrationSessionRecord>>;
    seeTrigger?: (selector: OrchestrationSessionSelector, id: string) => Promise<IPCResponse<OrchestrationSessionRecord>>;
  };

  /** Session Groups; absent on an older host. */
  sessionGroups?: {
    list: () => Promise<IPCResponse<SessionGroup[]>>;
    create: (input: SessionGroupInput) => Promise<IPCResponse<SessionGroup>>;
    update: (group: string, input: SessionGroupInput) => Promise<IPCResponse<SessionGroup>>;
    delete: (group: string) => Promise<IPCResponse<{ group: SessionGroup; sessionIds: string[] }>>;
    reorder: (ids: string[]) => Promise<IPCResponse<SessionGroup[]>>;
    assign: (sessionIds: string[], group: string | null, yes?: PaneCloudAsk[]) => Promise<IPCResponse<{ group: SessionGroup | null; sessionIds: string[] }>>;
  };

  /** Pane Cloud; absent on an older host. */
  paneCloud?: {
    state: (refresh?: boolean) => Promise<IPCResponse<PaneCloudState>>;
    change: (change: PaneCloudChange, yes?: PaneCloudAsk[]) => Promise<IPCResponse<string[]>>;
    signIn: () => Promise<IPCResponse<PaneCloudState>>;
    signOut: () => Promise<IPCResponse<PaneCloudState>>;
    deleteSaved: (sessions: string[], organization: string) => Promise<IPCResponse<string[]>>;
    /** Reading what an organization saved, through this computer's sign-in. */
    sessions: (request: SavedSessionsRequest) => Promise<IPCResponse<SavedSessions>>;
    search: (request: SavedSearchRequest) => Promise<IPCResponse<SavedSearch>>;
    session: (request: SavedSessionRequest) => Promise<IPCResponse<SavedSessionDetail>>;
    messages: (request: SavedMessagesRequest) => Promise<IPCResponse<SavedMessages>>;
    file: (request: SavedFileRequest) => Promise<IPCResponse<SavedFileContent>>;
  };

  // Claude and ChatGPT accounts: names, defaults and what each vendor's tool says; never a login.
  accounts?: {
    list: () => Promise<IPCResponse<AgentAccount[]>>;
    status: (id: AccountId) => Promise<IPCResponse<AgentAccountStatus>>;
    add: (vendor: AccountVendor, name: string) => Promise<IPCResponse<{ id: AccountId }>>;
    rename: (id: AccountId, name: string) => Promise<IPCResponse<{ id: AccountId }>>;
    remove: (id: AccountId) => Promise<IPCResponse<{ id: AccountId }>>;
    setDefault: (id: AccountId) => Promise<IPCResponse<{ id: AccountId }>>;
    signIn: (id: AccountId, paneId?: string) => Promise<IPCResponse<{ paneId: string; panelId: string }>>;
    startSignIn: (id: AccountId, elsewhere: boolean) => Promise<IPCResponse<AccountSignIn>>;
    readSignIn: (run: string, from: number) => Promise<IPCResponse<AccountSignIn>>;
    typeInSignIn: (run: string, data: string) => Promise<IPCResponse<object>>;
    stopSignIn: (run: string, keep?: boolean) => Promise<IPCResponse<object>>;
    forTab: (panelId: string) => Promise<IPCResponse<{ id?: AccountId }>>;
    leftBehind: (id: AccountId, sessionId?: string) => Promise<IPCResponse<AccountId[]>>;
  };

  // Token usage, cost and rate-limit reporting
  usage: {
    getReport: (request?: UsageReportRequest) => Promise<IPCResponse<UsageReport>>;
    getStatus: () => Promise<IPCResponse<UsageIndexStatus>>;
    rescan: () => Promise<IPCResponse<UsageIndexStatus>>;
  };

  // Bring sessions from other agent tools into Pane
  sessionImport: {
    scan: () => Promise<SessionImportScan>;
    run: (keys: string[]) => Promise<SessionImportRunResult>;
    progress: () => Promise<SessionImportProgress>;
  };

  // Leaderboard opt-in and submission
  leaderboard: {
    getStatus: () => Promise<IPCResponse<LeaderboardStatus>>;
    join: () => Promise<IPCResponse<LeaderboardSubmitResult>>;
    leave: () => Promise<IPCResponse>;
    sendNow: () => Promise<IPCResponse<LeaderboardSubmitResult>>;
    fetch: (window?: LeaderboardWindow) => Promise<IPCResponse<LeaderboardResponse>>;
  };

  // Image export (save-to-file / OS share sheet)
  export: {
    saveImage: (data: string, defaultFilename: string) => Promise<IPCResponse<{ filePath: string } | null>>;
    shareImage: (data: string, filename: string) => Promise<IPCResponse<{ method: 'share' | 'clipboard' }>>;
  };

  // Settings › Import & Export: always this computer's setup
  setup: {
    summary: () => Promise<IPCResponse<SetupExportSummary>>;
    /** Opens a save dialog; null when the person cancels. */
    export: (sections: SetupSectionId[]) => Promise<IPCResponse<SetupExportResult | null>>;
    /** Opens a file dialog and previews the chosen file; null when the person cancels. */
    chooseImport: () => Promise<IPCResponse<SetupImportPreview | null>>;
    /** Recomputes a preview against the current setup. */
    preview: (file: SetupFile, fileName: string) => Promise<IPCResponse<SetupImportPreview>>;
  };

  // To-dos (D-409)
  todos: {
    snapshot: () => Promise<IPCResponse<TodosSnapshot>>;
    detail: (number: number) => Promise<IPCResponse<TodoDetail>>;
    create: (input: TodoCreateInput) => Promise<IPCResponse<TodoRecord>>;
    act: (action: TodoAction) => Promise<IPCResponse<TodoActionResult>>;
  };
  // Agent-to-agent messages (T-104): one tab's messages, sent and received, newest first (docs/AGENT_MESSAGES.md)
  agentMessages: {
    /** Newest first, at most 200 (or `limit`); `before` (the oldest ref you have, "M-12") reads the page older than it. */
    forPanel: (panelId: string, page?: { before?: string | number; limit?: number }) => Promise<IPCResponse<AgentMessageRecord[]>>;
  };
  // Mission Control — every agent pane across all sessions
  missionControl: {
    listAgents: (options?: { includeArchived?: boolean }) => Promise<IPCResponse<MissionControlAgentPanel[]>>;
    snapshots: (request: MissionControlSnapshotRequest) => Promise<IPCResponse<MissionControlSnapshotResult>>;
  };

  // Session management
  sessions: {
    getAll: () => Promise<IPCResponse>;
    getAllWithProjects: () => Promise<IPCResponse>;
    getArchivedWithProjects: () => Promise<IPCResponse>;
    restore: (sessionId: string) => Promise<IPCResponse>;
    get: (sessionId: string) => Promise<IPCResponse>;
    create: (request: CreateSessionRequest) => Promise<IPCResponse>;
    delete: (sessionId: string, options?: { checked?: boolean }) => Promise<IPCResponse>;
    permanentDelete: (sessionId: string) => Promise<IPCResponse>;
    permanentDeleteArchived: () => Promise<IPCResponse<{ deletedCount: number }>>;
    sendInput: (sessionId: string, input: string) => Promise<IPCResponse>;
    continue: (sessionId: string, prompt?: string, model?: string) => Promise<IPCResponse>;
    getOutput: (sessionId: string, limit?: number) => Promise<IPCResponse>;
    getJsonMessages: (sessionId: string) => Promise<IPCResponse>;
    getStatistics: (sessionId: string) => Promise<IPCResponse>;
    getConversation: (sessionId: string) => Promise<IPCResponse>;
    getConversationMessages: (sessionId: string) => Promise<IPCResponse>;
    getConversationMessageCount: (sessionId: string) => Promise<IPCResponse<number>>;
    generateCompactedContext: (sessionId: string) => Promise<IPCResponse>;
    markViewed: (sessionId: string) => Promise<IPCResponse>;
    stop: (sessionId: string) => Promise<IPCResponse>;
    
    // Execution and Git operations
    getExecutions: (sessionId: string) => Promise<IPCResponse>;
    getExecutionDiff: (sessionId: string, executionId: string) => Promise<IPCResponse>;
    gitCommit: (sessionId: string, message: string) => Promise<IPCResponse>;
    gitDiff: (sessionId: string) => Promise<IPCResponse>;
    getDiffManifest: (sessionId: string, scope: DiffScope) => Promise<IPCResponse<DiffManifest>>;
    getFileDiff: (sessionId: string, scope: DiffScope, request: FileDiffRequest) => Promise<IPCResponse<FileDiffResult>>;

    // Script operations
    hasRunScript: (sessionId: string) => Promise<IPCResponse>;
    runScript: (sessionId: string) => Promise<IPCResponse>;
    stopScript: (sessionId?: string) => Promise<IPCResponse>;
    runTerminalCommand: (sessionId: string, command: string) => Promise<IPCResponse>;
    sendTerminalInput: (sessionId: string, data: string) => Promise<IPCResponse>;
    preCreateTerminal: (sessionId: string) => Promise<IPCResponse>;
    resizeTerminal: (sessionId: string, cols: number, rows: number) => Promise<IPCResponse>;
    
    // Prompt operations
    getPrompts: (sessionId: string) => Promise<IPCResponse>;
    
    // Git merge operations
    mergeMainToWorktree: (sessionId: string) => Promise<IPCResponse>;
    mergeWorktreeToMain: (sessionId: string) => Promise<IPCResponse>;
    
    // Git rebase operations
    rebaseMainIntoWorktree: (sessionId: string) => Promise<IPCResponse>;
    abortRebaseAndUseClaude: (sessionId: string) => Promise<IPCResponse>;
    squashAndRebaseToMain: (sessionId: string, commitMessage: string) => Promise<IPCResponse>;
    rebaseToMain: (sessionId: string) => Promise<IPCResponse>;
    hasChangesToRebase: (sessionId: string) => Promise<IPCResponse>;
    getGitCommands: (sessionId: string) => Promise<IPCResponse>;
    generateName: (prompt: string) => Promise<IPCResponse>;
    rename: (sessionId: string, newName: string) => Promise<IPCResponse>;
    toggleFavorite: (sessionId: string) => Promise<IPCResponse>;

    // Main repo session
    getOrCreateMainRepoSession: (projectId: number) => Promise<IPCResponse>;

    // Git pull/push operations
    gitPull: (sessionId: string) => Promise<IPCResponse>;
    gitPush: (sessionId: string) => Promise<IPCResponse>;
    gitFetch: (sessionId: string) => Promise<IPCResponse>;
    gitStash: (sessionId: string, message?: string) => Promise<IPCResponse>;
    gitStashPop: (sessionId: string) => Promise<IPCResponse>;
    gitSoftReset: (sessionId: string) => Promise<IPCResponse>;
    gitStageAndCommit: (sessionId: string, message: string) => Promise<IPCResponse>;
    hasStash: (sessionId: string) => Promise<IPCResponse>;
    setUpstream: (sessionId: string, remoteBranch: string) => Promise<IPCResponse>;
    getUpstream: (sessionId: string) => Promise<IPCResponse>;
    getRemoteBranches: (sessionId: string) => Promise<IPCResponse>;
    getGitStatus: (sessionId: string, nonBlocking?: boolean, isInitialLoad?: boolean) => Promise<IPCResponse>;
    getLastCommits: (sessionId: string, count: number) => Promise<IPCResponse>;
    getGitGraph: (sessionId: string) => Promise<IPCResponse>;

    // IDE operations
    openIDE: (sessionId: string, ideKey?: string) => Promise<IPCResponse>;
    
    // Reorder operations
    reorder: (sessionOrders: Array<{ id: string; displayOrder: number }>) => Promise<IPCResponse>;
    /** Saves a project's Pane order on the host: the listed Panes trade the places they hold. */
    reorderInProject: (projectId: number, paneIds: string[]) => Promise<IPCResponse<{ moved: string[] }>>;
    /** Sort, once: re-sorts every project's Panes on the host and sets where new Panes land. */
    sortPanes: (order: 'newest' | 'oldest') => Promise<IPCResponse<{ moved: string[] }>>;
    getPaneOrder: () => Promise<IPCResponse<import('../../../shared/utils/paneOrder').PaneOrderSettings>>;
    
    // Image operations
    saveImages: (sessionId: string, images: Array<{ name: string; dataUrl: string; type: string }>) => Promise<string[]>;
    
    // Log operations
    getLogs: (sessionId: string) => Promise<IPCResponse>;
    clearLogs: (sessionId: string) => Promise<IPCResponse>;
    
    // Large text operations
    saveLargeText: (sessionId: string, text: string) => Promise<string>;

    // Resume session operations
    getResumable: () => Promise<IPCResponse<ResumableSession[]>>;
    resumeInterrupted: (sessionIds: string[]) => Promise<IPCResponse>;
    dismissInterrupted: (sessionIds: string[]) => Promise<IPCResponse>;
  };

  // Project management
  projects: {
    getAll: () => Promise<IPCResponse>;
    getActive: () => Promise<IPCResponse>;
    create: (projectData: Omit<Project, 'id' | 'created_at' | 'updated_at'>) => Promise<IPCResponse>;
    activate: (projectId: string) => Promise<IPCResponse>;
    update: (projectId: string, updates: Partial<Project>) => Promise<IPCResponse>;
    delete: (projectId: string) => Promise<IPCResponse>;
    detectBranch: (path: string) => Promise<IPCResponse<string>>;
    reorder: (projectOrders: Array<{ id: number; displayOrder: number }>) => Promise<IPCResponse>;
    listBranches: (projectId: string) => Promise<IPCResponse>;
    refreshGitStatus: (projectId: number) => Promise<IPCResponse>;
    runScript: (projectId: number) => Promise<IPCResponse>;
    getRunningScript: () => Promise<IPCResponse>;
    stopScript: (projectId?: number) => Promise<IPCResponse>;
    /** Detect pane.json / conductor.json / .gitpod.yml / devcontainer.json at project root. Used by ProjectSettings for "From X" badges. */
    detectConfig: (projectId: string) => Promise<IPCResponse<DetectedProjectConfig | null>>;
    /** Resolve which run script to execute for a session (DB > config files > scripts/pane-run-script.js). Used by PanelTabBar Play button. */
    resolveRunScript: (sessionId: string) => Promise<IPCResponse<{ command: string; source: string } | null>>;
    /** The project's environment variables. Keychain variables carry only their item reference, never the value. */
    getEnvVars: (projectId: number) => Promise<IPCResponse<ProjectEnvVar[]>>;
    /** Replace the project's environment variables. A typed secret is stored in the keychain and dropped. */
    setEnvVars: (projectId: number, variables: ProjectEnvVarInput[]) => Promise<IPCResponse<ProjectEnvVar[]>>;
  };

  // Git operations
  git: {
    detectBranch: (path: string) => Promise<IPCResponse<string>>;
    cancelStatusForProject: (projectId: number) => Promise<{ success: boolean; error?: string }>;
    executeProject: (projectId: number, args: string[]) => Promise<IPCResponse>;
    cloneRepo: (url: string, destDir: string) => Promise<IPCResponse<{ clonedPath: string; repoName: string }>>;
  };

  // Folders
  folders: {
    getByProject: (projectId: number) => Promise<IPCResponse>;
    create: (name: string, projectId: number, parentFolderId?: string | null) => Promise<IPCResponse>;
    update: (folderId: string, updates: { name?: string; display_order?: number; parent_folder_id?: string | null }) => Promise<IPCResponse>;
    delete: (folderId: string) => Promise<IPCResponse>;
    reorder: (projectId: number, folderOrders: Array<{ id: string; displayOrder: number }>) => Promise<IPCResponse>;
    moveSession: (sessionId: string, folderId: string | null) => Promise<IPCResponse>;
    move: (folderId: string, parentFolderId: string | null) => Promise<IPCResponse>;
  };

  // Configuration
  config: {
    get: () => Promise<IPCResponse<AppConfig>>;
    update: (updates: UpdateConfigRequest) => Promise<IPCResponse<AppConfig>>;
    getSessionPreferences: () => Promise<IPCResponse>;
    updateSessionPreferences: (preferences: SessionCreationPreferences) => Promise<IPCResponse>;
    getMonospaceFonts: () => Promise<IPCResponse>;
    chooseApnsKey: () => Promise<IPCResponse<{ privateKey: string; keyId: string | null } | null>>;
    checkDeepgramKey: (key: string) => Promise<VoiceKeyCheck>;
  };

  remoteDaemon: {
    /** `phases`: how long each part of the restoration took, for main's log. */
    restoreComplete: (restoreId: number, error?: string, phases?: RestorePhase[]) => Promise<void>;
    restoreReady?: () => void;
    getConfig: () => Promise<IPCResponse<RemoteDaemonConfig>>;
    getConnectionState: () => Promise<IPCResponse<RemotePaneConnectionState>>;
    getHostState: () => Promise<IPCResponse<RemoteDaemonHostRuntimeState>>;
    setupHost: (input: RemoteHostSetupRequest) => Promise<IPCResponse<RemoteHostSetupResult>>;
    getInteractiveSetupCommand: (input: RemoteHostSetupRequest) => Promise<IPCResponse<RemoteHostSetupTerminalCommandResult>>;
    getInteractiveClientSetupCommand: () => Promise<IPCResponse<RemoteHostSetupTerminalCommandResult>>;
    createConnectionPair: (input: { label: string; baseUrl: string }) => Promise<IPCResponse<RemoteDaemonConnectionPair>>;
    createHostConnectionCode: (input?: { label?: string }) => Promise<IPCResponse<RemoteHostConnectionCodeResult>>;
    updateHostConfig: (updates: Partial<RemoteDaemonHostConfig>) => Promise<IPCResponse<RemoteDaemonHostConfig>>;
    clearHostAccess: () => Promise<IPCResponse<RemoteDaemonConfig['host']>>;
    disconnectHostClients: (clientIds?: string[]) => Promise<IPCResponse<{ disconnectedCount: number }>>;
    upsertClientRecord: (record: RemoteDaemonClientRecord) => Promise<IPCResponse<RemoteDaemonClientRecord[]>>;
    deleteClientRecord: (clientId: string) => Promise<IPCResponse<RemoteDaemonClientRecord[]>>;
    upsertConnectionProfile: (profile: RemotePaneConnectionProfile) => Promise<IPCResponse<RemotePaneConnectionProfile[]>>;
    importConnectionCode: (code: string, options?: { connect?: boolean }) => Promise<IPCResponse<RemoteDaemonImportResult>>;
    deleteConnectionProfile: (profileId: string) => Promise<IPCResponse<RemoteDaemonClientSettings>>;
    updateClientState: (updates: Partial<Pick<RemoteDaemonClientSettings, 'activeProfileId' | 'mode'>>) => Promise<IPCResponse<RemoteDaemonClientSettings>>;
    getWorkspaceAccess: () => Promise<IPCResponse<WorkspaceAccessSummary>>;
    updateWorkspaceAccess: (update: WorkspaceAccessUpdate) => Promise<IPCResponse<WorkspaceAccessSummary>>;
    listTailnetMachines: () => Promise<IPCResponse<TailnetMachineList>>;
    getGlasses: () => Promise<IPCResponse<GlassesAccessState>>;
    revokeGlasses: (id: string) => Promise<IPCResponse<GlassesAccessState>>;
    revokeGlassesEverywhere: (phoneId: string) => Promise<IPCResponse<GlassesRevokeEverywhereResult>>;
    setGlassesOrigin: (update: { origin: string; allowed: boolean }) => Promise<IPCResponse<GlassesAccessState>>;
    saveTailnetMachine: (input: { name: string; password?: string }) => Promise<IPCResponse<RemotePaneConnectionProfile>>;
    runCheckFix: (checkId: number, stage: RemoteConnectionCheckStage) => Promise<IPCResponse<RemotePaneConnectionState>>;
    /** Stops a switch to `computerId` still checking that machine; the window stays where it is. */
    cancelSwitch: (computerId: string) => Promise<IPCResponse<{ cancelled: boolean; outcome?: 'cancelled' | 'committed' | 'nothing' }>>;
    onSetupProgress: (callback: (progress: RemoteHostSetupProgress) => void) => () => void;
    onConnectionStateChanged: (callback: (state: RemotePaneConnectionState) => void) => () => void;
    onHostStateChanged: (callback: (state: RemoteDaemonHostRuntimeState) => void) => () => void;
  };

  // Prompts
  prompts: {
    getAll: () => Promise<IPCResponse>;
    getByPromptId: (promptId: string) => Promise<IPCResponse>;
  };

  // File operations
  file: {
    listProject: (projectId: number, path?: string) => Promise<IPCResponse>;
    readProject: (projectId: number, filePath: string) => Promise<IPCResponse>;
    writeProject: (projectId: number, filePath: string, content: string) => Promise<IPCResponse>;
  };

  // Dialog
  dialog: {
    openFile: (options?: Electron.OpenDialogOptions) => Promise<IPCResponse<string | null>>;
    openDirectory: (options?: Electron.OpenDialogOptions) => Promise<IPCResponse<string | null>>;
  };

  // Permissions
  permissions: {
    respond: (requestId: string, response: PanePermissionResponse) => Promise<IPCResponse>;
    getPending: () => Promise<IPCResponse<PanePermissionRequest[]>>;
  };

  // Dashboard
  dashboard: {
    getProjectStatus: (projectId: number) => Promise<IPCResponse<ProjectDashboardData>>;
    getProjectStatusProgressive: (projectId: number) => Promise<IPCResponse<ProjectDashboardData>>;
    onUpdate: (callback: (data: ProjectDashboardUpdateEvent) => void) => () => void;
    onSessionUpdate: (callback: (data: ProjectDashboardSessionUpdateEvent) => void) => () => void;
  };

  // UI State management
  uiState: {
    getExpanded: () => Promise<IPCResponse<{
      expandedProjects: number[];
      expandedFolders: string[];
      sessionSortAscending: boolean;
      pinnedSectionExpanded: boolean;
      repositoriesSectionExpanded: boolean;
      sshHostsSectionExpanded: boolean;
      sessionsSectionExpanded: boolean;
      /** Absent from a Pane too old for it. */
      inGroupsSectionExpanded?: boolean;
      expandedSessions: string[];
      archivedSectionExpanded: boolean;
      expandedArchivedProjects: number[];
    }>>;
    saveExpanded: (projectIds: number[], folderIds: string[]) => Promise<IPCResponse>;
    saveExpandedProjects: (projectIds: number[]) => Promise<IPCResponse>;
    saveExpandedFolders: (folderIds: string[]) => Promise<IPCResponse>;
    saveSessionSortAscending: (ascending: boolean) => Promise<IPCResponse>;
    saveSidebarSectionExpanded: (section: 'pinned' | 'repositories' | 'sshHosts' | 'sessions' | 'inGroups' | 'archived', expanded: boolean) => Promise<IPCResponse>;
    saveExpandedSessions: (sessionIds: string[]) => Promise<IPCResponse>;
    saveExpandedArchivedProjects: (projectIds: number[]) => Promise<IPCResponse>;
    getNavigationMemory: (hostId: string | null) => Promise<IPCResponse<HostNavigationMemory | null>>;
    saveNavigationMemory: (hostId: string | null, memory: HostNavigationMemory) => Promise<IPCResponse>;
    getLaunchChat: () => Promise<IPCResponse<LaunchChat | null>>;
    getSessionWorkspaceLayout: (hostId: string | null) => Promise<IPCResponse<SessionWorkspaceLayout | null>>;
    saveSessionWorkspaceLayout: (hostId: string | null, layout: SessionWorkspaceLayout | null) => Promise<IPCResponse>;
    getPaneLayout: (hostId: string | null, paneId: string) => Promise<IPCResponse<SessionPanelLayout | null>>;
    savePaneLayout: (hostId: string | null, paneId: string, layout: SessionPanelLayout | null) => Promise<IPCResponse>;
  };

  // Event listeners for real-time updates
  events: {
    /** Config changed in main (Settings, another window, or a hand edit of config.json). */
    onConfigUpdated: (callback: (config: AppConfig) => void) => () => void;
    onPermissionRequest: (callback: (request: PanePermissionRequest) => void) => () => void;
    onPermissionResolved: (callback: (event: PanePermissionResolvedEvent) => void) => () => void;
    onSessionCreationFailed: (callback: (failure: { name: string; error: string }) => void) => () => void;
    onSessionCreated: (callback: (session: Session) => void) => () => void;
    onSessionUpdated: (callback: (session: Session) => void) => () => void;
    onSessionGroupsChanged?: (callback: () => void) => () => void;
    onPaneCloudChanged?: (callback: () => void) => () => void;
    onAccountsChanged?: (callback: () => void) => () => void;
    onTodosChanged: (callback: () => void) => () => void;
    onAgentMessagesChanged: (callback: () => void) => () => void;
    onPaneFocusRequested: (callback: (data: RunpanePaneFocusRequestedEvent) => void) => () => void;
    onArchiveProgress: (callback: (progress: ArchiveProgressSnapshot) => void) => () => void;
    onListeningPortsChanged: (callback: (snapshot: ListeningPortsSnapshot) => void) => () => void;
    onRelayStatusChanged: (callback: (status: RelayStatus) => void) => () => void;
    onRelayPaired: (callback: (event: RelayPairedEvent) => void) => () => void;
    onRelayLinkOpened: (callback: (event: RelayLinkOpenedEvent) => void) => () => void;
    /** A `pane://new` link asks the person to start an agent; answer with `window.answerStartLink`. */
    onStartLinkRequest: (callback: (request: StartLinkRequest) => void) => () => void;
    onSshRouteProgress: (callback: (progress: { host: string; step: 'connecting' | 'checking-node' | 'installing' | 'starting' | 'linked' | 'failed'; message: string }) => void) => () => void;
    onPaneOpenLink: (callback: (target: PaneLinkTarget) => void) => () => void;
    /** A phone or another window saved settings on this host; refetch the config. */
    onRemoteSettingsChanged: (callback: () => void) => () => void;
    onSessionDeleted: (callback: (session: Pick<Session, 'id'>) => void) => () => void;
    onSessionsLoaded: (callback: (sessions: Session[]) => void) => () => void;
    onSessionOutput: (callback: (output: SessionOutput) => void) => () => void;
    onSessionLog: (callback: (data: { sessionId: string; entry: LogEntry }) => void) => () => void;
    onSessionLogsCleared: (callback: (data: { sessionId: string }) => void) => () => void;
    onSessionOutputAvailable: (callback: (info: { sessionId: string; hasNewOutput: boolean }) => void) => () => void;
    onOrchestrationSessionsChanged?: (callback: (change: { sessionId: string; kind: string; selectionChanged?: boolean }) => void) => () => void;
    onOrchestrationSessionActivity?: (callback: (activity: SessionActivity) => void) => () => void;
    onOrchestrationSessionsOverviewUpdated?: (callback: (change: { sessionId?: string; panelId?: string; state?: string }) => void) => () => void;
    onSessionFilesChanged?: (callback: (data: { sessionId: string; paths: string[] | null }) => void) => () => void;
    onGitStatusUpdated: (callback: (data: { sessionId: string; gitStatus: GitStatus }) => void) => () => void;
    onGitStatusLoading: (callback: (data: { sessionId: string }) => void) => () => void;
    onGitStatusLoadingBatch?: (callback: (sessionIds: string[]) => void) => () => void;
    onGitStatusUpdatedBatch?: (callback: (updates: Array<{ sessionId: string; status: GitStatus }>) => void) => () => void;
    
    // Project events
    onProjectUpdated: (callback: (project: Project) => void) => () => void;
    onProjectListChanged?: (callback: () => void) => () => void;
    
    // Folder events
    onFolderCreated: (callback: (folder: Folder) => void) => () => void;
    onFolderUpdated: (callback: (folder: Folder) => void) => () => void;
    onFolderDeleted: (callback: (folderId: string) => void) => () => void;
    
    // Panel events
    onPanelActivationRequested: (callback: (request: PanelActivationRequest) => void) => () => void;
    onPanelCreated: (callback: (panel: ToolPanel) => void) => () => void;
    onPanelUpdated: (callback: (panel: ToolPanel) => void) => () => void;
    onPanelDeleted: (callback: (data: { panelId: string; sessionId: string }) => void) => () => void;
    onPanelActivityStatus: (callback: (data: { panelId: string; sessionId: string; status: 'active' | 'idle'; lastActivityAt?: string }) => void) => () => void;
    onPanelAgentStatus: (callback: (data: PanelAgentStatusEvent) => void) => () => void;
    onPanelPromptAdded: (callback: (data: { panelId: string; content: string }) => void) => () => void;
    onPanelResponseAdded: (callback: (data: { panelId: string; content: string }) => void) => () => void;
    
    onTerminalOutput: (callback: (output: import('../../../shared/types/panels').TerminalOutputEvent) => void) => () => void;
    onTerminalCliReady: (callback: (data: { panelId: string }) => void) => () => void;
    /** The panel's terminal started a new process in place (a failed Switch to chat, Resume); its view should redraw. */
    onTerminalRelaunched: (callback: (data: { sessionId: string; panelId: string }) => void) => () => void;
    /** The terminal's size changed, or the screen that sets it did. */
    onTerminalSize: (callback: (size: import('../../../shared/types/terminalSize').TerminalSizeEvent) => void) => () => void;
    onTerminalExited: (callback: (data: { sessionId: string; panelId: string; exitCode: number; signal: number | null }) => void) => () => void;
    onTerminalAlternateScreen: (callback: (data: { panelId: string; active: boolean }) => void) => () => void;
    /**
     * Fired when a terminal panel is spawned via the ptyHost UtilityProcess.
     * Carries the host-allocated `ptyId` so TerminalPanel.tsx can ack
     * flow-control bytes over `electronAPI.ptyHost.ack` when `usePtyHost` is on.
     * Re-fires on auto-reattach after a supervisor restart with a new ptyId.
     */
    onTerminalPtyReady: (callback: (data: { sessionId: string; panelId: string; ptyId: string }) => void) => () => void;
    onMainLog: (callback: (level: string, message: string) => void) => () => void;
    onVersionUpdateAvailable: (callback: (versionInfo: VersionUpdateInfo) => void) => () => void;
    
    // Auto-updater events
    onUpdaterCheckingForUpdate: (callback: () => void) => () => void;
    onUpdaterUpdateAvailable: (callback: (info: { version: string; releaseDate: string; releaseName?: string; releaseNotes?: string }) => void) => () => void;
    onUpdaterUpdateNotAvailable: (callback: (info: { version: string }) => void) => () => void;
    onUpdaterDownloadProgress: (callback: (progressInfo: { bytesPerSecond: number; percent: number; transferred: number; total: number }) => void) => () => void;
    onUpdaterUpdateDownloaded: (callback: (info: { version: string; files: string[]; path: string; sha512: string; releaseDate: string }) => void) => () => void;
    onRestartToUpdateState: (callback: (state: import('../../../shared/types/updater').RestartToUpdateState) => void) => () => void;
    onUpdaterError: (callback: (error: Error) => void) => () => void;
    
    // Process management events
    onZombieProcessesDetected: (callback: (data: { sessionId?: string | null; pids?: number[]; message: string }) => void) => () => void;

    // Window focus state from BrowserWindow (more reliable than document.hasFocus())
    onAppMenuAction: (callback: (action: 'open-about' | 'open-settings') => void) => () => void;
    onWindowFocusChanged: (callback: (focused: boolean) => void) => () => void;
    /**
     * `machineId`: the machine a host restore is for. `repeat`: a host restore again for the host
     * the window was just reset to; what it holds is already that host's (D-658).
     */
    onRemoteDaemonResyncRequested: (callback: (event: { hostChanged: boolean; restoreId?: number; repeat?: boolean; machineId?: string }) => void) => () => void;

    // Spotlight events
    onSpotlightStatusChanged?: (callback: (data: { sessionId: string; projectId: number; active: boolean }) => void) => () => void;
    onSpotlightSyncError?: (callback: (data: { sessionId: string; projectId: number; error: string }) => void) => () => void;
    onSpotlightTamperDetected?: (callback: (data: { sessionId: string; projectId: number; message: string }) => void) => () => void;

    // Terminal font config events
    onTerminalFontUpdated: (callback: (data: { terminalFontFamily: string; terminalFontSize: number }) => void) => () => void;
    onNativeAppearanceUpdated: (callback: (data: { prefersDark: boolean }) => void) => () => void;
    onCustomThemeUpdated?: (callback: (state: import('../../../shared/types/customTheme').CustomThemeState) => void) => () => void;

    removeAllListeners: (channel: string) => void;
  };

  // Panel operations
  panels: {
    getSessionPanels: (sessionId: string) => Promise<IPCResponse<ToolPanel[]>>;
    createPanel: (sessionId: string, type: string, name: string, config?: CreatePanelRequest['initialState'], metadata?: CreatePanelRequest['metadata']) => Promise<IPCResponse<ToolPanel>>;
    deletePanel: (panelId: string) => Promise<IPCResponse>;
    renamePanel: (panelId: string, name: string) => Promise<IPCResponse>;
    setActivePanel: (sessionId: string, panelId: string) => Promise<IPCResponse>;
    sendInput: (panelId: string, input: string, images?: Array<{ name: string; dataUrl: string; type: string }>) => Promise<IPCResponse>;
    getOutput: (panelId: string, limit?: number) => Promise<IPCResponse>;
    getConversationMessages: (panelId: string) => Promise<IPCResponse>;
    getJsonMessages: (panelId: string) => Promise<IPCResponse>;
    getPrompts: (panelId: string) => Promise<IPCResponse>;
    continue: (panelId: string, input: string, model?: string) => Promise<IPCResponse>;
    stop: (panelId: string) => Promise<IPCResponse>;
    resizeTerminal: (panelId: string, cols: number, rows: number) => Promise<IPCResponse>;
    sendTerminalInput: (panelId: string, data: string) => Promise<IPCResponse>;
  };

  // Logs panel operations
  logs: {
    runScript: (sessionId: string, command: string, cwd: string) => Promise<IPCResponse>;
    stopScript: (panelId: string) => Promise<IPCResponse>;
    isRunning: (sessionId: string) => Promise<IPCResponse>;
  };

  // Debug utilities
  debug: {
    getTableStructure: (tableName: 'folders' | 'sessions') => Promise<IPCResponse<{
      columns: Array<{
        cid: number;
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | number | boolean | null;
        pk: number;
      }>;
      foreignKeys: Array<{
        id: number;
        seq: number;
        table: string;
        from: string;
        to: string;
        on_update: string;
        on_delete: string;
        match: string;
      }>;
      indexes: Array<{
        name: string;
        tbl_name: string;
        sql: string;
      }>;
    }>>;
  };

  // Analytics tracking
  analytics: {
    getIdentity: () => Promise<IPCResponse<import('../../../shared/types/config').AnalyticsIdentity>>;
    onMainEvent: (callback: (event: { eventName: string; properties: import('../../../shared/validation/boundaryDecoder').JsonObject }) => void) => () => void;
    syncDistinctId: (distinctId: string) => void;
    redeemAttribution: () => Promise<IPCResponse<void>>;
  };

  // Onboarding
  onboarding: {
    detectEnvironment: () => Promise<IPCResponse<{ ghReady?: boolean }>>;
    getGitHubAuthCommand: () => Promise<IPCResponse<{ command: string; reason: 'login' | 'refresh' | 'install-gh' | 'ready' }>>;
    openGitHubAuthTerminal: () => Promise<IPCResponse<{
      command: string;
      reason: 'login' | 'refresh' | 'install-gh' | 'ready';
      copied: boolean;
      openedTerminal: boolean;
      platform: NodeJS.Platform;
    }>>;
    startGitHubAuthTerminal: (cols?: number, rows?: number) => Promise<IPCResponse<{
      terminalId: string;
      command: string;
      reason: 'login' | 'refresh' | 'install-gh' | 'ready';
      cols: number;
      rows: number;
    }>>;
    writeGitHubAuthTerminal: (terminalId: string, data: string) => Promise<IPCResponse>;
    resizeGitHubAuthTerminal: (terminalId: string, cols: number, rows: number) => Promise<IPCResponse>;
    killGitHubAuthTerminal: (terminalId: string) => Promise<IPCResponse>;
    onGitHubAuthTerminalOutput: (callback: (data: { terminalId: string; data: string }) => void) => () => void;
    onGitHubAuthTerminalExit: (callback: (data: { terminalId: string; exitCode: number; signal: number | null }) => void) => () => void;
    setupDefaultRepo: () => Promise<IPCResponse<import('../../../shared/types/onboarding').SampleRepoSetup>>;
    findRepos: () => Promise<IPCResponse<import('../../../shared/types/onboarding').HostRepos>>;
    findWslRepos: (distro: string) => Promise<IPCResponse<import('../../../shared/types/onboarding').WslRepos>>;
    checkFolder: (folder: string) => Promise<IPCResponse<{ name: string; path: string }>>;
    findAgents: () => Promise<IPCResponse<import('../../../shared/types/onboarding').FirstRunAgent[]>>;
    firstSteps: () => Promise<IPCResponse<import('../../../shared/types/onboarding').FirstStepsState>>;
    supportProject: () => Promise<IPCResponse>;
  };

  // Spotlight
  spotlight: {
    enable: (sessionId: string) => Promise<IPCResponse>;
    disable: (sessionId: string) => Promise<IPCResponse>;
    getStatus: (projectId: number) => Promise<IPCResponse>;
  };

  // Resource monitor
  resourceMonitor: {
    getSnapshot: () => Promise<IPCResponse>;
  };

  // Agent subscription usage
  agentUsage: {
    get: (force?: boolean) => Promise<IPCResponse<AgentUsageSnapshot>>;
  };

  // Desktop notifications: Dictate's handoff (Pane skips its own alert) and Settings' test
  notifications: {
    isHandedOff: () => Promise<boolean>;
    /** Shows a native test notification and reports whether the OS showed or blocked it. */
    test: () => Promise<TestNotificationResult>;
    openSettings: () => Promise<void>;
  };

  // Pane Notify: the queue's snapshot and the actions every surface sends back
  /** An approval's page with scripts on, walled off (D-680): register its HTML, get its pane-page:// address. */
  approvalPages?: {
    register: (html: string) => Promise<string>;
    release: (url: string) => Promise<void>;
  };
  notify: {
    getSnapshot: () => Promise<NotifySnapshot>;
    run: (command: NotifyCommand) => Promise<void>;
    onSnapshot: (callback: (snapshot: NotifySnapshot) => void) => () => void;
    /** A new question arrived and Sound is on; the main window plays the beep. */
    onChime: (callback: () => void) => () => void;
    /** Main asks the main window to show the Notify inbox or Settings → Notify. */
    onNavigate: (callback: (target: NotifyNavigateTarget) => void) => () => void;
    /** The round only: fit the window to its card. */
    resizeWindow: (size: NotifyWindowSize) => void;
  };

  /** The notice on this Mac while a phone shows its screen (screen.html only). */
  remoteScreenNotice?: {
    getState: () => Promise<RemoteScreenNoticeState | null>;
    onState: (callback: (state: RemoteScreenNoticeState) => void) => () => void;
    act: (action: RemoteScreenNoticeAction) => void;
  };

  /** Other computers' screens shown as tabs; absent in a browser. */
  computerScreens?: ComputerScreensApi;

  // Every machine the desktop knows, addressed by id: LOCAL_MACHINE_ID for this computer, else a saved profile id
  machines: {
    list: () => Promise<MachineState[]>;
    /** One of the machine's list reads, tagged with the machine; `data` is what that channel answers. */
    read: <Channel extends MachineReadChannel>(machineId: string, channel: Channel, args?: unknown[]) => Promise<{
      machineId: string;
      data: Channel extends keyof MachineReadAnswers ? MachineReadAnswers[Channel] : unknown;
    }>;
    /** One allowed command on the machine; anything else is refused. */
    run: (machineId: string, command: MachineCommand) => Promise<MachineResult>;
    /** Reconnects an offline saved machine now. */
    retry: (machineId: string) => Promise<void>;
    /** A saved machine's round trip over the route its connection is on; `ms` null when it is offline or does not answer. */
    latency: (machineId: string) => Promise<MachineLatency>;
    /** Every machine's list, Notify and permission events, resyncs and online/offline changes. */
    onEvent: (callback: (event: MachineConnectionsEvent) => void) => () => void;
  };

  /** The desktop mirror of the owner's other machines (T-116 PR 6), and the one remote chat this window shows. */
  machineMirror: {
    list: () => Promise<import('../../../shared/types/machineMirror').MachineMirrorListing[]>;
    session: (machineId: string, sessionId: string) => Promise<import('../../../shared/types/sessionSnapshot').SessionSnapshot | null>;
    onChanged: (callback: (change: { machineId: string }) => void) => () => void;
    followChat: (target: { machineId: string; panelId: string } | null) => void;
    onChatEvent: (callback: (event: import('../../../shared/types/machineMirror').MachineChatEvent) => void) => () => void;
  };

  // Window state queries (invoke, not event subscriptions)
  window: {
    consumeUncleanShutdown: () => Promise<boolean>;
    quitAndStopAgents: () => Promise<void>;
    isFocused: () => Promise<boolean>;
    /** Tells main whether the window is on screen, so Pane knows when nobody is looking. */
    reportVisibility: (visible: boolean) => void;
    /** Raises the window and opens a pane:// link, like one opened from the OS. */
    openPaneLink: (link: string) => Promise<void>;
    /** Answers a `pane:start-link-request`; main starts work only on `start: true` for the pending request. */
    answerStartLink: (answer: StartLinkAnswer) => Promise<void>;
    /** The start link waiting for an answer, or null; read on mount so a request sent earlier is shown. */
    pendingStartLink: () => Promise<StartLinkRequest | null>;
  };

  // ptyHost: typed wrapper over the per-window MessagePort installed by the
  // preload script. The raw port never crosses contextBridge — these
  // functions are the only surface. Terminal bytes arrive on
  // `events.onTerminalOutput`, not here.
  ptyHost: {
    /** Subscribe to PTY exit for a given ptyId. Returns unsubscribe. */
    onExit: (
      ptyId: string,
      cb: (exitCode: number | null, signal: number | null) => void,
    ) => () => void;
    /** Ack `bytes` bytes back over the port for flow-control bookkeeping. */
    ack: (ptyId: string, bytes: number) => void;
    /** Write `data` over the port without round-tripping through IPC invoke. */
    write: (ptyId: string, data: string) => void;
  };
}

// Additional electron interface for IPC event listeners
interface ElectronInterface {
  openExternal: (url: string) => Promise<IPCResponse>;
  // Generic invoke method. Daemon-owned channels route through the main-process
  // daemon bridge while adapter-only channels stay on direct Electron IPC.
  // oxlint-disable-next-line typescript/no-explicit-any -- Generic IPC bridge that returns different types based on channel
  invoke: (channel: string, ...args: unknown[]) => Promise<any>;
  // oxlint-disable-next-line typescript/no-explicit-any -- Generic IPC event callback that receives different argument types
  on: (channel: string, callback: (...args: any[]) => void) => void;
  // oxlint-disable-next-line typescript/no-explicit-any -- Generic IPC event callback that receives different argument types
  off: (channel: string, callback: (...args: any[]) => void) => void;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
    electron?: ElectronInterface;
  }
}

export {};
