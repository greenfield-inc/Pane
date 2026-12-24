import { describe, expect, it } from 'vitest';
import { QUOTES, quoteForDay } from './dailyQuote';

const at = (day: number, hour = 12, minute = 0) => quoteForDay(new Date(2026, 9, day, hour, minute).getTime());

describe('quoteForDay', () => {
  it('holds all day and changes at local midnight', () => {
    expect(at(23, 0, 0)).toBe(at(23, 23, 59));
    expect(at(24, 0, 0)).not.toBe(at(23, 23, 59));
  });

  // From October 1 the run crosses the end of daylight saving time.
  it('shows all 50 before one repeats', () => {
    expect(new Set(QUOTES.map(quote => quote.text)).size).toBe(50);
    const days = Array.from({ length: 50 }, (_, day) => at(1 + day, day % 24));
    expect(new Set(days).size).toBe(50);
    expect(at(51)).toBe(days[0]);
  });
});
