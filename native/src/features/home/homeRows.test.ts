import { readFileSync } from 'node:fs';

import type { LegendListRef } from '@legendapp/list/react-native';
import { createElement, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadFabric, type DrawnView } from '@/testing/fabric';
import { loadLegendList } from '@/testing/legendList';

import { useHomePlace } from './useHomePlace';

const ROW = 86;
const WINDOW = 626;

/** What the list hands its scroll view: the phone reports scrolls through it. */
let reportScroll: ((event: object) => void) | undefined;
const phone = loadFabric({
  measure: view => done => {
    const props = view.memoizedProps;
    if (props?.testID === 'list') reportScroll = props.onScroll as typeof reportScroll;
    done(0, 0, 402, props?.testID === 'list' ? WINDOW : hasRow(view.child) || hasRow(view.alternate?.child) ? ROW : 0, 0, 0);
  },
});
function hasRow(view: DrawnView | null | undefined): boolean {
  return Boolean(view && (typeof view.memoizedProps?.rowKey === 'string' || hasRow(view.child) || hasRow(view.sibling)));
}
const LegendList = loadLegendList();

let list: { current: LegendListRef | null };
interface Shown { keys: readonly string[]; place?: string; searching?: boolean }

/** Home's list, as HomeScreen sets it up. */
function Rows({ keys, place = 'all:all', searching = false }: Shown) {
  const ref = useRef<LegendListRef>(null);
  list = ref;
  const scroll = useHomePlace(ref, { list: searching ? undefined : place, keys, inView: true, steppedBack: false });
  return createElement(LegendList, {
    key: place, ref, testID: 'list', data: keys.map(key => ({ key })), keyExtractor: (row: { key: string }) => row.key, estimatedItemSize: 83, recycleItems: false,
    ...scroll.start,
    maintainVisibleContentPosition: { data: true, shouldRestorePosition: (row: { key: string }) => scroll.staysInPlace(row.key) },
    onScroll: (event: { nativeEvent: { contentOffset: { y: number } } }) => scroll.onScroll(event.nativeEvent.contentOffset.y),
    renderItem: ({ item }: { item: { key: string } }) => createElement('RCTView', { rowKey: item.key }),
  });
}

describe('Home’s list as its rows change', () => {
  const all = Array.from({ length: 30 }, (_, index) => `s${index}`);
  const without = (...gone: string[]) => all.filter(key => !gone.includes(key));
  let root = 1;
  beforeEach(() => {
    vi.useFakeTimers();
    root += 10;
  });
  afterEach(() => {
    phone.render(null, root, null, false);
    vi.useRealTimers();
  });

  const draw = (shown: Shown) => {
    phone.render(createElement(Rows, shown), root, null, false);
    vi.advanceTimersByTime(700);
  };
  const scrollTo = (y: number) => {
    reportScroll?.({ nativeEvent: { contentOffset: { x: 0, y }, contentSize: { width: 402, height: list.current!.getState().contentLength }, layoutMeasurement: { width: 402, height: WINDOW } } });
    vi.advanceTimersByTime(700);
  };
  /** How far below the list's top edge a row is. */
  const top = (key: string) => {
    const state = list.current!.getState();
    return state.positionByKey(key)! - state.scroll;
  };
  /** Home scrolled so that s11 is cut off at the top, and s12 to s17 are whole. */
  const scrolled = (place = `${root}:all`) => {
    draw({ keys: all, place });
    scrollTo(1_000);
    expect(top('s12')).toBe(12 * ROW - 1_000);
    return { place, s12: top('s12'), s17: top('s17') };
  };

  it('keeps the rows in view where they are when new ones arrive above', () => {
    const { place, s12, s17 } = scrolled();
    draw({ keys: ['new', ...all], place });
    expect(top('s12')).toBe(s12);
    scrollTo(list.current!.getState().scroll);
    draw({ keys: ['newest', 'newer', 'new', ...all], place });
    expect([top('s12'), top('s17')]).toEqual([s12, s17]);
  });

  it('shows a new row when it is at the top', () => {
    draw({ keys: all, place: `${root}:all` });
    draw({ keys: ['new', ...all], place: `${root}:all` });
    expect(top('new')).toBe(0);
  });

  it('shows it a few points below the top too, but not from half a row down', () => {
    const place = `${root}:all`;
    draw({ keys: all, place });
    scrollTo(39);
    draw({ keys: ['new', ...all], place });
    expect(top('new')).toBe(-39);
    scrollTo(40);
    draw({ keys: ['newer', 'new', ...all], place });
    expect(top('new')).toBe(-40);
  });

  it('never scrolls past its end when a row in view goes to the top', () => {
    const place = `${root}:all`;
    draw({ keys: all, place });
    const end = () => list.current!.getState().contentLength - WINDOW;
    for (const [short, gone] of [[0, 's26'], [30, 's26'], [30, 's29']] as const) {
      draw({ keys: all, place });
      scrollTo(end() - short);
      const last = top('s28');
      draw({ keys: [gone, ...without(gone)], place });
      expect(list.current!.getState().scroll).toBeLessThanOrEqual(end());
      // Those below the gap stay; with none below it, they close it.
      expect(top('s28')).toBe(gone === 's26' ? last : last + ROW);
    }
    // A new row makes the list longer, so there is room.
    draw({ keys: all, place });
    scrollTo(end());
    const last = top('s29');
    draw({ keys: ['new', ...all], place });
    expect(top('s29')).toBe(last);
  });

  it('keeps them when a new one arrives while the list is pulled past its end', () => {
    const place = `${root}:all`;
    draw({ keys: all, place });
    scrollTo(list.current!.getState().contentLength - WINDOW + 60);
    const last = top('s29');
    draw({ keys: ['new', ...all], place });
    expect(top('s29')).toBe(last);
  });

  it('keeps them when a row below goes to the top', () => {
    const { place, s12, s17 } = scrolled();
    draw({ keys: ['s25', ...without('s25')], place });
    expect([top('s12'), top('s17')]).toEqual([s12, s17]);
  });

  it('doesn’t follow a row in view to the top', () => {
    const { place, s12, s17 } = scrolled();
    // The first whole one, which the list would go by on its own.
    draw({ keys: ['s12', ...without('s12')], place });
    expect(top('s17')).toBe(s17);
    draw({ keys: ['s15', 's12', ...without('s12', 's15')], place });
    expect(top('s13')).toBe(s12 + ROW);
  });

  it('keeps them when rows above leave, and closes the gap below one in view that leaves', () => {
    const { place, s12, s17 } = scrolled();
    draw({ keys: without('s3', 's4'), place });
    expect([top('s12'), top('s17')]).toEqual([s12, s17]);
    draw({ keys: without('s3', 's4', 's14'), place });
    expect([top('s12'), top('s17')]).toEqual([s12, s17 - ROW]);
  });

  it('starts another filter or machine at its top, and leaves a search alone', () => {
    const { place } = scrolled();
    draw({ keys: ['new', ...all], place, searching: true });
    expect(list.current!.getState().scroll).toBe(1_000);
    draw({ keys: all, place });
    expect(list.current!.getState().scroll).toBe(1_000);
    draw({ keys: without('s1', 's2'), place: `${root}:working` });
    expect(list.current!.getState().scroll).toBe(0);
  });
});

// Drawing Home here would take most of the app, so this reads the source instead.
it('is what HomeScreen gives its list', () => {
  const home = readFileSync(new URL('./HomeScreen.tsx', import.meta.url), 'utf8');
  expect(home).toContain('maintainVisibleContentPosition={{ data: true, shouldRestorePosition: row => scroll.staysInPlace(row.key) }}');
});
