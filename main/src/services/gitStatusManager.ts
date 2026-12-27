import { HOME_GIT_SCAN_WARNING, isHomeDirectory } from '../utils/gitScanSafety';
import { EventEmitter } from 'events';
import type { Logger } from '../utils/logger';
import type { Session } from '../types/session';
import type { GitStatus } from '../../../shared/types/session';
import type { SessionManager } from './sessionManager';
import type { WorktreeManager } from './worktreeManager';
import type { GitDiffManager } from './gitDiffManager';
import type { CommandRunner } from '../utils/commandRunner';
import type { DatabaseService } from '../database/database';
import { GitStatusLogger } from './gitStatusLogger';
import { GitFileWatcher } from './gitFileWatcher';
import { currentBranch, fastCheckWorkingDirectory, fastGetAheadBehind, fastGetDiffStats } from './gitPlumbingCommands';
import { lastBaseFetchedAt, recordFetchHead } from './worktreeBaseRefresh';
import { boundary, decodeBoundary } from '../../../shared/validation/boundaryDecoder';
import { PaneError } from '../../../shared/paneError';
import { BRANCH_PR_LIST_LIMIT, selectBranchPullRequest } from './branchPullRequest';

const githubPrListSchema = boundary.array(boundary.object({
  number: boundary.optional(boundary.number),
  url: boundary.optional(boundary.string),
  title: boundary.optional(boundary.string),
  state: boundary.optional(boundary.string),
  isDraft: boundary.optional(boundary.boolean),
  body: boundary.optional(boundary.string),
  headRefOid: boundary.optional(boundary.string),
}));

const githubBranchBatchSchema = boundary.object({
  data: boundary.object({ repository: boundary.record(boundary.object({ nodes: githubPrListSchema })) }),
});
// Bound the command line and the response (up to ten PR bodies per branch).
const BRANCH_BATCH_SIZE = 32;

interface GitStatusCache {
  [sessionId: string]: {
    status: GitStatus;
    lastChecked: number;
  };
}

type PrData = {
  prNumber?: number;
  prUrl?: string;
  prTitle?: string;
  prState?: string;
  prIsDraft?: boolean;
  prBody?: string;
};

type PrLookupResult =
  | { ok: true; pr?: PrData }
  /** `error` is the failed `gh` call's rejection, for callers that back off when `gh` is unavailable. */
  | { ok: false; error: unknown };

const PR_FIELDS = ['prNumber', 'prUrl', 'prTitle', 'prState', 'prIsDraft', 'prBody'] as const;

interface GitStatusManagerDependencies {
  fastCheckWorkingDirectory: typeof fastCheckWorkingDirectory;
  fastGetAheadBehind: typeof fastGetAheadBehind;
  fastGetDiffStats: typeof fastGetDiffStats;
}

const defaultGitStatusManagerDependencies: GitStatusManagerDependencies = {
  fastCheckWorkingDirectory,
  fastGetAheadBehind,
  fastGetDiffStats,
};

export class GitStatusManager extends EventEmitter {
  private cache: GitStatusCache = {};
  // Smart visibility-aware polling for active sessions only
  private readonly CACHE_TTL_MS = 5000; // 5 seconds cache
  private refreshDebounceTimers: Map<string, NodeJS.Timeout> = new Map();
  // Callers of a debounced refresh; a later call restarts the timer, so every
  // waiter gathered before it fires is settled by that one refresh.
  private refreshWaiters: Map<string, Array<(status: GitStatus | null) => void>> = new Map();
  private runningRefreshes: Map<string, Promise<GitStatus | null>> = new Map();
  private readonly DEBOUNCE_MS = 2000; // 2 seconds debounce to batch rapid changes
  private gitLogger: GitStatusLogger;
  private fileWatcher: GitFileWatcher;

  // Throttling for UI events
  private eventThrottleTimer: NodeJS.Timeout | null = null;
  private pendingEvents: Map<string, { type: 'loading' | 'updated', data?: GitStatus }> = new Map();
  private readonly EVENT_THROTTLE_MS = 100; // Throttle UI events to prevent flooding

  // Concurrent operation limiting
  private activeOperations = 0;
  private readonly MAX_CONCURRENT_OPERATIONS = 3; // Reduced to limit CPU usage
  private operationQueue: Array<() => void> = [];

  // Cancellation support
  private abortControllers: Map<string, AbortController> = new Map();

  // Initial load management
  private isInitialLoadInProgress = false;
  private initialLoadQueue: Array<{ sessionId: string; projectPath?: string }> = [];
  private readonly INITIAL_LOAD_DELAY_MS = 200; // Increased to 200ms for better staggering
  private readonly INITIAL_LOAD_JITTER_MS = 2500;

  // Track active session and window visibility for optimized refreshes
  private activeSessionId: string | null = null;
  private isWindowVisible = true;

  // PR data cache
  private prCache = new Map<string, { pr?: PrData; fetchedAt: number }>();
  private readonly PR_HIT_CACHE_TTL = 2.5 * 60 * 1000;
  private readonly PR_MISS_CACHE_TTL = 20 * 1000;
  private readonly PR_ENRICHMENT_JITTER_MS = 10_000;
  private readonly MAX_CONCURRENT_PR_ENRICHMENT = 1;
  private activePrEnrichmentOperations = 0;
  private prEnrichmentQueue: Array<() => void> = [];
  private prEnrichmentTimers: Map<string, NodeJS.Timeout> = new Map();

  // One ahead/behind pass per project at a time; a fetch during a pass runs it once more.
  private fetchPasses = new Map<string, { rerun: boolean; done: Promise<void> }>();

  constructor(
    private sessionManager: SessionManager,
    private worktreeManager: WorktreeManager,
    private gitDiffManager: GitDiffManager,
    private logger?: Logger,
    private databaseService?: DatabaseService,
    private readonly dependencies: GitStatusManagerDependencies = defaultGitStatusManagerDependencies,
  ) {
    super();
    // Increase max listeners to prevent warnings when many components listen to git status events
    // This is expected since each SessionListItem listens for git status updates
    this.setMaxListeners(100);
    this.gitLogger = new GitStatusLogger(logger);
    
    // Initialize file watcher for smart refresh detection
    this.fileWatcher = new GitFileWatcher(logger);
    this.fileWatcher.on('needs-refresh', (sessionId: string) => {
      // File watcher detected changes, refresh git status
      this.logger?.info(`[GitStatus] File watcher triggered refresh for session ${sessionId}`);
      this.refreshSessionGitStatus(sessionId, false).catch(error => {
        this.logger?.error(`[GitStatus] Failed to refresh after file change for session ${sessionId}:`, error);
      });
    });
    this.fileWatcher.on('files-changed', (sessionId: string, paths: string[] | null) => this.emit('files-changed', sessionId, paths));
    // An agent's own `git fetch` in the watched worktree.
    this.fileWatcher.on('fetched', (sessionId: string, fetchHeadPath: string) => {
      const ctx = this.sessionManager.getProjectContext(sessionId);
      if (ctx) void recordFetchHead(ctx.project.path, fetchHeadPath, ctx.commandRunner);
    });

    this.hydratePersistentCache();
  }

  private hydratePersistentCache(): void {
    if (!this.databaseService) return;

    try {
      const cachedStatuses = this.databaseService.getAllSessionGitStatusCache();
      for (const cached of cachedStatuses) {
        this.cache[cached.sessionId] = {
          status: cached.gitStatus,
          lastChecked: cached.lastChecked,
        };
      }
      if (cachedStatuses.length > 0) {
        this.logger?.info(`[GitStatus] Hydrated ${cachedStatuses.length} cached git statuses`);
      }
    } catch (error) {
      this.logger?.error('[GitStatus] Failed to hydrate persisted git status cache:', error instanceof Error ? error : new Error(String(error)));
    }
  }

  private persistCachedStatus(sessionId: string, status: GitStatus, lastChecked: number): void {
    try {
      this.databaseService?.saveSessionGitStatusCache(sessionId, status, lastChecked);
    } catch (error) {
      this.logger?.error(`[GitStatus] Failed to persist status cache for ${sessionId}:`, error instanceof Error ? error : new Error(String(error)));
    }
  }


  /** The Pane the desktop window shows, from the renderer's active-Pane hint. */
  getActiveSessionId(): string | null {
    return this.activeSessionId;
  }

  /**
   * Set the currently active session for smart polling
   */
  setActiveSession(sessionId: string | null): void {
    const previousActive = this.activeSessionId;
    this.activeSessionId = sessionId;
    
    if (previousActive !== sessionId) {
      console.log(`[GitStatus] Active session changed from ${previousActive} to ${sessionId}`);
      
      // Start watching only while the window is visible. When Pane is
      // blurred/minimized, focus refresh is cheaper than keeping recursive
      // watchers hot, especially for WSL UNC paths.
      if (sessionId && this.isWindowVisible) {
        this.startWatchingSession(sessionId);

        this.refreshSessionGitStatus(sessionId, false).catch(error => {
          console.warn(`[GitStatus] Failed to refresh active session ${sessionId}:`, error);
        });
      }
      
      // Stop watching the previous active session if it exists
      if (previousActive) {
        this.stopWatchingSession(previousActive);
      }
    }
  }
  
  /**
   * Start file watching for a session
   */
  private async startWatchingSession(sessionId: string): Promise<void> {
    try {
      const session = await this.sessionManager.getSession(sessionId);
      if (session?.worktreePath) {
        const ctx = this.sessionManager.getProjectContext(sessionId);
        this.fileWatcher.setExecutionContext(ctx?.commandRunner, ctx?.pathResolver);
        await this.fileWatcher.startWatching(sessionId, session.worktreePath);
        // Anything may have changed while nothing watched.
        this.emit('files-changed', sessionId, null);
        this.logger?.info(`[GitStatus] Started file watching for session ${sessionId}`);
      }
    } catch (error) {
      this.logger?.error(`[GitStatus] Failed to start file watching for session ${sessionId}:`, error instanceof Error ? error : new Error(String(error)));
    }
  }
  
  /**
   * Stop file watching for a session
   */
  private stopWatchingSession(sessionId: string): void {
    this.fileWatcher.stopWatching(sessionId);
    this.logger?.info(`[GitStatus] Stopped file watching for session ${sessionId}`);
  }
  
  /**
   * Start git status manager (initializes file watching)
   */
  startPolling(): void {
    // File watching is started per-session in setActiveSession
    // This method is kept for backward compatibility
    this.gitLogger.logPollStart(1);
  }

  /**
   * Stop git status manager
   */
  stopPolling(): void {
    // Stop all file watchers
    this.fileWatcher.stopAll();
    
    this.gitLogger.logSummary();

    // Clear any pending debounce timers
    [...this.refreshDebounceTimers.keys()].forEach(sessionId => this.cancelRefreshDebounce(sessionId));

    // Clear event throttle timer
    if (this.eventThrottleTimer) {
      clearTimeout(this.eventThrottleTimer);
      this.eventThrottleTimer = null;
    }
    this.pendingEvents.clear();

    this.prEnrichmentTimers.forEach(timer => clearTimeout(timer));
    this.prEnrichmentTimers.clear();
    
    // Cancel all active operations
    this.abortControllers.forEach(controller => controller.abort());
    this.abortControllers.clear();
  }

  // Called when window focus changes
  handleVisibilityChange(isHidden: boolean): void {
    this.isWindowVisible = !isHidden;
    this.gitLogger.logFocusChange(!isHidden);

    if (isHidden) {
      if (this.activeSessionId) {
        this.stopWatchingSession(this.activeSessionId);
      }
      return;
    }

    // If window becomes visible and we have an active session, restart the
    // watcher and do one authoritative refresh for any changes missed while hidden.
    if (this.activeSessionId) {
      void this.refreshActiveSessionAfterFocus(this.activeSessionId);
    }
  }

  private async refreshActiveSessionAfterFocus(sessionId: string): Promise<void> {
    try {
      await this.startWatchingSession(sessionId);
      await this.invalidatePrMissCacheForSession(sessionId);
      await this.refreshSessionGitStatus(sessionId, false);
    } catch (error) {
      console.warn(`[GitStatus] Failed to refresh active session on focus:`, error);
    }
  }

  /**
   * After a fetch into the project, brings each of its Panes' ahead/behind and "fetched"
   * time up to date. Fetches that land while a pass runs share one more pass.
   */
  refreshProjectAfterFetch(projectPath: string): Promise<void> {
    const running = this.fetchPasses.get(projectPath);
    if (running) {
      running.rerun = true;
      return running.done;
    }
    const pass = { rerun: false, done: Promise.resolve() };
    pass.done = (async () => {
      try {
        do {
          pass.rerun = false;
          const sessions = (await this.sessionManager.getAllSessions()).filter(session =>
            !session.archived && session.status !== 'error' && session.worktreePath && !isHomeDirectory(session.worktreePath)
            && this.sessionManager.getProjectForSession(session.id)?.path === projectPath);
          await Promise.all(sessions.map(session => this.executeWithLimit(() => this.refreshAfterFetch(session))));
        } while (pass.rerun);
      } finally {
        this.fetchPasses.delete(projectPath);
      }
    })();
    this.fetchPasses.set(projectPath, pass);
    return pass.done;
  }

  /**
   * One Pane after a fetch: its whole status recomputed when its ahead/behind moved, so state and
   * "Ready to merge" follow; only the fetched time when nothing else moved.
   */
  private async refreshAfterFetch(session: Session): Promise<void> {
    const cached = this.cache[session.id];
    const ctx = this.sessionManager.getProjectContext(session.id);
    if (!cached || !ctx || !session.worktreePath) {
      await this.refreshSessionGitStatus(session.id, false);
      return;
    }
    try {
      const comparisonBranch = await this.worktreeManager.getSessionComparisonBranch(session, ctx);
      const { ahead, behind } = await this.dependencies.fastGetAheadBehind(session.worktreePath, comparisonBranch, ctx.commandRunner.wslContext);
      if (ahead !== cached.status.ahead || behind !== cached.status.behind) {
        // Not refreshSessionGitStatus: the change is already known, so nothing is left to debounce.
        const status = await this.fetchGitStatus(session.id);
        if (status) this.emitThrottled(session.id, 'updated', this.updateCache(session.id, status));
        return;
      }
      const fetchedAt = await lastBaseFetchedAt(ctx.project.path, comparisonBranch, ctx.commandRunner);
      const lastFetchedAt = fetchedAt === undefined ? undefined : new Date(fetchedAt).toISOString();
      if (lastFetchedAt === cached.status.lastFetchedAt) return;
      const updatedStatus = { ...cached.status, lastFetchedAt };
      this.updateCache(session.id, updatedStatus);
      this.emitThrottled(session.id, 'updated', updatedStatus);
    } catch {
      await this.refreshSessionGitStatus(session.id, false);
    }
  }

  /**
   * Get cached status without fetching
   */
  getCachedStatus(sessionId: string): { status: GitStatus; lastChecked: number } | null {
    return this.cache[sessionId] || null;
  }

  /**
   * Get git status for a specific session (with caching)
   */
  async getGitStatus(sessionId: string): Promise<GitStatus | null> {
    // Check cache first
    const cached = this.cache[sessionId];
    if (cached && Date.now() - cached.lastChecked < this.CACHE_TTL_MS) {
      this.gitLogger.logSessionFetch(sessionId, true);
      return cached.status;
    }

    // Fetch fresh status
    const status = await this.fetchGitStatus(sessionId);
    if (status) {
      return this.updateCache(sessionId, status);
    }
    return status;
  }

  /**
   * Refresh git status for all sessions in a project
   * @param projectId - The project ID to refresh sessions for
   */
  private async refreshGitStatusForProject(projectId: number): Promise<void> {
    try {
      const sessions = await this.sessionManager.getAllSessions();
      const projectSessions = sessions.filter(s => s.projectId === projectId && !s.archived && s.status !== 'error');
      
      // Refresh all sessions in parallel
      await Promise.all(projectSessions.map(session => 
        this.refreshSessionGitStatus(session.id, false).catch(() => {
          // Individual failures are logged by GitStatusManager
        })
      ));
    } catch (error) {
      this.logger?.error(`[GitStatus] Failed to refresh git status for project ${projectId}:`, error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Update git status for all sessions in a project after main branch was updated
   * @param projectId - The project ID to update sessions for
   * @param updatedBySessionId - The session ID that caused the update (e.g. rebased to main)
   */
  async updateProjectGitStatusAfterMainUpdate(projectId: number, updatedBySessionId?: string): Promise<void> {
    try {
      const sessions = await this.sessionManager.getAllSessions();
      const projectSessions = sessions.filter(s => s.projectId === projectId && !s.archived && s.status !== 'error');
      
      // Update all sessions in parallel
      await Promise.all(projectSessions.map(async (session) => {
        if (session.id === updatedBySessionId) {
          // The session that rebased to main is now in sync with main
          await this.updateGitStatusAfterRebase(session.id, 'to_main');
        } else {
          // Other sessions may now be behind main
          const cached = this.cache[session.id];
          if (cached && session.worktreePath && !isHomeDirectory(session.worktreePath)) {
            try {
              // Quick check for new ahead/behind status
              const ctx = this.sessionManager.getProjectContext(session.id);
              if (ctx) {
                const comparisonBranch = await this.worktreeManager.getSessionComparisonBranch(session, ctx);
                const { ahead, behind } = await this.dependencies.fastGetAheadBehind(session.worktreePath, comparisonBranch, ctx.commandRunner.wslContext);
                
                const updatedStatus = { ...cached.status };
                updatedStatus.ahead = ahead;
                updatedStatus.behind = behind;
                
                // Update cache and emit
                this.updateCache(session.id, updatedStatus);
                this.emitThrottled(session.id, 'updated', updatedStatus);
              }
            } catch {
              // Fall back to full refresh on error
              await this.refreshSessionGitStatus(session.id, false);
            }
          } else {
            // No cache, do a full refresh
            await this.refreshSessionGitStatus(session.id, false);
          }
        }
      }));
      
      this.logger?.info(`[GitStatus] Updated all sessions in project ${projectId} after main branch update`);
    } catch (error) {
      this.logger?.error(`[GitStatus] Error updating project statuses after main update:`, error instanceof Error ? error : new Error(String(error)));
      // Fall back to refreshing all
      await this.refreshGitStatusForProject(projectId);
    }
  }

  /**
   * Update git status after a rebase operation without running git commands
   * @param sessionId - The session ID to update
   * @param rebaseType - 'from_main' or 'to_main' 
   */
  async updateGitStatusAfterRebase(sessionId: string, rebaseType: 'from_main' | 'to_main'): Promise<void> {
    try {
      const cached = this.cache[sessionId];
      if (!cached) {
        // No cached status, fall back to refresh
        await this.refreshSessionGitStatus(sessionId, false);
        return;
      }

      const session = await this.sessionManager.getSession(sessionId);
      if (!session || !session.worktreePath || isHomeDirectory(session.worktreePath)) {
        return;
      }

      const ctx = this.sessionManager.getProjectContext(sessionId);
      if (!ctx) {
        return;
      }

      // Create updated status based on rebase type
      const updatedStatus = { ...cached.status };
      
      if (rebaseType === 'from_main') {
        // After rebasing from main, we're no longer behind
        updatedStatus.behind = 0;
        // ahead count stays the same or might change if there were conflicts resolved
        // hasUncommittedChanges might be true if there were conflicts
        // We'll do a quick check for uncommitted changes
        try {
          const quickStatus = await this.dependencies.fastCheckWorkingDirectory(session.worktreePath, ctx.commandRunner.wslContext);
          updatedStatus.hasUncommittedChanges = quickStatus.hasModified || quickStatus.hasStaged;
          updatedStatus.hasUntrackedFiles = quickStatus.hasUntracked;
          // Update state based on conflicts
          if (quickStatus.hasConflicts) {
            updatedStatus.state = 'conflict';
          }

          if (updatedStatus.hasUncommittedChanges) {
            // Get updated diff stats
            const quickStats = await this.dependencies.fastGetDiffStats(session.worktreePath, ctx.commandRunner.wslContext);
            updatedStatus.additions = quickStats.additions;
            updatedStatus.deletions = quickStats.deletions;
            updatedStatus.filesChanged = quickStats.filesChanged;
          } else {
            updatedStatus.additions = 0;
            updatedStatus.deletions = 0;
            updatedStatus.filesChanged = 0;
          }
        } catch {
          // If quick check fails, fall back to full refresh
          await this.refreshSessionGitStatus(sessionId, false);
          return;
        }
      } else if (rebaseType === 'to_main') {
        // After rebasing to main, we're ahead of main with our changes
        // and no longer behind (since we just rebased onto it)
        updatedStatus.behind = 0;
        // ahead count would be the number of commits we have
        // hasUncommittedChanges should be false (we just rebased cleanly)
        updatedStatus.hasUncommittedChanges = false;
        updatedStatus.hasUntrackedFiles = false;
        updatedStatus.state = 'ahead'; // We're ahead after rebasing to main
        updatedStatus.additions = 0;
        updatedStatus.deletions = 0;
        updatedStatus.filesChanged = 0;
      }

      // Update cache and emit
      const cachedStatus = this.updateCache(sessionId, updatedStatus);
      this.emitThrottled(sessionId, 'updated', cachedStatus);
      
      this.logger?.info(`[GitStatus] Updated status after ${rebaseType} rebase for session ${sessionId}`);
    } catch (error) {
      this.logger?.error(`[GitStatus] Error updating status after rebase for session ${sessionId}:`, error instanceof Error ? error : new Error(String(error)));
      // Fall back to full refresh on error
      await this.refreshSessionGitStatus(sessionId, false);
    }
  }

  /**
   * Force refresh git status for a specific session (with debouncing)
   * @param sessionId - The session ID to refresh
   * @param isUserInitiated - Whether this refresh was triggered by user action (shows loading spinner)
   */
  async refreshSessionGitStatus(sessionId: string, isUserInitiated = false): Promise<GitStatus | null> {
    // Immediately emit loading state so user sees refresh is happening
    // This provides immediate visual feedback
    this.emitThrottled(sessionId, 'loading');
    
    // Clear any existing debounce timer for this session
    const existingTimer = this.refreshDebounceTimers.get(sessionId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      this.refreshDebounceTimers.delete(sessionId);
      this.gitLogger.logDebounce(sessionId, 'cancelled');
    }

    // Create a promise that will be resolved after debounce
    this.gitLogger.logDebounce(sessionId, 'start');
    return new Promise((resolve) => {
      const waiters = this.refreshWaiters.get(sessionId) ?? [];
      waiters.push(resolve);
      this.refreshWaiters.set(sessionId, waiters);

      const timer = setTimeout(async () => {
        // One scan per Pane at a time: a second would throw away the first one's result.
        await this.runningRefreshes.get(sessionId);
        // While it waited, a later request took its callers over, or it was cancelled.
        if (this.refreshDebounceTimers.get(sessionId) !== timer) return;
        this.refreshDebounceTimers.delete(sessionId);
        this.refreshWaiters.delete(sessionId);
        this.gitLogger.logDebounce(sessionId, 'complete');

        const refresh = this.runDebouncedRefresh(sessionId, isUserInitiated)
          .catch((error) => {
            this.logger?.error(`[GitStatus] Debounced refresh failed for session ${sessionId}:`, error instanceof Error ? error : new Error(String(error)));
            return null;
          })
          .finally(() => this.runningRefreshes.delete(sessionId));
        this.runningRefreshes.set(sessionId, refresh);
        const status = await refresh;
        waiters.forEach(settle => settle(status));
      }, this.DEBOUNCE_MS);

      this.refreshDebounceTimers.set(sessionId, timer);
    });
  }

  private async runDebouncedRefresh(sessionId: string, isUserInitiated: boolean): Promise<GitStatus | null> {
    // Fast path: check if git status actually changed before doing expensive operations
    const session = await this.sessionManager.getSession(sessionId);
    if (session?.worktreePath) {
      const hasChanged = await this.hasGitStatusChanged(sessionId, session.worktreePath);
      if (!hasChanged) {
        this.logger?.info(`[GitStatus] Quick check: no changes for session ${sessionId}, skipping refresh`);
        // Still emit updated to clear loading state even if no changes
        const cached = this.cache[sessionId]?.status || null;
        if (cached) {
          this.emitThrottled(sessionId, 'updated', cached);
          if (this.shouldSchedulePrEnrichment(cached)) {
            this.schedulePrEnrichment(sessionId);
          }
        }
        return cached;
      }
    }

    const status = await this.fetchGitStatus(sessionId);
    if (status) {
      const cachedStatus = this.updateCache(sessionId, status);
      this.emitThrottled(sessionId, 'updated', cachedStatus);
      if (this.shouldSchedulePrEnrichment(cachedStatus)) {
        this.schedulePrEnrichment(sessionId, isUserInitiated);
      }
    }
    return status ? this.cache[sessionId]?.status || status : status;
  }

  /** Drop a pending debounced refresh, settling its callers with the cached status. */
  private cancelRefreshDebounce(sessionId: string): void {
    const timer = this.refreshDebounceTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.refreshDebounceTimers.delete(sessionId);
    }
    const waiters = this.refreshWaiters.get(sessionId);
    this.refreshWaiters.delete(sessionId);
    waiters?.forEach(settle => settle(this.cache[sessionId]?.status ?? null));
  }

  /**
   * Queue a session for initial git status loading with staggered execution
   * This prevents UI lock when many sessions load at once
   */
  async queueInitialLoad(sessionId: string): Promise<GitStatus | null> {
    // Check cache first
    const cached = this.getCachedStatus(sessionId);
    if (cached && Date.now() - cached.lastChecked < this.CACHE_TTL_MS) {
      return cached.status;
    }

    // Add to initial load queue if not already there. Return stale status
    // immediately so startup can render from the persisted cache while the
    // authoritative refresh happens in the background.
    if (!this.initialLoadQueue.some(item => item.sessionId === sessionId)) {
      this.initialLoadQueue.push({ sessionId, projectPath: this.sessionManager.getProjectForSession(sessionId)?.path });
      if (!cached) {
        this.emitThrottled(sessionId, 'loading');
      }
    }

    // Start processing queue if not already running
    if (!this.isInitialLoadInProgress) {
      this.processInitialLoadQueue();
    }

    // Return cached status immediately (UI will update when fresh data arrives via events)
    return cached?.status || null;
  }

  /**
   * Process the initial load queue with staggering to prevent UI lock
   */
  private async processInitialLoadQueue(): Promise<void> {
    if (this.isInitialLoadInProgress || this.initialLoadQueue.length === 0) {
      return;
    }

    this.isInitialLoadInProgress = true;
    const background = new Map<string, string[]>();
    
    while (this.initialLoadQueue.length > 0) {
      // Take a batch of sessions to process
      const batchSize = Math.min(this.MAX_CONCURRENT_OPERATIONS, this.initialLoadQueue.length);
      const batch = this.initialLoadQueue.splice(0, batchSize);
      
      // Process batch concurrently
      const promises = batch.map(({ sessionId, projectPath }) =>
        this.executeWithLimit(async () => {
          try {
            if (sessionId !== this.activeSessionId) {
              await new Promise(resolve => setTimeout(
                resolve,
                Math.floor(Math.random() * this.INITIAL_LOAD_JITTER_MS),
              ));
            }
            const status = await this.fetchGitStatus(sessionId);
            if (status) {
              const cachedStatus = this.updateCache(sessionId, status);
              this.emitThrottled(sessionId, 'updated', cachedStatus);
              if (projectPath && this.shouldSchedulePrEnrichment(cachedStatus)) {
                const ids = background.get(projectPath) ?? [];
                ids.push(sessionId);
                background.set(projectPath, ids);
              }
            }
          } catch (error) {
            this.logger?.error(`[GitStatus] Error fetching status for session ${sessionId}:`, error instanceof Error ? error : new Error(String(error)));
          }
        })
      );
      
      await Promise.allSettled(promises);

      // Start each repository as soon as its last status lands. A busy launch can
      // spend over a minute draining the remaining repositories.
      for (const [path, ids] of background) {
        if (this.initialLoadQueue.some(item => item.projectPath === path)) continue;
        background.delete(path);
        void this.lookupPrsForPanes(ids).catch(error => {
          this.logger?.warn(`[GitStatus] Initial PR discovery failed: ${String(error)}`);
        });
      }

      // Small delay between batches to keep UI responsive
      if (this.initialLoadQueue.length > 0) {
        await new Promise(resolve => setTimeout(resolve, this.INITIAL_LOAD_DELAY_MS));
      }
    }
    
    this.isInitialLoadInProgress = false;
  }

  async fetchPrForSession(branchName: string, projectPath: string, commandRunner: CommandRunner): Promise<PrData> {
    const result = (await this.fetchBranchPrs([branchName], projectPath, commandRunner)).get(branchName);
    return result?.ok && result.pr ? result.pr : {};
  }

  /** One connection per distinct uncached head. A repo-wide "latest N" would miss older open PRs. */
  private async fetchBranchPrs(branches: string[], projectPath: string, runner: CommandRunner): Promise<Map<string, PrLookupResult>> {
    const results = new Map<string, PrLookupResult>();
    const missing = [...new Set(branches)].filter(branch => {
      const cached = this.prCache.get(`${projectPath}:${branch}`);
      if (!cached || Date.now() - cached.fetchedAt >= (cached.pr ? this.PR_HIT_CACHE_TTL : this.PR_MISS_CACHE_TTL)) return true;
      results.set(branch, { ok: true, pr: cached.pr });
      return false;
    });
    if (!missing.length) return results;

    try {
      const lists = await listBranchPrs(missing, projectPath, runner);
      for (const [index, branch] of missing.entries()) {
        const candidates = lists[index];
        if (!candidates) {
          results.set(branch, { ok: false, error: new PaneError('GITHUB_PR_INCOMPLETE', 'GitHub omitted a branch from the PR response.', 'Refresh the PR status to try again.') });
          continue;
        }
        const match = await selectBranchPullRequest(candidates, branch, projectPath, runner);
        const pr = match?.number === undefined ? undefined : {
          prNumber: match.number, prUrl: match.url, prTitle: match.title, prState: match.state,
          prIsDraft: match.isDraft, prBody: match.body,
        };
        this.prCache.set(`${projectPath}:${branch}`, { pr, fetchedAt: Date.now() });
        results.set(branch, { ok: true, pr });
      }
    } catch (error) {
      for (const branch of missing) results.set(branch, { ok: false, error });
    }
    return results;
  }

  invalidatePrCache(projectPath?: string): void {
    if (projectPath) {
      for (const key of this.prCache.keys()) {
        if (key.startsWith(`${projectPath}:`)) {
          this.prCache.delete(key);
        }
      }
    } else {
      this.prCache.clear();
    }
  }

  private async invalidatePrMissCacheForSession(sessionId: string): Promise<void> {
    const session = await this.sessionManager.getSession(sessionId);
    if (!session?.worktreePath) return;

    const project = this.sessionManager.getProjectForSession(sessionId);
    if (!project?.path) return;

    const ctx = this.sessionManager.getProjectContext(sessionId);
    if (!ctx) return;

    const branchName = await this.getCurrentBranchName(session.worktreePath, ctx.commandRunner);
    if (!branchName) return;

    const cacheKey = `${project.path}:${branchName}`;
    const cached = this.prCache.get(cacheKey);
    if (cached && !cached.pr) {
      this.prCache.delete(cacheKey);
    }
  }

  private async getCurrentBranchName(worktreePath: string, commandRunner: CommandRunner): Promise<string | null> {
    try {
      const branchName = await currentBranch(worktreePath, commandRunner);
      if (branchName) return branchName;
    } catch {
      // Fall back to the worktree folder name below.
    }

    return worktreePath.replace(/\\/g, '/').split('/').pop() || null;
  }

  private schedulePrEnrichment(sessionId: string, immediate = false): void {
    if (this.prEnrichmentTimers.has(sessionId)) return;

    const jitter = immediate || sessionId === this.activeSessionId
      ? 0
      : Math.floor(Math.random() * this.PR_ENRICHMENT_JITTER_MS);

    const timer = setTimeout(() => {
      this.prEnrichmentTimers.delete(sessionId);
      this.lookupPrForPane(sessionId).catch(() => {
        // PR enrichment is best-effort; fetchPrForSession records misses in cache.
      });
    }, jitter);

    this.prEnrichmentTimers.set(sessionId, timer);
  }

  async lookupPrForPane(sessionId: string): Promise<PrLookupResult | undefined> {
    return (await this.lookupPrsForPanes([sessionId])).get(sessionId);
  }

  /** Startup and the Session monitor share the same cache and serialized GitHub slot. */
  async lookupPrsForPanes(ids: string[]): Promise<Map<string, PrLookupResult>> {
    const results = new Map<string, PrLookupResult>();
    const projects = new Map<string, string[]>();
    for (const id of ids) {
      const path = this.sessionManager.getProjectForSession(id)?.path;
      if (!path) continue;
      const group = projects.get(path) ?? [];
      group.push(id);
      projects.set(path, group);
    }
    for (const [path, panes] of projects) {
      for (let start = 0; start < panes.length; start += BRANCH_BATCH_SIZE) {
        await this.withGithubSlot(async () => {
          const branches = new Map<string, string>();
          let runner: CommandRunner | undefined;
          for (const id of panes.slice(start, start + BRANCH_BATCH_SIZE)) {
            const pane = await this.sessionManager.getSession(id);
            const ctx = this.sessionManager.getProjectContext(id);
            if (!pane?.worktreePath || !ctx || ctx.project.path !== path) continue;
            runner = ctx.commandRunner;
            const branch = await this.getCurrentBranchName(pane.worktreePath, runner);
            if (branch) branches.set(id, branch);
          }
          if (!runner) return;
          const found = await this.fetchBranchPrs([...branches.values()], path, runner);
          for (const [id, branch] of branches) {
            const result = found.get(branch);
            if (!result) continue;
            results.set(id, result);
            if (result.ok) this.applyPrResult(id, result.pr);
          }
        });
      }
    }
    return results;
  }

  private applyPrResult(sessionId: string, prData: PrData | undefined): void {
    const currentStatus = this.cache[sessionId]?.status;
    if (!currentStatus) return;

    if (prData?.prNumber !== undefined) {
      if (
        currentStatus.prNumber !== prData.prNumber ||
        currentStatus.prUrl !== prData.prUrl ||
        currentStatus.prState !== prData.prState ||
        currentStatus.prIsDraft !== prData.prIsDraft ||
        currentStatus.prTitle !== prData.prTitle ||
        currentStatus.prBody !== prData.prBody
      ) {
        const enrichedStatus = {
          ...currentStatus,
          prNumber: prData.prNumber,
          prUrl: prData.prUrl,
          prTitle: prData.prTitle,
          prState: prData.prState,
          prIsDraft: prData.prIsDraft,
          prBody: prData.prBody
        };
        const lastChecked = this.cache[sessionId].lastChecked;
        this.cache[sessionId] = {
          status: enrichedStatus,
          lastChecked
        };
        this.persistCachedStatus(sessionId, enrichedStatus, lastChecked);
        this.emit('git-status-updated', sessionId, enrichedStatus);
      }
      return;
    }

    if (currentStatus.prNumber !== undefined) {
      const clearedStatus = this.clearPrFields(currentStatus);
      const lastChecked = this.cache[sessionId].lastChecked;
      this.cache[sessionId] = {
        status: clearedStatus,
        lastChecked
      };
      this.persistCachedStatus(sessionId, clearedStatus, lastChecked);
      this.emit('git-status-updated', sessionId, clearedStatus);
    }
  }

  /**
   * Refresh git status for all active sessions (called manually, not on a timer)
   */
  async refreshAllSessions(): Promise<void> {
    try {
      const sessions = await this.sessionManager.getAllSessions();
      const activeSessions = sessions.filter(s => 
        !s.archived && s.status !== 'error' && s.worktreePath
      );

      this.gitLogger.logPollStart(activeSessions.length);
      
      // Immediately show loading for all sessions so user sees refresh happening
      activeSessions.forEach(session => {
        this.emitThrottled(session.id, 'loading');
      });

      // Process sessions with concurrent limiting
      let successCount = 0;
      let errorCount = 0;
      
      const results = await Promise.allSettled(
        activeSessions.map(session => 
          this.executeWithLimit(() => this.refreshSessionGitStatus(session.id, false)) // false = not user initiated
        )
      );
      
      results.forEach((result) => {
        if (result.status === 'fulfilled' && result.value) {
          successCount++;
        } else {
          errorCount++;
        }
      });
      
      this.gitLogger.logPollComplete(successCount, errorCount);
    } catch (error) {
      this.logger?.error('[GitStatus] Critical error during refresh:', error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Cancel git status operations for a session
   */
  cancelSessionGitStatus(sessionId: string): void {
    // Cancel any active fetch for this session
    const controller = this.abortControllers.get(sessionId);
    if (controller) {
      controller.abort();
      this.abortControllers.delete(sessionId);
    }
    
    // Clear from loading state by emitting loading false
    this.setGitStatusLoading(sessionId, false);
    
    // Clear any pending debounce timer
    this.cancelRefreshDebounce(sessionId);
  }
  
  /**
   * Helper to set git status loading state
   */
  private setGitStatusLoading(sessionId: string, loading: boolean): void {
    if (!loading) {
      // Emit that loading has stopped
      this.emit('git-status-loading', sessionId);
    }
  }

  /**
   * Cancel git status operations for multiple sessions
   */
  cancelMultipleGitStatus(sessionIds: string[]): void {
    sessionIds.forEach(id => this.cancelSessionGitStatus(id));
  }

  /**
   * Quick check if git status actually changed using fast plumbing commands
   * Returns true if status is different from cached, false if unchanged
   */
  private async hasGitStatusChanged(sessionId: string, worktreePath: string): Promise<boolean> {
    if (isHomeDirectory(worktreePath)) return true;
    const cached = this.cache[sessionId];
    if (!cached) return true;
    // Two dirty trees can differ in files, line counts or conflicts, so only two clean ones can skip the refresh.
    if (cached.status.hasUncommittedChanges || cached.status.hasUntrackedFiles) return true;
    
    try {
      const ctx = this.sessionManager.getProjectContext(sessionId);

      // Quick check using plumbing commands
      const quickStatus = await this.dependencies.fastCheckWorkingDirectory(worktreePath, ctx?.commandRunner.wslContext);

      if (quickStatus.hasModified || quickStatus.hasStaged || quickStatus.hasUntracked) return true;

      // Both are clean: check if ahead/behind changed
      if (ctx) {
        const session = await this.sessionManager.getSession(sessionId);
        const comparisonBranch = session
          ? await this.worktreeManager.getSessionComparisonBranch(session, ctx)
          : await this.worktreeManager.getProjectMainBranch(ctx.project.path, ctx.commandRunner);
        const { ahead, behind } = await this.dependencies.fastGetAheadBehind(worktreePath, comparisonBranch, ctx.commandRunner.wslContext);

        if ((cached.status.ahead || 0) !== ahead || (cached.status.behind || 0) !== behind) {
          return true;
        }
      }
      
      return false;
    } catch {
      // On any error, assume we need to refresh
      return true;
    }
  }

  /**
   * Fetch git status for a session
   */
  private async fetchGitStatus(sessionId: string): Promise<GitStatus | null> {
    // Create abort controller for this operation
    const abortController = new AbortController();
    this.abortControllers.get(sessionId)?.abort();
    this.abortControllers.set(sessionId, abortController);
    
    try {
      const session = await this.sessionManager.getSession(sessionId);
      if (!session || !session.worktreePath) {
        return null;
      }
      
      if (isHomeDirectory(session.worktreePath)) {
        this.logger?.warn(`[GitStatus] ${HOME_GIT_SCAN_WARNING}`);
        return { state: 'unknown', lastChecked: new Date().toISOString() };
      }

      // Check if operation was cancelled
      if (abortController.signal.aborted) {
        return null;
      }
      
      this.gitLogger.logSessionFetch(sessionId, false);

      const ctx = this.sessionManager.getProjectContext(sessionId);
      if (!ctx) {
        return null;
      }

      // Stage 1: working directory plumbing check and comparison branch resolution are independent.
      const [quickStatus, comparisonBranch] = await Promise.all([
        this.dependencies.fastCheckWorkingDirectory(session.worktreePath, ctx.commandRunner.wslContext),
        this.worktreeManager.getSessionComparisonBranch(session, ctx),
      ]);
      const hasUncommittedChanges = quickStatus.hasModified || quickStatus.hasStaged;
      const hasUntrackedFiles = quickStatus.hasUntracked;
      const hasMergeConflicts = quickStatus.hasConflicts;

      // Stage 2: diff stats (only when dirty), last fetch time, and ahead/behind count are independent.
      const [quickStats, fetchedAt, { ahead, behind }] = await Promise.all([
        hasUncommittedChanges
          ? this.dependencies.fastGetDiffStats(session.worktreePath, ctx.commandRunner.wslContext)
          : Promise.resolve({ filesChanged: 0, additions: 0, deletions: 0 }),
        lastBaseFetchedAt(ctx.project.path, comparisonBranch, ctx.commandRunner),
        this.dependencies.fastGetAheadBehind(session.worktreePath, comparisonBranch, ctx.commandRunner.wslContext),
      ]);
      const uncommittedDiff = {
        stats: {
          filesChanged: quickStats.filesChanged,
          additions: quickStats.additions,
          deletions: quickStats.deletions,
        },
      };

      // Get total additions/deletions for all commits in the branch (compared to comparison branch)
      let totalCommitAdditions = 0;
      let totalCommitDeletions = 0;
      let totalCommitFilesChanged = 0;
      if (ahead > 0) {
        // Use git diff --shortstat for commit statistics
        try {
          const statLine = (await ctx.commandRunner.execFile('git', ['diff', '--shortstat', '--end-of-options', `${comparisonBranch}...HEAD`, '--'], session.worktreePath, { silent: true })).stdout.trim();
          if (statLine) {
            const filesMatch = statLine.match(/(\d+) files? changed/);
            const additionsMatch = statLine.match(/(\d+) insertions?\(\+\)/);
            const deletionsMatch = statLine.match(/(\d+) deletions?\(-\)/);
            
            totalCommitFilesChanged = filesMatch ? parseInt(filesMatch[1], 10) : 0;
            totalCommitAdditions = additionsMatch ? parseInt(additionsMatch[1], 10) : 0;
            totalCommitDeletions = deletionsMatch ? parseInt(deletionsMatch[1], 10) : 0;
          }
        } catch {
          // Keep defaults of 0 if command fails
        }
      }

      // Determine the overall state and secondary states
      let state: GitStatus['state'] = 'clean';
      const secondaryStates: GitStatus['secondaryStates'] = [];
      
      // Priority order for primary state: conflict > diverged > modified > ahead > behind > untracked > clean
      if (hasMergeConflicts) {
        state = 'conflict';
      } else if (ahead > 0 && behind > 0) {
        state = 'diverged';
      } else if (hasUncommittedChanges) {
        state = 'modified';
        if (ahead > 0) secondaryStates.push('ahead');
        if (behind > 0) secondaryStates.push('behind');
      } else if (ahead > 0) {
        state = 'ahead';
        if (hasUntrackedFiles) secondaryStates.push('untracked');
      } else if (behind > 0) {
        state = 'behind';
        if (hasUncommittedChanges) secondaryStates.push('modified');
        if (hasUntrackedFiles) secondaryStates.push('untracked');
      } else if (hasUntrackedFiles) {
        state = 'untracked';
      }
      
      // IMPORTANT: Even if state is 'clean', we still want to show commit count
      // A 'clean' branch can still have commits not in main!

      // Determine if ready to merge (ahead with no uncommitted changes or untracked files)
      const isReadyToMerge = ahead > 0 && !hasUncommittedChanges && !hasUntrackedFiles && behind === 0;

      // `ahead` from `rev-list --left-right --count <base>...HEAD` is identical to `rev-list --count <base>..HEAD`.
      const totalCommits = ahead;

      const result = {
        state,
        ahead: ahead > 0 ? ahead : undefined,
        behind: behind > 0 ? behind : undefined,
        additions: uncommittedDiff.stats.additions > 0 ? uncommittedDiff.stats.additions : undefined,
        deletions: uncommittedDiff.stats.deletions > 0 ? uncommittedDiff.stats.deletions : undefined,
        filesChanged: uncommittedDiff.stats.filesChanged > 0 ? uncommittedDiff.stats.filesChanged : undefined,
        lastChecked: new Date().toISOString(),
        isReadyToMerge,
        hasUncommittedChanges,
        hasUntrackedFiles,
        secondaryStates: secondaryStates.length > 0 ? secondaryStates : undefined,
        // Include commit statistics if ahead of main
        commitAdditions: totalCommitAdditions > 0 ? totalCommitAdditions : undefined,
        commitDeletions: totalCommitDeletions > 0 ? totalCommitDeletions : undefined,
        commitFilesChanged: totalCommitFilesChanged > 0 ? totalCommitFilesChanged : undefined,
        // Total commits in branch
        totalCommits: totalCommits > 0 ? totalCommits : undefined,
        lastFetchedAt: fetchedAt === undefined ? undefined : new Date(fetchedAt).toISOString(),
      };
      
      if (abortController.signal.aborted) return null;
      this.gitLogger.logSessionSuccess(sessionId);
      return result;
    } catch (error) {
      
      // Check if this was a cancellation
      if (abortController.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        this.gitLogger.logSessionFetch(sessionId, true); // cancelled
        return null;
      }
      
      this.gitLogger.logSessionError(sessionId, error instanceof Error ? error : new Error(String(error)));
      return {
        state: 'unknown',
        lastChecked: new Date().toISOString()
      };
    } finally {
      if (this.abortControllers.get(sessionId) === abortController) {
        this.abortControllers.delete(sessionId);
      }
    }
  }

  /**
   * Update cache with new status
   */
  private updateCache(sessionId: string, status: GitStatus): GitStatus {
    const statusToStore = this.mergePreservedPrFields(sessionId, status);
    const previousStatus = this.cache[sessionId]?.status;
    const hasChanged = !previousStatus || JSON.stringify(previousStatus) !== JSON.stringify(statusToStore);
    const lastChecked = Date.now();
    
    this.cache[sessionId] = {
      status: statusToStore,
      lastChecked
    };
    this.persistCachedStatus(sessionId, statusToStore, lastChecked);

    // Only emit event if status actually changed
    if (hasChanged) {
      this.emitThrottled(sessionId, 'updated', statusToStore);
    }
    return statusToStore;
  }

  private mergePreservedPrFields(sessionId: string, nextStatus: GitStatus): GitStatus {
    if (nextStatus.prNumber !== undefined) return nextStatus;

    const previousStatus = this.cache[sessionId]?.status;
    if (previousStatus?.prNumber === undefined) return nextStatus;

    return {
      ...nextStatus,
      prNumber: previousStatus.prNumber,
      prUrl: previousStatus.prUrl,
      prTitle: previousStatus.prTitle,
      prState: previousStatus.prState,
      prIsDraft: previousStatus.prIsDraft,
      prBody: previousStatus.prBody,
    };
  }

  private clearPrFields(status: GitStatus): GitStatus {
    const cleared = { ...status };
    for (const field of PR_FIELDS) {
      delete cleared[field];
    }
    return cleared;
  }

  private shouldSchedulePrEnrichment(status: GitStatus): boolean {
    return Boolean(
      status.prNumber ||
      status.ahead ||
      status.isReadyToMerge ||
      status.commitFilesChanged ||
      status.commitAdditions ||
      status.commitDeletions ||
      status.filesChanged ||
      status.additions ||
      status.deletions
    );
  }

  /**
   * Clear cache for a session
   */
  clearSessionCache(sessionId: string): void {
    delete this.cache[sessionId];

    // L5: drain pendingEvents. Key is plain sessionId
    // (verified at line 906 where it is set).
    this.pendingEvents.delete(sessionId);

    // L5: drain refreshDebounceTimers and their waiters
    this.cancelRefreshDebounce(sessionId);

    // L5: drain abortControllers
    const ac = this.abortControllers.get(sessionId);
    if (ac) {
      ac.abort();
      this.abortControllers.delete(sessionId);
    }

    const prTimer = this.prEnrichmentTimers.get(sessionId);
    if (prTimer) {
      clearTimeout(prTimer);
      this.prEnrichmentTimers.delete(sessionId);
    }

    try {
      this.databaseService?.deleteSessionGitStatusCache(sessionId);
    } catch (error) {
      this.logger?.error(`[GitStatus] Failed to delete persisted status cache for ${sessionId}:`, error instanceof Error ? error : new Error(String(error)));
    }

    // L3: stop the file watcher for this session. No-op for
    // non-active sessions (they never had a watcher started).
    this.fileWatcher.stopWatching(sessionId);
  }

  /**
   * Clear all cached status
   */
  clearAllCache(): void {
    this.cache = {};
    this.prEnrichmentTimers.forEach(timer => clearTimeout(timer));
    this.prEnrichmentTimers.clear();
    try {
      this.databaseService?.clearSessionGitStatusCache();
    } catch (error) {
      this.logger?.error('[GitStatus] Failed to clear persisted status cache:', error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Emit a throttled event to prevent UI flooding
   * @param sessionId The session ID
   * @param type The event type (loading or updated)
   * @param data Optional data for updated events
   */
  private emitThrottled(sessionId: string, type: 'loading' | 'updated', data?: GitStatus): void {
    // Store the pending event
    this.pendingEvents.set(sessionId, { type, data });
    
    // If we don't have a throttle timer, start one
    if (!this.eventThrottleTimer) {
      this.eventThrottleTimer = setTimeout(() => {
        // Batch emit all pending events
        const eventsToEmit = new Map(this.pendingEvents);
        this.pendingEvents.clear();
        this.eventThrottleTimer = null;
        
        // Group events by type for batch emission
        const loadingEvents: string[] = [];
        const updatedEvents: Array<{ sessionId: string; status: GitStatus }> = [];
        
        eventsToEmit.forEach((event, id) => {
          if (event.type === 'loading') {
            loadingEvents.push(id);
          } else if (event.type === 'updated' && event.data) {
            updatedEvents.push({ sessionId: id, status: event.data });
          }
        });
        
        // Emit batch events
        if (loadingEvents.length > 0) {
          this.emit('git-status-loading-batch', loadingEvents);
        }
        if (updatedEvents.length > 0) {
          this.emit('git-status-updated-batch', updatedEvents);
        }
        
        // Also emit individual events for backward compatibility
        eventsToEmit.forEach((event, id) => {
          if (event.type === 'loading') {
            this.emit('git-status-loading', id);
          } else if (event.type === 'updated' && event.data) {
            this.emit('git-status-updated', id, event.data);
          }
        });
      }, this.EVENT_THROTTLE_MS);
    }
  }

  /**
   * Execute an operation with FIFO concurrency limiting.
   * @param operation The operation to execute
   */
  private async executeWithLimit<T>(operation: () => Promise<T>): Promise<T> {
    if (this.activeOperations >= this.MAX_CONCURRENT_OPERATIONS) {
      await new Promise<void>(resolve => {
        this.operationQueue.push(resolve);
      });
    } else {
      this.activeOperations++;
    }

    try {
      return await operation();
    } finally {
      const next = this.operationQueue.shift();
      if (next) {
        next();
      } else {
        this.activeOperations--;
      }
    }
  }

  /**
   * Runs a GitHub CLI operation in the same one-at-a-time slot as PR enrichment, so other
   * services' `gh` calls (the Session PR monitor) never overlap Pane's own PR lookups.
   */
  async withGithubSlot<T>(operation: () => Promise<T>): Promise<T> {
    return this.executePrEnrichmentWithLimit(operation);
  }

  private async executePrEnrichmentWithLimit<T>(operation: () => Promise<T>): Promise<T> {
    if (this.activePrEnrichmentOperations >= this.MAX_CONCURRENT_PR_ENRICHMENT) {
      await new Promise<void>(resolve => {
        this.prEnrichmentQueue.push(resolve);
      });
    } else {
      this.activePrEnrichmentOperations++;
    }

    try {
      return await operation();
    } finally {
      const next = this.prEnrichmentQueue.shift();
      if (next) {
        next();
      } else {
        this.activePrEnrichmentOperations--;
      }
    }
  }
}

async function listBranchPrs(branches: string[], path: string, runner: CommandRunner) {
  if (branches.length === 1) {
    const { stdout } = await runner.execFile('gh',
      ['pr', 'list', '--head', branches[0], '--state', 'all', '--json', 'number,url,title,state,isDraft,body,headRefOid', '--limit', String(BRANCH_PR_LIST_LIMIT)],
      path, { timeout: 5000 });
    return [decodeBoundary(JSON.parse(stdout.trim() || '[]'), githubPrListSchema)];
  }
  // Pass branch names as raw variables, including names containing quotes or GraphQL syntax.
  const variables = branches.map((_, i) => `$b${i}:String!`);
  const fields = branches.map((_, i) =>
    `b${i}:pullRequests(headRefName:$b${i},first:${BRANCH_PR_LIST_LIMIT},orderBy:{field:CREATED_AT,direction:DESC}){nodes{number url title state isDraft body headRefOid}}`);
  const query = `query($owner:String!,$name:String!,${variables.join(',')}){repository(owner:$owner,name:$name){${fields.join(' ')}}}`;
  const { stdout } = await runner.execFile('gh', [
    'api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `query=${query}`,
    ...branches.flatMap((branch, i) => ['-f', `b${i}=${branch}`]),
  ], path, { timeout: 5000 });
  const { data } = decodeBoundary(JSON.parse(stdout), githubBranchBatchSchema);
  return branches.map((_, i) => data.repository[`b${i}`]?.nodes);
}
