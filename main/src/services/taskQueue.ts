import type Bull from 'bull';
import { createRequire } from 'node:module';
import { getPaneEventSink, getRuntimeConfigManager } from '../core/runtime';
import { SimpleQueue } from './simpleTaskQueue';
import type { Session } from '../types/session';
import { SessionManager } from './sessionManager';
import type { WorktreeManager } from './worktreeManager';
import { WorktreeNameGenerator } from './worktreeNameGenerator';
import type { AbstractCliManager } from './panels/cli/AbstractCliManager';
import type { GitDiffManager } from './gitDiffManager';
import type { ExecutionTracker } from './executionTracker';
import { formatForDisplay } from '../utils/timestampUtils';
import * as os from 'os';
import * as fs from 'fs';
import { panelManager } from './panelManager';
import { PathResolver } from '../utils/pathResolver';
import type { Project } from '../database/models';
import { worktreeFileSyncService, type WorktreeFileSyncFailure } from './worktreeFileSyncService';
import { terminalPanelManager } from './terminalPanelManager';
import { detectProjectConfig } from './projectConfigDetector';
import { emitFolderCreatedEvent } from './folderEvents';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { withLock } from '../utils/mutex';
import { PaneError } from '../../../shared/paneError';
import type { RunpanePaneBase } from '../../../shared/types/runpaneOrchestration';
import { COMMAND_OUTPUT_LIMIT } from '../utils/commandExecutor';

const loadQueueDependency = createRequire(__filename);

/** Worktree folder and default branch names stay this short: a file name holds 255 bytes, and Git adds `.lock` and Pane adds `-N`. */
const MAX_WORKTREE_NAME_LENGTH = 100;

/** A worktree name of at most MAX_WORKTREE_NAME_LENGTH characters, cut after a whole word when that keeps at least half of it. */
function fitWorktreeName(name: string): string {
  if (name.length <= MAX_WORKTREE_NAME_LENGTH) return name;
  const cut = name.slice(0, MAX_WORKTREE_NAME_LENGTH + 1);
  const lastBreak = cut.lastIndexOf('-');
  return (lastBreak >= MAX_WORKTREE_NAME_LENGTH / 2 ? cut.slice(0, lastBreak) : cut.slice(0, MAX_WORKTREE_NAME_LENGTH)).replace(/-+$/, '');
}

interface TaskQueueOptions {
  sessionManager: SessionManager;
  worktreeManager: WorktreeManager;
  claudeCodeManager: AbstractCliManager;
  gitDiffManager: GitDiffManager;
  executionTracker: ExecutionTracker;
  worktreeNameGenerator: WorktreeNameGenerator;
  useSimpleQueue?: boolean;
}

interface CreateSessionJob {
  prompt: string;
  worktreeTemplate: string;
  index?: number;
  permissionMode?: 'approve' | 'ignore';
  projectId?: number;
  folderId?: string;
  isMainRepo?: boolean;
  baseBranch?: string;
  /** Exact new branch for the worktree; defaults to the (sanitized, uniquified) worktree name. */
  branchName?: string;
  toolType?: 'claude' | 'none';
  startPinned?: boolean;
  activateOnCreate?: boolean;
  clientRequestId?: string;
}

export interface SessionCreationJob {
  id: string | number;
  data: CreateSessionJob;
  status?: string;
  result?: CreateSessionQueueResult;
  error?: Error;
  finished?: () => Promise<CreateSessionQueueResult>;
}

interface SessionCreationQueue {
  add(data: CreateSessionJob): Promise<SessionCreationJob>;
  process(concurrency: number, processor: (job: SessionCreationJob) => Promise<CreateSessionQueueResult>): void;
  on(event: 'active' | 'waiting', listener: (job: SessionCreationJob) => void): this;
  on(event: 'completed', listener: (job: SessionCreationJob, result: CreateSessionQueueResult) => void): this;
  on(event: 'failed', listener: (job: SessionCreationJob, error: Error) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  removeListener(event: 'completed', listener: (job: SessionCreationJob, result: CreateSessionQueueResult) => void): this;
  removeListener(event: 'failed', listener: (job: SessionCreationJob, error: Error) => void): this;
  close(): Promise<void>;
}

interface ContinueSessionJob {
  sessionId: string;
  prompt: string;
}

/** Setup slots across the app; each runs file sync, a dependency install, and a build script. */
const MAX_CONCURRENT_SETUPS = 2;
/** A hung install must not hold a setup slot forever. */
const INSTALL_TIMEOUT_MS = 20 * 60_000;

type ProjectContext = NonNullable<ReturnType<SessionManager['getProjectContextByProjectId']>>;

/** Tells the person why a new worktree starts without the main checkout's node_modules. */
function describeSkippedNodeModulesCopy(installCommand: string): string {
  const packageManager = installCommand.split(' ')[0];
  return `Not copying node_modules: ${packageManager} links it from its store during install`;
}

/** Tells the person why node_modules was copied although the project's package manager could have linked it. */
export function describeInstallProgramNotRun(program: string, distribution: string | undefined): string[] {
  if (!distribution) return [`${program} did not run, so node_modules was copied. Check that ${program} is installed and on the PATH`];
  return [
    `${program} did not run in the shell Pane uses for commands in ${distribution}, so node_modules was copied`,
    `That shell does not read your profile, so ${program} installed with nvm, fnm, Volta or in ~/.local/bin is not found there. Install Node and ${program} for the whole system (for example in /usr/local/bin): sudo corepack enable, or sudo npm i -g ${program}`,
  ];
}

/**
 * pnpm exits with ERR_PNPM_IGNORED_BUILDS when dependencies have build scripts nobody approved.
 * Returns the lines that say which packages and how to approve them, or null for another failure.
 */
export function ignoredBuildsLines(output: string): string[] | null {
  if (!output.includes('ERR_PNPM_IGNORED_BUILDS')) return null;
  // The names end at the sentence that follows them: `Ignored build scripts: esbuild@0.21.5, sharp. Run "pnpm approve-builds" ...`.
  const listed = /Ignored build scripts:(.*)/.exec(output)?.[1] ?? '';
  const names = listed
    .split(/[,\s]+/)
    .map(entry => entry.replace(/\.$/, '').replace(/(?!^)@[^@/]*$/, ''))
    .filter(entry => /^(@[\w.-]+\/)?[\w.-]+$/.test(entry));
  const cut = names.indexOf('Run');
  const packages = [...new Set(cut === -1 ? names : names.slice(0, cut))];
  const which = packages.length > 0 ? packages.join(', ') : 'some packages';
  return [
    `Dependency install failed: pnpm did not run the build scripts of ${which}, because nobody has approved them (ERR_PNPM_IGNORED_BUILDS)`,
    `To approve them, run pnpm approve-builds in a terminal, or list them in pnpm-workspace.yaml under allowBuilds (onlyBuiltDependencies in pnpm 10), then run pnpm install`,
  ];
}

/** One line summarizing worktree file sync failures, or null when nothing failed. */
function describeFileSyncFailures(failures: WorktreeFileSyncFailure[]): string | null {
  if (failures.length === 0) return null;
  const first = failures[0];
  const reason = firstLine(first.reason).slice(0, 120);
  const rest = failures.length > 1 ? `; ${failures.length - 1} more failed` : '';
  return `file sync: failed to copy ${firstLine(first.path)} (${reason})${rest}`;
}

function firstLine(text: string): string {
  return text.split('\n')[0].trim();
}

/** The line of install output that names the failure, without tree-drawing characters. */
function installFailureLine(output: string): string | undefined {
  const lines = output.split('\n').map(line => line.replace(/^[^A-Za-z0-9]+/, '').trim()).filter(Boolean);
  return lines.find(line => /ERR_|error|failed|not found/i.test(line)) ?? lines.at(-1);
}

export function queuedSetupMessage(position: number): string {
  return `Queued for setup: ${ordinal(position)} in line; setup starts when an earlier Pane finishes`;
}

function ordinal(position: number): string {
  const lastTwo = position % 100;
  const last = position % 10;
  const suffix = (lastTwo >= 11 && lastTwo <= 13) || last > 3 ? 'th' : ['th', 'st', 'nd', 'rd'][last];
  return `${position}${suffix}`;
}

interface SendInputJob {
  sessionId: string;
  input: string;
}

export interface CreateSessionQueueResult {
  sessionId: string;
  /** Set for a Pane with its own worktree: the base it started from. */
  base?: RunpanePaneBase;
}

const createSessionQueueResultSchema = boundary.object({
  sessionId: boundary.string,
  base: boundary.optional(boundary.object({
    ref: boundary.string,
    commit: boundary.optional(boundary.string),
    refresh: boundary.enumeration('fetched', 'recent', 'skipped', 'failed'),
    notice: boundary.optional(boundary.string),
  })),
});

export class TaskQueue {
  private sessionQueue: SessionCreationQueue;
  private inputQueue: Bull.Queue<SendInputJob> | SimpleQueue<SendInputJob>;
  private continueQueue: Bull.Queue<ContinueSessionJob> | SimpleQueue<ContinueSessionJob>;
  private useSimpleQueue: boolean;
  // Lets a waiter learn the session id as soon as the session exists, so a
  // setup timeout can still report the created session.
  private readonly sessionCreatedListeners = new Map<string, (sessionId: string) => void>();
  private activeSetups = 0;
  private readonly setupWaiters: Array<{ sessionId: string; start: () => void }> = [];
  private readonly setupRuns = new Map<string, Promise<void>>();
  private readonly setupLineWrites = new Map<string, Promise<void>>();

  private installsOneAtATime: () => boolean = () => false;
  private installChain: Promise<void> = Promise.resolve();

  constructor(private options: TaskQueueOptions) {
    console.log('[TaskQueue] Initializing task queue...');
    
    // Headless daemon mode still needs the in-process queue when Redis is not
    // configured, so queue selection cannot depend on Electron globals.
    this.useSimpleQueue = options.useSimpleQueue ?? !process.env.REDIS_URL;
    
    // Determine concurrency based on platform
    // Linux has stricter PTY and file descriptor limits, so we reduce concurrency
    const isLinux = os.platform() === 'linux';
    const sessionConcurrency = isLinux ? 1 : 5;
    
    console.log(`[TaskQueue] Platform: ${os.platform()}, Session concurrency: ${sessionConcurrency}`);
    
    if (this.useSimpleQueue) {
      console.log('[TaskQueue] Using SimpleQueue for local in-process queue');
      
      this.sessionQueue = new SimpleQueue<CreateSessionJob, CreateSessionQueueResult>('session-creation', sessionConcurrency);
      this.inputQueue = new SimpleQueue<SendInputJob>('session-input', 10);
      this.continueQueue = new SimpleQueue<ContinueSessionJob>('session-continue', 10);
    } else {
      // Use Bull with Redis
      const redisOptions = process.env.REDIS_URL ? {
        redis: process.env.REDIS_URL
      } : undefined;
      
      console.log('[TaskQueue] Using Bull with Redis:', process.env.REDIS_URL || 'default');
      // Loaded only here: Bull and ioredis are ~75 modules that every launch
      // without Redis would otherwise compile and run for nothing.
      const Bull: typeof import('bull') = loadQueueDependency('bull');

      this.sessionQueue = new Bull('session-creation', redisOptions || {
        defaultJobOptions: {
          removeOnComplete: true,
          removeOnFail: false
        }
      });

      this.inputQueue = new Bull('session-input', redisOptions || {
        defaultJobOptions: {
          removeOnComplete: true,
          removeOnFail: false
        }
      });

      this.continueQueue = new Bull('session-continue', redisOptions || {
        defaultJobOptions: {
          removeOnComplete: true,
          removeOnFail: false
        }
      });
    }
    
    // Add event handlers for debugging
    this.sessionQueue.on('active', (_job: { id: string | number }) => {
      // Job active tracking removed - verbose debug logging
    });
    
    this.sessionQueue.on('completed', (_job: SessionCreationJob, _result: CreateSessionQueueResult) => {
      // Job completion tracking removed - verbose debug logging
    });
    
    this.sessionQueue.on('failed', (job: { id: string | number }, err: Error) => {
      console.error(`[TaskQueue] Job ${job.id} failed:`, err);
      this.sessionCreatedListeners.delete(String(job.id));
    });
    
    this.sessionQueue.on('error', (error: Error) => {
      console.error('[TaskQueue] Queue error:', error);
    });

    console.log('[TaskQueue] Setting up processors...');
    this.setupProcessors();
    console.log('[TaskQueue] Task queue initialized');
  }

  private setupProcessors() {
    // Use platform-specific concurrency for session processing
    const isLinux = os.platform() === 'linux';
    const sessionConcurrency = isLinux ? 1 : 5;
    
    this.sessionQueue.process(sessionConcurrency, async (job) => {
      const { prompt, worktreeTemplate, index, permissionMode, projectId, baseBranch, toolType, startPinned } = job.data;
      const { sessionManager, worktreeManager } = this.options;

      let createdSession: Session | undefined;
      let sessionCreatedEmitted = false;

      try {
        let targetProject;
        
        if (projectId) {
          // Use the project specified in the job
          targetProject = sessionManager.getProjectById(projectId);
          if (!targetProject) {
            throw new Error(`Project with ID ${projectId} not found`);
          }
        } else {
          // Fall back to active project for backward compatibility
          targetProject = sessionManager.getActiveProject();
          if (!targetProject) {
            throw new Error('No project specified and no active project selected');
          }
        }

        let worktreeName = worktreeTemplate;
        let sessionName: string;
        
        // Generate a name if template is empty - but skip if we're in multi-session creation with index
        if (!worktreeName || worktreeName.trim() === '') {
          // If this is part of a multi-session creation (has index), the base name should have been generated already
          if (index !== undefined && index >= 0) {
            // Multi-session creation detected - verbose debug logging removed
            worktreeName = 'session';
            sessionName = 'Session';
          } else {
            // No worktree template provided - verbose debug logging removed
            // Use the synchronous fallback immediately so session creation is not blocked.
            // The AI-powered name will be applied asynchronously after the session is created.
            sessionName = this.options.worktreeNameGenerator.generateFallbackSessionName(prompt);
            // Convert the session name to a worktree name (spaces to hyphens)
            worktreeName = sessionName.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
            // Generated names - verbose debug logging removed
          }
        } else {
          // If we have a worktree template, use it as the session name as-is
          sessionName = worktreeName;
          
          // For the worktree name, replace spaces with hyphens and make it lowercase
          // but keep hyphens that are already there
          if (worktreeName.includes(' ')) {
            worktreeName = worktreeName.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
          } else {
            // Already a valid worktree name format (no spaces), just clean it up
            worktreeName = worktreeName.toLowerCase().replace(/[^a-z0-9-]/g, '');
          }
        }
        // The Pane keeps its whole name; only the folder and branch derived from it are cut.
        worktreeName = fitWorktreeName(worktreeName);
        
        // Get CommandRunner for this project
        const ctx = sessionManager.getProjectContextByProjectId(targetProject.id);
        if (!ctx) {
          throw new Error(`Failed to get project context for project ${targetProject.id}`);
        }

        // Reserve names through persistence, including concurrent creates on macOS/Windows.
        const { session, worktreePath, base } = await withLock(`session-create-${targetProject.path}`, async () => {
          const names = await this.ensureUniqueNames(sessionName, worktreeName, targetProject, index, !job.data.isMainRepo, !job.data.branchName);
          sessionName = names.sessionName;
          worktreeName = names.worktreeName;

          // Resolve working directory — worktree or project directory
          const { worktreePath, baseCommit, baseBranch: actualBaseBranch, base } = await worktreeManager.resolveWorkingDirectory(
            targetProject.path, worktreeName, baseBranch, !job.data.isMainRepo, targetProject.worktree_folder || undefined, ctx.pathResolver, ctx.commandRunner,
            { branchName: job.data.branchName }
          );

          // For non-worktree sessions, clear worktree_name so archival cleanup
          // (which checks `worktree_name && !is_main_repo`) won't attempt to
          // remove a worktree that could belong to another session.
          const effectiveWorktreeName = job.data.isMainRepo ? '' : worktreeName;

          const session = await sessionManager.createSession(
            sessionName,
            worktreePath,
            prompt,
            effectiveWorktreeName,
            permissionMode,
            targetProject.id,
            false, // is_main_repo stays false — reserved for internal singleton.
            job.data.folderId,
            toolType,
            baseCommit,
            actualBaseBranch,
            startPinned
          );
          createdSession = session;
          return { session, worktreePath, base };
        }, Infinity); // Checkout operations have their own timeouts; reservations wait for their turn.

        // Only add prompt-related data if there's actually a prompt
        if (prompt && prompt.trim().length > 0) {
          // Add the initial prompt marker
          sessionManager.addInitialPromptMarker(session.id, prompt);

          // Add the initial prompt to conversation messages for continuation support
          sessionManager.addConversationMessage(session.id, 'user', prompt);

          // Add the initial prompt to output so it's visible
          const timestamp = formatForDisplay(new Date());
          const initialPromptDisplay = `\r\n\x1b[36m[${timestamp}]\x1b[0m \x1b[1m\x1b[42m\x1b[30m 👤 USER PROMPT \x1b[0m\r\n` +
                                       `\x1b[1m\x1b[92m${prompt}\x1b[0m\r\n\r\n`;
          await sessionManager.addSessionOutput(session.id, {
            type: 'stdout',
            data: initialPromptDisplay,
            timestamp: new Date()
          });
        }
        
        // Ensure default panels exist for this session (run in parallel)
        // Browser is on demand from the "+" menu, not a default tab.
        await Promise.all([
          panelManager.ensureExplorerPanel(session.id),
          panelManager.ensureDiffPanel(session.id),
        ]);

        // Each createPanel marks the new panel active, so the parallel ensures
        // leave a race winner focused. Explorer is the intended initial tab
        // (renders instantly; diff can take a moment on big worktrees).
        const explorerPanel = panelManager
          .getPanelsForSession(session.id)
          .find((p) => p.type === 'explorer');
        if (explorerPanel) {
          await panelManager.setActivePanel(session.id, explorerPanel.id);
        }

        // Emit the session-created event BEFORE running build script so UI shows immediately
        sessionManager.emitSessionCreated(session, {
          activateOnCreate: job.data.activateOnCreate !== false,
          clientRequestId: job.data.clientRequestId,
        });

        sessionCreatedEmitted = true;
        this.sessionCreatedListeners.get(String(job.id))?.(session.id);

        // Fire-and-forget AI name generation (only when user didn't provide a name and this is
        // a single session — multi-session paths have index set)
        const originalTemplate = job.data.worktreeTemplate;
        if (!originalTemplate || originalTemplate.trim() === '') {
          if (job.data.index === undefined || job.data.index < 0) {
            const capturedSessionId = session.id;
            const capturedFallbackName = sessionName;
            this.options.worktreeNameGenerator.generateSessionName(prompt).then(aiName => {
              if (aiName && aiName !== capturedFallbackName) {
                // Same pattern as sessions:rename IPC handler.
                // Guard: only apply if the name is still the fallback (user may have renamed manually)
                const sm = this.options.sessionManager;
                const liveSession = sm.getSession(capturedSessionId);
                if (liveSession && liveSession.name === capturedFallbackName) {
                  // Ensure uniqueness — another session may already have this AI-generated name
                  let finalName = aiName;
                  if (sm.db.checkSessionNameExists(finalName)) {
                    let counter = 1;
                    while (sm.db.checkSessionNameExists(`${aiName} ${counter}`)) {
                      counter++;
                    }
                    finalName = `${aiName} ${counter}`;
                  }
                  sm.db.updateSession(capturedSessionId, { name: finalName });
                  liveSession.name = finalName;
                  sm.emit('session-updated', liveSession);
                }
              }
            }).catch(err => {
              console.error('[TaskQueue] Background AI name generation failed:', err);
            });
          }
        }

        // Setup is the heavy part of a new Pane, so it waits for one of a few
        // slots; the Pane itself already exists and shows its place in line.
        const setup = this.withSetupSlot(
          session.id,
          position => this.announceQueuedSetup(session.id, worktreePath, ctx, position),
          () => this.runSetup(job.data, session, targetProject, worktreePath, ctx),
        );
        this.setupRuns.set(session.id, setup);
        void this.settleSetup(setup, session.id, worktreePath, ctx);

        return { sessionId: session.id, base };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (createdSession) {
          console.error(`[TaskQueue] Failed to initialize session ${createdSession.id}:`, error);
          const failedSession = {
            ...createdSession, status: 'error' as const, error: message,
            statusMessage: `Failed to initialize pane: ${message}`,
          };
          await sessionManager.updateSession(createdSession.id, {
            status: failedSession.status, error: message, statusMessage: failedSession.statusMessage,
          });
          if (!sessionCreatedEmitted) {
            sessionManager.emitSessionCreated(failedSession, {
              activateOnCreate: job.data.activateOnCreate !== false,
              clientRequestId: job.data.clientRequestId,
              createDefaultTerminalOnCreate: false,
            });
            this.sessionCreatedListeners.get(String(job.id))?.(createdSession.id);
          }
        } else {
          console.error(`[TaskQueue] Failed to create session:`, error);
          getPaneEventSink().send('session:creation-failed', {
            name: worktreeTemplate || 'New pane', error: message,
          });
        }
        throw error;
      }
    });

    this.inputQueue.process(10, async (job) => {
      const { sessionId, input } = job.data;
      const { claudeCodeManager } = this.options;

      // Use claudeCodeManager to send input directly (session-based)
      claudeCodeManager.sendInput(sessionId, input);
    });

    this.continueQueue.process(10, async (job) => {
      const { sessionId, prompt } = job.data;
      const { sessionManager, claudeCodeManager } = this.options;

      const session = await sessionManager.getSession(sessionId);
      if (!session) {
        throw new Error(`Session ${sessionId} not found`);
      }

      // Get conversation history using session-based method
      const conversationHistory = await sessionManager.getConversationMessages(sessionId);

      // Use claudeCodeManager to continue session directly (session-based)
      await claudeCodeManager.continueSession(sessionId, session.worktreePath, prompt, conversationHistory);
    });
  }

  /** Runs `run` in one of MAX_CONCURRENT_SETUPS slots, first come first served. */
  private async withSetupSlot<T>(sessionId: string, onQueued: (position: number) => void, run: () => Promise<T>): Promise<T> {
    if (this.activeSetups < MAX_CONCURRENT_SETUPS) {
      this.activeSetups++;
    } else {
      await new Promise<void>(start => {
        this.setupWaiters.push({ sessionId, start });
        onQueued(this.setupWaiters.length);
      });
    }
    try {
      return await run();
    } finally {
      // A finished or failed setup hands its slot straight to the next in line.
      const next = this.setupWaiters.shift();
      if (next) next.start();
      else this.activeSetups--;
    }
  }

  /** The Pane's 1-based place in line while its setup waits for a slot; undefined once it runs. */
  setupQueuePosition(sessionId: string): number | undefined {
    const index = this.setupWaiters.findIndex(waiter => waiter.sessionId === sessionId);
    return index === -1 ? undefined : index + 1;
  }

  /** Settles when the Pane's setup finishes, and rejects with its error if setup failed. */
  waitForSetup(sessionId: string): Promise<void> {
    return this.setupRuns.get(sessionId) ?? Promise.resolve();
  }

  /**
   * Waits at most `timeoutMs` for the Pane's setup: `finished` once it is done, `running` when it
   * is still going at the deadline (setup keeps running; only this wait ends). Rejects if setup failed.
   */
  async waitForSetupWithin(sessionId: string, timeoutMs: number): Promise<'finished' | 'running'> {
    const setup = this.setupRuns.get(sessionId);
    if (!setup) return 'finished';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'running'>(resolve => { timer = setTimeout(() => resolve('running'), timeoutMs); });
    const finished = setup.then(() => 'finished' as const);
    // A failure after the deadline is not this wait's to report: settleSetup records it on the Pane.
    finished.catch(() => undefined);
    try {
      return await Promise.race([finished, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  private announceQueuedSetup(sessionId: string, worktreePath: string, ctx: ProjectContext, position: number): void {
    const message = queuedSetupMessage(position);
    this.options.sessionManager.updateSessionStatus(sessionId, 'initializing', message);
    void this.writeSetupLines(sessionId, worktreePath, ctx, [message]);
  }

  /** A failed setup stays in setupRuns so a later waitForSetup still sees the failure. */
  private async settleSetup(setup: Promise<void>, sessionId: string, worktreePath: string, ctx: ProjectContext): Promise<void> {
    try {
      await setup;
      this.setupRuns.delete(sessionId);
    } catch (error) {
      console.error(`[TaskQueue] Failed to set up session ${sessionId}:`, error);
      await this.reportSetupFailure(sessionId, worktreePath, ctx, error instanceof Error ? error.message : String(error));
    }
  }

  private async reportSetupFailure(sessionId: string, worktreePath: string, ctx: ProjectContext, message: string): Promise<void> {
    try {
      await this.options.sessionManager.updateSession(sessionId, {
        status: 'error', error: message, statusMessage: `Failed to initialize pane: ${message}`,
      });
    } catch (updateError) {
      console.error(`[TaskQueue] Failed to record setup failure for session ${sessionId}:`, updateError);
    }
    await this.writeSetupLines(sessionId, worktreePath, ctx, [`Setup failed: ${message}`]);
  }

  /**
   * Pane's normal setup for a worktree: sync the ignored files the project lists, install
   * dependencies, run the setup script. A Pane that moved here from another machine gets the same.
   */
  async runWorktreeSetup(session: Pick<Session, 'id'>, targetProject: Project, worktreePath: string, ctx: ProjectContext): Promise<void> {
    const { sessionManager } = this.options;
    // Copy gitignored files (.env, agent config, ...) before the install. node_modules is copied
    // too, except where the install links it from the package manager's store (pnpm).
    const syncResult = await worktreeFileSyncService.syncWorktree(
      targetProject.path,
      worktreePath,
      ctx.commandRunner,
      ctx.pathResolver.environment,
      getRuntimeConfigManager().getWorktreeFileSyncEntries()
    );
    const syncWarning = describeFileSyncFailures(syncResult.failures);
    if (syncWarning) await this.writeSetupLines(session.id, worktreePath, ctx, [syncWarning]);
    if (syncResult.nodeModulesCopySkipped && syncResult.installCommand) {
      await this.writeSetupLines(session.id, worktreePath, ctx, [describeSkippedNodeModulesCopy(syncResult.installCommand)]);
    }
    if (syncResult.installProgramNotRun) {
      await this.writeSetupLines(
        session.id,
        worktreePath,
        ctx,
        describeInstallProgramNotRun(syncResult.installProgramNotRun, ctx.commandRunner.wslContext?.distribution),
      );
    }
    if (syncResult.installCommand) {
      await this.installDependencies(session.id, syncResult.installCommand, worktreePath, ctx);
    }

    // Run build script after session is visible in UI.
    //
    // Resolution chain (first match wins):
    //   1. DB `project.build_script` — set explicitly by the user in Project Settings.
    //   2. `detectProjectConfig(worktreePath)` → `setup` field — read from the
    //      session's worktree path (not the project root) so that branch-local
    //      config changes in pane.json / conductor.json are picked up immediately,
    //      even before they are merged to main.
    //   3. Skip — no build script runs.
    //
    // The `ctx` null-guard is required because `getProjectContextByProjectId` returns
    // null when the project has no active runtime context (e.g. not yet initialised
    // or running on a WSL path before the first session). Skipping config detection
    // when ctx is absent is safe — the user can always set build_script explicitly.
    let buildScript = targetProject.build_script;
    if (!buildScript && ctx) {
      const detected = await detectProjectConfig(
        worktreePath || targetProject.path,
        ctx.pathResolver.environment,
        ctx.commandRunner
      );
      if (detected?.setup) {
        buildScript = detected.setup;
      }
    }

    if (buildScript) {
      console.log(`[TaskQueue] Running build script for session ${session.id}`);

      // Update status message
      sessionManager.updateSessionStatus(session.id, 'initializing', 'Running build script...');

      // Add a "waiting for build" message to output
      const buildWaitingMessage = `\x1b[36m[${formatForDisplay(new Date())}]\x1b[0m \x1b[1m\x1b[33m⏳ Waiting for build script to complete...\x1b[0m\r\n\r\n`;
      await sessionManager.addSessionOutput(session.id, {
        type: 'stdout',
        data: buildWaitingMessage,
        timestamp: new Date()
      });

      const buildCommands = buildScript.split('\n').filter(cmd => cmd.trim());
      const buildResult = await sessionManager.runBuildScript(session.id, buildCommands, worktreePath, ctx.commandRunner);
      console.log(`[TaskQueue] Build script completed. Success: ${buildResult.success}`);
    }
  }

  /** File sync, dependency install, build script, then the session's own tool. */
  private async runSetup(data: CreateSessionJob, session: Session, targetProject: Project, worktreePath: string, ctx: ProjectContext): Promise<void> {
    const { prompt, permissionMode, toolType } = data;
    const { sessionManager, claudeCodeManager } = this.options;

    await this.runWorktreeSetup(session, targetProject, worktreePath, ctx);


    // Only start Claude if there's a prompt
    if (prompt && prompt.trim().length > 0) {
      const resolvedToolType: 'claude' | 'none' = toolType || 'claude';

      if (resolvedToolType === 'claude') {
        // Update status message
        sessionManager.updateSessionStatus(session.id, 'initializing', 'Starting Claude Code...');

        // Use claudeCodeManager to start session directly (session-based, not panel-based)
        try {
          await claudeCodeManager.startSession(session.id, session.worktreePath, prompt, permissionMode);
        } catch (error) {
          console.error(`[TaskQueue] Failed to start Claude Code session:`, error);
          throw new Error(`Failed to start Claude session: ${error}`);
        }
      } else if (resolvedToolType === 'none') {
        // No AI tool selected - update session status to stopped
        console.log(`[TaskQueue] Session ${session.id} has no AI tool configured, marking as stopped`);
        await sessionManager.updateSession(session.id, { status: 'stopped', statusMessage: undefined });

        // Add an informational message to the output
        const timestamp = formatForDisplay(new Date());
        const noToolMessage = `\r\n\x1b[36m[${timestamp}]\x1b[0m \x1b[1m\x1b[90m ℹ️  NO AI TOOL CONFIGURED \x1b[0m\r\n` +
                              `\x1b[90mThis session was created without an AI tool.\x1b[0m\r\n` +
                              `\x1b[90mYou can use the terminal and other features without AI assistance.\x1b[0m\r\n\r\n`;
        await sessionManager.addSessionOutput(session.id, {
          type: 'stdout',
          data: noToolMessage,
          timestamp: new Date()
        });
      }
    } else {
      // No prompt provided - update session status to stopped if toolType is 'none'
      const resolvedToolType: 'claude' | 'none' = toolType || 'claude';
      if (resolvedToolType === 'none') {
        // Tools and agents start in their own terminals after setup; runpane reports the
        // Pane running while one of them is live, so don't announce the Pane as stopped.
        console.log(`[TaskQueue] Session ${session.id} has no initial prompt (stored status: stopped); its live status follows its tool and agent terminals`);
        await sessionManager.updateSession(session.id, { status: 'stopped', statusMessage: undefined });
      }
    }
  }

  /** Machine health: while memory is tight, dependency installs run one at a time. */
  setInstallsOneAtATime(whenTrue: () => boolean): void {
    this.installsOneAtATime = whenTrue;
  }

  /** Awaited so the install holds its setup slot; the terminal shows how it went. */
  private async installDependencies(sessionId: string, installCommand: string, worktreePath: string, ctx: ProjectContext): Promise<void> {
    const previous = this.installChain;
    let release = () => {};
    const mine = new Promise<void>(resolve => { release = resolve; });
    // Every install joins the chain, so one that started before memory got tight still holds back the next.
    this.installChain = Promise.all([previous, mine]).then(() => undefined);
    try {
      if (this.installsOneAtATime()) {
        await this.writeSetupLines(sessionId, worktreePath, ctx, ['Memory is tight, so dependency installs run one at a time.']);
        await previous;
      }
      await this.runInstall(sessionId, installCommand, worktreePath, ctx);
    } finally {
      release();
    }
  }

  private async runInstall(sessionId: string, installCommand: string, worktreePath: string, ctx: ProjectContext): Promise<void> {
    this.options.sessionManager.updateSessionStatus(sessionId, 'initializing', `Installing dependencies: ${installCommand}`);
    await this.writeSetupLines(sessionId, worktreePath, ctx, [`Installing dependencies: ${installCommand}`]);
    const startedAt = Date.now();
    try {
      // On Windows the executor starts the package manager by its full path from the PATH, so a
      // tracked pnpm.cmd cannot run, and the install's own scripts see an ordinary environment.
      await ctx.commandRunner.execAsync(installCommand, worktreePath, { timeout: INSTALL_TIMEOUT_MS });
      const seconds = Math.round((Date.now() - startedAt) / 1000);
      await this.writeSetupLines(sessionId, worktreePath, ctx, [`Dependencies installed (${seconds} s)`]);
    } catch (installError) {
      // Best effort, as before: the Pane stays usable and the person can rerun the install.
      console.error(`[TaskQueue] Dependency install failed for session ${sessionId}:`, installError);
      let reason = 'unknown error';
      let ignoredBuilds: string[] | null = null;
      try {
        const failure = decodeBoundary(installError, boundary.object({
          stderr: boundary.optional(boundary.string),
          stdout: boundary.optional(boundary.string),
          message: boundary.optional(boundary.string),
        }));
        const output = `${failure.stderr ?? ''}\n${failure.stdout ?? ''}`;
        ignoredBuilds = ignoredBuildsLines(output);
        reason = installError instanceof Error && 'code' in installError && installError.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
          ? `it printed more than ${COMMAND_OUTPUT_LIMIT / 1024 / 1024} MB of output`
          : installFailureLine(output) ?? firstLine(failure.message ?? reason);
      } catch { /* "unknown error" still reports the failure. */ }
      await this.writeSetupLines(sessionId, worktreePath, ctx, ignoredBuilds ?? [`Dependency install failed: ${reason.slice(0, 200)}. Run ${installCommand} to retry.`]);
    }
  }

  /**
   * Shows `[Pane] ...` lines in the Pane's default terminal so a person sees setup progress.
   * The terminal may not exist yet right after the Pane is announced, so this waits briefly.
   */
  private writeSetupLines(sessionId: string, worktreePath: string, ctx: ProjectContext, lines: string[]): Promise<void> {
    // Each Pane's lines print in the order setup reports them, even while its terminal starts.
    const previous = this.setupLineWrites.get(sessionId) ?? Promise.resolve();
    const written = previous.then(() => this.showSetupLines(sessionId, worktreePath, ctx, lines));
    this.setupLineWrites.set(sessionId, written);
    void written.then(() => {
      if (this.setupLineWrites.get(sessionId) === written) this.setupLineWrites.delete(sessionId);
    });
    return written;
  }

  private async showSetupLines(sessionId: string, worktreePath: string, ctx: ProjectContext, lines: string[]): Promise<void> {
    try {
      let terminalPanel = panelManager.getPanelsForSession(sessionId).find(p => p.type === 'terminal');
      for (let attempt = 0; !terminalPanel && attempt < 6; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 500));
        terminalPanel = panelManager.getPanelsForSession(sessionId).find(p => p.type === 'terminal');
      }
      if (!terminalPanel) {
        console.warn(`[TaskQueue] No terminal panel found for session ${sessionId}, skipping setup lines`);
        return;
      }
      if (!terminalPanelManager.isTerminalInitialized(terminalPanel.id)) {
        await terminalPanelManager.initializeTerminal(terminalPanel, worktreePath, ctx.commandRunner.wslContext ?? null);
        // Small delay so the notice lands after the shell's first prompt.
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      for (const line of lines) terminalPanelManager.showNotice(terminalPanel.id, firstLine(line));
    } catch (error) {
      console.error(`[TaskQueue] Failed to write setup progress for session ${sessionId}:`, error);
    }
  }

  async createSession(data: CreateSessionJob): Promise<SessionCreationJob> {
    const job = await this.sessionQueue.add(data);
    return job;
  }

  async createSessionAndWait(
    data: CreateSessionJob,
    options: { timeoutMs?: number; onSessionCreated?: (sessionId: string) => void } = {},
  ): Promise<CreateSessionQueueResult> {
    const job = await this.createSession(data);
    const jobId = String(job.id);
    if (options.onSessionCreated) {
      this.sessionCreatedListeners.set(jobId, options.onSessionCreated);
    }
    try {
      return await this.waitForSessionCreationJob(job, options.timeoutMs ?? 120_000);
    } finally {
      this.sessionCreatedListeners.delete(jobId);
    }
  }

  /**
   * Calls `listener` once with the job's Pane id as soon as the Pane exists, even if the job
   * later fails during setup. A job that fails before creating its Pane drops the listener.
   */
  whenSessionCreated(job: SessionCreationJob, listener: (sessionId: string) => void): void {
    const jobId = String(job.id);
    this.sessionCreatedListeners.set(jobId, sessionId => {
      this.sessionCreatedListeners.delete(jobId);
      listener(sessionId);
    });
  }

  private async waitForSessionCreationJob(
    job: SessionCreationJob,
    timeoutMs = 120_000,
  ): Promise<CreateSessionQueueResult> {
    if (job.finished) {
      return this.withTimeout(
        job.finished().then(result => this.parseSessionCreationResult(result, job.id)),
        timeoutMs,
        `Timed out waiting for session creation job ${job.id}`,
      );
    }

    const simpleJob = job;
    if (simpleJob.status === 'completed') {
      return this.parseSessionCreationResult(simpleJob.result, simpleJob.id);
    }
    if (simpleJob.status === 'failed') {
      throw simpleJob.error ?? new Error(`Session creation job ${simpleJob.id} failed`);
    }

    let cleanup: () => void = () => {};
    return this.withTimeout(new Promise<CreateSessionQueueResult>((resolve, reject) => {
      const handleCompleted = (completedJob: SessionCreationJob, result: CreateSessionQueueResult) => {
        const completedJobId = this.getQueueJobId(completedJob);
        if (completedJobId !== String(simpleJob.id)) {
          return;
        }
        cleanup();
        try {
          resolve(this.parseSessionCreationResult(result, simpleJob.id));
        } catch (error) {
          reject(error);
        }
      };

      const handleFailed = (failedJob: { id: string | number }, error: Error) => {
        const failedJobId = this.getQueueJobId(failedJob);
        if (failedJobId !== String(simpleJob.id)) {
          return;
        }
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      };

      cleanup = () => {
        this.sessionQueue.removeListener('completed', handleCompleted);
        this.sessionQueue.removeListener('failed', handleFailed);
      };

      this.sessionQueue.on('completed', handleCompleted);
      this.sessionQueue.on('failed', handleFailed);
    }), timeoutMs, `Timed out waiting for session creation job ${simpleJob.id}`, cleanup);
  }

  private parseSessionCreationResult(result: CreateSessionQueueResult | undefined, jobId: string | number): CreateSessionQueueResult {
    try {
      return decodeBoundary(result, createSessionQueueResultSchema);
    } catch {
      throw new Error(`Session creation job ${jobId} completed without a sessionId`);
    }
  }

  private withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    message: string,
    onTimeout?: () => void,
  ): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(() => {
        onTimeout?.();
        // The job keeps running; only this wait ends.
        reject(new PaneError('ERR_PANE_CREATE_TIMEOUT', message));
      }, timeoutMs);
    });

    return Promise.race([promise, timeoutPromise]).finally(() => {
      if (timeout) {
        clearTimeout(timeout);
      }
    });
  }

  private getQueueJobId(job: { id: string | number }): string {
    return String(job.id);
  }

  async createMultipleSessions(
    prompt: string,
    worktreeTemplate: string,
    count: number,
    permissionMode?: 'approve' | 'ignore',
    projectId?: number,
    baseBranch?: string,
    toolType?: 'claude' | 'none',
    providedFolderId?: string,
    isMainRepo?: boolean,
    startPinned?: boolean,
    clientRequestId?: string
  ): Promise<SessionCreationJob[]> {
    let folderId: string | undefined = providedFolderId;
    let generatedBaseName: string | undefined;
    
    // Generate a name if no template provided
    if (!worktreeTemplate || worktreeTemplate.trim() === '') {
      try {
        generatedBaseName = await this.options.worktreeNameGenerator.generateWorktreeName(prompt);
      } catch (error) {
        console.error('[TaskQueue] Failed to generate worktree name:', error);
        generatedBaseName = 'multi-session';
      }
    }
    
    // Create a folder for multi-session prompts (only if not already provided)
    if (!providedFolderId && count > 1 && projectId) {
      try {
        const { sessionManager } = this.options;
        const db = sessionManager.db;
        const folderName = worktreeTemplate || generatedBaseName || 'Multi-session prompt';
        
        // Ensure projectId is a number
        const numericProjectId = projectId;
        if (isNaN(numericProjectId)) {
          throw new Error(`Invalid project ID: ${projectId}`);
        }
        
        const folder = db.createFolder(folderName, numericProjectId);
        folderId = folder.id;
        
        // Emit folder created event immediately
        try {
          emitFolderCreatedEvent(folder);
        } catch (error) {
          console.error('[TaskQueue] Failed to emit folder:created event:', error);
        }
      } catch (error) {
        console.error('[TaskQueue] Failed to create folder for multi-session prompt:', error);
        // Continue without folder - sessions will be created at project level
      }
    }
    
    const jobs = [];
    for (let i = 0; i < count; i++) {
      // Use the generated base name if no template was provided
      const templateToUse = worktreeTemplate || generatedBaseName || '';
      jobs.push(this.sessionQueue.add({ prompt, worktreeTemplate: templateToUse, index: i, permissionMode, projectId, folderId, isMainRepo, baseBranch, toolType, startPinned, clientRequestId }));
    }
    return Promise.all(jobs);
  }

  async sendInput(sessionId: string, input: string): Promise<Bull.Job<SendInputJob> | { id: string; data: SendInputJob; status: string }> {
    return this.inputQueue.add({ sessionId, input });
  }

  async continueSession(sessionId: string, prompt: string): Promise<Bull.Job<ContinueSessionJob> | { id: string; data: ContinueSessionJob; status: string }> {
    return this.continueQueue.add({ sessionId, prompt });
  }

  private async ensureUniqueSessionName(baseName: string, index?: number): Promise<string> {
    const { sessionManager } = this.options;
    const db = sessionManager.db;
    
    let candidateName = baseName;
    
    // Add index suffix if provided (for multiple sessions)
    if (index !== undefined) {
      candidateName = `${baseName}-${index + 1}`;
    }
    
    // Check for existing sessions with this name (including archived)
    let counter = 1;
    let uniqueName = candidateName;
    
    while (true) {
      // Check both active and archived sessions
      if (!db.checkSessionNameExists(uniqueName)) {
        break;
      }
      
      // If we already have an index, increment after the index
      if (index !== undefined) {
        uniqueName = `${baseName}-${index + 1}-${counter}`;
      } else {
        uniqueName = `${baseName}-${counter}`;
      }
      counter++;
    }
    
    return uniqueName;
  }

  private async ensureUniqueNames(baseSessionName: string, baseWorktreeName: string, project: Project, index?: number, useWorktree = true, worktreeNameIsBranch = true): Promise<{ sessionName: string; worktreeName: string }> {
    const { sessionManager } = this.options;
    const db = sessionManager.db;
    
    let candidateSessionName = baseSessionName;
    let candidateWorktreeName = baseWorktreeName;
    
    // Add index suffix if provided (for multiple sessions)
    if (index !== undefined) {
      candidateSessionName = `${baseSessionName} ${index + 1}`;
      candidateWorktreeName = `${baseWorktreeName}-${index + 1}`;
    }
    
    // Display names only belong to active panes in this repository. Archived
    // worktree identities stay reserved so restoring a pane cannot share its files.
    let counter = 1;
    let uniqueSessionName = candidateSessionName;
    let uniqueWorktreeName = candidateWorktreeName;

    while (db.checkActiveSessionNameExists(uniqueSessionName, project.id)) {
      uniqueSessionName = `${candidateSessionName} ${counter++}`;
    }
    if (!useWorktree) return { sessionName: uniqueSessionName, worktreeName: '' };

    const ctx = sessionManager.getProjectContextByProjectId(project.id);
    if (!ctx) throw new Error(`Failed to get project context for project ${project.id}`);
    // A requested branch is checked on its own; the worktree name then only names the directory.
    let branches: string[] = [];
    if (worktreeNameIsBranch) {
      try {
        const result = await ctx.commandRunner.execFile('git', ['for-each-ref', '--format=%(refname)', 'refs/heads/'], project.path);
        branches = result.stdout.trim().split('\n').map(branch => branch.trim().slice('refs/heads/'.length).toLowerCase());
      } catch (error) {
        // WorktreeManager initializes folders that are not Git repositories yet.
        if (!(error instanceof Error) || !error.message.includes('not a git repository')) throw error;
      }
    }
    const resolver = new PathResolver(project);
    counter = 1;
    while (
      db.checkSessionNameExists(uniqueWorktreeName) ||
      branches.some(branch => branch === uniqueWorktreeName || branch.startsWith(`${uniqueWorktreeName}/`)) ||
      fs.existsSync(resolver.toFileSystem(this.options.worktreeManager.getWorktreePath(
        project.path, uniqueWorktreeName, project.worktree_folder || undefined, resolver,
      )))
    ) {
      uniqueWorktreeName = `${candidateWorktreeName}-${counter++}`;
    }

    return { sessionName: uniqueSessionName, worktreeName: uniqueWorktreeName };
  }

  async close() {
    await this.sessionQueue.close();
    await this.inputQueue.close();
    await this.continueQueue.close();
  }
}
