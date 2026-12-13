import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import { createElement, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'RCTView' }));

import { fromNative, loadFabric, loadNative } from '@/testing/fabric';

import { RowTouch } from './RowTouch';

type Touch = { x: number; y: number };
interface PressabilityClass { new (config: object): { getEventHandlers(): object } }

const phone = loadFabric({ measure: () => done => done(0, 0, 390, 80, 0, 0) });

/** React Native's own press handling. */
const Pressability = (() => {
  const fromExpo = createRequire(createRequire(import.meta.url).resolve('expo/package.json'));
  const babel = fromExpo('@babel/core') as { transformSync(code: string, options: object): { code: string } };
  const pressFile = fromNative.resolve('react-native/Libraries/Pressability/Pressability.js');
  const press = loadNative('Pressability', babel.transformSync(readFileSync(pressFile, 'utf8'), {
    filename: pressFile, babelrc: false, configFile: false, presets: [fromExpo.resolve('babel-preset-expo')], caller: { name: 'metro', bundler: 'metro', platform: 'ios' },
  }).code, {
    '../../src/private/featureflags/ReactNativeFeatureFlags': { shouldPressibilityUseW3CPointerEventsForHover: () => false },
    '../Components/Sound/SoundManager': {}, '../ReactNative/UIManager': {},
    '../StyleSheet/Rect': { normalizeRect: (rect: unknown) => rect },
    '../Utilities/Platform': { OS: 'ios' }, './HoverState': { isHoverEnabled: () => false },
    './PressabilityPerformanceEventEmitter.js': { emitEvent: () => undefined },
    invariant: (ok: unknown, message: string) => { if (!ok) throw new Error(message); },
  });
  // SAFETY: React Native's class, loaded above from its own file.
  return press.default as PressabilityClass;
})();

describe('a touch on a list row', () => {
  const onPress = vi.fn();
  const onLongPress = vi.fn();
  let root = 1;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    draw(row => createElement(RowTouch, null, row));
  });
  afterEach(() => vi.useRealTimers());

  const draw = (wrap: (row: ReactElement) => ReactElement) => {
    root += 10;
    phone.render(wrap(createElement('RCTView', { testID: 'row', ...new Pressability({ onPress, onLongPress }).getEventHandlers() })), root, null, false);
    vi.runAllTimers();
  };
  const send = (type: string, { x, y }: Touch, down: boolean) => {
    const touch = { identifier: 0, target: 1, pageX: x, pageY: y, locationX: x, locationY: y, timestamp: Date.now() };
    phone.send('row', type, { ...touch, touches: down ? [touch] : [], changedTouches: [touch] });
  };
  /** One finger down at the first point, through the others, and up at the last. */
  const finger = (...points: Touch[]) => {
    send('topTouchStart', points[0], true);
    vi.advanceTimersByTime(60);
    for (const point of points.slice(1)) {
      send('topTouchMove', point, true);
      vi.advanceTimersByTime(16);
    }
    send('topTouchEnd', points.at(-1)!, false);
    vi.advanceTimersByTime(200);
  };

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
    send('topTouchStart', { x: 2, y: 40 }, true);
    vi.advanceTimersByTime(700);
    send('topTouchEnd', { x: 2, y: 40 }, false);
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
