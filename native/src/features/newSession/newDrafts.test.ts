import { MutationObserver, notifyManager, QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteUnconfirmedResultError } from '@shared/remoteClient';
import { DEFAULT_SESSION_PROFILE } from '@shared/types/sessionProfile';

/** The phone's file of drafts, its computers, and whether the demo is on. */
const phone = vi.hoisted(() => ({ saved: new Map<string, string>(), computers: [] as string[], demo: false }));
vi.mock('../composer/composerDrafts', async () => {
  const { DraftStore } = await import('../composer/draftStore');
  return { composerDraftStore: new DraftStore({ read: key => phone.saved.get(key) ?? '', write: (key, text) => void phone.saved.set(key, text) }) };
});
vi.mock('@/auth/hostsStore', () => ({ useHostsStore: { getState: () => ({ demo: phone.demo, profiles: phone.computers.map(id => ({ id, label: `the ${id}` })) }) } }));

const deleted = vi.hoisted(() => [] as string[]);
vi.mock('../receive/discard', () => ({ discardReceived: (uri: string) => void deleted.push(uri) }));

import type { PickedFile } from '../upload/pickFiles';
import { withAttempt } from './attempt';
import { newBack, newSessionDraft, oneAtATime, savedBehavior, shownProblem, useNewDrafts } from './newDrafts';

const drafts = () => useNewDrafts.getState();
const write = (change: Partial<ReturnType<typeof newSessionDraft>>) => drafts().patchSession(change);
beforeEach(() => {
  Object.assign(phone, { demo: false, computers: ['mac', 'mini'] });
  useNewDrafts.setState({ session: newSessionDraft(), restored: true, demo: false, machineKey: null, shownKey: 'mac', news: ['a'], sendAsked: null, closing: null, sending: false, problem: null, mayLeave: false });
});
/** The app ends, wherever it was, starts again, and New opens. */
const restart = () => {
  useNewDrafts.setState({ session: newSessionDraft(), restored: false, demo: false, machineKey: null, shownKey: null, news: [], sending: false, problem: null });
  drafts().entered('b');
  drafts().setShownKey(drafts().machineKey ?? phone.computers[0]);
  return drafts().session;
};

describe('files attached to the Session being written', () => {
  // SAFETY: a draft only reads where its files are.
  const file = (key: string, uri: string) => ({ key, file: { uri } as PickedFile });
  beforeEach(() => {
    write({ files: [file('1', 'a'), file('2', 'a'), file('3', 'b')] });
    deleted.length = 0;
  });

  it('lose their copy once no attachment uses it', () => {
    write({ files: drafts().session.files.filter(({ key }) => key !== '1') });
    expect(deleted).toEqual([]);
    write({ files: drafts().session.files.filter(({ key }) => key !== '2') });
    expect(deleted).toEqual(['a']);
  });

  it('keep it through a create that fails, and lose it once the Session exists', () => {
    const made = drafts().session;
    drafts().began();
    drafts().failed({ machineKey: 'mac', draft: made, message: 'offline', unconfirmed: false });
    drafts().left('a');
    expect(deleted).toEqual([]);
    drafts().sent(made);
    expect(deleted).toEqual(['a', 'a', 'b']);
  });

  it('lose it with a draft whose computer was removed from the phone', () => {
    phone.computers = ['mini'];
    drafts().entered('b');
    expect(deleted).toContain('b');
  });
});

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

describe('after the app has quit', () => {
  it('has the words that were not sent, without pictures or picks', () => {
    const words = { text: 'fix the login', name: 'Login', goal: 'ship it', behavior: 'be brief' };
    write({ ...words, pinned: true, images: [{ key: 'a', mimeType: 'image/png', data: '', uri: '' }] });
    expect(restart()).toEqual({ ...newSessionDraft(), ...words });
    // Cleared words stay gone.
    write({ text: '', name: '', goal: '', behavior: undefined });
    expect(restart()).toEqual(newSessionDraft());
  });

  it('does not offer a message whose create was on its way or went through, but does after a failure', () => {
    write({ text: 'fix the login' });
    drafts().began();
    expect(restart().text).toBe('');

    write({ text: 'fix the login' });
    drafts().began();
    drafts().failed({ machineKey: 'mac', draft: drafts().session, message: 'No space left', unconfirmed: false });
    expect(restart().text).toBe('fix the login');

    drafts().began();
    drafts().sent(drafts().session);
    expect(restart().text).toBe('');
  });

  it('keeps nothing from the demo, and brings the person\'s own words back after it', () => {
    write({ text: 'my own' });
    phone.demo = true;
    expect(restart().text).toBe('');
    write({ text: 'a demo message' });
    phone.demo = false;
    expect(restart().text).toBe('my own');
  });

  it('keeps the demo\'s words in the demo while the app runs on, too', () => {
    write({ text: 'my own' });
    phone.demo = true;
    drafts().entered('b');
    expect(drafts().session.text).toBe('');
    write({ text: 'a demo message' });
    phone.demo = false;
    drafts().left('b');
    drafts().entered('c');
    expect(drafts().session.text).toBe('my own');
  });

  it('is on the computer the words were for, picked or not', () => {
    write({ text: 'fix the login' });
    restart();
    expect(drafts().machineKey).toBe('mac');
    drafts().setMachineKey('mini');
    restart();
    expect(drafts()).toMatchObject({ machineKey: 'mini', session: { text: 'fix the login' } });
  });

  it('has no words for a computer that is no longer on this phone, and neither has a New opened without a restart', () => {
    for (const next of [restart, () => { drafts().left('a'); drafts().entered('b'); return drafts().session; }]) {
      phone.computers = ['mac', 'mini'];
      write({ text: 'for the mac' });
      phone.computers = ['mini'];
      expect(next()).toEqual(newSessionDraft());
      // Nor are they still in the file, should that computer be paired again.
      phone.computers = ['mac', 'mini'];
      expect(restart().text).toBe('');
      useNewDrafts.setState({ news: ['a'], shownKey: 'mac' });
    }
  });

  it('still says that a Session may exist already, but not that Create looks for it: that ended with the app', () => {
    write({ text: 'fix the login' });
    drafts().setMachineKey('mini');
    drafts().began();
    drafts().failed({ machineKey: 'mini', draft: drafts().session, message: 'Create looks for it before making one.', unconfirmed: true });
    expect(restart().text).toBe('fix the login');
    expect(shownProblem(drafts(), 'mini')).toBe('The Session may already be on the mini. Look there first: Create makes a new one.');
    // A second restart says the same.
    restart();
    expect(shownProblem(drafts(), 'mini')).toBe('The Session may already be on the mini. Look there first: Create makes a new one.');
    // Sent again and refused: that one is not there.
    drafts().began();
    drafts().failed({ machineKey: 'mini', draft: drafts().session, message: 'No space left', unconfirmed: false });
    restart();
    expect(shownProblem(drafts(), 'mini')).toBeUndefined();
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

  it('only keeps words that arrive once their New was asked to close', () => {
    drafts().setClosing('a');
    drafts().dictated('a', () => 'fix it', true);
    expect(drafts()).toMatchObject({ session: { text: 'fix it' }, sendAsked: null });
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

it('holds Back on the main page only while a create is on its way, and finishes a dictation first', () => {
  expect([newBack('main', true, false), newBack('main', false, false), newBack('options', false, false), newBack('behavior', false, false)]).toEqual(['hold', 'close', 'main', 'options']);
  expect(newBack('main', false, true)).toBe('finish');
});

it('sends the behavior only when it was changed', () => {
  expect(savedBehavior(DEFAULT_SESSION_PROFILE)).toBeUndefined();
  expect(savedBehavior('be brief')).toBe('be brief');
});
