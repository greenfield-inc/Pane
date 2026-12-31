import { describe, expect, it } from 'vitest';
import { QUOTES, quoteForDay } from './dailyQuote';

const at = (day: number, hour = 12, minute = 0) => quoteForDay(new Date(2026, 9, day, hour, minute).getTime());

describe('quoteForDay', () => {
  it('holds all day and changes at local midnight', () => {
    expect(at(23, 0, 0)).toBe(at(23, 23, 59));
    expect(at(24, 0, 0)).not.toBe(at(23, 23, 59));
  });

  // From October 1 the run crosses the end of daylight saving time.
  it('shows them all before one repeats', () => {
    const days = QUOTES.map((_, day) => at(1 + day, day % 24));
    expect(new Set(days).size).toBe(QUOTES.length);
    expect(at(1 + QUOTES.length)).toBe(days[0]);
  });

  it('steps from the day\'s quote and wraps at both ends', () => {
    const first = new Date(1970, 0, 1, 12).getTime();
    const last = QUOTES.length - 1;
    expect(quoteForDay(first)).toBe(QUOTES[0]);
    expect(quoteForDay(first, -1)).toBe(QUOTES[last]);
    expect(quoteForDay(first, last)).toBe(QUOTES[last]);
    expect(quoteForDay(first, last + 1)).toBe(QUOTES[0]);
    expect(quoteForDay(first, -2 * QUOTES.length - 1)).toBe(QUOTES[last]);
  });
});

describe('QUOTES', () => {
  it('each has words, a name, an X handle and an https source', () => {
    for (const quote of QUOTES) {
      expect(quote.text.trim(), quote.source).not.toBe('');
      expect(quote.who.trim(), quote.text).not.toBe('');
      expect(quote.handle, quote.text).toMatch(/^\w{1,15}$/);
      expect(new URL(quote.source).protocol, quote.text).toBe('https:');
    }
  });

  it('has no quote twice and nobody twice in a row, also from the last to the first', () => {
    expect(new Set(QUOTES.map(quote => quote.text)).size).toBe(QUOTES.length);
    QUOTES.forEach((quote, index) => expect(quote.handle, quote.text).not.toBe(QUOTES[(index + 1) % QUOTES.length].handle));
  });
});
