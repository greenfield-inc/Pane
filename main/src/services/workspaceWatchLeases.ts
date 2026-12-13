import { PaneError } from '../../../shared/paneError';
import type { WorkspaceJournalFilter } from './workspaceJournal';

export const MAX_WORKSPACE_WAIT_TIMEOUT_MS = 120_000;
// A backstop for abandoned requests; normal polls release their leases sooner.
const WATCH_LEASE_MS = MAX_WORKSPACE_WAIT_TIMEOUT_MS + 5_000;

export type WorkspaceWatchCancelReason = 'disconnected' | 'superseded' | 'replaced';

const CANCELLED = {
  disconnected: {
    code: 'ERR_WORKSPACE_WATCH_DISCONNECTED',
    message: 'Workspace watch client disconnected',
    next: 'Run runpane watch again if you still need it.',
  },
  superseded: {
    code: 'ERR_WORKSPACE_WATCH_SUPERSEDED',
    message: 'Workspace watch superseded by a new request for this cursor',
    next: 'Another watcher now owns this cursor: keep that one, or watch under a different --as name.',
  },
  replaced: {
    code: 'ERR_WORKSPACE_WATCH_REPLACED',
    message: 'Workspace watch replaced by a retry from the same watcher for this cursor',
    next: 'Nothing to do: the same watcher re-armed this cursor, and runpane keeps waiting on the new request.',
  },
} satisfies Record<WorkspaceWatchCancelReason, { code: string; message: string; next: string }>;

export class WorkspaceWatchCancelledError extends PaneError {
  constructor(readonly reason: WorkspaceWatchCancelReason) {
    super(CANCELLED[reason].code, CANCELLED[reason].message, CANCELLED[reason].next);
  }
}

/** The backstop reaped a request that was still parked before its own deadline. */
export class WorkspaceWatchLeaseExpiredError extends PaneError {
  constructor() {
    super(
      'ERR_WATCH_LEASE_EXPIRED',
      `Workspace watch lease expired after ${WATCH_LEASE_MS / 1_000}s before the wait reached its deadline. The wait was ended; the cursor did not move.`,
      'Run the watch again; it resumes from the same cursor.',
    );
  }
}

export interface WorkspaceWatchLease {
  signal: AbortSignal;
  release: () => void;
  /** When the backstop fired, or undefined while it has not. */
  expiredAt: () => number | undefined;
}

/** An orchestrator's own watch on its Session, as Auto-continue needs to know it. Kept in memory only. */
export interface OrchestratorWatch {
  sessionId: string;
  filter: WorkspaceJournalFilter;
  /** It hears every worker's reports: the one watch the orchestration guide names. */
  hearsAllWorkers: boolean;
}

interface NamedWatch {
  controller: AbortController;
  owner?: string;
}

/** Owns a whole watch request, so takeover cannot revive a superseded cadence loop. */
export class WorkspaceWatchLeases {
  private readonly named = new Map<string, NamedWatch>();
  private readonly lastReleasedAt = new Map<string, number>();
  private readonly orchestrators = new Map<string, OrchestratorWatch>();
  /** Hears the name of each watch that started. */
  onAcquired?: (name: string) => void;
  /** Hears the name of each watch that ended. */
  onReleased?: (name: string) => void;

  /**
   * A `--follow` watcher re-polls right after each poll returns, so it counts as
   * attached while a poll is in flight and for `graceMs` after the last one ended.
   */
  isAttached(name: string, graceMs: number): boolean {
    if (this.named.has(name)) return true;
    const releasedAt = this.lastReleasedAt.get(name);
    return releasedAt !== undefined && Date.now() - releasedAt <= graceMs;
  }

  /** The orchestrator watches this app has seen for a Session, running or not, by cursor name. */
  orchestratorWatches(sessionId: string): Array<OrchestratorWatch & { name: string }> {
    return [...this.orchestrators].filter(([, watch]) => watch.sessionId === sessionId).map(([name, watch]) => ({ ...watch, name }));
  }

  sessionOf(name: string): string | undefined {
    return this.orchestrators.get(name)?.sessionId;
  }

  /**
   * A new request for a named cursor takes it over. `owner` is the watcher's own token, kept across
   * its retries and reconnects: the same owner replaces its earlier wait quietly (`replaced`), and
   * any other caller, or one without a token, supersedes it.
   */
  acquire(name?: string, connection?: AbortSignal, owner?: string, orchestrator?: OrchestratorWatch): WorkspaceWatchLease {
    if (connection?.aborted) throw new WorkspaceWatchCancelledError('disconnected');
    const controller = new AbortController();
    let expiredAt: number | undefined;
    if (name !== undefined) {
      const previous = this.named.get(name);
      const reason = owner !== undefined && previous?.owner === owner ? 'replaced' : 'superseded';
      previous?.controller.abort(new WorkspaceWatchCancelledError(reason));
      this.named.set(name, { controller, owner });
      if (orchestrator) this.orchestrators.set(name, orchestrator);
      else this.orchestrators.delete(name);
      this.onAcquired?.(name);
    }
    const disconnect = () => controller.abort(new WorkspaceWatchCancelledError('disconnected'));
    const release = () => {
      connection?.removeEventListener('abort', disconnect);
      clearTimeout(timer);
      if (name !== undefined && this.named.get(name)?.controller === controller) {
        this.named.delete(name);
        this.lastReleasedAt.set(name, Date.now());
        this.onReleased?.(name);
      }
    };
    const timer = setTimeout(() => {
      expiredAt = Date.now();
      controller.abort(new WorkspaceWatchLeaseExpiredError());
      release();
    }, WATCH_LEASE_MS);
    timer.unref();
    controller.signal.addEventListener('abort', release, { once: true });
    connection?.addEventListener('abort', disconnect, { once: true });
    return { signal: controller.signal, release, expiredAt: () => expiredAt };
  }
}

/**
 * Parks one wait under its lease. A lease that runs out at or after the wait's own deadline
 * (late post-timeout work, or a machine that slept through it) ends the park with `timedOut()`,
 * the result a normal deadline gives, so the caller's cursor keeps working. A lease lost any
 * other way, or one that runs out before the deadline, still rejects.
 */
export async function parkUnderLease<T>(
  lease: WorkspaceWatchLease,
  deadlineAt: number,
  park: (signal: AbortSignal) => Promise<T>,
  timedOut: () => T,
): Promise<T> {
  const expiredPastDeadline = () => {
    const expiredAt = lease.expiredAt();
    return expiredAt !== undefined && expiredAt >= deadlineAt;
  };
  let parked: T;
  try {
    parked = await park(lease.signal);
  } catch (error) {
    if (expiredPastDeadline()) return timedOut();
    throw error;
  }
  if (!expiredPastDeadline()) lease.signal.throwIfAborted();
  return parked;
}
