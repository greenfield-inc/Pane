import { readFileSync } from 'node:fs';

import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'RCTView' }));

import { drawTouchable, finger as drag, Pressable, touch, type Touch } from '@/testing/touch';

import { RowTouch } from './RowTouch';

describe('a touch on a list row', () => {
  const onPress = vi.fn();
  const onLongPress = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    draw(row => createElement(RowTouch, null, row));
  });
  afterEach(() => vi.useRealTimers());

  const draw = (wrap: (row: ReactElement) => ReactElement) => drawTouchable(wrap(createElement(Pressable, { testID: 'row', onPress, onLongPress })));
  const finger = (...points: Touch[]) => drag('row', ...points);

  it('opens the row on a tap, at the left edge too, and when the finger slips a little', () => {
    finger({ x: 2, y: 40 });
    finger({ x: 200, y: 40 });
    finger({ x: 200, y: 40 }, { x: 208, y: 42 });
    expect(onPress).toHaveBeenCalledTimes(3);
  });

  it.each([2, 20, 100, 300])('never opens it on a sideways drag, from %i points in', x => {
    finger({ x, y: 40 }, { x: x + 8, y: 40 }, { x: x + 40, y: 42 }, { x: x + 80, y: 44 });
    finger({ x: x + 80, y: 40 }, { x: x + 40, y: 42 }, { x, y: 44 });
    // Back to where it started is still a drag.
    finger({ x, y: 40 }, { x: x + 60, y: 40 }, { x, y: 40 });
    vi.advanceTimersByTime(1_000);
    expect(onPress).not.toHaveBeenCalled();
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it('would open on that drag without RowTouch: nothing else ends the press', () => {
    draw(row => row);
    finger({ x: 2, y: 40 }, { x: 80, y: 44 });
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('opens its menu on a long press, and opens on a tap after a drag', () => {
    touch('row', 'topTouchStart', { x: 2, y: 40 });
    vi.advanceTimersByTime(700);
    touch('row', 'topTouchEnd', { x: 2, y: 40 });
    expect(onLongPress).toHaveBeenCalledOnce();
    expect(onPress).not.toHaveBeenCalled();
    finger({ x: 2, y: 40 }, { x: 80, y: 40 });
    finger({ x: 2, y: 40 });
    expect(onPress).toHaveBeenCalledOnce();
  });
});

describe('the rows of a list that swipes', () => {
  it.each(['panes/SwipeRow', 'home/SessionRows', 'home/BoardRows', 'home/HistoryScreen', 'allMachines/AllMachinesRows'])('%s: a row is in RowTouch, with its swipes or without', file => {
    const code = readFileSync(new URL(`../${file}.tsx`, import.meta.url), 'utf8');
    if (file === 'panes/SwipeRow') expect(code).toMatch(/<RowTouch[^]*<ReanimatedSwipeable[^]*<\/ReanimatedSwipeable>\s*<\/RowTouch>/);
    // Where a row may have no swipes, the bare one is wrapped too.
    else expect(code.match(/<RowTouch>/g)?.length).toBe(code.match(/<SwipeRow /g)?.length);
  });
});
