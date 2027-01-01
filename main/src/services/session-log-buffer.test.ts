import { describe, expect, it } from 'vitest';
import { SessionLogBuffer, type LogEntry } from '../../../shared/utils/session-log-buffer';

const MIB = 1024 * 1024;
const line = (message: string, source?: string): LogEntry => ({ timestamp: '2026-01-01T00:00:00Z', level: 'info', message, source });
const messages = (buffer: SessionLogBuffer) => buffer.snapshot().map(entry => entry.message);

describe('SessionLogBuffer', () => {
  it('keeps the newest 1,000 lines in order however often it goes round', () => {
    const buffer = new SessionLogBuffer();
    for (let index = 0; index < 3500; index++) buffer.append(line(`${index}`));
    const kept = messages(buffer);
    expect(kept).toHaveLength(1000);
    expect([kept[0], kept[499], kept[500], kept[999]]).toEqual(['2500', '2999', '3000', '3499']);
  });

  it('keeps the order when large lines push out several small ones after going round', () => {
    const buffer = new SessionLogBuffer();
    for (let index = 0; index < 1500; index++) buffer.append(line(`${index}`));
    // 1,000 lines of 3 or 4 bytes are 3,500 bytes, so this leaves room for only the last 25 of 4 bytes.
    buffer.append(line('x'.repeat(MIB - 100)));
    const kept = messages(buffer);
    expect(kept).toHaveLength(26);
    expect([kept[0], kept[24]]).toEqual(['1475', '1499']);
  });

  it('counts source and text in UTF-8 bytes, up to exactly 1 MiB', () => {
    const buffer = new SessionLogBuffer();
    buffer.append(line('é'.repeat(100), 'ü'));
    buffer.append(line('x'.repeat(MIB - 202)));
    expect(buffer.snapshot()).toHaveLength(2);
    buffer.append(line('y'));
    expect(buffer.snapshot()).toHaveLength(2);
    expect(messages(buffer)[1]).toBe('y');
  });

  // Each limit falls inside the last character that starts before it.
  it.each([
    ['2-byte', 'é', 524287], ['3-byte', '語', 349525], ['4-byte', '💡', 262143],
  ])('cuts a line of %s characters between characters', (_, character, whole) => {
    const entry = new SessionLogBuffer().append(line(`a${character.repeat(MIB / 2)}`));
    expect(entry.message).toBe(`a${character.repeat(whole)}`);
  });

  it('cuts a long source at 1 KiB between characters', () => {
    expect(new SessionLogBuffer().append(line('text', `a${'💡'.repeat(1000)}`)).source).toBe(`a${'💡'.repeat(255)}`);
  });

  it('keeps control characters, a byte order mark and an empty line as they are', () => {
    const buffer = new SessionLogBuffer();
    for (const text of ['\u001b[31mred\u001b[0m\r\n', '\ufeffstart', '']) buffer.append(line(text));
    expect(messages(buffer)).toEqual(['\u001b[31mred\u001b[0m\r\n', '\ufeffstart', '']);
  });

  it('leaves the caller\'s line and earlier snapshots alone, and keeps one object per line', () => {
    const buffer = new SessionLogBuffer();
    const given = line('x'.repeat(MIB + 5));
    const entry = buffer.append(given);
    expect(given.message).toHaveLength(MIB + 5);
    const before = buffer.snapshot();
    expect(before[0]).toBe(entry);
    buffer.append(line('next'));
    expect(before).toEqual([entry]);
    expect(messages(buffer)).toEqual(['next']);
  });

  it('starts again empty after a clear, with its whole room', () => {
    const buffer = new SessionLogBuffer();
    for (let index = 0; index < 1200; index++) buffer.append(line('x'.repeat(1000)));
    buffer.clear();
    expect(buffer.snapshot()).toEqual([]);
    buffer.append(line('a'));
    buffer.append(line('b'.repeat(MIB - 1)));
    expect(buffer.snapshot()).toHaveLength(2);
  });
});
