import { describe, expect, it } from 'vitest';
import { dictationForTerminal, dictationModeRows, dictationPreview, micState, pickDictationMode, type MicSituation } from '../../../shared/voice/dictationMic';

const ready: MicSituation = { phase: 'idle', loaded: true, available: true, blocked: false, recordingElsewhere: false };

describe('the dictation mic', () => {
  it('is a mic that starts recording when the host has a key', () => {
    expect(micState(ready)).toEqual({ look: 'mic', dimmed: false, label: 'Dictate', press: 'start' });
  });

  it('turns into a stop key while listening, even when the box is blocked', () => {
    expect(micState({ ...ready, phase: 'listening', blocked: true })).toEqual({ look: 'stop', dimmed: false, label: 'Stop dictation', press: 'stop' });
  });

  it('shows a spinner that takes no press while starting and while the text is cleaned up', () => {
    expect(micState({ ...ready, phase: 'starting' })).toEqual({ look: 'busy', dimmed: false, label: 'Starting dictation', press: null });
    expect(micState({ ...ready, phase: 'transcribing' })).toEqual({ look: 'busy', dimmed: false, label: 'Finishing dictation', press: null });
  });

  it('stays visible with no key and opens setup', () => {
    expect(micState({ ...ready, available: false })).toEqual({ look: 'setup', dimmed: false, label: 'Set up dictation', press: 'setup' });
  });

  it('is dimmed and takes no press until the host says which keys it has', () => {
    expect(micState({ ...ready, loaded: false, available: false })).toEqual({ look: 'mic', dimmed: true, label: 'Dictate', press: null });
  });

  it('is dimmed while a send is in flight or another box is recording', () => {
    expect(micState({ ...ready, blocked: true })).toMatchObject({ look: 'mic', dimmed: true, press: null });
    expect(micState({ ...ready, recordingElsewhere: true })).toMatchObject({ look: 'mic', dimmed: true, press: null });
    // With no key the amber dot stays, so the reason for the dimmed mic is still on screen.
    expect(micState({ ...ready, available: false, blocked: true })).toMatchObject({ look: 'setup', dimmed: true, press: null });
  });
});

describe('the words heard so far', () => {
  it('follow the draft after one space', () => {
    expect(dictationPreview('fix the test', 'and run it')).toBe('fix the test and run it');
    expect(dictationPreview('fix the test ', 'and run it')).toBe('fix the test and run it');
    expect(dictationPreview('line one\n', 'line two')).toBe('line one\nline two');
  });

  it('stand alone in an empty box', () => {
    expect(dictationPreview('', 'run the tests')).toBe('run the tests');
    expect(dictationPreview('   ', 'run the tests')).toBe('run the tests');
  });
});

describe('the dictation mode', () => {
  it('is the chosen mode when the host can run it', () => {
    expect(pickDictationMode('recorded', { availableModes: ['streaming', 'recorded'], defaultMode: 'streaming' })).toBe('recorded');
  });

  it('falls back to the host default, then to whatever the host can run', () => {
    expect(pickDictationMode('recorded', { availableModes: ['streaming'], defaultMode: 'streaming' })).toBe('streaming');
    expect(pickDictationMode(null, { availableModes: ['recorded'], defaultMode: 'streaming' })).toBe('recorded');
    expect(pickDictationMode(null, { availableModes: [], defaultMode: 'streaming' })).toBeNull();
  });

  it('lists Live and Recorded, marking the one in use and the one the host has no key for', () => {
    expect(dictationModeRows('streaming', { availableModes: ['streaming'], defaultMode: 'streaming' })).toEqual([
      { mode: 'streaming', label: 'Live', detail: 'Words appear as you speak (Deepgram)', selected: true, available: true },
      { mode: 'recorded', label: 'Recorded', detail: 'Needs a fal key', selected: false, available: false },
    ]);
    expect(dictationModeRows(null, { availableModes: ['streaming', 'recorded'], defaultMode: 'recorded' })).toEqual([
      { mode: 'streaming', label: 'Live', detail: 'Words appear as you speak (Deepgram)', selected: false, available: true },
      { mode: 'recorded', label: 'Recorded', detail: 'Text appears after you stop (fal)', selected: true, available: true },
    ]);
  });
});

describe('dictated text for a terminal', () => {
  it('arrives as one line, so a terminal never reads a line break as Enter', () => {
    expect(dictationForTerminal('git status\nrm -rf build\r\n\r\nthen push')).toBe('git status rm -rf build then push');
  });

  it('drops tabs, escape sequences and Unicode line separators', () => {
    const lineSeparator = String.fromCharCode(0x2028);
    expect(dictationForTerminal('  one\ttwo\u001b[31m three' + lineSeparator + 'four\u0085five  ')).toBe('one two [31m three four five');
  });

  it('leaves ordinary sentences as they are', () => {
    expect(dictationForTerminal('Fix the flaky test, then push.')).toBe('Fix the flaky test, then push.');
  });
});
