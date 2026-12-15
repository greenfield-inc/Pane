import { createElement, type ReactElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';

import { miniReact } from '@/testing/miniReact';

const frame = vi.hoisted(() => ({
  state: { wide: true, rail: false, window: { width: 1000, height: 800 }, columnWidths: {} as Record<string, number | undefined> },
  landed: [] as ((finished: boolean) => void)[],
}));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ View: 'View', StyleSheet: { create: <T>(styles: T) => styles } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ left: 20, right: 0, top: 0, bottom: 0 }) }));
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView' },
  ReduceMotion: { Never: 'never' },
  useReducedMotion: () => false,
  useSharedValue: <T>(value: T) => (miniReact.hooks.useRef({ value }).current as { value: T }),
  useAnimatedStyle: (style: () => object) => ({ animated: style }),
  // A flight lands at once; the test says when it has finished.
  withSpring: (to: number, _motion: unknown, done: (finished: boolean) => void) => { frame.landed.push(done); return to; },
  withTiming: (to: number) => to,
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
vi.mock('./wideLayout', () => ({
  InColumn: 'InColumn', LandingWidth: 'LandingWidth', noteScreenClosed: () => undefined,
  useRail: () => frame.state.wide && frame.state.rail,
  useWideLayout: Object.assign((pick: (state: object) => unknown) => pick({ ...frame.state, setColumnWidth: () => undefined, setWindow: () => undefined, setStack: () => undefined }), { getState: () => frame.state }),
}));

const { WideFrame } = await import('./WideFrame');
const { homeColumnWidth, RAIL_WIDTH } = await import('./windowRule');

type Element = ReactElement<Record<string, unknown>>;
const isElement = (node: unknown): node is Element => typeof node === 'object' && node !== null && 'props' in node;
function find(node: ReactNode, key: string): Element | undefined {
  if (Array.isArray(node)) return node.map(child => find(child, key)).find(Boolean);
  if (!isElement(node)) return undefined;
  return node.key === key ? node : find(node.props.children as ReactNode, key);
}

/** Where the open screen sits: React's own `left`, and what the animated style adds at this moment. */
function stack(drawn: ReactNode) {
  const style = (find(drawn, 'stack')?.props.style as object[]).flat();
  const animated = style.find((part): part is { animated: () => { left?: number; transform: { translateX: number }[] } } => 'animated' in part);
  const own = Object.assign({}, ...style.filter(part => !('animated' in part))) as { left?: number };
  const moving = animated?.animated();
  return { left: own.left, animatedLeft: moving?.left, slide: moving?.transform[0]?.translateX };
}

it('keeps the open screen’s resting place in React, so a screen pushed after Home shrinks to its rail starts at the rail', () => {
  const box = miniReact.create();
  const render = () => miniReact.render(box, () => WideFrame({ children: createElement('Screen') }));
  const column = homeColumnWidth(1000, undefined);
  expect(stack(render())).toEqual({ left: 20 + column, animatedLeft: undefined, slide: 0 });

  // Home shrinks to its rail beside a Session: the screen flies to the rail's edge and lands there.
  frame.state.rail = true;
  render();
  frame.landed.at(-1)?.(true);
  const landed = stack(render());
  expect(landed).toEqual({ left: 20 + RAIL_WIDTH, animatedLeft: undefined, slide: 0 });
});
