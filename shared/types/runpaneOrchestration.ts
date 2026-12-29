import type { JsonValue } from '../validation/boundaryDecoder';
import type { ProjectDirectory } from './projectDirectory';
import type { ProjectEnvVar } from './projectEnvVars';
import type { NotifyChoice, NotifyCompact, NotifySubQuestion } from './notify';
import type { PanelOpener, ProjectEnvironment, TerminalAgentReport, TerminalAgentReportState, TerminalCommand, TerminalExpectedReport, TerminalPausedMark, ToolPanelType } from './panels';
import type { RunpaneAgent } from './generatedRunpaneContract';
import type { RemoteDaemonExecutableHealth } from './remoteDaemon';
import type { TerminalGraphicsProtocol } from '../constants/terminalGraphics';
import type { AgentState } from './agentStatus';
import type { ProjectLimit } from './sessionGroups';
import type { UsageByPane, UsagePaneCostSlice, UsageTotals } from './usage';
import type {
  OrchestrationSessionArchivedPanes,
  OrchestrationSessionOverview,
  OrchestrationSessionProfileReload,
  OrchestrationSessionProfileSwitch,
  OrchestrationSessionRecord,
} from './orchestrationSession';

export type RunpaneAgentId = RunpaneAgent;

export interface RunpaneSessionSelector {
  sessionId?: string;
  name?: string;
}

export interface RunpaneSessionListResult {
  ok: true;
  sessions: OrchestrationSessionRecord[];
  selectedSessionId?: string;
}

/** `sessions associate-remote`: a Pane on another saved machine joined this computer's Session. */
export interface RunpaneRemoteAssociationResult {
  ok: true;
  session: OrchestrationSessionRecord;
  machine: { id: string; label: string };
  /** Set when that machine's Pane can't send this Pane's reports here yet. */
  warning?: { code: string; message: string; next: string };
}

export interface RunpaneSessionResult {
  ok: true;
  session: OrchestrationSessionRecord;
  panelId?: string;
  internalSessionId?: string;
  /** On `sessions update` with `archived: true`: what happened to each associated Pane. */
  panes?: OrchestrationSessionArchivedPanes;
}

/** `runpane sessions switch-profile` (T-171): what the switch did, and `previous` to switch back to. */
export interface RunpaneSessionProfileSwitchResult extends OrchestrationSessionProfileSwitch {
  ok: true;
}

/** `runpane sessions reload-profile` (T-171). */
export interface RunpaneSessionProfileReloadResult extends OrchestrationSessionProfileReload {
  ok: true;
}

export interface RunpaneSessionOverviewResult extends OrchestrationSessionOverview {
  ok: true;
  /** Named locks scoped to this Session or held by one of its Panes. */
  locks: RunpaneLockRecord[];
}

/**
 * Who holds a named lock. A Pane owner is the calling Pane and, usually, its
 * panel; an external owner is a caller outside any Pane, identified by the
 * `--note` text it acquired with.
 */
export interface RunpaneLockOwner {
  kind: 'pane' | 'external';
  paneId?: string;
  panelId?: string;
  label?: string;
}

export interface RunpaneLockRecord {
  name: string;
  /** `session` when the owner Pane belonged to a Session at acquire time; otherwise `global`. */
  scope: 'session' | 'global';
  sessionId?: string;
  owner: RunpaneLockOwner;
  note?: string;
  acquiredAt: string;
  expiresAt: string;
  ttlMs: number;
}

export interface RunpaneLockOwnerInput {
  paneId?: string;
  panelId?: string;
  label?: string;
}

export interface RunpaneLockAcquireRequest {
  name: string;
  ttlMs: number;
  /** Block in the daemon for up to this long (clamped per call) while another owner holds the lock. */
  waitMs?: number;
  note?: string;
  owner: RunpaneLockOwnerInput;
}

export type RunpaneLockAcquireResult =
  | {
      ok: true;
      acquired: true;
      renewed: boolean;
      waitedMs: number;
      lock: RunpaneLockRecord;
    }
  | {
      ok: false;
      acquired: false;
      /** True when the call waited its whole wait window without the lock coming free. */
      timedOut: boolean;
      waitedMs: number;
      heldBy: RunpaneLockOwner;
      expiresAt: string;
      lock: RunpaneLockRecord;
    };

export interface RunpaneLockReleaseRequest {
  name: string;
  force?: boolean;
  /** Session selector (id or exact name) to release a Session-scoped lock from outside that Session. */
  sessionId?: string;
  owner: RunpaneLockOwnerInput;
}

export type RunpaneLockReleaseResult =
  | {
      ok: true;
      released: boolean;
      forced: boolean;
      lock?: RunpaneLockRecord;
    }
  | {
      ok: false;
      released: false;
      reason: 'not-owner';
      heldBy: RunpaneLockOwner;
      expiresAt: string;
      lock: RunpaneLockRecord;
    };

export interface RunpaneLockListRequest {
  /** Session selector (id or exact name); limits the list to that Session's locks. */
  sessionId?: string;
}

export interface RunpaneLockListResult {
  ok: true;
  locks: RunpaneLockRecord[];
}

export type RunpaneWorkspaceEntryKind =
  | 'agent.ready'
  | 'agent.busy'
  | 'agent.blocked'
  | 'agent.unknown'
  | 'agent.idle'
  | 'pane.created'
  | 'pane.gone'
  | 'panel.exited'
  /**
   * An agent panel whose terminal process is not running (for example after a Pane restart).
   * Opt-in like the Session kinds; other consumers get `agent.unknown` with `running: false`.
   */
  | 'panel.stopped'
  /** Pause stopped the panel; it stays stopped until someone resumes it. Opt-in like `panel.stopped`. */
  | 'panel.paused'
  /** An explicit resume cleared the panel's pause; its agent restarts and reports ready as usual. Opt-in. */
  | 'panel.unpaused'
  /** A worker report, delivered only when explicitly requested in kinds. */
  | 'agent.report'
  | 'agent.progress'
  /**
   * A panel sent work with `--expect-report` went ready or exited without running `runpane report`.
   * Delivered only when explicitly requested in kinds.
   */
  | 'agent.report.missing'
  /** The Pane joined a Session (`sessions associate`). */
  | 'pane.associated'
  /** The Pane left a Session (`sessions detach`). */
  | 'pane.detached'
  /** A watched open PR became conflicting with its base. */
  | 'pr.conflicted'
  /** A watched PR has a new failed check or complete passing checks for its head commit. */
  | 'pr.checks'
  /** A watched PR was merged. */
  | 'pr.merged'
  | 'pr.closed'
  | 'pr.head'
  /** A watched PR's base branch was retargeted (by a person, or by GitHub after its old base merged and was deleted). */
  | 'pr.base_changed'
  /** A watched PR's base branch no longer exists; GitHub may close the PR. */
  | 'pr.base_deleted'
  | 'pr.review'
  | 'pr.comment'
  | 'pr.stopped'
  | 'github.unavailable'
  | 'github.recovered';

/** The PR a `pr.*` entry reports on. */
export interface RunpaneWorkspacePullRequest {
  number: number;
  url: string;
  headOid: string;
}

export interface RunpaneWorkspaceEntry {
  gen: number;
  at: string;
  kind: RunpaneWorkspaceEntryKind;
  paneId: string;
  paneName: string;
  repoId?: number;
  repoName?: string;
  worktreePath?: string;
  panelId?: string;
  panelTitle?: string;
  agentType?: string;
  from?: AgentState;
  to?: AgentState;
  source: 'agent' | 'exit' | 'session' | 'github';
  reason?: string | null;
  settledMs?: number;
  /** On `agent.ready`: the agent showed itself working since its last idle, not only output. */
  worked?: true;
  idleMs?: number;
  idleCount?: number;
  heldInput?: string;
  heldInputPresent?: boolean;
  exitCode?: number;
  /** Set on baseline agent entries: whether the panel's terminal process is live. */
  running?: boolean;
  baseline?: true;
  /**
   * Set on the baseline entries a wait delivers after a reset. A replayed entry restates current
   * state; it is never a new transition, so a replayed `agent.ready` is not READY.
   */
  replay?: true;
  changedWhileAway?: boolean;
  /** Named Session of a `pane.associated` or `pane.detached` entry. */
  sessionId?: string;
  sessionName?: string;
  /** PR of a `pr.conflicted`, `pr.checks`, or `pr.merged` entry. */
  pr?: RunpaneWorkspacePullRequest;
  /** Base branch of a `pr.base_changed` (old → new) or `pr.base_deleted` (`to` is the PR's current base name) entry. */
  base?: { from: string; to: string };
  /** Settled result of a `pr.checks` entry. */
  checks?: 'passed' | 'failed';
  /** Up to five failing check names of a failed `pr.checks` entry. */
  failingChecks?: string[];
  panels?: RunpaneWorkspacePanelSummary[];
  /** The report of an `agent.report` entry; its summary is cut to 2,000 characters (the panel keeps up to 16,000). */
  report?: TerminalAgentReport;
  progress?: string;
  /**
   * What an `agent.report.missing` entry's agent said last, up to 2,000 characters: its last reply
   * from the transcript, or else the last lines on its screen (`lastOutputSource`).
   */
  lastOutput?: string;
  lastOutputSource?: 'transcript' | 'screen';
  /** When the report an `agent.report.missing` entry is about was asked for. */
  expectedSince?: string;
  /** The screen lines of the prompt an `agent.blocked` entry's agent is waiting on (at most 20). */
  screenLines?: string[];
  /**
   * Set on an entry a remote Session member's machine sent: that saved machine, and the entry's
   * journal epoch and generation there, so each one is recorded once.
   */
  machine?: RunpaneWorkspaceEntryMachine;
}

export interface RunpaneWorkspaceEntryMachine {
  id: string;
  label: string;
  epoch: string;
  gen: number;
}

export interface RunpaneWorkspacePanelSummary {
  panelId: string;
  title: string;
  agentType?: string;
  agentState?: AgentState;
  running?: boolean;
}

export interface RunpaneWorkspaceWaitRequest {
  since?: number;
  /** Expected journal epoch for a numeric cursor; mismatch requires resynchronization. */
  epoch?: string;
  as?: string;
  /**
   * The watcher's own token for `as`, kept across its retries and reconnects. A request with the
   * same owner replaces the earlier wait quietly; any other request supersedes it. Requires `as`.
   */
  owner?: string;
  from?: 'now' | 'earliest';
  timeoutMs?: number;
  limit?: number;
  kinds?: RunpaneWorkspaceEntryKind[];
  paneIds?: string[];
  /**
   * Named Session id or exact name. Limits the wait to the Session's associated Panes, resolved
   * on every read, and implies `pane.associated`/`pane.detached` entries. Cannot be combined with
   * `paneIds`.
   */
  session?: string;
  excludePaneIds?: string[];
  repo?: RunpaneRepoSelector;
  nameContains?: string;
  agentsOnly?: boolean;
  ackNow?: boolean;
  includeHeldInput?: boolean;
  includeHeldInputPresence?: boolean;
  idleAfterMs?: number;
  idleWindowStartMs?: number;
  /** Opt-in cadence shaping; each requires a named consumer (`as`). */
  settleMs?: number;
  blockedSettleMs?: number;
  minIntervalMs?: number;
  idleBackoff?: boolean;
}

export type RunpaneWorkspaceResetReason =
  | 'first-use'
  | 'epoch-changed'
  | 'cursor-truncated'
  | 'unknown-consumer';

export interface RunpaneWorkspaceWaitResult {
  activityGeneration?: number;
  ok: true;
  epoch: string;
  generation: number;
  entries: RunpaneWorkspaceEntry[];
  timedOut: boolean;
  dropped?: number;
  reset?: { reason: RunpaneWorkspaceResetReason };
  /** The Session a `session` request resolved to; its absence tells a client the daemon ignored `session`. */
  session?: { id: string; name: string };
  nextCommand: string;
}

export interface RunpaneWorkspaceStateResult {
  ok: true;
  epoch: string;
  generation: number;
  entries: RunpaneWorkspaceEntry[];
}

export type RunpaneRepoSelector =
  | string
  | { id: number }
  | { path: string }
  | { name: string }
  | { active: true };

export interface RunpaneRepoSummary {
  id: number;
  name: string;
  path: string;
  active: boolean;
  environment?: ProjectEnvironment;
  sessionCount: number;
}

export interface RunpaneRepoListResult {
  ok: true;
  repos: RunpaneRepoSummary[];
}

/**
 * What this Pane's daemon supports beyond its channel list, so a newer runpane can tell an older
 * Pane apart before relying on a field an older one would drop. `resume-on-create`: panes create,
 * panels create and sessions create honour `resume`, launching the agent's own resume for that id
 * and recording it as the tab's conversation. `session-move`: this Pane can receive a whole Session
 * from another of the owner's machines (the `runpane:move:` calls, docs/SESSIONS.md).
 * `session-move-linked`: it takes those calls from a computer linked with full access too.
 * `chat-settings`: panels create applies a chat tab's `fullAccess`, `mode`, `model` and `effort`
 * before the first prompt; runpane refuses those flags for a Pane without it.
 */
export const RUNPANE_DAEMON_FEATURES = ['resume-on-create', 'session-move', 'chat-settings', 'file-versions', 'session-move-linked', 'trigger-stops'] as const;

export interface RunpaneDoctorResult {
  ok: true;
  app: {
    version: string;
    isPackaged: boolean;
    platform: string;
    electronVersion?: string;
    nodeVersion?: string;
  };
  daemon: {
    channels: string[];
    /** See RUNPANE_DAEMON_FEATURES. */
    features: string[];
    executableHealth: RemoteDaemonExecutableHealth;
  };
  repos: {
    count: number;
    active?: RunpaneRepoSummary;
  };
  terminal: {
    /** Inline image protocols a Pane terminal decodes and draws. */
    graphicsProtocols: readonly TerminalGraphicsProtocol[];
    /** Whether the terminal answers CSI 14 t / 16 t / 18 t size queries. */
    sizeReports: boolean;
    imageLimits: {
      storageLimitMb: number;
      pixelLimit: number;
    };
  };
  agentContext: {
    recommendedFirstCommands: string[];
  };
}

export interface RunpaneRepoAddRequest {
  path: string;
  name?: string;
  dryRun?: boolean;
}

export interface RunpaneRepoRenameRequest {
  repo: string;
  name: string;
}

export interface RunpaneRepoRenameResult {
  ok: true;
  repo: RunpaneRepoSummary;
}

export interface RunpaneRepoAddPreview {
  name: string;
  path: string;
  alreadyExists: boolean;
  wouldCreate: boolean;
  environment?: ProjectEnvironment;
}

export interface RunpaneRepoAddResult {
  ok: true;
  created: boolean;
  dryRun?: boolean;
  repo?: RunpaneRepoSummary;
  preview?: RunpaneRepoAddPreview;
}

/** A script Pane runs, and where it comes from. */
export interface RunpaneRepoScriptSource {
  command: string;
  /** `Project Settings`, or the config file it was read from (`pane.json`, `conductor.json`, ...). */
  source: string;
}

export interface RunpaneRepoScriptSetting {
  /** Saved in Project Settings; null when unset. */
  value: string | null;
  /** What the repo's config file supplies when no value is saved. */
  fallback: RunpaneRepoScriptSource | null;
  /** What Pane runs: the saved value when set, otherwise the fallback. */
  effective: RunpaneRepoScriptSource | null;
}

/** A saved repo's Project Settings, as the settings dialog shows them. */
export interface RunpaneRepoSettings {
  name: string;
  path: string;
  /** The branch checked out in the repo; detected, not a setting. */
  currentBranch: string | null;
  worktreeFolder: string | null;
  openIdeCommand: string | null;
  systemPrompt: string | null;
  /** The config file the script fallbacks come from, read at the repo root. */
  configFile: string | null;
  buildScript: RunpaneRepoScriptSetting;
  runScript: RunpaneRepoScriptSetting;
  archiveScript: RunpaneRepoScriptSetting;
  extraDirectories: ProjectDirectory[];
  /** Project environment variables: plain values in full, keychain items and Pane secrets as references only. */
  envVars: ProjectEnvVar[];
}

/** Adds or replaces variables by key, then removes the named ones. Pane secret values are set with `runpane secrets`, never here. */
export interface RunpaneRepoEnvVarsUpdate {
  set?: ProjectEnvVar[];
  remove?: string[];
}

/** The settings `repos update` changes. A null or empty value clears the setting; `name` cannot be cleared. */
export interface RunpaneRepoSettingsUpdate {
  name?: string;
  buildScript?: string | null;
  runScript?: string | null;
  archiveScript?: string | null;
  worktreeFolder?: string | null;
  openIdeCommand?: string | null;
  systemPrompt?: string | null;
  extraDirectories?: ProjectDirectory[];
  envVars?: RunpaneRepoEnvVarsUpdate;
}

export type RunpaneRepoSettingField = keyof RunpaneRepoSettingsUpdate;
/** The settings stored as one nullable text column each. */
export type RunpaneRepoTextSettingField = Exclude<RunpaneRepoSettingField, 'envVars' | 'extraDirectories'>;

export interface RunpaneRepoGetRequest {
  repo?: RunpaneRepoSelector;
}

export interface RunpaneRepoGetResult {
  ok: true;
  repo: RunpaneRepoSummary;
  settings: RunpaneRepoSettings;
}

export interface RunpaneRepoUpdateRequest {
  repo: RunpaneRepoSelector;
  settings: RunpaneRepoSettingsUpdate;
  dryRun?: boolean;
}

export interface RunpaneRepoUpdateResult {
  ok: true;
  dryRun?: true;
  /** The settings whose saved value differs from before. */
  changed: RunpaneRepoSettingField[];
  repo: RunpaneRepoSummary;
  settings: RunpaneRepoSettings;
}

export interface RunpaneAgentToolSpec {
  agent: RunpaneAgentId;
  title?: string;
  initialInput?: string;
  /** Write initialInput to a prompt file and send `Read and follow <path>` instead (`--as-file-pointer`). */
  initialInputAsFilePointer?: boolean;
  /** Absolute paths copied beside the prompt file and listed in the pointer line (`--attach`). */
  initialInputAttachments?: string[];
}

export interface RunpaneCommandToolSpec {
  command: string;
  /** The agent this command runs (a wrapper such as `agent-farm run`); set by `--agent` with `--tool-command`. */
  agentType?: RunpaneAgentId;
  title?: string;
  initialInput?: string;
  /** Write initialInput to a prompt file and send `Read and follow <path>` instead (`--as-file-pointer`). */
  initialInputAsFilePointer?: boolean;
  /** Absolute paths copied beside the prompt file and listed in the pointer line (`--attach`). */
  initialInputAttachments?: string[];
}

export type RunpaneToolSpec = RunpaneAgentToolSpec | RunpaneCommandToolSpec;

export interface RunpanePaneCreateItem {
  name: string;
  worktreeName?: string;
  /** Exact new branch name for the Pane's worktree; defaults to the worktree name. */
  branch?: string;
  /** `runpane start`: `branch` exists without a worktree, and the Pane's worktree is made on it. */
  existingBranch?: boolean;
  baseBranch?: string;
  sessionPrompt?: string;
  pinned?: boolean;
  tool: RunpaneToolSpec;
  /**
   * A native agent session id to resume, as `panes adopt --resume`: Pane launches the agent's own
   * resume for this id and records it as the tab's id, so a restart resumes the same conversation.
   */
  resume?: string;
  /** The tab a handoff came from: the new Pane's agent takes over its worker name. */
  replacesPanelId?: string;
}

export interface RunpanePaneCreateRequest {
  repo: RunpaneRepoSelector;
  panes: RunpanePaneCreateItem[];
  dryRun?: boolean;
  timeoutMs?: number;
  waitReady?: boolean;
  /** `runpane start`: wait for a setup that is in line too, up to timeoutMs, instead of returning its place. */
  waitSetup?: boolean;
  readyTimeoutMs?: number;
  concurrency?: number;
  noFocus?: boolean;
  focus?: boolean;
  source?: RunpanePanelCreateSource;
  /** The calling tab ($PANE_PANEL_ID), recorded as the opener of the tabs this creates. */
  callerPanelId?: string;
  /** Session to associate each new Pane with (the calling orchestrator's PANE_ORCHESTRATION_SESSION_ID). */
  associateSession?: string;
  /** Without associateSession, Pane joins new Panes to the Session the caller's Pane belongs to; true skips that. */
  noAssociate?: boolean;
  /** From another computer: the only projects the caller's Session Group opens new Panes in. */
  projectLimit?: ProjectLimit;
  /** The sender waits for a `runpane report`: journal `agent.report.missing` if the agent goes ready or exits without one. */
  expectReport?: boolean;
}

export interface RunpanePaneAdoptItem {
  path: string;
  name: string;
  baseBranch?: string;
  folder?: string;
  pinned?: boolean;
  tool: RunpaneToolSpec;
  resume?: string;
  launch?: boolean;
}

export interface RunpanePaneAdoptRequest {
  repo: RunpaneRepoSelector;
  panes: RunpanePaneAdoptItem[];
  dryRun?: boolean;
  waitReady?: boolean;
  readyTimeoutMs?: number;
  noFocus?: boolean;
  focus?: boolean;
  source?: RunpanePanelCreateSource;
  /** The calling tab ($PANE_PANEL_ID); its open Session is the one adopted Panes join. */
  callerPanelId?: string;
  associateSession?: string;
  /** Without associateSession, Pane joins adopted Panes to the caller's Session; true skips that. */
  noAssociate?: boolean;
  /** As `RunpanePaneCreateRequest.projectLimit`. */
  projectLimit?: ProjectLimit;
}

export type RunpanePaneAdoptResult = RunpanePaneCreateResult;

export interface RunpaneErrorPayload {
  message: string;
  code?: string;
}

export type RunpanePanelActivityStatus = 'active' | 'idle';
/** Rolled-up agent state for a Pane: the most urgent state of its live agent panels. */
export type RunpanePaneAgentState = 'ready' | 'working' | 'blocked' | 'none';
export type RunpaneAgentDetection = 'declared' | 'command' | 'process' | 'screen';
export type RunpanePanelScreenSource = 'alternateScreen' | 'scrollback' | 'persistedOutput' | 'empty' | 'acpTranscript';
export type RunpanePanelWaitCondition = 'initialized' | 'ready' | 'idle' | 'text' | 'exit';
export type RunpanePanelBlockerKind =
  | 'first-run-dialog'
  | 'codex-update'
  | 'agent-prompt'
  | 'submission_unverified'
  | 'composer-unknown'
  | 'unknown';

export interface RunpanePanelStateSummary {
  initialized: boolean;
  /** Whether the panel's terminal process is live. A stopped panel can be restarted with `panels resume`. */
  running: boolean;
  isAlternateScreen?: boolean;
  /** @deprecated Derived from the authoritative agent status for wire compatibility. */
  activityStatus?: RunpanePanelActivityStatus;
  isCliReady?: boolean;
  isCliPanel?: boolean;
  agentType?: RunpaneAgentId;
  lastActivity?: string;
}

/** A `runpane run` tab's command and how it stands. */
export interface RunpaneCommandState {
  state: 'running' | NonNullable<TerminalCommand['outcome']>;
  /** With `exited`: the command's own status; a signal counts as 128 plus its number. */
  exitCode?: number;
  signal?: number;
  startedAt?: string;
  finishedAt?: string;
  /** Why it has no exit status, when it ended without one. */
  reason?: string;
}

/** `runpane run`: start a command in a new tab. Waiting for it is `panels wait --for exit`. */
export interface RunpanePanelRunRequest {
  paneId: string;
  command: string;
  title?: string;
  /** Show the tab; without it the tab opens in the background. */
  focus?: boolean;
  source?: RunpanePanelCreateSource;
  callerPanelId?: string;
}

export interface RunpanePanelRunResult {
  ok: boolean;
  paneId: string;
  panelId: string;
  title: string;
  command: RunpaneCommandState;
  nextCommand: string;
}

export interface RunpanePanelBlockedState {
  kind: RunpanePanelBlockerKind;
  message: string;
  suggestedCommand?: string;
}

/**
 * Why a `ready` wait on a launched command has not matched: the command has
 * shown no supported agent yet, the agent is up but its input box is not, or
 * the command exited back to the shell.
 */
export type RunpaneReadinessReasonCode = 'no-agent-detected' | 'agent-not-ready' | 'command-exited';

export interface RunpaneReadinessReason {
  code: RunpaneReadinessReasonCode;
  message: string;
}

export interface RunpanePaneReadiness {
  ok: boolean;
  condition: RunpanePanelWaitCondition;
  matched: boolean;
  timedOut: boolean;
  elapsedMs: number;
  state: RunpanePanelStateSummary;
  blocked?: RunpanePanelBlockedState;
  reason?: RunpaneReadinessReason;
  nextCommand?: string;
}

export interface RunpaneInitialInputDeliveryResult {
  delivered: boolean;
  submitted: boolean;
  inputBytes: number;
  strategy?: 'codex-ctrl-enter' | 'enter' | 'tab' | 'argument';
  sequenceName?: 'codex-ctrl-enter-cr' | 'enter-cr' | 'tab' | 'argument';
  verifiedSubmitted?: boolean;
  verification?: RunpanePanelVerification;
  delivery?: RunpaneDelivery;
  staged?: boolean;
  attempts?: number;
  sentAt?: string;
  blocked?: RunpanePanelBlockedState;
  error?: RunpaneErrorPayload;
  nextCommand?: string;
}

/** A leading character Claude Code gives a meaning of its own; Pane sends the text unchanged. */
export type RunpanePromptWarningCode =
  | 'leading-bang-runs-shell'
  | 'leading-hash-memory'
  | 'leading-slash-command'
  | 'leading-at-mention';

export interface RunpanePromptWarning {
  code: RunpanePromptWarningCode;
  message: string;
}

/**
 * How Pane brought a remote-tracking base up to date before creating the
 * worktree: `fetched` ran `git fetch` for it, `recent` reused a fetch from the
 * last few seconds, `skipped` means the base is not a remote-tracking branch,
 * and `failed` means the Pane started from the local ref (see `notice`).
 */
export type RunpaneBaseRefreshStatus = 'fetched' | 'recent' | 'skipped' | 'failed';

/** The base a new worktree Pane started from. */
export interface RunpanePaneBase {
  /** The ref the worktree was created from, such as `origin/main`. */
  ref: string;
  /** The commit the Pane started on. */
  commit?: string;
  refresh: RunpaneBaseRefreshStatus;
  /** Set when `refresh` is `failed`: what happened, what it means and the next step. */
  notice?: string;
}

export interface RunpanePaneCreateSuccessItem {
  ok: boolean;
  index: number;
  name: string;
  pinned: boolean;
  sessionId?: string;
  paneId?: string;
  panelId?: string;
  worktreePath?: string;
  nextCommand?: string;
  tool?: {
    title: string;
    command: string;
    agent?: RunpaneAgentId;
  };
  active?: boolean;
  focused?: boolean;
  readiness?: RunpanePaneReadiness;
  initialInput?: RunpaneInitialInputDeliveryResult;
  /** The prompt file Pane wrote for `--as-file-pointer`. */
  promptFile?: string;
  /** Copies of the `--attach` files beside the prompt file. */
  attachments?: string[];
  warnings?: RunpanePromptWarning[];
  association?: RunpanePaneAssociationOutcome;
  /** The report Pane now waits for (`expectReport`); absent when no agent panel was created. */
  expectedReport?: TerminalExpectedReport;
  /** Set when the Pane's setup waits for a slot; its agent starts after setup, so there is no panel yet. */
  setupQueue?: { position: number; message: string };
  /** Set when setup (dependency install, build script) outlasts the create timeout; its agent starts after setup, so there is no panel yet. */
  setupPending?: { message: string };
  /** The agent's tab opens later, by itself: don't start another agent for this work. */
  agentTab?: 'pending';
  /** Set for a Pane with its own worktree: the base it started from and whether that base was refreshed. */
  base?: RunpanePaneBase;
}

/** Automatic Session association for a created or adopted Pane; failure never undoes the Pane. */
export interface RunpanePaneAssociationOutcome {
  sessionId: string;
  ok: boolean;
  error?: string;
}

export interface RunpanePaneCreateFailureItem {
  ok: false;
  index: number;
  name?: string;
  sessionId?: string;
  paneId?: string;
  worktreePath?: string;
  /** Creating the Pane outlasted the wait and goes on: the Pane and its agent's tab still come, so don't create it again. */
  agentTab?: 'pending';
  error: RunpaneErrorPayload;
}

export type RunpanePaneCreateResultItem =
  | RunpanePaneCreateSuccessItem
  | RunpanePaneCreateFailureItem;

export interface RunpanePaneCreateResult {
  /** Epoch of the pre-dispatch journal position. */
  epoch?: string;
  ok: boolean;
  generation?: number;
  repo: RunpaneRepoSummary;
  items: RunpanePaneCreateResultItem[];
}

export interface RunpanePaneSummary {
  id: string;
  paneId: string;
  name: string;
  /** `running` while any terminal panel is live; otherwise the stored lifecycle status. */
  status: string;
  agentStatus: RunpanePanelActivityStatus;
  agentState: RunpanePaneAgentState;
  worktreePath: string;
  repoId: number;
  repoName?: string;
  panelCount: number;
  pinned: boolean;
  createdAt?: string;
  lastActivity?: string;
  /** When the Pane was last used: the latest terminal output or input in its tabs, or the last time the person selected it. */
  inactiveSince: string;
  /** Set while every terminal tab of the Pane is paused: the latest tab's pause mark. */
  paused?: TerminalPausedMark;
  archived?: boolean;
  ownership: 'pane' | 'external';
}

export interface RunpanePaneListRequest {
  repo?: RunpaneRepoSelector;
}

/** A Pane creation that outlasted its caller's wait: `pending` until the Pane exists, `failed` when it ended without one. */
export interface RunpaneLateCreation {
  name: string;
  repoId: number;
  state: 'pending' | 'failed';
  /** Why it failed. */
  reason?: string;
}

export interface RunpanePaneListResult {
  ok: true;
  repo?: RunpaneRepoSummary;
  panes: RunpanePaneSummary[];
  /** Only while there are any. */
  lateCreations?: RunpaneLateCreation[];
}

export interface RunpanePaneCostRequest {
  repo?: RunpaneRepoSelector;
  paneId?: string;
}

export interface RunpanePaneCostResult {
  ok: true;
  fromMs: number;
  toMs: number;
  pricingAsOf: string;
  panes: UsageByPane[];
  unattributed?: UsagePaneCostSlice;
  totals?: UsageTotals;
}

export interface RunpanePanePinRequest {
  paneId: string;
  pinned: boolean;
  dryRun?: boolean;
}

export interface RunpanePanePinResult {
  ok: true;
  generation?: number;
  paneId: string;
  pinned: boolean;
  dryRun?: true;
  favoritePinnedAt?: string;
}

export interface RunpanePaneRenameRequest {
  paneId: string;
  name: string;
  dryRun?: boolean;
}

export interface RunpanePaneRenameResult {
  ok: true;
  generation?: number;
  dryRun?: true;
  pane: RunpanePaneSummary;
}

export interface RunpanePaneFocusRequest {
  paneId: string;
  panelId?: string;
  source?: RunpanePanelCreateSource;
}

export interface RunpanePaneFocusResult {
  ok: true;
  paneId: string;
  panelId?: string;
  focused: true;
}

export type RunpanePaneFocusRequestedEvent = Pick<
  RunpanePaneFocusRequest,
  'paneId' | 'panelId'
>;

export interface RunpanePaneArchiveRequest {
  paneId: string;
  force?: boolean;
  source?: RunpanePanelCreateSource;
  dryRun?: boolean;
  /** Also check and remove an adopted (externally owned) worktree. Pane-managed worktrees are always removed. */
  removeWorktree?: boolean;
  /** Keep the Pane, also when forced, while a terminal or chat tab is in it. */
  unlessInUse?: boolean;
}

/** Archives every Pane associated with a named Session whose work is safe to discard locally. */
export interface RunpanePaneArchiveBulkRequest {
  sessionId: string;
  /** Panes whose PR merged and whose worktree has no unsaved work. */
  merged: true;
  /** Also Panes whose PR closed without merging (same unsaved-work checks). */
  closed?: boolean;
  source?: RunpanePanelCreateSource;
  dryRun?: boolean;
  removeWorktree?: boolean;
}

/**
 * Released runpane CLIs decode exactly these values, so never add one.
 * - `completed`: the worktree is gone from its path and from git.
 * - `failed`: removal failed; the worktree may still be on disk.
 * - `timeout`: removal (or the archive script before it) is still running in the background.
 * - `not-applicable`: nothing was removed (a main-repo Pane, or an adopted worktree without `removeWorktree`).
 */
export type RunpaneWorktreeCleanupState = 'completed' | 'failed' | 'timeout' | 'not-applicable';

/** After `completed`: whether the removed worktree's files are deleted, or still being deleted from the trash. */
export type RunpaneWorktreeTrashDeletion = 'pending' | 'done';

export type RunpanePaneArchiveBlockCode =
  | 'uncommitted-changes'
  | 'unpushed-commits'
  | 'uncommitted-and-unpushed'
  | 'status-unknown'
  | 'agent-busy'
  | 'unsent-input';

/** A tab holding input a person typed and Pane would lose: an agent composer's draft or an editor's unsaved edits. */
export interface RunpanePaneArchiveUnsentInput {
  panelId: string;
  title: string;
  kind: 'composer' | 'editor';
}

/** An agent tab in the Pane that is mid-turn (`working`) or waiting for an answer (`blocked`). */
export interface RunpanePaneArchiveBusyAgent {
  panelId: string;
  title: string;
  state: 'working' | 'blocked';
}

/**
 * Why the archive safety check was skipped or could not run. `external-worktree` (an adopted Pane
 * whose worktree Pane does not own), `main-repo`, and a Pane with no repository also mean archive
 * leaves the worktree on disk (`worktreeWillRemain`).
 */
export type RunpanePaneArchiveSafetyCheckReason =
  | 'external-worktree'
  | 'main-repo'
  | 'missing-project-context'
  | 'git-error';

export interface RunpanePaneArchiveSafetyCheck {
  performed: boolean;
  hasUncommittedChanges?: boolean;
  hasUntrackedFiles?: boolean;
  hasUpstream?: boolean;
  upstream?: string;
  upstreamRefreshed?: boolean;
  unpushedCommits?: number;
  unpushedCommitDetails?: RunpanePaneArchiveCommit[];
  reason?: RunpanePaneArchiveSafetyCheckReason;
  /** Set when archive will not remove the worktree because cleanup does not apply to this Pane. */
  worktreeWillRemain?: true;
  /** The branch had an upstream that no longer exists on the remote. */
  upstreamGone?: boolean;
  /** A merged pull request whose head is exactly this worktree's HEAD; its commits do not count as unpushed. */
  mergedViaPr?: RunpanePaneArchiveMergedPr;
  /** Agents mid-turn in the Pane; archiving would stop them, so archive refuses without --force. */
  busyAgents?: RunpanePaneArchiveBusyAgent[];
  /** Tabs holding unsent or unsaved input; archiving would lose it, so archive refuses without --force. */
  unsentInput?: RunpanePaneArchiveUnsentInput[];
}

export interface RunpanePaneArchiveMergedPr {
  number: number;
  headOid: string;
}

export interface RunpanePaneArchiveCommit {
  sha: string;
  subject: string;
}

export interface RunpanePaneArchiveBlockReason {
  code: RunpanePaneArchiveBlockCode;
  message: string;
  safetyCheck: RunpanePaneArchiveSafetyCheck;
}

export interface RunpanePaneArchiveBlockedResult {
  ok: false;
  generation?: number;
  paneId: string;
  blocked: RunpanePaneArchiveBlockReason;
  nextCommand: string;
}

export interface RunpanePaneArchiveSuccessResult {
  ok: boolean;
  generation?: number;
  paneId: string;
  archived: true;
  forced: boolean;
  worktreeCleanup: RunpaneWorktreeCleanupState;
  trashDeletion?: RunpaneWorktreeTrashDeletion;
  /** With worktreeCleanup `failed`: why the folder could not be removed. */
  cleanupError?: string;
  /** With worktreeCleanup `failed`: the worktree folder still on disk, when there is one. */
  remainingPath?: string;
  worktreePath?: string;
  safetyCheck: RunpanePaneArchiveSafetyCheck;
}

export interface RunpanePaneArchiveDryRunResult {
  ok: true;
  paneId: string;
  dryRun: true;
  wouldArchive: boolean;
  forced: boolean;
  safetyCheck: RunpanePaneArchiveSafetyCheck;
  blocked?: RunpanePaneArchiveBlockReason;
  scratch?: RunpanePaneScratch;
}

/** The Pane's `$PANE_SCRATCH_DIR` with everything in it, which archive deletes. */
export interface RunpanePaneScratch {
  path: string;
  bytes: number;
  /** For scratch under the Pane directory: when archive retention deletes it. Absent: deleted with the worktree. */
  deletedAt?: string;
}

export type RunpanePaneArchiveResult =
  | RunpanePaneArchiveSuccessResult
  | RunpanePaneArchiveBlockedResult
  | RunpanePaneArchiveDryRunResult;

export type RunpanePaneArchiveBulkSkipCode =
  | RunpanePaneArchiveBlockCode
  | 'missing-pane'
  | 'already-archived'
  | 'main-repo'
  | 'pr-open'
  | 'pr-not-merged'
  | 'pr-status-unknown';

/** The Pane's PR by its branch; a `--merged` sweep archives only `merged`. */
export type RunpanePaneArchivePrStatus =
  | { state: 'open' | 'merged' | 'closed'; number: number }
  | { state: 'none' }
  | { state: 'unknown'; reason: string };

export interface RunpanePaneArchiveBulkItem {
  paneId: string;
  name?: string;
  outcome: 'archived' | 'would-archive' | 'skipped' | 'failed';
  skipped?: { code: RunpanePaneArchiveBulkSkipCode; message: string };
  error?: string;
  pr?: RunpanePaneArchivePrStatus;
  safetyCheck?: RunpanePaneArchiveSafetyCheck;
  worktreeCleanup?: RunpaneWorktreeCleanupState;
  trashDeletion?: RunpaneWorktreeTrashDeletion;
  cleanupError?: string;
  remainingPath?: string;
  worktreePath?: string;
  scratch?: RunpanePaneScratch;
}

export interface RunpanePaneArchiveBulkResult {
  ok: boolean;
  sessionId: string;
  merged: true;
  closed?: true;
  dryRun?: true;
  removeWorktree: boolean;
  archived: number;
  skipped: number;
  failed: number;
  items: RunpanePaneArchiveBulkItem[];
}

export interface RunpanePanelSummary {
  id: string;
  panelId: string;
  paneId: string;
  type: ToolPanelType;
  title: string;
  active: boolean;
  initialized?: boolean;
  /** Terminal panels only: whether the terminal process is live. */
  running?: boolean;
  agentType?: RunpaneAgentId;
  agentDetection?: RunpaneAgentDetection;
  launchCommand?: string;
  /** Set on a `runpane run` tab only. */
  command?: RunpaneCommandState;
  isCliPanel?: boolean;
  /** The Pane's terminal dock: its plain shell, not a tool or agent tab. Omitted on every other panel. */
  dock?: boolean;
  position?: number;
  createdAt?: string;
  lastActiveAt?: string;
  /** Latest `runpane report` from this panel's agent. */
  report?: TerminalAgentReport;
  progress?: string;
  /** Set while the tab is paused; it stays stopped until `panels resume --panel` or its Pane or Session resumes. */
  paused?: TerminalPausedMark;
  /** The agent session ID Pane saved for reopening this panel; omitted when none is saved. */
  resumeId?: string;
  /**
   * Which rule resumes with `resumeId`: `agent-farm` (derived from an `agent-farm run|agent`
   * command), `configured` (the panel's own resume command), or `agent` (built-in agent
   * capture). Omitted with `resumeId`.
   */
  resumeSource?: RunpanePanelResumeSource;
  /** Who opened this tab through runpane; omitted for the person's tabs and tabs from before Pane recorded it. */
  openedBy?: PanelOpener;
}

export type RunpanePanelResumeSource = 'agent-farm' | 'configured' | 'agent';

export interface RunpanePanelListRequest {
  paneId: string;
}

export interface RunpanePanelListResult {
  ok: true;
  paneId: string;
  panels: RunpanePanelSummary[];
  /** Set while the agent this Pane was created with has no tab: `pending` until Pane opens it, `failed` when it never will. */
  agentTab?: 'pending' | 'failed';
  /** What the agent's tab waits for, or why it did not open. */
  agentTabReason?: string;
}

export interface RunpanePanelResumeRequest {
  panelId: string;
  waitReady?: boolean;
  readyTimeoutMs?: number;
}

export type RunpanePanelResumeAction = 'resumed' | 'already-running';

/** Resume every stopped agent panel in one scope: a Session's associated Panes, or every Pane. */
export interface RunpanePanelResumeManyRequest {
  sessionId?: string;
  allStopped?: boolean;
  waitReady?: boolean;
  readyTimeoutMs?: number;
  concurrency?: number;
}

export interface RunpanePanelResumeManyItem {
  ok: boolean;
  panelId: string;
  paneId: string;
  paneName: string;
  panelTitle?: string;
  agentType?: string;
  action?: RunpanePanelResumeAction;
  message?: string;
  agentSessionId?: string;
  readiness?: RunpanePaneReadiness;
  /** Why this panel could not be resumed; the others still were. */
  error?: string;
}

export interface RunpanePanelResumeManyResult {
  ok: boolean;
  scope: { kind: 'session'; sessionId: string; sessionName: string } | { kind: 'all-stopped' };
  resumed: number;
  /** Agent panels in scope that were already running and were left alone. */
  alreadyRunning: number;
  /** Panels that could not be restarted (their item has `error`). */
  failed: number;
  /** With waitReady: resumed panels that were blocked or not ready in time. */
  notReady: number;
  /** Panels restarted at once. */
  concurrency: number;
  items: RunpanePanelResumeManyItem[];
  nextCommand?: string;
}

/** What a pause or resume command acted on. */
export type RunpanePauseScope =
  | { kind: 'panel'; panelId: string; paneId: string }
  | { kind: 'pane'; paneId: string; paneName: string }
  | { kind: 'session'; sessionId: string; sessionName: string };

/** The result of `runpane panels pause`, `panes pause|resume` and `sessions pause|resume`. */
export interface RunpanePauseResult {
  ok: boolean;
  action: 'paused' | 'resumed';
  scope: RunpanePauseScope;
  /** Tabs this call paused or resumed. */
  panelIds: string[];
  /** Terminal tabs in scope that were already paused (or already running, for resume). */
  unchanged: number;
  /** Tabs that could not be resumed, with why; the others still were. */
  failed: Array<{ panelId: string; error: string }>;
  /** On a pause: chat tabs in scope, which can't pause yet, so their agents keep running. */
  chatTabsNotPaused?: number;
  message: string;
  nextCommand: string;
}

export interface RunpanePanelResumeResult {
  ok: boolean;
  panelId: string;
  paneId: string;
  action: RunpanePanelResumeAction;
  message: string;
  agentType?: RunpaneAgentId;
  /** The agent conversation the panel resumes, when Pane knows it. */
  agentSessionId?: string;
  panel: RunpanePanelSummary;
  readiness?: RunpanePaneReadiness;
  nextCommand: string;
}

export type RunpanePanelCreateSource = 'user' | 'agent';

/** `panels create --chat` / `--agent-farm`: a chat tab instead of a terminal panel. */
export interface RunpaneChatTabSpec {
  /** Any agent id; the host refuses one it cannot open as a chat, naming those it can. */
  agent?: string;
  /** An Agent Farm profile, started through `agent-farm run --print-acp`. */
  profile?: string;
  args?: Record<string, string>;
  /** The Agent Farm parent token (`--parent`) of a launch link the profile is started as (T-83 P3). */
  parent?: string;
  /** The first prompt, sent once when the conversation starts. */
  initialInput?: string;
  title?: string;
  /** `--full-access`: the composer's Full access, on before the first prompt. Refused for a profile. */
  fullAccess?: boolean;
  /** `--mode`, `--model`, `--effort`: composer settings chosen before the first prompt, by value or shown name. */
  mode?: string;
  model?: string;
  effort?: string;
}

/** What `panels create --chat` did with the composer settings it was asked for. */
export interface RunpaneChatSettingsResult {
  /** Present when `--full-access` was passed. */
  fullAccess?: { requested: true; applied: boolean };
  /** The settings as the composer shows them once the agent runs. */
  mode?: string;
  model?: string;
  effort?: string;
  /**
   * Why a requested setting is not applied (yet). The first prompt is sent only after it is, except where the
   * agent does not allow full access here: the chat then runs without it, and the prompt was sent.
   */
  reason?: string;
}

export interface RunpanePanelCreateRequest {
  paneId: string;
  type?: 'terminal' | 'chat';
  /** Required for a terminal panel. */
  tool?: RunpaneToolSpec;
  chat?: RunpaneChatTabSpec;
  /**
   * A native agent session id to resume, as `panes adopt --resume`: Pane launches the agent's own
   * resume for this id and records it as the tab's id, so a restart resumes the same conversation.
   */
  resume?: string;
  noFocus?: boolean;
  focus?: boolean;
  source?: RunpanePanelCreateSource;
  /** The calling tab ($PANE_PANEL_ID), recorded as the opener of the tabs this creates. */
  callerPanelId?: string;
  waitReady?: boolean;
  readyTimeoutMs?: number;
  /** The sender waits for a `runpane report`: journal `agent.report.missing` if the agent goes ready or exits without one. */
  expectReport?: boolean;
  /** `handoff`: the tab this one takes over from, whose worker name it gets. */
  replacesPanelId?: string;
  /** From another computer: as `RunpanePaneCreateRequest.projectLimit`. */
  projectLimit?: ProjectLimit;
}

export interface RunpanePanelCreateResult {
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
    agent?: RunpaneAgentId;
  };
  readiness?: RunpanePaneReadiness;
  initialInput?: RunpaneInitialInputDeliveryResult;
  /** The prompt file Pane wrote for `--as-file-pointer`. */
  promptFile?: string;
  /** Copies of the `--attach` files beside the prompt file. */
  attachments?: string[];
  warnings?: RunpanePromptWarning[];
  /** The report Pane now waits for (`expectReport`). */
  expectedReport?: TerminalExpectedReport;
  /** `--full-access`: whether the chat tab has it. A copy of `chat.fullAccess`. */
  fullAccess?: { requested: true; applied: boolean };
  /** A chat tab created with `--full-access`, `--mode`, `--model` or `--effort`: what was applied. */
  chat?: RunpaneChatSettingsResult;
  nextCommand?: string;
}

export type RunpanePanelOpenPlacement = 'split' | 'tab';

/** Exactly one of url or filePath is set. */
export interface RunpanePanelOpenRequest {
  paneId: string;
  url?: string;
  filePath?: string;
  title?: string;
  placement?: RunpanePanelOpenPlacement;
  noFocus?: boolean;
  focus?: boolean;
  source?: RunpanePanelCreateSource;
  /** The calling tab ($PANE_PANEL_ID), recorded as the opener of the tabs this creates. */
  callerPanelId?: string;
}

export interface RunpanePanelOpenResult {
  ok: true;
  paneId: string;
  panelId: string;
  /** The tab's type: a page or file opens as `browser` or `editor`; a pane:// link to a tab gives that tab's own. */
  type: ToolPanelType;
  title: string;
  url?: string;
  filePath?: string;
  placement: RunpanePanelOpenPlacement;
  active: boolean;
  reused: boolean;
  /** Present when the opened host HTML page names local files a connected desktop won't load. */
  warnings?: RunpanePanelOpenWarning[];
}

/**
 * A host file page loads, on a connected desktop, only files in its own folder and the folders
 * inside it. `OUTSIDE_PAGE_FOLDER` lists the files the page names outside it; the tab still opens.
 */
export interface RunpanePanelOpenWarning {
  code: 'OUTSIDE_PAGE_FOLDER';
  /** Host paths of the referenced files outside the page's folder. */
  files: string[];
  fix: string;
}

export interface RunpanePanelCloseRequest {
  panelId: string;
  /** Report whether the tab would close, and why not, without closing it. */
  dryRun?: boolean;
  /**
   * Close it as the tab's close button does, skipping every check but `permanent`: for a stuck
   * tab, or one the person opened. A busy agent's turn and unsent text are lost.
   */
  force?: boolean;
  source?: RunpanePanelCreateSource;
}

/**
 * Why `panels close` kept a tab open. Each guards something a close would lose:
 * the person's own tab, a permanent tab, an agent's turn, or text not yet sent.
 */
export type RunpanePanelCloseRefusalCode =
  | 'opened-by-user'
  | 'permanent'
  | 'agent-busy'
  | 'unsent-input'
  | 'input-unknown';

export interface RunpanePanelCloseRefusal {
  code: RunpanePanelCloseRefusalCode;
  message: string;
  next: string;
}

export interface RunpanePanelCloseResult {
  ok: boolean;
  generation?: number;
  /** Omitted only when the tab was already gone. */
  paneId?: string;
  panelId: string;
  /** The tab's panel type (`terminal`, `chat`, `browser`, ...). Omitted only when the tab was already gone. */
  type?: string;
  title?: string;
  closed: boolean;
  /** Closed with `force`, skipping the checks that would have kept it. */
  forced?: boolean;
  /** No tab has this id: it was closed already. */
  alreadyClosed?: boolean;
  dryRun?: boolean;
  /** Dry run only: whether the close would go ahead. */
  wouldClose?: boolean;
  refused?: RunpanePanelCloseRefusal;
}

export interface RunpanePanelOutputRecord {
  type: string;
  data: unknown;
  timestamp: string;
}

export interface RunpanePanelOutputRequest {
  panelId: string;
  limit?: number;
}

export interface RunpanePanelOutputResult {
  ok: true;
  panelId: string;
  paneId?: string;
  limit: number;
  returnedCount: number;
  hasMore: boolean;
  outputs: RunpanePanelOutputRecord[];
  text: string;
}

export interface RunpanePanelScreenRequest {
  panelId: string;
  limit?: number;
}

export interface RunpanePanelScreenResult {
  ok: true;
  panelId: string;
  paneId?: string;
  source: RunpanePanelScreenSource;
  limit: number;
  returnedLineCount: number;
  hasMore: boolean;
  text: string;
  state: RunpanePanelStateSummary;
  /** Set on a `runpane run` tab only. */
  command?: RunpaneCommandState;
  composer: {
    isPresent: boolean;
    hasUndeliveredText: boolean;
    /** Placeholder or suggestion text shown in the composer; it is not input. */
    ghostText?: string;
  };
  nextCommand?: string;
}

export interface RunpanePanelInputRequest {
  panelId: string;
  input: string;
  /** `user` when a person typed it; their next finished turn notifies the phone. */
  source?: 'user' | 'agent';
}

/** `runpane report`: a worker's structured hand-back for its panel. */
export interface RunpaneReportRequest {
  /** The panel's Pane; when given it must own `panelId`. */
  paneId?: string;
  panelId: string;
  state: TerminalAgentReportState | 'working';
  pr?: number;
  head?: string;
  summary?: string;
  summaryPath?: string;
  question?: string;
  /** `--state blocked` only: the card's buttons, as notify takes them. */
  choices?: NotifyChoice[];
  /** `--state blocked` only, instead of choices: 2 to 4 questions, each with its own buttons. */
  questions?: NotifySubQuestion[];
  /** `--state blocked` only: the card's small text (`--headline`, `--subhead`). */
  compact?: NotifyCompact;
  /** `--state blocked` only: the panel id of the tab the person must act in (`--act-in`). */
  actIn?: string;
  /** `--state done` only: why what the tab still runs stays up (`--keep`). Without it a tab that left something running is refused. */
  keep?: string;
  /**
   * `--state done`: the reporting process's own pid, so Pane can tell the agent and the command that reports from
   * what the agent left running. A CLI from before `--keep` sends none, and its reports are not checked.
   */
  callerPid?: number;
  /** To-dos (D-408): "T-14"; links a blocked question to that to-do. */
  todo?: string;
}

export interface RunpaneReportResult {
  ok: true;
  generation?: number;
  paneId: string;
  panelId: string;
  report: TerminalAgentReport | { state: 'working'; summary: string; reportedAt: string };
  /** Named Sessions the Pane is associated with, which recorded the report as activity. */
  sessionIds: string[];
  /**
   * Watches that were waiting for this report when it was journaled and received it. A snapshot:
   * a named-cursor watch that waits later still reads it. Absent from daemons older than the field.
   */
  liveWatchers?: number;
  /** A blocked report's card check: what its card misses (a long title, no subtitle, …). It was recorded anyway. */
  warnings?: string[];
}

export interface RunpanePanelLastMessageRequest {
  panelId: string;
  /** Maximum characters to return; defaults to 20,000. */
  limit?: number;
}

export type RunpanePanelLastMessageResult =
  | {
    ok: true;
    panelId: string;
    paneId: string;
    /** The agent's id; a chat tab may run any agent the host can. */
    agentType: string;
    /** The agent's last reply, from its transcript; the tail is kept when it is longer than `limit`. */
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

export interface RunpanePanelInputResult {
  ok: true;
  generation?: number;
  panelId: string;
  paneId?: string;
  inputBytes: number;
  sentAt: string;
  nextCommand?: string;
}

export interface RunpanePanelSubmitRequest {
  panelId: string;
  /** Stable delivery ID for explicit reconciliation of a Chat submission. */
  operationId?: string;
  input: string;
  /** Stop the current turn and wait for an empty idle composer before sending. */
  interrupt?: boolean;
  /** Write the text to a prompt file and submit `Read and follow <path>` instead. */
  asFilePointer?: boolean;
  /** Absolute paths copied beside the prompt file and listed in the pointer line (`--attach`). */
  attachments?: string[];
  /** `user` when a person typed it; their next finished turn notifies the phone. */
  source?: 'user' | 'agent';
  /** The sender waits for a `runpane report`: journal `agent.report.missing` if the agent goes ready or exits without one. */
  expectReport?: boolean;
  /** Write only while an agent, not the tab's shell, has the foreground; otherwise type nothing and return blocked (`agents send --session`). */
  agentOnly?: boolean;
  /** Pane's own line (an owed answer, a to-do message, a reply): never an agent-to-agent message, so it gets no M-n reply line. */
  fromPane?: boolean;
  /** The agent on another of the person's computers that sent this (`OtherComputerSender`); its line ends the text. */
  from?: JsonValue;
  /** False (`runpane send`): the reply line says none is needed. */
  expectReply?: boolean;
}

export type RunpanePanelVerification = 'observed' | 'unverifiable';

/**
 * Where a prompt sent to a Claude or Codex composer went. `taken`: the agent
 * started a turn with it; `queued`: the agent holds it until its current turn
 * ends; `in-composer`: it is still in the composer; `unknown`: Pane saw
 * neither. `evidence` says what Pane read: the agent's transcript, the
 * screen, or (for a launch prompt) the launch arguments.
 */
export interface RunpaneDelivery {
  state: 'taken' | 'queued' | 'in-composer' | 'unknown';
  evidence: 'transcript' | 'screen' | 'argv' | 'acp-receipt';
  message?: string;
}

export interface RunpanePanelSubmitResult {
  /** Epoch of the pre-dispatch journal position. */
  epoch?: string;
  ok: boolean;
  generation?: number;
  panelId: string;
  paneId?: string;
  inputBytes: number;
  enter: 'cr' | 'tab' | 'none';
  sequenceName: 'codex-ctrl-enter-cr' | 'enter-cr' | 'tab' | 'acp';
  operationId?: string;
  verifiedSubmitted: boolean;
  verification?: RunpanePanelVerification;
  /** Present for Claude and Codex composers; `verifiedSubmitted` is true when it is `taken` or `queued`. */
  delivery?: RunpaneDelivery;
  sentAt: string;
  blocked?: RunpanePanelBlockedState;
  /** The prompt file Pane wrote for `asFilePointer`. */
  promptFile?: string;
  /** Copies of the `attachments` beside the prompt file. */
  attachments?: string[];
  warnings?: RunpanePromptWarning[];
  /** The report Pane now waits for (`expectReport`); absent when nothing was sent. */
  expectedReport?: TerminalExpectedReport;
  /** T-104: the message's id when one agent's tab sent it to another; its reply comes back with `runpane reply`. */
  messageId?: string;
  nextCommand?: string;
}

export type RunpanePanelSubmitComposerStrategy = 'auto' | 'codex-ctrl-enter' | 'enter' | 'tab';

export interface RunpanePanelSubmitComposerRequest {
  panelId: string;
  strategy?: RunpanePanelSubmitComposerStrategy;
}

export interface RunpanePanelSubmitComposerResult {
  ok: boolean;
  generation?: number;
  panelId: string;
  paneId?: string;
  inputBytes: number;
  strategy: 'codex-ctrl-enter' | 'enter' | 'tab';
  sequenceName: 'codex-ctrl-enter-cr' | 'enter-cr' | 'tab';
  verifiedSubmitted: boolean;
  verification?: RunpanePanelVerification;
  /** Present for Claude and Codex composers; `verifiedSubmitted` is true when it is `taken` or `queued`. */
  delivery?: RunpaneDelivery;
  sentAt: string;
  blocked?: RunpanePanelBlockedState;
  nextCommand?: string;
}

export interface RunpanePanelWaitRequest {
  panelId: string;
  condition?: RunpanePanelWaitCondition;
  contains?: string;
  timeoutMs?: number;
  intervalMs?: number;
  /** `exit` on a `runpane run` tab: wait for the run that started then, even if Run again starts another. */
  startedAt?: string;
  /** `exit` on a `runpane run` tab: also answer with this many of the last output lines. */
  outputLimit?: number;
}

export interface RunpanePanelWaitResult {
  ok: boolean;
  panelId: string;
  paneId?: string;
  condition: RunpanePanelWaitCondition;
  matched: boolean;
  timedOut: boolean;
  elapsedMs: number;
  state: RunpanePanelStateSummary;
  blocked?: RunpanePanelBlockedState;
  reason?: RunpaneReadinessReason;
  /** The panel's terminal is not running, so it cannot become ready until `panels resume`. */
  stopped?: true;
  /** Set on a `runpane run` tab only. */
  command?: RunpaneCommandState;
  /** With `outputLimit`: the last lines the command in `command` printed. `hasMore`: earlier lines are not in `text`. */
  output?: { text: string; hasMore: boolean };
  screen: { source: RunpanePanelScreenSource | 'acpTranscript'; text: string; hasMore: boolean };
  nextCommand?: string;
}

export interface RunpaneAgentDoctorRequest {
  agent: RunpaneAgentId;
  repo?: RunpaneRepoSelector;
}

export interface RunpaneAgentDoctorCheck {
  name: string;
  ok: boolean;
  message: string;
}

export interface RunpaneAgentDoctorResult {
  ok: boolean;
  agent: RunpaneAgentId;
  command: string;
  repo?: RunpaneRepoSummary;
  environment?: ProjectEnvironment;
  available: boolean;
  executablePath?: string;
  version?: string;
  checks: RunpaneAgentDoctorCheck[];
  warnings?: string[];
}

export interface RunpaneResolvedTool {
  title: string;
  command: string;
  agent?: RunpaneAgentId;
  /** `wrapped` when `command` is a wrapper that runs `agent`; Pane launches it unchanged. */
  launchMode?: 'wrapped';
  initialInput?: string;
  initialInputAsFilePointer?: boolean;
  initialInputAttachments?: string[];
}

/** What a Session inbox item is about. */
export type RunpaneInboxItemKind = 'report' | 'report.missing' | 'blocked';

/**
 * Something a Session's orchestrator has not acknowledged yet: a worker's report, a missing report,
 * or a question waiting on a worker's screen. Reports coalesce per panel, blockers clear when the
 * panel moves on, and each Session keeps at most 200 items until acknowledged or superseded.
 */
export interface RunpaneInboxItem {
  id: string;
  sessionId: string;
  kind: RunpaneInboxItemKind;
  /** When Pane saw it. */
  at: string;
  paneId: string;
  paneName: string;
  panelId: string;
  panelTitle?: string;
  agentType?: string;
  /** The report of a `report` item; its summary is cut to 2,000 characters. */
  report?: TerminalAgentReport;
  /** A `report.missing` item's agent output, as on the `agent.report.missing` entry. */
  lastOutput?: string;
  lastOutputSource?: 'transcript' | 'screen';
  /** `ready` or `exited` for a `report.missing` item; the detection rule for a `blocked` one. */
  reason?: string;
  /** A `blocked` item's prompt lines. */
  screenLines?: string[];
  /** When Auto-continue told the orchestrator about it; absent while the switch is off. */
  toldAt?: string;
}

export interface RunpaneInboxListRequest {
  /** Session id or exact name. */
  session: string;
}

/** An answer to one of the Session's workers, kept 7 days so its D-n can be recorded. */
export interface RunpaneInboxAnswer {
  id: string;
  title: string;
  answer: string;
  /** Who answered. */
  by: 'you' | 'autopilot' | 'orchestrator' | 'pane';
  because?: string;
  /** The worker that asked. */
  worker: string;
  panelId?: string;
  answeredAt: string;
  /** How it reached the worker; absent while its tab is busy. */
  delivered?: 'call' | 'tab';
  /** Why Pane can't type it into the worker's tab (its tab closed, or Pane can't see what runs there): pass it on yourself. */
  undelivered?: string;
  /** The D-n recorded for it; absent: run `runpane inbox ack <id> --decision <D-n>`. */
  decision?: string;
}

export interface RunpaneInboxListResult {
  ok: true;
  session: { id: string; name: string };
  items: RunpaneInboxItem[];
  /** Absent from an older Pane. */
  answers?: RunpaneInboxAnswer[];
}

export interface RunpaneInboxAckRequest {
  /** Records this D-n on each item (`--decision`). */
  decision?: string;
  /** Item ids to clear. */
  ids?: string[];
  /** Session id or exact name; with `all`, clears every item of that Session. */
  session?: string;
  all?: boolean;
}

export interface RunpaneInboxAckResult {
  ok: true;
  acknowledged: string[];
  /** Ids that matched no item (already acknowledged, or never existed). */
  unknown: string[];
  /**
   * Acknowledged items whose answer Pane could not type into the worker's tab and will not retry
   * (#1976), each with why; an answer still queued for the tab is not listed
   * (`undelivered`): pass the answer on with `runpane panels submit --panel <panelId>`.
   */
  undelivered?: RunpaneInboxAnswer[];
}
