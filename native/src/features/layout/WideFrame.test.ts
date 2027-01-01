import { createElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { miniReact } from '@/testing/miniReact';

const frame = vi.hoisted(() => ({
  state: { wide: true, rail: false, window: { width: 1000, height: 800 }, columnWidths: {} as Record<string, number | undefined> },
  edge: undefined as undefined | { value: number },
  /** The flight under way: the test moves it and lands it, as the UI thread would. */
  flight: undefined as undefined | { to: number; done: (finished: boolean) => void },
  insets: { left: 20, right: 0, top: 0, bottom: 0 },
  duo: { item: null, sideHidden: false },
  page: { panelId: null as string | null },
  /** iOS's announcement of the window's size. */
  announce: undefined as undefined | ((change: { window: { width: number; height: number } }) => void),
}));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({
  Dimensions: { addEventListener: (_name: string, heard: typeof frame.announce) => { frame.announce = heard; return { remove: () => { frame.announce = undefined; } }; } },
  View: 'View', Platform: { OS: 'ios' }, StyleSheet: { create: <T>(styles: T) => styles },
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => frame.insets }));
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView', createAnimatedComponent: <T>(component: T) => component },
  ReduceMotion: { Never: 'never' },
  useReducedMotion: () => false,
  // The first shared value is `edge`.
  useSharedValue: <T>(value: T) => {
    const { current } = miniReact.hooks.useRef({ value });
    // SAFETY: the edge is a number.
    frame.edge ??= current as unknown as { value: number };
    return current;
  },
  useAnimatedStyle: (style: () => object) => ({ animated: style }),
  withSpring: (to: number, _motion: unknown, done: (finished: boolean) => void) => { frame.flight = { to, done }; return frame.edge?.value; },
  withTiming: (to: number, _timing: unknown, done?: (finished: boolean) => void) => { if (!done) return to; frame.flight = { to, done }; return frame.edge?.value; },
}));
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => run(...args) }));
vi.mock('expo-router', () => ({ useNavigationContainerRef: () => ({ getRootState: () => ({}), addListener: () => () => undefined }) }));
vi.mock('@/daemon', () => ({ ScreenFocus: 'ScreenFocus' }));
vi.mock('@/features/app/reopenScreen', () => ({ closedAny: () => false }));
vi.mock('@/features/approvals/ArchiveUndo', () => ({ ArchiveHoldProvider: 'ArchiveHoldProvider' }));
vi.mock('@/features/home/HomeScreen', () => ({ HomeScreen: 'HomeScreen' }));
vi.mock('@/theme', () => ({ useTheme: () => ({ radius: { hero: 24 }, colors: { grouped: 'grouped', shadow: 'shadow' } }) }));
vi.mock('@/ui', () => ({ GLASS_MOTION: { dock: { in: 1, out: 1 }, crossfade: 1 }, SPRING: { move: {}, thrown: {} }, pageStyle: () => ({}) }));
vi.mock('./ColumnHandle', () => ({ ColumnHandle: 'ColumnHandle' }));
vi.mock('@/features/browser/pageFull', () => ({ usePageFull: (select: (state: object) => unknown) => select(frame.page) }));
vi.mock('@/features/duo/DuoLayer', () => ({ DuoLayer: 'DuoLayer', duoTiming: () => ({}) }));
vi.mock('@/features/duo/DuoSidebar', () => ({ DuoSidebar: 'DuoSidebar' }));
vi.mock('@/features/duo/duoStore', () => ({
  useDuo: Object.assign((select: (state: object) => unknown) => select(frame.duo), { getState: () => ({ setActive: () => undefined }) }),
}));
vi.mock('./ControlStrip', () => ({ StripHost: ({ children }: { children: unknown }) => children }));
vi.mock('./wideLayout', () => ({
  InColumn: 'InColumn', LandingWidth: 'LandingWidth', noteScreenClosed: () => undefined,
  useRail: () => frame.state.wide && frame.state.rail,
  useWideLayout: Object.assign((pick: (state: object) => unknown) => pick({ ...frame.state, setColumnWidth: () => undefined, setWindow: (window: { width: number; height: number }) => Object.assign(frame.state, { window, wide: isWide(window) }), setStack: () => undefined }), { getState: () => frame.state }),
}));

const { WideFrame } = await import('./WideFrame');
const { homeColumnWidth, isWide, RAIL_WIDTH } = await import('./windowRule');

type Element = ReactElement<Record<string, unknown>>;
const isElement = (node: unknown): node is Element => typeof node === 'object' && node !== null && 'props' in node;
function find(node: ReactNode, key: string): Element | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, key)).find(Boolean);
  if (!isElement(node)) return undefined;
  return node.key === key ? node : find(node.props.children as ReactNode, key);
}

type Box = ReactElement<{ resting: object; style: unknown[] }>;
type Placed = { left?: number; transform?: { translateX: number }[] };
const flat = (style: unknown): object[] => (Array.isArray(style) ? style.flatMap(flat) : [style as object]);

/** The open screen's box as drawn: what Reanimated places it at, and where React's own render would. */
function stack(drawn: ReactNode) {
  // SAFETY: the keyed element is the frame's own box, and a mocked animated style holds its function.
  const box = find(drawn, 'stack') as unknown as Box;
  const animated = flat(box.props.style).find((part): part is { animated: () => Placed } => 'animated' in part)?.animated();
  return {
    /** During a flight, and until Reanimated lets go of its values. */
    moving: (animated?.left ?? 0) + (animated?.transform?.[0]?.translateX ?? 0),
    slide: animated?.transform?.[0]?.translateX,
    /** Afterwards, with the copy of settled values Reanimated adds last, which may be an old one. */
    resting(copy: Placed = {}) {
      const own = flat(box.props.style).filter(part => !('animated' in part));
      const view = (box.type as (props: object) => ReactElement<{ style: unknown }>)({ ...box.props, style: [...own, copy] });
      return (Object.assign({}, ...flat(view.props.style)) as Placed).left;
    },
  };
}

const LEFT = 20;

beforeEach(() => {
  frame.edge = undefined;
  Object.assign(frame.state, { wide: true, rail: false, window: { width: 1000, height: 800 } });
  frame.insets = { left: 20, right: 0, top: 0, bottom: 0 };
  frame.duo = { item: null, sideHidden: false };
  frame.page = { panelId: null };
});

it('opens a screen at the rail’s edge after Home shrank to it, whatever old place Reanimated kept', () => {
  const box = miniReact.create();
  const render = () => stack(miniReact.render(box, () => WideFrame({ children: createElement('Screen') })));
  const column = LEFT + homeColumnWidth(1000, undefined);
  const rail = LEFT + RAIL_WIDTH;
  const atColumn = { left: column, transform: [{ translateX: 0 }] };
  expect(render().resting(atColumn)).toBe(column);

  // Shrinking and growing again. No frame is out of place: React's render keeps the old place until the
  // flight lands, and the position and the slide change in one step of the animated style.
  for (const [rail_, from, to] of [[true, column, rail], [false, rail, column]] as const) {
    frame.state.rail = rail_;
    render();
    expect(render().moving).toBe(from);
    expect(render().resting()).toBe(from);
    const half = (from + to) / 2;
    frame.edge!.value = half - LEFT;
    expect(render().moving).toBe(half);
    expect(render().resting()).toBe(from);
    // Landed: Reanimated stands there with no slide before React takes the place over, and after.
    const { to: landing, done } = frame.flight!;
    frame.edge!.value = landing;
    const drawn = render();
    done(true);
    expect({ moving: drawn.moving, after: render().moving, slide: render().slide }).toEqual({ moving: to, after: to, slide: 0 });
    expect(render().resting({ left: from, transform: [{ translateX: 0 }] })).toBe(to);
  }
});

it('fills the window from its left edge once folded', () => {
  const box = miniReact.create();
  const render = () => stack(miniReact.render(box, () => WideFrame({ children: createElement('Screen') })));
  render();
  frame.state.wide = false;
  expect(render().resting({ left: LEFT + 300 })).toBe(0);
  expect(render().moving).toBe(0);
});

it('leaves the unfolded layout as soon as iOS announces the front screen’s size, with no layout event yet', () => {
  frame.insets = { left: 0, right: 84, top: 0, bottom: 0 };
  const box = miniReact.create();
  const render = () => miniReact.render(box, () => WideFrame({ children: createElement('Screen') }));
  render();
  expect(find(render(), 'home')).toBeDefined();
  frame.announce?.({ window: { width: 466, height: 678 } });
  const folded = render();
  expect(find(folded, 'home')).toBeUndefined();
  expect(find(folded, 'duo')).toBeUndefined();
  expect(stack(folded).resting()).toBe(0);
});

it('brings the Duo’s sidebar back after an approval beside the chat closes, whatever old place Reanimated kept', () => {
  // The unfolded Duo on its side: a status column on the right and no other inset.
  frame.insets = { left: 0, right: 40, top: 0, bottom: 0 };
  const box = miniReact.create();
  /** The sidebar's slide as drawn: React's resting place, after a copy of settled values Reanimated may add. */
  const sidebar = (copy: Placed = {}) => {
    const drawn = miniReact.render(box, () => WideFrame({ children: createElement('Screen') }));
    // SAFETY: the column holds one box, the sidebar's.
    const content = find(drawn, 'home')!.props.children as Box;
    const own = flat(content.props.style).filter(part => !('animated' in part));
    const view = (content.type as (props: object) => ReactElement<{ style: unknown }>)({ ...content.props, style: [...own, copy] });
    return (Object.assign({}, ...flat(view.props.style)) as Placed).transform?.[0]?.translateX;
  };
  const land = () => {
    sidebar();
    const { to, done } = frame.flight!;
    frame.edge!.value = to;
    done(true);
  };
  expect(sidebar()).toBe(0);
  // An approval opens beside the chat: the sidebar slides away (296 pt) and Reanimated keeps that place.
  frame.duo = { item: { kind: 'approval' } as never, sideHidden: true };
  land();
  const away = { transform: [{ translateX: -296 }] };
  expect(sidebar(away)).toBe(-296);
  // Answered and closed: once it has slid back, an old copy of the slid-away place doesn't hide it.
  frame.duo = { item: null, sideHidden: false };
  land();
  expect(sidebar(away)).toBe(0);
});

it('gives a page in full screen the whole window, and puts the frame back after', () => {
  frame.insets = { left: 0, right: 84, top: 0, bottom: 0 };
  const box = miniReact.create();
  const render = () => miniReact.render(box, () => WideFrame({ children: createElement('Screen') }));
  const layout = (drawn: ReactNode) => {
    const { style } = find(drawn, 'stack')!.props;
    const own = Object.assign({}, ...flat(style).filter(part => !('animated' in part))) as { width: number };
    return { left: stack(drawn).resting(), moving: stack(drawn).moving, width: own.width, thumbs: flat(find(drawn, 'duo')!.props.style) };
  };
  const before = layout(render());
  frame.page = { panelId: 'page' };
  const full = render();
  expect(layout(full)).toEqual({ left: 0, moving: 0, width: 1000, thumbs: [{ display: 'none' }] });
  // Hidden, not gone: what is open beside the chat keeps its typing.
  expect(find(full, 'home')).toBeDefined();
  frame.page = { panelId: null };
  expect(layout(render())).toEqual(before);
});
