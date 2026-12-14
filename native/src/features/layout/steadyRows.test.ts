import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

import type { LegendListRef } from '@legendapp/list/react-native';
import { createElement, useRef, type ComponentType } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadFabric, loadNative, type DrawnView } from '@/testing/fabric';
import { GLASS_MOTION } from '@/ui/motion';

import { SteppedBack, useSteadyRows, useSteppedBack } from './steadyRows';

const ROW = 86;
const WINDOW = 626;
/** Heights as laid out, by row. */
const heights = new Map<string, number>();
/** How large the screen is drawn. React Native's `measure` answers with sizes as they look. */
let scale = 1;

const phone = loadFabric({
  measure: view => done => {
    const row = rowIn(view.child) ?? rowIn(view.alternate?.child);
    const height = view.memoizedProps?.testID === 'list' ? WINDOW : row === undefined ? 0 : heights.get(row) ?? ROW;
    done(0, 0, 402 * scale, height * scale, 0, 0);
  },
});

/** The key of the row drawn in one of the list's own views. */
function rowIn(view: DrawnView | null | undefined): string | undefined {
  if (!view) return undefined;
  const key = view.memoizedProps?.rowKey;
  return typeof key === 'string' ? key : rowIn(view.child) ?? rowIn(view.sibling);
}

/** Legend List's own native build, on that renderer. */
const LegendList = (() => {
  const here = createRequire(import.meta.url);
  const file = path.join(path.dirname(here.resolve('@legendapp/list/react-native')), 'react-native.js');
  const Animated = { View: 'RCTView', ScrollView: 'RCTView', Value: class { setValue() { /* nothing moves here */ } }, event: () => () => undefined, createAnimatedComponent: (component: unknown) => component };
  const list = loadNative('Legend List', readFileSync(file, 'utf8'), {
    react: here('react'),
    'use-sync-external-store/shim': createRequire(file)('use-sync-external-store/shim'),
    'react-native': {
      Animated, View: 'RCTView', Text: 'RCTView', ScrollView: 'RCTView', RefreshControl: 'RCTView',
      Platform: { OS: 'ios', select: (options: Record<string, unknown>) => options.ios ?? options.default },
      PixelRatio: { get: () => 3 }, StyleSheet: { flatten: (style: unknown) => Object.assign({}, ...[style].flat(5)), create: (styles: unknown) => styles },
      Dimensions: { get: () => ({ width: 402, height: 874 }) }, I18nManager: { isRTL: false },
    },
  });
  return list.LegendList as ComponentType<Record<string, unknown>>;
})();

const keyOf = (row: { key: string }) => row.key;
const rows = Array.from({ length: 6 }, (_, index) => ({ key: `s${index}` }));
let list: { current: LegendListRef | null };

function Rows({ redraw, steady }: { redraw: number; steady: boolean }) {
  const ref = useRef<LegendListRef>(null);
  list = ref;
  const { steppedBack, getFixedItemSize } = useSteadyRows(ref, keyOf);
  return createElement(LegendList, {
    ref, testID: 'list', data: rows, keyExtractor: keyOf, estimatedItemSize: 83, drawDistance: 1_000, recycleItems: false,
    ...(steady ? { getFixedItemSize, extraData: [redraw, steppedBack] } : { extraData: redraw }),
    renderItem: ({ item }: { item: { key: string } }) => createElement('RCTView', { rowKey: item.key }),
  });
}
function Screen({ behind, ...props }: { behind: boolean; redraw: number; steady: boolean }) {
  return createElement(SteppedBack, { value: useSteppedBack(behind) }, createElement(Rows, props));
}

describe('a list whose screen steps back behind a sheet', () => {
  let root = 1;
  beforeEach(() => {
    vi.useFakeTimers();
    heights.clear();
    scale = 1;
    root += 10;
  });
  afterEach(() => vi.useRealTimers());

  const length = () => list.current!.getState().contentLength;
  const draw = (behind: boolean, redraw: number, steady = true) => {
    phone.render(createElement(Screen, { behind, redraw, steady }), root, null, false);
    vi.advanceTimersByTime(100);
  };
  /** The sheet opens, the rows are drawn again under it, and it closes. The length before, under the sheet, and after. */
  const openAndClose = (steady: boolean, meanwhile?: () => void) => {
    draw(false, 0, steady);
    const before = length();
    draw(true, 0, steady);
    scale = 0.94;
    meanwhile?.();
    draw(true, 1, steady);
    const under = length();
    // The sheet starts to close while the screen is still small, and its rows are drawn again.
    draw(false, 2, steady);
    const closing = length();
    scale = 1;
    vi.advanceTimersByTime(1_000);
    return { before, under, closing, after: length() };
  };

  it('keeps its length, so nothing in it moves', () => {
    expect(openAndClose(true)).toEqual({ before: 6 * ROW, under: 6 * ROW, closing: 6 * ROW, after: 6 * ROW });
  });

  it('would get shorter and stay so on its own: the list measures the rows as they look', () => {
    const { before, under, after } = openAndClose(false);
    expect(before).toBe(6 * ROW);
    // The list rounds each row to a quarter of a point.
    expect(Math.abs(under - 6 * ROW * 0.94)).toBeLessThan(6 * 0.25);
    expect(after).toBe(under);
  });

  it('takes a row’s new height once the screen is full size again', () => {
    expect(openAndClose(true, () => heights.set('s2', ROW + 34))).toMatchObject({ under: 6 * ROW, after: 6 * ROW + 34 });
  });

  it('counts as stepped back from its first draw behind the sheet until it has landed', () => {
    const drawn: string[] = [];
    function Probe({ behind }: { behind: boolean }) {
      drawn.push(`${behind ? 'behind' : 'forward'}: ${useSteppedBack(behind)}`);
      return null;
    }
    // Drawn twice: React runs the first draw's effects before the second.
    const show = (behind: boolean) => {
      phone.render(createElement(Probe, { behind }), root, null, false);
      phone.render(createElement(Probe, { behind }), root, null, false);
    };
    show(false);
    expect(new Set(drawn.splice(0))).toEqual(new Set(['forward: false']));
    show(true);
    expect(new Set(drawn)).toEqual(new Set(['behind: true']));
    show(false);
    vi.advanceTimersByTime(GLASS_MOTION.sheet.out);
    show(false);
    expect(drawn.at(-1)).toBe('forward: true');
    vi.advanceTimersByTime(1_000);
    show(false);
    expect(drawn.at(-1)).toBe('forward: false');
  });
});

// Drawing Home here would take most of the app, so this reads the source instead.
describe('Home’s list', () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\s+/g, ' ');

  it('is told when its screen is stepped back', () => {
    const motion = source('./ScreenMotion.tsx');
    expect(motion).toContain('const steppedBack = useSteppedBack(behind);');
    expect(motion).toContain('<SteppedBack value={steppedBack}>{children}</SteppedBack>');
  });

  it('keeps its row heights then, measures again after, and holds its place meanwhile', () => {
    const home = source('../home/HomeScreen.tsx');
    expect(home).toContain('const { steppedBack, getFixedItemSize } = useSteadyRows(listRef, keyOfRow);');
    const list = home.slice(home.indexOf('testID="sessions-list"'));
    expect(list).toContain('getFixedItemSize={getFixedItemSize}');
    expect(list).toMatch(/extraData=\{\[[^\]]*\bsteppedBack\b[^\]]*\]\}/);
    expect(home).toMatch(/useHomePlace\(listRef, \{.*?, steppedBack \}\);/);
  });
});
