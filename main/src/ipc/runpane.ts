import type { OrchestrationSessionManager } from '../services/orchestrationSessionManager';
import { bestSessionWhen, sessionWhenExact, SESSION_WHEN_HINT, type SessionWhenReading } from '../../../shared/utils/sessionWhen';
import { keptUnread } from '../../../shared/approvalTalk';
import { isKnownZone, isoInZone } from '../services/todos/snoozeClock';
import { SESSION_INSTRUCTION_MODES } from '../../../shared/types/sessionProfile';
import { createHash } from 'crypto';
import type { OutgoingMessage } from '../services/agentMessages/agentMessageService';
import { decodeOtherComputerSender, otherComputerLine } from '../services/agentMessages/otherComputerSender';
import { readTailscaleStatus } from '../services/tailnetMachines';
import { normalizeRemoteDaemonConfig } from '../../../shared/types/remoteDaemon';
import { RUNPANE_TODO_VERBS } from '../../../shared/types/todos';
import { getChatTabManager } from '../services/chatTabs';
import type { ChatTabManager } from '../services/chatTabs/manager';
import type { ChatTabView } from '../../../shared/types/chatTab';
import { savedMachineProfiles } from '../../../shared/types/remoteComputers';
import { decodeChatPanelState } from '../services/chatTabs/state';
import { createChatTab } from './chatTabs';
import { chatTabLastMessage, chatTabNoTerminal, chatTabOutput, chatTabScreen, submitChatTab, waitForChatTab } from './runpaneChatTabs';
import { isRemotePaneCommand, ownerDevicePaneCaller, ownerLoginOffPaneCaller, paneCommandCaller, paneCommandSignal, readOnlyPaneCaller, teammatePaneCaller } from '../daemon/commandRegistry';
import { READ_ONLY_ACCESS_CODE } from '../../../shared/types/accessLevel';
import { MAX_WORKSPACE_WAIT_TIMEOUT_MS, parkUnderLease, WorkspaceWatchCancelledError, WorkspaceWatchLeases, type OrchestratorWatch } from '../services/workspaceWatchLeases';
import { WAKE_KINDS } from '../services/autoContinue/wakeMessage';
import { failureDetails, FailureLimiter } from '../utils/failureTelemetry';
import { raiseWindow } from '../utils/windowActivation';
import { ownsRemovableWorktree } from '../utils/owns-removable-worktree';
import { resolveProjectRegistration, projectRegistrationKey, validateProjectRepository } from '../services/projectRegistration';
import { detectProjectConfig } from '../services/projectConfigDetector';
import { saveProjectSettings } from './project';
import type { UpdateProjectRequest } from '../../../frontend/src/types/project';
import type { DetectedProjectConfig } from '../../../shared/types/projectConfig';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { browserFileContext } from '../services/browserFileContext';
import { openableFileUrl } from '../services/browserPanelFiles';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';
import { PROFILE_REF_PATTERN } from '../../../shared/types/agentFarmProfiles';
import { paneInactiveSince, parseSessionTimestampMs } from '../services/paneInactivity';
import { chatPanelIdsOf, chatTabsNotPausedNote, panesWithStoppedRunScripts, pausePanes, restartRunScripts, terminalPanelIdsOf } from '../services/panePause';
import { isOrchestrationInternalSessionId, resolveSessionRetention } from '../../../shared/types/orchestrationSession';
import type { IpcMain } from 'electron';
import type { AppServices } from './types';
import type { PaneCommandRegistry, PaneCommandValue } from '../daemon/commandRegistry';
import { teammateSecretRefusal } from '../../../shared/types/paneSecrets';
import { notePaneJoining } from '../services/secretUse';
import { checkUnlessHung } from '../utils/hungPath';
import { interactiveTerminalEnv } from '../utils/inheritedProcessEnv';
import { PathResolver, ProjectEnvironment, expandUserRepoPath } from '../utils/pathResolver';
import { getShellPath } from '../utils/shellPath';
import { commandEndReason } from '../../../shared/utils/terminalCommand';
import { sanitizeTerminalOutput } from '../utils/terminalOutputSanitizer';
import { mapWithConcurrency } from '../utils/concurrency';
import {
  boundSanitizedLines,
  selectPanelScreenText,
} from '../services/panels/terminalScreenText';
import { panelManager } from '../services/panelManager';
import { claudeDefaultTitle } from '../services/claudeTabTitle';
import { readTabLeftovers } from '../services/machineHealth/tabLeftovers';
import { devicesOpenedBy } from './devices';
import { isWrappedLaunch, terminalPanelManager, wrappedComposerAgent, type PauseOutcome, type TerminalPanelSnapshot } from '../services/terminalPanelManager';
import { databaseService as panelDatabase } from '../services/database';
import { projectDirectories } from '../services/projectDirectories';
import { ProjectEnvService } from '../services/projectEnvVars';
import type { ProjectEnvVar } from '../../../shared/types/projectEnvVars';
import { ensureProjectAgentContext } from '../services/agentContextManager';
import { getPaneEventSink } from '../core/runtime';
import { syncPaneHomeSkill } from '../services/paneHomeSkill';
import { fastCheckWorkingDirectory, hasUntrackedWork, listCommitsAhead, workOnlyHere } from '../services/gitPlumbingCommands';
import { assertNewBranchName } from '../services/worktreeManager';
import { sendToWorker, startWorker, type WorkerCommandHost, type WorkerSendResult, type WorkerStartResult } from './runpaneWorkers';
import { CREATION_WAIT_MS, queuedSetupMessage, type TaskQueue } from '../services/taskQueue';
import { assessComposerEvidence, firstNonEmptyLine, hasConfiguredCodexScreen, isSlashCommandInput, looksLikePendingComposer } from './runpaneComposerEvidence';
import { presentStoppedPanel, projectWorkspaceEntry } from '../services/workspaceJournal';
import { importSessionInboxFile, SessionInbox } from '../services/sessionInbox';
import { ApprovalStore, thisMachineName } from '../services/approvals/approvalStore';
import { importJsonStoreOnce } from '../database/jsonStoreImport';
import { ExpectedReportTracker, MAX_MISSING_REPORT_OUTPUT_LENGTH, type PanelLastOutput } from '../services/expectedReports';
import { detectAgentState } from '../services/agentStatus/manifestEngine';
import { getManifestForAgent, CURSOR_MANIFEST } from '../services/agentStatus/manifests';
import { detectAgentBackgroundWork, detectAgentComposer, detectAgentFromScreen, readComposerFor, screenShowsQueuedMessage, showsCodexSecurityBanner } from '../services/agents/agentScreenSignature';
import { agentTranscripts, type TranscriptLocator } from '../services/agentTranscript';
import { panelTranscriptLocator } from '../services/agentTranscript/panelLocator';
import {
  AGENT_REPORT_STATES,
  journalAgentReport,
  ACT_IN_NOT_BLOCKED,
  normalizeAgentReport,
  readPanelAgentReport,
} from '../services/agentReport';
import { workerCard } from '../services/notify/workerContext';
import { summaryFiles } from '../services/notify/notifyService';
import { approvalScopes, workerReportItem } from '../services/pageAssets/scopes';
import { cardPageWarnings } from '../services/pageAssets/warnings';
import { outsidePageFolderWarning } from '../services/pageAssets/outsideFolder';
import { toLocalPagePath } from '../utils/externalUrl';
import { checkNotifyOptions } from './notify';
import { withPicturePaths } from '../services/notify/choicePictures';
import { agentReportOptionFields } from '../services/workspaceJournalSchema';
import { agentAccountVendor } from '../../../shared/types/agentAccounts';
import type { PaneDaemonCaller } from '../../../shared/types/daemon';
import { projectLimitOf, refuseOtherProject } from '../services/groupProjects';
import { projectLimitSchema, type ProjectLimit } from '../../../shared/types/sessionGroups';
import { refuseUnreachableAccount, requireTabAccount, tabAccounts } from '../services/agentAccounts';
import { isCliAgentType, resolveAgentTypeFromCommand } from '../services/agents/agentIdentity';
import { assertDirectOpenCodeLaunchCommand } from '../services/agents/opencodeLaunch';
import { takesSessionFlag } from '../services/agents/chosenSessionLaunch';
import {
  bracketedPaste,
  claudePromptWarnings,
  filePointerPrompt,
  isLongPrompt,
  normalizePromptNewlines,
  promptFileShellWord,
  stripTrailingNewlines,
  writeAgentPromptFile,
  writePromptFile,
  type AgentPromptFile,
} from '../services/agents/promptDelivery';
import type { ArchiveProgressManager } from '../services/archiveProgressManager';
import type { ArchiveProgressTask } from '../../../shared/types/archiveProgress';
import { classifyWorktree } from '../services/worktreeTrash';
import { CommandRunner } from '../utils/commandRunner';
import type { Project } from '../database/models';
import type { Session, SessionOutput } from '../types/session';
import { moveHoldError } from '../services/sessionMove/moveHold';
import { chatPausedMarkOf, commandOf, pausedMarkOf, type TerminalPausedMark, type BrowserPanelState, type CreatePanelRequest, type EditorPanelState, type PanelOpener, type TerminalAgentReport, type TerminalExpectedReport, type TerminalPanelState, type ToolPanel, type ToolPanelMetadata } from '../../../shared/types/panels';
import { RUNPANE_CONTRACT } from '../../../shared/types/generatedRunpaneContract';
import { withSessionFolderAccess } from '../services/agents/sessionFolderAccess';
import { sessionWorkspacePath } from '../services/sessionWorkspace';
import type { NamedWorker } from '../services/sessionWorkers';
import { usesWorkersGuide, WORKER_NOTE } from '../services/sessionWorkersGuide';
import { RUNPANE_DAEMON_FEATURES, type RunpaneInboxAnswer } from '../../../shared/types/runpaneOrchestration';
import type { NotifyItem } from '../../../shared/types/notify';
import { isAgentSupportedOnPlatform } from '../../../shared/constants/agentLaunchPresets';
import { getDockTerminalPanel } from '../../../shared/utils/terminalDock';
import {
  TERMINAL_IMAGE_OPTIONS,
  terminalGraphicsProtocols,
} from '../../../shared/constants/terminalGraphics';
import { boundary, decodeBoundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { parsePaneLink } from '../services/paneLinks';
import { customCommandResumeSchema, effectiveCustomResume, type CustomCommandResume } from '../../../shared/types/customCommandResume';
import {
  decodeOrchestrationSessionPayload,
  orchestrationExpectedRevisionSchema,
  orchestrationLinksSchema,
  orchestrationReportSchema,
  orchestrationTextArraySchema,
  orchestrationTextSchema,
  orchestrationAgentProfileSchema,
} from '../services/orchestrationSessionPayload';
import type {
  RunpaneAgentId,
  RunpaneAgentDoctorRequest,
  RunpaneAgentDoctorResult,
  RunpaneDoctorResult,
  RunpaneErrorPayload,
  RunpaneInitialInputDeliveryResult,
  RunpanePaneArchiveBlockCode,
  RunpanePaneArchiveBlockedResult,
  RunpanePaneArchiveBulkItem,
  RunpanePaneArchiveBulkSkipCode,
  RunpanePaneArchivePrStatus,
  RunpanePaneArchiveBulkRequest,
  RunpanePaneArchiveBulkResult,
  RunpanePaneArchiveMergedPr,
  RunpanePaneArchiveRequest,
  RunpanePaneArchiveResult,
  RunpanePaneArchiveSafetyCheck,
  RunpanePaneArchiveSafetyCheckReason,
  RunpanePaneArchiveSuccessResult,
  RunpanePaneAdoptRequest,
  RunpanePaneAdoptResult,
  RunpanePaneCostRequest,
  RunpanePaneCostResult,
  RunpanePaneListRequest,
  RunpaneLateCreation,
  RunpanePaneListResult,
  RunpanePanePinRequest,
  RunpanePanePinResult,
  RunpanePaneRenameRequest,
  RunpanePaneRenameResult,
  RunpanePaneFocusRequest,
  RunpanePaneFocusRequestedEvent,
  RunpanePaneFocusResult,
  RunpanePaneCreateFailureItem,
  RunpanePaneCreateItem,
  RunpanePaneCreateRequest,
  RunpanePaneCreateResult,
  RunpanePaneCreateResultItem,
  RunpanePaneAssociationOutcome,
  RunpanePaneReadiness,
  RunpanePaneSummary,
  RunpanePromptWarning,
  RunpanePanelActivityStatus,
  RunpanePaneAgentState,
  RunpaneAgentDetection,
  RunpanePanelResumeSource,
  RunpanePanelSummary,
  RunpanePanelBlockedState,
  RunpaneReadinessReason,
  RunpaneDelivery,
  RunpanePanelCreateRequest,
  RunpaneChatTabSpec,
  RunpanePanelCreateResult,
  RunpanePanelOpenRequest,
  RunpanePanelCloseRefusal,
  RunpanePaneArchiveBusyAgent,
  RunpanePaneArchiveUnsentInput,
  RunpanePanelCloseRequest,
  RunpanePanelCloseResult,
  RunpanePanelOpenResult,
  RunpanePanelInputRequest,
  RunpanePanelInputResult,
  RunpanePanelLastMessageRequest,
  RunpanePanelLastMessageResult,
  RunpanePanelListRequest,
  RunpanePanelListResult,
  RunpanePanelOutputRecord,
  RunpanePanelOutputRequest,
  RunpanePanelOutputResult,
  RunpanePanelScreenRequest,
  RunpanePanelScreenResult,
  RunpanePanelResumeRequest,
  RunpanePanelResumeResult,
  RunpanePauseResult,
  RunpanePauseScope,
  RunpanePanelResumeManyItem,
  RunpanePanelResumeManyRequest,
  RunpanePanelResumeManyResult,
  RunpanePanelStateSummary,
  RunpanePanelSubmitComposerRequest,
  RunpanePanelSubmitComposerResult,
  RunpanePanelSubmitComposerStrategy,
  RunpanePanelSubmitRequest,
  RunpanePanelSubmitResult,
  RunpanePanelWaitCondition,
  RunpaneCommandState,
  RunpanePanelRunRequest,
  RunpanePanelRunResult,
  RunpanePanelWaitRequest,
  RunpanePanelWaitResult,
  RunpaneRepoAddRequest,
  RunpaneRepoAddResult,
  RunpaneRepoGetResult,
  RunpaneRepoScriptSetting,
  RunpaneRepoSettingField,
  RunpaneRepoTextSettingField,
  RunpaneRepoEnvVarsUpdate,
  RunpaneRepoSettings,
  RunpaneRepoSettingsUpdate,
  RunpaneRepoUpdateRequest,
  RunpaneRepoUpdateResult,
  RunpaneRepoRenameRequest,
  RunpaneRepoRenameResult,
  RunpaneRepoListResult,
  RunpaneRepoSelector,
  RunpaneRepoSummary,
  RunpaneReportRequest,
  RunpaneReportResult,
  RunpaneResolvedTool,
  RunpaneToolSpec,
  RunpaneWorktreeCleanupState,
  RunpaneWorktreeTrashDeletion,
  RunpaneWorkspaceEntry,
  RunpaneWorkspaceEntryKind,
  RunpaneWorkspaceStateResult,
  RunpaneWorkspaceWaitRequest,
  RunpaneWorkspaceWaitResult,
  RunpaneInboxAckResult,
  RunpaneInboxListResult,
  RunpaneSessionListResult,
  RunpaneSessionResult,
  RunpaneSessionProfileReloadResult,
  RunpaneSessionProfileSwitchResult,
  RunpaneRemoteAssociationResult,
  RunpaneSessionOverviewResult,
  RunpaneSessionSelector,
  RunpaneLockAcquireRequest,
  RunpaneLockAcquireResult,
  RunpaneLockListRequest,
  RunpaneLockListResult,
  RunpaneLockOwner,
  RunpaneLockOwnerInput,
  RunpaneLockReleaseRequest,
  RunpaneLockReleaseResult,
} from '../../../shared/types/runpaneOrchestration';
import type {
  OrchestrationAssociationInput,
  OrchestrationSessionArchivedPanes,
  OrchestrationSessionArchivePane,
  OrchestrationSessionArchivePreview,
  OrchestrationSessionArchiveSelection,
  OrchestrationSessionCreateInput,
  OrchestrationSessionRecord,
  OrchestrationSessionSelector,
  OrchestrationSessionUpdateInput,
  OrchestrationSessionProfileSwitchCommand,
  OrchestrationPaneOverview,
  SessionWorkers,
} from '../../../shared/types/orchestrationSession';
import type { PaneChatAgent } from '../../../shared/types/paneChat';
import { getAppDirectory } from '../utils/appDirectory';
import { collectRemoteDaemonExecutableHealthAsync } from '../daemon/remoteDaemonExecutableHealth';
import { getMobilePushSender } from '../daemon/mobilePushSender';
import {
  WorkspaceJournal,
  workspaceFilterKey,
  type WorkspaceJournalFilter,
} from '../services/workspaceJournal';
import { WatchCadence, type WatchCadenceOptions } from '../services/workspaceWatchCadence';
import { WorkspaceStateReader } from '../services/workspaceStateReader';
import { WorkspaceCursorStore } from '../services/workspaceCursorStore';
import { NamedLockService } from '../services/namedLockService';
import { NamedLockStore } from '../services/namedLockStore';
import { usageManager } from '../services/usage/usageManager';
import { parseWSLPath, windowsPathToWSLMount, type WSLContext } from '../utils/wslUtils';
import {
  dueIdleEntries,
  nextIdleDeadline,
  type WorkspaceIdleCandidate,
  type WorkspaceIdleSchedule,
} from '../services/workspaceIdleTracker';
import { agentConfig, agentLabel, agentTerminalCommand, configuredAgent, configuredAgentSchema, isAgentSessionId, isConfiguredAgent, typesStartingMessage } from '../../../shared/agents';
import { triggerStopsText } from '../../../shared/utils/triggerStops';
import { paneScratchUsage } from '../services/paneScratch';
import { archiveRetentionDays } from '../services/archiveExpiry';
import { activeTodoService } from '../services/todos/todosFeature';

/** What `runpane loops` called before Loops became Session triggers; each now says where they went. */
const LOOP_CHANNELS = ['runpane:loops:list', 'runpane:loops:save', 'runpane:loops:delete', 'runpane:loops:set-enabled', 'runpane:loops:run-now', 'runpane:loops:preview'] as const;

const RUNPANE_CHANNELS = [
  'runpane:doctor',
  'runpane:repos:list',
  'runpane:repos:add',
  'runpane:repos:get',
  'runpane:repos:update',
  'runpane:repos:rename',
  'runpane:sessions:list',
  'runpane:sessions:create',
  'runpane:sessions:get',
  'runpane:sessions:update',
  'runpane:sessions:set-agent',
  'runpane:sessions:switch-profile',
  'runpane:sessions:reload-profile',
  'runpane:sessions:associate',
  'runpane:sessions:associate-remote',
  'runpane:panes:overview',
  'runpane:sessions:workers',
  'runpane:sessions:name-worker',
  'runpane:sessions:project-limit',
  'runpane:workers:start',
  'runpane:workers:send',
  'runpane:sessions:detach',
  'runpane:sessions:overview',
  'runpane:locks:acquire',
  'runpane:locks:release',
  'runpane:locks:list',
  'runpane:panes:list',
  'runpane:panes:cost',
  'runpane:panes:create',
  'runpane:panes:adopt',
  'runpane:panes:pin',
  'runpane:panes:rename',
  'runpane:panes:focus',
  'runpane:panes:archive',
  'runpane:panels:create',
  'runpane:panels:run',
  'runpane:panels:run-again',
  'runpane:panels:open',
  'runpane:panels:close',
  'runpane:panels:list',
  'runpane:panels:output',
  'runpane:panels:input',
  'runpane:panels:screen',
  'runpane:panels:submit',
  'runpane:panels:submit-composer',
  'runpane:panels:wait',
  'runpane:panels:resume',
  'runpane:panels:resume-many',
  'runpane:panels:pause',
  'runpane:panes:pause',
  'runpane:panes:resume',
  'runpane:sessions:pause',
  'runpane:sessions:resume',
  'runpane:sessions:snooze',
  'runpane:sessions:wake',
  'runpane:sessions:send-later',
  'runpane:sessions:add-trigger',
  'runpane:sessions:remove-trigger',
  'runpane:sessions:stop-trigger',
  'runpane:panels:last-message',
  'runpane:report',
  'runpane:panels:conversation',
  'runpane:workspace:state',
  'runpane:workspace:wait',
  'runpane:agents:doctor',
  ...LOOP_CHANNELS,
  ...RUNPANE_TODO_VERBS.map(verb => `runpane:todos:${verb}`),
  'runpane:secrets:list',
  'runpane:secrets:set',
  'runpane:secrets:delete',
  'runpane:secrets:resolve',
  'runpane:devices:list',
  'runpane:devices:open',
  'runpane:devices:screenshot',
  'runpane:devices:act',
  'runpane:devices:run',
  'runpane:devices:close',
  'runpane:devices:usage',
  'runpane:devices:free',
  'runpane:browser:signed-in',
  'runpane:browser:open',
  'runpane:browser:tabs',
  'runpane:browser:close',
  'runpane:browser:snapshot',
  'runpane:browser:screenshot',
  'runpane:browser:click',
  'runpane:browser:type',
  'runpane:browser:fill',
  'runpane:browser:press',
  'runpane:browser:select',
  'runpane:browser:scroll',
  'runpane:browser:navigate',
  'runpane:browser:wait',
  'runpane:browser:dialog',
  'runpane:browser:evaluate',
  'runpane:browser:upload',
  'runpane:theme:read',
  'runpane:theme:set',
  'runpane:theme:reset',
] as const;

const AGENT_IDS = new Set<string>(RUNPANE_CONTRACT.enums.agents);
const DEFAULT_PANEL_OUTPUT_LIMIT = 200;
const DEFAULT_PANEL_SCREEN_LIMIT = 80;
const DEFAULT_LAST_MESSAGE_LIMIT = 20_000;
const LAST_MESSAGE_TRUNCATION_MARKER = '[earlier text truncated]\n';
const DEFAULT_PANEL_WAIT_TIMEOUT_MS = 30_000;
/** How long a ready/idle wait lets a panel that is not running start before reporting it stopped. */
const STOPPED_PANEL_WAIT_GRACE_MS = 2_000;
/** Agents a bulk resume restarts at once; each spawn also takes one of the terminal manager's slots. */
const DEFAULT_RESUME_CONCURRENCY = 3;
const MAX_RESUME_CONCURRENCY = 10;
const DEFAULT_PANEL_WAIT_INTERVAL_MS = 500;
/** An exit wait reads saved state, not a screen, so it can look often. */
const DEFAULT_PANEL_EXIT_INTERVAL_MS = 50;
/** How long an exit wait that ran out of time may still read the output for. */
const TIMED_OUT_OUTPUT_MS = 250;
/** How much of a blocking prompt a blocked result quotes. */
const BLOCKED_PROMPT_LINES = 12;
const BLOCKED_PROMPT_CHARS = 1_500;
const DEFAULT_COMPOSER_VERIFY_TIMEOUT_MS = 3_000;
const DEFAULT_COMPOSER_VERIFY_INTERVAL_MS = 100;
// The transcript settles a delivery the screen leaves open: polled this often, for this long after Enter.
const TRANSCRIPT_POLL_INTERVAL_MS = 200;
const TRANSCRIPT_DELIVERY_TIMEOUT_MS = 10_000;
// Once the composer has emptied, how long the transcript gets to say taken or queued.
const TRANSCRIPT_CONFIRM_MS = 2_000;
const CODEX_SUBMIT_STAGE_DELAY_MS = 500;
const CLAUDE_INPUT_WAIT_TIMEOUT_MS = 15_000;
const CLAUDE_UI_QUIET_MS = 3_000;
// After a bracketed paste, Enter waits for the agent to stop drawing it.
const PASTE_SETTLE_QUIET_MS = 300;
/** How long an agent's menu gets to show that it took a key. */
const KEY_REACTION_TIMEOUT_MS = 3_000;
const PASTE_SETTLE_MAX_MS = 2_000;
const CODEX_PASTE_ECHO_TIMEOUT_MS = 3_000;
const MAX_CREATE_SUBMIT_ATTEMPTS = 3;
const CREATE_SUBMIT_CONFIRMATION_DELAY_MS = 400;
const DEFAULT_ARCHIVE_CLEANUP_TIMEOUT_MS = 30_000;
const DEFAULT_ARCHIVE_CLEANUP_POLL_INTERVAL_MS = 200;
const GH_PR_LOOKUP_TIMEOUT_MS = 10_000;
const DEFAULT_WORKSPACE_WAIT_TIMEOUT_MS = 60_000;
const DEFAULT_WORKSPACE_WAIT_LIMIT = 256;
// Named cursors are keys in workspace-cursors.json, never file names. 128 fits `session-<id>` for
// any Session ID; runpane shortens the names it derives to 64 for older daemons.
const WORKSPACE_CONSUMER_PATTERN = /^[A-Za-z0-9._-]{1,128}$/u;
/** One daemon call waits at most this long for a lock; the CLI chains calls for longer waits. */
const MAX_LOCK_WAIT_PER_CALL_MS = 120_000;
const DEFAULT_PANE_CREATE_TIMEOUT_MS = 120_000;
const MUTATING_RUNPANE_ACTIONS = new Set([
  'panes:create',
  'panes:adopt',
  'panes:archive',
  'panes:pin',
  'panes:rename',
  'panels:create',
  'panels:run',
  'panels:run-again',
  'panels:open',
  'panels:close',
  'panels:input',
  'panels:submit',
  'panels:submit-composer',
  'report',
  'panels:conversation',
  'sessions:create',
  'sessions:update',
  'sessions:set-agent',
  'sessions:switch-profile',
  'sessions:reload-profile',
  'sessions:associate',
  'sessions:detach',
]);

const conversationReportSchema = boundary.object({
  panelId: boundary.nonEmptyString,
  paneId: boundary.optional(boundary.nonEmptyString),
  conversationId: boundary.nonEmptyString,
  source: boundary.optional(boundary.string),
});
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const CONVERSATION_SOURCE = /^[a-z_-]{1,32}$/u;
interface RunpaneConversationReportResult { ok: true; paneId: string; panelId: string; conversationId: string; source?: string; sure: boolean }

const orchestrationSelectorSchema = boundary.object({
  sessionId: boundary.optional(boundary.nonEmptyString),
  name: boundary.optional(boundary.nonEmptyString),
});
const orchestrationSessionCreateSchema = boundary.object({
  runtime: boundary.optional(boundary.enumeration('windows', 'wsl')),
  wslDistribution: boundary.optional(boundary.nonEmptyString),
  name: boundary.nonEmptyString,
  isPinned: boundary.optional(boundary.boolean),
  agent: boundary.optional(configuredAgentSchema),
  launchCommand: boundary.optional(orchestrationTextSchema),
  agentProfile: orchestrationAgentProfileSchema,
  resume: boundary.optional(boundary.nonEmptyString),
  profile: boundary.optional(orchestrationTextSchema),
  instructionMode: boundary.optional(boundary.enumeration(...SESSION_INSTRUCTION_MODES)),
  goal: boundary.optional(orchestrationTextSchema),
  context: boundary.optional(orchestrationTextSchema),
  decisions: boundary.optional(orchestrationTextArraySchema),
  blockers: boundary.optional(orchestrationTextArraySchema),
  nextAction: boundary.optional(orchestrationTextSchema),
  evidence: boundary.optional(orchestrationLinksSchema),
  outputs: boundary.optional(orchestrationLinksSchema),
});
const orchestrationSessionUpdateSchema = boundary.object({
  name: boundary.optional(orchestrationTextSchema),
  archived: boundary.optional(boundary.boolean),
  isPinned: boundary.optional(boundary.boolean),
  agent: boundary.optional(configuredAgentSchema),
  launchCommand: boundary.optional(orchestrationTextSchema),
  profile: boundary.optional(orchestrationTextSchema),
  instructionMode: boundary.optional(boundary.enumeration(...SESSION_INSTRUCTION_MODES)),
  goal: boundary.optional(orchestrationTextSchema),
  context: boundary.optional(orchestrationTextSchema),
  decisions: boundary.optional(orchestrationTextArraySchema),
  blockers: boundary.optional(orchestrationTextArraySchema),
  nextAction: boundary.optional(orchestrationTextSchema),
  evidence: boundary.optional(orchestrationLinksSchema),
  outputs: boundary.optional(orchestrationLinksSchema),
  report: boundary.optional(boundary.nullable(orchestrationReportSchema)),
  expectedRevision: boundary.optional(orchestrationExpectedRevisionSchema),
  source: boundary.optional(boundary.enumeration('user', 'agent')),
});
const lockOwnerInputSchema = boundary.object({
  paneId: boundary.optional(boundary.nonEmptyString),
  panelId: boundary.optional(boundary.nonEmptyString),
  label: boundary.optional(boundary.string),
});
const lockAcquireRequestSchema = boundary.object({
  name: boundary.nonEmptyString,
  ttlMs: boundary.number,
  waitMs: boundary.optional(boundary.number),
  note: boundary.optional(boundary.string),
  owner: lockOwnerInputSchema,
});
const lockReleaseRequestSchema = boundary.object({
  name: boundary.nonEmptyString,
  force: boundary.optional(boundary.boolean),
  sessionId: boundary.optional(boundary.nonEmptyString),
  owner: lockOwnerInputSchema,
});
const inboxListRequestSchema = boundary.object({
  session: boundary.nonEmptyString,
});
const inboxAckRequestSchema = boundary.object({
  ids: boundary.optional(boundary.array(boundary.string)),
  session: boundary.optional(boundary.nonEmptyString),
  all: boundary.optional(boundary.boolean),
  decision: boundary.optional(boundary.nonEmptyString),
});

/** An answered item as `runpane inbox` lists it. */
function inboxAnswer(item: NotifyItem): RunpaneInboxAnswer {
  const answer: RunpaneInboxAnswer = {
    id: item.id,
    title: item.title,
    answer: item.answerSummary ?? '',
    by: item.answeredBy?.by ?? 'you',
    worker: item.source.name,
    answeredAt: new Date(item.resolvedAt ?? item.createdAt).toISOString(),
  };
  if (item.source.panelId) answer.panelId = item.source.panelId;
  if (item.answeredBy?.because) answer.because = item.answeredBy.because;
  if (item.delivered) answer.delivered = item.delivered.via;
  if (item.undelivered) answer.undelivered = item.undelivered.reason;
  if (item.decision) answer.decision = item.decision;
  return answer;
}
const workerStartRequestSchema = boundary.object({
  name: boundary.nonEmptyString,
  repo: boundary.string,
  branch: boundary.nonEmptyString,
  baseBranch: boundary.optional(boundary.nonEmptyString),
  tool: boundary.json,
  associateSession: boundary.optional(boundary.nonEmptyString),
  callerPanelId: boundary.optional(boundary.nonEmptyString),
  projectLimit: boundary.optional(projectLimitSchema),
  timeoutMs: boundary.optional(boundary.number),
});
const lockListRequestSchema = boundary.object({
  sessionId: boundary.optional(boundary.nonEmptyString),
});

/** Panels where a submit in flight is an owed answer: it is written only while an agent, not Pane's shell, has the foreground. */
const agentOnlySubmits = new Map<string, (() => boolean) | undefined>();

/**
 * Runs `submit` (a `runpane:panels:submit` to `panelId`) so it writes nothing once Pane's own shell has the foreground (F-7).
 * With `wanted`, a Claude or Codex tab also gets Enter only while `wanted()` holds and its composer shows
 * exactly the text Pane typed: never a menu, where Enter picks an option, and never the person's text.
 */
export async function submitOnlyToAgent<T>(panelId: string, submit: () => Promise<T>, wanted?: () => boolean): Promise<T> {
  agentOnlySubmits.set(panelId, wanted);
  try {
    return await submit();
  } finally {
    agentOnlySubmits.delete(panelId);
  }
}

/** What this Claude or Codex tab's composer shows right now, next to the text Pane would send (readComposerFor). */
export function composerFor(panelId: string, message: string | undefined, justTyped = false): 'empty' | 'holds' | 'other' {
  const snapshot = terminalPanelManager.getTerminalSnapshot(panelId);
  const screen = snapshot?.screenText;
  if (!screen) return 'other';
  const agentType = snapshot.agentType ?? detectAgentFromScreen(screen);
  if (detectAgentState(getManifestForAgent(agentType), { screen, oscTitle: '', oscProgress: '' }).state === 'blocked') return 'other';
  return readComposerFor(message, screen, agentType, {
    typedText: terminalPanelManager.getInputScreenText(panelId),
    ghostText: terminalPanelManager.getGhostScreenText(panelId),
  }, justTyped);
}

export function registerRunpaneHandlers(
  _ipcMain: IpcMain,
  services: AppServices,
  commandRegistry: PaneCommandRegistry,
): void {
  const { databaseService, sessionManager, taskQueue, configManager } = services;
  const workspaceJournal = services.workspaceJournal ?? createWorkspaceJournal(services);
  const workspaceStateReader = services.workspaceStateReader ?? new WorkspaceStateReader(
    sessionManager,
    () => workspaceJournal.epoch,
    () => workspaceJournal.generation,
  );
  const workspaceCursorStore = services.workspaceCursorStore ?? new WorkspaceCursorStore(
    path.join(getAppDirectory(), 'workspace-cursors.json'),
  );
  const namedLocks = services.namedLockService ?? createNamedLockService(services);
  const consumerRuntime = new Map<string, { lastReadAt?: number; cadence?: WatchCadence }>();
  services.namedLockService = namedLocks;
  services.workspaceJournal = workspaceJournal;
  workspaceJournal.subscribe(entry => {
    if (entry.machine || !entry.panelId) return;
    if (entry.kind === 'agent.report' || entry.kind === 'agent.report.missing'
      || entry.kind === 'panel.exited' || entry.kind === 'panel.stopped' || entry.kind === 'panel.paused') {
      panelManager.setProgress(entry.panelId);
    }
  });
  services.workspaceStateReader = workspaceStateReader;
  services.workspaceCursorStore = workspaceCursorStore;
  if (!services.sessionInbox) {
    // Some handler tests register without a config; their rows then carry no install id.
    const approvalStore = new ApprovalStore(databaseService.getDb(), thisMachineName(), configManager?.getConfig().machineId);
    const sessionName = (sessionId: string) => services.orchestrationSessionManager?.approvalSessionRecord(sessionId)?.name ?? 'Closed Session';
    // A one-time move of the file older builds kept (D-160). A failure leaves the file alone, shows in Approvals, and retries on the next start.
    services.approvalImport = importJsonStoreOnce(databaseService.getDb(), {
      source: 'approvals',
      filePath: path.join(getAppDirectory(), 'session-inbox.json'),
      apply: parsed => importSessionInboxFile(parsed, approvalStore, sessionName),
      // QA's interrupted-import check (J10).
      insideTransaction: process.env.PANE_TEST_KILL_DURING_APPROVALS_IMPORT === '1' ? () => { process.kill(process.pid, 'SIGKILL'); } : undefined,
    });
    services.approvalStore = approvalStore;
    const sessionInbox = new SessionInbox(approvalStore, {
      sessionIdsFor: (paneId, panelId) => services.orchestrationSessionManager?.memberSessionIds(paneId, panelId) ?? [],
      itemsPerSession: () => resolveSessionRetention(configManager.getConfig().retention).sessionInbox,
      sessionName,
    });
    sessionInbox.attach(workspaceJournal);
    services.sessionInbox = sessionInbox;
    services.expectedReportTracker = new ExpectedReportTracker({
      journal: workspaceJournal,
      filePath: path.join(getAppDirectory(), 'expected-reports.json'),
      panelExists: panelId => panelManager.getPanel(panelId) !== undefined,
      startingMessageWaits: panelId => {
        const panel = panelManager.getPanel(panelId);
        const customState = panel?.state.customState;
        // A terminal says when its starting message went; a chat tab doesn't, so it would stay reserved for good.
        return panel?.type === 'terminal' && isRecord(customState) && Boolean(customState.initialInput || customState.initialInputFile) && !customState.initialInputSentAt;
      },
      lastReportAt: panelId => readPanelAgentReport(panelManager.getPanel(panelId))?.reportedAt,
      lastOutput: panelId => readPanelLastOutput(panelId, sessionManager),
      backgroundWork: readPanelBackgroundWork,
      subscribeDelivery: listener => {
        terminalPanelManager.on('initial-input-delivery', listener);
        return () => { terminalPanelManager.off('initial-input-delivery', listener); };
      },
      log: (message, error) => console.warn(message, error),
    });
  }
  const sessionInbox = services.sessionInbox;

  commandRegistry.register('runpane:doctor', async (): Promise<RunpaneDoctorResult> => {
    return withRunpaneAction(services, 'doctor', {}, async () => {
      const repos = databaseService.getAllProjects().map((project) =>
        projectToRepoSummary(project, sessionManager.getSessionsForProject(project.id).length)
      );
      return {
        ok: true,
        app: {
          version: services.app.getVersion(),
          isPackaged: services.app.isPackaged,
          platform: process.platform,
          electronVersion: process.versions.electron,
          nodeVersion: process.versions.node,
        },
        daemon: {
          channels: [...runpaneDaemonChannels()],
          features: [...RUNPANE_DAEMON_FEATURES],
          executableHealth: await collectRemoteDaemonExecutableHealthAsync(getAppDirectory()),
        },
        repos: {
          count: repos.length,
          active: repos.find(repo => repo.active),
        },
        terminal: {
          graphicsProtocols: terminalGraphicsProtocols(),
          sizeReports: TERMINAL_IMAGE_OPTIONS.enableSizeReports,
          imageLimits: {
            storageLimitMb: TERMINAL_IMAGE_OPTIONS.storageLimit,
            pixelLimit: TERMINAL_IMAGE_OPTIONS.pixelLimit,
          },
        },
        agentContext: {
          recommendedFirstCommands: [
            'runpane doctor --json',
            'runpane agent-context --json',
            'runpane agent-context --command "<command>" --json',
          ],
        },
      };
    }, result => ({ resultCount: result.repos.count }));
  });

  commandRegistry.register('runpane:repos:list', async (): Promise<RunpaneRepoListResult> => {
    return withRunpaneAction(services, 'repos:list', {}, () => {
      const repos = databaseService.getAllProjects().map((project) =>
        projectToRepoSummary(project, sessionManager.getSessionsForProject(project.id).length)
      );
      return { ok: true, repos };
    }, result => ({ resultCount: result.repos.length }));
  });

  commandRegistry.register('runpane:repos:add', async (request: PaneCommandValue): Promise<RunpaneRepoAddResult> => {
    return withRunpaneAction(services, 'repos:add', {}, async () => {
      const normalized = parseRepoAddRequest(request);
      const existing = resolveProjectByPath(databaseService.getAllProjects(), normalized.path);

      if (existing) {
        return {
          ok: true,
          created: false,
          dryRun: normalized.dryRun || undefined,
          repo: projectToRepoSummary(existing, sessionManager.getSessionsForProject(existing.id).length),
          preview: normalized.dryRun
            ? {
                name: existing.name,
                path: existing.path,
                alreadyExists: true,
                wouldCreate: false,
                environment: new PathResolver(existing).environment,
              }
            : undefined,
        };
      }

      const registration = resolveProjectRegistration(normalized.path);
      await validateProjectRepository(registration);

      const preview = {
        name: normalized.name,
        path: registration.path,
        alreadyExists: false,
        wouldCreate: true,
        environment: registration.pathResolver.environment,
      };

      if (normalized.dryRun) {
        return {
          ok: true,
          created: false,
          dryRun: true,
          preview,
        };
      }

      const project = databaseService.createProject(
        normalized.name,
        registration.path,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        registration.wsl_enabled || undefined,
        registration.wsl_distribution,
      );
      sessionManager.emit('project:list-changed');

      try {
        await ensureProjectAgentContext(project, configManager.getConfig());
        if (project.wsl_enabled && project.wsl_distribution) {
          await syncPaneHomeSkill(configManager.getConfig(), [], [project.wsl_distribution]);
        }
      } catch (error) {
        console.warn('[Runpane] Failed to update Pane agent context after repo add:', error);
      }

      return {
        ok: true,
        created: true,
        repo: projectToRepoSummary(project, 0),
      };
    }, result => ({ repoId: result.repo?.id, resultCount: result.created ? 1 : 0 }));
  });

  commandRegistry.register('runpane:repos:get', async (request: PaneCommandValue): Promise<RunpaneRepoGetResult> => {
    return withRunpaneAction(services, 'repos:get', {}, async () => {
      const selector = isRecord(request) && request.repo !== undefined ? parseRepoSelector(request.repo) : 'active';
      const project = resolveRepoSelector(databaseService.getAllProjects(), selector);
      return {
        ok: true,
        repo: projectToRepoSummary(project, sessionManager.getSessionsForProject(project.id).length),
        settings: await readRepoSettings(services, project),
      };
    }, result => ({ repoId: result.repo.id }));
  });

  commandRegistry.register('runpane:repos:update', async (request: PaneCommandValue): Promise<RunpaneRepoUpdateResult> => {
    return withRunpaneAction(services, 'repos:update', {}, async () => {
      const normalized = await parseRepoUpdateRequest(request, databaseService);
      const { project } = normalized;
      const updates = toProjectSettingsUpdate(normalized.settings);
      const changed: RunpaneRepoSettingField[] = changedRepoSettings(project, updates);
      if (normalized.settings.extraDirectories !== undefined) {
        updates.extra_directories = normalized.settings.extraDirectories;
        if (JSON.stringify(updates.extra_directories) !== JSON.stringify(project.extra_directories ?? [])) changed.push('extraDirectories');
      }
      const projectEnv = repoProjectEnv(services);
      const currentEnv = projectEnv.list(project.id);
      const nextEnv = normalized.settings.envVars ? applyRepoEnvVarsUpdate(currentEnv, normalized.settings.envVars) : currentEnv;
      if (JSON.stringify(nextEnv) !== JSON.stringify(currentEnv)) changed.push('envVars');
      // Variables first: they are the part that can be refused (a keychain variable off macOS).
      if (changed.includes('envVars')) await projectEnv.save(project.id, nextEnv, { dryRun: normalized.dryRun, agent: paneCommandCaller() ?? {} });
      const saved = normalized.dryRun ? { ...project, ...updates } : saveProjectSettings(services, project.id, updates);
      if (!saved) throw repoNotFound(`with id ${project.id}`);
      const result: RunpaneRepoUpdateResult = {
        ok: true,
        changed,
        repo: projectToRepoSummary(saved, sessionManager.getSessionsForProject(saved.id).length),
        settings: { ...await readRepoSettings(services, saved), envVars: nextEnv },
      };
      if (normalized.dryRun) result.dryRun = true;
      return result;
    }, result => ({ repoId: result.repo.id, resultCount: result.changed.length }));
  });

  commandRegistry.register('runpane:sessions:list', async (): Promise<RunpaneSessionListResult> => {
    return withRunpaneAction(services, 'sessions:list', {}, async () => {
      const manager = requireOrchestrationSessionManager(services);
      const result = await manager.list();
      return { ok: true, ...result };
    }, result => ({ resultCount: result.sessions.length }));
  });

  commandRegistry.register('runpane:sessions:create', async (request: PaneCommandValue, options?: PaneCommandValue): Promise<RunpaneSessionResult> => {
    return withRunpaneAction(services, 'sessions:create', {}, async () => {
      const manager = requireOrchestrationSessionManager(services);
      const input = parseOrchestrationSessionCreateRequest(request);
      // A caller that can't show a chat asks for a terminal tab (D-203).
      const view = decodeOptionalBoundary(options, createSessionOptions)?.terminal === true
        ? await manager.create(input, undefined, { terminal: () => true })
        : await manager.create(input);
      // Start the agent now, as opening the Session in the app would, so a caller can wait for it and send a first prompt.
      try {
        // Creating the Session already started a chat tab's agent. A terminal would share the tab's id, and its idle would be recorded as the chat's.
        if (view.panel.type === 'terminal') await terminalPanelManager.initializeTerminal(view.panel, view.internalSession.worktreePath);
      } catch (error) {
        throw new PaneError('ERR_SESSION_START_FAILED', `Session “${view.session.name}” was created, but its agent did not start: ${reasonOf(error)}.`, `Start it with \`runpane panels resume --panel ${view.panel.id}\`, or open the Session in Pane.`);
      }
      return { ok: true, session: view.session, panelId: view.panel.id, internalSessionId: view.internalSession.id };
    }, result => ({ resultCount: 1, panelId: result.panelId }));
  });

  commandRegistry.register('runpane:sessions:get', async (request: PaneCommandValue): Promise<RunpaneSessionResult> => {
    return withRunpaneAction(services, 'sessions:get', {}, async () => {
      const manager = requireOrchestrationSessionManager(services);
      const session = await manager.get(parseOrchestrationSessionSelector(request));
      return { ok: true, session };
    }, _result => ({ resultCount: 1 }));
  });

  commandRegistry.register('runpane:sessions:update', async (request: PaneCommandValue): Promise<RunpaneSessionResult> => {
    return withRunpaneAction(services, 'sessions:update', {}, async () => {
      const normalized = parseOrchestrationSessionUpdateRequest(request);
      const { session, panes } = await updateOrchestrationSession(services, commandRegistry, normalized.selector, normalized.input);
      return panes ? { ok: true, session, panes } : { ok: true, session };
    }, _result => ({ resultCount: 1 }));
  });

  commandRegistry.register('runpane:sessions:set-agent', async (request: PaneCommandValue): Promise<RunpaneSessionResult> => {
    return withRunpaneAction(services, 'sessions:set-agent', {}, async () => {
      const manager = requireOrchestrationSessionManager(services);
      const normalized = parseOrchestrationSessionAgentRequest(request);
      const view = await manager.setAgent(normalized.selector, normalized.agent);
      return { ok: true, session: view.session, panelId: view.panel.id, internalSessionId: view.internalSession.id };
    }, result => ({ resultCount: 1, panelId: result.panelId }));
  });

  // T-171: the menu's Switch and Reload profile for the CLI and agents, with the menu's checks; local callers only.
  commandRegistry.register('runpane:sessions:switch-profile', async (request: PaneCommandValue): Promise<RunpaneSessionProfileSwitchResult> => {
    return withRunpaneAction(services, 'sessions:switch-profile', {}, async () => {
      refuseRemoteProfileChange('The Session was not switched.');
      const normalized = parseOrchestrationSessionProfileSwitchRequest(request);
      const result = await requireOrchestrationSessionManager(services).switchProfileByCommand(normalized.selector, normalized.command, 'agent');
      return { ok: true, ...result };
    }, _result => ({ resultCount: 1 }));
  });

  commandRegistry.register('runpane:sessions:reload-profile', async (request: PaneCommandValue): Promise<RunpaneSessionProfileReloadResult> => {
    return withRunpaneAction(services, 'sessions:reload-profile', {}, async () => {
      refuseRemoteProfileChange('Nothing was reloaded.');
      if (!isRecord(request)) throw new Error('Session reload-profile request must be an object');
      const result = await requireOrchestrationSessionManager(services).reloadProfileByCommand(parseOrchestrationSessionSelector(request.selector), 'agent');
      return { ok: true, ...result };
    }, _result => ({ resultCount: 1 }));
  });

  commandRegistry.register('runpane:sessions:associate', async (request: PaneCommandValue): Promise<RunpaneSessionResult> => {
    return withRunpaneAction(services, 'sessions:associate', {}, async () => {
      const manager = requireOrchestrationSessionManager(services);
      const normalized = parseOrchestrationSessionAssociationRequest(request);
      const { paneId } = normalized.association;
      const project = sessionManager.getProjectForSession(paneId);
      if (project) await refuseOtherProject(project, { tab: paneCommandCaller(), sessionId: (await manager.get(normalized.selector)).id }, undefined, paneId);
      const session = await manager.associate(normalized.selector, normalized.association);
      return { ok: true, session };
    }, _result => ({ resultCount: 1 }));
  });

  // A Pane another machine created for this computer's Session (`runpane workspace <machine> panes create`).
  commandRegistry.register('runpane:sessions:associate-remote', async (request: PaneCommandValue): Promise<RunpaneRemoteAssociationResult> => {
    return withRunpaneAction(services, 'sessions:associate-remote', {}, async () => {
      const manager = requireOrchestrationSessionManager(services);
      const normalized = decodeBoundary(request, remoteAssociationRequestSchema);
      const [profile, namesake] = savedMachineProfiles(services.configManager.getConfig().remoteDaemon?.client.computers ?? [], normalized.machine);
      if (namesake) {
        throw new PaneError('ERR_WORKSPACE_MACHINE_AMBIGUOUS',
          `Several computers saved here are called ${normalized.machine}, so its Pane ${normalized.name} can't join the Session: which one it is on is not certain. The Pane was created there and keeps running.`,
          'Update runpane on this computer (runpane update), which names the computer by its id. Panes this Session creates there afterwards join it.');
      }
      if (!profile) {
        throw new PaneError('ERR_MACHINE_NOT_SAVED',
          `${normalized.machine} is not a saved machine on this computer, so its Pane ${normalized.name} can't join the Session: only saved machines send their reports here. The Pane was created there and keeps running.`,
          `Save ${normalized.machine} on this computer (the machine switcher > Add a machine). Panes this Session creates there afterwards join it.`);
      }
      const machine = { id: profile.id, label: profile.label };
      const session = await manager.associateRemote(parseOrchestrationSessionSelector(normalized.selector), {
        paneId: normalized.paneId,
        name: normalized.name,
        panelIds: normalized.panelIds,
        machine,
      });
      const result: RunpaneRemoteAssociationResult = { ok: true, session, machine };
      if (manager.remoteMachineForwardsReports(profile.id) === false) {
        result.warning = {
          code: 'ERR_MACHINE_OLDER_PANE',
          message: `Pane on ${profile.label} is older than remote Session members, so reports, blocked questions and exits from this Pane won't reach this Session.`,
          next: `Update Pane on ${profile.label} (runpane workspace ${normalized.machine} exec -- runpane update), then reconnect it.`,
        };
      }
      return result;
    }, () => ({ resultCount: 1 }));
  });

  // One Pane's overview row, for a Session on another computer that this Pane belongs to.
  commandRegistry.register('runpane:panes:overview', async (request: PaneCommandValue): Promise<{ ok: true; pane: OrchestrationPaneOverview }> => {
    return withRunpaneAction(services, 'panes:overview', {}, async () => {
      const { paneId } = decodeBoundary(request, boundary.object({ paneId: boundary.nonEmptyString }));
      return { ok: true, pane: await requireOrchestrationSessionManager(services).paneOverview(paneId) };
    }, () => ({ resultCount: 1 }));
  });

  commandRegistry.register('runpane:sessions:detach', async (request: PaneCommandValue): Promise<RunpaneSessionResult> => {
    return withRunpaneAction(services, 'sessions:detach', {}, async () => {
      const manager = requireOrchestrationSessionManager(services);
      const normalized = parseOrchestrationSessionDetachRequest(request);
      const session = await manager.detach(normalized.selector, normalized.paneId);
      return { ok: true, session };
    }, _result => ({ resultCount: 1 }));
  });

  commandRegistry.register('runpane:sessions:overview', async (request: PaneCommandValue): Promise<RunpaneSessionOverviewResult> => {
    return withRunpaneAction(services, 'sessions:overview', {}, async () => {
      const manager = requireOrchestrationSessionManager(services);
      const overview = await manager.overview(parseOrchestrationSessionSelector(request));
      const locks = namedLocks.list(sessionLockFilter(overview.session));
      // `pr` is the live board's; this command reports a Pane's pull request as `git` and `report`.
      const panes = overview.panes.map(pane => ({ ...pane, pr: undefined }));
      return { ok: true, ...overview, panes, locks };
    }, result => ({ resultCount: result.panes.length }));
  });

  commandRegistry.register('runpane:sessions:workers', async (request: PaneCommandValue): Promise<{ ok: true } & SessionWorkers> => {
    return withRunpaneAction(services, 'sessions:workers', {}, async () => (
      { ok: true, ...await requireOrchestrationSessionManager(services).workers(parseOrchestrationSessionSelector(request)) }
    ), result => ({ resultCount: result.workers.length }));
  });

  commandRegistry.register('runpane:sessions:name-worker', async (request: PaneCommandValue): Promise<NamedWorker & { ok: true; note?: string }> => {
    return withRunpaneAction(services, 'sessions:name-worker', {}, async () => {
      const { sessionId, name, panelId } = decodeBoundary(request, boundary.object({ sessionId: boundary.nonEmptyString, name: boundary.string, panelId: boundary.optional(boundary.nonEmptyString) }));
      const manager = requireOrchestrationSessionManager(services);
      return { ok: true, ...await manager.nameWorker({ sessionId }, name, panelId), note: usesWorkersGuide(await manager.get({ sessionId })) ? WORKER_NOTE : undefined };
    });
  });

  // Asked before this tab makes a Pane on another computer, which can't tell which group its Session is in.
  commandRegistry.register('runpane:sessions:project-limit', async (request: PaneCommandValue): Promise<{ ok: true; limit?: ProjectLimit }> => {
    return withRunpaneAction(services, 'sessions:project-limit', {}, () => {
      const { sessionId } = decodeBoundary(request, boundary.object({ sessionId: boundary.optional(boundary.nonEmptyString) }));
      return { ok: true, limit: projectLimitOf({ tab: paneCommandCaller(), sessionId }) };
    });
  });

  const workerHost: WorkerCommandHost = {
    services,
    commands: commandRegistry,
    branchPlace: async (repo, branch) => {
      const context = sessionManager.getProjectContextByProjectId(repo.id);
      return context ? branchPlace(services, repo, branch, context.pathResolver, context.commandRunner) : undefined;
    },
    checkProject: ({ callerPanelId, associateSession, projectLimit }, repo, paneId) => refuseOtherProject(repo, { tab: callingTab(callerPanelId), sessionId: associateSession }, projectLimit, paneId),
    checkAccount: async ({ tool, command, associateSession }, repo, paneId = '') => {
      const accounts = tabAccounts({ paneId, orchestrationSessionId: associateSession });
      const vendor = agentAccountVendor(('agent' in tool ? tool.agent : tool.agentType) ?? resolveAgentTypeFromCommand(command));
      if (new PathResolver(repo).environment === 'wsl') return refuseUnreachableAccount(accounts, vendor, 'WSL');
      await requireTabAccount(accounts, vendor, { ...interactiveTerminalEnv(), PATH: getShellPath(), ...accounts.env }, { interactive: true, cwd: repo.path });
    },
    agentOf: panelId => terminalPanelManager.getTerminalSnapshot(panelId)?.agentType,
    composerFor: panelId => composerFor(panelId, undefined),
    pausedMark: panelId => {
      const panel = panelManager.getPanel(panelId);
      return panel && (pausedMarkOf(panel) ?? chatPausedMarkOf(panel));
    },
    tabsIn: paneId => terminalAndChatTabs(paneId).map(panel => panel.id),
    submitOnlyToAgent,
  };

  commandRegistry.register('runpane:workers:start', async (request: PaneCommandValue): Promise<WorkerStartResult> => {
    return withRunpaneAction(services, 'workers:start', {}, async () => {
      const input = decodeBoundary(request, workerStartRequestSchema);
      const repo = resolveRepoSelector(databaseService.getAllProjects(), input.repo);
      const tool = parseRunpaneToolSpec(input.tool, 'Worker start request');
      return startWorker(workerHost, repo, { ...input, tool, command: resolveToolSpec(tool, new PathResolver(repo).environment).command });
    }, result => ({ paneId: result.paneId, panelId: result.panelId }));
  });

  commandRegistry.register('runpane:workers:send', async (request: PaneCommandValue): Promise<WorkerSendResult> => {
    return withRunpaneAction(services, 'workers:send', {}, async () => {
      const { panelId, input, expectReply } = decodeBoundary(request, boundary.object({ panelId: boundary.nonEmptyString, input: boundary.nonEmptyString, expectReply: boundary.boolean }));
      return sendToWorker(workerHost, panelId, resolveAgentPanel(panelId).sessionId, input, expectReply);
    });
  });

  commandRegistry.register('runpane:locks:acquire', async (request: PaneCommandValue): Promise<RunpaneLockAcquireResult> => {
    return withRunpaneAction(services, 'locks:acquire', {}, async () => {
      const normalized: RunpaneLockAcquireRequest = decodeBoundary(request, lockAcquireRequestSchema);
      const { owner, sessionId } = await resolveLockOwner(services, normalized.owner);
      return namedLocks.acquire({
        name: normalized.name,
        ttlMs: normalized.ttlMs,
        waitMs: Math.min(Math.max(0, normalized.waitMs ?? 0), MAX_LOCK_WAIT_PER_CALL_MS),
        note: optionalLockText(normalized.note),
        owner,
        sessionId,
        signal: paneCommandSignal(),
      });
    }, result => ({ paneId: result.lock.owner.paneId, panelId: result.lock.owner.panelId, timedOut: result.ok ? undefined : result.timedOut }));
  });

  commandRegistry.register('runpane:locks:release', async (request: PaneCommandValue): Promise<RunpaneLockReleaseResult> => {
    return withRunpaneAction(services, 'locks:release', {}, async () => {
      const normalized: RunpaneLockReleaseRequest = decodeBoundary(request, lockReleaseRequestSchema);
      const resolved = await resolveLockOwner(services, normalized.owner, normalized.force === true);
      const sessionId = normalized.sessionId
        ? (await requireOrchestrationSessionManager(services).get({ sessionId: normalized.sessionId })).id
        : resolved.sessionId;
      return namedLocks.release({ name: normalized.name, owner: resolved.owner, sessionId, force: normalized.force === true });
    }, result => ({ resultCount: result.released ? 1 : 0 }));
  });

  commandRegistry.register('runpane:locks:list', async (request: PaneCommandValue = {}): Promise<RunpaneLockListResult> => {
    return withRunpaneAction(services, 'locks:list', {}, async () => {
      const normalized: RunpaneLockListRequest = decodeBoundary(request, lockListRequestSchema);
      if (!normalized.sessionId) return { ok: true, locks: namedLocks.list() };
      const session = await requireOrchestrationSessionManager(services).get({ sessionId: normalized.sessionId });
      return { ok: true, locks: namedLocks.list(sessionLockFilter(session)) };
    }, result => ({ resultCount: result.locks.length }));
  });

  commandRegistry.register('runpane:panes:list', async (request: PaneCommandValue = {}): Promise<RunpanePaneListResult> => {
    return withRunpaneAction(services, 'panes:list', {}, () => {
      const normalized = parsePaneListRequest(request);
      const projects = databaseService.getAllProjects();
      const scopedProject = normalized.repo ? resolveRepoSelector(projects, normalized.repo) : undefined;
      const targetProjects = scopedProject ? [scopedProject] : projects;

      const panes = targetProjects.flatMap((project) =>
        sessionManager
          .getSessionsForProject(project.id)
          .filter(session => !session.archived)
          .map(session => sessionToPaneSummary(session, project))
      );
      const late = [...lateCreations].filter(({ repoId }) => targetProjects.some(project => project.id === repoId));

      return {
        ok: true,
        ...(late.length > 0 && { lateCreations: late }),
        repo: scopedProject
          ? projectToRepoSummary(scopedProject, sessionManager.getSessionsForProject(scopedProject.id).length)
          : undefined,
        panes,
      };
    }, result => ({ repoId: result.repo?.id, resultCount: result.panes.length }));
  });

  commandRegistry.register('runpane:panes:cost', async (request: PaneCommandValue = {}): Promise<RunpanePaneCostResult> => {
    let repoId: number | undefined;
    return withRunpaneAction(services, 'panes:cost', {}, async (): Promise<RunpanePaneCostResult> => {
      const normalized = parsePaneCostRequest(request);
      const report = await usageManager.getPaneCosts();
      let panes = report.byPane.panes;

      if (normalized.paneId) {
        const pane = panes.find(entry => entry.paneId === normalized.paneId);
        if (pane) {
          panes = [pane];
        } else {
          const session = databaseService.getSession(normalized.paneId);
          if (!session) throw paneNotFound(normalized.paneId);
          panes = [{
            paneId: session.id,
            paneName: session.name,
            worktreePath: session.worktree_path,
            repoId: session.project_id ?? null,
            archived: isSessionArchived(session.archived),
            createdAtMs: parseSessionTimestampMs(session.created_at),
            ...emptyPaneCostSlice(),
          }];
        }
      }

      if (normalized.repo) {
        const project = resolveRepoSelector(databaseService.getAllProjects(), normalized.repo);
        repoId = project.id;
        panes = panes.filter(pane => pane.repoId === project.id);
      }

      const scoped = normalized.paneId !== undefined || normalized.repo !== undefined;
      const result: RunpanePaneCostResult = {
        ok: true,
        fromMs: report.fromMs,
        toMs: report.toMs,
        pricingAsOf: report.pricingAsOf,
        panes,
      };
      if (!scoped) {
        result.unattributed = report.byPane.unattributed;
        result.totals = report.totals;
      }
      return result;
    }, result => ({ repoId, resultCount: result.panes.length }));
  });

  commandRegistry.register('runpane:panes:pin', async (request: PaneCommandValue): Promise<RunpanePanePinResult> => {
    return withRunpaneAction(services, 'panes:pin', {}, () => {
      const normalized = parsePanePinRequest(request);
      const pane = resolvePane(sessionManager, normalized.paneId);
      if (normalized.dryRun) {
        return {
          ok: true,
          dryRun: true,
          paneId: normalized.paneId,
          pinned: normalized.pinned,
          favoritePinnedAt: pane.favoritePinnedAt,
        };
      }

      const updatedSession = sessionManager.setFavorite(normalized.paneId, normalized.pinned);

      return {
        ok: true,
        paneId: normalized.paneId,
        pinned: Boolean(updatedSession.isFavorite),
        favoritePinnedAt: updatedSession.favoritePinnedAt,
      };
    }, result => ({ paneId: result.paneId }));
  });

  commandRegistry.register('runpane:repos:rename', async (request: PaneCommandValue): Promise<RunpaneRepoRenameResult> => {
    return withRunpaneAction(services, 'repos:rename', {}, () => {
      const normalized = parseRepoRenameRequest(request);
      const project = resolveRepoSelector(databaseService.getAllProjects(), normalized.repo);
      const renamed = databaseService.updateProject(project.id, { name: normalized.name });
      if (!renamed) throw repoNotFound(`with id ${project.id}`);
      sessionManager.emit('project:list-changed');
      return { ok: true, repo: projectToRepoSummary(renamed, sessionManager.getSessionsForProject(renamed.id).length) };
    }, result => ({ repoId: result.repo.id }));
  });

  commandRegistry.register('runpane:panes:rename', async (request: PaneCommandValue): Promise<RunpanePaneRenameResult> => {
    return withRunpaneAction(services, 'panes:rename', {}, () => {
      const normalized = parsePaneRenameRequest(request);
      const pane = resolvePane(sessionManager, normalized.paneId);
      const project = sessionManager.getProjectForSession(pane.id);
      if (!project) {
        throw new Error(`No Pane repo found for pane ${pane.id}`);
      }

      if (normalized.dryRun) {
        return {
          ok: true,
          dryRun: true,
          pane: sessionToPaneSummary({ ...pane, name: normalized.name }, project),
        };
      }

      const renamedPane = sessionManager.renameSession(pane.id, normalized.name);

      return {
        ok: true,
        pane: sessionToPaneSummary(renamedPane, project),
      };
    }, result => ({ paneId: result.pane.paneId }));
  });

  commandRegistry.register('runpane:panes:focus', async (request: PaneCommandValue): Promise<RunpanePaneFocusResult> => {
    return withRunpaneAction(services, 'panes:focus', {}, async () => {
      const normalized = parsePaneFocusRequest(request);
      const pane = resolvePane(sessionManager, normalized.paneId);

      if (pane.archived) {
        throw new Error(`Pane ${normalized.paneId} is archived and cannot be focused`);
      }

      if (normalized.panelId) {
        const panel = resolvePanel(normalized.panelId);
        if (panel.sessionId !== pane.id) {
          throw new Error(`Panel ${normalized.panelId} does not belong to Pane ${pane.id}`);
        }
      }

      // Last used only: pane:focus-requested moves the host's own desktop, and no other client.
      if (normalized.panelId) {
        await panelManager.rememberActivePanel(pane.id, normalized.panelId);
      }

      // A headless host has no window; its connected clients still follow the event.
      const window = services.getMainWindow();
      if (window) raiseWindow(window);

      const focusEvent: RunpanePaneFocusRequestedEvent = {
        paneId: pane.id,
        panelId: normalized.panelId,
      };
      getPaneEventSink().send('pane:focus-requested', focusEvent);

      return {
        ok: true,
        paneId: pane.id,
        panelId: normalized.panelId,
        focused: true,
      };
    }, result => ({ paneId: result.paneId, ok: result.ok }));
  });

  commandRegistry.register('runpane:panes:create', async (request: PaneCommandValue): Promise<RunpanePaneCreateResult> => {
    return withRunpaneAction(services, 'panes:create', {}, async () => {
      const normalized = parsePaneCreateRequest(request);
      // To-dos: a start from a to-do's Session waits for the load gate (the CLI assigns --todo once the tab exists).
      todoAgentStart(services, request, normalized.callerPanelId, normalized.dryRun !== true);
      const repo = resolveRepoSelector(databaseService.getAllProjects(), normalized.repo);
      await refuseOtherProject(repo, { tab: callingTab(normalized.callerPanelId), sessionId: normalized.associateSession }, normalized.projectLimit);
      const repoSummary = projectToRepoSummary(repo, sessionManager.getSessionsForProject(repo.id).length);

      if (normalized.dryRun) {
        const items = await mapSequentially(normalized.panes, async (pane, index): Promise<RunpanePaneCreateResultItem> => {
          try {
            await validateRequestedBranch(services, repo, pane.branch);
          } catch (error) {
            return createFailureItem(index, pane, error);
          }
          return {
            ok: true,
            index,
            name: pane.name,
            pinned: Boolean(pane.pinned),
            tool: describeTool(resolveToolSpec(pane.tool, new PathResolver(repo).environment)),
          };
        });
        return { ok: items.every(item => item.ok), repo: repoSummary, items };
      }

      if (!taskQueue) {
        throw new Error('Task queue not initialized');
      }

      const associateSession = joinedSessionId(services, normalized);
      const items = await mapSequentially(
        normalized.panes,
        async (item, index) => {
          const created = await createPaneItem(services, repo, item, index, {
            timeoutMs: normalized.timeoutMs,
            waitReady: normalized.waitReady,
            waitSetup: normalized.waitSetup,
            readyTimeoutMs: normalized.readyTimeoutMs,
            activate: resolvePaneCreateActivation(normalized, item),
            associateSession,
            expectReport: normalized.expectReport,
            source: normalized.source,
            callerPanelId: normalized.callerPanelId,
          });
          if (normalized.focus === true) requestHostDesktopFocus(created);
          return created;
        },
      );

      return {
        ok: items.every(isPaneCreateItemSuccessful),
        repo: repoSummary,
        items,
      };
    }, result => ({ repoId: result.repo.id, resultCount: result.items.length, failure: result.items.map(createFailure).find(Boolean) }));
  });

  commandRegistry.register('runpane:panes:adopt', async (request: PaneCommandValue): Promise<RunpanePaneAdoptResult> => {
    return withRunpaneAction(services, 'panes:adopt', {}, async () => {
      const normalized = parsePaneAdoptRequest(request);
      const repo = resolveRepoSelector(databaseService.getAllProjects(), normalized.repo);
      await refuseOtherProject(repo, { tab: callingTab(normalized.callerPanelId), sessionId: normalized.associateSession }, normalized.projectLimit);
      const repoSummary = projectToRepoSummary(repo, sessionManager.getSessionsForProject(repo.id).length);
      const items: RunpanePaneCreateResultItem[] = [];
      const associateSession = joinedSessionId(services, normalized);

      for (const [index, item] of normalized.panes.entries()) {
        let createdSessionId: string | undefined;
        let storedWorktreePath = item.path;
        try {
          const validatedPath = await validateAdoptedWorktree(services, repo, item.path);
          storedWorktreePath = validatedPath.storagePath;
          await services.archiveCleanupManager?.assertPathAvailable(validatedPath.pathResolver.toFileSystem(storedWorktreePath));
          const existing = findSessionByWorktreeIdentity(
            databaseService.getAllSessionsIncludingArchived({ includeHidden: true }),
            validatedPath.identityPath,
            validatedPath.pathResolver,
          );
          if (existing) {
            throw new Error(`Worktree path is already registered by pane "${existing.name}" (${existing.id})`);
          }
          const tool = resolveToolSpec(item.tool, new PathResolver(repo).environment);
          assertResumableTool(tool, item.resume);
          if (normalized.dryRun) {
            items.push({ ok: true, index, name: item.name, pinned: item.pinned !== false, worktreePath: storedWorktreePath, tool: describeTool(tool) });
            continue;
          }

          const session = await sessionManager.createSession(
            item.name,
            storedWorktreePath,
            '',
            path.basename(storedWorktreePath),
            undefined,
            repo.id,
            false,
            item.folder
              ? resolveOrCreateAdoptFolder(databaseService, repo.id, item.folder)
              : undefined,
            'none',
            undefined,
            item.baseBranch,
            item.pinned !== false,
            { worktreeOwnership: 'external' },
          );
          createdSessionId = session.id;
          await sessionManager.updateSession(session.id, { status: 'stopped' });
          const stoppedSession = sessionManager.getSession(session.id);
          if (!stoppedSession) throw new Error(`Created session ${session.id} was not found after status update`);
          const association = await associateCreatedPane(services, associateSession, session.id);
          await Promise.all([
            panelManager.ensureExplorerPanel(session.id),
            panelManager.ensureDiffPanel(session.id),
          ]);

          // Announce the Pane before any readiness wait, as `panes create` does.
          sessionManager.emitSessionCreated(stoppedSession, {
            activateOnCreate: normalized.focus === true,
            createDefaultTerminalOnCreate: false,
          });
          const launch = item.launch === true;
          const { panel, readiness, initialInput } = await createTerminalPanelForSession(services, stoppedSession, tool, {
            explicitTitle: item.tool.title !== undefined,
            activate: normalized.focus === true,
            launch,
            agentSessionId: item.resume,
            waitReady: launch && normalized.waitReady,
            readyTimeoutMs: normalized.readyTimeoutMs,
          });
          items.push({
            ok: Boolean((!readiness || readiness.ok) && isInitialInputDelivered(initialInput, readiness)),
            index,
            name: item.name,
            pinned: item.pinned !== false,
            sessionId: session.id,
            paneId: session.id,
            panelId: panel.id,
            worktreePath: storedWorktreePath,
            tool: describeTool(tool),
            active: Boolean(panel.state.isActive),
            focused: Boolean(panel.state.isActive),
            association,
            readiness,
            initialInput,
            nextCommand: initialInput?.nextCommand ?? readiness?.nextCommand ?? panelOutputCommand(panel.id),
          });
          if (normalized.focus === true) requestHostDesktopFocus({ paneId: session.id, panelId: panel.id });
        } catch (error) {
          let failureSessionId = createdSessionId;
          let archived = false;
          if (createdSessionId) {
            try {
              await sessionManager.archiveSession(createdSessionId);
              archived = true;
              if (databaseService.deleteArchivedSessionPermanently(createdSessionId)) {
                failureSessionId = undefined;
              }
            } catch (rollbackError) {
              console.error(`[Runpane] Failed to roll back adopted pane ${createdSessionId}:`, rollbackError);
            }
          }
          items.push(createFailureItem(index, item, error, failureSessionId, storedWorktreePath, archived));
        }
      }

      return { ok: items.every(item => item.ok), repo: repoSummary, items };
    }, result => ({ repoId: result.repo.id, resultCount: result.items.length }));
  });

  commandRegistry.register('runpane:panes:archive', async (request: PaneCommandValue): Promise<RunpanePaneArchiveResult | RunpanePaneArchiveBulkResult> => {
    if (isRecord(request) && request.sessionId !== undefined) {
      return withRunpaneAction(services, 'panes:archive', {}, async () => {
        return archiveSessionPanes(services, commandRegistry, parsePaneArchiveBulkRequest(request));
      }, result => ({ resultCount: result.items.length, ok: result.ok }));
    }
    return withRunpaneAction(services, 'panes:archive', {}, async () => {
      const normalized = parsePaneArchiveRequest(request);
      const pane = resolvePane(sessionManager, normalized.paneId);

      if (pane.archived) {
        throw new Error(`Pane ${normalized.paneId} is already archived`);
      }

      const removeWorktree = Boolean(normalized.removeWorktree);
      await assertRemovableWorktree(services, pane, removeWorktree);
      const { safetyCheck, blockCode, worktreeCleanupApplicable } = await checkPaneArchive(services, pane, removeWorktree);
      if (normalized.dryRun) {
        return {
          ok: true,
          paneId: normalized.paneId,
          dryRun: true,
          wouldArchive: Boolean(normalized.force) || !blockCode,
          forced: Boolean(normalized.force),
          safetyCheck,
          blocked: blockCode
            ? {
                code: blockCode,
                message: describeArchiveBlock(blockCode, safetyCheck),
                safetyCheck,
              }
            : undefined,
          scratch: await paneScratchUsage(pane.id, worktreeCleanupApplicable ? pane.worktreePath : undefined, archiveRetentionDays(services.configManager.getConfig())),
        };
      }

      if (!normalized.force) {
        if (blockCode) {
          const blocked: RunpanePaneArchiveBlockedResult = {
            ok: false,
            paneId: normalized.paneId,
            blocked: {
              code: blockCode,
              message: describeArchiveBlock(blockCode, safetyCheck),
              safetyCheck,
            },
            nextCommand: `runpane panes archive --pane ${normalized.paneId}${removeWorktree ? ' --remove-worktree' : ''} --force --yes --json`,
          };
          return blocked;
        }
      }

      // After the checks above, which take a while: a tab opened during them counts.
      const inUse = normalized.unlessInUse ? terminalAndChatTabs(pane.id) : [];
      if (inUse.length > 0) {
        throw new PaneError('ERR_RUNPANE_PANE_IN_USE', `Its Pane, worktree and branch were kept, as another tab is in the Pane: ${inUse.map(panel => `${panel.title} (panel ${panel.id})`).join(', ')}.`, 'Leave the Pane to that tab.');
      }
      const cleanup = await archivePaneAndRemoveWorktree(services, commandRegistry, pane, worktreeCleanupApplicable, Boolean(normalized.force));
      const success: RunpanePaneArchiveSuccessResult = {
        ok: isArchiveCleanupOk(cleanup.worktreeCleanup),
        paneId: normalized.paneId,
        archived: true,
        forced: Boolean(normalized.force),
        ...cleanup,
        worktreePath: pane.worktreePath,
        safetyCheck,
      };
      return success;
    }, result => ({ paneId: result.paneId, ok: result.ok }));
  });

  commandRegistry.register('runpane:panels:list', async (request: PaneCommandValue): Promise<RunpanePanelListResult> => {
    return withRunpaneAction(services, 'panels:list', {}, async () => {
      const normalized = parsePanelListRequest(request);
      const pane = resolvePane(sessionManager, normalized.paneId);
      const storedPanels = panelManager.getPanelsForSession(pane.id);
      // Read together with the tabs: a list must never lack both the agent's tab and the word that it is coming.
      const awaited = missingAgentTabs.get(pane.id);
      const dockPanelId = getDockTerminalPanel(storedPanels)?.id;
      const panels = await Promise.all(storedPanels.map(async panel =>
        panelToSummary(panel, dockPanelId, await terminalPanelManager.hasLaunchCommandExited(panel.id))));
      const hasAgentTab = storedPanels.some(panel => panel.type === 'chat' || (panel.type === 'terminal' && panel.id !== dockPanelId));
      const settled = awaited?.agentTab === 'failed' && hasAgentTab;
      if (settled) missingAgentTabs.delete(pane.id);

      return {
        ok: true,
        paneId: pane.id,
        panels,
        ...(!settled && awaited),
      };
    }, result => ({ paneId: result.paneId, resultCount: result.panels.length }));
  });

  commandRegistry.register('runpane:panels:create', async (request: PaneCommandValue): Promise<RunpanePanelCreateResult> => {
    return withRunpaneAction(services, 'panels:create', {}, async () => {
      const normalized = parsePanelCreateRequest(request);
      const pane = resolvePane(sessionManager, normalized.paneId);
      const repo = sessionManager.getProjectForSession(pane.id);
      if (repo) await refuseOtherProject(repo, { tab: callingTab(normalized.callerPanelId) }, normalized.projectLimit, pane.id);
      const todoStart = todoAgentStart(services, request, normalized.callerPanelId, normalized.type !== 'chat' ? Boolean(normalized.tool) : true);
      if (normalized.type === 'chat' && normalized.chat) {
        const chat = await createRunpaneChatTab(services, pane.id, normalized, normalized.chat);
        todoStart?.assign(chat.panelId);
        return chat;
      }
      if (!repo) {
        throw new Error(`No Pane repo found for pane ${pane.id}`);
      }
      if (!normalized.tool) throw new Error('Panel create request must include tool');
      const tool = resolveToolSpec(normalized.tool, new PathResolver(repo).environment);
      assertResumableTool(tool, normalized.resume);
      const { panel, readiness, initialInput, promptFile, attachments, warnings } = await createTerminalPanelForSession(services, pane, tool, {
        explicitTitle: normalized.tool.title !== undefined,
        expectReport: shouldExpectReport(normalized, Boolean(tool.initialInput)),
        openedBy: panelOpener(normalized.source, normalized.callerPanelId),
        activate: resolvePanelCreateActivation(normalized, tool),
        agentSessionId: normalized.resume,
        waitReady: normalized.waitReady,
        readyTimeoutMs: normalized.readyTimeoutMs,
      });
      if (normalized.replacesPanelId) await services.orchestrationSessionManager?.replaceWorkerTab(normalized.replacesPanelId, panel.id);
      const expectedReport = services.expectedReportTracker?.expectation(panel.id);
      todoStart?.assign(panel.id);

      return {
        ok: Boolean((!readiness || readiness.ok) && isInitialInputDelivered(initialInput, readiness)),
        paneId: pane.id,
        panelId: panel.id,
        title: panel.title,
        active: Boolean(panel.state.isActive),
        focused: Boolean(panel.state.isActive),
        tool: describeTool(tool),
        readiness,
        initialInput,
        promptFile,
        attachments,
        warnings,
        expectedReport,
        nextCommand: initialInput?.nextCommand ?? readiness?.nextCommand ?? panelOutputCommand(panel.id),
      };
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      ok: result.ok,
      resultCount: 1,
      failure: createFailure(result),
    }));
  });

  commandRegistry.register('runpane:panels:open', async (request: PaneCommandValue): Promise<RunpanePanelOpenResult> => {
    return withRunpaneAction(services, 'panels:open', {}, async () => {
      const normalized = parsePanelOpenRequest(request);
      // A pane:// link to a tab names its own Pane: that tab comes forward, and nothing new opens.
      if (normalized.url !== undefined && /^pane:/iu.test(normalized.url)) return openLinkedTab(sessionManager, normalized);
      const pane = resolvePane(sessionManager, normalized.paneId);
      if (pane.archived) {
        throw new Error(`Pane ${pane.id} is archived; panels cannot be opened in it`);
      }
      const target = normalized.url !== undefined
        ? await resolvePanelOpenUrl(normalized.url, services, pane)
        : await resolvePanelOpenFile(services, pane, normalized.filePath ?? '');
      const placement = normalized.placement ?? 'split';
      // To-dos (D-408): a page an assigned tab opens beside the person attaches to its to-do.
      const opener = paneCommandCaller()?.panelId;
      const openedFile = normalized.url?.startsWith('file://') ? normalized.url : normalized.filePath ? path.resolve(pane.worktreePath, normalized.filePath) : undefined;
      if (opener && openedFile) activeTodoService(services)?.onPanelOpened(opener, openedFile);
      // Brings the tab forward on clients showing this Pane; never raises or focuses the window.
      const activate = normalized.noFocus !== true;
      const existing = panelManager.getPanelsForSession(pane.id).find(panel => panelShowsOpenTarget(panel, target));

      let panel: ToolPanel;
      if (existing) {
        const title = normalized.title && normalized.title !== existing.title ? normalized.title : undefined;
        if (activate) {
          await panelManager.setActivePanel(pane.id, existing.id, placement);
        }
        // Publish the final active state and reload signal together for desktop consumers.
        const current = panelManager.getPanel(existing.id) ?? existing;
        const state = {
          ...current.state,
          customState: { ...current.state.customState, reopenedAt: new Date().toISOString(), reopenedWithFocus: activate },
        };
        await panelManager.updatePanel(existing.id, { title, state });
        panel = panelManager.getPanel(existing.id) ?? existing;
      } else {
        const metadata: Partial<ToolPanelMetadata> = { openPlacement: placement };
        const openedBy = panelOpener(normalized.source, normalized.callerPanelId);
        if (openedBy) metadata.openedBy = openedBy;
        panel = await panelManager.createPanel({
          sessionId: pane.id,
          type: target.type,
          title: normalized.title || target.title,
          initialState: { customState: target.customState },
          metadata,
          activate,
          announceActivation: activate,
        });
      }

      const result: RunpanePanelOpenResult = {
        ok: true,
        paneId: pane.id,
        panelId: panel.id,
        type: target.type,
        title: panel.title,
        url: target.type === 'browser' ? target.customState.currentUrl : undefined,
        filePath: target.filePath,
        placement,
        active: Boolean(panel.state.isActive),
        reused: Boolean(existing),
      };
      // The tab opens either way: a page naming files outside its folder only earns a warning.
      const outside = target.hostPath ? await outsidePageFolderWarning(target.hostPath).catch(() => undefined) : undefined;
      if (outside) result.warnings = [outside];
      return result;
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      ok: result.ok,
      resultCount: 1,
    }));
  });

  commandRegistry.register('runpane:panels:close', async (request: PaneCommandValue): Promise<RunpanePanelCloseResult> => {
    return withRunpaneAction(services, 'panels:close', {}, async (): Promise<RunpanePanelCloseResult> => {
      const normalized = parsePanelCloseRequest(request);
      const panel = panelManager.getPanel(normalized.panelId);
      if (!panel) {
        return { ok: true, panelId: normalized.panelId, closed: false, alreadyClosed: true };
      }
      const base = { paneId: panel.sessionId, panelId: panel.id, type: panel.type, title: panel.title };
      const force = normalized.force === true;
      const refused = await panelCloseRefusal(panel, force);
      if (normalized.dryRun) {
        const preview: RunpanePanelCloseResult = { ok: !refused, ...base, closed: false, dryRun: true, wouldClose: !refused };
        if (refused) preview.refused = refused;
        return preview;
      }
      if (refused) {
        return { ok: false, ...base, closed: false, refused };
      }
      // The UI's own close: stops a terminal's process, then removes the tab. The Pane and its worktree stay.
      const deleted = decodeBoundary(
        await commandRegistry.invoke('panels:delete', [panel.id]),
        boundary.object({ success: boundary.boolean, error: boundary.optional(boundary.string) }),
      );
      if (!deleted.success) {
        throw new PaneError('ERR_RUNPANE_PANEL_CLOSE_FAILED', `Pane could not close panel ${panel.id}: ${deleted.error ?? 'it gave no reason'}. The tab is still open.`, 'See the Pane\'s tabs with `runpane panels list --pane <pane-id>`.');
      }
      return force ? { ok: true, ...base, closed: true, forced: true } : { ok: true, ...base, closed: true };
    }, result => ({ paneId: result.paneId, panelId: result.panelId, ok: result.ok, resultCount: result.closed ? 1 : 0 }));
  });

  commandRegistry.register('runpane:panels:output', async (request: PaneCommandValue): Promise<RunpanePanelOutputResult> => {
    return withRunpaneAction(services, 'panels:output', {}, async () => {
      const normalized = parsePanelOutputRequest(request);
      const panel = resolvePanel(normalized.panelId);
      const limit = normalized.limit ?? DEFAULT_PANEL_OUTPUT_LIMIT;
      if (panel.type === 'chat') return chatTabOutput(getChatTabManager(), panel, limit);
      if (panel.type !== 'terminal' && readOnlyPaneCaller()) {
        throw new PaneError(READ_ONLY_ACCESS_CODE, `A device paired Read only reads terminal and chat tabs; tab ${panel.id} is a ${panel.type} tab, so nothing was read.`, 'Ask the computer\'s owner what that tab shows.');
      }
      const scrollbackResult = panel.type === 'terminal' ? await panelScrollbackOutput(panel, limit) : null;

      if (scrollbackResult) {
        return {
          ok: true,
          panelId: panel.id,
          paneId: panel.sessionId,
          limit,
          returnedCount: scrollbackResult.text ? 1 : 0,
          hasMore: scrollbackResult.hasMore,
          outputs: scrollbackResult.text
            ? [{
                type: 'stdout',
                data: scrollbackResult.text,
                timestamp: scrollbackResult.timestamp,
              }]
            : [],
          text: scrollbackResult.text,
        };
      }

      const fetchedOutputs = sessionManager.getPanelOutputs(panel.id, limit + 1);
      const hasMore = fetchedOutputs.length > limit;
      const outputs = hasMore ? fetchedOutputs.slice(fetchedOutputs.length - limit) : fetchedOutputs;
      const records = outputs.map(outputToRecord);

      return {
        ok: true,
        panelId: panel.id,
        paneId: panel.sessionId,
        limit,
        returnedCount: records.length,
        hasMore,
        outputs: records,
        text: outputs.map(outputToText).join(''),
      };
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      resultCount: result.outputs.length,
      limit: result.limit,
    }));
  });

  commandRegistry.register('runpane:panels:input', async (request: PaneCommandValue): Promise<RunpanePanelInputResult> => {
    return withRunpaneAction(services, 'panels:input', {}, () => {
      const normalized = parsePanelInputRequest(request);
      const panel = resolvePanel(normalized.panelId);
      if (panel.type === 'chat') throw chatTabNoTerminal(panel, 'input');

      if (panel.type !== 'terminal') {
        throw new Error(`Panel ${panel.id} is a ${panel.type} panel, not a terminal panel`);
      }
      if (!terminalPanelManager.isTerminalInitialized(panel.id)) {
        throw new Error(`Terminal panel ${panel.id} is not initialized`);
      }

      if (normalized.source === 'user') getMobilePushSender(configManager).observeInput(panel.id, normalized.input);
      terminalPanelManager.writeProgrammaticInput(panel.id, normalized.input, terminalPanelManager.getTerminalSnapshot(panel.id) ?? undefined);

      return {
        ok: true,
        panelId: panel.id,
        paneId: panel.sessionId,
        inputBytes: Buffer.byteLength(normalized.input, 'utf8'),
        sentAt: new Date().toISOString(),
        nextCommand: panelOutputCommand(panel.id),
      };
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      inputBytes: result.inputBytes,
    }));
  });

  commandRegistry.register('runpane:panels:run', async (request: PaneCommandValue): Promise<RunpanePanelRunResult> => {
    return withRunpaneAction(services, 'panels:run', {}, async () => {
      const normalized = parsePanelRunRequest(request);
      const pane = resolvePane(sessionManager, normalized.paneId);
      if (pane.archived) {
        throw new PaneError('ERR_RUNPANE_PANE_ARCHIVED', `Pane ${pane.name} is archived, so the command was not run. Nothing was changed.`, 'Restore the Pane from the Archived list in Pane, or run the command in another Pane with --pane <pane-id>.');
      }
      const initialState: TerminalPanelState = { command: { line: normalized.command } };
      const panel = await panelManager.createPanel({
        sessionId: pane.id,
        type: 'terminal',
        title: normalized.title ?? programTitle(normalized.command),
        initialState,
        metadata: { openedBy: panelOpener(normalized.source, normalized.callerPanelId) },
        ...(normalized.focus ? { announceActivation: true } : { activate: false }),
      });
      // A start that fails stays on the tab, where the person can read why and run it again.
      await terminalPanelManager.startCommand(panel.id, undefined, pane.worktreePath, sessionWslContext(services, pane.id))
        .catch(error => console.warn(`[Runpane] The command in panel ${panel.id} did not start:`, error));
      const command = requireCommandState(panel.id);
      return {
        ok: command.state !== 'failed-to-start',
        paneId: pane.id,
        panelId: panel.id,
        title: panel.title,
        command,
        nextCommand: panelWaitCommand(panel.id, 'exit'),
      };
    }, result => ({ paneId: result.paneId, panelId: result.panelId, ok: result.ok, resultCount: 1 }));
  });

  // The Run again button on a finished tab: the only way a command that ran starts another time.
  // `startedAt` names the run the button was shown for, so a repeated request starts nothing.
  commandRegistry.register('runpane:panels:run-again', async (request: PaneCommandValue): Promise<RunpanePanelRunResult> => {
    return withRunpaneAction(services, 'panels:run-again', {}, async () => {
      const { panelId, startedAt } = decodeBoundary(request, boundary.object({ panelId: boundary.nonEmptyString, startedAt: boundary.nullable(boundary.string) }));
      const panel = resolveTerminalPanel(panelId);
      // The owner's tab runs with the owner's project secrets.
      const teammate = teammatePaneCaller();
      if (teammate && !panel.metadata.teammate) throw teammateSecretRefusal(teammate, 'run the command in this tab again');
      const pane = resolvePane(sessionManager, panel.sessionId);
      await terminalPanelManager.startCommand(panel.id, startedAt ?? undefined, pane.worktreePath, sessionWslContext(services, pane.id));
      return { ok: true, paneId: pane.id, panelId: panel.id, title: panel.title, command: requireCommandState(panel.id), nextCommand: panelWaitCommand(panel.id, 'exit') };
    }, result => ({ paneId: result.paneId, panelId: result.panelId, ok: result.ok, resultCount: 1 }));
  });

  commandRegistry.register('runpane:panels:resume', async (request: PaneCommandValue): Promise<RunpanePanelResumeResult> => {
    return withRunpaneAction(services, 'panels:resume', {}, async () => {
      const normalized = parsePanelResumeRequest(request);
      const target = resolveAgentPanel(normalized.panelId);
      if (target.type === 'chat') {
        const result = await resumeChatTab(target);
        if (!normalized.waitReady) return result;
        const readiness = await waitForReadyAgent(target, normalized.readyTimeoutMs);
        return { ...result, ok: readiness.ok, readiness, nextCommand: readiness.nextCommand ?? result.nextCommand };
      }
      if (commandOf(target) && !terminalPanelManager.isCommandLive(target.id)) {
        throw new PaneError('ERR_RUNPANE_COMMAND_NOT_RESUMABLE', `Tab ${target.title} ran one command, and Pane never runs a command again by itself, so nothing was started.`, 'Press Run again in the tab, or run it in a new tab with `runpane run -- <command>`.');
      }
      return resumeTerminalPanel(services, resolveTerminalPanel(normalized.panelId), normalized);
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      ok: result.ok,
      resultCount: result.action === 'resumed' ? 1 : 0,
    }));
  });

  commandRegistry.register('runpane:panels:pause', async (request: PaneCommandValue): Promise<RunpanePauseResult> => {
    return withRunpaneAction(services, 'panels:pause', {}, async () => {
      const target = resolvePanel(parsePauseTarget(request, 'panelId', 'Panel pause'));
      if (target.type === 'chat') throw new PaneError('ERR_RUNPANE_CHAT_NOT_PAUSABLE', `Panel ${target.id} is a chat tab, and Pause leaves chat tabs running, so nothing was paused. Its agent keeps running.`, `Press Stop in the tab to end its turn, or close the tab: runpane panels close --panel ${target.id}.`);
      const panel = resolveTerminalPanel(target.id);
      return pauseTabs(services, { kind: 'panel', panelId: panel.id, paneId: panel.sessionId }, [panel.id], 0, mark => terminalPanelManager.pausePanels([panel.id], mark));
    }, pauseActionMetrics);
  });

  commandRegistry.register('runpane:panes:pause', async (request: PaneCommandValue): Promise<RunpanePauseResult> => {
    return withRunpaneAction(services, 'panes:pause', {}, async () => {
      const pane = resolvePane(sessionManager, parsePauseTarget(request, 'paneId', 'Pane pause'));
      return pauseTabs(services, { kind: 'pane', paneId: pane.id, paneName: pane.name }, terminalPanelIdsOf([pane.id]), chatPanelIdsOf([pane.id]).length, mark => pausePanes(commandRegistry, [pane.id], mark));
    }, pauseActionMetrics);
  });

  commandRegistry.register('runpane:panes:resume', async (request: PaneCommandValue): Promise<RunpanePauseResult> => {
    return withRunpaneAction(services, 'panes:resume', {}, async () => {
      const pane = resolvePane(sessionManager, parsePauseTarget(request, 'paneId', 'Pane resume'));
      return resumeTabs(services, commandRegistry, { kind: 'pane', paneId: pane.id, paneName: pane.name }, [pane.id]);
    }, pauseActionMetrics);
  });

  commandRegistry.register('runpane:sessions:pause', async (request: PaneCommandValue): Promise<RunpanePauseResult> => {
    return withRunpaneAction(services, 'sessions:pause', {}, async () => {
      const record = await requireOrchestrationSessionManager(services).get({ sessionId: parsePauseTarget(request, 'sessionId', 'Session pause') });
      const paneIds = requireOrchestrationSessionManager(services).pausablePaneIds(record.id);
      return pauseTabs(services, { kind: 'session', sessionId: record.id, sessionName: record.name }, terminalPanelIdsOf(paneIds), chatPanelIdsOf(paneIds).length, mark => pausePanes(commandRegistry, paneIds, mark));
    }, pauseActionMetrics);
  });

  commandRegistry.register('runpane:sessions:resume', async (request: PaneCommandValue): Promise<RunpanePauseResult> => {
    return withRunpaneAction(services, 'sessions:resume', {}, async () => {
      const record = await requireOrchestrationSessionManager(services).get({ sessionId: parsePauseTarget(request, 'sessionId', 'Session resume') });
      if (record.archived) {
        throw new PaneError('ERR_RUNPANE_SESSION_ARCHIVED', `Session ${record.name} is archived, so it was not resumed. Nothing was changed.`, 'Restore the Session in Pane, then resume it.');
      }
      const paneIds = requireOrchestrationSessionManager(services).pausablePaneIds(record.id);
      return resumeTabs(services, commandRegistry, { kind: 'session', sessionId: record.id, sessionName: record.name }, paneIds);
    }, pauseActionMetrics);
  });

  // Snooze and triggers (docs/SESSIONS.md): `--until` and `--at` are read here, with the
  // snooze box's reader, in the zone the CLI runs in; the reply says the exact time it chose.
  commandRegistry.register('runpane:sessions:snooze', async (request: PaneCommandValue): Promise<RunpaneSessionTimerResult> => {
    return withRunpaneAction(services, 'sessions:snooze', {}, async () => {
      const input = decodeBoundary(request, runpaneSessionTimerSchema);
      const manager = requireOrchestrationSessionManager(services);
      const selector = runpaneTimerSession(manager, input);
      const reading = readRunpaneWhen(services, input.when, input.zone, '--until');
      const record = await manager.snooze(selector, { until: reading.at, message: input.message, source: 'agent' });
      const when = runpaneWhenText(reading.at, input.zone);
      return {
        ok: true, sessionId: record.id, sessionName: record.name, at: new Date(reading.at).toISOString(), reading: reading.label,
        message: `Snoozed Session ${record.name} until ${when}${input.message?.trim() ? ', with a message for when it wakes' : ''}.`,
        nextCommand: `runpane sessions wake --session ${record.id}`,
      };
    });
  });

  commandRegistry.register('runpane:sessions:wake', async (request: PaneCommandValue): Promise<RunpaneSessionTimerResult> => {
    return withRunpaneAction(services, 'sessions:wake', {}, async () => {
      const input = decodeBoundary(request, runpaneSessionWakeSchema);
      const manager = requireOrchestrationSessionManager(services);
      const selector = runpaneTimerSession(manager, input);
      const woke = await manager.wake(selector, 'agent');
      const record = woke ?? await manager.get(selector);
      return {
        ok: true, sessionId: record.id, sessionName: record.name,
        message: woke ? `Woke Session ${record.name}.` : `Session ${record.name} was not snoozed; nothing changed.`,
        nextCommand: `runpane sessions get --session ${record.id}`,
      };
    });
  });

  /**
   * `sessions add-trigger`: `--at` once or `--cron` to repeat, with `--why`. `send-later` is add-trigger --at.
   * Run from a Pane tab, the trigger is the agent's: it shows in blue, with the reason, until the person sees it.
   */
  const addTrigger = (action: string) => async (request: PaneCommandValue): Promise<RunpaneSessionTimerResult> => withRunpaneAction(services, action, {}, async () => {
    const input = decodeBoundary(request, runpaneAddTriggerSchema);
    const verb = action.split(':')[1];
    if (!input.message?.trim()) throw new PaneError('ERR_RUNPANE_MESSAGE_REQUIRED', `runpane sessions ${verb} needs --message. Nothing was scheduled.`, 'Pass --message "<text>" with --at "fri 2pm" (once) or --cron "0 9 * * 1-5" (repeats).');
    if ((input.when === undefined) === (input.cron === undefined)) {
      throw new PaneError('ERR_RUNPANE_TRIGGER_FIELDS', `runpane sessions ${verb} needs --at (once) or --cron (repeats), not both. Nothing was scheduled.`, 'Pass --at "fri 2pm" to send it once, or --name <name> --cron "0 9 * * 1-5" to repeat it.');
    }
    const manager = requireOrchestrationSessionManager(services);
    const reading = input.when === undefined ? undefined : readRunpaneWhen(services, input.when, input.zone, '--at');
    const { session: record, trigger } = await manager.saveTrigger(runpaneTimerSession(manager, input), {
      name: input.name, prompt: input.message, cron: input.cron, at: reading && new Date(reading.at).toISOString(),
      compact: input.compact === true, compactMessage: input.compactMessage, limit: input.limit, until: input.until, enabled: true, why: input.why,
    }, input.callerPanelId ? 'agent' : 'user');
    const next = trigger.nextRunAt ? runpaneWhenText(Date.parse(trigger.nextRunAt), input.zone) : undefined;
    return {
      ok: true, sessionId: record.id, sessionName: record.name, triggerId: trigger.id,
      ...(trigger.nextRunAt && { at: trigger.nextRunAt }), ...(reading && { reading: reading.label }),
      message: reading
        ? `Will send the message to Session ${record.name} at ${next}, once.`
        : `Added the trigger ${trigger.name} to Session ${record.name}${next ? `. It runs next at ${next}` : ''}.${trigger.limit !== undefined || trigger.until !== undefined ? ` ${triggerStopsText(trigger, agentLabel(record.agent))}.` : ''}`,
      nextCommand: `runpane sessions remove-trigger --session ${record.id} --trigger ${trigger.id}`,
    };
  });
  commandRegistry.register('runpane:sessions:add-trigger', addTrigger('sessions:add-trigger'));
  commandRegistry.register('runpane:sessions:send-later', addTrigger('sessions:send-later'));

  /** The trigger `--trigger` names, by id or name, in the Session a command is for. */
  const namedTrigger = async (request: PaneCommandValue) => {
    const input = decodeBoundary(request, runpaneNamedTriggerSchema);
    const manager = requireOrchestrationSessionManager(services);
    const selector = runpaneTimerSession(manager, input);
    const wanted = input.trigger.trim().toLowerCase();
    const trigger = (await manager.get(selector)).triggers?.find(item => item.id === input.trigger || item.name.toLowerCase() === wanted);
    return { input, manager, selector, trigger };
  };

  // How an agent says a trigger is done. It reaches the triggers remove-trigger does.
  commandRegistry.register('runpane:sessions:stop-trigger', async (request: PaneCommandValue): Promise<RunpaneSessionTimerResult> => {
    return withRunpaneAction(services, 'sessions:stop-trigger', {}, async () => {
      const { input, manager, selector, trigger } = await namedTrigger(request);
      const record = await manager.stopTrigger(selector, trigger?.id ?? input.trigger, input.callerPanelId ? 'agent' : 'user', input.why);
      return {
        ok: true, sessionId: record.id, sessionName: record.name, triggerId: trigger?.id,
        message: `Stopped the trigger ${trigger?.name ?? input.trigger} in Session ${record.name}. It won't run again unless it is started again in Pane.`,
        nextCommand: `runpane sessions get --session ${record.id}`,
      };
    });
  });

  commandRegistry.register('runpane:sessions:remove-trigger', async (request: PaneCommandValue): Promise<RunpaneSessionTimerResult> => {
    return withRunpaneAction(services, 'sessions:remove-trigger', {}, async () => {
      const { input, manager, selector, trigger } = await namedTrigger(request);
      const record = await manager.deleteTrigger(selector, trigger?.id ?? input.trigger, 'agent');
      return {
        ok: true, sessionId: record.id, sessionName: record.name, triggerId: trigger?.id,
        message: `Deleted the trigger ${trigger?.name ?? input.trigger} from Session ${record.name}.`,
        nextCommand: `runpane sessions get --session ${record.id}`,
      };
    });
  });

  commandRegistry.register('runpane:panels:resume-many', async (request: PaneCommandValue): Promise<RunpanePanelResumeManyResult> => {
    return withRunpaneAction(services, 'panels:resume-many', {}, async () => {
      const normalized = parsePanelResumeManyRequest(request);
      let scope: RunpanePanelResumeManyResult['scope'] = { kind: 'all-stopped' };
      let candidates = workspaceStateReader.listManagedCliPanels();
      if (normalized.sessionId !== undefined) {
        const record = await requireOrchestrationSessionManager(services).get({ sessionId: normalized.sessionId });
        if (record.archived) {
          throw new PaneError(
            'ERR_RUNPANE_SESSION_ARCHIVED',
            `Session ${record.name} is archived, so its panels were not resumed. Nothing was changed.`,
            `Restore the Session in Pane, then run \`runpane panels resume --session ${record.id} --yes\`.`,
          );
        }
        const membership = services.orchestrationSessionManager?.workspaceMembership(record.id);
        scope = { kind: 'session', sessionId: record.id, sessionName: record.name };
        candidates = candidates.filter((candidate) => {
          const limitedTo = membership?.panes.get(candidate.paneId);
          return limitedTo !== undefined
            && (limitedTo.length === 0 || limitedTo.includes(candidate.panelId))
            && !membership?.ownPaneIds.has(candidate.paneId)
            && !membership?.ownPanelIds.has(candidate.panelId);
        });
      }

      // A paused terminal tab stays paused until someone resumes it by name: `--panel`, or its Pane or Session.
      // An auto-paused chat tab is left too: it resumes when opened or sent a message.
      candidates = candidates.filter(candidate => !isPanelPaused(candidate.panelId));
      const exited = await Promise.all(candidates.map(candidate => terminalPanelManager.hasLaunchCommandExited(candidate.panelId)));
      const stopped = candidates.filter((candidate, index) => !candidate.running || exited[index]);
      const concurrency = normalized.concurrency ?? DEFAULT_RESUME_CONCURRENCY;
      // Restart --concurrency panels at a time, then wait on all of them together, so the whole
      // call takes the restarts plus one ready timeout however many panels are in scope.
      const restarted = await mapWithConcurrency(stopped, concurrency, async (candidate): Promise<RunpanePanelResumeManyItem> => {
        const base = {
          panelId: candidate.panelId,
          paneId: candidate.paneId,
          paneName: candidate.paneName,
          panelTitle: candidate.panelTitle,
          agentType: candidate.agentType,
        };
        try {
          const target = resolveAgentPanel(candidate.panelId);
          const result = target.type === 'chat' ? await resumeChatTab(target) : await resumeTerminalPanel(services, resolveTerminalPanel(candidate.panelId), { waitReady: false });
          return { ...base, ok: result.ok, action: result.action, message: result.message, agentSessionId: result.agentSessionId };
        } catch (error) {
          return { ...base, ok: false, error: error instanceof PaneError ? paneErrorText(error) : error instanceof Error ? error.message : String(error) };
        }
      });
      const items = normalized.waitReady
        ? await Promise.all(restarted.map(async (item): Promise<RunpanePanelResumeManyItem> => {
          if (item.error !== undefined) return item;
          const panel = panelManager.getPanel(item.panelId);
          if (!panel) return { ...item, ok: false, error: `Panel ${item.panelId} disappeared while resuming` };
          const readiness = await waitForReadyAgent(panel, normalized.readyTimeoutMs);
          return { ...item, ok: readiness.ok, readiness };
        }))
        : restarted;

      return {
        ok: items.every(item => item.ok),
        scope,
        resumed: items.filter(item => item.action === 'resumed').length,
        alreadyRunning: candidates.length - stopped.length + items.filter(item => item.action === 'already-running').length,
        failed: items.filter(item => item.error !== undefined).length,
        notReady: items.filter(item => item.readiness !== undefined && !item.readiness.ok).length,
        concurrency,
        items,
        nextCommand: scope.kind === 'session' ? `runpane sessions overview --session ${scope.sessionId} --json` : undefined,
      };
    }, result => ({ ok: result.ok, resultCount: result.resumed }));
  });

  commandRegistry.register('runpane:panels:screen', async (request: PaneCommandValue): Promise<RunpanePanelScreenResult> => {
    return withRunpaneAction(services, 'panels:screen', {}, async () => {
      const normalized = parsePanelScreenRequest(request);
      const target = resolveAgentPanel(normalized.panelId);
      if (target.type === 'chat') return chatTabScreen(getChatTabManager(), target, normalized.limit ?? DEFAULT_PANEL_SCREEN_LIMIT);
      const panel = resolveTerminalPanel(normalized.panelId);
      return await buildPanelScreenResult(panel, normalized.limit ?? DEFAULT_PANEL_SCREEN_LIMIT);
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      limit: result.limit,
      resultCount: result.returnedLineCount,
    }));
  });

  commandRegistry.register('runpane:panels:submit', async (request: PaneCommandValue): Promise<RunpanePanelSubmitResult> => {
    return withRunpaneAction(services, 'panels:submit', {}, async () => {
      const normalized = parsePanelSubmitRequest(request);
      const panel = resolveAgentPanel(normalized.panelId);
      // T-104: one agent's tab writing to another gets an id (M-n) and a reply line; the person's text goes as typed.
      const messages = services.agentMessageService;
      const callerPanelId = paneCommandCaller()?.panelId;
      // An agent on another computer: no M-n here, but its line says who it is and how to answer.
      const sender = normalized.from !== undefined && isRemotePaneCommand() && normalized.source !== 'user' && normalized.input.trim() && messages?.agentTab(panel.id)
        ? decodeOtherComputerSender(normalized.from) : undefined;
      const fromAgent = !normalized.fromPane && !sender && messages?.isAgentMessage({
        callerPanelId, receiverPanelId: panel.id, body: normalized.input, source: normalized.source,
      }) === true;
      // One key pressed in a terminal agent's open question answers that question: no message, so nothing is added to it.
      // Anywhere else one character is read as words, and those must say which agent sent them.
      const isKey = (fromAgent || sender !== undefined) && panel.type !== 'chat' && isOneKey(normalized) && askingAgent(panel.id) !== undefined;
      const isMessage = fromAgent && !isKey;
      const senderLine = sender && !isKey && await otherComputerLine(sender, normalizeRemoteDaemonConfig(configManager.getConfig().remoteDaemon).client.computers, readTailscaleStatus);
      // A file-pointer message writes its prompt file first, so the line the tab shows (`Read and follow <path>`)
      // is the message, and carries its id and reply route like any other.
      let toSend = normalized;
      let pointerFields: PointerResultFields = {};
      // A replay (same operation id and the same request) sends what the first send did and returns its paths: no new file.
      const requestKey = createHash('sha256').update(JSON.stringify({ input: normalized.input, asFilePointer: normalized.asFilePointer === true, attachments: normalized.attachments ?? [] })).digest('hex');
      // Overlapping retries of one operation take turns from the lookup to the record, so only the first writes a file.
      const unlock = isMessage && normalized.operationId ? await lockOperation(`${callerPanelId ?? ''}\0${panel.id}\0${normalized.operationId}`) : () => undefined;
      let outgoing: OutgoingMessage | undefined;
      try {
        const prior = isMessage ? messages?.priorSend({ operationId: normalized.operationId, callerPanelId, receiverPanelId: panel.id, requestKey }) : undefined;
        if (prior) {
          toSend = { ...normalized, input: prior.body, asFilePointer: false, attachments: undefined };
          pointerFields = prior.pointer ? pointerResultFields({ file: prior.pointer.promptFile, attachments: prior.pointer.attachments }) : {};
        } else if ((isMessage || senderLine) && normalized.asFilePointer) {
          const wslContext = sessionWslContext(services, panel.sessionId);
          const pointer = await writeAgentPromptFile(panel.sessionId, panel.type === 'chat' ? normalized.input : stripTrailingNewlines(normalizePromptNewlines(normalized.input)), {
            worktreePath: localWorktreePath(services, panel.sessionId, wslContext), attachments: normalized.attachments,
          });
          toSend = { ...normalized, input: pointerLine(pointer, wslContext), asFilePointer: false, attachments: undefined };
          pointerFields = pointerResultFields(pointer);
        }
        outgoing = isMessage ? messages?.beginMessage({
          callerPanelId, receiverPanelId: panel.id, body: toSend.input, source: normalized.source,
          operationId: normalized.operationId, requestKey, expectReply: normalized.expectReply,
          pointer: pointerFields.promptFile ? { promptFile: pointerFields.promptFile, attachments: pointerFields.attachments ?? [] } : undefined,
        }) : undefined;
      } finally {
        unlock();
      }
      // The recorded prompt file is the one the receiver is told to read: return it, whatever this call wrote.
      if (outgoing?.pointer) {
        pointerFields = pointerResultFields({ file: outgoing.pointer.promptFile, attachments: outgoing.pointer.attachments });
      }
      if (senderLine) toSend = { ...toSend, input: `${toSend.input.trimEnd()}\n\n${senderLine}` };
      if (!outgoing) return { ...await submitResolvedPanel(toSend, panel, isKey), ...pointerFields };
      try {
        const result = { ...await submitResolvedPanel({ ...toSend, input: outgoing.text }, panel), ...pointerFields };
        messages?.finishMessage(outgoing.number, result.ok ? { ok: true } : { ok: false, reason: result.blocked?.message ?? 'Pane could not verify it was sent' });
        return { ...result, messageId: outgoing.ref };
      } catch (error) {
        messages?.finishMessage(outgoing.number, { ok: false, reason: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      inputBytes: result.inputBytes,
    }));
  });

  /** Per-operation turns for agent-message submits: resolves with the function that ends this turn. */
  const operationTurns = new Map<string, Promise<void>>();
  async function lockOperation(key: string): Promise<() => void> {
    const before = operationTurns.get(key) ?? Promise.resolve();
    let end: () => void = () => undefined;
    const turn = new Promise<void>(resolve => { end = resolve; });
    const chained = before.then(() => turn);
    operationTurns.set(key, chained);
    await before;
    return () => {
      end();
      if (operationTurns.get(key) === chained) operationTurns.delete(key);
    };
  }

  /** `onlyAsKey`: another agent's one key, typed only while the question it answers is open. */
  async function submitResolvedPanel(normalized: RunpanePanelSubmitRequest, panel: ToolPanel, onlyAsKey = false): Promise<RunpanePanelSubmitResult> {
    if (panel.type === 'chat') {
      if (normalized.source === 'user') getMobilePushSender(configManager).arm(panel.id);
      const pointer = normalized.asFilePointer ? await writeAgentPromptFile(panel.sessionId, normalized.input, {
        worktreePath: localWorktreePath(services, panel.sessionId, sessionWslContext(services, panel.sessionId)), attachments: normalized.attachments,
      }) : undefined;
      const expected = shouldExpectReport(normalized, true) ? services.expectedReportTracker?.arm(panel.id, new Date().toISOString(), true) : undefined;
      try {
        const text = pointer ? pointerLine(pointer, sessionWslContext(services, panel.sessionId)) : normalized.input;
        const result = await submitChatTab(getChatTabManager(), panel, text, { interrupt: normalized.interrupt ?? false, operationId: normalized.operationId });
        if (expected) { services.expectedReportTracker?.delivered(panel.id); result.expectedReport = { since: expected.since }; }
        return { ...result, ...pointerResultFields(pointer) };
      } catch (error) { if (expected) services.expectedReportTracker?.cancelPending(panel.id, expected); throw error; }
    }
    // A tab its Session's move stopped says so, rather than that it isn't running.
    const moving = pausedMarkOf(panel);
    if (moving?.by === 'move') throw moveHoldError(panel.id, moving);
    if (!terminalPanelManager.isTerminalInitialized(panel.id)) {
      throw new Error(`Terminal panel ${panel.id} is not initialized`);
    }
    if (normalized.source === 'user') getMobilePushSender(configManager).arm(panel.id);
    await releaseReportOfExitedAgent(services, panel);
    const since = new Date().toISOString();
    let expectedReport: TerminalExpectedReport | undefined;
    let reportDelivered = false;
    try {
      const result = await submitToPanel(normalized, panel, screen => {
        const toAgent = screen.state.agentType !== undefined || panelLaunchCommand(panel) !== undefined;
        if (shouldExpectReport(normalized, toAgent)) expectedReport = services.expectedReportTracker?.arm(panel.id, since, true);
      }, () => {
        if (expectedReport) {
          services.expectedReportTracker?.delivered(panel.id);
          reportDelivered = true;
        }
      }, onlyAsKey);
      if (!reportDelivered && expectedReport) services.expectedReportTracker?.cancelPending(panel.id, expectedReport);
      else if (expectedReport) result.expectedReport = { since: expectedReport.since };
      return result;
    } catch (error) {
      if (expectedReport) services.expectedReportTracker?.cancelPending(panel.id, expectedReport);
      throw error;
    }
  }

  async function submitToPanel(normalized: RunpanePanelSubmitRequest, panel: ToolPanel, reserve: (screen: RunpanePanelScreenResult) => void, deliver: () => void, onlyAsKey: boolean): Promise<RunpanePanelSubmitResult> {
    const moving = pausedMarkOf(panel);
    if (moving?.by === 'move') throw moveHoldError(panel.id, moving);
    // An owed answer goes only to an agent: re-read the foreground right before each write, since the
    // agent may have quit back to the shell since Notify checked (F-7).
    // A request marked agentOnly (`agents send --session`) gets the same check and comes back blocked (review F-1).
    const shellHasForeground = () => terminalPanelManager.getForegroundProcess(panel.id)?.isShell === true;
    const shellTookOver = () => agentOnlySubmits.has(panel.id) && shellHasForeground();
    // Only use the agent's input box when the terminal cannot name its foreground program.
    const agentUnconfirmed = () => {
      const foreground = terminalPanelManager.getForegroundProcess(panel.id);
      return foreground === undefined ? terminalPanelManager.readAgentInputBox(panel.id) !== 'ready' : foreground.isShell;
    };
    const notAgentMessage = () => terminalPanelManager.getForegroundProcess(panel.id)
      ? 'No agent is running in this tab: its shell has the foreground, so Pane typed nothing. The message was not delivered.'
      : 'Pane cannot tell which program is in the foreground of this tab (Windows, WSL and ptyHost terminals do not say), so it cannot confirm an agent will read the message, and typed nothing. The message was not delivered; send it to the tab with --panel to type it anyway.';
    /** False when an agentOnly request can't confirm an agent in the foreground: write nothing and return `notAgent()`. */
    const beforeDelivery = (): boolean => {
      if (shellTookOver()) throw new PaneError('ERR_NOTIFY_TAB_NOT_AGENT', 'The agent in this tab exited before Pane typed the answer, so Pane typed nothing.', 'Pane keeps the answer owed and tries again when an agent is at its prompt.');
      if ((normalized.agentOnly && agentUnconfirmed()) || (isWrappedLaunch(panel) && shellHasForeground())) return false;
      deliver();
      return true;
    };
    const blocked = (message: string): RunpanePanelSubmitResult => ({
      ok: false, panelId: panel.id, paneId: panel.sessionId, inputBytes: 0,
      enter: 'cr', sequenceName: 'enter-cr', verifiedSubmitted: false,
      sentAt: new Date().toISOString(),
      blocked: { kind: 'agent-prompt', message, suggestedCommand: panelScreenCommand(panel.id) },
      nextCommand: panelScreenCommand(panel.id),
    });
    const notAgent = () => blocked(notAgentMessage());
    if (normalized.agentOnly) {
      const foreground = terminalPanelManager.getForegroundProcess(panel.id);
      if (foreground ? foreground.isShell : !await terminalPanelManager.seemsAtAgentPrompt(panel.id)) return notAgent();
    }
    if (normalized.interrupt && !normalized.input.trim()) return blocked('An interrupt submission needs replacement text; no input was sent.');

    let beforeScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
    if (isWrappedLaunch(panel) && (!beforeScreen.state.running || shellHasForeground())) return notAgent();
    if (terminalPanelManager.showsPermission(panel.id, { screenText: beforeScreen.text, agentType: screenAgentType(beforeScreen) })) {
      return blocked('This permission prompt requires human approval, so Pane typed nothing. Ask the person to answer in Approvals or directly in the tab.');
    }
    // In a question or menu, typed words press its shortcut keys and Enter picks an option. One key is an answer to it,
    // but not when it answers something else: an approval card's answer (fromPane) or a message only an agent may get.
    const answersQuestion = isOneKey(normalized) && !agentOnlySubmits.has(panel.id);
    // Codex's security banner takes words as a message, and a digit before them as a choice.
    const startsWithDigit = !normalized.asFilePointer && /^\d/u.test(normalized.input.trim());
    const typesOverQuestion = (screen: RunpanePanelScreenResult) => !answersQuestion && !normalized.interrupt
      && (showsAgentQuestion(panel.id, screen.text, screenAgentType(screen)) || (startsWithDigit && showsCodexSecurityBanner(screen.text, screenAgentType(screen))));
    const overQuestion = () => blocked(
      `${agentLabel(screenAgentType(beforeScreen) ?? '')} is asking a question or showing a menu, where typed words could pick an answer, so Pane typed nothing. Answer it first, then send this again.`,
    );
    // Pane answers Claude's folder trust for a Session's own folder itself; the wait below is for the input box after it.
    const personMustAnswer = (screen: RunpanePanelScreenResult) => typesOverQuestion(screen) && !terminalPanelManager.answersTrustPrompt(panel.id, screen.text);
    if (personMustAnswer(beforeScreen)) return overQuestion();
    const key = normalized.input.trim();
    const answersNow = answersQuestion && key.length > 0 && showsAgentQuestion(panel.id, beforeScreen.text, screenAgentType(beforeScreen));
    if (onlyAsKey && !answersNow) {
      return blocked(`The agent's question closed before Pane pressed ${key}, so Pane typed nothing. Check the screen. Sent again now, it goes as a message.`);
    }
    reserve(beforeScreen);
    if (answersNow) {
      if (!beforeDelivery()) return notAgent();
      return answerWithKey(panel, key, beforeScreen);
    }
    const wslContext = sessionWslContext(services, panel.sessionId);
    const pointer = normalized.asFilePointer
      ? await writeAgentPromptFile(panel.sessionId, stripTrailingNewlines(normalizePromptNewlines(normalized.input)), {
        worktreePath: localWorktreePath(services, panel.sessionId, wslContext),
        attachments: normalized.attachments,
      })
      : undefined;
    // A question can open while the files are written.
    if (pointer) {
      beforeScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
      if (personMustAnswer(beforeScreen)) return overQuestion();
    }
    const promptFields = pointerResultFields(pointer);
    const submittedText = pointer
      ? pointerLine(pointer, wslContext)
      : normalized.input;
    // A CR inside the text would be Enter to an agent composer.
    const stagedInput = stripTrailingNewlines(normalizePromptNewlines(submittedText));
    let agentType = screenAgentType(beforeScreen);
    if (normalized.interrupt) {
      if (wrapperMissingComposer(panel, beforeScreen)) return blocked('Pane could not confirm the agent input box, so it sent no interrupt.');
      const ready = (screen: RunpanePanelScreenResult): boolean =>
        screenAgentType(screen) === agentType && screen.state.activityStatus === 'idle' &&
        (agentType === 'cursor'
          ? detectAgentState(CURSOR_MANIFEST, { screen: screen.text, oscTitle: '', oscProgress: '' }).visibleIdle === true &&
            /^\s*→\s+(?:Add a follow-up|Plan, search, build anything)\s*$/imu.test(screen.text)
          : screen.composer.isPresent && !screen.composer.hasUndeliveredText);
      if (agentType !== 'codex' && agentType !== 'claude' && agentType !== 'cursor') {
        return blocked('Pane cannot safely interrupt this agent: composer readiness is not supported. No input was sent.');
      }
      if (beforeScreen.composer.hasUndeliveredText) {
        return blocked('The composer already contains text. Resolve it before using --interrupt; no input was sent.');
      }
      if (beforeScreen.state.activityStatus === 'active') {
        if (normalized.agentOnly && agentUnconfirmed()) return notAgent();
        terminalPanelManager.writeProgrammaticInput(panel.id, agentType === 'cursor' ? '\x03' : '\x1b');
        // Activity stays working for 10 seconds after the final interrupt redraw.
        beforeScreen = await waitForPanelScreen(panel, ready, DEFAULT_PANEL_WAIT_TIMEOUT_MS);
      }
      if (!ready(beforeScreen)) {
        return blocked('The agent did not reach an empty idle composer. The replacement text was not sent; inspect the screen before retrying.');
      }
      if (agentType === 'cursor') {
        const generation = terminalPanelManager.getOutputGeneration(panel.id);
        const input = ensureSubmitEnter(stagedInput);
        if (!beforeDelivery()) return notAgent();
        terminalPanelManager.writeProgrammaticInput(panel.id, input);
        const screen = await waitForPanelScreen(panel, current =>
          panelHasFreshOutputSince(panel.id, generation) &&
          detectAgentState(CURSOR_MANIFEST, { screen: current.text, oscTitle: '', oscProgress: '' }).visibleWorking === true,
        );
        const taken = panelHasFreshOutputSince(panel.id, generation) &&
          detectAgentState(CURSOR_MANIFEST, { screen: screen.text, oscTitle: '', oscProgress: '' }).visibleWorking === true;
        return {
          ...blocked('Pane sent the replacement, but could not verify that Cursor started it. Inspect the screen before retrying.'),
          ok: taken, verifiedSubmitted: taken, inputBytes: Buffer.byteLength(input, 'utf8'),
          delivery: { state: taken ? 'taken' : 'unknown', evidence: 'screen' },
          blocked: taken ? undefined : { kind: 'submission_unverified', message: 'Pane sent the replacement but could not verify that Cursor started it. Inspect the screen before retrying.' },
          ...promptFields,
        };
      }
    }
    // Claude reads text and Enter arriving in one read as a paste and keeps
    // the Enter as a newline. Terminal readiness can precede Claude drawing
    // its UI or reading input, so wait while it is still drawing for its
    // composer, then for the staged text to show, before sending Enter alone.
    // Claude draws its UI on the alternate screen, so a quiet alternate
    // screen without a composer is a menu or picker and gets the plain
    // write. Startup can pause for seconds before the first frame.
    if (stagedInput.length > 0 && agentType === 'claude' && !beforeScreen.composer.isPresent) {
      beforeScreen = await waitForPanelScreen(
        panel,
        screen => screen.composer.isPresent ||
          (screen.state.isAlternateScreen === true && !panelHasOutputWithin(panel.id, CLAUDE_UI_QUIET_MS)),
      );
      if (typesOverQuestion(beforeScreen)) return overQuestion();
      agentType = screenAgentType(beforeScreen);
    }
    const warnings = agentType === 'claude' ? claudePromptWarnings(stagedInput) : undefined;
    const stagesComposer = beforeScreen.composer.isPresent && (agentType === 'claude' ||
      agentType === 'codex');
    if (stagedInput.length > 0 && stagesComposer && (agentType === 'claude' || agentType === 'codex')) {
      // Claude takes a separately written Enter while it works (it queues
      // the message), so staging never waits for it to be idle.
      if (shellTookOver()) return blocked('The agent in this tab exited before Pane typed the answer; no input was sent.');
      if (normalized.agentOnly && agentUnconfirmed()) return notAgent();
      const wanted = agentOnlySubmits.get(panel.id);
      let mayPressEnter: (() => boolean) | undefined;
      let questionOpened = false;
      let staged: Pick<StagedComposerText, 'inputBytes'> = { inputBytes: 0 };
      if (wanted) {
        const shows = composerFor(panel.id, stagedInput);
        if (shows === 'other' || !wanted()) return blocked('The composer is not empty, or this message is no longer wanted; no input was sent.');
        // Text an earlier try left there is sent, never typed twice.
        if (shows === 'empty') staged = await stageComposerText(panel, agentType, stagedInput);
        const ready = () => composerFor(panel.id, stagedInput, shows === 'empty') === 'holds' && wanted();
        for (let waited = 0; !ready() && waited < CODEX_PASTE_ECHO_TIMEOUT_MS; waited += DEFAULT_COMPOSER_VERIFY_INTERVAL_MS) await sleep(DEFAULT_COMPOSER_VERIFY_INTERVAL_MS);
        mayPressEnter = ready;
      } else {
        staged = await stageComposerText(panel, agentType, stagedInput);
        // A question that opened meanwhile must not take the Enter as its answer.
        mayPressEnter = () => {
          const now = terminalPanelManager.getTerminalSnapshot(panel.id);
          questionOpened = showsAgentQuestion(panel.id, now?.screenText ?? '', now?.agentType ?? agentType, stagedInput);
          return !questionOpened;
        };
      }
      const submission = await submitComposerForPanel(panel, normalized.interrupt ? 'enter' : 'auto', {
        cwd: sessionManager.getSession(panel.sessionId)?.worktreePath,
        text: stagedInput,
        agentType,
      }, beforeDelivery, () => (!normalized.agentOnly || !agentUnconfirmed()) && mayPressEnter());
      return {
        ok: normalized.interrupt ? submission.delivery?.state === 'taken' : submission.ok,
        panelId: panel.id,
        paneId: panel.sessionId,
        inputBytes: staged.inputBytes + submission.inputBytes,
        enter: submission.strategy === 'tab' ? 'tab' : 'cr',
        sequenceName: submission.sequenceName,
        verifiedSubmitted: submission.verifiedSubmitted,
        verification: submission.verification,
        delivery: submission.delivery,
        sentAt: submission.sentAt,
        blocked: questionOpened && submission.blocked && submission.inputBytes === 0
          ? questionOpenedState(panel.id, agentType, false)
          : submission.blocked,
        ...promptFields,
        warnings,
        nextCommand: submission.nextCommand,
      };
    }

    // A bare Enter to a typed-message agent is held to the same rule: in a dialog it picks an option.
    if (wrapperMissingComposer(panel, beforeScreen)
      || ((stagedInput.length > 0 || typesStartingMessage(agentType)) && isComposerUnknown(panel, beforeScreen, agentType))) {
      const suggestedCommand = panelScreenCommand(panel.id);
      return {
        ok: false,
        panelId: panel.id,
        paneId: panel.sessionId,
        inputBytes: 0,
        enter: 'cr',
        sequenceName: 'enter-cr',
        verifiedSubmitted: false,
        sentAt: new Date().toISOString(),
        blocked: {
          kind: 'composer-unknown',
          message: `Pane could not find the ${agentLabel(agentType ?? '')} composer in this panel, so it sent nothing. The agent may still be starting, or showing a prompt, selector or other view in place of its input box. Check the screen, then submit again or use \`panels input\`.`,
          suggestedCommand,
        },
        ...promptFields,
        warnings,
        nextCommand: suggestedCommand,
      };
    }

    if (stagedInput.length > 0 && typesStartingMessage(agentType) && isLongPrompt(stagedInput)
      && terminalPanelManager.isBracketedPasteEnabled(panel.id)) {
      if (shellTookOver()) return blocked('The agent in this tab exited before Pane typed the answer; no input was sent.');
      if (normalized.agentOnly && agentUnconfirmed()) return notAgent();
      const pastePayload = bracketedPaste(stagedInput);
      const pasteBytes = Buffer.byteLength(pastePayload, 'utf8');
      terminalPanelManager.writeProgrammaticInput(panel.id, pastePayload);
      await sleep(300);
      await waitForPanelOutputQuiet(panel.id);
      if (shellTookOver()) beforeDelivery();
      const afterStageScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
      if (wrapperMissingComposer(panel, afterStageScreen, agentType) || isComposerUnknown(panel, afterStageScreen, agentType)) {
        const suggestedCommand = panelScreenCommand(panel.id);
        return {
          ok: false,
          panelId: panel.id,
          paneId: panel.sessionId,
          inputBytes: pasteBytes,
          enter: 'cr',
          sequenceName: 'enter-cr',
          verifiedSubmitted: false,
          sentAt: new Date().toISOString(),
          blocked: {
            kind: 'composer-unknown',
            message: `Pane pasted the text, then could not find the ${agentLabel(agentType ?? '')} composer in this panel, so it did not press Enter. A prompt, selector or dialog may have opened, where Enter would pick an option. Check the screen, then use \`panels submit-composer\` or \`panels input\`.`,
            suggestedCommand,
          },
          ...promptFields,
          warnings,
          nextCommand: suggestedCommand,
        };
      }
      if (!beforeDelivery()) {
        return { ...blocked('Pane pasted the text, then could no longer confirm an agent in the foreground of this tab, so it did not press Enter. Check the screen before retrying.'), inputBytes: pasteBytes };
      }
      terminalPanelManager.writeProgrammaticInput(panel.id, '\r');
      return {
        ok: true,
        panelId: panel.id,
        paneId: panel.sessionId,
        inputBytes: pasteBytes + 1,
        enter: 'cr',
        sequenceName: 'enter-cr',
        verifiedSubmitted: false,
        sentAt: new Date().toISOString(),
        ...promptFields,
        warnings,
        nextCommand: panelWaitCommand(panel.id),
      };
    }

    // An agent's CRs inside the text would each be an Enter; a shell keeps its bytes.
    const input = ensureSubmitEnter(agentType ? stagedInput : submittedText);
    // A busy Codex takes text and Enter in one write and holds the message
    // for its next turn; its transcript or queue hint says where it went.
    const probeBase = agentType === 'codex' && beforeScreen.composer.isPresent && stagedInput.length > 0
      ? composerDeliveryProbe(panel, sessionManager.getSession(panel.sessionId)?.worktreePath, agentType, stagedInput)
      : undefined;
    const probe = probeBase ? { ...probeBase, sentAtMs: Date.now() } : undefined;
    const outputGenerationBeforeWrite = terminalPanelManager.getOutputGeneration(panel.id);
    if (!beforeDelivery()) return notAgent();
    terminalPanelManager.writeProgrammaticInput(panel.id, input);
    const verification = probe
      ? await verifyComposerSubmitted(panel, beforeScreen, outputGenerationBeforeWrite, probe)
      : undefined;

    return {
      ok: true,
      panelId: panel.id,
      paneId: panel.sessionId,
      inputBytes: Buffer.byteLength(input, 'utf8'),
      enter: 'cr',
      sequenceName: 'enter-cr',
      verifiedSubmitted: verification?.verifiedSubmitted ?? false,
      delivery: verification?.delivery,
      sentAt: new Date().toISOString(),
      ...promptFields,
      warnings,
      nextCommand: panelWaitCommand(panel.id),
    };
  }

  commandRegistry.register('runpane:panels:submit-composer', async (request: PaneCommandValue): Promise<RunpanePanelSubmitComposerResult> => {
    return withRunpaneAction(services, 'panels:submit-composer', {}, async () => {
      const normalized = parsePanelSubmitComposerRequest(request);
      const target = resolveAgentPanel(normalized.panelId);
      if (target.type === 'chat') throw chatTabNoTerminal(target, 'submit-composer');
      const panel = resolveTerminalPanel(normalized.panelId);
      if (!terminalPanelManager.isTerminalInitialized(panel.id)) {
        throw new Error(`Terminal panel ${panel.id} is not initialized`);
      }

      const result = await submitComposerForPanel(panel, normalized.strategy, {
        cwd: sessionManager.getSession(panel.sessionId)?.worktreePath,
      }, undefined, () => askingAgent(panel.id) === undefined);
      if (result.blocked && result.inputBytes === 0 && terminalPanelManager.showsPermission(panel.id, terminalPanelManager.getTerminalSnapshot(panel.id) ?? undefined)) return { ...result, blocked: {
        ...result.blocked, kind: 'agent-prompt', message: 'This permission prompt requires human approval, so Pane pressed nothing. Ask the person to answer in Approvals or directly in the tab.',
      } };
      const asking = result.blocked && result.inputBytes === 0 ? askingAgent(panel.id) : undefined;
      if (!asking || !result.blocked) return result;
      return { ...result, blocked: {
        ...result.blocked, kind: 'agent-prompt',
        message: `${agentLabel(asking)} is asking a question or showing a menu, where Enter would pick the marked option, so Pane pressed nothing. Have it answered with \`panels input --keys\`, then run this again.`,
      } };
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      ok: result.ok,
      inputBytes: result.inputBytes,
    }));
  });

  commandRegistry.register('runpane:panels:wait', async (request: PaneCommandValue): Promise<RunpanePanelWaitResult> => {
    return withRunpaneAction(services, 'panels:wait', {}, async () => {
      const normalized = parsePanelWaitRequest(request);
      const target = resolveAgentPanel(normalized.panelId);
      if (target.type === 'chat') return waitForChatTab(getChatTabManager(), target, normalized);
      const panel = resolveTerminalPanel(normalized.panelId);
      return waitForPanel(panel, normalized);
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      ok: result.ok,
      resultCount: result.matched ? 1 : 0,
      condition: result.condition,
      timedOut: result.timedOut,
    }));
  });

  commandRegistry.register('runpane:panels:last-message', async (request: PaneCommandValue): Promise<RunpanePanelLastMessageResult> => {
    return withRunpaneAction(services, 'panels:last-message', {}, async () => {
      const normalized = parsePanelLastMessageRequest(request);
      const target = resolveAgentPanel(normalized.panelId);
      if (target.type === 'chat') return chatTabLastMessage(getChatTabManager(), target, normalized.limit ?? DEFAULT_LAST_MESSAGE_LIMIT);
      const panel = resolveTerminalPanel(normalized.panelId);
      const cwd = sessionManager.getSession(panel.sessionId)?.worktreePath;
      return readPanelLastMessage(panel, cwd, normalized.limit ?? DEFAULT_LAST_MESSAGE_LIMIT);
    }, result => ({
      paneId: result.paneId,
      panelId: result.panelId,
      resultCount: result.ok ? 1 : 0,
    }));
  });

  commandRegistry.register('runpane:report', async (request: PaneCommandValue): Promise<RunpaneReportResult> => {
    return withRunpaneAction(services, 'report', {}, async () => {
      const parsed = parseReportRequest(request);
      // To-dos is removed: a --todo is dropped here, so the report lands and is stored without it.
      const todoService = activeTodoService(services);
      const panel = resolveAgentPanel(parsed.panelId);
      const normalized = withPicturePaths(todoService ? parsed : { ...parsed, todo: undefined }, services.sessionManager.getSession(panel.sessionId)?.worktreePath);
      if (normalized.paneId && normalized.paneId !== panel.sessionId) {
        throw new Error(`Panel ${panel.id} belongs to Pane ${panel.sessionId}, not ${normalized.paneId}.`);
      }
      if (normalized.state === 'working') {
        const progress = normalized.summary?.trim();
        if (!progress || /[\r\n]/u.test(progress) || progress.length > 2_000) {
          throw new PaneError('ERR_PROGRESS_LINE', 'Working needs one line of up to 2,000 characters.', 'Pass --summary "Testing 9 of 21".');
        }
        if (normalized.question || normalized.choices || normalized.questions || normalized.compact || normalized.actIn || normalized.keep) {
          throw new PaneError('ERR_PROGRESS_OPTIONS', 'A progress update cannot ask a question or leave processes running.', 'Use --state blocked for a question or --state done for --keep.');
        }
        const exited = panel.type === 'terminal' && await terminalPanelManager.hasLaunchCommandExited(panel.id);
        const { agentType, running } = panelToSummary(panel, undefined, exited);
        if (!running) {
          panelManager.setProgress(panel.id);
          throw new PaneError('ERR_PROGRESS_STOPPED', 'This tab has stopped.', 'Start the worker before sending progress.');
        }
        const { liveWatchers, entry } = workspaceJournal.deliverPaneEntry(panel.sessionId, {
          kind: 'agent.progress', panelId: panel.id, panelTitle: panel.title, agentType, source: 'agent', progress,
        });
        panelManager.setProgress(panel.id, progress);
        return {
          ok: true as const, paneId: panel.sessionId, panelId: panel.id, sessionIds: [], liveWatchers,
          report: { state: 'working' as const, summary: progress, reportedAt: entry.at },
        };
      }
      // To-dos (D-408): a --todo that names no open to-do is refused before anything is recorded, when this
      // machine can tell the to-do is its own. T-51 (D-4): a Pane in no Session here may be a member of a
      // Session on another machine, which reads the number as its own to-do; this machine then records nothing.
      // The check writes nothing: progress is recorded once the report is stored (review F-2).
      const todoCheck = normalized.todo && todoService
        ? todoService.checkReportTodo(panel.id, normalized.todo, services.orchestrationSessionManager?.approvalSession(panel.sessionId, panel.id) !== undefined)
        : undefined;
      // Its buttons take notify's own checks (count, distinct labels, choices or questions).
      checkNotifyOptions(normalized.choices, normalized.questions);
      // The state check comes first: --act-in on a report that isn't blocked is refused for that, not for its tab.
      if (normalized.state !== 'blocked' && normalized.actIn !== undefined) throw new Error(ACT_IN_NOT_BLOCKED);
      const report = normalizeAgentReport({ ...normalized, state: normalized.state, actIn: reportActIn(normalized.actIn, panel.sessionId) }, new Date().toISOString());
      // T-51: which machine sent the number, for the Session's machine.
      const installId = report.todo ? services.configManager.getConfig().machineId : undefined;
      if (installId) report.installId = installId;
      // A blocked report becomes an approval card: it takes the card check before it's recorded (P3).
      const card = report.state === 'blocked' && report.question ? workerCard(report.summary, report.question, { summaryPath: report.summaryPath, readStatusFile: report.summaryTruncated, choices: report.choices, questions: report.questions, compact: report.compact, actIn: report.actIn ? { pane: panel.sessionId, ...report.actIn } : undefined }) : undefined;
      const warnings = card ? [...card.warnings] : [];
      const { summaryPage } = card ? summaryFiles(report.summaryPath, card.summaryPage) : {};
      if (card && (summaryPage || card.links?.some(link => 'path' in link && /\.html?$/iu.test(link.path)))) {
        // C (T-181): the card's .html links and Explainer page, checked for references that won't show on
        // another machine. Advice only: a check that fails never refuses the report.
        try {
          // The approval this report becomes: the worker's Pane, and the Session it is recorded on.
          const sessionId = services.orchestrationSessionManager?.approvalSession(panel.sessionId, panel.id)?.id;
          const scopes = approvalScopes(workerReportItem(panel.sessionId, sessionId), {
            paneWorktree: (paneId) => services.sessionManager.getSession(paneId)?.worktreePath,
          });
          warnings.push(...await cardPageWarnings({ links: card.links }, { summaryPage, scopes }));
        } catch {
          // Nothing to add.
        }
      }
      if (report.state === 'done' && report.keep === undefined && normalized.callerPid !== undefined) await refuseLeftovers(panel, normalized.callerPid);
      if (todoCheck?.warning) warnings.push(todoCheck.warning);
      if (panel.type === 'chat') getChatTabManager().setReport(panel.id, report);
      else await storePanelAgentReport(panel, report);
      // T-51 review F-2: progress only once the report passed every check and is stored.
      if (todoCheck) todoService?.recordReportTodo(todoCheck);
      const panelSummary = panelToSummary(panelManager.getPanel(panel.id) ?? panel);
      const { liveWatchers } = workspaceJournal.deliverPaneEntry(panel.sessionId, {
        kind: 'agent.report',
        panelId: panel.id,
        panelTitle: panel.title,
        agentType: panelSummary.agentType,
        source: 'agent',
        report: journalAgentReport(report),
      });
      const sessionIds = await services.orchestrationSessionManager?.recordAgentReport(panel.id, report) ?? [];
      const result: RunpaneReportResult = { ok: true, paneId: panel.sessionId, panelId: panel.id, report, sessionIds, liveWatchers };
      if (warnings.length) result.warnings = warnings;
      return result;
    }, result => ({ paneId: result.paneId, panelId: result.panelId, ok: result.ok }));
  });

  /**
   * A Claude SessionStart hook says which conversation its tab is on (D-269). Recorded on a running
   * terminal tab; a chat tab keeps the conversation it opened, so its report changes nothing. No watch event.
   */
  commandRegistry.register('runpane:panels:conversation', async (request: PaneCommandValue): Promise<RunpaneConversationReportResult> => {
    return withRunpaneAction(services, 'panels:conversation', {}, async () => {
      const input = decodeBoundary(request, conversationReportSchema);
      if (!CONVERSATION_ID.test(input.conversationId) || (input.source !== undefined && !CONVERSATION_SOURCE.test(input.source))) {
        throw new PaneError('ERR_CONVERSATION_ID', 'That is not a conversation ID or hook source Pane accepts. Nothing was recorded.', 'Pass the session_id and source from Claude Code\'s SessionStart hook.');
      }
      const panel = resolveAgentPanel(input.panelId);
      if (input.paneId && input.paneId !== panel.sessionId) {
        throw new PaneError('ERR_CONVERSATION_PANEL', `Panel ${panel.id} belongs to Pane ${panel.sessionId}, not ${input.paneId}. Nothing was recorded.`, 'Pass the panel\'s own Pane, or leave out --pane.');
      }
      const recorded = panel.type === 'terminal' && await terminalPanelManager.recordConversationReport(panel.id, input.conversationId, input.source);
      const base = { ok: true as const, paneId: panel.sessionId, panelId: panel.id, conversationId: input.conversationId };
      // Key order matches the CLIs' printed --json: source before sure.
      return input.source ? { ...base, source: input.source, sure: recorded } : { ...base, sure: recorded };
    }, result => ({ paneId: result.paneId, panelId: result.panelId, ok: result.ok }));
  });

  for (const action of ['watch', 'unwatch', 'list'] as const) {
    commandRegistry.register(`runpane:pr:${action}`, async (request: PaneCommandValue = {}) => {
      const input = decodeBoundary(request, boundary.object({
        paneId: boundary.optional(boundary.string), url: boundary.optional(boundary.string), head: boundary.optional(boundary.string),
      }));
      const monitor = services.sessionPrMonitor;
      if (!monitor) throw new PaneError('ERR_PR_WATCH_UNAVAILABLE', 'PR watching is unavailable in this daemon. Nothing was changed.', 'Update Pane and retry.');
      if (action === 'list') return { ok: true, watches: monitor.list(input.paneId) };
      if (!input.paneId || !input.url) throw new PaneError('ERR_PR_WATCH_ARGUMENT', 'PR watch needs a Pane and PR URL. Nothing was changed.', 'Pass --pane <id> --url https://github.com/owner/repo/pull/123.');
      if (action === 'unwatch') return { ok: true, removed: monitor.unwatch(input.paneId, input.url) };
      return { ok: true, ...monitor.watch(input.paneId, input.url, input.head) };
    });
  }

  commandRegistry.register('runpane:inbox:list', async (request: PaneCommandValue): Promise<RunpaneInboxListResult> => {
    return withRunpaneAction(services, 'inbox:list', {}, async () => {
      const { session } = decodeBoundary(request, inboxListRequestSchema);
      const record = await requireOrchestrationSessionManager(services).get({ sessionId: session });
      return {
        ok: true,
        session: { id: record.id, name: record.name },
        items: sessionInbox.list(record.id),
        // The answers workers got, for 7 days: an orchestrator that starts records the D-n of any with no decision yet (J9).
        answers: (services.approvalStore?.answeredRecord(record.id) ?? []).filter(item => !keptUnread(item)).map(inboxAnswer),
      };
    }, result => ({ resultCount: result.items.length }));
  });

  commandRegistry.register('runpane:inbox:ack', async (request: PaneCommandValue): Promise<RunpaneInboxAckResult> => {
    return withRunpaneAction(services, 'inbox:ack', {}, async () => {
      const normalized = decodeBoundary(request, inboxAckRequestSchema);
      const sessionId = normalized.session
        ? (await requireOrchestrationSessionManager(services).get({ sessionId: normalized.session })).id
        : undefined;
      let outcome;
      if (normalized.all) {
        if (!sessionId) throw new Error('Clearing every inbox item needs a Session: pass session with all.');
        outcome = { acknowledged: sessionInbox.ackAll(sessionId), unknown: [] };
      } else {
        const ids = normalized.ids?.map(id => id.trim()).filter(Boolean) ?? [];
        if (ids.length === 0) throw new Error('Name the inbox items to clear (ids), or pass all with a session.');
        outcome = sessionInbox.ack(ids, sessionId, normalized.decision);
      }
      // #1976: an answer Pane gave up typing into its worker's tab is named here, so the orchestrator
      // passes it on. One still queued is not: Pane types it at the tab's next prompt, and a second
      // copy from the orchestrator would reach the worker twice.
      const unreached = outcome.acknowledged.flatMap((id) => {
        const item = services.approvalStore?.readItem(id);
        return item?.state === 'answered' && item.source.panelId && !item.delivered && item.undelivered && !keptUnread(item)
          ? [{ ...inboxAnswer(item), undelivered: item.undelivered.reason }]
          : [];
      });
      return unreached.length ? { ok: true, ...outcome, undelivered: unreached } : { ok: true, ...outcome };
    }, result => ({ resultCount: result.acknowledged.length }));
  });

  commandRegistry.register('runpane:workspace:state', async (request: PaneCommandValue = {}): Promise<RunpaneWorkspaceStateResult> => {
    return withRunpaneAction(services, 'workspace:state', {}, () => {
      const normalized = parsePaneListRequest(request);
      const project = normalized.repo
        ? resolveRepoSelector(databaseService.getAllProjects(), normalized.repo)
        : undefined;
      const state = workspaceStateReader.read(project?.id);
      return { ...state, entries: state.entries.map(entry => presentStoppedPanel(entry, {})) };
    }, result => ({ resultCount: result.entries.length }));
  });

  const watchLeases = services.workspaceWatchLeases ?? new WorkspaceWatchLeases();
  services.workspaceWatchLeases = watchLeases;
  commandRegistry.register('runpane:workspace:wait', async (request: PaneCommandValue = {}): Promise<RunpaneWorkspaceWaitResult> => {
    return withRunpaneAction(services, 'workspace:wait', {}, async () => {
      const requested = parseWorkspaceWaitRequest(request);
      const project = requested.repo
        ? resolveRepoSelector(databaseService.getAllProjects(), requested.repo)
        : undefined;
      // Validate selectors before taking over a healthy cursor.
      const sessionRecord = requested.session
        ? await requireOrchestrationSessionManager(services).get({ sessionId: requested.session })
        : undefined;
      const session = sessionRecord ? { id: sessionRecord.id, name: sessionRecord.name } : undefined;
      const filter: WorkspaceJournalFilter = {
        kinds: requested.kinds,
        paneIds: requested.paneIds,
        sessionId: session?.id,
        excludePaneIds: requested.excludePaneIds,
        repoId: project?.id,
        nameContains: requested.nameContains,
        agentsOnly: requested.agentsOnly,
        includeHeldInput: requested.includeHeldInput,
        includeHeldInputPresence: requested.includeHeldInputPresence,
      };
      // Only a watch that hears everything Auto-continue reads may move its place; a narrower one under that name keeps its own.
      const placeOf = requested.as ? workspaceCursorStore.get(requested.as)?.session : undefined;
      const normalized = placeOf !== undefined && !readsWholePlace(filter, placeOf) ? { ...requested, as: `${requested.as}.part` } : requested;
      const orchestrator = normalized.as ? orchestratorWatch(services, filter) : undefined;
      const lease = watchLeases.acquire(normalized.as, paneCommandSignal(), normalized.owner, orchestrator);
      try {
        const timeoutMs = Math.min(normalized.timeoutMs ?? DEFAULT_WORKSPACE_WAIT_TIMEOUT_MS, MAX_WORKSPACE_WAIT_TIMEOUT_MS);
        const limit = normalized.limit ?? DEFAULT_WORKSPACE_WAIT_LIMIT;
        const idleSchedule: WorkspaceIdleSchedule = { idleAfterMs: normalized.idleAfterMs ?? 0, backoff: normalized.idleBackoff ?? false };
        const requestStartedAt = Date.now();
        // Take the consumer's in-memory record now; it is put back only on a non-reset exit.
        const runtime = normalized.as ? consumerRuntime.get(normalized.as) : undefined;
        if (normalized.as) consumerRuntime.delete(normalized.as);
        let idleWindowStart = normalized.idleWindowStartMs ?? (normalized.as
          ? runtime?.lastReadAt ?? 0
          : normalized.since !== undefined ? 0 : requestStartedAt);
        let cursor = normalized.since ?? workspaceJournal.generation;
        let reset: RunpaneWorkspaceWaitResult['reset'];
        const cadenceOptions = normalized.as ? workspaceCadenceOptions(normalized, filter, idleSchedule) : undefined;
        const readFilter = cadenceOptions ? WatchCadence.observeFilter(filter) : filter;
        const currentIdleEntries = (candidates: readonly WorkspaceIdleCandidate[]): RunpaneWorkspaceEntry[] => dueIdleEntries(
          candidates,
          idleSchedule,
          idleWindowStart,
          Date.now(),
          workspaceJournal.generation,
        )
          .filter(workspaceJournal.matcher(filter))
          .map(entry => projectWorkspaceEntry(entry, filter));
        // Baseline entries restate current state after a reset; replay marks them so a consumer never
        // reads a replayed agent.ready as a turn that just ended.
        const baselineEntries = (): RunpaneWorkspaceEntry[] => workspaceStateReader.read(project?.id).entries
          .map(entry => presentStoppedPanel(entry, filter))
          .filter(workspaceJournal.matcher(filter))
          .map(entry => ({ ...projectWorkspaceEntry(entry, filter), replay: true as const }));

        if (normalized.as) {
          const evicted = workspaceCursorStore.evictStale();
          for (const name of evicted) consumerRuntime.delete(name);
          const place = orchestrator && autoContinuePlace(workspaceCursorStore, orchestrator.sessionId, workspaceJournal.epoch);
          let named = workspaceCursorStore.get(normalized.as);
          if (!named) {
            cursor = normalized.from === 'earliest'
              ? Math.max(0, workspaceJournal.oldestGeneration - 1)
              : (place?.unread ? place.gen : undefined) ?? workspaceJournal.generation;
            workspaceCursorStore.create(normalized.as, cursor, workspaceJournal.epoch);
            reset = { reason: evicted.includes(normalized.as) ? 'unknown-consumer' : 'first-use' };
          } else if (named.epoch !== workspaceJournal.epoch) {
            cursor = workspaceJournal.generation;
            workspaceCursorStore.create(normalized.as, cursor, workspaceJournal.epoch);
            reset = { reason: 'epoch-changed' };
          } else {
            named = workspaceCursorStore.commitPending(normalized.as) ?? named;
            cursor = named.gen;
            // Pane told the orchestrator everything up to its place while this watch wasn't running. A narrower
            // watch may ask for what Pane never tells, so it reads on from its own place.
            if (orchestrator?.hearsAllWorkers && place && place.gen > cursor) {
              cursor = place.gen;
              workspaceCursorStore.advance(normalized.as, cursor, workspaceJournal.epoch);
            }
          }
        }

        if (normalized.epoch !== undefined && normalized.epoch !== workspaceJournal.epoch) {
          reset = { reason: 'epoch-changed' };
        }

        if (reset) {
          const silentBaseline = reset.reason === 'first-use' && normalized.from !== 'earliest';
          const baseline = silentBaseline ? [] : baselineEntries()
            .map(entry => reset?.reason === 'epoch-changed' ? { ...entry, changedWhileAway: true as const } : entry);
          const entries = [...baseline, ...currentIdleEntries(workspaceIdleCandidates(workspaceStateReader, workspaceJournal, project?.id))];
          if (normalized.as) consumerRuntime.set(normalized.as, { lastReadAt: Date.now() });
          return {
            ok: true,
            epoch: workspaceJournal.epoch,
            activityGeneration: workspaceJournal.activityGeneration(filter),
            generation: workspaceJournal.generation,
            entries,
            timedOut: false,
            reset,
            session,
            nextCommand: workspaceNextCommand(normalized, workspaceJournal.generation, workspaceJournal.epoch, session),
          };
        }

        let cadence: WatchCadence | undefined;
        if (cadenceOptions) {
          cadence = runtime?.cadence?.options.key === cadenceOptions.key ? runtime.cadence : new WatchCadence(cadenceOptions);
          cursor = Math.max(cadence.readCursor ?? 0, cursor);
        }

        const deadlineAt = requestStartedAt + timeoutMs;
        let readAny = false;
        let waited: Awaited<ReturnType<WorkspaceJournal['waitAfter']>>;
        let entries: RunpaneWorkspaceEntry[];
        for (;;) {
          const idleCandidates = workspaceIdleCandidates(workspaceStateReader, workspaceJournal, project?.id);
          const initial = workspaceJournal.readAfter(cursor, readFilter, limit);
          let idleEntries = currentIdleEntries(idleCandidates);
          if (initial.entries.length > 0 || initial.dropped !== undefined || idleEntries.length > 0) {
            waited = { ...initial, timedOut: initial.entries.length === 0 };
          } else {
            const now = Date.now();
            const parkUntil = Math.min(
              deadlineAt,
              nextIdleDeadline(idleCandidates, idleSchedule, now) ?? Number.POSITIVE_INFINITY,
              cadence?.nextDeadline(now) ?? Number.POSITIVE_INFINITY,
            );
            const parkCursor = cursor;
            waited = await parkUnderLease(
              lease,
              deadlineAt,
              signal => workspaceJournal.waitAfter(
                parkCursor,
                readFilter,
                Math.max(0, parkUntil - now),
                limit,
                normalized.as ?? 'anonymous',
                signal,
              ),
              () => ({ ...workspaceJournal.readAfter(parkCursor, readFilter, limit), timedOut: true }),
            );
            idleEntries = currentIdleEntries(workspaceIdleCandidates(workspaceStateReader, workspaceJournal, project?.id));
          }
          if (waited.dropped) {
            reset = { reason: 'cursor-truncated' };
          }
          entries = [...reset ? baselineEntries() : waited.entries, ...idleEntries];

          if (!cadence || reset) {
            if (normalized.as && (!waited.timedOut || waited.dropped !== undefined)) {
              workspaceCursorStore.advance(
                normalized.as,
                waited.generation,
                workspaceJournal.epoch,
                !normalized.ackNow,
              );
            }
            break;
          }

          // Drain the rest of the backlog before flushing so a BUSY on a later page
          // can still cancel a READY on an earlier one.
          const now = Date.now();
          if (waited.entries.length > 0) readAny = true;
          cadence.ingest(entries, now);
          idleWindowStart = now;
          cursor = Math.max(cursor, waited.generation);
          if (waited.entries.length > 0 && cursor < workspaceJournal.generation) {
            const rest = workspaceJournal.readAfter(cursor, readFilter, Number.MAX_SAFE_INTEGER);
            cadence.ingest(rest.entries, now);
            cursor = Math.max(cursor, rest.generation);
          }
          cadence.readCursor = cursor;
          entries = cadence.flush(now);
          // Held lines are delivered under the Session's membership at flush time: a Pane detached
          // while its READY settled drops out.
          if (filter.sessionId !== undefined) entries = entries.filter(workspaceJournal.matcher(filter));
          if (entries.length > 0 || now >= deadlineAt) break;
        }
        if (cadence && !reset && readAny) {
          // The durable cursor never passes an entry still pending or held in memory. The
          // instance resumes from its own read cursor, so nothing repeats while it lives. If
          // the instance is discarded (request shape change, eviction, reset, or a call without
          // cadence flags) the re-read from the durable cursor re-delivers the held entries under
          // the new filter, and later entries already delivered may repeat: that is the accepted
          // at-least-once contract.
          // A reused instance starts at its read cursor, which may already be past an entry it
          // still holds; the store never moves a cursor back, so the hold alone bounds the save.
          const lowestUnflushed = cadence.lowestUnflushedGen();
          const durableGen = Math.min(cursor, lowestUnflushed === undefined ? cursor : lowestUnflushed - 1);
          workspaceCursorStore.advance(normalized.as ?? '', durableGen, workspaceJournal.epoch, !normalized.ackNow);
        }
        // A reset drops the cadence; the idle window still moves forward.
        if (normalized.as) consumerRuntime.set(normalized.as, { lastReadAt: Date.now(), cadence: reset ? undefined : cadence });

        const generation = cadence && !reset ? cursor : waited.generation;
        return {
          ok: true,
          epoch: workspaceJournal.epoch,
          activityGeneration: workspaceJournal.activityGeneration(filter),
          generation,
          entries,
          timedOut: entries.length === 0 && (cadence !== undefined || waited.timedOut),
          dropped: waited.dropped,
          reset,
          session,
          nextCommand: workspaceNextCommand(normalized, generation, workspaceJournal.epoch, session),
        };
      } finally {
        lease.release();
      }
    }, result => ({ resultCount: result.entries.length, timedOut: result.timedOut }), result =>
      result.entries.length > 0 || result.reset !== undefined);
  });

  commandRegistry.register('runpane:agents:doctor', async (request: PaneCommandValue): Promise<RunpaneAgentDoctorResult> => {
    return withRunpaneAction(services, 'agents:doctor', {}, async () => {
      const normalized = parseAgentDoctorRequest(request);
      const repo = normalized.repo
        ? resolveRepoSelector(databaseService.getAllProjects(), normalized.repo)
        : resolveActiveProject(databaseService.getAllProjects());
      return runAgentDoctor(services, repo, normalized.agent);
    }, result => ({
      repoId: result.repo?.id,
      ok: result.ok,
      resultCount: result.checks.length,
      available: result.available,
      environment: result.environment,
    }));
  });

  // Loops became Session triggers: an older runpane still asking for loops is told where they went.
  for (const channel of LOOP_CHANNELS) {
    commandRegistry.register(channel, async (): Promise<never> => withRunpaneAction(services, channel.replace('runpane:', ''), {}, () => {
      throw new PaneError('ERR_LOOPS_REMOVED', 'Loops are now Session triggers; Pane moved each loop to a Session when it updated. Nothing was changed.',
        'Add a repeating trigger with `runpane sessions add-trigger --session <id|name> --name <name> --cron "<expr>" --message <text>`; `runpane sessions get --session <id|name>` shows a Session\'s triggers.');
    }));
  }
}

/** The caller's own Session, when it is that Session's orchestrator watching (Auto-continue leaves to it what it hears). */
function orchestratorWatch(services: AppServices, filter: WorkspaceJournalFilter): OrchestratorWatch | undefined {
  const caller = paneCommandCaller();
  const manager = services.orchestrationSessionManager;
  const sessionId = caller?.panelId ? filter.sessionId ?? manager?.todoSessionOfPanel(caller.panelId, caller.paneId)?.sessionId : undefined;
  if (!sessionId || manager?.todoSessionInfo(sessionId)?.orchestratorPanelId !== caller?.panelId) return undefined;
  return { sessionId, filter, hearsAllWorkers: filter.sessionId === sessionId && narrowsNothing(filter) && (!filter.kinds || filter.kinds.includes('agent.report')) };
}

function narrowsNothing(filter: WorkspaceJournalFilter): boolean {
  return !filter.paneIds?.length && !filter.excludePaneIds?.length && filter.repoId === undefined && !filter.nameContains;
}

/** Named kinds only: a watch without `--kinds` is never told about missing reports. With `agentsOnly` it misses the exit of a tab with no known agent. */
function readsWholePlace(filter: WorkspaceJournalFilter, sessionId: string): boolean {
  return filter.sessionId === sessionId && narrowsNothing(filter) && !filter.agentsOnly && WAKE_KINDS.every(kind => filter.kinds?.includes(kind));
}

/** Auto-continue's place for this Session, and whether what follows it still waits for the orchestrator. */
function autoContinuePlace(cursors: WorkspaceCursorStore, sessionId: string, epoch: string): { gen: number; unread: boolean } | undefined {
  const place = cursors.forSession(sessionId);
  return place?.epoch === epoch ? { gen: place.gen, unread: place.readBy === 'pane' || place.tell === 'watch' } : undefined;
}

function runpaneDaemonChannels(): readonly string[] {
  return RUNPANE_CHANNELS;
}

function projectToRepoSummary(project: Project, sessionCount: number): RunpaneRepoSummary {
  return {
    id: project.id,
    name: project.name,
    path: project.path,
    active: Boolean(project.active),
    environment: new PathResolver(project).environment,
    sessionCount,
  };
}

function sessionToPaneSummary(session: Session, project: Project): RunpanePaneSummary {
  const panels = panelManager.getPanelsForSession(session.id);
  const agentStatus = resolveAggregatedAgentStatus(panels);

  return {
    id: session.id,
    paneId: session.id,
    name: session.name,
    status: resolvePaneLiveStatus(session, panels),
    agentStatus,
    agentState: resolvePaneAgentState(panels),
    worktreePath: session.worktreePath,
    repoId: project.id,
    repoName: project.name,
    panelCount: panels.length,
    pinned: Boolean(session.isFavorite),
    createdAt: toIsoString(session.createdAt),
    lastActivity: toIsoString(session.lastActivity),
    inactiveSince: paneInactiveSince({ createdAt: session.createdAt, lastViewedAt: session.lastViewedAt, panels },
      panelId => terminalPanelManager.getLastActivity(panelId) ?? getChatTabManager().lastActivity(panelId)).toISOString(),
    paused: session.paused,
    archived: session.archived || undefined,
    ownership: session.worktreeOwnership ?? 'pane',
  };
}

function resolveAggregatedAgentStatus(panels: readonly ToolPanel[]): RunpanePanelActivityStatus {
  for (const panel of panels) {
    const state = terminalPanelManager.getAgentStatus(panel.id);
    if (state === 'working' || state === 'blocked') {
      return 'active';
    }
  }
  return 'idle';
}

/**
 * A Pane with a live tool or agent terminal is running, whatever lifecycle value was
 * stored when it was created or adopted. The dock shell is ambient and counts only while an agent runs in it.
 * Errors and startup keep their stored status.
 */
function resolvePaneLiveStatus(session: Session, panels: readonly ToolPanel[]): string {
  if (session.status === 'error' || session.status === 'initializing') return session.status;
  const dockPanelId = getDockTerminalPanel(panels)?.id;
  const hasLiveTerminal = panels.some(panel =>
    panel.type === 'terminal' && (panel.id !== dockPanelId || panelToSummary(panel).agentType !== undefined) && terminalPanelManager.isTerminalInitialized(panel.id));
  return hasLiveTerminal ? 'running' : session.status;
}

/** The most urgent state across a Pane's live agent panels: blocked, then working, then ready. */
function resolvePaneAgentState(panels: readonly ToolPanel[]): RunpanePaneAgentState {
  let agentState: RunpanePaneAgentState = 'none';
  for (const panel of panels) {
    if (panel.type !== 'terminal' || !terminalPanelManager.isTerminalInitialized(panel.id)) continue;
    if (!panelToSummary(panel).isCliPanel) continue;
    const state = terminalPanelManager.getAgentStatus(panel.id);
    if (state === 'blocked') return 'blocked';
    if (state === 'working') agentState = 'working';
    else if (state === 'idle' && agentState === 'none') agentState = 'ready';
  }
  return agentState;
}

function optionalAgentDetection(value: PaneCommandValue): RunpaneAgentDetection | undefined {
  try {
    return decodeBoundary(value, boundary.enumeration('declared', 'command', 'process', 'screen'));
  } catch {
    return undefined;
  }
}

function optionalCustomResume(value: PaneCommandValue): CustomCommandResume | undefined {
  try {
    return decodeBoundary(value, customCommandResumeSchema);
  } catch {
    return undefined;
  }
}

/** The panel's saved resume ID and which rule would resume it, so an orchestrator can reopen a stopped panel. */
function panelResumeSummary(
  customState: Record<string, PaneCommandValue>,
  initialCommand: string | undefined,
): Pick<RunpanePanelSummary, 'resumeId' | 'resumeSource'> {
  const resumeId = optionalString(customState.agentSessionId);
  if (!resumeId) return {};
  const source = effectiveCustomResume({ initialCommand, customResume: optionalCustomResume(customState.customResume) })?.source;
  const resumeSource: RunpanePanelResumeSource = source === 'agent-farm' ? 'agent-farm' : source === 'explicit' ? 'configured' : 'agent';
  return { resumeId, resumeSource };
}

/** A live terminal's current screen, or undefined for any other tab. */
async function livePanelScreen(panel: ToolPanel): Promise<RunpanePanelScreenResult | undefined> {
  if (panel.type !== 'terminal') return undefined;
  if (!terminalPanelManager.isTerminalInitialized(panel.id)) return undefined;
  const screen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
  return screen.state.running ? screen : undefined;
}

/** Input a person typed that closing or archiving this tab would lose: a composer draft or unsaved editor edits. */
function panelUnsentInput(panel: ToolPanel, screen: RunpanePanelScreenResult | undefined): RunpanePaneArchiveUnsentInput['kind'] | undefined {
  if (panel.type === 'editor' && isRecord(panel.state.customState) && panel.state.customState.isDirty === true) return 'editor';
  return screen?.composer.hasUndeliveredText ? 'composer' : undefined;
}

/**
 * Why `panels close` must keep this tab, or undefined when closing it loses nothing.
 * Only an agent's tab may close; the person's tabs (and every tab without a recorded
 * opener) stay. An agent mid-turn, text typed but not sent, and unsaved edits stay too.
 * `force` (D-209) closes it as the tab's close button does, for a stuck tab: only a
 * permanent tab, which the close button can't close either, still stays.
 */
async function panelCloseRefusal(panel: ToolPanel, force: boolean): Promise<RunpanePanelCloseRefusal | undefined> {
  const keep = `Leave panel ${panel.id} open; the person can close it in Pane.`;
  // Checked first: `--force` can't close a permanent tab, so no refusal may suggest it for one.
  if (panel.metadata.permanent) {
    return { code: 'permanent', message: `Panel ${panel.id} is a permanent tab and cannot be closed.`, next: keep };
  }
  if (!force && panel.metadata.openedBy?.source !== 'agent') {
    return {
      code: 'opened-by-user',
      message: `Panel ${panel.id} was not opened by an agent (the person opened it, or it predates Pane recording who opened tabs), so it was not closed.`,
      next: `${keep} Only tabs opened with \`--source agent\` can be closed by runpane, unless the person asked you to close it: then rerun with \`--force\`.`,
    };
  }
  if (force) return undefined;
  const chat = panel.type === 'chat' && getChatTabManager().isRunning(panel.id);
  // Text the person typed is the most specific reason to keep a tab, so it is reported first.
  const screen = await livePanelScreen(panel);
  const unsent = panelUnsentInput(panel, screen);
  if (unsent === 'editor') {
    return {
      code: 'unsent-input',
      message: `Panel ${panel.id} has unsaved edits, so it was not closed.`,
      next: `${keep} Close it again once its edits are saved or discarded.`,
    };
  }
  if (unsent === 'composer') {
    return {
      code: 'unsent-input',
      message: `Panel ${panel.id} has text typed into its composer that was not sent, so it was not closed.`,
      next: `${keep} Close it again once that text is sent or cleared.`,
    };
  }
  const agentState = agentBusyState(panel);
  if (agentState) {
    return {
      code: 'agent-busy',
      message: `The agent in panel ${panel.id} is ${agentState === 'working' ? 'in the middle of a turn' : 'waiting for an answer'}, so it was not closed.`,
      next: `Wait until it is idle (\`runpane panels wait --panel ${panel.id} --for idle --json\`), then close it again. If it is stuck, \`--force\` closes it anyway and ends its turn.`,
    };
  }
  if (chat) {
    // A chat tab's draft lives only in the clients showing it; Pane cannot see it from here.
    return {
      code: 'input-unknown',
      message: `Panel ${panel.id} is a chat tab, and Pane cannot see whether its composer holds a draft, so it did not close it.`,
      next: `${keep} Stop its conversation first if it is finished; a stopped tab can be closed.`,
    };
  }
  if (screen && !screen.composer.isPresent) {
    return {
      code: 'input-unknown',
      message: `Pane cannot read the input of panel ${panel.id} (${screen.state.agentType ?? 'a terminal'}), so it cannot tell whether text was typed but not sent, and did not close it.`,
      next: `${keep} Stop its process first if it is finished; a stopped terminal can be closed.`,
    };
  }
  return undefined;
}

/** The opener a runpane request records on the tab it opens; none without an explicit source. */
/**
 * To-dos (D-408): an agent start from a to-do's Session, or naming one with --todo, asks the load
 * gate first (machine_busy while Holding); with --todo the new tab is assigned that to-do.
 */
function todoAgentStart(services: AppServices, request: PaneCommandValue, callerPanelId: string | undefined, startsAgent: boolean): { assign: (panelId: string) => void } | undefined {
  // To-dos is removed: --todo is accepted and ignored, so the agent still starts.
  const todoService = activeTodoService(services);
  if (!todoService || !startsAgent) return undefined;
  const todo = decodeOptionalBoundary(request, boundary.object({ todo: boundary.optional(boundary.string) }))?.todo?.trim();
  return todoService.beforeAgentStart(callerPanelId ?? paneCommandCaller()?.panelId, todo);
}

function panelOpener(source: 'user' | 'agent' | undefined, callerPanelId: string | undefined): PanelOpener | undefined {
  if (source === 'agent') return callerPanelId ? { source, panelId: callerPanelId } : { source };
  if (source === 'user') return { source };
  return undefined;
}

function parsePanelCloseRequest(value: PaneCommandValue): RunpanePanelCloseRequest {
  if (!isRecord(value)) {
    throw new Error('Panel close request must be an object');
  }
  const panelId = optionalString(value.panelId)?.trim();
  if (!panelId) {
    throw new Error('Panel close request must include panelId');
  }
  if (value.source !== undefined && value.source !== 'user' && value.source !== 'agent') {
    throw new Error('Panel close source must be user or agent');
  }
  return {
    panelId,
    dryRun: optionalBoolean(value.dryRun),
    force: optionalBoolean(value.force),
    source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
  };
}

/**
 * Pass the Pane's dock shell id (see getDockTerminalPanel) to mark that panel `dock: true`, and
 * `launchExited` (hasLaunchCommandExited) to report a panel whose command exited to its shell as stopped.
 */
function panelToSummary(panel: ToolPanel, dockPanelId?: string, launchExited = false) {
  const customState = isRecord(panel.state.customState) ? panel.state.customState : {};
  const initialCommand = optionalString(customState.initialCommand);
  const commandAgentType = resolveAgentTypeFromCommand(initialCommand);
  const agentType = optionalAgentId(customState.agentType) ?? (panel.type === 'chat' ? optionalAgentId(customState.agent) : undefined) ?? commandAgentType;
  const agentDetection = optionalAgentDetection(customState.agentDetection) ??
    (agentType ? (agentType === commandAgentType ? 'command' : 'declared') : undefined);
  const isCliPanel = optionalBoolean(customState.isCliPanel) ?? (agentType ? true : undefined);
  const chatRunning = panel.type === 'chat' ? getChatTabManager().agentState(panel.id) !== 'unknown' && getChatTabManager().isRunning(panel.id) : undefined;

  return {
    id: panel.id,
    panelId: panel.id,
    paneId: panel.sessionId,
    type: panel.type,
    title: panel.title,
    active: Boolean(panel.state.isActive),
    initialized: panel.type === 'terminal' ? terminalPanelManager.isTerminalInitialized(panel.id) : chatRunning,
    running: panel.type === 'terminal' ? terminalPanelManager.isTerminalInitialized(panel.id) && !launchExited : chatRunning,
    agentType,
    agentDetection,
    launchCommand: optionalString(customState.launchCommand) ?? initialCommand,
    command: commandState(panel),
    isCliPanel,
    dock: panel.id === dockPanelId || undefined,
    position: optionalNumber(panel.metadata.position),
    createdAt: toIsoString(panel.metadata.createdAt),
    lastActiveAt: toIsoString(panel.metadata.lastActiveAt),
    report: readPanelAgentReport(panel),
    progress: launchExited ? undefined : panel.progress,
    paused: pausedMarkOf(panel),
    ...panelResumeSummary(customState, initialCommand),
    openedBy: panel.metadata.openedBy,
    // A chat tab's composer settings, as its settings row shows them.
    chat: panel.type === 'chat' && decodeChatPanelState(panel.state.customState) ? getChatTabManager().composerSettings(panel.id) : undefined,
  };
}

/** Keep the report in the panel's custom state; the write merges, so other terminal state is untouched. */
async function storePanelAgentReport(panel: ToolPanel, report: TerminalAgentReport): Promise<void> {
  const current = panelManager.getPanel(panel.id) ?? panel;
  const state = current.state ?? { isActive: false };
  const customState = isRecord(state.customState) ? state.customState : {};
  await panelManager.updatePanel(panel.id, {
    state: { ...state, customState: { ...customState, agentReport: report } },
  });
}

/** What a panel's agent still runs in the background, read from its live screen. */
function readPanelBackgroundWork(panelId: string): string | undefined {
  const panel = panelManager.getPanel(panelId);
  const snapshot = terminalPanelManager.getTerminalSnapshot(panelId);
  if (!panel || !snapshot?.screenText) return undefined;
  const agentType = panelStateSummary(panel, snapshot).agentType;
  return detectAgentBackgroundWork(snapshot.screenText, isCliAgentType(agentType) ? agentType : undefined);
}

/** At most this many screen lines stand in for an agent's last reply. */
const LAST_OUTPUT_SCREEN_LINES = 20;

/** What an agent said last: its transcript reply, or else the bottom of its screen. */
async function readPanelLastOutput(panelId: string, sessionManager: AppServices['sessionManager']): Promise<PanelLastOutput | undefined> {
  const panel = panelManager.getPanel(panelId);
  if (!panel) return undefined;
  const message = await readPanelLastMessage(panel, sessionManager.getSession(panel.sessionId)?.worktreePath, MAX_MISSING_REPORT_OUTPUT_LENGTH);
  if (message.ok) return { text: message.text, source: 'transcript' };
  const screenText = terminalPanelManager.getTerminalSnapshot(panelId)?.screenText;
  if (!screenText) return undefined;
  const lines = screenText.split('\n').map(line => line.trimEnd()).filter(line => line.trim().length > 0);
  return { text: lines.slice(-LAST_OUTPUT_SCREEN_LINES).join('\n'), source: 'screen' };
}

/**
 * An agent that exited back to its tab's shell (a failed launch, a crash) can no longer report, and
 * no panel exit says so. Settle what it owed before new work arrives, so the tab can be reused.
 */
async function releaseReportOfExitedAgent(services: AppServices, panel: ToolPanel): Promise<void> {
  const tracker = services.expectedReportTracker;
  if (!tracker?.expectation(panel.id) || !await terminalPanelManager.hasLaunchCommandExited(panel.id)) return;
  const customState = isRecord(panel.state.customState) ? panel.state.customState : {};
  await tracker.releaseExited(panel.id, {
    paneId: panel.sessionId,
    panelTitle: panel.title,
    agentType: terminalPanelManager.getTerminalSnapshot(panel.id)?.agentType ?? optionalString(customState.agentType),
  });
}

/**
 * Whether the sender of a panel's work waits for a `runpane report`. `--expect-report` and
 * `--no-expect-report` decide it; otherwise work sent through runpane expects a report unless a
 * person sent it (`source: 'user'`, as Pane's own UI does). Typing into a tab never reaches here.
 */
function shouldExpectReport(request: { expectReport?: boolean; source?: 'user' | 'agent' }, carriesWork: boolean): boolean {
  if (request.expectReport !== undefined) return request.expectReport;
  return carriesWork && request.source !== 'user';
}

/**
 * The agent's last reply from its transcript, bounded to `limit` characters (the tail is kept).
 * Without a transcript this reports `transcript-unavailable`; it never falls back to the screen.
 */
async function readPanelLastMessage(
  panel: ToolPanel,
  cwd: string | undefined,
  limit: number,
): Promise<RunpanePanelLastMessageResult> {
  const agentType = panelStateSummary(panel, terminalPanelManager.getTerminalSnapshot(panel.id)).agentType;
  const unavailable = (message: string): RunpanePanelLastMessageResult => ({
    ok: false,
    panelId: panel.id,
    paneId: panel.sessionId,
    reason: 'transcript-unavailable',
    message,
  });
  if (agentType !== 'claude' && agentType !== 'codex') {
    return unavailable(`Panel ${panel.id} is not a Claude or Codex panel, so Pane has no transcript to read. Use \`runpane panels screen --panel ${panel.id}\`.`);
  }
  const locator = panelTranscriptLocator(panel, cwd, agentType);
  let message: string | undefined;
  try {
    message = locator ? await agentTranscripts.lastAssistantMessage(locator) : undefined;
  } catch (error) {
    return unavailable(`Could not read the ${agentType} transcript for panel ${panel.id}: ${reasonOf(error)}. Use \`runpane panels screen --panel ${panel.id}\`.`);
  }
  if (message === undefined) {
    return unavailable(`No ${agentType} transcript reply found for panel ${panel.id}. Use \`runpane panels screen --panel ${panel.id}\`.`);
  }
  const truncated = message.length > limit;
  const text = truncated
    ? `${LAST_MESSAGE_TRUNCATION_MARKER}${message.slice(message.length - Math.max(0, limit - LAST_MESSAGE_TRUNCATION_MARKER.length))}`
    : message;
  return { ok: true, panelId: panel.id, paneId: panel.sessionId, agentType, text, length: message.length, limit, truncated };
}

interface PaneCreateItemOptions {
  timeoutMs?: number;
  waitReady?: boolean;
  waitSetup?: boolean;
  readyTimeoutMs?: number;
  activate?: boolean;
  associateSession?: string;
  expectReport?: boolean;
  source?: 'user' | 'agent';
  /** The calling tab, recorded as the opener of the Pane's agent tab. */
  callerPanelId?: string;
}

interface TerminalPanelCreateOptions {
  explicitTitle: boolean;
  /** This is the agent the Pane was created with, so `panels list` stops calling its tab pending. */
  paneAgent?: true;
  /** Who is opening the tab; stored on the panel for `panels close`. */
  openedBy?: PanelOpener;
  expectReport?: boolean;
  activate?: boolean;
  waitReady?: boolean;
  readyTimeoutMs?: number;
  /** false types the launch command at the shell prompt without running it (`panes adopt` without `--launch`). */
  launch?: boolean;
  /** Agent conversation to resume instead of starting a new one (`panes adopt --resume`). */
  agentSessionId?: string;
  /** The tab in another Pane this one is handed the work of. */
  replacesPanelId?: string;
}

interface TerminalPanelCreateResult {
  panel: ToolPanel;
  readiness?: RunpanePaneReadiness;
  initialInput?: RunpaneInitialInputDeliveryResult;
  promptFile?: string;
  attachments?: string[];
  warnings?: RunpanePromptWarning[];
}

interface PreparedInitialInput {
  /** The tool with the prompt as it will be sent: newlines normalised, or the file pointer line. */
  tool: RunpaneResolvedTool;
  useArgumentDelivery: boolean;
  /** Prompt file the launch command reads with `"$(cat '<file>')"`. */
  initialInputFile?: string;
  /** Prompt file written for `--as-file-pointer`. */
  promptFile?: string;
  /** Copies of its `--attach` files beside it. */
  attachments?: string[];
  warnings?: RunpanePromptWarning[];
}

/**
 * Decide how a create prompt reaches the agent. A long or multi-line prompt
 * is never typed into the shell as an argument: on a POSIX shell the launch
 * reads it from a prompt file, elsewhere the agent's composer takes it as a
 * paste once the agent is ready. Outside POSIX shells every prompt goes that way. `--as-file-pointer` swaps the prompt for a
 * one-line pointer to its file.
 */
async function prepareInitialInput(
  session: Session,
  tool: RunpaneResolvedTool,
  wslContext: WSLContext | null,
  allowArgumentDelivery = true,
): Promise<PreparedInitialInput> {
  if (!tool.initialInput) {
    return { tool, useArgumentDelivery: false };
  }

  // Agent composers read CR as Enter; plain terminals keep their bytes.
  let text = tool.agent ? stripTrailingNewlines(normalizePromptNewlines(tool.initialInput)) : tool.initialInput;
  let promptFile: string | undefined;
  let attachments: string[] | undefined;
  if (tool.initialInputAsFilePointer) {
    const pointer = await writeAgentPromptFile(session.id, text, {
      worktreePath: wslContext ? undefined : session.worktreePath,
      attachments: tool.initialInputAttachments,
    });
    ({ promptFile, attachments } = pointerResultFields(pointer));
    text = pointerLine(pointer, wslContext);
  }
  const prepared: RunpaneResolvedTool = { ...tool, initialInput: text };
  const warnings = tool.agent === 'claude' ? claudePromptWarnings(text) : undefined;

  // Only a POSIX launch shell keeps a prompt one literal argument; elsewhere the composer takes it once the agent is ready.
  const useArgumentDelivery = allowArgumentDelivery && shouldUseArgumentDelivery(prepared) && terminalPanelManager.launchShellIsPosix(wslContext);
  if (!useArgumentDelivery || !isLongPrompt(text)) {
    return { tool: prepared, useArgumentDelivery, promptFile, attachments, warnings };
  }
  if (terminalPanelManager.launchShellReadsPromptFile(wslContext)) {
    const initialInputFile = await writePromptFile(session.id, text);
    if (promptFileShellWord(initialInputFile)) {
      return { tool: prepared, useArgumentDelivery: true, initialInputFile, promptFile, attachments, warnings };
    }
  }
  return { tool: prepared, useArgumentDelivery: false, promptFile, attachments, warnings };
}

/**
 * The folder of the Session a worker's Pane belongs to, as its agent sees it,
 * when that folder exists. Workers read it (dispatch notes, plans) and never
 * write it; the Session's orchestrator is its only writer.
 */
function workerSessionFolder(services: AppServices, paneId: string, wslContext: WSLContext | null): string | undefined {
  const sessionId = services.orchestrationSessionManager?.approvalSession(paneId)?.id;
  if (!sessionId) return undefined;
  const folder = sessionWorkspacePath(sessionId);
  if (!fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) return undefined;
  return agentVisiblePath(folder, wslContext);
}

/**
 * The pointer line. Files inside the worktree are named relative to it, where
 * the agent starts: Claude often reads an absolute path with `cd <dir>; cat`,
 * which its read check cannot verify. Fallback files keep absolute paths.
 */
function pointerLine(pointer: AgentPromptFile, wslContext: WSLContext | null): string {
  const { worktreeRoot } = pointer;
  const shown = (file: string): string => worktreeRoot ? path.relative(worktreeRoot, file) : agentVisiblePath(file, wslContext);
  return filePointerPrompt(shown(pointer.file), pointer.attachments.map(shown));
}

/** `promptFile` and `attachments` result fields for a written prompt file. */
interface PointerResultFields {
  promptFile?: string;
  attachments?: string[];
}

function pointerResultFields(pointer: AgentPromptFile | undefined): PointerResultFields {
  if (!pointer) return {};
  return pointer.attachments.length > 0 ? { promptFile: pointer.file, attachments: pointer.attachments } : { promptFile: pointer.file };
}

/** The Pane's worktree when Pane can write into it directly; WSL repos keep prompt files in the Pane directory. */
function localWorktreePath(services: AppServices, paneId: string, wslContext: WSLContext | null): string | undefined {
  return wslContext ? undefined : services.sessionManager.getSession(paneId)?.worktreePath;
}

/** A Pane-side file path as the agent's shell sees it (a WSL mount path for WSL repos). */
function agentVisiblePath(file: string, wslContext: WSLContext | null): string {
  return wslContext && process.platform === 'win32' ? windowsPathToWSLMount(file) : file;
}

function sessionWslContext(services: AppServices, sessionId: string): WSLContext | null {
  return services.sessionManager.getProjectContext(sessionId)?.commandRunner.wslContext ?? null;
}

async function createTerminalPanelForSession(
  services: AppServices,
  session: Session,
  requestedTool: RunpaneResolvedTool,
  options: TerminalPanelCreateOptions,
): Promise<TerminalPanelCreateResult> {
  const wslContext = sessionWslContext(services, session.id);
  const sessionFolder = workerSessionFolder(services, session.id, wslContext);
  const prepared = await prepareInitialInput(
    session,
    sessionFolder ? withSessionFolderAccess(requestedTool, sessionFolder) : requestedTool,
    wslContext,
    !options.agentSessionId,
  );
  const { tool, useArgumentDelivery, initialInputFile, promptFile, attachments, warnings } = prepared;
  const launch = options.launch !== false;
  const waitReady = launch && options.waitReady;
  // A resumed Codex conversation records the folder it ran in, which for a carried or migrated
  // session is another checkout or machine; without --cd, Codex stops to ask which folder to use.
  const pinsCodexFolder = Boolean(options.agentSessionId) && tool.agent === 'codex' && !wslContext
    && !/(?:^|\s)(?:--cd|-C)(?:=|\s)/.test(tool.command);
  // A waited create delivers its own typed message, to the declared agent or the one Pane detects.
  const shouldCreateSubmitInitialInput = Boolean(
    waitReady &&
    tool.initialInput &&
    !useArgumentDelivery,
  );
  const initialState: TerminalPanelState = {
    ...toolAgentIdentityState(tool),
    initialCommand: launch ? tool.command : undefined,
    initialInput: tool.initialInput,
    initialInputSubmitStrategy: tool.agent === 'codex' && !useArgumentDelivery
      ? 'codex-ctrl-enter'
      : 'enter',
  };
  if (sessionFolder) {
    initialState.sessionFolder = sessionFolder;
  }
  if (options.agentSessionId) {
    initialState.agentSessionId = options.agentSessionId;
    initialState.hasClaudeSessionId = tool.agent === 'claude';
  }
  if (pinsCodexFolder) {
    // The terminal adds `--cd` when it launches, quoted for its own shell.
    initialState.resumeDirectory = session.worktreePath;
  }
  if (useArgumentDelivery) {
    initialState.initialInputMode = 'argument';
  } else if (typesStartingMessage(tool.agent) && tool.initialInput) {
    initialState.initialInputMode = 'stdin';
  }
  if (initialInputFile) {
    initialState.initialInputFile = initialInputFile;
  }
  if (shouldCreateSubmitInitialInput) {
    initialState.initialInputSentAt = new Date().toISOString();
  }

  const createRequest: CreatePanelRequest = {
    sessionId: session.id,
    type: 'terminal',
    title: tool.title,
    initialState,
  };
  if (options.openedBy || options.replacesPanelId) {
    createRequest.metadata = { openedBy: options.openedBy, replacesPanelId: options.replacesPanelId };
  }
  if (options.explicitTitle && tool.title === claudeDefaultTitle) {
    createRequest.metadata = { ...createRequest.metadata, autoTitle: false };
  }
  if (options.activate === false) {
    createRequest.activate = false;
  } else {
    createRequest.announceActivation = true;
  }

  const panel = await panelManager.createPanel(createRequest);
  // Any agent started here settles a start that failed; one still to come stays announced.
  if (options.paneAgent || (tool.agent && missingAgentTabs.get(session.id)?.agentTab === 'failed')) missingAgentTabs.delete(session.id);
  const reservation = options.expectReport && tool.initialInput
    ? services.expectedReportTracker?.arm(panel.id, new Date().toISOString(), true) : undefined;
  try {
    await terminalPanelManager.initializeTerminal(panel, session.worktreePath, wslContext);
    if (!launch) {
      await terminalPanelManager.stageInitialCommand(panel.id, tool.command);
    }

    const readiness = waitReady
      ? toPaneReadiness(await waitForPanel(panel, {
        panelId: panel.id,
        condition: 'ready',
        timeoutMs: options.readyTimeoutMs ?? DEFAULT_PANEL_WAIT_TIMEOUT_MS,
        intervalMs: DEFAULT_PANEL_WAIT_INTERVAL_MS,
      }))
      : undefined;

    const initialInput = readiness
      ? await submitCreateInitialInput(panel, tool, useArgumentDelivery, readiness, session.worktreePath)
      : unawaitedInitialInput(panel, tool, useArgumentDelivery);

    return { panel, readiness, initialInput, promptFile, attachments, warnings };
  } catch (error) {
    if (reservation) services.expectedReportTracker?.cancelPending(panel.id, reservation);
    throw error;
  }
}

/**
 * Whether a create's starting message counts as delivered for its `ok`:
 * Claude and Codex need a verified submit, agents Pane cannot verify
 * (Cursor, OpenCode) need it sent. An unawaited message never fails a create.
 */
function isInitialInputDelivered(initialInput: RunpaneInitialInputDeliveryResult | undefined, readiness: RunpanePaneReadiness | undefined): boolean {
  if (!initialInput || !readiness) return true;
  return initialInput.verifiedSubmitted === true || (initialInput.verification === 'unverifiable' && initialInput.submitted);
}

/** A starting message the create did not wait for: the terminal manager sends it once the agent is ready. */
function unawaitedInitialInput(
  panel: ToolPanel,
  tool: RunpaneResolvedTool,
  useArgumentDelivery: boolean,
): RunpaneInitialInputDeliveryResult | undefined {
  if (!tool.initialInput) return undefined;
  return {
    delivered: false,
    submitted: false,
    verifiedSubmitted: false,
    inputBytes: Buffer.byteLength(tool.initialInput, 'utf8'),
    delivery: {
      state: 'unknown',
      evidence: useArgumentDelivery ? 'argv' : 'screen',
      message: useArgumentDelivery
        ? 'The message goes to the agent as a launch argument; this call did not wait (--wait-ready), so delivery is not verified.'
        : 'Pane sends the message once the agent\'s input box is ready; this call did not wait (--wait-ready), so delivery is not verified.',
    },
    nextCommand: panelWaitCommand(panel.id),
  };
}

async function submitCreateInitialInput(
  panel: ToolPanel,
  tool: RunpaneResolvedTool,
  useArgumentDelivery: boolean,
  readiness: RunpanePaneReadiness | undefined,
  cwd: string | undefined,
): Promise<RunpaneInitialInputDeliveryResult | undefined> {
  if (!tool.initialInput) {
    return undefined;
  }

  if (useArgumentDelivery) {
    const currentPanel = panelManager.getPanel(panel.id);
    const customState = currentPanel && isRecord(currentPanel.state.customState)
      ? currentPanel.state.customState
      : {};
    const sentAt = optionalString(customState.initialInputSentAt);
    const deliveryError = optionalString(customState.initialInputError);
    const delivered = Boolean(sentAt) && !deliveryError;
    const verifiable = tool.agent === 'claude' || tool.agent === 'codex';
    const delivery: RunpaneDelivery = !verifiable
      ? { state: 'unknown', evidence: 'argv', message: unverifiableDeliveryMessage(tool.agent) }
      : delivered && readiness?.ok === true
        ? await argumentDelivery(panel, tool, cwd, sentAt)
        : { state: 'unknown', evidence: 'argv' };
    const result: RunpaneInitialInputDeliveryResult = {
      delivered,
      submitted: delivered,
      inputBytes: Buffer.byteLength(tool.initialInput, 'utf8'),
      strategy: 'argument',
      sequenceName: 'argument',
      verifiedSubmitted: delivery.state === 'taken' || delivery.state === 'queued',
      verification: verifiable ? undefined : 'unverifiable',
      delivery,
      sentAt,
      nextCommand: readiness?.nextCommand ?? panelWaitCommand(panel.id),
    };
    if (!delivered) {
      result.error = {
        message: deliveryError ?? 'Initial input was not attached to the agent launch command.',
      };
    }
    return result;
  }

  if (!readiness) {
    return undefined;
  }
  const inputBytes = Buffer.byteLength(tool.initialInput, 'utf8');

  if (!readiness.ok) {
    // A prompt the person can answer, or an agent still starting, gets the message once it is ready.
    if (readiness.blocked || (readiness.state.agentType && readiness.reason?.code !== 'command-exited')) {
      await clearInitialInputSentPremark(panel);
      terminalPanelManager.deliverPendingInitialInput(panel.id);
      return {
        delivered: false,
        submitted: false,
        verifiedSubmitted: false,
        inputBytes,
        error: {
          message: readiness.blocked
            ? 'The panel is waiting at a prompt, so the starting message was not sent. Pane sends it once the prompt is answered and the agent\'s input box is ready.'
            : 'The agent is not ready yet, so the starting message was not sent. Pane sends it once the agent\'s input box is ready.',
        },
        nextCommand: readiness.nextCommand ?? panelWaitCommand(panel.id),
      };
    }
    // No agent to give it to: never type it into a shell or a wrapper.
    const message = `${readiness.reason?.code === 'command-exited' ? 'The launch command exited' : 'No supported agent appeared'}, so the starting message was not sent. `
      + 'Pane will not type it into the shell. Check the screen, then send it with runpane panels submit once an agent is running.';
    await markInitialInputUndelivered(panel, message);
    logStartingMessage(panel.id, 'not sent', { bytes: inputBytes, reason: readiness.reason?.code ?? 'not-ready' });
    return {
      delivered: false,
      submitted: false,
      verifiedSubmitted: false,
      inputBytes,
      error: { message },
      nextCommand: panelScreenCommand(panel.id),
    };
  }

  const agent = tool.launchMode === 'wrapped' ? readiness.state.agentType : tool.agent ?? readiness.state.agentType;
  if (isWrappedLaunch(panel) && (!agent || wrapperMissingComposer(panel, await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT), agent))) {
    const message = 'The agent input box disappeared before Pane could type the starting message.';
    await markInitialInputUndelivered(panel, message);
    return { delivered: false, submitted: false, verifiedSubmitted: false, inputBytes, error: { message }, nextCommand: panelScreenCommand(panel.id) };
  }
  if (!agent) {
    // A plain terminal with no launch command: its bytes as typed, then Enter.
    terminalPanelManager.emit('initial-input-delivery', panel.id);
    terminalPanelManager.writeProgrammaticInput(panel.id, ensureSubmitEnter(tool.initialInput));
    return { delivered: true, submitted: true, verifiedSubmitted: false, verification: 'unverifiable', inputBytes, nextCommand: panelScreenCommand(panel.id) };
  }
  // An agent's composer reads CR as Enter; a detected agent gets the same text a declared one would.
  const text = tool.agent ? tool.initialInput : stripTrailingNewlines(normalizePromptNewlines(tool.initialInput));
  const agentTool: RunpaneResolvedTool = { ...tool, agent, initialInput: text };
  const detection = agent === tool.agent ? 'declared' : panelAgentDetection(panel) ?? 'detected';

  if (agent !== 'claude' && agent !== 'codex') {
    const paste = typesStartingMessage(agent) && isLongPrompt(text)
      && terminalPanelManager.isBracketedPasteEnabled(panel.id);
    logStartingMessage(panel.id, 'writing', { agent, detection, bytes: Buffer.byteLength(text, 'utf8'), submit: 'enter' });
    terminalPanelManager.writeProgrammaticInput(panel.id, paste ? bracketedPaste(text) : text);
    await sleep(300);
    if (paste) await waitForPanelOutputQuiet(panel.id);
    const result = await submitCreateComposerInput(panel, agentTool, text);
    const unverifiable: RunpaneInitialInputDeliveryResult = {
      ...result,
      verification: 'unverifiable',
      delivery: { state: 'unknown', evidence: 'screen', message: unverifiableDeliveryMessage(agent) },
    };
    logStartingMessage(panel.id, 'sent', { agent, delivery: 'unknown', submitted: result.submitted });
    return unverifiable;
  }
  logStartingMessage(panel.id, 'writing', {
    agent, detection, bytes: Buffer.byteLength(text, 'utf8'), submit: agent === 'codex' ? 'codex-ctrl-enter' : 'enter',
  });
  const staged = await stageComposerText(panel, agent, text);
  const result = await submitCreateComposerInput(panel, agentTool, staged.evidenceText, composerDeliveryProbe(panel, cwd, agent, text));
  logStartingMessage(panel.id, result.verifiedSubmitted ? 'confirmed' : 'unconfirmed', {
    agent, delivery: result.delivery?.state ?? 'unknown', evidence: result.delivery?.evidence, attempts: result.attempts,
  });
  return result;
}

function unverifiableDeliveryMessage(agent: RunpaneAgentId | undefined): string {
  const title = agent ? configuredAgent(agent).title : 'this agent';
  return `Pane cannot verify that ${title} accepted the message; check its screen.`;
}

function panelAgentDetection(panel: ToolPanel): string | undefined {
  const customState = (panelManager.getPanel(panel.id) ?? panel).state.customState;
  return isRecord(customState) ? optionalString(customState.agentDetection) : undefined;
}

/**
 * One log line when Pane writes a create's starting message and one when it
 * confirms or gives up. Never the message text.
 */
function logStartingMessage(panelId: string, event: string, fields: Record<string, string | number | boolean | undefined>): void {
  const detail = Object.entries({ ...fields, agentFarmSession: terminalPanelManager.getLaunchSessionId(panelId) })
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join(' ');
  console.log(`[Runpane] Starting message ${event} for panel ${panelId}: ${detail}`);
}

/** Record that the create's starting message was not sent; the pre-mark stays so nothing types it later. */
async function markInitialInputUndelivered(panel: ToolPanel, message: string): Promise<void> {
  const currentPanel = panelManager.getPanel(panel.id) ?? panel;
  const state = currentPanel.state ?? {};
  const customState = isRecord(state.customState) ? state.customState : {};
  await panelManager.updatePanel(panel.id, { state: { ...state, customState: { ...customState, initialInputError: message } } });
}

/**
 * Launch arguments prove routing, not acceptance. Verify the recorded turn or
 * a visible queue acknowledgement, giving the transcript the delivery window
 * from launch to appear.
 */
async function argumentDelivery(
  panel: ToolPanel,
  tool: RunpaneResolvedTool,
  cwd: string | undefined,
  sentAt: string | undefined,
): Promise<RunpaneDelivery> {
  const probe = composerDeliveryProbe(panel, cwd, tool.agent, tool.initialInput);
  const sentAtMs = sentAt ? Date.parse(sentAt) : Number.NaN;
  if (probe && !Number.isNaN(sentAtMs)) {
    const check = await checkTranscriptDelivery({ ...probe, sentAtMs });
    if (check.delivery) return check.delivery;
  }
  const screen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
  if (probe && screenShowsQueuedMessage(screen.text, probe.agentType, tool.initialInput ?? '')) {
    return { state: 'queued', evidence: 'screen' };
  }
  if (probe && !Number.isNaN(sentAtMs)) {
    const late = await waitForTranscriptDelivery({ ...probe, sentAtMs }, Math.max(TRANSCRIPT_POLL_INTERVAL_MS, TRANSCRIPT_DELIVERY_TIMEOUT_MS - (Date.now() - sentAtMs)));
    if (late) return late;
  }
  return { state: 'unknown', evidence: 'argv' };
}

async function clearInitialInputSentPremark(panel: ToolPanel): Promise<void> {
  const currentPanel = panelManager.getPanel(panel.id) ?? panel;
  const state = currentPanel.state ?? {};
  const customState = isRecord(state.customState) ? state.customState : {};
  if (!Object.prototype.hasOwnProperty.call(customState, 'initialInputSentAt')) {
    return;
  }

  // Panel state writes merge into the stored row; an explicit undefined removes the key, a delete does not.
  const nextCustomState = { ...customState, initialInputSentAt: undefined };
  await panelManager.updatePanel(panel.id, {
    state: {
      ...state,
      customState: nextCustomState,
    },
  });
}

function shouldUseArgumentDelivery(tool: RunpaneResolvedTool): boolean {
  // A wrapper's own arguments are not the agent's prompt argument.
  return Boolean(
    tool.initialInput &&
    tool.launchMode !== 'wrapped' &&
    tool.agent &&
    agentConfig(tool.agent)?.terminal.promptArgument &&
    // Codex runs a slash command only when it is typed.
    !(tool.agent === 'codex' && isSlashCommandInput(tool.initialInput)),
  );
}

/**
 * Submit create input already staged in the composer. `evidenceText` is what
 * the composer shows for it: the text, or the agent's paste marker. A retry
 * Enter goes only on stable staged-text evidence, and never once the
 * transcript or the agent's queue hint shows the prompt taken or queued.
 */
async function submitCreateComposerInput(
  panel: ToolPanel,
  tool: RunpaneResolvedTool,
  evidenceText: string,
  probeBase?: Omit<DeliveryProbe, 'sentAtMs'>,
): Promise<RunpaneInitialInputDeliveryResult> {
  const input = tool.initialInput ?? '';
  const submit = resolveComposerSubmit(tool.agent === 'codex' ? 'codex-ctrl-enter' : 'auto', tool.agent);
  const nextCommand = panelScreenCommand(panel.id);
  const probe = probeBase ? { ...probeBase, sentAtMs: Date.now() } : undefined;
  let lastVerdict: ReturnType<typeof assessComposerEvidence> = 'unknown';
  let attempts = 0;
  let transcriptLocated = false;
  const submitted = (delivery: RunpaneDelivery | undefined): RunpaneInitialInputDeliveryResult => ({
    delivered: true,
    submitted: true,
    inputBytes: Buffer.byteLength(input, 'utf8'),
    strategy: submit.strategy,
    sequenceName: submit.sequenceName,
    verifiedSubmitted: true,
    verification: 'observed' as const,
    delivery,
    staged: false,
    attempts,
    sentAt: new Date().toISOString(),
    nextCommand,
  });

  let questionOpened = false;
  for (let attempt = 1; attempt <= MAX_CREATE_SUBMIT_ATTEMPTS; attempt += 1) {
    const beforeScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
    if (wrapperMissingComposer(panel, beforeScreen, tool.agent)) break;
    questionOpened = showsAgentQuestion(panel.id, beforeScreen.text, tool.agent, input);
    if (questionOpened) {
      lastVerdict = 'staged';
      break;
    }
    attempts = attempt;
    const outputGenerationBeforeSubmit = terminalPanelManager.getOutputGeneration(panel.id);
    terminalPanelManager.emit('initial-input-delivery', panel.id);
    terminalPanelManager.writeProgrammaticInput(panel.id, submit.input);
    const attemptStartedAt = Date.now();
    let retryConfirmed = false;

    while (Date.now() - attemptStartedAt <= DEFAULT_COMPOSER_VERIFY_TIMEOUT_MS) {
      await sleep(DEFAULT_COMPOSER_VERIFY_INTERVAL_MS);
      const afterScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
      if (probe) {
        const check = await checkTranscriptDelivery(probe);
        transcriptLocated ||= check.located;
        if (check.delivery) return submitted(check.delivery);
        if (screenShowsQueuedMessage(afterScreen.text, probe.agentType, input)) {
          return submitted({ state: 'queued', evidence: 'screen' });
        }
      }
      lastVerdict = assessComposerEvidence({
        beforeText: beforeScreen.text,
        afterText: afterScreen.text,
        stagedText: evidenceText,
        agentType: tool.agent,
      });

      if (lastVerdict === 'cleared' && panelHasFreshOutputSince(panel.id, outputGenerationBeforeSubmit)
        && (!probe || wrapperConfirmsDelivery(panel, afterScreen, tool.agent))) {
        return submitted(probe ? { state: 'taken', evidence: 'screen' } : undefined);
      }

      if (lastVerdict !== 'staged') {
        continue;
      }

      const afterScreenHasFreshOutput = panelHasFreshOutputSince(panel.id, outputGenerationBeforeSubmit);
      if (!afterScreenHasFreshOutput) {
        lastVerdict = 'unknown';
        continue;
      }

      await sleep(CREATE_SUBMIT_CONFIRMATION_DELAY_MS);
      const confirmationScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
      const confirmationVerdict = assessComposerEvidence({
        beforeText: beforeScreen.text,
        afterText: confirmationScreen.text,
        stagedText: evidenceText,
        agentType: tool.agent,
      });
      const unchangedSinceFirstSample = assessComposerEvidence({
        beforeText: afterScreen.text,
        afterText: confirmationScreen.text,
        stagedText: evidenceText,
        agentType: tool.agent,
      }) === 'staged';
      const confirmationScreenHasFreshOutput = panelHasFreshOutputSince(panel.id, outputGenerationBeforeSubmit);
      lastVerdict = confirmationVerdict;

      if (confirmationVerdict === 'staged' && unchangedSinceFirstSample && confirmationScreenHasFreshOutput) {
        retryConfirmed = true;
        break;
      }
    }

    if (!retryConfirmed || attempt === MAX_CREATE_SUBMIT_ATTEMPTS) {
      break;
    }
  }

  // Nothing on screen settled it; the transcript gets the rest of the delivery window.
  if (probe && transcriptLocated && lastVerdict !== 'staged') {
    const late = await waitForTranscriptDelivery(probe, TRANSCRIPT_DELIVERY_TIMEOUT_MS - (Date.now() - probe.sentAtMs));
    if (late) return submitted(late);
  }

  return {
    delivered: true,
    submitted: false,
    inputBytes: Buffer.byteLength(input, 'utf8'),
    strategy: submit.strategy,
    sequenceName: submit.sequenceName,
    verifiedSubmitted: false,
    delivery: probe ? { state: lastVerdict === 'staged' ? 'in-composer' : 'unknown', evidence: 'screen' } : undefined,
    staged: lastVerdict === 'staged',
    attempts,
    sentAt: new Date().toISOString(),
    blocked: questionOpened ? questionOpenedState(panel.id, tool.agent, attempts > 0) : {
      kind: 'submission_unverified',
      message: `Pane could not verify composer submission after ${attempts} attempt${attempts === 1 ? '' : 's'}; no further submit was sent without stable staged-text evidence.`,
      suggestedCommand: nextCommand,
    },
    nextCommand,
  };
}

function panelHasFreshOutputSince(panelId: string, generation: number): boolean {
  return terminalPanelManager.getOutputGeneration(panelId) > generation;
}

function panelHasOutputWithin(panelId: string, windowMs: number): boolean {
  const lastOutputAt = terminalPanelManager.getLastOutputAt(panelId);
  return lastOutputAt !== undefined && Date.now() - Date.parse(lastOutputAt) < windowMs;
}

/**
 * Panes whose agent has no tab yet, from the moment the Pane exists: `panels list` says so, because a
 * caller that finds no agent there would start a second one on the same work.
 */
const missingAgentTabs = new Map<string, Required<Pick<RunpanePanelListResult, 'agentTab' | 'agentTabReason'>>>();

function awaitAgentTab(paneId: string, reason: string): void {
  missingAgentTabs.set(paneId, { agentTab: 'pending', agentTabReason: reason });
}

function agentTabFailed(paneId: string, cause: unknown): void {
  missingAgentTabs.set(paneId, { agentTab: 'failed', agentTabReason: `The agent was not started: ${reasonOf(cause)}` });
}

/**
 * Pane creations that outlasted their caller's wait and have no Pane yet, or never got one. The caller has no
 * Pane id to ask about, so `panes list` names them. A restart ends such a creation and drops it from here.
 */
const lateCreations = new Set<RunpaneLateCreation>();
/** How long `panes list` names a creation that failed. */
const FAILED_CREATION_KEPT_MS = 24 * 60 * 60_000;

async function createPaneItem(
  services: AppServices,
  repo: Project,
  item: RunpanePaneCreateItem,
  index: number,
  options: PaneCreateItemOptions,
): Promise<RunpanePaneCreateResultItem> {
  const { sessionManager, taskQueue } = services;
  if (!taskQueue) {
    throw new Error('Task queue not initialized');
  }

  const tool = resolveToolSpec(item.tool, new PathResolver(repo).environment);
  assertResumableTool(tool, item.resume);

  let createdSessionId: string | undefined;
  let createdWorktreePath: string | undefined;
  let lateCreation: Promise<{ sessionId: string }> | undefined;
  const createTimeoutText = (timeoutMs: number) => `${Math.round(timeoutMs / 1000)}s create timeout`;
  const timeoutText = createTimeoutText(options.timeoutMs ?? DEFAULT_PANE_CREATE_TIMEOUT_MS);
  const creationTimeoutText = createTimeoutText(options.timeoutMs ?? CREATION_WAIT_MS);
  const late: RunpaneLateCreation = { name: item.name, repoId: repo.id, state: 'pending' };
  // This is the retry of a creation that failed.
  for (const other of lateCreations) {
    if (other.state === 'failed' && other.repoId === repo.id && other.name === item.name) lateCreations.delete(other);
  }

  try {
    // Checked again under the creation lock; this early check keeps a bad or
    // taken branch name from reaching the queue and its failure toast.
    if (!item.existingBranch) await validateRequestedBranch(services, repo, item.branch);
    // How long to wait for an unqueued setup, counted from here. Creation has a longer wait of its own unless the caller set one.
    const createDeadline = Date.now() + (options.timeoutMs ?? DEFAULT_PANE_CREATE_TIMEOUT_MS);
    const sessionResult = await taskQueue.createSessionAndWait({
      prompt: item.sessionPrompt ?? '',
      worktreeTemplate: item.worktreeName ?? item.name,
      projectId: repo.id,
      baseBranch: item.baseBranch,
      branchName: item.branch,
      existingBranch: item.existingBranch,
      toolType: 'none',
      startPinned: item.pinned,
      activateOnCreate: options.activate !== false,
    }, {
      timeoutMs: options.timeoutMs,
      onSessionCreated: (sessionId) => {
        createdSessionId = sessionId;
        lateCreations.delete(late);
        // Its setup may use the Session's secrets, and runs before the Pane joins.
        if (options.associateSession) notePaneJoining(sessionId, options.associateSession);
        awaitAgentTab(sessionId, 'This Pane is still being set up. Its agent starts after setup.');
      },
      onTimeout: (creation) => { lateCreation = creation; },
    });

    createdSessionId = sessionResult.sessionId;

    const session = sessionManager.getSession(sessionResult.sessionId);
    if (!session) {
      throw new Error(`Created session ${sessionResult.sessionId} was not found`);
    }
    createdWorktreePath = session.worktreePath;
    const association = await associateCreatedPane(services, options.associateSession, session.id);

    // A queued setup can wait longer than any caller should block, so report the
    // Pane now and launch its agent once setup finishes.
    const setupPosition = options.waitSetup ? undefined : taskQueue.setupQueuePosition(session.id);
    const setupState = setupPosition === undefined
      ? await taskQueue.waitForSetupWithin(session.id, Math.max(0, createDeadline - Date.now()))
      : 'running';
    if (setupState === 'running') {
      launchAgentAfterSetup(services, session, tool, item, options, taskQueue);
      const pending = setupPosition === undefined
        ? { setupPending: { message: `Setup is still running after the ${timeoutText}. Its agent starts after setup.` } }
        : { setupQueue: { position: setupPosition, message: `${queuedSetupMessage(setupPosition)}. Its agent starts after setup.` } };
      return {
        ok: true,
        index,
        name: item.name,
        pinned: Boolean(session.isFavorite),
        sessionId: session.id,
        paneId: session.id,
        worktreePath: session.worktreePath,
        nextCommand: `runpane panels list --pane ${session.id} --json`,
        tool: describeTool(tool),
        agentTab: 'pending',
        ...pending,
        association,
        base: sessionResult.base,
      };
    }

    const { panel, readiness, initialInput, promptFile, attachments, warnings } = await createTerminalPanelForSession(services, session, tool, {
      explicitTitle: item.tool.title !== undefined,
      paneAgent: true,
      expectReport: shouldExpectReport(options, Boolean(tool.initialInput)),
      openedBy: panelOpener(options.source, options.callerPanelId),
      activate: options.activate,
      agentSessionId: item.resume,
      replacesPanelId: item.replacesPanelId,
      waitReady: options.waitReady,
      readyTimeoutMs: options.readyTimeoutMs,
    });
    const expectedReport = services.expectedReportTracker?.expectation(panel.id);

    const itemOk = Boolean((!readiness || readiness.ok) && isInitialInputDelivered(initialInput, readiness));
    return {
      ok: itemOk,
      index,
      name: item.name,
      pinned: Boolean(session.isFavorite),
      sessionId: session.id,
      paneId: session.id,
      panelId: panel.id,
      worktreePath: session.worktreePath,
      nextCommand: initialInput?.nextCommand ?? readiness?.nextCommand ?? panelOutputCommand(panel.id),
      tool: describeTool(tool),
      active: Boolean(panel.state.isActive),
      focused: Boolean(panel.state.isActive),
      readiness,
      initialInput,
      association,
      promptFile,
      attachments,
      warnings,
      base: sessionResult.base,
      expectedReport,
    };
  } catch (error) {
    if (lateCreation) {
      if (createdSessionId === undefined) lateCreations.add(late);
      launchAgentAfterCreation(services, lateCreation, (cause) => {
        if (createdSessionId !== undefined) {
          notePaneJoining(createdSessionId, null);
          agentTabFailed(createdSessionId, cause);
          return;
        }
        late.state = 'failed';
        late.reason = reasonOf(cause);
        setTimeout(() => lateCreations.delete(late), FAILED_CREATION_KEPT_MS).unref();
      }, tool, item, options, taskQueue);
      const early = createdSessionId === undefined ? undefined : sessionManager.getSession(createdSessionId);
      if (!early) return createLateItem(index, item, creationTimeoutText);
      return {
        ok: true,
        index,
        name: item.name,
        pinned: Boolean(early.isFavorite),
        sessionId: early.id,
        paneId: early.id,
        worktreePath: early.worktreePath,
        nextCommand: `runpane panels list --pane ${early.id} --json`,
        tool: describeTool(tool),
        agentTab: 'pending',
        setupPending: { message: `The Pane is still being set up after the ${creationTimeoutText}. Its agent starts after setup.` },
      };
    }
    if (createdSessionId !== undefined) {
      notePaneJoining(createdSessionId, null);
      agentTabFailed(createdSessionId, error);
    }
    // Two creates for one branch can both pass the early check; name the Pane that won.
    const ownerError = item.branch !== undefined && createdSessionId === undefined
      ? await branchOwnerError(services, repo, item.branch)
      : undefined;
    return createFailureItem(index, item, ownerError ?? error, createdSessionId, createdWorktreePath);
  }
}

/** Starts the Pane's agent, with its prompt or initial input, once setup finishes; a failed setup starts nothing. */
function launchAgentAfterSetup(
  services: AppServices,
  session: Session,
  tool: RunpaneResolvedTool,
  item: RunpanePaneCreateItem,
  options: PaneCreateItemOptions,
  taskQueue: Pick<TaskQueue, 'waitForSetup'>,
): void {
  awaitAgentTab(session.id, 'Setup is still running, or waiting for its turn. The agent starts after setup.');
  void taskQueue.waitForSetup(session.id)
    .then(async () => {
      const current = services.sessionManager.getSession(session.id);
      if (!current || current.archived) throw new Error('its Pane was archived or deleted first');
      await createTerminalPanelForSession(services, session, tool, {
        explicitTitle: item.tool.title !== undefined,
        paneAgent: true, activate: options.activate, agentSessionId: item.resume, replacesPanelId: item.replacesPanelId, expectReport: shouldExpectReport(options, Boolean(tool.initialInput)),
        openedBy: panelOpener(options.source, options.callerPanelId),
      });
    })
    .catch(error => {
      agentTabFailed(session.id, error);
      console.error(`[Runpane] Pane ${session.id} did not launch after setup:`, error);
    });
}

/** Starts the agent of a Pane whose creation outlasted the caller's wait, as if the caller had waited. */
function launchAgentAfterCreation(
  services: AppServices,
  creation: Promise<{ sessionId: string }>,
  onFailed: (cause: unknown) => void,
  tool: RunpaneResolvedTool,
  item: RunpanePaneCreateItem,
  options: PaneCreateItemOptions,
  taskQueue: Pick<TaskQueue, 'waitForSetup'>,
): void {
  void creation
    .then(async ({ sessionId }) => {
      const session = services.sessionManager.getSession(sessionId);
      if (!session) throw new Error(`Created session ${sessionId} was not found`);
      const association = await associateCreatedPane(services, options.associateSession, sessionId);
      if (association?.error) console.warn(`[Runpane] ${association.error}`);
      launchAgentAfterSetup(services, session, tool, item, options, taskQueue);
    })
    .catch(error => {
      onFailed(error);
      console.error(`[Runpane] Pane "${item.name}" was not created after the create timeout:`, error);
    });
}

async function branchOwnerError(services: AppServices, repo: Project, branch: string): Promise<RunpaneCodedError | undefined> {
  const context = services.sessionManager.getProjectContextByProjectId(repo.id);
  if (!context) return undefined;
  try {
    await assertBranchHasNoPane(services, repo, branch, context.pathResolver, context.commandRunner);
  } catch (error) {
    if (error instanceof RunpaneCodedError) return error;
  }
  return undefined;
}

async function validateRequestedBranch(services: AppServices, repo: Project, branch: string | undefined): Promise<void> {
  if (branch === undefined) return;
  const context = services.sessionManager.getProjectContextByProjectId(repo.id);
  if (!context) throw new Error(`Project context is unavailable for ${repo.name}`);
  await assertBranchHasNoPane(services, repo, branch, context.pathResolver, context.commandRunner);
  await assertNewBranchName(repo.path, branch, context.commandRunner);
}

/** The worktree that has the branch checked out, and the Pane on it. */
async function branchPlace(
  services: AppServices,
  repo: Project,
  branch: string,
  pathResolver: PathResolver,
  commandRunner: CommandRunner,
): Promise<{ worktreePath: string; pane?: { id: string; name: string } } | undefined> {
  const worktree = (await services.worktreeManager.listWorktrees(repo.path, commandRunner))
    .find(entry => entry.branch === branch);
  if (!worktree) return;
  let identityPath: string;
  try {
    identityPath = resolvePathIdentity(worktree.path, pathResolver);
  } catch {
    return;
  }
  return { worktreePath: worktree.path, pane: findSessionByWorktreeIdentity(services.databaseService.getAllSessions(repo.id), identityPath, pathResolver) };
}

/** 1 branch = 1 Pane: a branch already checked out by a Pane gets new work as a tab there. */
async function assertBranchHasNoPane(
  services: AppServices,
  repo: Project,
  branch: string,
  pathResolver: PathResolver,
  commandRunner: CommandRunner,
): Promise<void> {
  const pane = (await branchPlace(services, repo, branch, pathResolver, commandRunner))?.pane;
  if (!pane) return;
  throw new RunpaneCodedError(
    `Branch '${branch}' already has Pane "${pane.name}" (${pane.id}). Add this work to it as a new tab: `
      + `runpane panels create --pane ${pane.id} --tool-command "<cmd>" --source agent --no-focus`,
    'ERR_RUNPANE_BRANCH_HAS_PANE',
  );
}

/** An error whose `code` reaches the caller's JSON instead of the generic failure code. */
class RunpaneCodedError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

/** Why a created pane or panel failed: its own error, why its agent was not ready, or that its starting message was not confirmed. */
function createFailure(item: { error?: RunpaneErrorPayload; readiness?: RunpanePaneReadiness; initialInput?: RunpaneInitialInputDeliveryResult }): RunpaneErrorPayload | undefined {
  if (item.error) return item.error;
  if (item.readiness && !item.readiness.ok) {
    return { code: item.readiness.reason?.code ?? (item.readiness.blocked ? 'agent-blocked' : 'readiness-timeout'), message: '' };
  }
  if (!isInitialInputDelivered(item.initialInput, item.readiness)) return { code: 'delivery-unverified', message: '' };
  return undefined;
}

function isPaneCreateItemSuccessful(item: RunpanePaneCreateResultItem): boolean {
  return item.ok && (!item.readiness || item.readiness.ok) && (!('initialInput' in item) || isInitialInputDelivered(item.initialInput, item.readiness));
}

/**
 * `--focus` on a new Pane switches the desktop attached to this host, the way
 * `panes focus` does. Other clients only switch to Panes they create.
 */
function requestHostDesktopFocus(item: { paneId?: string; panelId?: string }): void {
  // Failed items carry no panel, and their Pane may already be rolled back.
  if (!item.paneId || !item.panelId) return;
  const focusEvent: RunpanePaneFocusRequestedEvent = { paneId: item.paneId, panelId: item.panelId };
  // Best effort: the Pane is already created, and a missed switch never undoes it.
  try {
    getPaneEventSink().send('pane:focus-requested', focusEvent);
  } catch (error) {
    console.error('[Runpane] Failed to request host desktop focus:', error);
  }
}

function resolvePaneCreateActivation(
  request: RunpanePaneCreateRequest,
  item: RunpanePaneCreateItem,
): boolean {
  if (request.focus === true) {
    return true;
  }
  if (request.noFocus === true || request.source === 'agent') {
    return false;
  }
  return !('agent' in item.tool);
}

function resolvePanelCreateActivation(
  request: RunpanePanelCreateRequest,
  tool: RunpaneResolvedTool,
): boolean {
  if (request.focus === true) {
    return true;
  }
  if (request.noFocus === true || request.source === 'agent') {
    return false;
  }
  return !tool.agent;
}

/**
 * Restart a stopped terminal panel in place: the same restart the app runs when it shows the
 * panel, so the saved launch command resolves to the agent's resume command. A running panel is
 * left alone.
 */
async function resumeTerminalPanel(
  services: AppServices,
  panel: ToolPanel,
  options: Pick<RunpanePanelResumeRequest, 'waitReady' | 'readyTimeoutMs'>,
): Promise<RunpanePanelResumeResult> {
  const pane = services.sessionManager.getSession(panel.sessionId);
  // Archive marks the Pane before bounded process teardown and worktree removal.
  // Cleanup may still be running or have failed; neither makes it resumable.
  if (pane?.archived) {
    throw new PaneError(
      'ERR_RUNPANE_PANE_ARCHIVED',
      `Pane ${pane.id} is archived, so panel ${panel.id} was not resumed. Nothing was changed.`,
      'Restore the Pane from the Archived list in Pane before resuming its panels.',
    );
  }
  // SAFETY: callers resolveTerminalPanel before reaching this terminal-only action.
  const heldState = panel.state.customState as TerminalPanelState | undefined;
  if (heldState?.updateResumeHold) {
    await panelManager.updatePanel(panel.id, { state: { ...panel.state, customState: { ...heldState, updateResumeHold: undefined, updateResumeId: undefined } } });
    panel = panelManager.getPanel(panel.id) ?? panel;
  }
  // A Session move holds its tabs; only the move starts them again.
  if (heldState?.paused?.by === 'move') throw moveHoldError(panel.id, heldState.paused);
  // An explicit resume is the one start a paused tab accepts.
  if (heldState?.paused) {
    await terminalPanelManager.clearPaused([panel.id]);
    panel = panelManager.getPanel(panel.id) ?? panel;
  }
  const waitIfAsked = async (target: ToolPanel) => options.waitReady ? waitForReadyAgent(target, options.readyTimeoutMs) : undefined;
  if (terminalPanelManager.isTerminalInitialized(panel.id)) {
    // The agent exited back to Pane's shell: run its saved command there again, once for overlapping resumes.
    if (await terminalPanelManager.relaunchIfExited(panel.id)) {
      const relaunched = panelManager.getPanel(panel.id) ?? panel;
      return panelResumeResult(relaunched, 'resumed', resumeMessage(relaunched), await waitIfAsked(relaunched));
    }
    // It may have just been started elsewhere (the app shows the Pane), so still answer --wait-ready.
    return panelResumeResult(panel, 'already-running', 'The panel is already running; nothing was restarted.', await waitIfAsked(panel));
  }

  const customState = isRecord(panel.state.customState) ? panel.state.customState : {};
  const cwd = pane?.worktreePath
    ?? optionalString(customState.cwd)
    ?? process.cwd();
  // initializeTerminal also checks the old process tree: absence from the live
  // PTY map alone does not prove that bounded teardown finished killing it.
  await terminalPanelManager.initializeTerminal(panel, cwd, sessionWslContext(services, panel.sessionId));
  const resumed = panelManager.getPanel(panel.id) ?? panel;
  return panelResumeResult(resumed, 'resumed', resumeMessage(resumed), await waitIfAsked(resumed));
}

function parsePauseTarget(value: PaneCommandValue, key: 'panelId' | 'paneId' | 'sessionId', label: string): string {
  const id = isRecord(value) ? optionalString(value[key])?.trim() : undefined;
  if (!id) throw new Error(`${label} request must include ${key}`);
  return id;
}

function pauseActionMetrics(result: RunpanePauseResult) {
  return { ok: result.ok, resultCount: result.panelIds.length };
}

function pauseScopeLabel(scope: RunpanePauseScope): string {
  if (scope.kind === 'panel') return `Tab ${panelManager.getPanel(scope.panelId)?.title ?? scope.panelId}`;
  return scope.kind === 'pane' ? `Pane ${scope.paneName}` : `Session ${scope.sessionName}`;
}

function pauseScopeArgument(scope: RunpanePauseScope): string {
  if (scope.kind === 'panel') return `panels resume --panel ${scope.panelId} --yes`;
  return scope.kind === 'pane' ? `panes resume --pane ${scope.paneId} --yes` : `sessions resume --session ${scope.sessionId}`;
}

async function pauseTabs(services: AppServices, scope: RunpanePauseScope, panelIds: string[], chatTabsNotPaused: number, pause: (mark: TerminalPausedMark) => Promise<PauseOutcome>): Promise<RunpanePauseResult> {
  const pane = scope.kind === 'session' ? undefined : services.sessionManager.getSession(scope.paneId);
  if (pane?.archived) {
    throw new PaneError('ERR_RUNPANE_PANE_ARCHIVED', `Pane ${pane.name} is archived, so nothing was paused. Its processes already stopped when it was archived.`, 'Nothing to do; restore it from the Archived list first if you meant to run it.');
  }
  const { paused, failed } = await pause({ at: new Date().toISOString(), by: 'manual' });
  const label = pauseScopeLabel(scope);
  const panel = scope.kind === 'panel' ? panelManager.getPanel(scope.panelId) : undefined;
  const commandTab = panel && commandOf(panel);
  return {
    ok: failed.length === 0,
    action: 'paused',
    scope,
    panelIds: paused,
    unchanged: Math.max(0, panelIds.length - paused.length - failed.length),
    failed,
    chatTabsNotPaused,
    message: `${failed.length > 0 ? `${label}: ${paused.length} tab(s) paused, ${failed.length} could not be paused.`
      : panelIds.length === 0 ? `${label} has no terminal tabs, so nothing was paused.`
      : commandTab ? `${label}'s command ${paused.length > 0 ? 'was stopped' : 'had already ended'}. It does not run again by itself; Run again in the tab starts it.`
      : paused.length === 0 ? `${label} was already paused.` : `${label} is paused: ${paused.length} tab(s) stopped. Resume keeps their conversations.`}${chatTabsNotPausedNote(chatTabsNotPaused)}`,
    nextCommand: commandTab && panel ? panelOutputCommand(panel.id) : `runpane ${pauseScopeArgument(scope)}`,
  };
}

/**
 * Resumes the paused tabs in scope through the same restart `panels resume` runs. Running tabs are left alone.
 * Chat tabs count too: Pause leaves them running, but idle auto-pause pauses them, and the Session then reads
 * as paused, so its Resume must start them again (T-134 QA F-1).
 */
async function resumeTabs(services: AppServices, registry: PaneCommandRegistry, scope: RunpanePauseScope, paneIds: readonly string[]): Promise<RunpanePauseResult> {
  const panelIds = [...terminalPanelIdsOf(paneIds), ...chatPanelIdsOf(paneIds)];
  // Every paused chat restarts, auto-paused or not: today only auto-pause and a move pause one. Revisit if a manual chat pause arrives.
  // Read before resuming: resume clears the marks that record which run scripts Pause stopped.
  const scripts = panesWithStoppedRunScripts(paneIds);
  const paused = panelIds.filter(isPanelPaused);
  const results = await mapWithConcurrency(paused, DEFAULT_RESUME_CONCURRENCY, async (panelId) => {
    try {
      const panel = resolvePanel(panelId);
      if (panel.type === 'chat') await resumeChatTab(panel);
      else await resumeTerminalPanel(services, resolveTerminalPanel(panelId), {});
      return { panelId };
    } catch (error) {
      return { panelId, error: reasonOf(error) };
    }
  });
  const failed = results.flatMap(item => item.error === undefined ? [] : [{ panelId: item.panelId, error: item.error }]);
  const resumed = results.filter(item => item.error === undefined).map(item => item.panelId);
  await restartRunScripts(registry, scripts);
  const label = pauseScopeLabel(scope);
  return {
    ok: failed.length === 0,
    action: 'resumed',
    scope,
    panelIds: resumed,
    unchanged: panelIds.length - paused.length,
    failed,
    message: paused.length === 0 ? `${label} was not paused; nothing was restarted.`
      : failed.length > 0 ? `${label}: ${resumed.length} tab(s) resumed, ${failed.length} could not start.` : `${label} resumed: ${resumed.length} tab(s) restarted (agents in their saved conversations).`,
    nextCommand: scope.kind === 'session' ? `runpane watch --session ${scope.sessionId} --until-event --json`
      : scope.kind === 'pane' ? `runpane panels list --pane ${scope.paneId} --json` : panelWaitCommand(scope.panelId),
  };
}

function isPanelPaused(panelId: string): boolean {
  const panel = panelManager.getPanel(panelId);
  if (panel?.type === 'chat') return !!decodeChatPanelState(panel.state.customState)?.paused;
  return !!panel && !!pausedMarkOf(panel);
}

function panelResumeResult(
  panel: ToolPanel,
  action: RunpanePanelResumeResult['action'],
  message: string,
  readiness?: RunpanePaneReadiness,
): RunpanePanelResumeResult {
  const summary = panelToSummary(panel);
  return {
    ok: readiness?.ok ?? true,
    panelId: panel.id,
    paneId: panel.sessionId,
    action,
    message,
    agentType: summary.agentType,
    agentSessionId: summary.resumeId,
    panel: summary,
    readiness,
    nextCommand: readiness?.nextCommand ?? (action === 'resumed' ? panelWaitCommand(panel.id) : panelScreenCommand(panel.id)),
  };
}

function resumeMessage(panel: ToolPanel): string {
  const customState = isRecord(panel.state.customState) ? panel.state.customState : {};
  const initialCommand = optionalString(customState.initialCommand);
  if (!initialCommand) return 'Started a new shell in the panel.';
  const { resumeId, resumeSource } = panelResumeSummary(customState, initialCommand);
  if (!resumeId) return "Relaunched the panel's command.";
  return resumeSource === 'agent-farm'
    ? `Relaunched the panel's Agent Farm command with --resume ${resumeId}.`
    : `Relaunched the panel's agent, resuming conversation ${resumeId}.`;
}

/** Waits until the agent of a terminal or chat tab can take a message. A chat in a turn is not ready, and queues what it is sent. */
async function waitForReadyAgent(panel: ToolPanel, timeoutMs = DEFAULT_PANEL_WAIT_TIMEOUT_MS): Promise<RunpanePaneReadiness> {
  const request: RunpanePanelWaitRequest = { panelId: panel.id, condition: 'ready', timeoutMs, intervalMs: DEFAULT_PANEL_WAIT_INTERVAL_MS };
  if (panel.type !== 'chat') return toPaneReadiness(await waitForPanel(panel, request));
  const readiness = toPaneReadiness(await waitForChatTab(getChatTabManager(), panel, request));
  if (!readiness.ok && !readiness.blocked && readiness.state.running) {
    readiness.reason = { code: 'agent-not-ready', message: `The chat tab's agent was still working after ${timeoutMs / 1000} seconds. It queues a message sent now.` };
  }
  return readiness;
}

function toPaneReadiness(result: RunpanePanelWaitResult): RunpanePaneReadiness {
  return {
    ok: result.ok,
    condition: result.condition,
    matched: result.matched,
    timedOut: result.timedOut,
    elapsedMs: result.elapsedMs,
    state: result.state,
    blocked: result.blocked,
    reason: result.reason,
    nextCommand: result.nextCommand,
  };
}

async function mapSequentially<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  for (let index = 0; index < items.length; index++) {
    results[index] = await worker(items[index], index);
  }

  return results;
}

/** `panels create --chat` / `--agent-farm`: a chat tab whose first prompt is the initial input. */
async function createRunpaneChatTab(services: AppServices, paneId: string, request: RunpanePanelCreateRequest, chat: RunpaneChatTabSpec): Promise<RunpanePanelCreateResult> {
  const activate = request.focus === true || (request.noFocus !== true && request.source !== 'agent');
  const ask = chat.agent && agentConfig(chat.agent)?.chat?.askMode;
  const mode = ask && (chat.mode === 'ask' || chat.mode === 'default') ? ask.mode : chat.mode;
  const initialChoices = { ...(mode && { mode }), ...(chat.model && { model: chat.model }), ...(chat.effort && { effort: chat.effort }) };
  const settingsAsked = chat.fullAccess === true || Object.keys(initialChoices).length > 0;
  // A profile sets its agent's permissions, model and effort itself; refused before a tab exists.
  if (chat.profile && settingsAsked) {
    throw new PaneError('ERR_RUNPANE_CHAT_SETTINGS_PROFILE', `The Agent Farm profile ${chat.profile} sets its own permissions, model and effort, so --full-access, --mode, --model and --effort do not apply to it. No tab was created and nothing was sent.`, 'Leave those flags out, or open the agent on its own with --chat --agent <id>.');
  }
  const created = await createChatTab(services, {
    sessionId: paneId, agent: chat.agent, title: chat.title, initialInput: chat.initialInput, initialChoices, activate,
    launch: chat.profile ? { kind: 'profile', profile: chat.profile, args: chat.args, parent: chat.parent } : chat.fullAccess ? { kind: 'agent', fullAccess: true } : { kind: 'agent' },
  }, panelOpener(request.source, request.callerPanelId));
  const manager = getChatTabManager();
  const expected = shouldExpectReport(request, Boolean(chat.initialInput)) ? services.expectedReportTracker?.arm(created.panelId, new Date().toISOString(), true) : undefined;
  // Asked-for settings are reported as applied or not, so the call waits for the start that applies them.
  if (request.waitReady || settingsAsked) {
    const deadline = Date.now() + (request.readyTimeoutMs ?? 30_000);
    while (Date.now() < deadline && manager.view(created.panelId, 0, false).status === 'starting') await new Promise(resolve => setTimeout(resolve, 100));
  }
  const view = manager.view(created.panelId, 0, false);
  if (expected && chat.initialInput) services.expectedReportTracker?.delivered(created.panelId);
  const panel = panelManager.getPanel(created.panelId);
  return {
    ok: view.status !== 'stopped', paneId, panelId: created.panelId, title: panel?.title ?? chat.title ?? view.agent,
    active: activate, focused: activate,
    tool: { title: panel?.title ?? view.agent, command: chat.profile ? `agent-farm ${chat.profile} (chat)` : `${view.agent} (chat)`, agent: isConfiguredAgent(view.agent) ? view.agent : undefined },
    expectedReport: services.expectedReportTracker?.expectation(created.panelId),
    ...(settingsAsked && chatSettingsResult(manager, created.panelId, view, chat.fullAccess === true, Boolean(chat.initialInput))),
    // A stopped tab says why in `panels wait` (blocked.message) and restarts with `panels resume`.
    nextCommand: view.status === 'stopped' ? `runpane panels wait --panel ${created.panelId} --json` : chat.initialInput ? `runpane panels wait --panel ${created.panelId} --for idle --json` : `runpane panels submit --panel ${created.panelId} --text "<message>" --json`,
  };
}

/**
 * What became of the settings `panels create --chat` asked for. A started tab has them all: its start
 * sets full access and each choice before the first prompt, and stops with the prompt unsent when one fails.
 * Only full access that the agent does not allow here is left out instead, and said: the prompt is sent then.
 */
function chatSettingsResult(manager: Pick<ChatTabManager, 'composerSettings'>, panelId: string, view: Pick<ChatTabView, 'status' | 'problem' | 'agent'>, fullAccessAsked: boolean, hasPrompt: boolean): Pick<RunpanePanelCreateResult, 'fullAccess' | 'chat'> {
  const started = view.status !== 'starting' && view.status !== 'stopped';
  const { mode, model, effort } = manager.composerSettings(panelId);
  const shown = { ...(mode && { mode }), ...(model && { model }), ...(effort && { effort }) };
  // An agent that does not allow full access here starts without it (ChatTabManager's start).
  const fullAccessMode = agentConfig(view.agent)?.chat?.fullAccess?.mode;
  const refused = fullAccessAsked && started && fullAccessMode !== undefined && mode !== undefined && mode !== fullAccessMode;
  const fullAccess = fullAccessAsked ? { requested: true as const, applied: started && !refused } : undefined;
  const reason = refused ? `The agent does not allow full access on this computer, so it started in mode "${mode}".${hasPrompt ? ' The first prompt was sent.' : ''}`
    : started ? undefined
    : view.status === 'stopped' ? `${view.problem?.message ?? 'The chat tab stopped while starting.'} The settings were not applied and the first prompt was not sent.`
    : 'The chat tab is still starting. Pane applies the settings before it sends the first prompt; panels list shows them once it has.';
  return { ...(fullAccess && { fullAccess }), chat: { ...(fullAccess && { fullAccess }), ...(started && shown), ...(reason && { reason }) } };
}

/** An agent tab: a terminal panel or a chat tab. */
function resolveAgentPanel(panelId: string): ToolPanel {
  const panel = resolvePanel(panelId);
  if (panel.type !== 'terminal' && panel.type !== 'chat') {
    throw new Error(`Panel ${panel.id} is a ${panel.type} panel, not a terminal or chat tab`);
  }
  return panel;
}

/** A chat tab restarts its agent and loads the same conversation; there is no terminal to relaunch. */
async function resumeChatTab(panel: ToolPanel): Promise<RunpanePanelResumeResult> {
  // A Session move holds its tabs; only the move starts them again. Refused before anything changes, so the tab keeps saying so.
  const held = decodeChatPanelState(panel.state.customState)?.paused;
  if (held?.by === 'move') throw moveHoldError(panel.id, held);
  const manager = getChatTabManager();
  const before = manager.view(panel.id, 0, false);
  if (manager.isRunning(panel.id) && before.status !== 'stopped') {
    return { ok: true, panelId: panel.id, paneId: panel.sessionId, action: 'already-running', message: 'The chat tab\'s agent is already running.', agentType: isConfiguredAgent(before.agent) ? before.agent : undefined, panel: panelToSummary(panel), nextCommand: `runpane panels wait --panel ${panel.id} --for idle --json` };
  }
  await (before.status === 'stopped' ? manager.restart(panel.id) : manager.ensure(panel.id));
  const after = manager.view(panel.id, 0, false);
  if (after.status === 'stopped') {
    throw new PaneError('CHAT_RESUME_FAILED', `Chat tab ${panel.id} did not start: ${after.problem?.message ?? 'its agent stopped'}.`, after.problem?.next ?? `Open the chat tab and press Restart, or run \`runpane panels resume --panel ${panel.id}\` again.`);
  }
  return {
    ok: true, panelId: panel.id, paneId: panel.sessionId, action: 'resumed', agentType: isConfiguredAgent(after.agent) ? after.agent : undefined,
    message: 'The chat tab\'s agent started again and loaded its conversation.',
    panel: panelToSummary(panelManager.getPanel(panel.id) ?? panel), nextCommand: `runpane panels wait --panel ${panel.id} --for idle --json`,
  };
}

function resolveTerminalPanel(panelId: string): ToolPanel {
  const panel = resolvePanel(panelId);
  if (panel.type !== 'terminal') {
    throw new Error(`Panel ${panel.id} is a ${panel.type} panel, not a terminal panel`);
  }
  return panel;
}

function wrapperMissingComposer(panel: ToolPanel, screen: RunpanePanelScreenResult, expected = screen.state.agentType): boolean {
  if (!isWrappedLaunch(panel)) return false;
  if (!screen.state.running || terminalPanelManager.getForegroundProcess(panel.id)?.isShell || expected !== screen.state.agentType) return true;
  return !screen.composer.isPresent && (!screen.state.isCliReady || !showsTypedComposer(screen, expected));
}

function wrapperConfirmsDelivery(panel: ToolPanel, screen: RunpanePanelScreenResult, expected: RunpaneAgentId | undefined): boolean {
  return !isWrappedLaunch(panel) || (screen.state.agentType === expected && screen.composer.isPresent && !screen.composer.hasUndeliveredText);
}

/** With `cached`, reads the screen as last drawn, without waiting for output still being drawn. */
async function buildPanelScreenResult(panel: ToolPanel, limit: number, cached = false): Promise<RunpanePanelScreenResult> {
  if (!cached) await terminalPanelManager.waitForTerminalState(panel.id);
  const liveSnapshot = terminalPanelManager.getTerminalSnapshot(panel.id);
  const customState = getTerminalCustomState(panel);
  const state = panelStateSummary(panel, liveSnapshot, customState, !cached && await terminalPanelManager.hasLaunchCommandExited(panel.id));
  const persisted = liveSnapshot ? null : panelDatabase.getPanelBuffers(panel.id);
  const { source, rawText } = selectPanelScreenText(liveSnapshot, customState, persisted);
  const bounded = boundSanitizedLines(rawText, limit);
  let composerAgentType = state.agentType ?? detectAgentFromScreen(bounded.text);
  // A submit can beat the status poll that confirms a wrapper's agent. Only
  // a live signature can authorize input, even if the declared agent recognizes a bare prompt.
  if (isWrappedLaunch(panel)) {
    composerAgentType = liveSnapshot && state.running
      ? wrappedComposerAgent(liveSnapshot, terminalPanelManager.getForegroundProcess(panel.id)) : undefined;
    if (composerAgentType) state.agentType = composerAgentType;
    else state.isCliReady = false;
  }
  // The live viewport split into typed and ghost (placeholder, suggestion) cells.
  const composer = detectAgentComposer(bounded.text, composerAgentType, liveSnapshot
    ? {
      typedText: terminalPanelManager.getInputScreenText(panel.id),
      ghostText: terminalPanelManager.getGhostScreenText(panel.id),
    }
    : {});

  return {
    ok: true,
    panelId: panel.id,
    paneId: panel.sessionId,
    source,
    limit,
    returnedLineCount: bounded.returnedLineCount,
    hasMore: bounded.hasMore,
    text: bounded.text,
    state,
    command: commandState(panel),
    composer,
    nextCommand: !state.running
      ? commandOf(panel) ? panelOutputCommand(panel.id) : panelResumeCommand(panel.id)
      : bounded.hasMore ? panelOutputCommand(panel.id) : panelWaitCommand(panel.id),
  };
}

/**
 * How a `runpane run` tab's command stands, with a command lost to a crash read as `unknown` before
 * anything has saved that. Undefined for every other tab.
 */
function commandState(panel: ToolPanel): RunpaneCommandState | undefined {
  const command = commandOf(panelManager.getPanel(panel.id) ?? panel);
  if (!command) return undefined;
  const { startedAt, finishedAt, outcome, exitCode, signal } = command;
  if (!finishedAt && terminalPanelManager.isCommandLive(panel.id)) return { state: 'running', startedAt };
  const state = outcome ?? (startedAt ? 'unknown' : 'failed-to-start');
  return { state, exitCode, signal, startedAt, finishedAt, reason: commandEndReason({ ...command, outcome: state }) };
}

function requireCommandState(panelId: string): RunpaneCommandState {
  const state = commandState(resolvePanel(panelId));
  if (!state) throw new PaneError('ERR_PANEL_NO_COMMAND', `Tab ${panelId} has no command.`, 'Run one in a new tab with `runpane run -- <command>`.');
  return state;
}

/**
 * Waits until a `runpane run` tab's command has ended, or any other tab's terminal has stopped. A
 * command is waited for by its run: the one named in the request, else the one there at the start.
 */
async function waitForPanelExit(panel: ToolPanel, request: RunpanePanelWaitRequest): Promise<RunpanePanelWaitResult> {
  const began = Date.now();
  const timeoutMs = request.timeoutMs ?? DEFAULT_PANEL_WAIT_TIMEOUT_MS;
  const intervalMs = request.intervalMs ?? DEFAULT_PANEL_EXIT_INTERVAL_MS;
  const abandoned = paneCommandSignal();
  const run = request.startedAt ?? commandState(panel)?.startedAt;
  while (true) {
    if (abandoned?.aborted) throw new PaneError('ERR_RUNPANE_WAIT_ABANDONED', `Nobody is waiting for panel ${panel.id} any more.`, `Wait again with \`${panelWaitCommand(panel.id, 'exit')}\`.`);
    // Throws once the tab is closed.
    const current = resolvePanel(panel.id);
    const command = commandState(current);
    const runAgain = command !== undefined && command.startedAt !== run;
    const matched = runAgain || (command ? command.state !== 'running' : !terminalPanelManager.isTerminalInitialized(panel.id));
    const remainingMs = timeoutMs - (Date.now() - began);
    if (matched || remainingMs <= 0) {
      // Out of time: a screen still being drawn must not hold the answer back.
      const screen = await buildPanelScreenResult(current, DEFAULT_PANEL_SCREEN_LIMIT, !matched);
      return {
        ok: matched,
        panelId: panel.id,
        paneId: panel.sessionId,
        condition: 'exit',
        matched,
        timedOut: !matched,
        elapsedMs: Date.now() - began,
        state: screen.state,
        command: runAgain ? { state: 'unknown', startedAt: run, reason: 'Its tab has run the command again since, which replaced how this run ended.' } : command,
        output: command && !runAgain && request.outputLimit ? await commandRunOutput(current, run, request.outputLimit, matched, screen.text) : undefined,
        screen: { source: screen.source, text: screen.text, hasMore: screen.hasMore },
        nextCommand: matched ? panelOutputCommand(panel.id) : panelWaitCommand(panel.id, 'exit'),
      };
    }
    await sleep(Math.min(intervalMs, remainingMs));
  }
}

/** The last lines of one run. A run still going answers from the screen when its output is slow to draw. */
async function commandRunOutput(panel: ToolPanel, run: string | undefined, limit: number, ended: boolean, screenText: string): Promise<{ text: string; hasMore: boolean }> {
  const read = panelScrollbackOutput(panel, limit);
  const output = ended ? await read : await Promise.race([read, sleep(TIMED_OUT_OUTPUT_MS).then(() => ({ text: screenText, hasMore: true }))]);
  // Run again started meanwhile, so what was read may be the new run's.
  if (commandState(panel)?.startedAt !== run) return { text: '', hasMore: true };
  return { text: output?.text ?? '', hasMore: output?.hasMore ?? terminalPanelManager.isCommandOutputTruncated(panel.id) };
}

function panelStateSummary(
  panel: ToolPanel,
  snapshot: TerminalPanelSnapshot | null,
  customState: TerminalPanelState = getTerminalCustomState(panel),
  launchExited = false,
): RunpanePanelStateSummary {
  const customAgentType = optionalAgentId(customState.agentType);
  const hasLiveTerminal = Boolean(snapshot || terminalPanelManager.isTerminalInitialized(panel.id));

  return {
    initialized: hasLiveTerminal,
    // Its shell is alive, but the command it launched has exited: stopped, so `panels resume` relaunches it.
    running: hasLiveTerminal && !launchExited,
    isAlternateScreen: snapshot?.isAlternateScreen ?? customState.isAlternateScreen,
    activityStatus: snapshot?.activityStatus,
    isCliReady: snapshot?.isCliReady ?? (hasLiveTerminal ? customState.isCliReady : undefined),
    isCliPanel: snapshot?.isCliPanel ?? customState.isCliPanel,
    agentType: snapshot?.agentType ?? customAgentType,
    lastActivity: snapshot?.lastActivityTime ?? customState.lastActivityTime ?? toIsoString(panel.metadata.lastActiveAt),
  };
}

function getTerminalCustomState(panel: ToolPanel): TerminalPanelState {
  try {
    return decodeBoundary(panel.state.customState, boundary.object({
      isAlternateScreen: boundary.optional(boundary.boolean),
      // The emulator's laid-out text, preferred by selectPanelScreenText over
      // the raw buffers. Leaving it out of this schema silently drops it and
      // sends every stopped panel back to the ANSI-stripped byte log.
      screenText: boundary.optional(boundary.string),
      agentType: boundary.optional(boundary.enumeration(...RUNPANE_CONTRACT.enums.agents)),
      isCliReady: boundary.optional(boundary.boolean),
      isCliPanel: boundary.optional(boundary.boolean),
      lastActivityTime: boundary.optional(boundary.string),
    }));
  } catch {
    return {};
  }
}

async function waitForPanel(panel: ToolPanel, request: RunpanePanelWaitRequest): Promise<RunpanePanelWaitResult> {
  const { condition: asked } = request;
  if (asked === 'exit') return waitForPanelExit(panel, request);
  const startedAt = Date.now();
  const timeoutMs = request.timeoutMs ?? DEFAULT_PANEL_WAIT_TIMEOUT_MS;
  const intervalMs = request.intervalMs ?? DEFAULT_PANEL_WAIT_INTERVAL_MS;
  let lastScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
  let condition = asked ?? defaultWaitCondition(lastScreen.state);
  let requiresFirstEvaluation = true;
  let readyCandidate = false;
  const launched = Boolean(panelLaunchCommand(panel));

  while (requiresFirstEvaluation || Date.now() - startedAt <= timeoutMs) {
    requiresFirstEvaluation = false;
    lastScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
    condition = asked ?? defaultWaitCondition(lastScreen.state);
    // A stopped panel's saved screen can show an old prompt; it is not a live blocker.
    const blocked = lastScreen.state.running
      ? detectPanelBlocker(lastScreen.text, lastScreen.state.agentType, panel.id)
      : undefined;
    const matched = isWaitConditionMatched(condition, lastScreen, request.contains, blocked, launched);

    // Codex briefly paints a usable-looking composer before its first-run menu.
    // Confirm CLI readiness on the next poll instead of accepting that boot frame.
    const requiresConfirmation = condition === 'ready' && lastScreen.state.isCliPanel;
    if (matched && (!requiresConfirmation || readyCandidate)) {
      return panelWaitResult(panel, condition, true, false, startedAt, lastScreen);
    }
    readyCandidate = matched;
    if (blocked && condition !== 'text') {
      return panelWaitResult(panel, condition, false, false, startedAt, lastScreen, blocked);
    }
    if (condition === 'ready' && launched && await terminalPanelManager.hasLaunchCommandExited(panel.id)) {
      return panelWaitResult(panel, condition, false, false, startedAt, lastScreen, undefined, commandExitedReason(panel, lastScreen));
    }
    // Give a lazy start a moment, then report a panel that is not running instead of timing out.
    if (
      (condition === 'ready' || condition === 'idle') &&
      !lastScreen.state.running &&
      Date.now() - startedAt >= STOPPED_PANEL_WAIT_GRACE_MS
    ) {
      return panelWaitResult(panel, condition, false, false, startedAt, lastScreen);
    }

    const remainingMs = timeoutMs - (Date.now() - startedAt);
    if (remainingMs <= 0) break;
    await sleep(Math.min(intervalMs, Math.max(1, timeoutMs / 2), remainingMs));
  }

  const reason = condition === 'ready' && launched ? readinessTimeoutReason(lastScreen.state, timeoutMs) : undefined;
  return panelWaitResult(panel, condition, false, true, startedAt, lastScreen, undefined, reason);
}

function commandExitedReason(panel: ToolPanel, screen: RunpanePanelScreenResult): RunpaneReadinessReason {
  const cols = terminalPanelManager.getTerminalSnapshot(panel.id)?.cols;
  const errorLine = lastLaunchErrorLine(screen.text, panelLaunchCommand(panel), cols);
  const said = errorLine ? ` It printed: "${errorLine}".` : '';
  if (!screen.state.agentType) {
    return {
      code: 'command-exited',
      message: `The launch command exited back to the shell without starting a supported agent, so the panel will not become ready.${said} `
        + 'Nothing was sent to it. Check the command on screen, or pass --agent if it runs an agent Pane should recognise.',
    };
  }
  return {
    code: 'command-exited',
    message: `The ${configuredAgent(screen.state.agentType).title} command exited back to the shell, so the panel will not become ready.${said} `
      + `Nothing was sent to it. Fix what it reported, then run \`${panelResumeCommand(panel.id)}\` to launch it again.`,
  };
}

const ERROR_LINE_LIMIT = 300;
const ERROR_LINE = /\b(?:error|fatal|failed|exception)\b/iu;

/**
 * The last line that reads as an error between the launch command's echo and
 * the shell prompt it exited to, such as Agent Farm's `error: ...`. Rows that
 * fill the terminal's `cols` continue on the next row and are joined back.
 */
function lastLaunchErrorLine(screenText: string, launchCommand: string | undefined, cols: number | undefined): string | undefined {
  const rows = screenText.split(/\r?\n/u).filter(row => row.trim());
  // The last row is the shell's prompt. The command's echo names its program as a word of its
  // own; a path inside an error (`.agent-farm/generated/...`) does not end the search.
  const program = launchCommand?.trim().split(/\s+/u)[0];
  for (let index = rows.length - 2; index >= 0; index -= 1) {
    if (program && rows[index].trim().split(/\s+/u).includes(program)) return undefined;
    if (!ERROR_LINE.test(rows[index])) continue;
    let line = rows[index];
    for (let next = index + 1; cols && [...rows[next - 1]].length >= cols && next < rows.length - 1; next += 1) {
      line += rows[next];
    }
    line = line.trim();
    return line.length > ERROR_LINE_LIMIT ? `${line.slice(0, ERROR_LINE_LIMIT)}…` : line;
  }
  return undefined;
}

/** The command a terminal panel launched in its shell, if it launched one. */
function panelLaunchCommand(panel: ToolPanel): string | undefined {
  const customState = (panelManager.getPanel(panel.id) ?? panel).state.customState;
  return isRecord(customState) ? optionalString(customState.initialCommand) : undefined;
}

function readinessTimeoutReason(state: RunpanePanelStateSummary, timeoutMs: number): RunpaneReadinessReason {
  const seconds = Math.round(timeoutMs / 100) / 10;
  if (!state.agentType) {
    return {
      code: 'no-agent-detected',
      message: `The command showed no supported agent within ${seconds} s, so it is not ready and nothing was sent to it. `
        + 'Check the screen for a prompt it is waiting on, wait longer with --ready-timeout-ms, or pass --agent if it runs an agent Pane should recognise.',
    };
  }
  return {
    code: 'agent-not-ready',
    message: `Pane detected ${configuredAgent(state.agentType).title}, but its input box was not ready within ${seconds} s. `
      + 'Check the screen, then wait again.',
  };
}

function defaultWaitCondition(state: RunpanePanelStateSummary): 'ready' | 'idle' {
  return state.isCliPanel ? 'ready' : 'idle';
}

/**
 * `ready` for a launched command means an identified agent at its own input
 * box: declared, or detected from the command, process or screen. A plain
 * shell with no launch command is ready once it exists.
 */
function isWaitConditionMatched(
  condition: Exclude<RunpanePanelWaitCondition, 'exit'>,
  screen: RunpanePanelScreenResult,
  contains: string | undefined,
  blocked: RunpanePanelBlockedState | undefined,
  launched: boolean,
): boolean {
  switch (condition) {
    case 'initialized':
      return screen.state.initialized;
    case 'ready':
      // Not `initialized`: a launch that exited back to its live shell is stopped, whatever its last frame shows.
      if (blocked || !screen.state.running) return false;
      if (!screen.state.isCliPanel && !launched) return true;
      if (!screen.state.agentType) return false;
      if (screen.state.agentType === 'codex' && !hasConfiguredCodexScreen(screen.text)) return false;
      // An agent that is typed its starting message can draw a trust prompt or startup frames before its input box.
      if (typesStartingMessage(screen.state.agentType)
        && detectAgentState(getManifestForAgent(screen.state.agentType), { screen: screen.text, oscTitle: '', oscProgress: '' }).visibleIdle !== true) return false;
      // A composer alone is enough for Claude; Codex also has a provisional one.
      return screen.state.isCliReady === true
        && (screen.composer.isPresent || (screen.state.agentType !== 'claude' && screen.state.agentType !== 'codex'));
    case 'idle':
      // Like `ready`: an idle shell left behind by an exited launch is a stopped panel, not an idle agent.
      return screen.state.running && screen.state.activityStatus === 'idle';
    case 'text':
      return Boolean(contains && screen.text.includes(contains));
  }
}

function panelWaitResult(
  panel: ToolPanel,
  condition: RunpanePanelWaitCondition,
  matched: boolean,
  timedOut: boolean,
  startedAt: number,
  screen: RunpanePanelScreenResult,
  blocked?: RunpanePanelBlockedState,
  reason?: RunpaneReadinessReason,
): RunpanePanelWaitResult {
  const stopped = !matched && condition !== 'text' && !screen.state.running;
  return {
    ok: matched && !timedOut && !blocked && !reason,
    panelId: panel.id,
    paneId: panel.sessionId,
    condition,
    matched,
    timedOut,
    elapsedMs: Date.now() - startedAt,
    state: screen.state,
    blocked,
    reason,
    stopped: stopped ? true : undefined,
    command: commandState(panel),
    screen: {
      source: screen.source,
      text: screen.text,
      hasMore: screen.hasMore,
    },
    nextCommand: blocked?.suggestedCommand ?? (matched || reason
      ? panelScreenCommand(panel.id)
      : stopped ? commandOf(panel) ? panelOutputCommand(panel.id) : panelResumeCommand(panel.id) : panelWaitCommand(panel.id, condition)),
  };
}

function detectPanelBlocker(
  text: string,
  agentType: RunpaneAgentId | undefined,
  panelId: string,
): RunpanePanelBlockedState | undefined {
  if (!text) return undefined;
  // Pane answers Claude's folder trust for a Session's own folder itself.
  if (terminalPanelManager.answersTrustPrompt(panelId, text)) return undefined;

  const daemonChoice = text.match(/^\s*[›❯>]?\s*(\d+)\.\s*Run without daemon this time/im);
  if (daemonChoice && /cannot use the background server|background server has incompatible/i.test(text)) {
    return {
      kind: 'first-run-dialog',
      message: text.trim(),
      suggestedCommand: `runpane panels input --panel ${panelId} --keys ${daemonChoice[1]},enter --yes --json`,
    };
  }
  const trustChoice = text.match(/^\s*([›❯>])?\s*(?:(\d+)\.\s*)?(?:Trust and continue|Yes, I trust this (?:folder|repository))\s*$/im);
  if (trustChoice && /(?:trust this (?:folder|repository)|folder access|quick safety check)/i.test(text)) {
    // Claude's unnumbered menu defaults to No. Never suggest Enter on that option.
    const keys = trustChoice[2] ? `${trustChoice[2]},enter`
      : trustChoice[1] ? 'enter'
      : /^[ \t]*[›❯>][ \t]*No, exit[ \t]*$/im.test(text) ? 'down,enter' : undefined;
    return {
      kind: 'first-run-dialog',
      message: text.trim(),
      suggestedCommand: keys
        ? `runpane panels input --panel ${panelId} --keys ${keys} --yes --json`
        : panelScreenCommand(panelId),
    };
  }

  // Agent Farm asks on stderr before it starts the agent; trust is the person's call.
  if (/Trust this repository workspace\?\s*\[y\/N\]\s*$/i.test(lastNonEmptyLine(text))) {
    return {
      kind: 'first-run-dialog',
      message: `${promptExcerpt(text)}\n\nAgent Farm is waiting for approval of this repository's workspace file, so the agent has not started. `
        + 'Pane does not answer trust prompts. Review the workspace above, then answer in the panel, or approve it with '
        + '`agent-farm workspace trust` in the Pane\'s worktree.',
      suggestedCommand: panelScreenCommand(panelId),
    };
  }

  if (showsCodexSecurityBanner(text, agentType)) {
    // Quote the banner itself, not the composer under it.
    const banner = text.slice(text.search(/^.*Set up security/im)).split(/(?<=esc to dismiss.*)\n/i)[0] ?? text;
    return {
      kind: 'agent-prompt',
      message: promptExcerpt(banner),
      suggestedCommand: `runpane panels input --panel ${panelId} --keys escape --yes --json`,
    };
  }

  if (
    (agentType === 'codex' || /codex/i.test(text)) &&
    /update available/i.test(text) &&
    (/skip/i.test(text) || /npm install -g @openai\/codex/i.test(text))
  ) {
    return {
      kind: 'codex-update',
      message: 'Codex is showing an update prompt instead of accepting the task prompt.',
      suggestedCommand: `runpane panels submit --panel ${panelId} --text "2" --yes --json`,
    };
  }

  // Scan the current screen as well as reading the published status, which lags it by up to one poll.
  const screenBlocked = detectAgentState(getManifestForAgent(agentType), { screen: text, oscTitle: '', oscProgress: '' })
    .state === 'blocked';
  // Before a declared agent is on screen, its wrapper or the shell may be asking: read that with the generic rules.
  const preAgentBlocked = agentType !== undefined
    && !detectAgentFromScreen(text)
    && !detectAgentComposer(text, agentType).isPresent
    && detectAgentState(getManifestForAgent(undefined), { screen: text, oscTitle: '', oscProgress: '' }).state === 'blocked';
  if (/press enter to continue/i.test(text) || screenBlocked || preAgentBlocked || terminalPanelManager.getAgentStatus(panelId) === 'blocked') {
    return {
      kind: 'agent-prompt',
      message: `The terminal is waiting at an interactive prompt:\n${promptExcerpt(text)}`,
      suggestedCommand: panelScreenCommand(panelId),
    };
  }

  return undefined;
}

function lastNonEmptyLine(text: string): string {
  return text.split('\n').filter(line => line.trim()).at(-1) ?? '';
}

/** A prompt's own last lines, bounded, so a blocked result says what is being asked. */
function promptExcerpt(text: string): string {
  const lines = text.split('\n').map(line => line.trimEnd());
  while (lines.length > 0 && !lines.at(-1)?.trim()) lines.pop();
  const excerpt = lines.slice(-BLOCKED_PROMPT_LINES).join('\n').trim();
  return excerpt.length > BLOCKED_PROMPT_CHARS ? excerpt.slice(-BLOCKED_PROMPT_CHARS) : excerpt;
}

function ensureSubmitEnter(input: string): string {
  if (input.endsWith('\r\n')) {
    return `${input.slice(0, -2)}\r`;
  }
  if (input.endsWith('\r')) {
    return input;
  }
  if (input.endsWith('\n')) {
    return `${input.slice(0, -1)}\r`;
  }
  return `${input}\r`;
}

interface ComposerSubmit {
  strategy: 'codex-ctrl-enter' | 'enter' | 'tab';
  sequenceName: RunpanePanelSubmitComposerResult['sequenceName'];
  input: string;
}

function resolveComposerSubmit(
  strategy: RunpanePanelSubmitComposerStrategy | undefined,
  agentType: RunpaneAgentId | undefined,
  activityStatus?: string,
): ComposerSubmit {
  if (strategy === 'tab' || ((!strategy || strategy === 'auto') && agentType === 'codex' && activityStatus === 'active')) {
    return { strategy: 'tab', sequenceName: 'tab', input: '\t' };
  }
  if (strategy === 'codex-ctrl-enter') {
    return {
      strategy: 'codex-ctrl-enter',
      sequenceName: 'codex-ctrl-enter-cr',
      input: '\x1b[13;5u\r',
    };
  }

  return {
    strategy: 'enter',
    sequenceName: 'enter-cr',
    input: '\r',
  };
}

/**
 * Press the composer's submit sequence and report where the prompt went.
 * `delivery` names the submitted text for the transcript check; without it,
 * any turn the agent takes after Enter counts (submit-composer does not know
 * what the composer holds).
 */
async function submitComposerForPanel(
  panel: ToolPanel,
  strategy: RunpanePanelSubmitComposerStrategy | undefined,
  delivery: { cwd: string | undefined; text?: string; agentType?: RunpaneAgentId },
  /** Runs right before the submit write; returning false writes nothing and blocks (an agentOnly submit found the shell). */
  beforeDelivery?: () => boolean | void,
  /** Asked right before each Enter; false presses nothing, so a menu that just opened is never answered. */
  mayPressEnter?: () => boolean,
): Promise<RunpanePanelSubmitComposerResult> {
  const beforeScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
  const agentType = screenAgentType(beforeScreen);
  if (wrapperMissingComposer(panel, beforeScreen, delivery.agentType) || (typesStartingMessage(agentType) && !showsTypedComposer(beforeScreen, agentType))) {
    const suggestedCommand = panelScreenCommand(panel.id);
    return {
      ok: false, panelId: panel.id, paneId: panel.sessionId, inputBytes: 0, strategy: 'enter', sequenceName: 'enter-cr',
      verifiedSubmitted: false, sentAt: new Date().toISOString(), nextCommand: suggestedCommand,
      blocked: {
        kind: 'composer-unknown',
        message: `Pane could not find the ${agentLabel(agentType ?? '')} composer in this panel, so it pressed nothing. A prompt, selector or dialog may be open, where Enter would pick an option. Check the screen, or press keys with \`panels input\`.`,
        suggestedCommand,
      },
    };
  }
  let submit = resolveComposerSubmit(strategy, agentType, beforeScreen.state.activityStatus);
  if (mayPressEnter?.() === false) {
    const suggestedCommand = panelScreenCommand(panel.id);
    return {
      ok: false, panelId: panel.id, paneId: panel.sessionId, inputBytes: 0, strategy: submit.strategy, sequenceName: submit.sequenceName,
      verifiedSubmitted: false, sentAt: new Date().toISOString(), nextCommand: suggestedCommand,
      blocked: { kind: 'composer-unknown', message: 'The composer no longer shows just the text Pane typed, so Pane did not press Enter. A prompt or menu may have opened.', suggestedCommand },
    };
  }
  const probeBase = composerDeliveryProbe(panel, delivery.cwd, agentType, delivery.text);
  const probe = probeBase ? { ...probeBase, sentAtMs: Date.now() } : undefined;
  const outputGenerationBeforeSubmit = terminalPanelManager.getOutputGeneration(panel.id);
  if (beforeDelivery?.() === false) {
    const suggestedCommand = panelScreenCommand(panel.id);
    return {
      ok: false, panelId: panel.id, paneId: panel.sessionId, inputBytes: 0, strategy: submit.strategy, sequenceName: submit.sequenceName,
      verifiedSubmitted: false, sentAt: new Date().toISOString(), nextCommand: suggestedCommand,
      blocked: {
        kind: 'agent-prompt',
        message: 'No agent is running in this tab: its shell has the foreground, so Pane pressed nothing. The message was not delivered.',
        suggestedCommand,
      },
    };
  }
  terminalPanelManager.writeProgrammaticInput(panel.id, submit.input);
  let inputBytes = Buffer.byteLength(submit.input, 'utf8');
  let verification = await verifyComposerSubmitted(panel, beforeScreen, outputGenerationBeforeSubmit, probe);

  // The staged text still sitting in the composer proves the first submit was
  // not taken (an agent mid-paste or busy can drop it). Retry once using the
  // current activity state; a busy Codex must still queue with Tab.
  if ((strategy ?? 'auto') === 'auto' && verification.stagedTextVisible
    && !wrapperMissingComposer(panel, verification.latestScreen, agentType) && mayPressEnter?.() !== false) {
    const outputGenerationBeforeRetry = terminalPanelManager.getOutputGeneration(panel.id);
    submit = resolveComposerSubmit('auto', agentType, verification.latestScreen.state.activityStatus);
    terminalPanelManager.writeProgrammaticInput(panel.id, submit.input);
    inputBytes += Buffer.byteLength(submit.input, 'utf8');
    verification = await verifyComposerSubmitted(panel, verification.latestScreen, outputGenerationBeforeRetry, probe);
  }

  // A question that opened after the Enter reads as text left in the input box, and the key suggested for that would answer it.
  const asking = verification.blocked ? askingAgent(panel.id, delivery.text) : undefined;
  if (asking) {
    verification = {
      ...verification, blocked: questionOpenedState(panel.id, asking, true),
      delivery: verification.delivery && { state: 'unknown', evidence: 'screen' },
    };
  }

  return {
    ok: verification.ok,
    panelId: panel.id,
    paneId: panel.sessionId,
    inputBytes,
    strategy: submit.strategy,
    sequenceName: submit.sequenceName,
    verifiedSubmitted: verification.verifiedSubmitted,
    verification: verification.verification,
    delivery: verification.delivery,
    sentAt: new Date().toISOString(),
    blocked: verification.blocked,
    nextCommand: verification.blocked?.suggestedCommand ?? panelWaitCommand(panel.id),
  };
}

async function waitForPanelScreen(
  panel: ToolPanel,
  isReady: (screen: RunpanePanelScreenResult) => boolean,
  timeoutMs = CLAUDE_INPUT_WAIT_TIMEOUT_MS,
): Promise<RunpanePanelScreenResult> {
  const startedAt = Date.now();
  let screen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
  while (!isReady(screen) && Date.now() - startedAt < timeoutMs) {
    await sleep(DEFAULT_COMPOSER_VERIFY_INTERVAL_MS);
    screen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
  }
  return screen;
}

interface StagedComposerText {
  inputBytes: number;
  /** What the composer shows for the staged text: the agent's paste marker, or the text. */
  evidenceText: string;
}

/**
 * Type text into a Claude or Codex composer and wait until it has landed, so
 * the caller's Enter goes as its own write. Long or multi-line text goes as
 * one bracketed paste (when the agent turned bracketed paste on): newlines
 * stay text, and Enter waits for the paste marker or the text, then for the
 * agent to stop drawing (bounded).
 */
async function stageComposerText(
  panel: ToolPanel,
  agentType: 'claude' | 'codex',
  text: string,
): Promise<StagedComposerText> {
  const pasted = isLongPrompt(text) && terminalPanelManager.isBracketedPasteEnabled(panel.id);
  const payload = pasted ? bracketedPaste(text) : text;
  // A short Codex stage waits a fixed delay and reads no output.
  const watchesEcho = agentType === 'claude' || pasted;
  const outputGenerationBeforeStage = watchesEcho ? terminalPanelManager.getOutputGeneration(panel.id) : 0;
  terminalPanelManager.writeProgrammaticInput(panel.id, payload);
  const landed = (screen: RunpanePanelScreenResult) =>
    screen.composer.hasUndeliveredText && panelHasFreshOutputSince(panel.id, outputGenerationBeforeStage);

  let screen: RunpanePanelScreenResult | undefined;
  if (agentType === 'claude') {
    screen = await waitForPanelScreen(panel, landed);
  } else {
    await sleep(CODEX_SUBMIT_STAGE_DELAY_MS);
    if (pasted) screen = await waitForPanelScreen(panel, landed, CODEX_PASTE_ECHO_TIMEOUT_MS);
  }
  if (pasted) {
    await waitForPanelOutputQuiet(panel.id);
    screen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
  }

  return {
    inputBytes: Buffer.byteLength(payload, 'utf8'),
    evidenceText: (pasted && screen ? composerEvidenceText(screen.text) : '') || text,
  };
}

/** Wait until the panel has drawn nothing for a short window, bounded. */
async function waitForPanelOutputQuiet(panelId: string): Promise<void> {
  const startedAt = Date.now();
  while (panelHasOutputWithin(panelId, PASTE_SETTLE_QUIET_MS) && Date.now() - startedAt < PASTE_SETTLE_MAX_MS) {
    await sleep(DEFAULT_COMPOSER_VERIFY_INTERVAL_MS);
  }
}

/**
 * What a composer submit is checked against: the agent's transcript (when
 * Pane can find it) and its queued-message hint on screen.
 */
interface DeliveryProbe {
  agentType: 'claude' | 'codex';
  locator?: TranscriptLocator;
  /** The submitted text; undefined when Pane could not read it, and any turn taken since `sentAtMs` counts. */
  text?: string;
  /** When Pane pressed Enter. */
  sentAtMs: number;
}

interface TranscriptCheck {
  delivery?: RunpaneDelivery;
  /** Whether the panel's transcript exists, so waiting on it can pay off. */
  located: boolean;
}

async function checkTranscriptDelivery(probe: DeliveryProbe): Promise<TranscriptCheck> {
  if (!probe.locator) return { located: false };
  try {
    const lookup = await agentTranscripts.findUserTurnSince(probe.locator, probe.sentAtMs, probe.text);
    return {
      delivery: lookup.state ? { state: lookup.state, evidence: 'transcript' } : undefined,
      located: lookup.file !== undefined,
    };
  } catch {
    return { located: false };
  }
}

/** Poll the transcript until it shows the turn taken or queued, or `timeoutMs` passes. */
async function waitForTranscriptDelivery(probe: DeliveryProbe, timeoutMs: number): Promise<RunpaneDelivery | undefined> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await sleep(TRANSCRIPT_POLL_INTERVAL_MS);
    const check = await checkTranscriptDelivery(probe);
    if (check.delivery) return check.delivery;
  }
  return undefined;
}

/** A delivery probe for a Claude or Codex composer; other panels have none. */
function composerDeliveryProbe(
  panel: ToolPanel,
  cwd: string | undefined,
  agentType: RunpaneAgentId | undefined,
  text: string | undefined,
): Omit<DeliveryProbe, 'sentAtMs'> | undefined {
  if (agentType !== 'claude' && agentType !== 'codex') return undefined;
  return { agentType, locator: panelTranscriptLocator(panel, cwd, agentType), text };
}

/**
 * After Enter, learn where the prompt went. The transcript is read on every
 * poll and settles it (taken or queued); so does the agent's queued-message
 * hint on screen. Otherwise the screen decides: a steadily empty composer is
 * `taken`, text still in it is `in-composer`, and anything else waits on the
 * transcript for the rest of TRANSCRIPT_DELIVERY_TIMEOUT_MS before `unknown`.
 */
async function verifyComposerSubmitted(
  panel: ToolPanel,
  beforeScreen: RunpanePanelScreenResult,
  outputGenerationBeforeSubmit: number,
  probe?: DeliveryProbe,
): Promise<ComposerVerification> {
  const beforeHadComposerPrompt = beforeScreen.composer.hasUndeliveredText || looksLikePendingComposer(beforeScreen.text);
  if (!beforeHadComposerPrompt && !beforeScreen.text.trim() && !probe) {
    return { ok: true, verifiedSubmitted: false, latestScreen: beforeScreen, stagedTextVisible: false };
  }
  const agentType = screenAgentType(beforeScreen);
  const stagedText = composerEvidenceText(beforeScreen.text);
  let latestScreen = beforeScreen;
  let previousPollShowedEmptyComposer = false;
  let transcriptLocated = false;
  let clearedOnScreen = false;
  const startedAt = Date.now();
  const delivered = (delivery: RunpaneDelivery): ComposerVerification => ({
    ok: true,
    verifiedSubmitted: true,
    verification: 'observed',
    latestScreen,
    stagedTextVisible: false,
    delivery: delivery.state === 'queued'
      ? { ...delivery, message: 'The agent sees this only after its current turn ends. Do not resend.' }
      : delivery,
  });

  while (!clearedOnScreen && Date.now() - startedAt <= DEFAULT_COMPOSER_VERIFY_TIMEOUT_MS) {
    await sleep(DEFAULT_COMPOSER_VERIFY_INTERVAL_MS);
    latestScreen = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);

    if (probe) {
      const check = await checkTranscriptDelivery(probe);
      transcriptLocated ||= check.located;
      if (check.delivery) return delivered(check.delivery);
      if (probe.text && screenShowsQueuedMessage(latestScreen.text, probe.agentType, probe.text)) {
        return delivered({ state: 'queued', evidence: 'screen' });
      }
    }

    // Claude always draws its composer box, and repaints (at startup, say)
    // briefly show neither the box nor the prompt; only a steady empty box
    // proves the prompt left it.
    if (agentType === 'claude') {
      const showsEmptyComposer = latestScreen.composer.isPresent && !latestScreen.composer.hasUndeliveredText
        && wrapperConfirmsDelivery(panel, latestScreen, agentType);
      clearedOnScreen = beforeHadComposerPrompt && showsEmptyComposer && previousPollShowedEmptyComposer;
      previousPollShowedEmptyComposer = showsEmptyComposer;
      continue;
    }

    const verdict = assessComposerEvidence({
      beforeText: beforeScreen.text,
      afterText: latestScreen.text,
      stagedText,
      agentType,
    });
    clearedOnScreen = (verdict === 'cleared' && !latestScreen.composer.hasUndeliveredText && panelHasFreshOutputSince(panel.id, outputGenerationBeforeSubmit)) ||
      (beforeHadComposerPrompt && !latestScreen.composer.hasUndeliveredText && !looksLikePendingComposer(latestScreen.text));
    if (clearedOnScreen && !wrapperConfirmsDelivery(panel, latestScreen, agentType)) clearedOnScreen = false;
  }

  if (clearedOnScreen) {
    // The composer emptied; the transcript, once written, says whether the agent took the turn or queued it.
    const confirmed = probe && transcriptLocated
      ? await waitForTranscriptDelivery(probe, TRANSCRIPT_CONFIRM_MS)
      : undefined;
    return delivered(confirmed ?? { state: 'taken', evidence: 'screen' });
  }

  // Claude can take longer to echo staged text than Pane waits, so a held
  // composer after Enter fails even when the earlier screen never showed it.
  const checksHeldComposer = beforeHadComposerPrompt || beforeScreen.state.agentType === 'claude';
  if (checksHeldComposer && (latestScreen.composer.hasUndeliveredText || looksLikePendingComposer(latestScreen.text))) {
    return {
      ok: false,
      verifiedSubmitted: false,
      verification: panelHasFreshOutputSince(panel.id, outputGenerationBeforeSubmit) ? 'unverifiable' : undefined,
      blocked: {
        kind: 'agent-prompt',
        message: 'Pane sent the composer submit sequence, but the prompt still appears to be sitting in the composer.',
        suggestedCommand: latestScreen.state.agentType === 'codex'
          ? `runpane panels input --panel ${panel.id} --keys ${latestScreen.state.activityStatus === 'active' ? 'tab' : 'enter'} --yes --json`
          : panelScreenCommand(panel.id),
      },
      latestScreen,
      stagedTextVisible: latestScreen.composer.hasUndeliveredText,
      delivery: probe ? { state: 'in-composer', evidence: 'screen' } : undefined,
    };
  }

  if (probe && transcriptLocated) {
    const late = await waitForTranscriptDelivery(probe, TRANSCRIPT_DELIVERY_TIMEOUT_MS - (Date.now() - startedAt));
    if (late) return delivered(late);
  }
  const unknown: RunpaneDelivery | undefined = probe ? { state: 'unknown', evidence: 'screen' } : undefined;
  if (panelHasFreshOutputSince(panel.id, outputGenerationBeforeSubmit)) {
    return { ok: true, verifiedSubmitted: false, verification: 'unverifiable', latestScreen, stagedTextVisible: false, delivery: unknown };
  }

  return { ok: true, verifiedSubmitted: false, latestScreen, stagedTextVisible: false, delivery: unknown };
}

interface ComposerVerification {
  ok: boolean;
  /** The agent took or queued the prompt. */
  verifiedSubmitted: boolean;
  verification?: 'observed' | 'unverifiable';
  blocked?: RunpanePanelBlockedState;
  latestScreen: RunpanePanelScreenResult;
  /** The composer still shows held text, so the submit was not taken. */
  stagedTextVisible: boolean;
  /** Present when the submit had a delivery probe (a Claude or Codex composer). */
  delivery?: RunpaneDelivery;
}

/** The panel's agent, or the agent its screen shows before Pane has confirmed it. */
function screenAgentType(screen: RunpanePanelScreenResult): RunpaneAgentId | undefined {
  return screen.state.agentType ?? detectAgentFromScreen(screen.text);
}

/**
 * This agent asks a question or shows a menu. False for a program that is no known agent, and once the shell is back.
 * `typed` is what Pane has just put in the input box, which may quote a question.
 */
function showsAgentQuestion(panelId: string, text: string, agentType: RunpaneAgentId | undefined, typed?: string): boolean {
  return terminalPanelManager.showsQuestion(panelId, { text, agentType }, typed);
}

/** The agent whose question or menu is on this tab's screen right now, if any. `typed` as in showsAgentQuestion. */
function askingAgent(panelId: string, typed?: string): RunpaneAgentId | undefined {
  const now = terminalPanelManager.getTerminalSnapshot(panelId);
  const agentType = now?.agentType ?? detectAgentFromScreen(now?.screenText ?? '');
  return showsAgentQuestion(panelId, now?.screenText ?? '', agentType, typed) ? agentType : undefined;
}

/** A question opened around Pane's Enter. The next step is to look: any key Pane named here would answer the question. */
function questionOpenedState(panelId: string, agentType: RunpaneAgentId | undefined, pressedEnter: boolean): RunpanePanelBlockedState {
  const agent = agentLabel(agentType ?? '');
  return {
    kind: 'agent-prompt', suggestedCommand: panelScreenCommand(panelId),
    message: pressedEnter
      ? `${agent} opened a question or menu after Pane pressed Enter, so Pane can't tell whether it took the message, and pressed nothing more: another Enter would pick the marked option. Check the screen and have the question answered. Send the message again only if the agent did not get it.`
      : `${agent} opened a question or menu while Pane typed the text, so Pane did not press Enter. The text may still be in the input box: check the screen, have the question answered, then send what is left with \`panels submit-composer\`.`,
  };
}

/**
 * One key, which may answer an agent's question. More would press that question's shortcut keys. An approval card's
 * answer (`fromPane`), a message only an agent may get and a replacement (`interrupt`) are never meant for it.
 */
function isOneKey(request: RunpanePanelSubmitRequest): boolean {
  return [...request.input.trim()].length <= 1 && !request.asFilePointer && !request.fromPane && !request.agentOnly && !request.interrupt;
}

/**
 * Presses one key in an agent's question. Most take it at once. Enter follows only where the key moved the marker
 * to another option of the same question, so it never picks one the key did not name, and never answers the next question.
 */
async function answerWithKey(panel: ToolPanel, key: string, before: RunpanePanelScreenResult): Promise<RunpanePanelSubmitResult> {
  terminalPanelManager.writeProgrammaticInput(panel.id, key);
  await waitForPanelScreen(panel, screen => screen.text !== before.text, KEY_REACTION_TIMEOUT_MS);
  await waitForPanelOutputQuiet(panel.id);
  const after = await buildPanelScreenResult(panel, DEFAULT_PANEL_SCREEN_LIMIT);
  const taken = after.text !== before.text;
  const withoutMarker = (text: string) => text.replace(/[›❯→>]/gu, ' ').replace(/\s+/gu, ' ');
  const stillAsks = taken && showsAgentQuestion(panel.id, after.text, screenAgentType(after));
  const confirms = stillAsks && withoutMarker(after.text) === withoutMarker(before.text);
  if (confirms) terminalPanelManager.writeProgrammaticInput(panel.id, '\r');
  return {
    ok: taken, panelId: panel.id, paneId: panel.sessionId, inputBytes: Buffer.byteLength(key, 'utf8') + (confirms ? 1 : 0),
    enter: 'cr', sequenceName: 'enter-cr', verifiedSubmitted: false, sentAt: new Date().toISOString(),
    // Not in `warnings`: an installed runpane refuses a result with a warning code it doesn't know.
    delivery: stillAsks && !confirms ? {
      state: 'unknown', evidence: 'screen',
      message: `A question is still open after Pane pressed ${key}: the next one, or the same one still waiting for an answer. Look at the screen before you press anything else.`,
    } : undefined,
    blocked: taken ? undefined : {
      kind: 'agent-prompt', suggestedCommand: panelScreenCommand(panel.id),
      message: `Pane pressed ${key} in the agent's question, and nothing on the screen changed. Pane did not press Enter, which would pick the marked option. Check the screen, then answer with \`panels input --keys\`.`,
    },
    nextCommand: panelScreenCommand(panel.id),
  };
}

/**
 * A Claude or Codex panel with no composer on screen: typed text could land
 * anywhere, so submit reports it rather than writing blind. Claude's quiet
 * full-screen menus and Pane's own shell prompt (the agent has exited) keep
 * the plain write.
 */
/** The agent's manifest recognizes its own input box on this screen, idle or mid-turn, with nothing blocking it. */
function showsTypedComposer(screen: RunpanePanelScreenResult, agentType: RunpaneAgentId | undefined): boolean {
  const detection = detectAgentState(getManifestForAgent(agentType), { screen: screen.text, oscTitle: '', oscProgress: '' });
  return detection.state !== 'blocked' && (detection.visibleIdle === true || detection.visibleWorking === true);
}

function isComposerUnknown(
  panel: ToolPanel,
  screen: RunpanePanelScreenResult,
  agentType: RunpaneAgentId | undefined,
): boolean {
  // A typed-message agent (Pi, OpenCode) takes text only at its own input box: its manifest must
  // recognize the composer, idle or mid-turn, with no prompt or dialog, where Enter picks an option.
  if (typesStartingMessage(agentType)) return !showsTypedComposer(screen, agentType);
  if (agentType !== 'claude' && agentType !== 'codex') return false;
  if (screen.composer.isPresent) return false;
  if (agentType === 'claude' && screen.state.isAlternateScreen === true && !panelHasOutputWithin(panel.id, CLAUDE_UI_QUIET_MS)) {
    return false;
  }
  return terminalPanelManager.getForegroundProcess(panel.id)?.isShell !== true;
}

function composerEvidenceText(text: string): string {
  const lines = text.split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = lines[index].trim().match(/^[>›❯▌]\s*(.+)$/u);
    if (match?.[1]) return match[1];
  }
  const pasted = text.match(/\[Pasted (?:Content|text)[^\]]*\]/iu);
  return pasted?.[0] ?? '';
}

// GUI-launched Electron PATHs typically miss ~/.local/bin, cursor-agent's install target.
const AGENT_FALLBACK_BIN_PATHS = {
  cursor: ['$HOME/.local/bin/cursor-agent'],
} satisfies Partial<Record<RunpaneAgentId, readonly string[]>>;

async function runAgentDoctor(
  services: AppServices,
  repo: Project,
  agent: RunpaneAgentId,
): Promise<RunpaneAgentDoctorResult> {
  const context = services.sessionManager.getProjectContextByProjectId(repo.id);
  const repoSummary = projectToRepoSummary(repo, services.sessionManager.getSessionsForProject(repo.id).length);
  const environment = new PathResolver(repo).environment;
  const command = agentTerminalCommand(agent);
  const executable = agentCommandExecutable(command);
  const checks: RunpaneAgentDoctorResult['checks'] = [];
  const warnings: string[] = [];

  if (!isAgentSupportedOnPlatform(agent, environment)) {
    checks.push({
      name: 'platform',
      ok: false,
      message: `${configuredAgent(agent).title} is not supported on ${environment} repos.`,
    });
    return {
      ok: false,
      agent,
      command,
      repo: repoSummary,
      environment,
      available: false,
      checks,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  if (!context) {
    checks.push({
      name: 'repo-context',
      ok: false,
      message: `Could not create Pane execution context for repo ${repo.id}.`,
    });
    return {
      ok: false,
      agent,
      command,
      repo: repoSummary,
      environment,
      available: false,
      checks,
      warnings,
    };
  }

  // `where` alone lists a match in the repository first; `$PATH:` keeps it to the PATH, so a
  // file in the repository named like the agent is never reported, or run for its version.
  const lookupCommand = environment === 'windows' ? `where $PATH:${executable}` : `command -v ${executable}`;
  let executablePath: string | undefined;
  let version: string | undefined;
  let versionCommand = `${executable} --version`;

  try {
    const result = await context.commandRunner.execAsync(lookupCommand, repo.path, {
      timeout: 5_000,
      silent: true,
    });
    executablePath = firstNonEmptyLine(result.stdout);
    checks.push({
      name: 'executable',
      ok: Boolean(executablePath),
      message: executablePath ? `Found ${executable} at ${executablePath}.` : `${executable} was not found on PATH.`,
    });
  } catch (error) {
    checks.push({
      name: 'executable',
      ok: false,
      message: commandErrorMessage(error, `${executable} was not found on PATH.`),
    });
  }

  if (!executablePath && environment !== 'windows') {
    const fallbackPaths = configuredAgent(agent).install.fallbackPaths ?? (agent === 'cursor' ? AGENT_FALLBACK_BIN_PATHS.cursor : []);
    for (const fallback of fallbackPaths) {
      try {
        const result = await context.commandRunner.execAsync(`command -v "${fallback}"`, repo.path, {
          timeout: 5_000,
          silent: true,
        });
        const fallbackPath = firstNonEmptyLine(result.stdout);
        if (fallbackPath) {
          executablePath = fallbackPath;
          versionCommand = `"${fallback}" --version`;
          checks.push({
            name: 'executable-fallback',
            ok: true,
            message: `Found ${executable} at ${fallbackPath}.`,
          });
          warnings.push(`${executable} is installed at ${fallbackPath} but not on PATH; GUI-launched apps may not see it.`);
          break;
        }
      } catch {
        // Fallback probes are best-effort; the PATH check already reported the miss.
      }
    }
  }

  if (executablePath) {
    try {
      const result = await context.commandRunner.execAsync(versionCommand, repo.path, {
        timeout: 5_000,
        silent: true,
      });
      version = firstNonEmptyLine(result.stdout) || firstNonEmptyLine(result.stderr);
      checks.push({
        name: 'version',
        ok: Boolean(version),
        message: version ? version : `${executable} did not print a version.`,
      });
    } catch (error) {
      warnings.push(commandErrorMessage(error, `${executable} --version failed.`));
      checks.push({
        name: 'version',
        ok: false,
        message: `${executable} is on PATH, but --version failed.`,
      });
    }
  }

  let sessionCapabilityOk = true;
  // Pane reopens each tab's conversation with this flag, which older builds lack.
  const sessionFlag = agentConfig(agent)?.terminal.session;
  if (sessionFlag && executablePath) {
    const { label, install } = configuredAgent(agent);
    const upgrade = `Upgrade ${label} to ${sessionFlag.minimumVersion} or newer (${install.command}); Pane reopens each tab's conversation with ${sessionFlag.flag}.`;
    try {
      const helpCommand = `${quoteAgentDoctorExecutable(executablePath, environment)} --help`;
      const result = await context.commandRunner.execAsync(helpCommand, repo.path, { timeout: 5_000, silent: true });
      sessionCapabilityOk = `${result.stdout}\n${result.stderr}`.split(/\r?\n/u).some(line => line.trim().split(/[\s,]/u)[0] === sessionFlag.flag);
      checks.push({
        name: 'session-capability',
        ok: sessionCapabilityOk,
        message: sessionCapabilityOk ? `${label} supports explicit sessions with ${sessionFlag.flag}.` : `${upgrade} Its --help does not list the flag.`,
      });
    } catch (error) {
      sessionCapabilityOk = false;
      warnings.push(commandErrorMessage(error, `${executable} --help failed.`));
      checks.push({ name: 'session-capability', ok: false, message: `${upgrade} Pane could not run --help to check.` });
    }
  }

  if (environment === 'wsl' && !executablePath) {
    warnings.push(`Repo ${repo.name} is a WSL repo; install ${executable} inside the WSL distro Pane uses, not only on Windows.`);
  }

  const available = Boolean(executablePath);
  return {
    ok: available && sessionCapabilityOk,
    agent,
    command,
    repo: repoSummary,
    environment,
    available,
    executablePath,
    version,
    checks,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}

function quoteAgentDoctorExecutable(executablePath: string, environment: ProjectEnvironment): string {
  if (environment === 'windows') {
    return `"${executablePath.replaceAll('"', '""')}"`;
  }
  return `'${executablePath.replaceAll("'", "'\\''")}'`;
}

function outputToRecord(output: SessionOutput): RunpanePanelOutputRecord {
  return {
    type: output.type,
    data: output.data,
    timestamp: requireIsoString(output.timestamp, 'Panel output timestamp'),
  };
}

function outputToText(output: SessionOutput): string {
  try {
    return decodeBoundary(output.data, boundary.string);
  } catch {
    // Non-string output is serialized below.
  }

  try {
    return `${JSON.stringify(output.data)}\n`;
  } catch {
    return `${String(output.data)}\n`;
  }
}

async function panelScrollbackOutput(panel: ToolPanel, limit: number): Promise<{ text: string; hasMore: boolean; timestamp: string } | null> {
  const timestamp = toIsoString(panel.metadata.lastActiveAt) ?? new Date().toISOString();

  // Ask for one extra rendered line so hasMore reflects emulator truncation.
  let text = await terminalPanelManager.getCleanTerminalScrollback(panel.id, limit + 1);
  if (text === null) {
    const persistedScrollback = panelDatabase.getPanelBuffers(panel.id)?.scrollback;
    if (!persistedScrollback) return null;
    text = sanitizeTerminalOutput(persistedScrollback);
  }
  if (!text) return null;

  const allLines = text.split('\n');
  const hasMore = allLines.length > limit || terminalPanelManager.isCommandOutputTruncated(panel.id);
  return { text: allLines.slice(-limit).join('\n'), hasMore, timestamp };
}

function panelOutputCommand(panelId: string): string {
  return `runpane panels output --panel ${panelId} --limit ${DEFAULT_PANEL_OUTPUT_LIMIT} --json`;
}

function panelScreenCommand(panelId: string): string {
  return `runpane panels screen --panel ${panelId} --limit ${DEFAULT_PANEL_SCREEN_LIMIT} --json`;
}

function panelResumeCommand(panelId: string): string {
  return `runpane panels resume --panel ${panelId} --wait-ready --yes --json`;
}

function panelWaitCommand(panelId: string, condition: RunpanePanelWaitCondition = 'ready'): string {
  return `runpane panels wait --panel ${panelId} --for ${condition} --timeout-ms ${DEFAULT_PANEL_WAIT_TIMEOUT_MS} --json`;
}

function parsePaneListRequest(value: PaneCommandValue): RunpanePaneListRequest {
  if (value === undefined || value === null) {
    return {};
  }
  if (!isRecord(value)) {
    throw new Error('Pane list request must be an object');
  }
  if (value.repo === undefined || value.repo === null || value.repo === '') {
    return {};
  }

  return {
    repo: parseRepoSelector(value.repo),
  };
}

function createNamedLockService(services: AppServices): NamedLockService {
  return new NamedLockService(new NamedLockStore(path.join(getAppDirectory(), 'locks.json')), {
    isOwnerLive: owner => isLockOwnerLive(services, owner),
    log: (message, error) => console.warn(message, error),
  });
}

/** A Pane owner is live while its Pane exists unarchived and, when named, its panel still exists. */
export function isLockOwnerLive(services: Pick<AppServices, 'sessionManager'>, owner: RunpaneLockOwner): boolean {
  if (owner.kind !== 'pane' || !owner.paneId) return true;
  const pane = services.sessionManager.getSession(owner.paneId);
  if (!pane || pane.archived) return false;
  return !owner.panelId || panelManager.getPanel(owner.panelId)?.sessionId === owner.paneId;
}

/**
 * Resolve who is calling. A Pane caller (from PANE_SESSION_ID/PANE_PANEL_ID or
 * --pane/--panel) owns the lock and scopes it to its Session when it has one;
 * a caller outside Pane is an external owner named by its --note.
 */
async function resolveLockOwner(
  services: AppServices,
  input: RunpaneLockOwnerInput,
  allowAnonymous = false,
): Promise<{ owner: RunpaneLockOwner; sessionId?: string }> {
  const panel = input.panelId ? panelManager.getPanel(input.panelId) : undefined;
  if (input.panelId && !panel) throw panelNotFound(input.panelId);
  const paneId = input.paneId ?? panel?.sessionId;
  if (paneId) {
    const pane = services.sessionManager.getSession(paneId);
    if (!pane) throw paneNotFound(paneId);
    if (pane.archived) throw new Error(`Pane ${paneId} is archived and cannot hold locks.`);
    if (panel && panel.sessionId !== paneId) throw new Error(`Panel ${input.panelId} does not belong to Pane ${paneId}.`);
    const owner: RunpaneLockOwner = { kind: 'pane', paneId };
    if (input.panelId) owner.panelId = input.panelId;
    const sessionId = await services.orchestrationSessionManager?.sessionIdForPane(paneId, input.panelId);
    return { owner, sessionId };
  }
  const label = optionalLockText(input.label);
  if (label) return { owner: { kind: 'external', label } };
  if (allowAnonymous) return { owner: { kind: 'external', label: '' } };
  throw new Error('Outside a Pane terminal, pass --note <text> to say who holds the lock (or --pane/--panel to act for a Pane).');
}

function optionalLockText(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function sessionLockFilter(session: { id: string; internalSessionId: string; associations: readonly { paneId: string }[] }) {
  return {
    sessionId: session.id,
    paneIds: [session.internalSessionId, ...session.associations.map(association => association.paneId)],
  };
}

function requireOrchestrationSessionManager(services: AppServices) {
  if (!services.orchestrationSessionManager) throw new Error('Sessions manager is not initialized');
  return services.orchestrationSessionManager;
}

function parseOrchestrationSessionSelector(value: PaneCommandValue): RunpaneSessionSelector {
  const selector = decodeBoundary(value, orchestrationSelectorSchema);
  if (!selector.sessionId && !selector.name) throw new Error('Named Session id or name is required');
  return selector;
}

function parseOrchestrationSessionCreateRequest(value: PaneCommandValue): OrchestrationSessionCreateInput {
  return decodeOrchestrationSessionPayload(value, orchestrationSessionCreateSchema, 'create');
}

interface OrchestrationSessionUpdateRequest {
  selector: RunpaneSessionSelector;
  input: OrchestrationSessionUpdateInput;
}

function parseOrchestrationSessionUpdateRequest(value: PaneCommandValue): OrchestrationSessionUpdateRequest {
  if (!isRecord(value)) throw new Error('Session update request must be an object');
  const selector = parseOrchestrationSessionSelector(value.selector);
  const input = decodeOrchestrationSessionPayload(value.input, orchestrationSessionUpdateSchema, 'update');
  return { selector, input };
}

interface OrchestrationSessionAgentRequest {
  selector: RunpaneSessionSelector;
  agent: PaneChatAgent;
}

function parseOrchestrationSessionAgentRequest(value: PaneCommandValue): OrchestrationSessionAgentRequest {
  if (!isRecord(value)) throw new Error('Session agent request must be an object');
  const selector = parseOrchestrationSessionSelector(value.selector);
  const agent = decodeBoundary(value.agent, configuredAgentSchema);
  return { selector, agent };
}

const profileSwitchRequestSchema = boundary.object({
  profile: boundary.refine(boundary.nonEmptyString, value => PROFILE_REF_PATTERN.test(value), 'expected an Agent Farm profile such as greenfield/orchestrator'),
  variant: boundary.optional(boundary.refine(boundary.nonEmptyString, value => /^[a-z][a-z0-9_-]*$/u.test(value), 'expected a variant name such as fast')),
  agent: boundary.optional(configuredAgentSchema),
  newConversation: boundary.optional(boundary.boolean),
  expectedRevision: boundary.optional(boundary.number),
});

/** `sessions switch-profile` (T-171): `variant` is sugar for `profile:variant`, refused when the profile names another. */
interface OrchestrationSessionProfileSwitchDaemonRequest {
  selector: RunpaneSessionSelector;
  command: OrchestrationSessionProfileSwitchCommand;
}

function parseOrchestrationSessionProfileSwitchRequest(value: PaneCommandValue): OrchestrationSessionProfileSwitchDaemonRequest {
  if (!isRecord(value)) throw new Error('Session switch-profile request must be an object');
  const selector = parseOrchestrationSessionSelector(value.selector);
  const request = decodeBoundary({ profile: value.profile, variant: value.variant, agent: value.agent, newConversation: value.newConversation, expectedRevision: value.expectedRevision }, profileSwitchRequestSchema);
  const [base, named] = request.profile.split(':');
  if (request.variant && named && named !== request.variant) {
    throw new PaneError('SESSION_PROFILE_VARIANT_CONFLICT', `${request.profile} names the variant ${named}, and --variant names ${request.variant}. The Session was not switched.`, `Name one variant: --profile ${base}:${request.variant}, or leave out --variant.`);
  }
  const command: OrchestrationSessionProfileSwitchCommand = { ref: request.variant ? `${base}:${request.variant}` : request.profile, newConversation: request.newConversation === true };
  if (request.agent) command.agent = request.agent;
  if (request.expectedRevision !== undefined) command.expectedRevision = request.expectedRevision;
  return { selector, command };
}

interface OrchestrationSessionAssociationRequest {
  selector: RunpaneSessionSelector;
  association: OrchestrationAssociationInput;
}

function parseOrchestrationSessionAssociationRequest(value: PaneCommandValue): OrchestrationSessionAssociationRequest {
  if (!isRecord(value)) throw new Error('Session association request must be an object');
  const selector = parseOrchestrationSessionSelector(value.selector);
  const association = decodeBoundary(value.association, boundary.object({
    paneId: boundary.nonEmptyString,
    panelIds: boundary.optional(boundary.array(boundary.nonEmptyString)),
  }));
  return { selector, association };
}

interface OrchestrationSessionDetachRequest {
  selector: RunpaneSessionSelector;
  paneId?: string;
}

function parseOrchestrationSessionDetachRequest(value: PaneCommandValue): OrchestrationSessionDetachRequest {
  if (!isRecord(value)) throw new Error('Session detach request must be an object');
  const selector = parseOrchestrationSessionSelector(value.selector);
  const paneId = value.paneId === undefined ? undefined : decodeBoundary(value.paneId, boundary.nonEmptyString);
  return { selector, paneId };
}

function parsePaneCostRequest(value: PaneCommandValue): RunpanePaneCostRequest {
  if (value === undefined || value === null) return {};
  if (!isRecord(value)) throw new Error('Pane cost request must be an object');
  const paneId = optionalString(value.paneId)?.trim();
  if (value.paneId !== undefined && !paneId) {
    throw new Error('Pane cost paneId must be a non-empty string');
  }
  return {
    repo: value.repo === undefined || value.repo === null || value.repo === ''
      ? undefined
      : parseRepoSelector(value.repo),
    paneId,
  };
}

function emptyPaneCostSlice() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalTokens: 0,
    messageCount: 0,
    estimatedCostUsd: 0,
    costIncomplete: false,
    cacheSavingsUsd: 0,
    uncachedCostUsd: 0,
    uncachedInputTokens: 0,
    cacheHitRate: 0,
    byModel: [],
  };
}

function isSessionArchived(value: boolean | number | null | undefined): boolean {
  return value === true || value === 1;
}

function parseWorkspaceWaitRequest(value: PaneCommandValue): RunpaneWorkspaceWaitRequest {
  if (!isRecord(value)) throw new Error('Workspace wait request must be an object');
  const consumer = optionalString(value.as)?.trim();
  if (consumer && !WORKSPACE_CONSUMER_PATTERN.test(consumer)) {
    throw new Error('Workspace wait as must contain 1-128 letters, numbers, dots, underscores, or hyphens');
  }
  const since = parseNonNegativeInteger(value.since, 'since');
  const epoch = optionalString(value.epoch);
  if (value.epoch !== undefined && (!epoch?.trim() || since === undefined || consumer)) {
    throw new Error('Workspace wait epoch requires since and cannot be combined with as');
  }
  if (consumer && since !== undefined) throw new Error('Workspace wait request cannot include both as and since');
  const owner = optionalString(value.owner)?.trim() || undefined;
  if (owner && !WORKSPACE_CONSUMER_PATTERN.test(owner)) {
    throw new Error('Workspace wait owner must contain 1-128 letters, numbers, dots, underscores, or hyphens');
  }
  if (owner && !consumer) throw new Error('Workspace wait owner requires as: only a named cursor has an owner');
  const session = optionalString(value.session)?.trim() || undefined;
  const paneIds = parseStringArray(value.paneIds, 'paneIds');
  if (session && paneIds?.length) {
    throw new Error('Workspace wait request cannot include both session and paneIds; a Session scope already covers its Panes');
  }
  if (value.from !== undefined && value.from !== 'now' && value.from !== 'earliest') {
    throw new Error('Workspace wait from must be now or earliest');
  }

  return {
    since,
    epoch,
    as: consumer,
    owner,
    from: value.from === 'earliest' ? 'earliest' : value.from === 'now' ? 'now' : undefined,
    timeoutMs: parseNonNegativeInteger(value.timeoutMs, 'timeoutMs'),
    limit: parsePositiveInteger(value.limit, 'limit'),
    kinds: parseWorkspaceKinds(value.kinds),
    paneIds,
    session,
    excludePaneIds: parseStringArray(value.excludePaneIds, 'excludePaneIds'),
    repo: value.repo === undefined || value.repo === null || value.repo === '' ? undefined : parseRepoSelector(value.repo),
    nameContains: optionalString(value.nameContains),
    agentsOnly: optionalBoolean(value.agentsOnly),
    ackNow: optionalBoolean(value.ackNow),
    includeHeldInput: optionalBoolean(value.includeHeldInput),
    includeHeldInputPresence: optionalBoolean(value.includeHeldInputPresence),
    idleAfterMs: parseNonNegativeInteger(value.idleAfterMs, 'idleAfterMs'),
    idleWindowStartMs: parseNonNegativeInteger(value.idleWindowStartMs, 'idleWindowStartMs'),
    settleMs: parseNonNegativeInteger(value.settleMs, 'settleMs'),
    blockedSettleMs: parseNonNegativeInteger(value.blockedSettleMs, 'blockedSettleMs'),
    minIntervalMs: parseNonNegativeInteger(value.minIntervalMs, 'minIntervalMs'),
    idleBackoff: optionalBoolean(value.idleBackoff),
  };
}

const workspaceEntryKindSchema = boundary.enumeration(
  'agent.ready',
  'agent.busy',
  'agent.blocked',
  'agent.unknown',
  'agent.idle',
  'pane.created',
  'pane.gone',
  'panel.exited',
  'panel.stopped',
  'panel.paused',
  'panel.unpaused',
  'pane.associated',
  'pane.detached',
  'pr.conflicted',
  'pr.checks',
  'pr.merged',
  'pr.closed',
  'pr.head',
  'pr.base_changed',
  'pr.base_deleted',
  'pr.review',
  'pr.comment',
  'pr.stopped',
  'github.unavailable',
  'github.recovered',
  'agent.report',
  'agent.progress',
  'agent.report.missing',
);

function parseWorkspaceKinds(value: PaneCommandValue): RunpaneWorkspaceEntryKind[] | undefined {
  if (value === undefined || value === null) return undefined;
  return decodeBoundary(value, boundary.array(workspaceEntryKindSchema));
}

function parseStringArray(value: PaneCommandValue, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  try {
    return decodeBoundary(value, boundary.array(boundary.string))
      .map(item => item.trim())
      .filter(Boolean);
  } catch {
    throw new Error(`Workspace wait ${field} must be an array of strings`);
  }
}

function parseNonNegativeInteger(value: PaneCommandValue, field: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  const decoded = decodeBoundary(value, boundary.number);
  if (!Number.isInteger(decoded) || decoded < 0) {
    throw new Error(`${field} must be a non-negative integer`);
  }
  return decoded;
}

function parsePaneCreateRequest(value: PaneCommandValue): RunpanePaneCreateRequest {
  if (!isRecord(value)) {
    throw new Error('Pane create request must be an object');
  }

  const repo = parseRepoSelector(value.repo);
  const panesValue = value.panes;
  if (!Array.isArray(panesValue) || panesValue.length === 0) {
    throw new Error('Pane create request must include at least one pane');
  }
  if (value.noFocus === true && value.focus === true) {
    throw new Error('Pane create request cannot include both noFocus and focus');
  }
  if (value.source !== undefined && value.source !== 'user' && value.source !== 'agent') {
    throw new Error('Pane create source must be user or agent');
  }

  const panes = panesValue.map(parsePaneCreateItem);
  const requestedBranches = panes.flatMap(pane => pane.branch === undefined ? [] : [pane.branch]);
  const duplicateBranch = requestedBranches.find((branch, index) => requestedBranches.indexOf(branch) !== index);
  if (duplicateBranch !== undefined) {
    throw new Error(`Pane create request names branch '${duplicateBranch}' more than once`);
  }

  return {
    repo,
    panes,
    dryRun: optionalBoolean(value.dryRun),
    timeoutMs: optionalNumber(value.timeoutMs),
    waitReady: optionalBoolean(value.waitReady),
    waitSetup: optionalBoolean(value.waitSetup),
    readyTimeoutMs: parsePositiveInteger(value.readyTimeoutMs, 'readyTimeoutMs'),
    concurrency: parsePositiveInteger(value.concurrency, 'concurrency'),
    noFocus: optionalBoolean(value.noFocus),
    focus: optionalBoolean(value.focus),
    source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
    callerPanelId: optionalString(value.callerPanelId)?.trim() || undefined,
    associateSession: optionalString(value.associateSession)?.trim() || undefined,
    noAssociate: optionalBoolean(value.noAssociate),
    projectLimit: decodeBoundary(value.projectLimit, boundary.optional(projectLimitSchema)),
    expectReport: optionalBoolean(value.expectReport),
  };
}

function parsePaneAdoptRequest(value: PaneCommandValue): RunpanePaneAdoptRequest {
  if (!isRecord(value)) throw new Error('Pane adopt request must be an object');
  if (!Array.isArray(value.panes) || value.panes.length === 0) {
    throw new Error('Pane adopt request must include at least one pane');
  }
  if (value.noFocus === true && value.focus === true) {
    throw new Error('Pane adopt request cannot include both noFocus and focus');
  }
  return {
    repo: parseRepoSelector(value.repo),
    panes: value.panes.map((entry, index) => {
      if (!isRecord(entry)) throw new Error(`Pane adopt item ${index} must be an object`);
      const worktreePath = optionalString(entry.path)?.trim();
      const name = optionalString(entry.name)?.trim();
      if (!worktreePath) throw new Error(`Pane adopt item ${index} must include path`);
      if (!name) throw new Error(`Pane adopt item ${index} must include name`);
      const tool = parseRunpaneToolSpec(entry.tool, `Pane adopt item ${index}`);
      const resumeProvided = Object.prototype.hasOwnProperty.call(entry, 'resume');
      const resume = optionalString(entry.resume);
      const resumeSession = 'agent' in tool && tool.agent ? agentConfig(tool.agent)?.terminal.session : undefined;
      if (resumeProvided && resume === undefined && 'agent' in tool && tool.agent && resumeSession) {
        throw new PaneError('ERR_RESUME_ID', `${configuredAgent(tool.agent).label} --resume must be a string matching ${resumeSession.idPattern}. Nothing was created.`, 'Pass the conversation id as text.');
      }
      const launch = optionalBoolean(entry.launch);
      if (tool.initialInput !== undefined && launch !== true) {
        throw new Error(`Pane adopt item ${index} has a prompt but no launch. Pass --launch (launch: true) so the agent starts and receives the prompt.`);
      }
      return {
        path: worktreePath,
        name,
        baseBranch: optionalString(entry.baseBranch),
        folder: optionalString(entry.folder),
        pinned: optionalBoolean(entry.pinned),
        tool,
        resume,
        launch,
      };
    }),
    dryRun: optionalBoolean(value.dryRun),
    waitReady: optionalBoolean(value.waitReady),
    readyTimeoutMs: parsePositiveInteger(value.readyTimeoutMs, 'readyTimeoutMs'),
    noFocus: optionalBoolean(value.noFocus),
    focus: optionalBoolean(value.focus),
    source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
    callerPanelId: optionalString(value.callerPanelId)?.trim() || undefined,
    associateSession: optionalString(value.associateSession)?.trim() || undefined,
    noAssociate: optionalBoolean(value.noAssociate),
    projectLimit: decodeBoundary(value.projectLimit, boundary.optional(projectLimitSchema)),
  };
}

/** The tab a request comes from, as its connection says, else as the request does. */
function callingTab(callerPanelId: string | undefined): PaneDaemonCaller {
  return paneCommandCaller() ?? { panelId: callerPanelId, paneId: callerPanelId && panelManager.getPanel(callerPanelId)?.sessionId };
}

/**
 * The Session new Panes join: the one named, else the open Session the calling
 * tab is in by the rule Approvals uses, unless the caller opted out.
 */
function joinedSessionId(
  services: AppServices,
  request: { associateSession?: string; noAssociate?: boolean; callerPanelId?: string },
): string | undefined {
  if (request.associateSession) return request.associateSession;
  if (request.noAssociate || !request.callerPanelId) return undefined;
  const paneId = panelManager.getPanel(request.callerPanelId)?.sessionId;
  return paneId ? services.orchestrationSessionManager?.approvalSession(paneId, request.callerPanelId)?.id : undefined;
}

/**
 * Panes created or adopted from inside a Session become its children in the
 * same call, so agents cannot forget `sessions associate`.
 * A failed association is reported on the item and never undoes the Pane.
 */
async function associateCreatedPane(
  services: AppServices,
  sessionId: string | undefined,
  paneId: string,
): Promise<RunpanePaneAssociationOutcome | undefined> {
  if (!sessionId) return undefined;
  try {
    await requireOrchestrationSessionManager(services).associate({ sessionId }, { paneId });
    return { sessionId, ok: true };
  } catch (error) {
    // Repeating the same associate fails again when the Session is wrong or the Pane belongs elsewhere.
    const next = error instanceof PaneError && (error.code === 'ERR_SESSION_NOT_FOUND' || error.code === 'ERR_SESSION_AMBIGUOUS')
      ? `Pick the Session's id from \`runpane sessions list --json\`, then run \`runpane sessions associate --session <id> --pane ${paneId}\`.`
      : error instanceof PaneError && error.next
        ? error.next
        : `Add it with \`runpane sessions associate --session ${sessionId} --pane ${paneId}\`.`;
    return {
      sessionId,
      ok: false,
      error: `Could not add Pane ${paneId} to Session ${sessionId}: ${reasonOf(error)}. The Pane was created and kept. ${next}`,
    };
  } finally {
    notePaneJoining(paneId, null);
  }
}

async function validateAdoptedWorktree(
  services: AppServices,
  repo: Project,
  requestedPath: string,
): Promise<{ storagePath: string; identityPath: string; pathResolver: PathResolver }> {
  const context = services.sessionManager.getProjectContextByProjectId(repo.id);
  if (!context) throw new Error(`Project context is unavailable for ${repo.name}`);
  let identityPath: string;
  try {
    identityPath = resolvePathIdentity(requestedPath, context.pathResolver);
  } catch {
    throw new Error(`Adopt path does not exist: ${requestedPath}`);
  }
  const worktrees = await services.worktreeManager.listWorktrees(repo.path, context.commandRunner);
  const registeredPaths = worktrees.flatMap(entry => {
    try {
      return [resolvePathIdentity(entry.path, context.pathResolver)];
    } catch {
      return [];
    }
  });
  if (!registeredPaths.some(registeredPath => pathsHaveSameIdentity(registeredPath, identityPath))) {
    throw new Error(`Adopt path is not a git worktree of the selected repository: ${requestedPath}`);
  }

  const storagePath = context.pathResolver.environment === 'wsl'
    ? parseWSLPath(identityPath)?.linuxPath ?? requestedPath
    : identityPath;
  const candidateCommon = await resolveGitCommonDirectory(storagePath, context.pathResolver, context.commandRunner);
  const repoCommon = await resolveGitCommonDirectory(repo.path, context.pathResolver, context.commandRunner);
  if (!pathsHaveSameIdentity(candidateCommon, repoCommon)) {
    throw new Error(`Adopt path belongs to a different git repository: ${requestedPath}`);
  }
  return { storagePath, identityPath, pathResolver: context.pathResolver };
}

async function resolveGitCommonDirectory(
  directory: string,
  pathResolver: PathResolver,
  commandRunner: CommandRunner,
): Promise<string> {
  const { stdout } = await commandRunner.execAsync('git rev-parse --git-common-dir', directory);
  const common = stdout.trim();
  const storedCommon = pathResolver.environment === 'wsl'
    ? common.startsWith('/') ? common : path.posix.resolve(directory, common)
    : path.resolve(directory, common);
  return resolvePathIdentity(storedCommon, pathResolver);
}

function resolvePathIdentity(storedPath: string, pathResolver: PathResolver): string {
  return fs.realpathSync.native(pathResolver.toFileSystem(storedPath));
}

function pathsHaveSameIdentity(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const normalized = path.normalize(value).replace(/[\\/]+$/u, '');
    return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized;
  };
  return normalize(left) === normalize(right);
}

function findSessionByWorktreeIdentity<T extends { worktree_path: string }>(
  sessions: readonly T[],
  identityPath: string,
  pathResolver: PathResolver,
): T | undefined {
  return sessions.find(session => {
    try {
      return pathsHaveSameIdentity(resolvePathIdentity(session.worktree_path, pathResolver), identityPath);
    } catch {
      return false;
    }
  });
}

function resolveOrCreateAdoptFolder(
  databaseService: AppServices['databaseService'],
  projectId: number,
  folderName: string,
): string {
  const existing = databaseService.getFoldersForProject(projectId)
    .find(folder => folder.name === folderName && !folder.parent_folder_id);
  return existing?.id ?? databaseService.createFolder(folderName, projectId).id;
}

function parsePanelListRequest(value: PaneCommandValue): RunpanePanelListRequest {
  if (!isRecord(value)) {
    throw new Error('Panel list request must be an object');
  }

  const paneId = optionalString(value.paneId)?.trim();
  if (!paneId) {
    throw new Error('Panel list request must include paneId');
  }

  return { paneId };
}

function parsePanelCreateRequest(value: PaneCommandValue): RunpanePanelCreateRequest {
  if (!isRecord(value)) {
    throw new Error('Panel create request must be an object');
  }

  const paneId = optionalString(value.paneId)?.trim();
  if (!paneId) {
    throw new Error('Panel create request must include paneId');
  }
  if (value.type !== undefined && value.type !== 'terminal' && value.type !== 'chat') {
    throw new Error('Panel create request supports type "terminal" or "chat"');
  }
  if (value.source !== undefined && value.source !== 'user' && value.source !== 'agent') {
    throw new Error('Panel create source must be user or agent');
  }
  if (value.noFocus === true && value.focus === true) {
    throw new Error('Panel create request cannot include both noFocus and focus');
  }

  if (value.type === 'chat') {
    const chat = decodeBoundary(value.chat ?? {}, boundary.object({
      agent: boundary.optional(boundary.nonEmptyString),
      profile: boundary.optional(boundary.nonEmptyString),
      args: boundary.optional(boundary.record(boundary.string)),
      parent: boundary.optional(boundary.nonEmptyString),
      initialInput: boundary.optional(boundary.string),
      title: boundary.optional(boundary.string),
      fullAccess: boundary.optional(boundary.boolean),
      mode: boundary.optional(boundary.nonEmptyString),
      model: boundary.optional(boundary.nonEmptyString),
      effort: boundary.optional(boundary.nonEmptyString),
    }));
    if (!chat.agent && !chat.profile) throw new PaneError('ERR_RUNPANE_CHAT_AGENT_REQUIRED', 'A chat tab needs an agent or an Agent Farm profile. No tab was created.', 'Pass --agent <id> or --agent-farm <profile> with --chat.');
    return {
      paneId, type: 'chat', chat,
      noFocus: optionalBoolean(value.noFocus), focus: optionalBoolean(value.focus),
      source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
      callerPanelId: optionalString(value.callerPanelId)?.trim() || undefined,
      waitReady: optionalBoolean(value.waitReady), readyTimeoutMs: parsePositiveInteger(value.readyTimeoutMs, 'readyTimeoutMs'),
      expectReport: optionalBoolean(value.expectReport),
      projectLimit: decodeBoundary(value.projectLimit, boundary.optional(projectLimitSchema)),
    };
  }

  return {
    paneId,
    type: 'terminal',
    tool: parseRunpaneToolSpec(value.tool, 'Panel create request'),
    noFocus: optionalBoolean(value.noFocus),
    focus: optionalBoolean(value.focus),
    source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
    callerPanelId: optionalString(value.callerPanelId)?.trim() || undefined,
    waitReady: optionalBoolean(value.waitReady),
    readyTimeoutMs: parsePositiveInteger(value.readyTimeoutMs, 'readyTimeoutMs'),
    expectReport: optionalBoolean(value.expectReport),
    resume: parseResumeId(value.resume, 'Panel create request'),
    replacesPanelId: optionalString(value.replacesPanelId)?.trim() || undefined,
    projectLimit: decodeBoundary(value.projectLimit, boundary.optional(projectLimitSchema)),
  };
}

function parsePanelOpenRequest(value: PaneCommandValue): RunpanePanelOpenRequest {
  if (!isRecord(value)) {
    throw new Error('Panel open request must be an object');
  }

  const url = optionalString(value.url)?.trim();
  const filePath = optionalString(value.filePath)?.trim();
  // A pane:// link to a tab names its own Pane, so it needs none beside it.
  const paneId = optionalString(value.paneId)?.trim() || (url && /^pane:/iu.test(url) ? '' : undefined);
  if (paneId === undefined) {
    throw new Error('Panel open request must include paneId');
  }
  if (Boolean(url) === Boolean(filePath)) {
    throw new Error('Panel open request must include exactly one of url or filePath');
  }
  if (value.placement !== undefined && value.placement !== 'split' && value.placement !== 'tab') {
    throw new Error('Panel open placement must be split or tab');
  }
  if (value.source !== undefined && value.source !== 'user' && value.source !== 'agent') {
    throw new Error('Panel open source must be user or agent');
  }
  if (value.noFocus === true && value.focus === true) {
    throw new Error('Panel open request cannot include both noFocus and focus');
  }

  return {
    paneId,
    url: url || undefined,
    filePath: filePath || undefined,
    title: optionalString(value.title)?.trim() || undefined,
    placement: value.placement === 'split' || value.placement === 'tab' ? value.placement : undefined,
    noFocus: optionalBoolean(value.noFocus),
    focus: optionalBoolean(value.focus),
    source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
    callerPanelId: optionalString(value.callerPanelId)?.trim() || undefined,
  };
}

/** `hostPath`: the opened file as the host reads it, for a file URL or a worktree file. */
type PanelOpenTarget =
  | { type: 'browser'; title: string; filePath?: string; hostPath?: string; customState: BrowserPanelState & { currentUrl: string } }
  | { type: 'editor'; title: string; filePath: string; hostPath?: string; customState: EditorPanelState };

const PANEL_OPEN_URL_PROTOCOLS = new Set(['http:', 'https:', 'file:']);

/**
 * `runpane panels open --url pane://open?pane=<id>&panel=<id>`: brings that tab forward in its own
 * Pane, as opening a page that is already open does. It never raises or focuses the window.
 */
async function openLinkedTab(sessionManager: AppServices['sessionManager'], request: RunpanePanelOpenRequest): Promise<RunpanePanelOpenResult> {
  const otherLinks = 'Open a link to a Pane, a repository or a Session, or a pane://new link, with runpane links open --url <link>.';
  let link: ReturnType<typeof parsePaneLink>;
  try {
    link = parsePaneLink(request.url ?? '');
  } catch (error) {
    throw new PaneError('ERR_PANEL_OPEN_LINK', `Pane can't open this pane:// link as a tab: ${reasonOf(error)}. Nothing was opened.`, 'Pass a link to a tab, pane://open?pane=<pane-id>&panel=<panel-id>, as runpane links create --pane <pane-id> --panel <panel-id> prints it.');
  }
  if (link.kind !== 'pane' || !link.panelId) {
    throw new PaneError('ERR_PANEL_OPEN_LINK', 'runpane panels open takes a pane:// link only when it names a tab (pane://open?pane=<pane-id>&panel=<panel-id>). Nothing was opened.', otherLinks);
  }
  if (request.paneId && request.paneId !== link.paneId) {
    throw new PaneError('ERR_PANEL_OPEN_LINK', `--pane ${request.paneId} and the link's Pane ${link.paneId} differ, so Pane can't tell which tab you mean. Nothing was opened.`, 'Leave --pane out: a pane:// link to a tab names its own Pane.');
  }
  const pane = resolvePane(sessionManager, link.paneId);
  if (pane.archived) throw new PaneError('ERR_PANEL_OPEN_LINK', `Pane ${pane.id} is archived, so its tabs can't be opened. Nothing was opened.`, `Restore it first with runpane panes restore --pane ${pane.id}.`);
  const tab = panelManager.getPanel(link.panelId);
  if (!tab || tab.sessionId !== pane.id) {
    throw new PaneError('ERR_PANEL_OPEN_LINK', `Pane ${pane.id} has no tab ${link.panelId}: it may have been closed. Nothing was opened.`, `List its tabs with runpane panels list --pane ${pane.id} --json.`);
  }
  const placement = request.placement ?? 'split';
  if (request.noFocus !== true) await panelManager.setActivePanel(pane.id, tab.id, placement);
  const current = panelManager.getPanel(tab.id) ?? tab;
  return {
    ok: true,
    paneId: pane.id,
    panelId: current.id,
    type: current.type,
    title: current.title,
    url: decodeOptionalBoundary(current.state.customState, boundary.object({ currentUrl: boundary.optional(boundary.string) }))?.currentUrl,
    placement,
    active: Boolean(current.state.isActive),
    reused: true,
  };
}

async function resolvePanelOpenUrl(rawUrl: string, services: AppServices, pane: Session): Promise<PanelOpenTarget> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (!PANEL_OPEN_URL_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`Unsupported URL scheme ${parsed.protocol} (use http, https, or file, or a pane:// link to a tab)`);
  }
  if (parsed.protocol === 'file:' && process.platform === 'win32'
    && (services.sessionManager.getProjectContext(pane.id) || (pane.isHidden && isOrchestrationInternalSessionId(pane.id)))) {
    const { pathResolver, toFileSystem } = await browserFileContext(services, pane);
    if (pathResolver.environment === 'wsl') {
      const filePath = !parsed.hostname && !/^\/[a-z]:/i.test(parsed.pathname)
        ? fileURLToPath(parsed, { windows: false })
        : fileURLToPath(parsed);
      const normalized = pathToFileURL(toFileSystem(filePath));
      normalized.search = parsed.search;
      normalized.hash = parsed.hash;
      parsed = normalized;
    }
  }
  if (parsed.protocol === 'file:') parsed = await openableFileUrl(parsed);
  const title = parsed.protocol === 'file:'
    ? path.basename(decodeURIComponent(parsed.pathname)) || 'Browser'
    : parsed.host || 'Browser';
  const hostPath = parsed.protocol === 'file:' ? fileUrlHostPath(parsed) : undefined;
  return { type: 'browser', title, hostPath, customState: { currentUrl: parsed.href } };
}

function fileUrlHostPath(url: URL): string | undefined {
  try {
    return toLocalPagePath(url.href);
  } catch {
    return undefined;
  }
}

/**
 * Resolve a file inside the Pane's worktree. Session orchestrators run in a
 * hidden internal Pane whose worktree is the Session folder and which has no
 * project context, mirroring file.ts getFileContext.
 */
async function resolvePanelOpenFile(services: AppServices, pane: Session, rawPath: string, context = browserFileContext(services, pane)): Promise<PanelOpenTarget> {
  const { pathResolver, toFileSystem } = await context;

  const basePath = toFileSystem(pane.worktreePath);
  let requested = path.isAbsolute(rawPath)
    ? path.relative(basePath, toFileSystem(rawPath))
    : rawPath;
  // An agent's cwd is the real path; the Pane may know its worktree through a symlink
  // (macOS /tmp is /private/tmp). Compare real paths before calling it outside.
  if (path.isAbsolute(rawPath) && requested.startsWith('..')) {
    const real = (target: string) => fs.promises.realpath(target).catch(() => target);
    requested = path.relative(await real(basePath), await real(toFileSystem(rawPath)));
  }
  const relativePath = path.normalize(requested);
  if (!relativePath || relativePath === '.' || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new Error(`File path must be inside the Pane worktree: ${rawPath}`);
  }
  const fullPath = path.join(basePath, relativePath);
  if (!await pathResolver.isWithin(basePath, fullPath)) {
    throw new Error(`File path must be inside the Pane worktree: ${rawPath}`);
  }
  const stat = await fs.promises.stat(fullPath).catch(() => null);
  if (!stat?.isFile()) {
    throw new Error(`File not found: ${rawPath}`);
  }

  const filePath = relativePath.split(path.sep).join('/');
  const title = path.basename(relativePath);
  return { type: 'editor', title, filePath, hostPath: fullPath, customState: { filePath, isPreview: false, isDirty: false } };
}

/**
 * Finds the first of these Panes `runpane:panels:open` opens a file in: it asks the same check, so the two
 * can't disagree. A Pane's context is read once for all files: a Session's own Pane copies the whole store to give it.
 */
export function paneFileOpener(services: AppServices, panes: readonly Session[]): (file: string, signal: AbortSignal) => Promise<string | undefined> {
  const contexts = new Map<string, ReturnType<typeof browserFileContext>>();
  return async (file, signal) => {
    for (const pane of panes) {
      if (signal.aborted) return undefined;
      const context = contexts.get(pane.id) ?? browserFileContext(services, pane);
      contexts.set(pane.id, context);
      if (!await context.then(() => true, () => false)) continue;
      // A worktree on a hung disk opens nothing, and must not hold up the other Panes.
      if (await checkUnlessHung(pane.worktreePath, () => resolvePanelOpenFile(services, pane, file, context).then(() => true)) === true) return pane.id;
    }
    return undefined;
  };
}

function panelShowsOpenTarget(panel: ToolPanel, target: PanelOpenTarget): boolean {
  if (panel.type !== target.type) return false;
  if (target.type === 'browser') {
    // SAFETY: The browser panel type discriminator establishes BrowserPanelState.
    return (panel.state.customState as BrowserPanelState | undefined)?.currentUrl === target.customState.currentUrl;
  }
  // SAFETY: The editor panel type discriminator establishes EditorPanelState.
  const state = panel.state.customState as EditorPanelState | undefined;
  return state?.filePath === target.filePath && !state.diff;
}

function parsePanelOutputRequest(value: PaneCommandValue): RunpanePanelOutputRequest {
  if (!isRecord(value)) {
    throw new Error('Panel output request must be an object');
  }

  const panelId = optionalString(value.panelId)?.trim();
  if (!panelId) {
    throw new Error('Panel output request must include panelId');
  }

  return {
    panelId,
    limit: parsePositiveInteger(value.limit, 'limit'),
  };
}

function parsePanelInputRequest(value: PaneCommandValue): RunpanePanelInputRequest {
  if (!isRecord(value)) {
    throw new Error('Panel input request must be an object');
  }

  const panelId = optionalString(value.panelId)?.trim();
  if (!panelId) {
    throw new Error('Panel input request must include panelId');
  }
  const input = optionalString(value.input);
  if (input === undefined) {
    throw new Error('Panel input request must include input');
  }

  return {
    panelId,
    input,
    source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
  };
}

function parsePanelScreenRequest(value: PaneCommandValue): RunpanePanelScreenRequest {
  if (!isRecord(value)) {
    throw new Error('Panel screen request must be an object');
  }

  const panelId = optionalString(value.panelId)?.trim();
  if (!panelId) {
    throw new Error('Panel screen request must include panelId');
  }

  return {
    panelId,
    limit: parsePositiveInteger(value.limit, 'limit'),
  };
}

function parsePanelResumeRequest(value: PaneCommandValue): RunpanePanelResumeRequest {
  if (!isRecord(value)) {
    throw new Error('Panel resume request must be an object');
  }
  const panelId = optionalString(value.panelId)?.trim();
  if (!panelId) {
    throw new Error('Panel resume request must include panelId');
  }
  return {
    panelId,
    waitReady: optionalBoolean(value.waitReady),
    readyTimeoutMs: parsePositiveInteger(value.readyTimeoutMs, 'readyTimeoutMs'),
  };
}

function parsePanelResumeManyRequest(value: PaneCommandValue): RunpanePanelResumeManyRequest {
  if (!isRecord(value)) {
    throw new Error('Panel resume request must be an object');
  }
  const sessionId = optionalString(value.sessionId)?.trim() || undefined;
  const allStopped = optionalBoolean(value.allStopped) === true;
  if ((sessionId !== undefined) === allStopped) {
    throw new Error('Panel resume request must include exactly one of sessionId or allStopped');
  }
  const concurrency = parsePositiveInteger(value.concurrency, 'concurrency');
  return {
    sessionId,
    allStopped: allStopped || undefined,
    waitReady: optionalBoolean(value.waitReady),
    readyTimeoutMs: parsePositiveInteger(value.readyTimeoutMs, 'readyTimeoutMs'),
    concurrency: concurrency === undefined ? undefined : Math.min(concurrency, MAX_RESUME_CONCURRENCY),
  };
}

function parsePanelLastMessageRequest(value: PaneCommandValue): RunpanePanelLastMessageRequest {
  if (!isRecord(value)) {
    throw new Error('Panel last-message request must be an object');
  }
  const panelId = optionalString(value.panelId)?.trim();
  if (!panelId) {
    throw new Error('Panel last-message request must include panelId');
  }
  return { panelId, limit: parsePositiveInteger(value.limit, 'limit') };
}

/**
 * `runpane report --act-in <panel-id>`: the tab the person must act in, which must be one of the
 * reporting worker's own Pane, with its title as it reads now (the card's main action names it).
 */
function reportActIn(actIn: string | undefined, paneId: string): { panel: string; label: string } | undefined {
  const panelId = actIn?.trim();
  if (actIn === undefined) return undefined;
  const tab = panelId ? panelManager.getPanel(panelId) : undefined;
  if (!tab || tab.sessionId !== paneId) {
    throw new PaneError('ERR_REPORT_ACT_IN', `--act-in ${panelId || '(empty)'} is not a tab of this Pane, so the card would open nothing. Nothing was recorded.`, `Pass the panel id of the tab the person must act in, from runpane panels list --pane ${paneId} --json.`);
  }
  return { panel: tab.id, label: tab.title?.trim() || 'the tab' };
}

/** A status line, a hook or a process still shutting down is gone when it is looked for again this much later. */
const LEFTOVER_RECHECK_MS = 1_500;
/** How many leftovers a refused report names; the biggest come first. */
const LEFTOVERS_NAMED = 10;

/**
 * A worker says it is done while its tab still runs what it started: a simulator or emulator, a dev
 * server, a background command. The report is refused with each one and its memory, unless `--keep`
 * says why it stays. A process table that can't be read never refuses a report.
 */
async function refuseLeftovers(panel: ToolPanel, callerPid: number): Promise<void> {
  const roots = [...terminalPanelManager.getPanelPids(), ...getChatTabManager().getPanelPids()].filter(root => root.panelId === panel.id);
  const readProcesses = () => readTabLeftovers(panel.id, roots, callerPid).catch((error) => {
    console.warn('[runpane report] could not read what the tab still runs:', error);
    return [];
  });
  const [devices, seen] = await Promise.all([devicesOpenedBy(panel), readProcesses()]);
  let processes = seen;
  if (seen.length) {
    await sleep(LEFTOVER_RECHECK_MS);
    processes = (await readProcesses()).filter(proc => seen.some(before => before.pid === proc.pid));
  }
  const left = [
    ...devices.map(device => `${device.name} (${device.platform === 'ios' ? 'iOS simulator' : 'Android emulator'}), ${memoryText(device.memoryMB)}`),
    ...processes.map(proc => `pid ${proc.pid} ${proc.command ?? proc.name}, ${memoryText(proc.rssMB)}`),
  ];
  if (!left.length) return;
  const more = left.length > LEFTOVERS_NAMED ? `; and ${left.length - LEFTOVERS_NAMED} more` : '';
  throw new PaneError(
    'ERR_REPORT_LEFTOVERS',
    `This tab still runs ${left.length === 1 ? 'something' : `${left.length} things`} you started, so the report was not recorded: ${left.slice(0, LEFTOVERS_NAMED).join('; ')}${more}.`,
    `Stop what you no longer need (${[...(devices.length ? ['runpane devices close for a simulator or emulator'] : []), ...(processes.length ? ['kill <pid> for a process'] : [])].join(', ')}), then report again. To leave something running on purpose, say why with --keep "<reason>".`,
  );
}

function memoryText(megabytes: number | undefined): string {
  if (megabytes === undefined) return 'memory unknown';
  return megabytes >= 1024 ? `${(megabytes / 1024).toFixed(1)} GB` : `${Math.max(1, Math.round(megabytes))} MB`;
}

const reportRequestSchema = boundary.object({
  paneId: boundary.optional(boundary.string),
  panelId: boundary.nonEmptyString,
  state: boundary.enumeration(...AGENT_REPORT_STATES, 'working'),
  pr: boundary.optional(boundary.number),
  head: boundary.optional(boundary.string),
  summary: boundary.optional(boundary.string),
  summaryPath: boundary.optional(boundary.string),
  question: boundary.optional(boundary.string),
  ...agentReportOptionFields,
  // As the CLI sends it: the panel id alone. The stored report keeps its title too.
  actIn: boundary.optional(boundary.string),
  callerPid: boundary.optional(boundary.number),
  todo: boundary.optional(boundary.string),
});

function parseReportRequest(value: PaneCommandValue): RunpaneReportRequest {
  if (!isRecord(value)) {
    throw new Error('Report request must be an object');
  }
  const decoded = decodeBoundary(value, reportRequestSchema);
  return { ...decoded, paneId: decoded.paneId?.trim() || undefined, panelId: decoded.panelId.trim() };
}

function parsePanelSubmitRequest(value: PaneCommandValue): RunpanePanelSubmitRequest {
  if (!isRecord(value)) {
    throw new Error('Panel submit request must be an object');
  }

  const panelId = optionalString(value.panelId)?.trim();
  if (!panelId) {
    throw new Error('Panel submit request must include panelId');
  }
  const input = optionalString(value.input);
  if (input === undefined) {
    throw new Error('Panel submit request must include input');
  }

  return {
    panelId,
    input,
    operationId: optionalString(value.operationId),
    interrupt: optionalBoolean(value.interrupt),
    asFilePointer: optionalBoolean(value.asFilePointer),
    attachments: parseAttachments(value.attachments, optionalBoolean(value.asFilePointer), 'Panel submit request'),
    source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
    expectReport: optionalBoolean(value.expectReport),
    agentOnly: optionalBoolean(value.agentOnly),
    fromPane: optionalBoolean(value.fromPane),
    from: decodeBoundary(value.from, boundary.optional(boundary.json)),
    expectReply: optionalBoolean(value.expectReply),
  };
}

function parsePanelSubmitComposerRequest(value: PaneCommandValue): RunpanePanelSubmitComposerRequest {
  if (!isRecord(value)) {
    throw new Error('Panel submit-composer request must be an object');
  }

  const panelId = optionalString(value.panelId)?.trim();
  if (!panelId) {
    throw new Error('Panel submit-composer request must include panelId');
  }
  if (
    value.strategy !== undefined &&
    value.strategy !== 'auto' &&
    value.strategy !== 'codex-ctrl-enter' &&
    value.strategy !== 'tab' &&
    value.strategy !== 'enter'
  ) {
    throw new Error('Panel submit-composer strategy must be auto, codex-ctrl-enter, enter, or tab');
  }

  return {
    panelId,
    strategy: value.strategy === undefined
      ? undefined
      : decodeBoundary(value.strategy, boundary.enumeration('auto', 'codex-ctrl-enter', 'enter', 'tab')),
  };
}

function parsePanelRunRequest(value: PaneCommandValue): RunpanePanelRunRequest {
  const request = decodeBoundary(value, boundary.object({
    paneId: boundary.nonEmptyString,
    command: boundary.nonEmptyString,
    title: boundary.optional(boundary.nonEmptyString),
    focus: boundary.optional(boundary.boolean),
    source: boundary.optional(boundary.enumeration('user', 'agent')),
    callerPanelId: boundary.optional(boundary.nonEmptyString),
  }));
  if (!request.command.trim()) throw new Error('Panel run request must include a command');
  return request;
}

function parsePanelWaitRequest(value: PaneCommandValue): RunpanePanelWaitRequest {
  if (!isRecord(value)) {
    throw new Error('Panel wait request must be an object');
  }

  const panelId = optionalString(value.panelId)?.trim();
  if (!panelId) {
    throw new Error('Panel wait request must include panelId');
  }

  const contains = optionalString(value.contains);
  const condition = parseWaitCondition(value.condition, contains);
  if (condition === 'text' && (!contains || contains.length === 0)) {
    throw new Error('Panel wait request with condition "text" must include contains');
  }

  return {
    panelId,
    condition,
    contains,
    timeoutMs: parsePositiveInteger(value.timeoutMs, 'timeoutMs'),
    intervalMs: parsePositiveInteger(value.intervalMs, 'intervalMs'),
    startedAt: optionalString(value.startedAt),
    outputLimit: parsePositiveInteger(value.outputLimit, 'outputLimit'),
  };
}

function parseAgentDoctorRequest(value: PaneCommandValue): RunpaneAgentDoctorRequest {
  if (!isRecord(value)) {
    throw new Error('Agent doctor request must be an object');
  }
  const agent = optionalAgentId(value.agent);
  if (!agent) {
    throw new Error(`Agent doctor request must include agent: ${[...AGENT_IDS].join(', ')}`);
  }

  return {
    agent,
    repo: value.repo === undefined || value.repo === null || value.repo === ''
      ? undefined
      : parseRepoSelector(value.repo),
  };
}

function parseWaitCondition(value: PaneCommandValue, contains?: string): RunpanePanelWaitCondition | undefined {
  if (value === undefined || value === null || value === '') {
    return contains ? 'text' : undefined;
  }
  if (value === 'initialized' || value === 'ready' || value === 'idle' || value === 'text' || value === 'exit') {
    return value;
  }
  throw new Error('Panel wait condition must be one of: initialized, ready, idle, text, exit');
}

function parseRepoAddRequest(value: PaneCommandValue): Required<Pick<RunpaneRepoAddRequest, 'path' | 'name'>> & Pick<RunpaneRepoAddRequest, 'dryRun'> {
  if (!isRecord(value)) {
    throw new Error('Repo add request must be an object');
  }

  const requestedPath = optionalString(value.path)?.trim();
  if (!requestedPath) {
    throw new Error('Repo add request must include a path');
  }

  const repoPath = expandUserRepoPath(requestedPath);
  const providedName = optionalString(value.name)?.trim();
  const location = resolveProjectRegistration(repoPath);
  const defaultName = path.posix.basename(location.path.replace(/\\/g, '/')) || location.path;

  return {
    path: repoPath,
    name: providedName && providedName.length > 0 ? providedName : defaultName,
    dryRun: optionalBoolean(value.dryRun),
  };
}

/** Project Settings columns, by the name `repos get` and `repos update` use for them. */
/** The project's variables, through the service Project Settings uses. */
function repoProjectEnv(services: AppServices): ProjectEnvService {
  return new ProjectEnvService(services.databaseService);
}

const REPO_SETTING_COLUMNS = {
  name: 'name',
  buildScript: 'build_script',
  runScript: 'run_script',
  archiveScript: 'archive_script',
  worktreeFolder: 'worktree_folder',
  openIdeCommand: 'open_ide_command',
  systemPrompt: 'system_prompt',
} as const satisfies Record<RunpaneRepoTextSettingField, keyof UpdateProjectRequest & keyof Project>;

const REPO_SETTING_FIELDS: readonly RunpaneRepoTextSettingField[] = [
  'name', 'buildScript', 'runScript', 'archiveScript', 'worktreeFolder', 'openIdeCommand', 'systemPrompt',
];

const repoSettingValueSchema = boundary.nullable(boundary.string);

function isRepoSettingField(key: string): key is RunpaneRepoSettingField {
  return key === 'envVars' || key === 'extraDirectories' || REPO_SETTING_FIELDS.some(field => field === key);
}

const repoEnvVarSchema = boundary.union(
  boundary.object({ key: boundary.string, source: boundary.literal('plain'), value: boundary.string }),
  boundary.object({ key: boundary.string, source: boundary.literal('keychain'), service: boundary.string, account: boundary.string }),
  boundary.object({ key: boundary.string, source: boundary.literal('secret'), project: boundary.string, name: boundary.string }),
);
const repoEnvVarsUpdateSchema = boundary.object({
  set: boundary.optional(boundary.array(repoEnvVarSchema)),
  remove: boundary.optional(boundary.array(boundary.string)),
});

function parseRepoEnvVarsUpdate(value: PaneCommandValue): RunpaneRepoEnvVarsUpdate {
  // Values in `set` are never echoed: an agent may have put a secret in a plain variable.
  if (isRecord(value) && Array.isArray(value.set) && value.set.some(entry => isRecord(entry) && entry.source === 'secret' && 'value' in entry)) {
    throw new PaneError(
      'ERR_RUNPANE_REPO_SETTINGS_INVALID',
      'envVars cannot set a Pane secret\'s value. Nothing was changed.',
      'Set the value with `printf %s "$VALUE" | runpane secrets set --project <p> --name <N> --yes`, then reference it here as {"source":"secret","project":"<p>","name":"<N>"}.',
    );
  }
  let update: RunpaneRepoEnvVarsUpdate;
  try {
    update = decodeBoundary(value, repoEnvVarsUpdateSchema);
  } catch {
    throw invalidRepoSettings('envVars must be { set?: [{key, source: plain|keychain|secret, ...}], remove?: [NAME] }.');
  }
  if (!update.set?.length && !update.remove?.length) throw invalidRepoSettings('envVars changes no variables.');
  return update;
}

/** `current` with each `set` entry added or replacing the same key in place, then each `remove` key dropped. */
function applyRepoEnvVarsUpdate(current: readonly ProjectEnvVar[], update: RunpaneRepoEnvVarsUpdate): ProjectEnvVar[] {
  const next = [...current];
  for (const variable of update.set ?? []) {
    const index = next.findIndex(existing => existing.key === variable.key);
    if (index >= 0) next[index] = variable;
    else next.push(variable);
  }
  const removed = new Set(update.remove ?? []);
  return next.filter(variable => !removed.has(variable.key));
}

function parseRepoSettingValue(field: RunpaneRepoTextSettingField, value: PaneCommandValue): string | null {
  try {
    return decodeBoundary(value, repoSettingValueSchema);
  } catch {
    throw invalidRepoSettings(`${field} must be a string or null.`);
  }
}

function invalidRepoSettings(message: string): PaneError {
  return new PaneError(
    'ERR_RUNPANE_REPO_SETTINGS_INVALID',
    `${message} Nothing was changed.`,
    `Settings are ${REPO_SETTING_FIELDS.join(', ')}, extraDirectories, envVars. See the current values with \`runpane repos get --repo <selector> --json\`.`,
  );
}

async function parseRepoUpdateRequest(value: PaneCommandValue, database: AppServices['databaseService']): Promise<RunpaneRepoUpdateRequest & { project: Project }> {
  if (!isRecord(value)) throw invalidRepoSettings('The repo update request must be an object.');
  if (value.repo === undefined) throw invalidRepoSettings('The repo update request must name a repo.');
  const raw = value.settings;
  if (!isRecord(raw)) throw invalidRepoSettings('The repo update request must include a settings object.');
  const unknown = Object.keys(raw).filter(key => !isRepoSettingField(key));
  if (unknown.length > 0) throw invalidRepoSettings(`Unknown repo setting(s): ${unknown.join(', ')}.`);
  const settings: RunpaneRepoSettingsUpdate = {};
  const repo = parseRepoSelector(value.repo);
  const project = resolveRepoSelector(database.getAllProjects(), repo);
  if (raw.extraDirectories !== undefined) settings.extraDirectories = await projectDirectories(raw.extraDirectories, project, database);
  if (raw.envVars !== undefined) settings.envVars = parseRepoEnvVarsUpdate(raw.envVars);
  for (const field of REPO_SETTING_FIELDS) {
    if (raw[field] === undefined) continue;
    const setting = parseRepoSettingValue(field, raw[field]);
    if (field === 'name') {
      const name = setting?.trim();
      if (!name) throw invalidRepoSettings('name cannot be empty; a repo always has a name.');
      settings.name = name;
      continue;
    }
    // The settings dialog saves an emptied field as null, which brings back the config-file fallback.
    const trimmed = field === 'worktreeFolder' ? setting?.trim() : setting;
    settings[field] = trimmed && trimmed.trim() ? trimmed : null;
  }
  if (Object.keys(settings).length === 0) throw invalidRepoSettings('The repo update request changes no settings.');
  return { project, repo, settings, dryRun: optionalBoolean(value.dryRun) === true };
}

function toProjectSettingsUpdate(settings: RunpaneRepoSettingsUpdate): UpdateProjectRequest {
  const updates: UpdateProjectRequest = {};
  for (const field of REPO_SETTING_FIELDS) {
    const setting = settings[field];
    if (setting === undefined) continue;
    if (field === 'name') {
      if (setting !== null) updates.name = setting;
    } else {
      updates[REPO_SETTING_COLUMNS[field]] = setting;
    }
  }
  return updates;
}

function changedRepoSettings(project: Project, updates: UpdateProjectRequest): RunpaneRepoTextSettingField[] {
  return REPO_SETTING_FIELDS.filter(field => {
    const column = REPO_SETTING_COLUMNS[field];
    return updates[column] !== undefined && (updates[column] ?? null) !== (project[column] ?? null);
  });
}

/** The settings dialog's view of a repo: saved values, plus the config-file fallback for each script. */
async function readRepoSettings(services: AppServices, project: Project): Promise<RunpaneRepoSettings> {
  const commandRunner = services.sessionManager.getProjectContextByProjectId(project.id)?.commandRunner ?? new CommandRunner(project);
  const environment = new PathResolver(project).environment;
  const [detected, currentBranch] = await Promise.all([
    detectProjectConfig(project.path, environment, commandRunner).catch(() => null),
    services.worktreeManager.getProjectMainBranch(project.path, commandRunner).catch(() => null),
  ]);
  return {
    name: project.name,
    path: project.path,
    currentBranch,
    worktreeFolder: project.worktree_folder ?? null,
    openIdeCommand: project.open_ide_command ?? null,
    systemPrompt: project.system_prompt ?? null,
    configFile: detected?.source ?? null,
    buildScript: repoScriptSetting(project.build_script, detected?.setup, detected),
    runScript: repoScriptSetting(project.run_script, detected?.run, detected),
    archiveScript: repoScriptSetting(project.archive_script, detected?.archive, detected),
    extraDirectories: project.extra_directories ?? [],
    envVars: repoProjectEnv(services).list(project.id),
  };
}

function repoScriptSetting(saved: string | null | undefined, detectedCommand: string | undefined, detected: DetectedProjectConfig | null): RunpaneRepoScriptSetting {
  const value = saved || null;
  const fallback = detectedCommand && detected ? { command: detectedCommand, source: detected.source } : null;
  return {
    value,
    fallback,
    effective: value ? { command: value, source: 'Project Settings' } : fallback,
  };
}

function parseRepoRenameRequest(value: PaneCommandValue): RunpaneRepoRenameRequest {
  if (!isRecord(value)) {
    throw new Error('Repo rename request must be an object');
  }
  const repo = optionalString(value.repo)?.trim();
  if (!repo) {
    throw new Error('Repo rename request must include a repo selector');
  }
  const name = optionalString(value.name)?.trim();
  if (!name) {
    throw new Error('Repo rename request must include a non-empty name');
  }
  return { repo, name };
}

function resolvePane(sessionManager: AppServices['sessionManager'], paneId: string): Session {
  const session = sessionManager.getSession(paneId);
  if (!session) {
    throw paneNotFound(paneId);
  }
  return session;
}

/**
 * `runpane sessions switch-profile` and `reload-profile` (T-171) change a profile only on the computer
 * the command runs on (T-63 review F-1). Every remote caller is refused, the owner's own devices too.
 */
function refuseRemoteProfileChange(outcome: string): void {
  if (!isRemotePaneCommand()) return;
  throw new PaneError('SESSION_PROFILE_LOCAL_ONLY', `A Session's profile changes only from Pane on the computer it runs on. ${outcome}`, 'Right-click the Session in Pane on that computer, or run runpane sessions switch-profile there.');
}

/**
 * The Session menu's Switch and Reload profile: from this computer, or from another computer proved to
 * be its owner's (T-220). Any other remote caller is refused, and so is a request that names the agent
 * tab it came from. A request from the owner's computer that names none can't be told from a click.
 */
export function refuseProfileChangeUnlessOwner(outcome: string): void {
  if (!isRemotePaneCommand() || (ownerDevicePaneCaller() && !paneCommandCaller())) return;
  if (ownerLoginOffPaneCaller()) {
    throw new PaneError('SESSION_PROFILE_LOCAL_ONLY',
      `This is my computer is turned off for a computer saved on the one this Session runs on, so a Tailscale login alone can't change its profile. ${outcome}`,
      'On the computer the Session runs on, open Settings › Remote Access › Computers, expand the computer you asked from and choose This is my computer (link the two first if they aren\'t linked). Then restart Pane on the computer you asked from.');
  }
  throw new PaneError('SESSION_PROFILE_LOCAL_ONLY',
    `A Session's profile changes only from Pane on the computer it runs on, or on another computer its owner marked as theirs. ${outcome}`,
    'Right-click the Session in Pane on the computer it runs on. If you own both computers, open Settings › Remote Access › Computers there, expand the other computer and choose This is my computer, then restart Pane on the other computer.');
}

/** Options a Pane caller adds to `runpane:sessions:create`: `terminal` keeps the agent out of a chat tab. */
const createSessionOptions = boundary.object({ terminal: boundary.optional(boundary.boolean) });

/**
 * Updates a Session; `archived: true` also archives the Panes associated with it (see
 * `archiveSessionPanesWith`) and returns what happened to each in `panes`.
 */
export async function updateOrchestrationSession(
  services: AppServices,
  commandRegistry: PaneCommandRegistry,
  selector: OrchestrationSessionSelector,
  input: OrchestrationSessionUpdateInput,
  selection?: OrchestrationSessionArchiveSelection,
): Promise<{ session: OrchestrationSessionRecord; panes?: OrchestrationSessionArchivedPanes }> {
  const session = await requireOrchestrationSessionManager(services).update(selector, input);
  if (input.archived !== true) return { session };
  await stopArchivedSessionAgent(commandRegistry, session);
  return { session, panes: await archiveSessionPanesWith(services, commandRegistry, session, selection) };
}

/**
 * Stops an archived Session's own agent tabs, so an archived Session holds no memory. Waits for them to
 * stop, so a restore right after (Undo) starts them again instead of racing the stop. A terminal agent
 * stops at once; a chat tab's agent stops only when idle, as auto-pause does, and one with work in
 * flight runs until its idle release. A Session whose agent was not running gets no pause mark. A
 * failure is logged: the Session is archived either way.
 */
async function stopArchivedSessionAgent(commandRegistry: PaneCommandRegistry, session: Pick<OrchestrationSessionRecord, 'id' | 'internalSessionId'>): Promise<void> {
  const paneId = session.internalSessionId;
  const mark: TerminalPausedMark = { at: new Date().toISOString(), by: 'manual' };
  const terminalRunning = terminalPanelIdsOf([paneId]).some(panelId => terminalPanelManager.isTerminalInitialized(panelId));
  const chats = chatPanelIdsOf([paneId]).filter(panelId => getChatTabManager().isRunning(panelId));
  try {
    const outcomes = await Promise.all([
      terminalRunning ? pausePanes(commandRegistry, [paneId], mark) : { paused: [], failed: [] },
      chats.length > 0 ? getChatTabManager().pause(chats, mark) : { paused: [], failed: [] },
    ]);
    const failed = outcomes.flatMap(outcome => outcome.failed);
    if (failed.length > 0) console.warn(`[Sessions] Archived Session ${session.id}, but ${failed.length} of its tabs did not stop: ${failed.map(item => item.error).join('; ')}`);
  } catch (error) {
    console.warn(`[Sessions] Archived Session ${session.id}, but its agent did not stop: ${reasonOf(error)}`);
  }
}

/**
 * Archives the Session's open Panes after the Session itself. Without a selection every Pane is
 * considered and one the single-Pane archive refuses stays open. With one, only the approved Panes
 * are: `archivePaneIds` are checked again, `forcePaneIds` are archived as the person chose. Each
 * archive waits for its worktree removal, so restoring the Pane right after (Undo) finds no cleanup
 * in flight.
 */
async function archiveSessionPanesWith(
  services: AppServices,
  commandRegistry: PaneCommandRegistry,
  session: Pick<OrchestrationSessionRecord, 'associations'>,
  selection: OrchestrationSessionArchiveSelection | undefined,
): Promise<OrchestrationSessionArchivedPanes> {
  const result: OrchestrationSessionArchivedPanes = { archivedPaneIds: [], keptPanes: [], failedPanes: [] };
  const fetchedRemotes = new Map<string, Promise<void>>();
  for (const pane of openSessionPanes(services, session)) {
    const force = selection?.forcePaneIds.includes(pane.id) ?? false;
    if (selection && !force && !selection.archivePaneIds.includes(pane.id)) continue;
    try {
      const check = await checkPaneArchive(services, pane, false, fetchedRemotes);
      if (check.blockCode && !force) {
        result.keptPanes.push({ paneId: pane.id, name: pane.name, code: check.blockCode });
        continue;
      }
      const { worktreeCleanup } = await archivePaneAndRemoveWorktree(services, commandRegistry, pane, check.worktreeCleanupApplicable, force);
      if (isArchiveCleanupOk(worktreeCleanup)) result.archivedPaneIds.push(pane.id);
      else result.failedPanes.push({ paneId: pane.id, name: pane.name, error: 'Pane was archived but its worktree could not be removed.' });
    } catch (error) {
      result.failedPanes.push({ paneId: pane.id, name: pane.name, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return result;
}

/** To-dos (D-408): why a Pane was kept, in the words the to-do's chat shows. */
const TODO_ARCHIVE_KEPT_REASON = {
  'unsent-input': 'your unsent text',
  'agent-busy': 'an agent is busy',
  'status-unknown': "Pane couldn't check its changes",
  'uncommitted-and-unpushed': 'uncommitted changes and unpushed commits',
  'uncommitted-changes': 'uncommitted changes',
  'unpushed-commits': 'unpushed commits',
} as const satisfies Record<RunpanePaneArchiveBlockCode, string>;

/** What archiving a to-do's own Session did (TodoService.archive). */
export interface TodoSessionArchiveResult {
  archived: string[];
  kept: Array<{ name: string; reason: string }>;
  sessionArchived: boolean;
}

/**
 * To-dos (D-408): archives a to-do's own Session's Panes with Pane archive's usual checks, never
 * forcing. A Pane with uncommitted changes, unpushed commits or a busy agent is kept and named. The
 * Session itself is archived only once none of its Panes are left.
 */
export async function archiveTodoSessionPanes(services: AppServices, commandRegistry: PaneCommandRegistry, sessionId: string): Promise<TodoSessionArchiveResult> {
  const manager = requireOrchestrationSessionManager(services);
  const session = await manager.get({ sessionId });
  const result: TodoSessionArchiveResult = { archived: [], kept: [], sessionArchived: false };
  const fetchedRemotes = new Map<string, Promise<void>>();
  for (const pane of openSessionPanes(services, session)) {
    try {
      const check = await checkPaneArchive(services, pane, false, fetchedRemotes);
      if (check.blockCode) {
        result.kept.push({ name: pane.name, reason: TODO_ARCHIVE_KEPT_REASON[check.blockCode] });
        continue;
      }
      const { worktreeCleanup } = await archivePaneAndRemoveWorktree(services, commandRegistry, pane, check.worktreeCleanupApplicable);
      if (isArchiveCleanupOk(worktreeCleanup)) result.archived.push(pane.name);
      else result.kept.push({ name: pane.name, reason: 'its worktree could not be removed' });
    } catch (error) {
      result.kept.push({ name: pane.name, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  if (result.kept.length === 0) {
    await stopArchivedSessionAgent(commandRegistry, await manager.update({ sessionId }, { archived: true }));
    result.sessionArchived = true;
  }
  return result;
}

/** The Panes archiving this Session would take, each with the code a plain archive refuses it with, if any. Changes nothing. */
export async function previewOrchestrationSessionArchive(
  services: AppServices,
  selector: OrchestrationSessionSelector,
): Promise<OrchestrationSessionArchivePreview> {
  const session = await requireOrchestrationSessionManager(services).get(selector);
  const fetchedRemotes = new Map<string, Promise<void>>();
  const panes = await mapWithConcurrency(
    openSessionPanes(services, session),
    4,
    async (pane): Promise<OrchestrationSessionArchivePane> => {
      // A Pane whose check fails is reported as unsafe, so the person is asked about it and the rest still preview.
      const blockCode = await checkPaneArchive(services, pane, false, fetchedRemotes).then(
        check => check.blockCode,
        (): RunpanePaneArchiveBlockCode => 'status-unknown',
      );
      return { paneId: pane.id, name: pane.name, blocked: blockCode };
    },
  );
  return { sessionId: session.id, panes };
}

/** Each open Pane associated with the Session, once. */
function openSessionPanes(services: AppServices, session: Pick<OrchestrationSessionRecord, 'associations'>): Session[] {
  return [...new Set(session.associations.map(association => association.paneId))]
    .map(paneId => services.sessionManager.getSession(paneId))
    .filter((pane): pane is Session => pane !== undefined && !pane.archived);
}

/**
 * What archiving this Pane would put at risk: agents mid-turn, unsent input and, when archiving
 * removes its worktree, unsaved work there. `blockCode` is why a plain archive refuses it.
 */
async function checkPaneArchive(
  services: AppServices,
  pane: Session,
  removeWorktree: boolean,
  fetchedRemotes?: Map<string, Promise<void>>,
): Promise<{
  safetyCheck: RunpanePaneArchiveSafetyCheck;
  blockCode: RunpanePaneArchiveBlockCode | undefined;
  worktreeCleanupApplicable: boolean;
}> {
  const worktreeCleanupApplicable = ownsRemovableWorktree(services.databaseService.getSession(pane.id))
    || (removeWorktree && removesPaneWorktree(pane, removeWorktree));
  const safetyCheck: RunpanePaneArchiveSafetyCheck = worktreeCleanupApplicable
    ? await computeArchiveSafety(services, pane, fetchedRemotes)
    : { performed: false, reason: archiveCleanupSkipReason(pane), worktreeWillRemain: true };
  withBusyAgents(safetyCheck, pane.id);
  await withUnsentInput(safetyCheck, pane.id);
  return { safetyCheck, blockCode: classifyArchiveBlock(safetyCheck, worktreeCleanupApplicable), worktreeCleanupApplicable };
}

/** Why archive leaves this pane's worktree alone, or undefined when archive removes it. */
function archiveCleanupSkipReason(pane: Session): RunpanePaneArchiveSafetyCheckReason | undefined {
  if (pane.worktreeOwnership === 'external') return 'external-worktree';
  if (pane.isMainRepo) return 'main-repo';
  if (!pane.projectId) return 'missing-project-context';
  return undefined;
}

async function computeArchiveSafety(
  services: AppServices,
  pane: Session,
  fetchedRemotes?: Map<string, Promise<void>>,
): Promise<RunpanePaneArchiveSafetyCheck> {
  const ctx = services.sessionManager.getProjectContext(pane.id);
  if (!ctx) {
    return { performed: false, reason: 'missing-project-context' };
  }

  try {
    // Deliberately bypass gitStatusManager's cache (up to CACHE_TTL_MS stale)
    // and read git plumbing directly: a safety gate must see the current state.
    // The commit checks run first because they may wait on the network; the
    // working-directory check runs last, closest to the removal it guards.
    // What `sessions:delete` itself would refuse (a submodule, a rebase in progress, ...): the counts below can't vouch for it.
    if (await workOnlyHere(pane.worktreePath, ctx.commandRunner)) return { performed: false, reason: 'git-error' };
    const commits = await computeUnpublishedCommits(services, pane, ctx, fetchedRemotes);
    const workingDirectory = await fastCheckWorkingDirectory(pane.worktreePath, ctx.commandRunner.wslContext);
    const hasUncommittedChanges = workingDirectory.hasModified || workingDirectory.hasStaged || workingDirectory.hasConflicts;
    // Agent setup is disposable; ordinary untracked work must still block archive.
    const hasUntrackedFiles = workingDirectory.hasUntracked && await hasUntrackedWork(pane.worktreePath, ctx.commandRunner);
    return { performed: true, hasUncommittedChanges, hasUntrackedFiles, ...commits };
  } catch {
    return { performed: false, reason: 'git-error' };
  }
}

type ArchiveCommitEvidence = Omit<RunpanePaneArchiveSafetyCheck, 'performed' | 'hasUncommittedChanges' | 'hasUntrackedFiles'>;

/** Fetch `(projectPath, remote)` at most once across a bulk archive/preview pass. */
async function fetchRemoteOnce(
  projectPath: string,
  remote: string,
  worktreePath: string,
  commandRunner: CommandRunner,
  fetchedRemotes?: Map<string, Promise<void>>,
): Promise<void> {
  const runFetch = () =>
    commandRunner
      .execFile('git', ['fetch', '--no-tags', '--prune', '--', remote], worktreePath, { timeout: 30000 })
      .then(() => undefined);

  if (!fetchedRemotes) {
    await runFetch();
    return;
  }

  const key = `${projectPath}\0${remote}`;
  let inflight = fetchedRemotes.get(key);
  if (!inflight) {
    inflight = runFetch();
    fetchedRemotes.set(key, inflight);
  }
  await inflight;
}

async function computeUnpublishedCommits(
  services: AppServices,
  pane: Session,
  ctx: NonNullable<ReturnType<AppServices['sessionManager']['getProjectContext']>>,
  fetchedRemotes?: Map<string, Promise<void>>,
): Promise<ArchiveCommitEvidence> {
  const upstream = await services.worktreeManager.getUpstream(pane.worktreePath, ctx.commandRunner);
  let upstreamGone = false;
  if (upstream) {
    const remote = await resolveUpstreamRemote(pane.worktreePath, upstream, ctx.commandRunner);
    await fetchRemoteOnce(ctx.project?.path ?? pane.worktreePath, remote, pane.worktreePath, ctx.commandRunner, fetchedRemotes);
    // `--prune` deletes the tracking ref when the remote branch was deleted,
    // which GitHub does after merging a PR. Fall through to the no-upstream path.
    upstreamGone = !await refExists(pane.worktreePath, upstream, ctx.commandRunner);
    if (!upstreamGone) {
      const unpushedCommitDetails = await listCommitsAhead(pane.worktreePath, [upstream], ctx.commandRunner.wslContext);
      return {
        hasUpstream: true,
        upstream,
        upstreamRefreshed: true,
        unpushedCommits: unpushedCommitDetails.length,
        unpushedCommitDetails,
      };
    }
  }

  // No upstream (never pushed, detached HEAD, or the remote branch is gone):
  // a commit is saved only when a remote-tracking branch or the local base
  // branch contains it. A stored base that is a commit or revision expression
  // (`HEAD^0`, a SHA) names no branch, so it proves nothing.
  const baseBranch = `refs/heads/${await services.worktreeManager.getSessionLocalBaseBranch(pane, ctx)}`;
  const savedRefs = await isBranchRef(pane.worktreePath, baseBranch, ctx.commandRunner) ? ['--remotes', baseBranch] : ['--remotes'];
  const unpushedCommitDetails = await listCommitsAhead(pane.worktreePath, savedRefs, ctx.commandRunner.wslContext);
  // A squash or rebase merge leaves those commits outside the base branch.
  // A merged PR whose head is exactly HEAD proves they reached the remote.
  const mergedViaPr = unpushedCommitDetails.length > 0
    ? await findMergedPullRequestForHead(pane.worktreePath, ctx.project.path, ctx.commandRunner)
    : undefined;
  return {
    hasUpstream: Boolean(upstream),
    upstream: upstream ?? undefined,
    upstreamRefreshed: Boolean(upstream),
    upstreamGone: upstreamGone || undefined,
    unpushedCommits: mergedViaPr ? 0 : unpushedCommitDetails.length,
    unpushedCommitDetails: mergedViaPr ? [] : unpushedCommitDetails,
    mergedViaPr,
  };
}

/** Whether `ref` is exactly an existing ref, not a revision expression that resolves to a commit. */
async function isBranchRef(worktreePath: string, ref: string, commandRunner: CommandRunner): Promise<boolean> {
  try {
    await commandRunner.execFile('git', ['show-ref', '--verify', '--quiet', ref], worktreePath, { silent: true, timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

async function refExists(worktreePath: string, ref: string, commandRunner: CommandRunner): Promise<boolean> {
  try {
    await commandRunner.execFile('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], worktreePath, { silent: true });
    return true;
  } catch {
    return false;
  }
}

const mergedPullRequestListSchema = boundary.array(boundary.object({
  number: boundary.number,
  headRefOid: boundary.string,
}));

/**
 * The merged pull request whose head commit is this worktree's HEAD, if any.
 * Missing, unauthenticated, or offline `gh` means no evidence, never an error.
 *
 * `gh` runs in the repository root, which has the same remotes as the
 * worktree. On Windows a `gh.exe` can hold its working directory briefly after
 * the call returns, which would block removing the worktree.
 */
async function findMergedPullRequestForHead(
  worktreePath: string,
  repoPath: string,
  commandRunner: CommandRunner,
): Promise<RunpanePaneArchiveMergedPr | undefined> {
  try {
    const headResult = await commandRunner.execFile('git', ['rev-parse', 'HEAD'], worktreePath, { silent: true, timeout: 10_000 });
    const head = headResult.stdout.trim();
    if (!head) return undefined;
    const { stdout } = await commandRunner.execFile(
      'gh',
      ['pr', 'list', '--search', head, '--state', 'merged', '--json', 'number,headRefOid', '--limit', '20'],
      repoPath,
      { silent: true, timeout: GH_PR_LOOKUP_TIMEOUT_MS },
    );
    const pullRequests = decodeBoundary(JSON.parse(stdout.trim() || '[]'), mergedPullRequestListSchema);
    const match = pullRequests.find(pullRequest => pullRequest.headRefOid === head);
    return match ? { number: match.number, headOid: match.headRefOid } : undefined;
  } catch {
    return undefined;
  }
}

/** Whether archiving removes the Pane's worktree: always a Pane-managed one, an adopted one only on request. */
function removesPaneWorktree(pane: Session, removeWorktree: boolean): boolean {
  return Boolean(pane.projectId)
    && !pane.isMainRepo
    && (pane.worktreeOwnership !== 'external' || removeWorktree);
}

/** `--remove-worktree` never deletes an adopted path that is the repository's main checkout or another repository. */
async function assertRemovableWorktree(services: AppServices, pane: Session, removeWorktree: boolean): Promise<void> {
  if (!removeWorktree || pane.worktreeOwnership !== 'external' || !removesPaneWorktree(pane, removeWorktree)) return;
  const repo = services.sessionManager.getProjectForSession(pane.id);
  const ctx = services.sessionManager.getProjectContext(pane.id);
  if (!repo || !ctx) return;
  const worktree = await classifyWorktree(pane.worktreePath, repo.path, ctx.commandRunner);
  if (worktree.kind === 'main') {
    throw new Error(`Pane ${pane.id} is the repository's main checkout (${pane.worktreePath}); --remove-worktree only removes linked worktrees.`);
  }
  if (worktree.kind === 'foreign') {
    throw new Error(`Pane ${pane.id} is a checkout of a different repository (${pane.worktreePath}); --remove-worktree will not delete it.`);
  }
}

/**
 * Archives the Pane through `sessions:delete`, exactly like the UI, and waits
 * for its worktree to be removed. A large worktree reports `completed` with
 * `trashDeletion: 'pending'`: git has forgotten it and its files are being
 * deleted from quarantine. Durable cleanup reserves its path until finished.
 */
async function archivePaneAndRemoveWorktree(
  services: AppServices,
  commandRegistry: PaneCommandRegistry,
  pane: Session,
  removesWorktree: boolean,
  force = false,
): Promise<WorktreeCleanupOutcome> {
  // The archive checks once more, right before it deletes; --force is the person's word to go on anyway.
  const options = { ...(removesWorktree && pane.worktreeOwnership === 'external' && { removeExternalWorktree: true }), ...(force && { checked: true }) };
  const deleteArgs: PaneCommandValue[] = Object.keys(options).length > 0 ? [pane.id, options] : [pane.id];
  const deadline = Date.now() + DEFAULT_ARCHIVE_CLEANUP_TIMEOUT_MS;
  const deleteResult = decodeBoundary(
    await commandRegistry.invoke('sessions:delete', deleteArgs),
    boundary.object({
      success: boundary.boolean,
      error: boundary.optional(boundary.string),
      code: boundary.optional(boundary.string),
      causeCode: boundary.optional(boundary.string),
      next: boundary.optional(boundary.string),
    }),
  );
  if (!deleteResult.success) {
    const { error, next } = deleteResult;
    const code = deleteResult.causeCode ?? deleteResult.code;
    const retry = `runpane panes archive --pane ${pane.id}${options.removeExternalWorktree ? ' --remove-worktree' : ''} --yes`;
    let advice = 'Resolve the reported problem.';
    if (['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(code ?? '')) advice = 'Close programs using the path and check its permissions.';
    else if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') advice = 'Wait for the database lock to clear.';
    else if (error?.includes('PID ')) advice = 'Check whether that process is still running and wait for it to exit.';
    throw new PaneError(code ?? 'ERR_PANE_ARCHIVE_FAILED', error ?? `Failed to archive Pane ${pane.id}`, next ?? `${advice} Retry with \`${retry}\`.`);
  }

  if (!removesWorktree) return { worktreeCleanup: 'not-applicable' };
  if (services.archiveProgressManager) return waitForArchiveProgressCompletion(services.archiveProgressManager, pane.id, Math.max(0, deadline - Date.now()));
  return { worktreeCleanup: await waitForWorktreeRemovalByPolling(pane.worktreePath, DEFAULT_ARCHIVE_CLEANUP_TIMEOUT_MS) };
}

interface WorktreeCleanupOutcome {
  worktreeCleanup: RunpaneWorktreeCleanupState;
  trashDeletion?: RunpaneWorktreeTrashDeletion;
  cleanupError?: string;
  remainingPath?: string;
}

/**
 * The archive still succeeded when removal is only slow: the Pane is archived
 * and removal keeps running in the background. Only `failed` is an error.
 */
function isArchiveCleanupOk(worktreeCleanup: RunpaneWorktreeCleanupState): boolean {
  return worktreeCleanup !== 'failed';
}

/**
 * `runpane panes archive --session <id|name> --merged`: archives every Pane
 * associated with the Session whose PR is confirmed merged and whose worktree
 * holds no unsaved work. Any other PR state is skipped with its reason, which
 * also protects a worker that pushed but has not opened its PR yet. The PR is
 * looked up first, so the local safety check runs last, right before removal;
 * anything it blocks is skipped with the same block code a single archive uses.
 */
async function archiveSessionPanes(
  services: AppServices,
  commandRegistry: PaneCommandRegistry,
  request: RunpanePaneArchiveBulkRequest,
): Promise<RunpanePaneArchiveBulkResult> {
  const record = await requireOrchestrationSessionManager(services).get({ sessionId: request.sessionId });
  const removeWorktree = Boolean(request.removeWorktree);
  const paneIds = [...new Set(record.associations.map(association => association.paneId))];
  const fetchedRemotes = new Map<string, Promise<void>>();

  type PrecheckedPane =
    | { kind: 'done'; item: RunpanePaneArchiveBulkItem }
    | {
        kind: 'archive';
        pane: Session;
        base: { paneId: string; name: string; worktreePath: string };
        repoKey: string;
        pr: RunpanePaneArchivePrStatus;
      };

  // Phase 1: bounded read-only pre-check (and full dry-run) with deduplicated per-(repo, remote) fetches.
  const evaluated = await mapWithConcurrency(paneIds, 4, async (paneId): Promise<PrecheckedPane> => {
    const pane = services.sessionManager.getSession(paneId);
    if (!pane) {
      return { kind: 'done', item: { paneId, outcome: 'skipped', skipped: { code: 'missing-pane', message: 'Pane no longer exists.' } } };
    }
    const base = { paneId, name: pane.name, worktreePath: pane.worktreePath };
    if (pane.archived) {
      return { kind: 'done', item: { ...base, outcome: 'skipped', skipped: { code: 'already-archived', message: 'Pane is already archived.' } } };
    }
    if (pane.isMainRepo || !pane.projectId) {
      return {
        kind: 'done',
        item: { ...base, outcome: 'skipped', skipped: { code: 'main-repo', message: 'Pane runs in the repository checkout, not a worktree; archive it by --pane.' } },
      };
    }

    try {
      await assertRemovableWorktree(services, pane, removeWorktree);
      const removesWorktree = removesPaneWorktree(pane, removeWorktree);
      const pr = await findPrStatusForPane(services, paneId);
      const prSkip = describeUnmergedPr(pr, paneId, Boolean(request.dryRun), Boolean(request.closed));
      if (prSkip) {
        return { kind: 'done', item: { ...base, outcome: 'skipped', skipped: prSkip, pr } };
      }
      // Evaluate every Pane, including adopted ones that keep their worktree:
      // --merged selects by evidence, not by what archiving deletes.
      const safetyCheck = await withUnsentInput(withBusyAgents(await computeArchiveSafety(services, pane, fetchedRemotes), paneId), paneId);
      if (!removesWorktree) safetyCheck.worktreeWillRemain = true;
      const blockCode = classifyArchiveBlock(safetyCheck, true);
      if (blockCode) {
        return {
          kind: 'done',
          item: {
            ...base,
            outcome: 'skipped',
            skipped: { code: blockCode, message: describeBulkArchiveBlock(blockCode, safetyCheck, paneId, Boolean(request.dryRun)) },
            pr,
            safetyCheck,
          },
        };
      }
      if (request.dryRun) {
        const scratch = await paneScratchUsage(pane.id, removesWorktree ? pane.worktreePath : undefined, archiveRetentionDays(services.configManager.getConfig()));
        return { kind: 'done', item: { ...base, outcome: 'would-archive', pr, safetyCheck, scratch } };
      }
      const repoKey = services.sessionManager.getProjectForSession(pane.id)?.path ?? String(pane.projectId);
      return { kind: 'archive', pane, base, repoKey, pr };
    } catch (error) {
      return { kind: 'done', item: { ...base, outcome: 'failed', error: error instanceof Error ? error.message : String(error) } };
    }
  });

  // Phase 2: actual removals, serialized FIFO per repository while preserving input order.
  // Revalidate live local safety inside the repository lock right before removal so edits,
  // unsent input, new commits, or agent turns started while other panes were checked/removed
  // are never bypassed. Reusing `fetchedRemotes` avoids redundant network fetches.
  const repoArchiveChains = new Map<string, Promise<void>>();
  const withRepoArchiveLock = <T>(repoKey: string, task: () => Promise<T>): Promise<T> => {
    const prev = repoArchiveChains.get(repoKey) ?? Promise.resolve();
    const next = prev.then(task, task);
    const settled = next.then(() => undefined, () => undefined);
    repoArchiveChains.set(repoKey, settled);
    return next;
  };

  const items: RunpanePaneArchiveBulkItem[] = await mapWithConcurrency(
    evaluated,
    4,
    async (entry): Promise<RunpanePaneArchiveBulkItem> => {
      if (entry.kind === 'done') return entry.item;
      return withRepoArchiveLock(entry.repoKey, async () => {
        try {
          const currentPane = services.sessionManager.getSession(entry.pane.id);
          if (!currentPane) {
            return { paneId: entry.pane.id, outcome: 'skipped', skipped: { code: 'missing-pane', message: 'Pane no longer exists.' } };
          }
          if (currentPane.archived) {
            return { ...entry.base, outcome: 'skipped', skipped: { code: 'already-archived', message: 'Pane is already archived.' } };
          }
          await assertRemovableWorktree(services, currentPane, removeWorktree);
          const removesWorktree = removesPaneWorktree(currentPane, removeWorktree);
          const safetyCheck = await withUnsentInput(
            withBusyAgents(await computeArchiveSafety(services, currentPane, fetchedRemotes), currentPane.id),
            currentPane.id,
          );
          if (!removesWorktree) safetyCheck.worktreeWillRemain = true;
          const blockCode = classifyArchiveBlock(safetyCheck, true);
          if (blockCode) {
            return {
              ...entry.base,
              outcome: 'skipped',
              skipped: {
                code: blockCode,
                message: describeBulkArchiveBlock(blockCode, safetyCheck, currentPane.id, false),
              },
              pr: entry.pr,
              safetyCheck,
            };
          }

          const cleanup = await archivePaneAndRemoveWorktree(services, commandRegistry, currentPane, removesWorktree);
          const cleanupOk = isArchiveCleanupOk(cleanup.worktreeCleanup);
          return {
            ...entry.base,
            outcome: cleanupOk ? 'archived' : 'failed',
            error: cleanupOk ? undefined : `Pane was archived but its worktree could not be removed${cleanup.cleanupError ? `: ${cleanup.cleanupError}` : '.'}`,
            pr: entry.pr,
            safetyCheck,
            ...cleanup,
          };
        } catch (error) {
          return { ...entry.base, outcome: 'failed', error: error instanceof PaneError ? paneErrorText(error) : reasonOf(error) };
        }
      });
    },
  );

  const failed = items.filter(item => item.outcome === 'failed').length;
  return {
    ok: failed === 0,
    sessionId: record.id,
    merged: true,
    closed: request.closed ? true : undefined,
    dryRun: request.dryRun ? true : undefined,
    removeWorktree,
    archived: items.filter(item => item.outcome === 'archived' || item.outcome === 'would-archive').length,
    skipped: items.filter(item => item.outcome === 'skipped').length,
    failed,
    items,
  };
}

async function resolveUpstreamRemote(
  worktreePath: string,
  upstream: string,
  commandRunner: CommandRunner,
): Promise<string> {
  const { stdout } = await commandRunner.execAsync('git remote', worktreePath);
  const remote = stdout
    .split('\n')
    .map(value => value.trim())
    .filter(Boolean)
    .sort((left, right) => right.length - left.length)
    .find(value => upstream.startsWith(`${value}/`));
  if (!remote) {
    throw new Error(`Could not resolve remote for upstream ${upstream}`);
  }
  return remote;
}

const PR_STATUS_TIMEOUT_MS = 20_000;

/**
 * The Pane's PR state by its branch, after dropping cached PR results. A failed,
 * unavailable or slow lookup is `unknown`, which a `--merged` sweep skips.
 */
export async function findPrStatusForPane(services: AppServices, paneId: string): Promise<RunpanePaneArchivePrStatus> {
  const gitStatus = services.gitStatusManager;
  try {
    const projectPath = services.sessionManager.getProjectForSession?.(paneId)?.path;
    if (projectPath) gitStatus.invalidatePrCache(projectPath);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), PR_STATUS_TIMEOUT_MS); });
    const lookup = await Promise.race([gitStatus.lookupPrForPane(paneId), timeout]).finally(() => clearTimeout(timer));
    if (lookup === 'timeout') return { state: 'unknown', reason: 'GitHub did not answer within 20 seconds.' };
    if (!lookup) return { state: 'unknown', reason: 'The Pane\'s branch could not be read.' };
    if (!lookup.ok) {
      const detail = lookup.error instanceof Error ? ` (${lookup.error.message})` : '';
      return { state: 'unknown', reason: `GitHub could not be reached${detail}.` };
    }
    const { prNumber, prState } = lookup.pr ?? {};
    if (prNumber === undefined) return { state: 'none' };
    if (prState === 'MERGED') return { state: 'merged', number: prNumber };
    if (prState === 'CLOSED') return { state: 'closed', number: prNumber };
    return { state: 'open', number: prNumber };
  } catch {
    return { state: 'unknown', reason: 'The PR lookup failed.' };
  }
}

/** Why a `--merged` sweep keeps this Pane, or undefined when its PR merged. */
function describeUnmergedPr(
  pr: RunpanePaneArchivePrStatus,
  paneId: string,
  dryRun: boolean,
  includeClosed: boolean,
): { code: RunpanePaneArchiveBulkSkipCode; message: string } | undefined {
  const kept = dryRun ? 'Would keep the Pane' : 'Kept the Pane';
  if (pr.state === 'closed' && includeClosed) return undefined;
  switch (pr.state) {
    case 'merged':
      return undefined;
    case 'open':
      return { code: 'pr-open', message: `PR #${pr.number} is still open. ${kept} for its review, fix and QA tabs; rerun the sweep after the PR merges.` };
    case 'closed':
      return { code: 'pr-not-merged', message: `PR #${pr.number} was closed without merging. ${kept}; if the work is abandoned, archive it with \`runpane panes archive --pane ${paneId}\`, or rerun the sweep with --closed.` };
    case 'none':
      return { code: 'pr-not-merged', message: `The Pane's branch has no PR yet. ${kept}; rerun the sweep after its PR merges, or archive it with \`runpane panes archive --pane ${paneId}\` if it needs no PR.` };
    case 'unknown':
      return { code: 'pr-status-unknown', message: `The PR state is unknown: ${pr.reason} ${kept}; rerun the sweep once GitHub answers, or check the PR and archive it with \`runpane panes archive --pane ${paneId}\`.` };
  }
}

/** Without the shell Pane adds to every new Pane, until someone opens it. */
function terminalAndChatTabs(paneId: string): ToolPanel[] {
  const panels = panelManager.getPanelsForSession(paneId);
  const dock = getDockTerminalPanel(panels);
  const unopened = dock && !terminalPanelManager.isTerminalInitialized(dock.id) ? dock.id : undefined;
  return panels.filter(panel => (panel.type === 'terminal' && panel.id !== unopened) || panel.type === 'chat');
}

/**
 * `working` or `blocked` when the panel's agent is mid-turn or waiting for an answer. Only agent
 * tabs count: Pane reports any terminal printing output as working, and a dev server is not a turn.
 */
function agentBusyState(panel: ToolPanel): 'working' | 'blocked' | undefined {
  // A chat tab whose agent exited reads as blocked (it needs a restart), but no turn is running.
  const state = panel.type === 'chat'
    ? getChatTabManager().isRunning(panel.id) ? getChatTabManager().agentState(panel.id) : undefined
    : panel.type === 'terminal' && panelToSummary(panel).isCliPanel ? terminalPanelManager.getAgentStatus(panel.id) : undefined;
  return state === 'working' || state === 'blocked' ? state : undefined;
}

/** Record the Pane's agents that are mid-turn on the safety check; archiving would stop them. */
function withBusyAgents(check: RunpanePaneArchiveSafetyCheck, paneId: string): RunpanePaneArchiveSafetyCheck {
  const busyAgents = panelManager.getPanelsForSession(paneId).flatMap((panel): RunpanePaneArchiveBusyAgent[] => {
    const state = agentBusyState(panel);
    return state ? [{ panelId: panel.id, title: panel.title, state }] : [];
  });
  if (busyAgents.length > 0) check.busyAgents = busyAgents;
  return check;
}

/** Record the Pane's tabs holding unsent or unsaved input; archiving would lose it. */
async function withUnsentInput(check: RunpanePaneArchiveSafetyCheck, paneId: string): Promise<RunpanePaneArchiveSafetyCheck> {
  const unsentInput = await paneUnsentInput(paneId);
  if (unsentInput.length > 0) check.unsentInput = unsentInput;
  return check;
}

/** The Pane's tabs holding input the person typed that archiving would lose. */
export async function paneUnsentInput(paneId: string): Promise<RunpanePaneArchiveUnsentInput[]> {
  const unsentInput: RunpanePaneArchiveUnsentInput[] = [];
  for (const panel of panelManager.getPanelsForSession(paneId)) {
    const kind = panelUnsentInput(panel, await livePanelScreen(panel));
    if (kind) unsentInput.push({ panelId: panel.id, title: panel.title, kind });
  }
  return unsentInput;
}

function describeUnsentInput(check: RunpanePaneArchiveSafetyCheck): string {
  return (check.unsentInput ?? [])
    .map(input => `${input.title} (panel ${input.panelId}) ${input.kind === 'editor' ? 'has unsaved edits' : 'has text typed but not sent'}`)
    .join('; ');
}

function describeBusyAgents(check: RunpanePaneArchiveSafetyCheck): string {
  return (check.busyAgents ?? [])
    .map(agent => `${agent.title} (panel ${agent.panelId}) is ${agent.state === 'working' ? 'mid-turn' : 'waiting for an answer'}`)
    .join('; ');
}

function classifyArchiveBlock(check: RunpanePaneArchiveSafetyCheck, applicable: boolean): RunpanePaneArchiveBlockCode | undefined {
  // Archiving stops every agent in the Pane, whether or not its worktree is removed.
  // Archiving stops every terminal and closes every editor, losing a draft or unsaved edits. Typing
  // into an idle agent can briefly read as working, so the draft, what archiving would lose, comes first.
  if (check.unsentInput?.length) return 'unsent-input';
  if (check.busyAgents?.length) return 'agent-busy';
  if (!applicable) {
    return undefined;
  }
  if (!check.performed) {
    return 'status-unknown';
  }

  const dirty = Boolean(check.hasUncommittedChanges || check.hasUntrackedFiles);
  const unpushed = (check.unpushedCommits ?? 0) > 0;
  if (dirty && unpushed) return 'uncommitted-and-unpushed';
  if (dirty) return 'uncommitted-changes';
  if (unpushed) return 'unpushed-commits';
  return undefined;
}

/** A sweep cannot take --force, so its next step is to save the work or archive the Pane by itself. */
function describeBulkArchiveBlock(code: RunpanePaneArchiveBlockCode, check: RunpanePaneArchiveSafetyCheck, paneId: string, dryRun: boolean): string {
  const kept = dryRun ? 'Would keep the Pane' : 'Kept the Pane';
  const discard = `\`runpane panes archive --pane ${paneId} --force\``;
  const unpushedCount = check.unpushedCommits ?? 0;
  const unpushedPhrase = unpushedCount === 1 ? '1 commit' : `${unpushedCount} commits`;
  switch (code) {
    case 'agent-busy':
      return `${describeBusyAgents(check)}. ${kept}, since archiving would stop it. Rerun the sweep once it is idle (\`runpane panels wait --panel <id> --for idle\`).`;
    case 'unsent-input':
      return `${describeUnsentInput(check)}. ${kept}, since archiving would lose it. Rerun the sweep once it is sent, saved or cleared.`;
    case 'uncommitted-and-unpushed':
      return `The worktree has uncommitted or untracked changes and ${unpushedPhrase} on no remote or base branch. ${kept}, since removing the worktree would lose that work. Commit and push it, then rerun the sweep; to discard it instead, run ${discard}.`;
    case 'uncommitted-changes':
      return `The worktree has uncommitted or untracked changes. ${kept}, since removing the worktree would lose them. Commit and push them, then rerun the sweep; to discard them instead, run ${discard}.`;
    case 'unpushed-commits':
      return `The worktree has ${unpushedPhrase} on no remote or base branch. ${kept}, since removing the worktree would lose them. Push them, then rerun the sweep; to discard them instead, run ${discard}.`;
    case 'status-unknown':
    default:
      return `Git could not confirm the worktree's work is saved (${check.reason ?? 'unknown error'}; for example the fetch failed, a rebase is in progress, or a submodule or another worktree inside it has work of its own). ${kept}. Fix the git check, for example by restoring network access, then rerun the sweep.`;
  }
}

function describeArchiveBlock(code: RunpanePaneArchiveBlockCode, check: RunpanePaneArchiveSafetyCheck): string {
  const unpushedCount = check.unpushedCommits ?? 0;
  const unpushedPhrase = unpushedCount === 1 ? '1 commit' : `${unpushedCount} commits`;
  switch (code) {
    case 'agent-busy':
      return `${describeBusyAgents(check)}. Archiving would stop it. Wait until it is idle, then archive again; rerun with --force to stop it and archive anyway.`;
    case 'unsent-input':
      return `${describeUnsentInput(check)}. Archiving would lose it. Archive again once it is sent, saved or cleared; rerun with --force to discard it and archive anyway.`;
    case 'uncommitted-and-unpushed':
      return `Pane has uncommitted or untracked changes and ${unpushedPhrase} not pushed to any remote. Archiving would remove the worktree and discard this work. Rerun with --force to archive anyway.`;
    case 'uncommitted-changes':
      return 'Pane has uncommitted or untracked changes. Archiving would remove the worktree and discard this work. Rerun with --force to archive anyway.';
    case 'unpushed-commits':
      return `Pane has ${unpushedPhrase} not pushed to any remote. Archiving would remove the worktree and discard this work. Rerun with --force to archive anyway.`;
    case 'status-unknown':
    default:
      return 'Could not determine whether the pane has uncommitted or unpushed changes (for example the fetch failed, a rebase is in progress, or a submodule or another worktree inside it has work of its own). Refusing to archive without --force.';
  }
}

function waitForArchiveProgressCompletion(
  archiveProgressManager: ArchiveProgressManager,
  paneId: string,
  timeoutMs: number,
): Promise<WorktreeCleanupOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (outcome: WorktreeCleanupOutcome) => {
      if (settled) return;
      settled = true;
      archiveProgressManager.off('archive-progress', onProgress);
      clearTimeout(timer);
      resolve(outcome);
    };

    const onProgress = (payload: { tasks: ArchiveProgressTask[] }) => {
      const task = payload.tasks.find(candidate => candidate.sessionId === paneId);
      if (task?.status === 'completed' || (task?.cleanupId && task.trashDeletion === 'pending' && task.status !== 'failed')) {
        finish({ worktreeCleanup: 'completed', trashDeletion: task.trashDeletion });
      } else if (task?.status === 'failed') {
        // The folder is still on disk: say why and where, so the caller never reads this as done.
        finish({ worktreeCleanup: 'failed', cleanupError: task.error, remainingPath: task.remainingPath });
      }
    };

    archiveProgressManager.on('archive-progress', onProgress);
    // A slow archive script or git removal keeps running in the background
    // queue; the Pane is already archived, so this is `timeout` with ok:true.
    const timer = setTimeout(() => finish({ worktreeCleanup: 'timeout' }), timeoutMs);
    // Cleanup can finish before sessions:delete returns. A refused archive needs no listener or timer.
    onProgress(archiveProgressManager.getProgress());
  });
}

async function waitForWorktreeRemovalByPolling(
  worktreePath: string,
  timeoutMs: number,
  intervalMs = DEFAULT_ARCHIVE_CLEANUP_POLL_INTERVAL_MS,
): Promise<RunpaneWorktreeCleanupState> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (!fs.existsSync(worktreePath)) {
      return 'completed';
    }
    await sleep(Math.min(intervalMs, Math.max(timeoutMs - (Date.now() - startedAt), 0)));
  }
  return fs.existsSync(worktreePath) ? 'timeout' : 'completed';
}

function parsePaneArchiveRequest(value: PaneCommandValue): RunpanePaneArchiveRequest {
  if (!isRecord(value)) {
    throw new Error('Pane archive request must be an object');
  }

  const paneId = optionalString(value.paneId)?.trim();
  if (!paneId) {
    throw new Error('Pane archive request must include a paneId');
  }
  if (value.source !== undefined && value.source !== 'user' && value.source !== 'agent') {
    throw new Error('Pane archive source must be user or agent');
  }

  return {
    paneId,
    force: optionalBoolean(value.force),
    source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
    dryRun: optionalBoolean(value.dryRun),
    removeWorktree: optionalBoolean(value.removeWorktree),
    unlessInUse: optionalBoolean(value.unlessInUse),
  };
}

function parsePaneArchiveBulkRequest(value: Record<string, PaneCommandValue>): RunpanePaneArchiveBulkRequest {
  const request = decodeBoundary(value, boundary.object({
    sessionId: boundary.nonEmptyString,
    merged: boundary.optional(boundary.boolean),
    closed: boundary.optional(boundary.boolean),
    paneId: boundary.optional(boundary.string),
    force: boundary.optional(boundary.boolean),
    source: boundary.optional(boundary.enumeration('user', 'agent')),
    dryRun: boundary.optional(boundary.boolean),
    removeWorktree: boundary.optional(boundary.boolean),
  }));
  if (request.paneId !== undefined) {
    throw new Error('Pane archive accepts either paneId or sessionId, not both');
  }
  if (request.merged !== true) {
    throw new Error('Archiving a Session\'s Panes requires merged: true (--merged)');
  }
  if (request.force) {
    throw new Error('Archiving a Session\'s Panes does not accept force; archive a Pane by paneId to discard its work');
  }
  return {
    sessionId: request.sessionId.trim(),
    merged: true,
    closed: request.closed,
    source: request.source,
    dryRun: request.dryRun,
    removeWorktree: request.removeWorktree,
  };
}

function parsePanePinRequest(value: PaneCommandValue): RunpanePanePinRequest {
  if (!isRecord(value)) {
    throw new Error('Pane pin request must be an object');
  }

  const paneId = optionalString(value.paneId)?.trim();
  if (!paneId) {
    throw new Error('Pane pin request must include a paneId');
  }
  const pinned = optionalBoolean(value.pinned);
  if (pinned === undefined) {
    throw new Error('Pane pin request must include pinned as a boolean');
  }

  return {
    paneId,
    pinned,
    dryRun: optionalBoolean(value.dryRun),
  };
}

function parsePaneRenameRequest(value: PaneCommandValue): RunpanePaneRenameRequest {
  if (!isRecord(value)) {
    throw new Error('Pane rename request must be an object');
  }

  const paneId = optionalString(value.paneId)?.trim();
  if (!paneId) {
    throw new Error('Pane rename request must include a paneId');
  }
  const name = optionalString(value.name)?.trim();
  if (!name) {
    throw new Error('Pane rename request must include a non-empty name');
  }

  return {
    paneId,
    name,
    dryRun: optionalBoolean(value.dryRun),
  };
}

function parsePaneFocusRequest(value: PaneCommandValue): RunpanePaneFocusRequest {
  if (!isRecord(value)) {
    throw new Error('Pane focus request must be an object');
  }

  const paneId = optionalString(value.paneId)?.trim();
  if (!paneId) {
    throw new Error('Pane focus request must include a paneId');
  }
  const panelId = optionalString(value.panelId)?.trim();
  if (value.source !== undefined && value.source !== 'user' && value.source !== 'agent') {
    throw new Error('Pane focus source must be user or agent');
  }

  return {
    paneId,
    panelId: panelId || undefined,
    source: value.source === 'user' || value.source === 'agent' ? value.source : undefined,
  };
}

function resolvePanel(panelId: string): ToolPanel {
  const panel = panelManager.getPanel(panelId);
  if (!panel) {
    throw panelNotFound(panelId);
  }
  return panel;
}

function parsePaneCreateItem(value: PaneCommandValue, index: number): RunpanePaneCreateItem {
  if (!isRecord(value)) {
    throw new Error(`Pane create item ${index} must be an object`);
  }

  const name = optionalString(value.name);
  if (!name || name.trim().length === 0) {
    throw new Error(`Pane create item ${index} must include a name`);
  }

  return {
    name,
    worktreeName: optionalString(value.worktreeName),
    branch: optionalString(value.branch),
    existingBranch: optionalBoolean(value.existingBranch),
    baseBranch: optionalString(value.baseBranch),
    sessionPrompt: optionalString(value.sessionPrompt),
    // CLI/daemon-created Panes pin by default so orchestrated work stays visible
    // in the sidebar; the Pane UI create dialog has its own startPinned preference.
    pinned: optionalBoolean(value.pinned) ?? true,
    tool: parseRunpaneToolSpec(value.tool, `Pane create item ${index}`),
    resume: parseResumeId(value.resume, `Pane create item ${index}`),
    replacesPanelId: optionalString(value.replacesPanelId)?.trim() || undefined,
  };
}

function parseResumeId(value: PaneCommandValue | undefined, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  const resume = optionalString(value)?.trim();
  if (!resume) throw new Error(`${label} resume must be a non-empty native session id`);
  return resume;
}

/** A resume id needs a built-in agent that Pane knows how to resume, as `panes adopt --resume`. */
function assertResumableTool(tool: RunpaneResolvedTool, resume: string | undefined): void {
  if (resume === undefined) return;
  if (tool.launchMode === 'wrapped') {
    throw new Error('--resume needs a built-in agent command; a wrapper command resumes its own way.');
  }
  const agent = tool.agent ?? resolveAgentTypeFromCommand(tool.command);
  const session = agent ? agentConfig(agent)?.terminal.session : undefined;
  if (!agent || !session) return;
  const label = configuredAgent(agent).label;
  if (!isAgentSessionId(agent, resume)) {
    throw new PaneError('ERR_RESUME_ID', `${label} --resume must be a session id matching ${session.idPattern}. Nothing was created.`, `Pass the id ${label} shows for the conversation, or leave out --resume to start a new one.`);
  }
  if ((session.paneChoosesId || session.selectors !== undefined) && !takesSessionFlag(tool.command, agent)) {
    throw new PaneError('ERR_RESUME_COMMAND', `--resume needs a plain ${label} command; this one picks its own conversation, runs a subcommand or uses shell syntax. Nothing was created.`, `Use \`--agent ${agent}\` without a custom command, or resume inside ${label} itself.`);
  }
}

function parseRunpaneToolSpec(value: PaneCommandValue, label: string): RunpaneToolSpec {
  if (!isRecord(value)) {
    throw new Error(`${label} must include a tool object`);
  }

  const agent = optionalAgentId(value.agent);
  if (agent) {
    return {
      agent,
      title: optionalString(value.title),
      initialInput: optionalString(value.initialInput),
      initialInputAsFilePointer: optionalBoolean(value.initialInputAsFilePointer),
      initialInputAttachments: parseAttachments(value.initialInputAttachments, optionalBoolean(value.initialInputAsFilePointer), label),
    };
  }

  const command = optionalString(value.command);
  if (command && command.trim().length > 0) {
    const agentType = optionalAgentId(value.agentType);
    if (value.agentType !== undefined && value.agentType !== null && !agentType) {
      throw new Error(`${label} tool agentType must be one of ${RUNPANE_CONTRACT.enums.agents.join(', ')}`);
    }
    return {
      command,
      agentType,
      title: optionalString(value.title),
      initialInput: optionalString(value.initialInput),
      initialInputAsFilePointer: optionalBoolean(value.initialInputAsFilePointer),
      initialInputAttachments: parseAttachments(value.initialInputAttachments, optionalBoolean(value.initialInputAsFilePointer), label),
    };
  }

  throw new Error(`${label} tool must include agent or command`);
}

/** `--attach` files: absolute paths, sent only with a prompt file to list them beside. */
function parseAttachments(value: PaneCommandValue, asFilePointer: boolean | undefined, label: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  let attachments: string[];
  try {
    attachments = decodeBoundary(value, boundary.array(boundary.string));
  } catch {
    throw new Error(`${label} attachments must be a list of absolute file paths`);
  }
  if (!attachments.every(item => path.isAbsolute(item))) {
    throw new Error(`${label} attachments must be a list of absolute file paths`);
  }
  if (attachments.length === 0) return undefined;
  if (!asFilePointer) {
    throw new PaneError('ERR_ATTACHMENT_NEEDS_FILE_POINTER', `${label} has attachments but no prompt file to list them in. Nothing was sent.`, 'Add --as-file-pointer, then retry.');
  }
  return attachments;
}

function parseRepoSelector(value: PaneCommandValue): RunpaneRepoSelector {
  const selectorText = optionalString(value);
  if (selectorText !== undefined) return selectorText;

  if (!isRecord(value)) {
    throw new Error('Pane create request must include a repo selector');
  }

  const id = optionalNumber(value.id);
  if (id !== undefined) return { id };
  const selectorPath = optionalString(value.path);
  if (selectorPath !== undefined) return { path: selectorPath };
  const name = optionalString(value.name);
  if (name !== undefined) return { name };
  if (value.active === true) {
    return { active: true };
  }

  throw new Error('Repo selector must include id, path, name, active, or a string selector');
}

function resolveRepoSelector(projects: Project[], selector: RunpaneRepoSelector): Project {
  const selectorText = optionalString(selector);
  if (selectorText !== undefined) {
    if (selectorText === 'active' || selectorText === 'default') {
      return resolveActiveProject(projects);
    }

    if (/^\d+$/.test(selectorText)) {
      const byId = projects.find(project => project.id === Number(selectorText));
      if (byId) {
        return byId;
      }
    }

    const byPath = resolveProjectByPath(projects, selectorText);
    if (byPath) {
      return byPath;
    }

    return resolveProjectByName(projects, selectorText);
  }

  const selectorObject = decodeBoundary(selector, boundary.object({
    id: boundary.optional(boundary.number),
    path: boundary.optional(boundary.string),
    name: boundary.optional(boundary.string),
    active: boundary.optional(boundary.literal(true)),
  }));

  if (selectorObject.id !== undefined) {
    const project = projects.find(candidate => candidate.id === selectorObject.id);
    if (!project) {
      throw repoNotFound(`with id ${selectorObject.id}`);
    }
    return project;
  }

  if (selectorObject.path !== undefined) {
    const project = resolveProjectByPath(projects, selectorObject.path);
    if (!project) {
      throw repoNotFound(`at path ${selectorObject.path}`);
    }
    return project;
  }

  if (selectorObject.name !== undefined) {
    return resolveProjectByName(projects, selectorObject.name);
  }

  return resolveActiveProject(projects);
}

const REPO_NEXT = 'Pick a saved repo from `runpane repos list`, or add one with `runpane repos add --path <absolute path> --yes`.';

function paneNotFound(paneId: string): PaneError {
  return new PaneError('ERR_RUNPANE_PANE_NOT_FOUND', `No Pane found with id ${paneId}. Nothing was changed.`, 'See Pane ids with `runpane panes list`.');
}

function panelNotFound(panelId: string): PaneError {
  return new PaneError('ERR_RUNPANE_PANEL_NOT_FOUND', `No Pane panel found with id ${panelId}. Nothing was changed.`, 'See panel ids with `runpane panels list --pane <pane-id>`.');
}

function repoNotFound(selector: string): PaneError {
  return new PaneError('ERR_RUNPANE_REPO_NOT_FOUND', `No Pane repo found ${selector}. Nothing was changed.`, REPO_NEXT);
}

function resolveActiveProject(projects: Project[]): Project {
  const active = projects.find(project => Boolean(project.active));
  if (!active) {
    throw new PaneError('ERR_RUNPANE_REPO_NOT_FOUND', 'No Pane repo is active, so there is no default repo for this command. Nothing was changed.', REPO_NEXT);
  }
  return active;
}

function resolveProjectByPath(projects: Project[], selectorPath: string): Project | undefined {
  const key = projectRegistrationKey({ path: selectorPath });
  return projects.find(project => projectRegistrationKey(project) === key);
}

function resolveProjectByName(projects: Project[], selectorName: string): Project {
  const matches = projects.filter(project => project.name.toLowerCase() === selectorName.toLowerCase());
  if (matches.length === 0) {
    throw repoNotFound(`named "${selectorName}"`);
  }
  if (matches.length > 1) {
    throw new Error(`Multiple Pane repos are named "${selectorName}". Use --repo-id or an exact path.`);
  }
  return matches[0];
}

const TOOL_COMMAND_TITLE_LIMIT = 40;

/**
 * A `runpane run` tab's own title: the program's name alone. Read-only viewers see titles, and the
 * rest of the line can hold a key, as in `TOKEN=… ./deploy` or `curl -H …`.
 */
function programTitle(command: string): string {
  const first = /^[^\s'"]+/u.exec(command.trim())?.[0] ?? '';
  const program = first.split(/[\\/]/u).pop() ?? '';
  // TOKEN=x cmd starts with a value, and a view-only guest sees the title.
  return !first.includes('=') && /^[\w.-]{1,40}$/u.test(program) ? program : 'Command';
}

/** A tab title for a launched command: whole words up to the limit, never the dock's "Terminal". */
function toolCommandTitle(command: string): string {
  const words = command.trim().split(/\s+/u);
  let title = words[0].slice(0, TOOL_COMMAND_TITLE_LIMIT);
  for (const word of words.slice(1)) {
    if (title.length + 1 + word.length > TOOL_COMMAND_TITLE_LIMIT) return `${title}…`;
    title = `${title} ${word}`;
  }
  return words[0].length > TOOL_COMMAND_TITLE_LIMIT ? `${title}…` : title;
}

function resolveToolSpec(tool: RunpaneToolSpec, environment?: ProjectEnvironment): RunpaneResolvedTool {
  if ('agent' in tool) {
    const template = { title: configuredAgent(tool.agent).title, command: agentTerminalCommand(tool.agent) };
    if (environment && !isAgentSupportedOnPlatform(tool.agent, environment)) {
      throw new Error(`${template.title} is not supported on ${environment} repos.`);
    }
    return {
      title: tool.title ?? template.title,
      command: template.command,
      agent: tool.agent,
      initialInput: tool.initialInput,
      initialInputAsFilePointer: tool.initialInputAsFilePointer,
      initialInputAttachments: tool.initialInputAttachments,
    };
  }

  const declaredAgent = tool.agentType;
  const commandAgent = resolveAgentTypeFromCommand(tool.command);
  if (commandAgent === 'opencode' && (!declaredAgent || declaredAgent === 'opencode')) {
    assertDirectOpenCodeLaunchCommand(tool.command, environment === 'windows' || (!environment && process.platform === 'win32'));
  }
  if (!declaredAgent) {
    return {
      title: tool.title ?? toolCommandTitle(tool.command),
      command: tool.command,
      initialInput: tool.initialInput,
      initialInputAsFilePointer: tool.initialInputAsFilePointer,
      initialInputAttachments: tool.initialInputAttachments,
    };
  }

  // `--agent` with `--tool-command` names the agent the command runs. A
  // wrapper is launched as given; a plain agent command keeps its usual launch.
  return {
    title: tool.title ?? configuredAgent(declaredAgent).title,
    command: tool.command,
    agent: declaredAgent,
    launchMode: commandAgent === declaredAgent ? undefined : 'wrapped',
    initialInput: tool.initialInput,
    initialInputAsFilePointer: tool.initialInputAsFilePointer,
    initialInputAttachments: tool.initialInputAttachments,
  };
}

/** Panel custom state for a tool's agent identity and launch command. */
function toolAgentIdentityState(tool: RunpaneResolvedTool): TerminalPanelState {
  const state: TerminalPanelState = {
    agentType: tool.agent,
    launchCommand: tool.command,
    isCliPanel: Boolean(tool.agent),
  };
  if (tool.launchMode === 'wrapped') {
    state.launchMode = 'wrapped';
    state.agentDetection = 'declared';
  }
  return state;
}

type DescribedTool = Pick<RunpaneResolvedTool, 'title' | 'command' | 'agent'>;

function describeTool(tool: RunpaneResolvedTool): DescribedTool {
  return {
    title: tool.title,
    command: tool.command,
    agent: tool.agent,
  };
}

/** The wait for a Pane ended before the Pane existed, and its creation goes on. */
function createLateItem(index: number, item: RunpanePaneCreateItem, timeoutText: string): RunpanePaneCreateFailureItem {
  return {
    ok: false,
    index,
    name: item.name,
    agentTab: 'pending',
    error: {
      message: `Pane "${item.name}" is still being created after the ${timeoutText}. It goes on: once the Pane is there, its agent starts by itself. `
        + 'Do not create it again now. Look for it with `runpane panes list --json`: `lateCreations` there says `pending` while its creation goes on, and `failed`, with the reason, when it ended without a Pane. '
        + 'Create it again only after `failed`, or when it is in neither list, which means Pane restarted.',
      code: 'ERR_PANE_CREATE_TIMEOUT',
    },
  };
}

function createFailureItem(
  index: number,
  item: RunpanePaneCreateItem,
  cause: unknown,
  sessionId?: string,
  worktreePath?: string,
  keptArchived = false,
): RunpanePaneCreateFailureItem {
  const label = item.name ? `Pane "${item.name}"` : `pane ${index}`;
  const reason = reasonOf(cause);
  // Claim "no Pane" only when that is established: a creation that outlasts the wait goes on (createLateItem).
  const message = sessionId
    ? keptArchived
      ? `Could not create ${label}: ${reason}. Pane ${sessionId} was created, then archived to roll back, but could not be deleted, so it still holds this worktree. Open it under Archived Panes in Pane to restore or delete it before retrying.`
      : `Could not create ${label}: ${reason}. Pane ${sessionId} was created before the failure and was kept. Check it with \`runpane panes list --json\` before retrying, so you do not create a duplicate.`
    : `Could not create ${label}: ${reason}. No Pane was created.`;
  return {
    ok: false,
    index,
    name: item.name,
    sessionId,
    paneId: sessionId,
    worktreePath,
    error: { message, code: cause instanceof RunpaneCodedError ? cause.code : 'ERR_RUNPANE_PANE_CREATE_FAILED' },
  };
}

function parsePositiveInteger(value: PaneCommandValue, label: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const numberValue = optionalNumber(value);
  if (numberValue === undefined || !Number.isInteger(numberValue) || numberValue <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return numberValue;
}

function toIsoString(value: Date | string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }
  return date.toISOString();
}

function requireIsoString(value: Date | string | undefined, label: string): string {
  const isoString = toIsoString(value);
  if (!isoString) {
    throw new Error(`${label} is invalid`);
  }
  return isoString;
}

interface RunpaneActionMetadata {
  repoId?: number;
  paneId?: string;
  panelId?: string;
  resultCount?: number;
  inputBytes?: number;
  limit?: number;
  ok?: boolean;
  condition?: string;
  timedOut?: boolean;
  available?: boolean;
  environment?: string;
  /** Why an `ok: false` result failed, when the result carries no top-level `error`. */
  failure?: RunpaneErrorPayload;
}

async function withRunpaneAction<T extends { ok: boolean }>(
  services: AppServices,
  action: string,
  metadata: RunpaneActionMetadata,
  handler: () => Promise<T> | T,
  resultMetadata?: (result: T) => RunpaneActionMetadata,
  shouldTrackResult: (result: T) => boolean = () => true,
): Promise<T> {
  const startedAt = Date.now();
  const generation = MUTATING_RUNPANE_ACTIONS.has(action)
    ? services.workspaceJournal?.generation
    : undefined;
  try {
    const result = await handler();
    if (generation !== undefined && !('dryRun' in result && result.dryRun === true)) {
      if (['panes:create', 'panels:create', 'panels:submit'].includes(action)) Object.assign(result, { epoch: services.workspaceJournal?.epoch });
      Object.assign(result, { generation });
    }
    const commandOk = result.ok;
    const actionMetadata: RunpaneActionMetadata = {
      ...metadata,
      ok: commandOk,
    };
    if (resultMetadata) {
      Object.assign(actionMetadata, resultMetadata(result));
    }
    if (shouldTrackResult(result)) {
      const cause = commandOk ? undefined : actionMetadata.failure ?? ('error' in result ? result.error : undefined);
      trackRunpaneAction(services, action, 'success', Date.now() - startedAt, actionMetadata, cause);
    }
    return result;
  } catch (error) {
    // Disconnect and cursor takeover are normal lifecycle events, not failed commands.
    if (error instanceof WorkspaceWatchCancelledError) throw error;
    trackRunpaneAction(services, action, 'failure', Date.now() - startedAt, {
      ...metadata,
      ok: false,
    }, error);
    throw error;
  }
}

function createWorkspaceJournal(services: AppServices): WorkspaceJournal {
  const journal = new WorkspaceJournal({
    resolvePane: (paneId) => {
      const session = services.sessionManager.getSession(paneId);
      if (!session) return undefined;
      const project = services.sessionManager.getProjectForSession(paneId);
      return {
        paneId,
        paneName: session.name,
        repoId: project?.id,
        repoName: project?.name,
        worktreePath: session.worktreePath,
      };
    },
    resolvePanel: (panelId) => {
      const panel = panelManager.getPanel(panelId);
      if (!panel) return undefined;
      const snapshot = terminalPanelManager.getTerminalSnapshot(panelId);
      const customState = isRecord(panel.state.customState) ? panel.state.customState : {};
      return {
        panelId,
        paneId: panel.sessionId,
        panelTitle: panel.title,
        isCliPanel: snapshot?.isCliPanel ?? optionalBoolean(customState.isCliPanel) ?? false,
        agentType: snapshot?.agentType ?? optionalString(customState.agentType),
        lastActivityAt: snapshot?.lastActivityTime,
        paused: !!pausedMarkOf(panel),
        screenText: snapshot?.screenText,
      };
    },
    resolveSessionMembership: sessionId => services.orchestrationSessionManager?.workspaceMembership(sessionId),
  });
  const sessions = services.sessionManager.getAllSessions();
  for (const session of sessions) {
    const project = services.sessionManager.getProjectForSession(session.id);
    journal.rememberPane({
      paneId: session.id,
      paneName: session.name,
      repoId: project?.id,
      repoName: project?.name,
      worktreePath: session.worktreePath,
    });
  }
  return journal;
}

function workspaceCadenceOptions(
  request: RunpaneWorkspaceWaitRequest,
  filter: WorkspaceJournalFilter,
  idleSchedule: WorkspaceIdleSchedule,
): WatchCadenceOptions | undefined {
  const settleMs = request.settleMs ?? 0;
  const blockedSettleMs = request.blockedSettleMs ?? 0;
  const minIntervalMs = request.minIntervalMs ?? 0;
  if (settleMs <= 0 && blockedSettleMs <= 0 && minIntervalMs <= 0) return undefined;
  const key = JSON.stringify({
    settleMs,
    blockedSettleMs,
    minIntervalMs,
    idleAfterMs: idleSchedule.idleAfterMs,
    idleBackoff: idleSchedule.backoff === true,
    filter: workspaceFilterKey(filter),
  });
  return { settleMs, blockedSettleMs, minIntervalMs, emitKinds: request.kinds, key };
}

function workspaceNextCommand(
  request: RunpaneWorkspaceWaitRequest,
  generation: number,
  epoch: string,
  session: { id: string } | undefined,
): string {
  const cursor = request.as ? `--as ${request.as}` : `--since ${generation} --epoch ${epoch}`;
  return `runpane watch ${cursor}${session ? ` --session ${session.id}` : ''}`;
}

function workspaceIdleCandidates(
  workspaceStateReader: WorkspaceStateReader,
  workspaceJournal: WorkspaceJournal,
  repoId?: number,
): WorkspaceIdleCandidate[] {
  return workspaceStateReader.listManagedCliPanels(repoId).flatMap((panel) => {
    // A wrapper launch whose agent is not identified yet is still an agent panel.
    if (panel.agentState !== 'idle') return [];
    const snapshotTime = panel.lastActivityTime ? Date.parse(panel.lastActivityTime) : Number.NaN;
    const idleSinceMs = workspaceJournal.readySince(panel.panelId)
      ?? (Number.isFinite(snapshotTime) ? snapshotTime : undefined);
    if (idleSinceMs === undefined) return [];
    return [{ ...panel, idleSinceMs }];
  });
}

const runpaneFailureLimiters = new WeakMap<NonNullable<AppServices['analyticsManager']>, FailureLimiter>();

function trackRunpaneAction(
  services: AppServices,
  action: string,
  status: 'success' | 'failure',
  durationMs: number,
  metadata: RunpaneActionMetadata,
  cause?: unknown,
): void {
  const analyticsManager = services.analyticsManager;
  const paneIdHash = metadata.paneId && analyticsManager?.hashSessionId(metadata.paneId);
  const panelIdHash = metadata.panelId && analyticsManager?.hashSessionId(metadata.panelId);
  const errorMessage = status === 'failure'
    ? cause instanceof Error ? cause.message : cause ? String(cause) : undefined
    : undefined;

  // Handled CLI failures are product events, never Error Tracking exceptions.
  // Poll deadlines and optional agent availability are normal control flow.
  const failed = status === 'failure' || metadata.ok === false;
  if (analyticsManager && analyticsManager.isEnabled() && failed &&
      !(status === 'success' && (metadata.timedOut || metadata.available === false))) {
    let limiter = runpaneFailureLimiters.get(analyticsManager);
    if (!limiter) {
      // An agent's loop repeats the same failure for hours: once a day still counts the installs that hit it.
      limiter = new FailureLimiter(24 * 60 * 60 * 1000);
      runpaneFailureLimiters.set(analyticsManager, limiter);
    }
    const details = failureDetails(cause);
    if (limiter.allow(`${action}:${details.failure_category}:${details.error_code}`)) {
      analyticsManager.track('runpane_local_control_failed', {
        action,
        status: 'failure',
        command_ok: false,
        failure_kind: status === 'failure' ? 'thrown' : 'handled',
        ...details,
      });
    }
  }

  const logPayload = {
    action,
    status,
    commandOk: metadata.ok,
    durationMs,
    repoId: metadata.repoId,
    paneIdHash,
    panelIdHash,
    resultCount: metadata.resultCount,
    inputBytes: metadata.inputBytes,
    limit: metadata.limit,
    condition: metadata.condition,
    timedOut: metadata.timedOut,
    available: metadata.available,
    environment: metadata.environment,
    error: errorMessage,
  };

  if (status === 'success') {
    console.log('[Runpane] Local control action completed', logPayload);
  } else {
    console.warn('[Runpane] Local control action failed', logPayload);
  }
}

function agentCommandExecutable(command: string): string {
  const executable = command.trim().split(/\s+/)[0];
  if (!executable || !/^[A-Za-z0-9._-]+$/.test(executable)) {
    throw new Error(`Unsupported agent command executable: ${command}`);
  }
  return executable;
}

function commandErrorMessage(cause: unknown, fallback: string): string {
  try {
    const details = decodeBoundary(cause, boundary.object({
      stderr: boundary.optional(boundary.string),
      stdout: boundary.optional(boundary.string),
    }));
    const stderr = firstNonEmptyLine(details.stderr);
    const stdout = firstNonEmptyLine(details.stdout);
    if (stderr) return stderr;
    if (stdout) return stdout;
  } catch {
    // Fall through to the standard Error contract.
  }
  if (cause instanceof Error && cause.message) {
    return cause.message;
  }
  return fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function optionalString(value: PaneCommandValue): string | undefined {
  try {
    return decodeBoundary(value, boundary.string);
  } catch {
    return undefined;
  }
}

function isRecord(value: PaneCommandValue): value is Record<string, PaneCommandValue> {
  try {
    decodeBoundary(value, boundary.jsonObject);
    return true;
  } catch {
    return false;
  }
}

function optionalBoolean(value: PaneCommandValue): boolean | undefined {
  try {
    return decodeBoundary(value, boundary.boolean);
  } catch {
    return undefined;
  }
}

function optionalNumber(value: PaneCommandValue): number | undefined {
  try {
    return decodeBoundary(value, boundary.number);
  } catch {
    return undefined;
  }
}

function optionalAgentId(value: PaneCommandValue): RunpaneAgentId | undefined {
  try {
    return decodeBoundary(value, boundary.enumeration(...RUNPANE_CONTRACT.enums.agents));
  } catch {
    return undefined;
  }
}

const remoteAssociationRequestSchema = boundary.object({
  selector: boundary.json,
  machine: boundary.nonEmptyString,
  paneId: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  panelIds: boundary.optional(boundary.array(boundary.nonEmptyString)),
});

/** `runpane sessions snooze|wake`: the Session (else the caller's own), and the typed time with the CLI's zone. */
const runpaneSessionWakeSchema = boundary.object({
  sessionId: boundary.optional(boundary.nonEmptyString),
  callerPanelId: boundary.optional(boundary.nonEmptyString),
  callerPaneId: boundary.optional(boundary.nonEmptyString),
});
const runpaneAddTriggerSchema = boundary.object({
  sessionId: boundary.optional(boundary.nonEmptyString),
  callerPanelId: boundary.optional(boundary.nonEmptyString),
  callerPaneId: boundary.optional(boundary.nonEmptyString),
  name: boundary.optional(boundary.string),
  cron: boundary.optional(boundary.nonEmptyString),
  when: boundary.optional(boundary.nonEmptyString),
  zone: boundary.optional(boundary.nonEmptyString),
  why: boundary.optional(boundary.string),
  message: boundary.optional(boundary.string),
  compact: boundary.optional(boundary.boolean),
  compactMessage: boundary.optional(boundary.string),
  limit: boundary.optional(boundary.number),
  until: boundary.optional(boundary.string),
});
const runpaneNamedTriggerSchema = boundary.object({
  sessionId: boundary.optional(boundary.nonEmptyString),
  callerPanelId: boundary.optional(boundary.nonEmptyString),
  callerPaneId: boundary.optional(boundary.nonEmptyString),
  trigger: boundary.nonEmptyString,
  why: boundary.optional(boundary.string),
});
const runpaneSessionTimerSchema = boundary.object({
  sessionId: boundary.optional(boundary.nonEmptyString),
  callerPanelId: boundary.optional(boundary.nonEmptyString),
  callerPaneId: boundary.optional(boundary.nonEmptyString),
  when: boundary.nonEmptyString,
  zone: boundary.optional(boundary.nonEmptyString),
  message: boundary.optional(boundary.string),
});

interface RunpaneSessionTimerResult {
  ok: true;
  sessionId: string;
  sessionName: string;
  /** The exact moment chosen, ISO 8601. */
  at?: string;
  /** What Pane understood: "Tomorrow", "In 2 days". */
  reading?: string;
  triggerId?: string;
  message: string;
  nextCommand: string;
}

function runpaneTimerSession(manager: OrchestrationSessionManager, input: { sessionId?: string; callerPanelId?: string; callerPaneId?: string }): OrchestrationSessionSelector {
  if (input.sessionId) return { sessionId: input.sessionId };
  const own = input.callerPanelId ? manager.todoSessionOfPanel(input.callerPanelId, input.callerPaneId) : undefined;
  if (own) return { sessionId: own.sessionId };
  throw new PaneError('ERR_RUNPANE_SESSION_REQUIRED', 'This command needs a Session: run it inside one of its tabs, or name it. Nothing was changed.', 'Pass --session <id|name> (see `runpane sessions list`).');
}

function readRunpaneWhen(services: AppServices, typed: string, zone: string | undefined, flag: string): SessionWhenReading {
  const knownZone = zone && isKnownZone(zone) ? zone : undefined;
  const reading = bestSessionWhen(typed, { now: Date.now(), zone: knownZone, morningMinutes: services.configManager.getConfig().snoozeMorningMinutes });
  if (!reading) {
    throw new PaneError('ERR_RUNPANE_TIME_UNREAD', `${flag} "${typed}" is not a time Pane reads. Nothing was changed.`, `${SESSION_WHEN_HINT}: pass ${flag} "tomorrow", "in 4 hours" or "fri 2pm".`);
  }
  return reading;
}

function runpaneWhenText(at: number, zone: string | undefined): string {
  const knownZone = zone && isKnownZone(zone) ? zone : undefined;
  return `${sessionWhenExact(at, Date.now(), knownZone)} (${knownZone ? isoInZone(at, knownZone) : new Date(at).toISOString()})`;
}
