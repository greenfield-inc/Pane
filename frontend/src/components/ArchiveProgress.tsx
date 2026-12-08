import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Loader2, Archive, CheckCircle, AlertCircle } from 'lucide-react';
import type { ArchiveProgressSnapshot, ArchiveProgressTask } from '../../../shared/types/archiveProgress';

/** How long a finished job stays in the list after it finishes in front of you. */
const ARCHIVE_DONE_VISIBLE_MS = 4000;

function getStatusIcon(status: ArchiveProgressTask['status']) {
  switch (status) {
    case 'completed':
      return <CheckCircle className="w-3 h-3 flex-shrink-0 text-status-success" aria-hidden="true" />;
    case 'failed':
      return <AlertCircle className="w-3 h-3 flex-shrink-0 text-status-error" aria-hidden="true" />;
    case 'queued':
      return <Archive className="w-3 h-3 flex-shrink-0 text-status-neutral" aria-hidden="true" />;
    default:
      return <Loader2 className="w-3 h-3 flex-shrink-0 text-status-info animate-spin" aria-hidden="true" />;
  }
}

function getStatusText(status: ArchiveProgressTask['status']) {
  switch (status) {
    case 'queued':
      return 'Queued (waiting for other archives to complete)...';
    case 'pending':
      return 'Preparing...';
    case 'running-archive-script':
      return 'Running archive script...';
    case 'removing-worktree':
      return 'Removing worktree (can take several minutes)...';
    case 'cleaning-artifacts':
      return 'Cleaning artifacts...';
    case 'completed':
      return 'Completed';
    case 'failed':
      return 'Failed';
    default:
      return status;
  }
}

function formatElapsedTime(startTime: string, endTime: string | undefined, now: number) {
  const start = new Date(startTime).getTime();
  const end = endTime ? new Date(endTime).getTime() : now;
  const elapsed = Math.max(0, Math.floor((end - start) / 1000));
  if (elapsed < 60) return `${elapsed}s`;
  return `${Math.floor(elapsed / 60)}m ${elapsed % 60}s`;
}

export interface ArchiveJobs {
  /** The jobs worth showing: unfinished and failed ones, and a job for a few seconds after it finishes. */
  tasks: ArchiveProgressTask[];
  activeCount: number;
  failedCount: number;
  retrying: string | null;
  retryError: string | null;
  retryCleanup: (task: ArchiveProgressTask) => Promise<void>;
  now: number;
}

/**
 * Archive jobs on the active host. Nothing here opens anything: a failure only changes what the
 * archive icon shows. A finished job shows for a few seconds after it finishes, then clears itself;
 * one that had already finished before this view saw it running is never shown.
 */
export function useArchiveJobs(): ArchiveJobs {
  const [progress, setProgress] = useState<ArchiveProgressSnapshot | null>(null);
  // When each job finished while this view watched it run.
  const [finishedAt, setFinishedAt] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [retryError, setRetryError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const lastStatus = useRef(new Map<string, ArchiveProgressTask['status']>());
  const finished = useRef(new Map<string, number>());

  const applyProgress = useCallback((data: ArchiveProgressSnapshot | null) => {
    const seenAt = Date.now();
    const next = new Map<string, ArchiveProgressTask['status']>();
    const nextFinished = new Map<string, number>();
    for (const task of data?.tasks ?? []) {
      const before = lastStatus.current.get(task.sessionId);
      const at = finished.current.get(task.sessionId)
        ?? (task.status === 'completed' && before !== undefined && before !== 'completed' ? seenAt : undefined);
      if (task.status === 'completed' && at !== undefined) nextFinished.set(task.sessionId, at);
      next.set(task.sessionId, task.status);
    }
    lastStatus.current = next;
    finished.current = nextFinished;
    setFinishedAt(nextFinished);
    setNow(seenAt);
    setProgress(data);
  }, []);

  // Archive jobs run on the active host, so read them through the daemon and reload on a host switch.
  const loadProgress = useCallback(async () => {
    try {
      const response = await window.electronAPI.invoke('archive:get-progress');
      if (response.success) {
        applyProgress(response.data);
      }
    } catch (error) {
      console.error('Failed to load archive progress:', error);
    }
  }, [applyProgress]);

  const retryCleanup = useCallback(async (task: ArchiveProgressTask) => {
    setRetrying(task.sessionId);
    setRetryError(null);
    try {
      const response = await window.electronAPI.invoke('archive:retry-cleanup', task.sessionId, task.interruptedScript === true);
      if (!response.success) setRetryError(response.error || 'Could not retry cleanup');
      await loadProgress();
    } catch (error) {
      setRetryError(error instanceof Error ? error.message : 'Could not retry cleanup');
    } finally {
      setRetrying(null);
    }
  }, [loadProgress]);

  useEffect(() => {
    void loadProgress();
    const unsubscribeProgress = window.electronAPI.events.onArchiveProgress(applyProgress);
    const unsubscribeResync = window.electronAPI.events.onRemoteDaemonResyncRequested?.(({ hostChanged }) => {
      // Another host's jobs are new to this view: none of them just finished here.
      if (hostChanged) {
        lastStatus.current = new Map();
        finished.current = new Map();
      }
      void loadProgress();
    });
    return () => {
      unsubscribeProgress();
      unsubscribeResync?.();
    };
  }, [applyProgress, loadProgress]);

  const hasActiveTasks = (progress?.activeCount ?? 0) > 0;
  const showingFinished = [...finishedAt.values()].some(at => now - at < ARCHIVE_DONE_VISIBLE_MS);

  // Elapsed times tick here, once a second, and a finished job leaves on time.
  useEffect(() => {
    if (!hasActiveTasks && !showingFinished) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [hasActiveTasks, showingFinished]);

  // Pushes carry every change; a slow poll covers a push missed while a job runs.
  useEffect(() => {
    if (!hasActiveTasks) return;
    const interval = setInterval(() => void loadProgress(), 10000);
    return () => clearInterval(interval);
  }, [hasActiveTasks, loadProgress]);

  const tasks = useMemo(() => (progress?.tasks ?? []).filter(task => {
    if (task.status !== 'completed') return true;
    const at = finishedAt.get(task.sessionId);
    return at !== undefined && now - at < ARCHIVE_DONE_VISIBLE_MS;
  }), [progress, finishedAt, now]);
  const activeCount = tasks.filter(task => task.status !== 'completed' && task.status !== 'failed').length;
  const failedCount = tasks.filter(task => task.status === 'failed').length;

  return { tasks, activeCount, failedCount, retrying, retryError, retryCleanup, now };
}

/** "133 archived · archiving 3 · 1 archive failed": what the archive icon's tooltip says. */
export function archiveSummary(archivedCount: number | null, jobs: Pick<ArchiveJobs, 'activeCount' | 'failedCount'>): string {
  const parts: string[] = [];
  if (archivedCount !== null) parts.push(`${archivedCount} archived`);
  if (jobs.activeCount > 0) parts.push(`archiving ${jobs.activeCount}`);
  if (jobs.failedCount > 0) parts.push(`${jobs.failedCount} ${jobs.failedCount === 1 ? 'archive' : 'archives'} failed`);
  return parts.length > 0 ? parts.join(' · ') : 'Archived Panes and Sessions';
}

/** The jobs part of the archive popover: running, failed with Retry, and just-finished jobs. */
export function ArchiveJobList({ jobs }: { jobs: ArchiveJobs }) {
  const { tasks, retrying, retryError, retryCleanup, now } = jobs;
  if (tasks.length === 0 && !retryError) return null;
  return (
    <section aria-label="Archive jobs" data-testid="archive-jobs" className="pb-1">
      <p className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-text-tertiary">
        {jobs.activeCount > 0 ? `Archiving ${jobs.activeCount}` : jobs.failedCount > 0 ? 'Cleanup needs attention' : 'Archived'}
      </p>
      {retryError && <div role="alert" className="px-2.5 py-1 text-xs text-status-error">{retryError}</div>}
      <ul className="max-h-64 overflow-y-auto">
        {tasks.map((task) => (
          <li key={task.sessionId} data-testid={`archive-job-${task.sessionId}`} className="px-2.5 py-1.5 space-y-1">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 flex-1 min-w-0">
                {getStatusIcon(task.status)}
                <span className="text-xs text-text-secondary truncate" title={task.sessionName}>{task.sessionName}</span>
              </div>
              <span className="text-xs text-text-tertiary whitespace-nowrap tabular-nums">
                {formatElapsedTime(task.startTime, task.endTime, now)}
              </span>
            </div>
            {/* One line for every running state, so a row keeps its height as its job moves on. */}
            <div className="text-xs text-text-tertiary pl-5 truncate" title={getStatusText(task.status)}>
              {getStatusText(task.status)}
            </div>
            {task.error && (
              // Three lines keep Retry in view; the whole reason is in the hover title.
              <div className="select-text text-xs text-status-error pl-5 line-clamp-3 break-words" title={task.error}>{task.error}</div>
            )}
            {task.cleanupId && (
              <div className="text-xs text-text-tertiary pl-5 space-y-1">
                {task.status === 'failed' && <div>Archived; cleanup needs attention</div>}
                {task.remainingPath && task.status === 'failed' && <div className="break-all select-text">{task.remainingPath}</div>}
                {(task.attempts ?? 0) > 0 && <div>Failed attempts: {task.attempts}</div>}
                {task.nextAttempt && task.status === 'queued' && <div>Retry scheduled for {new Date(task.nextAttempt).toLocaleTimeString()}</div>}
                {task.status === 'failed' && (
                  <button type="button" disabled={retrying === task.sessionId}
                    className="text-text-primary underline rounded disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring-subtle"
                    onClick={() => void retryCleanup(task)}>
                    {task.interruptedScript ? 'Retry cleanup (skip interrupted script)' : 'Retry cleanup'}
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
