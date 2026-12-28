import { isAccountId, type AccountId } from './agentAccounts';
import type { ChatPanelState } from './chatTab';
import type { CustomCommandResume } from './customCommandResume';
import type { DiffScope } from './gitDiff';
import { boundary, decodeOptionalBoundary } from '../validation/boundaryDecoder';
import type { BoundaryCursor, BoundarySchema } from '../validation/boundaryDecoder';
import type { ConfiguredAgentId } from '../agents';
import type { NotifyChoice, NotifyCompact, NotifySubQuestion } from './notify';
import type { DeviceDriver } from './devices';

/**
 * Panel and session types for Pane.
 * Note: "Sessions" are called "Panes" in the UI. Internally they remain
 * "sessions" in code, database, and IPC to avoid a massive refactor.
 */
export type ProjectEnvironment = 'wsl' | 'windows' | 'linux' | 'macos';

export interface ToolPanel {
  /** Current progress from the running worker. Never saved with the tab. */
  progress?: string;
  id: string;                    // Unique panel instance ID (uuid)
  sessionId: string;             // Associated session/worktree
  type: ToolPanelType;          // 'terminal' for now
  title: string;                 // Display title (e.g., "Terminal 1")
  state: ToolPanelState;         // Panel-specific state
  metadata: ToolPanelMetadata;   // Creation time, position, etc.
}

/** `chat`: an agent tab that runs Claude or Codex over ACP, with no terminal (see chatTab.ts). */
export type ToolPanelType = 'terminal' | 'chat' | 'diff' | 'explorer' | 'editor' | 'logs' | 'dashboard' | 'setup-tasks' | 'browser' | 'notes' | 'device' | 'computer';

export interface ToolPanelState {
  isActive: boolean;
  isPinned?: boolean;
  hasBeenViewed?: boolean;       // Track if panel has ever been viewed
  customState?: TerminalPanelState | DiffPanelState | ExplorerPanelState | EditorPanelState | LogsPanelState | DashboardPanelState | SetupTasksPanelState | BrowserPanelState | object;
}

export type TerminalAgentDetection = 'declared' | 'command' | 'process' | 'screen';

/** What a worker says about its task when it runs `runpane report`. */
export type TerminalAgentReportState = 'ready' | 'blocked' | 'failed' | 'done';

/** A report the sender of a panel's work is waiting for (`--expect-report`); kept in `expected-reports.json`. */
export interface TerminalExpectedReport {
  /** When the work was sent; a report at or after this time fulfils it. */
  since: string;
}

/** The latest `runpane report` from an agent panel, kept in its custom state so it survives restarts. */
export interface TerminalAgentReport {
  state: TerminalAgentReportState;
  /** Pull request number the work is in. */
  pr?: number;
  /** Commit the report is about (lowercase hex, 7-40 characters). */
  head?: string;
  /** Up to 16,000 characters; a longer summary ends with a truncation marker and sets `summaryTruncated`. */
  summary?: string;
  summaryTruncated?: true;
  /** Absolute path of the file the summary was read from (`--summary-file`). */
  summaryPath?: string;
  /** What the worker needs answered; present when `state` is `blocked`. */
  question?: string;
  /** A blocked report's buttons (`--choices`), as notify takes them. */
  choices?: NotifyChoice[];
  /** A blocked report's several questions (`--questions`), each with its own buttons. */
  questions?: NotifySubQuestion[];
  /** A blocked report's small text (`--headline`, `--subhead`, or needs_you.compact), as notify takes it. */
  compact?: NotifyCompact;
  /** A done report's `--keep`: why what the tab still runs (a dev server, a simulator) was left running. */
  keep?: string;
  /** A blocked report's `--act-in`: the tab of the worker's Pane the person must act in, and its title then. */
  actIn?: { panel: string; label: string };
  /** To-dos (D-408): `--todo T-14`, the to-do the report (and its question) is about. */
  todo?: string;
  /**
   * T-51: the install id of the machine the report was made on, sent with `todo`. The Session's machine
   * resolves `todo` against its own to-dos (D-1 C); this says which machine sent the number. Absent from older machines.
   */
  installId?: string;
  reportedAt: string;
}

/**
 * What a Session puts back when its terminal lead's restart fails (T-171, D4-A). The terminal only
 * carries it, so a restart applied after a quit can still be undone.
 */
export interface TerminalRelaunchRollback {
  agentProfile?: { ref: string; hash: string };
  agentFarmSnapshot?: string;
  launchCommand?: string;
  /** What failed, for the activity line: "Switch to Tyler sales", "Reload of Greenfield orchestrator". */
  failed: string;
  /** What the lead runs again: "Greenfield orchestrator". */
  backOn: string;
}

/**
 * A restart of a Session's terminal lead on a new launch command, at the end of its turn (T-171): a
 * profile switch or Reload. The first restart adds `resumeFlag` to the resume; later ones don't.
 */
export interface TerminalRelaunch {
  /** The tab's command from now on. */
  initialCommand: string;
  /** `--switch-profile` or `--reload`, added to the first resume only (Agent Farm 0.3.2). */
  resumeFlag?: 'switch-profile' | 'reload';
  /** The snapshot the tab exports as AGENT_FARM_SNAPSHOT from now on. */
  agentFarmSnapshot?: string;
  /** The activity line that says what changed. */
  divider: string;
  /** What the tab ran before, restored when the restart fails. */
  previous: { initialCommand?: string; agentFarmSnapshot?: string };
  rollback?: TerminalRelaunchRollback;
  requestedAt: string;
}

/** What a Session asks of a terminal relaunch; the terminal adds what the tab ran before and when. */
export type TerminalRelaunchRequest = Omit<TerminalRelaunch, 'previous' | 'requestedAt'>;

/** A terminal relaunch whose restarted agent exited before Agent Farm printed its ID line (D4-A). */
export interface TerminalRelaunchFailure {
  panelId: string;
  relaunch: TerminalRelaunch;
  /** Agent Farm's own words when it printed an `error:` line, else what the terminal saw. */
  reason: string;
}

/** A SessionStart hook's report of the conversation a terminal tab's Claude is on. */
export interface TerminalConversationReport {
  id: string;
  /** The hook's `source`: startup, resume, clear or compact. */
  source?: string;
  /** The terminal launch that reported it; a new one starts with every process. */
  launchId: string;
  reportedAt: string;
}

/** Why and when a tab was paused. */
export interface TerminalPausedMark {
  at: string;
  /** `move`: the Session is moving to (or arriving from) another machine; only the move starts it again. */
  by: 'manual' | 'auto' | 'move';
  /** The auto-pause threshold in hours when `by` is `auto`. */
  idleHours?: number;
  /** Pause stopped the Pane's run script too; Resume runs it again. */
  runScript?: boolean;
  /** `move` only: the other machine, and whether this copy is the one arriving there. */
  machine?: string;
  arriving?: boolean;
  /** `move` only: the agent was mid-turn when Stop now interrupted it. */
  interrupted?: boolean;
  /** `move` only: the pause a terminal tab had before, put back when the move's hold ends here. */
  before?: TerminalPausedMark;
}

/** The pause mark of a terminal tab, if Pause stopped it. */
export function pausedMarkOf(panel: Pick<ToolPanel, 'type' | 'state'>): TerminalPausedMark | undefined {
  if (panel.type !== 'terminal') return undefined;
  // SAFETY: a terminal panel's custom state is the TerminalPanelState contract.
  return (panel.state.customState as TerminalPanelState | undefined)?.paused;
}

/** A chat tab's paused mark: set by a pause (by hand, idle auto-pause or a move) until its agent starts again. */
export function chatPausedMarkOf(panel: Pick<ToolPanel, 'type' | 'state'>): TerminalPausedMark | undefined {
  if (panel.type !== 'chat') return undefined;
  // SAFETY: a chat panel's custom state is the ChatPanelState contract, whose `paused` is a TerminalPausedMark.
  return (panel.state.customState as { paused?: TerminalPausedMark } | undefined)?.paused;
}

/**
 * A Pane is paused when it has terminal tabs and every one of them is paused. Returns the
 * latest of their marks, so a Pane reads as paused since its last tab paused. A tab whose
 * `runpane run` command has ended has nothing to pause, so it doesn't count.
 */
export function panePausedMark(panels: readonly Pick<ToolPanel, 'type' | 'state'>[]): TerminalPausedMark | undefined {
  let latest: TerminalPausedMark | undefined;
  for (const panel of panels) {
    if (panel.type !== 'terminal' || commandOf(panel)?.finishedAt) continue;
    const mark = pausedMarkOf(panel);
    if (!mark) return undefined;
    if (!latest || mark.at > latest.at) latest = mark;
  }
  return latest;
}

/**
 * The one command a `runpane run` tab runs as its own program. Only the host writes it.
 * `startedAt` is saved before the program starts, so nothing can start it a second time by
 * reopening the tab: only Run again (a new start) does.
 */
export interface TerminalCommand {
  /** The shell line, as typed after `--`. */
  line: string;
  startedAt?: string;
  finishedAt?: string;
  /**
   * `exited`: it ended by itself. `stopped`: Pane ended it (`stoppedBy`). `failed-to-start`: no
   * program ran. `unknown`: Pane lost it, for example by crashing while it ran.
   */
  outcome?: 'exited' | 'stopped' | 'failed-to-start' | 'unknown';
  /** With `exited`: the program's status; a signal counts as 128 plus its number. */
  exitCode?: number;
  signal?: number;
  stoppedBy?: 'pause' | 'quit' | 'close';
  /** Why it could not start, in words. */
  error?: string;
  /** Earlier lines of its output are gone: it printed more than Pane keeps. */
  outputTruncated?: boolean;
}

/** The command of a `runpane run` tab; undefined for every other tab. */
export function commandOf(panel: Pick<ToolPanel, 'type' | 'state'>): TerminalCommand | undefined {
  if (panel.type !== 'terminal') return undefined;
  // SAFETY: a terminal panel's custom state is the TerminalPanelState contract.
  return (panel.state.customState as TerminalPanelState | undefined)?.command;
}

/** The account a sign-in tab signs in to; undefined for every other tab. */
export function accountSignInOf(panel: Pick<ToolPanel, 'type' | 'state'>): AccountId | undefined {
  if (panel.type !== 'terminal') return undefined;
  // SAFETY: a terminal panel's custom state is the TerminalPanelState contract.
  const id = (panel.state.customState as TerminalPanelState | undefined)?.accountSignIn;
  return id && isAccountId(id) ? id : undefined;
}

/** A running command may have no reliable executable name. */
export type TerminalCloseCheck = { state: 'idle' | 'unknown' } | { state: 'running'; names: string[] };

export interface TerminalPanelState {
  /** Wait for this Session's first snapshot before starting the terminal. */
  pendingSnapshotSessionId?: string;
  // Basic state (implemented in Phase 1-2)
  isInitialized?: boolean;       // Whether PTY process has been started
  cwd?: string;                  // Current working directory
  shellType?: string;            // bash, zsh, etc.
  initialCommand?: string;       // Command to run on terminal init (e.g., "claude --dangerously-skip-permissions")
  initialInput?: string;         // First input to send once the initial command is ready
  initialInputMode?: 'stdin' | 'argument'; // How initialInput is delivered to the initial command
  initialInputFile?: string;     // Prompt file an argument launch reads with "$(cat '<file>')" instead of inlining initialInput
  initialInputSubmitStrategy?: 'enter' | 'codex-ctrl-enter'; // How stdin initialInput should be submitted
  initialInputDeliveryVersion?: number; // Bumps when a feature changes delivery semantics
  initialInputSentAt?: string;   // Set once a delivery has claimed initialInput, so nothing sends it again
  initialInputError?: string;    // Why initialInput is held or was not delivered. With initialInputSentAt, the claimed delivery failed and the message stays unsent
  
  // Terminal bytes. On the way to the database these three keys are split out
  // of the state JSON into the bounded panel_buffers table; they only appear
  // here on the live terminal:getState path and in write patches.
  scrollbackBuffer?: string | string[];   // Full terminal output history (string for new format, array for legacy)
  alternateScreenBuffer?: string;         // Recent TUI/alternate-screen output, kept separate from shell scrollback
  isAlternateScreen?: boolean;            // Whether the live terminal is currently in alternate-screen/TUI mode
  serializedBuffer?: string;             // xterm.js serialized terminal state (includes full visual buffer)
  /** `terminal:getState` only: the size the snapshot was drawn at. A host that sends it also announces every later size (`terminal:size`). */
  grid?: { cols: number; rows: number };
  /**
   * The emulator's plain-text view of the screen at the last save.
   *
   * `alternateScreenBuffer` is the raw PTY byte stream, and a full-screen TUI
   * paints it with absolute cursor positioning, so stripping its escapes
   * concatenates every glyph. Anything that wants to *read* a stopped panel
   * (Mission Control tiles, `runpane panels screen`) wants this instead.
   */
  screenText?: string;
  environmentVars?: Record<string, string>; // Modified env vars
  dimensions?: { cols: number; rows: number }; // Terminal size
  cursorPosition?: { x: number; y: number }; // Cursor location
  selectionText?: string;        // Any selected text
  lastActivityTime?: string;     // For "idle since" indicators
  
  // Advanced persistence options
  tmuxSessionId?: string;        // For true session persistence via tmux
  outputSizeLimit?: number;      // Max lines to persist (default: 10000)

  // Auto-resume state (for graceful shutdown/restart)
  wasInterrupted?: boolean;          // Whether this terminal was active when app shutdown occurred
  /** The tab runs this one command instead of an interactive shell (`runpane run`). Host-owned. */
  command?: TerminalCommand;
  /** The tab's command signs in to this account (AccountId), so it runs on that account's folder. Host-owned. */
  accountSignIn?: string;
  /** Set by Pause and cleared only by an explicit resume; while set, nothing starts this tab. Host-owned. */
  paused?: TerminalPausedMark;
  updateResumeHold?: string;         // Update operation that stopped the panel; released by explicit resume, or when the panel starts after that update ended.
  updateResumeId?: string;           // Exact identity required by automatic update restoration.
  hasClaudeSessionId?: boolean;      // Whether --session-id was already passed to Claude (use --resume next time)
  agentType?: ConfiguredAgentId; // CLI agent type for panel-local resume behavior
  /** How Pane learned `agentType`: declared with the launch, from the launch command, the foreground process, or the screen. */
  agentDetection?: TerminalAgentDetection;
  /** The command the panel was launched (or staged) with, as the user gave it. */
  launchCommand?: string;
  /**
   * The `initialCommand` Pane started an agent with in this tab. While it
   * matches, the tab counts as one Pane starts an agent in, whatever was
   * detected in it later (Windows: main/src/ptyHost/bundledConpty.ts).
   */
  agentLaunch?: string;
  /**
   * `wrapped`: the launch command is a wrapper (or unknown command) that runs the agent.
   * Pane runs it unchanged — no `--session-id`, resume, or prompt-argument rewrites.
   */
  launchMode?: 'wrapped';
  agentSessionId?: string;           // Agent-generated session ID for resuming conversations
  /** Latest `runpane report` from this panel's agent. */
  agentReport?: TerminalAgentReport;
  /** When the first message after a done report was sent to this panel's agent. */
  askedAt?: string;
  /**
   * The conversation the tab's Claude last reported from its SessionStart hook (`runpane panels conversation`,
   * D-269), and the launch it reported from. Pane is sure of it only while that launch is the one running.
   */
  conversationReport?: TerminalConversationReport;
  /** Stable orchestration identity for resumed Session terminals. */
  orchestrationSessionId?: string;
  /** Session-owned working directory, also used by legacy shared terminal owners. */
  orchestrationWorkspace?: string;
  /**
   * The folder a resumed Codex conversation is pinned to with `--cd`, because the
   * conversation was recorded in another checkout or machine. Quoted for the
   * terminal's own shell at launch.
   */
  resumeDirectory?: string;
  /** Applied when the terminal next starts, not while its agent is running. */
  orchestrationProfile?: string;
  /** Folder of the Session this worker's Pane belongs to, as the agent sees it; exported as PANE_SESSION_DIR. */
  sessionFolder?: string;
  /**
   * The Session's Agent Farm snapshot folder when the tab opened (T-110, Profiles on), exported as
   * AGENT_FARM_SNAPSHOT so an `agent-farm run` in it reads the Session's files. Kept after a Reload
   * profile: a tab already open keeps the version it started with (D-2).
   */
  agentFarmSnapshot?: string;
  /**
   * A restart of a Session's terminal lead that waits for the end of its turn (T-171): a profile switch
   * or Reload. Saved here, so a quit before it applies applies it at the next start.
   */
  pendingRelaunch?: TerminalRelaunch;
  /** Wrapper/custom commands own their flags and resume behavior. */
  preserveLaunchCommand?: boolean;
  customResume?: CustomCommandResume | null;
  customResumeStarted?: boolean;
  /**
   * The command this tab's program asked to be resumed with (OSC 7577), and
   * the account that accepted it. Kept until the program clears it or exits,
   * the tab is closed, or Pane has tried it once.
   */
  programResume?: { argv: string[]; cwd?: string; pid: number; time: number; user: string };
  /** The SSH config alias this terminal connects to, for tabs opened from the SSH view. */
  sshHost?: string;

  // CLI tool init state
  isCliPanel?: boolean;              // True if this terminal runs a CLI tool (claude/codex)
  isCliReady?: boolean;              // True after the CLI tool has started responding
}

export interface TerminalPanelOutputEvent {
  sessionId: string;
  panelId: string;
  output: string;
}

export interface TerminalSessionOutputEvent {
  sessionId: string;
  type: 'stdout' | 'stderr';
  data: string;
}

export type TerminalOutputEvent = TerminalPanelOutputEvent | TerminalSessionOutputEvent;

export interface DiffPanelState {
  lastRefresh?: string;            // Last time diff was refreshed
  currentDiff?: string;             // Cached diff content
  filesChanged?: number;            // Number of files changed
  insertions?: number;              // Lines added
  deletions?: number;               // Lines deleted
  isDiffStale?: boolean;            // Needs refresh indicator
  viewMode?: 'split' | 'unified';  // Diff view preference
  showWhitespace?: boolean;         // Show whitespace changes
  contextLines?: number;            // Lines of context
  commitSha?: string;               // Specific commit being viewed
}

// Panel status type - mirrors session status but at panel level
export type PanelStatus = 'idle' | 'running' | 'waiting' | 'stopped' | 'completed_unviewed' | 'error' | 'interrupted';

// Base interface for AI panel states (Claude, Codex, etc.)
export interface BaseAIPanelState {
  // Common state for all AI tools
  isInitialized?: boolean;       // Whether AI process has been started
  lastPrompt?: string;           // Last user prompt
  model?: string;                // Model being used
  lastActivityTime?: string;     // For "idle since" indicators
  lastInput?: string;            // Last input sent to the AI

  // Panel-level status tracking (independent per panel)
  panelStatus?: PanelStatus;     // Current panel execution status
  hasUnviewedContent?: boolean;  // Whether panel has content not yet viewed

  // Generic agent session ID for resume functionality (used by all AI agents)
  agentSessionId?: string;        // The AI agent's session ID for resuming conversations
}

export interface ExplorerPanelState {
  filePath?: string;              // Currently open file
  content?: string;               // File content (for unsaved changes)
  isDirty?: boolean;              // Has unsaved changes
  cursorPosition?: {              // Cursor location
    line: number;
    column: number;
  };
  scrollPosition?: number;        // Scroll position
  language?: string;              // File language for syntax highlighting
  readOnly?: boolean;             // Read-only mode
  fontSize?: number;              // Editor font size preference
  theme?: string;                 // Editor theme preference

  // File tree state
  expandedDirs?: string[];        // List of expanded directory paths
  fileTreeWidth?: number;         // Width of the file tree panel
  searchQuery?: string;           // Current search query in file tree
  showSearch?: boolean;           // Whether search is visible
}

/**
 * A center editor tab opened from the Files inspector, the Review panel or a
 * terminal link. Follows VS Code's preview semantics: a single click opens a
 * preview tab (italic title) that the next single-click re-targets; double-
 * clicking the file or the tab, or editing the file, pins it.
 */
/**
 * Which diff an editor tab shows. Mirrors the Review panel's two addressing
 * modes: a commit hash (`'index'` = uncommitted) or an execution range
 * (`[0]` = uncommitted, `[a, b]` = one commit, omitted = every commit).
 */
export type LegacyEditorDiffRef =
  | { kind: 'commit'; hash: string }
  | { kind: 'range'; executionIds?: number[] };

export type EditorDiffRef = { kind: 'scope'; scope: DiffScope; previousPath?: string };

export interface EditorPanelState {
  filePath: string;
  /** Reload an agent-reopened file when this editor has no pending edits. */
  reopenedAt?: string;
  reopenedWithFocus?: boolean;
  /** When set, the tab shows this file's diff instead of an editable file. */
  diff?: EditorDiffRef;
  isPreview?: boolean;
  isDirty?: boolean;
  cursorPosition?: { line: number; column: number };
  scrollPosition?: number;
}

export interface LogsPanelState {
  isRunning: boolean;             // Process currently running
  processId?: number;             // Active process PID
  command?: string;               // Command being executed
  startTime?: string;             // When process started
  endTime?: string;               // When process ended
  exitCode?: number;              // Process exit code
  outputBuffer?: string[];        // Recent output lines
  errorCount?: number;            // Number of errors detected
  warningCount?: number;          // Number of warnings detected
  lastActivityTime?: string;      // Last output received
}

export interface DashboardPanelState {
  lastRefresh?: string;           // Last time dashboard was refreshed
  filterType?: 'all' | 'stale' | 'changes' | 'pr'; // Current filter
  isRefreshing?: boolean;          // Whether dashboard is currently refreshing
  cachedData?: object;                // Cached dashboard data
}

export interface SetupTasksPanelState {
  lastCheck?: string;              // Last time tasks were checked
  tasksCompleted?: Record<string, boolean>; // Track which tasks are done
  dismissedTasks?: string[];       // Tasks the user has dismissed
}

export interface BrowserPanelState {
  currentUrl?: string;
  isPopup?: boolean;
  /** The page whose link opened this tab (Electron's Referrer), sent as the referrer when the tab loads `to`; gone once it has. */
  openedFrom?: { url: string; policy: 'default' | 'unsafe-url' | 'no-referrer-when-downgrade' | 'no-referrer' | 'origin' | 'strict-origin-when-cross-origin' | 'same-origin' | 'strict-origin'; to: string };
  /** Set when an agent reopens this page (runpane panels open); the tab reloads to show the latest file. */
  reopenedAt?: string;
  reopenedWithFocus?: boolean;
  /**
   * Who drives the tab now: an agent while its browser_* call runs, or the person after they touch
   * the page or press Take over. Only main writes it (main/src/ipc/browser.ts).
   */
  driver?: DeviceDriver;
  /**
   * The page's size while a person viewing from another device controls it (their screen's size),
   * so the page keeps it through a sleep. Unset while the page fills its own tab. Only main writes it.
   */
  pageSize?: BrowserPageSize;
  /**
   * What agents did on the tab, so other screens offer View live and know when to keep streaming:
   * `used` once an agent acted on it; `typed` while its page holds input an agent typed, selected,
   * uploaded or pressed into, back to `used` when the page loads a new document. Only main writes it.
   */
  agentUse?: 'used' | 'typed';
  /**
   * The tab holds a page another tab opened and stays linked to: a sign-in popup nobody would see as
   * a window on this computer (another screen streamed the opener, or the host has no window), a new
   * tab a form was sent to, or one opened blank. Its page lives only on the host, so every screen
   * streams it, the host's own window included, and the tab closes when the page does. Only main writes it,
   * and it lasts only as long as that page: a restart or a move makes it an ordinary tab.
   */
  signInPopup?: true;
}

/** A browser tab page's size in CSS pixels; `mobile` gives it a phone's layout and touch. */
export interface BrowserPageSize {
  width: number;
  height: number;
  mobile: boolean;
  /** The controlling screen's device pixels per CSS pixel, so the page renders sharp there (a phone's 3). */
  scale?: number;
}

export interface ToolPanelMetadata {
  /** A terminal title follows the conversation until someone names the tab. Older tabs have no marker. */
  autoTitle?: boolean;
  createdAt: string;
  lastActiveAt: string;
  position: number;              // Tab order
  permanent?: boolean;           // Cannot be closed (for diff panel)
  /**
   * Where the renderer places this panel the first time it enters the layout.
   * 'split' opens it beside the primary group (reusing an existing side group
   * as tabs). Ignored once the panel is in the stored layout.
   */
  openPlacement?: PanelOpenPlacement;
  /** When the host last asked for this tab beside the conversation. A desktop that comes to the Session or Pane later shows it then. */
  shownAt?: string;
  /**
   * The login of the teammate whose request created this panel. Its processes
   * start without secret variables, also after a respawn or restart.
   */
  teammate?: string;
  /** The tab this one takes over from: Switch to chat, which opens it in that tab's slot, or a handoff to another Pane. */
  replacesPanelId?: string;
  /**
   * Who opened this tab through runpane (`panels open`, `panels create`, `agents start`,
   * `panes create`). Absent on tabs the person opened in Pane and on every tab from before
   * Pane recorded it; `runpane panels close` treats both as the person's and refuses them.
   */
  openedBy?: PanelOpener;
}

/** Who opened a tab: the request's `source`, and the calling tab when an agent in a Pane tab opened it. */
export interface PanelOpener {
  source: 'agent' | 'user';
  /** The tab whose agent opened this one ($PANE_PANEL_ID of the caller), when known. */
  panelId?: string;
}

export type PanelOpenPlacement = 'split' | 'tab';

/**
 * Payload of `panel:activeChanged`: the host or an agent asks clients to bring
 * a tab forward. Clients already showing `sessionId` follow it at once, the others
 * by the tab's `shownAt` when they next show it (`split` only); a client's
 * own tab click never produces one. `placement` is set when `runpane panels
 * open` opens or reopens the tab.
 */
export interface PanelActivationRequest {
  sessionId: string;
  panelId: string;
  placement?: PanelOpenPlacement;
}

export interface CreatePanelRequest {
  id?: string;                    // Optional stable ID for managed singleton panels
  sessionId: string;
  type: ToolPanelType;
  title?: string;                // Optional custom title
  initialState?: TerminalPanelState | ChatPanelState | DiffPanelState | ExplorerPanelState | EditorPanelState | LogsPanelState | DashboardPanelState | SetupTasksPanelState | BrowserPanelState | { customState?: unknown };
  metadata?: Partial<ToolPanelMetadata>; // Optional metadata overrides
  activate?: boolean;            // Defaults to true; false creates the panel in the background.
  announceActivation?: boolean;  // Host-initiated: also ask clients on this Pane to show it (panel:activeChanged).
}

export interface UpdatePanelRequest {
  panelId: string;
  updates: Partial<ToolPanel>;
}

// Type for resumable sessions after graceful shutdown
export interface ResumableSession {
  sessionId: string;
  sessionName: string;
  panels: Array<{
    panelId: string;
    panelType: 'terminal';
    resumeId: string;
  }>;
}

// Panel Event System Types
export interface PanelEvent {
  type: PanelEventType;
  source: {
    panelId: string;
    panelType: ToolPanelType | 'git';
    sessionId: string;
  };
  data: unknown;
  timestamp: string;
}

export type PanelEventType = 
  // Terminal panel events
  | 'terminal:exit'              // When terminal process exits
  | 'terminal:paused'            // When Pause stopped the tab
  | 'terminal:resumed'           // When an explicit resume cleared the tab's pause
  | 'diff:refreshed'             // When diff panel refreshes its content
  // Explorer panel events
  | 'explorer:file_saved'        // When a file is saved in explorer
  | 'explorer:file_changed'      // When file content changes in explorer
  // Logs panel events
  | 'process:started'            // When a script process starts
  | 'process:output'             // When process produces output
  | 'process:ended'              // When process exits
  // Git operation events
  | 'git:operation_started'      // When a git operation begins
  | 'git:operation_completed'    // When a git operation succeeds
  | 'git:operation_failed'        // When a git operation fails

export interface PanelEventSubscription {
  panelId: string;
  eventTypes: PanelEventType[];
  callback: (event: PanelEvent) => void;
}

export interface PanelCapabilities {
  canEmit: PanelEventType[];      // Events this panel type can produce
  canConsume: PanelEventType[];   // Events this panel type listens to
  requiresProcess?: boolean;       // Whether panel needs a background process
  singleton?: boolean;             // Only one instance allowed per session
  permanent?: boolean;             // Cannot be closed (for diff panel)
  canAppearInProjects?: boolean;  // Whether panel can appear in project view
  canAppearInWorktrees?: boolean; // Whether panel can appear in worktree sessions
}

interface PanelCapabilityRegistry {
  terminal: PanelCapabilities;
  chat: PanelCapabilities;
  diff: PanelCapabilities;
  explorer: PanelCapabilities;
  editor: PanelCapabilities;
  logs: PanelCapabilities;
  dashboard: PanelCapabilities;
  'setup-tasks': PanelCapabilities;
  browser: PanelCapabilities;
  notes: PanelCapabilities;
  device: PanelCapabilities;
  computer: PanelCapabilities;
}

// Panel Registry - Currently only terminal is implemented
export const PANEL_CAPABILITIES: PanelCapabilityRegistry = {
  /** A phone simulator or emulator's live screen (docs/DEVICES.md); one per platform per Pane. */
  device: { canEmit: [], canConsume: [], singleton: false, canAppearInProjects: true, canAppearInWorktrees: true },
  /** Another computer's screen (docs/REMOTE_SCREEN.md), opened from a Session's plus menu. */
  computer: { canEmit: [], canConsume: [], singleton: false, canAppearInProjects: true, canAppearInWorktrees: true },
  notes: { canEmit: [], canConsume: [], singleton: true, canAppearInProjects: true, canAppearInWorktrees: true },
  terminal: {
    canEmit: ['terminal:exit'],
    canConsume: [], // Terminal doesn't consume events in Phase 1-2
    requiresProcess: true,
    singleton: false,
    canAppearInProjects: true,       // Terminal can appear in projects
    canAppearInWorktrees: true       // Terminal can appear in worktrees
  },
  chat: {
    canEmit: [],
    canConsume: [],
    requiresProcess: true,           // The host runs the agent's ACP adapter
    singleton: false,
    canAppearInProjects: true,
    canAppearInWorktrees: true,
  },
  diff: {
    canEmit: ['diff:refreshed'],
    canConsume: ['git:operation_completed'],
    requiresProcess: false,           // No background process
    singleton: true,                  // Only one diff panel
    permanent: true,                  // Cannot be closed
    canAppearInProjects: false,       // Diff not available in projects (no worktree)
    canAppearInWorktrees: true        // Diff only in worktrees
  },
  explorer: {
    canEmit: ['explorer:file_saved', 'explorer:file_changed'],
    canConsume: [],
    requiresProcess: false,          // No background process needed
    singleton: false,                // Multiple explorers allowed
    canAppearInProjects: true,       // Explorer can appear in projects
    canAppearInWorktrees: true       // Explorer can appear in worktrees
  },
  editor: {
    canEmit: ['explorer:file_saved', 'explorer:file_changed'],
    canConsume: ['git:operation_completed', 'diff:refreshed'],
    requiresProcess: false,
    singleton: false,                // One tab per open file
    canAppearInProjects: true,
    canAppearInWorktrees: true
  },
  logs: {
    canEmit: ['process:started', 'process:output', 'process:ended'],
    canConsume: [],                  // Logs doesn't listen to other panels
    requiresProcess: true,           // Manages script processes
    singleton: true,                 // ONLY ONE logs panel per session
    canAppearInProjects: true,       // Logs can appear in projects
    canAppearInWorktrees: true       // Logs can appear in worktrees
  },
  dashboard: {
    canEmit: [],                     // Dashboard doesn't emit events
    canConsume: [],
    requiresProcess: false,          // No background process
    singleton: true,                 // Only one dashboard panel
    permanent: true,                 // Cannot be closed (like diff panel)
    canAppearInProjects: true,       // Dashboard ONLY in projects
    canAppearInWorktrees: false      // Dashboard NOT in worktrees
  },
  'setup-tasks': {
    canEmit: [],                     // Setup tasks doesn't emit events
    canConsume: [],
    requiresProcess: false,          // No background process
    singleton: true,                 // Only one setup tasks panel
    permanent: true,                 // Cannot be closed (like dashboard)
    canAppearInProjects: true,       // Setup tasks ONLY in projects
    canAppearInWorktrees: false      // Setup tasks NOT in worktrees
  },
  browser: {
    canEmit: [],
    canConsume: [],
    requiresProcess: false,
    singleton: false,
    permanent: false,                // NOT permanent in capabilities — auto-created default gets permanent via metadata
    canAppearInProjects: false,      // Browser panels only make sense in worktree sessions
    canAppearInWorktrees: true,
  }
};

// --- Layout tree types (split tab groups) ---

/** A leaf node: one tab group containing an ordered list of panel ids. */
export interface PanelGroupNode {
  type: 'group';
  /** Stable id; used as React key and Allotment.Pane key. */
  id: string;
  /** Ordered panel ids (layout order, not type-sorted). */
  panelIds: string[];
  /** Active (visible) panel within this group; null when group is empty. */
  activePanelId: string | null;
}

/** A branch node: children arranged in a row or column with sash-resizable sizes. */
export interface PanelSplitNode {
  type: 'split';
  /** Stable id; used as React key. */
  id: string;
  /** 'row' = children side-by-side horizontally; 'column' = stacked vertically. */
  direction: 'row' | 'column';
  /** Child nodes (groups or nested splits). Length >= 2. */
  children: PanelLayoutNode[];
  /** Proportional sizes parallel to children; sum is unconstrained (allotment normalizes). */
  sizes: number[];
}

/** Discriminated union for the recursive layout tree. */
export type PanelLayoutNode = PanelGroupNode | PanelSplitNode;

/** Top-level layout persisted per session as JSON in sessions.panel_layout. */
export interface SessionPanelLayout {
  version: 1;
  root: PanelLayoutNode;
  /** Id of the group that has keyboard focus. */
  focusedGroupId?: string;
  /** Id of the group that is zoomed (fills the stage); null/undefined when not zoomed. */
  zoomedGroupId?: string | null;
  /** The newest `ToolPanelMetadata.shownAt` this layout has followed, by the host's clock. */
  shownAt?: string;
}

const panelGroupSchema: BoundarySchema<PanelGroupNode> = boundary.object({
  type: boundary.literal('group'),
  id: boundary.string,
  panelIds: boundary.array(boundary.string),
  activePanelId: boundary.nullable(boundary.string),
});

// The tree is recursive, so the node schema is a thunk: `decodePanelLayoutNode`
// is hoisted and only called once both schemas below it have initialized.
const panelLayoutNodeSchema: BoundarySchema<PanelLayoutNode> = {
  decode(current: BoundaryCursor): PanelLayoutNode {
    return decodePanelLayoutNode(current);
  },
};

const panelSplitSchema: BoundarySchema<PanelSplitNode> = boundary.object({
  type: boundary.literal('split'),
  id: boundary.string,
  direction: boundary.enumeration('row', 'column'),
  children: boundary.array(panelLayoutNodeSchema),
  sizes: boundary.array(boundary.number),
});

const panelLayoutNodeUnion = boundary.union(panelGroupSchema, panelSplitSchema);

function decodePanelLayoutNode(current: BoundaryCursor): PanelLayoutNode {
  return panelLayoutNodeUnion.decode(current);
}

const sessionPanelLayoutSchema: BoundarySchema<SessionPanelLayout> = boundary.object({
  version: boundary.literal(1),
  root: panelLayoutNodeSchema,
  focusedGroupId: boundary.optional(boundary.string),
  zoomedGroupId: boundary.optional(boundary.nullable(boundary.string)),
  shownAt: boundary.optional(boundary.string),
});

/** Returns null for anything that is not a version 1 layout tree. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- External saved data is decoded immediately with sessionPanelLayoutSchema.
export function decodeSessionPanelLayout(value: unknown): SessionPanelLayout | null {
  return decodeOptionalBoundary(value, sessionPanelLayoutSchema) ?? null;
}
