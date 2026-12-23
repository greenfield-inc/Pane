import { afterEach, describe, it, vi } from 'vitest';
import { assertSame, forAll, PROPERTY_TEST_TIMEOUT_MS, shorterLists, type Rng } from '../../../shared/testing/propertyTest';
import { WorkspaceWatchCancelledError, WorkspaceWatchLeaseExpiredError, WorkspaceWatchLeases, type WorkspaceWatchLease } from './workspaceWatchLeases';

// The backstop that reaps an abandoned request: the longest wait a watch takes (120 s) plus 5 s.
const LEASE_MS = 125_000;
const CURSORS = ['monitor', 'dictate', 'ci'] as const;
const OWNERS = ['token-a', 'token-b'] as const;

type Step =
  | { do: 'acquire'; cursor?: string; owner?: string; connection?: number }
  | { do: 'release'; lease: number }
  | { do: 'disconnect'; connection: number }
  | { do: 'advance'; ms: number }
  | { do: 'attached'; cursor: string; graceMs: number };

function step(rng: Rng): Step {
  const kind = rng.int(0, 11);
  if (kind <= 4) {
    return {
      do: 'acquire',
      cursor: rng.bool(0.9) ? rng.pick(CURSORS) : undefined,
      owner: rng.bool(0.7) ? rng.pick(OWNERS) : undefined,
      connection: rng.bool(0.5) ? rng.int(0, 2) : undefined,
    };
  }
  if (kind <= 6) return { do: 'release', lease: rng.int(0, 40) };
  if (kind === 7) return { do: 'disconnect', connection: rng.int(0, 2) };
  if (kind <= 9) return { do: 'advance', ms: rng.pick([1, 500, 30_000, 60_000, LEASE_MS - 1, LEASE_MS, LEASE_MS + 1]) };
  return { do: 'attached', cursor: rng.pick(CURSORS), graceMs: rng.pick([0, 1_000, 30_000, 200_000]) };
}

/** How a request ended, as its own signal reports it; `open` while it still waits. */
type Ending = 'open' | 'released' | 'ERR_WORKSPACE_WATCH_DISCONNECTED' | 'ERR_WORKSPACE_WATCH_SUPERSEDED' | 'ERR_WORKSPACE_WATCH_REPLACED' | 'ERR_WATCH_LEASE_EXPIRED';

/** One request as the rules say it should stand, beside the lease the code gave it. */
interface Request {
  lease: WorkspaceWatchLease;
  cursor?: string;
  owner?: string;
  connection?: number;
  acquiredAt: number;
  ending: Ending;
  expiredAt?: number;
}

function endingOf(lease: WorkspaceWatchLease): Ending | 'not aborted' {
  if (!lease.signal.aborted) return 'not aborted';
  const reason: unknown = lease.signal.reason;
  if (reason instanceof WorkspaceWatchLeaseExpiredError) return 'ERR_WATCH_LEASE_EXPIRED';
  if (!(reason instanceof WorkspaceWatchCancelledError)) return 'open';
  return ({ disconnected: 'ERR_WORKSPACE_WATCH_DISCONNECTED', superseded: 'ERR_WORKSPACE_WATCH_SUPERSEDED', replaced: 'ERR_WORKSPACE_WATCH_REPLACED' } as const)[reason.reason];
}

describe('WorkspaceWatchLeases, through any sequence of requests', () => {
  afterEach(() => vi.useRealTimers());

  it('gives each cursor to one request at a time and ends every other request with the right reason, once', async () => {
    vi.useFakeTimers();
    await forAll({ runs: 300, seed: 0x1ea5e, generate: rng => rng.list(1, 50, () => step(rng)), shrink: shorterLists }, (steps) => {
      vi.clearAllTimers();
      vi.setSystemTime(1_800_000_000_000);
      const leases = new WorkspaceWatchLeases();
      const requests: Request[] = [];
      let connections = [new AbortController(), new AbortController(), new AbortController()];
      const lastEnded = new Map<string, number>();
      const end = (request: Request, ending: Ending) => {
        if (request.ending !== 'open') return;
        request.ending = ending;
        if (request.cursor !== undefined) lastEnded.set(request.cursor, Date.now());
      };
      const holder = (cursor: string) => requests.find(request => request.cursor === cursor && request.ending === 'open');

      for (const next of steps) {
        if (next.do === 'acquire') {
          const previous = next.cursor === undefined ? undefined : holder(next.cursor);
          // The same watcher's retry replaces its own wait; anyone else, or a caller with no token, supersedes it.
          if (previous) end(previous, next.owner !== undefined && previous.owner === next.owner ? 'ERR_WORKSPACE_WATCH_REPLACED' : 'ERR_WORKSPACE_WATCH_SUPERSEDED');
          const lease = leases.acquire(next.cursor, next.connection === undefined ? undefined : connections[next.connection].signal, next.owner);
          requests.push({ lease, cursor: next.cursor, owner: next.owner, connection: next.connection, acquiredAt: Date.now(), ending: 'open' });
        } else if (next.do === 'release') {
          const request = requests[next.lease % Math.max(requests.length, 1)];
          if (!request) continue;
          request.lease.release();
          end(request, 'released');
        } else if (next.do === 'disconnect') {
          connections[next.connection].abort();
          for (const request of requests) if (request.connection === next.connection) end(request, 'ERR_WORKSPACE_WATCH_DISCONNECTED');
          // The client reconnects: its next requests ride a new connection.
          connections = connections.map((connection, index) => (index === next.connection ? new AbortController() : connection));
          for (const request of requests) if (request.connection === next.connection) request.connection = undefined;
        } else if (next.do === 'advance') {
          const until = Date.now() + next.ms;
          // Requests run out in the order they were made, each at its own moment.
          for (const request of requests.filter(each => each.ending === 'open' && each.acquiredAt + LEASE_MS <= until).sort((a, b) => a.acquiredAt - b.acquiredAt)) {
            request.expiredAt = request.acquiredAt + LEASE_MS;
            request.ending = 'ERR_WATCH_LEASE_EXPIRED';
            if (request.cursor !== undefined) lastEnded.set(request.cursor, Math.max(lastEnded.get(request.cursor) ?? 0, request.expiredAt));
          }
          vi.advanceTimersByTime(next.ms);
        } else {
          const ended = lastEnded.get(next.cursor);
          const expected = holder(next.cursor) !== undefined || (ended !== undefined && Date.now() - ended <= next.graceMs);
          assertSame(leases.isAttached(next.cursor, next.graceMs), expected, `whether ${next.cursor} counts as attached with ${next.graceMs} ms of grace`);
        }

        const after = `after ${JSON.stringify(next)}`;
        requests.forEach((request, index) => {
          const expected = request.ending === 'open' || request.ending === 'released' ? 'not aborted' : request.ending;
          assertSame(endingOf(request.lease), expected, `request ${index} (${request.cursor ?? 'unnamed'}, ${request.owner ?? 'no token'}) ${after}`);
          assertSame(request.lease.expiredAt(), request.expiredAt, `when request ${index} ran out ${after}`);
        });
        for (const cursor of CURSORS) {
          const open = requests.filter(request => request.cursor === cursor && request.ending === 'open');
          assertSame(open.length <= 1, true, `${open.length} requests hold ${cursor} ${after}`);
        }
        // One backstop timer per request still waiting, and none left behind by one that ended.
        assertSame(vi.getTimerCount(), requests.filter(request => request.ending === 'open').length, `backstop timers ${after}`);
      }
      for (const request of requests) request.lease.release();
      assertSame(vi.getTimerCount(), 0, 'timers once every request is released');
    });
  }, PROPERTY_TEST_TIMEOUT_MS);
});
