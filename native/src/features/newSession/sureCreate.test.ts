import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import type { OrchestrationSessionCreateInput } from '@shared/types/orchestrationSession';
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
  const listArgs: unknown[][] = [];
  const add = (name: string) => {
    const session = { id: `s${sessions.length + 1}`, name, createdAt: new Date(sessions.length * 1000).toISOString() };
    sessions.push(session);
    return session;
  };
  const refusal = { text: '' };
  const listError = { text: '' };
  /** Its Pane takes a model and effort on create, which `runtimes` says by answering `chatChoices`. */
  const choices = { taken: true };
  const send = async (_profile: unknown, channel: string, args: unknown[], unconfirmed: string, _timeoutMs?: number, requestId = '') => {
    sent.push(channel);
    if (channel === 'orchestration-sessions:list') listArgs.push(args);
    const trip = trips.shift() ?? 'answered';
    if (trip === 'never arrives') throw new RemoteUnconfirmedResultError(unconfirmed);
    const run = async (): Promise<{ answer: InvokeAnswer; keep: boolean }> => {
      if (channel === 'orchestration-sessions:list' && listError.text) return { answer: { statusCode: 500, payload: new Error(listError.text) }, keep: true };
      if (channel === 'orchestration-sessions:list') return { answer: { statusCode: 200, payload: { sessions: [...sessions] } }, keep: true };
      if (channel === 'orchestration-sessions:runtimes') return { answer: { statusCode: 200, payload: { distributions: [], chatTabs: true, ...(choices.taken && { chatChoices: {} }) } }, keep: false };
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
  return { sessions, trips, sent, listArgs, add, refusal, listError, choices, send, restart: () => { memory = new RecentWrites(); } };
}

/** Presses Create for one draft, as many times as called. `live`: the phone is on that computer. */
function phone(mac: ReturnType<typeof computer>, whenConnected?: () => Promise<void>, input: OrchestrationSessionCreateInput = { name: 'New chat' }) {
  const draft = {};
  const before = mac.sessions.map(session => session.id);
  return () => withAttempt(draft, 'mac', attempt => createSurely({
    profile, name: 'Studio Mac', input, attempt, before, send: mac.send, whenConnected, timeoutMs: 1000,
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
    // The look needs no Session's activity log.
    expect(mac.listArgs).toEqual([[{ summary: true }]]);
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

  it('sends a model only while the computer still takes one, so a try that reaches an older Pane never drops it', async () => {
    const mac = computer();
    // The check before the create is answered; the create itself never arrives.
    mac.trips.push('answered', 'never arrives');
    const press = phone(mac, undefined, { name: 'New chat', model: 'sonnet', effort: 'low' });
    await expect(press()).rejects.toThrow('may already be there');
    // Meanwhile the computer went back to a Pane that would drop them.
    mac.choices.taken = false;
    await expect(press()).rejects.toThrow('Nothing was sent');
    expect(mac.sessions).toHaveLength(0);
    expect(mac.sent.filter(channel => channel === 'orchestration-sessions:create')).toHaveLength(1);
    mac.choices.taken = true;
    await expect(press()).resolves.toBe('s1');
  });

  it('says why the computer refused it, and makes it once that is put right', async () => {
    const mac = computer();
    mac.refusal.text = 'No such profile';
    mac.trips.push('answer lost');
    const press = phone(mac);
    await expect(press()).rejects.toThrow();
    await expect(press()).rejects.toThrow('Studio Mac answered: No such profile. Nothing new was sent.');
    expect(mac.sent).toEqual(['orchestration-sessions:create', 'orchestration-sessions:list']);
    mac.refusal.text = '';
    await expect(press()).resolves.toBe('s1');
    expect(mac.sessions).toHaveLength(1);
  });

  it('still asks the person to look when the refused create left its Session behind', async () => {
    const mac = computer();
    mac.refusal.text = 'It was saved but could not be opened';
    mac.trips.push('answer lost');
    const press = phone(mac);
    await expect(press()).rejects.toThrow();
    mac.add('New chat');
    await expect(press()).rejects.toThrow('could not be opened');
    mac.refusal.text = '';
    await expect(press()).rejects.toThrow('look at it first');
    expect(mac.sessions).toHaveLength(1);
  });

  it('looks again after a list that failed once', async () => {
    const mac = computer();
    mac.listError.text = 'database is locked';
    mac.trips.push('never arrives');
    const press = phone(mac);
    await expect(press()).rejects.toThrow();
    await expect(press()).rejects.toThrow('database is locked');
    mac.listError.text = '';
    await expect(press()).resolves.toBe('s1');
  });

  it('says that any change makes a new Session', async () => {
    const mac = computer();
    mac.trips.push('answer lost');
    await expect(phone(mac)()).rejects.toThrow('If you change anything here, Create makes a new one.');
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

  it('asks when the computer restarted meanwhile, and never makes a second by itself', async () => {
    const mac = computer();
    mac.trips.push('answer lost');
    const asked = expect(phone(mac, async () => undefined)()).rejects.toThrow('look at it first');
    await vi.advanceTimersByTimeAsync(500);
    mac.restart();
    await vi.advanceTimersByTimeAsync(400_000);
    await asked;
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
