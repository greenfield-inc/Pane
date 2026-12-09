import { describe, expect, it } from 'vitest';
import { sessionRowNotes, spokenSessionRowNotes } from './sessionRowNotes';

describe('a Session row\'s notes (T-204)', () => {
  it('says nothing for a Session with nothing to say', () => {
    expect(sessionRowNotes({}, { profiles: true, readyAgain: 0 })).toEqual([]);
  });

  it('says a changed profile, with how to take it, only with Profiles on', () => {
    const notes = sessionRowNotes({ agentProfileChanged: true }, { profiles: true, readyAgain: 0 });
    expect(notes).toEqual([{ key: 'profile-changed', tone: 'warning', text: expect.stringContaining('Reload profile') }]);
    expect(sessionRowNotes({ agentProfileChanged: true }, { profiles: false, readyAgain: 0 })).toEqual([]);
  });

  it('says a gone profile in place of a changed one', () => {
    const notes = sessionRowNotes({ agentProfileChanged: true, agentProfileGone: true }, { profiles: true, readyAgain: 0 });
    expect(notes.map(note => [note.key, note.tone])).toEqual([['profile-gone', 'error']]);
    expect(notes[0]?.text).toContain('Switch profile to pick one again');
  });

  it('counts approvals ready again, with Profiles on or off', () => {
    expect(sessionRowNotes({}, { profiles: false, readyAgain: 1 })).toEqual([{ key: 'ready-again', tone: 'info', text: '1 approval updated and ready again' }]);
    const both = sessionRowNotes({ agentProfileChanged: true }, { profiles: true, readyAgain: 2 });
    expect(both.map(note => note.key)).toEqual(['profile-changed', 'ready-again']);
    expect(spokenSessionRowNotes(both)).toBe(`${both[0]?.text}. 2 approvals updated and ready again`);
  });
});
