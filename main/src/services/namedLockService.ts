import type { PaneEventArgument, PaneEventSink } from '../core/eventSink';
import { boundary, decodeOptionalBoundary } from '../../../shared/validation/boundaryDecoder';
import type {
  RunpaneLockAcquireResult,
  RunpaneLockOwner,
  RunpaneLockRecord,
  RunpaneLockReleaseResult,
} from '../../../shared/types/runpaneOrchestration';
import {
  NAMED_LOCK_NAME_PATTERN,
  namedLockKey,
  type NamedLockStore,
} from './namedLockStore';

/** Longest TTL a lock may ask for; renew before it runs out to hold a lock longer. */
const MAX_NAMED_LOCK_TTL_MS = 24 * 60 * 60 * 1000;
/** Longest single timer delay Node accepts without overflowing. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;
/** A long wait is a chain of calls. It keeps its place when its next call comes within this time. */
const PLACE_KEPT_MS = 30_000;

const terminalExitEventSchema = boundary.object({
  type: boundary.string,
  source: boundary.object({ panelId: boundary.string }),
});
const paneGoneEventSchema = boundary.object({ id: boundary.string });

export interface NamedLockAcquireInput {
  name: string;
  ttlMs: number;
  waitMs?: number;
  note?: string;
  owner: RunpaneLockOwner;
  /** The owner's Session; undefined puts the lock in the global scope. */
  sessionId?: string;
  /** Aborted when the caller is gone; its wait then ends, and it is given no lock. */
  signal?: AbortSignal;
}

export interface NamedLockReleaseInput {
  name: string;
  owner: RunpaneLockOwner;
  sessionId?: string;
  force?: boolean;
}

export interface NamedLockListFilter {
  sessionId: string;
  /** Panes that belong to the Session; their locks are listed whatever their scope. */
  paneIds: readonly string[];
}

interface NamedLockServiceOptions {
  now?: () => number;
  /** Called once when the store loads; Pane-owned locks whose owner is gone are dropped. */
  isOwnerLive?: (owner: RunpaneLockOwner) => boolean;
  log?: (message: string, error: Error) => void;
}

interface LockWaiter {
  input: NamedLockAcquireInput;
  startedAt: number;
  /** Its place in line: a wait that began earlier, over all its calls, has a lower number. */
  place: number;
  timer: ReturnType<typeof setTimeout>;
  resolve: (result: RunpaneLockAcquireResult) => void;
  reject: (error: Error) => void;
}

/** The place of a wait whose call ended without the lock, until its owner's next call. */
interface KeptPlace {
  owner: RunpaneLockOwner;
  place: number;
  until: number;
}

/**
 * Named locks for resources shared between agents, such as one test account.
 *
 * The daemon owns every lock: an acquire succeeds when the lock is free,
 * expired, or already held by the same owner (which renews its TTL). A waiting
 * acquire parks here and is granted, longest wait first, the moment the lock is
 * released, expires, or its owner's panel exits or Pane is archived. Places in
 * line are counted here, so no caller can claim one. Locks are
 * saved to `<paneDir>/locks.json` so they survive a daemon restart.
 */
export class NamedLockService implements PaneEventSink {
  private locks = new Map<string, RunpaneLockRecord>();
  private loaded = false;
  private autoReleaseSuspended = false;
  private expiryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly waiters = new Map<string, LockWaiter[]>();
  private readonly keptPlaces = new Map<string, KeptPlace[]>();
  private nextPlace = 0;
  private readonly now: () => number;

  constructor(
    private readonly store: NamedLockStore,
    private readonly options: NamedLockServiceOptions = {},
  ) {
    this.now = options.now ?? Date.now;
  }

  acquire(input: NamedLockAcquireInput): Promise<RunpaneLockAcquireResult> {
    validateAcquireInput(input);
    this.ensureLoaded();
    const startedAt = this.now();
    this.pruneExpired(startedAt);
    // Also when the lock is free: nobody would use it or give it back.
    if (input.signal?.aborted) return Promise.reject(callerGoneError());
    const key = namedLockKey(input.name, input.sessionId);
    const held = this.locks.get(key);
    if (!held || sameOwner(held.owner, input.owner)) {
      this.takePlace(key, input.owner, startedAt);
      return Promise.resolve(this.grant(input, startedAt, held));
    }
    const waitMs = Math.max(0, input.waitMs ?? 0);
    if (waitMs === 0) return Promise.resolve(contendedResult(held, 0, false));
    const place = this.takePlace(key, input.owner, startedAt) ?? this.nextPlace++;
    return new Promise((resolve, reject) => {
      const waiter: LockWaiter = {
        input,
        startedAt,
        place,
        resolve,
        reject,
        timer: setTimeout(() => {
          try {
            // The lock may have expired without the expiry timer having run yet;
            // it then goes to the longest wait, which can be this one.
            this.pruneExpired(this.now());
            if (!this.removeWaiter(key, waiter)) return;
            const holder = this.locks.get(key);
            if (holder && !sameOwner(holder.owner, input.owner)) this.stepOut(key, waiter, holder);
            else resolve(this.grant(input, startedAt, holder));
          } catch (error) {
            this.removeWaiter(key, waiter);
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        }, Math.min(waitMs, MAX_TIMER_DELAY_MS)),
      };
      const queue = this.waiters.get(key) ?? [];
      const behind = queue.findIndex(other => other.place > place);
      queue.splice(behind < 0 ? queue.length : behind, 0, waiter);
      this.waiters.set(key, queue);
      input.signal?.addEventListener('abort', () => {
        if (!this.removeWaiter(key, waiter)) return;
        clearTimeout(waiter.timer);
        this.stepOut(key, waiter, this.locks.get(key));
      }, { once: true });
    });
  }

  release(input: NamedLockReleaseInput): RunpaneLockReleaseResult {
    this.ensureLoaded();
    // Expiry can hand a lock to a waiter. Only release locks held when this call began.
    const before = this.locks;
    this.pruneExpired(this.now());
    const scopedKey = namedLockKey(input.name, input.sessionId);
    let scoped = this.locks.get(scopedKey);
    if (scoped !== before.get(scopedKey)) scoped = undefined;
    // A lock taken before its Pane joined a Session keeps its original scope;
    // let the owner release it without naming that scope, also when someone
    // else has since taken the name in the scope the owner moved to.
    const scopedIsTheirs = scoped !== undefined && sameOwner(scoped.owner, input.owner);
    const ownedElsewhere = scopedIsTheirs || input.force
      ? undefined
      : [...this.locks.entries()].find(([key, lock]) =>
        lock.name === input.name && before.get(key) === lock && sameOwner(lock.owner, input.owner));
    const [key, lock] = ownedElsewhere ?? [scopedKey, scoped];
    if (!lock) return { ok: true, released: false, forced: false };
    const owned = sameOwner(lock.owner, input.owner);
    if (!owned && !input.force) {
      return { ok: false, released: false, reason: 'not-owner', heldBy: cloneOwner(lock.owner), expiresAt: lock.expiresAt, lock: cloneLock(lock) };
    }
    this.removeLocks([key]);
    return { ok: true, released: true, forced: !owned, lock: cloneLock(lock) };
  }

  /** Every live lock, or a Session's locks: those scoped to it plus those its Panes hold. */
  list(filter?: NamedLockListFilter): RunpaneLockRecord[] {
    this.ensureLoaded();
    this.pruneExpired(this.now());
    const paneIds = new Set(filter?.paneIds ?? []);
    return [...this.locks.values()]
      .filter(lock => !filter
        || lock.sessionId === filter.sessionId
        || (lock.owner.kind === 'pane' && lock.owner.paneId !== undefined && paneIds.has(lock.owner.paneId)))
      .sort((left, right) => left.name.localeCompare(right.name) || (left.sessionId ?? '').localeCompare(right.sessionId ?? ''))
      .map(cloneLock);
  }

  /** Release the locks a panel holds; called when its terminal exits or is closed. */
  releaseOwnedByPanel(panelId: string): RunpaneLockRecord[] {
    this.cancelWaiters(owner => owner.kind === 'pane' && owner.panelId === panelId);
    return this.releaseWhere(lock => lock.owner.kind === 'pane' && lock.owner.panelId === panelId);
  }

  /** Release the locks a Pane or any of its panels holds; called when the Pane is archived or deleted. */
  releaseOwnedByPane(paneId: string): RunpaneLockRecord[] {
    this.cancelWaiters(owner => owner.kind === 'pane' && owner.paneId === paneId);
    return this.releaseWhere(lock => lock.owner.kind === 'pane' && lock.owner.paneId === paneId);
  }

  send(channel: string, ...args: PaneEventArgument[]): void {
    if (this.autoReleaseSuspended) return;
    try {
      if (channel === 'panel:event') {
        const payload = decodeOptionalBoundary(args[0], terminalExitEventSchema);
        if (payload?.type === 'terminal:exit') this.releaseOwnedByPanel(payload.source.panelId);
        return;
      }
      if (channel === 'session:deleted') {
        const payload = decodeOptionalBoundary(args[0], paneGoneEventSchema);
        if (payload) this.releaseOwnedByPane(payload.id);
      }
    } catch (error) {
      this.options.log?.('[NamedLocks] Failed to release locks after an owner event', error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Stop releasing locks on panel exit. Pane quits by ending every terminal;
   * those exits are not the owners giving their locks up, and the resumed
   * agents still expect to hold them after the restart.
   */
  suspendAutoRelease(): void {
    this.autoReleaseSuspended = true;
  }

  dispose(): void {
    this.suspendAutoRelease();
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    const now = this.now();
    for (const [key, queue] of this.waiters) {
      const holder = this.locks.get(key);
      for (const waiter of queue) {
        clearTimeout(waiter.timer);
        if (holder) waiter.resolve(contendedResult(holder, now - waiter.startedAt, true));
        else waiter.reject(new Error('Pane is shutting down; retry the lock after it restarts.'));
      }
    }
    this.waiters.clear();
  }

  private grant(input: NamedLockAcquireInput, startedAt: number, held: RunpaneLockRecord | undefined): RunpaneLockAcquireResult {
    const result = this.prepareGrant(input, startedAt, held);
    const next = new Map(this.locks);
    next.set(namedLockKey(input.name, input.sessionId), result.lock);
    this.commit(next);
    return { ...result, lock: cloneLock(result.lock) };
  }

  private prepareGrant(input: NamedLockAcquireInput, startedAt: number, held?: RunpaneLockRecord) {
    const now = this.now();
    const lock: RunpaneLockRecord = {
      name: input.name,
      scope: input.sessionId ? 'session' : 'global',
      sessionId: input.sessionId,
      owner: cloneOwner(input.owner),
      note: input.note ?? held?.note,
      acquiredAt: held?.acquiredAt ?? new Date(now).toISOString(),
      expiresAt: new Date(now + input.ttlMs).toISOString(),
      ttlMs: input.ttlMs,
    };
    if (lock.sessionId === undefined) delete lock.sessionId;
    if (lock.note === undefined) delete lock.note;
    return { ok: true, acquired: true, renewed: held !== undefined, waitedMs: now - startedAt, lock } as const;
  }

  private cancelWaiters(matches: (owner: RunpaneLockOwner) => boolean): void {
    for (const [key, queue] of this.waiters) {
      for (const waiter of queue) {
        if (!matches(waiter.input.owner)) continue;
        clearTimeout(waiter.timer);
        this.removeWaiter(key, waiter);
        waiter.reject(new Error('Lock wait cancelled because its owner exited or was archived.'));
      }
    }
  }

  private releaseWhere(predicate: (lock: RunpaneLockRecord) => boolean): RunpaneLockRecord[] {
    this.ensureLoaded();
    const released = [...this.locks.entries()].filter(([, lock]) => predicate(lock));
    if (released.length > 0) this.removeLocks(released.map(([key]) => key));
    return released.map(([, lock]) => cloneLock(lock));
  }

  /** A call ended without the lock. The wait keeps its place for a moment, for its next call. */
  private stepOut(key: string, { input, startedAt, place, resolve, reject }: LockWaiter, holder: RunpaneLockRecord | undefined): void {
    const now = this.now();
    this.keptPlaces.set(key, [...this.keptPlaces.get(key) ?? [], { owner: cloneOwner(input.owner), place, until: now + PLACE_KEPT_MS }]);
    if (holder) resolve(contendedResult(holder, now - startedAt, true));
    else reject(callerGoneError());
  }

  /** The place this owner's wait had, if its last call ended a moment ago. Each kept place is used once. */
  private takePlace(key: string, owner: RunpaneLockOwner, now: number): number | undefined {
    const kept = (this.keptPlaces.get(key) ?? []).filter(place => place.until > now);
    const mine = kept.find(place => sameOwner(place.owner, owner));
    const rest = kept.filter(place => place !== mine);
    if (rest.length > 0) this.keptPlaces.set(key, rest);
    else this.keptPlaces.delete(key);
    return mine?.place;
  }

  /** Save each release and handoff together. A failed write leaves both owner and queue intact. */
  private removeLocks(keys: readonly string[]): void {
    const next = new Map(this.locks);
    const handoffs = [];
    for (const key of keys) {
      const waiter = this.waiters.get(key)?.[0];
      if (!waiter) {
        next.delete(key);
        continue;
      }
      const result = this.prepareGrant(waiter.input, waiter.startedAt);
      next.set(key, result.lock);
      handoffs.push({ key, waiter, result });
    }
    this.commit(next);
    for (const { key, waiter, result } of handoffs) {
      this.removeWaiter(key, waiter);
      clearTimeout(waiter.timer);
      waiter.resolve({ ...result, lock: cloneLock(result.lock) });
    }
  }

  /** False when the waiter was no longer in line: it has its answer. */
  private removeWaiter(key: string, waiter: LockWaiter): boolean {
    const waiting = this.waiters.get(key) ?? [];
    const queue = waiting.filter(entry => entry !== waiter);
    if (queue.length > 0) this.waiters.set(key, queue);
    else this.waiters.delete(key);
    return queue.length < waiting.length;
  }

  private pruneExpired(now: number): void {
    const expired = [...this.locks.entries()]
      .filter(([, lock]) => Date.parse(lock.expiresAt) <= now)
      .map(([key]) => key);
    if (expired.length > 0) this.removeLocks(expired);
  }

  /** Publish a new lock map: save first, so memory never runs ahead of disk. */
  private commit(next: Map<string, RunpaneLockRecord>): void {
    this.store.write([...next.values()]);
    this.locks = next;
    this.scheduleExpiry();
  }

  private scheduleExpiry(minDelayMs = 0): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = undefined;
    if (this.locks.size === 0) return;
    const nextExpiry = Math.min(...[...this.locks.values()].map(lock => Date.parse(lock.expiresAt)));
    const delay = Math.min(Math.max(minDelayMs, nextExpiry - this.now()), MAX_TIMER_DELAY_MS);
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = undefined;
      try {
        this.pruneExpired(this.now());
      } catch (error) {
        // The expired owner is still on disk. Give the store time to recover.
        this.scheduleExpiry(1000);
        this.options.log?.('[NamedLocks] Failed to expire locks', error instanceof Error ? error : new Error(String(error)));
      }
      if (!this.expiryTimer) this.scheduleExpiry();
    }, delay);
    this.expiryTimer.unref?.();
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    const now = this.now();
    const saved = this.store.read();
    const live = saved.filter(lock => Date.parse(lock.expiresAt) > now
      && (lock.owner.kind !== 'pane' || (this.options.isOwnerLive?.(lock.owner) ?? true)));
    this.locks = new Map(live.map(lock => [namedLockKey(lock.name, lock.sessionId), lock]));
    this.loaded = true;
    if (live.length !== saved.length) this.commit(this.locks);
    else this.scheduleExpiry();
  }
}

function validateAcquireInput(input: NamedLockAcquireInput): void {
  if (!NAMED_LOCK_NAME_PATTERN.test(input.name)) {
    throw new Error('Lock names are 1-128 characters of letters, digits, ".", "_", or "-".');
  }
  if (!Number.isInteger(input.ttlMs) || input.ttlMs <= 0 || input.ttlMs > MAX_NAMED_LOCK_TTL_MS) {
    throw new Error('Lock TTL must be a whole number of milliseconds between 1 and 86400000 (24h).');
  }
  if (input.waitMs !== undefined && (!Number.isFinite(input.waitMs) || input.waitMs < 0)) {
    throw new Error('Lock wait must be a non-negative number of milliseconds.');
  }
}

function callerGoneError(): Error {
  return new Error('Lock wait ended because its caller is gone.');
}

function sameOwner(left: RunpaneLockOwner, right: RunpaneLockOwner): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'external') return left.label === right.label;
  return left.paneId === right.paneId && (left.panelId ?? null) === (right.panelId ?? null);
}

function contendedResult(holder: RunpaneLockRecord, waitedMs: number, timedOut: boolean): RunpaneLockAcquireResult {
  return {
    ok: false,
    acquired: false,
    timedOut,
    waitedMs,
    heldBy: cloneOwner(holder.owner),
    expiresAt: holder.expiresAt,
    lock: cloneLock(holder),
  };
}

function cloneOwner(owner: RunpaneLockOwner): RunpaneLockOwner {
  return { ...owner };
}

function cloneLock(lock: RunpaneLockRecord): RunpaneLockRecord {
  return { ...lock, owner: cloneOwner(lock.owner) };
}
