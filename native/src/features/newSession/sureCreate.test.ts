import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { RemotePaneConnectionProfile } from '@shared/types/remoteDaemon';

import { RecentWrites, type InvokeAnswer } from '../../../../main/src/daemon/recentWrites';
import { withAttempt } from './attempt';
import { createSurely } from './sureCreate';

type Made = { id: string; name: string; createdAt: string };
/** What happens to each request in turn: its answer arrives (the default), is lost on the way back, or the request never gets there. */
type Trip = 'answered' | 'answer lost' | 'never arrives';

// SAFETY: only passed along.
const profile = { id: 'mac' } as RemotePaneConnectionProfile;

/** A computer with the real memory of answers. */
function computer(sessions: Made[] = []) {
  let memory = new RecentWrites();
  const trips: Trip[] = [];
  const sent: string[] = [];
  const add = (name: string) => {
    const session = { id: `s${sessions.length + 1}`, name, createdAt: new Date(sessions.length * 1000).toISOString() };
    sessions.push(session);
    return session;
  };
  const refusal = { text: '' };
  const send = async (_profile: unknown, channel: string, args: unknown[], unconfirmed: string, _timeoutMs?: number, requestId = '') => {
    sent.push(channel);
    const trip = trips.shift() ?? 'answered';
    if (trip === 'never arrives') throw new RemoteUnconfirmedResultError(unconfirmed);
    const run = async (): Promise<{ answer: InvokeAnswer; keep: boolean }> => {
      if (channel === 'orchestration-sessions:list') return { answer: { statusCode: 200, payload: { sessions: [...sessions] } }, keep: true };
      if (refusal.text) return { answer: { statusCode: 500, payload: new Error(refusal.text) }, keep: true };
      // SAFETY: what createSurely sends as the create's input.
      return { answer: { statusCode: 200, payload: { session: add((args[0] as { name: string }).name), panel: { id: 'p' } } }, keep: true };
    };
    const answer = memory.answer('phone', requestId, run);
    if (answer === 'full') throw new Error('full');
    const { payload } = await answer;
    if (trip === 'answer lost') throw new RemoteUnconfirmedResultError(unconfirmed);
    if (payload instanceof Error) throw payload;
    return payload as never;
  };
  return { sessions, trips, sent, add, refusal, send, restart: () => { memory = new RecentWrites(); } };
}

/** Presses Create for one draft, as many times as called. `live`: the phone is on that computer. */
function phone(mac: ReturnType<typeof computer>, whenConnected?: () => Promise<void>) {
  const draft = {};
  const before = mac.sessions.map(session => session.id);
  return () => withAttempt(draft, 'mac', attempt => createSurely({
    profile, name: 'Studio Mac', input: { name: 'New chat' }, attempt, before, send: mac.send, whenConnected, timeoutMs: 1000,
  })).then(view => view.session.id);
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('trying again after the answer was lost', () => {
  it('opens the Session the first try made, and makes no second one', async () => {
    const mac = computer();
    mac.trips.push('answer lost');
    const press = phone(mac);
    await expect(press()).rejects.toBeInstanceOf(RemoteUnconfirmedResultError);
    // Someone else's Session, made meanwhile with the same name, is never taken for it.
    mac.add('New chat');
    await expect(press()).resolves.toBe('s1');
    expect(mac.sessions).toHaveLength(2);
  });

  it('makes it when the first try never arrived', async () => {
    const mac = computer([{ id: 's1', name: 'Old', createdAt: '' }]);
    mac.trips.push('never arrives');
    const press = phone(mac);
    await expect(press()).rejects.toThrow('may already be there');
    await expect(press()).resolves.toBe('s2');
    expect(mac.sessions).toHaveLength(2);
  });

  it('still finds it when the look itself is lost', async () => {
    const mac = computer();
    mac.trips.push('answer lost', 'answer lost', 'never arrives');
    const press = phone(mac);
    for (let tries = 0; tries < 3; tries += 1) await expect(press()).rejects.toBeInstanceOf(RemoteUnconfirmedResultError);
    await expect(press()).resolves.toBe('s1');
    expect(mac.sessions).toHaveLength(1);
  });

  it('sends nothing when the computer restarted and can\'t say, until the person has looked', async () => {
    const mac = computer();
    mac.trips.push('answer lost');
    const press = phone(mac);
    await expect(press()).rejects.toThrow();
    mac.restart();
    await expect(press()).rejects.toThrow('The newest there is “New chat”: look at it first');
    expect(mac.sessions).toHaveLength(1);
    await expect(press()).resolves.toBe('s2');
  });

  it('repeats the computer\'s own refusal, and makes nothing', async () => {
    const mac = computer();
    mac.refusal.text = 'No such profile';
    mac.trips.push('answer lost');
    const press = phone(mac);
    await expect(press()).rejects.toThrow();
    await expect(press()).rejects.toThrow('No such profile');
    expect(mac.sent).toEqual(['orchestration-sessions:create', 'orchestration-sessions:list']);
  });
});

describe('on the computer the phone is on', () => {
  it('finds its Session by itself once a short drop ends', async () => {
    const mac = computer();
    mac.trips.push('answer lost');
    const made = phone(mac, async () => undefined)();
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(made).resolves.toBe('s1');
    expect(mac.sessions).toHaveLength(1);
  });

  it('keeps the first try when the phone stops trying, so the next press finds its Session', async () => {
    const mac = computer();
    mac.trips.push('answer lost');
    let connected = true;
    const press = phone(mac, async () => { if (!connected) throw new Error('gave up'); });
    const lost = expect(press()).rejects.toThrow('Create looks for it');
    connected = false;
    await vi.advanceTimersByTimeAsync(5_000);
    await lost;
    connected = true;
    await expect(press()).resolves.toBe('s1');
    expect(mac.sessions).toHaveLength(1);
  });

  it('says so when nothing was sent at all', async () => {
    const mac = computer();
    await expect(phone(mac, async () => { throw new Error('not connected, so nothing was sent'); })()).rejects.toThrow('nothing was sent');
    expect(mac.sent).toEqual([]);
  });
});
