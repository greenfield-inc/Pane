import { describe, expect, it } from 'vitest';

import {
  MIC_PERMISSION_MESSAGE,
  canStartDictation,
  dictationMaySend,
  isNarrowRow,
  joinDictation,
  parseModePreference,
  parseSendOnStop,
  recordingElsewhere,
  releasedOwner,
  shouldSendOnStop,
  showsChatMic,
  voiceMessageOpensSettings,
} from './dictationRules';

describe('voiceMessageOpensSettings', () => {
  it('offers Settings for the microphone permission message', () => {
    expect(MIC_PERMISSION_MESSAGE).toBe('Allow microphone access in Settings to dictate.');
    expect(voiceMessageOpensSettings('Allow microphone access in Settings to dictate.')).toBe(true);
  });

  it('offers only Dismiss for other messages', () => {
    expect(voiceMessageOpensSettings('The voice connection dropped. Kept what was heard.')).toBe(false);
    expect(voiceMessageOpensSettings('Stopped after 30 seconds of silence.')).toBe(false);
    expect(voiceMessageOpensSettings('')).toBe(false);
  });
});

describe('shouldSendOnStop', () => {
  it('sends text that ended cleanly when the choice is on', () => {
    expect(shouldSendOnStop({ sendOnStop: true, text: 'run the tests', notice: undefined })).toBe(true);
  });

  it('keeps the text in the box when the choice is off', () => {
    expect(shouldSendOnStop({ sendOnStop: false, text: 'run the tests', notice: undefined })).toBe(false);
  });

  it('keeps the text in the box when the recording ended with a notice', () => {
    expect(shouldSendOnStop({ sendOnStop: true, text: 'run the tests', notice: 'Stopped after 30 seconds of silence.' })).toBe(false);
  });

  it('sends nothing when nothing was heard', () => {
    expect(shouldSendOnStop({ sendOnStop: true, text: '', notice: undefined })).toBe(false);
    expect(shouldSendOnStop({ sendOnStop: true, text: '   ', notice: undefined })).toBe(false);
  });
});

describe('isNarrowRow', () => {
  it('is narrow under 360 points', () => {
    expect(isNarrowRow(320)).toBe(true);
    expect(isNarrowRow(359.5)).toBe(true);
  });

  it('is wide from 360 points', () => {
    expect(isNarrowRow(360)).toBe(false);
    expect(isNarrowRow(412)).toBe(false);
  });

  it('counts a row not measured yet as wide', () => {
    expect(isNarrowRow(0)).toBe(false);
  });
});

describe('dictation preferences', () => {
  it('reads a saved mode', () => {
    expect(parseModePreference('streaming')).toBe('streaming');
    expect(parseModePreference('recorded')).toBe('recorded');
  });

  it('reads nothing saved, or anything unknown, as the host default', () => {
    expect(parseModePreference(null)).toBe(null);
    expect(parseModePreference('')).toBe(null);
    expect(parseModePreference('whisper')).toBe(null);
  });

  it('reads Send when I stop as off unless saved on', () => {
    expect(parseSendOnStop('true')).toBe(true);
    expect(parseSendOnStop(null)).toBe(false);
    expect(parseSendOnStop('false')).toBe(false);
  });
});

describe('one recording at a time', () => {
  it('lets a box start when nothing records, or when it is the one recording', () => {
    expect(canStartDictation(null, 'left')).toBe(true);
    expect(canStartDictation('left', 'left')).toBe(true);
  });

  it('refuses a box while another records', () => {
    expect(canStartDictation('left', 'right')).toBe(false);
  });

  it('dims the other box only', () => {
    expect(recordingElsewhere('left', 'right')).toBe(true);
    expect(recordingElsewhere('left', 'left')).toBe(false);
    expect(recordingElsewhere(null, 'right')).toBe(false);
  });

  it('frees the microphone only for the box that held it', () => {
    expect(releasedOwner('left', 'left')).toBe(null);
    expect(releasedOwner('left', 'right')).toBe('left');
    expect(releasedOwner(null, 'right')).toBe(null);
  });
});

describe('where dictated words go and when they are sent', () => {
  it('adds dictated words to the end of a box, a space apart', () => {
    expect(joinDictation('', 'hello')).toBe('hello');
    expect(joinDictation('fix the test  ', 'and push')).toBe('fix the test and push');
  });

  it('presses Send for a terminal only while its tab is open and it runs an agent', () => {
    expect(dictationMaySend({ stillOpen: true, agent: true })).toBe(true);
    expect(dictationMaySend({ stillOpen: false, agent: true })).toBe(false);
    expect(dictationMaySend({ stillOpen: true, agent: false })).toBe(false);
  });

  it('draws no chat mic once the agent has stopped, but keeps the stop key of a recording under way', () => {
    expect(showsChatMic(false, 'idle')).toBe(true);
    expect(showsChatMic(true, 'idle')).toBe(false);
    expect(showsChatMic(true, 'listening')).toBe(true);
    expect(showsChatMic(true, 'transcribing')).toBe(true);
  });
});
