import { MutationObserver, notifyManager, QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { DEFAULT_SESSION_PROFILE } from '@shared/types/sessionProfile';

import { withAttempt } from './attempt';
import { newBack, newSessionDraft, oneAtATime, savedBehavior, shownProblem, useNewDrafts } from './newDrafts';

const drafts = () => useNewDrafts.getState();
const write = (change: Partial<ReturnType<typeof newSessionDraft>>) => drafts().patchSession(change);
beforeEach(() => useNewDrafts.setState({ session: newSessionDraft(), machineKey: null, news: ['a'], sendAsked: null, sending: false, problem: null, mayLeave: false }));

describe('the Session being written', () => {
  it('waits for the next New, with its computer, whatever closes the screen', () => {
    for (const change of [{ text: 'fix the login' }, { images: [{ key: 'a', mimeType: 'image/png', data: '', uri: '' }] }, { name: 'Login' }, { goal: 'ship it' }, { behavior: 'be brief' }]) {
      useNewDrafts.setState({ session: { ...newSessionDraft(), ...change }, machineKey: 'mini', news: ['a'] });
      drafts().left('a');
      expect(drafts()).toMatchObject({ session: change, machineKey: 'mini' });
    }
  });

  it('drops picks alone when New closes', () => {
    write({ toKey: 'agent:codex', pinned: true });
    drafts().setMachineKey('mini');
    drafts().left('a');
    expect(drafts()).toMatchObject({ session: newSessionDraft(), machineKey: null });
  });

  it('keeps picks whose create may have gone through, so the next New finds its Session', () => {
    write({ pinned: true });
    const made = drafts().session;
    drafts().began();
    drafts().failed({ machineKey: 'mac', draft: made, message: 'may already be there', unconfirmed: true });
    drafts().left('a');
    expect(drafts().session).toBe(made);
    expect(shownProblem(drafts(), 'mac')).toBe('may already be there');
  });

  it('drops the warning with a cleared message, as Create can\'t look for that Session any more', () => {
    write({ text: 'fix' });
    drafts().began();
    drafts().failed({ machineKey: 'mac', draft: drafts().session, message: 'may already be there', unconfirmed: true });
    write({ text: '' });
    drafts().left('a');
    expect(shownProblem(drafts(), 'mac')).toBeUndefined();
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
    const seen: [string, string | null][] = [];
    const stop = useNewDrafts.subscribe(state => seen.push([state.session.text, state.sendAsked]));
    drafts().dictated('a', text => `${text} and said`, true);
    stop();
    expect(seen).toEqual([['typed meanwhile and said', 'a']]);
  });

  it('only keeps words that arrive after their New closed, also when another is open by then', () => {
    write({ text: 'hello' });
    drafts().left('a');
    drafts().entered('b');
    drafts().setMachineKey('mini');
    drafts().dictated('a', text => `${text} said late`, true);
    expect(drafts()).toMatchObject({ session: { text: 'hello said late' }, sendAsked: null });
  });

  it('still sends from the first New after one opened over it closed', () => {
    drafts().entered('b');
    drafts().left('b');
    drafts().dictated('a', () => 'fix it', true);
    expect(drafts().sendAsked).toBe('a');
  });

  it('repeats one request id when Create is tapped after its answer was lost', async () => {
    const ids: string[] = [];
    const send = () => withAttempt(drafts().session, 'mac', attempt => { ids.push(attempt.id); return Promise.reject(new RemoteUnconfirmedResultError('may exist')); }).catch(() => undefined);
    drafts().dictated('a', () => 'fix it', true);
    await send();
    drafts().sendTaken();
    await send();
    expect(ids[1]).toBe(ids[0]);
  });
});

describe('a draft on its way', () => {
  it('doesn\'t come back in New when the keyboard changes or repeats its text after Create', () => {
    for (const text of ['fix the login', 'fix teh login']) {
      write({ text: 'fix teh login' });
      const made = drafts().session;
      drafts().began();
      write({ text });
      drafts().sent(made);
      expect(drafts()).toMatchObject({ session: newSessionDraft(), sending: false });
    }
  });

  it('is the same draft, with the same request id, when nothing about it changed', () => {
    write({ text: 'fix' });
    const made = drafts().session;
    write({ text: 'fix' });
    expect(drafts().session).toBe(made);
  });

  it('can be edited again once it failed', () => {
    write({ text: 'fix' });
    drafts().began();
    drafts().failed({ machineKey: 'mac', draft: drafts().session, message: 'No space left', unconfirmed: false });
    expect(shownProblem(drafts(), 'mac')).toBe('No space left');
    expect(shownProblem(drafts(), 'mini')).toBeUndefined();
    write({ text: 'fix it' });
    expect(drafts().session.text).toBe('fix it');
    expect(shownProblem(drafts(), 'mac')).toBeUndefined();
  });

  it('still says in the next New that it may have gone through', () => {
    write({ text: 'fix' });
    drafts().began();
    drafts().failed({ machineKey: 'mac', draft: drafts().session, message: 'may already exist', unconfirmed: true });
    drafts().left('a');
    drafts().entered('b');
    write({ text: 'fix it' });
    expect(shownProblem(drafts(), 'mac')).toBe('may already exist');
    drafts().began();
    expect(shownProblem(drafts(), 'mac')).toBeUndefined();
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
