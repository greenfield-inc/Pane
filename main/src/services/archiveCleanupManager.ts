import { randomUUID } from 'crypto';
import path from 'path';
import type { ArchiveCleanupJob } from '../database/archiveCleanup';
import type { DatabaseService } from '../database/database';
import type { Session } from '../database/models';
import type { SessionManager } from './sessionManager';
import type { ArchiveProgressManager } from './archiveProgressManager';
import type { ArchiveProgressTask } from '../../../shared/types/archiveProgress';
import { classifyWorktree } from './worktreeTrash';
import { stopFsmonitorDaemon } from './gitPerformanceConfig';
import { forgetWorktree, listWorktreePaths } from './gitPlumbingCommands';
import { detectProjectConfig } from './projectConfigDetector';
import { archiveFs, archiveErrorCode, archiveFailure, archivePathKey, directoryIdentity, purgeArchiveBatch, type ArchivePurgeCursor } from './archiveCleanupFilesystem';
import { getAppSubdirectory } from '../utils/appDirectory';
import { withArchiveRepositoryKey } from './archiveRepositoryLock';
import { ArchiveProcessTracker, type ArchiveProcessIdentity } from './archiveProcessTracker';
import { archiveStrayRoots, findStrayProcesses, type ArchiveStrayProcess, type FindStrayProcessesOptions } from './archiveStrayProcesses';
import { preserveAgentLogs } from './archiveRetention';
import { PANE_SCRATCH_FOLDER } from '../../../shared/constants/paneFolders';
import { PaneError, paneErrorText, reasonOf } from '../../../shared/paneError';

/** The fields a cleanup job persists for each process; the job schema names every one. */
const jobProcesses = (identities: readonly ArchiveProcessIdentity[]): NonNullable<ArchiveCleanupJob['processes']> =>
  identities.map(({ pid, parent, started, kernelStart }) => ({ pid, parent, started, kernelStart }));

/** File-system errors a short wait usually clears (a lock, a scanner); the cleanup job retries them. */
const RETRYABLE_CLEANUP_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);

type CleanupStore = Pick<DatabaseService, 'getArchiveCleanupJobs' | 'saveArchiveCleanupJob' | 'deleteCompletedArchiveCleanupJobs' | 'getSession'>;
type CleanupSessions = Pick<SessionManager, 'getProjectContextByProjectId' | 'runArchiveScript'>;

type StrayProcessFinder = (roots: readonly string[], options?: FindStrayProcessesOptions) => Promise<ArchiveStrayProcess[]>;

/**
 * The worktree folder a job has not finished removing: at its own path until it is moved, then in
 * quarantine. None once only the Pane's artifacts are left (the worktree is gone by then), or when
 * the job never removes a worktree.
 */
function remainingFolder(job: ArchiveCleanupJob): string | undefined {
  if (!job.removeWorktree || job.phase === 'artifacts') return undefined;
  return (job.phase === 'purge' ? job.quarantine : job.source) || undefined;
}

/** Explicit intents only. There is deliberately no scan of archived sessions. */
export class ArchiveCleanupManager {
  private jobs = new Map<string, ArchiveCleanupJob>();
  private active = new Set<string>();
  private repositories = new Set<string>();
  private waitingForTeardown = new Set<string>();
  private inFlight = new Set<Promise<void>>();
  private teardownCallbacks = new Map<string, (tracker: ArchiveProcessTracker, job: ArchiveCleanupJob) => Promise<void>>();
  private teardownSession?: (sessionId: string, tracker: ArchiveProcessTracker, job: ArchiveCleanupJob) => Promise<void>;
  private processRoots: (sessionId: string) => number[] = () => [];
  private purgeCursors = new Map<string, ArchivePurgeCursor>();
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(
    private db: CleanupStore,
    private sessions: CleanupSessions,
    private progress: ArchiveProgressManager,
    private findStrays: StrayProcessFinder = findStrayProcesses,
  ) {
    for (const job of db.getArchiveCleanupJobs()) this.jobs.set(job.sessionId, job);
    progress.setDurableTasks(() => this.getTasks());
  }

  supports(session: Session): boolean {
    const context = session.project_id ? this.sessions.getProjectContextByProjectId(session.project_id) : null;
    return context?.pathResolver.environment !== 'wsl' && !context?.commandRunner.wslContext;
  }

  setTeardownHandler(handler: (sessionId: string, tracker: ArchiveProcessTracker, job: ArchiveCleanupJob) => Promise<void>): void {
    this.teardownSession = handler;
  }

  setProcessRootsHandler(handler: (sessionId: string) => number[]): void {
    this.processRoots = handler;
  }

  async prepare(session: Session, removeWorktree: boolean, externalRemovalApproved: boolean): Promise<ArchiveCleanupJob> {
    const job = await this.preparePath(session, removeWorktree, externalRemovalApproved);
    // Capture before the atomic archive/intent commit. A capture failure leaves
    // the session active; a crash after commit retains the known process tree.
    job.processes = [];
    await new ArchiveProcessTracker([], identities => { job.processes = jobProcesses(identities); })
      .capture(this.processRoots(session.id));
    return job;
  }

  private async preparePath(session: Session, removeWorktree: boolean, externalRemovalApproved: boolean): Promise<ArchiveCleanupJob> {
    const context = session.project_id ? this.sessions.getProjectContextByProjectId(session.project_id) : null;
    const id = randomUUID();
    const job: ArchiveCleanupJob = {
      id, sessionId: session.id, sessionName: session.name, worktreeName: session.worktree_name || '',
      projectName: context?.project.name ?? '', projectId: session.project_id ?? undefined,
      projectPath: context?.project.path ?? '', source: session.worktree_path || '',
      repository: `artifacts:${session.id}`, quarantine: '', gitDirectory: '', identity: '',
      removeWorktree, externalRemovalApproved, status: 'queued', phase: 'script',
      scriptStarted: false, scriptFinished: false, attempts: 0, nextAttempt: 0,
      startTime: new Date().toISOString(), endTime: undefined, error: undefined, errorCode: undefined, processes: undefined,
    };
    if (!removeWorktree) return job;
    try {
      if (!context) throw new Error('Project is unavailable; cleanup needs its original project');
      if (context.pathResolver.environment === 'wsl' || context.commandRunner.wslContext) {
        throw new Error('Automatic durable cleanup is unavailable for WSL paths; the archived worktree is preserved');
      }
      if (session.is_main_repo) throw new Error('Cannot clean up a main checkout');
      if (session.worktree_ownership === 'external' && !externalRemovalApproved) throw new Error('External worktree removal was not approved');
      const identity = await directoryIdentity(job.source);
      if (identity === undefined) {
        const { stdout } = await context.commandRunner.execFile('git', ['rev-parse', '--git-common-dir'], job.projectPath, { silent: true, timeout: 30000 });
        job.repository = await archiveFs.realpath(path.resolve(job.projectPath, stdout.trim()));
        job.quarantine = path.join(job.repository, 'pane-archive-cleanup', id);
        job.phase = 'detach';
        job.scriptFinished = true;
        return job;
      }
      job.source = await archiveFs.realpath(job.source);
      job.identity = identity;
      const classification = await classifyWorktree(job.source, job.projectPath, context.commandRunner);
      if (classification.kind === 'unknown' && classification.cause) throw classification.cause;
      if (classification.kind !== 'linked') throw new Error(`Expected a linked worktree; found ${classification.kind}`);
      job.repository = classification.commonDirectory;
      job.gitDirectory = classification.gitDirectory;
      // Separate from legacy pane-trash, whose opportunistic sweeper must not
      // race a durable job or erase its crash-reconciliation evidence.
      job.quarantine = path.join(job.repository, 'pane-archive-cleanup', id);
      await this.checkGitIdentity(job);
    } catch (error) {
      // Unsupported/foreign paths never become archived intents that trap
      // Restore. No teardown or filesystem mutation has begun at this point.
      if (!job.identity || !job.quarantine) throw error;
      job.status = 'failed';
      job.error = paneErrorText(archiveFailure(error));
      job.endTime = new Date().toISOString();
    }
    return job;
  }

  /** Called immediately after the atomic archive/intent commit, before awaiting teardown. */
  enqueue(job: ArchiveCleanupJob, teardown: (tracker: ArchiveProcessTracker, job: ArchiveCleanupJob) => Promise<void>): void {
    this.jobs.set(job.sessionId, job);
    this.teardownCallbacks.set(job.sessionId, teardown);
    this.waitingForTeardown.add(job.sessionId);
    this.publish();
    const tracker = new ArchiveProcessTracker([...(job.processes ?? [])], identities => {
      job.processes = jobProcesses(identities);
      this.save(job);
    });
    const pending = Promise.resolve().then(async () => {
      if (job.processes === undefined) throw new Error('Process capture is missing; automatic cleanup cannot verify pre-crash processes');
      if (job.removeWorktree && job.source) {
        await tracker.captureStrays(archiveStrayRoots(job.sessionId, job.source), this.findStrays)
          .catch(error => console.warn(`[ArchiveCleanup] could not find processes running from ${job.source}:`, error));
      }
      await teardown(tracker, job);
      await tracker.terminateSurvivors();
      await tracker.verifyExited();
    });
    const waiting = pending.then(() => {
      this.waitingForTeardown.delete(job.sessionId);
      this.publish();
      this.schedule();
    }, error => {
      this.waitingForTeardown.delete(job.sessionId);
      this.fail(job, new Error(`Terminal teardown failed: ${String(error)}`));
    }).finally(() => this.inFlight.delete(waiting));
    this.inFlight.add(waiting);
  }

  start(): void {
    for (const job of this.jobs.values()) {
      if (job.status === 'completed') continue;
      const interruptedScript = job.scriptStarted && !job.scriptFinished;
      if (job.status === 'failed') {
        // A folder something held open: whatever held it has usually gone with the last Pane
        // process (Pane's own handles always have), so one more try needs no click.
        if (interruptedScript || !RETRYABLE_CLEANUP_CODES.has(job.errorCode ?? '')) continue;
        job.attempts = 0;
        job.nextAttempt = 0;
        job.endTime = undefined;
      }
      if (interruptedScript) {
        this.fail(job, new Error('Archive script was interrupted. Retry cleanup explicitly skips the interrupted script.'));
      } else {
        job.status = 'queued';
        this.save(job);
        this.enqueue(job, (tracker, current) => this.teardownSession?.(current.sessionId, tracker, current) ?? Promise.resolve());
      }
    }
    this.schedule();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await Promise.all(this.inFlight);
  }

  retry(sessionId: string, skipInterruptedScript: boolean): void {
    const job = this.jobs.get(sessionId);
    if (!job || job.status !== 'failed' || this.active.has(sessionId) || this.waitingForTeardown.has(sessionId)) {
      throw new Error('Cleanup is not ready to retry');
    }
    if (job.scriptStarted && !job.scriptFinished) {
      if (!skipInterruptedScript) throw new Error('Retry must explicitly skip the interrupted archive script');
      job.scriptFinished = true;
      job.phase = 'detach';
    }
    job.status = 'queued';
    job.attempts = 0;
    job.nextAttempt = 0;
    job.endTime = undefined;
    job.errorCode = undefined;
    this.save(job);
    const teardown = this.teardownCallbacks.get(sessionId)
      ?? (this.teardownSession ? (tracker: ArchiveProcessTracker, current: ArchiveCleanupJob) => this.teardownSession!(sessionId, tracker, current) : undefined);
    if (teardown) this.enqueue(job, teardown);
    else this.enqueue(job, async () => {});
  }

  /** Deletes finished job rows: one session's, or all (older clients' Clear completed). Failed and unfinished jobs stay; the archived Pane is untouched. */
  dismissCompleted(sessionId?: string): void {
    this.db.deleteCompletedArchiveCleanupJobs(sessionId);
    for (const job of [...this.jobs.values()]) {
      if (job.status === 'completed' && (sessionId === undefined || job.sessionId === sessionId)) this.jobs.delete(job.sessionId);
    }
    this.publish();
  }

  assertRestorable(sessionId: string): void {
    const job = this.jobs.get(sessionId);
    if (job && (job.status !== 'completed' || this.active.has(sessionId))) {
      throw new Error('Finish archive cleanup using Retry cleanup before restoring this pane');
    }
  }

  async assertPathAvailable(target: string): Promise<void> {
    const parent = await archiveFs.realpath(path.dirname(target)).catch(() => path.dirname(target));
    const key = archivePathKey(path.join(parent, path.basename(target)));
    for (const job of this.jobs.values()) {
      const source = archivePathKey(job.source);
      if (job.removeWorktree && job.status !== 'completed'
        && (key === source || key.startsWith(`${source}${path.sep}`) || source.startsWith(`${key}${path.sep}`))) {
        throw new Error('This worktree path is reserved by unfinished archive cleanup');
      }
    }
  }

  getTasks(): ArchiveProgressTask[] {
    const jobs = [...this.jobs.values()];
    const recentCompleted = jobs.filter(job => job.status === 'completed').slice(-10);
    const now = Date.now();
    return [...jobs.filter(job => job.status !== 'completed'), ...recentCompleted].map(job => ({
      sessionId: job.sessionId, sessionName: job.sessionName, worktreeName: job.worktreeName, projectName: job.projectName,
      status: this.taskStatus(job, now),
      startTime: job.startTime, endTime: job.endTime, error: job.error,
      trashDeletion: job.phase === 'purge' ? 'pending' : job.status === 'completed' ? 'done' : undefined,
      cleanupId: job.id, attempts: job.attempts, nextAttempt: job.nextAttempt || undefined,
      remainingPath: remainingFolder(job),
      interruptedScript: job.scriptStarted && !job.scriptFinished,
    }));
  }

  /**
   * A purge runs in short batches, and the job goes back to `queued` between
   * them so other repositories get a turn. Only a job that hasn't started, or
   * one waiting out a retry, reads as queued; any other keeps showing its
   * phase, so the row doesn't flip between "Queued" and "Removing worktree".
   */
  private taskStatus(job: ArchiveCleanupJob, now: number): ArchiveProgressTask['status'] {
    if (this.waitingForTeardown.has(job.sessionId)) return 'pending';
    const between = job.status === 'queued' && job.phase !== 'script' && job.nextAttempt <= now;
    if (job.status !== 'running' && !between) return job.status;
    return job.phase === 'script' ? 'running-archive-script' : job.phase === 'artifacts' ? 'cleaning-artifacts' : 'removing-worktree';
  }

  private save(job: ArchiveCleanupJob): void {
    this.db.saveArchiveCleanupJob(job);
    if (job.status === 'completed') {
      this.teardownCallbacks.delete(job.sessionId);
      this.purgeCursors.delete(job.id);
      const completed = [...this.jobs.values()].filter(item => item.status === 'completed')
        .sort((a, b) => (b.endTime ?? '').localeCompare(a.endTime ?? ''));
      for (const old of completed.slice(10)) this.jobs.delete(old.sessionId);
    }
    this.publish();
  }

  private publish(): void { this.progress.publishDurableTasks(); }

  private fail(job: ArchiveCleanupJob, cause: unknown): void {
    this.purgeCursors.delete(job.id);
    job.status = 'failed';
    job.errorCode = archiveErrorCode(cause);
    const reason = paneErrorText(archiveFailure(cause));
    const remaining = remainingFolder(job);
    job.error = (RETRYABLE_CLEANUP_CODES.has(job.errorCode ?? '') && remaining
      ? `Something still has a file open in ${remaining}, so the folder is still on disk (${reason}). Close what is using it, then choose Retry cleanup; Pane also retries when it next starts.`
      : reason).slice(0, 2000);
    job.endTime = new Date().toISOString();
    this.save(job);
  }

  private schedule(): void {
    if (this.stopped) return;
    clearTimeout(this.timer);
    // One reading of the clock: a job due between two readings would be neither started nor timed.
    const now = Date.now();
    // Moving each dispatched job to the end gives other jobs/repositories a
    // turn between purge batches and retries. At most one job per repository.
    for (const job of [...this.jobs.values()]) {
      if (this.active.size >= 2) break;
      const key = archivePathKey(job.repository);
      if (job.status !== 'queued' || this.waitingForTeardown.has(job.sessionId)
        || this.repositories.has(key) || job.nextAttempt > now) continue;
      this.jobs.delete(job.sessionId);
      this.jobs.set(job.sessionId, job);
      this.active.add(job.sessionId);
      this.repositories.add(key);
      const execution = this.run(job).catch(error => this.fail(job, error)).finally(() => {
        this.active.delete(job.sessionId);
        this.repositories.delete(key);
        this.inFlight.delete(execution);
        this.schedule();
      });
      this.inFlight.add(execution);
    }
    // A finished teardown or run calls schedule() itself; only a retry backoff needs a timer.
    const retryAt = Math.min(...[...this.jobs.values()]
      .filter(job => job.status === 'queued' && job.nextAttempt > now)
      .map(job => job.nextAttempt));
    if (retryAt !== Infinity) {
      this.timer = setTimeout(() => this.schedule(), retryAt - now);
      this.timer.unref();
    }
  }

  private async checkGitIdentity(job: ArchiveCleanupJob): Promise<void> {
    const context = job.projectId ? this.sessions.getProjectContextByProjectId(job.projectId) : null;
    if (!context || context.project.path !== job.projectPath) throw new Error('Cleanup project identity changed');
    const classification = await classifyWorktree(job.source, job.projectPath, context.commandRunner);
    if (classification.kind === 'unknown' && classification.cause) throw classification.cause;
    if (classification.kind !== 'linked' || archivePathKey(classification.gitDirectory) !== archivePathKey(job.gitDirectory)
      || archivePathKey(classification.commonDirectory) !== archivePathKey(job.repository)) throw new Error('Worktree Git identity changed');
    try {
      await archiveFs.access(path.join(job.gitDirectory, 'locked'));
    } catch (error) {
      if (archiveErrorCode(error) === 'ENOENT') return;
      throw error;
    }
    throw new Error('Worktree is locked; unlock it before retrying cleanup');
  }

  private async run(job: ArchiveCleanupJob): Promise<void> {
    job.status = 'running';
    this.save(job);
    try {
      if (job.phase === 'script') {
        if (job.removeWorktree && await directoryIdentity(job.source) !== undefined) {
          if (!job.identity || !job.quarantine) throw new Error(job.error ?? 'Worktree identity could not be captured; cleanup is blocked');
          if (await directoryIdentity(job.source) !== job.identity) throw new Error('Worktree directory identity changed');
          await this.checkGitIdentity(job);
          const context = job.projectId ? this.sessions.getProjectContextByProjectId(job.projectId) : null;
          if (!context) throw new Error('Cleanup project is unavailable');
          const detected = context.project.archive_script ? null
            : await detectProjectConfig(job.source, context.pathResolver.environment, context.commandRunner);
          const script = context.project.archive_script || detected?.archive;
          if (script && !job.scriptFinished) {
            // Persist before executing arbitrary user code. Recovery never
            // guesses whether that code ran, nor automatically replays it.
            job.scriptStarted = true;
            this.save(job);
            const result = await this.sessions.runArchiveScript(job.sessionId, script.split('\n').filter(line => line.trim()), job.source, context.commandRunner);
            job.scriptFinished = true;
            this.save(job);
            if (!result.success) throw new Error('Archive script failed; Retry cleanup continues without rerunning it');
          }
        }
        job.scriptFinished = true;
        job.phase = job.removeWorktree ? 'detach' : 'artifacts';
        this.save(job);
      }
      if (job.phase === 'detach') {
        await withArchiveRepositoryKey(job.repository, () => this.detach(job));
        job.phase = 'purge';
        this.save(job);
      }
      if (job.phase === 'purge') {
        const cursor = this.purgeCursors.get(job.id) ?? { stack: [] };
        this.purgeCursors.set(job.id, cursor);
        if (!await purgeArchiveBatch(job.quarantine, job.identity, cursor)) {
          job.status = 'queued';
          this.save(job);
          return;
        }
        job.phase = 'artifacts';
        this.purgeCursors.delete(job.id);
        this.save(job);
      }
      if (job.phase === 'artifacts') {
        const artifacts = getAppSubdirectory('artifacts', job.sessionId);
        const identity = await directoryIdentity(artifacts);
        const cursor = this.purgeCursors.get(job.id) ?? { stack: [] };
        this.purgeCursors.set(job.id, cursor);
        if (identity && !await purgeArchiveBatch(artifacts, identity, cursor)) {
          job.status = 'queued';
          this.save(job);
          return;
        }
        for (const subdir of ['images', 'files']) {
          const directory = getAppSubdirectory(subdir);
          const entries = await archiveFs.readdir(directory).catch((cause: unknown) => {
            if (archiveErrorCode(cause) === 'ENOENT') return [];
            throw cause;
          });
          // Sorted, so a folder whose purge yielded is the first entry left when the job resumes with its cursor.
          for (const entry of entries.filter(name => name.startsWith(`${job.sessionId}_`)).sort()) {
            if (!await this.removeArtifactEntry(directory, entry, cursor)) {
              job.status = 'queued';
              this.save(job);
              return;
            }
          }
        }
        this.purgeCursors.delete(job.id);
        job.status = 'completed';
        job.endTime = new Date().toISOString();
        job.error = undefined;
        job.errorCode = undefined;
        this.save(job);
      }
    } catch (error) {
      job.attempts++;
      if (RETRYABLE_CLEANUP_CODES.has(archiveErrorCode(error) ?? '') && job.attempts < 3) {
        job.status = 'queued';
        job.nextAttempt = Date.now() + job.attempts * 2000;
        job.error = error instanceof Error ? error.message : String(error);
        this.save(job);
      } else this.fail(job, error);
    }
  }

  /**
   * Removes one `<sessionId>_*` entry of the images or files folder. Files and links are unlinked
   * (a link is never followed); a real folder goes through the same guarded batch purge as the
   * worktree. False when the purge yielded and the job must resume with the same cursor.
   */
  private async removeArtifactEntry(directory: string, entry: string, cursor: ArchivePurgeCursor): Promise<boolean> {
    const target = path.join(directory, entry);
    try {
      if (path.basename(entry) !== entry || path.dirname(target) !== directory) throw new Error(`Entry name ${entry} leaves ${directory}`);
      const stat = await archiveFs.lstat(target).catch((cause: unknown) => {
        if (archiveErrorCode(cause) === 'ENOENT') return undefined;
        throw cause;
      });
      if (!stat) return true;
      if (!stat.isDirectory() || stat.isSymbolicLink()) {
        await archiveFs.unlink(target);
        return true;
      }
      const identity = await directoryIdentity(target);
      return identity === undefined || await purgeArchiveBatch(target, identity, cursor);
    } catch (error) {
      // A file held open keeps its code, so the job retries as it does for the worktree.
      if (RETRYABLE_CLEANUP_CODES.has(archiveErrorCode(error) ?? '')) throw error;
      throw new PaneError('ERR_ARCHIVE_ARTIFACT_NOT_REMOVED', `Could not remove ${target}: ${reasonOf(error)}. The worktree is already gone; this Pane's other pasted images and files may remain.`, 'Check that path, then choose Retry cleanup.');
    }
  }

  private async detach(job: ArchiveCleanupJob): Promise<void> {
    const source = await directoryIdentity(job.source);
    const quarantine = await directoryIdentity(job.quarantine);
    if (source !== undefined && quarantine !== undefined) throw new Error('Both source and quarantine exist; cleanup requires inspection');
    if (source !== undefined) {
      if (source !== job.identity) throw new Error('Worktree directory identity changed; refusing to delete a replacement');
      await this.checkGitIdentity(job);
      const context = job.projectId ? this.sessions.getProjectContextByProjectId(job.projectId) : null;
      if (!context) throw new Error('Cleanup project is unavailable');
      await stopFsmonitorDaemon(job.source, context.commandRunner);
      // An agent run with its home in the scratch folder (an isolated QA instance) leaves logs there.
      const scratch = path.join(job.source, ...PANE_SCRATCH_FOLDER.split('/'));
      // A failed move stops this cleanup step: the worktree stays, and the job retries or shows Retry cleanup.
      try {
        await preserveAgentLogs(job.source, scratch, job.sessionId);
      } catch (error) {
        // A briefly locked file keeps its code, so the job retries as it does for the worktree itself.
        if (RETRYABLE_CLEANUP_CODES.has(archiveErrorCode(error) ?? '')) throw error;
        throw new PaneError('ERR_AGENT_LOGS_NOT_MOVED', `Could not move the agent logs out of ${scratch}: ${reasonOf(error)}. The worktree was not deleted.`, 'Close any program using those files, then retry the cleanup.');
      }
      await archiveFs.mkdir(path.dirname(job.quarantine), { recursive: true });
      if (archivePathKey(await archiveFs.realpath(path.dirname(job.quarantine))) !== archivePathKey(path.dirname(job.quarantine))) {
        throw new Error('Cleanup quarantine parent is redirected');
      }
      if (await directoryIdentity(job.source) !== job.identity) throw new Error('Worktree identity changed before detach');
      await archiveFs.rename(job.source, job.quarantine);
      // Archive reports the worktree removed from here on, so look rather than trust the call.
      if (await directoryIdentity(job.source) !== undefined) throw new Error(`The worktree folder is still at ${job.source} after it was moved`);
    } else if (quarantine !== undefined && quarantine !== job.identity) {
      throw new Error('Quarantine directory identity changed');
    }
    const context = job.projectId ? this.sessions.getProjectContextByProjectId(job.projectId) : null;
    if (!context || context.project.path !== job.projectPath) throw new Error('Cleanup project is unavailable or changed');
    // Fails when git already has no record of it; the list below decides.
    await forgetWorktree(job.source, job.projectPath, context.commandRunner).catch(() => undefined);
    if ((await listWorktreePaths(job.projectPath, context.commandRunner)).some(folder => archivePathKey(folder) === archivePathKey(job.source))) {
      throw new Error('Git still registers the missing worktree; check whether its registration is locked before retrying');
    }
  }
}
