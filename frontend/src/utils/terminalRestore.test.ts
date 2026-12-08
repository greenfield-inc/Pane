import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTerminalOutputAcknowledger,
  selectTerminalBracketedPasteMode,
  selectTerminalRestoreContent,
  terminalOutputByteLength,
} from './terminalRestore';

describe('selectTerminalBracketedPasteMode', () => {
  it('reads bracketed paste mode from an active serialized alternate-screen snapshot', () => {
    expect(selectTerminalBracketedPasteMode({
      isAlternateScreen: true,
      serializedBuffer: '\x1b[?1049h\x1b[Hsplash\x1b[?2004h',
    })).toBe(true);

    expect(selectTerminalBracketedPasteMode({
      isAlternateScreen: true,
      serializedBuffer: '\x1b[?1049h\x1b[Hvim',
    })).toBe(false);
  });

  it('tracks the latest ?2004 transition in raw fallback buffers and ignores stale serialized snapshots', () => {
    expect(selectTerminalBracketedPasteMode({
      isAlternateScreen: true,
      alternateScreenBuffer: '\x1b[?1049h\x1b[?2004hframe',
    })).toBe(true);

    expect(selectTerminalBracketedPasteMode({
      isAlternateScreen: true,
      alternateScreenBuffer: '\x1b[?1049h\x1b[?2004hframe\x1b[?2004l',
    })).toBe(false);

    expect(selectTerminalBracketedPasteMode({
      isAlternateScreen: true,
      scrollbackBuffer: 'primary-0\r\n',
    })).toBeUndefined();

    expect(selectTerminalBracketedPasteMode({
      isAlternateScreen: false,
      scrollbackBuffer: 'prompt\x1b[?2004h',
      serializedBuffer: 'stale snapshot without mode',
    })).toBe(true);

    expect(selectTerminalBracketedPasteMode({
      isAlternateScreen: true,
      alternateScreenBuffer: '\x1b[?1049;2004hframe',
    })).toBe(true);

    expect(selectTerminalBracketedPasteMode({
      isAlternateScreen: false,
      scrollbackBuffer: 'prompt\x1b[?2004h\x1bc',
    })).toBe(false);

    expect(selectTerminalBracketedPasteMode({
      isAlternateScreen: false,
      scrollbackBuffer: 'prompt\x1b[?2004h\x1b[!p',
    })).toBe(false);
  });
});

describe('selectTerminalRestoreContent', () => {
  it('prefers the authoritative serialized state for an active alternate screen', () => {
    expect(selectTerminalRestoreContent({
      isAlternateScreen: true,
      scrollbackBuffer: 'claude --resume session-id',
      alternateScreenBuffer: '\x1b[?1049hagent output',
      serializedBuffer: '\x1b[?1049hserialized agent screen',
    })).toEqual({
      content: '\x1b[?1049hserialized agent screen',
      source: 'serialized',
    });
  });

  it('falls back to captured alternate-screen bytes for older state payloads', () => {
    expect(selectTerminalRestoreContent({
      isAlternateScreen: true,
      scrollbackBuffer: 'shell output',
      alternateScreenBuffer: '\x1b[?1049hagent output',
    })).toEqual({
      content: '\x1b[?1049hagent output',
      source: 'alternateScreen',
    });
  });

  it('keeps normal shell restoration on scrollback', () => {
    expect(selectTerminalRestoreContent({
      isAlternateScreen: false,
      scrollbackBuffer: ['first', 'second'],
      serializedBuffer: 'old snapshot',
    })).toEqual({ content: 'first\nsecond', source: 'scrollback' });
  });
});

describe('terminal output acknowledgements', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses UTF-8 bytes for multibyte terminal output', () => {
    expect(terminalOutputByteLength('A界🙂')).toBe(8);
  });

  it('batches consumed chunks until the size threshold', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const acknowledger = createTerminalOutputAcknowledger(send, 5, 100);

    acknowledger.acknowledge('ab');
    expect(send).not.toHaveBeenCalled();
    acknowledger.acknowledge('界');

    expect(send).toHaveBeenCalledWith(5);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('flushes a partial batch on the bounded timer and on disposal', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const acknowledger = createTerminalOutputAcknowledger(send, 5_000, 100);

    acknowledger.acknowledge('first');
    vi.advanceTimersByTime(99);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenNthCalledWith(1, 5);

    acknowledger.acknowledge('last');
    acknowledger.dispose();
    expect(send).toHaveBeenNthCalledWith(2, 4);
  });
});
