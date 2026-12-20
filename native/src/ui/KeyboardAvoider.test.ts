import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({
  keyboard: 0,
  heard: new Map<string, (event: object) => void>(),
  /** Springs under way on the UI thread: the test lands them. */
  flights: [] as (() => void)[],
  /** The last style React drew for each view. */
  drawn: new Map<string, Record<string, unknown>>(),
}));

vi.mock('react-native', async () => {
  const { createElement: draw } = await import('react');
  const flat = (style: unknown): object[] => (Array.isArray(style) ? style.flatMap(flat) : style ? [style] : []);
  const View = ({ testID, style, children }: { testID?: string; style?: unknown; children?: ReactNode }) => {
    const own = Object.assign({}, ...flat(style)) as Record<string, unknown>;
    phone.drawn.set(testID ?? ('height' in own ? 'gap' : 'top' in own ? 'list' : 'space'), own);
    return draw('RCTView', null, children);
  };
  const listen = (name: string, heard: (event: object) => void) => { phone.heard.set(name, heard); return { remove: () => undefined }; };
  return {
    View, Platform: { OS: 'ios' }, PixelRatio: { get: () => 3 }, AppState: { addEventListener: () => ({ remove: () => undefined }) },
    Dimensions: { get: () => ({ height: 800 }) }, useWindowDimensions: () => ({ height: 800 }),
    Keyboard: { isVisible: () => phone.keyboard > 0, metrics: () => ({ height: phone.keyboard, screenY: 800 - phone.keyboard }), addListener: listen },
  };
});
vi.mock('react-native-reanimated', async () => {
  const { useEffect, useRef } = await import('react');
  const shared = (initial: unknown) => {
    let value = initial;
    let flight = 0;
    return {
      get value() { return value; },
      set value(next: unknown) {
        const mine = ++flight;
        const spring = next as { to: number; done: (finished: boolean) => void } | null;
        if (typeof spring !== 'object' || spring === null) { value = next; return; }
        phone.flights.push(() => { if (mine === flight) { value = spring.to; spring.done(true); } });
      },
    };
  };
  const kept = <T>(make: () => T): T => { const box = useRef<T | null>(null); return (box.current ??= make()); };
  return {
    default: { View: 'RCTView', createAnimatedComponent: <T>(component: T) => component },
    makeMutable: shared, useSharedValue: (initial: unknown) => kept(() => shared(initial)),
    useAnimatedKeyboard: () => ({ state: { value: 0 } }),
    useDerivedValue: (read: () => unknown) => { const now = useRef(read); now.current = read; return kept(() => ({ get value() { return now.current(); } })); },
    useAnimatedReaction: (read: () => unknown, react: (now: unknown, before: unknown) => void) => {
      const before = useRef<unknown>(null);
      useEffect(() => { const now = read(); react(now, before.current); before.current = now; });
    },
    // The copy into React was missed: all it has of Reanimated's is the first frame.
    useAnimatedStyle: (style: () => object) => kept(style),
    withSpring: (to: number, _spring: object, done: (finished: boolean) => void) => ({ to, done }),
  };
});
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args), scheduleOnUI: () => undefined }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }) }));

const { drawTouchable } = await import('@/testing/touch');
const { BottomGap, KeyboardAvoider, KeyboardFade, KeyboardList, KeyboardRow } = await import('./KeyboardAvoider');

const say = (name: string, height: number) => {
  phone.keyboard = height;
  phone.heard.get(name)?.({ endCoordinates: { height, screenY: 800 - height } });
};
/** React draws what changed one step after it. */
const settle = () => vi.advanceTimersByTimeAsync(1_000);
const land = async () => { phone.flights.splice(0).forEach(flight => flight()); await settle(); };
const places = () => ({
  screen: phone.drawn.get('screen')?.paddingBottom, gap: phone.drawn.get('gap')?.height, list: Number(phone.drawn.get('list')?.top) + 0,
  row: phone.drawn.get('row')?.paddingLeft, button: phone.drawn.get('button')?.opacity,
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it('rests where the keyboard landed when Reanimated no longer holds its place', async () => {
  const content = { value: 0 } as Parameters<typeof KeyboardList>[0]['content'];
  drawTouchable(createElement(KeyboardAvoider, { testID: 'screen', children: [
    createElement(KeyboardList, { key: 1, content, children: null }),
    createElement(KeyboardRow, { key: 2, testID: 'row', beside: 60, alone: 0 }),
    createElement(KeyboardFade, { key: 3, testID: 'button' }),
    createElement(BottomGap, { key: 4 }),
  ] }));
  await settle();
  const away = { screen: 0, gap: 34, list: 0, row: 60, button: 1 };
  expect(places()).toEqual(away);
  say('keyboardWillShow', 336);
  await land();
  expect(places()).toMatchObject({ screen: 336, gap: 8, row: 0, button: 0 });
  say('keyboardWillHide', 0);
  await land();
  expect(places()).toEqual(away);
});
