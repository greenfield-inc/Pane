import { MutationObserver, notifyManager, QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { DEFAULT_SESSION_PROFILE } from '@shared/types/sessionProfile';

import { withAttempt } from './attempt';
import { newBack, newSessionDraft, oneAtATime, savedBehavior, useNewDrafts } from './newDrafts';

const drafts = () => useNewDrafts.getState();
const write = (change: Partial<ReturnType<typeof newSessionDraft>>) => drafts().setSession(current => ({ ...current, ...change }));
beforeEach(() => useNewDrafts.setState({ session: newSessionDraft(), machineKey: null, open: true, sendAsked: false }));

describe('the Session being written', () => {
  it('waits for the next New, with its computer, whatever closes the screen', () => {
    for (const change of [{ text: 'fix the login' }, { images: [{ key: 'a', mimeType: 'image/png', data: '', uri: '' }] }, { name: 'Login' }, { goal: 'ship it' }, { behavior: 'be brief' }]) {
      useNewDrafts.setState({ session: { ...newSessionDraft(), ...change }, machineKey: 'mini' });
      drafts().left();
      expect(drafts()).toMatchObject({ session: change, machineKey: 'mini' });
    }
  });

  it('drops picks alone when New closes', () => {
    write({ toKey: 'agent:codex', pinned: true });
    drafts().setMachineKey('mini');
    drafts().left();
    expect(drafts()).toMatchObject({ session: newSessionDraft(), machineKey: null });
  });

  it('is done once sent, unless another was begun meanwhile', () => {
    write({ text: 'first' });
    const first = drafts().session;
    write({ text: 'second' });
    drafts().sent(first);
    expect(drafts().session.text).toBe('second');
    drafts().sent(drafts().session);
    expect(drafts().session).toEqual(newSessionDraft());
  });
});

describe('a dictation that sends itself', () => {
  it('adds its words to the text as it is by then, and asks to send in the same step', () => {
    write({ text: 'typed meanwhile' });
    const seen: [string, boolean][] = [];
    const stop = useNewDrafts.subscribe(state => seen.push([state.session.text, state.sendAsked]));
    drafts().dictated(text => `${text} and said`, true);
    stop();
    expect(seen).toEqual([['typed meanwhile and said', true]]);
  });

  it('keeps words that arrive after New closed, and never sends them from the next New', () => {
    drafts().left();
    drafts().dictated(() => 'said late', true);
    drafts().entered();
    expect(drafts()).toMatchObject({ session: { text: 'said late' }, sendAsked: false });
  });

  it('repeats one request id when Create is tapped after its answer was lost', async () => {
    const ids: string[] = [];
    const send = () => withAttempt(drafts().session, 'mac', attempt => { ids.push(attempt.id); return Promise.reject(new RemoteUnconfirmedResultError('may exist')); }).catch(() => undefined);
    drafts().dictated(() => 'fix it', true);
    await send();
    drafts().sendTaken();
    await send();
    expect(ids[1]).toBe(ids[0]);
  });
});

it('makes one create of two taps that come before a render', async () => {
  const run = vi.fn(async () => 'made');
  const observer = new MutationObserver(new QueryClient(), { mutationFn: run });
  let drawn = observer.getCurrentResult();
  const stop = observer.subscribe(notifyManager.batchCalls(result => { drawn = result; }));
  const once = oneAtATime();
  const tap = () => { if (!drawn.isPending) once(() => observer.mutate()); };
  tap();
  tap();
  await vi.waitFor(() => expect(drawn.isSuccess).toBe(true));
  expect(run).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  tap();
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
  stop();
});

it('holds Back on the main page only while a create is on its way', () => {
  expect([newBack('main', true), newBack('main', false), newBack('options', false), newBack('behavior', false)]).toEqual(['hold', 'close', 'main', 'options']);
});

it('sends the behavior only when it was changed', () => {
  expect(savedBehavior(DEFAULT_SESSION_PROFILE)).toBeUndefined();
  expect(savedBehavior('be brief')).toBe('be brief');
});
