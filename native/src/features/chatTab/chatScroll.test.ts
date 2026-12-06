import { describe, expect, it } from 'vitest';

import { awayFromLatest } from './chatScroll';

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
