import { EventEmitter } from 'events';
import { app } from 'electron';
import * as pty from '@lydell/node-pty';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync, exec } from 'child_process';
import { promisify } from 'util';
import { createRequire } from 'node:module';
import type { Logger } from '../../../utils/logger';
import type { ConfigManager } from '../../configManager';
import type { SessionManager } from '../../sessionManager';
import { PathResolver } from '../../../utils/pathResolver';
import type { ConversationMessage } from '../../../database/models';
import { testClaudeCodeAvailability, testClaudeCodeInDirectory } from '../../../utils/claudeCodeTest';
import { findExecutableInPath, getShellPath } from '../../../utils/shellPath';
import { findCliNodeScript, findNodeExecutable } from '../../../utils/nodeFinder';
import { getGitAttributionEnv } from '../../../utils/attribution';
import { interactiveTerminalEnv } from '../../../utils/inheritedProcessEnv';
import { getPtyHostRuntime, type PtyHandleLike } from '../../../core/runtime';
import { PermissionManager } from '../../permissionManager';
import { withLock } from '../../../utils/mutex';
import { getAppDirectory } from '../../../utils/appDirectory';
import { escapeForBash } from '../../../utils/wslUtils';
import { boundary, decodeBoundary, type JsonObject, type JsonValue } from '../../../../../shared/validation/boundaryDecoder';
import { PaneError, reasonOf } from '../../../../../shared/paneError';
import { logValidationFailure, validatePanelSessionOwnership } from '../../../utils/sessionValidation';
import { agentPermissionArgs } from '../../agents/agentPermissionMode';
import type { DefaultPermissionMode } from '../../../../../shared/types/config';

const loadClaudeDependency = createRequire(__filename);

function getPanelManagerModule(): typeof import('../../panelManager') {
  // SAFETY: CommonJS require returns the statically typed local panelManager module.
  return loadClaudeDependency('../../panelManager') as typeof import('../../panelManager');
}

const execAsync = promisify(exec);
const LAST_OUTPUT_TAIL_BYTES = 16 * 1024;
const AVAILABILITY_CACHE_TTL_MS = 5 * 60 * 1000;
const READY_TIMEOUT_MS = 30000;

// Temporary MCP files written per session, keyed `mcp_config_<id>`,
// `mcp_base_config_<id>` and `mcp_script_<id>`, so cleanup can delete them.
const mcpStorage: Record<string, string | undefined> = {};

// Set once a direct spawn of `claude` fails the way a shebang or npm bin stub
// does (and always on Windows); later spawns then go straight to Node.js.
let claudeNeedsNodeFallback = false;

/**
 * The part of `pty.IPty` this manager touches. Two things satisfy it at
 * runtime: `pty.IPty` itself (ptyHost off or no supervisor) and the
 * `PtyHandle` wrapper from `spawnViaHost()`, whose methods are async. `pid`
 * stays synchronous because the ptyHost spawn response carries it.
 */
interface PtyLike {
  readonly pid: number;
  write(data: string | Buffer): void | Promise<void>;
  resize(columns: number, rows: number): void | Promise<void>;
  kill(signal?: string): void | Promise<void>;
  pause(): void | Promise<void>;
  resume(): void | Promise<void>;
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): { dispose(): void };
}

type PermissionMode = DefaultPermissionMode;

/** The agent this panel runs: its executable, and its entry in the agents config. */
const CLAUDE_AGENT = 'claude';

/** Environment variables for a spawned process. */
interface ProcessEnvironment {
  [key: string]: string;
}

interface ClaudeSpawnOptions {
  panelId: string;
  sessionId: string;
  worktreePath: string;
  prompt: string;
  isResume?: boolean;
  permissionMode?: PermissionMode;
  model?: string;
  /** Interactive mode: no `-p` flag; the prompt goes to stdin once Claude reports init. */
  isInteractive?: boolean;
}

interface ClaudeProcess {
  process: PtyLike;
  /** The options this process was spawned with, so `respawnAll()` can spawn it again after a ptyHost restart. */
  options: ClaudeSpawnOptions;
}

interface Availability {
  available: boolean;
  error?: string;
  version?: string;
  path?: string;
}

interface ClaudeOutputEvent {
  panelId: string;
  sessionId: string;
  type: 'json' | 'stdout' | 'stderr';
  data: JsonValue;
  timestamp: Date;
}

interface BaseProjectMcpServers {
  mcpServers: JsonObject;
  mcpJsonPath?: string;
}

class PtyHostUnavailableError extends Error {
  readonly code = 'OTHER';
}

/**
 * Runs Claude Code CLI processes (`claude --output-format stream-json`) for
 * session-based Claude panels: one PTY per panel, its output parsed into
 * `output` events, with `spawned`, `exit`, `error` and `ready-for-input`
 * events around it.
 */
export class ClaudeCodeManager extends EventEmitter {
  private processes: Map<string, ClaudeProcess> = new Map(); // Keyed by panelId
  private availabilityCache: { result: Availability; timestamp: number } | null = null;
  private lastOutputAt = 0;

  // Interactive mode: panelId -> the pending wait for Claude's init message.
  private readyPromises: Map<string, {
    resolve: () => void;
    reject: (err: Error) => void;
    timeout: ReturnType<typeof setTimeout>;
  }> = new Map();

  constructor(
    private sessionManager: SessionManager,
    private logger?: Logger,
    private configManager?: ConfigManager,
    private permissionIpcPath?: string | null
  ) {
    super();
    // Increase max listeners to prevent warnings when many components listen to events
    this.setMaxListeners(50);
  }

  // Session-based entry points. Each maps a session to the virtual panel id
  // `session-<sessionId>`.

  /**
   * @deprecated Use startPanel with real panel IDs instead
   */
  async startSession(sessionId: string, worktreePath: string, prompt: string, permissionMode?: PermissionMode, model?: string): Promise<void> {
    console.warn(`[ClaudeCodeManager] DEPRECATED: startSession called with virtual panel ID for session ${sessionId}. Use real panel IDs instead.`);
    return this.startPanel(`session-${sessionId}`, sessionId, worktreePath, prompt, permissionMode, model);
  }

  /**
   * @deprecated Use continuePanel with real panel IDs instead
   */
  async continueSession(sessionId: string, worktreePath: string, prompt: string, conversationHistory: ConversationMessage[], permissionModeOverride?: PermissionMode, model?: string): Promise<void> {
    console.warn(`[ClaudeCodeManager] DEPRECATED: continueSession called with virtual panel ID for session ${sessionId}. Use real panel IDs instead.`);
    return this.continuePanel(`session-${sessionId}`, sessionId, worktreePath, prompt, conversationHistory, permissionModeOverride, model);
  }

  /**
   * @deprecated Use stopPanel with real panel IDs instead
   */
  async stopSession(sessionId: string): Promise<void> {
    console.warn(`[ClaudeCodeManager] DEPRECATED: stopSession called with virtual panel ID for session ${sessionId}. Use real panel IDs instead.`);
    await this.stopPanel(`session-${sessionId}`);
  }

  /**
   * @deprecated Use real panel IDs instead
   */
  isSessionRunning(sessionId: string): boolean {
    console.warn(`[ClaudeCodeManager] DEPRECATED: isSessionRunning called with virtual panel ID for session ${sessionId}. Use real panel IDs instead.`);
    return this.processes.has(`session-${sessionId}`);
  }

  async startPanel(panelId: string, sessionId: string, worktreePath: string, prompt: string, permissionMode?: PermissionMode, model?: string): Promise<void> {
    this.assertPanelBelongsToSession('startPanel', panelId, sessionId);

    const useInteractive = this.configManager?.getConfig()?.useInteractiveMode ?? false;
    const headless: ClaudeSpawnOptions = { panelId, sessionId, worktreePath, prompt, isResume: false, permissionMode, model, isInteractive: false };

    if (!useInteractive) {
      // Headless: spawn with the -p flag
      return this.spawnCliProcess(headless);
    }

    console.log(`[ClaudeCodeManager] Starting panel ${panelId} in INTERACTIVE mode`);
    // Spawn without -p flag, then send prompt via stdin
    await this.spawnCliProcess({ ...headless, isInteractive: true });

    try {
      await this.waitForReady(panelId);
      console.log(`[ClaudeCodeManager] Claude ready, sending initial prompt via stdin for panel ${panelId}`);
      this.sendInput(panelId, this.withSystemPromptAppend(prompt, sessionId));
    } catch (error) {
      // stdin write failed or timeout - fall back to headless mode
      console.error(`[ClaudeCodeManager] Interactive mode failed for panel ${panelId}, falling back to headless: ${error}`);
      await this.killProcess(panelId);
      return this.spawnCliProcess(headless);
    }
  }

  async continuePanel(
    panelId: string,
    sessionId: string,
    worktreePath: string,
    prompt: string,
    conversationHistory: ConversationMessage[],
    permissionModeOverride?: PermissionMode,
    model?: string
  ): Promise<void> {
    return await withLock(`claude-continue-${panelId}`, async () => {
      this.assertPanelBelongsToSession('continuePanel', panelId, sessionId);

      // Get the session's permission mode from database
      const dbSession = this.sessionManager.getDbSession(sessionId);
      const permissionModeFromDb = dbSession?.permission_mode;
      const permissionMode = permissionModeOverride ?? permissionModeFromDb;

      // Check if we should skip --resume flag this time (after prompt compaction)
      const skipContinueRaw = dbSession?.skip_continue_next;
      const skipContinue = decodeBoundary(
        skipContinueRaw ?? false,
        boundary.union(boundary.boolean, boundary.literal(0), boundary.literal(1)),
      );
      const shouldSkipContinue = skipContinue === true || skipContinue === 1;

      const useInteractive = this.configManager?.getConfig()?.useInteractiveMode ?? false;

      console.log(`[ClaudeCodeManager] continuePanel called for ${panelId} (session ${sessionId}):`, {
        skip_continue_next_raw: skipContinueRaw,
        shouldSkipContinue,
        permissionMode,
        model,
        useInteractive,
        processRunning: this.processes.has(panelId)
      });

      // INTERACTIVE MODE: If process is still running, send via stdin (no respawn!)
      if (useInteractive && this.processes.has(panelId) && !shouldSkipContinue) {
        console.log(`[ClaudeCodeManager] INTERACTIVE MODE: Process running, sending via stdin for panel ${panelId}`);
        try {
          this.sendInput(panelId, prompt);
          console.log(`[ClaudeCodeManager] Sent prompt via stdin for panel ${panelId} (no respawn needed)`);
          return;
        } catch (error) {
          // stdin write failed - process may have died, fall through to respawn with --resume
          console.error(`[ClaudeCodeManager] stdin write failed for panel ${panelId}: ${error}`);
        }
      }

      // HEADLESS MODE or process not running: Kill and respawn
      if (this.processes.has(panelId)) {
        console.log(`[ClaudeCodeManager] Killing existing process for panel ${panelId} before continuing`);
        await this.killProcess(panelId);
        await new Promise(resolve => setTimeout(resolve, 100));
      }

      if (this.processes.has(panelId)) {
        console.error(`[ClaudeCodeManager] Process ${panelId} still exists after kill attempt, aborting continue`);
        throw new PaneError(
          'CLAUDE_STOP_FAILED',
          `Failed to stop previous panel instance: the Claude Code process for panel ${panelId} is still running. The new message was not sent.`,
          'Stop the session, then send the message again.',
        );
      }

      const options: ClaudeSpawnOptions = { panelId, sessionId, worktreePath, prompt, permissionMode, model };

      if (shouldSkipContinue) {
        // Clear the flag and start a fresh session without --resume
        console.log(`[ClaudeCodeManager] Clearing skip_continue_next flag for session ${sessionId}`);
        this.sessionManager.updateSession(sessionId, { skip_continue_next: false });
        console.log(`[ClaudeCodeManager] Skipping --resume flag for panel ${panelId} due to prompt compaction`);
        return this.spawnCliProcess({ ...options, isResume: false, isInteractive: useInteractive });
      }

      // For continuing a session, we use the --resume flag
      if (useInteractive) {
        // Interactive mode: spawn with --resume, wait for ready, send prompt via stdin
        console.log(`[ClaudeCodeManager] INTERACTIVE MODE: Respawning with --resume for panel ${panelId}`);
        await this.spawnCliProcess({ ...options, isResume: true, isInteractive: true });

        try {
          await this.waitForReady(panelId);
          console.log(`[ClaudeCodeManager] Claude ready after resume, sending prompt via stdin for panel ${panelId}`);
          this.sendInput(panelId, prompt);
        } catch (error) {
          console.error(`[ClaudeCodeManager] Interactive resume failed for panel ${panelId}: ${error}`);
          // Don't retry in headless mode here - the process already has --resume
          throw error;
        }
      } else {
        // Headless mode: spawn with --resume and -p flag
        console.log(`[ClaudeCodeManager] Using --resume flag for panel ${panelId}`);
        return this.spawnCliProcess({ ...options, isResume: true, isInteractive: false });
      }
    });
  }

  async stopPanel(panelId: string): Promise<void> {
    await this.killProcess(panelId);
  }

  /**
   * Send input to a Claude process
   */
  sendInput(panelId: string, input: string): void {
    const claude = this.processes.get(panelId);
    if (!claude) {
      throw new PaneError(
        'CLAUDE_NOT_RUNNING',
        `No Claude Code process found for panel ${panelId}, so the input was not sent.`,
        'Send a new message to start Claude Code for this session.',
      );
    }

    this.logger?.verbose(`[Claude Code] Sending input to panel ${panelId} (session ${claude.options.sessionId})`);
    claude.process.write(input);
  }

  /** When any of this manager's PTYs last printed or exited, in ms since the epoch; 0 when none has. */
  latestOutputAt(): number {
    return this.lastOutputAt;
  }

  /** Each running agent CLI process, with its Pane and tab. */
  getPanelPids(): Array<{ pid: number; sessionId: string; panelId: string }> {
    return [...this.processes.values()].flatMap(claude => (claude.process.pid ? [{ pid: claude.process.pid, sessionId: claude.options.sessionId, panelId: claude.options.panelId }] : []));
  }

  /**
   * Returns a map of sessionId → array of PTY PIDs for that session.
   * Used by archive cleanup and the listening-port monitor.
   */
  getSessionPids(): Map<string, number[]> {
    const result = new Map<string, number[]>();
    for (const { pid, sessionId } of this.getPanelPids()) {
      result.set(sessionId, [...(result.get(sessionId) ?? []), pid]);
    }
    return result;
  }

  /**
   * Kill all Claude processes on shutdown. A process that fails to stop is
   * logged and the rest still stop, so shutdown carries on.
   */
  async killAllProcesses(): Promise<void> {
    const panelIds = Array.from(this.processes.keys());
    this.logger?.info(`[Claude Code] Killing ${panelIds.length} Claude Code panel processes on shutdown`);
    const results = await Promise.allSettled(panelIds.map(panelId => this.killProcess(panelId)));
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger?.error('[Claude Code] Error stopping a Claude Code process on shutdown:', result.reason instanceof Error ? result.reason : undefined);
      }
    }
  }

  /**
   * Clear the Claude availability cache
   */
  clearAvailabilityCache(): void {
    this.availabilityCache = null;
    this.logger?.verbose(`[ClaudeCodeManager] Cleared Claude Code availability cache`);
  }

  /**
   * Re-spawn every live Claude process after a ptyHost `UtilityProcess` restart.
   *
   * Order inside the supervisor (see `ptyHostSupervisor.onHostDown`):
   *   rejectPendingRpcs → keep manager maps → await nextReady → respawnAll
   *
   * The supervisor intentionally does not emit synthetic exits on host crash.
   * A synthetic exit would run this file's `onExit` cleanup and delete the
   * process records we need to snapshot here.
   *
   * Each re-entry goes through `spawnCliProcess`, whose per-panel lock keeps a
   * concurrent user-initiated spawn from racing the restart-driven one.
   */
  async respawnAll(): Promise<void> {
    const entries = Array.from(this.processes.entries());
    if (entries.length === 0) {
      this.logger?.info(`[ptyHost] Claude Code respawnAll: no live panels`);
      return;
    }

    this.logger?.info(`[ptyHost] Claude Code respawnAll: ${entries.length} panels`);

    const results = await Promise.all(entries.map(async ([panelId, claude]) => {
      const snapshot = claude.options;

      // Clear the stale entry so the re-entry's duplicate check doesn't throw.
      this.processes.delete(panelId);

      // Skip panels whose CLI never finished spawning. The pending RPC
      // rejection (`PTY_HOST_RESTARTED`) already propagated the error up to
      // the original caller's `spawnCliProcess` promise, whose error-handler
      // runs its own cleanup. Re-spawning here would duplicate work.
      if (this.isSpawnInProgress(panelId)) {
        this.logger?.warn(`[ptyHost] Claude Code skipping respawn for ${panelId}: spawn in progress at restart`);
        return { panelId, skipped: 'in-progress' as const };
      }

      // Skip non-interactive `-p` spawns. The prompt is not recoverable from
      // panel state alone and re-running the original prompt after a mid-flight
      // crash risks double-executing work the user already saw partially complete.
      if (snapshot.isInteractive !== true) {
        this.logger?.warn(`[ptyHost] Claude Code skipping respawn for ${panelId}: non-interactive -p spawn interrupted`);
        this.emitOutput(panelId, snapshot.sessionId, 'stderr', `\n[Claude Code] ptyHost restarted mid-spawn; non-interactive prompt lost. Start a new message to continue.\n`);
        return { panelId, skipped: 'non-interactive' as const };
      }

      try {
        await this.spawnCliProcess(snapshot);
        return { panelId, skipped: false as const };
      } catch (err) {
        this.logger?.error(`[ptyHost] Claude Code respawn failed for ${panelId}:`, err instanceof Error ? err : undefined);
        return { panelId, skipped: 'error' as const };
      }
    }));

    const respawned = results.filter(r => r.skipped === false).length;
    const skipped = results.length - respawned;
    this.logger?.info(`[ptyHost] Claude Code respawn complete: ${respawned} respawned, ${skipped} skipped`);
  }

  // Spawning

  private async spawnCliProcess(options: ClaudeSpawnOptions): Promise<void> {
    return await withLock(`claude-spawn-${options.panelId}`, async () => {
      const { panelId, sessionId, isResume, permissionMode } = options;

      if (this.processes.has(panelId)) {
        throw new PaneError(
          'CLAUDE_ALREADY_RUNNING',
          `Claude process already running for panel ${panelId}. A second one was not started.`,
          'Wait for the running turn to finish or stop the session, then try again.',
        );
      }

      // A resume needs the id of Claude's own conversation.
      let claudeSessionId: string | undefined;
      if (isResume) {
        claudeSessionId = this.sessionManager.getClaudeSessionId(panelId);

        if (!claudeSessionId) {
          const errMsg = `Cannot resume: no Claude session_id stored for Pane session ${sessionId}`;
          this.logger?.error(`[ClaudeCodeManager] ${errMsg}`);

          this.emitOutput(panelId, sessionId, 'json', {
            type: 'system',
            subtype: 'error',
            timestamp: new Date().toISOString(),
            message: 'Unable to resume Claude conversation',
            details: 'Missing Claude session_id. Please start a new message to begin a fresh conversation.'
          });

          throw new PaneError('CLAUDE_RESUME_ID_MISSING', `${errMsg}. Claude Code was not started.`, 'Start a new message to begin a fresh conversation.');
        }
      }

      // Optional: Test claude in the target directory (skip on Linux for performance)
      if (os.platform() !== 'linux') {
        const customClaudePath = this.configManager?.getConfig()?.claudeExecutablePath;
        const directoryTest = await testClaudeCodeInDirectory(options.worktreePath, customClaudePath);
        if (!directoryTest.success) {
          this.logger?.error(`Claude test failed in directory ${options.worktreePath}: ${directoryTest.error}`);
          if (directoryTest.output) {
            this.logger?.error(`Claude output: ${directoryTest.output}`);
          }
        } else {
          this.logger?.verbose(`Claude works in target directory`);
        }
      } else {
        this.logger?.verbose(`Skipping directory test on Linux for performance`);
      }

      // With permission approval, Claude gets Pane's permission MCP server plus
      // the base project's MCP servers. Without it, only the base project's, so
      // a worktree still reaches the MCP servers configured for its project.
      const mcpConfigPath = this.usesPermissionApproval(permissionMode)
        ? await this.setupPermissionMcpConfig(sessionId)
        : await this.setupBaseProjectMcpConfig(sessionId);

      const args = this.buildCommandArgs(options, mcpConfigPath, claudeSessionId);

      this.emitOutput(panelId, sessionId, 'json', {
        type: 'session_info',
        initial_prompt: options.prompt,
        claude_command: `claude ${args.join(' ')}`,
        worktree_path: options.worktreePath,
        model: options.model || 'default',
        permission_mode: options.permissionMode || 'default',
        timestamp: new Date().toISOString()
      });

      try {
        await this.startProcess(options, args);
      } catch (error) {
        this.logger?.error(`Failed to spawn Claude Code for panel ${panelId} (session ${sessionId})`, error instanceof Error ? error : undefined);
        this.emit('error', { panelId, sessionId, error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    });
  }

  private async startProcess(options: ClaudeSpawnOptions, args: string[]): Promise<void> {
    const { panelId, sessionId, worktreePath } = options;
    this.logger?.verbose(`Spawning Claude Code for panel ${panelId} (session ${sessionId}) in ${worktreePath}`);

    const availability = await this.getCachedAvailability();
    if (!availability.available) {
      this.reportNotAvailable(availability, panelId, sessionId);
      throw new PaneError(
        'CLAUDE_NOT_AVAILABLE',
        `Claude Code CLI not available: ${reasonOf(availability.error)}. The session was not started.`,
        'Install Claude Code and check that `claude --version` runs in your terminal, or set a custom Claude executable path in Pane Settings.',
      );
    }

    this.logger?.verbose(`Claude Code found: ${availability.version || 'version unknown'}`);
    if (availability.path) {
      this.logger?.verbose(`Claude Code executable path: ${availability.path}`);
    }

    // Merge environments: the system's, then the project's variables, then Claude's own.
    const systemEnv = await this.getSystemEnvironment();
    const { panelManager } = await import('../../panelManager');
    const projectEnv = await this.sessionManager.resolveProjectEnv(sessionId, panelManager.getPanel(panelId)?.metadata.teammate ?? null);
    for (const warning of projectEnv.warnings) this.logger?.warn(warning);
    const env: ProcessEnvironment = { ...systemEnv, ...projectEnv.env, MCP_SOCKET_PATH: this.permissionIpcPath || '' };
    const mcpDebug = Boolean(this.configManager?.getConfig()?.verbose);
    if (mcpDebug) {
      env.MCP_DEBUG = '1';
    }

    const claudeCommand = this.getExecutablePath();

    this.logger?.info(`[ClaudeCodeManager] COMMAND: ${claudeCommand} ${args.join(' ')}`);
    this.logger?.info(`[ClaudeCodeManager] Working directory: ${worktreePath}`);
    this.logger?.info(`[ClaudeCodeManager] Environment vars: MCP_SOCKET_PATH${mcpDebug ? ', MCP_DEBUG' : ''}`);

    const wrapped = this.wrapSpawnArgs(claudeCommand, args);
    const ptyProcess = await this.spawnPtyProcess(wrapped.cmd, wrapped.args, worktreePath, env);

    this.processes.set(panelId, { process: ptyProcess, options });
    this.logger?.verbose(`Claude Code process created for panel ${panelId} (session ${sessionId})`);

    this.setupProcessHandlers(ptyProcess, panelId, sessionId);

    this.emit('spawned', { panelId, sessionId });
    this.logger?.info(`Claude Code spawned successfully for panel ${panelId} (session ${sessionId})`);
  }

  private usesPermissionApproval(permissionMode?: PermissionMode): boolean {
    const defaultMode = this.configManager?.getConfig()?.defaultPermissionMode || 'ignore';
    return (permissionMode || defaultMode) === 'approve' && Boolean(this.permissionIpcPath);
  }

  private buildCommandArgs(options: ClaudeSpawnOptions, mcpConfigPath: string | null, claudeSessionId: string | undefined): string[] {
    const { sessionId, prompt, permissionMode, model, isInteractive } = options;

    const args = ['--verbose', '--output-format', 'stream-json'];

    // Add model argument if specified and not 'auto'
    if (model && model !== 'auto') {
      args.push('--model', model);
      this.logger?.verbose(`Using model: ${model}`);
    } else if (model === 'auto') {
      this.logger?.verbose(`Using auto model selection (Claude Code's default)`);
    }

    const approves = this.usesPermissionApproval(permissionMode);
    if (!approves) {
      const mode = permissionMode || this.configManager?.getConfig()?.defaultPermissionMode || 'ignore';
      args.push(...agentPermissionArgs(CLAUDE_AGENT, mode));
      if (mode === 'approve') {
        this.logger?.warn(`Permission approval mode requested but IPC server not available. Using skip permissions mode.`);
      }
    }

    if (claudeSessionId) {
      args.push('--resume', claudeSessionId);
      console.log(`[ClaudeCodeManager] Resuming Claude session ${claudeSessionId} for Pane session ${sessionId}`);
      // If a new prompt is provided, add it (unless interactive mode - then sent via stdin)
      if (prompt && prompt.trim() && !isInteractive) {
        args.push('-p', prompt);
      }
    } else if (!isInteractive) {
      // Initial prompt for a new session. In interactive mode it is sent via stdin after spawn.
      args.push('-p', this.withSystemPromptAppend(prompt, sessionId));
    }

    if (mcpConfigPath) {
      args.push('--mcp-config', mcpConfigPath);

      // The permission flags apply only when the config includes Pane's permission server.
      if (approves) {
        args.push('--permission-prompt-tool', 'mcp__pane-permissions__approve_permission', '--allowedTools', 'mcp__pane-permissions__approve_permission');
      }
    }

    return args;
  }

  /** The prompt for a new conversation: the user's, then the global and project system prompts. */
  private withSystemPromptAppend(prompt: string, sessionId: string): string {
    const systemPromptParts: string[] = [];

    const globalPrompt = this.configManager?.getSystemPromptAppend();
    if (globalPrompt) {
      systemPromptParts.push(globalPrompt);
    }

    const projectId = this.sessionManager.getDbSession(sessionId)?.project_id;
    if (projectId) {
      const project = this.sessionManager.getProjectById(projectId);
      if (project?.system_prompt) {
        systemPromptParts.push(project.system_prompt);
      }
    }

    return [prompt, ...systemPromptParts].join('\n\n');
  }

  private getExecutablePath(): string {
    // Use custom claude path if configured, otherwise find it in PATH
    const claudeCommand = this.configManager?.getConfig()?.claudeExecutablePath;
    if (claudeCommand) {
      this.logger?.info(`[ClaudeManager] Using custom Claude executable path: ${claudeCommand}`);
      return claudeCommand;
    }
    this.logger?.verbose(`[ClaudeManager] No custom Claude path configured, searching in PATH...`);
    const foundPath = findExecutableInPath(CLAUDE_AGENT);
    if (!foundPath) {
      throw new PaneError(
        'CLAUDE_NOT_FOUND',
        'Claude Code CLI not found in PATH. The session was not started.',
        'Please ensure claude is installed and in your PATH, or set a custom Claude executable path in Pane Settings.',
      );
    }
    return foundPath;
  }

  /**
   * On Unix the Bun-compiled Claude binary (v2.1.113+) launches under
   * `sh -c 'exec …'`: the shell resets fd and signal state before Bun loads,
   * which keeps Electron main's libuv fds, V8 inspector sockets, renderer-IPC
   * pipes and (on macOS) Mach exception ports out of Claude's process. Windows
   * stays on the Node.js fallback in `spawnPtyProcess`.
   */
  private wrapSpawnArgs(cmd: string, args: string[]) {
    if (process.platform === 'win32') return { cmd, args };
    const line = [cmd, ...args].map(escapeForBash).join(' ');
    return { cmd: '/bin/sh', args: ['-c', `exec ${line}`] };
  }

  /**
   * Get cached availability result or perform fresh check
   */
  private async getCachedAvailability(): Promise<Availability> {
    if (this.availabilityCache &&
        (Date.now() - this.availabilityCache.timestamp) < AVAILABILITY_CACHE_TTL_MS) {
      this.logger?.verbose(`Using cached Claude Code availability check`);
      return this.availabilityCache.result;
    }

    const result = await testClaudeCodeAvailability();
    this.availabilityCache = { result, timestamp: Date.now() };
    return result;
  }

  /** Tell the session, in its output and its error list, that Claude Code is not installed or not found. */
  private reportNotAvailable(availability: Availability, panelId: string, sessionId: string): void {
    this.logger?.error(`Claude Code not available: ${availability.error}`);
    this.logger?.error(`Current PATH: ${process.env.PATH}`);
    this.logger?.error(`Enhanced PATH searched: ${getShellPath()}`);

    this.emitOutput(panelId, sessionId, 'json', {
      type: 'session',
      data: {
        status: 'error',
        message: 'Claude Code not available',
        details: [
          `Error: ${availability.error}`,
          '',
          'Claude Code is not installed or not found in your PATH.',
          '',
          'Please install Claude Code:',
          '1. Visit: https://docs.anthropic.com/en/docs/claude-code/overview',
          '2. Follow the installation instructions for your platform',
          '3. Verify installation by running "claude --version" in your terminal',
          '',
          'If Claude is installed but not in your PATH:',
          '- Add the Claude installation directory to your PATH environment variable',
          '- Or set a custom Claude executable path in Pane Settings',
          '',
          `Current PATH: ${process.env.PATH}`,
          `Attempted command: claude --version`
        ].join('\n')
      }
    });

    this.sessionManager.addSessionError(
      sessionId,
      'Claude Code not available',
      `${availability.error}\nPlease install Claude Code or verify it is in your PATH.`
    );
  }

  /**
   * Get enhanced system environment with PATH
   * Uses centralized shellPath utility for consistent PATH management
   */
  private async getSystemEnvironment(): Promise<ProcessEnvironment> {
    // Get the enhanced PATH from centralized utility (includes Linux-specific paths)
    const shellPath = getShellPath();

    // Find Node.js and ensure it's in the PATH
    const nodePath = await findNodeExecutable();
    const nodeDir = path.dirname(nodePath);
    const pathSeparator = process.platform === 'win32' ? ';' : ':';

    return {
      ...interactiveTerminalEnv(),
      ...getGitAttributionEnv(this.configManager?.getConfig()),
      PATH: nodeDir + pathSeparator + shellPath
    };
  }

  /**
   * Spawn the PTY, falling back to running the CLI through Node.js. The
   * fallback covers a `claude` that is a Node.js script behind a shebang or an
   * npm bin stub, which some systems cannot execute directly.
   *
   * When the `usePtyHost` setting is on (and a supervisor is live), both
   * attempts go through `spawnViaHost`. The fallback classifier below still
   * runs in main: ptyHost rejects with a `.code`-tagged error (see
   * `PtyHostSpawnError` / `rpc.ts:toError`) and preserves the original message,
   * so the substring checks keep matching. `spawnCliProcess` holds
   * `withLock('claude-spawn-<panelId>')` around this call; on a supervisor
   * restart mid-RPC the `PTY_HOST_RESTARTED` rejection propagates through and
   * the lock releases normally.
   */
  private async spawnPtyProcess(command: string, args: string[], cwd: string, env: ProcessEnvironment): Promise<PtyLike> {
    this.logger?.verbose(`Executing Claude Code command: ${command} ${args.join(' ')}`);
    this.logger?.verbose(`Working directory: ${cwd}`);

    // A missing cwd (e.g. a worktree removed while the session was archived)
    // makes node-pty fail with an opaque spawn error; report it clearly instead.
    if (!fs.existsSync(cwd)) {
      throw new PaneError(
        'CLAUDE_WORKTREE_MISSING',
        `Cannot start Claude Code: working directory does not exist: ${cwd}. Claude Code was not started.`,
        "Restore or recreate the session's worktree and try again.",
      );
    }

    let spawnAttempt = 0;
    let lastError: unknown;

    // On Windows, always use Node.js fallback because:
    // 1. npm bin stubs are shell scripts that node-pty can't execute directly (error 193)
    // 2. Even if we could execute them, they use relative paths that break when cwd differs
    if (os.platform() === 'win32') {
      this.logger?.verbose(`[Claude Code] Windows detected, using Node.js fallback proactively`);
      claudeNeedsNodeFallback = true;
    }

    // Try normal spawn first, then fallback to Node.js invocation if it fails
    while (spawnAttempt < 2) {
      try {
        const startTime = Date.now();

        // On Linux, add a small delay before spawning to avoid resource contention
        if (os.platform() === 'linux' && this.processes.size > 0) {
          await new Promise(resolve => setTimeout(resolve, 500));
        }

        const useHost = (this.configManager?.getUsePtyHost() ?? false) && getPtyHostRuntime() !== null;
        const spawn = (cmd: string, cmdArgs: string[]): PtyLike | Promise<PtyLike> => useHost
          ? this.spawnViaHost(cmd, cmdArgs, cwd, env, 80, 30)
          : pty.spawn(cmd, cmdArgs, { name: 'xterm-color', cols: 80, rows: 30, cwd, env });

        let ptyProcess: PtyLike;
        if (spawnAttempt === 0 && !claudeNeedsNodeFallback) {
          // First attempt: normal spawn
          ptyProcess = await spawn(command, args);
        } else {
          // Second attempt, or a known need for Node.js. `wrapSpawnArgs` ran
          // once before this loop, so this branch works on the pair it was
          // given. Claude v2.1.113+ is a native binary that never needs the
          // fallback; v1.x Node-based Claude still works because sh exec'd the
          // Node wrapper transparently on attempt 1.
          this.logger?.verbose(`[Claude Code] Using Node.js fallback for execution`);

          // For tools installed via npm, the command might be a symlink or stub; find the real script.
          let scriptPath = command;
          try {
            const foundScript = findCliNodeScript(command);
            if (foundScript) {
              scriptPath = foundScript;
              this.logger?.verbose(`[Claude Code] Found script at: ${scriptPath}`);
            }
          } catch {
            this.logger?.verbose(`[Claude Code] Using command directly for Node.js invocation`);
          }

          const nodePath = await findNodeExecutable();
          this.logger?.verbose(`[Claude Code] Using Node.js: ${nodePath}`);

          const nodeArgs = scriptPath === command
            ? [command, ...args] // Command might be a direct script path
            : ['--no-warnings', '--enable-source-maps', scriptPath, ...args]; // Found script path

          ptyProcess = await spawn(nodePath, nodeArgs);
        }

        this.logger?.verbose(`Claude Code process spawned successfully in ${Date.now() - startTime}ms`);
        return ptyProcess;
      } catch (spawnError) {
        lastError = spawnError;
        spawnAttempt++;

        if (spawnAttempt === 1 && !claudeNeedsNodeFallback) {
          const errorMsg = spawnError instanceof Error ? spawnError.message : String(spawnError);
          this.logger?.error(`First Claude Code spawn attempt failed: ${errorMsg}`);

          // Check for typical shebang-related errors or Windows executable format errors
          // Error code 193 on Windows means "not a valid Win32 application" - happens when
          // trying to execute a shell script (like npm bin stubs) directly
          if (errorMsg.includes('No such file or directory') ||
              errorMsg.includes('env: node:') ||
              errorMsg.includes('is not recognized') ||
              errorMsg.includes('ENOENT') ||
              errorMsg.includes('error code: 193') ||
              errorMsg.includes('not a valid Win32 application')) {
            this.logger?.verbose(`Error suggests shebang issue or Windows executable format error, will try Node.js fallback`);
            claudeNeedsNodeFallback = true;
            continue;
          }
        }
        break;
      }
    }

    this.logger?.error(`Failed to spawn Claude Code process after ${spawnAttempt} attempts: ${reasonOf(lastError)}`);
    throw new PaneError(
      'CLAUDE_SPAWN_FAILED',
      `Failed to spawn Claude Code: ${reasonOf(lastError)}. The session was not started.`,
      'Check that `claude --version` runs in your terminal, or set a custom Claude executable path in Pane Settings, then try again.',
    );
  }

  /**
   * Spawn the CLI binary through the ptyHost `UtilityProcess` and return a
   * `PtyLike`-compatible shim. The shim caches `pid` from the spawn response
   * so synchronous `.pid` reads (killProcess, getSessionPids, killProcessTree)
   * remain synchronous.
   *
   * Error mapping: on reject, the supervisor's `RpcDispatcher` converts the
   * host's `PtyHostSpawnError` into an `Error` with the original `message`
   * preserved verbatim AND a `.code` property set to one of
   * `ENOENT | E193 | SHEBANG | OTHER` (see `rpc.ts:toError`). The two-attempt
   * classifier in `spawnPtyProcess` branches on the message substring, so the
   * shebang / ENOENT / Windows-193 checks match either way.
   */
  private async spawnViaHost(
    cmd: string,
    args: string[],
    cwd: string,
    env: ProcessEnvironment,
    cols: number,
    rows: number
  ): Promise<PtyLike> {
    const supervisor = getPtyHostRuntime();
    if (!supervisor) {
      // Guard: caller must have checked already; if we got here without one,
      // surface a classifier-agnostic OTHER to avoid accidental fallback.
      throw new PtyHostUnavailableError('ptyHost supervisor not available');
    }

    const { ptyId, pid } = await supervisor.spawn({
      shell: cmd,
      args,
      cwd,
      cols,
      rows,
      env,
      name: 'xterm-256color',
    });

    const handle = supervisor.getHandle(ptyId);
    if (!handle) {
      // This shouldn't happen: supervisor.spawn() registers the handle before
      // resolving. If it does, treat as OTHER so the fallback path doesn't fire.
      throw new PtyHostUnavailableError(`ptyHost returned ptyId ${ptyId} but no handle`);
    }

    return this.wrapPtyHandle(handle, pid);
  }

  /**
   * Adapt a `PtyHandle` to the `PtyLike` surface this manager uses. It converts
   * `PtyHandle.onExit`'s positional `(exitCode, signal)` shape to the
   * `{exitCode, signal}` object shape `pty.IPty` has.
   */
  private wrapPtyHandle(handle: PtyHandleLike, pid: number): PtyLike {
    return {
      pid,
      write(data: string | Buffer): Promise<void> {
        return handle.write(Buffer.isBuffer(data) ? data.toString('utf8') : data);
      },
      resize(columns: number, rowsValue: number): Promise<void> {
        return handle.resize(columns, rowsValue);
      },
      kill(signal?: string): Promise<void> {
        // SAFETY: PtyLike callers use Node signal names; this adapter merely
        // narrows the legacy string signature for the typed ptyHost handle.
        return handle.kill(signal as NodeJS.Signals | undefined);
      },
      pause(): Promise<void> {
        return handle.pause();
      },
      resume(): Promise<void> {
        return handle.resume();
      },
      onData(listener: (data: string) => void) {
        return handle.onData(listener);
      },
      onExit(listener: (event: { exitCode: number; signal?: number }) => void) {
        // Preserve the raw signal number; SIGSEGV/SIGABRT/SIGBUS detection in
        // `setupProcessHandlers` depends on it.
        return handle.onExit((exitCode, signal) => {
          listener({
            exitCode: (exitCode ?? 0),
            signal: signal ?? undefined,
          });
        });
      },
    };
  }

  /**
   * Whether the Claude process had not finished its interactive-init handshake
   * when the ptyHost restarted. `isCliReady` is persisted on panel state by the
   * spawn flow, so `respawnAll` can read it back here.
   */
  private isSpawnInProgress(panelId: string): boolean {
    // Use synchronous cache-hit path; panelManager.getPanel is sync.
    const { panelManager } = getPanelManagerModule();
    const panel = panelManager.getPanel(panelId);
    if (!panel) return false;
    const cs = decodeBoundary(panel.state.customState ?? {}, boundary.object({
      isCliReady: boundary.optional(boundary.boolean),
      isCliPanel: boundary.optional(boundary.boolean),
    }));
    // Only consider "in progress" if this is a CLI panel but the CLI has not
    // reported ready yet.
    if (cs.isCliPanel === false) return false;
    return cs.isCliReady === false;
  }

  private assertPanelBelongsToSession(caller: string, panelId: string, sessionId: string): void {
    // Virtual session-based panel IDs have no panel record to check.
    if (panelId.startsWith('session-')) return;
    const validation = validatePanelSessionOwnership(panelId, sessionId);
    if (!validation.valid) {
      logValidationFailure(`ClaudeCodeManager.${caller}`, validation);
      throw new PaneError(
        'CLAUDE_PANEL_MISMATCH',
        `Panel validation failed: ${reasonOf(validation.error)}. Claude Code was not started.`,
        'Reopen the session and send the message again.',
      );
    }
    console.log(`[ClaudeCodeManager] Validated panel ${panelId} belongs to session ${sessionId}`);
  }

  // Interactive mode

  /**
   * Wait for Claude to be ready after spawn (init message received)
   */
  private waitForReady(panelId: string): Promise<void> {
    return new Promise((resolve, reject) => {
      // Clear any existing promise for this panel
      const existing = this.readyPromises.get(panelId);
      if (existing) {
        clearTimeout(existing.timeout);
        existing.reject(new PaneError('CLAUDE_INIT_SUPERSEDED', `A newer start for panel ${panelId} replaced this wait for Claude Code to initialize.`, 'No action is needed: the newer start continues.'));
      }

      const timeout = setTimeout(() => {
        this.readyPromises.delete(panelId);
        reject(new PaneError(
          'CLAUDE_INIT_TIMEOUT',
          `Claude init timeout after ${READY_TIMEOUT_MS}ms for panel ${panelId}: Claude Code started but never reported it was ready. The prompt was not sent.`,
          'Send the message again. If it keeps happening, check that `claude --version` runs in your terminal.',
        ));
      }, READY_TIMEOUT_MS);

      this.readyPromises.set(panelId, { resolve, reject, timeout });
      console.log(`[ClaudeCodeManager] Waiting for Claude init message for panel ${panelId}`);
    });
  }

  /** Settle the pending `waitForReady` for a panel: resolved on Claude's init message, rejected with `error` on exit. */
  private settleReadyPromise(panelId: string, error?: Error): void {
    const promise = this.readyPromises.get(panelId);
    if (!promise) return;
    clearTimeout(promise.timeout);
    this.readyPromises.delete(panelId);
    if (error) {
      promise.reject(error);
    } else {
      promise.resolve();
      console.log(`[ClaudeCodeManager] Claude ready for panel ${panelId}`);
    }
  }

  // Output

  private emitOutput(panelId: string, sessionId: string, type: ClaudeOutputEvent['type'], data: JsonValue): void {
    const event: ClaudeOutputEvent = { panelId, sessionId, type, data, timestamp: new Date() };
    this.emit('output', event);
  }

  /** Handle one line of Claude's output: a stream-json message, or plain text when it does not parse. */
  private handleOutputLine(data: string, panelId: string, sessionId: string): void {
    let jsonMessage;
    try {
      jsonMessage = JSON.parse(data.trim());
      this.logger?.verbose(`JSON message from panel ${panelId} (session ${sessionId}): ${JSON.stringify(jsonMessage)}`);

      if (jsonMessage.type === 'system' && jsonMessage.subtype === 'init') {
        // INTERACTIVE MODE: Claude is ready for input
        this.settleReadyPromise(panelId);

        // Note: Claude's session ID is stored automatically via addPanelOutput() in SessionManager
        // when it processes the init message (see sessionManager.ts addPanelOutput)
        if (jsonMessage.session_id) {
          console.log(`[ClaudeCodeManager] Claude session ID detected: ${jsonMessage.session_id} for panel ${panelId}`);
        }

        if (jsonMessage.tools && Array.isArray(jsonMessage.tools)) {
          const hasSlashCommandTool = jsonMessage.tools.includes('SlashCommand');
          console.log(`[slash-debug] SlashCommand tool ${hasSlashCommandTool ? 'IS' : 'IS NOT'} available in this session`);
        }

        if (jsonMessage.slash_commands) {
          const slashCommands = jsonMessage.slash_commands;
          console.log(`[slash-debug] Claude Code initialized with slash commands:`, slashCommands);
          console.log(`[slash-debug] Available commands: ${Array.isArray(slashCommands) ? slashCommands.join(', ') : 'none'}`);
        }
      }

      // INTERACTIVE MODE: Detect response completion (ready for next input)
      if (jsonMessage.type === 'result') {
        this.emit('ready-for-input', { panelId, sessionId });
        console.log(`[ClaudeCodeManager] Response complete (result message) for panel ${panelId}`);
      }

      // Check for SlashCommand tool usage in assistant messages
      if (jsonMessage.type === 'assistant' && jsonMessage.message?.content) {
        const content = jsonMessage.message.content;
        if (Array.isArray(content)) {
          const slashCommandTools = content.filter((item: { type?: string; name?: string; input?: { command?: string } }) =>
            item.type === 'tool_use' && item.name === 'SlashCommand'
          );

          slashCommandTools.forEach((tool: { input?: { command?: string } }) => {
            const command = tool.input?.command || 'unknown';
            console.log(`[slash-debug] Detected SlashCommand in assistant message: ${command}`);
            console.log(`[slash-debug] Full tool data:`, JSON.stringify(tool, null, 2));
          });
        }
      }
    } catch {
      // If not valid JSON, treat as regular output
      this.logger?.verbose(`Raw output from panel ${panelId} (session ${sessionId}): ${data.substring(0, 200)}`);

      // Check if this looks like an error message
      const isError = data.includes('ERROR') ||
                    data.includes('Error:') ||
                    data.includes('error:') ||
                    data.includes('Command failed:') ||
                    data.includes('aborted') ||
                    data.includes('fatal:');

      this.emitOutput(panelId, sessionId, isError ? 'stderr' : 'stdout', data);
      return;
    }

    // Emit JSON message - terminal formatting will be done on the fly
    this.emitOutput(panelId, sessionId, 'json', jsonMessage);
  }

  /**
   * Set up event handlers for a PTY process
   */
  private setupProcessHandlers(ptyProcess: PtyLike, panelId: string, sessionId: string): void {
    let hasReceivedOutput = false;
    let lastOutput = '';
    let buffer = '';

    ptyProcess.onData((data: string) => {
      hasReceivedOutput = true;
      this.lastOutputAt = Date.now();
      const combined = lastOutput + data;
      lastOutput = combined.length > LAST_OUTPUT_TAIL_BYTES
        ? combined.slice(-LAST_OUTPUT_TAIL_BYTES)
        : combined;
      buffer += data;

      // Process complete lines
      const lines = buffer.split('\n');
      buffer = lines.pop() || ''; // Keep incomplete line in buffer

      for (const line of lines) {
        if (line.trim()) {
          this.handleOutputLine(line + '\n', panelId, sessionId);
        }
      }
    });

    ptyProcess.onExit(async ({ exitCode, signal }) => {
      // An exit counts as output: a server it ran may have stopped listening.
      this.lastOutputAt = Date.now();
      // Check for and kill any child processes
      const pid = ptyProcess.pid;
      if (pid) {
        const descendantPids = this.getAllDescendantPids(pid);
        if (descendantPids.length > 0) {
          const killedProcesses = await this.getProcessInfo(descendantPids);
          this.logger?.info(`[Claude Code] Found ${descendantPids.length} orphaned child processes after Claude Code exit for session ${sessionId}`);

          await this.killProcessTree(pid, panelId, sessionId);

          const processReport = killedProcesses.map(p => `${p.name || 'unknown'}(${p.pid})`).join(', ');
          this.emitOutput(panelId, sessionId, 'stdout', `\n[Process Cleanup] Terminated ${killedProcesses.length} orphaned child process${killedProcesses.length > 1 ? 'es' : ''} after Claude Code exit: ${processReport}\n`);
        }
      }

      // Process any remaining data in the buffer
      if (buffer.trim()) {
        this.handleOutputLine(buffer, panelId, sessionId);
      }

      // Detect crash signals (SIGSEGV=11, SIGABRT=6, SIGBUS=7)
      if (signal && [6, 7, 11].includes(signal)) {
        const signalName = signal === 6 ? 'SIGABRT' : signal === 7 ? 'SIGBUS' : 'SIGSEGV';
        this.logger?.error(`Claude Code process crashed with ${signalName} for session ${sessionId} (panel ${panelId})`);
        this.emitOutput(panelId, sessionId, 'stderr', `\n[Process Crash] Claude Code was terminated by ${signalName}. Your system may be under memory pressure — check RAM usage.\n`);
      }

      if (exitCode !== 0) {
        this.logger?.error(`Claude Code process failed for session ${sessionId}. Exit code: ${exitCode}, Signal: ${signal}`);
        this.emitOutput(panelId, sessionId, 'json', hasReceivedOutput
          ? this.runtimeFailureMessage(exitCode, lastOutput)
          : this.startupFailureMessage(exitCode, signal));
      } else {
        this.logger?.info(`Claude Code process exited normally for panel ${panelId} (session ${sessionId})`);
      }

      await this.cleanupSessionResources(sessionId);

      // A start still waiting for Claude's init message will never get it.
      this.settleReadyPromise(panelId, new PaneError(
        'CLAUDE_EXITED_BEFORE_READY',
        `Process exited with code ${exitCode ?? 0} before Claude Code reported it was ready. The prompt was not sent.`,
        'Send the message again.',
      ));
      if (exitCode) {
        console.warn(`[ClaudeCodeManager] Process ${panelId} exited with code ${exitCode}`);
      } else {
        console.log(`[ClaudeCodeManager] Process ${panelId} exited normally`);
      }

      this.emit('exit', {
        panelId,
        sessionId,
        exitCode,
        signal: signal ?? null
      });
      this.processes.delete(panelId);
    });
  }

  private startupFailureMessage(exitCode: number | null, signal: number | undefined) {
    this.logger?.error(`No output received from Claude Code. This might indicate a startup failure.`);

    return {
      type: 'session',
      data: {
        status: 'error',
        message: `Claude Code failed to start (exit code: ${exitCode})`,
        details: [
          `This usually means Claude Code is not installed properly or not found in your PATH.`,
          '',
          'Please ensure:',
          `1. Claude Code is installed`,
          `2. The "Claude Code" command is available in your terminal`,
          '3. Your PATH environment variable includes the installation directory',
          '',
          `Exit code: ${exitCode}${signal ? `, Signal: ${signal}` : ''}`,
          '',
          'You can also set a custom executable path in the Settings.'
        ].join('\n')
      }
    };
  }

  private runtimeFailureMessage(exitCode: number | null, lastOutput: string) {
    this.logger?.error(`Last output from Claude Code: ${lastOutput.slice(-500)}`);

    return {
      type: 'session',
      data: {
        status: 'error',
        message: `Claude Code exited with error (exit code: ${exitCode})`,
        details: lastOutput.length > 0 ? `Last output:\n${lastOutput.slice(-500)}` : 'No additional details available'
      }
    };
  }

  // Stopping

  /**
   * Kill a Claude process and clean up resources
   */
  private async killProcess(panelId: string): Promise<void> {
    const claude = this.processes.get(panelId);
    if (!claude) {
      return;
    }

    const { sessionId } = claude.options;
    const pid = claude.process.pid;

    // Get all child processes before killing
    let killedProcesses: { pid: number; name?: string }[] = [];
    if (pid) {
      const descendantPids = this.getAllDescendantPids(pid);
      if (descendantPids.length > 0) {
        killedProcesses = await this.getProcessInfo(descendantPids);
        this.logger?.info(`[Claude Code] Found ${descendantPids.length} child processes started by Claude Code for session ${sessionId}`);
      }
    }

    await this.cleanupSessionResources(sessionId);

    // Kill the process and all its children
    if (pid) {
      const success = await this.killProcessTree(pid, panelId, sessionId);

      // Report what processes were killed
      if (killedProcesses.length > 0) {
        const processReport = killedProcesses.map(p => `${p.name || 'unknown'}(${p.pid})`).join(', ');
        this.emitOutput(panelId, sessionId, 'stdout', `\n[Process Cleanup] Terminated ${killedProcesses.length} child process${killedProcesses.length > 1 ? 'es' : ''} started by Claude Code: ${processReport}\n`);
      }

      if (!success) {
        this.logger?.error(`Failed to cleanly terminate all child processes for Claude Code panel ${panelId} (session ${sessionId})`);
      }
    } else {
      // Fallback to simple kill if no PID
      claude.process.kill();
    }

    this.processes.delete(panelId);
  }

  /** Clear the session's pending permission requests and delete its temporary MCP files. */
  private async cleanupSessionResources(sessionId: string): Promise<void> {
    PermissionManager.getInstance().clearPendingRequests(sessionId);

    // A project's own .mcp.json is never stored here, so it is never deleted.
    const files: Array<[key: string, label: string]> = [
      [`mcp_config_${sessionId}`, 'config file'],
      [`mcp_base_config_${sessionId}`, 'base project config file'],
      [`mcp_script_${sessionId}`, 'script file'],
    ];
    for (const [key, label] of files) {
      const filePath = mcpStorage[key];
      if (!filePath || !fs.existsSync(filePath)) continue;
      setTimeout(() => {
        try {
          if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
            this.logger?.verbose(`[MCP] Cleaned up ${label}: ${filePath}`);
          }
          delete mcpStorage[key];
        } catch (error) {
          this.logger?.error(`Failed to delete MCP ${label}:`, error instanceof Error ? error : undefined);
        }
      }, 5000); // 5 second delay
    }
  }

  /**
   * Get all descendant PIDs of a parent process recursively
   */
  private getAllDescendantPids(parentPid: number): number[] {
    const descendants: number[] = [];
    const platform = os.platform();

    try {
      if (platform === 'win32') {
        const result = execSync(
          `wmic process where (ParentProcessId=${parentPid}) get ProcessId`,
          { encoding: 'utf8', windowsHide: true }
        );

        const lines = result.split('\n').filter((line: string) => line.trim());
        for (let i = 1; i < lines.length; i++) {
          const pid = parseInt(lines[i].trim());
          if (!isNaN(pid) && pid !== parentPid) {
            descendants.push(pid);
            descendants.push(...this.getAllDescendantPids(pid));
          }
        }
      } else {
        const result = execSync(
          `ps -o pid= --ppid ${parentPid} 2>/dev/null || true`,
          { encoding: 'utf8' }
        );

        const pids = result.split('\n')
          .map((line: string) => parseInt(line.trim()))
          .filter((pid: number) => !isNaN(pid) && pid !== parentPid);

        for (const pid of pids) {
          descendants.push(pid);
          descendants.push(...this.getAllDescendantPids(pid));
        }
      }
    } catch (error) {
      this.logger?.warn(`Error getting descendant PIDs for ${parentPid}:`, error instanceof Error ? error : new Error(String(error)));
    }

    return [...new Set(descendants)];
  }

  /**
   * Get process information for a list of PIDs
   */
  private async getProcessInfo(pids: number[]): Promise<{ pid: number; name?: string }[]> {
    const processInfo: { pid: number; name?: string }[] = [];
    const platform = os.platform();

    for (const pid of pids) {
      try {
        let name: string | undefined;

        if (platform === 'win32') {
          const result = execSync(
            `wmic process where ProcessId=${pid} get Name`,
            { encoding: 'utf8', windowsHide: true }
          );
          const lines = result.split('\n').filter((line: string) => line.trim());
          if (lines.length > 1) {
            name = lines[1].trim();
          }
        } else {
          const result = execSync(
            `ps -p ${pid} -o comm= 2>/dev/null || true`,
            { encoding: 'utf8' }
          );
          name = result.trim();
        }

        processInfo.push({ pid, name: name || 'unknown' });
      } catch {
        processInfo.push({ pid, name: 'unknown' });
      }
    }

    return processInfo;
  }

  /**
   * Kill a process and all its descendants
   */
  private async killProcessTree(pid: number, panelId: string, sessionId: string): Promise<boolean> {
    const platform = os.platform();

    const descendantPids = this.getAllDescendantPids(pid);
    this.logger?.info(`[Claude Code] Found ${descendantPids.length} descendant processes for PID ${pid} in session ${sessionId}`);

    let success = true;

    try {
      if (platform === 'win32') {
        try {
          await execAsync(`taskkill /F /T /PID ${pid}`, { windowsHide: true });
          this.logger?.verbose(`[Claude Code] Successfully killed Windows process tree ${pid}`);
        } catch (error) {
          this.logger?.warn(`[Claude Code] Error killing Windows process tree: ${error instanceof Error ? error : new Error(String(error))}`);
          for (const childPid of descendantPids) {
            try {
              await execAsync(`taskkill /F /PID ${childPid}`, { windowsHide: true });
            } catch {
              // Process might already be dead
            }
          }
        }
      } else {
        // Unix-like systems
        try {
          process.kill(pid, 'SIGTERM');
        } catch (error) {
          this.logger?.warn(`[Claude Code] SIGTERM failed:`, error instanceof Error ? error : new Error(String(error)));
        }

        // Kill the entire process group
        try {
          await execAsync(`kill -TERM -${pid}`);
        } catch (error) {
          this.logger?.warn(`[Claude Code] Error sending SIGTERM to process group: ${error}`);
        }

        // Give processes a chance to clean up gracefully
        await new Promise(resolve => setTimeout(resolve, 200));

        // Force kill
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Process might already be dead
        }

        try {
          await execAsync(`kill -9 -${pid}`);
        } catch (error) {
          this.logger?.warn(`[Claude Code] Error sending SIGKILL to process group: ${error}`);
        }

        // Kill all known descendants individually
        for (const childPid of descendantPids) {
          try {
            await execAsync(`kill -9 ${childPid}`);
            this.logger?.verbose(`[Claude Code] Killed descendant process ${childPid}`);
          } catch {
            this.logger?.verbose(`[Claude Code] Process ${childPid} already terminated`);
          }
        }

        // Final cleanup attempt
        try {
          await execAsync(`pkill -9 -P ${pid}`);
        } catch {
          // Ignore errors - processes might already be dead
        }
      }

      // Verify all processes are actually dead
      await new Promise(resolve => setTimeout(resolve, 500));
      const remainingPids = this.getAllDescendantPids(pid);

      if (remainingPids.length > 0) {
        this.logger?.error(`[Claude Code] WARNING: ${remainingPids.length} zombie processes remain: ${remainingPids.join(', ')}`);
        success = false;

        const remainingProcesses = await this.getProcessInfo(remainingPids);
        const processReport = remainingProcesses.map(p => `${p.name || 'unknown'}(${p.pid})`).join(', ');

        this.emitOutput(panelId, sessionId, 'stderr', `\n[WARNING] Failed to terminate ${remainingPids.length} child process${remainingPids.length > 1 ? 'es' : ''}: ${processReport}\nPlease manually kill these processes.\n`);
      }
    } catch (error) {
      this.logger?.error(`[Claude Code] Error in killProcessTree:`, error instanceof Error ? error : new Error(String(error)));
      success = false;
    }

    // Always try to kill via pty interface as final fallback
    try {
      this.processes.get(panelId)?.process.kill();
    } catch {
      // Process might already be dead
    }

    return success;
  }

  // MCP configuration

  /**
   * Get MCP servers configured for the base project.
   * Claude Code stores project-specific MCP config in ~/.claude.json under projects[path].mcpServers
   * and project-level config in .mcp.json files.
   *
   * When running in a worktree, Claude doesn't see MCP servers from the base project
   * because it uses the worktree path as the project key.
   */
  private getBaseProjectMcpServers(sessionId: string): BaseProjectMcpServers {
    const result: BaseProjectMcpServers = { mcpServers: {} };

    try {
      // Get the session to find the project
      const dbSession = this.sessionManager.getDbSession(sessionId);
      if (!dbSession?.project_id) {
        return result;
      }

      const project = this.sessionManager.getProjectById(dbSession.project_id);
      if (!project?.path) {
        return result;
      }

      const baseProjectPath = project.path;
      const resolver = new PathResolver(project);
      this.logger?.verbose(`[MCP] Looking for base project MCP servers at: ${baseProjectPath}`);

      // Check for .mcp.json in the base project directory
      const mcpJsonPath = resolver.join(baseProjectPath, '.mcp.json');
      const mcpJsonFsPath = resolver.toFileSystem(mcpJsonPath);
      if (fs.existsSync(mcpJsonFsPath)) {
        this.logger?.verbose(`[MCP] Found .mcp.json at: ${mcpJsonPath}`);
        result.mcpJsonPath = mcpJsonPath;

        // Also parse it to merge with other servers
        try {
          const mcpJsonContent = fs.readFileSync(mcpJsonFsPath, 'utf8');
          const mcpJson = decodeBoundary(JSON.parse(mcpJsonContent), boundary.object({
            mcpServers: boundary.optional(boundary.jsonObject),
          }));
          if (mcpJson.mcpServers) {
            Object.assign(result.mcpServers, mcpJson.mcpServers);
          }
        } catch (parseError) {
          this.logger?.warn(`[MCP] Failed to parse .mcp.json: ${parseError}`);
        }
      }

      // Read ~/.claude.json to get project-specific MCP servers
      const claudeConfigPath = path.join(os.homedir(), '.claude.json');
      if (fs.existsSync(claudeConfigPath)) {
        try {
          const claudeConfig = fs.readFileSync(claudeConfigPath, 'utf8');
          const config = decodeBoundary(JSON.parse(claudeConfig), boundary.object({
            projects: boundary.optional(boundary.jsonObject),
            mcpServers: boundary.optional(boundary.jsonObject),
          }));

          // Get project-specific MCP servers
          const projectConfig = config.projects?.[baseProjectPath]
            ? decodeBoundary(config.projects[baseProjectPath], boundary.object({
              mcpServers: boundary.optional(boundary.jsonObject),
            }))
            : undefined;
          if (projectConfig?.mcpServers && Object.keys(projectConfig.mcpServers).length > 0) {
            this.logger?.verbose(`[MCP] Found ${Object.keys(projectConfig.mcpServers).length} project-specific MCP servers in ~/.claude.json`);
            Object.assign(result.mcpServers, projectConfig.mcpServers);
          }

          // Also include global MCP servers (these apply to all projects)
          if (config.mcpServers && Object.keys(config.mcpServers).length > 0) {
            this.logger?.verbose(`[MCP] Found ${Object.keys(config.mcpServers).length} global MCP servers in ~/.claude.json`);
            // Global servers have lower priority, so only add if not already present
            for (const [name, serverConfig] of Object.entries(config.mcpServers)) {
              if (!result.mcpServers[name]) {
                result.mcpServers[name] = serverConfig;
              }
            }
          }
        } catch (parseError) {
          this.logger?.warn(`[MCP] Failed to parse ~/.claude.json: ${parseError}`);
        }
      }

      const serverCount = Object.keys(result.mcpServers).length;
      if (serverCount > 0) {
        this.logger?.info(`[MCP] Found ${serverCount} MCP servers from base project: ${Object.keys(result.mcpServers).join(', ')}`);
      }

    } catch (error) {
      this.logger?.warn(`[MCP] Error getting base project MCP servers: ${error}`);
    }

    return result;
  }

  /**
   * Write the MCP config for permission approval: Pane's permission server plus
   * the base project's MCP servers. Returns the config file's path.
   */
  private async setupPermissionMcpConfig(sessionId: string): Promise<string> {
    const next = 'Send the message again. To start without approval prompts, set the session\'s permission mode to "ignore".';
    const failed = (message: string) => new PaneError('CLAUDE_MCP_SETUP_FAILED', `${message}. Claude Code was not started.`, next);

    let mcpBridgePath = app.isPackaged
      ? path.join(__dirname, 'mcpPermissionBridgeStandalone.js')
      : path.join(__dirname, 'mcpPermissionBridge.js');

    // Use a directory without spaces for better compatibility
    let tempDir: string;
    try {
      tempDir = getAppDirectory();

      // Ensure the directory exists
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
        this.logger?.verbose(`[MCP] Created MCP temp directory: ${tempDir}`);
      }

      // Test write access
      const testFile = path.join(tempDir, '.test');
      fs.writeFileSync(testFile, 'test');
      fs.unlinkSync(testFile);
    } catch (error) {
      this.logger?.error(`[MCP] Failed to create/access home directory, falling back to system temp: ${error}`);
      tempDir = os.tmpdir();
    }

    // Handle ASAR packaging - copy the script to temp directory since it can't be executed from ASAR
    if (mcpBridgePath.includes('.asar')) {
      this.logger?.verbose(`[MCP] Detected ASAR packaging, extracting script`);

      let scriptContent: string;
      try {
        scriptContent = fs.readFileSync(mcpBridgePath, 'utf8');
      } catch (error) {
        this.logger?.error(`[MCP] Failed to read script from ASAR: ${error}`);
        throw failed(`Failed to read MCP bridge script from ASAR: ${reasonOf(error)}`);
      }

      const tempScriptPath = path.join(tempDir, `mcpPermissionBridge-${sessionId}.js`);
      try {
        fs.writeFileSync(tempScriptPath, scriptContent);
        fs.chmodSync(tempScriptPath, 0o755);

        fs.statSync(tempScriptPath);
        this.logger?.verbose(`[MCP] Script extracted to: ${tempScriptPath}`);

        mcpBridgePath = tempScriptPath;
      } catch (error) {
        this.logger?.error(`[MCP] Failed to write script to temp directory: ${error}`);
        throw failed(`Failed to extract MCP bridge script: ${reasonOf(error)}`);
      }
    } else {
      // Verify the MCP bridge file exists
      if (!fs.existsSync(mcpBridgePath)) {
        this.logger?.error(`MCP permission bridge not found at: ${mcpBridgePath}`);
        throw failed(`MCP permission bridge file not found. Expected at: ${mcpBridgePath}`);
      }
    }

    const mcpConfigPath = path.join(tempDir, `pane-mcp-${sessionId}.json`);

    // Try to find node executable
    let nodePath = 'node';
    try {
      const nodeInPath = findExecutableInPath('node');
      if (nodeInPath) {
        nodePath = nodeInPath;
      } else {
        // When running from .dmg, try common node locations
        const commonNodePaths = [
          '/usr/local/bin/node',
          '/opt/homebrew/bin/node',
          '/usr/bin/node',
          '/System/Library/Frameworks/JavaScriptCore.framework/Versions/Current/Helpers/jsc',
          process.execPath
        ];

        for (const tryPath of commonNodePaths) {
          if (fs.existsSync(tryPath)) {
            nodePath = tryPath;
            break;
          }
        }

        if (nodePath === 'node' && app.isPackaged) {
          nodePath = process.execPath;
        }
      }
    } catch (e) {
      this.logger?.warn(`[MCP] Could not find node in PATH: ${e}`);
      if (app.isPackaged) {
        nodePath = process.execPath;
      }
    }

    // Test if the selected node path actually works
    try {
      execSync(`"${nodePath}" --version`, { encoding: 'utf8' });
    } catch (e) {
      this.logger?.error(`[MCP] Node executable test failed: ${e}`);
    }

    // Set up MCP command and args
    let mcpCommand: string = nodePath;
    let mcpArgs: string[] = [mcpBridgePath, sessionId, this.permissionIpcPath!];

    if (nodePath === process.execPath && app.isPackaged) {
      // First, try to find any available node
      const alternateNode = ['/usr/local/bin/node', '/opt/homebrew/bin/node', '/usr/bin/node'].find(altNode => fs.existsSync(altNode));
      if (alternateNode) {
        mcpCommand = alternateNode;
      } else {
        mcpArgs = ['--require', mcpBridgePath, '--', sessionId, this.permissionIpcPath!];
      }
    }

    // Start with base project MCP servers
    const baseProjectMcp = this.getBaseProjectMcpServers(sessionId);
    const mcpConfig = {
      "mcpServers": {
        // Include base project MCP servers first
        ...baseProjectMcp.mcpServers,
        // Pane's permission server takes precedence (added last)
        "pane-permissions": {
          "command": mcpCommand,
          "args": mcpArgs
        }
      }
    } satisfies { mcpServers: JsonObject };

    if (Object.keys(baseProjectMcp.mcpServers).length > 0) {
      this.logger?.info(`[MCP] Merged ${Object.keys(baseProjectMcp.mcpServers).length} base project MCP servers into config`);
    }

    this.logger?.verbose(`[MCP] Creating MCP config at: ${mcpConfigPath}`);

    try {
      fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2));

      if (fs.existsSync(mcpConfigPath)) {
        fs.chmodSync(mcpConfigPath, 0o644);
      } else {
        throw new Error('MCP config file was not created');
      }
    } catch (error) {
      this.logger?.error(`[MCP] Failed to create MCP config file: ${error}`);
      throw failed(`Failed to create MCP config: ${reasonOf(error)}`);
    }

    // Test if the MCP bridge script can be executed
    try {
      const testCmd = `"${nodePath}" "${mcpBridgePath}" --version`;
      execSync(testCmd, { encoding: 'utf8', timeout: 2000 });
    } catch (testError) {
      if (String(testError).includes('EACCES')) {
        this.logger?.error(`[MCP] Permission denied executing MCP bridge script`);
        throw failed('MCP bridge script is not executable');
      }
    }

    // Store config path and temp script path for cleanup
    mcpStorage[`mcp_config_${sessionId}`] = mcpConfigPath;
    if (mcpBridgePath.includes(tempDir)) {
      mcpStorage[`mcp_script_${sessionId}`] = mcpBridgePath;
    }

    // Add a small delay to ensure file is fully written and accessible
    await new Promise(resolve => setTimeout(resolve, 100));

    // Final check that config file still exists
    if (!fs.existsSync(mcpConfigPath)) {
      throw failed(`MCP config file disappeared after creation: ${mcpConfigPath}`);
    }

    this.logger?.verbose(`[MCP] MCP configuration complete. Config path: ${mcpConfigPath}`);
    return mcpConfigPath;
  }

  /**
   * Set up MCP configuration for base project servers only (without Pane permission server).
   * Used when permission mode is not 'approve' but we still need to pass base project MCP.
   */
  private async setupBaseProjectMcpConfig(sessionId: string): Promise<string | null> {
    const baseProjectMcp = this.getBaseProjectMcpServers(sessionId);

    // If there's a .mcp.json file in the base project, we can pass it directly
    // This is the most reliable way since Claude will parse it correctly
    if (baseProjectMcp.mcpJsonPath) {
      this.logger?.info(`[MCP] Passing base project .mcp.json: ${baseProjectMcp.mcpJsonPath}`);
      return baseProjectMcp.mcpJsonPath;
    }

    // If there are servers from ~/.claude.json, create a temp config file
    if (Object.keys(baseProjectMcp.mcpServers).length > 0) {
      const tempDir = getAppDirectory();
      if (!fs.existsSync(tempDir)) {
        fs.mkdirSync(tempDir, { recursive: true });
      }

      const mcpConfigPath = path.join(tempDir, `pane-base-mcp-${sessionId}.json`);
      const mcpConfig = { mcpServers: baseProjectMcp.mcpServers };

      try {
        fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2));
        fs.chmodSync(mcpConfigPath, 0o644);
        this.logger?.info(`[MCP] Created base project MCP config with ${Object.keys(baseProjectMcp.mcpServers).length} servers: ${mcpConfigPath}`);

        // Store for cleanup
        mcpStorage[`mcp_base_config_${sessionId}`] = mcpConfigPath;

        return mcpConfigPath;
      } catch (error) {
        this.logger?.error(`[MCP] Failed to create base project MCP config: ${error}`);
        return null;
      }
    }

    return null;
  }
}
