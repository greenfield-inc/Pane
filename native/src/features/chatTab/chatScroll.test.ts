import { describe, expect, it } from 'vitest';

import { awayFromLatest, openingAt, placeShown } from './chatScroll';

/** A 600 pt tall list over 3000 pt of conversation, scrolled to `y`. */
const at = (y: number) => ({ contentOffset: { y }, contentSize: { height: 3000 }, layoutMeasurement: { height: 600 } });

describe('the chat’s Latest button', () => {
  it('stays hidden at the newest message', () => {
    expect(awayFromLatest(at(2400))).toBe(false);
  });

  it('stays hidden within 160 pt of it, so a nudge or a streaming reply never flashes it', () => {
    expect(awayFromLatest(at(2240))).toBe(false);
  });

  it('shows once the newest message is more than 160 pt below the fold', () => {
    expect(awayFromLatest(at(2239))).toBe(true);
    expect(awayFromLatest(at(0))).toBe(true);
  });

  it('stays hidden for a conversation shorter than the screen', () => {
    expect(awayFromLatest({ contentOffset: { y: 0 }, contentSize: { height: 300 }, layoutMeasurement: { height: 600 } })).toBe(false);
  });
});

describe('a chat left scrolled up', () => {
  const rows = (...keys: string[]) => keys.map(key => ({ key }));
  /** The list's own numbers: rows from 0, 250 pt down, under 74 pt of padding and Earlier messages. */
  const shown = { data: rows('a', 'b', 'c'), start: 1, scroll: 250, positionAtIndex: (index: number) => [0, 100, 900][index] };

  it('opens on the row it was left on, as far into it, wherever that row is by then', () => {
    const place = placeShown(shown, 74);
    expect(place).toEqual({ row: 'b', into: 76 });
    expect(openingAt(rows('earlier', 'a', 'b', 'c', 'new'), place)).toEqual({ index: 2, viewOffset: -76 });
  });

  it('opens at its newest message when that row is gone, or nobody had scrolled up', () => {
    expect(openingAt(rows('x', 'y'), placeShown(shown, 74))).toBeUndefined();
    expect(openingAt(rows('a', 'b', 'c'), undefined)).toBeUndefined();
  });

  it('has no place before its list has drawn a row', () => {
    expect(placeShown({ ...shown, start: -1 }, 74)).toBeUndefined();
  });
});
