import { createElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import type { SessionFile } from '@shared/types/sessionFiles';

import { miniReact, type Drawn } from '@/testing/miniReact';

const ui = vi.hoisted(() => ({ os: 'android', reactions: [] as { read: () => number; react: (now: number, before: number | null) => void; last: number | null }[] }));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ Platform: { get OS() { return ui.os; } }, Pressable: 'Pressable', View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('react-native-reanimated', () => ({
  default: { ScrollView: 'ScrollView', View: 'View' },
  useSharedValue: <T>(value: T) => (miniReact.hooks.useRef({ value }).current as { value: T }),
  useAnimatedScrollHandler: <T>(handlers: T) => handlers,
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => false,
  // Runs like the UI thread: `react` is called each time the read value changes.
  useAnimatedReaction: (read: () => number, react: (now: number, before: number | null) => void) => {
    const kept = miniReact.hooks.useRef<{ read: () => number; react: (now: number, before: number | null) => void; last: number | null } | null>(null);
    if (!kept.current) { kept.current = { read, react, last: null }; ui.reactions.push(kept.current); }
    Object.assign(kept.current, { read, react });
  },
}));
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args) }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: { background: 'paper' } }), viewerColors: {} }));

const { Files } = await import('./FileFlow');

const SPACING = 300;
const WIDTH = 320;
const files: SessionFile[] = ['a', 'b', 'c'].map(name => ({ label: name, kind: 'page', path: `/w/${name}.html`, machine: 'Studio' }));
const flow = { spacing: SPACING, width: 280, height: 500, scale: 0.8 };

/** The flow opened on file `at`, the last one as after a fold; returns its scroll view, a scroll, a step from outside and the files it opened. */
function openOn(at = 2) {
  const now = { at, files };
  const opened: number[] = [];
  const scrolledTo: unknown[] = [];
  const box = miniReact.create();
  const render = () => miniReact.render(box, () => Files({ ...now, full: false, onAt: index => opened.push(index), onFull: () => undefined, children: () => null, flow, width: WIDTH }));
  const list = () => {
    const element = render() as Drawn;
    // SAFETY: the ref is the component's own, set as a native view would.
    (element.props.ref as { current: unknown }).current = { scrollTo: (to: unknown) => scrollTo(to, scrolledTo) };
    return element;
  };
  const view = list();
  const handlers = view.props.onScroll as { onScroll: (event: { contentOffset: { x: number }; layoutMeasurement: { width: number } }) => void; onBeginDrag: () => void; onEndDrag: () => void };
  const settle = () => {
    for (const reaction of ui.reactions) {
      const now = reaction.read();
      if (now !== reaction.last) { reaction.react(now, reaction.last); reaction.last = now; }
    }
  };
  settle();
  /** A scroll as the native list reports it, with how wide it is then. */
  const scroll = (x: number, width = WIDTH) => { handlers.onScroll({ contentOffset: { x }, layoutMeasurement: { width } }); settle(); };
  const layout = (width: number) => (view.props.onLayout as (event: object) => void)({ nativeEvent: { layout: { width } } });
  /** The viewer draws again: another file open, or a longer list. */
  const draw = (next: Partial<typeof now>) => { Object.assign(now, next); return list(); };
  return { view, scroll, draw, drag: handlers.onBeginDrag, drop: handlers.onEndDrag, layout, opened, scrolledTo };
}
const scrollTo = (to: unknown, into: unknown[]) => into.push(to);

beforeEach(() => { ui.reactions = []; ui.os = 'android'; });

it('stays on the last file when Android clamps the new list’s start, and goes back to it', () => {
  const { view, scroll, opened, scrolledTo } = openOn();
  // The content has no width yet: Android reports the offset clamped to the file before.
  scroll(SPACING);
  scroll(SPACING * 1.4);
  expect(opened).toEqual([]);
  (view.props.onContentSizeChange as () => void)();
  expect(scrolledTo).toEqual([{ x: SPACING * 2, animated: false }]);
  scroll(SPACING * 2);
  expect(opened).toEqual([]);
  // From there a swipe moves as before.
  scroll(SPACING);
  expect(opened).toEqual([1]);
});

it('takes a drag at once, though the list never reported its start', () => {
  const { drag, scroll, opened } = openOn();
  drag();
  scroll(SPACING);
  expect(opened).toEqual([1]);
});

it.each(['android', 'ios'])('stays on the last file when a later fold widens the list under it, on %s', os => {
  ui.os = os;
  const { scroll, opened } = openOn();
  // Stood at its start, as after an earlier fold, so a move counts.
  scroll(SPACING * 2);
  // The window opens to 600 while the files are still laid out for 320: the content ends sooner.
  const pulledBack = WIDTH + SPACING * 2 - 600;
  expect(Math.round(pulledBack / SPACING)).toBe(1);
  scroll(pulledBack, 600);
  expect(opened).toEqual([]);
  // The list's own width, as the native side rounds it: a swipe still counts.
  scroll(SPACING, WIDTH + 0.4);
  expect(opened).toEqual([1]);
});

it('stands on the open file once a new list, placed at the width before a fold, has its own', () => {
  ui.os = 'ios';
  const { scroll, layout, opened, scrolledTo } = openOn();
  // 143 wider than the files are laid out for, so the start is 143 short.
  scroll(SPACING * 2 - 143, WIDTH + 143);
  scrolledTo.length = 0;
  layout(WIDTH + 143);
  expect(scrolledTo).toEqual([]);
  layout(WIDTH);
  expect(scrolledTo).toEqual([{ x: SPACING * 2, animated: false }]);
  // A layout that keeps the width moves nothing.
  layout(WIDTH);
  expect(scrolledTo).toHaveLength(1);
  expect(opened).toEqual([]);
});

it.each(['android', 'ios'])('goes back to the open file when the window widens and narrows before a layout is reported, on %s', os => {
  ui.os = os;
  const { scroll, layout, drag, drop, opened, scrolledTo } = openOn(1);
  layout(WIDTH);
  scroll(SPACING);
  drag();
  scroll(SPACING * 2);
  drop();
  expect(opened).toEqual([2]);
  scrolledTo.length = 0;
  // Only the scroll at the wider width is ever told. It is the file swiped to that comes back, not the first.
  scroll(WIDTH + SPACING * 2 - 600, 600);
  expect(scrolledTo).toEqual([{ x: SPACING * 2, animated: false }]);
  expect(opened).toEqual([2]);
});

it('leaves the list to a finger that holds it while the window changes', () => {
  const { scroll, layout, drag, drop, scrolledTo } = openOn();
  drag();
  scroll(WIDTH + SPACING * 2 - 600, 600);
  layout(600);
  layout(WIDTH);
  expect(scrolledTo).toEqual([]);
  drop();
  layout(600);
  layout(WIDTH);
  expect(scrolledTo).toHaveLength(1);
});

it('leaves iOS as it was: its start is never clamped', () => {
  ui.os = 'ios';
  const { view, scroll, opened, scrolledTo } = openOn();
  scroll(SPACING);
  expect(opened).toEqual([1]);
  (view.props.onContentSizeChange as () => void)();
  expect(scrolledTo).toEqual([]);
});

it('stays on a file stepped to without a drag when the list then grows', () => {
  // TalkBack on "2 / 3" or a controller; Android never reported the start.
  const { draw, scroll, opened, scrolledTo } = openOn(0);
  draw({ at: 1 });
  scroll(SPACING);
  const grown = draw({ files: [...files, { label: 'd', kind: 'page', path: '/w/d.html', machine: 'Studio' }] });
  (grown.props.onContentSizeChange as () => void)();
  expect(scrolledTo).toEqual([{ x: SPACING, animated: true }]);
  expect(opened).toEqual([]);
});
