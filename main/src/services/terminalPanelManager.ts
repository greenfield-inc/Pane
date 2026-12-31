import { getRunpaneShimState, withRunpaneBinOnPath, withRunpaneOnPath } from './runpaneShim';
import { sessionRuntimePath, sessionWSLContext } from './sessionRuntime';
import { escapeForBash, windowsPathToWSLMount } from '../utils/wslUtils';
import { validateCustomCommandResume, customResumeAgentType, effectiveCustomResume, reportedSessionIdLinePattern, AGENT_FARM_HOST_ENV } from '../../../shared/types/customCommandResume';
import { prepareSessionWorkspace, sessionGitCeiling, sessionWorkspacePath } from './sessionWorkspace';
import { withWholeSessionInstructions } from './agents/codexInstructionLimit';
import { agentFarmLaunchHarness } from './chatTabs/launch';
import { readSessionForLaunch } from './orchestrationSessionStore';
import { terminalSnapshot, withSnapshotEnv } from './agentFarm/sessionSnapshot';
import { profilesOn } from './agentFarm/profilesFeature';
import { getAppDirectory, PANE_INSTANCE_ENV, paneInstanceTag } from '../utils/appDirectory';
import { updateHoldIsLive } from './updateRestoration';
import { noteContextPath } from './noteFiles';
import { panePortFor } from './panePort';
import { codexResumeBase, claudeResumeBase, hasClaudeResumeFlag, isPlainAgentCommand, directAgentArguments } from './agents/agentIdentity';
import { isStandardCustomResume } from '../../../shared/types/customCommandResume';
import { wslClaudeConversations } from './agentTranscript/claude';
import { openConversations } from './chatTabs/openConversations';
import { canReadClaudeTranscripts, findClaudeSessionTranscript } from './claudeSessionTranscript';
import { isOrchestrationInternalSessionId } from '../../../shared/types/orchestrationSession';
import * as pty from '@lydell/node-pty';
import { EventEmitter } from 'events';
import { filterSyncBlockClears, SYNC_END } from './syncBlockClearFilter';
import { moveHoldError } from './sessionMove/moveHold';
import { ToolPanel, TerminalPanelState, accountSignInOf, commandOf, pausedMarkOf, type TerminalCommand, type TerminalConversationReport, type TerminalPausedMark, type TerminalRelaunch, type TerminalRelaunchFailure, type TerminalRelaunchRequest } from '../../../shared/types/panels';
import { MISSION_CONTROL_VIEWER_PREFIX } from '../../../shared/types/missionControl';
import { getPaneDaemonEventSink, getPaneEventSink, getPtyHostRuntime, getRuntimeConfigManager, type PtyHandleLike, type PtyHostRuntime } from '../core/runtime';
import { panelManager } from './panelManager';
import { resolveTerminalPanelKind } from './terminalPanelKind';
import { isAgentTypedIntoShell } from '../../../shared/utils/terminalDock';
import * as path from 'path';
import { promises as fs } from 'fs';
import * as os from 'os';
import { randomUUID } from 'crypto';
import { getShellPath, warmShellPath } from '../utils/shellPath';
import { terminalTiming } from '../utils/terminalTiming';
import { appendAnsiSafe, trimAnsiSafe } from '../utils/ansiTrim';
import { databaseService } from './database';
import { paneScratchDirectory } from './paneScratch';
import { ProjectEnvService, type ResolvedProjectEnv } from './projectEnvVars';
import { ShellDetector } from '../utils/shellDetector';
import type { AnalyticsManager } from './analyticsManager';
import { getWSLShellSpawn, buildWSLENV, listWSLDistributions, WSLContext } from '../utils/wslUtils';
import { getGitAttributionEnv } from '../utils/attribution';
import { interactiveTerminalEnv } from '../utils/inheritedProcessEnv';
import { createShellStartupPromptWatcher } from './shellStartupPrompts';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import { isProcessAlive, listProgramsUnderShell, programsUnderShell, readProcessTable, waitForProcessesToExit } from '../utils/processTree';
import { ArchiveProcessTracker, type ArchiveProcessIdentity } from './archiveProcessTracker';
import {
  type FlowControlRecord,
  createFlowControlRecord,
  disposeFlowControlRecord,
  onAck as flowControlOnAck,
  onPtyBytes as flowControlOnPtyBytes,
} from '../ptyHost/flowControl';
import { sharedEmulatorThread, type RemoteTerminalEmulator, type TerminalEmulatorHostConnection } from './terminalEmulatorClient';
import type { ScreenState } from './terminalEmulatorHost';
import { AgentStatusMonitor } from './agentStatus/agentStatusMonitor';
import { hasConfiguredCodexScreen, piComposer } from '../ipc/runpaneComposerEvidence';
import { runpaneWaits, terminalMidTurn, terminalRestsWithBackgroundWork } from './agentStatus/midTurn';
import type { TerminalWorkerEvidence } from './sessionWorkers';
import { blockedPromptKey, blockedScreenLines, detectAgentState } from './agentStatus/manifestEngine';
import { CLAUDE_MANIFEST, CODEX_MANIFEST, CURSOR_MANIFEST, PI_MANIFEST, getManifestForAgent } from './agentStatus/manifests';
import { syncClaudeTabTitle } from './claudeTabTitle';
import { detectionFromProgramStatus, programStatusQueryReply } from './agentStatus/programStatus';
import { paneStartsAgent, prefersBundledConpty, spawnOnBundledConpty, withoutConsoleQueryAnswers } from '../ptyHost/bundledConpty';
import { isProgramResumeCommand, newProgramResumeToken, PROGRAM_RESUME_TOKEN_ENV, ProgramResumeRecords } from './programResume/programResume';
import { displayProgramResumeCommand, prepareProgramResumeLaunch } from './programResume/resumeLaunch';
import { MAX_TERMINAL_GRID, type TerminalResizeOptions, type TerminalSizeAnswer, type TerminalSizeEvent } from '../../../shared/types/terminalSize';
import { thisMachineName } from './approvals/approvalStore';
import { TerminalSizeOwners } from './terminalSizeOwners';
import type { AgentDetectionResult, AgentState, PanelAgentStatusEvent } from '../../../shared/types/agentStatus';
import type { PaneEventArgument } from '../core/eventSink';
import { STREAM_FRAME_MS } from '../../../shared/constants/streamCadence';

const OUTPUT_BATCH_INTERVAL = STREAM_FRAME_MS; // wider window reduces TUI flicker
const OUTPUT_BATCH_INTERVAL_INTERACTIVE = 8;
/** Output after a quiet spell goes out once reads pause this long: in the app, the reads of one `less` or `vim` redraw arrive up to ~2 ms apart. */
const OUTPUT_SETTLE_MS = 3;
const INTERACTIVE_OUTPUT_WINDOW_MS = 200;
/** What a pause did: the tabs it stopped, and why any could not be paused. */
export interface PauseOutcome {
  paused: string[];
  failed: Array<{ panelId: string; error: string }>;
}

/** Pause sends Ctrl+C twice, this far apart, then waits for agents to exit before stopping the tab (as quit does). */
const PAUSE_SECOND_INTERRUPT_MS = 200;
/** A queued relaunch (T-171) checks the lead's turn this often, and needs it ended this long. */
const RELAUNCH_POLL_MS = 1_000;
const RELAUNCH_IDLE_MS = 3_000;
/** A restarted lead that exits within this long without Agent Farm's ID line failed (D4-A). */
const RELAUNCH_WATCH_MS = 20_000;
const RELAUNCH_WATCH_POLL_MS = 250;
/** How long past its watch a resolved relaunch still counts as launching, for one whose command never got written. */
const RELAUNCH_LAUNCHING_GRACE_MS = 10_000;
const PAUSE_EXIT_WAIT_MS = 2000;
const OUTPUT_BATCH_INTERVAL_HIDDEN = 250; // ms — background / hidden cadence to cut IPC wake-up cost
const OUTPUT_BATCH_SIZE = 131072; // 128KB — timer-based flush preferred; size trigger is safety net
const OUTPUT_BATCH_SIZE_HIDDEN = 80_000; // 80KB — cap hidden flush size to avoid foreground backpressure churn
const MAX_CONCURRENT_SPAWNS = 3;
/** How often a running agent's own log is read for its conversation id until one is found (`session.idLog`). */
const LOGGED_SESSION_ID_POLL_MS = 5000;
/** How long a save waits for that log's last word before saving what it has. */
const FINAL_LOGGED_SESSION_ID_READ_MS = 1000;
const AGENT_STATUS_POLL_MS = 500; // cadence for re-deriving blocked/working/done from the live screen
/** After a script run by Pane's own shell program is seen holding the foreground, check again this often. */
const PROGRAM_EXIT_RECHECK_MS = 5_000;
/** How much of a terminal's latest output is searched for a sign-in link; the longest links are a few thousand characters. */
const SIGN_IN_LINK_WINDOW = 16_000;
/** On Windows each look for a reported program's exit reads the process table, so quiet tabs are asked less and less often. */
const PROGRAM_EXIT_RECHECK_MAX_MS = 60_000;
/** Nobody waits for that read, so on a busy computer it may take longer than others: one cut short costs as much and answers nothing. */
const PROGRAM_EXIT_READ_TIMEOUT_MS = 15_000;
/** How long a program found under a shell counts as running by its pid alone. Windows gives the pid of an ended process to a new one. */
const SHELL_PROGRAMS_TRUST_MS = 10 * 60_000;
/** How often Pane checks that the owners of OSC 7577 resume records are still running. */
const RESUME_OWNER_CHECK_MS = 5_000;

/** The account Pane runs as; a resume record is run only by the account that accepted it. */
function currentUserName(): string {
  try {
    return os.userInfo().username;
  } catch {
    return '';
  }
}

/** Pane offers OSC 7577 unless it runs as root or SYSTEM, where a reported command would run with those rights. */
function programResumeAllowed(): boolean {
  if (process.getuid?.() === 0) return false;
  return process.platform !== 'win32' || currentUserName().toUpperCase() !== 'SYSTEM';
}
/** Pause between moving to "Yes, I accept" and confirming, so Claude's menu takes the keys one at a time. */
const BYPASS_WARNING_CONFIRM_DELAY_MS = 300;
/** Consecutive status polls whose screen must show an agent's signature before Pane adopts it. */
const SCREEN_SIGNATURE_MATCHES = 2;
// Characters kept of each terminal's output; a live buffer runs up to 10% past these before it is cut (appendAnsiSafe).
const MAX_SCROLLBACK_BUFFER_SIZE = 500_000; // normal shell history
const MAX_ALTERNATE_SCREEN_BUFFER_SIZE = 100_000; // recent TUI redraw state
const MIN_PTY_COLS = 20;
const MIN_PTY_ROWS = 5;
/** How often the host looks for remote screens that went silent. */
const SILENT_SCREEN_CHECK_MS = 5_000;
/** Reads of a snapshot whose terminal keeps changing size before it is sent as is. */
const SNAPSHOT_SIZE_READS = 3;

function sameSize(a: { cols: number; rows: number }, b: { cols: number; rows: number }): boolean {
  return a.cols === b.cols && a.rows === b.rows;
}
const FORCED_REDRAW_TRANSITION_MS = 50;
const FORCED_REDRAW_SETTLE_MS = 80;
const SHELL_PROMPT_SETTLE_MS = 300;
const SHELL_PROMPT_FALLBACK_MS = 5000;
/** A launcher's `AGENT_FARM_SESSION_ID=<id>` or `PANE_AGENT_SESSION_ID=<id>` line, on a line of its own. */
const REPORTED_SESSION_ID_LINE = reportedSessionIdLinePattern();
// Held initial input for an agent is staged, then submitted with its own
// Enter once the agent has echoed it and gone quiet for a moment.
const INPUT_SETTLE_POLL_MS = 50;
const INPUT_SETTLE_QUIET_MS = 300;
const INPUT_SETTLE_MAX_MS = 3000;
/** A key pressed this recently may not be on the screen yet. */
const VIEWER_TYPING_MS = 1_000;
const CLAUDE_INPUT_SETTLE_MIN_MS = 150;
const CODEX_INPUT_SETTLE_MIN_MS = 500;
const CODEX_SUBMIT_SEQUENCE = '\x1b[13;5u\r';
// A launch command whose shell is back in the foreground this long after the
// command was written has exited (or never started an agent).
const LAUNCH_EXIT_GRACE_MS = 1500;
/** Codex's footer: its model (`gpt-5.1-codex` or `GPT-6-Astra medium`), then more after a dot. Shell themes draw that dot too (`repo · main $`), so the model has to be there. */
const CODEX_FOOTER = /^\s*gpt-\d[\w.-]*(?: \w+)* · /iu;
/**
 * The screen ends in a shell's empty prompt: its last line ends in `$`, `%`, `#` or `>`, or starts or ends in a theme's
 * `❯` or `➜`. Codex's own is `›`, with its footer below: `45%`, or its model and folder (`gpt-5.1-codex · ~/src/C#`).
 */
const endsAtShellPrompt = (screenText: string): boolean => {
  const last = screenText.trimEnd().split('\n').at(-1) ?? '';
  return /^\s*[❯➜]\s|[❯➜]$/u.test(last) || (!CODEX_FOOTER.test(last) && /(?:[$#>]|(?:^|\W)%)$/u.test(last));
};
// Held starting message for a launch whose agent Pane has not identified:
// given up (never typed) after this long without an agent or a blocking prompt.
const HELD_INPUT_AGENT_WINDOW_MS = 30_000;
// How long after the submit key the composer is read to log the outcome.
const INPUT_OUTCOME_DELAY_MS = 1500;
// A destroyed terminal's processes get this long to exit after the hangup. A
// shell leaves within milliseconds; the grace covers an agent flushing its
// transcript. Survivors are then killed, and the rest of the budget is spent
// confirming they are gone.
const PROCESS_EXIT_GRACE_MS = 3000;
const PROCESS_EXIT_TIMEOUT_MS = 8000;
// On quit, agents have already had Ctrl+C and two seconds to leave, and a
// shell exits within milliseconds of its hangup: anything still alive after
// this is not leaving on its own. The whole snapshot-and-kill step is capped
// well inside the 30 s forced exit in index.ts, so the cleanup after it runs.
const QUIT_EXIT_GRACE_MS = 500;
const QUIT_KILL_TIMEOUT_MS = 2000;
const QUIT_TEARDOWN_TIMEOUT_MS = 8000;
// Formal ceiling for the restore/getState replay payload (now the emulator
// serialization for normal buffers, raw ANSI log otherwise). Peer consensus:
// Orca (TERMINAL_SCROLLBACK_REPLAY_BYTE_LIMIT) and Superset (MAX_HISTORY_SCROLLBACK_BYTES) both use
// 512 * 1024. The 2500-line emulator serialization sits well under this in
// practice; the cap is a backstop against pathological payloads.
export const MAX_RESTORE_PAYLOAD_SIZE = 512 * 1024;

import {
  CLI_AGENT_TYPES,
  CliAgentType,
  isShellProcessName,
  isVersionedExecutableName,
  normalizeProcessName,
  resolveAgentTypeFromCommand,
  resolveAgentTypeFromExecutablePath,
  resolveAgentTypeFromProcessName,
} from './agents/agentIdentity';
import { readPanelAgentReport } from './agentReport';
import { agentFrameOnScreen, claudeFolderTrustKey, detectAgentComposer, detectAgentFromScreen, isRule, showsCodexSecurityBanner } from './agents/agentScreenSignature';
import { readForegroundExecutablePath, readForegroundGroupMembers, readForegroundProcessGroup, readShellsWithJobs, type ForegroundGroup, typedAtPrompt } from '../utils/foregroundProcess';
import { buildCursorLaunchCommand, createCursorReadyDetector, extractCursorChatId } from './agents/cursorLaunch';
import { assertDirectOpenCodeLaunchCommand, extractOpenCodeSessionId, openCodeSessionLaunchError, resolveOpenCodeLaunchCommand } from './agents/opencodeLaunch';
import {
  clearPanelSessionIdLog,
  extractExitSessionId,
  matchExitSessionId,
  readLoggedSessionId,
  readLoggedSessionIdFromFile,
  readPanelLoggedSessionIdSync,
  resolveSessionFlagLaunch,
  usesPanelSessionIdLog,
  withSessionIdLog,
} from './agents/chosenSessionLaunch';
import { availableDirectories, paneProject, type AvailableDirectories } from './projectDirectories';
import { terminalFolderAccess, withSessionFolderAccess } from './agents/sessionFolderAccess';
import { agentConfig, agentLabel, agentTerminalCommand } from '../../../shared/agents';
import { isPosixShell, quoteShellWord } from './agents/shellWord';
import { claudePermissionPending, CONVERSATION_HOOK, withClaudePromptHooks } from './claudePrompts';
import { forgetTab } from './tabListener';
import { grantPaneMcp, paneMcpConfigEnv, paneMcpTabSettings, terminalUsesPaneMcp, withMcpConfigFile, withPaneMcpConfig } from './paneMcpEndpoint';
import { holdOpenUntilExit } from '../utils/holdTerminalOpen';
import { agentAccountVendor, originalAccount } from '../../../shared/types/agentAccounts';
import { accountEnv, accountShellPrefix, claudeMcpServersFile, refuseUnreachableAccount, requireTabAccount, tabAccounts, type RunningAccount, type TabAccounts } from './agentAccounts';
import { PANE_MCP_TOKEN_ENV, PANE_MCP_URL_ENV } from './paneMcpNames';
import {
  bracketedPaste,
  canLaunchWithPromptFile,
  isLongPrompt,
  normalizePromptNewlines,
  promptFileShellWord,
  stripTrailingNewlines,
} from './agents/promptDelivery';
import { getPaneChatPanelId, ONBOARDING_HANDOFF_PREFERENCE, PANE_ONE_TIME_PROMPT_OPENING, promptForAgent } from '../../../shared/types/paneChat';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUuid(value: string | undefined): value is string {
  return value !== undefined && UUID_PATTERN.test(value);
}

async function checkWSLTerminal(distribution: string): Promise<void> {
  const next = 'Run `wsl.exe --list --quiet` in PowerShell and check that WSL and the selected distribution are installed.';
  if (!distribution.trim()) {
    throw new PaneError('ERR_WSL_UNAVAILABLE', 'The repository has no WSL distribution configured.', next);
  }
  let installed: string[];
  try {
    installed = await listWSLDistributions();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new PaneError('ERR_WSL_UNAVAILABLE', `Could not find wsl.exe (${reasonOf(error)}).`, next);
    }
    // A cold WSL start can outlast the listing timeout even when the terminal can open.
    console.warn(`[TerminalPanelManager] Could not list WSL distributions. Trying ${distribution} anyway:`, error);
    return;
  }
  if (!installed.some(name => name.toLowerCase() === distribution.toLowerCase())) {
    throw new PaneError('ERR_WSL_UNAVAILABLE', `WSL distribution '${distribution}' is not installed. Available: ${installed.join(', ') || 'none'}`, next);
  }
}

// A Session can save the default "CLI reports its ID" template even for plain
// Claude. The native launch assigns an ID before the WSL hook can report one.
function plainWslClaudeSession(command: string, state: TerminalPanelState): boolean {
  if (!state.orchestrationSessionId || state.sshHost || state.preserveLaunchCommand || state.launchMode === 'wrapped'
    || !state.customResume || !isStandardCustomResume(state.customResume) || !/^claude(?:\s|$)/.test(command)) return false;
  const args = state.agentType && directAgentArguments(command, state.agentType, 'linux');
  return !!args && !args.some(arg => arg === '--' || arg.startsWith('#') || arg === '--no-session-persistence')
    && !command.includes('--session-id') && !hasClaudeResumeFlag(command);
}

const relaunchRollbackSchema = boundary.object({
  agentProfile: boundary.optional(boundary.object({ ref: boundary.string, hash: boundary.string })),
  agentFarmSnapshot: boundary.optional(boundary.string),
  launchCommand: boundary.optional(boundary.string),
  failed: boundary.string,
  backOn: boundary.string,
});

const relaunchSchema = boundary.object({
  initialCommand: boundary.nonEmptyString,
  resumeFlag: boundary.optional(boundary.union(boundary.literal('switch-profile'), boundary.literal('reload'))),
  agentFarmSnapshot: boundary.optional(boundary.string),
  divider: boundary.string,
  previous: boundary.object({ initialCommand: boundary.optional(boundary.string), agentFarmSnapshot: boundary.optional(boundary.string) }),
  rollback: boundary.optional(relaunchRollbackSchema),
  requestedAt: boundary.string,
});

/** A tab's waiting relaunch as saved (T-171), or undefined when there is none or it can't be read. */
function decodeTerminalRelaunch(value: TerminalPanelState['pendingRelaunch']): TerminalRelaunch | undefined {
  return value === undefined ? undefined : decodeOptionalBoundary(value, relaunchSchema);
}

/** Agent Farm's own refusal in a launch's output: its last `error: …` line, without the prefix. */
function relaunchRefusal(output: string): string | undefined {
  return output.split(/\r?\n/).map(line => line.trim()).filter(line => /^error:\s/i.test(line)).at(-1)?.replace(/^error:\s*/i, '');
}

/**
 * What a restart's command prints once it exits, where Pane can't see the foreground process (Windows,
 * WSL, ptyHost): `PANE_RELAUNCH_EXIT=<nonce>:<code>`. The code is printed by the shell, so the typed
 * command (which shows `$?` or `%ERRORLEVEL%` there) never matches it (review #1886). Only the line's
 * arrival counts: cmd expands `%ERRORLEVEL%` when it reads the line, so its code is the one before.
 */
function relaunchExitSuffix(nonce: string, shellType: string | undefined): string {
  const shell = normalizeProcessName(shellType ?? '');
  if (shell === 'cmd') return ` & echo PANE_RELAUNCH_EXIT=${nonce}:%ERRORLEVEL%`;
  if (shell === 'powershell' || shell === 'pwsh') return `; echo "PANE_RELAUNCH_EXIT=${nonce}:$LASTEXITCODE"`;
  if (shell === 'fish') return `; echo PANE_RELAUNCH_EXIT=${nonce}:$status`;
  return `; echo PANE_RELAUNCH_EXIT=${nonce}:$?`;
}

/** The last line a launch printed, for a failure that said nothing of its own. */
function lastOutputLine(output: string): string | undefined {
  return output.split(/\r?\n/).map(line => line.trim()).filter(line => line && !/[$#%>]$/.test(line) && !line.startsWith('PANE_RELAUNCH_EXIT=') && !line.includes('echo PANE_RELAUNCH_EXIT=')).at(-1);
}

/**
 * An OSC or CSI sequence, or a lone ESC, that the text ends inside of. Both are length-capped: output
 * that opens a sequence and never closes it is released as text instead of being held, and rescanned,
 * with every chunk.
 */
// oxlint-disable-next-line eslint/no-control-regex -- ESC and BEL delimit the sequences this holds back
const UNCLOSED_ESCAPE = /^\x1b(?:\][^\x07\x1b]{0,4096}\x1b?|\[[0-?]{0,256}[ -/]{0,16}|)$/u;
/** The longest `UNCLOSED_ESCAPE` match: `ESC ]`, 4,096 characters of two UTF-16 units each, then the ESC of a split `ESC \`. */
const UNCLOSED_ESCAPE_MAX = 2 + 4096 * 2 + 1;

/** The unclosed escape sequence at the end of `text`, or '' when there is none. Reads only the end of the text. */
function unclosedEscapeTail(text: string): string {
  const end = text.slice(-UNCLOSED_ESCAPE_MAX);
  const last = end.lastIndexOf('\x1b');
  if (last === -1) return '';
  // An ESC in last place may be the first half of the `ESC \` that closes an OSC opened before it.
  const opener = last === end.length - 1 && last > 0 ? end.lastIndexOf('\x1b', last - 1) : -1;
  if (opener !== -1 && UNCLOSED_ESCAPE.test(end.slice(opener))) return end.slice(opener);
  return UNCLOSED_ESCAPE.test(end.slice(last)) ? end.slice(last) : '';
}

function terminalCustomState(state: ToolPanel['state']): TerminalPanelState {
  // SAFETY: TerminalPanelManager owns terminal panels and persists this exact
  // custom-state contract; non-terminal panel states never enter these paths.
  return (state.customState ?? {}) as TerminalPanelState;
}

export interface TerminalPanelSnapshot {
  initialized: true;
  scrollbackBuffer: string;
  alternateScreenBuffer: string;
  /** Plain text for the current emulated viewport. */
  screenText?: string;
  shellPromptRow?: number;
  isAlternateScreen: boolean;
  activityStatus: 'active' | 'idle';
  lastActivityTime: string;
  isCliPanel?: boolean;
  isCliReady?: boolean;
  agentType?: CliAgentType;
  agentSessionId?: string;
  /**
   * Live PTY dimensions. A secondary viewer must render at exactly these
   * dimensions: agent TUIs emit absolute cursor positioning, so replaying
   * their output into a differently-sized terminal wraps every line and
   * scrolls without end.
   */
  cols?: number;
  rows?: number;
}

/**
 * IPty-compatible shim over a ptyHost `PtyHandle`.
 *
 * When the `usePtyHost` setting is on and the supervisor is available,
 * terminal spawns route through the ptyHost UtilityProcess and we get back a
 * `PtyHandle` whose methods are async. The managers treat the
 * `TerminalProcess.pty` field as a sync `IPty`; this shim preserves that
 * assumption by fire-and-forgetting the async calls (errors logged, not
 * awaited at call sites) and exposing `pid`/`cols`/`rows` synchronously.
 *
 * Critical: `pid` is cached from the spawn response so the synchronous
 * `.pid` reads in `getSessionPids()` and `killProcessTree` keep working.
 */
class PtyHandleShim implements pty.IPty {
  readonly pid: number;
  cols: number;
  rows: number;
  readonly process = 'ptyHost';
  handleFlowControl = false;
  readonly ptyId: string;
  private readonly handle: PtyHandleLike;
  /** Monotonic resize ordinal; only the latest call may confirm cols/rows. */
  private resizeSeq = 0;
  /** The size of a resize the host has not confirmed yet. */
  pendingSize: { cols: number; rows: number } | null = null;

  constructor(handle: PtyHandleLike, cols: number, rows: number) {
    this.handle = handle;
    this.ptyId = handle.id;
    this.pid = handle.pid;
    this.cols = cols;
    this.rows = rows;
  }

  readonly onData = (listener: (data: string) => void): pty.IDisposable => {
    return this.handle.onData(listener);
  };

  readonly onExit = (
    listener: (e: { exitCode: number; signal?: number }) => void,
  ): pty.IDisposable => {
    return this.handle.onExit((exitCode, signal) => {
      listener({
        exitCode: exitCode ?? 0,
        signal: signal === null ? undefined : signal,
      });
    });
  };

  resize(columns: number, rows: number): void {
    // Confirm dims only after the async host resize succeeds so dedupe never
    // compares against an unconfirmed size. The sequence check stops an older
    // in-flight resize from overwriting a newer confirmed size when promises
    // resolve out of order.
    const seq = ++this.resizeSeq;
    this.pendingSize = { cols: columns, rows };
    this.handle.resize(columns, rows).then(() => {
      if (seq === this.resizeSeq) {
        this.cols = columns;
        this.rows = rows;
        this.pendingSize = null;
      }
    }).catch((err) => {
      if (seq === this.resizeSeq) this.pendingSize = null;
      console.warn('[ptyHost] resize failed', err);
    });
  }

  clear(): void {
    // No-op on non-Windows; ptyHost does not currently expose a clear RPC.
  }

  write(data: string | Buffer): void {
    const str = Buffer.isBuffer(data) ? data.toString() : data;
    this.handle.write(str).catch((err) => {
      console.warn('[ptyHost] write failed', err);
    });
  }

  kill(signal?: string): void {
    // SAFETY: IPty supplies Node signal names; the ptyHost handle narrows the
    // legacy node-pty string signature to NodeJS.Signals.
    this.handle.kill(signal as NodeJS.Signals | undefined).catch((err) => {
      console.warn('[ptyHost] kill failed', err);
    });
  }

  pause(): void {
    this.handle.pause().catch((err) => {
      console.warn('[ptyHost] pause failed', err);
    });
  }

  resume(): void {
    this.handle.resume().catch((err) => {
      console.warn('[ptyHost] resume failed', err);
    });
  }
}

/** The size a terminal has, or is being given. */
function currentSize({ pty }: TerminalProcess) {
  const { cols, rows } = (pty instanceof PtyHandleShim ? pty.pendingSize : null) ?? pty;
  return { cols, rows };
}

/** One teardown of a terminal, and what it learns on the way. Only a terminal being destroyed has one. */
interface TerminalTeardown {
  /** Settles when the terminal is destroyed. Every `destroyTerminal` caller gets this one. */
  finished: Promise<void>;
  /** Settles once what the destroyed terminal left running is gone or given up on. Never rejects. */
  reaped?: Promise<void>;
  /** The PTY's exit, when it came while the teardown was still saving. */
  exit?: { exitCode: number; signal?: number };
}

/** A typed starting message waiting for the agent's input box. Only a terminal still holding one has it. */
interface HeldInitialInput {
  /** When the hold last had a reason to keep waiting. */
  since: number;
  /** The panel already says why the message is waiting. */
  noted?: boolean;
  /** Pane is reading whether the agent has exited; after an answer that it has, not before this time. */
  checkingExit?: boolean;
  checkExitAfter?: number;
}

interface TerminalProcess {
  launchCwd: string;
  /** The PTY is a `runpane run` tab's command itself, not a shell around it. */
  runsCommand?: boolean;
  /** What asked `runsCommand`'s program to stop, set before it is signalled. */
  commandStoppedBy?: TerminalCommand['stoppedBy'];
  /** Everything `runsCommand`'s program had running when it was asked to stop, for teardown to end. */
  stopTracker?: ArchiveProcessTracker;
  /** Earlier output of `runsCommand`'s program is missing from what was last saved. */
  outputTruncated?: boolean;
  pty: pty.IPty;
  /** Host-allocated PTY id when routed through ptyHost; undefined under legacy `pty.spawn`. */
  ptyId?: string;
  /** True when `pty` is a `PtyHandleShim` wrapping a ptyHost handle. */
  isPtyHost: boolean;
  panelId: string;
  sessionId: string;
  scrollbackBuffer: string;
  alternateScreenBuffer: string;
  /** Authoritative xterm-compatible model of the live PTY byte stream. */
  screenEmulator?: RemoteTerminalEmulator;
  /**
   * Windows, when the PTY started on the ConPTY node-pty bundles: the main
   * process answers `CSI c` and `CSI 6 n`, drops a renderer's answers to them,
   * and writes the OSC 7501 reply plainly (ptyHost/bundledConpty.ts).
   */
  answersConsoleQueries?: boolean;
  /** Coalesces teardown callers and prevents callbacks from reviving a closing terminal. */
  destroying?: TerminalTeardown;
  lastActivity: Date;
  lastOutputAt?: Date;
  outputGeneration: number;
  isWSL?: boolean;
  extraDirectories?: AvailableDirectories['folders'];
  /**
   * WSL context captured at spawn time. Stored so `respawnAll` can re-inject
   * the same distro / user / WSLENV propagation after a ptyHost supervisor
   * restart without needing to reconstruct it from project state.
   */
  wslContext: WSLContext | null;
  /**
   * Flow-control bookkeeping (pending bytes, pause state, safety timer,
   * `pauseRpcInFlight` gate). Lives on the shared `FlowControlRecord` so the
   * same state-machine semantics apply to both the legacy `pty.spawn` path
   * and the ptyHost `usePtyHost` path.
   */
  flowControl: FlowControlRecord;
  // Output batching
  outputBuffer: string;
  outputFlushTimer: ReturnType<typeof setTimeout> | null;
  // Visibility-driven cadence: true → OUTPUT_BATCH_INTERVAL + renderer writes,
  // false → OUTPUT_BATCH_INTERVAL_HIDDEN + main-process scrollback only.
  isVisible: boolean;
  // Alternate screen buffer tracking — universal TUI detection signal
  isAlternateScreen: boolean;
  /** CLI agent driving this panel, when any — selects the status-detection manifest. */
  agentType?: CliAgentType;
  /** Basename of the shell Pane spawned, to tell its prompt from a program running in it. */
  shellProcessName?: string;
  interactiveOutputUntil?: number;
  /** `performance.now()` of the last batch sent to the renderer; a visible panel's batch interval counts from it. */
  lastOutputFlushAt?: number;
  /** `performance.now()` of the first read buffered after a quiet spell; that output goes out within one interval of it. */
  quietOutputSince?: number;
  /** Foreground and screen evidence until a launch's agent is confirmed. */
  agentProbe?: AgentProbe;
  /** The agent showed its own working signal since it last went idle. */
  workedVisibly?: boolean;
  /** Reason sent with the last `panel:agentStatus` event. */
  lastStatusPromptKey?: string;
  /** When the next foreground read may check whether the program behind an OSC 7501 record exited. */
  programExitCheckAfter?: number;
  /** When the next check may read whether an agent typed into this plain shell exited. */
  agentExitCheckAfter?: number;
  /** The wait before that check looks again; it doubles after each look that changes nothing. */
  agentExitCheckWait?: number;
  /** Windows: when that check last looked. */
  agentExitCheckedAt?: number;
  /** What an agent that exited left on screen (agentFrameOnScreen): it is not that agent running again. */
  leftAgentFrame?: string;
  /** The wait before the next Windows exit check; it doubles while the program is still there. */
  programExitCheckWait?: number;
  /** What the last Windows exit check found running under the shell. */
  shellPrograms?: { pids: number[]; readAt: number };
  /** OSC 7577 resume records, present when this terminal was given a token. */
  programResume?: ProgramResumeRecords;
  /** Record owners whose pid this machine can see; their record ends when they exit. */
  resumeOwners?: Set<number>;
  resumeOwnersCheckedAt?: number;
  /** Owners found gone on the last check, while the shell was running. */
  resumeOwnersGone?: Set<number>;
  /** The foreground process name at the last status poll. */
  lastForegroundName?: string;
  /** The OSC 7501 done or error record last announced, so each finish is announced once. */
  announcedFinish?: string;
  /** Pane answered Claude's bypass-permissions warning in this terminal. */
  bypassWarningAnswered?: boolean;
  /** Last status scan, reused while the emulator pushes no new screen. */
  lastStatusScan?: { screen: ScreenState; detection: AgentDetectionResult };
  /** When the status poll last saw the screen (text or title) change, for the Session's mid-turn test. */
  screenChangedAt?: number;
  /** A native Claude Session's own folder, whose trust menu the status poll answers until Claude is first ready. */
  claudeTrustFolder?: string;
  /** The accounts the shell started with, and the environment an agent in it inherits (agentAccounts.ts). */
  accounts: TabAccounts;
  spawnEnv: Record<string, string>;
  /** The screen Pane last answered the trust menu on, so one frame gets one key. */
  claudeTrustAnsweredScreen?: ScreenState;
  /** The CLI came up with typed initial input still to send; the status poll sends it. */
  heldInitialInput?: HeldInitialInput;
  /** When Pane wrote the panel's launch command to its shell. */
  launchCommandWrittenAt?: number;
  /** The command line Pane last wrote to launch the panel's program, after resume rewriting. */
  launchedCommand?: string;
  /** Text was typed or pasted since the last Enter; the screen can be behind it. */
  typedSinceEnter?: boolean;
  /** Set only for direct OpenCode launches; status detection calls it on the idle composer frame. */
  onOpenCodeReady?: () => void;
  /**
   * Input written before a native Windows shell is ready, set until its first
   * prompt. Git Bash can discard console input that arrives while it starts.
   */
  heldInput?: string[];
  /** What viewers typed while Pane types its own message (`typeUndisturbed`), written after it. */
  heldViewerInput?: string[];
  viewerInputAt?: number;
  viewerDecisionAt?: number;
  /** The program asked for bracketed paste (`CSI ?2004h`), so a paste reaches it as one. */
  bracketedPasteMode?: boolean;
  pasteModeSequenceTail?: string;
  // DEC Mode 2026 synchronized-output block tracking — persists across chunks
  inSyncBlock: boolean;
  /** See SyncBlockClearFilterState. */
  filterSequenceTail?: string;
  /** Alt-screen state as seen by filterSyncBlockClears (stream-ordered, may
   *  differ transiently from isAlternateScreen which is chunk-granular). */
  filterInAltScreen: boolean;
  capturedAgentSessionId?: string;
  /** Per-panel log file passed via `session.idLog.flag` on direct launches. */
  sessionIdLogFile?: string;
  /** Last conversation id observed from `session.idLog` during this launch. */
  lastLoggedSessionId?: string;
  /** When the agent's own log was last read for its conversation id, and whether that read is still running. */
  loggedSessionIdReadAt?: number;
  loggedSessionIdReadInFlight?: boolean;
  /** A read asked for while one ran or too soon after the last, run once the wait is over. */
  loggedSessionIdReadTimer?: ReturnType<typeof setTimeout>;
  /** Fresh per-PTY challenge; only a post-acceptance harness signal can satisfy it. */
  updateResumeNonce?: string;
  updateResumeReadyId?: string;
  updateResumeReadyBuffer?: string;
  agentSessionScrapeBuffer: string;
  agentSessionAnsiTail?: string;
  /** Agent Farm reported its ID for this launch; later ID lines are agent output. */
  reportedSessionIdLocked?: boolean;
  /** This process's launch: new at every spawn and every launch in its shell. A conversation report counts only for it. */
  launchId: string;
  /** The waiting relaunch (T-171) the command written last applies, bound when it was resolved, and why it ran the old command instead. */
  relaunchApplying?: TerminalRelaunch;
  relaunchRefused?: string;
  /** Where the foreground process can't be seen: the nonce the restart's exit line carries, and its exit code once printed. */
  relaunchExitNonce?: string;
  relaunchExitCode?: number;
  relaunchExitBuffer?: string;
}

/** What detecting an agent saved with its tab, each named with undefined: a save removes only the keys it names. */
const NO_TYPED_AGENT = {
  agentType: undefined, agentDetection: undefined, isCliPanel: undefined, isCliReady: undefined, launchMode: undefined,
  launchCommand: undefined, agentSessionId: undefined, conversationReport: undefined, hasClaudeSessionId: undefined,
} satisfies Partial<TerminalPanelState>;

interface AgentProbe {
  screen?: ScreenState;
  screenAgent?: CliAgentType;
  screenMatches: number;
  processName?: string;
  executableLookupInFlight?: boolean;
}

/** An agent typed into a dock shell also gets launchMode wrapped, but has no launch command. */
export function isWrappedLaunch(panel: ToolPanel): boolean {
  const state = terminalCustomState(panel.state);
  return state.launchMode === 'wrapped' && Boolean(state.initialCommand);
}

const CODEX_AGENT = 'codex';

/** A wrapper can run a different agent on each launch. A lone prompt glyph is also a shell theme. */
export function wrappedComposerAgent(frame: Pick<TerminalPanelSnapshot, 'screenText' | 'shellPromptRow'>, foreground?: TerminalForegroundProcess): CliAgentType | undefined {
  if (foreground?.isShell) return undefined;
  const text = frame.screenText ?? '';
  const screen = frame.shellPromptRow === undefined ? text : text.split('\n').slice(frame.shellPromptRow + 1).join('\n');
  if (!screen.trim() || endsAtShellPrompt(screen)) return undefined;
  const lines = screen.split('\n').map(line => line.trim()).filter(Boolean);
  const last = lines.at(-1) ?? '';
  // A shell can echo the same text after the same glyph. Require independent evidence before Enter.
  if (hasConfiguredCodexScreen(screen) || /^›\s+Ask Codex to do anything[.!]?$/iu.test(last)
    || (resolveAgentTypeFromProcessName(foreground?.name) === CODEX_AGENT && /^›\s+\S/u.test(last))
    || (CODEX_FOOTER.test(last) && /^\s*›(?:\s|$)/mu.test(screen))) {
    return detectAgentComposer(screen, CODEX_AGENT).isPresent ? CODEX_AGENT : undefined;
  }
  const signature = detectAgentFromScreen(screen);
  const claudeFooter = /^(?:\? for shortcuts|⏵⏵ (?:bypass permissions|auto mode|accept edits) on)|shift\+tab to cycle/iu.test(last);
  if (signature && getManifestForAgent(signature) === CLAUDE_MANIFEST
    && (isRule(last) || (claudeFooter && isRule(lines.at(-2))))
    && detectAgentComposer(screen, signature).isPresent) return signature;
  // Cursor and the typed-message agents identify their input boxes in their status manifests.
  return CLI_AGENT_TYPES.find(agent => {
    const manifest = getManifestForAgent(agent);
    if (manifest === CLAUDE_MANIFEST || manifest === CODEX_MANIFEST) return false;
    if (manifest === CURSOR_MANIFEST) {
      let row = lines.length - 1;
      if (/^(?:[A-Z]:[\\/]|[~/]).* \| .+/iu.test(last)) row--;
      if (/^▀{3,}$/u.test(lines[row])) row--;
      if (!/^[→⌆]\s+(?:Add a follow-up|Plan, search, build anything)$/iu.test(lines[row])) return false;
    }
    if (manifest === PI_MANIFEST && piComposer(screen) === undefined) return false;
    return detectAgentState(manifest, { screen, oscTitle: '', oscProgress: '' }).matchedRuleId === 'idle_composer';
  });
}

/** The program in the foreground of a panel's PTY, when the platform can tell. */
export interface TerminalForegroundProcess {
  name: string;
  /** The foreground is Pane's own interactive shell, not a program started from it. */
  isShell: boolean;
}
/**
 * Whether a viewer's answer to a terminal query reached the PTY.
 *
 * Reported rather than swallowed so a renderer can be tested for having
 * deferred to the designated viewer, not merely for having stayed silent.
 */
export interface TerminalReplyResult {
  delivered: boolean;
}

const REPLY_DELIVERED: TerminalReplyResult = { delivered: true };
const REPLY_DROPPED: TerminalReplyResult = { delivered: false };

interface CliLaunchResolution {
  commandToRun: string;
  customState: TerminalPanelState;
  isCliCommand: boolean;
  sessionIdLogFile?: string;
  /** The waiting relaunch (T-171) this command applies, and why it runs the tab's old command instead. */
  relaunch?: TerminalRelaunch;
  relaunchRefused?: string;
}

export class TerminalPanelManager extends EventEmitter {
  private terminals = new Map<string, TerminalProcess>();
  /** When a terminal last exited or closed, in ms since the epoch; 0 before any has. */
  private lastRetiredAt = 0;
  /** Panels that had a process in this run; their next spawn is a relaunch. */
  private readonly launchedPanels = new Set<string>();
  // Retiring a PTY is not proof its shell or agent exited. Keep their identities
  // (pid and start time) until the OS confirms exit; a pid alone may since
  // belong to an unrelated process.
  private stoppingProcesses = new Map<string, ArchiveProcessTracker>();
  private sessionTerminations = new Map<string, Promise<void>>();
  private serializedBuffers = new Map<string, string>();
  private readonly visibleViewersByPanel = new Map<string, Map<string, number>>();
  /** Which screen sets each terminal's size. Every size a terminal gets while it runs comes from here. */
  private readonly sizeOwners = new TerminalSizeOwners();
  private silentScreenTimer: ReturnType<typeof setInterval> | undefined;
  private stopForgetting: (() => void) | undefined;
  /** The size and owner each terminal's screens were last told. */
  private readonly announcedSizes = new Map<string, TerminalSizeEvent>();
  private readonly MAX_SCROLLBACK_LINES = 10000;
  private analyticsManager: AnalyticsManager | null = null;

  // Spawn concurrency limiter — prevents CPU spikes when many terminals init at once
  private activeSpawns = 0;
  private spawnQueue: Array<{ resolve: () => void; priority: number }> = [];
  /** One initialization owner per panel; callers joining it observe the same outcome. */
  private readonly terminalInitializations = new Map<string, Promise<void>>();
  /** Tabs whose command `startCommand` is starting. */
  private readonly commandStarts = new Set<string>();
  /** One in-place relaunch per panel; callers joining it observe the same outcome. */
  private readonly shellRelaunches = new Map<string, Promise<boolean>>();

  // At-a-glance agent status (blocked/working/done) for AI/CLI panels.
  private readonly agentStatusMonitor = new AgentStatusMonitor();
  private agentStatusPollTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * Screen models parse PTY output on this host, off the main thread.
   * `readForegroundExecutable` names the program behind a versioned process name;
   * `readForegroundMembers` lists the foreground process group.
   */
  constructor(
    private readonly emulatorHost: () => TerminalEmulatorHostConnection = sharedEmulatorThread,
    private readonly readForegroundExecutable: (shellPid: number) => Promise<string | undefined> = readForegroundExecutablePath,
    private readonly readForegroundGroup: (shellPid: number) => Promise<number | undefined> = readForegroundProcessGroup,
    private readonly projectEnv: Pick<ProjectEnvService, 'resolveForSession'> = new ProjectEnvService(databaseService),
    private readonly readForegroundMembers: (shellPid: number) => Promise<ForegroundGroup | undefined> = readForegroundGroupMembers,
  ) {
    super();
    this.setMaxListeners(100);
  }

  private quoteCommandArgument(value: string): string {
    return `"${value.replace(/([\\"$`])/g, '\\$1')}"`;
  }

  /**
   * An argument-mode prompt as one literal shell word: its prompt file read by the shell, or the
   * single-quoted text, inside which no POSIX shell expands `!`, `$` or backticks. Only POSIX shells pass a quoted word to the agent unchanged: Windows PowerShell
   * drops embedded `"` when it hands an argument to a native program, and cmd expands `%` and `!`.
   * Elsewhere this is undefined, and the prompt is typed into the agent once it is ready instead.
   */
  private initialPromptWord(customState: TerminalPanelState, shellType: string | undefined): string | undefined {
    const fileWord = customState.initialInputFile ? promptFileShellWord(customState.initialInputFile) : undefined;
    if (fileWord) return fileWord;
    return isPosixShell(shellType) ? quoteShellWord(promptForAgent(customState.initialInput ?? ''), shellType) : undefined;
  }

  /** Claim the starting message for one delivery. A new claim never carries an earlier attempt's error. */
  private claimInitialInput(state: TerminalPanelState): void {
    state.initialInputSentAt = new Date().toISOString();
    state.initialInputError = undefined;
  }

  private hasUnsentArgumentPrompt(customState: TerminalPanelState): boolean {
    return customState.initialInputMode === 'argument' && Boolean(customState.initialInput?.trim()) && !customState.initialInputSentAt;
  }

  /**
   * An argument-mode prompt this shell can't take on the command line is dropped from the launch,
   * never typed in later: nothing proves the agent, and not a bare shell, would read it.
   */
  private dropUnplaceablePrompt(nextState: TerminalPanelState, shellType: string | undefined): void {
    nextState.initialInput = undefined;
    nextState.initialInputFile = undefined;
    nextState.initialInputError = `The starting message was not sent: ${shellType ?? 'this shell'} can't pass it to the agent as one launch argument without changing it, and Pane won't type it where a shell might read it. Paste it into the agent, or send it with runpane panels submit.`;
  }

  /**
   * Whether a new terminal for this context reads POSIX quoting, so a starting message can go on
   * the agent's launch command line. WSL terminals run bash.
   */
  launchShellIsPosix(wslContext?: WSLContext | null): boolean {
    if (wslContext && process.platform === 'win32') return true;
    return isPosixShell(ShellDetector.getDefaultShell(getRuntimeConfigManager().getPreferredShell()).name);
  }

  /**
   * Whether an agent launched in a new terminal for this context can read a
   * long prompt with `"$(cat '<file>')"`: a POSIX shell, not WSL, PowerShell
   * or cmd. Mirrors the shell choice in `initializeTerminal`.
   */
  launchShellReadsPromptFile(wslContext?: WSLContext | null): boolean {
    if (wslContext && process.platform === 'win32') return false;
    const shell = ShellDetector.getDefaultShell(getRuntimeConfigManager().getPreferredShell());
    return canLaunchWithPromptFile(shell.name, false);
  }

  private resolveCliLaunchCommand(
    panelId: string,
    initialCommand: string,
    customState: TerminalPanelState,
    shellType?: string,
    isWSL = false,
    /** Where the tab starts; its saved state has no folder yet on a first launch. */
    cwd = customState.cwd,
  ): CliLaunchResolution {
    const resolution = this.resolveSavedCliLaunchCommand(panelId, initialCommand, customState, shellType, isWSL);
    // From here until it settles, this launch is the relaunch's: a new request waits for it (review #1886).
    if (resolution.relaunch) this.relaunchLaunching.set(panelId, { requestedAt: resolution.relaunch.requestedAt, at: Date.now() });
    if (customState.updateResumeId) {
      const id = customState.updateResumeId;
      const custom = effectiveCustomResume(customState);
      const expectedCustom = custom?.config.resumeTemplate.replace(/\{command\}|\{sessionId\}/g, token => token === '{command}' ? initialCommand : this.quoteCommandArgument(id));
      const exact = expectedCustom
        ? resolution.commandToRun === expectedCustom
        : resolution.commandToRun.includes(id) && reopensConversation(resolution.commandToRun, resolution.customState.agentType);
      if (!exact || resolution.customState.agentSessionId !== id) {
        throw new PaneError('ERR_UPDATE_CONVERSATION', `Panel ${panelId} could not reopen its exact recorded conversation. No command or input was sent.`, 'Review the saved panel and resume the intended conversation manually.');
      }
      resolution.customState = { ...resolution.customState, initialInput: undefined, initialInputFile: undefined, updateResumeId: undefined };
    }
    const state = resolution.customState;
    const plain = resolution.isCliCommand && !state.sshHost && state.launchMode !== 'wrapped' && !state.preserveLaunchCommand;
    const direct = plain && !isWSL;
    const folders = this.terminals.get(panelId)?.extraDirectories;
    const access = folders?.length && plain && !effectiveCustomResume(state)
      ? terminalFolderAccess(state.agentType, initialCommand, resolution.commandToRun, folders, shellType, isWSL, state.sessionFolder)
      : undefined;
    if (access) resolution.commandToRun = access.command;
    if (access?.warning) this.showNotice(panelId, access.warning);
    if (direct && state.agentType === 'claude') {
      const extra = { ...paneMcpTabSettings(panelId, state.agentType), ...access?.settings };
      const merged = withClaudePromptHooks(panelId, resolution.commandToRun, state.cwd ?? process.cwd(), shellType, extra);
      if (!merged && access?.settings) this.showNotice(panelId, 'Pane could not apply extra folders to this launch.');
      resolution.commandToRun = merged ?? resolution.commandToRun;
    }
    if (direct && !effectiveCustomResume(state) && usesPanelSessionIdLog(initialCommand, state.agentType, isWSL ? 'linux' : process.platform)) {
      const withLog = withSessionIdLog(panelId, state.agentType, resolution.commandToRun, shellType);
      resolution.commandToRun = withLog.commandToRun;
      resolution.sessionIdLogFile = withLog.logFile;
    }
    // Only a tab that holds a live token gets the flag: a relaunch in a shell spawned without one stays on stdio.
    if (direct) resolution.commandToRun = withPaneMcpConfig(panelId, state.agentType, resolution.commandToRun, shellType);
    // On an added account Claude doesn't read the person's own MCP servers. They go first, so Pane's file wins a shared name.
    const ownServers = direct ? claudeMcpServersFile(this.terminals.get(panelId)?.accounts.ids.claude) : undefined;
    if (ownServers) resolution.commandToRun = withMcpConfigFile(state.agentType, resolution.commandToRun, shellType, ownServers);
    // Every tab of a Session starts in its folder, and only the Session's own agent has orchestrationSessionId.
    const inSession = state.orchestrationSessionId || isOrchestrationInternalSessionId(panelManager.getPanel(panelId)?.sessionId ?? '');
    if (inSession && !state.sshHost) {
      resolution.commandToRun = withWholeSessionInstructions({
        saved: initialCommand,
        command: resolution.commandToRun,
        // Agent Farm resumes the agent its record names, whatever the tab last saved.
        agent: (effectiveCustomResume({ initialCommand, customResume: state.customResume }) && agentFarmLaunchHarness(state.agentSessionId)) || state.agentType,
        platform: isWSL ? 'linux' : process.platform,
        folder: state.orchestrationSessionId ? sessionWorkspacePath(state.orchestrationSessionId) : cwd,
      });
    }
    return resolution;
  }

  private resolveSavedCliLaunchCommand(
    panelId: string,
    initialCommand: string,
    customState: TerminalPanelState,
    shellType?: string,
    isWSL = false,
  ): CliLaunchResolution {
    const commandAgentType = resolveAgentTypeFromCommand(initialCommand);
    if (customState.orchestrationSessionId && (customState.agentType === 'opencode' || commandAgentType === 'opencode')) {
      try {
        if (customState.customResume) throw new Error('OpenCode Sessions cannot use custom resume settings');
        if (customState.launchMode === 'wrapped') throw new Error('OpenCode Sessions cannot use wrapped launches');
        assertDirectOpenCodeLaunchCommand(initialCommand, !isWSL && /^(?:powershell|pwsh|cmd)(?:\.exe)?$/iu.test(shellType ?? ''));
      } catch (cause) {
        throw openCodeSessionLaunchError(cause);
      }
      customState = { ...customState, agentType: 'opencode', preserveLaunchCommand: false };
    }
    const resume = effectiveCustomResume({ initialCommand, customResume: customState.customResume });
    const wslClaude = isWSL && plainWslClaudeSession(initialCommand, customState);
    if (wslClaude) {
      // Orchestrator panel IDs are composite. A new Session already has a UUID.
      const uuid = /^__orchestration_session_(.+)__$/.exec(customState.orchestrationSessionId ?? '')?.[1];
      const fresh = !customState.customResumeStarted && !customState.wasInterrupted;
      customState = {
        ...customState, customResumeStarted: true, hasClaudeSessionId: customState.hasClaudeSessionId ?? !!customState.agentSessionId,
        agentSessionId: customState.agentSessionId || (fresh && isValidUuid(uuid) ? uuid : undefined),
      };
    } else if (resume) {
      const config = validateCustomCommandResume(resume.config);
      const allocated = config.mode === 'claude' || config.mode === 'generated';
      // A panel launched before Pane recognized Agent Farm may still hold its
      // ID line in saved output; read it once, before the first launch here.
      const recoveredId = resume.source === 'agent-farm' && !customState.agentSessionId && !customState.customResumeStarted
        ? this.recoverReportedSessionId(panelId)
        : undefined;
      const sessionId = customState.agentSessionId || recoveredId || (allocated ? randomUUID() : undefined);
      const hasConversation = Boolean(recoveredId
        || (customState.agentSessionId && (customState.customResumeStarted || customState.wasInterrupted)));
      // Claude resumes only an ID that has a transcript. When Pane can't see
      // the transcripts, trust the recorded conversation like other modes.
      const directClaude = /^claude(?:\s|$)/.test(initialCommand) && config.resumeTemplate.startsWith('{command} ');
      const checkTranscript = config.mode === 'claude' && directClaude && !isWSL && canReadClaudeTranscripts();
      const transcript = checkTranscript && sessionId ? findClaudeSessionTranscript(sessionId) : undefined;
      const shouldResume = hasConversation && (!checkTranscript || Boolean(transcript));
      const template = shouldResume ? config.resumeTemplate : config.initialTemplate || '{command}';
      if (template.includes('{sessionId}') && !sessionId) throw new Error('No session ID is available for this launch template');
      // A Session's switch or Reload (T-171): the first resume after it takes Agent Farm's --switch-profile or --reload.
      const relaunch = decodeTerminalRelaunch(customState.pendingRelaunch);
      // With no launch to resume, the new command would start a new conversation and call it kept: the
      // tab runs its old command, as it would have, and the change goes back (review #1886).
      const relaunchRefused = relaunch?.resumeFlag && !shouldResume
        ? `there was no saved Agent Farm launch to resume, so --${relaunch.resumeFlag} couldn't keep the conversation`
        : undefined;
      const command = relaunchRefused ? relaunch?.previous.initialCommand ?? initialCommand : initialCommand;
      const resumeFlag = shouldResume ? relaunch?.resumeFlag : undefined;
      const commandToRun = template.replace(/\{command\}|\{sessionId\}/g, token =>
        token === '{command}' ? command : this.quoteCommandArgument(sessionId!)) + (resumeFlag ? ` --${resumeFlag}` : '');
      const agentType = customResumeAgentType(config) ?? customState.agentType;
      const launchState: TerminalPanelState = {
        ...customState, agentType, customResumeStarted: true,
        isCliPanel: true, isCliReady: false, wasInterrupted: undefined,
      };
      if (sessionId) launchState.agentSessionId = sessionId;
      if (customState.launchMode === 'wrapped') launchState.launchCommand = customState.launchCommand ?? initialCommand;
      const resolution: CliLaunchResolution = { commandToRun, isCliCommand: true, customState: launchState };
      if (relaunch) resolution.relaunch = relaunch;
      if (relaunchRefused) resolution.relaunchRefused = relaunchRefused;
      return resolution;
    }
    if (customState.launchMode === 'wrapped') {
      // A wrapper runs the agent itself: never rewrite it with session ids,
      // resume flags, or prompt arguments meant for the agent's own CLI.
      if (!customState.agentType) {
        return { commandToRun: initialCommand, customState, isCliCommand: false };
      }
      return {
        commandToRun: initialCommand,
        customState: {
          ...customState,
          isCliPanel: true,
          isCliReady: false,
          launchCommand: customState.launchCommand ?? initialCommand,
          wasInterrupted: undefined,
        },
        isCliCommand: true,
      };
    }

    const agentType = customState.agentType ?? commandAgentType;
    if (customState.preserveLaunchCommand) {
      return { commandToRun: initialCommand, customState, isCliCommand: Boolean(agentType) };
    }
    if (!agentType) {
      return { commandToRun: initialCommand, customState, isCliCommand: false };
    }

    const nextState: TerminalPanelState = {
      ...customState,
      isCliPanel: true,
      isCliReady: false,
      agentType,
      agentDetection: customState.agentDetection ?? (commandAgentType === agentType ? 'command' : 'declared'),
      launchCommand: customState.launchCommand ?? initialCommand,
    };

    const resolution = agentType === 'claude'
      ? this.resolveClaudeLaunch(panelId, initialCommand, customState, nextState, isWSL, isWSL ? 'bash' : shellType)
      : agentType === 'codex'
        ? this.resolveCodexLaunch(panelId, initialCommand, customState, nextState, isWSL ? 'bash' : shellType)
        : agentType === 'cursor'
          ? this.resolveCursorLaunch(panelId, initialCommand, customState, nextState, shellType)
          : agentType === 'opencode'
            ? this.resolveOpenCodeLaunch(initialCommand, customState, nextState, isWSL ? 'bash' : shellType)
          : this.resolveSessionFlag(panelId, agentType, initialCommand, customState, nextState, isWSL);

    // Inline only the conversation hook. WSL can reach the Session's runpane
    // bridge, and Claude accepts only one --settings argument.
    if (resolution && wslClaude && !initialCommand.includes('--settings') && !customState.updateResumeId) {
      resolution.commandToRun += ` --settings ${escapeForBash(JSON.stringify(CONVERSATION_HOOK))}`;
    }
    return resolution ?? { commandToRun: initialCommand, customState: nextState, isCliCommand: true };
  }

  private resolveOpenCodeLaunch(
    initialCommand: string,
    customState: TerminalPanelState,
    nextState: TerminalPanelState,
    shellType?: string,
  ): CliLaunchResolution {
    try {
      const launch = resolveOpenCodeLaunchCommand({
        baseCommand: initialCommand,
        shellType,
        persistedSessionId: customState.agentSessionId,
      });
      return {
        commandToRun: launch.commandToRun,
        customState: {
          ...nextState,
          agentType: 'opencode',
          agentSessionId: launch.sessionId,
          isCliPanel: true,
          isCliReady: false,
          launchCommand: nextState.launchCommand ?? initialCommand,
          wasInterrupted: undefined,
        },
        isCliCommand: true,
      };
    } catch (cause) {
      if (customState.orchestrationSessionId) throw openCodeSessionLaunchError(cause);
      throw cause;
    }
  }

  /**
   * An agent whose session flag and selectors live in the config (`terminal.session`): a
   * Pane-chosen id when the flag also creates the conversation (`paneChoosesId`), otherwise the
   * id captured from an earlier launch.
   */
  private resolveSessionFlag(
    panelId: string,
    agentType: CliAgentType,
    initialCommand: string,
    customState: TerminalPanelState,
    nextState: TerminalPanelState,
    isWSL: boolean,
  ): CliLaunchResolution | undefined {
    const platform = isWSL ? 'linux' : process.platform;
    const direct = !isWSL && !customState.sshHost && customState.launchMode !== 'wrapped' && !customState.preserveLaunchCommand;
    const loggedSessionId = direct && !customState.updateResumeId && usesPanelSessionIdLog(initialCommand, agentType, platform)
      ? readPanelLoggedSessionIdSync(agentType, panelId)
      : undefined;
    const launch = resolveSessionFlagLaunch({
      agent: agentType,
      baseCommand: initialCommand,
      persistedSessionId: loggedSessionId ?? customState.agentSessionId,
      allocate: randomUUID,
      platform,
    });
    if (!launch) return undefined;
    nextState.wasInterrupted = undefined;
    // A command that picks its own conversation replaces any id saved for an earlier command.
    nextState.agentSessionId = launch.sessionId;
    return { commandToRun: launch.commandToRun, customState: nextState, isCliCommand: true };
  }

  private resolveClaudeLaunch(
    panelId: string,
    initialCommand: string,
    customState: TerminalPanelState,
    nextState: TerminalPanelState,
    isWSL = false,
    shellType?: string,
  ): CliLaunchResolution | undefined {
    if (
      !initialCommand.includes('--session-id') &&
      !hasClaudeResumeFlag(initialCommand)
    ) {
      // Apply the current preference to Pane's built-in launch, including a
      // Session folder's settings. Saved custom commands own their flags.
      const agent = nextState.agentType;
      const preset = agent && agentTerminalCommand(agent);
      const sessionId = this.terminals.get(panelId)?.sessionId;
      const folderLaunch = preset && customState.sessionFolder
        ? withSessionFolderAccess({ agent, title: '', command: preset }, customState.sessionFolder).command
        : undefined;
      if (sessionId && preset && (initialCommand === preset || initialCommand === folderLaunch)) {
        const mode = (customState.orchestrationSessionId ? undefined : databaseService.getPermissionMode(sessionId))
          ?? getRuntimeConfigManager().getConfig().defaultPermissionMode;
        if (mode === 'auto' || mode === 'approve') {
          const executable = preset.split(' ')[0];
          const permission = mode === 'auto' ? 'auto' : 'default';
          initialCommand = `${executable} --permission-mode ${permission}${initialCommand.slice(preset.length)}`;
        }
      }
      const existingClaudeSessionId = customState.hasClaudeSessionId && customState.agentSessionId
        ? customState.agentSessionId
        : isValidUuid(customState.agentSessionId)
          ? customState.agentSessionId
          : isValidUuid(panelId)
            ? panelId
            : undefined;
      const claudeSessionId = existingClaudeSessionId ?? randomUUID();
      // An idle launch allocates an ID without creating a transcript, so a tab
      // never sent a message has nothing to resume (#1380). Also resolve old
      // project locations explicitly for pre-cross-project CLIs. Pane checks
      // only a direct `claude` command, which reads Pane's own config dir;
      // otherwise (WSL, a launcher or a command that sets its own config dir,
      // no transcripts folder) it trusts the recorded conversation.
      const checkTranscript = customState.hasClaudeSessionId === true && isValidUuid(existingClaudeSessionId)
        && /^claude(?:\s|$)/.test(initialCommand) && !isWSL && canReadClaudeTranscripts();
      const transcript = checkTranscript ? findClaudeSessionTranscript(existingClaudeSessionId) : undefined;
      const canResumeClaudeSession = customState.hasClaudeSessionId === true && Boolean(existingClaudeSessionId)
        && (!checkTranscript || Boolean(transcript));
      const promptWord = customState.initialInputMode === 'argument' && customState.initialInput?.trim()
        ? this.initialPromptWord(customState, shellType)
        : undefined;
      const initialPromptArg = promptWord ? ` ${promptWord}` : '';

      nextState.hasClaudeSessionId = true;
      nextState.agentSessionId = claudeSessionId;
      nextState.wasInterrupted = undefined;
      if (initialPromptArg && !canResumeClaudeSession) {
        this.claimInitialInput(nextState);
      } else if (!promptWord && !canResumeClaudeSession && this.hasUnsentArgumentPrompt(customState)) {
        this.dropUnplaceablePrompt(nextState, shellType);
      }

      return {
        commandToRun: canResumeClaudeSession
          ? `${claudeResumeBase(initialCommand)} --resume ${this.quoteCommandArgument(transcript ?? claudeSessionId)}`
          : `${initialCommand} --session-id ${claudeSessionId}${initialPromptArg}`,
        customState: nextState,
        isCliCommand: true,
      };
    }

    if (customState.wasInterrupted) {
      nextState.wasInterrupted = undefined;
      return { commandToRun: initialCommand, customState: nextState, isCliCommand: true };
    }

    return undefined;
  }

  private resolveCodexLaunch(
    panelId: string,
    initialCommand: string,
    customState: TerminalPanelState,
    nextState: TerminalPanelState,
    shellType?: string,
  ): CliLaunchResolution | undefined {
    const resumeBase = codexResumeBase(initialCommand);
    if ((customState.wasInterrupted || customState.agentSessionId) && resumeBase !== undefined) {
      nextState.wasInterrupted = undefined;
      if (customState.orchestrationSessionId && !customState.agentSessionId) return { commandToRun: initialCommand, customState: nextState, isCliCommand: true };
      // Quoted for the terminal's own shell: a folder name may hold characters another shell expands.
      const directory = customState.orchestrationWorkspace ?? customState.resumeDirectory;
      const directoryWord = directory && !/(?:^|\s)(?:--cd|-C)(?:=|\s)/.test(initialCommand)
        ? quoteShellWord(directory, shellType)
        : undefined;
      const directoryArg = directoryWord ? ` --cd ${directoryWord}` : '';
      const commandToRun = customState.agentSessionId
        ? `${resumeBase} resume ${this.quoteCommandArgument(customState.agentSessionId)}${directoryArg}`
        : `${resumeBase} resume${directoryArg}`;

      if (customState.agentSessionId) {
        console.log(`[TerminalPanelManager] Resolved interrupted Codex panel ${panelId} to direct resume`);
      } else {
        console.log(`[TerminalPanelManager] Resolved interrupted Codex panel ${panelId} to interactive resume picker`);
      }

      return {
        commandToRun,
        customState: nextState,
        isCliCommand: true,
      };
    }

    const promptWord = customState.initialInputMode === 'argument' && customState.initialInput?.trim() && !customState.initialInputSentAt
      ? this.initialPromptWord(customState, shellType)
      : undefined;
    if (promptWord) {
      this.claimInitialInput(nextState);
      return {
        commandToRun: `${initialCommand} ${promptWord}`,
        customState: nextState,
        isCliCommand: true,
      };
    }
    if (this.hasUnsentArgumentPrompt(customState)) this.dropUnplaceablePrompt(nextState, shellType);

    return undefined;
  }

  private resolveCursorLaunch(
    panelId: string,
    initialCommand: string,
    customState: TerminalPanelState,
    nextState: TerminalPanelState,
    shellType?: string,
  ): CliLaunchResolution | undefined {
    if ((customState.wasInterrupted || customState.agentSessionId) && (!customState.orchestrationSessionId || customState.agentSessionId)) {
      nextState.wasInterrupted = undefined;
      // Older adopted panels stored an already-expanded resume command.
      if (/--resume\b|--continue\b/.test(initialCommand)) {
        return { commandToRun: initialCommand, customState: nextState, isCliCommand: true };
      }
      const commandToRun = customState.agentSessionId
        ? buildCursorLaunchCommand({ baseCommand: initialCommand, resumeChatId: customState.agentSessionId })
        : `${initialCommand} --continue`;

      if (customState.agentSessionId) {
        console.log(`[TerminalPanelManager] Resolved interrupted Cursor panel ${panelId} to direct resume`);
      } else {
        console.warn(`[TerminalPanelManager] Interrupted Cursor panel ${panelId} has no captured chat id; continuing latest chat`);
      }

      return { commandToRun, customState: nextState, isCliCommand: true };
    }

    if (!/--resume\b|--continue\b/.test(initialCommand)) {
      const promptArgument =
        customState.initialInputMode === 'argument' && customState.initialInput?.trim() && !customState.initialInputSentAt
          ? promptForAgent(customState.initialInput)
          : undefined;
      if (promptArgument) {
        this.claimInitialInput(nextState);
      }
      const promptWord = promptArgument ? this.initialPromptWord(customState, shellType) : undefined;
      return {
        commandToRun: buildCursorLaunchCommand({ baseCommand: initialCommand, promptArgument, promptWord, shellType }),
        customState: nextState,
        isCliCommand: true,
      };
    }

    return undefined;
  }

  private async markInitialInputSent(panelId: string): Promise<{
    input: string;
    submitStrategy: NonNullable<TerminalPanelState['initialInputSubmitStrategy']>;
  } | null> {
    const currentPanel = panelManager.getPanel(panelId);
    if (!currentPanel) {
      return null;
    }

    const state = currentPanel.state;
    const customState = terminalCustomState(state);
    if (!customState.initialInput || customState.initialInputSentAt) {
      return null;
    }

    const input = promptForAgent(customState.initialInput);
    const submitStrategy = customState.initialInputSubmitStrategy ?? 'enter';
    this.claimInitialInput(customState);
    state.customState = customState;
    await panelManager.updatePanel(panelId, { state });
    return { input, submitStrategy };
  }

  private async markInitialInputError(panelId: string, errorMessage: string): Promise<void> {
    const currentPanel = panelManager.getPanel(panelId);
    if (!currentPanel) {
      return;
    }

    const state = currentPanel.state;
    const customState = terminalCustomState(state);
    customState.initialInputError = errorMessage;
    state.customState = customState;
    await panelManager.updatePanel(panelId, { state });
  }

  private sendInitialInputOnce(panelId: string): void {
    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying) return;
    this.markInitialInputSent(panelId).then((delivery) => {
      if (!delivery || this.terminals.get(panelId) !== terminal || terminal.destroying) {
        return;
      }

      // A detected Codex submits with its own sequence, whatever was stored at create.
      const submitStrategy = !terminal.agentType ? delivery.submitStrategy
        : terminal.agentType === CODEX_AGENT ? 'codex-ctrl-enter' : 'enter';
      console.log(`[TerminalPanelManager] Starting message writing for panel ${panelId}: ${this.startingMessageFields(terminal, {
        bytes: Buffer.byteLength(delivery.input, 'utf8'),
        submit: submitStrategy,
      })}`);
      return this.writeInitialInput(panelId, delivery.input, submitStrategy);
    }).catch((error) => {
      this.recordInitialInputFailure(terminal, error instanceof Error ? error : new Error(String(error)));
    });
  }

  /** Deferred delivery failures belong to the panel, never an unhandled timer or promise. */
  private recordInitialInputFailure(terminal: TerminalProcess, error: Error): void {
    const panelId = terminal.panelId;
    if (this.terminals.get(panelId) !== terminal || terminal.destroying) return;
    console.warn(`[TerminalPanelManager] Failed to send initial input for panel ${panelId}:`, error);
    const message = error instanceof PaneError ? paneErrorText(error) : error.message;
    void this.markInitialInputError(panelId, message).catch(persistError => {
      console.warn(`[TerminalPanelManager] Could not record initial input failure for panel ${panelId}:`, persistError);
    });
  }

  deliverPendingInitialInput(panelId: string): void {
    if (!this.terminals.has(panelId)) {
      return;
    }
    const currentPanel = panelManager.getPanel(panelId);
    if (!currentPanel) return;
    this.holdInitialInput(panelId);
  }

  /** Queue typed initial input for the status poll to send once the agent can take it. */
  private holdInitialInput(panelId: string): void {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return;
    terminal.heldInitialInput = { since: Date.now() };
  }

  /**
   * Send held initial input once an identified agent's own idle input box is
   * on screen (its manifest's visible-idle rule or its composer signature), so it never lands in a
   * wrapper, a shell, a trust or permission menu, or a startup frame. An idle
   * status alone is not enough: a screen no rule recognizes also reads idle.
   * With no agent identified it waits, restarting the wait while a prompt
   * blocks, and gives up without typing after HELD_INPUT_AGENT_WINDOW_MS.
   */
  private releaseHeldInitialInput(terminal: TerminalProcess): void {
    const held = terminal.heldInitialInput;
    if (!held) return;
    const status = this.agentStatusMonitor.getState(terminal.panelId);
    if (!terminal.agentType || terminal.agentProbe) {
      const now = Date.now();
      if (status === 'blocked') held.since = now;
      if (now - held.since < HELD_INPUT_AGENT_WINDOW_MS) return;
      terminal.heldInitialInput = undefined;
      // A create that waits for readiness has claimed the message and reports it itself.
      const panel = panelManager.getPanel(terminal.panelId);
      if (!panel || terminalCustomState(panel.state).initialInputSentAt) return;
      const message = `No supported agent appeared within ${HELD_INPUT_AGENT_WINDOW_MS / 1000} s, so the starting message was not sent. `
        + 'Pane will not type it into the shell. Send it with runpane panels submit once an agent is running.';
      console.warn(`[TerminalPanelManager] Starting message not sent for panel ${terminal.panelId}: no supported agent detected`);
      this.markInitialInputError(terminal.panelId, message).catch(() => {});
      return;
    }
    if (status === 'blocked') held.since = Date.now();
    if (status !== 'idle' || !(this.showsInputBox(terminal) || this.codexLeftShellPrompt(terminal))) {
      this.noteHeldInitialInput(terminal, held);
      return;
    }
    if (held.checkingExit || Date.now() < (held.checkExitAfter ?? 0)) return;
    held.checkingExit = true;
    // An agent that has exited (Codex does after "Update now") can leave its last frame on screen.
    void this.isShellBackAtPrompt(terminal).then((exited) => {
      held.checkingExit = false;
      if (terminal.heldInitialInput !== held || this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
      if (exited) {
        // The launch command may not have started yet: look again before giving up.
        held.checkExitAfter = Date.now() + LAUNCH_EXIT_GRACE_MS;
        const launchedAt = terminal.launchCommandWrittenAt;
        if (launchedAt !== undefined && Date.now() - launchedAt >= LAUNCH_EXIT_GRACE_MS) this.dropHeldInitialInput(terminal);
        else this.noteHeldInitialInput(terminal, held);
        return;
      }
      if (this.agentStatusMonitor.getState(terminal.panelId) !== 'idle' || !this.showsInputBox(terminal)) {
        held.checkExitAfter = Date.now() + LAUNCH_EXIT_GRACE_MS;
        this.noteHeldInitialInput(terminal, held);
        return;
      }
      terminal.heldInitialInput = undefined;
      this.sendInitialInputOnce(terminal.panelId);
    });
  }

  /** The agent exited before it took its starting message: say so, and never type it into the shell. */
  private dropHeldInitialInput(terminal: TerminalProcess): void {
    terminal.heldInitialInput = undefined;
    // A create that waits for readiness has claimed the message and reports it itself.
    const panel = panelManager.getPanel(terminal.panelId);
    if (!panel || terminalCustomState(panel.state).initialInputSentAt) return;
    const label = agentLabel(terminal.agentType ?? '');
    const message = `${label} exited before it took the starting message, so the message was not sent. `
      + `Pane will not type it into the shell. Run runpane panels resume --panel ${terminal.panelId}: it starts ${label} again, and Pane then sends the message by itself.`;
    console.warn(`[TerminalPanelManager] Starting message not sent for panel ${terminal.panelId}: ${label} exited`);
    this.markInitialInputError(terminal.panelId, message).catch(() => {});
  }

  /**
   * Whether Pane's own shell is at its prompt again, where a message would run as commands. False where
   * that can't be read (WSL, a ptyHost outside Windows, Git Bash).
   */
  private async isShellBackAtPrompt(terminal: TerminalProcess): Promise<boolean> {
    if (process.platform !== 'win32' || terminal.isWSL) return this.isOwnShellInForeground(terminal);
    // Git Bash starts npm's `codex` script through a process that then ends, so the running agent isn't found under the shell.
    if (terminal.shellProcessName === 'bash') return false;
    // A command's shell is the command itself.
    if (terminal.runsCommand || !isProcessAlive(terminal.pty.pid)) return false;
    return this.shellRunsNothing(terminal).catch(() => false);
  }

  /**
   * Windows: whether the terminal's shell runs no program. On a busy PC one reading of the process table came back empty
   * beside a running agent, so it takes two in a row. Rejects when the table can't be read, which says nothing either way.
   */
  private async shellRunsNothing(terminal: TerminalProcess): Promise<boolean> {
    if ((await this.listShellPrograms(terminal.pty.pid)).length > 0) return false;
    return (await this.listShellPrograms(terminal.pty.pid)).length === 0;
  }

  /** A shell's prompt is the last thing in a Codex tab, so what is above it is Codex's last frame. */
  private codexLeftShellPrompt(terminal: TerminalProcess): boolean {
    return terminal.agentType === 'codex' && endsAtShellPrompt(terminal.screenEmulator?.state.screenText ?? '');
  }

  /**
   * Positive evidence the agent can take typed input: its idle rule matched its screen, or its empty
   * composer is there. A window title is none: a shell sets one too, once the agent has exited.
   * A caller checking the current frame before Enter expects its staged text in the composer.
   */
  private showsInputBox(terminal: TerminalProcess, current?: { screen: string; detection: AgentDetectionResult }): boolean {
    // First: the last status an agent reported stays after it has exited.
    if (this.codexLeftShellPrompt(terminal) || this.firstDigitWouldChoose(terminal)) return false;
    const detection = current?.detection ?? terminal.lastStatusScan?.detection;
    if (detection?.visibleIdle === true && detection.matchedRuleId !== 'osc_title_idle') return true;
    if (current) return detectAgentComposer(current.screen, terminal.agentType).isPresent;
    const composer = detectAgentComposer(terminal.screenEmulator?.state.screenText ?? '', terminal.agentType, {
      typedText: this.getInputScreenText(terminal.panelId),
      ghostText: this.getGhostScreenText(terminal.panelId),
    });
    return composer.isPresent && !composer.hasUndeliveredText;
  }

  /** The starting message begins with a digit, which would choose in Codex's security banner: it waits until that is closed. */
  private firstDigitWouldChoose(terminal: TerminalProcess): boolean {
    const panel = panelManager.getPanel(terminal.panelId);
    const text = panel ? terminalCustomState(panel.state).initialInput : undefined;
    return /^\s*\d/u.test(text ?? '') && showsCodexSecurityBanner(terminal.screenEmulator?.state.screenText ?? '', terminal.agentType);
  }

  /**
   * Keep holding, and once the agent has gone HELD_INPUT_AGENT_WINDOW_MS without
   * showing its input box, record why on the panel so `runpane` reports it. The
   * message still goes once the input box appears.
   */
  private noteHeldInitialInput(terminal: TerminalProcess, held: HeldInitialInput): void {
    if (held.noted || Date.now() - held.since < HELD_INPUT_AGENT_WINDOW_MS) return;
    held.noted = true;
    // A tab with no starting message has nothing held; a create that waits for readiness has
    // claimed the message and reports it itself.
    const panel = panelManager.getPanel(terminal.panelId);
    const state = panel ? terminalCustomState(panel.state) : undefined;
    if (!state?.initialInput || state.initialInputSentAt) return;
    const label = agentLabel(terminal.agentType ?? '');
    const message = `Pane is holding the starting message: ${label} has not shown its input box, so Pane will not type into what is on screen. `
      + `It sends the message once the input box appears. To send it now, answer the prompt in the tab or use runpane panels submit.`;
    console.warn(`[TerminalPanelManager] Starting message held for panel ${terminal.panelId}: ${label} input box not seen`);
    this.markInitialInputError(terminal.panelId, message).catch(() => {});
  }

  private async writeInitialInput(
    panelId: string,
    input: string,
    submitStrategy: NonNullable<TerminalPanelState['initialInputSubmitStrategy']>,
  ): Promise<void> {
    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying) return;
    // An agent reads text and Enter arriving together as a paste and keeps
    // the Enter as a newline, so agents get the Enter as its own write.
    if (submitStrategy === 'codex-ctrl-enter' || terminal.agentType) {
      return this.stageAndSubmitInitialInput(terminal, input, submitStrategy);
    }

    this.emit('initial-input-delivery', panelId);
    this.writeToTerminal(panelId, input.endsWith('\r') ? input : `${input}\r`);
  }

  /**
   * Stage initial input in an agent's composer, as a bracketed paste when it
   * is long or multi-line, then send the submit key once the agent has
   * echoed it and gone quiet (bounded).
   */
  private async stageAndSubmitInitialInput(
    terminal: TerminalProcess,
    input: string,
    submitStrategy: NonNullable<TerminalPanelState['initialInputSubmitStrategy']>,
  ): Promise<void> {
    const text = stripTrailingNewlines(normalizePromptNewlines(input));
    const panel = panelManager.getPanel(terminal.panelId);
    const wrapped = panel && isWrappedLaunch(panel);
    const agent = terminal.agentType;
    const lostComposer = () => wrapped && (!agent
      || wrappedComposerAgent(terminal.screenEmulator?.state ?? {}, this.getForegroundProcess(terminal.panelId)) !== agent);
    if (lostComposer()) {
      await this.markInitialInputError(terminal.panelId, 'The agent input box disappeared before Pane could type the starting message.');
      return;
    }
    const generation = terminal.outputGeneration;
    this.writeToTerminal(terminal.panelId, isLongPrompt(text) && terminal.bracketedPasteMode ? bracketedPaste(text) : text);
    const isCodex = submitStrategy === 'codex-ctrl-enter';
    await this.waitForInputSettle(terminal, generation, isCodex ? CODEX_INPUT_SETTLE_MIN_MS : CLAUDE_INPUT_SETTLE_MIN_MS);
    if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
    if (lostComposer()) {
      await this.markInitialInputError(terminal.panelId, 'The agent input box disappeared after Pane typed the starting message, so Pane did not press Enter.');
      return;
    }
    if (this.showsQuestion(terminal.panelId, undefined, text)) {
      const label = agentLabel(terminal.agentType ?? '');
      console.warn(`[TerminalPanelManager] Starting message not submitted for panel ${terminal.panelId}: ${label} opened a question`);
      await this.markInitialInputError(terminal.panelId, `${label} opened a question or menu while Pane typed the starting message, so Pane did not press Enter. `
        + `Answer it, then send what is in the input box with runpane panels submit-composer --panel ${terminal.panelId}.`).catch(() => {});
      return;
    }
    this.emit('initial-input-delivery', terminal.panelId);
    this.writeToTerminal(terminal.panelId, isCodex ? CODEX_SUBMIT_SEQUENCE : '\r');
    await new Promise(resolve => setTimeout(resolve, INPUT_OUTCOME_DELAY_MS));
    if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
    const composer = detectAgentComposer(terminal.screenEmulator?.state.screenText ?? '', terminal.agentType, {
      typedText: this.getInputScreenText(terminal.panelId),
      ghostText: this.getGhostScreenText(terminal.panelId),
    });
    const outcome = !composer.isPresent ? 'unknown' : composer.hasUndeliveredText ? 'in-composer' : 'composer-cleared';
    console.log(`[TerminalPanelManager] Starting message submitted for panel ${terminal.panelId}: ${this.startingMessageFields(terminal, { delivery: outcome })}`);
  }

  /** Fields for the starting-message log lines; never the message text. */
  private startingMessageFields(terminal: TerminalProcess, extra: Record<string, string | number>): string {
    const panel = panelManager.getPanel(terminal.panelId);
    const customState = panel ? terminalCustomState(panel.state) : {};
    const fields = {
      agent: terminal.agentType ?? 'none',
      detection: customState.agentDetection,
      ...extra,
      agentFarmSession: this.getLaunchSessionId(terminal.panelId),
    };
    return Object.entries(fields).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}=${value}`).join(' ');
  }

  /** The running launch of a terminal tab, if one is running; a conversation report counts only for it. */
  currentLaunchId(panelId: string): string | undefined {
    const terminal = this.terminals.get(panelId);
    return terminal && !terminal.destroying ? terminal.launchId : undefined;
  }

  /**
   * A SessionStart hook's report (`runpane panels conversation`, D-269): the tab's Claude is on
   * conversation `id`. Saved as the tab's conversation, so a restart resumes it, and marked with the
   * running launch, so Switch to chat is sure of it only while that launch runs. Returns whether it
   * was recorded; a tab with no running process has no launch to report for.
   */
  async recordConversationReport(panelId: string, id: string, source: string | undefined): Promise<boolean> {
    const terminal = this.terminals.get(panelId);
    const panel = panelManager.getPanel(panelId);
    if (!terminal || terminal.destroying || !panel) return false;
    const customState = terminalCustomState(panel.state);
    const previous = customState.agentSessionId;
    const report: TerminalConversationReport = { id, launchId: terminal.launchId, reportedAt: new Date().toISOString() };
    if (source) report.source = source;
    // Agent Farm resumes its own launch ID, which it printed before the agent started. After
    // --switch-profile that is a new launch over the same Claude conversation, so the report names
    // the old launch and must not replace it (T-171 PR B); Switch to chat reads the report itself.
    const launchLine = terminal.reportedSessionIdLocked && effectiveCustomResume(customState)?.source === 'agent-farm' ? terminal.capturedAgentSessionId : undefined;
    terminal.capturedAgentSessionId = launchLine ?? id;
    panel.state.customState = { ...customState, agentSessionId: launchLine ?? id, conversationReport: report };
    await panelManager.updatePanel(panelId, { state: panel.state });
    const replaced = !launchLine && previous && previous !== id ? `, replacing ${previous}` : '';
    console.log(`[TerminalPanelManager] Panel ${panelId} reported conversation ${id} (${source ?? 'no source'})${launchLine && launchLine !== id ? `; it resumes Agent Farm launch ${launchLine}` : replaced}.`);
    return true;
  }

  /** The launch ID a wrapper such as Agent Farm printed as `AGENT_FARM_SESSION_ID=<id>` or `PANE_AGENT_SESSION_ID=<id>`, if it did. */
  getLaunchSessionId(panelId: string): string | undefined {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return undefined;
    if (terminal.capturedAgentSessionId) return terminal.capturedAgentSessionId;
    return Array.from(terminal.scrollbackBuffer.slice(-20_000).matchAll(REPORTED_SESSION_ID_LINE)).at(-1)?.[1];
  }

  /** Resolve once the terminal has output since `generation` and then a quiet window, or after a bound. */
  private async waitForInputSettle(terminal: TerminalProcess, generation: number, minMs: number): Promise<void> {
    const startedAt = Date.now();
    for (;;) {
      await new Promise(resolve => setTimeout(resolve, INPUT_SETTLE_POLL_MS));
      if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
      const elapsed = Date.now() - startedAt;
      if (elapsed >= INPUT_SETTLE_MAX_MS) return;
      const echoed = terminal.outputGeneration > generation;
      const quiet = !terminal.lastOutputAt || Date.now() - terminal.lastOutputAt.getTime() >= INPUT_SETTLE_QUIET_MS;
      if (elapsed >= minMs && echoed && quiet) return;
    }
  }

  private stripAnsiSequences(output: string): string {
    if (!output.includes('\x1b')) return output;
    // OSC goes first: the two-byte range [@-Z\\-_] also matches its `]`.
    // oxlint-disable-next-line eslint/no-control-regex -- ESC and BEL delimit the sequences this strips
    return output.replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g, '');
  }

  private extractCodexResumeId(output: string): string | undefined {
    const clean = this.stripAnsiSequences(output);
    const match = clean.match(/\bcodex\s+resume\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i);
    return match?.[1];
  }

  /** Stop holding input: write `first` (the launch command), then whatever arrived while held. */
  private releaseHeldInput(terminal: TerminalProcess, first?: string): void {
    const held = terminal.heldInput ?? [];
    terminal.heldInput = undefined;
    if (first) this.writeToTerminal(terminal.panelId, first);
    if (held.length > 0) this.writeToTerminal(terminal.panelId, held.join(''));
  }

  private scheduleAfterShellPrompt(ptyProcess: pty.IPty, callback: () => void): void {
    let callbackInvoked = false;
    // Match prompt symbol allowing trailing ANSI escapes and whitespace.
    // oxlint-disable-next-line eslint/no-control-regex -- ESC starts the ANSI codes a prompt may end with
    const promptPattern = /[$#%>]\s*(?:\x1b\[[0-9;]*[a-zA-Z])*\s*$/;

    const invokeOnce = () => {
      if (callbackInvoked) return;
      callbackInvoked = true;
      onPromptReady.dispose();
      callback();
    };

    // A shell can ask a question (an oh-my-zsh update) before its first prompt. Answer it
    // instead of typing the launch command into it, and keep waiting for the prompt.
    const watchStartupPrompts = createShellStartupPromptWatcher();
    let fallback: ReturnType<typeof setTimeout> | undefined;

    const onPromptReady = ptyProcess.onData((data: string) => {
      if (callbackInvoked) return;
      const startupPrompt = watchStartupPrompts(data);
      if (startupPrompt) {
        ptyProcess.write(startupPrompt.answer);
        clearTimeout(fallback);
        fallback = setTimeout(invokeOnce, SHELL_PROMPT_FALLBACK_MS);
        return;
      }
      // Strip OSC too: Git Bash ends its prompt with a window-title sequence.
      const cleanLine = this.stripAnsiSequences(data).split(/\r?\n/).filter(line => line.length > 0).pop() || '';
      if (promptPattern.test(cleanLine)) {
        setTimeout(invokeOnce, SHELL_PROMPT_SETTLE_MS);
      }
    });

    fallback = setTimeout(invokeOnce, SHELL_PROMPT_FALLBACK_MS);
  }

  /** The last ID line in a panel's saved scrollback, if any. */
  private recoverReportedSessionId(panelId: string): string | undefined {
    try {
      const scrollback = databaseService.getPanelBuffers(panelId)?.scrollback ?? '';
      const recovered = Array.from(scrollback.matchAll(REPORTED_SESSION_ID_LINE)).at(-1)?.[1];
      if (recovered) console.log(`[TerminalPanelManager] Recovered Agent Farm session id for panel ${panelId} from saved output: ${recovered}`);
      return recovered;
    } catch (error) {
      console.warn(`[TerminalPanelManager] Could not read saved output for panel ${panelId}; launching without a session id:`, error);
      return undefined;
    }
  }

  private extractAgentSessionId(agentType: CliAgentType | undefined, output: string): string | undefined {
    if (agentType === 'codex') return this.extractCodexResumeId(output);
    if (agentType === 'cursor') return extractCursorChatId(output);
    if (agentType === 'opencode') return extractOpenCodeSessionId(this.stripAnsiSequences(output));
    return extractExitSessionId(agentType, this.stripAnsiSequences(output));
  }

  private captureAgentSessionId(terminal: TerminalProcess, output: string): void {
    if (terminal.relaunchExitNonce && terminal.relaunchExitCode === undefined) {
      terminal.relaunchExitBuffer = ((terminal.relaunchExitBuffer ?? '') + this.stripAnsiSequences(output)).slice(-512);
      const exit = new RegExp(`PANE_RELAUNCH_EXIT=${terminal.relaunchExitNonce}:(-?\\d*)(?=[\\r\\n])`).exec(terminal.relaunchExitBuffer);
      if (exit) terminal.relaunchExitCode = Number(exit[1] || '0');
    }
    if (terminal.updateResumeNonce && terminal.launchCommandWrittenAt) {
      terminal.updateResumeReadyBuffer = (terminal.updateResumeReadyBuffer ?? '') + output;
      const matches = terminal.updateResumeReadyBuffer.matchAll(/(?:^|[\r\n])PANE_UPDATE_RESUME_READY=([0-9a-f-]{36}):([A-Za-z0-9][A-Za-z0-9._:-]{0,255})(?=[\r\n])/g);
      for (const match of matches) {
        if (match[1] === terminal.updateResumeNonce) terminal.updateResumeReadyId = match[2];
      }
      terminal.updateResumeReadyBuffer = terminal.updateResumeReadyBuffer.slice(-512);
    }
    const panel = panelManager.getPanel(terminal.panelId);
    if (!panel) return;
    const customState = terminalCustomState(panel.state);
    const resume = effectiveCustomResume(customState);
    const capturesExitId = Boolean(terminal.agentType && agentConfig(terminal.agentType)?.terminal.session?.exitIdPattern);
    if (!resume && terminal.agentType !== 'codex' && terminal.agentType !== 'cursor' && terminal.agentType !== 'opencode' && !capturesExitId) return;
    // Agent Farm prints one ID line before the agent starts; anything later is agent output.
    const firstLineOnly = resume?.source === 'agent-farm';
    if (firstLineOnly && terminal.reportedSessionIdLocked) return;

    let scraped = output;
    if (!resume && (terminal.agentType === 'opencode' || capturesExitId)) {
      // Full-screen TUIs print their exit line after leaving the alternate screen; text shown
      // inside the TUI (model replies, another tab's output) never names this tab's conversation.
      if (terminal.isAlternateScreen) {
        terminal.agentSessionScrapeBuffer = '';
        terminal.agentSessionAnsiTail = undefined;
        this.readLoggedSessionIdSoon(terminal);
        return;
      }
      const leftTui = output.lastIndexOf('\x1b[?1049l');
      if (leftTui !== -1) {
        terminal.agentSessionScrapeBuffer = '';
        terminal.agentSessionAnsiTail = undefined;
        scraped = output.slice(leftTui);
      }
    }
    const combined = (terminal.agentSessionAnsiTail ?? '') + scraped;
    // Hold back an unclosed ESC sequence at chunk end so OSC/CSI split across chunks strips cleanly.
    const held = unclosedEscapeTail(combined);
    const complete = combined.slice(0, combined.length - held.length);
    terminal.agentSessionAnsiTail = held || undefined;
    terminal.agentSessionScrapeBuffer = trimAnsiSafe(
      terminal.agentSessionScrapeBuffer + this.stripAnsiSequences(complete),
      2000
    );

    if (resume?.config.mode === 'generated') return;
    const reported = resume?.config.mode === 'reported'
      ? Array.from(terminal.agentSessionScrapeBuffer.matchAll(REPORTED_SESSION_ID_LINE))
      : undefined;
    const exitMatch = !reported && capturesExitId
      ? matchExitSessionId(terminal.agentType, terminal.agentSessionScrapeBuffer)
      : undefined;
    const agentSessionId = reported
      ? (firstLineOnly ? reported[0] : reported.at(-1))?.[1]
      : exitMatch
        ? exitMatch.sessionId
        : this.extractAgentSessionId(terminal.agentType, terminal.agentSessionScrapeBuffer);
    if (!agentSessionId) {
      if (!resume) this.readLoggedSessionIdSoon(terminal);
      return;
    }
    if (exitMatch) {
      if (exitMatch.completedEnd !== undefined) {
        terminal.agentSessionScrapeBuffer = terminal.agentSessionScrapeBuffer.slice(exitMatch.completedEnd);
      }
      if (terminal.sessionIdLogFile) {
        terminal.sessionIdLogFile = undefined;
        terminal.lastLoggedSessionId = undefined;
        clearPanelSessionIdLog(terminal.panelId);
      }
    }
    if (firstLineOnly) terminal.reportedSessionIdLocked = true;
    this.recordCapturedSessionId(terminal, panel, agentSessionId, firstLineOnly);
  }

  /**
   * An agent that logs its open conversation (`session.idLog`) and has printed no exit id yet:
   * read the latest id from the panel's own log file when `idLog.flag` is set, else from the log
   * of the tab's foreground process, at most every few seconds across `/new` and `/resume` switches.
   */
  private readLoggedSessionIdSoon(terminal: TerminalProcess): void {
    const agentType = terminal.agentType;
    if (!agentType || terminal.loggedSessionIdReadTimer) return;
    if (!agentConfig(agentType)?.terminal.session?.idLog) return;
    const now = Date.now();
    const wait = terminal.loggedSessionIdReadInFlight
      ? LOGGED_SESSION_ID_POLL_MS
      : (terminal.loggedSessionIdReadAt ?? -Infinity) + LOGGED_SESSION_ID_POLL_MS - now;
    if (wait > 0) {
      terminal.loggedSessionIdReadTimer = setTimeout(() => {
        terminal.loggedSessionIdReadTimer = undefined;
        if (this.terminals.get(terminal.panelId) === terminal && !terminal.destroying) this.readLoggedSessionIdSoon(terminal);
      }, wait);
      return;
    }
    terminal.loggedSessionIdReadAt = now;
    terminal.loggedSessionIdReadInFlight = true;
    const read = terminal.sessionIdLogFile
      ? readLoggedSessionIdFromFile(agentType, terminal.sessionIdLogFile)
      : this.readForegroundGroup(terminal.pty.pid)
        .then(pid => (pid === undefined ? undefined : readLoggedSessionId(agentType, pid)));
    void read
      .then(id => {
        const panel = panelManager.getPanel(terminal.panelId);
        if (!id || id === terminal.lastLoggedSessionId || !panel || this.terminals.get(terminal.panelId) !== terminal) return;
        terminal.lastLoggedSessionId = id;
        if (id === terminal.capturedAgentSessionId) return;
        this.recordCapturedSessionId(terminal, panel, id, false);
      })
      .catch(error => console.warn(`[TerminalPanelManager] Could not read the ${agentType} log for panel ${terminal.panelId}:`, error))
      .finally(() => { terminal.loggedSessionIdReadInFlight = false; });
  }

  private recordCapturedSessionId(terminal: TerminalProcess, panel: ToolPanel, agentSessionId: string, firstLineOnly: boolean): void {
    const customState = terminalCustomState(panel.state);
    // The agent behind Agent Farm may be declared or detected differently from
    // the terminal; its reported ID belongs to the launch either way.
    const agentType = this.resolveTerminalAgentType(customState);
    if (!firstLineOnly && agentType !== terminal.agentType) return;
    // The SessionStart hook knows better than a launch line or a scraped ID (D-269).
    if (customState.conversationReport && customState.conversationReport.launchId === terminal.launchId) return;
    terminal.capturedAgentSessionId = agentSessionId;
    // A restart's ID line settles its relaunch in the same write, so a quit right after never adds the
    // one-shot --switch-profile to the new launch's resume (review #1886).
    const applying = firstLineOnly ? terminal.relaunchApplying : undefined;
    const settles = applying !== undefined && decodeTerminalRelaunch(customState.pendingRelaunch)?.requestedAt === applying.requestedAt;
    if (customState.agentSessionId === agentSessionId && !settles) return;

    panel.state.customState = {
      ...customState,
      agentType,
      agentSessionId
    };
    if (settles) panel.state.customState = { ...panel.state.customState, pendingRelaunch: undefined };

    void panelManager.updatePanel(terminal.panelId, { state: panel.state }).catch(error => {
      console.warn(`[TerminalPanelManager] Failed to persist ${agentType} session id for panel ${terminal.panelId}:`, error);
    });
    console.log(`[TerminalPanelManager] Captured ${agentType ?? (firstLineOnly ? 'Agent Farm' : 'reported')} session id for panel ${terminal.panelId}: ${agentSessionId}`);
  }

  setAnalyticsManager(analyticsManager: AnalyticsManager): void {
    this.analyticsManager = analyticsManager;
  }

  private sendRendererEvent(channel: string, ...args: PaneEventArgument[]): void {
    getPaneEventSink().send(channel, ...args);
  }

  private sendDaemonEvent(channel: string, ...args: PaneEventArgument[]): void {
    getPaneDaemonEventSink().send(channel, ...args);
  }

  /** Each running terminal's shell, with its Pane and tab. */
  getPanelPids(): Array<{ pid: number; sessionId: string; panelId: string }> {
    return [...this.terminals.values()].map(terminal => ({ pid: terminal.pty.pid, sessionId: terminal.sessionId, panelId: terminal.panelId }));
  }

  /**
   * Returns a map of sessionId → array of PTY PIDs for that session.
   * Used by archive cleanup and the listening-port monitor.
   */
  getSessionPids(): Map<string, number[]> {
    const result = new Map<string, number[]>();
    for (const [, terminal] of this.terminals) {
      const pids = result.get(terminal.sessionId) || [];
      pids.push(terminal.pty.pid);
      result.set(terminal.sessionId, pids);
    }
    return result;
  }

  private async acquireSpawnSlot(priority: number = 1): Promise<void> {
    if (this.activeSpawns < MAX_CONCURRENT_SPAWNS) {
      this.activeSpawns++;
      return;
    }
    return new Promise(resolve => {
      this.spawnQueue.push({ resolve, priority });
      this.spawnQueue.sort((a, b) => a.priority - b.priority);
    });
  }

  private releaseSpawnSlot(): void {
    this.activeSpawns--;
    const next = this.spawnQueue.shift();
    if (next) {
      this.activeSpawns++;
      next.resolve();
    }
  }

  private flushOutputBuffer(terminal: TerminalProcess): void {
    if (terminal.outputFlushTimer) {
      clearTimeout(terminal.outputFlushTimer);
      terminal.outputFlushTimer = null;
    }

    if (!terminal.outputBuffer) return;

    const data = terminal.outputBuffer;
    terminal.outputBuffer = '';
    terminal.quietOutputSince = undefined;

    if (!terminal.isVisible) {
      // Hidden terminals run headless: keep PTY output in main scrollback, but
      // avoid waking the renderer/xterm/WebGL for every background token.
      // Daemon subscribers still need the live bytes so non-Electron clients
      // are not starved by one hidden desktop panel.
      this.sendHiddenOutputToDaemon(terminal, data);
      return;
    }

    // Send batched output to the renderer and daemon subscribers. This is the
    // only byte path for every PTY, ptyHost or not.
    terminal.lastOutputFlushAt = performance.now();
    this.sendRendererEvent('terminal:output', {
      sessionId: terminal.sessionId,
      panelId: terminal.panelId,
      output: data
    });

    // Update flow-control bookkeeping with the bytes just flushed. The record
    // owns the HIGH/LOW watermark check, the `pauseRpcInFlight` gate, and the
    // 5s safety timer; both the legacy and ptyHost paths go through the same
    // state machine (see `main/src/ptyHost/flowControl.ts`).
    flowControlOnPtyBytes(
      terminal.flowControl,
      Buffer.byteLength(data, 'utf8'),
      () => this.pausePty(terminal),
      () => this.resumePty(terminal),
    );
  }

  private sendHiddenOutputToDaemon(terminal: TerminalProcess, data: string): void {
    this.sendDaemonEvent('terminal:output', {
      sessionId: terminal.sessionId,
      panelId: terminal.panelId,
      output: data,
    });
  }

  private flushPendingHiddenOutputToDaemon(terminal: TerminalProcess): void {
    if (terminal.outputFlushTimer) {
      clearTimeout(terminal.outputFlushTimer);
      terminal.outputFlushTimer = null;
    }

    if (!terminal.outputBuffer) {
      return;
    }

    const data = terminal.outputBuffer;
    terminal.outputBuffer = '';
    this.sendHiddenOutputToDaemon(terminal, data);
  }

  /**
   * Pause the underlying PTY. Under the ptyHost flag, routes the RPC directly
   * through the supervisor; flag-off uses the legacy `pty.IPty.pause()` path.
   *
   * Returns a promise so the flow-control state machine can defer arming its
   * safety timer until the pause RPC actually lands (plan lines 619-624).
   * Legacy path resolves synchronously; ptyHost path resolves when the RPC
   * response returns.
   */
  private pausePty(terminal: TerminalProcess): Promise<void> {
    if (terminal.isPtyHost && terminal.ptyId) {
      const supervisor = getPtyHostRuntime();
      if (supervisor) {
        return supervisor.pause(terminal.ptyId).catch((err) => {
          console.warn('[TerminalPanelManager] ptyHost pause failed', err);
        });
      }
    }
    terminal.pty.pause();
    return Promise.resolve();
  }

  /**
   * Resume the underlying PTY. Mirror of `pausePty` for the resume side.
   */
  private resumePty(terminal: TerminalProcess): void {
    if (terminal.isPtyHost && terminal.ptyId) {
      const supervisor = getPtyHostRuntime();
      if (supervisor) {
        supervisor.resume(terminal.ptyId).catch((err) => {
          console.warn('[TerminalPanelManager] ptyHost resume failed', err);
        });
        return;
      }
    }
    terminal.pty.resume();
  }

  /**
   * The one viewer that speaks for this panel.
   *
   * Two jobs, one answer, because both break the same way when more than one
   * viewer does them.
   *
   * Acknowledgement: `pendingBytes` is a single counter per PTY, so every
   * viewer that writes the same broadcast chunk and acks it credits the counter
   * again — two viewers drain it at twice the rate it was debited, the high
   * watermark is never reached, and the PTY is never paused. Flow control only
   * works with a single designated consumer.
   *
   * Answering terminal queries: an agent asks *the* terminal where the cursor
   * is, and expects one reply. A second answer from a second renderer moves the
   * agent's idea of where its screen starts, which is what made a Codex pane
   * mispaint while a Mission Control tile watched it.
   *
   * A primary viewer (a real terminal panel, a remote runtime) is preferred
   * because it is the one that must keep up. A preview viewer is designated
   * only when it is the only viewer there is, because otherwise nobody would
   * ack — and nobody would answer — and the agent would wait forever.
   */
  private designatedViewer(panelId: string): string | undefined {
    const viewers = this.visibleViewersByPanel.get(panelId);
    if (!viewers || viewers.size === 0) return undefined;

    const ids = [...viewers.keys()].sort();
    const primary = ids.find((id) => !this.visibilityViewerMatchesPrefix(id, MISSION_CONTROL_VIEWER_PREFIX));
    return primary ?? ids[0];
  }

  /**
   * Answer a terminal query on behalf of one viewer.
   *
   * The renderer that produced the reply does not get to decide whether it
   * ships: it cannot see the other windows, tiles or remote runtimes watching
   * the same PTY. Main can, so the designation is checked here and a reply from
   * anyone else is dropped. `delivered` is reported back so a renderer can be
   * tested for having deferred rather than for having stayed silent.
   */
  writeTerminalReply(panelId: string, data: string, viewerId?: string): TerminalReplyResult {
    if (!this.terminals.has(panelId)) return REPLY_DROPPED;
    const designated = this.designatedViewer(panelId);
    if (!designated) return REPLY_DROPPED;
    if (viewerId === undefined) return REPLY_DROPPED;
    if (this.normalizeVisibilityViewerId(viewerId) !== designated) return REPLY_DROPPED;

    // Only reports from the terminal query handlers belong here. Never count them as a person's input.
    // oxlint-disable-next-line no-control-regex -- terminal reports start with ESC
    if (!/^\x1b(?:\[(?:[?>][\d;]*c|0n|\??\d+;\d+R|\d+(?:;\d+)*t|\??\d+;\d+\$y)|P(?:>\|[\w. ()-]+|!\|[\da-fA-F]+)\x1b\\)$/u.test(data)) return REPLY_DROPPED;
    const terminal = this.terminals.get(panelId);
    if (!terminal?.answersConsoleQueries || !terminal.screenEmulator?.isLive || withoutConsoleQueryAnswers(data)) this.writeToTerminal(panelId, data);
    return REPLY_DELIVERED;
  }

  /**
   * Input from a viewer's terminal: keys, pastes, and its xterm.js's answers
   * to requests the program or the console layer sent. On the bundled Windows
   * ConPTY this manager has already answered the console requests from its own
   * screen model (setupTerminalHandlers), so the viewer's answers to them are
   * dropped. If that model is gone (its thread died), the viewer's answers
   * are the only ones and go through.
   */
  writeViewerInput(panelId: string, input: string): void {
    const terminal = this.terminals.get(panelId);
    const answered = terminal?.answersConsoleQueries && terminal.screenEmulator?.isLive;
    const data = answered ? withoutConsoleQueryAnswers(input) : input;
    if (!data) return;
    if (terminal) {
      terminal.viewerInputAt = Date.now();
      if (data.length === 1 && '\r\n\x1bynYN123456789'.includes(data) && this.showsPermission(panelId)) terminal.viewerDecisionAt = terminal.viewerInputAt;
    }
    if (terminal?.heldViewerInput) terminal.heldViewerInput.push(data);
    else this.writeToTerminal(panelId, data);
  }

  /**
   * Runs `type`, which pastes a message and then presses Enter, and keeps what the person types
   * meanwhile until it is done, so Enter never sends their text. `type` must end by itself. Returns
   * undefined, with nothing typed, when they typed a moment ago: the screen may not show it yet.
   */
  async typeUndisturbed<T>(panelId: string, type: () => Promise<T>): Promise<T | undefined> {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return type();
    if (terminal.heldViewerInput || Date.now() - (terminal.viewerInputAt ?? 0) < VIEWER_TYPING_MS) return undefined;
    const held: string[] = [];
    terminal.heldViewerInput = held;
    try {
      return await type();
    } finally {
      terminal.heldViewerInput = undefined;
      if (held.length > 0 && this.terminals.get(panelId) === terminal) this.writeToTerminal(panelId, held.join(''));
    }
  }

  acknowledgeBytes(panelId: string, bytesConsumed: number, viewerId?: string): void {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return;

    // Only a Mission Control tile is ever refused, and only while another
    // viewer is the designated consumer. Every other ack is credited as before:
    // refusing a real panel or remote client risks stranding bytes it already
    // received when the designation moves, which stalls the PTY.
    if (viewerId && this.visibilityViewerMatchesPrefix(this.normalizeVisibilityViewerId(viewerId), MISSION_CONTROL_VIEWER_PREFIX)) {
      const designated = this.designatedViewer(panelId);
      if (designated && this.normalizeVisibilityViewerId(viewerId) !== designated) return;
    }

    // Delegate to the shared flow-control helper. It decrements `pendingBytes`,
    // clears the safety timer, and invokes the resume callback only when the
    // record is actually paused and bytes drop below `LOW_WATERMARK`.
    flowControlOnAck(terminal.flowControl, bytesConsumed, () => this.resumePty(terminal));
  }

  acknowledgePtyHostBytes(ptyId: string, bytesConsumed: number): void {
    for (const [panelId, terminal] of this.terminals) {
      if (terminal.ptyId === ptyId) {
        this.acknowledgeBytes(panelId, bytesConsumed);
        return;
      }
    }
  }

  setVisibility(panelId: string, isVisible: boolean, viewerId = 'local:legacy'): void {
    // Viewers can attach or detach while an asynchronous PTY spawn/respawn
    // has no live terminal. Keep that intent for the replacement process.
    const normalizedViewerId = this.normalizeVisibilityViewerId(viewerId);
    let visibleViewers = this.visibleViewersByPanel.get(panelId);

    if (isVisible) {
      if (!visibleViewers) {
        visibleViewers = new Map();
        this.visibleViewersByPanel.set(panelId, visibleViewers);
      }
      visibleViewers.set(normalizedViewerId, Date.now());
    } else if (visibleViewers) {
      visibleViewers.delete(normalizedViewerId);
      if (visibleViewers.size === 0) {
        this.visibleViewersByPanel.delete(panelId);
        visibleViewers = undefined;
      }
    }

    const terminal = this.terminals.get(panelId);
    if (terminal) {
      this.applyVisibilityState(terminal, (visibleViewers?.size ?? 0) > 0);
    }

    if (isVisible) this.sizeOwners.seen(panelId, normalizedViewerId);
    else this.sizeOwners.gone(panelId, normalizedViewerId, visibleViewers?.keys() ?? []);
    this.settleTerminalSize(panelId);
  }

  clearVisibilityViewer(viewerId: string): void {
    this.clearVisibilityViewers((candidate) => candidate === this.normalizeVisibilityViewerId(viewerId));
  }

  clearVisibilityViewersByPrefix(prefix: string): void {
    this.clearVisibilityViewers((candidate) => this.visibilityViewerMatchesPrefix(candidate, prefix));
    for (const panelId of this.sizeOwners.goneByPrefix(prefix)) this.settleTerminalSize(panelId);
  }

  /** Gives back the size of every terminal whose owner went silent: a phone that lost its network says nothing. */
  releaseSilentScreens(): void {
    for (const panelId of this.sizeOwners.expire()) this.settleTerminalSize(panelId);
    if (!this.sizeOwners.hasRemoteScreens()) this.stopWatchingForSilentScreens();
  }

  /**
   * One check for the whole host while any remote screen is remembered. It doesn't wait on that
   * screen's event stream: a resize that arrives after its last stream closed is still released.
   */
  private watchForSilentScreens(): void {
    if (this.silentScreenTimer || !this.sizeOwners.hasRemoteScreens()) return;
    this.silentScreenTimer = setInterval(() => this.releaseSilentScreens(), SILENT_SCREEN_CHECK_MS);
    this.silentScreenTimer.unref?.();
  }

  private stopWatchingForSilentScreens(): void {
    clearInterval(this.silentScreenTimer);
    this.silentScreenTimer = undefined;
  }

  pruneVisibilityViewersByPrefix(prefix: string, staleAfterMs: number): void {
    const cutoff = Date.now() - staleAfterMs;
    this.clearVisibilityViewers((candidate, lastSeenAt) => (
      this.visibilityViewerMatchesPrefix(candidate, prefix) && lastSeenAt < cutoff
    ));
  }

  private clearVisibilityViewers(shouldClear: (viewerId: string, lastSeenAt: number) => boolean): void {
    for (const [panelId, visibleViewers] of [...this.visibleViewersByPanel]) {
      let changed = false;
      for (const [viewerId, lastSeenAt] of [...visibleViewers]) {
        if (shouldClear(viewerId, lastSeenAt)) {
          visibleViewers.delete(viewerId);
          changed = true;
        }
      }

      if (!changed) {
        continue;
      }

      if (visibleViewers.size === 0) {
        this.visibleViewersByPanel.delete(panelId);
      }

      const terminal = this.terminals.get(panelId);
      if (terminal) {
        this.applyVisibilityState(terminal, visibleViewers.size > 0);
      }
    }
  }

  /**
   * One spelling for a viewer id, whichever entry point it arrives through.
   *
   * Registration and acknowledgement have to agree exactly, because the ack
   * path compares against the registered id. Scoping in only one of them meant
   * a panel registered as `local:<uuid>` and acked as `<uuid>`, so every ack
   * was dropped and the PTY jammed at the high watermark.
   */
  private normalizeVisibilityViewerId(viewerId: string): string {
    const trimmed = viewerId.trim();
    if (trimmed.length === 0) return 'local:legacy';
    return trimmed.includes(':') ? trimmed : `local:${trimmed}`;
  }

  private visibilityViewerMatchesPrefix(viewerId: string, prefix: string): boolean {
    return viewerId === prefix || viewerId.startsWith(`${prefix}:`);
  }

  private applyVisibilityState(terminal: TerminalProcess, isVisible: boolean): void {
    const wasVisible = terminal.isVisible;
    terminal.isVisible = isVisible;
    if (wasVisible === isVisible) return;

    if (!isVisible) {
      // Once hidden, renderer ACKs stop. Do not leave a visible-mode pause
      // pending against bytes the renderer may never acknowledge.
      this.flushPendingHiddenOutputToDaemon(terminal);
      const wasPaused = terminal.flowControl.isPaused;
      disposeFlowControlRecord(terminal.flowControl);
      if (wasPaused) {
        this.resumePty(terminal);
      }
    } else {
      // Hidden output is already present in scrollbackBuffer. Flush any pending
      // daemon-only batch first so remote subscribers do not lose the last
      // hidden chunk during a visibility transition, then let the renderer
      // refresh exactly once from getState.
      this.flushPendingHiddenOutputToDaemon(terminal);
    }
  }

  // Reset flow control state - useful for recovering from stuck terminals
  resetFlowControl(panelId: string): void {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return;

    console.log(`[TerminalPanelManager] Resetting flow control for panel ${panelId}`);

    const wasPaused = terminal.flowControl.isPaused;
    // Dispose clears timers, paused state, and pending bytes on the record.
    disposeFlowControlRecord(terminal.flowControl);

    // If we interrupted a paused PTY, explicitly resume so bytes flow again.
    if (wasPaused) {
      this.resumePty(terminal);
    }
  }

  async stageInitialCommand(panelId: string, initialCommand: string): Promise<void> {
    this.writeToTerminal(panelId, (await this.resolveLaunchInShell(panelId, initialCommand)).commandToRun);
  }

  /**
   * Run the panel's saved launch command again in its live shell if it
   * exited (hasLaunchCommandExited). A caller that arrives while a relaunch is
   * in flight joins it instead of writing the command a second time. Resolves
   * true when the command was run again.
   */
  relaunchIfExited(panelId: string): Promise<boolean> {
    const inFlight = this.shellRelaunches.get(panelId);
    if (inFlight) return inFlight;
    // Claimed before the first await, so the exit check runs once per relaunch.
    const relaunch = (async () => {
      if (!await this.hasLaunchCommandExited(panelId) && !await this.launchExitedOnWindows(panelId)) return false;
      await this.relaunchInShell(panelId);
      return true;
    })().finally(() => this.shellRelaunches.delete(panelId));
    this.shellRelaunches.set(panelId, relaunch);
    return relaunch;
  }

  /**
   * hasLaunchCommandExited for Windows, which hides the foreground program: no program runs under the shell, and
   * its prompt is there. A shell still loading its profile has yet to read the command.
   */
  private async launchExitedOnWindows(panelId: string): Promise<boolean> {
    const terminal = this.terminals.get(panelId);
    if (process.platform !== 'win32' || !terminal || terminal.destroying || terminal.launchCommandWrittenAt === undefined) return false;
    return Date.now() - terminal.launchCommandWrittenAt >= LAUNCH_EXIT_GRACE_MS
      && endsAtShellPrompt(terminal.screenEmulator?.state.screenText ?? '') && this.isShellBackAtPrompt(terminal);
  }

  /** The command line Pane last launched in a live panel's shell; undefined when none is live. */
  launchedCommand(panelId: string): string | undefined {
    return this.terminals.get(panelId)?.launchedCommand;
  }

  /**
   * Run the panel's saved launch command again in its live shell, once
   * hasLaunchCommandExited says the last one exited. It resolves the way a
   * fresh start does, so an agent relaunches with its resume command.
   */
  async relaunchInShell(panelId: string): Promise<void> {
    const terminal = this.terminals.get(panelId);
    const panel = panelManager.getPanel(panelId);
    const initialCommand = panel ? terminalCustomState(panel.state).initialCommand : undefined;
    if (!terminal || terminal.destroying || !initialCommand) {
      throw new Error(`Panel ${panelId} has no live shell with a launch command to run again`);
    }
    // The account can have changed since the shell started; the agent takes the one chosen now.
    const accounts = terminal.isWSL || !panel ? terminal.accounts : tabAccounts({ paneId: panel.sessionId, orchestrationSessionId: terminalCustomState(panel.state).orchestrationSessionId });
    const accountPrefix = accountShellPrefix(terminal.accounts, accounts, terminal.shellProcessName);
    if (accountPrefix === undefined) throw new PaneError('ACCOUNT_SHELL', `Panel ${panelId}'s shell can't take the folder of its account, so the agent was not started again.`, 'Close the tab and open it again.');
    await requireTabAccount(accounts, agentAccountVendor(terminal.agentType ?? resolveAgentTypeFromCommand(initialCommand)), { ...terminal.spawnEnv, ...accounts.env }, { interactive: true, cwd: terminal.launchCwd });
    terminal.accounts = accounts;
    const launch = await this.resolveLaunchInShell(panelId, initialCommand);
    if (this.terminals.get(panelId) !== terminal || terminal.destroying) {
      throw new Error(`Panel ${panelId} closed before its launch command could run again`);
    }
    this.writeToTerminal(panelId, `${accountPrefix}${this.bindRelaunch(terminal, launch, launch.commandToRun)}\r`);
    terminal.launchCommandWrittenAt = Date.now();
    terminal.launchedCommand = launch.commandToRun;
    this.watchRelaunch(terminal);
    // The saved state now says not ready; the relaunched agent must say ready again.
    if (launch.isCliCommand) this.armCliReadySignal(terminal, launch.customState);
  }

  /**
   * Mark a CLI launch ready (`isCliReady`, the renderer's `terminal:cliReady`)
   * once the agent first draws, or after 10 s regardless. Armed for every
   * launch of the command, including a relaunch in the same shell.
   */
  private armCliReadySignal(terminalProcess: TerminalProcess, launch: TerminalPanelState): void {
    const agentType = launch.launchMode === 'wrapped' ? undefined : launch.agentType;
    if (launch.launchMode === 'wrapped') terminalProcess.agentProbe = { screenMatches: 0 };
    const panelId = terminalProcess.panelId;
    const ptyProcess = terminalProcess.pty;
    let cliReadySignaled = false;
    let cliActuallyReady = false;
    let actualReadyTimer: ReturnType<typeof setTimeout> | undefined;
    // Declare before signalCliReady so the closure can reference it
    let onCliOutput: ReturnType<typeof ptyProcess.onData> | null = null;
    const isOpenCode = agentType === 'opencode';

    const signalCliReady = (actualReady: boolean) => {
      if (this.terminals.get(panelId) !== terminalProcess || terminalProcess.destroying) return;
      if (!actualReady && isOpenCode) return;
      if (actualReady) {
        if (cliActuallyReady) return;
        cliActuallyReady = true;
        if (onCliOutput) onCliOutput.dispose();
        onCliOutput = null;
      } else if (cliReadySignaled) {
        return;
      }

      if (!cliReadySignaled) {
        cliReadySignaled = true;

        // Persist isCliReady on panel state (best-effort, fire-and-forget)
        const currentPanel = panelManager.getPanel(panelId);
        if (currentPanel) {
          const ps = currentPanel.state;
          const cs2 = terminalCustomState(ps);
          cs2.isCliReady = true;
          ps.customState = cs2;
          panelManager.updatePanel(panelId, { state: ps }); // async, not awaited
        }

        // Emit to renderer
        this.sendRendererEvent('terminal:cliReady', { panelId });
        if (agentType !== 'opencode') {
          this.holdInitialInput(panelId);
        }
      }

      if (actualReady && agentType === 'opencode') {
        // OpenCode's actual output is the prompt-delivery boundary; its
        // UI timeout must not consume input before the TUI is ready.
        this.sendInitialInputOnce(panelId);
      }
    };

    // Listen for CLI output after command injection. Cursor launches are
    // preceded by the create-chat compound's shell traffic, so ready is
    // gated on the TUI's own first render signal; other agents keep the
    // first-byte trigger. Either way, fire a single delayed signal.
    const cursorReady = agentType === 'cursor'
      ? createCursorReadyDetector()
      : null;
    if (isOpenCode) {
      terminalProcess.onOpenCodeReady = () => signalCliReady(true);
    } else {
      onCliOutput = ptyProcess.onData((chunk: string) => {
        if (cursorReady && !cursorReady(chunk)) return;
        if (actualReadyTimer) return;
        // Small delay to let the CLI render its first frame
        actualReadyTimer = setTimeout(() => {
          actualReadyTimer = undefined;
          signalCliReady(true);
        }, 300);
      });
    }

    // Safety timeout: dismiss after 10s regardless
    setTimeout(() => signalCliReady(false), 10000);
  }

  /** Resolve and persist a launch command for a panel's live shell. */
  private async resolveLaunchInShell(panelId: string, initialCommand: string): Promise<CliLaunchResolution> {
    const panel = panelManager.getPanel(panelId);
    if (!panel) throw new Error(`Panel ${panelId} not found`);
    const state = terminalCustomState(panel.state);
    const currentTerminal = this.terminals.get(panelId);
    const launch = this.resolveCliLaunchCommand(panelId, initialCommand, state, state.shellType ?? currentTerminal?.shellProcessName, currentTerminal?.isWSL);
    const isDirectOpenCode = launch.customState.agentType === 'opencode'
      && launch.customState.launchMode !== 'wrapped'
      && !effectiveCustomResume(launch.customState)
      && !launch.customState.preserveLaunchCommand;
    if (isDirectOpenCode && this.terminals.has(panelId)) {
      panel.state = (await this.persistOpenCodeLaunchState(panelId, {
        ...panel.state,
        customState: launch.customState,
      }, launch.customState.agentSessionId)).state;
    } else {
      panel.state.customState = launch.customState;
      await panelManager.updatePanel(panelId, { state: panel.state });
    }
    const terminal = this.terminals.get(panelId);
    if (terminal) {
      // A new launch in this shell reports its own ID, and its own conversation.
      terminal.reportedSessionIdLocked = undefined;
      terminal.capturedAgentSessionId = undefined;
      terminal.sessionIdLogFile = launch.sessionIdLogFile;
      terminal.lastLoggedSessionId = undefined;
      terminal.agentSessionScrapeBuffer = '';
      terminal.agentSessionAnsiTail = undefined;
      terminal.launchId = randomUUID();
    }
    console.log(`[TerminalPanelManager] Relaunching panel ${panelId} in its shell, ${relaunchLogDetail(launch.customState)}.`);
    return launch;
  }

  private async persistOpenCodeLaunchState(
    panelId: string,
    state: ToolPanel['state'],
    sessionId: string | undefined,
  ): Promise<ToolPanel> {
    await panelManager.updatePanel(panelId, { state });
    // Pause owns its mark: this direct write keeps whatever the database holds now.
    const saved = databaseService.getPanel(panelId);
    const savedPaused = saved ? pausedMarkOf(saved) : undefined;
    state = { ...state, customState: { ...terminalCustomState(state), paused: savedPaused } };
    if (saved) panelManager.forgetPanelList(saved.sessionId);
    const durableWriteAcknowledged = databaseService.updatePanel(panelId, { state });
    const persistedPanel = databaseService.getPanel(panelId);
    const persistedCustomState = persistedPanel ? terminalCustomState(persistedPanel.state) : undefined;
    if (
      !durableWriteAcknowledged
      || !persistedPanel
      || persistedCustomState?.agentSessionId !== sessionId
    ) {
      throw new Error(`OpenCode session persistence was not acknowledged for panel ${panelId}`);
    }
    return persistedPanel;
  }

  async initializeTerminal(panel: ToolPanel, cwd: string, wslContext?: WSLContext | null, priority: number = 1, initialDimensions?: { cols: number; rows: number }, updateOperationId?: string): Promise<void> {
    if (this.terminals.has(panel.id)) {
      return;
    }

    const pending = this.terminalInitializations.get(panel.id);
    if (pending) {
      await pending;
      return;
    }
    // Showing, restoring or resuming a tab reaches here too, and none of them may run its command.
    if (commandOf(panelManager.getPanel(panel.id) ?? panel)) {
      await this.settleLostCommand(panel.id);
      return;
    }
    await this.launchTerminal(panel, cwd, wslContext, priority, initialDimensions, updateOperationId);
  }

  private async launchTerminal(panel: ToolPanel, cwd: string, wslContext?: WSLContext | null, priority: number = 1, initialDimensions?: { cols: number; rows: number }, updateOperationId?: string): Promise<void> {
    const initialization = this.initializeTerminalOnce(panel, cwd, wslContext, priority, initialDimensions, updateOperationId);
    this.terminalInitializations.set(panel.id, initialization);
    try {
      await initialization;
    } finally {
      if (this.terminalInitializations.get(panel.id) === initialization) {
        this.terminalInitializations.delete(panel.id);
      }
    }
  }

  /**
   * Runs a `runpane run` tab's command as the tab's own program: its first run, or Run again. No
   * other path starts it. The start is saved before the program exists, so a crash in between
   * leaves a command that reads as lost, never one that looks unstarted.
   *
   * `lastRun` is the `startedAt` of the run the caller saw finish, or undefined for a command that
   * never ran. A repeated or late request names a run that is no longer the last, and starts nothing.
   */
  async startCommand(panelId: string, lastRun: string | undefined, cwd: string, wslContext?: WSLContext | null): Promise<void> {
    const panel = panelManager.getPanel(panelId);
    const command = panel && commandOf(panel);
    if (!panel || !command) {
      throw new PaneError('ERR_PANEL_NO_COMMAND', `Tab ${panelId} has no command to run. Nothing was started.`, 'Run a command in a new tab with `runpane run -- <command>`.');
    }
    if (this.isCommandLive(panelId)) {
      throw new PaneError('ERR_COMMAND_RUNNING', `The command in tab ${panel.title} is still running, so it was not started again.`, `Wait for it with \`runpane panels wait --panel ${panelId} --for exit\`.`);
    }
    if (command.startedAt !== lastRun) {
      throw new PaneError('ERR_COMMAND_RUN_AGAIN', `The command in tab ${panel.title} has been run since you asked, so it was not started again.`, `Read how it ended with \`runpane panels output --panel ${panelId}\`, then press Run again if you still want to.`);
    }
    this.commandStarts.add(panelId);
    try {
      const paused = pausedMarkOf(panel);
      if (paused) throw moveHoldError(panelId, paused);
      await this.launchTerminal(panelManager.getPanel(panelId) ?? panel, cwd, wslContext);
    } catch (error) {
      await panelManager.updateCommand(panelId, current => {
        // A start refused before it was saved leaves the last run's result in place.
        if (current.finishedAt) return undefined;
        return { line: current.line, startedAt: current.startedAt, finishedAt: new Date().toISOString(), outcome: 'failed-to-start', error: reasonOf(error) };
      }).catch(failure => console.error(`[TerminalPanelManager] Could not save why panel ${panelId}'s command did not start:`, failure));
      throw error;
    } finally {
      this.commandStarts.delete(panelId);
    }
  }

  /** Whether the tab's command is running or being started. */
  isCommandLive(panelId: string): boolean {
    return this.commandStarts.has(panelId) || this.terminals.has(panelId) || this.terminalInitializations.has(panelId);
  }

  /** A command saved as running with nothing running it was lost with the Pane, or terminal host, that ran it. */
  async settleLostCommand(panelId: string): Promise<void> {
    const panel = panelManager.getPanel(panelId);
    const command = panel && commandOf(panel);
    if (!command || command.finishedAt || this.isCommandLive(panelId)) return;
    await panelManager.updateCommand(panelId, current => {
      if (current.finishedAt || this.isCommandLive(panelId)) return undefined;
      return { ...current, finishedAt: new Date().toISOString(), outcome: current.startedAt ? 'unknown' : 'failed-to-start' };
    });
  }

  /** Saves how a live command ended. Keeps an end already saved. */
  private async recordCommandEnd(terminal: TerminalProcess, exit: { exitCode: number; signal?: number } | undefined, lost = false): Promise<void> {
    try {
      await panelManager.updateCommand(terminal.panelId, current => {
        if (current.finishedAt) return undefined;
        const ended = { line: current.line, startedAt: current.startedAt, finishedAt: new Date().toISOString(), outputTruncated: terminal.outputTruncated };
        if (lost) return { ...ended, outcome: 'unknown' };
        if (terminal.commandStoppedBy || !exit) return { ...ended, outcome: 'stopped', stoppedBy: terminal.commandStoppedBy ?? 'close' };
        // node-pty reports a signalled program with exit code 0, and signal 0 when there was none.
        return exit.signal
          ? { ...ended, outcome: 'exited', exitCode: 128 + exit.signal, signal: exit.signal }
          : { ...ended, outcome: 'exited', exitCode: exit.exitCode };
      });
    } catch (error) {
      // A closed tab has no row left to write to.
      if (panelManager.getPanel(terminal.panelId)) console.error(`[TerminalPanelManager] Could not save how panel ${terminal.panelId}'s command ended:`, error);
    }
  }

  /**
   * A command's program is gone. Its output is drawn and saved before its end is, so whoever waits
   * for the end reads every line.
   */
  private async finishCommand(terminal: TerminalProcess, exit: { exitCode: number; signal?: number } | undefined, lost = false): Promise<void> {
    const { panelId } = terminal;
    try {
      await this.saveTerminalState(panelId);
    } catch (error) {
      terminal.outputTruncated = true;
      console.error(`[TerminalPanelManager] Failed to save the output of panel ${panelId}:`, error);
    }
    await this.recordCommandEnd(terminal, exit, lost);
    this.emit('command-ended', panelId);
    if (this.terminals.get(panelId) !== terminal) return;
    // Asked to stop: whatever it left running ends too. One that ended by itself may leave a server up.
    if (terminal.stopTracker && terminal.destroying) terminal.destroying.reaped = this.reapStoppedProcesses(panelId, terminal.stopTracker);
    try {
      this.retireTerminal(terminal, exit);
    } finally {
      terminal.screenEmulator?.dispose();
    }
    this.sendRendererEvent('terminal:exited', { sessionId: terminal.sessionId, panelId, exitCode: exit?.exitCode ?? 0, signal: exit?.signal ?? null });
  }

  private async initializeTerminalOnce(panel: ToolPanel, cwd: string, wslContext?: WSLContext | null, priority: number = 1, initialDimensions?: { cols: number; rows: number }, updateOperationId?: string): Promise<void> {
    if (this.terminals.has(panel.id)) {
      return;
    }

    const waiting = terminalCustomState(panel.state).pendingSnapshotSessionId;
    if (waiting) {
      const snapshot = await panelManager.initialSnapshot(waiting);
      const current = panelManager.getPanel(panel.id);
      if (!current) return;
      const customState = { ...terminalCustomState(current.state), pendingSnapshotSessionId: undefined, agentFarmSnapshot: snapshot };
      await panelManager.updatePanel(panel.id, { state: { ...current.state, customState } });
      if (terminalCustomState(current.state).agentFarmSnapshot !== snapshot) {
        throw new PaneError('AGENT_FARM_SNAPSHOT_FAILED', 'Pane could not save the snapshot on this terminal.', 'Check free disk space and retry.');
      }
      panel = current;
    }
    const sessionState = terminalCustomState(panel.state);
    const unsentOneTimePrompt = !sessionState.initialInputSentAt
      && sessionState.initialInput?.startsWith(PANE_ONE_TIME_PROMPT_OPENING) === true;
    if ((sessionState.orchestrationSessionId || isOrchestrationInternalSessionId(panel.sessionId)) && !unsentOneTimePrompt) {
      // Also cover supervisor restoration before the Session manager refreshes
      // old launch records. Never deliver historical bootstrap input again.
      // Pane's one-time prompts (the migrate offer, a Session's opening prompt)
      // are the only first prompts a Session sends.
      panel.state.customState = { ...sessionState, initialInput: undefined };
    }
    cwd = sessionState.orchestrationWorkspace ?? cwd;
    let sessionRuntimeRc: string | undefined;
    let claudeTrustFolder: string | undefined;
    if (sessionState.orchestrationSessionId) {
      const record = readSessionForLaunch(sessionState.orchestrationSessionId);
      cwd = prepareSessionWorkspace(sessionState.orchestrationSessionId, record?.profile ?? sessionState.orchestrationProfile, record);
      if (record?.runtime === 'wsl') {
        if (process.platform !== 'win32') throw new Error('WSL Sessions require Windows');
        wslContext = sessionWSLContext(record, cwd);
        sessionRuntimeRc = sessionRuntimePath(path.join(cwd, '.pane-runtime', 'bashrc'), record);
        cwd = sessionRuntimePath(cwd, record);
      } else if (sessionState.agentType === 'claude') {
        // Claude asks to trust every folder it has not seen. A Session folder is
        // Pane's own and holds no project code, so Pane answers that prompt for it.
        claudeTrustFolder = cwd;
      }
    }

    // Read the project's variables before taking a spawn slot: a keychain item
    // another app owns can make macOS ask the user first. Session panels belong
    // to no project.
    const projectEnv: ResolvedProjectEnv = sessionState.orchestrationSessionId
      ? { env: {}, warnings: [] }
      : await this.projectEnv.resolveForSession(panel.sessionId, panel.metadata?.teammate ?? null, panel.id);

    // An adopted agent is staged after the shell starts and has only launchCommand here.
    const agentCommand = sessionState.initialCommand ?? sessionState.launchCommand;
    const directories = !commandOf(panel) && !sessionState.orchestrationSessionId && !sessionState.sshHost && agentCommand
      ? await availableDirectories(databaseService, paneProject(databaseService, panel.sessionId), cwd, sessionState.sessionFolder)
      : undefined;
    if (directories) projectEnv.warnings.push(...directories.warnings);
    if (directories?.folders.length) {
      projectEnv.env.PANE_EXTRA_DIRECTORIES = JSON.stringify(directories.folders);
      if (sessionState.launchMode === 'wrapped' || sessionState.preserveLaunchCommand || effectiveCustomResume(sessionState)) {
        projectEnv.warnings.push('This launcher controls folder access. Pane shares paths through PANE_EXTRA_DIRECTORIES.');
      } else {
        const agent = sessionState.agentType ?? resolveAgentTypeFromCommand(agentCommand);
        const config = agent && agentConfig(agent);
        if (!config?.terminal.editableDirectoryFlag && !config?.chat?.adapter?.sessionFolderSettingsMeta) {
          projectEnv.warnings.push('Pane can only share paths with this agent through PANE_EXTRA_DIRECTORIES. The agent controls folder access.');
        } else if (config.terminal.editableDirectoryFlag && directories.folders.some(folder => !folder.editable)) {
          projectEnv.warnings.push('Pane shares read-only folder paths through PANE_EXTRA_DIRECTORIES. Pane cannot enforce read-only access for this agent.');
        }
      }
    }

    // Wait for a spawn slot (caps concurrent PTY spawns to prevent CPU spikes)
    await this.acquireSpawnSlot(priority);

    // Re-check after waiting — another call may have initialized this panel
    if (this.terminals.has(panel.id)) {
      this.releaseSpawnSlot();
      return;
    }

    try {

    const authoritativePanel = panelManager.getPanel(panel.id);
    if (!authoritativePanel) {
      throw new Error(`Panel ${panel.id} not found during terminal initialization`);
    }
    panel = authoritativePanel;
    const heldState = terminalCustomState(panel.state);
    const updateHold = heldState.updateResumeHold;
    if (updateHold && updateHold !== updateOperationId) {
      if (updateHoldIsLive(updateHold)) {
        throw new PaneError('ERR_UPDATE_PANEL_HELD', `Panel ${panel.id} is waiting for update ${updateHold} to restore it; its command was not restarted.`, `Retry when the update finishes, or run runpane panels resume --panel ${panel.id} --yes to start it now.`);
      }
      // The update is over, so nothing else will restore this panel: it starts like any stopped
      // panel. The update's stop already cleared its saved input, so none is replayed.
      const state = { ...panel.state, customState: { ...heldState, updateResumeHold: undefined, updateResumeId: undefined } };
      await panelManager.updatePanel(panel.id, { state });
      panel = { ...panel, state };
    }
    if (heldState.paused?.by === 'move') throw moveHoldError(panel.id, heldState.paused);
    if (heldState.paused) {
      throw new PaneError('ERR_PANEL_PAUSED', `Tab ${panel.title} is paused, so it was not started.`, `Resume it from the tab, or run \`runpane panels resume --panel ${panel.id} --yes\`.`);
    }
    if (this.sessionTerminations.has(panel.sessionId)) {
      throw new PaneError(
        'ERR_PANEL_STILL_STOPPING',
        `Panel ${panel.id} is still stopping: its Pane's processes are being shut down. It was not restarted.`,
        `Wait a few seconds, then run \`runpane panels resume --panel ${panel.id} --yes\` again.`,
      );
    }
    const stopping = (this.stoppingProcesses.get(panel.id)?.processes ?? []).map(item => item.pid).filter(isProcessAlive);
    if (stopping.length > 0) {
      throw new PaneError(
        'ERR_PANEL_STILL_STOPPING',
        `Panel ${panel.id} is still stopping: its previous processes (${stopping.join(', ')}) have not exited. It was not restarted.`,
        commandOf(panel) ? 'Wait for them to exit, then press Run again.' : `Wait for them to exit, then run \`runpane panels resume --panel ${panel.id} --yes\` again.`,
      );
    }
    this.stoppingProcesses.delete(panel.id);

    const command = commandOf(panel);
    let shellPath: string;
    let shellArgs: string[] | string;
    let shellType: string;
    let spawnCwd: string | undefined = cwd;

    // A WSL repo with a missing saved distribution has a Linux cwd but no CommandRunner context.
    if (process.platform === 'win32' && !wslContext && cwd.startsWith('/')) {
      const projectId = databaseService.getSession(panel.sessionId)?.project_id;
      const project = projectId ? databaseService.getProject(projectId) : undefined;
      if (project?.wsl_enabled) {
        wslContext = { enabled: true, distribution: project.wsl_distribution ?? '', linuxPath: project.path };
      }
    }
    if (wslContext && process.platform === 'win32') {
      await checkWSLTerminal(wslContext.distribution);
      if (!cwd) {
        throw new PaneError('ERR_WSL_CWD', 'The WSL terminal has no working directory.', 'Check the Pane’s worktree path and reopen the tab.');
      }
      const wslShell = getWSLShellSpawn(wslContext.distribution, cwd, getRunpaneShimState()?.wslBashRcFile, command?.line);
      shellPath = wslShell.path;
      shellArgs = wslShell.args;
      if (sessionRuntimeRc) {
        shellArgs = ['-d', wslContext.distribution, '--exec', 'bash', '-lc',
          `cd ${escapeForBash(cwd)} && exec bash --rcfile ${escapeForBash(sessionRuntimeRc)} -i`];
      }
      shellType = 'bash';
      spawnCwd = undefined; // WSL handles cwd
    } else {
      const preferredShell = getRuntimeConfigManager().getPreferredShell();
      if (command) {
        const launch = ShellDetector.getTabCommand(command.line, preferredShell);
        shellPath = launch.shell;
        shellArgs = launch.args;
        shellType = launch.name;
      } else {
        const shellInfo = ShellDetector.getDefaultShell(preferredShell);
        shellPath = shellInfo.path;
        shellArgs = shellInfo.args || [];
        shellType = shellInfo.name;
      }
    }

    // On Linux an interactive shell reads its own PATH; a command's shell reads no profile.
    const isLinux = process.platform === 'linux' && !command;
    // Join startup's asynchronous probe instead of spawning a second, blocking
    // login shell while that probe is still running. Profiles remain unchanged.
    if (!isLinux) {
      await warmShellPath();
      // Closing a panel while its profile runs must not leave an orphan PTY.
      if (!panelManager.getPanel(panel.id)) return;
    }
    if (this.terminals.has(panel.id)) return;
    const enhancedPath = isLinux ? (process.env.PATH || '') : getShellPath();

    const panePort = panePortFor(panel.sessionId);

    /**
     * When spawning into WSL, pty.spawn's `env` sets variables on the wsl.exe
     * Windows process, which does NOT propagate them to the bash shell inside
     * the distro. WSLENV is Microsoft's opt-in mechanism: listing a var name
     * here tells WSL to copy that var's value from the Windows env into the
     * Linux env at shell startup. Without this, GIT_COMMITTER_* (and every
     * PANE_* var) silently disappear inside WSL terminals.
     */
    const isWSL = !!wslContext && process.platform === 'win32';
    // Resolve native OpenCode while the spawn slot is held and hard-persist its
    // exact identity before either PTY backend can create a process. Session
    // OpenCode policy runs here even for incompatible custom/preserved launches;
    // generic wrappers and custom launchers retain their legacy path.
    if (!command && isAgentTypedIntoShell(terminalCustomState(panel.state))) {
      // The agent the person typed here ended with the last shell.
      panel.state.customState = { ...terminalCustomState(panel.state), ...NO_TYPED_AGENT };
      void panelManager.updatePanel(panel.id, { state: panel.state }).catch(error => {
        console.warn(`[TerminalPanelManager] Failed to save that panel ${panel.id} is a plain shell again:`, error);
      });
    }
    let existingState = terminalCustomState(panel.state);
    const initialCommand = command ? undefined : existingState.initialCommand;
    const initialInput = command ? undefined : existingState.initialInput;
    let launchResolution: CliLaunchResolution | undefined;
    let launchStatePersistedBeforeSpawn = false;
    const commandAgent = resolveAgentTypeFromCommand(initialCommand);
    // Whether Pane starts an agent here. Saved with the tab once its PTY has
    // started, so that an agent detected in it later cannot change the answer
    // (ptyHost/bundledConpty.ts).
    const startsAgent = paneStartsAgent(existingState, Boolean(commandAgent));
    const agentLaunchUnsaved = startsAgent && existingState.agentLaunch !== initialCommand;
    if (agentLaunchUnsaved) existingState = { ...existingState, agentLaunch: initialCommand };
    const directNativeOpenCode = (Boolean(existingState.orchestrationSessionId)
      && (existingState.agentType === 'opencode' || commandAgent === 'opencode'))
      || (existingState.launchMode !== 'wrapped'
        && !effectiveCustomResume(existingState)
        && !existingState.preserveLaunchCommand
        && (existingState.agentType ?? commandAgent) === 'opencode');
    if (initialCommand && directNativeOpenCode) {
      launchResolution = this.resolveCliLaunchCommand(
        panel.id,
        initialCommand,
        existingState,
        shellType,
        isWSL,
      );
      const stateToPersist = {
        ...panel.state,
        customState: launchResolution.customState,
      };
      const persistedPanel = await this.persistOpenCodeLaunchState(
        panel.id,
        stateToPersist,
        launchResolution.customState.agentSessionId,
      );
      // Do not expose the launch identity in memory until durable read-back
      // confirms it. This also keeps test doubles and cache implementations in
      // sync with the exact state that reconstruction will read.
      panel.state = persistedPanel.state;
      launchStatePersistedBeforeSpawn = true;
    }
    const panelCustomState = launchResolution?.customState ?? existingState;
    const signIn = accountSignInOf(panel);
    const accounts: TabAccounts = signIn ? { ids: {}, env: accountEnv(signIn) }
      : panelCustomState.sshHost ? { ids: {}, env: {} }
        : tabAccounts({ paneId: panel.sessionId, orchestrationSessionId: panelCustomState.orchestrationSessionId });
    const accountVendor = agentAccountVendor(panelCustomState.agentType ?? commandAgent);
    if (isWSL) {
      refuseUnreachableAccount(accounts, accountVendor, 'WSL');
      accounts.env = {};
    }
    const updateResumeNonce = updateOperationId ? randomUUID() : undefined;
    // Build spawn env once so legacy and ptyHost paths receive identical values.
    const spawnCols = initialDimensions?.cols || 80;
    const spawnRows = initialDimensions?.rows || 30;

    // The ptyHost RPC DTO requires `Record<string, string>`, so both the legacy
    // `pty.spawn` path and the ptyHost path get the same undefined-free shape.
    const inheritedEnv = interactiveTerminalEnv();
    // A Pane launched from an orchestrator must not inherit the parent's role or Session folder.
    delete inheritedEnv.PANE_ORCHESTRATION_SESSION_ID;
    delete inheritedEnv.PANE_SESSION_DIR;
    delete inheritedEnv.PANE_EXTRA_DIRECTORIES;
    // Only the grant below may point this tab at an MCP endpoint, never one Pane inherited from an outer tab.
    delete inheritedEnv[PANE_MCP_URL_ENV];
    delete inheritedEnv[PANE_MCP_TOKEN_ENV];
    delete inheritedEnv.PANE_SCRATCH_DIR;
    // Each terminal gets its own OSC 7577 token; one Pane itself inherited is never passed on.
    delete inheritedEnv[PROGRAM_RESUME_TOKEN_ENV];
    const programResumeToken = !command && programResumeAllowed() ? newProgramResumeToken() : undefined;
    const programResumeEnv: Record<string, string> = {};
    if (programResumeToken) programResumeEnv[PROGRAM_RESUME_TOKEN_ENV] = programResumeToken;
    const sessionDirectoryEnv: Record<string, string> = {};
    // A Session terminal belongs to the Session's own Pane, so it gets that Pane's scratch folder.
    const scratchDirectory = panelCustomState.sshHost ? undefined : await paneScratchDirectory(panel.sessionId);
    if (!panelManager.getPanel(panel.id) || this.terminals.has(panel.id)) return;
    if (scratchDirectory) sessionDirectoryEnv.PANE_SCRATCH_DIR = isWSL && !scratchDirectory.startsWith('/') ? windowsPathToWSLMount(scratchDirectory) : scratchDirectory;
    // A Session terminal works in its folder; a worker reads the folder of the Session its Pane belongs to.
    const sessionDirectory = panelCustomState.orchestrationSessionId ? panelCustomState.orchestrationWorkspace : panelCustomState.sessionFolder;
    if (sessionDirectory) sessionDirectoryEnv.PANE_SESSION_DIR = isWSL && process.platform === 'win32' ? windowsPathToWSLMount(sessionDirectory) : sessionDirectory;
    const baseSpawnEnv = {
      ...inheritedEnv,
      ...getGitAttributionEnv(getRuntimeConfigManager().getConfig()),
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LANG: process.env.LANG || 'en_US.UTF-8',
      // The project's variables override the inherited environment; Pane's
      // own PATH, WORKTREE_PATH and PANE_* below always win.
      ...projectEnv.env,
      ...accounts.env,
      PATH: enhancedPath,
      WORKTREE_PATH: cwd,
      PANE_SESSION_ID: panel.sessionId,
      PANE_NOTES_FILE: isWSL || getRuntimeConfigManager().getConfig().notesEnabled !== true ? '' : noteContextPath(path.join(getAppDirectory(), 'notes'), panel.sessionId),
      PANE_PANEL_ID: panel.id,
      // Agent Farm's host-neutral names (D-403): print the AGENT_FARM_SESSION_ID line for this tab.
      [AGENT_FARM_HOST_ENV.reportSessionId]: '1',
      [PANE_INSTANCE_ENV]: paneInstanceTag(),
      PANE_PANEL_KIND: resolveTerminalPanelKind(panel, panelManager.getPanelsForSession(panel.sessionId)),
      PANE_UPDATE_RESUME_NONCE: updateResumeNonce ?? '',
      PANE_PORT: String(panePort),
      PANE_WORKSPACE_PATH: cwd,
      ...programResumeEnv,
      ...sessionDirectoryEnv,
    } satisfies Record<string, string>;
    // T-110 (D-4): the Session's Agent Farm snapshot from when the tab opened; WSL and SSH shells can't read this machine's path.
    const snapshotEnv = withSnapshotEnv(baseSpawnEnv, terminalSnapshot(panelCustomState, isWSL), profilesOn());
    const roleEnv: Record<string, string> = panelCustomState.orchestrationSessionId
      ? { ...snapshotEnv, PANE_ORCHESTRATION_SESSION_ID: panelCustomState.orchestrationSessionId, GIT_CEILING_DIRECTORIES: sessionRuntimePath(sessionGitCeiling(), isWSL ? { runtime: 'wsl', wslDistribution: wslContext?.distribution } : undefined) }
      : snapshotEnv;
    // Pane's own runpane goes first on PATH (see runpaneShim.ts). WSL shells
    // get it from the rcfile getWSLShellSpawn passes, as a Linux path.
    // A command's shell reads no interactive startup files, so the PATH alone is enough there.
    const launch = isWSL || !Array.isArray(shellArgs) || command
      ? { args: shellArgs, env: isWSL ? roleEnv : withRunpaneBinOnPath(roleEnv) }
      : withRunpaneOnPath({ name: shellType, args: shellArgs }, roleEnv);
    shellArgs = launch.args;
    const spawnEnv = launch.env;
    if (isWSL) {
      spawnEnv.WSLENV = buildWSLENV([
        'GIT_COMMITTER_NAME',
        'GIT_COMMITTER_EMAIL',
        'PANE_PORT',
        'PANE_SESSION_ID',
        'PANE_PANEL_ID',
        AGENT_FARM_HOST_ENV.reportSessionId,
        'PANE_PANEL_KIND',
        'PANE_UPDATE_RESUME_NONCE',
        'PANE_ORCHESTRATION_SESSION_ID',
        'PANE_SESSION_DIR',
        'PANE_SCRATCH_DIR',
        'GIT_CEILING_DIRECTORIES',
        'WORKTREE_PATH',
        'PANE_WORKSPACE_PATH',
        PROGRAM_RESUME_TOKEN_ENV,
        ...Object.keys(projectEnv.env),
      ], spawnEnv);
    }
    if (!command && !isWSL) {
      await requireTabAccount(accounts, accountVendor, spawnEnv, { interactive: true, cwd });
      if (!panelManager.getPanel(panel.id) || this.terminals.has(panel.id)) return;
    }
    // A tab whose agent reaches Pane's tools over HTTP gets a token; Pane knows the tab by it alone, and tools
    // run with this environment and folder. WSL and SSH agents can't reach this machine's loopback, and
    // wrapped or preserved commands run as saved, so those keep `runpane mcp` over stdio.
    const mcpAgent = panelCustomState.agentType ?? commandAgent;
    const usesPaneMcp = terminalUsesPaneMcp(mcpAgent) && !isWSL && !panelCustomState.sshHost
      && panelCustomState.launchMode !== 'wrapped' && !panelCustomState.preserveLaunchCommand;
    const paneMcp = usesPaneMcp && mcpAgent ? grantPaneMcp({ panelId: panel.id, env: { ...spawnEnv }, cwd, agentLabel: agentLabel(mcpAgent) }) : undefined;
    if (paneMcp) Object.assign(spawnEnv, paneMcp, paneMcpConfigEnv(mcpAgent, { ...spawnEnv, ...paneMcp }));
    existingState = terminalCustomState(panel.state);

    // Read the setting once per spawn so we don't scatter config reads.
    // `getPtyHostRuntime()` returns null when the setting is off or when
    // supervisor startup failed; in either case we transparently fall back to
    // the legacy `pty.spawn` path.
    const runtimeConfigManager = getRuntimeConfigManager();
    const useFlag = runtimeConfigManager.getUsePtyHost();
    let supervisor: PtyHostRuntime | null = null;
    if (useFlag) {
      supervisor = getPtyHostRuntime();
      if (!supervisor) {
        console.warn('[ptyHost] supervisor unavailable, falling back to legacy pty.spawn');
      }
    }
    const usePtyHost = !!supervisor;

    // Saved before the program exists: from here on only startCommand can run it again.
    if (command) await panelManager.updateCommand(panel.id, ({ line }) => ({ line, startedAt: new Date().toISOString() }));

    let ptyProcess: pty.IPty;
    let ptyHostId: string | undefined;
    // Windows: the ConPTY that passes `CSI c` and `CSI 6 n` through, which this
    // manager answers in setupTerminalHandlers (see ptyHost/bundledConpty.ts).
    // A plain Git Bash tab keeps the built-in one. True once the PTY has
    // started on the bundled one, false when it fell back.
    const wantsBundledConpty = prefersBundledConpty({ gitBash: !isWSL && shellType === 'gitbash', startsAgent });
    let bundledConpty = false;

    if (usePtyHost && supervisor) {
      // Flag-on path: spawn via ptyHost UtilityProcess. Critical invariant:
      // `this.terminals.set(...)` happens only AFTER the spawn response lands
      // so synchronous `.pid` readers (getSessionPids, killProcessTree) never
      // observe a pid-less handle.
      const spawned = await supervisor.spawn({
        shell: shellPath,
        args: shellArgs,
        cwd: spawnCwd,
        cols: spawnCols,
        rows: spawnRows,
        env: spawnEnv,
        name: 'xterm-256color',
        bundledConpty: wantsBundledConpty,
      });
      bundledConpty = spawned.bundledConpty === true;
      const handle = supervisor.getHandle(spawned.ptyId);
      if (!handle) {
        throw new Error(`[ptyHost] supervisor returned ptyId=${spawned.ptyId} but getHandle() was undefined`);
      }
      ptyProcess = new PtyHandleShim(handle, spawnCols, spawnRows);
      ptyHostId = spawned.ptyId;
    } else {
      // Flag-off path: legacy direct pty.spawn. Unchanged behavior.
      const options = {
        name: 'xterm-256color',
        cols: spawnCols,
        rows: spawnRows,
        cwd: spawnCwd,
        env: spawnEnv,
      };
      if (wantsBundledConpty) {
        const started = spawnOnBundledConpty(pty.spawn, shellPath, shellArgs, options);
        ptyProcess = started.pty;
        bundledConpty = started.bundledConpty;
      } else {
        ptyProcess = pty.spawn(shellPath, shellArgs, options);
      }
      if (command && process.platform !== 'win32') holdOpenUntilExit(ptyProcess);
    }

    // Another initialization can finish while the ptyHost spawn is awaited.
    if (this.terminals.has(panel.id)) {
      ptyProcess.kill();
      return;
    }

    // Create terminal process object
    const terminalProcess: TerminalProcess = {
      updateResumeNonce,
      launchCwd: cwd,
      extraDirectories: directories?.folders,
      runsCommand: Boolean(command),
      pty: ptyProcess,
      ptyId: ptyHostId,
      isPtyHost: usePtyHost,
      answersConsoleQueries: bundledConpty,
      panelId: panel.id,
      sessionId: panel.sessionId,
      scrollbackBuffer: '',
      alternateScreenBuffer: '',
      screenEmulator: this.emulatorHost().createEmulator(spawnCols, spawnRows, {
        reconnect: this.emulatorHost,
        replay: () => terminalProcess.scrollbackBuffer + (terminalProcess.isAlternateScreen
          ? `\x1b[?1049h${terminalProcess.alternateScreenBuffer}` : ''),
      }),
      lastActivity: new Date(),
      outputGeneration: 0,
      isWSL: !!(wslContext && process.platform === 'win32'),
      // Capture wslContext so `respawnAll` can re-inject the same WSLENV /
      // distro / user settings after a ptyHost supervisor restart without
      // having to reconstruct it from project state.
      wslContext: wslContext ?? null,
      flowControl: createFlowControlRecord(),
      outputBuffer: '',
      outputFlushTimer: null,
      // No viewer means nobody can ACK. Preserve registered viewers on a
      // supervisor respawn; new panels become visible when a client attaches.
      isVisible: (this.visibleViewersByPanel.get(panel.id)?.size ?? 0) > 0,
      isAlternateScreen: false,
      inSyncBlock: false,
      filterInAltScreen: false,
      agentType: this.resolveTerminalAgentType(launchResolution?.customState ?? existingState),
      shellProcessName: normalizeProcessName(shellPath),
      agentSessionScrapeBuffer: '',
      launchId: randomUUID(),
      heldInput: process.platform === 'win32' && !wslContext && !command ? [] : undefined,
      claudeTrustFolder,
      accounts,
      spawnEnv,
      programResume: programResumeToken
        ? new ProgramResumeRecords(programResumeToken, process.platform === 'win32' && !wslContext ? 'windows' : 'posix')
        : undefined,
    };

    // Store in map (ptyHost path: pid is already populated on the shim).
    this.terminals.set(panel.id, terminalProcess);
    // A tab restarted in place (a failed Switch to chat, Resume) redraws at once, behind its loading overlay.
    const relaunch = this.launchedPanels.has(panel.id);
    if (relaunch) this.sendRendererEvent('terminal:relaunched', { sessionId: panel.sessionId, panelId: panel.id });
    this.launchedPanels.add(panel.id);
    // A tab starting in a Pane that has paused tabs (a new tab, or one resumed) can end the Pane's paused state.
    if (panelManager.getPanelsForSession(panel.sessionId).some(other => pausedMarkOf(other))) {
      this.emit('pause-changed', { panelIds: [], paneIds: [panel.sessionId], paused: false });
    }

    // Install lifetime guards before any launch-state persistence can yield.
    this.setupTerminalHandlers(terminalProcess);
    // A screen that opened this tab before it ran already said what size it needs.
    this.settleTerminalSize(panel.id);

    // Begin at-a-glance status detection for AI/CLI agent panels.
    this.registerAgentStatusPanel(terminalProcess);

    // A variable that could not be read is missing from this shell; say so
    // after the first prompt, once the viewer that opened the panel is listening.
    if (projectEnv.warnings.length > 0) {
      const warn = () => { for (const warning of projectEnv.warnings) this.showNotice(panel.id, warning); };
      if (command) warn();
      else this.scheduleAfterShellPrompt(ptyProcess, warn);
    }

    if (agentLaunchUnsaved) {
      panel.state.customState = { ...terminalCustomState(panel.state), agentLaunch: initialCommand };
      void panelManager.updatePanel(panel.id, { state: panel.state }).catch(error => {
        console.warn(`[TerminalPanelManager] Failed to save how panel ${panel.id} was launched:`, error);
      });
    }

    // Tell the renderer which `ptyId` backs this panel so `TerminalPanel.tsx`
    // can ack flow-control bytes over the ptyHost port. Flag-off path skips
    // this: the renderer acks over IPC.
    if (usePtyHost && ptyHostId) {
      this.sendRendererEvent('terminal:ptyReady', {
        sessionId: panel.sessionId,
        panelId: panel.id,
        ptyId: ptyHostId,
      });
    }
    
    // Wait for the shell prompt before sending an initial command.
    let commandToRun: string | undefined;
    let recoveryNotice: string | undefined;
    if (initialCommand && !launchResolution) {
      try {
        if (terminalProcess.isWSL && wslContext && !existingState.updateResumeId
          && (existingState.customResumeStarted || existingState.wasInterrupted) && plainWslClaudeSession(initialCommand, existingState)) {
          const saved = existingState.agentSessionId;
          const candidates = await wslClaudeConversations(wslContext, saved);
          if (this.terminals.get(panel.id) !== terminalProcess || terminalProcess.destroying) return;
          if (saved) {
            // A tab closed before its first turn has no transcript to resume.
            existingState = { ...existingState, hasClaudeSessionId: candidates?.includes(saved) ?? true };
          } else {
            const open = openConversations(panel.id);
            const id = candidates?.find(candidate => isValidUuid(candidate) && !open.has(candidate));
            if (id) existingState = { ...existingState, agentSessionId: id };
            recoveryNotice = id
              ? 'Opened the most recent conversation here · Pick another with /resume.'
              : 'Started a new conversation. Pane could not find an available conversation here. Type /resume to pick one.';
          }
        }
        launchResolution = this.resolveCliLaunchCommand(panel.id, initialCommand, existingState, shellType, terminalProcess.isWSL, cwd);
      } catch (error) {
        // Leave the shell usable and say why the command did not start.
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(`[TerminalPanelManager] Could not launch ${initialCommand} in panel ${panel.id}:`, error);
        terminalProcess.outputBuffer += `\r\n\x1b[31mPane could not start "${initialCommand}": ${reason}\x1b[0m\r\n`;
        this.flushOutputBuffer(terminalProcess);
        if (existingState.updateResumeId) throw error;
      }
    }
    if (initialCommand && launchResolution) {
      // Pane's own launch command restarts this tab, so a resume record left by its program is not used.
      if (launchResolution.customState.programResume) {
        launchResolution.customState = { ...launchResolution.customState };
        delete launchResolution.customState.programResume;
      }
      await this.takeProgramResume(panel, terminalProcess, shellType, false);
      if (this.terminals.get(panel.id) !== terminalProcess || terminalProcess.destroying) return;
      commandToRun = launchResolution.commandToRun;
      terminalProcess.sessionIdLogFile = launchResolution.sessionIdLogFile;
      const isCliCommand = launchResolution.isCliCommand;
      if (relaunch) console.log(`[TerminalPanelManager] Relaunching panel ${panel.id} in a new shell, ${relaunchLogDetail(launchResolution.customState)}.`);

      if (isCliCommand && !launchStatePersistedBeforeSpawn) {
        panel.state.customState = launchResolution.customState;
        await panelManager.updatePanel(panel.id, { state: panel.state }).catch(error => {
          console.warn(`[TerminalPanelManager] Failed to persist CLI launch state for panel ${panel.id}:`, error);
        });
      }

      if (this.terminals.get(panel.id) !== terminalProcess || terminalProcess.destroying) return;

      // Detect the interactive prompt before injecting the command.
      // Previous approaches (fixed 500ms delay, then fire-on-any-data + 300ms) failed
      // because shell init output (MINGW banner, .bashrc) fires before the prompt is ready.
      // We check only the LAST line of the latest data chunk for a prompt pattern,
      // so banner lines ending with % or > don't trigger a false positive.
      const panelId = panel.id;
      const injectCommand = () => {
        if (this.terminals.get(panelId) !== terminalProcess || terminalProcess.destroying) return;
        try {
          // The launch command goes ahead of anything typed while the shell started.
          if (launchResolution.customState.initialInputMode === 'argument' && launchResolution.customState.initialInputSentAt) {
            this.emit('initial-input-delivery', panelId);
          }
          if (recoveryNotice) this.showNotice(panelId, recoveryNotice);
          this.releaseHeldInput(terminalProcess, this.bindRelaunch(terminalProcess, launchResolution!, commandToRun!) + '\r');
          terminalProcess.launchCommandWrittenAt = Date.now();
          terminalProcess.launchedCommand = commandToRun!;
          this.watchRelaunch(terminalProcess);

          // For CLI tool terminals, signal the frontend when the CLI responds
          if (isCliCommand) {
            this.armCliReadySignal(terminalProcess, launchResolution.customState);
          } else if (initialInput) {
            // A command Pane does not know yet may be a wrapper: its message waits for an identified agent.
            this.holdInitialInput(panelId);
          }
        } catch (error) {
          this.recordInitialInputFailure(terminalProcess, error instanceof Error ? error : new Error(String(error)));
        }
      };

      this.scheduleAfterShellPrompt(ptyProcess, injectCommand);
    } else if (!command) {
      // A plain terminal whose program reported how to resume it (OSC 7577) gets that command at its first prompt.
      const resumeLine = await this.takeProgramResume(panel, terminalProcess, shellType, !initialCommand);
      if (this.terminals.get(panel.id) !== terminalProcess || terminalProcess.destroying) return;
      if (resumeLine) {
        this.scheduleAfterShellPrompt(ptyProcess, () => {
          if (this.terminals.get(panel.id) === terminalProcess && !terminalProcess.destroying) this.releaseHeldInput(terminalProcess, `${resumeLine}\r`);
        });
      } else if (terminalProcess.heldInput) this.scheduleAfterShellPrompt(ptyProcess, () => this.releaseHeldInput(terminalProcess));
      if (initialInput) {
        setTimeout(() => {
          if (this.terminals.get(panel.id) === terminalProcess && !terminalProcess.destroying) this.sendInitialInputOnce(panel.id);
        }, 1000);
      }
    }

    // Update panel state
    const state = panel.state;
    state.customState = {
      ...state.customState,
      isInitialized: true,
      cwd: cwd,
      shellType: path.basename(shellPath),
      dimensions: { cols: initialDimensions?.cols || 80, rows: initialDimensions?.rows || 30 }
    };

    await panelManager.updatePanel(panel.id, { state });

    } finally {
      this.releaseSpawnSlot();
    }
  }

  /**
   * Schedules a visible panel's buffered output. The batch interval counts
   * from the last send, so output after a quiet spell (a typing echo, a
   * pager's next page) goes out once reads pause for OUTPUT_SETTLE_MS, which
   * gathers every read of a redraw that arrives in several, and at most one
   * interval after it began. A synchronized-output (DEC 2026) frame is
   * painted whole by xterm: a frame that just opened is held until it closes
   * or a full interval passes, and a closed frame goes out once the
   * interactive interval has passed since the last send.
   */
  private scheduleVisibleOutputFlush(terminal: TerminalProcess, wasInSyncBlock: boolean, chunk: string): void {
    const sinceFlush = performance.now() - (terminal.lastOutputFlushAt ?? -Infinity);
    const interval = Date.now() < (terminal.interactiveOutputUntil ?? 0)
      ? OUTPUT_BATCH_INTERVAL_INTERACTIVE : OUTPUT_BATCH_INTERVAL;
    let wait: number;
    if (!terminal.inSyncBlock && (wasInSyncBlock || chunk.includes(SYNC_END))) {
      wait = OUTPUT_BATCH_INTERVAL_INTERACTIVE - sinceFlush;
      if (wait <= 0) {
        this.flushOutputBuffer(terminal);
        return;
      }
    } else if (terminal.inSyncBlock && !wasInSyncBlock) {
      wait = interval;
    } else if (!terminal.inSyncBlock && sinceFlush >= interval) {
      const now = performance.now();
      terminal.quietOutputSince ??= now;
      wait = Math.max(0, Math.min(OUTPUT_SETTLE_MS, terminal.quietOutputSince + interval - now));
    } else if (terminal.outputFlushTimer) {
      return;
    } else {
      wait = interval - sinceFlush;
    }
    if (terminal.outputFlushTimer) clearTimeout(terminal.outputFlushTimer);
    terminal.outputFlushTimer = setTimeout(() => {
      this.flushOutputBuffer(terminal);
    }, wait);
  }

  /** See syncBlockClearFilter.ts — state lives on the terminal object. */
  private filterSyncBlockClears(terminal: TerminalProcess, data: string): string {
    return filterSyncBlockClears(terminal, data);
  }

  private setupTerminalHandlers(terminal: TerminalProcess): void {
    if (terminal.screenEmulator) terminal.screenEmulator.onProgramStatusQuery = () => {
      if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
      try {
        terminal.pty.write(programStatusQueryReply(process.platform === 'win32' && !terminal.answersConsoleQueries));
      } catch (error) {
        console.warn(`[TerminalPanelManager] Could not answer an OSC 7501 query in ${terminal.panelId}:`, error);
      }
    };
    // The bundled Windows ConPTY passes `CSI c` and `CSI 6 n` to the terminal,
    // and asks them itself (before the shell starts, after a resize) and waits.
    // Answering here, off the same parsed stream as the OSC 7501 query above,
    // keeps the answers in the order they were asked and works with no
    // renderer attached. A renderer's own answer is dropped in writeToTerminal.
    if (terminal.screenEmulator && terminal.answersConsoleQueries) terminal.screenEmulator.onConsoleQuery = (answer) => {
      if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
      try {
        terminal.pty.write(answer);
      } catch (error) {
        console.warn(`[TerminalPanelManager] Could not answer a console query in ${terminal.panelId}:`, error);
      }
    };
    if (terminal.screenEmulator) terminal.screenEmulator.onProgramResumeReport = (body) => {
      if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
      this.handleProgramResumeReport(terminal, body);
    };
    // Handle terminal output
    terminal.pty.onData((data: string) => {
      if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
      // Update last activity
      const outputAt = new Date();
      terminal.lastActivity = outputAt;
      terminal.lastOutputAt = outputAt;
      terminal.outputGeneration += 1;

      // Feed PTY activity to the agent-status monitor (the "working" authority).
      this.agentStatusMonitor.noteActivity(terminal.panelId, outputAt.getTime());

      // Detect alternate screen buffer enter/exit for universal TUI detection
      // (works on WSL where pty.process reports wsl.exe instead of the Linux foreground app)
      // \x1b[?1049h = enter alternate screen, \x1b[?1049l = leave alternate screen
      const pasteModeData = (terminal.pasteModeSequenceTail ?? '') + data;
      terminal.pasteModeSequenceTail = pasteModeData.slice(-7);
      if (pasteModeData.includes('\x1b[?2004')) {
        const lastEnable = pasteModeData.lastIndexOf('\x1b[?2004h');
        const lastDisable = pasteModeData.lastIndexOf('\x1b[?2004l');
        if (lastEnable !== lastDisable) terminal.bracketedPasteMode = lastEnable > lastDisable;
      }

      const enterAlt = data.includes('\x1b[?1049h');
      const leaveAlt = data.includes('\x1b[?1049l');
      if (enterAlt || leaveAlt) {
        // If both appear in the same chunk, last one wins
        const lastEnter = data.lastIndexOf('\x1b[?1049h');
        const lastLeave = data.lastIndexOf('\x1b[?1049l');
        const newState = lastEnter > lastLeave;
        if (newState !== terminal.isAlternateScreen) {
          terminal.isAlternateScreen = newState;
          this.sendRendererEvent('terminal:alternateScreen', {
            panelId: terminal.panelId,
            active: newState
          });
        }
      }

      // Strip \x1b[2J inside DEC 2026 sync blocks before xterm.js sees the data
      const wasInSyncBlock = terminal.inSyncBlock;
      const filtered = this.filterSyncBlockClears(terminal, data);
      this.captureAgentSessionId(terminal, filtered);
      terminal.screenEmulator?.write(filtered);

      // Keep TUI redraw traffic separate from durable shell scrollback. Full-screen
      // apps emit high-volume cursor/clear sequences that are useful only as a
      // recent visual frame and should not evict normal history.
      this.addToScrollback(terminal, filtered);

      // Buffer output for batching instead of sending immediately
      terminal.outputBuffer += filtered;

      // Hidden panels cap per-flush size below HIGH_WATERMARK so a single
      // flush on a verbose background build can't alone trip backpressure.
      const sizeThreshold = terminal.isVisible ? OUTPUT_BATCH_SIZE : OUTPUT_BATCH_SIZE_HIDDEN;
      if (terminal.outputBuffer.length >= sizeThreshold) {
        // Buffer is large enough — flush immediately
        this.flushOutputBuffer(terminal);
      } else if (terminal.isVisible) {
        this.scheduleVisibleOutputFlush(terminal, wasInSyncBlock, filtered);
      } else if (!terminal.outputFlushTimer) {
        // Hidden panels keep their slower cadence.
        terminal.outputFlushTimer = setTimeout(() => {
          this.flushOutputBuffer(terminal);
        }, OUTPUT_BATCH_INTERVAL_HIDDEN);
      }
    });
    
    // Handle terminal exit
    terminal.pty.onExit((exitCode: { exitCode: number; signal?: number }) => {
      if (this.terminals.get(terminal.panelId) !== terminal) return;
      if (terminal.destroying) {
        // The save still owns the emulator; retain exit details until it drains.
        terminal.destroying.exit ??= exitCode;
        return;
      }
      if (terminal.runsCommand) {
        // A teardown of its own, so a close or pause meanwhile waits for this one.
        const teardown: TerminalTeardown = { exit: exitCode, finished: Promise.resolve() };
        terminal.destroying = teardown;
        teardown.finished = this.finishCommand(terminal, exitCode);
        return;
      }
      let retired = false;
      try {
        this.retireTerminal(terminal, exitCode);
        retired = true;
      } finally {
        if (!retired) terminal.screenEmulator?.dispose();
      }
      void this.persistExitScreenText(terminal);

      // Notify frontend (include signal for crash detection)
      this.sendRendererEvent('terminal:exited', {
        sessionId: terminal.sessionId,
        panelId: terminal.panelId,
        exitCode: exitCode.exitCode,
        signal: exitCode.signal ?? null
      });
    });
  }
  
  private addToScrollback(terminal: TerminalProcess, data: string): void {
    if (terminal.isAlternateScreen) {
      terminal.alternateScreenBuffer = appendAnsiSafe(
        terminal.alternateScreenBuffer,
        data,
        MAX_ALTERNATE_SCREEN_BUFFER_SIZE
      );
      return;
    }

    terminal.scrollbackBuffer = appendAnsiSafe(
      terminal.scrollbackBuffer,
      data,
      MAX_SCROLLBACK_BUFFER_SIZE
    );
  }
  
  isTerminalInitialized(panelId: string): boolean {
    return this.terminals.has(panelId);
  }

  getLastOutputAt(panelId: string): string | undefined {
    return this.terminals.get(panelId)?.lastOutputAt?.toISOString();
  }

  /**
   * Whether a terminal of this Pane just printed a sign-in link whose answer comes back to `port` on this
   * computer. A sign-in waits right below its link; an older link is an app's own, such as one its dev server logged.
   */
  printedSignInLinkTo(sessionId: string, port: number): boolean {
    const link = new RegExp(`redirect_ur[il]=http(?::|%3A)(?:/|%2F){2}(?:localhost|127\\.0\\.0\\.1|\\[::1\\]|%5B%3A%3A1%5D)(?::|%3A)${port}(?!\\d)`, 'iu');
    return [...this.terminals.values()].some(terminal => terminal.sessionId === sessionId
      // A long link wraps across the terminal's lines.
      && [terminal.scrollbackBuffer, terminal.alternateScreenBuffer].some(output =>
        link.test(this.stripAnsiSequences(output.slice(-SIGN_IN_LINK_WINDOW)).replace(/\s+/gu, ''))));
  }

  /** When any terminal last printed or exited, in ms since the epoch; 0 when none has. */
  latestOutputAt(): number {
    let latest = this.lastRetiredAt;
    for (const terminal of this.terminals.values()) latest = Math.max(latest, terminal.lastOutputAt?.getTime() ?? 0);
    return latest;
  }

  /** Viewport text with ghost cells (dim or placeholder grey) blanked, so placeholder hints do not read as typed input. */
  getInputScreenText(panelId: string): string | undefined {
    return this.terminals.get(panelId)?.screenEmulator?.state.inputScreenText;
  }

  /** Only the viewport's ghost cells, row for row with getInputScreenText. */
  getGhostScreenText(panelId: string): string | undefined {
    return this.terminals.get(panelId)?.screenEmulator?.state.ghostScreenText;
  }

  getOutputGeneration(panelId: string): number {
    return this.terminals.get(panelId)?.outputGeneration ?? 0;
  }

  /** Whether the program in the panel has turned on bracketed paste. */
  isBracketedPasteEnabled(panelId: string): boolean {
    return this.terminals.get(panelId)?.bracketedPasteMode === true;
  }
  
  /** Shows a line from Pane itself in the terminal without sending it to the shell. */
  showNotice(panelId: string, text: string): void {
    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying) return;
    const data = `\r\n\x1b[36m[Pane]\x1b[0m ${text}\r\n`;
    // Same three sinks as PTY output: the screen agents read, scrollback, and live viewers.
    terminal.screenEmulator?.write(data);
    this.addToScrollback(terminal, data);
    terminal.outputBuffer += data;
    this.flushOutputBuffer(terminal);
  }

  /** A tool approval may arrive between a paste and Enter. Check the live frame at every automated write. */
  showsPermission(panelId: string, shown?: { screenText?: string; agentType?: string }): boolean {
    if (claudePermissionPending(panelId)) return true;
    const live = this.terminals.get(panelId)?.screenEmulator?.state;
    const screen = live?.screenText ?? shown?.screenText ?? '';
    const agent = shown?.agentType ?? this.terminals.get(panelId)?.agentType ?? detectAgentFromScreen(screen);
    const rule = detectAgentState(getManifestForAgent(agent), { screen, oscTitle: '', oscProgress: '' }).matchedRuleId;
    if (rule === 'workspace_trust_prompt' || rule === 'folder_trust_prompt') return false;
    if (live?.programStatus?.kind === 'permission' && live.programStatus.state === 'blocked') return true;
    if (rule === 'mcp_tool_approval' || rule === 'live_approval_prompt' || rule === 'live_permission_action'
      || rule === 'bash_permission_prompt' || rule === 'generic_permission_prompt' || rule === 'dynamic_workflow_prompt') return true;
    // A numbered permission menu can also win as Claude's generic selection menu.
    const lines = screen.split('\n').map(line => line.trim()).filter(Boolean);
    if (/^allow command\?\s+yes\s+no$/iu.test(lines.slice(-2).join(' '))) return true;
    const first = lines.map(line => /^[\u276f\u203a\u00bb>]?\s*1\.\s/u.test(line)).lastIndexOf(true);
    if (first < 0) return rule === 'live_overlay' && /allow once.*always allow/iu.test(lines.slice(-3).join(' '));
    const choice = lines[first].replace(/^[\u276f\u203a\u00bb>]\s*/u, '');
    const question = lines[first - 1] ?? '';
    if (/^1\. yes\b/iu.test(choice) && /^(?:do you want to (?:proceed|allow|make this edit)|would you like to allow)/iu.test(question)) {
      return /(?:esc to cancel[^\n]*|\(esc\)|\d+\.\s*no)$/iu.test(lines.at(-1) ?? '');
    }
    return /^1\.\s*(?:Yes, proceed \(y\)|Allow\s+Run the tool and continue)/iu.test(choice)
      && /esc to cancel$/iu.test(lines.at(-1) ?? '');
  }

  writeProgrammaticInput(panelId: string, data: string, shown?: TerminalPanelSnapshot): void {
    if (this.showsPermission(panelId, shown)) {
      throw new PaneError('ERR_PANEL_PERMISSION_REQUIRED', 'This permission prompt requires human approval. Pane sent no input.', 'Ask the person to answer in Approvals or directly in the tab.');
    }
    this.writeToTerminal(panelId, data);
  }

  writeToTerminal(panelId: string, data: string): void {
    const terminal = this.terminals.get(panelId);
    if (!terminal) {
      console.warn(`[TerminalPanelManager] Terminal ${panelId} not found`);
      return;
    }

    if (terminal.destroying) return;
    if (terminal.heldInput) {
      terminal.heldInput.push(data);
      return;
    }
    // Input only changes scheduling, never identifies output as an echo. Drain
    // an older batch now so its bulk-output timer cannot delay the next frame.
    if (terminal.isVisible) {
      terminal.interactiveOutputUntil = Date.now() + INTERACTIVE_OUTPUT_WINDOW_MS;
      try {
        this.flushOutputBuffer(terminal);
      } catch (err) {
        // A failed output subscriber must not prevent input reaching the PTY.
        console.warn(`[TerminalPanelManager] Failed to flush output before input for ${panelId}:`, err);
      }
    }
    this.noteAsked(terminal, data);
    try {
      const writeStarted = terminalTiming ? performance.now() : 0;
      terminal.pty.write(data);
      terminalTiming?.record('ptyWrite', performance.now() - writeStarted);
    } catch (err) {
      // A write failure alone does not prove process death; onExit owns cleanup.
      console.warn(`[TerminalPanelManager] Failed to write to terminal ${panelId}:`, err);
      return;
    }
    // Busy Codex queues the next prompt with Tab, without an intervening idle state.
    if (data === '\t' || /[\r\n]/.test(data)) this.emit('input-submitted', panelId);
    // Typing in the tab means its OSC 7501 done or error result has been seen.
    const reportedState = terminal.screenEmulator?.state.programStatus?.state;
    if (reportedState === 'done' || reportedState === 'error') {
      terminal.screenEmulator?.dropProgramStatus('finished');
      // A rerun that reports the same result is a new finish.
      terminal.announcedFinish = undefined;
    }
    terminal.lastActivity = new Date();
  }
  
  /**
   * A message sent to an agent that had reported done: `runpane workers` stops calling it done. Kept on
   * the panel, because a follow-up can join the last turn in the journal and a restart empties it.
   */
  private noteAsked(terminal: TerminalProcess, data: string): void {
    if (!data.endsWith('\r') && !(data === '\t' && terminal.agentType === 'codex')) {
      if (data.startsWith('\x1b[200~') || /^[^\p{Cc}]/u.test(data)) terminal.typedSinceEnter = true;
      return;
    }
    const typed = terminal.typedSinceEnter;
    terminal.typedSinceEnter = false;
    const panel = panelManager.getPanel(terminal.panelId);
    const report = readPanelAgentReport(panel);
    if (!panel || report?.state !== 'done') return;
    const customState = terminalCustomState(panel.state);
    if (!customState.isCliReady || (customState.askedAt ?? '') > report.reportedAt) return;
    const composer = detectAgentComposer(terminal.screenEmulator?.state.screenText ?? '', terminal.agentType, {
      typedText: this.getInputScreenText(terminal.panelId),
      ghostText: this.getGhostScreenText(terminal.panelId),
    });
    // Enter alone sends what the box holds; with nothing in it, or in a menu, it asks nothing.
    const alone = data === '\r' || data === '\t' || data === CODEX_SUBMIT_SEQUENCE;
    if (!composer.isPresent || (alone && !typed && !composer.hasUndeliveredText)) return;
    panel.state.customState = { ...customState, askedAt: new Date().toISOString() };
    void panelManager.updatePanel(panel.id, { state: panel.state }).catch(error => {
      console.warn(`[TerminalPanelManager] Failed to record the message sent to panel ${panel.id}:`, error);
    });
  }

  /**
   * A screen reports the size it would like. The terminal takes it only when that screen owns the
   * terminal's size (`TerminalSizeOwners`); the answer says which size it has and whose.
   */
  async resizeTerminal(
    panelId: string,
    cols: number,
    rows: number,
    options: TerminalResizeOptions & { label?: string } = {},
  ): Promise<TerminalSizeAnswer | null> {
    // Reject non-integers (NaN/Infinity/floats), mid-layout garbage, and grids too large for the
    // other screens to draw: every screen is told this size.
    if (
      !Number.isInteger(cols) ||
      !Number.isInteger(rows) ||
      cols < MIN_PTY_COLS ||
      rows < MIN_PTY_ROWS ||
      cols > MAX_TERMINAL_GRID.cols ||
      rows > MAX_TERMINAL_GRID.rows
    ) {
      console.warn(`[TerminalPanelManager] Rejecting invalid resize ${cols}x${rows} for ${panelId}`);
      return null;
    }

    // A resize still on its way when the tab closed, or while its terminal shuts down, would bring
    // the closed tab back: what a screen asks of a terminal on its way out is never recorded.
    if (this.terminals.get(panelId)?.destroying || (!this.terminals.has(panelId) && !panelManager.getPanel(panelId))) return null;
    // A tab deleted for good, by its close button or by a Pane moving away, forgets its screens.
    this.stopForgetting ??= panelManager.onPanelDeleted(deleted => this.sizeOwners.forget(deleted));
    const viewerId = this.normalizeVisibilityViewerId(options.viewerId ?? '');
    this.sizeOwners.report(panelId, viewerId, {
      grid: { cols, rows },
      claim: options.claim ?? options.viewerId === undefined,
      label: options.label ?? thisMachineName(),
    });
    this.watchForSilentScreens();

    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying) return null;
    const owned = this.sizeOwners.owner(panelId)?.id === viewerId;
    await this.applyOwnedSize(terminal, options.force === true && owned);
    const owner = this.sizeOwners.owner(panelId);
    return owner && { ...this.sizeOf(owner), owned: owner.id === viewerId };
  }

  /** Brings a running terminal to its owner's size, after its owner or that size may have changed. */
  private settleTerminalSize(panelId: string): void {
    const terminal = this.terminals.get(panelId);
    if (terminal && !terminal.destroying) void this.applyOwnedSize(terminal, false);
  }

  private sizeOf(owner: { id: string; grid: { cols: number; rows: number }; label: string }): Omit<TerminalSizeEvent, 'panelId'> {
    // Only the part a client made up itself: the rest of a remote id names its device and token.
    const viewerId = /^local:(.*)$/u.exec(owner.id)?.[1] ?? owner.id.split(':viewer:')[1] ?? '';
    return { ...owner.grid, viewerId, label: owner.label };
  }

  private async applyOwnedSize(terminal: TerminalProcess, force: boolean): Promise<void> {
    const { panelId } = terminal;
    const owner = this.sizeOwners.owner(panelId);
    if (!owner) return;
    const size: TerminalSizeEvent = { panelId, ...this.sizeOf(owner) };
    const announced = this.announcedSizes.get(panelId);
    if (announced?.cols !== size.cols || announced.rows !== size.rows || announced.viewerId !== size.viewerId || announced.label !== size.label) {
      this.announcedSizes.set(panelId, size);
      // What was drawn for the old size goes out first, so each screen changes size between the two.
      this.flushOutputBuffer(terminal);
      this.sendRendererEvent('terminal:size', size);
    }

    const { cols, rows } = owner.grid;
    const current = currentSize(terminal);
    const isSameSize = current.cols === cols && current.rows === rows;
    // Normal layout traffic stays deduplicated. A forced redraw must make the
    // kernel observe an actual size transition; repeating TIOCSWINSZ with the
    // same dimensions is not guaranteed to signal the foreground process group.
    if (!force && isSameSize) {
      return;
    }

    try {
      if (force && isSameSize) {
        // Single repaint nudge: toggle ROWS (not cols) so the normal buffer never
        // reflows, and keep the headless emulator in step so the intermediate
        // frame is parsed at the geometry it was drawn for.
        const redrawRows = rows > MIN_PTY_ROWS ? rows - 1 : rows + 1;
        terminal.pty.resize(cols, redrawRows);
        terminal.screenEmulator?.resize(cols, redrawRows);
        // Give the foreground process time to observe the intermediate grid.
        // Back-to-back TIOCSWINSZ calls can collapse into a single pending signal.
        await new Promise(resolve => setTimeout(resolve, FORCED_REDRAW_TRANSITION_MS));
      }
      if (this.terminals.get(panelId) !== terminal || terminal.destroying) return;
      // Another screen took the size during the wait: that resize has already run, and stands.
      const latest = this.sizeOwners.owner(panelId)?.grid;
      if (latest && (latest.cols !== cols || latest.rows !== rows)) return;
      terminal.pty.resize(cols, rows);
      terminal.screenEmulator?.resize(cols, rows);
      if (force) {
        // Let the final application redraw reach our output batch before the
        // renderer removes its activation mask.
        await new Promise(resolve => setTimeout(resolve, FORCED_REDRAW_SETTLE_MS));
        if (this.terminals.get(panelId) !== terminal || terminal.destroying) return;
        this.flushOutputBuffer(terminal);
      }
    } catch (err) {
      // A resize failure does not mean the pty died; onExit owns cleanup
      console.warn(`[TerminalPanelManager] Failed to resize terminal ${panelId}:`, err);
      return;
    }

    // Update panel state with new dimensions
    const panel = panelManager.getPanel(panelId);
    if (panel) {
      const state = panel.state;
      state.customState = {
        ...state.customState,
        dimensions: { cols, rows }
      };
      panelManager.updatePanel(panelId, { state });
    }
  }
  
  async saveTerminalState(panelId: string): Promise<void> {
    const terminal = this.terminals.get(panelId);
    if (!terminal) {
      console.warn(`[TerminalPanelManager] Terminal ${panelId} not found for state save`);
      return;
    }
    
    const panel = panelManager.getPanel(panelId);
    if (!panel) return;

    // Get current working directory (if possible)
    let cwd = (panel.state.customState && 'cwd' in panel.state.customState) ? panel.state.customState.cwd : undefined;
    cwd = cwd || terminal.launchCwd;
    try {
      // Only Linux exposes a process's folder through /proc.
      if (process.platform === 'linux') {
        const pid = terminal.pty.pid;
        if (pid) {
          // This is a simplified approach - in production you might use platform-specific methods
          cwd = await this.getProcessCwd(pid);
        }
      }
    } catch (error) {
      console.warn(`[TerminalPanelManager] Could not get CWD for terminal ${panelId}:`, error);
    }
    
    await this.readLoggedSessionIdBeforeSave(terminal, panel);
    await this.persistTerminalState(terminal, cwd);
  }

  /**
   * Before a save (quit, update), read the open conversation from an agent's log (`session.idLog`)
   * once more: `/resume` in agy can switch it after the first capture. Bounded, so a slow `ps`
   * never holds up quit; on a miss the save keeps the id it has.
   */
  private async readLoggedSessionIdBeforeSave(terminal: TerminalProcess, panel: ToolPanel): Promise<void> {
    const agentType = terminal.agentType;
    if (!agentType || !agentConfig(agentType)?.terminal.session?.idLog) return;
    if (effectiveCustomResume(terminalCustomState(panel.state))) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = (terminal.sessionIdLogFile
      ? readLoggedSessionIdFromFile(agentType, terminal.sessionIdLogFile)
      : this.readForegroundGroup(terminal.pty.pid)
        .then(pid => (pid === undefined ? undefined : readLoggedSessionId(agentType, pid))))
      .catch(() => undefined);
    const timedOut = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), FINAL_LOGGED_SESSION_ID_READ_MS); });
    const id = await Promise.race([read, timedOut]).finally(() => clearTimeout(timer));
    if (!id || id === terminal.lastLoggedSessionId || this.terminals.get(terminal.panelId) !== terminal) return;
    terminal.lastLoggedSessionId = id;
    if (id === terminal.capturedAgentSessionId) return;
    this.recordCapturedSessionId(terminal, panel, id, false);
  }

  private async persistTerminalState(terminal: TerminalProcess, cwd: string): Promise<void> {
    const panelId = terminal.panelId;
    const restore = await terminal.screenEmulator?.restoreSnapshot();
    // The worker read can finish after this terminal was replaced or its tab closed. Listing a
    // Pane's tabs replaces the tab's record, so the record is read again here.
    const panel = panelManager.getPanel(panelId);
    if (this.terminals.get(panelId) !== terminal || !panel) return;
    const state = panel.state;
    const savedIsAlternateScreen = restore?.isAlternateScreen ?? terminal.isAlternateScreen;
    // Only a full rendered model is known to hold every line the program printed.
    terminal.outputTruncated = !restore || savedIsAlternateScreen || restore.scrollbackFull || restore.serialized.length > MAX_RESTORE_PAYLOAD_SIZE || undefined;
    // Same source as getTerminalState: persist the rendered emulator model for
    // normal buffers so restarts replay a duplicate-free snapshot, not the raw
    // append log with its accumulated repaint traffic.
    const savedScrollback =
      restore && !savedIsAlternateScreen
        ? trimAnsiSafe(restore.serialized, MAX_RESTORE_PAYLOAD_SIZE)
        : terminal.scrollbackBuffer;
    const customState: TerminalPanelState = {
      ...terminalCustomState(state),
      isInitialized: true,
      cwd: cwd,
      scrollbackBuffer: savedScrollback,
      alternateScreenBuffer: terminal.alternateScreenBuffer,
      // Survives dispose: the emulator keeps its last screen text, so a panel
      // saved on exit still knows what the agent finished on.
      screenText: restore?.screenText ?? terminal.screenEmulator?.state.screenText,
      isAlternateScreen: savedIsAlternateScreen,
      lastActivityTime: terminal.lastActivity.toISOString(),
      serializedBuffer: restore?.isAlternateScreen
        ? restore.serialized
        : this.serializedBuffers.get(panelId),
    };
    if (terminal.capturedAgentSessionId && terminal.agentType) {
      customState.agentType = terminal.agentType;
      customState.agentSessionId = terminal.capturedAgentSessionId;
    }
    state.customState = customState;
    
    await panelManager.updatePanel(panelId, { state });
    
  }
  
  /**
   * Record the screen an exited terminal finished on, then dispose its
   * emulator. A stopped panel's readers (Mission Control tiles, `runpane
   * panels screen`) fall back to this persisted copy, so the emulator drains
   * the last output before its screen is read.
   */
  private async persistExitScreenText(terminal: TerminalProcess): Promise<void> {
    const emulator = terminal.screenEmulator;
    try {
      await emulator?.refresh();
      const screenText = emulator?.state.screenText;
      const panel = panelManager.getPanel(terminal.panelId);
      // A replacement terminal may have started in this panel during the drain;
      // its own state wins over this lifetime's last screen.
      if (!screenText || !panel || this.terminals.has(terminal.panelId)) return;
      const state = panel.state;
      state.customState = { ...terminalCustomState(state), screenText };
      await panelManager.updatePanel(panel.id, { state });
    } catch (error) {
      console.error(`[TerminalPanelManager] Failed to save exit screen for ${terminal.panelId}:`, error);
    } finally {
      emulator?.dispose();
    }
  }

  private async getProcessCwd(pid: number): Promise<string> {
    // Only Linux exposes /proc. Failure must preserve the recorded launch cwd;
    // the Electron process directory says nothing about an individual panel.
    return await fs.readlink(`/proc/${pid}/cwd`);
  }
  
  async restoreTerminalState(panel: ToolPanel, state: TerminalPanelState, wslContext?: WSLContext | null): Promise<void> {
    // Terminal bytes live in panel_buffers, never in the panel state JSON.
    const buffers = databaseService.getPanelBuffers(panel.id);
    const scrollback = buffers?.scrollback ?? '';
    if (scrollback.length === 0) {
      return;
    }

    // Initialize terminal first
    await this.initializeTerminal(panel, state.cwd || process.cwd(), wslContext);
    
    const terminal = this.terminals.get(panel.id);
    if (!terminal) return;
    
    terminal.scrollbackBuffer = scrollback;
    terminal.alternateScreenBuffer = buffers?.alternate ?? '';
    
    // Send restoration indicator to terminal
    const restorationMsg = `\r\n[Session Restored from ${state.lastActivityTime || 'previous session'}]\r\n`;
    terminal.pty.write(restorationMsg);
    
    // Send scrollback to frontend. Cap the renderer replay at the formal
    // ceiling; main's own buffer (set above) keeps full content.
    const output = trimAnsiSafe(scrollback, MAX_RESTORE_PAYLOAD_SIZE) + restorationMsg;
    this.sendRendererEvent('terminal:output', {
      sessionId: panel.sessionId,
      panelId: panel.id,
      output,
    });
  }
  
  async getTerminalState(panelId: string): Promise<TerminalPanelState | null> {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return this.finishedCommandState(panelId);
    // Output a hidden terminal still holds is in the snapshot too; sent now, a watching client
    // replaces it with the snapshot instead of drawing it again after.
    if (!terminal.isVisible) this.flushPendingHiddenOutputToDaemon(terminal);

    // The model takes each resize in order with the output, so a snapshot taken while the size
    // stayed put was drawn at that size: the grid sent with it. One that changed is read again.
    let grid = currentSize(terminal);
    let restore = await terminal.screenEmulator?.restoreSnapshot();
    for (let reads = 1; reads < SNAPSHOT_SIZE_READS && !sameSize(grid, currentSize(terminal)); reads++) {
      if (this.terminals.get(panelId) !== terminal) return null;
      grid = currentSize(terminal);
      restore = await terminal.screenEmulator?.restoreSnapshot();
    }
    if (this.terminals.get(panelId) !== terminal) return null;

    const isAlternateScreen = restore?.isAlternateScreen ?? terminal.isAlternateScreen;
    // Normal-buffer restore content comes from the rendered emulator model, not
    // the raw append log: the log accumulates repaint traffic (forced activation
    // redraws re-emit the current frame), which a reset+replay renders as
    // duplicated rows. The emulator consumed those bytes like a live terminal —
    // repaints overwrite in place — so its serialization is duplicate-free.
    const cappedScrollback = trimAnsiSafe(
      restore && !isAlternateScreen ? restore.serialized : terminal.scrollbackBuffer,
      MAX_RESTORE_PAYLOAD_SIZE,
    );
    return {
      isInitialized: true,
      grid,
      cwd: terminalCustomState(panelManager.getPanel(panelId)?.state ?? { isActive: false }).cwd,
      shellType: process.env.SHELL || 'bash',
      scrollbackBuffer: cappedScrollback,
      alternateScreenBuffer: terminal.alternateScreenBuffer,
      isAlternateScreen,
      lastActivityTime: terminal.lastActivity.toISOString(),
      // An active alternate screen cannot be reconstructed from normal shell
      // scrollback. Serialize the authoritative live model for renderer remounts.
      serializedBuffer: isAlternateScreen
        ? restore?.serialized
        : cappedScrollback.length > 0
          ? undefined
          : this.serializedBuffers.get(panelId)
    };
  }

  /** What a finished command left on screen, so a client that draws terminals shows it without starting one. */
  private finishedCommandState(panelId: string): TerminalPanelState | null {
    const panel = panelManager.getPanel(panelId);
    if (!panel || !commandOf(panel)?.finishedAt) return null;
    return { isInitialized: true, scrollbackBuffer: databaseService.getPanelBuffers(panelId)?.scrollback ?? '', isAlternateScreen: false, dimensions: terminalCustomState(panel.state).dimensions };
  }

  async waitForTerminalState(panelId: string): Promise<void> {
    await this.terminals.get(panelId)?.screenEmulator?.refresh();
  }

  getTerminalSnapshot(panelId: string): TerminalPanelSnapshot | null {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return null;

    const panel = panelManager.getPanel(panelId);
    const customState = panel ? terminalCustomState(panel.state) : {};
    const agentType = customState.agentType ?? resolveAgentTypeFromCommand(customState.initialCommand) ?? terminal.agentType;

    return {
      initialized: true,
      scrollbackBuffer: terminal.scrollbackBuffer,
      alternateScreenBuffer: terminal.alternateScreenBuffer,
      screenText: terminal.screenEmulator?.state.screenText,
      shellPromptRow: terminal.screenEmulator?.state.shellPromptRow,
      isAlternateScreen: terminal.screenEmulator?.state.isAlternateScreen ?? terminal.isAlternateScreen,
      activityStatus: this.deriveActivityStatus(panelId),
      lastActivityTime: terminal.lastActivity.toISOString(),
      isCliPanel: customState.isCliPanel,
      isCliReady: customState.isCliReady,
      agentType,
      agentSessionId: customState.agentSessionId ?? terminal.capturedAgentSessionId,
      cols: terminal.pty?.cols,
      rows: terminal.pty?.rows,
    };
  }

  async clearTerminalScrollback(panelId: string): Promise<void> {
    const terminal = this.terminals.get(panelId);
    if (terminal) {
      terminal.scrollbackBuffer = '';
      terminal.screenEmulator?.clearScrollback();
    }
    this.serializedBuffers.delete(panelId);

    const panel = panelManager.getPanel(panelId);
    if (!panel) return;

    const state = panel.state;
    state.customState = {
      ...state.customState,
      scrollbackBuffer: '',
      serializedBuffer: undefined,
    };

    await panelManager.updatePanel(panelId, { state });
  }
  
  private deriveActivityStatus(panelId: string): 'active' | 'idle' {
    const state = this.agentStatusMonitor.getState(panelId);
    return state === 'working' || state === 'blocked' ? 'active' : 'idle';
  }

  /** A running tab's last terminal output or input, in memory; undefined when the tab is not running. */
  getLastActivity(panelId: string): Date | undefined {
    return this.terminals.get(panelId)?.lastActivity;
  }

  lastViewerDecision(panelId: string): number | undefined {
    return this.terminals.get(panelId)?.viewerDecisionAt;
  }

  getAgentStatus(panelId: string): AgentState | undefined {
    return this.agentStatusMonitor.getState(panelId);
  }

  /**
   * A known agent asks a question or shows a menu now, where typed words press its shortcut keys and Enter
   * picks an option. False for any other program, and once Pane's shell is back. `shown` is a screen read
   * by the caller, for an agent Pane has yet to confirm. `typed` is what Pane just put in the input box: where
   * it quotes a question itself, only the agent's title and report count.
   */
  showsQuestion(panelId: string, shown?: { text: string; agentType: string | undefined }, typed = ''): boolean {
    const terminal = this.terminals.get(panelId);
    const agentType = shown ? shown.agentType : terminal?.agentType;
    if (!agentType || this.getForegroundProcess(panelId)?.isShell === true) return false;
    const manifest = getManifestForAgent(agentType);
    const live = terminal?.screenEmulator?.state;
    const asks = (screen: string): boolean => {
      const detection = detectAgentState(manifest, { screen, oscTitle: '', oscProgress: '' });
      return detection.state === 'blocked' && detection.visibleBlocker === true;
    };
    if (asks(shown?.text ?? live?.screenText ?? '') && !(typed && asks(typed))) return true;
    // A narrow tab cuts the menu's footer off. The agent's window title and its own report still say that it asks.
    return live !== undefined && (live.programStatus?.state === 'blocked'
      || detectAgentState(manifest, { screen: '', oscTitle: live.oscTitle, oscProgress: live.oscProgress }).state === 'blocked');
  }

  /**
   * The Session icon's stricter test (midTurn.ts): a known agent with its working chrome on a
   * screen that is still changing, and no runpane waiting call open. Read from the status
   * poll's last scan, so it is at most one poll old.
   */
  isMidTurn(panelId: string, now: number = Date.now()): boolean {
    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying || !terminal.lastStatusScan) return false;
    return terminalMidTurn({
      agentKnown: terminal.agentType !== undefined,
      detection: terminal.lastStatusScan.detection,
      screenChangedAt: terminal.screenChangedAt,
      waiting: runpaneWaits.isWaiting(panelId),
    }, now);
  }

  /** Whether the agent is at its prompt with only background work left, which it may report as working. */
  restsWithBackgroundWork(panelId: string, now: number = Date.now()): boolean {
    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying || !terminal.lastStatusScan) return false;
    const { detection, screen } = terminal.lastStatusScan;
    // A composer read may already show a new turn that the status poll has yet to see.
    if (terminal.screenEmulator?.state !== screen) return false;
    return terminalRestsWithBackgroundWork({ screenText: screen.screenText, agentType: terminal.agentType, detection, screenChangedAt: terminal.screenChangedAt }, now);
  }

  /** What a running agent tab shows, for `runpane workers`; undefined when its terminal isn't running. */
  async workerEvidence(panelId: string): Promise<Pick<TerminalWorkerEvidence, 'terminal' | 'absent'>> {
    const terminal = this.terminals.get(panelId);
    if (this.terminalInitializations.has(panelId) && !terminal) return { absent: 'starting' };
    if (!terminal || terminal.destroying) return { absent: this.launchedPanels.has(panelId) ? undefined : 'restarted' };
    const snapshot = this.getTerminalSnapshot(panelId);
    const writtenAt = terminal.launchCommandWrittenAt;
    const atShell = await this.isOwnShellInForeground(terminal);
    // Held until the agent is first idle, also when its brief went out with the launch: that one is at work.
    const panel = panelManager.getPanel(panelId);
    const briefWaits = terminal.heldInitialInput !== undefined && !(panel && terminalCustomState(panel.state).initialInputSentAt);
    const launching = briefWaits
      || (snapshot?.isCliPanel === true && snapshot.isCliReady !== true)
      || (writtenAt !== undefined && Date.now() - writtenAt < LAUNCH_EXIT_GRACE_MS);
    return { terminal: {
      agentType: snapshot?.agentType,
      status: this.getAgentStatus(panelId),
      detection: terminal.lastStatusScan?.detection,
      screenText: snapshot?.screenText ?? '',
      rests: this.restsWithBackgroundWork(panelId),
      inputBox: this.showsInputBox(terminal),
      // By process group, never by name: an agent run by a shell script shows as a shell while it works.
      exited: writtenAt === undefined ? atShell && !launching : await this.hasLaunchCommandExited(panelId),
      programRuns: !atShell && this.getForegroundProcess(panelId) !== undefined,
      launching,
    } };
  }

  private emitActivityStatus(terminal: TerminalProcess): void {
    this.sendRendererEvent('panel:activityStatus', {
      panelId: terminal.panelId,
      sessionId: terminal.sessionId,
      status: this.deriveActivityStatus(terminal.panelId),
      lastActivityAt: terminal.lastActivity.toISOString()
    });
  }

  // ---- At-a-glance agent status (blocked / working / done) ----------------

  /** Resolve the CLI agent driving a panel from its custom state / command. */
  private resolveTerminalAgentType(
    customState: TerminalPanelState | undefined,
  ): CliAgentType | undefined {
    const resume = customState ? effectiveCustomResume(customState) : undefined;
    if (resume) {
      return customResumeAgentType(resume.config) ?? customState?.agentType;
    }
    return customState?.agentType ?? resolveAgentTypeFromCommand(customState?.initialCommand);
  }

  /**
   * Start status detection for a terminal panel. Every panel is tracked: known
   * agents get their bespoke manifest, everything else (other CLI agents, plain
   * shells) gets the generic one, so one status system covers all terminals.
   */
  private registerAgentStatusPanel(terminal: TerminalProcess): void {
    this.agentStatusMonitor.register(terminal.panelId, Date.now());
    this.emitAgentStatus(terminal, 'unknown', 'terminal_start');
    this.ensureAgentStatusPoll();
  }

  private emitAgentStatus(
    terminal: TerminalProcess,
    state: AgentState,
    reason: string | null,
    screenLines?: string[],
  ): void {
    terminal.lastStatusPromptKey = state === 'blocked' ? blockedPromptKey(reason, screenLines) : undefined;
    const payload: PanelAgentStatusEvent = {
      panelId: terminal.panelId,
      sessionId: terminal.sessionId,
      state,
      reason,
      agentType: terminal.agentType,
    };
    if (state === 'blocked' && screenLines?.length) {
      // The journal is shared with agents. Keep raw MCP parameters out of its screen excerpt.
      const screen = terminal.screenEmulator?.state.screenText ?? '';
      const mcp = terminal.agentType === CODEX_MANIFEST.id && detectAgentState(CODEX_MANIFEST, { screen, oscTitle: '', oscProgress: '' }).matchedRuleId === 'mcp_tool_approval';
      payload.screenLines = mcp ? ['Codex requests permission to run an MCP tool. Check Approvals or the terminal.'] : screenLines;
    }
    if (state === 'idle') {
      payload.workedVisibly = terminal.workedVisibly ?? false;
      terminal.workedVisibly = false;
    }
    this.sendRendererEvent('panel:agentStatus', payload);
    this.emit('agent-status', payload);
    this.emitActivityStatus(terminal);
  }

  private ensureAgentStatusPoll(): void {
    if (this.agentStatusPollTimer) return;
    this.agentStatusPollTimer = setInterval(() => {
      this.pollAgentStatus();
    }, AGENT_STATUS_POLL_MS);
  }

  private maybeStopAgentStatusPoll(): void {
    if (this.agentStatusPollTimer && this.agentStatusMonitor.size === 0) {
      clearInterval(this.agentStatusPollTimer);
      this.agentStatusPollTimer = null;
    }
  }

  /**
   * Re-derive blocked/working/done for every tracked agent panel from its live
   * screen + OSC title, and emit `panel:agentStatus` on any change. Runs on a
   * short interval.
   */
  private pollAgentStatus(): void {
    try {
      for (const terminal of this.terminals.values()) {
        if (terminal.destroying) continue;
        this.endExitedResumeOwners(terminal);
        if (!this.agentStatusMonitor.isTracked(terminal.panelId)) continue;
        const emulator = terminal.screenEmulator;
        if (!emulator) continue;

        this.endStaleProgramRecords(terminal);
        // The pushed screen is at most ~50 ms old, well inside this poll's cadence.
        // The emulator only pushes a new object when the screen changed, so an
        // idle panel reuses its last detection instead of rescanning.
        const screen = emulator.state;
        if (!terminal.agentType || terminal.agentProbe) this.detectForegroundAgent(terminal, screen);
        // A wrapper can send progress before Pane recognizes the agent it runs.
        if ((terminal.agentType && !terminal.agentProbe) || panelManager.getPanel(terminal.panelId)?.progress) {
          this.forgetExitedAgent(terminal);
        }
        const manifest = getManifestForAgent(terminal.agentType);
        let detection = terminal.lastStatusScan?.screen === screen ? terminal.lastStatusScan.detection : null;
        if (!detection) {
          if (manifest === CLAUDE_MANIFEST && screen.oscTitle !== terminal.lastStatusScan?.screen.oscTitle) {
            void syncClaudeTabTitle(panelManager, terminal.panelId, screen.oscTitle).catch(error => {
              console.warn(`[TerminalPanelManager] Could not update tab ${terminal.panelId}'s title:`, error);
            });
          }
          terminal.screenChangedAt = Date.now();
          detection = this.detectStatus(manifest, screen);
          terminal.lastStatusScan = { screen, detection };
        }
        const reported = detection.reported ? screen.programStatus : null;
        // A done or error report is a finish even when the tab already read idle.
        const finish = reported?.state === 'done' || reported?.state === 'error'
          ? [reported.state, reported.app, reported.title, reported.msg].join('\n')
          : undefined;
        const newFinish = finish !== undefined && finish !== terminal.announcedFinish;
        terminal.announcedFinish = finish;
        // Codex loading its model and Cursor loading an old chat are busy, but at nothing anyone asked for (#1028).
        const startingUp = detection.matchedRuleId === 'startup_loading' || detection.matchedRuleId === 'loading_conversation';
        if ((detection.visibleWorking && !startingUp) || newFinish) terminal.workedVisibly = true;
        const next = this.agentStatusMonitor.update(terminal.panelId, detection, Date.now());
        const promptLines = () => {
          if (reported?.msg) return [reported.msg];
          const screenInput = { screen: screen.screenText, oscTitle: screen.oscTitle, oscProgress: screen.oscProgress };
          if (!reported) return blockedScreenLines(manifest, detection.matchedRuleId, screenInput);
          // A report that says blocked without saying why (Codex 0.172 sends no msg): read the prompt off the screen.
          const fromScreen = detectAgentState(manifest, screenInput);
          return fromScreen.state === 'blocked' ? blockedScreenLines(manifest, fromScreen.matchedRuleId, screenInput) : [];
        };
        if (next) this.emitAgentStatus(terminal, next, detection.matchedRuleId, next === 'blocked' ? promptLines() : undefined);
        else if (newFinish && this.agentStatusMonitor.getState(terminal.panelId) === 'idle') this.emitAgentStatus(terminal, 'idle', detection.matchedRuleId);
        // A new blocking screen (folder trust giving way to another prompt) keeps
        // the state but carries a new reason, which the Session view reads.
        else if (
          detection.state === 'blocked'
          && this.agentStatusMonitor.getState(terminal.panelId) === 'blocked'
          && blockedPromptKey(detection.matchedRuleId, promptLines()) !== terminal.lastStatusPromptKey
        ) this.emitAgentStatus(terminal, 'blocked', detection.matchedRuleId, promptLines());
        if (detection.matchedRuleId === 'bypass_permissions_warning') this.answerBypassWarning(terminal);
        if (
          terminal.agentType === 'opencode'
          && detection.visibleIdle
          // OpenCode answers the OSC 7501 query with its own idle report, which outranks its screen.
          && (detection.matchedRuleId === 'idle_composer' || detection.reported)
        ) {
          terminal.onOpenCodeReady?.();
        }
        this.answerSessionTrustPrompt(terminal, screen);
        this.releaseHeldInitialInput(terminal);
      }
    } catch (error) {
      console.error('[TerminalPanelManager] agent status poll failed:', error);
    }
  }

  /**
   * The tab's status detection. A program's own OSC 7501 report outranks its
   * screen, except that a prompt the screen shows as blocked outranks a report
   * that isn't blocked: blocked is the most urgent state from either source.
   */
  private detectStatus(manifest: ReturnType<typeof getManifestForAgent>, screen: ScreenState): AgentDetectionResult {
    const fromScreen = detectAgentState(manifest, {
      screen: screen.screenText,
      oscTitle: screen.oscTitle,
      oscProgress: screen.oscProgress,
    });
    const reported = screen.programStatus;
    if (!reported || (fromScreen.state === 'blocked' && reported.state !== 'blocked')) return fromScreen;
    return detectionFromProgramStatus(reported);
  }

  /**
   * An OSC 7501 working, blocked or idle record lasts while its program runs.
   * It ends when an agent takes the foreground after it (a wrapper that
   * reported, then started Claude) or when Pane's own shell holds the
   * foreground again (the program exited); the tab then reads its screen.
   * Done and error records stay until the person types (writeToTerminal).
   * Windows cannot name a terminal's foreground, so there the program has
   * exited when Pane's shell has no process under it. A WSL shell marks each
   * prompt with OSC 133 A (runpaneShim.ts), which ends the records too. A
   * ptyHost terminal's records last until replaced or cleared.
   */
  private endStaleProgramRecords(terminal: TerminalProcess): void {
    if (process.platform === 'win32' && !terminal.isWSL) {
      this.endStaleProgramRecordsOnWindows(terminal);
      return;
    }
    const name = this.readForegroundProcessName(terminal);
    const previousName = terminal.lastForegroundName;
    terminal.lastForegroundName = name;
    const emulator = terminal.screenEmulator;
    const state = emulator?.state.programStatus?.state;
    if (!emulator || !name || !state || state === 'done' || state === 'error') return;
    if (name !== previousName && (resolveAgentTypeFromProcessName(name) || isVersionedExecutableName(name))) {
      emulator.dropProgramStatus('running');
      return;
    }
    // A script run by the same shell program has a process group of its own;
    // after such an answer, look again only every few seconds.
    if (!this.isInteractiveShellProcess(terminal, name) || Date.now() < (terminal.programExitCheckAfter ?? 0)) return;
    terminal.programExitCheckAfter = Number.POSITIVE_INFINITY;
    void this.isOwnShellInForeground(terminal).then((exited) => {
      terminal.programExitCheckAfter = exited ? 0 : Date.now() + PROGRAM_EXIT_RECHECK_MS;
      if (exited && this.terminals.get(terminal.panelId) === terminal && !terminal.destroying) emulator.dropProgramStatus('running');
    });
  }

  /**
   * Windows: a working, blocked or idle record ends once the shell Pane
   * started is running nothing. Looked for only while such a record exists
   * and the tab is quiet, since each look reads the process table. While all
   * programs seen there before live, the answer is known without one.
   */
  private listShellPrograms: (shellPid: number, timeoutMs?: number) => Promise<number[]> = listProgramsUnderShell;

  private endStaleProgramRecordsOnWindows(terminal: TerminalProcess): void {
    const emulator = terminal.screenEmulator;
    const state = emulator?.state.programStatus?.state;
    if (!emulator || !state || state === 'done' || state === 'error') {
      terminal.programExitCheckWait = undefined;
      terminal.programExitCheckAfter = undefined;
      return;
    }
    const now = Date.now();
    terminal.programExitCheckAfter ??= now + PROGRAM_EXIT_RECHECK_MS;
    const lastOutputAt = terminal.lastOutputAt?.getTime() ?? 0;
    if (now < terminal.programExitCheckAfter || now - lastOutputAt < PROGRAM_EXIT_RECHECK_MS) return;
    const known = terminal.shellPrograms;
    if (known && known.pids.length > 0 && now - known.readAt < SHELL_PROGRAMS_TRUST_MS && known.pids.every(pid => isProcessAlive(pid))) {
      terminal.programExitCheckAfter = now + PROGRAM_EXIT_RECHECK_MS;
      return;
    }
    terminal.programExitCheckAfter = Number.POSITIVE_INFINITY;
    void this.listShellPrograms(terminal.pty.pid, PROGRAM_EXIT_READ_TIMEOUT_MS).then((programs) => {
      terminal.shellPrograms = { pids: programs, readAt: now };
      const exited = programs.length === 0 && isProcessAlive(terminal.pty.pid);
      const wait = exited ? PROGRAM_EXIT_RECHECK_MS : Math.min(PROGRAM_EXIT_RECHECK_MAX_MS, (terminal.programExitCheckWait ?? PROGRAM_EXIT_RECHECK_MS) * 2);
      terminal.programExitCheckWait = exited ? undefined : wait;
      terminal.programExitCheckAfter = Date.now() + wait;
      // Output since the look began can be a program started after it: look again.
      const quiet = (terminal.lastOutputAt?.getTime() ?? 0) === lastOutputAt;
      if (exited && quiet && this.terminals.get(terminal.panelId) === terminal && !terminal.destroying) emulator.dropProgramStatus('running');
    }).catch(() => {
      terminal.programExitCheckAfter = Date.now() + PROGRAM_EXIT_RECHECK_MAX_MS;
    });
  }

  /**
   * One OSC 7577 report from this terminal. Only a report signed with the
   * terminal's own token changes anything; the record to resume is saved with
   * the tab as soon as it changes, since a crash leaves no later chance.
   */
  private handleProgramResumeReport(terminal: TerminalProcess, body: string): void {
    const records = terminal.programResume;
    if (!records) return;
    const { outcome, changed } = records.report(body, Math.floor(Date.now() / 1000));
    if (outcome.kind === 'ignored') return;
    // The command itself can hold secrets, so the log names only what happened.
    console.log(`[TerminalPanelManager] program_resume_${outcome.kind} panelId=${terminal.panelId}${outcome.kind === 'rejected' ? ` reason="${outcome.reason}"` : ''}`);
    if (outcome.kind === 'report') {
      // A pid from WSL or an MSYS shell is not one this machine can look up, so only a pid seen running is watched.
      const owner = outcome.record.pid;
      if (!terminal.isWSL && isProcessAlive(owner)) (terminal.resumeOwners ??= new Set()).add(owner);
      else terminal.resumeOwners?.delete(owner);
    } else if (outcome.pid !== undefined) terminal.resumeOwners?.delete(outcome.pid);
    if (changed) this.saveProgramResume(terminal);
  }

  /**
   * A resume record ends when its owner exits. Quitting Pane, or losing the
   * terminal host, ends the shell and its programs together, and that must keep
   * the record: it is what the next start resumes. So an owner has exited only
   * when it is gone on two checks and the tab's shell is still running.
   */
  private endExitedResumeOwners(terminal: TerminalProcess): void {
    const owners = terminal.resumeOwners;
    if (!owners || owners.size === 0 || !terminal.programResume) return;
    const now = Date.now();
    if (now - (terminal.resumeOwnersCheckedAt ?? 0) < RESUME_OWNER_CHECK_MS) return;
    terminal.resumeOwnersCheckedAt = now;
    const goneBefore = terminal.resumeOwnersGone;
    terminal.resumeOwnersGone = undefined;
    if (terminal.destroying || !isProcessAlive(terminal.pty.pid)) return;
    let changed = false;
    for (const owner of owners) {
      if (isProcessAlive(owner)) continue;
      if (!goneBefore?.has(owner)) {
        (terminal.resumeOwnersGone ??= new Set()).add(owner);
        continue;
      }
      owners.delete(owner);
      changed = terminal.programResume.drop(owner) || changed;
    }
    if (changed) {
      console.log(`[TerminalPanelManager] program_resume_owner_exited panelId=${terminal.panelId}`);
      this.saveProgramResume(terminal);
    }
  }

  private saveProgramResume(terminal: TerminalProcess): void {
    const panel = panelManager.getPanel(terminal.panelId);
    if (!panel) return;
    const record = terminal.programResume?.current();
    const saved = record && { argv: record.argv, cwd: record.cwd, pid: record.pid, time: record.time, user: currentUserName() };
    panelManager.commitProgramResume(panel.id, saved).catch((error) => {
      console.warn(`[TerminalPanelManager] Failed to save the resume record of panel ${panel.id}:`, error);
    });
  }

  /**
   * Take the resume record saved with this tab, so it is tried at most once,
   * and when `use` is set return the line to type at the shell's first prompt.
   * For an agent Pane knows the line runs the command. For any other program
   * it only prints the command and the line that runs it, and leaves the
   * choice to the person.
   */
  private async takeProgramResume(panel: ToolPanel, terminal: TerminalProcess, shellType: string, use: boolean): Promise<string | undefined> {
    const saved = terminalCustomState(panel.state).programResume;
    if (!saved) return undefined;
    const customState: TerminalPanelState = { ...terminalCustomState(panel.state) };
    delete customState.programResume;
    panel.state.customState = customState;
    await panelManager.commitProgramResume(panel.id, undefined).catch((error) => {
      console.warn(`[TerminalPanelManager] Failed to clear the resume record of panel ${panel.id}:`, error);
    });
    const skip = (reason: string, notice?: string): undefined => {
      console.log(`[TerminalPanelManager] program_resume_skipped panelId=${panel.id} reason=${reason}`);
      if (notice) this.scheduleAfterShellPrompt(terminal.pty, () => this.showNotice(panel.id, notice));
      return undefined;
    };
    if (!use) return skip('pane_launch_command');
    if (!terminal.programResume) return skip('program_resume_off');
    if (saved.user !== currentUserName()) return skip('other_user');
    const command = { argv: saved.argv, cwd: saved.cwd };
    if (!isProgramResumeCommand(command, terminal.isWSL || process.platform !== 'win32' ? 'posix' : 'windows')) return skip('invalid');
    const shown = displayProgramResumeCommand(command);
    const program = command.argv[0].split(/[\\/]/).pop()?.replace(/\.(?:exe|cmd|bat|com)$/i, '');
    const folderGone = Boolean(command.cwd) && !terminal.isWSL && !await fs.stat(command.cwd ?? '').then(stat => stat.isDirectory(), () => false);
    const trusted = Boolean(resolveAgentTypeFromProcessName(program));
    // The helper prints what Pane has to say, from inside the shell: a line only Pane draws is lost
    // on Windows when the tab is resized.
    const note = (runLine: string): string => {
      if (folderGone) return `Not resumed: ${shown}. Its folder ${displayProgramResumeCommand({ argv: [command.cwd ?? ''] })} is gone.`;
      if (!trusted) return `Before Pane restarted, a program in this tab asked to be resumed with:\n    ${shown}\nPane resumes only agents it knows on its own. To resume it, run:\n    ${runLine}`;
      return `Resuming what this tab ran before Pane restarted: ${shown}`;
    };
    const line = await prepareProgramResumeLaunch({
      // Beside Pane's other managed shell files; not state, so it is outside update snapshots' own list.
      directory: path.join(getAppDirectory(), 'shell', 'resume'),
      panelId: panel.id,
      command,
      shellType,
      isWSL: terminal.isWSL === true,
      note,
      run: trusted && !folderGone,
    }).catch((error) => {
      console.warn(`[TerminalPanelManager] Could not prepare the resume command of panel ${panel.id}:`, error);
      return undefined;
    });
    if (!line) return skip('shell_unsupported', `Not resumed: ${shown}. Pane cannot hand this shell the command unchanged.`);
    if (folderGone || !trusted) skip(folderGone ? 'dir_gone' : 'not_trusted');
    else console.log(`[TerminalPanelManager] program_resume_started panelId=${panel.id} program=${program}`);
    return line;
  }

  /** Pane's own shell owns the foreground process group: whatever it ran has exited. */
  private async isOwnShellInForeground(terminal: TerminalProcess): Promise<boolean> {
    const name = this.readForegroundProcessName(terminal);
    if (!name || !this.isInteractiveShellProcess(terminal, name)) return false;
    try {
      return await this.readForegroundGroup(terminal.pty.pid) === terminal.pty.pid;
    } catch {
      return false;
    }
  }

  /** Pane is answering the trust menu on this screen itself, for a Session's own folder. */
  answersTrustPrompt(panelId: string, screenText: string): boolean {
    const terminal = this.terminals.get(panelId);
    return terminal !== undefined && this.sessionTrustKey(terminal, screenText) !== undefined;
  }

  /**
   * The key Pane presses in Claude's trust menu on this screen, if any. Pane
   * answers only when it launched a plain `claude` command, so Claude runs in the
   * Session folder, and the menu shows exactly that folder.
   */
  private sessionTrustKey(terminal: TerminalProcess, screenText: string): '\x1b[B' | '\r' | undefined {
    if (!terminal.claudeTrustFolder || !isPlainAgentCommand(terminal.launchedCommand ?? '', 'claude')) return undefined;
    return claudeFolderTrustKey(screenText, terminal.claudeTrustFolder, terminal.pty.cols);
  }

  /**
   * Choose "Yes, I trust this folder" in Claude's trust menu for a Session's own
   * folder, one key per new frame, as a person would. Once Claude is first ready
   * Pane stops answering, so any later trust prompt is the person's.
   */
  private answerSessionTrustPrompt(terminal: TerminalProcess, screen: ScreenState): void {
    if (!terminal.claudeTrustFolder || terminal.claudeTrustAnsweredScreen === screen) return;
    if (this.agentStatusMonitor.getState(terminal.panelId) === 'idle') {
      terminal.claudeTrustFolder = undefined;
      return;
    }
    const key = this.sessionTrustKey(terminal, screen.screenText);
    if (!key) return;
    terminal.claudeTrustAnsweredScreen = screen;
    this.writeToTerminal(terminal.panelId, key);
    if (key !== '\r') return;
    console.log(`[TerminalPanelManager] Trusted Session folder ${terminal.launchCwd} in Claude's prompt for panel ${terminal.panelId}`);
    // Claude starts for real now: drop the menu's blocked status rather than report it until the next poll.
    this.registerAgentStatusPanel(terminal);
  }

  /**
   * Accepts Claude's one-time bypass-permissions warning in the Onboarding
   * Session's Claude terminal, once the person has passed the first-run screen.
   * Settings › AI & Agents › Session defaults says Pane runs the agent with
   * its permission prompts off (D-19; moved there from the first-run screen, D-123).
   * Answering in the terminal lets Claude record the acceptance with its own
   * writer; Pane never rewrites Claude's config files while Claude may be
   * running (D-21). Every other terminal leaves the warning to the person.
   */
  private answerBypassWarning(terminal: TerminalProcess): void {
    if (terminal.bypassWarningAnswered || terminal.panelId !== getPaneChatPanelId('claude')) return;
    if (!databaseService.getUserPreference(ONBOARDING_HANDOFF_PREFERENCE)) return;
    terminal.bypassWarningAnswered = true;
    // The menu has no numbers: move from "No, exit" to "Yes, I accept", then confirm.
    this.writeToTerminal(terminal.panelId, '\x1b[B');
    setTimeout(() => {
      // Confirm only in the same live terminal, still on the warning: a restart in between gets nothing.
      const live = this.terminals.get(terminal.panelId) === terminal && !terminal.destroying;
      if (live && terminal.lastStatusScan?.detection.matchedRuleId === 'bypass_permissions_warning') {
        this.writeToTerminal(terminal.panelId, '\r');
      }
    }, BYPASS_WARNING_CONFIRM_DELAY_MS);
  }

  /**
   * Whether an agent reads this tab's input now: a known agent (by executable, or Claude's versioned
   * binary in a tab Pane identified) is in the terminal's foreground process group, and that group
   * isn't Pane's own shell. A wrapper such as `node telemetry.mjs` shares a group with the agent it
   * started; an interactive shell runs in a group of its own. Undefined where the foreground can't be
   * read (Windows, WSL, the PTY host).
   */
  async readForegroundAgent(panelId: string): Promise<boolean | undefined> {
    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying) return false;
    return this.readForegroundProcessName(terminal) ? this.agentHasForeground(terminal) : undefined;
  }

  private async agentHasForeground(terminal: TerminalProcess): Promise<boolean> {
    let group: ForegroundGroup | undefined;
    try {
      group = await this.readForegroundMembers(terminal.pty.pid);
    } catch (error) {
      console.warn(`[TerminalPanelManager] Could not read the foreground process group for panel ${terminal.panelId}:`, error);
      return false;
    }
    if (!group || group.pgid === terminal.pty.pid) return false;
    return group.members.some(member => resolveAgentTypeFromExecutablePath(member) !== undefined
      || (terminal.agentType !== undefined && isVersionedExecutableName(member)));
  }

  /** Whether the person typed this runpane at the tab's own prompt; false where that can't be told (Windows, WSL). */
  async runpaneTypedAtPrompt(panelId: string, runpanePid: number): Promise<boolean> {
    const terminal = this.terminals.get(panelId);
    return terminal !== undefined && !terminal.isWSL && typedAtPrompt(runpanePid, terminal.pty.pid);
  }

  /** Read the current frame before each write, including Enter after the text has been staged. */
  readAgentInputBox(panelId: string): 'ready' | 'waiting' | 'none' {
    const terminal = this.terminals.get(panelId);
    if (!terminal?.agentType || terminal.destroying) return 'none';
    const state = terminal.screenEmulator?.state;
    if (!state) return 'waiting';
    const last = state.screenText.trimEnd().split('\n').at(-1) ?? '';
    if (endsAtShellPrompt(state.screenText) || /^\s*(?:(?:PS )?[A-Z]:\\.*>|\S*[$#%])\s+\S/iu.test(last)) return 'none';
    // WSL Bash marks each prompt. A frame above that row belongs to an earlier command.
    const screen = state.shellPromptRow === undefined ? state.screenText
      : state.screenText.split('\n').slice(state.shellPromptRow + 1).join('\n');
    if (state.shellPromptRow !== undefined && !screen.trim()) return 'none';
    // An idle title or report can outlive its input box. A new blocker still stops a staged Enter.
    const manifest = getManifestForAgent(terminal.agentType);
    const detection = detectAgentState(manifest, { screen, oscTitle: state.oscTitle, oscProgress: state.oscProgress });
    if (state.programStatus?.state === 'blocked' || detection.state !== 'idle') return 'waiting';
    // Shell themes also use Codex's prompt glyph. Require the live footer below it.
    if (manifest === CODEX_MANIFEST && !CODEX_FOOTER.test(last) && !hasConfiguredCodexScreen(screen)) {
      return /^\s*›\s*$/u.test(screen) ? 'none' : 'waiting';
    }
    // The status rule also matches a Pi frame with a shell command below its footer.
    if (manifest === PI_MANIFEST && detection.visibleIdle && piComposer(screen) === undefined) return 'none';
    return this.showsInputBox(terminal, { screen, detection }) ? 'ready' : 'waiting';
  }

  /** Check the process group or shell's children as well where the OS reports them. */
  async seemsAtAgentPrompt(panelId: string): Promise<boolean> {
    const terminal = this.terminals.get(panelId);
    if (!terminal || this.readAgentInputBox(panelId) !== 'ready') return false;
    if (process.platform !== 'win32') return this.agentHasForeground(terminal);
    if (terminal.isWSL || terminal.shellProcessName === 'bash') return true;
    return !await this.shellRunsNothing(terminal).catch(() => false);
  }

  /**
   * The program in the foreground of a panel's PTY. Undefined on Windows, WSL
   * and ptyHost terminals, where node-pty cannot name it.
   */
  getForegroundProcess(panelId: string): TerminalForegroundProcess | undefined {
    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying) return undefined;
    const name = this.readForegroundProcessName(terminal);
    if (!name) return undefined;
    return { name, isShell: this.isInteractiveShellProcess(terminal, name) };
  }

  /**
   * The panel's launch command ran and Pane's own shell is back in the
   * foreground (the terminal's foreground process group is the shell's): the
   * command exited, whether or not it had started an agent Pane identified.
   * A wrapper script, even one run by the same shell program, has a process
   * group of its own. False where the foreground is unknown (Windows, WSL,
   * ptyHost).
   */
  /** A saved ID or the generic CLI-ready timeout is not proof of a resumed harness. */
  async verifyUpdateResume(panelId: string, resumeId: string, timeoutMs = 20_000): Promise<{ pid: number }> {
    const terminal = this.terminals.get(panelId);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!terminal || terminal.destroying || this.terminals.get(panelId) !== terminal) throw new Error('The resumed terminal exited before identity verification.');
      if (terminal.capturedAgentSessionId && terminal.capturedAgentSessionId !== resumeId) throw new Error('The harness reported a different conversation; inspect the panel.');
      if (await this.hasLaunchCommandExited(panelId)) throw new Error('The resume command exited before confirming its conversation.');
      // Exit inspection yields: the panel may have died or been replaced meanwhile.
      if (terminal.destroying || this.terminals.get(panelId) !== terminal) throw new Error('The resumed terminal exited before identity verification.');
      if (this.getAgentStatus(panelId) === 'blocked') throw new Error('The resumed harness requires attention before it can confirm readiness.');
      if (terminal.updateResumeReadyId && terminal.updateResumeReadyId !== resumeId) throw new Error('The ready harness reported a different conversation; inspect the panel.');
      // Wrapper IDs, generic byte activity and CLI-ready timers are not acceptance.
      // Harness adapters must emit the fresh challenge and actual loaded ID only
      // after resume succeeds. Uninstrumented vendor CLIs remain needs-attention.
      if (terminal.launchCommandWrittenAt && terminal.updateResumeNonce && terminal.updateResumeReadyId === resumeId) return { pid: terminal.pty.pid };
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('The exact resume command was launched, but the harness did not confirm its conversation identity and readiness. Inspect the panel; no prompt was sent.');
  }

  /** Tabs with an agent open, idle ones included. Reads no process table, so on Windows an agent that exited back to its shell still counts. */
  openAgentCount(): number {
    return this.openAgents().length;
  }

  private openAgents(): TerminalProcess[] {
    return [...this.terminals.values()].filter(terminal =>
      terminal.agentType !== undefined && !terminal.destroying && this.getForegroundProcess(terminal.panelId)?.isShell !== true);
  }

  /** The account each open Claude or Codex agent started on. One in WSL has its own login. */
  runningAccounts(): RunningAccount[] {
    return this.openAgents().flatMap(terminal => {
      const vendor = agentAccountVendor(terminal.agentType);
      const panel = panelManager.getPanel(terminal.panelId);
      if (!vendor || !panel || terminal.isWSL) return [];
      return [{ paneId: panel.sessionId, orchestrationSessionId: terminalCustomState(panel.state).orchestrationSessionId, id: terminal.accounts.ids[vendor] ?? originalAccount(vendor) }];
    });
  }

  private readShellsWithJobs: () => Promise<Set<number>> = readShellsWithJobs;

  /**
   * What ends with Pane: tabs with an agent open, idle ones included, and tabs whose terminal still
   * runs a command, in the background of its shell too. Where that can't be read (WSL, a ptyHost
   * outside Windows), a tab counts when it holds an agent or Pane started a command in it.
   */
  async countRunning(): Promise<{ agents: number; programs: number }> {
    const terminals = [...this.terminals.values()].filter(terminal => !terminal.destroying);
    const table = process.platform === 'win32' && terminals.length > 0 ? await readProcessTable() : [];
    const shellsWithJobs = process.platform !== 'win32' && terminals.length > 0 ? await this.readShellsWithJobs().catch((error) => {
      console.warn('[TerminalPanelManager] Could not read which shells have background jobs:', error);
      return undefined;
    }) : undefined;
    const running = await Promise.all(terminals.map(async (terminal): Promise<boolean | 'job' | undefined> => {
      if (terminal.runsCommand) return true;
      if (terminal.isWSL) return undefined;
      if (process.platform === 'win32') {
        // The table can be unreadable, and a shell can end while it is read.
        if (!table.some(row => row.pid === terminal.pty.pid)) return this.terminals.get(terminal.panelId) === terminal ? undefined : false;
        return programsUnderShell(table, terminal.pty.pid).length > 0;
      }
      if (!this.readForegroundProcessName(terminal)) return undefined;
      if (!await this.isOwnShellInForeground(terminal)) return true;
      if (!shellsWithJobs) return undefined;
      return shellsWithJobs.has(terminal.pty.pid) ? 'job' : false;
    }));
    const isAgent = (index: number) => terminals[index].agentType !== undefined;
    return {
      agents: running.filter((runs, index) => isAgent(index) && (runs === true || runs === undefined)).length,
      programs: running.filter((runs, index) => runs === 'job' || (!isAgent(index)
        && (runs === true || (runs === undefined && terminals[index].launchCommandWrittenAt !== undefined)))).length,
    };
  }

  async hasLaunchCommandExited(panelId: string): Promise<boolean> {
    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying || terminal.launchCommandWrittenAt === undefined) return false;
    if (Date.now() - terminal.launchCommandWrittenAt < LAUNCH_EXIT_GRACE_MS) return false;
    return this.isOwnShellInForeground(terminal);
  }

  private readForegroundProcessName(terminal: TerminalProcess): string | undefined {
    if (terminal.isPtyHost || terminal.isWSL || process.platform === 'win32') return undefined;
    try {
      return terminal.pty.process || undefined;
    } catch {
      return undefined;
    }
  }

  private isInteractiveShellProcess(terminal: TerminalProcess, name: string): boolean {
    // A command's shell is the command itself: it has no prompt, and runs until the command ends.
    if (terminal.runsCommand || !isShellProcessName(name)) return false;
    // A shell-script wrapper is a shell too; only Pane's own shell is a prompt.
    return terminal.shellProcessName === undefined || normalizeProcessName(name) === terminal.shellProcessName;
  }

  /**
   * Resolve the agent behind a wrapper or an unknown launch command: first the
   * foreground process (`claude`, `codex`, `cursor-agent`, or Claude's
   * versioned binary), then the agent's screen signature on consecutive polls.
   */
  private detectForegroundAgent(terminal: TerminalProcess, screen: ScreenState): void {
    const probe = terminal.agentProbe ??= { screenMatches: 0 };
    const processName = this.readForegroundProcessName(terminal);
    const processAgent = resolveAgentTypeFromProcessName(processName);
    if (processAgent) {
      this.applyDetectedAgent(terminal, processAgent, 'process');
      return;
    }
    if (processName !== probe.processName) {
      probe.processName = processName;
      if (isVersionedExecutableName(processName)) this.lookupForegroundExecutable(terminal, probe);
    }

    // Pane's own shell at its prompt can still show an agent's last frame.
    if (processName && this.isInteractiveShellProcess(terminal, processName)) {
      probe.screen = undefined;
      probe.screenAgent = undefined;
      probe.screenMatches = 0;
      return;
    }
    let screenAgent = probe.screen === screen ? probe.screenAgent
      : terminal.agentType ? wrappedComposerAgent(screen) : detectAgentFromScreen(screen.screenText);
    if (terminal.leftAgentFrame !== undefined && probe.screen !== screen) {
      const frame = agentFrameOnScreen(screen.screenText);
      if (frame !== undefined && terminal.leftAgentFrame.endsWith(frame)) screenAgent = undefined;
      else terminal.leftAgentFrame = undefined;
    }
    probe.screenMatches = screenAgent && screenAgent === probe.screenAgent ? probe.screenMatches + 1 : screenAgent ? 1 : 0;
    probe.screen = screen;
    probe.screenAgent = screenAgent;
    if (screenAgent && probe.screenMatches >= SCREEN_SIGNATURE_MATCHES) {
      if (terminal.agentExitCheckedAt === undefined) this.applyDetectedAgent(terminal, screenAgent, 'screen');
      else this.adoptScreenAgentIfRunning(terminal, screenAgent, probe);
    }
  }

  /** Windows: an agent exited here before, and its last frame can still be on screen, so its shell must be running something. */
  private adoptScreenAgentIfRunning(terminal: TerminalProcess, agentType: CliAgentType, probe: AgentProbe): void {
    probe.screenMatches = 0;
    if (Date.now() < (terminal.agentExitCheckAfter ?? 0)) return;
    terminal.agentExitCheckAfter = Number.POSITIVE_INFINITY;
    void this.listShellPrograms(terminal.pty.pid).catch(() => []).then((programs) => {
      this.waitForNextAgentExitCheck(terminal, programs.length > 0);
      if (programs.length > 0 && this.terminals.get(terminal.panelId) === terminal && !terminal.destroying && !terminal.agentType) {
        this.applyDetectedAgent(terminal, agentType, 'screen');
      }
    });
  }

  /** Each look on Windows reads the process table, which takes a second: while nothing changes, look less and less often. */
  private waitForNextAgentExitCheck(terminal: TerminalProcess, changed: boolean): void {
    const wait = changed ? PROGRAM_EXIT_RECHECK_MS : Math.min(PROGRAM_EXIT_RECHECK_MAX_MS, (terminal.agentExitCheckWait ?? PROGRAM_EXIT_RECHECK_MS) * 2);
    terminal.agentExitCheckWait = changed ? undefined : wait;
    terminal.agentExitCheckAfter = Date.now() + wait;
  }

  private lookupForegroundExecutable(terminal: TerminalProcess, probe: AgentProbe): void {
    if (probe.executableLookupInFlight) return;
    probe.executableLookupInFlight = true;
    this.readForegroundExecutable(terminal.pty.pid)
      .then((executablePath) => {
        if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying || terminal.agentProbe !== probe) return;
        const agentType = resolveAgentTypeFromExecutablePath(executablePath);
        if (agentType) this.applyDetectedAgent(terminal, agentType, 'process');
      })
      .catch((error) => {
        console.warn(`[TerminalPanelManager] Could not read the foreground executable for panel ${terminal.panelId}:`, error);
      })
      .finally(() => {
        probe.executableLookupInFlight = false;
      });
  }

  /** Record a detected wrapper agent so submit, status, `panels list` and watch treat the panel as that agent. */
  private applyDetectedAgent(terminal: TerminalProcess, agentType: CliAgentType, detection: 'process' | 'screen'): void {
    terminal.agentType = agentType;
    terminal.agentProbe = undefined;
    terminal.lastStatusScan = undefined;

    const panel = panelManager.getPanel(terminal.panelId);
    if (!panel) return;
    const customState = terminalCustomState(panel.state);
    panel.state.customState = {
      ...customState,
      agentType,
      agentDetection: detection,
      isCliPanel: true,
      isCliReady: true,
      launchMode: 'wrapped',
      launchCommand: customState.launchCommand ?? customState.initialCommand,
    };
    void panelManager.updatePanel(terminal.panelId, { state: panel.state }).catch(error => {
      console.warn(`[TerminalPanelManager] Failed to persist detected ${agentType} for panel ${terminal.panelId}:`, error);
    });
    console.log(`[TerminalPanelManager] Detected ${agentType} in panel ${terminal.panelId} from its ${detection}`);

    // Watchers ignored this panel's earlier transitions; restate where it is now.
    const state = this.agentStatusMonitor.getState(terminal.panelId);
    if (state) this.emitAgentStatus(terminal, state, 'agent_detected');
  }

  /**
   * A plain shell the person typed an agent into is a plain shell again once that agent exits, also after
   * a restart, so nothing sends that agent a message at the shell's prompt. A tab Pane launched something in
   * keeps its agent. WSL can't say what runs inside it, and Git Bash starts npm's `codex` script through a process
   * that then ends, so the agent isn't found under the shell: in both it stays until the shell starts again.
   */
  private forgetExitedAgent(terminal: TerminalProcess): void {
    const now = Date.now();
    const onWindows = process.platform === 'win32';
    if (terminal.isWSL || (onWindows && terminal.shellProcessName === 'bash') || now < (terminal.agentExitCheckAfter ?? 0)) return;
    if (onWindows) {
      // Each look reads the process table, and an agent that exits leaves a prompt: look once the tab is quiet.
      const printedAt = terminal.lastOutputAt?.getTime() ?? 0;
      if (now - printedAt < PROGRAM_EXIT_RECHECK_MS || (terminal.agentExitCheckedAt ?? -1) >= printedAt) return;
    } else {
      const name = this.readForegroundProcessName(terminal);
      if (!name || !this.isInteractiveShellProcess(terminal, name)) return;
    }
    const panel = panelManager.getPanel(terminal.panelId);
    // A launched worker can exit back to its shell without a panel exit.
    if (!panel || (!panel.progress && !isAgentTypedIntoShell(terminalCustomState(panel.state)))) {
      terminal.agentExitCheckAfter = now + PROGRAM_EXIT_RECHECK_MAX_MS;
      return;
    }
    const agentType = terminal.agentType;
    const progress = panel.progress;
    terminal.agentExitCheckAfter = Number.POSITIVE_INFINITY;
    const exited = onWindows
      ? this.shellRunsNothing(terminal).then(nothing => nothing && isProcessAlive(terminal.pty.pid))
      : this.isOwnShellInForeground(terminal);
    void exited.catch(() => undefined).then((gone: boolean | undefined) => {
      // A process list that can't be read says nothing: look again, but not at once.
      if (gone === undefined) terminal.agentExitCheckAfter = Date.now() + PROGRAM_EXIT_RECHECK_MAX_MS;
      else this.waitForNextAgentExitCheck(terminal, gone);
      if (onWindows && gone !== undefined) terminal.agentExitCheckedAt = now;
      const current = panelManager.getPanel(terminal.panelId);
      if (!gone || !current || this.terminals.get(terminal.panelId) !== terminal || terminal.destroying || terminal.agentType !== agentType) return;
      const customState = terminalCustomState(current.state);
      if (progress && current.progress === progress) panelManager.setProgress(terminal.panelId);
      if (!isAgentTypedIntoShell(customState)) return;
      terminal.agentType = undefined;
      terminal.capturedAgentSessionId = undefined;
      terminal.lastStatusScan = undefined;
      terminal.agentExitCheckAfter = undefined;
      terminal.leftAgentFrame = agentFrameOnScreen(terminal.screenEmulator?.state?.screenText);
      current.state.customState = { ...customState, ...NO_TYPED_AGENT };
      void panelManager.updatePanel(terminal.panelId, { state: current.state }).catch(error => {
        console.warn(`[TerminalPanelManager] Failed to save that ${agentType} exited in panel ${terminal.panelId}:`, error);
      });
      console.log(`[TerminalPanelManager] ${agentType} exited in panel ${terminal.panelId}, which is a plain shell again`);
    });
  }

  /** Finish saving and confirm process exit before a conversation changes owner. */
  async stopForPromotion(panelId: string): Promise<void> {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return;
    if (terminal.screenEmulator) await terminal.screenEmulator.refresh();
    if (!this.isIdleForPromotion(terminal)) throw new Error('Wait for the agent to finish before moving this chat');
    await this.saveTerminalState(panelId);
    if (terminal.screenEmulator) await terminal.screenEmulator.refresh();
    if (!this.isIdleForPromotion(terminal)) throw new Error('The agent started working; try again when idle');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { subscription.dispose(); reject(new Error('Agent did not stop; the chat has not been moved')); }, 5000);
      const subscription = terminal.pty.onExit(() => { clearTimeout(timer); subscription.dispose(); resolve(); });
      try { terminal.pty.kill(); }
      catch (error) { clearTimeout(timer); subscription.dispose(); reject(error); }
    });
    if (terminal.outputFlushTimer) clearTimeout(terminal.outputFlushTimer);
    disposeFlowControlRecord(terminal.flowControl);
    this.serializedBuffers.delete(panelId);
  }

  /** Whether the panel's agent is mid-turn, read from its screen first (the sidebar holds "working" after output). */
  async isAgentMidTurn(panelId: string): Promise<boolean> {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return false;
    if (terminal.screenEmulator) await terminal.screenEmulator.refresh();
    return !this.isIdleForPromotion(terminal);
  }

  private isIdleForPromotion(terminal: TerminalProcess): boolean {
    const emulator = terminal.screenEmulator;
    if (emulator) {
      const detection = this.detectStatus(getManifestForAgent(terminal.agentType), emulator.state);
      if (detection.visibleWorking || detection.visibleBlocker || detection.skipStateUpdate) return false;
      // The sidebar deliberately holds "working" after output. A live input
      // prompt is stronger evidence for this explicit user-requested move.
      if (detection.visibleIdle) return true;
    }
    return this.getAgentStatus(terminal.panelId) === 'idle';
  }

  /**
   * Destroys every terminal of a session and waits for their PTY processes —
   * and the processes those launched — to actually exit.
   *
   * `destroyTerminal` only asks: it returns as soon as the kill is sent, which
   * is not enough before the session's worktree is removed. A Windows
   * directory cannot be renamed or deleted while it is any live process's
   * current working directory, and both the panel shell and the agent CLI it
   * started sit in the worktree, so archive has to see them leave the process
   * table first. Bounded by each terminal's reap: a process that outlives the
   * grace period is killed, and one that survives even that is logged and left
   * behind rather than holding the archive open.
   */
  terminateSessionTerminals(sessionId: string): Promise<void> {
    const pending = this.sessionTerminations.get(sessionId);
    if (pending) return pending;
    const termination = this.finishTerminateSessionTerminals(sessionId).finally(() => {
      this.sessionTerminations.delete(sessionId);
    });
    this.sessionTerminations.set(sessionId, termination);
    return termination;
  }

  private async finishTerminateSessionTerminals(sessionId: string): Promise<void> {
    const terminals = [...this.terminals.values()].filter(terminal => terminal.sessionId === sessionId);
    await Promise.all(terminals.map(terminal => this.destroyTerminal(terminal.panelId).catch(error => {
      console.error(`[TerminalPanelManager] Destroy failed for ${terminal.panelId}:`, error);
    })));
    await Promise.all(terminals.map(terminal => terminal.destroying?.reaped));
  }

  /** Preserve normal terminal resource retirement. ArchiveProcessTracker
   * captures beforehand, then escalates and verifies matching survivors. */
  async retireSessionTerminalsForArchive(sessionId: string): Promise<void> {
    const terminals = [...this.terminals.values()].filter(terminal => terminal.sessionId === sessionId);
    await Promise.all(terminals.map(terminal => this.destroyTerminal(terminal.panelId)));
  }

  /**
   * Kill whatever a destroyed terminal left running. `destroyTerminal` hangs up
   * the PTY and returns; a process that ignores the hangup (`nohup cmd &`) or
   * double-forked out of the shell's tree outlives it. The tracker captured
   * them before the hangup, and once they are confirmed gone the panel may
   * restart.
   */
  private async reapStoppedProcesses(panelId: string, tracker: ArchiveProcessTracker): Promise<void> {
    const survivors = await this.stopTrackedProcesses(tracker, PROCESS_EXIT_GRACE_MS, PROCESS_EXIT_TIMEOUT_MS - PROCESS_EXIT_GRACE_MS, `panelId=${panelId}`);
    // A replacement terminal may have started stopping in this panel meanwhile.
    if (survivors.length === 0 && this.stoppingProcesses.get(panelId) === tracker) this.stoppingProcesses.delete(panelId);
  }

  /**
   * Waits up to `graceMs` for the tracked processes to exit, then kills the
   * survivors and any children they started since. Each kill first re-checks
   * the pid's start time, so a pid that now belongs to another process is never
   * signalled. Returns what is not confirmed gone after `killTimeoutMs`. Never throws.
   */
  private async stopTrackedProcesses(tracker: ArchiveProcessTracker, graceMs: number, killTimeoutMs: number, label: string): Promise<readonly ArchiveProcessIdentity[]> {
    const outlived = await waitForProcessesToExit(tracker.processes.map(item => item.pid), graceMs);
    if (outlived.length === 0) return [];
    console.warn(`[TerminalPanelManager] process_exit_timeout ${label} pids=${outlived.join(',')} killing them`);
    try {
      await tracker.terminateSurvivors();
      await tracker.verifyExited(killTimeoutMs);
    } catch (error) {
      console.error(`[TerminalPanelManager] process_kill_failed ${label} pids=${tracker.processes.map(item => item.pid).join(',')}:`, error);
    }
    return tracker.processes;
  }

  destroyTerminal(panelId: string, options: { saveState?: boolean } = {}): Promise<void> {
    // Closed for good, unlike a tab whose process is stopped or restarted.
    if (options.saveState === false) this.sizeOwners.forget(panelId);
    const terminal = this.terminals.get(panelId);
    return terminal ? this.teardownTerminal(terminal, options.saveState !== false) : Promise.resolve();
  }

  /** Tears down this terminal only, never one its tab started since. */
  private teardownTerminal(terminal: TerminalProcess, saveState = true): Promise<void> {
    if (this.terminals.get(terminal.panelId) === terminal) {
      terminal.destroying ??= { finished: this.finishDestroyTerminal(terminal, saveState) };
    }
    return terminal.destroying?.finished ?? Promise.resolve();
  }

  private async finishDestroyTerminal(terminal: TerminalProcess, saveState: boolean): Promise<void> {
    const panelId = terminal.panelId;
    forgetTab(panelId);
    // Start the snapshot alongside persistence, but finish it before kill: once
    // the shell exits its surviving children may no longer be discoverable, and
    // the PTY's terminal name only identifies its session while Pane holds it.
    // An unreadable process table means nothing beyond the hangup is killed.
    const tracker = terminal.stopTracker ?? new ArchiveProcessTracker([], () => undefined);
    const captured = tracker.capture([terminal.pty.pid]).catch(error => {
      console.warn(`[TerminalPanelManager] process_snapshot_failed panelId=${panelId}; only hanging up its terminal:`, error);
    });
    // Stop detection as soon as teardown begins, so output during the save
    // cannot announce completion. Keep the emulator alive through any snapshot save.
    this.agentStatusMonitor.unregister(panelId);
    this.maybeStopAgentStatusPoll();
    try {
      if (saveState) await this.saveTerminalState(panelId);
    } catch (error) {
      console.error(`[TerminalPanelManager] Failed to save state for ${panelId}:`, error);
    }
    if (terminal.runsCommand) await this.recordCommandEnd(terminal, terminal.destroying?.exit);
    await captured;
    // `destroyTerminal` recorded this teardown before the first await above returned.
    const teardown = terminal.destroying;
    if (!teardown || this.terminals.get(panelId) !== terminal) return;
    this.stoppingProcesses.set(panelId, tracker);
    teardown.reaped = this.reapStoppedProcesses(panelId, tracker);

    try {
      this.retireTerminal(terminal, teardown.exit);
    } finally {
      // Event subscribers can throw; cleanup must still reclaim this lifetime.
      try {
        terminal.screenEmulator?.dispose();
      } catch (error) {
        console.warn(`[TerminalPanelManager] Emulator dispose failed for ${panelId}:`, error);
      }
      if (!teardown.exit) {
        try {
          // A shell at its prompt reads this; a command would read it as its own input.
          if (terminal.isWSL && !terminal.runsCommand) {
            try {
              terminal.pty.write('exit\r');
            } finally {
              // Reclaim the PTY even if the graceful exit write failed.
              setTimeout(() => {
                try { terminal.pty.kill(); } catch { /* already exited */ }
              }, 500);
            }
          } else {
            terminal.pty.kill();
          }
        } catch (error) {
          console.error(`[TerminalPanelManager] Error killing terminal ${panelId}:`, error);
        }
      }
    }
  }

  /** Retire exactly one terminal lifetime, before kill can call back synchronously. */
  private retireTerminal(terminal: TerminalProcess, exit?: { exitCode: number; signal?: number }): void {
    const panelId = terminal.panelId;
    // Its shell is gone, so the tab's tokens go too; a respawn gets new ones.
    forgetTab(panelId);
    if (this.terminals.get(panelId) !== terminal) return;
    if (terminal.outputFlushTimer) {
      clearTimeout(terminal.outputFlushTimer);
      terminal.outputFlushTimer = null;
    }
    if (terminal.loggedSessionIdReadTimer) {
      clearTimeout(terminal.loggedSessionIdReadTimer);
      terminal.loggedSessionIdReadTimer = undefined;
    }
    try {
      this.flushOutputBuffer(terminal);
    } finally {
      disposeFlowControlRecord(terminal.flowControl);
      this.agentStatusMonitor.unregister(panelId);
      this.terminals.delete(panelId);
      // An exit or close counts as output: a server the terminal ran may have stopped listening.
      this.lastRetiredAt = Date.now();
      this.visibleViewersByPanel.delete(panelId);
      // Its owner stays: a process restarted in this tab starts at that screen's size.
      this.announcedSizes.delete(panelId);
      this.serializedBuffers.delete(panelId);
      this.maybeStopAgentStatusPoll();
    }
    this.emitAgentStatus(terminal, 'idle', exit ? 'exit' : 'destroyed');

    const data = { ...exit, timestamp: new Date().toISOString() };
    if (panelManager.getPanel(panelId)) {
      void panelManager.emitPanelEvent(panelId, 'terminal:exit', data);
    } else {
      // The panel may already be deleted. Its terminal still owns enough
      // identity to notify the journal and transport consumers of the exit.
      this.sendRendererEvent('panel:event', {
        type: 'terminal:exit',
        source: { panelId, sessionId: terminal.sessionId, panelType: 'terminal' },
        data,
        timestamp: data.timestamp,
      });
    }
  }

  /**
   * Get all active terminal panel IDs.
   */
  getAllPanelIds(): string[] {
    return Array.from(this.terminals.keys());
  }

  private readonly relaunchWaits = new Map<string, Promise<void>>();
  /** A relaunch whose command was resolved and hasn't settled: which request, and since when. */
  private readonly relaunchLaunching = new Map<string, { requestedAt: string; at: number }>();

  /**
   * Restart a Session's terminal lead on a new launch command at the end of its agent's turn (T-171 PR B,
   * D3-A): a profile switch or Reload. The tab's command, snapshot and the waiting relaunch are saved
   * first, so a quit before it applies applies it at the next start. A second request before the first
   * applies replaces it, but a failure still goes back to what the tab ran before either.
   */
  async relaunch(panelId: string, request: TerminalRelaunchRequest): Promise<void> {
    const panel = panelManager.getPanel(panelId);
    if (panel?.type !== 'terminal') {
      throw new PaneError('ERR_TERMINAL_RELAUNCH', `Tab ${panelId} is not a terminal, so it can't restart on a new launch command. Nothing changed.`, 'Check the Session\'s lead tab with runpane sessions get.');
    }
    const state = terminalCustomState(panel.state);
    // A restart already under way is settled first: folding a new change into it would leave the tab and
    // the Session on different profiles (review #1886).
    const launching = this.relaunchLaunching.get(panelId);
    if (launching && Date.now() - launching.at < RELAUNCH_WATCH_MS + RELAUNCH_LAUNCHING_GRACE_MS) {
      throw new PaneError('ERR_TERMINAL_RELAUNCH_BUSY', `Tab ${panelId} is restarting on its last change right now. Nothing changed.`, 'Try again in a few seconds, once it has restarted.');
    }
    // A switch or Reload keeps the conversation only by resuming its launch; without one it would start a new one.
    const resumable = Boolean(state.agentSessionId && (state.customResumeStarted || state.wasInterrupted)) || Boolean(this.getLaunchSessionId(panelId));
    if (request.resumeFlag && !resumable) {
      throw new PaneError('ERR_TERMINAL_RELAUNCH_NO_CONVERSATION', `Tab ${panelId} has no saved Agent Farm launch to resume yet, so a restart couldn't keep its conversation. Nothing changed.`, 'Send the lead a message first, so Agent Farm records its launch, or start a new Session with the profile.');
    }
    const waiting = decodeTerminalRelaunch(state.pendingRelaunch);
    const previous: TerminalRelaunch['previous'] = waiting?.previous ?? {};
    if (!waiting && state.initialCommand) previous.initialCommand = state.initialCommand;
    if (!waiting && state.agentFarmSnapshot) previous.agentFarmSnapshot = state.agentFarmSnapshot;
    const pending: TerminalRelaunch = { initialCommand: request.initialCommand, divider: request.divider, previous, requestedAt: new Date().toISOString() };
    // The launch a first resume continues still has the old profile until a switch applies.
    const resumeFlag = waiting?.resumeFlag === 'switch-profile' ? 'switch-profile' : request.resumeFlag;
    if (resumeFlag) pending.resumeFlag = resumeFlag;
    if (request.agentFarmSnapshot) pending.agentFarmSnapshot = request.agentFarmSnapshot;
    if (request.rollback) pending.rollback = waiting?.rollback ? { ...waiting.rollback, failed: request.rollback.failed } : request.rollback;
    const customState: TerminalPanelState = { ...state, initialCommand: request.initialCommand, pendingRelaunch: pending };
    if (request.agentFarmSnapshot) customState.agentFarmSnapshot = request.agentFarmSnapshot;
    await panelManager.updatePanel(panelId, { state: { ...panel.state, customState } });
    console.log(`[TerminalPanelManager] Panel ${panelId} restarts on ${request.initialCommand}${pending.resumeFlag ? ` (first resume with --${pending.resumeFlag})` : ''} at the end of its turn.`);
    this.relaunchWhenFree(panelId);
  }

  /** The tab's agent is between turns: not working, not asking, and its Session icon shows no turn. */
  private agentBetweenTurns(panelId: string): boolean {
    const status = this.getAgentStatus(panelId);
    return status !== 'working' && status !== 'blocked' && !this.isMidTurn(panelId);
  }

  /** Applies a waiting relaunch once the running agent has been between turns for a moment; a tab not running waits for its next start. */
  private relaunchWhenFree(panelId: string): void {
    if (this.relaunchWaits.has(panelId) || !this.terminals.has(panelId)) return;
    const run = (async () => {
      let freeSince: number | undefined;
      for (;;) {
        const terminal = this.terminals.get(panelId);
        if (!terminal || terminal.destroying) return;
        const panel = panelManager.getPanel(panelId);
        if (!panel || !decodeTerminalRelaunch(terminalCustomState(panel.state).pendingRelaunch)) return;
        const now = Date.now();
        if (!this.agentBetweenTurns(panelId)) freeSince = undefined;
        else if ((freeSince ??= now) <= now - RELAUNCH_IDLE_MS) break;
        await new Promise(resolve => setTimeout(resolve, RELAUNCH_POLL_MS));
      }
      await this.restartForRelaunch(panelId);
    })();
    this.relaunchWaits.set(panelId, run.catch(error => {
      console.warn(`[TerminalPanelManager] Panel ${panelId} couldn't restart on its new launch command; it applies at the tab's next start: ${reasonOf(error)}`);
    }).finally(() => this.relaunchWaits.delete(panelId)));
  }

  /**
   * Stop the agent the way Pause does (Ctrl+C twice, so Claude releases its session lock) and run the
   * tab's command again, which resolves through the waiting relaunch. In its own shell when Pane sees
   * the agent exit there, so the screen keeps what came before; otherwise the terminal stops and starts.
   */
  private async restartForRelaunch(panelId: string): Promise<void> {
    const terminal = this.terminals.get(panelId);
    if (!terminal || terminal.destroying) return;
    await this.saveTerminalState(panelId).catch(error => console.warn(`[TerminalPanelManager] Could not save ${panelId}'s screen before its restart:`, error));
    await this.interruptTerminals([terminal], 'pause');
    if (this.terminals.get(panelId) !== terminal || terminal.destroying) return;
    if (await this.hasLaunchCommandExited(panelId)) {
      await this.relaunchInShell(panelId);
      return;
    }
    const wslContext = terminal.wslContext;
    await this.destroyTerminal(panelId);
    // The guard above narrowed `terminal.destroying` away; the destroy has set it since.
    const destroyed: TerminalProcess = terminal;
    await destroyed.destroying?.reaped;
    const panel = panelManager.getPanel(panelId);
    if (!panel || this.terminals.has(panelId)) return;
    await this.initializeTerminal(panel, terminalCustomState(panel.state).cwd || process.cwd(), wslContext);
  }

  /**
   * The shell a tab's launch command is typed into: the one it recorded, else the running one, else the
   * shell a new terminal would get.
   */
  launchShellType(panelId: string): string | undefined {
    const panel = panelManager.getPanel(panelId);
    const recorded = panel ? terminalCustomState(panel.state).shellType : undefined;
    return recorded ?? this.terminals.get(panelId)?.shellProcessName ?? ShellDetector.getDefaultShell(getRuntimeConfigManager().getPreferredShell()).name;
  }

  /**
   * Binds the relaunch a command applies to the terminal that runs it, and where the foreground process
   * can't be seen, adds the line that says when the command exited. Returns the command to write.
   */
  private bindRelaunch(terminal: TerminalProcess, resolution: CliLaunchResolution, command: string): string {
    terminal.relaunchApplying = resolution.relaunch;
    terminal.relaunchRefused = resolution.relaunchRefused;
    terminal.relaunchExitNonce = undefined;
    terminal.relaunchExitCode = undefined;
    terminal.relaunchExitBuffer = undefined;
    if (!resolution.relaunch || resolution.relaunchRefused || !(terminal.isPtyHost || terminal.isWSL || process.platform === 'win32')) return command;
    terminal.relaunchExitNonce = randomUUID();
    return command + relaunchExitSuffix(terminal.relaunchExitNonce, resolution.customState.shellType ?? terminal.shellProcessName);
  }

  /** After a launch command is written: the relaunch it applies is done once Agent Farm prints its ID line, and failed if the launch exits first (D4-A). */
  private watchRelaunch(terminal: TerminalProcess): void {
    const pending = terminal.relaunchApplying;
    if (!pending) return;
    const settled = terminal.relaunchRefused
      ? this.rollBackRelaunch(terminal, pending, terminal.relaunchRefused, false)
      : this.settleRelaunch(terminal, pending);
    void settled
      .catch(error => console.warn(`[TerminalPanelManager] Could not settle ${terminal.panelId}'s restart: ${reasonOf(error)}`))
      .finally(() => {
        if (this.relaunchLaunching.get(terminal.panelId)?.requestedAt === pending.requestedAt) this.relaunchLaunching.delete(terminal.panelId);
        if (terminal.relaunchApplying === pending) terminal.relaunchApplying = undefined;
      });
  }

  private async settleRelaunch(terminal: TerminalProcess, pending: TerminalRelaunch): Promise<void> {
    const deadline = Date.now() + RELAUNCH_WATCH_MS;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, RELAUNCH_WATCH_POLL_MS));
      // Stopped meanwhile (Pause, quit): the relaunch stays and applies at the next start.
      if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
      if (terminal.capturedAgentSessionId) { await this.finishRelaunch(terminal.panelId, pending); return; }
      // Agent Farm prints `error: …` and exits before it starts anything; any such line before the ID line is its own.
      const refused = relaunchRefusal(terminal.agentSessionScrapeBuffer);
      if (refused || terminal.relaunchExitCode !== undefined || await this.hasLaunchCommandExited(terminal.panelId)) {
        if (terminal.capturedAgentSessionId) { await this.finishRelaunch(terminal.panelId, pending); return; }
        await this.rollBackRelaunch(terminal, pending, refused ?? lastOutputLine(terminal.agentSessionScrapeBuffer) ?? 'the restarted agent exited before Agent Farm started it');
        return;
      }
    }
    // Still running with no ID line: left running, and its resume flag isn't added again.
    console.warn(`[TerminalPanelManager] Panel ${terminal.panelId}'s restart printed no Agent Farm ID line within ${RELAUNCH_WATCH_MS / 1000} s; it keeps running.`);
    await this.finishRelaunch(terminal.panelId, pending);
  }

  /** The relaunch applied: it stops waiting, unless a newer one is queued, which then waits for its own turn end. */
  private async finishRelaunch(panelId: string, pending: TerminalRelaunch): Promise<void> {
    const panel = panelManager.getPanel(panelId);
    if (!panel) return;
    const state = terminalCustomState(panel.state);
    const current = decodeTerminalRelaunch(state.pendingRelaunch);
    if (current && current.requestedAt !== pending.requestedAt) { this.relaunchWhenFree(panelId); return; }
    await panelManager.updatePanel(panelId, { state: { ...panel.state, customState: { ...state, pendingRelaunch: undefined } } });
    console.log(`[TerminalPanelManager] Panel ${panelId} restarted on ${pending.initialCommand}.`);
  }

  /**
   * The restart failed (D4-A): the tab goes back to the command and snapshot it ran, in the same
   * conversation (no ID line means Agent Farm kept the old one), the Session hears why, and the old
   * command runs again.
   */
  private async rollBackRelaunch(terminal: TerminalProcess, pending: TerminalRelaunch, reason: string, rerun = true): Promise<void> {
    const panelId = terminal.panelId;
    const panel = panelManager.getPanel(panelId);
    if (!panel) return;
    const state = terminalCustomState(panel.state);
    const current = decodeTerminalRelaunch(state.pendingRelaunch);
    if (current && current.requestedAt !== pending.requestedAt) { this.relaunchWhenFree(panelId); return; }
    const restored: TerminalPanelState = { ...state, pendingRelaunch: undefined, initialCommand: pending.previous.initialCommand ?? state.initialCommand };
    if (pending.previous.agentFarmSnapshot) restored.agentFarmSnapshot = pending.previous.agentFarmSnapshot;
    else delete restored.agentFarmSnapshot;
    await panelManager.updatePanel(panelId, { state: { ...panel.state, customState: restored } });
    console.warn(`[TerminalPanelManager] Panel ${panelId}'s restart on ${pending.initialCommand} failed (${reason}); it runs ${restored.initialCommand ?? 'its old command'} again.`);
    const failure: TerminalRelaunchFailure = { panelId, relaunch: pending, reason };
    this.emit('relaunch-failed', failure);
    // A launch that had nothing to resume already ran the old command.
    if (!rerun) return;
    // Agent Farm exits right after its error line; give the shell its prompt back first.
    await new Promise(resolve => setTimeout(resolve, LAUNCH_EXIT_GRACE_MS));
    if (this.terminals.get(panelId) !== terminal || terminal.destroying) return;
    await this.relaunchInShell(panelId).catch(error => console.warn(`[TerminalPanelManager] Panel ${panelId} couldn't run its old command again; press Resume: ${reasonOf(error)}`));
  }

  /**
   * Pause: stop these tabs the way quit does, and mark them so nothing starts them until an
   * explicit resume. The mark is written first, so no mount or retry restarts a tab mid-stop.
   * Ctrl+C twice lets an agent exit cleanly (Claude releases its session-id lock); then the
   * state is saved, the terminal destroyed and its processes reaped. Returns the tabs this call paused.
   * A `runpane run` command is stopped but its tab gets no mark, except for a move: there is nothing to resume.
   * A move also holds a tab that was already paused, so its copy here can't start; `endMoveHold` puts the pause back.
   */
  async pausePanels(panelIds: readonly string[], mark: TerminalPausedMark): Promise<PauseOutcome> {
    const failed: PauseOutcome['failed'] = [];
    const fail = (panelId: string, reason: string) => {
      console.error(`[TerminalPanelManager] Pause could not stop ${panelId}: ${reason}`);
      failed.push({ panelId, error: reason });
    };
    // A tab already marked but still running (an earlier pause failed part way) is stopped again.
    const targets: ToolPanel[] = [];
    for (const panelId of panelIds) {
      const panel = panelManager.getPanel(panelId);
      if (panel?.type !== 'terminal') continue;
      const before = terminalCustomState(panel.state).paused;
      if (before && (mark.by !== 'move' || before.by === 'move')) {
        if (this.terminals.has(panelId)) targets.push(panel);
        continue;
      }
      const marked = !commandOf(panel) || mark.by === 'move';
      if (!marked && !this.isCommandLive(panelId)) continue;
      try {
        if (marked) await panelManager.commitPaused(panelId, before ? { ...mark, before } : mark);
        targets.push(panel);
      } catch (error) {
        fail(panelId, reasonOf(error));
      }
    }
    if (targets.length === 0) return { paused: [], failed };
    try {
      // A start that passed the gate before the mark landed finishes first, then is stopped with the rest.
      await Promise.all(targets.map(panel => this.terminalInitializations.get(panel.id)?.catch(() => undefined)));
      const live = targets.flatMap(panel => this.terminals.get(panel.id) ?? []);
      // The paused view shows the screen the person last saw, so it is saved before Ctrl+C makes
      // the agent exit; the save after exit keeps whatever the agent reported on its way out.
      // A command keeps its last output instead, which is what it printed while stopping.
      const lastScreens = new Map<string, { scrollbackBuffer?: string; serializedBuffer?: string; alternateScreenBuffer?: string; screenText?: string; isAlternateScreen?: boolean }>();
      for (const terminal of live) {
        if (terminal.runsCommand) continue;
        try {
          await this.saveTerminalState(terminal.panelId);
          const buffers = databaseService.getPanelBuffers(terminal.panelId);
          const saved = panelManager.getPanel(terminal.panelId);
          const custom = saved ? terminalCustomState(saved.state) : {};
          lastScreens.set(terminal.panelId, {
            scrollbackBuffer: buffers?.scrollback ?? undefined,
            serializedBuffer: buffers?.serialized ?? undefined,
            alternateScreenBuffer: buffers?.alternate ?? undefined,
            screenText: custom.screenText,
            isAlternateScreen: custom.isAlternateScreen,
          });
        } catch (error) {
          // The tab still stops; its last screen is then whatever the stop saves.
          console.warn(`[TerminalPanelManager] Could not save ${terminal.panelId}'s screen before pausing:`, error);
        }
      }
      await this.interruptTerminals(live, 'pause');
      await Promise.all(live.map(terminal => this.teardownTerminal(terminal).catch(error => fail(terminal.panelId, reasonOf(error)))));
      await Promise.all(live.map(terminal => terminal.destroying?.reaped));
      for (const [panelId, screen] of lastScreens) {
        const saved = panelManager.getPanel(panelId);
        if (saved) await panelManager.updatePanel(panelId, { state: { ...saved.state, customState: { ...terminalCustomState(saved.state), ...screen } } });
      }
      for (const panel of targets) void panelManager.emitPanelEvent(panel.id, 'terminal:paused', { by: mark.by, at: mark.at });
    } finally {
      this.emit('pause-changed', { panelIds: targets.map(panel => panel.id), paneIds: [...new Set(targets.map(panel => panel.sessionId))], paused: true });
    }
    const stopped = new Set(failed.map(item => item.panelId));
    return { paused: targets.map(panel => panel.id).filter(panelId => !stopped.has(panelId)), failed };
  }

  /** Clears the pause mark of these tabs, without starting them. Returns the tabs that were paused. */
  async clearPaused(panelIds: readonly string[]): Promise<string[]> {
    const paused = panelIds.filter(panelId => {
      const panel = panelManager.getPanel(panelId);
      return panel?.type === 'terminal' && !!terminalCustomState(panel.state).paused;
    });
    for (const panelId of paused) {
      await panelManager.commitPaused(panelId, undefined);
      void panelManager.emitPanelEvent(panelId, 'terminal:resumed', { at: new Date().toISOString() });
    }
    if (paused.length > 0) {
      const paneIds = [...new Set(paused.flatMap(panelId => panelManager.getPanel(panelId)?.sessionId ?? []))];
      this.emit('pause-changed', { panelIds: paused, paneIds, paused: false });
    }
    return paused;
  }

  /** Ends a move's hold without starting the tab. Returns whether it stays paused, as it was before the move. */
  async endMoveHold(panelId: string): Promise<boolean> {
    const panel = panelManager.getPanel(panelId);
    const before = panel && pausedMarkOf(panel)?.before;
    if (!before) {
      await this.clearPaused([panelId]);
      return false;
    }
    await panelManager.commitPaused(panelId, before);
    this.emit('pause-changed', { panelIds: [], paneIds: [panel.sessionId], paused: true });
    return true;
  }

  /** Quit: asks every running terminal's program to stop. Returns the tabs that were asked. */
  async interruptAllTerminals(): Promise<string[]> {
    return this.interruptTerminals([...this.terminals.values()], 'quit');
  }

  /**
   * Presses Ctrl+C twice, so an agent exits cleanly (Claude releases its session-id lock), then
   * gives the programs time to leave. What a command has running is recorded first: Ctrl+C can end
   * its shell at once, and a background program that outlives it can no longer be traced to the tab.
   */
  private async interruptTerminals(terminals: readonly TerminalProcess[], by: 'pause' | 'quit'): Promise<string[]> {
    await Promise.all(terminals.filter(terminal => terminal.runsCommand && !terminal.destroying).map(async terminal => {
      const tracker = terminal.stopTracker ?? new ArchiveProcessTracker([], () => undefined);
      try {
        await tracker.capture([terminal.pty.pid]);
      } catch (error) {
        console.warn(`[TerminalPanelManager] process_snapshot_failed panelId=${terminal.panelId} before its command stops:`, error);
      }
      if (this.terminals.get(terminal.panelId) !== terminal || terminal.destroying) return;
      terminal.stopTracker = tracker;
      this.stoppingProcesses.set(terminal.panelId, tracker);
    }));
    const signaled = this.sendCtrlC(terminals, by);
    if (signaled.length === 0) return signaled;
    await new Promise(resolve => setTimeout(resolve, PAUSE_SECOND_INTERRUPT_MS));
    this.sendCtrlC(terminals, by);
    await new Promise(resolve => setTimeout(resolve, PAUSE_EXIT_WAIT_MS));
    return signaled;
  }

  private sendCtrlC(terminals: readonly TerminalProcess[], by: 'pause' | 'quit'): string[] {
    const signaled: string[] = [];
    for (const terminal of terminals) {
      const { panelId } = terminal;
      if (this.terminals.get(panelId) !== terminal || terminal.destroying) continue;
      terminal.commandStoppedBy ??= by;
      try {
        terminal.pty.write('\x03');
        signaled.push(panelId);
        console.log(`[TerminalPanelManager] Sent Ctrl+C to terminal panel ${panelId}`);
      } catch (error) {
        console.error(`[TerminalPanelManager] Error sending Ctrl+C to terminal ${panelId}:`, error);
      }
    }
    return signaled;
  }

  /**
   * Save state for all running terminals.
   */
  async saveAllTerminalStates(): Promise<void> {
    for (const panelId of this.terminals.keys()) {
      await this.saveTerminalState(panelId);
    }
  }

  /**
   * Re-spawn every live terminal panel after a ptyHost `UtilityProcess` restart.
   *
   * Order in the supervisor (see `ptyHostSupervisor.onHostDown`):
   *   rejectPendingRpcs → keep manager maps → await nextReady → respawnAll
   *
   * The supervisor intentionally does not emit synthetic exits on host crash:
   * doing so would run `setupTerminalHandlers.onExit` and delete the state this
   * method needs to respawn. Entries here reference stale `PtyHandleShim`s and
   * are replaced in-place.
   *
   * Skip rules:
   * - Legacy (non-ptyHost) terminals: supervisor restart is irrelevant to them.
   *   Their underlying `pty.IPty` is still alive; do not touch.
   * - Panels where spawn never finished (`ptyId` absent): no live PTY to revive.
   *
   * Plan Task 6b: run per-panel respawns in parallel via Promise.all.
   */
  async respawnAll(): Promise<void> {
    // Snapshot entries up-front so we can mutate `this.terminals` (delete
    // stale shims) while iterating without affecting the working set.
    const snapshots: Array<{
      panelId: string;
      sessionId: string;
      panel: ToolPanel;
      cwd: string;
      dimensions: { cols: number; rows: number };
      wslContext: WSLContext | null;
    }> = [];

    const lostCommands: TerminalProcess[] = [];
    for (const [panelId, terminal] of this.terminals) {
      // Only ptyHost-backed terminals participate in supervisor restart.
      // Legacy `pty.spawn` processes survive the ptyHost crash untouched.
      if (!terminal.isPtyHost || !terminal.ptyId) {
        continue;
      }

      // Its program died with the host. Running it again is the person's call.
      if (terminal.runsCommand) {
        lostCommands.push(terminal);
        continue;
      }

      // The old PTY lifetime has ended even if its replacement cannot start
      // or its panel has disappeared. Clear activity without reporting an exit.
      this.agentStatusMonitor.unregister(panelId);
      this.maybeStopAgentStatusPoll();
      this.emitAgentStatus(terminal, 'idle', 'pty_host_restart');

      const panel = panelManager.getPanel(panelId);
      if (!panel) {
        console.warn(`[ptyHost] respawnAll: panel ${panelId} no longer exists, skipping`);
        terminal.screenEmulator?.dispose();
        this.terminals.delete(panelId);
        this.visibleViewersByPanel.delete(panelId);
        continue;
      }

      // Read state for respawn: cwd is persisted on panel state by
      // `initializeTerminal` (see lines 616-622). Dimensions likewise.
      const cs = terminalCustomState(panel.state);
      const cwd = cs.cwd || process.cwd();
      const dimensions = cs.dimensions || { cols: 80, rows: 30 };

      snapshots.push({
        panelId,
        sessionId: terminal.sessionId,
        panel,
        cwd,
        dimensions,
        // Carry the original wslContext through so WSL panels get the same
        // WSLENV / distro / user propagation on respawn. Without this, WSL
        // terminals lose GIT_COMMITTER_* and PANE_* after a supervisor restart.
        wslContext: terminal.wslContext,
      });

      // Clear the stale entry so `initializeTerminal`'s duplicate-check at
      // `:304` doesn't early-return on the stub we're replacing.
      // We also clear any active timers on the stale entry to prevent
      // zombie callbacks firing against the new process.
      if (terminal.outputFlushTimer) {
        clearTimeout(terminal.outputFlushTimer);
        terminal.outputFlushTimer = null;
      }
      if (terminal.loggedSessionIdReadTimer) {
        clearTimeout(terminal.loggedSessionIdReadTimer);
        terminal.loggedSessionIdReadTimer = undefined;
      }
      disposeFlowControlRecord(terminal.flowControl);
      terminal.screenEmulator?.dispose();
      this.terminals.delete(panelId);
    }

    await Promise.all(lostCommands.filter(terminal => !terminal.destroying).map(terminal => {
      const teardown: TerminalTeardown = { finished: Promise.resolve() };
      terminal.destroying = teardown;
      teardown.finished = this.finishCommand(terminal, undefined, true);
      return teardown.finished;
    }));

    if (snapshots.length === 0) {
      console.log('[ptyHost] TerminalPanelManager respawnAll: no ptyHost-backed panels to restart');
      return;
    }

    console.log(`[ptyHost] TerminalPanelManager respawnAll: ${snapshots.length} terminal panels`);

    // Run respawns in parallel. Individual failures don't cancel siblings.
    // wslContext is the one captured at original spawn time (Option A); see
    // snapshot construction above.
    const results = await Promise.all(snapshots.map(async ({ panel, cwd, dimensions, panelId, wslContext }) => {
      try {
        await this.initializeTerminal(panel, cwd, wslContext, 1, dimensions);
        return { panelId, ok: true as const };
      } catch (err) {
        console.error(`[ptyHost] respawnAll: initializeTerminal failed for panel ${panelId}:`, err);
        return { panelId, ok: false as const };
      }
    }));

    const ok = results.filter(r => r.ok).length;
    const failed = results.length - ok;
    console.log(`[ptyHost] respawn complete: ${ok} terminal panels (${failed} failed)`);
  }

  /**
   * Clean plain-text scrollback from the rendered screen model. Returns null
   * without a live emulator so callers can use persisted state. A finished
   * command's saved output is redrawn first: it holds cursor moves, so text
   * stripped of its escapes would lose the gaps between columns.
   */
  async getCleanTerminalScrollback(panelId: string, maxLines: number): Promise<string | null> {
    const terminal = this.terminals.get(panelId);
    if (terminal) return (await terminal.screenEmulator?.readScrollback(maxLines, terminal.runsCommand)) || null;
    const saved = this.finishedCommandState(panelId);
    if (!saved?.scrollbackBuffer) return null;
    const { cols, rows } = saved.dimensions ?? { cols: 80, rows: 30 };
    const emulator = this.emulatorHost().createEmulator(cols, rows);
    emulator.write(String(saved.scrollbackBuffer));
    try {
      return (await emulator.readScrollback(maxLines, true)) || null;
    } finally {
      emulator.dispose();
    }
  }

  /** Whether a `runpane run` tab printed more than Pane keeps, so its earliest lines are gone. */
  isCommandOutputTruncated(panelId: string): boolean {
    const terminal = this.terminals.get(panelId);
    if (terminal) return terminal.runsCommand === true && terminal.screenEmulator?.state.scrollbackFull === true;
    const panel = panelManager.getPanel(panelId);
    return (panel && commandOf(panel)?.outputTruncated) === true;
  }

  /**
   * Returns the alternate screen buffer state for a terminal panel.
   * Used by the renderer to initialize TUI detection when a panel
   * remounts while a full-screen program is already running.
   */
  getAltScreenState(panelId: string): { isAlternateScreen: boolean } | null {
    const terminal = this.terminals.get(panelId);
    if (!terminal) return null;
    return {
      isAlternateScreen: terminal.screenEmulator?.state.isAlternateScreen ?? terminal.isAlternateScreen,
    };
  }

  saveSerializedSnapshot(panelId: string, serializedData: string): void {
    // Enforce 8MB per-snapshot limit
    const MAX_SNAPSHOT_SIZE = 8_000_000;
    if (serializedData.length > MAX_SNAPSHOT_SIZE) {
      console.warn(`[TerminalPanelManager] Serialized snapshot for ${panelId} exceeds 8MB limit (${(serializedData.length / 1_000_000).toFixed(1)}MB), skipping`);
      return;
    }

    this.serializedBuffers.set(panelId, serializedData);

    // Enforce 64MB total limit across all panels
    const MAX_TOTAL_SIZE = 64_000_000;
    let totalSize = 0;
    for (const [, data] of this.serializedBuffers) {
      totalSize += data.length;
    }

    if (totalSize > MAX_TOTAL_SIZE) {
      // Prune oldest entries until under limit
      // Use terminal lastActivity to determine age
      const entries = Array.from(this.serializedBuffers.entries());
      // Sort by terminal activity time (oldest first) using the terminals map
      entries.sort((a, b) => {
        const termA = this.terminals.get(a[0]);
        const termB = this.terminals.get(b[0]);
        const timeA = termA?.lastActivity?.getTime() ?? 0;
        const timeB = termB?.lastActivity?.getTime() ?? 0;
        return timeA - timeB;
      });

      for (const [id] of entries) {
        if (totalSize <= MAX_TOTAL_SIZE) break;
        if (id === panelId) continue; // Don't prune the one we just added
        const removed = this.serializedBuffers.get(id);
        if (removed) {
          totalSize -= removed.length;
          this.serializedBuffers.delete(id);
          console.log(`[TerminalPanelManager] Pruned serialized snapshot for ${id} to stay under 64MB total`);
        }
      }
    }
  }

  /**
   * Quit teardown: destroy every terminal, then kill any process from their
   * sessions that outlived its PTY's hangup, so quitting leaves no orphans.
   * Sessions are read before the kill, while the PTYs still identify them.
   * Deleted terminals' processes not yet confirmed gone are included; the
   * tracker kills only those whose pid still has the same start time.
   */
  async terminateAllTerminals(): Promise<void> {
    const roots = [...this.terminals.values()].map(terminal => terminal.pty.pid);
    const tracker = new ArchiveProcessTracker([...this.stoppingProcesses.values()].flatMap(stopping => stopping.processes), () => undefined);
    const teardown = (async () => {
      await Promise.all([...this.terminals.values()].filter(terminal => terminal.runsCommand).map(terminal => this.recordCommandEnd(terminal, terminal.destroying?.exit)));
      try {
        await tracker.capture(roots);
      } catch (error) {
        console.warn('[TerminalPanelManager] process_snapshot_failed on quit; only hanging up the terminals:', error);
      } finally {
        this.destroyAllTerminals();
      }
      await this.stopTrackedProcesses(tracker, QUIT_EXIT_GRACE_MS, QUIT_KILL_TIMEOUT_MS, 'on quit');
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), QUIT_TEARDOWN_TIMEOUT_MS); });
    try {
      if (await Promise.race([teardown.then(() => false), timedOut])) {
        console.warn(`[TerminalPanelManager] process_teardown_timeout on quit after ${QUIT_TEARDOWN_TIMEOUT_MS}ms; continuing shutdown`);
      }
    } finally {
      clearTimeout(timer);
      // A snapshot that never returns must not keep the PTYs open.
      this.destroyAllTerminals();
    }
  }

  destroyAllTerminals(): void {
    for (const [panelId, terminal] of this.terminals) {
      // Outer guard: nothing in one terminal's teardown may abort the loop.
      // That failure is wider than the one this method is fixing — it would
      // leave every later PTY unkilled and skip the `clear()` calls below,
      // and the caller in `index.ts` hard-exits immediately afterwards.
      try {
        // Save state before killing. `saveTerminalState` is async, so no
        // synchronous `try` can observe its rejection; hence the explicit
        // `.catch`. `panelManager.updatePanel` writes to SQLite mid-shutdown
        // and can reject.
        this.saveTerminalState(panelId).catch((error) => {
          console.error(`[TerminalPanelManager] Failed to save state for ${panelId}:`, error);
        });

        // Clear timers
        if (terminal.outputFlushTimer) {
          clearTimeout(terminal.outputFlushTimer);
          terminal.outputFlushTimer = null;
        }
        if (terminal.loggedSessionIdReadTimer) {
          clearTimeout(terminal.loggedSessionIdReadTimer);
          terminal.loggedSessionIdReadTimer = undefined;
        }
        disposeFlowControlRecord(terminal.flowControl);

        // Inner guards: each step is caught on its own so a failure in one
        // cannot skip `pty.kill()`. The event-sink fanout rethrows its first
        // subscriber error and `dispose()` serializes through a third-party
        // addon, so either can throw. Under a single shared `try` a throwing
        // subscriber skipped the kill, and `this.terminals.clear()` below then
        // dropped the last handle to that PTY — orphaning a shell on the quit
        // path with nothing left able to reclaim it.
        try {
          this.flushOutputBuffer(terminal);
        } catch (error) {
          console.warn(`[TerminalPanelManager] Final output flush failed for ${panelId}:`, error);
        }

        try {
          terminal.screenEmulator?.dispose();
        } catch (error) {
          console.warn(`[TerminalPanelManager] Emulator dispose failed for ${panelId}:`, error);
        }

        try {
          terminal.pty.kill();
        } catch (error) {
          console.error(`[TerminalPanelManager] Error killing terminal ${panelId}:`, error);
        }
      } catch (error) {
        console.error(`[TerminalPanelManager] Error tearing down terminal ${panelId}:`, error);
      }
    }

    this.terminals.clear();
    this.visibleViewersByPanel.clear();
    this.serializedBuffers.clear();
  }

  getActiveTerminals(): string[] {
    return Array.from(this.terminals.keys());
  }
}

// Export singleton instance
export const terminalPanelManager = new TerminalPanelManager();

/**
 * What a relaunch log line says about the launch: its conversation, never the command,
 * which can carry inline credentials (`env KEY=… claude`) or an argument-mode prompt (review F-1).
 */
export function relaunchLogDetail(state: Pick<TerminalPanelState, 'agentSessionId'>): string {
  return state.agentSessionId ? `on conversation ${state.agentSessionId}` : 'with no saved conversation';
}

/**
 * Whether a launch command reopens a saved conversation: the agent's own session flag when its
 * config names one that reopens (Claude's --session-id starts a new one), else a resume selector.
 */
function reopensConversation(command: string, agentType: CliAgentType | undefined): boolean {
  const session = agentType ? agentConfig(agentType)?.terminal.session : undefined;
  if (session) {
    const flags = [session.flag, ...(session.idFlags ?? [])];
    return command.split(/\s+/).some(word => flags.some(flag => word === flag || word.startsWith(`${flag}=`)));
  }
  return /(?:--resume(?:=|\s)|\bresume\s|--session(?:=|\s))/.test(command);
}
