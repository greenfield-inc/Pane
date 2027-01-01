import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunpaneLockOwner } from '../../../shared/types/runpaneOrchestration';
import { NamedLockService } from './namedLockService';
import { NamedLockStore } from './namedLockStore';

const workerA: RunpaneLockOwner = { kind: 'pane', paneId: 'pane-a', panelId: 'panel-a' };
const workerB: RunpaneLockOwner = { kind: 'pane', paneId: 'pane-b', panelId: 'panel-b' };
const human: RunpaneLockOwner = { kind: 'external', label: 'Tyler running call QA' };
const MINUTE = 60_000;

const temporaryDirectories: string[] = [];
const services: NamedLockService[] = [];

function createStorePath(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-named-locks-'));
  temporaryDirectories.push(directory);
  return path.join(directory, 'locks.json');
}

function createService(filePath = createStorePath(), isOwnerLive?: (owner: RunpaneLockOwner) => boolean): NamedLockService {
  const service = new NamedLockService(new NamedLockStore(filePath), { isOwnerLive });
  services.push(service);
  return service;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-09-27T12:00:00.000Z'));
});

afterEach(() => {
  for (const service of services.splice(0)) service.dispose();
  vi.useRealTimers();
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe('NamedLockService', () => {
  it('grants a free lock and refuses a second owner with the holder and expiry', async () => {
    const locks = createService();
    const first = await locks.acquire({ name: 'testing-account', ttlMs: 30 * MINUTE, note: 'call QA', owner: workerA });
    expect(first).toMatchObject({
      ok: true,
      acquired: true,
      renewed: false,
      lock: {
        name: 'testing-account',
        scope: 'global',
        owner: workerA,
        note: 'call QA',
        acquiredAt: '2026-09-27T12:00:00.000Z',
        expiresAt: '2026-09-27T12:30:00.000Z',
      },
    });

    const second = await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerB });
    expect(second).toMatchObject({
      ok: false,
      acquired: false,
      timedOut: false,
      heldBy: workerA,
      expiresAt: '2026-09-27T12:30:00.000Z',
    });
  });

  it('renews the TTL when the same owner acquires again', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: 10 * MINUTE, owner: workerA });
    vi.advanceTimersByTime(5 * MINUTE);

    const renewed = await locks.acquire({ name: 'testing-account', ttlMs: 10 * MINUTE, owner: workerA });
    expect(renewed).toMatchObject({
      ok: true,
      renewed: true,
      lock: { acquiredAt: '2026-09-27T12:00:00.000Z', expiresAt: '2026-09-27T12:15:00.000Z' },
    });
  });

  it('treats another panel in the same Pane as a different owner', async () => {
    const locks = createService();
    await locks.acquire({ name: 'db', ttlMs: MINUTE, owner: workerA });
    const sibling = await locks.acquire({ name: 'db', ttlMs: MINUTE, owner: { ...workerA, panelId: 'panel-a2' } });
    expect(sibling.ok).toBe(false);
  });

  it('expires a lock after its TTL and lets the next owner take it', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerA });
    vi.advanceTimersByTime(MINUTE);

    expect(locks.list()).toEqual([]);
    const next = await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerB });
    expect(next).toMatchObject({ ok: true, renewed: false, lock: { owner: workerB } });
  });

  it('rejects release by a non-owner unless forced', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerA });

    expect(locks.release({ name: 'testing-account', owner: workerB })).toMatchObject({
      ok: false,
      released: false,
      reason: 'not-owner',
      heldBy: workerA,
    });
    expect(locks.list()).toHaveLength(1);

    expect(locks.release({ name: 'testing-account', owner: workerB, force: true })).toMatchObject({
      ok: true,
      released: true,
      forced: true,
      lock: { owner: workerA },
    });
    expect(locks.list()).toEqual([]);
  });

  it('releases an owned lock and reports a lock that was not held', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: human });

    expect(locks.release({ name: 'testing-account', owner: human })).toMatchObject({ ok: true, released: true, forced: false });
    expect(locks.release({ name: 'testing-account', owner: human })).toEqual({ ok: true, released: false, forced: false });
  });

  it('wakes a waiting acquire the moment the holder releases', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: 30 * MINUTE, owner: workerA });
    const waiting = locks.acquire({ name: 'testing-account', ttlMs: 10 * MINUTE, waitMs: 5 * MINUTE, owner: workerB });

    vi.advanceTimersByTime(2 * MINUTE);
    locks.release({ name: 'testing-account', owner: workerA });

    await expect(waiting).resolves.toMatchObject({
      ok: true,
      acquired: true,
      waitedMs: 2 * MINUTE,
      lock: { owner: workerB, expiresAt: '2026-09-27T12:12:00.000Z' },
    });
  });

  it('releases the owner’s global lock when its session lock has expired', async () => {
    const locks = createService();
    await locks.acquire({ name: 'build', ttlMs: 2 * MINUTE, owner: workerA });
    await locks.acquire({ name: 'build', ttlMs: MINUTE, owner: workerA, sessionId: 'session-1' });
    vi.setSystemTime(Date.now() + MINUTE);

    expect(locks.release({ name: 'build', owner: workerA, sessionId: 'session-1' })).toMatchObject({
      ok: true, released: true, forced: false, lock: { scope: 'global' },
    });
    expect(locks.list()).toEqual([]);
  });

  it('releases an expired holding without blaming or releasing its successor', async () => {
    const locks = createService();
    await locks.acquire({ name: 'build', ttlMs: MINUTE, owner: workerA });
    const waiting = locks.acquire({ name: 'build', ttlMs: MINUTE, waitMs: 2 * MINUTE, owner: workerB });
    vi.setSystemTime(Date.now() + MINUTE);
    expect(locks.release({ name: 'build', owner: workerA })).toMatchObject({ ok: true, released: false });
    expect(await waiting).toMatchObject({ acquired: true });
    expect(locks.list()).toMatchObject([{ owner: workerB }]);
  });

  it('keeps the first waiter in line across a failed handoff write', async () => {
    const store = new NamedLockStore(createStorePath());
    const locks = new NamedLockService(store);
    services.push(locks);
    await locks.acquire({ name: 'build', ttlMs: MINUTE, owner: workerA });
    const waiting = locks.acquire({ name: 'build', ttlMs: MINUTE, waitMs: MINUTE, owner: workerB });
    const write = store.write.bind(store);
    const failure = vi.spyOn(store, 'write').mockImplementation(records => {
      if (records.some(lock => lock.owner.panelId === workerB.panelId)) throw new Error('disk full');
      write(records);
    });
    expect(() => locks.release({ name: 'build', owner: workerA })).toThrow('disk full');
    failure.mockRestore();
    expect(await locks.acquire({ name: 'build', ttlMs: MINUTE, owner: human })).toMatchObject({ acquired: false });
    locks.release({ name: 'build', owner: workerA });
    expect(await waiting).toMatchObject({ acquired: true });
    expect(store.read()).toMatchObject([{ owner: workerB }]);
  });

  it('backs off after a failed expiry write and retries the queued grant', async () => {
    const store = new NamedLockStore(createStorePath());
    const locks = new NamedLockService(store);
    services.push(locks);
    await locks.acquire({ name: 'build', ttlMs: 10, owner: workerA });
    const waiting = locks.acquire({ name: 'build', ttlMs: MINUTE, waitMs: MINUTE, owner: workerB });
    const failure = vi.spyOn(store, 'write').mockImplementation(() => { throw new Error('disk full'); });
    vi.advanceTimersByTime(300);
    expect(failure).toHaveBeenCalledTimes(1);
    failure.mockRestore();
    vi.advanceTimersByTime(1000);
    expect(await waiting).toMatchObject({ acquired: true, lock: { owner: workerB } });
  });

  it('wakes a waiting acquire when the holder expires, oldest waiter first', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerA });
    const firstWaiter = locks.acquire({ name: 'testing-account', ttlMs: MINUTE, waitMs: 10 * MINUTE, owner: workerB });
    const secondWaiter = locks.acquire({ name: 'testing-account', ttlMs: MINUTE, waitMs: 10 * MINUTE, owner: human });

    vi.advanceTimersByTime(MINUTE);
    await expect(firstWaiter).resolves.toMatchObject({ ok: true, lock: { owner: workerB } });

    vi.advanceTimersByTime(MINUTE);
    await expect(secondWaiter).resolves.toMatchObject({ ok: true, lock: { owner: human }, waitedMs: 2 * MINUTE });
  });

  describe('a wait longer than one call', () => {
    const [first, second, third] = ['first', 'second', 'third'].map((label): RunpaneLockOwner => ({ kind: 'external', label }));
    const ask = (locks: NamedLockService, owner: RunpaneLockOwner) => locks.acquire({ name: 'testing-account', ttlMs: 60 * MINUTE, waitMs: 2 * MINUTE, owner });
    /** As the CLI waits: one call of two minutes after another, until it has the lock. */
    const waitInCalls = async (locks: NamedLockService, owner: RunpaneLockOwner, served: RunpaneLockOwner[]) => {
      while (!(await ask(locks, owner)).ok);
      served.push(owner);
    };

    it('serves three waiters in the order they began, whichever call is the oldest', async () => {
      const locks = createService();
      const served: RunpaneLockOwner[] = [];
      await ask(locks, workerA);
      for (const owner of [first, second, third]) {
        void waitInCalls(locks, owner, served);
        await vi.advanceTimersByTimeAsync(MINUTE / 2);
      }
      // 6:10 after the first began, its fourth call is the newest of the three.
      await vi.advanceTimersByTimeAsync(4 * MINUTE + 40_000);
      for (const holder of [workerA, first, second]) {
        locks.release({ name: 'testing-account', owner: holder });
        await vi.advanceTimersByTimeAsync(5 * MINUTE + 10_000);
      }
      expect(served).toEqual([first, second, third]);
    });

    it('goes to the back when it stopped for longer than 30 seconds, and holds nobody up meanwhile', async () => {
      const locks = createService();
      const served: RunpaneLockOwner[] = [];
      await ask(locks, workerA);
      const stopped = ask(locks, first);
      await vi.advanceTimersByTimeAsync(MINUTE);
      void waitInCalls(locks, second, served);
      await vi.advanceTimersByTimeAsync(MINUTE);
      await expect(stopped).resolves.toMatchObject({ ok: false, timedOut: true });

      await vi.advanceTimersByTimeAsync(30_000);
      void waitInCalls(locks, first, served);
      await vi.advanceTimersByTimeAsync(0);
      locks.release({ name: 'testing-account', owner: workerA });
      await vi.advanceTimersByTimeAsync(0);
      expect(served).toEqual([second]);
    });

    it('does not carry its place over to a new wait after it had the lock', async () => {
      const locks = createService();
      const served: RunpaneLockOwner[] = [];
      await ask(locks, workerA);
      const stopped = ask(locks, first);
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      await stopped;
      locks.release({ name: 'testing-account', owner: workerA });
      await ask(locks, first);
      locks.release({ name: 'testing-account', owner: first });

      await ask(locks, workerA);
      void waitInCalls(locks, second, served);
      await vi.advanceTimersByTimeAsync(1000);
      void waitInCalls(locks, first, served);
      await vi.advanceTimersByTimeAsync(0);
      locks.release({ name: 'testing-account', owner: workerA });
      await vi.advanceTimersByTimeAsync(0);
      expect(served).toEqual([second]);
    });

    it.each([
      { asksAgain: false, order: [second] },
      { asksAgain: true, order: [first] },
    ])('steps out of line when its command is gone (asks again within 30 seconds: $asksAgain)', async ({ asksAgain, order }) => {
      const locks = createService();
      const served: RunpaneLockOwner[] = [];
      const command = new AbortController();
      await ask(locks, workerA);
      // Read, not awaited: the clock stands still, so waiting for an answer that never comes would hang.
      const answer = vi.fn();
      void locks.acquire({ name: 'testing-account', ttlMs: 60 * MINUTE, waitMs: 2 * MINUTE, owner: first, signal: command.signal }).then(answer);
      void waitInCalls(locks, second, served);
      await vi.advanceTimersByTimeAsync(MINUTE);
      command.abort();
      await vi.advanceTimersByTimeAsync(0);
      expect(answer).toHaveBeenCalledWith(expect.objectContaining({ ok: false, heldBy: workerA }));

      await vi.advanceTimersByTimeAsync(20_000);
      if (asksAgain) void waitInCalls(locks, first, served);
      await vi.advanceTimersByTimeAsync(0);
      locks.release({ name: 'testing-account', owner: workerA });
      await vi.advanceTimersByTimeAsync(0);
      expect(served).toEqual(order);
    });

    it('is given nothing when its command was gone before it got in line, also when the lock is free', async () => {
      const locks = createService();
      const gone = { name: 'testing-account', ttlMs: 60 * MINUTE, waitMs: 2 * MINUTE, owner: first, signal: AbortSignal.abort() };
      await expect(locks.acquire(gone)).rejects.toThrow('its caller is gone');
      expect(locks.list()).toEqual([]);
      await ask(locks, workerA);
      await expect(locks.acquire(gone)).rejects.toThrow('its caller is gone');
      expect(locks.list()).toMatchObject([{ owner: workerA }]);
    });

    it('gets a lock that expires just as its call ends', async () => {
      const locks = createService();
      await locks.acquire({ name: 'testing-account', ttlMs: 2 * MINUTE, owner: workerA });
      const longest = ask(locks, first);
      void ask(locks, second);
      // Taking another lock sets the expiry timer again, now behind the timers of both calls.
      await locks.acquire({ name: 'staging-db', ttlMs: 60 * MINUTE, owner: workerA });
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      await expect(longest).resolves.toMatchObject({ ok: true, lock: { owner: first } });
    });
  });

  it.each(['panel', 'pane'] as const)('cancels a waiting acquire when its %s owner leaves', async scope => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerA });
    const waiting = locks.acquire({ name: 'testing-account', ttlMs: MINUTE, waitMs: MINUTE, owner: workerB });
    const cancelled = expect(waiting).rejects.toThrow('owner exited or was archived');
    if (scope === 'panel') locks.releaseOwnedByPanel(workerB.panelId!);
    else locks.send('session:deleted', { id: workerB.paneId! });
    await cancelled;
    locks.release({ name: 'testing-account', owner: workerA });
    expect(locks.list()).toEqual([]);
  });

  it('gives up a wait when it runs out and reports the holder', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: 30 * MINUTE, owner: workerA });
    const waiting = locks.acquire({ name: 'testing-account', ttlMs: MINUTE, waitMs: 2 * MINUTE, owner: workerB });

    vi.advanceTimersByTime(2 * MINUTE);
    await expect(waiting).resolves.toMatchObject({ ok: false, timedOut: true, waitedMs: 2 * MINUTE, heldBy: workerA });

    locks.release({ name: 'testing-account', owner: workerA });
    expect(locks.list()).toEqual([]);
  });

  it('releases a panel owner\'s locks when its terminal exits', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: 30 * MINUTE, owner: workerA });
    await locks.acquire({ name: 'staging-db', ttlMs: 30 * MINUTE, owner: workerB });
    const waiting = locks.acquire({ name: 'testing-account', ttlMs: MINUTE, waitMs: 5 * MINUTE, owner: workerB });

    locks.send('panel:event', {
      type: 'terminal:exit',
      source: { panelId: 'panel-a', sessionId: 'pane-a', panelType: 'terminal' },
      data: { exitCode: 0 },
    });

    await expect(waiting).resolves.toMatchObject({ ok: true, lock: { owner: workerB } });
    expect(locks.list().map(lock => lock.name)).toEqual(['staging-db', 'testing-account']);
  });

  it('releases every lock a Pane holds when the Pane is archived', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: 30 * MINUTE, owner: workerA });
    await locks.acquire({ name: 'pane-wide', ttlMs: 30 * MINUTE, owner: { kind: 'pane', paneId: 'pane-a' } });
    await locks.acquire({ name: 'staging-db', ttlMs: 30 * MINUTE, owner: workerB });

    locks.send('session:deleted', { id: 'pane-a' });

    expect(locks.list().map(lock => lock.name)).toEqual(['staging-db']);
  });

  it('ignores owner exits while Pane is shutting down', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: 30 * MINUTE, owner: workerA });

    locks.suspendAutoRelease();
    locks.send('panel:event', { type: 'terminal:exit', source: { panelId: 'panel-a', sessionId: 'pane-a' }, data: {} });
    locks.send('session:deleted', { id: 'pane-a' });

    expect(locks.list()).toHaveLength(1);
  });

  it('scopes locks to a Session so two Sessions can hold the same name', async () => {
    const locks = createService();
    const first = await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerA, sessionId: 'session-1' });
    const second = await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerB, sessionId: 'session-2' });
    const global = await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: human });
    const contended = await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerB, sessionId: 'session-1' });

    expect(first).toMatchObject({ ok: true, lock: { scope: 'session', sessionId: 'session-1' } });
    expect(second).toMatchObject({ ok: true, lock: { scope: 'session', sessionId: 'session-2' } });
    expect(global).toMatchObject({ ok: true, lock: { scope: 'global' } });
    expect(contended).toMatchObject({ ok: false, heldBy: workerA });

    expect(locks.list({ sessionId: 'session-1', paneIds: [] }).map(lock => lock.owner)).toEqual([workerA]);
    expect(locks.list({ sessionId: 'session-9', paneIds: ['pane-b'] }).map(lock => lock.sessionId)).toEqual(['session-2']);
  });

  it('lets an owner release a lock taken before its Pane joined a Session', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerA });

    expect(locks.release({ name: 'testing-account', owner: workerA, sessionId: 'session-1' })).toMatchObject({ ok: true, released: true });
  });

  it('lets that owner release it after a Session-mate took the same name in the Session', async () => {
    const locks = createService();
    await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerA });
    await locks.acquire({ name: 'testing-account', ttlMs: MINUTE, owner: workerB, sessionId: 'session-1' });

    expect(locks.release({ name: 'testing-account', owner: workerA, sessionId: 'session-1' })).toMatchObject({
      ok: true,
      released: true,
      lock: { scope: 'global', owner: workerA },
    });
    expect(locks.list()).toEqual([expect.objectContaining({ scope: 'session', sessionId: 'session-1', owner: workerB })]);
  });

  it('survives a restart: saved locks reload and expired ones are pruned', async () => {
    const filePath = createStorePath();
    const before = createService(filePath);
    await before.acquire({ name: 'short', ttlMs: MINUTE, owner: workerA });
    await before.acquire({ name: 'long', ttlMs: 30 * MINUTE, owner: workerA, sessionId: 'session-1', note: 'call QA' });
    await before.acquire({ name: 'external', ttlMs: 30 * MINUTE, owner: human });
    before.dispose();

    vi.advanceTimersByTime(2 * MINUTE);
    const after = createService(filePath);
    expect(after.list()).toEqual([
      expect.objectContaining({ name: 'external', owner: human, scope: 'global' }),
      expect.objectContaining({ name: 'long', owner: workerA, scope: 'session', sessionId: 'session-1', note: 'call QA' }),
    ]);
    const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    expect(saved).toMatchObject({ version: 1 });
    expect(saved.locks.map((lock: { name: string }) => lock.name).sort()).toEqual(['external', 'long']);
  });

  it('drops saved locks whose owner Pane is gone when it loads', async () => {
    const filePath = createStorePath();
    const before = createService(filePath);
    await before.acquire({ name: 'kept', ttlMs: 30 * MINUTE, owner: workerB });
    await before.acquire({ name: 'orphaned', ttlMs: 30 * MINUTE, owner: workerA });
    before.dispose();

    const after = createService(filePath, owner => owner.paneId !== 'pane-a');
    expect(after.list().map(lock => lock.name)).toEqual(['kept']);
  });

  it('refuses a corrupt store instead of silently dropping locks', async () => {
    const filePath = createStorePath();
    fs.writeFileSync(filePath, JSON.stringify({ version: 1, locks: [{ name: 'bad name!' }] }));
    const locks = createService(filePath);
    expect(() => locks.list()).toThrow(/Unable to read named lock store/);
  });

  it('validates names and TTLs', async () => {
    const locks = createService();
    expect(() => locks.acquire({ name: 'has space', ttlMs: MINUTE, owner: workerA })).toThrow(/Lock names/);
    expect(() => locks.acquire({ name: 'x'.repeat(129), ttlMs: MINUTE, owner: workerA })).toThrow(/Lock names/);
    expect(() => locks.acquire({ name: 'ok', ttlMs: 0, owner: workerA })).toThrow(/TTL/);
    expect(() => locks.acquire({ name: 'ok', ttlMs: 25 * 60 * MINUTE, owner: workerA })).toThrow(/TTL/);
    await expect(locks.acquire({ name: 'x'.repeat(128), ttlMs: MINUTE, owner: workerA })).resolves.toMatchObject({ ok: true });
  });
});
