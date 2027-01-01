import { describe, expect, it } from 'vitest';
import { appendAnsiSafe } from './ansiTrim';

const CAP = 10_000;

describe('appendAnsiSafe', () => {
  it('keeps the newest output, never more than 10% past the cap', () => {
    let stream = '';
    let log = '';
    for (let i = 0; i < 2_000; i++) {
      const chunk = `line ${i} ─ ok\r\n`;
      stream += chunk;
      log = appendAnsiSafe(log, chunk, CAP);
      expect(log.length).toBeLessThanOrEqual(CAP * 1.1);
      expect(stream.endsWith(log)).toBe(true);
    }
    expect(log.length).toBeGreaterThan(CAP * 0.9);
  });

  it('does not cut a full log again for every chunk', () => {
    const chunk = `${'x'.repeat(48)}\r\n`;
    let log = appendAnsiSafe('', chunk.repeat(CAP / chunk.length), CAP);
    let cuts = 0;
    for (let i = 0; i < 1_000; i++) {
      const next = appendAnsiSafe(log, chunk, CAP);
      if (next.length < log.length + chunk.length) cuts += 1;
      log = next;
    }
    // 50,000 characters arrive and each cut makes room for about 1,000 of them.
    expect(cuts).toBeGreaterThan(0);
    expect(cuts).toBeLessThan(60);
  });

  it('cuts a chunk larger than the whole log back to the cap', () => {
    const log = appendAnsiSafe('old\r\n', 'new line\r\n'.repeat(5_000), CAP);
    expect(log.length).toBeLessThanOrEqual(CAP);
    expect(log.startsWith('new line')).toBe(true);
  });

  it('never leaves a torn escape sequence at the start', () => {
    let log = '';
    for (let i = 0; i < 3_000; i++) {
      log = appendAnsiSafe(log, `\x1b[38;5;${i % 256}mword\x1b[0m `, CAP);
      // Starting inside "word" is fine; starting inside "\x1b[38;5;12m" is not.
      expect(log).not.toMatch(/^(?:\[|[\d;]+m|m)/);
    }
  });
});
