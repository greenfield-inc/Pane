import type { ReactElement, ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';

import { miniReact } from '@/testing/miniReact';

import { DUO_START, leave, openRef, toggleFull, toggleSide, type DuoState } from './duoSteps';

const layer = vi.hoisted(() => ({
  duo: {} as object,
  /** Flights under way on the UI thread: the test lands them. */
  flights: [] as { land: () => void }[],
  /** What the UI thread has sent to JavaScript and it hasn't run yet. */
  heard: [] as (() => void)[],
}));

vi.mock('react', async importOriginal => ({ ...await importOriginal<typeof import('react')>(), ...(await import('@/testing/miniReact')).miniReact.hooks }));
vi.mock('react-native', () => ({ View: 'View', Pressable: 'Pressable', StyleSheet: { create: <T>(styles: T) => styles, absoluteFill: {} } }));
vi.mock('react-native-gesture-handler', () => {
  const pan = { activeOffsetX: () => pan, failOffsetY: () => pan, onEnd: () => pan };
  return { Gesture: { Pan: () => pan }, GestureDetector: 'GestureDetector' };
});
vi.mock('react-native-reanimated', () => ({
  default: { View: 'AnimatedView', createAnimatedComponent: <T>(component: T) => component },
  Easing: { bezier: () => undefined },
  useReducedMotion: () => false,
  // A value given an animation keeps its place until the flight lands, or until it is given another.
  useSharedValue: <T>(initial: T) => miniReact.hooks.useRef((() => {
    let value: unknown = initial;
    let flight: object | undefined;
    return {
      get value() { return value as T; },
      set value(next: T) {
        const animation = next as { to?: T; done?: (finished: boolean) => void } | number;
        flight = undefined;
        if (typeof animation !== 'object' || animation === null || !('to' in animation)) { value = next; return; }
        const mine = flight = {};
        layer.flights.push({ land: () => { if (flight === mine) { value = animation.to; animation.done?.(true); } } });
      },
    };
  })()).current,
  useAnimatedStyle: (style: () => object) => ({ animated: style }),
  withTiming: (to: number, _timing: unknown, done?: (finished: boolean) => void) => ({ to, done }),
}));
vi.mock('react-native-worklets', () => ({ scheduleOnRN: (run: (...args: unknown[]) => void, ...args: unknown[]) => { layer.heard.push(() => run(...args)); } }));
vi.mock('@/features/layout/wideLayout', () => ({ InColumn: 'InColumn' }));
vi.mock('@/theme', () => ({ useTheme: () => ({ colors: {} }) }));
vi.mock('./DuoPanel', () => ({ DuoPanel: 'DuoPanel' }));
vi.mock('./DuoSidebar', () => ({ DuoSidebar: 'DuoSidebar', Round: 'Round' }));
vi.mock('./ThumbRail', () => ({ ThumbRail: 'ThumbRail' }));
vi.mock('./duoStore', () => ({ useDuo: () => layer.duo, useSessionThumbs: () => true }));

const { DuoLayer } = await import('./DuoLayer');

type Element = ReactElement<Record<string, unknown>>;
type Style = { left?: number; width?: number; opacity?: number; transform?: { translateX: number }[] };
const flat = (style: unknown): object[] => (Array.isArray(style) ? style.flatMap(flat) : style ? [style] : []);
const children = (node: ReactNode): Element[] => (Array.isArray(node) ? node.flatMap(children) : typeof node === 'object' && node !== null && 'props' in node ? [node as Element] : []);

/** The layer's component of this name, drawn over time: state and effects settle after each change. */
function part(name: string, index = 0) {
  const box = miniReact.create();
  const props = () => {
    const layerBox = miniReact.create();
    const tree = miniReact.render(layerBox, () => DuoLayer({ width: 867, left: 0, inset: 84 }));
    return children(tree.props.children as ReactNode).filter(child => (child.type as { name?: string }).name === name)[index]!;
  };
  /**
   * Its boxes as React alone draws them, with nothing left of Reanimated's values: the view's style is
   * the one it was mounted with, then whatever the box says goes last.
   */
  const mounted = new Map<number, Style[]>();
  return () => {
    const element = props();
    let drawn: ReactNode;
    do drawn = miniReact.render(box, () => (element.type as (props: unknown) => ReactNode)(element.props)); while (box.dirty);
    if (!drawn) { mounted.clear(); return []; }
    const top = (drawn as Element).props;
    const boxes = 'style' in top ? [drawn as Element] : children(top.children as ReactNode);
    return boxes.map((view, at) => {
      const first = mounted.get(at) ?? flat(view.props.style).flatMap(style => ('animated' in style ? [(style.animated as () => Style)()] : []));
      mounted.set(at, first);
      const own = flat(view.props.style).filter(style => !('animated' in style));
      const inner = typeof view.type === 'function' ? (view.type as (props: object) => Element)({ ...view.props, style: [...own, ...first] }) : undefined;
      const { left, width, opacity, transform } = Object.assign({}, ...flat(inner?.props.style ?? [...own, ...first])) as Style;
      return { left, width, opacity, x: transform?.[0]?.translateX };
    });
  };
}

const arrive = () => layer.flights.splice(0).forEach(flight => flight.land());
const hear = () => layer.heard.splice(0).forEach(run => run());
const land = () => { arrive(); hear(); };
const go = (step: (state: DuoState) => DuoState) => { layer.duo = { ...step(layer.duo as DuoState), go: () => undefined }; };
const file = (state: DuoState) => openRef(state, 'approval-1', 'page');

beforeEach(() => {
  layer.duo = { ...DUO_START, go: () => undefined };
  layer.flights = [];
  layer.heard = [];
});

it('keeps a file where its slide landed when Reanimated no longer holds its place', () => {
  const glide = part('Glide');
  expect(glide()).toEqual([]);
  go(file);
  // Mounted on the first frame of its slide, at the right edge, so it doesn't flash where it lands.
  expect(glide()).toEqual([{ left: 404, width: 463, opacity: 0.4, x: 463 }]);
  land();
  expect(glide()).toEqual([{ left: 404, width: 463, opacity: 1, x: 0 }]);
  // Full screen and back rest where they land too.
  go(toggleFull);
  glide();
  land();
  expect(glide()).toEqual([{ left: 0, width: 867, opacity: 1, x: 0 }]);
  go(leave);
  glide();
  land();
  expect(glide()).toEqual([]);
});

it('keeps a file opened again just as the last one finished closing', () => {
  const glide = part('Glide');
  go(file);
  glide();
  land();
  glide();
  go(leave);
  glide();
  // The slide out ends while JavaScript is busy: it hears so only after the next file opened.
  arrive();
  go(file);
  glide();
  land();
  expect(glide()).toEqual([{ left: 404, width: 463, opacity: 1, x: 0 }]);
});

it('keeps the sidebar over the chat when Reanimated no longer holds its place', () => {
  const peek = part('Peek');
  expect(peek()).toEqual([]);
  go(file);
  go(toggleSide);
  expect(peek().map(({ opacity, x }) => opacity ?? x)).toEqual([0, -296]);
  land();
  expect(peek().map(({ opacity, x }) => opacity ?? x)).toEqual([1, 0]);
});
