import { describe, expect, it } from 'vitest';
import { memberNote, notesAreBold, paneRowNotes, sessionRowNotes, spokenRow, type PaneRowFacts, type SessionRowFacts } from './rowNotes';
import { panesRowState, paneRowState } from './paneRowState';

const session = (facts: Partial<SessionRowFacts> = {}) => sessionRowNotes({
  session: {}, profiles: true, own: { activity: 'idle' }, opensResuming: true, waiting: 0, withAgent: 0, readyAgain: 0, ...facts,
});
const pane = (facts: Partial<PaneRowFacts> = {}) => paneRowNotes({ state: { activity: 'idle' }, waiting: 0, finished: false, opensResuming: true, ...facts });
const keys = (notes: { key: string }[]) => notes.map(note => note.key);
const texts = (notes: { text: string }[]) => notes.map(note => note.text);

describe('what a Session row says', () => {
  it('says nothing for a Session with nothing to say', () => {
    expect(session()).toEqual([]);
    expect(spokenRow('Open Session Launch', [])).toBe('Open Session Launch');
  });

  it('is bold for its own question, a folded Pane\'s, or an unread reply, and for nothing else', () => {
    expect(notesAreBold(session({ own: { activity: 'question' } }))).toBe(true);
    expect(notesAreBold(session({ foldedPanes: { activity: 'question' } }))).toBe(true);
    expect(notesAreBold(session({ session: { readState: { clock: 2, viewed: 1, replied: 2 } } }))).toBe(true);
    expect(notesAreBold(session({ waiting: 2, withAgent: 1, readyAgain: 1, offline: 'build-box is offline since 11:40', session: { agentProfileChanged: true } }))).toBe(false);
  });

  it('says a changed profile, or a gone one in its place, only with Profiles on', () => {
    expect(texts(session({ session: { agentProfileChanged: true } }))).toEqual([expect.stringContaining('Reload profile')]);
    expect(texts(session({ session: { agentProfileChanged: true, agentProfileGone: true } }))).toEqual([expect.stringContaining('Switch profile to pick one again')]);
    expect(session({ profiles: false, session: { agentProfileChanged: true } })).toEqual([]);
  });

  it('counts approvals with the agent and ready again, with Profiles on or off', () => {
    expect(texts(session({ profiles: false, withAgent: 1, readyAgain: 2 }))).toEqual([
      '1 approval is with the agent, nothing to do yet', '2 approvals updated and ready again',
    ]);
  });

  it('names a usage limit until it resets', () => {
    const limited = (resetAt?: number) => session({ session: { usageLimits: [{ agent: 'claude', detectedAt: 1, panelId: 'c', resetAt }] } });
    expect(texts(limited())).toEqual(['Usage limit reached. Claude']);
    expect(texts(limited(Date.now() + 60_000))[0]).toMatch(/^Usage limit reached\. Claude, resets /);
    expect(limited(1000)).toEqual([]);
  });

  it('says an agent isn\'t running, in its own chat or a folded Pane, without bold', () => {
    const failed = { activity: 'idle', couldNotStart: 'Codex is not signed in' } as const;
    const notes = session({ own: failed, foldedPanes: failed });
    expect(texts(notes)).toEqual([
      'An agent in it isn’t running: Codex is not signed in.', 'An agent in one of its Panes isn’t running: Codex is not signed in.',
    ]);
    expect(notesAreBold(notes)).toBe(false);
  });

  it('promises that opening it starts it only while its own chat is paused', () => {
    const paused = { at: new Date().toISOString(), by: 'manual' as const };
    const note = (facts: Parameters<typeof session>[0]) => texts(session(facts))[0];
    expect(note({ session: { paused, chatPaused: true } })).toContain('Open it to start it again');
    // `sessions pause` leaves a chat tab running and pauses the terminals beside it: opening starts none of them.
    expect(note({ session: { paused } })).not.toContain('Open it');
    expect(note({ session: { paused, chatPaused: true }, opensResuming: false })).not.toContain('Open it');
  });

  it('says where it is moving in place of being paused by the move', () => {
    const paused = { at: '2026-12-01T09:00:00Z', by: 'move' as const };
    const move = { state: 'arriving' as const, machine: 'build-box', moveId: 'm', at: '2026-12-01T09:00:00Z' };
    expect(texts(session({ session: { paused, move } }))).toEqual(['Arriving from build-box. It opens once it has arrived.']);
  });

  it('tells a screen reader all of it, the offline computer first', () => {
    const notes = session({ own: { activity: 'question' }, waiting: 1, offline: 'build-box is offline since 11:40' });
    expect(spokenRow('Session Launch on build-box', notes)).toBe('Session Launch on build-box. build-box is offline since 11:40. Its agent has stopped at a question. 1 approval waiting for you');
  });
});

describe('what a Pane row says', () => {
  it('is bold for a question and for work finished and not looked at', () => {
    expect(notesAreBold(pane({ state: { activity: 'question' } }))).toBe(true);
    expect(notesAreBold(pane({ finished: true }))).toBe(true);
    expect(notesAreBold(pane({ state: { activity: 'working', couldNotStart: 'Signed out.' }, waiting: 1 }))).toBe(false);
  });

  it('stops saying it works once its computer is offline, but keeps its question', () => {
    const offline = 'build-box is offline since 11:40';
    expect(keys(pane({ state: { activity: 'working' }, offline }))).toEqual(['offline']);
    expect(notesAreBold(pane({ state: { activity: 'question' }, offline }))).toBe(true);
  });

  it('says how its computer stands to its Session', () => {
    expect(memberNote({ label: 'build-box', state: 'older-pane' }, false)?.text).toBe('build-box needs a Pane update');
    expect(memberNote({ label: 'build-box', state: 'online' }, true)?.text).toBe('On build-box, not shared with you');
    expect(memberNote({ label: 'build-box', state: 'online' }, false)).toBeUndefined();
  });
});

describe('a Pane\'s tabs in one state', () => {
  it('rolls several Panes up, a question and an agent that isn\'t running both', () => {
    expect(panesRowState([{ activity: 'working' }, { activity: 'question' }, { activity: 'idle', couldNotStart: 'It quit.' }])).toEqual({ activity: 'question', couldNotStart: 'It quit.' });
    expect(panesRowState([])).toEqual({ activity: 'idle' });
  });


  it('keeps a tab that couldn\'t start apart from a question and from work', () => {
    const failed = { state: 'blocked', couldNotStart: 'Signed out.' } as const;
    expect(paneRowState([failed])).toEqual({ activity: 'idle', couldNotStart: 'Signed out.' });
    expect(paneRowState([failed, { state: 'working' }])).toEqual({ activity: 'working', couldNotStart: 'Signed out.' });
    expect(paneRowState([{ state: 'working' }, { state: 'blocked' }]).activity).toBe('question');
  });
});
