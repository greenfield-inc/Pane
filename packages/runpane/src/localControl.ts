import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { stdin as input, stdout as output } from 'node:process';
import { createInterface } from 'node:readline/promises';
import { boundary, decodeBoundary } from './boundaryDecoder';
import { invokeDaemon, PaneDaemonClientError, routedOtherMachine } from './daemonClient';
import { confirmMutation } from './daemonActions';
import { RunpaneError, describeFailure } from './errors';
import { RUNPANE_CONTRACT } from './generated/contract';
import { parseReportOptions, type NotifyChoice, type NotifySubQuestion } from './notify';
import { waitForMessageReply } from './messages';
import { panelCommandSchema, type PanelCommand } from './run';
import {
  CONVERSATION_ID_PATTERN,
  CONVERSATION_SOURCES,
  hasCadenceValueFlag,
  missingConversationError,
  parseRunpaneArgs,
  type ConversationSource,
  type ParsedArgs,
  type RunpaneAgent,
} from './commands';
import type { BoundarySchema, JsonObject, JsonValue } from './boundaryDecoder';
import { instructionModeSchema, parseSessionCreatePayload, parseSessionUpdatePayload } from './sessionPayload';
import { derivedWatchCursorName, sessionWatchCursorName } from './watchCursor';
import { describeReport, effectiveWatchHeartbeatMs, formatNonEntry, formatWaitResult, type WatchFormat } from './watchLines';

interface OrchestrationLink {
  label: string;
  url: string;
  kind?: 'evidence' | 'output' | 'ticket' | 'pull-request' | 'other';
  provenance?: string;
  addedAt: string;
}

interface OrchestrationReport {
  summary: string;
  status: 'reported' | 'verified';
  evidence: OrchestrationLink[];
  reportedAt: string;
  provenance: string;
}

interface OrchestrationAssociation {
  paneId: string;
  panelIds: string[];
  attachedAt: string;
  /** A Pane on another saved machine, and its name there. */
  machine?: { id: string; label: string };
  name?: string;
}

interface OrchestrationActivity {
  id: string;
  kind: 'created' | 'updated' | 'associated' | 'detached' | 'working' | 'blocked' | 'idle' | 'unknown' | 'report';
  message: string;
  at: string;
  source: 'user' | 'agent' | 'system';
  paneId?: string;
  panelId?: string;
}

interface OrchestrationSessionRecord {
  runtime?: 'windows' | 'wsl';
  wslDistribution?: string;
  id: string;
  name: string;
  /** The name is still the default `New chat`; the Session agent renames it once. */
  nameIsDefault?: boolean;
  move?: { state: 'arriving' | 'moving' | 'moved'; machine: string; moveId: string; at: string };
  archived?: boolean;
  isPinned?: boolean;
  /** Set while the Session's chat and every Pane in it are paused. */
  paused?: PausedMark;
  agent: RunpaneAgent;
  /** The Agent Farm profile the Session's agent runs (`pane/claude` is Claude on its own) and its plugin's content hash; absent for a Session that starts its agent directly. */
  agentProfile?: { ref: string; hash: string };
  /** The profile the Session's agent really starts with, and where that comes from (T-171). */
  effectiveProfile?: { ref: string; source: 'agentProfile' | 'lead-tab' | 'agent' };
  /** The launch command names another profile than `effectiveProfile`, which nothing starts; `next` switches to it. */
  launchCommandIgnored?: { ref: string; next: string };
  /** The lead runs in a terminal; `refused` says why it can't change profile (T-171 PR B). */
  terminalLead?: { refused?: string };
  internalSessionId: string;
  /** Each agent's Session panel id, keyed by agent id; older Pane versions send fewer agents. */
  panelIds: JsonObject;
  goal: string;
  context: string;
  decisions: string[];
  blockers: string[];
  nextAction: string;
  evidence: OrchestrationLink[];
  outputs: OrchestrationLink[];
  associations: OrchestrationAssociation[];
  activity: OrchestrationActivity[];
  report?: OrchestrationReport;
  reportActivityId?: string;
  reportAcceptedAt?: string;
  /** Set while snoozed: it wakes at `until` and sends `message`. */
  snooze?: { until: string; message?: string; at: string };
  /** Messages Pane sends the Session's agent once (`at`) or on a schedule (`cron`), each with who set it and its last runs, newest first. */
  triggers?: Array<{ id: string; name: string; prompt: string; cron?: string; at?: string; setBy?: { by: string; at: string; agent?: string; why?: string }; scheduleText?: string; enabled: boolean; compact?: true; compactMessage?: string; nextRunAt?: string; runs: Array<{ at: string; status: string; detail: string }> }>;
  /** When its Claude agent checks back by itself. */
  checkBack?: { at: string; reason?: string };
  /** Its Session Group, if any. */
  groupId?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

interface RunpaneSessionListResult {
  ok: true;
  sessions: OrchestrationSessionRecord[];
  selectedSessionId?: string;
}

interface RunpaneSessionResult {
  ok: true;
  session: OrchestrationSessionRecord;
  panelId?: string;
  internalSessionId?: string;
  /** On `sessions update` with `archived: true`: what happened to each associated Pane. */
  panes?: {
    archivedPaneIds: string[];
    keptPanes: Array<{ paneId: string; name: string; code: PaneArchiveBlockCode }>;
    failedPanes: Array<{ paneId: string; name: string; error: string }>;
  };
}

interface SessionSelectorValue {
  sessionId: string;
}

/** What `sessions switch-profile` sends the daemon (T-171). */
interface SessionProfileSwitchRequest {
  selector: SessionSelectorValue;
  profile: string;
  variant?: string;
  agent?: RunpaneAgent;
  newConversation: boolean;
  expectedRevision?: number;
}

/** `sessions switch-profile` (T-171). */
interface RunpaneSessionProfileSwitchResult {
  ok: true;
  session: OrchestrationSessionRecord;
  /** What the Session ran before: switch back to it to undo. */
  previous: { agent: RunpaneAgent; ref?: string };
  effect: 'current' | 'kept' | 'new-conversation';
  applied: 'now' | 'after-turn';
  generation?: number;
}

/** `sessions reload-profile` (T-171). */
interface RunpaneSessionProfileReloadResult {
  ok: true;
  session: OrchestrationSessionRecord;
  applied: 'now' | 'after-turn' | 'snapshot-only';
  generation?: number;
}

interface OrchestrationPanelOverview {
  panelId: string;
  title: string;
  /** The tab's panel type (`terminal`, `browser`, `explorer`, ...). Absent on a missing panel and from daemons that predate it. */
  type?: string;
  agentType?: RunpaneAgent;
  state: 'blocked' | 'working' | 'idle' | 'unknown';
  initialized: boolean;
  lastActivityAt?: string;
  missing?: boolean;
  /** This panel's latest `runpane report`. Absent from daemons that predate per-panel reports. */
  report?: PanelReport;
}

/** A panel's report; `data` is its summary when that is a complete JSON object, returned as given. */
interface PanelReport extends AgentReport {
  data?: JsonObject;
}

interface OrchestrationPaneOverview {
  paneId: string;
  name: string;
  /** A Pane on another saved machine: `unreachable` when it didn't answer, `older-pane` when its Pane can't send reports here. */
  machine?: { id: string; label: string; state: 'online' | 'unreachable' | 'older-pane' };
  worktreePath?: string;
  branch?: string;
  archived: boolean;
  missing: boolean;
  panels: OrchestrationPanelOverview[];
  git?: {
    state: string;
    ahead?: number;
    behind?: number;
    hasUncommittedChanges?: boolean;
    hasUntrackedFiles?: boolean;
    prNumber?: number;
    prUrl?: string;
    prTitle?: string;
    prState?: string;
  };
  /** The newest `runpane report` among the Pane's panels, with the panel that sent it. */
  report?: AgentReport & { panelId: string };
}

interface RunpaneSessionOverviewResult {
  ok: true;
  session: OrchestrationSessionRecord;
  status: 'working' | 'blocked' | 'idle' | 'unknown' | 'unassociated';
  panes: OrchestrationPaneOverview[];
  activity: OrchestrationActivity[];
  report?: OrchestrationReport & { freshness: 'current' | 'stale' };
  refreshedAt: string;
  /** Absent from daemons that predate named locks. */
  locks?: LockRecord[];
}

interface LockOwner {
  kind: 'pane' | 'external';
  paneId?: string;
  panelId?: string;
  label?: string;
}

interface LockRecord {
  name: string;
  scope: 'session' | 'global';
  sessionId?: string;
  owner: LockOwner;
  note?: string;
  acquiredAt: string;
  expiresAt: string;
  ttlMs: number;
}

interface LockOwnerInput {
  paneId?: string;
  panelId?: string;
  label?: string;
}

type LockAcquireResult =
  | { ok: true; acquired: true; renewed: boolean; waitedMs: number; lock: LockRecord }
  | { ok: false; acquired: false; timedOut: boolean; waitedMs: number; heldBy: LockOwner; expiresAt: string; lock: LockRecord };

type LockReleaseResult =
  | { ok: true; released: boolean; forced: boolean; lock?: LockRecord }
  | { ok: false; released: false; reason: 'not-owner'; heldBy: LockOwner; expiresAt: string; lock: LockRecord };

interface LockListResult {
  ok: true;
  locks: LockRecord[];
}

interface RepoSummary {
  id: number;
  name: string;
  path: string;
  active: boolean;
  environment?: string;
  sessionCount: number;
}

interface RepoListResult {
  ok: true;
  repos: RepoSummary[];
}

interface RepoAddRequest {
  path: string;
  name?: string;
  dryRun?: boolean;
}

interface RepoAddPreview {
  name: string;
  path: string;
  alreadyExists: boolean;
  wouldCreate: boolean;
  environment?: string;
}

interface RepoAddResult {
  ok: true;
  created: boolean;
  dryRun?: boolean;
  repo?: RepoSummary;
  preview?: RepoAddPreview;
}

interface RepoScriptSource {
  command: string;
  source: string;
}

interface RepoScriptSetting {
  value: string | null;
  fallback: RepoScriptSource | null;
  effective: RepoScriptSource | null;
}

/** A project environment variable as Pane returns it: never a secret's value. */
type ProjectEnvVar =
  | { key: string; source: 'plain'; value: string }
  | { key: string; source: 'keychain'; service: string; account: string }
  | { key: string; source: 'secret'; project: string; name: string };

interface RepoSettings {
  name: string;
  path: string;
  currentBranch: string | null;
  worktreeFolder: string | null;
  openIdeCommand: string | null;
  systemPrompt: string | null;
  configFile: string | null;
  buildScript: RepoScriptSetting;
  runScript: RepoScriptSetting;
  archiveScript: RepoScriptSetting;
  /** Absent from a Pane older than project environment variables. */
  envVars?: ProjectEnvVar[];
}

interface RepoGetResult {
  ok: true;
  repo: RepoSummary;
  settings: RepoSettings;
}

/** Settings keyed as in `--from-json`; the daemon validates each value. */
type RepoSettingsUpdate = JsonObject;

interface RepoUpdateRequest {
  repo: string;
  settings: RepoSettingsUpdate;
  dryRun?: boolean;
}

interface RepoUpdateResult {
  ok: true;
  dryRun?: true;
  changed: string[];
  repo: RepoSummary;
  settings: RepoSettings;
}

interface RepoRenameRequest {
  repo: string;
  name: string;
}

interface RepoRenameResult {
  ok: true;
  repo: RepoSummary;
}

interface PaneCreateRequest {
  repo: string | { id: number } | { path: string } | { name: string } | { active: true };
  panes: PaneCreateItem[];
  dryRun?: boolean;
  timeoutMs?: number;
  waitReady?: boolean;
  readyTimeoutMs?: number;
  concurrency?: number;
  noFocus?: boolean;
  focus?: boolean;
  source?: 'user' | 'agent';
  /** The calling tab ($PANE_PANEL_ID); Pane records it as the opener of the tabs this creates. */
  callerPanelId?: string;
  associateSession?: string;
  noAssociate?: boolean;
  expectReport?: boolean;
  /** `agents start --todo <T-n>`: the to-do the new agent works on. */
  todo?: string;
}

interface PaneAdoptRequest {
  repo: PaneCreateRequest['repo'];
  panes: Array<{
    path: string;
    name: string;
    baseBranch?: string;
    folder?: string;
    pinned?: boolean;
    tool: PaneToolSpec;
    resume?: string;
    launch?: boolean;
  }>;
  dryRun?: boolean;
  waitReady?: boolean;
  readyTimeoutMs?: number;
  noFocus?: boolean;
  focus?: boolean;
  source?: 'user' | 'agent';
  callerPanelId?: string;
  associateSession?: string;
  noAssociate?: boolean;
}

interface PaneCreateItem {
  name: string;
  worktreeName?: string;
  branch?: string;
  baseBranch?: string;
  sessionPrompt?: string;
  pinned?: boolean;
  tool: PaneToolSpec;
  /** A native session id the new Pane's agent resumes, as panes adopt --resume. */
  resume?: string;
}

type PaneToolSpec =
  | { agent: RunpaneAgent; title?: string; initialInput?: string; initialInputAsFilePointer?: boolean; initialInputAttachments?: string[] }
  | { command: string; agentType?: RunpaneAgent; title?: string; initialInput?: string; initialInputAsFilePointer?: boolean; initialInputAttachments?: string[] };

interface PromptWarning {
  code: 'leading-bang-runs-shell' | 'leading-hash-memory' | 'leading-slash-command' | 'leading-at-mention';
  message: string;
}

interface PaneCreateSuccessItem {
  /** False when the pane was created but did not become ready or take its initial input. */
  ok: boolean;
  index: number;
  name?: string;
  pinned: boolean;
  sessionId?: string;
  paneId?: string;
  panelId?: string;
  tool?: { title: string; command: string; agent?: RunpaneAgent };
  active?: boolean;
  focused?: boolean;
  worktreePath?: string;
  nextCommand?: string;
  readiness?: PanelReadiness;
  initialInput?: InitialInputDeliveryResult;
  /** `machine`: the other machine the Pane runs on, when it joined this machine's Session from there. */
  association?: { sessionId: string; ok: boolean; error?: string; machine?: string; code?: string; next?: string };
  promptFile?: string;
  attachments?: string[];
  warnings?: PromptWarning[];
  expectedReport?: ExpectedReport;
  /** Set when setup waits for a slot; the agent starts after setup, so there is no panel yet. */
  setupQueue?: { position: number; message: string };
  setupPending?: { message: string };
  /** The base a worktree Pane started from; `notice` says when it could not be refreshed from the remote. */
  base?: PaneBase;
}

interface PaneBase {
  ref: string;
  commit?: string;
  refresh: 'fetched' | 'recent' | 'skipped' | 'failed';
  notice?: string;
}

interface PaneCreateFailureItem {
  ok: false;
  index: number;
  name?: string;
  sessionId?: string;
  paneId?: string;
  panelId?: string;
  worktreePath?: string;
  error: { message: string; code?: string };
}

interface PaneCreateResult {
  /** Epoch of the pre-dispatch journal position. */
  epoch?: string;
  ok: boolean;
  generation?: number;
  repo: RepoSummary;
  items: Array<PaneCreateSuccessItem | PaneCreateFailureItem>;
}

interface InitialInputDeliveryResult {
  delivered: boolean;
  submitted: boolean;
  inputBytes: number;
  strategy?: 'codex-ctrl-enter' | 'enter' | 'argument';
  sequenceName?: 'codex-ctrl-enter-cr' | 'enter-cr' | 'argument';
  verifiedSubmitted?: boolean;
  verification?: 'observed' | 'unverifiable';
  delivery?: Delivery;
  staged?: boolean;
  attempts?: number;
  sentAt?: string;
  blocked?: PanelBlockedState;
  error?: { message: string; code?: string };
  nextCommand?: string;
}

interface PaneSummary {
  id: string;
  paneId: string;
  name: string;
  status: string;
  agentStatus: 'active' | 'idle';
  agentState?: 'ready' | 'working' | 'blocked' | 'none';
  worktreePath: string;
  repoId: number;
  repoName?: string;
  panelCount: number;
  pinned: boolean;
  createdAt?: string;
  lastActivity?: string;
  inactiveSince?: string;
  paused?: PausedMark;
  archived?: boolean;
  ownership: 'pane' | 'external';
}

interface PausedMark {
  at: string;
  by: 'manual' | 'auto' | 'move';
  idleHours?: number;
  runScript?: boolean;
  machine?: string;
  arriving?: boolean;
  interrupted?: boolean;
}

interface PauseResult {
  ok: boolean;
  action: 'paused' | 'resumed';
  scope: { kind: 'panel' | 'pane' | 'session'; panelId?: string; paneId?: string; paneName?: string; sessionId?: string; sessionName?: string };
  panelIds: string[];
  unchanged: number;
  failed: Array<{ panelId: string; error: string }>;
  message: string;
  nextCommand: string;
}

interface PaneListResult {
  ok: true;
  repo?: RepoSummary;
  panes: PaneSummary[];
}

interface UsageTotalsResult {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  messageCount: number;
  estimatedCostUsd: number;
  costIncomplete: boolean;
  cacheSavingsUsd: number;
}

interface UsageByModelResult extends UsageTotalsResult {
  model: string;
  provider: 'claude' | 'codex';
}

interface PaneCostSliceResult extends UsageTotalsResult {
  uncachedCostUsd: number;
  uncachedInputTokens: number;
  cacheHitRate: number;
  byModel: UsageByModelResult[];
}

interface PaneCostEntryResult extends PaneCostSliceResult {
  paneId: string;
  paneName: string;
  worktreePath: string;
  repoId: number | null;
  archived: boolean;
  createdAtMs: number;
}

interface PaneCostResult {
  ok: true;
  fromMs: number;
  toMs: number;
  pricingAsOf: string;
  panes: PaneCostEntryResult[];
  unattributed?: PaneCostSliceResult;
  totals?: UsageTotalsResult;
}

interface PaneArchiveRequest {
  paneId: string;
  force?: boolean;
  source?: 'user' | 'agent';
  dryRun?: boolean;
  removeWorktree?: boolean;
}

interface PaneArchiveBulkRequest {
  sessionId: string;
  merged: true;
  /** Also Panes whose PR closed without merging. */
  closed?: true;
  source?: 'user' | 'agent';
  dryRun?: boolean;
  removeWorktree?: boolean;
}

interface PanePinRequest {
  paneId: string;
  pinned: boolean;
  dryRun?: boolean;
}

interface PanePinResult {
  ok: true;
  generation?: number;
  paneId: string;
  pinned: boolean;
  dryRun?: true;
  favoritePinnedAt?: string;
}

interface PaneRenameRequest {
  paneId: string;
  name: string;
  dryRun?: boolean;
}

interface PaneRenameResult {
  ok: true;
  generation?: number;
  dryRun?: true;
  pane: PaneSummary;
}

interface PaneFocusRequest {
  paneId: string;
  panelId?: string;
  source?: 'user' | 'agent';
}

interface PaneFocusResult {
  ok: true;
  paneId: string;
  panelId?: string;
  focused: true;
}

interface PanelOpenRequest {
  paneId: string;
  url?: string;
  filePath?: string;
  title?: string;
  placement: 'split' | 'tab';
  noFocus?: boolean;
  focus?: boolean;
  source?: 'user' | 'agent';
  callerPanelId?: string;
}

interface PanelOpenResult {
  ok: true;
  paneId: string;
  panelId: string;
  /** `browser` or `editor` for a page or file; a pane:// link to a tab gives that tab's own type. */
  type: string;
  title: string;
  url?: string;
  filePath?: string;
  placement: 'split' | 'tab';
  active: boolean;
  reused: boolean;
}

interface PanelCloseRequest {
  panelId: string;
  dryRun?: boolean;
  force?: boolean;
  source?: 'user' | 'agent';
}

type PanelCloseRefusalCode = 'opened-by-user' | 'permanent' | 'agent-busy' | 'unsent-input' | 'input-unknown';

interface PanelCloseResult {
  ok: boolean;
  generation?: number;
  /** Omitted only when the tab was already gone. */
  paneId?: string;
  panelId: string;
  type?: string;
  title?: string;
  closed: boolean;
  forced?: boolean;
  alreadyClosed?: boolean;
  dryRun?: boolean;
  wouldClose?: boolean;
  refused?: { code: PanelCloseRefusalCode; message: string; next: string };
}

/** An agent mid-turn (`working`) or waiting for an answer (`blocked`); archiving would stop it. */
interface PaneArchiveBusyAgent {
  panelId: string;
  title: string;
  state: 'working' | 'blocked';
}

interface PaneArchiveSafetyCheck {
  performed: boolean;
  hasUncommittedChanges?: boolean;
  hasUntrackedFiles?: boolean;
  hasUpstream?: boolean;
  upstream?: string;
  upstreamRefreshed?: boolean;
  unpushedCommits?: number;
  unpushedCommitDetails?: Array<{ sha: string; subject: string }>;
  reason?: 'external-worktree' | 'main-repo' | 'missing-project-context' | 'git-error';
  worktreeWillRemain?: true;
  upstreamGone?: boolean;
  mergedViaPr?: { number: number; headOid: string };
  busyAgents?: PaneArchiveBusyAgent[];
  unsentInput?: Array<{ panelId: string; title: string; kind: 'composer' | 'editor' }>;
}

type PaneArchiveBlockCode = 'uncommitted-changes' | 'unpushed-commits' | 'uncommitted-and-unpushed' | 'status-unknown' | 'agent-busy' | 'unsent-input';

interface PaneArchiveBlockedResult {
  ok: false;
  generation?: number;
  paneId: string;
  blocked: {
    code: PaneArchiveBlockCode;
    message: string;
    safetyCheck: PaneArchiveSafetyCheck;
  };
  nextCommand: string;
}

/** Released CLIs decode exactly these values; new detail goes in new optional fields such as `trashDeletion`. */
type WorktreeCleanupState = 'completed' | 'failed' | 'timeout' | 'not-applicable';
type WorktreeTrashDeletion = 'pending' | 'done';

interface PaneArchiveSuccessResult {
  ok: boolean;
  generation?: number;
  paneId: string;
  archived: true;
  forced: boolean;
  worktreeCleanup: WorktreeCleanupState;
  trashDeletion?: WorktreeTrashDeletion;
  cleanupError?: string;
  remainingPath?: string;
  worktreePath?: string;
  safetyCheck: PaneArchiveSafetyCheck;
}

interface PaneArchiveBulkItem {
  paneId: string;
  name?: string;
  outcome: 'archived' | 'would-archive' | 'skipped' | 'failed';
  skipped?: { code: PaneArchiveBlockCode | 'missing-pane' | 'already-archived' | 'main-repo' | 'pr-open' | 'pr-not-merged' | 'pr-status-unknown'; message: string };
  error?: string;
  pr?: { state: 'open' | 'merged' | 'closed' | 'none' | 'unknown'; number?: number; reason?: string };
  safetyCheck?: PaneArchiveSafetyCheck;
  worktreeCleanup?: WorktreeCleanupState;
  trashDeletion?: WorktreeTrashDeletion;
  cleanupError?: string;
  remainingPath?: string;
  worktreePath?: string;
  scratch?: PaneScratch;
}

/** `$PANE_SCRATCH_DIR` with everything in it, which archive deletes. */
interface PaneScratch {
  path: string;
  bytes: number;
  deletedAt?: string;
}

interface PaneArchiveBulkResult {
  ok: boolean;
  sessionId: string;
  merged: true;
  closed?: true;
  dryRun?: true;
  removeWorktree: boolean;
  archived: number;
  skipped: number;
  failed: number;
  items: PaneArchiveBulkItem[];
}

interface PaneArchiveDryRunResult {
  ok: true;
  paneId: string;
  dryRun: true;
  wouldArchive: boolean;
  forced: boolean;
  safetyCheck: PaneArchiveSafetyCheck;
  blocked?: PaneArchiveBlockedResult['blocked'];
  scratch?: PaneScratch;
}

type PaneArchiveResult = PaneArchiveSuccessResult | PaneArchiveBlockedResult | PaneArchiveDryRunResult;

/** The latest `runpane report` from an agent panel. */
export interface AgentReport {
  state: 'ready' | 'blocked' | 'failed' | 'done';
  pr?: number;
  head?: string;
  summary?: string;
  summaryTruncated?: true;
  summaryPath?: string;
  question?: string;
  /** A blocked report's buttons (`--choices`). */
  choices?: NotifyChoice[];
  /** A blocked report's several questions (`--questions`). */
  questions?: NotifySubQuestion[];
  /** To-dos: the `--todo` reference ("T-28"). The Session's machine reads it as its own to-do. */
  todo?: string;
  /** The install id of the machine the report was made on, sent with `todo`. */
  installId?: string;
  reportedAt: string;
}

interface ReportResult {
  ok: true;
  generation?: number;
  paneId: string;
  panelId: string;
  report: AgentReport;
  sessionIds: string[];
  /** Watches waiting when the report was journaled; absent from older daemons. */
  liveWatchers?: number;
  /** Recorded anyway: a blocked report's card check, and a --todo left to the Session's machine. */
  warnings?: string[];
}

type PanelLastMessageResult =
  | {
    ok: true;
    panelId: string;
    paneId: string;
    agentType: string;
    text: string;
    length: number;
    limit: number;
    truncated: boolean;
  }
  | {
    ok: false;
    panelId: string;
    paneId: string;
    reason: 'transcript-unavailable';
    message: string;
  };

interface PanelSummary {
  id: string;
  panelId: string;
  paneId: string;
  type: string;
  title: string;
  active: boolean;
  initialized?: boolean;
  running?: boolean;
  agentType?: string;
  agentDetection?: 'declared' | 'command' | 'process' | 'screen';
  launchCommand?: string;
  /** On a `runpane run` tab: its command and how it stands. */
  command?: PanelCommand;
  isCliPanel?: boolean;
  dock?: boolean;
  position?: number;
  createdAt?: string;
  lastActiveAt?: string;
  report?: AgentReport;
  paused?: PausedMark;
  /** Saved agent session ID that reopens this panel. */
  resumeId?: string;
  /** Which rule resumes with resumeId: derived Agent Farm, the panel's configured command, or built-in agent capture. */
  resumeSource?: 'agent-farm' | 'configured' | 'agent';
  /** Who opened the tab through runpane; omitted for the person's tabs and tabs from before Pane recorded it. */
  openedBy?: { source: 'agent' | 'user'; panelId?: string };
  /** A chat tab's composer settings as its settings row shows them; absent from an older Pane. */
  chat?: { fullAccess: boolean; mode?: string; model?: string; effort?: string };
}

interface PanelListResult {
  ok: true;
  paneId: string;
  panels: PanelSummary[];
}

interface PanelResumeManyResult {
  ok: boolean;
  scope: { kind: 'session' | 'all-stopped'; sessionId?: string; sessionName?: string };
  resumed: number;
  alreadyRunning: number;
  failed: number;
  notReady: number;
  concurrency: number;
  items: Array<{
    ok: boolean;
    panelId: string;
    paneId: string;
    paneName: string;
    panelTitle?: string;
    agentType?: string;
    action?: 'resumed' | 'already-running';
    message?: string;
    agentSessionId?: string;
    readiness?: PanelReadiness;
    error?: string;
  }>;
  nextCommand?: string;
}

interface PanelResumeResult {
  ok: boolean;
  panelId: string;
  paneId: string;
  action: 'resumed' | 'already-running';
  message: string;
  agentType?: string;
  agentSessionId?: string;
  panel: PanelSummary;
  readiness?: PanelReadiness;
  nextCommand: string;
}

interface PanelCreateRequest {
  paneId: string;
  type?: 'terminal' | 'chat';
  tool?: PaneToolSpec;
  /** A chat tab: a plain agent, or an Agent Farm profile with its launch arguments. */
  chat?: { agent?: string; profile?: string; args?: Record<string, string>; parent?: string; initialInput?: string; title?: string; fullAccess?: boolean; mode?: string; model?: string; effort?: string };
  /** A native session id the new tab resumes, as panes adopt --resume. */
  resume?: string;
  noFocus?: boolean;
  focus?: boolean;
  source?: 'user' | 'agent';
  callerPanelId?: string;
  waitReady?: boolean;
  readyTimeoutMs?: number;
  expectReport?: boolean;
  /** `agents start --todo <T-n>`: the to-do the new agent works on. */
  todo?: string;
}

/** The report Pane waits for after `--expect-report`. */
interface ExpectedReport {
  since: string;
}

interface PanelCreateResult {
  /** Epoch of the pre-dispatch journal position. */
  epoch?: string;
  ok: boolean;
  generation?: number;
  paneId: string;
  panelId: string;
  title: string;
  active: boolean;
  focused: boolean;
  tool: {
    title: string;
    command: string;
    agent?: RunpaneAgent;
  };
  readiness?: PanelReadiness;
  initialInput?: InitialInputDeliveryResult;
  promptFile?: string;
  attachments?: string[];
  warnings?: PromptWarning[];
  expectedReport?: ExpectedReport;
  /** `--full-access`: whether the chat tab has it; a copy of `chat.fullAccess`. */
  fullAccess?: { requested: true; applied: boolean };
  /** A chat tab created with --full-access, --mode, --model or --effort: what was applied, and why not. */
  chat?: { fullAccess?: { requested: true; applied: boolean }; mode?: string; model?: string; effort?: string; reason?: string };
  nextCommand?: string;
}

interface PanelOutputRecord {
  type: string;
  data: JsonValue;
  timestamp: string;
}

interface PanelOutputResult {
  ok: true;
  panelId: string;
  paneId?: string;
  limit: number;
  returnedCount: number;
  hasMore: boolean;
  outputs: PanelOutputRecord[];
  text: string;
}

interface PanelInputRequest {
  panelId: string;
  input: string;
  /** panels submit only: send `Read and follow <prompt file>` in place of the text. */
  asFilePointer?: boolean;
  /** panels submit only: absolute paths of `--attach` files to copy beside the prompt file. */
  attachments?: string[];
  interrupt?: boolean;
  source?: 'user' | 'agent';
  /** panels submit only. */
  expectReport?: boolean;
  /** panels submit only: type nothing unless an agent, not the shell, has the foreground. */
  agentOnly?: boolean;
  /** panels submit `--await-reply`: Pane holds the reply for this call from before the message is typed. */
  awaitReply?: boolean;
  /** panels submit `--for-person`: the person's own words, passed on; no reply line. */
  personWords?: boolean;
}

interface PanelInputResult {
  ok: true;
  generation?: number;
  panelId: string;
  paneId?: string;
  inputBytes: number;
  sentAt: string;
  nextCommand?: string;
}

interface PanelStateSummary {
  initialized: boolean;
  running?: boolean;
  isAlternateScreen?: boolean;
  activityStatus?: 'active' | 'idle';
  isCliReady?: boolean;
  isCliPanel?: boolean;
  agentType?: RunpaneAgent;
  lastActivity?: string;
}

/** Where a prompt sent to a Claude or Codex composer went, and what Pane read to know. */
interface Delivery {
  state: 'taken' | 'queued' | 'in-composer' | 'unknown';
  evidence: 'transcript' | 'screen' | 'argv' | 'acp-receipt';
  message?: string;
}

interface PanelBlockedState {
  kind: 'first-run-dialog' | 'codex-update' | 'agent-prompt' | 'submission_unverified' | 'composer-unknown' | 'unknown';
  message: string;
  suggestedCommand?: string;
}

/** Why a `ready` wait on a launched command did not match. */
interface PanelReadinessReason {
  code: 'no-agent-detected' | 'agent-not-ready' | 'command-exited';
  message: string;
}

interface PanelReadiness {
  ok: boolean;
  condition: string;
  matched: boolean;
  timedOut: boolean;
  elapsedMs: number;
  state: PanelStateSummary;
  blocked?: PanelBlockedState;
  reason?: PanelReadinessReason;
  nextCommand?: string;
}

interface PanelScreenResult {
  ok: true;
  panelId: string;
  paneId?: string;
  source: 'alternateScreen' | 'scrollback' | 'persistedOutput' | 'empty' | 'acpTranscript';
  limit: number;
  returnedLineCount: number;
  hasMore: boolean;
  text: string;
  state: PanelStateSummary;
  command?: PanelCommand;
  composer: {
    isPresent: boolean;
    hasUndeliveredText: boolean;
    ghostText?: string;
  };
  nextCommand?: string;
}

interface PanelSubmitResult {
  /** Epoch of the pre-dispatch journal position. */
  epoch?: string;
  ok: boolean;
  /** T-104: the message's id when an agent's tab sent it to another agent's tab. */
  messageId?: string;
  generation?: number;
  panelId: string;
  paneId?: string;
  inputBytes: number;
  enter: 'cr' | 'tab' | 'none';
  sequenceName: 'codex-ctrl-enter-cr' | 'enter-cr' | 'tab' | 'acp';
  operationId?: string;
  verifiedSubmitted: boolean;
  verification?: 'observed' | 'unverifiable';
  delivery?: Delivery;
  sentAt: string;
  blocked?: PanelBlockedState;
  promptFile?: string;
  attachments?: string[];
  warnings?: PromptWarning[];
  expectedReport?: ExpectedReport;
  nextCommand?: string;
}

interface PanelSubmitComposerResult {
  ok: boolean;
  generation?: number;
  panelId: string;
  paneId?: string;
  inputBytes: number;
  strategy: 'codex-ctrl-enter' | 'enter' | 'tab';
  sequenceName: 'codex-ctrl-enter-cr' | 'enter-cr' | 'tab';
  verifiedSubmitted: boolean;
  verification?: 'observed' | 'unverifiable';
  delivery?: Delivery;
  sentAt: string;
  blocked?: PanelBlockedState;
  nextCommand?: string;
}

interface PanelWaitResult extends PanelReadiness {
  panelId: string;
  paneId?: string;
  stopped?: true;
  command?: PanelCommand;
  screen: {
    source: PanelScreenResult['source'] | 'acpTranscript';
    text: string;
    hasMore: boolean;
  };
}

interface AgentDoctorResult {
  ok: boolean;
  agent: RunpaneAgent;
  command: string;
  repo?: RepoSummary;
  environment?: string;
  available: boolean;
  executablePath?: string;
  version?: string;
  checks: Array<{
    name: string;
    ok: boolean;
    message: string;
  }>;
  warnings?: string[];
}

type WorkspaceEntryKind =
  | 'agent.ready'
  | 'agent.busy'
  | 'agent.blocked'
  | 'agent.unknown'
  | 'agent.idle'
  | 'pane.created'
  | 'pane.gone'
  | 'panel.exited'
  | 'panel.stopped'
  | 'panel.paused'
  | 'panel.unpaused'
  | 'agent.report'
  | 'agent.report.missing'
  | 'pane.associated'
  | 'pane.detached'
  | 'pr.conflicted'
  | 'pr.checks'
  | 'pr.merged'
  | 'pr.closed'
  | 'pr.head'
  | 'pr.base_changed'
  | 'pr.base_deleted'
  | 'pr.review'
  | 'pr.comment'
  | 'pr.stopped'
  | 'github.unavailable'
  | 'github.recovered'
  | 'item.created'
  | 'item.answered'
  | 'session.created'
  | 'session.archived'
  | 'orchestrator.turn_ended';

interface WorkspacePanelSummary {
  panelId: string;
  title: string;
  agentType?: string;
  agentState?: 'blocked' | 'working' | 'idle' | 'unknown';
  running?: boolean;
}

interface WorkspaceEntry {
  gen: number;
  at: string;
  kind: WorkspaceEntryKind;
  paneId: string;
  paneName: string;
  repoId?: number;
  repoName?: string;
  worktreePath?: string;
  panelId?: string;
  panelTitle?: string;
  agentType?: string;
  from?: 'blocked' | 'working' | 'idle' | 'unknown';
  to?: 'blocked' | 'working' | 'idle' | 'unknown';
  source: 'agent' | 'exit' | 'session' | 'github';
  reason?: string | null;
  settledMs?: number;
  idleMs?: number;
  idleCount?: number;
  heldInput?: string;
  heldInputPresent?: boolean;
  exitCode?: number;
  running?: boolean;
  baseline?: true;
  replay?: true;
  changedWhileAway?: boolean;
  sessionId?: string;
  sessionName?: string;
  pr?: { number: number; url: string; headOid: string };
  base?: { from: string; to: string };
  checks?: 'passed' | 'failed';
  failingChecks?: string[];
  panels?: WorkspacePanelSummary[];
  report?: AgentReport;
  lastOutput?: string;
  lastOutputSource?: 'transcript' | 'screen';
  expectedSince?: string;
  screenLines?: string[];
  itemId?: string;
  /** A remote Session member's entry: the saved machine it came from, and its epoch and generation there. */
  machine?: { id: string; label: string; epoch: string; gen: number };
}

interface WorkspaceStateResult {
  ok: true;
  epoch: string;
  generation: number;
  entries: WorkspaceEntry[];
}

interface WorkspaceWaitResult extends WorkspaceStateResult {
  activityGeneration?: number;
  timedOut: boolean;
  dropped?: number;
  reset?: { reason: 'first-use' | 'epoch-changed' | 'cursor-truncated' | 'unknown-consumer' };
  session?: { id: string; name: string };
  nextCommand: string;
}

interface PaneToolInput {
  agent?: string;
  command?: string;
  agentType?: string;
  title?: string;
  initialInput?: string;
  initialInputAsFilePointer?: boolean;
}

interface PaneCreateItemInput {
  name: string;
  worktreeName?: string;
  branch?: string;
  baseBranch?: string;
  sessionPrompt?: string;
  pinned?: boolean;
  tool: PaneToolInput;
}

interface PaneCreateRequestInput {
  repo: PaneCreateRequest['repo'];
  panes: PaneCreateItemInput[];
  dryRun?: boolean;
  timeoutMs?: number;
  waitReady?: boolean;
  readyTimeoutMs?: number;
  concurrency?: number;
  noFocus?: boolean;
  focus?: boolean;
  source?: 'user' | 'agent';
  associateSession?: string;
  noAssociate?: boolean;
}

interface PaneAdoptRequestInput extends Omit<PaneAdoptRequest, 'panes'> {
  panes: Array<Omit<PaneAdoptRequest['panes'][number], 'tool'> & { tool: PaneToolInput }>;
}

const agentSchema = boundary.enumeration(...RUNPANE_CONTRACT.enums.agents);
const repoSummarySchema: BoundarySchema<RepoSummary> = boundary.object({
  id: boundary.number,
  name: boundary.string,
  path: boundary.string,
  active: boundary.boolean,
  environment: boundary.optional(boundary.string),
  sessionCount: boundary.number,
});
const repoAddPreviewSchema: BoundarySchema<RepoAddPreview> = boundary.object({
  name: boundary.string,
  path: boundary.string,
  alreadyExists: boundary.boolean,
  wouldCreate: boundary.boolean,
  environment: boundary.optional(boundary.string),
});
const pausedMarkSchema: BoundarySchema<PausedMark> = boundary.object({
  at: boundary.string,
  by: boundary.enumeration('manual', 'auto', 'move'),
  idleHours: boundary.optional(boundary.number),
  runScript: boundary.optional(boundary.boolean),
  machine: boundary.optional(boundary.string),
  arriving: boundary.optional(boundary.boolean),
  interrupted: boundary.optional(boundary.boolean),
});
const pauseResultSchema: BoundarySchema<PauseResult> = boundary.object({
  ok: boundary.boolean,
  action: boundary.enumeration('paused', 'resumed'),
  scope: boundary.object({
    kind: boundary.enumeration('panel', 'pane', 'session'),
    panelId: boundary.optional(boundary.string),
    paneId: boundary.optional(boundary.string),
    paneName: boundary.optional(boundary.string),
    sessionId: boundary.optional(boundary.string),
    sessionName: boundary.optional(boundary.string),
  }),
  panelIds: boundary.array(boundary.string),
  unchanged: boundary.number,
  failed: boundary.array(boundary.object({ panelId: boundary.string, error: boundary.string })),
  message: boundary.string,
  nextCommand: boundary.string,
});
const paneSummarySchema: BoundarySchema<PaneSummary> = boundary.object({
  id: boundary.string,
  paneId: boundary.string,
  name: boundary.string,
  status: boundary.string,
  agentStatus: boundary.enumeration('active', 'idle'),
  agentState: boundary.optional(boundary.enumeration('ready', 'working', 'blocked', 'none')),
  worktreePath: boundary.string,
  repoId: boundary.number,
  repoName: boundary.optional(boundary.string),
  panelCount: boundary.number,
  pinned: boundary.boolean,
  createdAt: boundary.optional(boundary.string),
  lastActivity: boundary.optional(boundary.string),
  inactiveSince: boundary.optional(boundary.string),
  paused: boundary.optional(pausedMarkSchema),
  archived: boundary.optional(boundary.boolean),
  ownership: boundary.enumeration('pane', 'external'),
});
const panelBlockedSchema: BoundarySchema<PanelBlockedState> = boundary.object({
  kind: boundary.enumeration('first-run-dialog', 'codex-update', 'agent-prompt', 'submission_unverified', 'composer-unknown', 'unknown'),
  message: boundary.string,
  suggestedCommand: boundary.optional(boundary.string),
});
const panelStateSchema: BoundarySchema<PanelStateSummary> = boundary.object({
  initialized: boundary.boolean,
  running: boundary.optional(boundary.boolean),
  isAlternateScreen: boundary.optional(boundary.boolean),
  activityStatus: boundary.optional(boundary.enumeration('active', 'idle')),
  isCliReady: boundary.optional(boundary.boolean),
  isCliPanel: boundary.optional(boundary.boolean),
  agentType: boundary.optional(agentSchema),
  lastActivity: boundary.optional(boundary.string),
});
const panelReadinessReasonSchema: BoundarySchema<PanelReadinessReason | undefined> = boundary.optional(boundary.object({
  code: boundary.enumeration('no-agent-detected', 'agent-not-ready', 'command-exited'),
  message: boundary.string,
}));
const panelReadinessSchema: BoundarySchema<PanelReadiness> = boundary.object({
  ok: boundary.boolean,
  condition: boundary.string,
  matched: boundary.boolean,
  timedOut: boundary.boolean,
  elapsedMs: boundary.number,
  state: panelStateSchema,
  blocked: boundary.optional(panelBlockedSchema),
  reason: panelReadinessReasonSchema,
  nextCommand: boundary.optional(boundary.string),
});
const verificationSchema = boundary.optional(boundary.enumeration('observed', 'unverifiable'));
const deliverySchema: BoundarySchema<Delivery | undefined> = boundary.optional(boundary.object({
  state: boundary.enumeration('taken', 'queued', 'in-composer', 'unknown'),
  evidence: boundary.enumeration('transcript', 'screen', 'argv', 'acp-receipt'),
  message: boundary.optional(boundary.string),
}));
const promptWarningsSchema = boundary.optional(boundary.array(boundary.object({
  code: boundary.enumeration('leading-bang-runs-shell', 'leading-hash-memory', 'leading-slash-command', 'leading-at-mention'),
  message: boundary.string,
})));
const initialInputSchema: BoundarySchema<InitialInputDeliveryResult> = boundary.object({
  delivered: boundary.boolean,
  submitted: boundary.boolean,
  inputBytes: boundary.number,
  strategy: boundary.optional(boundary.enumeration('codex-ctrl-enter', 'enter', 'argument')),
  sequenceName: boundary.optional(boundary.enumeration('codex-ctrl-enter-cr', 'enter-cr', 'argument')),
  verifiedSubmitted: boundary.optional(boundary.boolean),
  verification: verificationSchema,
  delivery: deliverySchema,
  staged: boundary.optional(boundary.boolean),
  attempts: boundary.optional(boundary.number),
  sentAt: boundary.optional(boundary.string),
  blocked: boundary.optional(panelBlockedSchema),
  error: boundary.optional(boundary.object({
    message: boundary.string,
    code: boundary.optional(boundary.string),
  })),
  nextCommand: boundary.optional(boundary.string),
});
const paneScratchSchema: BoundarySchema<PaneScratch> = boundary.object({ path: boundary.string, bytes: boundary.number, deletedAt: boundary.optional(boundary.string) });
const archiveSafetySchema: BoundarySchema<PaneArchiveSafetyCheck> = boundary.object({
  performed: boundary.boolean,
  hasUncommittedChanges: boundary.optional(boundary.boolean),
  hasUntrackedFiles: boundary.optional(boundary.boolean),
  hasUpstream: boundary.optional(boundary.boolean),
  upstream: boundary.optional(boundary.string),
  upstreamRefreshed: boundary.optional(boundary.boolean),
  unpushedCommits: boundary.optional(boundary.number),
  unpushedCommitDetails: boundary.optional(boundary.array(boundary.object({
    sha: boundary.string,
    subject: boundary.string,
  }))),
  reason: boundary.optional(boundary.enumeration('external-worktree', 'main-repo', 'missing-project-context', 'git-error')),
  worktreeWillRemain: boundary.optional(boundary.literal(true)),
  upstreamGone: boundary.optional(boundary.boolean),
  mergedViaPr: boundary.optional(boundary.object({
    number: boundary.number,
    headOid: boundary.string,
  })),
  busyAgents: boundary.optional(boundary.array(boundary.object({
    panelId: boundary.string,
    title: boundary.string,
    state: boundary.enumeration('working', 'blocked'),
  }))),
  unsentInput: boundary.optional(boundary.array(boundary.object({
    panelId: boundary.string,
    title: boundary.string,
    kind: boundary.enumeration('composer', 'editor'),
  }))),
});
const reportChoiceSchema = boundary.object({
  label: boundary.nonEmptyString,
  detail: boundary.optional(boundary.string),
  recommended: boundary.optional(boundary.boolean),
  short: boundary.optional(boundary.string),
  needsText: boundary.optional(boundary.boolean),
  image: boundary.optional(boundary.string),
});
const agentReportFields = {
  state: boundary.enumeration('ready', 'blocked', 'failed', 'done'),
  pr: boundary.optional(boundary.number),
  head: boundary.optional(boundary.string),
  summary: boundary.optional(boundary.string),
  summaryTruncated: boundary.optional(boundary.literal(true)),
  summaryPath: boundary.optional(boundary.string),
  question: boundary.optional(boundary.string),
  choices: boundary.optional(boundary.array(reportChoiceSchema)),
  questions: boundary.optional(boundary.array(boundary.object({
    title: boundary.string,
    choices: boundary.array(reportChoiceSchema),
    why: boundary.optional(boundary.string),
  }))),
  todo: boundary.optional(boundary.string),
  installId: boundary.optional(boundary.string),
  reportedAt: boundary.string,
};
const agentReportSchema: BoundarySchema<AgentReport> = boundary.object(agentReportFields);
const expectedReportSchema: BoundarySchema<ExpectedReport> = boundary.object({ since: boundary.string });
const reportResultSchema: BoundarySchema<ReportResult> = boundary.object({
  ok: boundary.literal(true),
  generation: boundary.optional(boundary.number),
  paneId: boundary.string,
  panelId: boundary.string,
  report: agentReportSchema,
  sessionIds: boundary.array(boundary.string),
  liveWatchers: boundary.optional(boundary.number),
  warnings: boundary.optional(boundary.array(boundary.string)),
});
/** What `runpane:panels:conversation` returns: the recorded conversation and whether Pane is sure the panel is on it. */
interface PanelConversationResult {
  ok: true;
  paneId: string;
  panelId: string;
  conversationId: string;
  source?: ConversationSource;
  sure: boolean;
  generation?: number;
}
const panelConversationResultSchema: BoundarySchema<PanelConversationResult> = boundary.object({
  ok: boundary.literal(true),
  paneId: boundary.string,
  panelId: boundary.string,
  conversationId: boundary.string,
  source: boundary.optional(boundary.enumeration('startup', 'resume', 'clear', 'compact')),
  sure: boundary.boolean,
  generation: boundary.optional(boundary.number),
});
const panelLastMessageResultSchema: BoundarySchema<PanelLastMessageResult> = boundary.union(
  boundary.object({
    ok: boundary.literal(true),
    panelId: boundary.string,
    paneId: boundary.string,
    agentType: boundary.string,
    text: boundary.string,
    length: boundary.number,
    limit: boundary.number,
    truncated: boundary.boolean,
  }),
  boundary.object({
    ok: boundary.literal(false),
    panelId: boundary.string,
    paneId: boundary.string,
    reason: boundary.literal('transcript-unavailable'),
    message: boundary.string,
  }),
);
const archiveBlockCodeSchema = boundary.enumeration('uncommitted-changes', 'unpushed-commits', 'uncommitted-and-unpushed', 'status-unknown', 'agent-busy', 'unsent-input');
const worktreeCleanupSchema = boundary.enumeration('completed', 'failed', 'timeout', 'not-applicable');
const trashDeletionSchema = boundary.enumeration('pending', 'done');
const panelSummarySchema: BoundarySchema<PanelSummary> = boundary.object({
  id: boundary.string,
  panelId: boundary.string,
  paneId: boundary.string,
  type: boundary.string,
  title: boundary.string,
  active: boundary.boolean,
  initialized: boundary.optional(boundary.boolean),
  running: boundary.optional(boundary.boolean),
  agentType: boundary.optional(boundary.string),
  agentDetection: boundary.optional(boundary.enumeration('declared', 'command', 'process', 'screen')),
  launchCommand: boundary.optional(boundary.string),
  command: boundary.optional(panelCommandSchema),
  isCliPanel: boundary.optional(boundary.boolean),
  dock: boundary.optional(boundary.boolean),
  position: boundary.optional(boundary.number),
  createdAt: boundary.optional(boundary.string),
  lastActiveAt: boundary.optional(boundary.string),
  report: boundary.optional(agentReportSchema),
  paused: boundary.optional(pausedMarkSchema),
  resumeId: boundary.optional(boundary.string),
  resumeSource: boundary.optional(boundary.enumeration('agent-farm', 'configured', 'agent')),
  openedBy: boundary.optional(boundary.object({
    source: boundary.enumeration('agent', 'user'),
    panelId: boundary.optional(boundary.string),
  })),
  chat: boundary.optional(boundary.object({
    fullAccess: boundary.boolean,
    mode: boundary.optional(boundary.string),
    model: boundary.optional(boundary.string),
    effort: boundary.optional(boundary.string),
  })),
});

export const repoListResultSchema: BoundarySchema<RepoListResult> = boundary.object({
  ok: boundary.literal(true),
  repos: boundary.array(repoSummarySchema),
});
const repoAddResultSchema: BoundarySchema<RepoAddResult> = boundary.object({
  ok: boundary.literal(true),
  created: boundary.boolean,
  dryRun: boundary.optional(boundary.boolean),
  repo: boundary.optional(repoSummarySchema),
  preview: boundary.optional(repoAddPreviewSchema),
});
const nullableString = boundary.union(boundary.string, boundary.literal(null));
const repoScriptSourceSchema: BoundarySchema<RepoScriptSource> = boundary.object({
  command: boundary.string,
  source: boundary.string,
});
const nullableScriptSource = boundary.union(repoScriptSourceSchema, boundary.literal(null));
const repoScriptSettingSchema: BoundarySchema<RepoScriptSetting> = boundary.object({
  value: nullableString,
  fallback: nullableScriptSource,
  effective: nullableScriptSource,
});
const repoSettingsSchema: BoundarySchema<RepoSettings> = boundary.object({
  name: boundary.string,
  path: boundary.string,
  currentBranch: nullableString,
  worktreeFolder: nullableString,
  openIdeCommand: nullableString,
  systemPrompt: nullableString,
  configFile: nullableString,
  buildScript: repoScriptSettingSchema,
  runScript: repoScriptSettingSchema,
  archiveScript: repoScriptSettingSchema,
  envVars: boundary.optional(boundary.array(boundary.union(
    boundary.object({ key: boundary.string, source: boundary.literal('plain'), value: boundary.string }),
    boundary.object({ key: boundary.string, source: boundary.literal('keychain'), service: boundary.string, account: boundary.string }),
    boundary.object({ key: boundary.string, source: boundary.literal('secret'), project: boundary.string, name: boundary.string }),
  ))),
});
const repoGetResultSchema: BoundarySchema<RepoGetResult> = boundary.object({
  ok: boundary.literal(true),
  repo: repoSummarySchema,
  settings: repoSettingsSchema,
});
const repoUpdateResultSchema: BoundarySchema<RepoUpdateResult> = boundary.object({
  ok: boundary.literal(true),
  dryRun: boundary.optional(boundary.literal(true)),
  changed: boundary.array(boundary.string),
  repo: repoSummarySchema,
  settings: repoSettingsSchema,
});
const repoRenameResultSchema: BoundarySchema<RepoRenameResult> = boundary.object({
  ok: boundary.literal(true),
  repo: repoSummarySchema,
});
export const paneListResultSchema: BoundarySchema<PaneListResult> = boundary.object({
  ok: boundary.literal(true),
  repo: boundary.optional(repoSummarySchema),
  panes: boundary.array(paneSummarySchema),
});
const orchestrationLinkSchema: BoundarySchema<OrchestrationLink> = boundary.object({
  label: boundary.nonEmptyString,
  url: boundary.nonEmptyString,
  kind: boundary.optional(boundary.enumeration('evidence', 'output', 'ticket', 'pull-request', 'other')),
  provenance: boundary.optional(boundary.string),
  addedAt: boundary.nonEmptyString,
});
const orchestrationReportSchema: BoundarySchema<OrchestrationReport> = boundary.object({
  summary: boundary.nonEmptyString,
  status: boundary.enumeration('reported', 'verified'),
  evidence: boundary.array(orchestrationLinkSchema),
  reportedAt: boundary.nonEmptyString,
  provenance: boundary.nonEmptyString,
});
const orchestrationAssociationSchema: BoundarySchema<OrchestrationAssociation> = boundary.object({
  paneId: boundary.nonEmptyString,
  panelIds: boundary.array(boundary.nonEmptyString),
  attachedAt: boundary.nonEmptyString,
  machine: boundary.optional(boundary.object({ id: boundary.nonEmptyString, label: boundary.nonEmptyString })),
  name: boundary.optional(boundary.nonEmptyString),
});
const orchestrationActivitySchema: BoundarySchema<OrchestrationActivity> = boundary.object({
  id: boundary.nonEmptyString,
  kind: boundary.enumeration('created', 'updated', 'associated', 'detached', 'working', 'blocked', 'idle', 'unknown', 'report'),
  message: boundary.string,
  at: boundary.nonEmptyString,
  source: boundary.enumeration('user', 'agent', 'system'),
  paneId: boundary.optional(boundary.nonEmptyString),
  panelId: boundary.optional(boundary.nonEmptyString),
});
const orchestrationSessionRecordSchema: BoundarySchema<OrchestrationSessionRecord> = boundary.object({
  runtime: boundary.optional(boundary.enumeration('windows', 'wsl')),
  wslDistribution: boundary.optional(boundary.nonEmptyString),
  id: boundary.nonEmptyString,
  name: boundary.nonEmptyString,
  nameIsDefault: boundary.optional(boundary.boolean),
  move: boundary.optional(boundary.object({
    state: boundary.enumeration('arriving', 'moving', 'moved'),
    machine: boundary.nonEmptyString,
    moveId: boundary.nonEmptyString,
    at: boundary.nonEmptyString,
  })),
  archived: boundary.optional(boundary.boolean),
  isPinned: boundary.optional(boundary.boolean),
  paused: boundary.optional(pausedMarkSchema),
  agent: agentSchema,
  agentProfile: boundary.optional(boundary.object({ ref: boundary.nonEmptyString, hash: boundary.string })),
  effectiveProfile: boundary.optional(boundary.object({ ref: boundary.nonEmptyString, source: boundary.enumeration('agentProfile', 'lead-tab', 'agent') })),
  launchCommandIgnored: boundary.optional(boundary.object({ ref: boundary.nonEmptyString, next: boundary.nonEmptyString })),
  terminalLead: boundary.optional(boundary.object({ refused: boundary.optional(boundary.nonEmptyString) })),
  internalSessionId: boundary.nonEmptyString,
  panelIds: boundary.jsonObject,
  launchCommand: boundary.optional(boundary.string),
  profile: boundary.optional(boundary.string),
  instructionMode: instructionModeSchema,
  goal: boundary.string,
  context: boundary.string,
  decisions: boundary.array(boundary.string),
  blockers: boundary.array(boundary.string),
  nextAction: boundary.string,
  evidence: boundary.array(orchestrationLinkSchema),
  outputs: boundary.array(orchestrationLinkSchema),
  associations: boundary.array(orchestrationAssociationSchema),
  activity: boundary.array(orchestrationActivitySchema),
  report: boundary.optional(orchestrationReportSchema),
  reportActivityId: boundary.optional(boundary.nonEmptyString),
  reportAcceptedAt: boundary.optional(boundary.nonEmptyString),
  snooze: boundary.optional(boundary.object({ until: boundary.nonEmptyString, message: boundary.optional(boundary.string), at: boundary.nonEmptyString })),
  triggers: boundary.optional(boundary.array(boundary.object({
    id: boundary.nonEmptyString, name: boundary.string, prompt: boundary.string, cron: boundary.optional(boundary.string), at: boundary.optional(boundary.string), scheduleText: boundary.optional(boundary.string),
    setBy: boundary.optional(boundary.object({ by: boundary.string, at: boundary.string, agent: boundary.optional(boundary.string), why: boundary.optional(boundary.string) })),
    enabled: boundary.boolean, compact: boundary.optional(boundary.literal(true)), compactMessage: boundary.optional(boundary.string), nextRunAt: boundary.optional(boundary.string),
    runs: boundary.array(boundary.object({ at: boundary.string, status: boundary.string, detail: boundary.string })),
  }))),
  checkBack: boundary.optional(boundary.object({ at: boundary.nonEmptyString, reason: boundary.optional(boundary.string) })),
  groupId: boundary.optional(boundary.nonEmptyString),
  revision: boundary.number,
  createdAt: boundary.nonEmptyString,
  updatedAt: boundary.nonEmptyString,
});
export const runpaneSessionListResultSchema: BoundarySchema<RunpaneSessionListResult> = boundary.object({
  ok: boundary.literal(true),
  sessions: boundary.array(orchestrationSessionRecordSchema),
  selectedSessionId: boundary.optional(boundary.nonEmptyString),
});
export const runpaneSessionResultSchema: BoundarySchema<RunpaneSessionResult> = boundary.object({
  ok: boundary.literal(true),
  session: orchestrationSessionRecordSchema,
  panelId: boundary.optional(boundary.nonEmptyString),
  internalSessionId: boundary.optional(boundary.nonEmptyString),
  panes: boundary.optional(boundary.object({
    archivedPaneIds: boundary.array(boundary.nonEmptyString),
    keptPanes: boundary.array(boundary.object({ paneId: boundary.nonEmptyString, name: boundary.string, code: archiveBlockCodeSchema })),
    failedPanes: boundary.array(boundary.object({ paneId: boundary.nonEmptyString, name: boundary.string, error: boundary.string })),
  })),
});
const runpaneSessionProfileSwitchResultSchema: BoundarySchema<RunpaneSessionProfileSwitchResult> = boundary.object({
  ok: boundary.literal(true),
  session: orchestrationSessionRecordSchema,
  previous: boundary.object({ agent: agentSchema, ref: boundary.optional(boundary.nonEmptyString) }),
  effect: boundary.enumeration('current', 'kept', 'new-conversation'),
  applied: boundary.enumeration('now', 'after-turn'),
  generation: boundary.optional(boundary.number),
});
const runpaneSessionProfileReloadResultSchema: BoundarySchema<RunpaneSessionProfileReloadResult> = boundary.object({
  ok: boundary.literal(true),
  session: orchestrationSessionRecordSchema,
  applied: boundary.enumeration('now', 'after-turn', 'snapshot-only'),
  generation: boundary.optional(boundary.number),
});
const orchestrationPanelOverviewSchema = boundary.object({
  panelId: boundary.nonEmptyString,
  title: boundary.string,
  type: boundary.optional(boundary.string),
  agentType: boundary.optional(agentSchema),
  state: boundary.enumeration('blocked', 'working', 'idle', 'unknown'),
  initialized: boundary.boolean,
  lastActivityAt: boundary.optional(boundary.nonEmptyString),
  missing: boundary.optional(boundary.boolean),
  report: boundary.optional(boundary.object({ ...agentReportFields, data: boundary.optional(boundary.jsonObject) })),
});
const orchestrationPaneOverviewSchema: BoundarySchema<OrchestrationPaneOverview> = boundary.object({
  paneId: boundary.nonEmptyString,
  name: boundary.string,
  worktreePath: boundary.optional(boundary.string),
  branch: boundary.optional(boundary.string),
  archived: boundary.boolean,
  missing: boundary.boolean,
  panels: boundary.array(orchestrationPanelOverviewSchema),
  git: boundary.optional(boundary.object({
    state: boundary.string,
    ahead: boundary.optional(boundary.number),
    behind: boundary.optional(boundary.number),
    hasUncommittedChanges: boundary.optional(boundary.boolean),
    hasUntrackedFiles: boundary.optional(boundary.boolean),
    prNumber: boundary.optional(boundary.number),
    prUrl: boundary.optional(boundary.string),
    prTitle: boundary.optional(boundary.string),
    prState: boundary.optional(boundary.string),
  })),
  report: boundary.optional(boundary.object({ ...agentReportFields, panelId: boundary.nonEmptyString })),
  machine: boundary.optional(boundary.object({
    id: boundary.nonEmptyString,
    label: boundary.nonEmptyString,
    state: boundary.enumeration('online', 'unreachable', 'older-pane'),
  })),
});
const lockOwnerSchema: BoundarySchema<LockOwner> = boundary.object({
  kind: boundary.enumeration('pane', 'external'),
  paneId: boundary.optional(boundary.nonEmptyString),
  panelId: boundary.optional(boundary.nonEmptyString),
  label: boundary.optional(boundary.string),
});
const lockRecordSchema: BoundarySchema<LockRecord> = boundary.object({
  name: boundary.nonEmptyString,
  scope: boundary.enumeration('session', 'global'),
  sessionId: boundary.optional(boundary.nonEmptyString),
  owner: lockOwnerSchema,
  note: boundary.optional(boundary.string),
  acquiredAt: boundary.nonEmptyString,
  expiresAt: boundary.nonEmptyString,
  ttlMs: boundary.number,
});
const lockAcquireResultSchema: BoundarySchema<LockAcquireResult> = boundary.union(
  boundary.object({
    ok: boundary.literal(true),
    acquired: boundary.literal(true),
    renewed: boundary.boolean,
    waitedMs: boundary.number,
    lock: lockRecordSchema,
  }),
  boundary.object({
    ok: boundary.literal(false),
    acquired: boundary.literal(false),
    timedOut: boundary.boolean,
    waitedMs: boundary.number,
    heldBy: lockOwnerSchema,
    expiresAt: boundary.nonEmptyString,
    lock: lockRecordSchema,
  }),
);
const lockReleaseResultSchema: BoundarySchema<LockReleaseResult> = boundary.union(
  boundary.object({
    ok: boundary.literal(true),
    released: boundary.boolean,
    forced: boundary.boolean,
    lock: boundary.optional(lockRecordSchema),
  }),
  boundary.object({
    ok: boundary.literal(false),
    released: boundary.literal(false),
    reason: boundary.literal('not-owner'),
    heldBy: lockOwnerSchema,
    expiresAt: boundary.nonEmptyString,
    lock: lockRecordSchema,
  }),
);
const lockListResultSchema: BoundarySchema<LockListResult> = boundary.object({
  ok: boundary.literal(true),
  locks: boundary.array(lockRecordSchema),
});
const runpaneSessionOverviewResultSchema: BoundarySchema<RunpaneSessionOverviewResult> = boundary.object({
  ok: boundary.literal(true),
  session: orchestrationSessionRecordSchema,
  status: boundary.enumeration('working', 'blocked', 'idle', 'unknown', 'unassociated'),
  panes: boundary.array(orchestrationPaneOverviewSchema),
  activity: boundary.array(orchestrationActivitySchema),
  report: boundary.optional(boundary.object({
    ...orchestrationReportSchemaFields(),
    freshness: boundary.enumeration('current', 'stale'),
  })),
  refreshedAt: boundary.nonEmptyString,
  locks: boundary.optional(boundary.array(lockRecordSchema)),
});

function orchestrationReportSchemaFields() {
  return {
    summary: boundary.nonEmptyString,
    status: boundary.enumeration('reported', 'verified'),
    evidence: boundary.array(orchestrationLinkSchema),
    reportedAt: boundary.nonEmptyString,
    provenance: boundary.nonEmptyString,
  };
}
const usageTotalsResultSchema: BoundarySchema<UsageTotalsResult> = boundary.object({
  inputTokens: boundary.number,
  outputTokens: boundary.number,
  cacheReadTokens: boundary.number,
  cacheCreationTokens: boundary.number,
  totalTokens: boundary.number,
  messageCount: boundary.number,
  estimatedCostUsd: boundary.number,
  costIncomplete: boundary.boolean,
  cacheSavingsUsd: boundary.number,
});
const usageByModelResultSchema: BoundarySchema<UsageByModelResult> = boundary.object({
  model: boundary.string,
  provider: boundary.enumeration('claude', 'codex'),
  inputTokens: boundary.number,
  outputTokens: boundary.number,
  cacheReadTokens: boundary.number,
  cacheCreationTokens: boundary.number,
  totalTokens: boundary.number,
  messageCount: boundary.number,
  estimatedCostUsd: boundary.number,
  costIncomplete: boundary.boolean,
  cacheSavingsUsd: boundary.number,
});
const paneCostSliceResultSchema: BoundarySchema<PaneCostSliceResult> = boundary.object({
  inputTokens: boundary.number,
  outputTokens: boundary.number,
  cacheReadTokens: boundary.number,
  cacheCreationTokens: boundary.number,
  totalTokens: boundary.number,
  messageCount: boundary.number,
  estimatedCostUsd: boundary.number,
  costIncomplete: boundary.boolean,
  cacheSavingsUsd: boundary.number,
  uncachedCostUsd: boundary.number,
  uncachedInputTokens: boundary.number,
  cacheHitRate: boundary.number,
  byModel: boundary.array(usageByModelResultSchema),
});
const paneCostEntryResultSchema: BoundarySchema<PaneCostEntryResult> = boundary.object({
  paneId: boundary.string,
  paneName: boundary.string,
  worktreePath: boundary.string,
  repoId: boundary.nullable(boundary.number),
  archived: boundary.boolean,
  createdAtMs: boundary.number,
  inputTokens: boundary.number,
  outputTokens: boundary.number,
  cacheReadTokens: boundary.number,
  cacheCreationTokens: boundary.number,
  totalTokens: boundary.number,
  messageCount: boundary.number,
  estimatedCostUsd: boundary.number,
  costIncomplete: boundary.boolean,
  cacheSavingsUsd: boundary.number,
  uncachedCostUsd: boundary.number,
  uncachedInputTokens: boundary.number,
  cacheHitRate: boundary.number,
  byModel: boundary.array(usageByModelResultSchema),
});
const paneCostResultSchema: BoundarySchema<PaneCostResult> = boundary.object({
  ok: boundary.literal(true),
  fromMs: boundary.number,
  toMs: boundary.number,
  pricingAsOf: boundary.string,
  panes: boundary.array(paneCostEntryResultSchema),
  unattributed: boundary.optional(paneCostSliceResultSchema),
  totals: boundary.optional(usageTotalsResultSchema),
});
export const paneCreateResultSchema: BoundarySchema<PaneCreateResult> = boundary.object({
  ok: boundary.boolean,
  repo: repoSummarySchema,
  items: boundary.array(boundary.union(
    boundary.object({
      ok: boundary.boolean,
      index: boundary.number,
      name: boundary.optional(boundary.string),
      pinned: boundary.boolean,
      sessionId: boundary.optional(boundary.string),
      paneId: boundary.optional(boundary.string),
      panelId: boundary.optional(boundary.string),
      tool: boundary.optional(boundary.object({
        title: boundary.string,
        command: boundary.string,
        agent: boundary.optional(agentSchema),
      })),
      active: boundary.optional(boundary.boolean),
      focused: boundary.optional(boundary.boolean),
      worktreePath: boundary.optional(boundary.string),
      nextCommand: boundary.optional(boundary.string),
      readiness: boundary.optional(panelReadinessSchema),
      initialInput: boundary.optional(initialInputSchema),
      association: boundary.optional(boundary.object({
        sessionId: boundary.string,
        ok: boundary.boolean,
        error: boundary.optional(boundary.string),
        machine: boundary.optional(boundary.string),
        code: boundary.optional(boundary.string),
        next: boundary.optional(boundary.string),
      })),
      promptFile: boundary.optional(boundary.string),
      attachments: boundary.optional(boundary.array(boundary.string)),
      warnings: promptWarningsSchema,
      expectedReport: boundary.optional(expectedReportSchema),
      setupQueue: boundary.optional(boundary.object({
        position: boundary.number,
        message: boundary.string,
      })),
      setupPending: boundary.optional(boundary.object({
        message: boundary.string,
      })),
      base: boundary.optional(boundary.object({
        ref: boundary.string,
        commit: boundary.optional(boundary.string),
        refresh: boundary.enumeration('fetched', 'recent', 'skipped', 'failed'),
        notice: boundary.optional(boundary.string),
      })),
    }),
    boundary.object({
      ok: boundary.literal(false),
      index: boundary.number,
      name: boundary.optional(boundary.string),
      sessionId: boundary.optional(boundary.string),
      paneId: boundary.optional(boundary.string),
      panelId: boundary.optional(boundary.string),
      worktreePath: boundary.optional(boundary.string),
      error: boundary.object({
      message: boundary.string,
      code: boundary.optional(boundary.string),
      }),
    }),
  )),
  epoch: boundary.optional(boundary.string),
  generation: boundary.optional(boundary.number),
});
const paneArchiveResultSchema: BoundarySchema<PaneArchiveResult> = boundary.union(
  boundary.object({
    ok: boundary.literal(false),
    generation: boundary.optional(boundary.number),
    paneId: boundary.string,
    blocked: boundary.object({
      code: archiveBlockCodeSchema,
      message: boundary.string,
      safetyCheck: archiveSafetySchema,
    }),
    nextCommand: boundary.string,
  }),
  boundary.object({
    ok: boundary.literal(true),
    paneId: boundary.string,
    dryRun: boundary.literal(true),
    wouldArchive: boundary.boolean,
    forced: boundary.boolean,
    safetyCheck: archiveSafetySchema,
    blocked: boundary.optional(boundary.object({
      code: archiveBlockCodeSchema,
      message: boundary.string,
      safetyCheck: archiveSafetySchema,
    })),
    scratch: boundary.optional(paneScratchSchema),
  }),
  boundary.object({
    ok: boundary.boolean,
    generation: boundary.optional(boundary.number),
    paneId: boundary.string,
    archived: boundary.literal(true),
    forced: boundary.boolean,
    worktreeCleanup: worktreeCleanupSchema,
    trashDeletion: boundary.optional(trashDeletionSchema),
    cleanupError: boundary.optional(boundary.string),
    remainingPath: boundary.optional(boundary.string),
    worktreePath: boundary.optional(boundary.string),
    safetyCheck: archiveSafetySchema,
  }),
);
const paneArchiveBulkResultSchema: BoundarySchema<PaneArchiveBulkResult> = boundary.object({
  ok: boundary.boolean,
  sessionId: boundary.string,
  merged: boundary.literal(true),
  closed: boundary.optional(boundary.literal(true)),
  dryRun: boundary.optional(boundary.literal(true)),
  removeWorktree: boundary.boolean,
  archived: boundary.number,
  skipped: boundary.number,
  failed: boundary.number,
  items: boundary.array(boundary.object({
    paneId: boundary.string,
    name: boundary.optional(boundary.string),
    outcome: boundary.enumeration('archived', 'would-archive', 'skipped', 'failed'),
    skipped: boundary.optional(boundary.object({
      code: boundary.enumeration(
        'uncommitted-changes',
        'unpushed-commits',
        'uncommitted-and-unpushed',
        'status-unknown',
        'agent-busy',
        'unsent-input',
        'missing-pane',
        'already-archived',
        'main-repo',
        'pr-open',
        'pr-not-merged',
        'pr-status-unknown',
      ),
      message: boundary.string,
    })),
    error: boundary.optional(boundary.string),
    pr: boundary.optional(boundary.object({
      state: boundary.enumeration('open', 'merged', 'closed', 'none', 'unknown'),
      number: boundary.optional(boundary.number),
      reason: boundary.optional(boundary.string),
    })),
    safetyCheck: boundary.optional(archiveSafetySchema),
    worktreeCleanup: boundary.optional(worktreeCleanupSchema),
    trashDeletion: boundary.optional(trashDeletionSchema),
    cleanupError: boundary.optional(boundary.string),
    remainingPath: boundary.optional(boundary.string),
    worktreePath: boundary.optional(boundary.string),
    scratch: boundary.optional(paneScratchSchema),
  })),
});
const panePinResultSchema: BoundarySchema<PanePinResult> = boundary.object({
  ok: boundary.literal(true),
  generation: boundary.optional(boundary.number),
  paneId: boundary.string,
  pinned: boundary.boolean,
  dryRun: boundary.optional(boundary.literal(true)),
  favoritePinnedAt: boundary.optional(boundary.string),
});
const paneRenameResultSchema: BoundarySchema<PaneRenameResult> = boundary.object({
  ok: boundary.literal(true),
  generation: boundary.optional(boundary.number),
  dryRun: boundary.optional(boundary.literal(true)),
  pane: paneSummarySchema,
});
const paneFocusResultSchema: BoundarySchema<PaneFocusResult> = boundary.object({
  ok: boundary.literal(true),
  paneId: boundary.string,
  panelId: boundary.optional(boundary.string),
  focused: boundary.literal(true),
});
const panelOpenResultSchema: BoundarySchema<PanelOpenResult> = boundary.object({
  ok: boundary.literal(true),
  paneId: boundary.string,
  panelId: boundary.string,
  type: boundary.string,
  title: boundary.string,
  url: boundary.optional(boundary.string),
  filePath: boundary.optional(boundary.string),
  placement: boundary.enumeration('split', 'tab'),
  active: boundary.boolean,
  reused: boundary.boolean,
});
const panelCloseResultSchema: BoundarySchema<PanelCloseResult> = boundary.object({
  ok: boundary.boolean,
  generation: boundary.optional(boundary.number),
  paneId: boundary.optional(boundary.string),
  panelId: boundary.string,
  type: boundary.optional(boundary.string),
  title: boundary.optional(boundary.string),
  closed: boundary.boolean,
  forced: boundary.optional(boundary.boolean),
  alreadyClosed: boundary.optional(boundary.boolean),
  dryRun: boundary.optional(boundary.boolean),
  wouldClose: boundary.optional(boundary.boolean),
  refused: boundary.optional(boundary.object({
    code: boundary.enumeration('opened-by-user', 'permanent', 'agent-busy', 'unsent-input', 'input-unknown'),
    message: boundary.string,
    next: boundary.string,
  })),
});
export const panelListResultSchema: BoundarySchema<PanelListResult> = boundary.object({
  ok: boundary.literal(true),
  paneId: boundary.string,
  panels: boundary.array(panelSummarySchema),
});
const panelResumeManyResultSchema: BoundarySchema<PanelResumeManyResult> = boundary.object({
  ok: boundary.boolean,
  scope: boundary.object({
    kind: boundary.enumeration('session', 'all-stopped'),
    sessionId: boundary.optional(boundary.string),
    sessionName: boundary.optional(boundary.string),
  }),
  resumed: boundary.number,
  alreadyRunning: boundary.number,
  failed: boundary.number,
  notReady: boundary.number,
  concurrency: boundary.number,
  items: boundary.array(boundary.object({
    ok: boundary.boolean,
    panelId: boundary.string,
    paneId: boundary.string,
    paneName: boundary.string,
    panelTitle: boundary.optional(boundary.string),
    agentType: boundary.optional(boundary.string),
    action: boundary.optional(boundary.enumeration('resumed', 'already-running')),
    message: boundary.optional(boundary.string),
    agentSessionId: boundary.optional(boundary.string),
    readiness: boundary.optional(panelReadinessSchema),
    error: boundary.optional(boundary.string),
  })),
  nextCommand: boundary.optional(boundary.string),
});
const panelResumeResultSchema: BoundarySchema<PanelResumeResult> = boundary.object({
  ok: boundary.boolean,
  panelId: boundary.string,
  paneId: boundary.string,
  action: boundary.enumeration('resumed', 'already-running'),
  message: boundary.string,
  agentType: boundary.optional(boundary.string),
  agentSessionId: boundary.optional(boundary.string),
  panel: panelSummarySchema,
  readiness: boundary.optional(panelReadinessSchema),
  nextCommand: boundary.string,
});
const fullAccessResultSchema = boundary.object({ requested: boundary.literal(true), applied: boundary.boolean });
export const panelCreateResultSchema: BoundarySchema<PanelCreateResult> = boundary.object({
  ok: boundary.boolean,
  paneId: boundary.string,
  panelId: boundary.string,
  title: boundary.string,
  active: boundary.boolean,
  focused: boundary.boolean,
  tool: boundary.object({
    title: boundary.string,
    command: boundary.string,
    agent: boundary.optional(agentSchema),
  }),
  readiness: boundary.optional(panelReadinessSchema),
  initialInput: boundary.optional(initialInputSchema),
  promptFile: boundary.optional(boundary.string),
  attachments: boundary.optional(boundary.array(boundary.string)),
  warnings: promptWarningsSchema,
  expectedReport: boundary.optional(expectedReportSchema),
  fullAccess: boundary.optional(fullAccessResultSchema),
  chat: boundary.optional(boundary.object({
    fullAccess: boundary.optional(fullAccessResultSchema),
    mode: boundary.optional(boundary.string),
    model: boundary.optional(boundary.string),
    effort: boundary.optional(boundary.string),
    reason: boundary.optional(boundary.string),
  })),
  nextCommand: boundary.optional(boundary.string),
  epoch: boundary.optional(boundary.string),
  generation: boundary.optional(boundary.number),
});
const panelOutputResultSchema: BoundarySchema<PanelOutputResult> = boundary.object({
  ok: boundary.literal(true),
  panelId: boundary.string,
  paneId: boundary.optional(boundary.string),
  limit: boundary.number,
  returnedCount: boundary.number,
  hasMore: boundary.boolean,
  outputs: boundary.array(boundary.object({
    type: boundary.string,
    data: boundary.json,
    timestamp: boundary.string,
  })),
  text: boundary.string,
});
const panelInputResultSchema: BoundarySchema<PanelInputResult> = boundary.object({
  ok: boundary.literal(true),
  generation: boundary.optional(boundary.number),
  panelId: boundary.string,
  paneId: boundary.optional(boundary.string),
  inputBytes: boundary.number,
  sentAt: boundary.string,
  nextCommand: boundary.optional(boundary.string),
});
export const panelScreenResultSchema: BoundarySchema<PanelScreenResult> = boundary.object({
  ok: boundary.literal(true),
  panelId: boundary.string,
  paneId: boundary.optional(boundary.string),
  source: boundary.enumeration('alternateScreen', 'scrollback', 'persistedOutput', 'empty', 'acpTranscript'),
  limit: boundary.number,
  returnedLineCount: boundary.number,
  hasMore: boundary.boolean,
  text: boundary.string,
  state: panelStateSchema,
  command: boundary.optional(panelCommandSchema),
  composer: boundary.object({
    isPresent: boundary.boolean,
    hasUndeliveredText: boundary.boolean,
    ghostText: boundary.optional(boundary.string),
  }),
  nextCommand: boundary.optional(boundary.string),
});
export const panelSubmitResultSchema: BoundarySchema<PanelSubmitResult> = boundary.object({
  operationId: boundary.optional(boundary.string),
  ok: boundary.boolean,
  panelId: boundary.string,
  paneId: boundary.optional(boundary.string),
  inputBytes: boundary.number,
  enter: boundary.enumeration('cr', 'tab', 'none'),
  sequenceName: boundary.enumeration('codex-ctrl-enter-cr', 'enter-cr', 'tab', 'acp'),
  verifiedSubmitted: boundary.boolean,
  verification: verificationSchema,
  delivery: deliverySchema,
  sentAt: boundary.string,
  blocked: boundary.optional(panelBlockedSchema),
  promptFile: boundary.optional(boundary.string),
  attachments: boundary.optional(boundary.array(boundary.string)),
  warnings: promptWarningsSchema,
  expectedReport: boundary.optional(expectedReportSchema),
  nextCommand: boundary.optional(boundary.string),
  epoch: boundary.optional(boundary.string),
  generation: boundary.optional(boundary.number),
  messageId: boundary.optional(boundary.string),
});
const panelSubmitComposerResultSchema: BoundarySchema<PanelSubmitComposerResult> = boundary.object({
  ok: boundary.boolean,
  generation: boundary.optional(boundary.number),
  panelId: boundary.string,
  paneId: boundary.optional(boundary.string),
  inputBytes: boundary.number,
  strategy: boundary.enumeration('codex-ctrl-enter', 'enter', 'tab'),
  sequenceName: boundary.enumeration('codex-ctrl-enter-cr', 'enter-cr', 'tab'),
  verifiedSubmitted: boundary.boolean,
  verification: verificationSchema,
  delivery: deliverySchema,
  sentAt: boundary.string,
  blocked: boundary.optional(panelBlockedSchema),
  nextCommand: boundary.optional(boundary.string),
});
const panelWaitResultSchema: BoundarySchema<PanelWaitResult> = boundary.object({
  ok: boundary.boolean,
  condition: boundary.string,
  matched: boundary.boolean,
  timedOut: boundary.boolean,
  elapsedMs: boundary.number,
  state: panelStateSchema,
  blocked: boundary.optional(panelBlockedSchema),
  reason: panelReadinessReasonSchema,
  stopped: boundary.optional(boundary.literal(true)),
  command: boundary.optional(panelCommandSchema),
  nextCommand: boundary.optional(boundary.string),
  panelId: boundary.string,
  paneId: boundary.optional(boundary.string),
  screen: boundary.object({
    source: boundary.enumeration('alternateScreen', 'scrollback', 'persistedOutput', 'empty', 'acpTranscript'),
    text: boundary.string,
    hasMore: boundary.boolean,
  }),
});
const agentDoctorResultSchema: BoundarySchema<AgentDoctorResult> = boundary.object({
  ok: boundary.boolean,
  agent: agentSchema,
  command: boundary.string,
  repo: boundary.optional(repoSummarySchema),
  environment: boundary.optional(boundary.string),
  available: boundary.boolean,
  executablePath: boundary.optional(boundary.string),
  version: boundary.optional(boundary.string),
  checks: boundary.array(boundary.object({
    name: boundary.string,
    ok: boundary.boolean,
    message: boundary.string,
  })),
  warnings: boundary.optional(boundary.array(boundary.string)),
});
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
  'agent.report.missing',
  'item.created',
  'item.answered',
  'session.created',
  'session.archived',
  'orchestrator.turn_ended',
);
const agentStateSchema = boundary.enumeration('blocked', 'working', 'idle', 'unknown');
const workspacePanelSummarySchema: BoundarySchema<WorkspacePanelSummary> = boundary.object({
  panelId: boundary.string,
  title: boundary.string,
  agentType: boundary.optional(boundary.string),
  agentState: boundary.optional(agentStateSchema),
  running: boundary.optional(boundary.boolean),
});
const workspaceEntrySchema: BoundarySchema<WorkspaceEntry> = boundary.object({
  gen: boundary.number,
  at: boundary.string,
  kind: workspaceEntryKindSchema,
  paneId: boundary.string,
  paneName: boundary.string,
  repoId: boundary.optional(boundary.number),
  repoName: boundary.optional(boundary.string),
  worktreePath: boundary.optional(boundary.string),
  panelId: boundary.optional(boundary.string),
  panelTitle: boundary.optional(boundary.string),
  agentType: boundary.optional(boundary.string),
  from: boundary.optional(agentStateSchema),
  to: boundary.optional(agentStateSchema),
  source: boundary.enumeration('agent', 'exit', 'session', 'github'),
  reason: boundary.optional(boundary.nullable(boundary.string)),
  settledMs: boundary.optional(boundary.number),
  idleMs: boundary.optional(boundary.number),
  idleCount: boundary.optional(boundary.number),
  heldInput: boundary.optional(boundary.string),
  heldInputPresent: boundary.optional(boundary.boolean),
  exitCode: boundary.optional(boundary.number),
  running: boundary.optional(boundary.boolean),
  baseline: boundary.optional(boundary.literal(true)),
  replay: boundary.optional(boundary.literal(true)),
  changedWhileAway: boundary.optional(boundary.boolean),
  sessionId: boundary.optional(boundary.string),
  sessionName: boundary.optional(boundary.string),
  pr: boundary.optional(boundary.object({ number: boundary.number, url: boundary.string, headOid: boundary.string })),
  base: boundary.optional(boundary.object({ from: boundary.string, to: boundary.string })),
  checks: boundary.optional(boundary.enumeration('passed', 'failed')),
  failingChecks: boundary.optional(boundary.array(boundary.string)),
  report: boundary.optional(agentReportSchema),
  panels: boundary.optional(boundary.array(workspacePanelSummarySchema)),
  lastOutput: boundary.optional(boundary.string),
  lastOutputSource: boundary.optional(boundary.enumeration('transcript', 'screen')),
  expectedSince: boundary.optional(boundary.string),
  screenLines: boundary.optional(boundary.array(boundary.string)),
  itemId: boundary.optional(boundary.string),
  machine: boundary.optional(boundary.object({ id: boundary.string, label: boundary.string, epoch: boundary.string, gen: boundary.number })),
});
export const workspaceStateResultSchema: BoundarySchema<WorkspaceStateResult> = boundary.object({
  ok: boundary.literal(true),
  epoch: boundary.string,
  generation: boundary.number,
  entries: boundary.array(workspaceEntrySchema),
});
const workspaceWaitResultSchema: BoundarySchema<WorkspaceWaitResult> = boundary.object({
  activityGeneration: boundary.optional(boundary.number),
  ok: boundary.literal(true),
  epoch: boundary.string,
  generation: boundary.number,
  entries: boundary.array(workspaceEntrySchema),
  timedOut: boundary.boolean,
  dropped: boundary.optional(boundary.number),
  reset: boundary.optional(boundary.object({
    reason: boundary.enumeration('first-use', 'epoch-changed', 'cursor-truncated', 'unknown-consumer'),
  })),
  session: boundary.optional(boundary.object({ id: boundary.string, name: boundary.string })),
  nextCommand: boundary.string,
});
const repoSelectorSchema: BoundarySchema<PaneCreateRequest['repo']> = boundary.union(
  boundary.nonEmptyString,
  boundary.object({ id: boundary.number }),
  boundary.object({ path: boundary.string }),
  boundary.object({ name: boundary.string }),
  boundary.object({ active: boundary.literal(true) }),
);
const paneToolInputSchema: BoundarySchema<PaneToolInput> = boundary.object({
  agent: boundary.optional(boundary.string),
  command: boundary.optional(boundary.string),
  agentType: boundary.optional(boundary.string),
  title: boundary.optional(boundary.string),
  initialInput: boundary.optional(boundary.string),
  initialInputAsFilePointer: boundary.optional(boundary.boolean),
});
const paneCreateRequestInputSchema: BoundarySchema<PaneCreateRequestInput> = boundary.object({
  repo: repoSelectorSchema,
  panes: boundary.array(boundary.object({
    name: boundary.string,
    worktreeName: boundary.optional(boundary.string),
    branch: boundary.optional(boundary.string),
    baseBranch: boundary.optional(boundary.string),
    sessionPrompt: boundary.optional(boundary.string),
    pinned: boundary.optional(boundary.boolean),
    tool: paneToolInputSchema,
  })),
  dryRun: boundary.optional(boundary.boolean),
  timeoutMs: boundary.optional(boundary.number),
  waitReady: boundary.optional(boundary.boolean),
  readyTimeoutMs: boundary.optional(boundary.number),
  concurrency: boundary.optional(boundary.number),
  noFocus: boundary.optional(boundary.boolean),
  focus: boundary.optional(boundary.boolean),
  source: boundary.optional(boundary.enumeration('user', 'agent')),
  associateSession: boundary.optional(boundary.string),
  noAssociate: boundary.optional(boundary.boolean),
});
const paneAdoptRequestInputSchema: BoundarySchema<PaneAdoptRequestInput> = boundary.object({
  repo: repoSelectorSchema,
  panes: boundary.array(boundary.object({
    path: boundary.string,
    name: boundary.string,
    baseBranch: boundary.optional(boundary.string),
    folder: boundary.optional(boundary.string),
    pinned: boundary.optional(boundary.boolean),
    tool: paneToolInputSchema,
    resume: boundary.optional(boundary.string),
    launch: boundary.optional(boundary.boolean),
  })),
  dryRun: boundary.optional(boundary.boolean),
  waitReady: boundary.optional(boundary.boolean),
  readyTimeoutMs: boundary.optional(boundary.number),
  noFocus: boundary.optional(boundary.boolean),
  focus: boundary.optional(boundary.boolean),
  source: boundary.optional(boundary.enumeration('user', 'agent')),
  associateSession: boundary.optional(boundary.string),
  noAssociate: boundary.optional(boundary.boolean),
});

export async function runReposList(parsed: ParsedArgs): Promise<number> {
  const result = await invokeDaemon('runpane:repos:list', [], repoListResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
    return 0;
  }

  if (result.repos.length === 0) {
    console.log('No Pane repositories found.');
    return 0;
  }

  for (const repo of result.repos) {
    const marker = repo.active ? '*' : ' ';
    const environment = repo.environment ? ` ${repo.environment}` : '';
    console.log(`${marker} ${repo.id}\t${repo.name}\t${repo.path}\t${repo.sessionCount} sessions${environment}`);
  }

  return 0;
}

export async function runReposAdd(parsed: ParsedArgs): Promise<number> {
  const request = buildRepoAddRequest(parsed);
  await confirmRepoAdd(parsed, request);

  const result = await invokeDaemon('runpane:repos:add', [request], repoAddResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    printRepoAddResult(result);
  }

  return 0;
}

// Each `repos update` setting: its key in the request and --from-json, its flag, and where the parser stores it.
const REPO_SETTINGS = [
  { key: 'name', flag: '--name', value: (parsed: ParsedArgs) => parsed.name?.trim() },
  { key: 'buildScript', flag: '--build-script', value: (parsed: ParsedArgs) => parsed.buildScript },
  { key: 'runScript', flag: '--run-script', value: (parsed: ParsedArgs) => parsed.runScript },
  { key: 'archiveScript', flag: '--archive-script', value: (parsed: ParsedArgs) => parsed.archiveScript },
  { key: 'worktreeFolder', flag: '--worktree-folder', value: (parsed: ParsedArgs) => parsed.worktreeFolder },
  { key: 'openIdeCommand', flag: '--open-ide-command', value: (parsed: ParsedArgs) => parsed.openIdeCommand },
  { key: 'systemPrompt', flag: '--system-prompt', value: (parsed: ParsedArgs) => parsed.systemPrompt },
] as const;
const CLEARABLE_REPO_SETTINGS = REPO_SETTINGS.filter((setting) => setting.key !== 'name').map((setting) => setting.flag.slice(2));
const REPO_SETTINGS_NEXT = 'See the settings with `runpane repos get --repo <selector> --json`, and the flags with `runpane help repos update`.';

function invalidRepoSettings(message: string): RunpaneError {
  return new RunpaneError('ERR_RUNPANE_REPO_SETTINGS_INVALID', `${message} Nothing was changed.`, REPO_SETTINGS_NEXT);
}

export async function runReposGet(parsed: ParsedArgs): Promise<number> {
  const result = await invokeDaemon('runpane:repos:get', [parsed.repo === undefined ? {} : { repo: parsed.repo }], repoGetResultSchema, {
    paneDir: parsed.paneDir,
  });
  if (parsed.json) {
    printJson(result);
  } else {
    printRepoSettings(result.repo, result.settings);
  }
  return 0;
}

export async function runReposUpdate(parsed: ParsedArgs): Promise<number> {
  if (!parsed.repo) {
    throw new RunpaneError('ERR_RUNPANE_REPO_REQUIRED', 'runpane repos update requires --repo <selector>. Nothing was changed.', 'Find the repo with `runpane repos list`.');
  }
  const request: RepoUpdateRequest = { repo: parsed.repo, settings: buildRepoSettingsUpdate(parsed) };
  if (parsed.dryRun) {
    request.dryRun = true;
  } else {
    await confirmMutation(parsed);
  }

  const result = await invokeDaemon('runpane:repos:update', [request], repoUpdateResultSchema, {
    paneDir: parsed.paneDir,
  });
  if (parsed.json) {
    printJson(result);
    return 0;
  }
  const changed = result.changed.length > 0 ? `: ${result.changed.join(', ')}` : '; no setting changed';
  console.log(`${result.dryRun ? 'Would update' : 'Updated'} ${result.repo.name}${changed}`);
  printRepoSettings(result.repo, result.settings);
  return 0;
}

/** The settings object from --from-json, overridden by setting flags, with --clear settings set to null. */
function buildRepoSettingsUpdate(parsed: ParsedArgs): RepoSettingsUpdate {
  const settings: RepoSettingsUpdate = {};
  if (parsed.fromJson) {
    const text = stripUtf8Bom(readInputSource(parsed.fromJson));
    try {
      Object.assign(settings, decodeBoundary(JSON.parse(text), boundary.jsonObject));
    } catch (error) {
      if (error instanceof SyntaxError) throw error;
      throw invalidRepoSettings('--from-json must hold a JSON object of settings, such as {"runScript": "pnpm dev"}.');
    }
  }
  const cleared = new Set(parsed.clear ?? []);
  for (const setting of cleared) {
    if (!CLEARABLE_REPO_SETTINGS.includes(setting)) {
      throw invalidRepoSettings(`Unknown setting "${setting}" for --clear. Clearable settings: ${CLEARABLE_REPO_SETTINGS.join(', ')}.`);
    }
  }
  for (const setting of REPO_SETTINGS) {
    const value = setting.value(parsed);
    const clear = cleared.has(setting.flag.slice(2));
    if (value !== undefined && clear) {
      throw invalidRepoSettings(`runpane repos update both sets and clears ${setting.flag.slice(2)}; pass one.`);
    }
    if (value !== undefined) settings[setting.key] = value;
    if (clear) settings[setting.key] = null;
  }
  applyEnvVarFlags(parsed, settings);
  if (Object.keys(settings).length === 0) {
    throw invalidRepoSettings(`runpane repos update needs at least one setting: ${REPO_SETTINGS.map((setting) => setting.flag).join(', ')}, --env <json>, --env-remove <name,...>, --clear <setting,...>, or --from-json <path|->.`);
  }
  return settings;
}

/** --env and --env-remove as `envVars` operations; each flag replaces the same operation from --from-json. */
function applyEnvVarFlags(parsed: ParsedArgs, settings: RepoSettingsUpdate): void {
  if (parsed.envArgs === undefined && parsed.envRemove === undefined) return;
  let envVars: JsonObject = {};
  try {
    envVars = { ...decodeBoundary(settings.envVars, boundary.jsonObject) };
  } catch {
    // No envVars (or a malformed one) in --from-json: the flags give the whole value.
  }
  if (parsed.envArgs !== undefined) {
    envVars.set = parsed.envArgs.flatMap((text) => {
      let value: JsonValue;
      try {
        value = decodeBoundary(JSON.parse(text), boundary.json);
      } catch {
        value = null;
      }
      if (!Array.isArray(value)) {
        throw invalidRepoSettings('--env must be a JSON array of variables, such as [{"key":"API_URL","source":"plain","value":"https://api.test"}].');
      }
      return value;
    });
  }
  if (parsed.envRemove !== undefined) envVars.remove = parsed.envRemove;
  settings.envVars = envVars;
}

function printRepoSettings(repo: RepoSummary, settings: RepoSettings): void {
  console.log(`${repo.id}\t${settings.name}\t${settings.path}`);
  console.log(`Current branch: ${settings.currentBranch ?? 'unknown'}`);
  console.log(`Worktree folder: ${settings.worktreeFolder ?? 'not set (worktrees/ in the repository)'}`);
  console.log(`Open IDE command: ${settings.openIdeCommand ?? 'not set'}`);
  console.log(`System prompt: ${settings.systemPrompt ?? 'not set'}`);
  const scripts = [['Build script', settings.buildScript], ['Run script', settings.runScript], ['Archive script', settings.archiveScript]] as const;
  for (const [label, script] of scripts) {
    const effective = script.effective;
    if (!effective) {
      console.log(`${label}: not set`);
      continue;
    }
    const from = script.value
      ? `Project Settings${script.fallback ? `, overrides ${script.fallback.source}` : ''}`
      : `from ${effective.source}`;
    const command = effective.command.includes('\n') ? `\n    ${effective.command.split('\n').join('\n    ')}` : ` ${effective.command}`;
    console.log(`${label} (${from}):${command}`);
  }
  if (settings.envVars === undefined) return;
  console.log(`Environment variables:${settings.envVars.length === 0 ? ' none' : ''}`);
  for (const variable of settings.envVars) {
    if (variable.source === 'plain') console.log(`  ${variable.key}=${variable.value}`);
    else if (variable.source === 'keychain') console.log(`  ${variable.key} from keychain item ${variable.service} / ${variable.account}`);
    else console.log(`  ${variable.key} from Pane secret ${variable.project}/${variable.name}`);
  }
}

export async function runReposRename(parsed: ParsedArgs): Promise<number> {
  if (!parsed.repo) {
    throw new RunpaneError('ERR_RUNPANE_INVALID_ARGUMENT', 'runpane repos rename requires --repo. Nothing was changed.', 'Pass a repo id, path or name from `runpane repos list`, or `active`.');
  }
  const name = parsed.name?.trim();
  if (!name) {
    throw new RunpaneError('ERR_RUNPANE_INVALID_ARGUMENT', 'runpane repos rename requires a non-empty --name. Nothing was changed.', 'Pass the new name with --name.');
  }
  const request: RepoRenameRequest = { repo: parsed.repo, name };
  await confirmMutation(parsed);

  const result = await invokeDaemon('runpane:repos:rename', [request], repoRenameResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    console.log(`Renamed Pane repo ${result.repo.id} to ${result.repo.name}`);
  }

  return 0;
}

export async function runPanesList(parsed: ParsedArgs): Promise<number> {
  const result = await invokeDaemon('runpane:panes:list', [{
    repo: parsed.repo,
  }], paneListResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
    return 0;
  }

  printPaneListResult(result);
  return 0;
}

export async function runSessionsList(parsed: ParsedArgs): Promise<number> {
  const result = await invokeDaemon('runpane:sessions:list', [], runpaneSessionListResultSchema, {
    paneDir: parsed.paneDir,
  });
  if (parsed.json) {
    printJson(result);
    return 0;
  }
  for (const session of result.sessions) {
    console.log(`${session.id}\t${session.name}\t${session.agent}\t${session.associations.length} Pane(s)`);
  }
  if (result.sessions.length === 0) console.log('No named Sessions.');
  return 0;
}

export async function runSessionsCreate(parsed: ParsedArgs): Promise<number> {
  if (!parsed.fromJson) throw new Error('runpane sessions create requires --from-json <path|->.');
  const input = parseSessionCreatePayload(JSON.parse(stripUtf8Bom(readInputSource(parsed.fromJson))));
  const result = await invokeDaemon('runpane:sessions:create', [input], runpaneSessionResultSchema, {
    paneDir: parsed.paneDir,
  });
  return printSessionResult(result, parsed.json, 'Created');
}

export function readNamedSession(parsed: ParsedArgs): Promise<RunpaneSessionResult> {
  return invokeDaemon('runpane:sessions:get', [sessionSelectorFromParsed(parsed)], runpaneSessionResultSchema, {
    paneDir: parsed.paneDir,
  });
}

export async function runSessionsGet(parsed: ParsedArgs): Promise<number> {
  return printSessionResult(await readNamedSession(parsed), parsed.json, '');
}

export async function runSessionsUpdate(parsed: ParsedArgs): Promise<number> {
  if (!parsed.fromJson) throw new Error('runpane sessions update requires --from-json <path|->.');
  const input = parseSessionUpdatePayload(JSON.parse(stripUtf8Bom(readInputSource(parsed.fromJson))));
  const result = await invokeDaemon('runpane:sessions:update', [{ selector: sessionSelectorFromParsed(parsed), input }], runpaneSessionResultSchema, {
    paneDir: parsed.paneDir,
  });
  return printSessionResult(result, parsed.json, 'Updated');
}

export async function runSessionsPin(parsed: ParsedArgs, pinned: boolean): Promise<number> {
  const result = await invokeDaemon('runpane:sessions:update', [{
    selector: sessionSelectorFromParsed(parsed), input: { isPinned: pinned },
  }], runpaneSessionResultSchema, { paneDir: parsed.paneDir });
  return printSessionResult(result, parsed.json, pinned ? 'Pinned' : 'Unpinned');
}

export async function runSessionsSetAgent(parsed: ParsedArgs): Promise<number> {
  const selector = sessionSelectorFromParsed(parsed);
  if (!parsed.agent) throw new Error('runpane sessions set-agent requires --agent.');
  const result = await invokeDaemon('runpane:sessions:set-agent', [{ selector, agent: parsed.agent }], runpaneSessionResultSchema, {
    paneDir: parsed.paneDir,
  });
  return printSessionResult(result, parsed.json, 'Updated agent for');
}

/** When a Switch or Reload takes effect, in words (T-171). */
const PROFILE_APPLIED = {
  now: 'its agent restarts on it now',
  'after-turn': 'its agent restarts on it when it finishes the reply it is in',
  'snapshot-only': 'its lead runs in a terminal that doesn\'t run through Agent Farm and keeps running as it is; tabs opened from now on take the new snapshot',
} as const satisfies Record<RunpaneSessionProfileReloadResult['applied'], string>;

export async function runSessionsSwitchProfile(parsed: ParsedArgs): Promise<number> {
  const selector = sessionSelectorFromParsed(parsed);
  if (!parsed.switchProfile) throw new Error('runpane sessions switch-profile requires --profile <ref>, such as --profile greenfield/orchestrator.');
  const request: SessionProfileSwitchRequest = { selector, profile: parsed.switchProfile, newConversation: parsed.newConversation === true };
  if (parsed.switchVariant) request.variant = parsed.switchVariant;
  if (parsed.agent) request.agent = parsed.agent;
  if (parsed.expectedRevision !== undefined) request.expectedRevision = parsed.expectedRevision;
  const result = await invokeDaemon('runpane:sessions:switch-profile', [request], runpaneSessionProfileSwitchResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) {
    printJson(result);
    return 0;
  }
  const ref = result.session.agentProfile?.ref ?? parsed.switchProfile;
  if (result.effect === 'current') {
    console.log(`${result.session.name} (${result.session.id}) already runs ${ref}; nothing changed.`);
    return 0;
  }
  const conversation = result.effect === 'kept' ? 'the conversation is kept' : 'a new conversation starts, given the old transcript';
  console.log(`Switched ${result.session.name} (${result.session.id}) to ${ref}: ${conversation}, and ${PROFILE_APPLIED[result.applied]}.`);
  if (result.previous.ref) {
    // Going back has the same effect as coming here: a new conversation needs the caller's word again (review #1863).
    const back = `runpane sessions switch-profile --session ${result.session.id} --profile ${result.previous.ref}${result.previous.agent !== result.session.agent ? ` --agent ${result.previous.agent}` : ''}`;
    console.log(result.effect === 'new-conversation'
      ? `  to switch back (another new conversation; pass --new-conversation only with the person's OK): ${back} --new-conversation`
      : `  to switch back: ${back}`);
  }
  return 0;
}

export async function runSessionsReloadProfile(parsed: ParsedArgs): Promise<number> {
  const selector = sessionSelectorFromParsed(parsed);
  const result = await invokeDaemon('runpane:sessions:reload-profile', [{ selector }], runpaneSessionProfileReloadResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) {
    printJson(result);
    return 0;
  }
  const ref = result.session.agentProfile?.ref ?? result.session.effectiveProfile?.ref;
  console.log(`Reloaded ${result.session.name} (${result.session.id})${ref ? ` on ${ref}` : ''}: ${PROFILE_APPLIED[result.applied]}.`);
  return 0;
}

export async function runSessionsAssociate(parsed: ParsedArgs): Promise<number> {
  const selector = sessionSelectorFromParsed(parsed);
  if (!parsed.paneId) throw new Error('runpane sessions associate requires --pane.');
  const result = await invokeDaemon('runpane:sessions:associate', [{ selector, association: {
    paneId: parsed.paneId,
    panelIds: parsed.panelId ? [parsed.panelId] : undefined,
  } }], runpaneSessionResultSchema, { paneDir: parsed.paneDir });
  return printSessionResult(result, parsed.json, 'Associated');
}

export async function runSessionsDetach(parsed: ParsedArgs): Promise<number> {
  const selector = sessionSelectorFromParsed(parsed);
  const result = await invokeDaemon('runpane:sessions:detach', [{ selector, paneId: parsed.paneId }], runpaneSessionResultSchema, {
    paneDir: parsed.paneDir,
  });
  return printSessionResult(result, parsed.json, 'Detached');
}

export async function runSessionsOverview(parsed: ParsedArgs): Promise<number> {
  const result = await invokeDaemon('runpane:sessions:overview', [sessionSelectorFromParsed(parsed)], runpaneSessionOverviewResultSchema, {
    paneDir: parsed.paneDir,
  });
  if (parsed.json) {
    printJson(result);
    return 0;
  }
  console.log(`${result.session.name}: ${result.status}`);
  for (const pane of result.panes) {
    const details = pane.machine?.state === 'unreachable' ? 'unreachable'
      : pane.machine?.state === 'older-pane' ? `older Pane on ${pane.machine.label}: update it there for its reports to reach this Session`
        : pane.missing ? 'missing' : pane.archived ? 'archived' : pane.panels.map(panel => `${panel.title}=${panel.type === undefined || panel.type === 'terminal' ? panel.state : panel.type}`).join(', ') || 'no panels';
    console.log(`  ${pane.name}${pane.machine ? ` (${pane.machine.label})` : ''}: ${details}`);
    if (pane.panels.some(panel => panel.report)) {
      for (const panel of pane.panels) console.log(`    ${describePanelOverview(panel)}`);
    } else if (pane.report) {
      console.log(`    report ${describeReport(pane.report)} (panel ${pane.report.panelId}, ${pane.report.reportedAt})`);
    }
  }
  for (const lock of result.locks ?? []) {
    console.log(`  lock ${formatLockLine(lock)}`);
  }
  return 0;
}

/** `Reviewer (panel <id>): idle, report ready pr#747 fc5dce9 at <reportedAt>`; a panel without a report shows only its state. */
function describePanelOverview(panel: OrchestrationPanelOverview): string {
  const line = `${panel.title} (panel ${panel.panelId}): ${panel.state}`;
  return panel.report ? `${line}, report ${describeReport(panel.report)} at ${panel.report.reportedAt}` : line;
}

/** One daemon call waits at most this long; longer waits chain calls, each blocking in the daemon. */
const LOCK_WAIT_PER_CALL_MS = 120_000;

export async function runLockAcquire(parsed: ParsedArgs): Promise<number> {
  const name = requireLockName(parsed, 'acquire');
  if (parsed.lockTtlMs === undefined) throw new Error('runpane lock acquire requires --ttl <duration>, such as --ttl 30m.');
  const request = { name, ttlMs: parsed.lockTtlMs, note: parsed.note, owner: lockOwnerFromParsed(parsed, false) };
  const waitMs = parsed.lockWaitMs ?? 0;
  const startedAt = Date.now();
  let result: LockAcquireResult;
  for (;;) {
    const callWaitMs = Math.min(Math.max(0, waitMs - (Date.now() - startedAt)), LOCK_WAIT_PER_CALL_MS);
    result = await invokeDaemon('runpane:locks:acquire', [{ ...request, waitMs: callWaitMs }], lockAcquireResultSchema, {
      paneDir: parsed.paneDir,
      timeoutMs: callWaitMs + 15_000,
    });
    // Only a call that waited out its whole window without the lock coming free chains another.
    if (result.ok || !result.timedOut || Date.now() - startedAt >= waitMs) break;
  }
  const final: LockAcquireResult = { ...result, waitedMs: Date.now() - startedAt };
  if (parsed.json) {
    printJson(final);
  } else if (final.ok) {
    console.log(`${final.renewed ? 'Renewed' : 'Acquired'} lock ${formatLockLine(final.lock)}`);
  } else {
    console.log(`Lock ${final.lock.name} is held by ${formatLockOwner(final.heldBy)} until ${final.expiresAt}${final.lock.note ? ` (${final.lock.note})` : ''}.`);
  }
  return final.ok ? 0 : 1;
}

export async function runLockRelease(parsed: ParsedArgs): Promise<number> {
  const name = requireLockName(parsed, 'release');
  const request = {
    name,
    force: parsed.force || undefined,
    sessionId: parsed.sessionId?.trim() || undefined,
    owner: lockOwnerFromParsed(parsed, parsed.force === true),
  };
  const result = await invokeDaemon('runpane:locks:release', [request], lockReleaseResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) {
    printJson(result);
  } else if (!result.ok) {
    console.log(`Lock ${name} is held by ${formatLockOwner(result.heldBy)} until ${result.expiresAt}; only its owner can release it. Rerun with --force to release it anyway.`);
  } else if (result.released) {
    console.log(`${result.forced ? 'Force-released' : 'Released'} lock ${name}.`);
  } else {
    console.log(`Lock ${name} was not held.`);
  }
  return result.ok ? 0 : 1;
}

export async function runLockList(parsed: ParsedArgs): Promise<number> {
  const sessionId = parsed.sessionId?.trim() || undefined;
  const result = await invokeDaemon('runpane:locks:list', [{ sessionId }], lockListResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) {
    printJson(result);
    return 0;
  }
  for (const lock of result.locks) console.log(formatLockLine(lock));
  if (result.locks.length === 0) console.log('No locks held.');
  return 0;
}

function requireLockName(parsed: ParsedArgs, action: 'acquire' | 'release'): string {
  const name = parsed.name?.trim();
  if (!name) throw new Error(`runpane lock ${action} requires --name <name>.`);
  return name;
}

/**
 * The caller owns the lock: --pane/--panel when given, else the Pane terminal
 * it runs in ($PANE_SESSION_ID/$PANE_PANEL_ID). Outside Pane, --note names the owner.
 */
function lockOwnerFromParsed(parsed: ParsedArgs, forced: boolean): LockOwnerInput {
  const explicit = Boolean(parsed.paneId || parsed.panelId);
  const paneId = explicit ? parsed.paneId : process.env.PANE_SESSION_ID?.trim() || undefined;
  const panelId = explicit ? parsed.panelId : process.env.PANE_PANEL_ID?.trim() || undefined;
  const owner: LockOwnerInput = {};
  if (paneId || panelId) {
    if (paneId) owner.paneId = paneId;
    if (panelId) owner.panelId = panelId;
    return owner;
  }
  const label = parsed.note?.trim();
  if (!label && !forced) {
    throw new Error('Outside a Pane terminal, pass --note <text> to say who holds the lock (or --pane/--panel to act for a Pane).');
  }
  if (label) owner.label = label;
  return owner;
}

function formatLockOwner(owner: LockOwner): string {
  if (owner.kind === 'external') return `external "${owner.label ?? ''}"`;
  return owner.panelId ? `pane ${owner.paneId} panel ${owner.panelId}` : `pane ${owner.paneId}`;
}

function formatLockLine(lock: LockRecord): string {
  const scope = lock.scope === 'session' ? `session ${lock.sessionId}` : 'global';
  const note = lock.note ? ` (${lock.note})` : '';
  return `${lock.name} [${scope}] held by ${formatLockOwner(lock.owner)} until ${lock.expiresAt}${note}`;
}

const LOOP_AGENTS = ['claude', 'codex', 'cursor'] as const;
type LoopAgent = typeof LOOP_AGENTS[number];

/** Exactly one target: `projectId` (each run is a new Pane) or `orchestrationSessionId` (each run messages that Session's agent). */
interface LoopInput {
  id?: string;
  name: string;
  projectId?: number;
  /** A Session id; saving also accepts a Session name or `new`. */
  orchestrationSessionId?: string;
  cron: string;
  agent?: LoopAgent;
  toolCommand?: string;
  initialInput?: string;
  worktreeTemplate?: string;
  enabled: boolean;
}

interface LoopRun {
  id: string;
  loopId: string;
  slotAtMs: number;
  trigger: 'schedule' | 'manual';
  status: 'started' | 'failed' | 'skipped';
  error: string | null;
  sessionId: string | null;
}

/** The CLI's copy of `Loop` in shared/types/loop.ts, which this package cannot import. */
interface Loop extends Omit<LoopInput, 'id'> {
  id: string;
  createdAtMs: number;
  nextRunAtMs: number | null;
  scheduleText: string;
  runs: LoopRun[];
}

type LoopSchedulePreview = { ok: true; scheduleText: string; nextRunAtMs: number } | { ok: false; error: string };

/** An optional loop field the daemon may send as null. */
const optionalLoopText = boundary.optional(boundary.nullable(boundary.string));
const loopRunSchema: BoundarySchema<LoopRun> = boundary.object({
  id: boundary.string,
  loopId: boundary.string,
  slotAtMs: boundary.number,
  trigger: boundary.enumeration('schedule', 'manual'),
  status: boundary.enumeration('started', 'failed', 'skipped'),
  error: boundary.nullable(boundary.string),
  sessionId: boundary.nullable(boundary.string),
});
const loopFieldsSchema = boundary.object({
  id: boundary.string,
  name: boundary.string,
  projectId: boundary.optional(boundary.nullable(boundary.number)),
  orchestrationSessionId: optionalLoopText,
  cron: boundary.string,
  agent: boundary.optional(boundary.nullable(boundary.enumeration(...LOOP_AGENTS))),
  toolCommand: optionalLoopText,
  initialInput: optionalLoopText,
  worktreeTemplate: optionalLoopText,
  enabled: boundary.boolean,
  createdAtMs: boundary.number,
  nextRunAtMs: boundary.nullable(boundary.number),
  scheduleText: boundary.string,
  runs: boundary.array(loopRunSchema),
});
/** Drops unset optional fields and puts the set ones last; the Python CLI prints loops in this same order. */
const loopSchema: BoundarySchema<Loop> = {
  decode(cursor) {
    const { projectId, orchestrationSessionId, agent, toolCommand, initialInput, worktreeTemplate, ...rest } = loopFieldsSchema.decode(cursor);
    const loop: Loop = rest;
    if (projectId) loop.projectId = projectId;
    if (orchestrationSessionId) loop.orchestrationSessionId = orchestrationSessionId;
    if (agent) loop.agent = agent;
    if (toolCommand) loop.toolCommand = toolCommand;
    if (initialInput) loop.initialInput = initialInput;
    if (worktreeTemplate) loop.worktreeTemplate = worktreeTemplate;
    return loop;
  },
};
const loopPreviewSchema: BoundarySchema<LoopSchedulePreview> = boundary.union(
  boundary.object({ ok: boundary.literal(true), scheduleText: boundary.string, nextRunAtMs: boundary.number }),
  boundary.object({ ok: boundary.literal(false), error: boundary.string }),
);

const loopListResultSchema = boundary.object({ ok: boundary.literal(true), loops: boundary.array(loopSchema) });
const loopResultSchema = boundary.object({ ok: boundary.literal(true), loop: loopSchema });
const loopDeleteResultSchema = boundary.object({ ok: boundary.literal(true), deleted: boundary.string });

async function listLoops(parsed: ParsedArgs): Promise<Loop[]> {
  return (await invokeDaemon('runpane:loops:list', [], loopListResultSchema, { paneDir: parsed.paneDir })).loops;
}

export async function runLoopsList(parsed: ParsedArgs): Promise<number> {
  const loops = await listLoops(parsed);
  if (parsed.json) {
    printJson({ ok: true, loops });
    return 0;
  }
  if (loops.length === 0) {
    console.log('No loops. Create one with `runpane loops create`.');
    return 0;
  }
  const repoNames = new Map<number, string>();
  if (loops.some((loop) => loop.projectId)) {
    const repos = await invokeDaemon('runpane:repos:list', [], repoListResultSchema, { paneDir: parsed.paneDir });
    for (const repo of repos.repos) repoNames.set(repo.id, repo.name);
  }
  const sessionNames = loops.some((loop) => loop.orchestrationSessionId) ? await loopSessionNames(parsed) : new Map<string, string>();
  for (const loop of loops) {
    const target = loop.orchestrationSessionId
      ? describeLoopSession(sessionNames, loop.orchestrationSessionId)
      : (loop.projectId && repoNames.get(loop.projectId)) || `repo ${loop.projectId}`;
    const [lastRun] = loop.runs;
    const last = lastRun ? ` · last ${describeLoopRunStatus(lastRun)} ${formatLoopTime(lastRun.slotAtMs)}` : '';
    console.log(`${loop.name} (${loop.id}) · ${target} · ${loop.scheduleText} · ${describeNextRun(loop)}${last}`);
  }
  return 0;
}

export async function runLoopsSave(parsed: ParsedArgs): Promise<number> {
  const input = parsed.command === 'loops update' ? await mergeLoopUpdate(parsed) : await buildLoopCreate(parsed);
  if (parsed.dryRun) {
    const preview = await invokeDaemon('runpane:loops:preview', [{ cron: input.cron }], loopPreviewSchema, { paneDir: parsed.paneDir });
    if (!preview.ok) throw new RunpaneError('ERR_RUNPANE_LOOP_CRON', `${preview.error} Nothing was saved.`, 'Pass a five-field cron such as "0 3 * * *" with --cron.');
    const result = { ok: true, dryRun: true, input, scheduleText: preview.scheduleText, nextRunAtMs: preview.nextRunAtMs };
    if (parsed.json) printJson(result);
    else console.log(`Would save loop ${input.name}: ${preview.scheduleText}, next run ${formatLoopTime(preview.nextRunAtMs)}${input.enabled ? '' : ' (paused)'}.`);
    return 0;
  }
  await confirmMutation(parsed);
  const { loop } = await invokeDaemon('runpane:loops:save', [input], loopResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) printJson({ ok: true, loop });
  else console.log(`Saved loop ${loop.name} (${loop.id}): ${loop.scheduleText}, ${describeNextRun(loop)}.`);
  return 0;
}

/** A started run with a warning needs the person, as the app shows it. */
function describeLoopRunStatus(run: LoopRun): string {
  return run.status === 'started' && run.error ? 'needs attention' : run.status;
}

export async function runLoopsRun(parsed: ParsedArgs): Promise<number> {
  const id = requireLoopId(parsed);
  await confirmMutation(parsed);
  const { loop } = await invokeDaemon('runpane:loops:run-now', [{ loopId: id }], loopResultSchema, { paneDir: parsed.paneDir });
  const [run] = loop.runs;
  if (parsed.json) {
    printJson({ ok: true, loop });
  } else if (run?.status === 'failed') {
    console.log(`Run of ${loop.name} failed: ${run.error ?? 'unknown error'}`);
  } else {
    // A Session run with a warning was held, so it was not sent.
    const session = loop.orchestrationSessionId ? describeLoopSession(await loopSessionNames(parsed), loop.orchestrationSessionId) : undefined;
    const started = !session ? `Started a run of ${loop.name}${run?.sessionId ? ` in Pane ${run.sessionId}` : ''}`
      : run?.error ? `Started a run of ${loop.name} for ${session}` : `Sent a run of ${loop.name} to ${session}`;
    console.log(run?.error ? `${started}; it needs attention: ${run.error}` : `${started}.`);
  }
  return run?.status === 'failed' ? 1 : 0;
}

export async function runLoopsSetEnabled(parsed: ParsedArgs, enabled: boolean): Promise<number> {
  const id = requireLoopId(parsed);
  await confirmMutation(parsed);
  const { loop } = await invokeDaemon('runpane:loops:set-enabled', [{ loopId: id, enabled }], loopResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) printJson({ ok: true, loop });
  else console.log(enabled ? `Resumed loop ${loop.name}: ${describeNextRun(loop)}.` : `Paused loop ${loop.name}.`);
  return 0;
}

export async function runLoopsDelete(parsed: ParsedArgs): Promise<number> {
  const id = requireLoopId(parsed);
  await confirmMutation(parsed);
  await invokeDaemon('runpane:loops:delete', [{ loopId: id }], loopDeleteResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) printJson({ ok: true, deleted: id });
  else console.log(`Deleted loop ${id}.`);
  return 0;
}

/** Session names by id, for naming a Session loop's target. */
async function loopSessionNames(parsed: ParsedArgs): Promise<Map<string, string>> {
  const { sessions } = await invokeDaemon('runpane:sessions:list', [], runpaneSessionListResultSchema, { paneDir: parsed.paneDir });
  return new Map(sessions.map((session) => [session.id, session.name]));
}

function describeLoopSession(sessionNames: Map<string, string>, sessionId: string): string {
  return `Session ${sessionNames.get(sessionId) ?? sessionId}`;
}

function requireLoopId(parsed: ParsedArgs): string {
  const id = parsed.loopId?.trim();
  if (!id) throw new Error(`runpane ${parsed.command} requires --loop <id>. See ids with \`runpane loops list\`.`);
  return id;
}

function loopAgent(parsed: ParsedArgs): LoopAgent | undefined {
  const agent = parsed.agent;
  if (agent === undefined) return undefined;
  if (agent === 'claude' || agent === 'codex' || agent === 'cursor') return agent;
  throw new Error(`Loops run ${LOOP_AGENTS.join(', ')}, or any command with --tool-command; got --agent ${agent}.`);
}

/** The project id `--repo` names, resolved by the daemon exactly as `panes list --repo` resolves it. */
async function resolveLoopProjectId(parsed: ParsedArgs, repo: string): Promise<number> {
  const result = await invokeDaemon('runpane:panes:list', [{ repo }], paneListResultSchema, { paneDir: parsed.paneDir });
  if (!result.repo) throw new Error(`No Pane repo matches --repo ${repo}. See saved repos with \`runpane repos list\`.`);
  return result.repo.id;
}

async function buildLoopCreate(parsed: ParsedArgs): Promise<LoopInput> {
  const name = parsed.name?.trim();
  const session = parsed.sessionId?.trim();
  if (parsed.repo && session) throw new Error('runpane loops create takes either --repo or --session, not both.');
  if ((!parsed.repo && !session) || !name || !parsed.cron) {
    throw new Error('runpane loops create requires --repo <selector> or --session <id|name|new>, --name <name>, and --cron <expr>.');
  }
  const agent = loopAgent(parsed);
  if (agent && parsed.toolCommand) throw new Error('runpane loops create takes either --agent or --tool-command, not both.');
  if (!agent && !parsed.toolCommand) throw new Error('runpane loops create requires either --agent or --tool-command.');
  return withoutEmptyLoopFields({
    name,
    projectId: parsed.repo ? await resolveLoopProjectId(parsed, parsed.repo) : undefined,
    orchestrationSessionId: session,
    cron: parsed.cron,
    agent,
    toolCommand: parsed.toolCommand,
    initialInput: resolveInitialInput(parsed),
    worktreeTemplate: parsed.worktreeName,
    enabled: !parsed.paused,
  });
}

/** Reads the loop and replaces the fields the flags name; --agent and --tool-command replace each other, as do --repo and --session. */
async function mergeLoopUpdate(parsed: ParsedArgs): Promise<LoopInput> {
  const id = requireLoopId(parsed);
  if (parsed.paused) throw new Error('runpane loops update does not take --paused. Use `runpane loops pause --loop <id>`.');
  const agent = loopAgent(parsed);
  if (agent && parsed.toolCommand) throw new Error('Pass either --agent or --tool-command, not both.');
  const session = parsed.sessionId?.trim();
  if (parsed.repo && session) throw new Error('Pass either --repo or --session, not both.');
  const loops = await listLoops(parsed);
  const loop = loops.find((candidate) => candidate.id === id);
  if (!loop) throw new RunpaneError('ERR_RUNPANE_LOOP_NOT_FOUND', `No loop found with id ${id}. Nothing was changed.`, 'See loop ids with `runpane loops list`.');
  const replacesTool = Boolean(agent || parsed.toolCommand);
  const replacesTarget = Boolean(parsed.repo || session);
  const initialInput = resolveInitialInput(parsed);
  return withoutEmptyLoopFields({
    id,
    name: parsed.name?.trim() || loop.name,
    projectId: parsed.repo ? await resolveLoopProjectId(parsed, parsed.repo) : replacesTarget ? undefined : loop.projectId,
    orchestrationSessionId: replacesTarget ? session : loop.orchestrationSessionId,
    cron: parsed.cron ?? loop.cron,
    agent: replacesTool ? agent : loop.agent,
    toolCommand: replacesTool ? parsed.toolCommand : loop.toolCommand,
    initialInput: initialInput ?? loop.initialInput,
    worktreeTemplate: parsed.worktreeName ?? loop.worktreeTemplate,
    enabled: loop.enabled,
  });
}

/** Leaves out the optional fields that are unset or blank, so the daemon stores them as absent. */
function withoutEmptyLoopFields(input: LoopInput): LoopInput {
  const { projectId, orchestrationSessionId, agent, toolCommand, initialInput, worktreeTemplate, ...rest } = input;
  const result: LoopInput = rest;
  if (projectId) result.projectId = projectId;
  if (orchestrationSessionId) result.orchestrationSessionId = orchestrationSessionId;
  if (agent) result.agent = agent;
  if (toolCommand?.trim()) result.toolCommand = toolCommand;
  if (initialInput?.trim()) result.initialInput = initialInput;
  if (worktreeTemplate?.trim()) result.worktreeTemplate = worktreeTemplate;
  return result;
}

function describeNextRun(loop: Loop): string {
  if (!loop.enabled) return 'paused';
  return loop.nextRunAtMs === null ? 'no next run' : `next run ${formatLoopTime(loop.nextRunAtMs)}`;
}

/** Local time as YYYY-MM-DD HH:MM, matching the loop's local-time cron. */
function formatLoopTime(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function sessionSelectorFromParsed(parsed: ParsedArgs): SessionSelectorValue {
  const sessionId = parsed.sessionId?.trim();
  if (!sessionId) throw new Error('Named Session id or name is required via --session.');
  return { sessionId };
}

function printSessionResult(result: RunpaneSessionResult, json: boolean, action: string): number {
  if (json) {
    printJson(result);
    return 0;
  }
  const prefix = action ? `${action} ` : '';
  console.log(`${prefix}${result.session.name} (${result.session.id})`);
  if (result.panelId) console.log(`  panel: ${result.panelId}`);
  const effective = result.session.effectiveProfile;
  if (effective) console.log(`  profile: ${effective.ref} (${effective.source === 'agentProfile' ? 'the Session\'s profile' : effective.source === 'lead-tab' ? 'what its lead tab starts' : 'the agent on its own'})`);
  const ignored = result.session.launchCommandIgnored;
  if (ignored) console.log(`  launchCommand names ${ignored.ref}, which nothing starts; to run it: ${ignored.next}`);
  if (result.panes) {
    console.log(`  archived ${result.panes.archivedPaneIds.length} Pane(s)`);
    for (const pane of result.panes.keptPanes) console.log(`  kept open: ${pane.name} (${pane.paneId}) ${pane.code}; check it with \`runpane panes archive --pane ${pane.paneId} --dry-run\``);
    for (const pane of result.panes.failedPanes) console.log(`  failed: ${pane.name} (${pane.paneId}) ${pane.error}`);
  }
  return 0;
}

export async function runPanesCost(parsed: ParsedArgs): Promise<number> {
  const result = await invokeDaemon('runpane:panes:cost', [{
    repo: parsed.repo,
    paneId: parsed.paneId,
  }], paneCostResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
    return 0;
  }

  printPaneCostResult(result);
  return 0;
}

export async function runWorkspaceState(parsed: ParsedArgs): Promise<number> {
  const result = await invokeDaemon('runpane:workspace:state', [{ repo: parsed.repo }], workspaceStateResultSchema, {
    paneDir: parsed.paneDir,
  });
  if (parsed.json) {
    printJson(result);
  } else {
    for (const entry of result.entries) {
      const panel = entry.panelId ? `\t${entry.panelId}` : '';
      console.log(`${workspaceLabel(entry.kind)}\t${entry.paneName}${panel}`);
    }
  }
  return 0;
}

export async function runPrWatchCommand(parsed: ParsedArgs): Promise<number> {
  const action = parsed.command.split(' ')[1];
  const paneId = parsed.paneId ?? process.env.PANE_SESSION_ID;
  if (action !== 'list' && (!paneId || !parsed.url)) throw new Error('Pass --pane <id> and --url <PR URL> (inside a Pane, --pane defaults to this Pane).');
  const result = await invokeDaemon(`runpane:pr:${action}`, [{ paneId, url: parsed.url, head: parsed.reportHead }], boundary.jsonObject, { paneDir: parsed.paneDir });
  printJson(result);
  return 0;
}

interface DispatchWatchTarget { paneId: string; panelId?: string }

export async function runWatch(parsed: ParsedArgs, dispatch?: DispatchWatchTarget): Promise<number> {
  if (parsed.watchAs && parsed.watchSince !== undefined) {
    throw new Error('runpane watch accepts either --as or --since, not both.');
  }
  const defaults = RUNPANE_CONTRACT.defaults.watch.follow;
  const format: WatchFormat = parsed.watchFormat ?? (parsed.json ? 'json' : 'lines');
  // --until-event takes --follow's scope defaults; it only stops after the first event.
  const keepsWaiting = parsed.follow || parsed.untilEvent;
  const heartbeatMs = effectiveWatchHeartbeatMs(
    parsed.heartbeatSeconds ?? 0,
  );
  const idleAfterMs = parsed.idleAfterMs ?? 0;
  const effectiveAgentsOnly = parsed.includeShells
    ? undefined
    : parsed.agentsOnly || keepsWaiting ? true : undefined;
  const includeHeldInput = parsed.includeHeldInput && !parsed.noHeldInput ? true : undefined;
  // Lines mode turns presence into STUCK; JSON mode passes heldInputPresent through as the equivalent.
  const includeHeldInputPresence = defaults.heldInputDetection
    && !parsed.noHeldInput && keepsWaiting ? true : undefined;
  const cadenceValueFlagPresent = hasCadenceValueFlag(parsed);
  const ownPanelId = process.env.PANE_PANEL_ID?.trim() || undefined;
  // Cadence state lives in the daemon per named consumer, so an anonymous follower names itself.
  // A Session watch is named after the Session, so it survives an orchestrator agent switch.
  const sessionCursor = parsed.sessionId ? sessionWatchCursorName(parsed.sessionId) : undefined;
  const panelCursor = ownPanelId ? derivedWatchCursorName('panel', ownPanelId) : undefined;
  // An --until-event re-arm resumes where the last one stopped, under a name apart from the
  // panel's --follow cursor so it never takes over a running monitor.
  const untilEventCursor = ownPanelId && parsed.watchSince === undefined
    ? derivedWatchCursorName('until', `until-${ownPanelId}`)
    : undefined;
  const watchAs = parsed.watchAs
    ?? (parsed.untilEvent ? untilEventCursor : undefined)
    ?? (parsed.follow && parsed.watchSince === undefined ? sessionCursor || panelCursor || (cadenceValueFlagPresent ? `follow-${process.pid}` : undefined) : undefined);
  // Under --until-event, --timeout-ms is the deadline for the whole wait, not for one daemon call.
  const deadlineAt = parsed.untilEvent && parsed.timeoutMs !== undefined ? Date.now() + parsed.timeoutMs : undefined;
  exitWhenReaderCloses();
  // Follow prints WATCH OK once as proof it is armed.
  const emitControlLine = (line: string): void => {
    emitWatchLine(line);
  };
  const request = {
    as: watchAs,
    // This process's own token for its cursor: its retries and reconnects replace its earlier wait
    // quietly, so only a different watcher supersedes it.
    owner: watchAs ? watchOwnerToken() : undefined,
    since: parsed.watchSince,
    epoch: parsed.watchEpoch,
    from: parsed.watchFrom,
    timeoutMs: parsed.timeoutMs,
    limit: parsed.limit,
    kinds: parsed.watchKinds,
    paneIds: parsed.watchPaneIds,
    // The daemon resolves the Session (id or exact name) and re-reads its Panes on every read.
    session: parsed.sessionId,
    excludePaneIds: parsed.watchExcludePaneIds,
    repo: parsed.repo,
    nameContains: parsed.nameContains,
    agentsOnly: effectiveAgentsOnly,
    ackNow: parsed.ackNow || undefined,
    includeHeldInput,
    includeHeldInputPresence,
    idleAfterMs,
    settleMs: parsed.settleMs,
    blockedSettleMs: parsed.blockedSettleMs,
    minIntervalMs: parsed.minIntervalMs,
    idleBackoff: parsed.idleBackoff,
  };

  let armed = false;
  // Set when the daemon reports that this process's own retry replaced its wait: re-arm silently.
  let rearm = false;
  let failingCode: string | undefined;
  let lastFailureAt = 0;
  let lastHeartbeatAt = Date.now();
  let anonymousIdleWindowStartMs = !watchAs && keepsWaiting ? 0 : undefined;
  // --expire-after: IDLE re-fires and control lines don't count as activity.
  const expireAfterMs = parsed.follow && parsed.expireAfterMs ? parsed.expireAfterMs : undefined;
  let lastActivityAt = Date.now();
  let lastActivityGeneration: number | undefined;
  do {
    rearm = false;
    if (expireAfterMs !== undefined && Date.now() - lastActivityAt >= expireAfterMs) {
      if (failingCode) return 1;
      emitWatchLine(formatNonEntry('_expired', { expireAfterMs }, format));
      return 0;
    }
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
      if (dispatch) {
        printDispatchResult({ ok: false, outcome: 'timeout', ...dispatch, generation: request.since ?? 0 });
        return 124;
      }
      emitControlLine(formatNonEntry('_timeout', { timeoutMs: parsed.timeoutMs }, format));
      return 124;
    }
    const requestedWaitMs = deadlineAt !== undefined
      ? deadlineAt - Date.now()
      : parsed.timeoutMs ?? (heartbeatMs > 0 ? heartbeatMs : parsed.untilEvent ? 120_000 : 60_000);
    const heartbeatWaitMs = heartbeatMs > 0
      ? Math.max(0, heartbeatMs - (Date.now() - lastHeartbeatAt))
      : requestedWaitMs;
    const expiryWaitMs = expireAfterMs !== undefined ? Math.max(0, expireAfterMs - (Date.now() - lastActivityAt)) : requestedWaitMs;
    const timeoutMs = parsed.selfTest ? 0 : Math.min(requestedWaitMs, heartbeatWaitMs, expiryWaitMs, 120_000);
    try {
      const callRequest = parsed.selfTest
        ? { ...request, as: undefined, owner: undefined, since: undefined, epoch: undefined, from: 'now' as const, idleAfterMs: 0, timeoutMs: 0 }
        : { ...request, timeoutMs, idleWindowStartMs: anonymousIdleWindowStartMs };
      const result = await invokeDaemon('runpane:workspace:wait', [callRequest], workspaceWaitResultSchema, {
        paneDir: parsed.paneDir,
        timeoutMs: timeoutMs + 5_000,
        eventInclude: [],
      });
      if (result.activityGeneration !== undefined) {
        if (lastActivityGeneration !== undefined && result.activityGeneration > lastActivityGeneration) lastActivityAt = Date.now();
        lastActivityGeneration = result.activityGeneration;
      }
      if (request.session && !result.session) {
        // An older daemon ignores the unknown field and would watch every Pane instead.
        throw new Error('This Pane daemon does not support runpane watch --session; update Pane, or pass one --pane per Session Pane.');
      }
      if (failingCode) {
        if (!dispatch) emitControlLine(formatNonEntry('_reconnected', { generation: result.generation }, format));
        failingCode = undefined;
      }
      if (!armed && (keepsWaiting || parsed.selfTest)) {
        const okLine = formatNonEntry('_ok', { generation: result.generation, epoch: result.epoch }, format);
        // A follow monitor sees WATCH OK as proof it is armed; --until-event prints only its event.
        if (parsed.follow || parsed.selfTest) emitWatchLine(okLine);

        armed = true;
        if (parsed.selfTest) return 0;
      }
      if (parsed.untilEvent) {
        // A reset restates current state; it never ends the wait. Nor does the caller's own panel.
        if (result.reset || result.dropped !== undefined) {
          if (dispatch) {
            printDispatchResult({ ok: false, outcome: 'indeterminate', ...dispatch, generation: result.generation,
              reason: result.reset?.reason ?? 'history-dropped',
              nextCommand: `runpane panels screen --panel ${dispatch.panelId ?? '<panel-id>'} --json; runpane inbox --json` });
            return 6;
          }
          for (const line of formatWaitResult(result, format)) emitControlLine(line);
        } else {
          if (dispatch) {
            const entry = result.entries.find(candidate => !candidate.replay && !candidate.baseline
              && isDispatchOutcomeKind(candidate.kind)
              && (candidate.kind === 'pane.gone' || !dispatch.panelId || candidate.panelId === dispatch.panelId));
            if (entry && isDispatchOutcomeKind(entry.kind)) {
              const { outcome, exitCode } = DISPATCH_OUTCOMES[entry.kind];
              printDispatchResult(compactDispatchResult(outcome, entry));
              return exitCode;
            }
          }
          const entries = dispatch ? [] : ownPanelId ? result.entries.filter(entry => entry.panelId !== ownPanelId) : result.entries;
          if (entries.length > 0) {
            for (const line of formatWaitResult({ ...result, entries }, format)) emitWatchLine(line);
            return 0;
          }
        }
      } else {
        for (const line of formatWaitResult(result, format)) emitWatchLine(line);
        if (result.entries.some(entry => entry.kind !== 'agent.idle' && !entry.replay && !entry.baseline)) lastActivityAt = Date.now();
      }
      if (heartbeatMs > 0 && Date.now() - lastHeartbeatAt >= heartbeatMs) {
        emitControlLine(formatNonEntry('_heartbeat', {
          generation: result.generation,
          at: new Date().toISOString(),
        }, format));
        lastHeartbeatAt = Date.now();
      }
      if (!watchAs) {
        request.since = result.generation;
        request.epoch = result.epoch;
        if (keepsWaiting) anonymousIdleWindowStartMs = Date.now();
      }
    } catch (error) {
      const watchError = error instanceof Error ? error : new Error(String(error));
      if (isOwnWatchReplacement(watchError)) {
        rearm = true;
        continue;
      }
      if (!keepsWaiting || !isRetryableWatchError(watchError)) {
        return emitWatchFailure(watchError, format);
      }
      const code = watchErrorCode(watchError);
      if (failingCode !== code || heartbeatMs > 0 && Date.now() - lastFailureAt >= heartbeatMs) {
        if (!dispatch) emitWatchLine(formatNonEntry('_error', { code, message: watchError.message }, format));
        lastFailureAt = Date.now();
      }
      failingCode = code;
      await new Promise(resolve => setTimeout(resolve, 1_000));
    }
  } while (keepsWaiting || rearm);

  return 0;
}

let ownWatchToken: string | undefined;

/** One token per runpane process, sent with every named watch request it makes. */
function watchOwnerToken(): string {
  ownWatchToken ??= `watch-${process.pid}-${randomUUID()}`;
  return ownWatchToken;
}

/** The daemon dropped an older wait because this same process re-armed the cursor. */
function isOwnWatchReplacement(error: Error): boolean {
  return error instanceof PaneDaemonClientError && error.code === 'ERR_WORKSPACE_WATCH_REPLACED';
}

function emitWatchLine(line: string): void {
  output.write(`${line}\n`);
}

/** Codes a stdout write fails with once its reader is gone: a pipe, a socket pair (macOS), or Windows. */
const CLOSED_READER_CODES = new Set(['EPIPE', 'ENOTCONN', 'ECONNRESET', 'EOF']);

/** A reader that exits early (`| head -1`) closes stdout; the next write then ends the watch cleanly. */
function exitWhenReaderCloses(): void {
  output.on('error', (error: NodeJS.ErrnoException) => {
    if (!CLOSED_READER_CODES.has(error.code ?? '')) throw error;
    process.exit(0);
  });
}

function watchErrorCode(error: Error): string {
  return error instanceof PaneDaemonClientError ? error.code ?? 'PaneDaemonClientError' : error.name || 'Error';
}

function emitWatchFailure(error: Error, format: WatchFormat): number {
  const line = formatNonEntry('_error', { code: watchErrorCode(error), message: error.message }, format);
  emitWatchLine(line);
  console.error(line);
  return 2;
}

function isRetryableWatchError(error: Error): boolean {
  if (!(error instanceof PaneDaemonClientError)) return false;
  return error.code === 'ERR_RUNPANE_DAEMON_CLOSED'
    || error.code === 'ERR_RUNPANE_DAEMON_CONNECT_FAILED'
    || error.code === 'ERR_RUNPANE_DAEMON_TIMEOUT'
    || error.code === 'ERR_WORKSPACE_UNREACHABLE'
    || error.code === 'ERR_WORKSPACE_TIMEOUT'
    || error.code === 'ECONNREFUSED'
    || error.code === 'ECONNRESET'
    || error.code === 'EPIPE'
    || error.code === 'ENOENT';
}

export async function runPanesCreate(parsed: ParsedArgs): Promise<number> {
  const request = await buildPaneCreateRequest(parsed);
  if (parsed.waitForResult && request.panes.length !== 1) throw new RunpaneError('ERR_RUNPANE_WAIT_MULTI_PANE', 'panes create --wait accepts one Pane, but this request has several. No workers were created.', 'Create several without --wait, then dispatch each with panels submit --wait.');
  if (parsed.expectReport !== undefined) request.expectReport = parsed.expectReport;
  await confirmPaneCreate(parsed, request);
  // Created on another machine for this machine's Session: that machine has no such Session, so this one records the member.
  const remoteMachine = routedOtherMachine();
  const joinSession = remoteMachine && !request.dryRun ? request.associateSession : undefined;
  if (joinSession) delete request.associateSession;

  const result = await invokeDaemon('runpane:panes:create', [request], paneCreateResultSchema, {
    paneDir: parsed.paneDir,
    timeoutMs: (parsed.timeoutMs ?? 120_000) + (parsed.readyTimeoutMs ?? 30_000) + 10_000,
  });
  if (joinSession && remoteMachine) await joinRemoteMembers(parsed, result, joinSession, remoteMachine);
  if (parsed.waitForResult) {
    const [item] = result.items;
    if (result.items.length !== 1) {
      printJson(result);
      throw new RunpaneError('ERR_RUNPANE_WAIT_CREATE_RESULTS', 'Pane returned an unexpected number of creation results; the creation results are printed above.', 'Inspect the returned ids before retrying.');
    }
    // A Pane queued behind setup has no panel yet; its first agent panel's events still name the Pane.
    if (result.ok && item && 'paneId' in item && item.paneId) {
      return waitForDispatchResult(parsed, { paneId: item.paneId, panelId: item.panelId, since: result.generation, epoch: result.epoch });
    }
  }

  if (parsed.json) {
    printJson(result);
  } else {
    printPaneCreateResult(result, request.dryRun);
  }

  return result.ok ? 0 : 1;
}

export async function runPanesAdopt(parsed: ParsedArgs): Promise<number> {
  let request: PaneAdoptRequest;
  if (parsed.fromJson) {
    // SAFETY: JSON.parse returns JSON-compatible data here and decodeBoundary validates the complete shape next.
    const payload = JSON.parse(stripUtf8Bom(readInputSource(parsed.fromJson))) as JsonValue;
    const decoded = decodeBoundary(payload, paneAdoptRequestInputSchema);
    if (decoded.panes.length === 0) throw new Error('--from-json payload must include at least one pane.');
    request = {
      ...decoded,
      panes: decoded.panes.map((pane, index) => ({
        ...pane,
        pinned: resolvePinnedOverride(parsed) ?? pane.pinned ?? !process.env.PANE_ORCHESTRATION_SESSION_ID,
        tool: parsePaneToolSpecPayload(pane.tool, index),
      })),
      callerPanelId: resolveCallerPanelId(),
      associateSession: parsed.noAssociate ? undefined : resolveAssociateSession(parsed) ?? decoded.associateSession,
      noAssociate: parsed.noAssociate || decoded.noAssociate || undefined,
    };
  } else {
    if (!parsed.repo || !parsed.repoPath || !parsed.name) {
      throw new Error('runpane panes adopt requires --repo, --path, and --name.');
    }
    if (!parsed.launch && (parsed.initialInput !== undefined || parsed.initialInputFile !== undefined || parsed.waitReady)) {
      throw new Error('runpane panes adopt only sends a prompt or waits for readiness with --launch. Add --launch to start the agent now.');
    }
    const tool = await buildToolSpec(parsed, 'panes adopt');
    request = {
    repo: parsed.repo,
    panes: [{
      path: parsed.repoPath,
      name: parsed.name,
      baseBranch: parsed.baseBranch,
      folder: parsed.folder,
      pinned: resolvePinnedOverride(parsed) ?? !process.env.PANE_ORCHESTRATION_SESSION_ID,
      tool,
      resume: parsed.resume,
      launch: parsed.launch || undefined,
    }],
    dryRun: parsed.dryRun || undefined,
    waitReady: parsed.waitReady || undefined,
    readyTimeoutMs: parsed.readyTimeoutMs,
    noFocus: parsed.noFocus || undefined,
    focus: parsed.focus || undefined,
    source: parsed.source === 'user' || parsed.source === 'agent' ? parsed.source : undefined,
    callerPanelId: resolveCallerPanelId(),
    associateSession: resolveAssociateSession(parsed),
    noAssociate: parsed.noAssociate || undefined,
    };
  }
  if (parsed.dryRun) request.dryRun = true;
  const pinnedOverride = resolvePinnedOverride(parsed);
  for (const pane of request.panes) {
    if (pinnedOverride !== undefined) pane.pinned = pinnedOverride;
    if (parsed.launch) pane.launch = true;
  }
  if (parsed.focus && parsed.noFocus) {
    throw new Error('Use either --focus or --no-focus, not both.');
  }
  if (parsed.focus || parsed.noFocus) {
    request.focus = Boolean(parsed.focus);
    request.noFocus = Boolean(parsed.noFocus);
  }
  if (parsed.source === 'user' || parsed.source === 'agent') request.source = parsed.source;
  await confirmPaneAdopt(parsed, request);
  const result = await invokeDaemon('runpane:panes:adopt', [request], paneCreateResultSchema, {
    paneDir: parsed.paneDir,
    timeoutMs: 120_000 + (request.waitReady ? (request.readyTimeoutMs ?? 30_000) : 0),
  });
  if (parsed.json) printJson(result);
  else printPaneCreateResult(result, request.dryRun, 'adopt');
  return result.ok ? 0 : 1;
}

export async function runPanesArchive(parsed: ParsedArgs): Promise<number> {
  if (parsed.sessionId) {
    return runPanesArchiveSession(parsed, parsed.sessionId);
  }
  if (!parsed.paneId) {
    throw new Error('runpane panes archive requires --pane (or --session with --merged).');
  }

  const request: PaneArchiveRequest = {
    paneId: parsed.paneId,
  };
  if (parsed.force) request.force = true;
  if (parsed.source === 'user' || parsed.source === 'agent') request.source = parsed.source;
  if (parsed.dryRun) request.dryRun = true;
  if (parsed.removeWorktree) request.removeWorktree = true;

  await confirmPaneArchive(parsed, `Archive pane ${request.paneId}${request.force ? ' (stopping its agents and discarding any unsent input, uncommitted or unpushed work)' : ''}`);

  const result = await invokeDaemon('runpane:panes:archive', [request], paneArchiveResultSchema, {
    paneDir: parsed.paneDir,
    timeoutMs: 40_000,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    printPaneArchiveResult(result);
  }

  return result.ok ? 0 : 1;
}

async function runPanesArchiveSession(parsed: ParsedArgs, sessionId: string): Promise<number> {
  if (!parsed.merged) {
    throw new Error('runpane panes archive --session requires --merged.');
  }
  const request: PaneArchiveBulkRequest = { sessionId, merged: true };
  if (parsed.closed) request.closed = true;
  if (parsed.source === 'user' || parsed.source === 'agent') request.source = parsed.source;
  if (parsed.dryRun) request.dryRun = true;
  if (parsed.removeWorktree) request.removeWorktree = true;

  await confirmPaneArchive(parsed, `Archive every Pane in Session ${sessionId} whose work is pushed and whose PR ${request.closed ? 'merged or closed' : 'merged'}`);

  const result = await invokeDaemon('runpane:panes:archive', [request], paneArchiveBulkResultSchema, {
    paneDir: parsed.paneDir,
    // Each Pane refreshes its upstream and may wait for its worktree removal.
    timeoutMs: 600_000,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    printPaneArchiveBulkResult(result);
  }

  return result.ok ? 0 : 1;
}

export async function runPanesPin(parsed: ParsedArgs, pinned: boolean): Promise<number> {
  if (!parsed.paneId) {
    throw new Error(`runpane panes ${pinned ? 'pin' : 'unpin'} requires --pane.`);
  }

  const request: PanePinRequest = {
    paneId: parsed.paneId,
    pinned,
  };
  if (parsed.dryRun) request.dryRun = true;
  await confirmPanePin(parsed, request);

  const result = await invokeDaemon('runpane:panes:pin', [request], panePinResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    console.log(`${result.dryRun ? (result.pinned ? 'Would pin' : 'Would unpin') : (result.pinned ? 'Pinned' : 'Unpinned')} ${result.paneId}`);
  }

  return 0;
}

export async function runPanesRename(parsed: ParsedArgs): Promise<number> {
  if (!parsed.paneId) {
    throw new Error('runpane panes rename requires --pane.');
  }
  const name = parsed.name?.trim();
  if (!name) {
    throw new Error('runpane panes rename requires a non-empty --name.');
  }

  const request: PaneRenameRequest = {
    paneId: parsed.paneId,
    name,
  };
  if (parsed.dryRun) request.dryRun = true;
  await confirmPaneRename(parsed, request);

  const result = await invokeDaemon('runpane:panes:rename', [request], paneRenameResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    console.log(`${parsed.dryRun ? 'Would rename' : 'Renamed'} ${result.pane.paneId} to ${result.pane.name}`);
  }

  return 0;
}

export async function runPanesFocus(parsed: ParsedArgs): Promise<number> {
  if (!parsed.paneId) {
    throw new Error('runpane panes focus requires --pane.');
  }

  const request: PaneFocusRequest = {
    paneId: parsed.paneId,
    panelId: parsed.panelId || undefined,
    source: parsed.source === 'user' || parsed.source === 'agent' ? parsed.source : undefined,
  };

  await confirmPaneFocus(parsed, request);

  const result = await invokeDaemon('runpane:panes:focus', [request], paneFocusResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    const panelSuffix = result.panelId ? ` (panel ${result.panelId})` : '';
    console.log(`Focused ${result.paneId}${panelSuffix}`);
  }

  return 0;
}

export async function runPanelsList(parsed: ParsedArgs): Promise<number> {
  if (!parsed.paneId) {
    throw new Error('runpane panels list requires --pane.');
  }

  const result = await invokeDaemon('runpane:panels:list', [{
    paneId: parsed.paneId,
  }], panelListResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
    return 0;
  }

  printPanelListResult(result);
  return 0;
}

export async function runPanelsCreate(parsed: ParsedArgs): Promise<number> {
  const request = await buildPanelCreateRequest(parsed);
  if (parsed.expectReport !== undefined) request.expectReport = parsed.expectReport;
  await confirmPanelCreate(parsed, request);
  await assertHostAppliesChatSettings(parsed, request);

  const result = await invokeDaemon('runpane:panels:create', [request], panelCreateResultSchema, {
    paneDir: parsed.paneDir,
    timeoutMs: (parsed.readyTimeoutMs ?? 30_000) + 10_000,
  });
  if (parsed.waitForResult && result.ok) {
    return waitForDispatchResult(parsed, { paneId: result.paneId, panelId: result.panelId, since: result.generation, epoch: result.epoch });
  }

  if (parsed.json) {
    printJson(result);
  } else {
    printPanelCreateResult(result);
  }

  return result.ok ? 0 : 1;
}

export async function runPanelsOpen(parsed: ParsedArgs): Promise<number> {
  // A pane:// link to a tab names its own Pane.
  const linkedPane = parsed.url && /^pane:/i.test(parsed.url) ? new URLSearchParams(parsed.url.split('?')[1] ?? '').get('pane') : null;
  const paneId = parsed.paneId || linkedPane || process.env.PANE_SESSION_ID;
  if (!paneId) {
    throw new Error('runpane panels open requires --pane (or PANE_SESSION_ID from a Pane terminal).');
  }
  if (Boolean(parsed.url) === Boolean(parsed.file)) {
    throw new Error('runpane panels open requires exactly one of --url or --file.');
  }
  if (parsed.noFocus && parsed.focus) {
    throw new Error('Use either --focus or --no-focus, not both.');
  }

  const request: PanelOpenRequest = {
    paneId,
    url: parsed.url || undefined,
    filePath: parsed.file || undefined,
    title: parsed.title || undefined,
    placement: parsed.placement ?? 'split',
    noFocus: parsed.noFocus || undefined,
    focus: parsed.focus || undefined,
    source: parsed.source === 'user' || parsed.source === 'agent' ? parsed.source : undefined,
    callerPanelId: resolveCallerPanelId(),
  };

  await confirmPanelOpen(parsed, request);

  const result = await invokeDaemon('runpane:panels:open', [request], panelOpenResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    const target = result.url ?? result.filePath ?? result.title;
    console.log(`${result.reused ? 'Reused' : 'Opened'} ${result.type} panel ${result.panelId} in pane ${result.paneId} (${result.placement}): ${target}`);
  }

  return 0;
}

export async function runPanelsClose(parsed: ParsedArgs): Promise<number> {
  const panelId = parsed.panelId?.trim();
  if (!panelId) {
    throw new RunpaneError(
      'ERR_RUNPANE_INVALID_ARGUMENT',
      'runpane panels close requires --panel. Nothing was closed.',
      'Find the tab id with `runpane panels list --pane <pane-id> --json`, then pass it with --panel.',
    );
  }
  const request: PanelCloseRequest = { panelId };
  if (parsed.dryRun) request.dryRun = true;
  if (parsed.force) request.force = true;
  if (parsed.source === 'user' || parsed.source === 'agent') request.source = parsed.source;
  await confirmPanelClose(parsed, request);

  const result = await invokeDaemon('runpane:panels:close', [request], panelCloseResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    console.log(describePanelClose(result));
  }
  return result.ok ? 0 : 1;
}

/** One line: closed, already closed, would close, or refused with its message and next step. */
function describePanelClose(result: PanelCloseResult): string {
  const label = result.title ? `panel ${result.panelId} (${result.title})` : `panel ${result.panelId}`;
  if (result.refused) {
    return `${result.dryRun ? 'Would refuse' : 'Refused'} to close ${label}: ${result.refused.message} Next: ${result.refused.next}`;
  }
  if (result.alreadyClosed) return `Panel ${result.panelId} is already closed.`;
  if (result.dryRun) return `Would close ${label}.`;
  return result.forced ? `Closed ${label} with --force.` : `Closed ${label}.`;
}

/** The tab this CLI runs in ($PANE_PANEL_ID), sent so Pane records it as the opener of new tabs. */
function resolveCallerPanelId(): string | undefined {
  return process.env.PANE_PANEL_ID?.trim() || undefined;
}

export async function runPanelsOutput(parsed: ParsedArgs): Promise<number> {
  if (!parsed.panelId) {
    throw new Error('runpane panels output requires --panel.');
  }

  const result = await invokeDaemon('runpane:panels:output', [{
    panelId: parsed.panelId,
    limit: parsed.limit,
  }], panelOutputResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
    return 0;
  }

  output.write(result.text);
  if (result.text && !result.text.endsWith('\n')) {
    output.write('\n');
  }
  if (result.hasMore) console.error(olderOutputNote(result.limit));
  return 0;
}

function olderOutputNote(limit: number): string {
  return `(older output not shown; raise --limit above ${limit} to see more)`;
}

export async function runPanelsInput(parsed: ParsedArgs): Promise<number> {
  const request = buildPanelInputRequest(parsed);
  await confirmPanelInput(parsed, request);

  const result = await invokeDaemon('runpane:panels:input', [request], panelInputResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    console.log(`Sent ${result.inputBytes} byte${result.inputBytes === 1 ? '' : 's'} to panel ${result.panelId}.`);
  }

  return 0;
}

export async function runPanelsScreen(parsed: ParsedArgs): Promise<number> {
  if (!parsed.panelId) {
    throw new Error('runpane panels screen requires --panel.');
  }

  const result = await invokeDaemon('runpane:panels:screen', [{
    panelId: parsed.panelId,
    limit: parsed.limit,
  }], panelScreenResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
    return 0;
  }

  const text = markSuggestionLine(result.text, result.composer.ghostText);
  output.write(text);
  if (text && !text.endsWith('\n')) {
    output.write('\n');
  }
  if (result.hasMore) console.error(olderOutputNote(result.limit));
  return 0;
}

export async function runPanelsLastMessage(parsed: ParsedArgs): Promise<number> {
  if (!parsed.panelId) {
    throw new Error('runpane panels last-message requires --panel.');
  }

  const result = await invokeDaemon('runpane:panels:last-message', [{
    panelId: parsed.panelId,
    limit: parsed.limit,
  }], panelLastMessageResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else if (result.ok) {
    output.write(result.text);
    if (result.text && !result.text.endsWith('\n')) output.write('\n');
    if (result.truncated) console.error(`(showing the last ${result.limit} of ${result.length} characters)`);
  } else {
    console.error(`${result.reason}: ${result.message}`);
  }
  return result.ok ? 0 : 1;
}

/**
 * Which panel a report is for: explicit --panel (with an optional --pane), else the Pane terminal's own
 * panel. `runpane report` and `runpane panels conversation` share the rule.
 */
function resolveReportIdentity(
  parsed: Pick<ParsedArgs, 'paneId' | 'panelId'>,
  env: NodeJS.ProcessEnv = process.env,
  command = 'runpane report',
): { paneId?: string; panelId: string } {
  if (parsed.paneId || parsed.panelId) {
    if (!parsed.panelId) {
      throw new Error(`${command} --pane also needs --panel <panel-id>. Find it with \`runpane panels list --pane <pane-id>\`.`);
    }
    return parsed.paneId ? { paneId: parsed.paneId, panelId: parsed.panelId } : { panelId: parsed.panelId };
  }
  const panelId = env.PANE_PANEL_ID?.trim();
  if (!panelId) {
    throw new Error(`${command} cannot tell which panel is reporting. Run it inside a Pane terminal `
      + '(which sets PANE_SESSION_ID and PANE_PANEL_ID), or pass --pane <pane-id> --panel <panel-id>.');
  }
  const paneId = env.PANE_SESSION_ID?.trim();
  return paneId ? { paneId, panelId } : { panelId };
}

export async function runPanelsConversation(parsed: ParsedArgs, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  if (parsed.hook) return runPanelsConversationHook(env);
  if (parsed.conversationId === undefined) throw missingConversationError();
  const identity = resolveReportIdentity(parsed, env, 'runpane panels conversation');
  const result = await invokeDaemon('runpane:panels:conversation', [{
    ...identity,
    conversationId: parsed.conversationId,
    source: parsed.conversationSource,
  }], panelConversationResultSchema, {
    paneDir: parsed.paneDir,
  });
  if (parsed.json) {
    printJson(result);
  } else {
    console.log(`Recorded conversation ${result.conversationId} for panel ${result.panelId}.`);
  }
  return 0;
}

/** The SessionStart hook's stdin is a small JSON object; anything larger is not one. */
const CONVERSATION_HOOK_MAX_INPUT_BYTES = 64 * 1024;
/** Claude Code writes the hook's JSON and closes stdin at once; never wait longer than this for it. */
const CONVERSATION_HOOK_INPUT_TIMEOUT_MS = 2_000;
/** With the stdin bound, the hook finishes well inside the 5 s timeout its settings entry gives it. */
const CONVERSATION_HOOK_DAEMON_TIMEOUT_MS = 2_500;

const sessionStartInputSchema = boundary.object({
  session_id: boundary.string,
  source: boundary.optional(boundary.json),
  hook_event_name: boundary.optional(boundary.json),
});

/** The conversation a SessionStart hook's JSON names, or null when it names none runpane can pass on. */
function conversationFromHookInput(text: string): { conversationId: string; source?: ConversationSource } | null {
  let input: ReturnType<typeof sessionStartInputSchema.decode>;
  try {
    input = decodeBoundary(JSON.parse(stripUtf8Bom(text)), sessionStartInputSchema);
  } catch {
    return null;
  }
  if (input.hook_event_name !== undefined && input.hook_event_name !== 'SessionStart') return null;
  const conversationId = input.session_id;
  if (!CONVERSATION_ID_PATTERN.test(conversationId)) return null;
  const source = CONVERSATION_SOURCES.find((name) => name === input.source);
  return source ? { conversationId, source } : { conversationId };
}

/**
 * `runpane panels conversation --hook`, the command a Claude Code SessionStart hook runs. SessionStart
 * stdout goes into Claude's context and a failing hook shows in Claude, so this prints nothing and
 * resolves 0 whatever happens: outside Pane, bad input, Pane not running, an older daemon, any error.
 */
async function runPanelsConversationHook(
  env: NodeJS.ProcessEnv = process.env,
  stdin: Readable & { isTTY?: boolean } = process.stdin,
  paneDir?: string,
): Promise<0> {
  try {
    const panelId = env.PANE_PANEL_ID?.trim();
    if (!panelId) return 0;
    const text = await readBoundedInput(stdin, CONVERSATION_HOOK_MAX_INPUT_BYTES, CONVERSATION_HOOK_INPUT_TIMEOUT_MS);
    if (text === null) return 0;
    const conversation = conversationFromHookInput(text);
    if (!conversation) return 0;
    // An unset paneId is left out of the request, which travels as JSON.
    const paneId = env.PANE_SESSION_ID?.trim() || undefined;
    await invokeDaemon('runpane:panels:conversation', [{
      panelId,
      paneId,
      conversationId: conversation.conversationId,
      source: conversation.source,
    }], panelConversationResultSchema, { paneDir, timeoutMs: CONVERSATION_HOOK_DAEMON_TIMEOUT_MS });
  } catch {
    // Silent by design: a hook that fails must not show in Claude or stop it.
  }
  return 0;
}

/** The one argument Agent Farm's SessionStart hook passes to the host's `AGENT_FARM_SESSION_HOOK`. */
const AGENT_FARM_SESSION_START = 'session-start';

/**
 * `runpane panels conversation --hook` (or `runpane session-start`, its Agent Farm alias) straight from argv, before anything else in the CLI runs (no
 * managed-CLI handoff, no telemetry, no output). Returns null for any other command line.
 */
export async function runConversationHookFromArgv(rawArgv: string[], env: NodeJS.ProcessEnv = process.env): Promise<0 | null> {
  // Agent Farm's host-neutral hook runs `"$AGENT_FARM_SESSION_HOOK" session-start`, and Pane points that at runpane (D-403).
  // The WSL Session bridge appends `--pane-dir <dir>`, so the alias keeps its other arguments.
  const argv = hookWords(rawArgv)[0] === AGENT_FARM_SESSION_START
    ? ['panels', 'conversation', '--hook', ...rawArgv.filter((_arg, index) => index !== rawArgv.indexOf(AGENT_FARM_SESSION_START))]
    : rawArgv;
  if (!isConversationHookArgv(argv)) return null;
  let paneDir: string | undefined;
  try {
    const parsed = parseRunpaneArgs(argv);
    if (parsed.command !== 'panels conversation' || !parsed.hook) return 0;
    paneDir = parsed.paneDir;
  } catch {
    return 0;
  }
  return runPanelsConversationHook(env, process.stdin, paneDir);
}

/** The command words of an argv: everything but flags and the `--pane-dir` value. */
function hookWords(argv: string[]): string[] {
  return argv.filter((arg, index) => !arg.startsWith('-') && argv[index - 1] !== '--pane-dir');
}

function isConversationHookArgv(argv: string[]): boolean {
  const words = hookWords(argv);
  return words[0] === 'panels' && words[1] === 'conversation' && argv.includes('--hook');
}

/** Reads a stream to its end, or null when it is a terminal, passes `maxBytes`, fails, or takes longer than `timeoutMs`. */
function readBoundedInput(
  stream: Readable & { isTTY?: boolean },
  maxBytes: number,
  timeoutMs: number,
): Promise<string | null> {
  if (stream.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      stream.destroy();
      resolve(value);
    };
    const onData = (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
      size += buffer.length;
      if (size > maxBytes) {
        finish(null);
        return;
      }
      chunks.push(buffer);
    };
    const onEnd = () => finish(Buffer.concat(chunks).toString('utf8'));
    const onError = () => finish(null);
    const timer = setTimeout(() => finish(null), timeoutMs);
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', onError);
    stream.resume();
  });
}

/** The CLIs send one character past the daemon's 16,000 so it still marks an overlong summary truncated. */
const MAX_SENT_SUMMARY_LENGTH = 16_001;

export async function runReport(parsed: ParsedArgs, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const identity = resolveReportIdentity(parsed, env);
  const summaryText = parsed.summaryFile !== undefined
    ? stripUtf8Bom(readInputSource(parsed.summaryFile))
    : parsed.summary;
  const summaryPath = parsed.summaryFile !== undefined && parsed.summaryFile !== '-'
    ? path.resolve(parsed.summaryFile)
    : undefined;
  const options = parseReportOptions(parsed.question ?? '', parsed.notifyChoices, parsed.notifyQuestions, { headline: parsed.notifyHeadline, subhead: parsed.notifySubhead }, parsed.reportActIn);
  const result = await invokeDaemon('runpane:report', [{
    ...identity,
    state: parsed.reportState,
    pr: parsed.reportPr,
    head: parsed.reportHead,
    summary: summaryText?.slice(0, MAX_SENT_SUMMARY_LENGTH),
    summaryPath,
    question: parsed.question,
    ...options,
    todo: parsed.todo,
  }], reportResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    for (const line of describeReportDelivery(result)) console.log(line);
  }
  return 0;
}

/**
 * What `runpane report` prints: the report, who recorded it, and how many watches were waiting.
 * Zero waiting watchers means nobody is waiting right now, not that the report is lost.
 */
function describeReportDelivery(result: ReportResult): string[] {
  const sessions = result.sessionIds.length > 0 ? ` Recorded on Session ${result.sessionIds.join(', ')}.` : '';
  const watchers = result.liveWatchers ?? 0;
  const delivered = watchers > 0 ? ` Delivered to ${watchers} waiting watcher${watchers === 1 ? '' : 's'}.` : '';
  const lines = [`Reported ${describeReport(result.report)} for panel ${result.panelId}.${sessions}${delivered}`];
  // The blocked question's card check: posted anyway, but worth fixing next time.
  const warnings = (result.warnings ?? []).map(warning => `Warning: ${warning}`);
  if (result.sessionIds.length > 0 || watchers > 0) return [...lines, ...warnings];
  const stored = `It is stored on the panel (runpane agents status --panel ${result.panelId})`;
  lines.push(result.liveWatchers === undefined
    ? `No Session recorded this report. ${stored}, and only watchers that list agent.report receive it.`
    : `No Session recorded this report and no watcher was waiting for it. ${stored}, `
      + 'and a watch with a named cursor (runpane watch --as <name> --kinds agent.report) still receives it when it next waits.');
  lines.push('If this Pane belongs to a Session on another computer, that computer records it there.');
  return [...lines, ...warnings];
}

interface InboxItem {
  id: string;
  sessionId: string;
  kind: 'report' | 'report.missing' | 'blocked';
  at: string;
  paneId: string;
  paneName: string;
  panelId: string;
  panelTitle?: string;
  agentType?: string;
  report?: AgentReport;
  lastOutput?: string;
  lastOutputSource?: 'transcript' | 'screen';
  reason?: string;
  screenLines?: string[];
  /** When Auto-continue told the orchestrator about it. */
  toldAt?: string;
}

/** An answer to one of the Session's workers, kept 7 days so its D-n can be recorded. */
interface InboxAnswer {
  id: string;
  title: string;
  answer: string;
  by: 'you' | 'autopilot' | 'orchestrator' | 'pane';
  because?: string;
  worker: string;
  panelId?: string;
  answeredAt: string;
  delivered?: 'call' | 'tab';
  /** Why Pane can't type it into the worker's tab. */
  undelivered?: string;
  decision?: string;
}

interface InboxListResult {
  ok: true;
  session: { id: string; name: string };
  items: InboxItem[];
  /** Absent from an older Pane. */
  answers?: InboxAnswer[];
}

interface InboxAckResult {
  ok: true;
  acknowledged: string[];
  unknown: string[];
  /** Acknowledged items whose answer Pane could not type into the worker's tab, each with why (never one still queued). */
  undelivered?: InboxAnswer[];
}

const inboxItemSchema: BoundarySchema<InboxItem> = boundary.object({
  id: boundary.string,
  sessionId: boundary.string,
  kind: boundary.enumeration('report', 'report.missing', 'blocked'),
  at: boundary.string,
  paneId: boundary.string,
  paneName: boundary.string,
  panelId: boundary.string,
  panelTitle: boundary.optional(boundary.string),
  agentType: boundary.optional(boundary.string),
  report: boundary.optional(agentReportSchema),
  lastOutput: boundary.optional(boundary.string),
  lastOutputSource: boundary.optional(boundary.enumeration('transcript', 'screen')),
  reason: boundary.optional(boundary.string),
  screenLines: boundary.optional(boundary.array(boundary.string)),
  toldAt: boundary.optional(boundary.string),
});
const inboxAnswerSchema: BoundarySchema<InboxAnswer> = boundary.object({
  id: boundary.string,
  title: boundary.string,
  answer: boundary.string,
  by: boundary.enumeration('you', 'autopilot', 'orchestrator', 'pane'),
  because: boundary.optional(boundary.string),
  worker: boundary.string,
  panelId: boundary.optional(boundary.string),
  answeredAt: boundary.string,
  delivered: boundary.optional(boundary.enumeration('call', 'tab')),
  undelivered: boundary.optional(boundary.string),
  decision: boundary.optional(boundary.string),
});
const inboxListResultSchema: BoundarySchema<InboxListResult> = boundary.object({
  ok: boundary.literal(true),
  session: boundary.object({ id: boundary.string, name: boundary.string }),
  items: boundary.array(inboxItemSchema),
  answers: boundary.optional(boundary.array(inboxAnswerSchema)),
});
const inboxAckResultSchema: BoundarySchema<InboxAckResult> = boundary.object({
  ok: boundary.literal(true),
  acknowledged: boundary.array(boundary.string),
  unknown: boundary.array(boundary.string),
  undelivered: boundary.optional(boundary.array(inboxAnswerSchema)),
});

/** One line per answer Pane could not type into its worker's tab, with the command that passes it on. */
function undeliveredAnswerLines(answers: readonly InboxAnswer[] | undefined): string[] {
  return (answers ?? []).map(answer => `Not delivered to ${answer.worker}: "${answer.answer}" (${answer.undelivered ?? 'not typed into its tab'}). Pass it on: runpane panels submit --panel ${answer.panelId ?? '<panel-id>'} --text "answer: ${answer.answer}" --yes`);
}

const MAX_INBOX_DETAIL_LENGTH = 300;
const INBOX_DECISION = /^D-\d+$/;

/** `--session`, else the Session whose orchestrator this terminal is. */
function inboxSession(parsed: ParsedArgs, env: NodeJS.ProcessEnv): string | undefined {
  return parsed.sessionId?.trim() || env.PANE_ORCHESTRATION_SESSION_ID?.trim() || undefined;
}

export async function runInbox(parsed: ParsedArgs, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const session = inboxSession(parsed, env);
  if (!session) {
    throw new Error('runpane inbox needs --session <id|name> outside a Session orchestrator (PANE_ORCHESTRATION_SESSION_ID).');
  }
  const result = await invokeDaemon('runpane:inbox:list', [{ session }], inboxListResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) {
    printJson(result);
    return 0;
  }
  if (result.items.length === 0) {
    console.log(`Inbox for ${result.session.name}: nothing unacknowledged.`);
  } else {
    console.log(`Inbox for ${result.session.name}: ${result.items.length} unacknowledged.`);
    for (const item of result.items) console.log(formatInboxItem(item));
    console.log(`Clear handled items with: runpane inbox ack ${result.items.map(item => item.id).join(' ')}`);
  }
  const unrecorded = (result.answers ?? []).filter(answer => !answer.decision);
  for (const answer of unrecorded) console.log(formatInboxAnswer(answer));
  if (unrecorded.length > 0) console.log('Record each with: runpane inbox ack <id> --decision <D-n>');
  return 0;
}

const ANSWERED_BY = { you: 'you', autopilot: 'Autopilot', orchestrator: 'the orchestrator', pane: 'Pane' } as const;

/** `<id> ANSWERED <worker>: <title> -> <answer> (by you) needs a D-n`. */
function formatInboxAnswer(answer: InboxAnswer): string {
  return `${answer.id} ANSWERED ${oneLine(answer.worker)}: ${oneLine(answer.title)} -> ${clip(oneLine(answer.answer))} (by ${ANSWERED_BY[answer.by]}) needs a D-n`;
}

export async function runInboxAck(parsed: ParsedArgs, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const session = parsed.all ? inboxSession(parsed, env) : parsed.sessionId;
  if (parsed.all && !session) {
    throw new Error('runpane inbox ack --all needs --session <id|name> outside a Session orchestrator.');
  }
  const decision = parsed.inboxDecision;
  if (decision !== undefined) {
    if (parsed.all) throw new RunpaneError('ERR_INBOX_INVALID', 'runpane inbox ack --decision records on the items you name, so it can\'t go with --all. Nothing was acknowledged.', 'Pass the item ids from runpane inbox.');
    if (!INBOX_DECISION.test(decision)) throw new RunpaneError('ERR_INBOX_INVALID', `--decision must look like D-147; got "${decision}". Nothing was acknowledged.`, 'Pass the D-n from your decision log.');
  }
  const result = await invokeDaemon('runpane:inbox:ack', [{
    ids: parsed.all ? undefined : parsed.inboxIds,
    session,
    all: parsed.all || undefined,
    decision,
  }], inboxAckResultSchema, { paneDir: parsed.paneDir });
  if (parsed.json) {
    printJson(result);
  } else {
    console.log(`Acknowledged ${result.acknowledged.length} inbox item${result.acknowledged.length === 1 ? '' : 's'}${decision && result.acknowledged.length > 0 ? `, recorded as ${decision}` : ''}.`);
    if (result.unknown.length > 0) console.log(`Not found (already acknowledged?): ${result.unknown.join(', ')}`);
    for (const line of undeliveredAnswerLines(result.undelivered)) console.log(line);
  }
  return 0;
}

/** `<id> REPORT <pane> pane <id> panel <id> ready pr#12 abc1234`, then indented detail lines. */
function formatInboxItem(item: InboxItem): string {
  const where = `${oneLine(item.paneName)} pane ${item.paneId} panel ${item.panelId}`;
  if (item.kind === 'report') {
    const lines = [`${item.id} REPORT ${where} ${item.report ? describeReport(item.report) : 'unknown'}`];
    if (item.report?.summary) lines.push(`  ${clip(oneLine(item.report.summary))}`);
    return lines.join('\n');
  }
  if (item.kind === 'report.missing') {
    const lines = [`${item.id} MISSING REPORT ${where} ${item.reason ?? 'ready'} without runpane report`];
    if (item.lastOutput) lines.push(`  last ${item.lastOutputSource ?? 'output'}: ${clip(oneLine(item.lastOutput), true)}`);
    return lines.join('\n');
  }
  const lines = [`${item.id} BLOCKED ${where} waiting on a prompt`];
  for (const line of (item.screenLines ?? []).slice(-8)) lines.push(`  | ${line}`);
  return lines.join('\n');
}

function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** Cut to the detail length, keeping the start, or the end when `tail` (an agent's conclusion is last). */
function clip(text: string, tail = false): string {
  if (text.length <= MAX_INBOX_DETAIL_LENGTH) return text;
  return tail ? `…${text.slice(text.length - MAX_INBOX_DETAIL_LENGTH + 1)}` : `${text.slice(0, MAX_INBOX_DETAIL_LENGTH - 1)}…`;
}

export async function runPanelsSubmit(parsed: ParsedArgs): Promise<number> {
  const request = { ...buildPanelInputRequest(parsed, 'submit'), operationId: randomUUID() };
  await confirmPanelInput(parsed, request, 'submit');

  const result = await invokeDaemon('runpane:panels:submit', [request], panelSubmitResultSchema, {
    paneDir: parsed.paneDir,
  });
  if (parsed.waitForResult && result.ok) {
    return waitForDispatchResult(parsed, { paneId: result.paneId, panelId: result.panelId, since: result.generation, epoch: result.epoch });
  }
  if (parsed.awaitReply && result.ok) {
    if (!result.messageId) {
      throw new RunpaneError(
        'ERR_AWAIT_REPLY_NOT_A_MESSAGE',
        `Pane sent the text to panel ${result.panelId}, but not as an agent-to-agent message, so there is no reply to wait for.`,
        'Run --await-reply from an agent\'s Pane tab (PANE_PANEL_ID set) to another agent\'s tab, without --source user.',
      );
    }
    return waitForMessageReply(parsed, result.messageId);
  }

  if (parsed.json) {
    printJson(result);
  } else {
    const verb = result.delivery?.state === 'queued' ? 'Queued' : result.ok ? 'Submitted' : 'Could not verify';
    const verified = result.verifiedSubmitted ? ' verified' : ' unverified';
    console.log(`${verb} ${result.inputBytes} byte${result.inputBytes === 1 ? '' : 's'} via ${result.sequenceName} to panel ${result.panelId}.${verified}`);
    printDelivery(result.delivery);
    if (result.messageId) console.log(`Message ${result.messageId}: the reply comes back to this tab as "reply: ${result.messageId} → …".`);
    if (result.blocked) {
      console.log(`Blocked: ${result.blocked.message}`);
    }
    printPromptNotes(result);
    if (result.nextCommand) {
      console.log(`Next: ${result.nextCommand}`);
    }
  }

  return result.ok ? 0 : 1;
}

/** Each way a `--wait` dispatch ends, the journal kind behind it, and the exit code it returns. */
const DISPATCH_OUTCOMES = {
  'agent.report': { outcome: 'report', exitCode: 0 },
  'agent.report.missing': { outcome: 'missing', exitCode: 3 },
  'agent.blocked': { outcome: 'blocked', exitCode: 4 },
  'panel.exited': { outcome: 'exited', exitCode: 5 },
  'pane.gone': { outcome: 'gone', exitCode: 5 },
} as const satisfies Partial<Record<WorkspaceEntryKind, { outcome: string; exitCode: number }>>;
type DispatchOutcomeKind = keyof typeof DISPATCH_OUTCOMES;
const DISPATCH_WAIT_KINDS: DispatchOutcomeKind[] = ['agent.report', 'agent.report.missing', 'agent.blocked', 'panel.exited', 'pane.gone'];

/** What `--wait` prints (`dispatchWaitResult` in the contract). */
interface DispatchWaitResult {
  ok: boolean;
  outcome: (typeof DISPATCH_OUTCOMES)[DispatchOutcomeKind]['outcome'] | 'timeout' | 'indeterminate';
  nextCommand?: string;
  paneId: string;
  paneName?: string;
  panelId?: string;
  generation: number;
  at?: string;
  report?: Pick<AgentReport, 'state' | 'pr' | 'head' | 'summary' | 'summaryTruncated' | 'summaryPath' | 'question'>;
  screenLines?: string[];
  lastOutput?: string;
  lastOutputSource?: 'transcript' | 'screen';
  reason?: string;
  exitCode?: number;
}

function isDispatchOutcomeKind(kind: WorkspaceEntryKind): kind is DispatchOutcomeKind {
  return Object.hasOwn(DISPATCH_OUTCOMES, kind);
}

/**
 * `--wait`: block until the dispatched panel reports, misses its report, waits on a prompt, or
 * exits, then print the result as one line of JSON. `since` is the journal generation the daemon took
 * before delivering the work, so an event right after delivery is never missed.
 */
async function waitForDispatchResult(
  parsed: ParsedArgs,
  target: { paneId?: string; panelId?: string; since?: number; epoch?: string },
): Promise<number> {
  if (!target.paneId || target.since === undefined) {
    throw new Error('This Pane daemon does not return a journal position, so --wait cannot follow the work. Update Pane, or use runpane watch --until-event.');
  }
  return runWatch({ ...parsed, follow: false, untilEvent: true,
    watchAs: undefined, watchFrom: undefined, watchSince: target.since, watchEpoch: target.epoch,
    watchKinds: DISPATCH_WAIT_KINDS, watchPaneIds: [target.paneId],
    sessionId: undefined, repo: undefined, includeShells: true, noHeldInput: true,
    timeoutMs: parsed.waitTimeoutMs || undefined,
  }, { paneId: target.paneId, panelId: target.panelId });
}

function printDispatchResult(result: DispatchWaitResult): void {
  console.log(JSON.stringify(result));
}

/** The `--wait` result: what the orchestrator needs to act, never the transcript. */
function compactDispatchResult(outcome: DispatchWaitResult['outcome'], entry: WorkspaceEntry): DispatchWaitResult {
  const { report } = entry;
  return {
    ok: outcome === 'report',
    outcome,
    paneId: entry.paneId,
    paneName: entry.paneName,
    generation: entry.gen,
    at: entry.at,
    panelId: entry.panelId,
    report: report && {
      state: report.state,
      pr: report.pr,
      head: report.head,
      summary: report.summary,
      summaryTruncated: report.summaryTruncated,
      summaryPath: report.summaryPath,
      question: report.question,
    },
    screenLines: entry.screenLines?.length ? entry.screenLines : undefined,
    lastOutput: entry.lastOutput || undefined,
    lastOutputSource: entry.lastOutput ? entry.lastOutputSource : undefined,
    reason: entry.reason || undefined,
    exitCode: entry.exitCode,
  };
}

/** Where the prompt went, for human output: `Delivery: queued (transcript)`. */
function printDelivery(delivery: Delivery | undefined, prefix = ''): void {
  if (delivery) {
    const message = delivery.message ?? (delivery.state === 'queued'
      ? 'The agent sees this only after its current turn ends. Do not resend.' : undefined);
    console.log(`${prefix}Delivery: ${delivery.state} (${delivery.evidence})${message ? ` — ${message}` : ''}`);
  }
}

/**
 * Mark the composer line that shows ghost text (a placeholder or the agent's
 * suggested next prompt), so it does not read as typed input.
 */
export function markSuggestionLine(text: string, ghostText: string | undefined): string {
  const ghost = ghostText?.split('\n')[0]?.trim();
  if (!ghost) return text;
  const lines = text.split('\n');
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (/^[❯›>]/u.test(line) && line.includes(ghost)) {
      lines[index] = `${lines[index].trimEnd()}  ⟨suggestion⟩`;
      break;
    }
  }
  return lines.join('\n');
}

/** The prompt file Pane wrote and any leading-character warnings, for human output. */
export function printPromptNotes(
  result: { promptFile?: string; attachments?: string[]; warnings?: PromptWarning[]; expectedReport?: ExpectedReport },
  prefix = '',
): void {
  if (result.promptFile) {
    console.log(`${prefix}Prompt file: ${result.promptFile}`);
  }
  for (const attachment of result.attachments ?? []) {
    console.log(`${prefix}Attached: ${attachment}`);
  }
  if (result.expectedReport) {
    console.log(`${prefix}Expecting a runpane report; without one Pane emits agent.report.missing.`);
  }
  for (const warning of result.warnings ?? []) {
    console.log(`${prefix}Warning (${warning.code}): ${warning.message}`);
  }
}

export async function runPanelsSubmitComposer(parsed: ParsedArgs): Promise<number> {
  if (!parsed.panelId) {
    throw new Error('runpane panels submit-composer requires --panel.');
  }
  await confirmPanelSubmitComposer(parsed);

  const result = await invokeDaemon('runpane:panels:submit-composer', [{
    panelId: parsed.panelId,
    strategy: parsed.composerStrategy,
  }], panelSubmitComposerResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    const verified = result.verifiedSubmitted ? ' verified' : ' unverified';
    console.log(`${result.ok ? 'Submitted' : 'Could not verify'} composer with ${result.sequenceName} to panel ${result.panelId}.${verified}`);
    printDelivery(result.delivery);
    if (result.blocked) {
      console.log(`Blocked: ${result.blocked.message}`);
    }
    if (result.nextCommand) {
      console.log(`Next: ${result.nextCommand}`);
    }
  }

  return result.ok ? 0 : 1;
}

export async function runPanelsWait(parsed: ParsedArgs): Promise<number> {
  if (!parsed.panelId) {
    throw new Error('runpane panels wait requires --panel.');
  }

  const result = await invokeDaemon('runpane:panels:wait', [{
    panelId: parsed.panelId,
    condition: parsed.waitCondition,
    contains: parsed.contains,
    timeoutMs: parsed.timeoutMs,
    intervalMs: parsed.intervalMs,
  }], panelWaitResultSchema, {
    paneDir: parsed.paneDir,
    timeoutMs: (parsed.timeoutMs ?? 30_000) + 5_000,
  });

  if (parsed.json) {
    printJson(result);
    return result.ok ? 0 : 1;
  }

  printPanelWaitResult(result);
  return result.ok ? 0 : 1;
}

export async function runPanelsResume(parsed: ParsedArgs): Promise<number> {
  const scopes = [parsed.panelId, parsed.sessionId, parsed.allStopped].filter(Boolean).length;
  if (scopes !== 1) {
    throw new Error('runpane panels resume requires exactly one of --panel, --session, or --all-stopped.');
  }
  if (parsed.panelId && parsed.concurrency !== undefined) {
    throw new Error('runpane panels resume --concurrency applies only to --session or --all-stopped.');
  }
  await confirmPanelResume(parsed);
  if (!parsed.panelId) {
    return runPanelsResumeMany(parsed);
  }

  const result = await invokeDaemon('runpane:panels:resume', [{
    panelId: parsed.panelId,
    waitReady: parsed.waitReady,
    readyTimeoutMs: parsed.readyTimeoutMs,
  }], panelResumeResultSchema, {
    paneDir: parsed.paneDir,
    timeoutMs: (parsed.readyTimeoutMs ?? 30_000) + 10_000,
  });

  if (parsed.json) {
    printJson(result);
  } else {
    printPanelResumeResult(result);
  }
  return result.ok ? 0 : 1;
}

/** `panels pause`, `panes pause|resume` and `sessions pause|resume`: one daemon call each, printed alike. */
export async function runPause(parsed: ParsedArgs, scope: 'panel' | 'pane' | 'session', action: 'pause' | 'resume'): Promise<number> {
  const [flag, key, id] = scope === 'panel' ? ['--panel', 'panelId', parsed.panelId]
    : scope === 'pane' ? ['--pane', 'paneId', parsed.paneId] : ['--session', 'sessionId', parsed.sessionId?.trim()];
  if (!id) throw new Error(`runpane ${parsed.command} requires ${flag}.`);
  // Like the other Session updates, Session pause and resume need no --yes.
  if (scope !== 'session') await confirmMutation(parsed);
  const channel = `runpane:${scope === 'panel' ? 'panels' : scope === 'pane' ? 'panes' : 'sessions'}:${action}`;
  const result = await invokeDaemon(channel, [{ [key]: id }], pauseResultSchema, {
    paneDir: parsed.paneDir,
    // Pause waits for every tab's processes to exit; resume restarts them a few at a time.
    timeoutMs: RESUME_MANY_RESTART_BUDGET_MS,
  });
  if (parsed.json) {
    printJson(result);
  } else {
    console.log(result.message);
    for (const item of result.failed) console.log(`FAIL panel ${item.panelId}: ${item.error}`);
    console.log(`Next: ${result.nextCommand}`);
  }
  return result.ok ? 0 : 1;
}

export async function runAgentsDoctor(parsed: ParsedArgs): Promise<number> {
  if (!parsed.agent) {
    throw new Error(`runpane agents doctor requires --agent ${RUNPANE_CONTRACT.enums.agents.join('|')}.`);
  }

  const result = await invokeDaemon('runpane:agents:doctor', [{
    agent: parsed.agent,
    repo: parsed.repo,
  }], agentDoctorResultSchema, {
    paneDir: parsed.paneDir,
  });

  if (parsed.json) {
    printJson(result);
    return result.ok ? 0 : 1;
  }

  printAgentDoctorResult(result);
  return result.ok ? 0 : 1;
}

function buildRepoAddRequest(parsed: ParsedArgs): RepoAddRequest {
  if (!parsed.repoPath) {
    throw new Error('runpane repos add requires --path.');
  }

  return {
    path: parsed.repoPath,
    name: parsed.name,
    dryRun: parsed.dryRun || undefined,
  };
}

export function buildPanelInputRequest(parsed: ParsedArgs, command: 'input' | 'submit' = 'input'): PanelInputRequest {
  if (!parsed.panelId) {
    throw new Error(`runpane panels ${command} requires --panel.`);
  }
  const sources = [parsed.panelInput !== undefined, Boolean(parsed.panelInputFile), parsed.keys !== undefined].filter(Boolean).length;
  if (sources > 1) {
    throw new Error('Use only one of --text, --keys, or --input-file.');
  }
  if (sources === 0) {
    throw new Error(`runpane panels ${command} requires --text, --keys, or --input-file.`);
  }
  if (parsed.keys !== undefined && command !== 'input') {
    throw new Error('--keys is for panels input; panels submit sends text followed by the agent submit key.');
  }
  if (parsed.interrupt && command !== 'submit') {
    throw new Error('--interrupt is for panels submit.');
  }
  if (parsed.asFilePointer && command !== 'submit') {
    throw new Error('--as-file-pointer is for panels submit; panels input sends exact bytes.');
  }

  return {
    panelId: parsed.panelId,
    input: parsed.keys ? keysToBytes(parsed.keys) : parsed.panelInputFile ? readInputSource(parsed.panelInputFile) : parsed.panelInput ?? '',
    asFilePointer: parsed.asFilePointer || undefined,
    attachments: resolveAttachments(parsed, `panels ${command}`),
    interrupt: parsed.interrupt || undefined,
    source: parsed.source === 'user' || parsed.source === 'agent' ? parsed.source : undefined,
    expectReport: command === 'submit' ? parsed.expectReport : undefined,
    personWords: command === 'submit' && parsed.forPerson ? true : undefined,
  };
}

/** `--keys down,enter`: named keys from the contract, or a single literal character each. */
function keysToBytes(keys: string[]): string {
  const named = new Map<string, string>(Object.entries(RUNPANE_CONTRACT.terminalKeys));
  return keys.map((key) => {
    const bytes = named.get(key.toLowerCase()) ?? ([...key].length === 1 ? key : undefined);
    if (bytes === undefined) {
      throw new Error(`Unknown key "${key}". Use ${[...named.keys()].join(', ')}, or a single character.`);
    }
    return bytes;
  }).join('');
}

/** What `runpane:doctor` says about the daemon's features; a Pane from before the list has none. */
const chatSettingsDoctorSchema = boundary.object({
  app: boundary.object({ version: boundary.string }),
  daemon: boundary.object({ features: boundary.optional(boundary.array(boundary.string)) }),
});

/**
 * A Pane from before --full-access, --mode, --model and --effort drops the fields it doesn't know
 * and would send the first prompt on the agent's own settings, so it is refused before the create.
 */
export async function assertHostAppliesChatSettings(parsed: ParsedArgs, request: PanelCreateRequest): Promise<void> {
  const chat = request.chat;
  if (!chat || !(chat.fullAccess || chat.mode || chat.model || chat.effort)) return;
  const doctor = await invokeDaemon('runpane:doctor', [], chatSettingsDoctorSchema, { paneDir: parsed.paneDir });
  if (doctor.daemon.features?.includes('chat-settings')) return;
  throw new RunpaneError(
    'ERR_RUNPANE_CHAT_SETTINGS_UNSUPPORTED',
    `Pane ${doctor.app.version} is older than --full-access, --mode, --model and --effort: it would start the chat tab on the agent's own settings${chat.initialInput ? ' and send it the first prompt' : ''}. No tab was created and nothing was sent.`,
    'Update Pane with `runpane update` and restart it, then run this again.',
  );
}

/** The chat composer's flags this command line carries; only a chat tab can apply them. */
function chatSettingFlags(parsed: ParsedArgs): string[] {
  return [parsed.fullAccess && '--full-access', parsed.chatMode && '--mode', parsed.handoffModel && '--model', parsed.handoffEffort && '--effort']
    .filter((flag): flag is string => Boolean(flag));
}

export async function buildPanelCreateRequest(parsed: ParsedArgs): Promise<PanelCreateRequest> {
  // --model and --effort name a handoff's receiver; on these two commands they are the chat tab's own.
  const ownsChatSettings = parsed.command === 'panels create' || parsed.command === 'agents start';
  if (!parsed.paneId) {
    throw new Error('runpane panels create requires --pane.');
  }
  if (parsed.noFocus && parsed.focus) {
    throw new Error('Use either --focus or --no-focus, not both.');
  }
  const source = parsed.source === 'user' || parsed.source === 'agent' ? parsed.source : undefined;
  if (parsed.launchArgs && !parsed.agentFarm) throw new Error('--arg is a launch argument for --agent-farm; pass --agent-farm <profile> too.');
  if (parsed.agentFarmParent && !parsed.agentFarm) throw new Error('--parent is the Agent Farm parent token of a linked agent; pass --agent-farm <profile> too, or run the link\'s command with --tool-command.');
  if (parsed.chat || parsed.agentFarm) {
    if (parsed.toolCommand) throw new Error('A chat tab runs its agent over ACP, so it takes --agent or --agent-farm, not --tool-command.');
    const agent = parsed.chatAgent ?? parsed.agent;
    if (!parsed.agentFarm && !agent) throw new Error('--chat needs --agent <id> or --agent-farm <profile>. Run `runpane panels create --help` for the flags.');
    if (parsed.asFilePointer || parsed.attachments?.length) throw new Error('--as-file-pointer and --attach are for terminal tabs; send the first prompt with --initial-input.');
    const initialInput = parsed.initialInputFile ? stripUtf8Bom(readInputSource(parsed.initialInputFile)) : parsed.initialInput;
    const chat: NonNullable<PanelCreateRequest['chat']> = {};
    if (agent) chat.agent = agent;
    if (parsed.agentFarm) chat.profile = parsed.agentFarm;
    if (parsed.launchArgs) chat.args = parsed.launchArgs;
    if (parsed.agentFarmParent) chat.parent = parsed.agentFarmParent;
    if (initialInput) chat.initialInput = initialInput;
    if (parsed.title) chat.title = parsed.title;
    if (parsed.fullAccess) chat.fullAccess = true;
    if (parsed.chatMode) chat.mode = parsed.chatMode;
    if (ownsChatSettings && parsed.handoffModel) chat.model = parsed.handoffModel;
    if (ownsChatSettings && parsed.handoffEffort) chat.effort = parsed.handoffEffort;
    return {
      paneId: parsed.paneId,
      type: 'chat',
      chat,
      noFocus: !parsed.focus && (parsed.noFocus || source === 'agent') ? true : undefined,
      focus: parsed.focus || undefined,
      source,
      callerPanelId: resolveCallerPanelId(),
      waitReady: parsed.waitReady || undefined,
      readyTimeoutMs: parsed.readyTimeoutMs,
    };
  }

  // A terminal agent takes these on its own command line; dropping them silently would start it on other settings.
  const chatOnly = ownsChatSettings ? chatSettingFlags(parsed) : [];
  const chatOnlyWording = chatOnly.length === 1 ? 'sets a chat tab\'s composer setting, so it needs' : 'set a chat tab\'s composer settings, so they need';
  if (chatOnly.length) throw new RunpaneError('ERR_RUNPANE_CHAT_SETTINGS_NEED_CHAT', `${chatOnly.join(', ')} ${chatOnlyWording} --chat. No tab was created.`, 'Add --chat, or for a terminal tab put the agent\'s own flags in --tool-command.');

  return {
    paneId: parsed.paneId,
    type: 'terminal',
    tool: await buildToolSpec(parsed, 'panels create'),
    noFocus: !parsed.focus && (parsed.noFocus || source === 'agent' || Boolean(parsed.agent)) ? true : undefined,
    focus: parsed.focus || undefined,
    source,
    callerPanelId: resolveCallerPanelId(),
    waitReady: parsed.waitReady || undefined,
    readyTimeoutMs: parsed.readyTimeoutMs,
  };
}

function resolvePinnedOverride(parsed: ParsedArgs): boolean | undefined {
  if (parsed.pinned && parsed.noPinned) {
    throw new Error('Use either --pinned or --no-pinned, not both.');
  }
  if (parsed.noPinned) {
    return false;
  }
  return parsed.pinned ? true : undefined;
}

export async function buildPaneCreateRequest(parsed: ParsedArgs): Promise<PaneCreateRequest> {
  // A new Pane opens a terminal agent, which would start on its own settings without a word.
  const chatOnly = parsed.command === 'panes create' || parsed.command === 'agents start' ? chatSettingFlags(parsed) : [];
  if (chatOnly.length) {
    throw new RunpaneError(
      'ERR_RUNPANE_CHAT_SETTINGS_NEED_CHAT',
      `${chatOnly.join(', ')} ${chatOnly.length === 1 ? 'sets a chat tab\'s composer setting' : 'set a chat tab\'s composer settings'}, and a new Pane opens a terminal agent. No Pane was created.`,
      'Create the Pane without them, then add the chat tab with `runpane panels create --pane <pane-id> --chat --agent <id>` and these flags. For a terminal agent, put its own flags in --tool-command.',
    );
  }
  if (parsed.fromJson) {
    const payload = JSON.parse(stripUtf8Bom(readInputSource(parsed.fromJson)));
    const request = parsePaneCreateRequestPayload(payload);
    if (parsed.dryRun) {
      request.dryRun = true;
    }
    if (parsed.timeoutMs !== undefined) {
      request.timeoutMs = parsed.timeoutMs;
    }
    if (parsed.waitReady) {
      request.waitReady = true;
    }
    if (parsed.readyTimeoutMs !== undefined) {
      request.readyTimeoutMs = parsed.readyTimeoutMs;
    }
    if (parsed.concurrency !== undefined) {
      request.concurrency = parsed.concurrency;
    }
    const pinnedOverride = resolvePinnedOverride(parsed);
    request.panes = request.panes.map(item => ({
      ...item, pinned: pinnedOverride ?? item.pinned ?? !process.env.PANE_ORCHESTRATION_SESSION_ID,
    }));
    applyPaneFocusOptions(parsed, request);
    request.associateSession = parsed.noAssociate ? undefined : resolveAssociateSession(parsed) ?? request.associateSession;
    if (parsed.noAssociate) request.noAssociate = true;
    request.callerPanelId = resolveCallerPanelId();
    return request;
  }

  if (!parsed.repo) {
    throw new Error('runpane panes create requires --repo unless --from-json is used.');
  }
  if (!parsed.name) {
    throw new Error('runpane panes create requires --name unless --from-json is used.');
  }

  const tool = await buildToolSpec(parsed);
  const source = parsed.source === 'user' || parsed.source === 'agent' ? parsed.source : undefined;
  if (parsed.noFocus && parsed.focus) {
    throw new Error('Use either --focus or --no-focus, not both.');
  }
  const request: PaneCreateRequest = {
    repo: parsed.repo,
    panes: [{
      name: parsed.name,
      worktreeName: parsed.worktreeName,
      branch: parsed.branch,
      baseBranch: parsed.baseBranch,
      pinned: resolvePinnedOverride(parsed) ?? !process.env.PANE_ORCHESTRATION_SESSION_ID,
      tool,
    }],
    dryRun: parsed.dryRun || undefined,
    timeoutMs: parsed.timeoutMs,
    waitReady: parsed.waitReady || undefined,
    readyTimeoutMs: parsed.readyTimeoutMs,
    concurrency: parsed.concurrency,
    noFocus: !parsed.focus && (parsed.noFocus || source === 'agent' || Boolean(parsed.agent)) ? true : undefined,
    focus: parsed.focus || undefined,
    source,
    callerPanelId: resolveCallerPanelId(),
    associateSession: resolveAssociateSession(parsed),
    noAssociate: parsed.noAssociate || undefined,
  };

  return request;
}

const remoteAssociationResultSchema = boundary.object({
  machine: boundary.object({ id: boundary.string, label: boundary.string }),
  warning: boundary.optional(boundary.object({ code: boundary.string, message: boundary.string, next: boundary.string })),
});

/** Records each Pane created on `machine` as a member of this machine's Session, and says how it went on the item. */
async function joinRemoteMembers(parsed: ParsedArgs, result: PaneCreateResult, sessionId: string, machine: string): Promise<void> {
  for (const item of result.items) {
    if (!('pinned' in item) || !item.paneId) continue;
    try {
      const joined = await invokeDaemon('runpane:sessions:associate-remote', [{
        selector: { sessionId },
        machine,
        paneId: item.paneId,
        name: item.name ?? item.paneId,
      }], remoteAssociationResultSchema, { paneDir: parsed.paneDir, thisMachine: true });
      item.association = { sessionId, ok: true, machine: joined.machine.label };
      if (joined.warning) Object.assign(item.association, { error: joined.warning.message, code: joined.warning.code, next: joined.warning.next });
    } catch (error) {
      const failure = describeFailure(error);
      item.association = { sessionId, ok: false, machine, error: failure.message, code: failure.code, next: failure.next };
    }
  }
}

/** Inside a Session orchestrator, new Panes join that Session unless --no-associate. */
function resolveAssociateSession(parsed: ParsedArgs): string | undefined {
  if (parsed.noAssociate) return undefined;
  return process.env.PANE_ORCHESTRATION_SESSION_ID?.trim() || undefined;
}

function applyPaneFocusOptions(parsed: ParsedArgs, request: PaneCreateRequest): void {
  if (parsed.noFocus && parsed.focus) {
    throw new Error('Use either --focus or --no-focus, not both.');
  }
  const source = parsed.source === 'user' || parsed.source === 'agent' ? parsed.source : undefined;
  if (!parsed.focus && (parsed.noFocus || source === 'agent' || Boolean(parsed.agent))) {
    request.noFocus = true;
  }
  if (parsed.focus) {
    request.focus = true;
  }
  if (source) {
    request.source = source;
  }
}

async function confirmRepoAdd(parsed: ParsedArgs, request: RepoAddRequest): Promise<void> {
  if (parsed.dryRun || parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error('runpane repos add mutates Pane state. Rerun with --yes in non-interactive shells.');
  }

  const label = request.name ? `${request.name} at ${request.path}` : request.path;
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`Add Pane repo ${label}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function buildToolSpec(parsed: ParsedArgs, command = 'panes create'): Promise<PaneToolSpec> {
  const initialInput = resolveInitialInput(parsed);
  if (parsed.asFilePointer && initialInput === undefined) {
    throw new Error(`--as-file-pointer needs a prompt: pass --prompt or --initial-input-file to runpane ${command}.`);
  }
  const initialInputAsFilePointer = parsed.asFilePointer || undefined;
  const initialInputAttachments = resolveAttachments(parsed, command);

  // With --tool-command, --agent names the agent the command runs (a wrapper
  // such as `agent-farm run`); Pane launches the command unchanged.
  if (parsed.toolCommand && parsed.agent) {
    return {
      command: parsed.toolCommand,
      agentType: parsed.agent,
      title: parsed.title,
      initialInput,
      initialInputAsFilePointer,
      initialInputAttachments,
    };
  }

  let agent = parsed.agent;

  if (!agent && !parsed.toolCommand) {
    if (!isInteractiveShell()) {
      throw new Error(`runpane ${command} requires --agent or --tool-command in non-interactive shells.`);
    }
    agent = await askAgentChoice();
  }

  if (agent) {
    return {
      agent,
      title: parsed.title,
      initialInput,
      initialInputAsFilePointer,
      initialInputAttachments,
    };
  }

  if (!parsed.toolCommand) {
    throw new Error(`runpane ${command} requires --agent or --tool-command.`);
  }

  return {
    command: parsed.toolCommand,
    title: parsed.title,
    initialInput,
    initialInputAsFilePointer,
    initialInputAttachments,
  };
}

/**
 * `--attach` files as absolute paths. Pane copies them beside the prompt file
 * (inside the worktree when it can), so they need `--as-file-pointer`.
 */
function resolveAttachments(parsed: ParsedArgs, command: string): string[] | undefined {
  if (!parsed.attachments?.length) return undefined;
  if (!['panes create', 'panels create', 'panels submit'].includes(command)) {
    throw new RunpaneError('ERR_ATTACH_UNSUPPORTED', `--attach is not supported by runpane ${command}. Nothing was sent.`, 'Use --attach with panes create, panels create or panels submit.');
  }
  if (!parsed.asFilePointer) {
    throw new RunpaneError('ERR_ATTACH_NEEDS_FILE_POINTER', `--attach needs --as-file-pointer: Pane lists the copied files beside the prompt file. Nothing was sent.`, `Add --as-file-pointer to runpane ${command}.`);
  }
  return parsed.attachments.map((file) => {
    const absolute = path.resolve(file);
    if (!fs.statSync(absolute, { throwIfNoEntry: false })?.isFile()) {
      throw new RunpaneError('ERR_ATTACH_NOT_FOUND', `--attach ${file}: no such file. Nothing was sent.`, 'Pass an existing file path, then retry.');
    }
    return absolute;
  });
}

function resolveInitialInput(parsed: ParsedArgs): string | undefined {
  if (parsed.initialInput && parsed.initialInputFile) {
    throw new Error('Use either --initial-input/--prompt or --initial-input-file/--prompt-file, not both.');
  }

  if (parsed.initialInputFile) {
    return readInputSource(parsed.initialInputFile);
  }

  return parsed.initialInput;
}

async function confirmPaneCreate(parsed: ParsedArgs, request: PaneCreateRequest): Promise<void> {
  if (parsed.dryRun || parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error('runpane panes create mutates Pane state. Rerun with --yes in non-interactive shells.');
  }

  const rl = createInterface({ input, output });
  try {
    const count = request.panes.length;
    const answer = (await rl.question(`Create ${count} Pane pane${count === 1 ? '' : 's'}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPaneAdopt(parsed: ParsedArgs, request: PaneAdoptRequest): Promise<void> {
  if (parsed.dryRun || parsed.yes) return;
  if (!isInteractiveShell()) {
    throw new Error('runpane panes adopt mutates Pane state. Rerun with --yes in non-interactive shells.');
  }
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`Adopt ${request.panes.length} existing worktree${request.panes.length === 1 ? '' : 's'}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') throw new Error('Cancelled.');
  } finally {
    rl.close();
  }
}

async function confirmPaneArchive(parsed: ParsedArgs, question: string): Promise<void> {
  if (parsed.dryRun || parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error('runpane panes archive mutates Pane state. Rerun with --yes in non-interactive shells.');
  }

  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`${question}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPanePin(parsed: ParsedArgs, request: PanePinRequest): Promise<void> {
  if (parsed.dryRun || parsed.yes) {
    return;
  }

  const command = request.pinned ? 'pin' : 'unpin';
  if (!isInteractiveShell()) {
    throw new Error(`runpane panes ${command} mutates Pane state. Rerun with --yes in non-interactive shells.`);
  }

  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`${request.pinned ? 'Pin' : 'Unpin'} pane ${request.paneId}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPaneRename(parsed: ParsedArgs, request: PaneRenameRequest): Promise<void> {
  if (parsed.dryRun || parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error('runpane panes rename mutates Pane state. Rerun with --yes in non-interactive shells.');
  }

  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`Rename pane ${request.paneId} to ${request.name}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPaneFocus(parsed: ParsedArgs, request: PaneFocusRequest): Promise<void> {
  if (parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error('runpane panes focus steals window focus and mutates Pane state. Rerun with --yes in non-interactive shells.');
  }

  const rl = createInterface({ input, output });
  try {
    const panelSuffix = request.panelId ? ` (panel ${request.panelId})` : '';
    const answer = (await rl.question(`Focus pane ${request.paneId}${panelSuffix}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPanelOpen(parsed: ParsedArgs, request: PanelOpenRequest): Promise<void> {
  if (parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error('runpane panels open mutates Pane state. Rerun with --yes in non-interactive shells.');
  }

  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`Open ${request.url ?? request.filePath} in pane ${request.paneId}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPanelClose(parsed: ParsedArgs, request: PanelCloseRequest): Promise<void> {
  if (parsed.yes || request.dryRun) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new RunpaneError(
      'ERR_RUNPANE_CONFIRMATION_REQUIRED',
      `runpane panels close closes panel ${request.panelId} and needs confirmation, but this shell is not interactive. Nothing was closed.`,
      'Rerun with --yes, or with --dry-run to check without closing.',
    );
  }

  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`Close panel ${request.panelId}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPanelCreate(parsed: ParsedArgs, request: PanelCreateRequest): Promise<void> {
  if (parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error('runpane panels create mutates Pane state. Rerun with --yes in non-interactive shells.');
  }

  const label = request.chat ? request.chat.profile ?? request.chat.agent ?? 'chat' : request.tool && 'agent' in request.tool ? request.tool.agent : request.tool?.command;
  const kind = request.type === 'chat' ? 'chat tab' : 'terminal panel';
  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`Create a ${kind} for ${label} in pane ${request.paneId}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPanelInput(
  parsed: ParsedArgs,
  request: PanelInputRequest,
  command: 'input' | 'submit' = 'input',
): Promise<void> {
  if (parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error(`runpane panels ${command} mutates a Pane terminal. Rerun with --yes in non-interactive shells.`);
  }

  const rl = createInterface({ input, output });
  try {
    const byteCount = Buffer.byteLength(request.input, 'utf8');
    const verb = command === 'submit' ? 'Submit' : 'Send';
    const suffix = command === 'submit' ? ' plus Enter' : '';
    const answer = (await rl.question(`${verb} ${byteCount} byte${byteCount === 1 ? '' : 's'}${suffix} to panel ${request.panelId}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPanelResume(parsed: ParsedArgs): Promise<void> {
  if (parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error('runpane panels resume restarts a Pane terminal. Rerun with --yes in non-interactive shells.');
  }

  const rl = createInterface({ input, output });
  try {
    const target = parsed.panelId
      ? `panel ${parsed.panelId}`
      : parsed.sessionId ? `every stopped agent panel in Session ${parsed.sessionId}` : 'every stopped agent panel';
    const answer = (await rl.question(`Resume ${target}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function confirmPanelSubmitComposer(parsed: ParsedArgs): Promise<void> {
  if (parsed.yes) {
    return;
  }

  if (!isInteractiveShell()) {
    throw new Error('runpane panels submit-composer mutates a Pane terminal. Rerun with --yes in non-interactive shells.');
  }

  const rl = createInterface({ input, output });
  try {
    const answer = (await rl.question(`Submit composer in panel ${parsed.panelId}? [y/N] `)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      throw new Error('Cancelled.');
    }
  } finally {
    rl.close();
  }
}

async function askAgentChoice(): Promise<RunpaneAgent> {
  const agents = RUNPANE_CONTRACT.enums.agents;
  const rl = createInterface({ input, output });
  try {
    console.log('Choose an agent:');
    agents.forEach((agent, index) => {
      const template = RUNPANE_CONTRACT.agents.entries[agent];
      console.log(`${index + 1}) ${template.title}`);
    });

    while (true) {
      const answer = (await rl.question('Agent [1]: ')).trim().toLowerCase();
      if (answer === '') {
        return agents[0];
      }
      const byIndex = Number(answer);
      if (Number.isInteger(byIndex) && byIndex >= 1 && byIndex <= agents.length) {
        return agents[byIndex - 1];
      }
      try {
        return decodeBoundary(answer, agentSchema);
      } catch {
        // Keep prompting until the user chooses a supported agent.
      }
      console.log(`Choose one of: ${agents.join(', ')}`);
    }
  } finally {
    rl.close();
  }
}

function readInputSource(source: string): string {
  if (source === '-') {
    return fs.readFileSync(0, 'utf8');
  }
  return fs.readFileSync(source, 'utf8');
}

function stripUtf8Bom(value: string): string {
  return value.replace(/^\uFEFF+/, '');
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- The CLI JSON output boundary serializes command results without interpreting their fields.
function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function workspaceLabel(kind: WorkspaceEntryKind): string {
  const labels = {
    'agent.ready': 'READY',
    'agent.busy': 'BUSY',
    'agent.blocked': 'BLOCKED',
    'agent.unknown': 'UNKNOWN',
    'agent.idle': 'IDLE',
    'pane.created': 'NEW',
    'pane.gone': 'GONE',
    'panel.exited': 'EXIT',
    'panel.stopped': 'STOPPED',
    'panel.paused': 'PAUSED',
    'panel.unpaused': 'UNPAUSED',
    'pane.associated': 'JOINED',
    'pane.detached': 'LEFT',
    'pr.conflicted': 'PR CONFLICTED',
    'pr.checks': 'PR CHECKS',
    'pr.merged': 'PR MERGED',
    'pr.closed': 'PR.CLOSED',
    'pr.head': 'PR.HEAD',
    'pr.base_changed': 'PR.BASE_CHANGED',
    'pr.base_deleted': 'PR.BASE_DELETED',
    'pr.review': 'PR.REVIEW',
    'pr.comment': 'PR.COMMENT',
    'pr.stopped': 'PR.STOPPED',
    'github.unavailable': 'GITHUB.UNAVAILABLE',
    'github.recovered': 'GITHUB.RECOVERED',
    'agent.report': 'REPORT',
    'agent.report.missing': 'MISSING REPORT',
    'item.created': 'ITEM',
    'item.answered': 'ANSWERED',
    'session.created': 'SESSION NEW',
    'session.archived': 'SESSION ARCHIVED',
    'orchestrator.turn_ended': 'TURN ENDED',
  } satisfies Record<WorkspaceEntryKind, string>;
  return labels[kind];
}

function printRepoAddResult(result: RepoAddResult): void {
  if (result.dryRun && result.preview) {
    if (result.preview.alreadyExists) {
      console.log(`Repo already exists: ${result.preview.name}\t${result.preview.path}`);
      return;
    }
    console.log(`Would add Pane repo ${result.preview.name}\t${result.preview.path}`);
    return;
  }

  if (result.repo) {
    const action = result.created ? 'Added Pane repo' : 'Repo already exists';
    console.log(`${action}: ${result.repo.id}\t${result.repo.name}\t${result.repo.path}`);
    return;
  }

  console.log('Repo add completed.');
}

function printPaneListResult(result: PaneListResult): void {
  if (result.panes.length === 0) {
    console.log('No Pane sessions found.');
    return;
  }

  for (const pane of result.panes) {
    const repo = pane.repoName ? ` ${pane.repoName}` : '';
    const pinned = pane.pinned ? ' pinned' : '';
    const paused = pane.paused ? ' paused' : '';
    console.log(`${pane.id}\t${pane.name}\t${pane.status}${pinned}${paused}\t${pane.panelCount} panels\t${pane.worktreePath}${repo}`);
  }
}

function printPaneCostResult(result: PaneCostResult): void {
  for (const pane of result.panes) {
    console.log(`${pane.paneId}\t${pane.paneName}\t${formatPaneCost(pane.uncachedCostUsd, pane.costIncomplete)} uncached\t${formatPaneCost(pane.estimatedCostUsd, pane.costIncomplete)} total\t${Math.round(pane.cacheHitRate * 100)}% hit`);
    printPaneCostModels(pane.byModel);
  }
  if (result.unattributed) {
    console.log(`Unattributed\t${formatPaneCost(result.unattributed.uncachedCostUsd, result.unattributed.costIncomplete)} uncached\t${formatPaneCost(result.unattributed.estimatedCostUsd, result.unattributed.costIncomplete)} total\t${Math.round(result.unattributed.cacheHitRate * 100)}% hit`);
    printPaneCostModels(result.unattributed.byModel);
  }
  if (result.totals) {
    console.log(`Total\t${formatPaneCost(result.totals.estimatedCostUsd, result.totals.costIncomplete)}\t${result.totals.totalTokens} tokens`);
  }
}

function formatPaneCost(costUsd: number, costIncomplete: boolean): string {
  return costIncomplete ? 'n/a' : `$${costUsd.toFixed(4)}`;
}

function printPaneCostModels(models: UsageByModelResult[]): void {
  for (const model of models) {
    const cost = model.costIncomplete ? 'n/a' : `$${model.estimatedCostUsd.toFixed(4)}`;
    console.log(`  ${model.model}\t${model.totalTokens} tokens\t${cost}`);
  }
}

function printPaneCreateResult(result: PaneCreateResult, dryRun = false, action: 'create' | 'adopt' = 'create'): void {
  for (const item of result.items) {
    if (!('error' in item)) {
      const worktree = item.worktreePath ? ` at ${item.worktreePath}` : '';
      if (dryRun) {
        console.log(`Would ${action} ${item.name ?? `pane ${item.index}`}${worktree}`);
        continue;
      }
      console.log(`Created ${item.name ?? `pane ${item.index}`}: session ${item.sessionId ?? 'unknown'} panel ${item.panelId ?? 'unknown'}${worktree}`);
      if (item.readiness) printReadiness(item.readiness, '  ');
      printInitialInputDelivery(item.initialInput, '  ');
      if (item.association) {
        const where = item.association.machine ? ` from ${item.association.machine}` : '';
        console.log(item.association.ok
          ? `  Associated with Session ${item.association.sessionId}${where}${item.association.error ? `. ${item.association.error}` : ''}`
          : `  Not associated with Session ${item.association.sessionId}: ${item.association.error ?? 'unknown error'}`);
        if (item.association.next) console.log(`  Next: ${item.association.next}`);
      }
      printPromptNotes(item, '  ');
      if (item.base?.notice) {
        console.log(`  ! ${item.base.notice}`);
      }
      if (item.setupQueue) {
        console.log(`  ${item.setupQueue.message}`);
      }
      if (item.setupPending) {
        console.log(`  ${item.setupPending.message}`);
      }
      if (item.nextCommand) {
        console.log(`  Next: ${item.nextCommand}`);
      }
      continue;
    }
    console.error(`Failed ${item.name ?? `pane ${item.index}`}: ${item.error.message}`);
  }
}

function printPaneArchiveResult(result: PaneArchiveResult): void {
  if ('dryRun' in result) {
    const action = result.wouldArchive ? 'Would archive' : 'Would refuse to archive';
    console.log(`${action} pane ${result.paneId}${result.forced ? ' (forced)' : ''}.`);
    if (result.blocked) {
      console.log(`Safety: ${result.blocked.message}`);
    }
    printArchiveCommitEvidence(result.safetyCheck);
    if (result.scratch) console.log(describeScratch(result.scratch));
    return;
  }
  if (!('archived' in result)) {
    console.error(`Refused to archive pane ${result.paneId}: ${result.blocked.message}`);
    printArchiveCommitEvidence(result.blocked.safetyCheck, console.error);
    console.error(`Next: ${result.nextCommand}`);
    return;
  }

  const trash = result.trashDeletion === 'pending' ? ' (files are still being deleted in the background)' : '';
  if (result.worktreeCleanup === 'failed') {
    const left = result.remainingPath ? `its worktree folder was not removed: ${result.remainingPath} is still on disk` : 'its cleanup did not finish';
    console.error(`Archived pane ${result.paneId}${result.forced ? ' (forced)' : ''}, but ${left}.`);
    if (result.cleanupError) console.error(result.cleanupError);
    console.error("Next: open the archive icon at the bottom of Pane's sidebar and choose Retry cleanup on the Pane's row.");
  } else {
    console.log(`Archived pane ${result.paneId}${result.forced ? ' (forced)' : ''}. Worktree cleanup: ${result.worktreeCleanup}${trash}.`);
  }
  printArchiveSkipReason(result.safetyCheck);
  if (result.safetyCheck.mergedViaPr) {
    console.log(`Merged via PR #${result.safetyCheck.mergedViaPr.number} (head ${result.safetyCheck.mergedViaPr.headOid}).`);
  }
}

function printPaneArchiveBulkResult(result: PaneArchiveBulkResult): void {
  const verb = result.dryRun ? 'Would archive' : 'Archived';
  console.log(`${verb} ${result.archived} Pane(s) in Session ${result.sessionId}; skipped ${result.skipped}; failed ${result.failed}.`);
  for (const item of result.items) {
    const label = item.name ? `${item.name} (${item.paneId})` : item.paneId;
    if (item.outcome === 'skipped') {
      console.log(`  skipped ${label}: ${item.skipped?.code ?? 'unknown'} - ${item.skipped?.message ?? ''}`);
    } else if (item.outcome === 'failed') {
      console.error(`  failed ${label}: ${item.error ?? 'unknown error'}`);
    } else {
      const merged = item.pr?.state === 'merged' ? ` PR #${item.pr.number} merged` : '';
      const trash = item.trashDeletion === 'pending' ? ', files deleting in background' : '';
      const cleanup = item.worktreeCleanup ? ` worktree ${item.worktreeCleanup}${trash}` : '';
      console.log(`  ${item.outcome} ${label}${merged}${cleanup}`);
      if (item.scratch) console.log(`    ${describeScratch(item.scratch)}`);
    }
  }
}

/** From 0.1 MB a scratch size reads in MB; below it, in KB. */
const SCRATCH_SIZE_IN_MB_FROM = 104_858;

function describeScratch(scratch: PaneScratch): string {
  const size = scratch.bytes < 1024 ? `${scratch.bytes} bytes`
    : scratch.bytes < SCRATCH_SIZE_IN_MB_FROM ? `${Math.ceil(scratch.bytes / 1024)} KB` : `${(scratch.bytes / 1_048_576).toFixed(1)} MB`;
  return scratch.deletedAt
    ? `Keeps the scratch folder ${scratch.path} (${size}) until ${scratch.deletedAt.slice(0, 10)}, then deletes it, keeping its agent logs.`
    : `Deletes the scratch folder ${scratch.path} (${size}).`;
}

function printArchiveSkipReason(
  safetyCheck: PaneArchiveSafetyCheck,
  print: (message: string) => void = console.log,
): void {
  if (!safetyCheck.reason) return;
  print(`Safety check skipped: ${safetyCheck.reason}${safetyCheck.worktreeWillRemain ? '; the worktree stays on disk' : ''}.`);
}

function printArchiveCommitEvidence(
  safetyCheck: PaneArchiveSafetyCheck,
  print: (message: string) => void = console.log,
): void {
  printArchiveSkipReason(safetyCheck, print);
  if (safetyCheck.upstream) {
    print(`Upstream: ${safetyCheck.upstream}${safetyCheck.upstreamRefreshed ? ' (refreshed)' : ''}${safetyCheck.upstreamGone ? ' (gone from the remote)' : ''}`);
  }
  if (safetyCheck.mergedViaPr) {
    print(`Merged via PR #${safetyCheck.mergedViaPr.number} (head ${safetyCheck.mergedViaPr.headOid})`);
  }
  for (const commit of safetyCheck.unpushedCommitDetails ?? []) {
    print(`Unpushed: ${commit.sha} ${commit.subject}`);
  }
  for (const agent of safetyCheck.busyAgents ?? []) {
    print(`Busy: ${agent.title} (panel ${agent.panelId}) is ${agent.state === 'working' ? 'mid-turn' : 'waiting for an answer'}`);
  }
  for (const input of safetyCheck.unsentInput ?? []) {
    print(`Unsent: ${input.title} (panel ${input.panelId}) ${input.kind === 'editor' ? 'has unsaved edits' : 'has text typed but not sent'}`);
  }
}

function printPanelCreateResult(result: PanelCreateResult): void {
  console.log(`Created panel ${result.panelId} in pane ${result.paneId}: ${result.title}${result.active ? ' active' : ' background'}`);
  if (result.readiness) printReadiness(result.readiness);
  printInitialInputDelivery(result.initialInput);
  printPromptNotes(result);
  if (result.fullAccess) console.log(`Full access: ${result.fullAccess.applied ? 'on' : 'not applied'}`);
  if (result.chat?.reason) console.log(result.chat.reason);
  if (result.nextCommand) {
    console.log(`Next: ${result.nextCommand}`);
  }
}

/** One-line status for a bulk resume item that resumed but did not become ready. */
function notReadySummary(readiness: PanelReadiness): string {
  if (readiness.blocked) return `blocked: ${readiness.blocked.message}`;
  const state = readiness.reason?.code === 'command-exited' ? 'command exited' : 'not ready';
  return readiness.reason ? `${state}: ${readiness.reason.message}` : state;
}

function printReadiness(readiness: PanelReadiness, prefix = ''): void {
  const state = readiness.ok ? 'yes'
    : readiness.blocked ? 'blocked'
    : readiness.reason?.code === 'command-exited' ? 'command exited'
    : readiness.timedOut ? 'timed out' : 'no';
  console.log(`${prefix}Ready: ${state} after ${readiness.elapsedMs}ms`);
  if (readiness.blocked) console.log(`${prefix}Blocked: ${readiness.blocked.message}`);
  if (readiness.reason) console.log(`${prefix}Why: ${readiness.reason.message}`);
}

function printInitialInputDelivery(initialInput: InitialInputDeliveryResult | undefined, prefix = ''): void {
  if (!initialInput) {
    return;
  }

  const status = initialInput.submitted
    ? 'submitted'
    : initialInput.delivered
      ? 'delivered but not verified submitted'
      : 'not delivered';
  const strategy = initialInput.sequenceName ? ` via ${initialInput.sequenceName}` : '';
  const attempts = initialInput.attempts === undefined ? '' : ` after ${initialInput.attempts} attempt${initialInput.attempts === 1 ? '' : 's'}`;
  const staged = initialInput.staged === undefined ? '' : `; staged: ${initialInput.staged ? 'yes' : 'no'}`;
  console.log(`${prefix}Initial input: ${status}${strategy}${attempts}${staged}`);
  printDelivery(initialInput.delivery, prefix);
  if (initialInput.blocked) {
    console.log(`${prefix}Initial input blocked: ${initialInput.blocked.message}`);
  }
  if (initialInput.error) {
    console.log(`${prefix}Initial input error: ${initialInput.error.message}`);
  }
}

/** Time the daemon gets to restart every panel in scope, before any readiness wait. */
const RESUME_MANY_RESTART_BUDGET_MS = 5 * 60_000;

async function runPanelsResumeMany(parsed: ParsedArgs): Promise<number> {
  const result = await invokeDaemon('runpane:panels:resume-many', [{
    sessionId: parsed.sessionId,
    allStopped: parsed.allStopped || undefined,
    waitReady: parsed.waitReady,
    readyTimeoutMs: parsed.readyTimeoutMs,
    concurrency: parsed.concurrency,
  }], panelResumeManyResultSchema, {
    paneDir: parsed.paneDir,
    // The resumed panels wait together, so the wait adds one --ready-timeout-ms however many there are.
    timeoutMs: RESUME_MANY_RESTART_BUDGET_MS + (parsed.waitReady ? parsed.readyTimeoutMs ?? 30_000 : 0),
  });

  if (parsed.json) {
    printJson(result);
  } else {
    const scope = result.scope.kind === 'session' ? `Session ${result.scope.sessionName}` : 'every Pane';
    const notReady = result.notReady > 0 ? `, ${result.notReady} not ready` : '';
    console.log(`Resumed ${result.resumed} stopped agent panel${result.resumed === 1 ? '' : 's'} in ${scope}, ${result.concurrency} at a time; ${result.alreadyRunning} already running, ${result.failed} failed${notReady}.`);
    for (const item of result.items) {
      const status = item.error
        ? `failed: ${item.error}`
        : item.readiness && !item.readiness.ok
          ? notReadySummary(item.readiness)
          : item.action ?? 'resumed';
      console.log(`${item.ok ? 'OK' : 'FAIL'} ${item.paneName} panel ${item.panelId}: ${status}`);
    }
  }
  return result.ok ? 0 : 1;
}

function printPanelResumeResult(result: PanelResumeResult): void {
  console.log(`${result.action === 'resumed' ? 'Resumed' : 'Already running:'} panel ${result.panelId} in pane ${result.paneId}. ${result.message}`);
  if (result.readiness) printReadiness(result.readiness);
  console.log(`Next: ${result.nextCommand}`);
}

/** `running`, `exited with status 2`, or why a command has no exit status. */
function describePanelCommand(command: PanelCommand): string {
  if (command.state === 'exited') return `exited with status ${command.exitCode}`;
  return command.reason ? `${command.state} (${command.reason})` : command.state;
}

function printPanelWaitResult(result: PanelWaitResult): void {
  if (result.ok) {
    console.log(`Matched ${result.condition} for panel ${result.panelId} after ${result.elapsedMs}ms.`);
  } else if (result.stopped && !result.timedOut) {
    console.log(`Panel ${result.panelId} is not running, so it cannot become ${result.condition}.`);
  } else if (result.blocked) {
    console.log(`Blocked waiting for ${result.condition} on panel ${result.panelId}: ${result.blocked.message}`);
  } else if (result.timedOut) {
    console.log(`Timed out waiting for ${result.condition} on panel ${result.panelId} after ${result.elapsedMs}ms.`);
  } else {
    console.log(`Did not match ${result.condition} for panel ${result.panelId}.`);
  }
  if (result.reason) console.log(`Why: ${result.reason.message}`);
  if (result.command) console.log(`Command: ${describePanelCommand(result.command)}`);

  const statusParts = [
    result.state.running === false ? 'stopped' : undefined,
    result.state.initialized ? 'initialized' : 'not-initialized',
    result.state.activityStatus,
    result.state.isCliReady === undefined ? undefined : result.state.isCliReady ? 'cli-ready' : 'cli-not-ready',
    result.state.agentType,
  ].filter(Boolean);
  if (statusParts.length > 0) {
    console.log(`State: ${statusParts.join(', ')}`);
  }
  if (result.nextCommand) {
    console.log(`Next: ${result.nextCommand}`);
  }
}

function printAgentDoctorResult(result: AgentDoctorResult): void {
  const repo = result.repo ? ` in ${result.repo.name}` : '';
  const environment = result.environment ? ` (${result.environment})` : '';
  console.log(`${result.agent}: ${result.available ? 'available' : 'not available'}${repo}${environment}`);
  if (result.executablePath) {
    console.log(`Path: ${result.executablePath}`);
  }
  if (result.version) {
    console.log(`Version: ${result.version}`);
  }
  for (const check of result.checks) {
    console.log(`${check.ok ? 'OK' : 'FAIL'} ${check.name}: ${check.message}`);
  }
  for (const warning of result.warnings ?? []) {
    console.log(`Warning: ${warning}`);
  }
}

function printPanelListResult(result: PanelListResult): void {
  if (result.panels.length === 0) {
    console.log(`No panels found for pane ${result.paneId}.`);
    return;
  }

  for (const panel of result.panels) {
    const marker = panel.active ? '*' : ' ';
    const initialized = panel.initialized === undefined ? '' : panel.initialized ? ' initialized' : ' not-initialized';
    const stopped = panel.paused ? ' paused' : panel.running === false ? ' stopped' : '';
    const agent = panel.agentType ? ` ${panel.agentType}` : '';
    const detection = panel.agentDetection && panel.agentDetection !== 'command' ? ` (${panel.agentDetection})` : '';
    const resume = panel.resumeId ? ` resume ${panel.resumeId}` : '';
    const state = panel.command ? ` command ${describePanelCommand(panel.command)}` : `${initialized}${stopped}`;
    console.log(`${marker} ${panel.id}\t${panel.type}\t${panel.title}${state}${agent}${detection}${resume}`);
  }
}

export function isInteractiveShell(): boolean {
  return Boolean(input.isTTY && output.isTTY && !process.env.CI);
}

function parsePaneCreateRequestPayload(value: JsonValue): PaneCreateRequest {
  const decoded = decodeBoundary(value, paneCreateRequestInputSchema);

  if (decoded.panes.length === 0) {
    throw new Error('--from-json payload must include at least one pane.');
  }
  if (decoded.noFocus === true && decoded.focus === true) {
    throw new Error('--from-json payload cannot include both noFocus and focus.');
  }

  return {
    ...decoded,
    panes: decoded.panes.map(parsePaneCreateItemPayload),
  };
}

function parsePaneCreateItemPayload(value: PaneCreateItemInput, index: number): PaneCreateItem {
  if (value.name.trim().length === 0) {
    throw new Error(`--from-json pane ${index} must include a name.`);
  }

  return {
    name: value.name,
    worktreeName: value.worktreeName,
    branch: value.branch,
    baseBranch: value.baseBranch,
    sessionPrompt: value.sessionPrompt,
    pinned: value.pinned,
    tool: parsePaneToolSpecPayload(value.tool, index),
  };
}

function parsePaneToolSpecPayload(value: PaneToolInput, index: number): PaneToolSpec {
  if (value.agent !== undefined) {
    let agent: RunpaneAgent;
    try {
      agent = decodeBoundary(value.agent, agentSchema);
    } catch {
      throw new Error(`--from-json pane ${index} includes an unsupported agent.`);
    }
    return {
      agent,
      title: value.title,
      initialInput: value.initialInput,
      initialInputAsFilePointer: value.initialInputAsFilePointer,
    };
  }

  if (value.command !== undefined && value.command.trim().length > 0) {
    let agentType: RunpaneAgent | undefined;
    try {
      agentType = value.agentType === undefined ? undefined : decodeBoundary(value.agentType, agentSchema);
    } catch {
      throw new Error(`--from-json pane ${index} includes an unsupported agentType.`);
    }
    return {
      command: value.command,
      agentType,
      title: value.title,
      initialInput: value.initialInput,
      initialInputAsFilePointer: value.initialInputAsFilePointer,
    };
  }

  throw new Error(`--from-json pane ${index} tool must include agent or command.`);
}
